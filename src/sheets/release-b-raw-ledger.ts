import type { Env, SheetsSyncJob } from '../types';
import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import { withProviderReadAuthority } from './approved-sheet-read';
import { authenticateCarrierLedgerSnapshot } from './atomic-expense-ledger-auth';
import { encodeLedgerCarrier, ledgerCarrierAppendRequest, ledgerCarrierFormulas, type CarrierLedgerRow } from './atomic-expense-ledger-template';
import { nextCarrierLedgerRow, resolveCarrierLedgerTarget, verifyCarrierLedgerSnapshot } from './atomic-expense-ledger-writer';
import { batchUpdateSpreadsheetWithReply, getSpreadsheetSheetProperties } from './client';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { ledgerBeforeDigest, ledgerPayloadDigest, type LedgerEvidenceCoordinates } from './continuous-ledger-write-evidence';
import { verifyInstalledReportFormulas } from './continuous-report-health';
import { batchGetExactSheetValues } from './exact-range-read';
import { createGoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeStyleFingerprint } from './stable-edit-notice';
import { planStableExpenseProjections } from './stable-expense-projection-plan';
import { readStableExpenseSource } from './stable-expense-source';

type RawEnv = Env & { ISSUE348_ROUND_B_RAW_LEDGER_ENABLED?: string };
type Selection = {
  roundId:string; fingerprint:string; jobId:string; operationToken:string; leaseToken:string;
  pauseDigest:string; grantDigest:string; externalFenceDigest:string;
};
type Authority = {
  source_revision:number; source_digest:string; pause_stamp:string; origin_notice_identity:string; notice_style_digest:string;
  notice_sheet_id:number; notice_sheet_name:string; daily_sheet_id:number; daily_sheet_name:string;
  raw_sheet_id:number; raw_sheet_name:string; detail_sheet_id:number; detail_sheet_name:string;
};
type Grid = {formula:unknown[][];effective:unknown[][];rows:number;canAppend:boolean};

const unverified={outcome:'UNVERIFIED'} as const;
const reconcile={outcome:'RECONCILE'} as const;
const digest=/^[a-f0-9]{64}$/;
const projection='EXPENSE_RAW';
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ledger_integrity)';
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const authority=`FROM serial_pilot_release_b_raw_ledger_authority p
  WHERE p.spreadsheet_id=? AND p.ledger_worker=? AND p.ledger_writer=? AND p.expense_id=? AND p.trace_id=?
    AND p.notice_sheet_name=? AND p.daily_sheet_id=? AND p.daily_sheet_name=? AND p.raw_sheet_id=? AND p.raw_sheet_name=?
    AND p.detail_sheet_id=? AND p.detail_sheet_name=? AND p.round_id=? AND p.incident_fingerprint=? AND p.job_id=?
    AND p.raw_operation_token=? AND p.raw_lease_token=? AND p.pause_digest=? AND p.grant_digest=? AND p.ledger_fence=? AND ${integrity}`;
const fresh=`AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ledger_preparations d WHERE d.round_id=p.round_id)`;
const prepared=`AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ledger_retained d WHERE d.round_id=p.round_id
  AND d.grant_digest=p.grant_digest AND d.ledger_prepare_token=? AND d.ledger_request_digest=? AND d.ledger_state='IN_FLIGHT')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ledger_spends s WHERE s.round_id=p.round_id)`;
const hash=(values:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(values)).buffer);
const blank=(value:unknown)=>value===undefined||value===null||value==='';

function selectionKey(selection:Selection) {
  const {roundId,fingerprint,jobId,operationToken,leaseToken,pauseDigest,grantDigest,externalFenceDigest}=selection;
  if (![roundId,operationToken,leaseToken].every(value=>pilotUuid.test(value)) || !isPilotJobId(jobId,false) ||
    ![fingerprint,pauseDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value))) return null;
  return [roundId,fingerprint,jobId,operationToken,leaseToken,pauseDigest,grantDigest,externalFenceDigest];
}

export function releaseBRawLedgerWriterDigest(email:string) {
  return hash(['MP348_RELEASE_B_RAW_LEDGER_WRITER_V1',email]);
}

async function planRaw(grid:Grid, sheetId:number, base:CarrierLedgerRow, nonce:string) {
  if (verifyCarrierLedgerSnapshot(grid,grid.rows,26,projection,base)) throw Error('RELEASE_B_RAW_CARRIER_ALREADY_PRESENT');
  const row=nextCarrierLedgerRow(grid,grid.rows,projection);
  const appending=row>grid.rows;
  if (row>5000||appending&&!grid.canAppend) throw Error('RELEASE_B_RAW_CARRIER_CAPACITY');
  const prior=grid.formula[row-1]??[], priorEffective=grid.effective[row-1]??[];
  const reservationMarker=appending?`MPL1_APPEND_${nonce}`:prior[25];
  if (typeof reservationMarker!=='string') throw Error('RELEASE_B_RAW_CARRIER_MARKER');
  if (!appending) {
    const templates=ledgerCarrierFormulas(projection,row);
    if (!new RegExp(`^MPL1_EMPTY_${row}_[a-f0-9]{32}$`).test(reservationMarker) || priorEffective[25]!==reservationMarker ||
      Object.entries(templates).some(([column,value])=>prior[Number(column)]!==value || !blank(priorEffective[Number(column)])) ||
      Array.from({length:25},(_,column)=>column).some(column=>!Object.hasOwn(templates,column) &&
        (!blank(prior[column])||!blank(priorEffective[column])))) throw Error('RELEASE_B_RAW_CARRIER_MARKER');
  }
  const marker=`LWC_${nonce}`,payload=encodeLedgerCarrier({...base,writeMarker:marker});
  const coordinates:LedgerEvidenceCoordinates={sheetId,row,beforeRows:grid.rows,projection,kind:'CONFIRM',mode:appending?'APPEND':'REPLACE'};
  const request=appending?ledgerCarrierAppendRequest(projection,sheetId,payload):{
    findReplace:{range:{sheetId,startRowIndex:row-1,endRowIndex:row,startColumnIndex:25,endColumnIndex:26},
      find:reservationMarker,replacement:payload,matchCase:true,matchEntireCell:true,searchByRegex:false,includeFormulas:false},
  };
  const requestBody=JSON.stringify({requests:[request]});
  const [beforeDigest,gridDigest,payloadDigest]=await Promise.all([
    ledgerBeforeDigest(grid,coordinates),
    hash(['MP348_B_RAW_GRID_V1',sheetId,grid.rows,grid.formula,grid.effective]),
    ledgerPayloadDigest(payload,'CONFIRM'),
  ]);
  return {request,requestBody,coordinates,reservationMarker,marker,beforeDigest,gridDigest,payloadDigest};
}

/** Retained intent is evidence for independent observation only. */
export async function readReleaseBRawLedger(env:Env,selection:Selection) {
  const key=selectionKey(selection),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  if (!key||!book) return unverified;
  try {
    const row=await db.prepare(`SELECT d.ledger_request_digest AS requestDigest,
      CASE WHEN s.dispatch_token IS NULL THEN 'PREPARED' ELSE 'DISPATCH_RECORDED' END AS evidence
      FROM serial_pilot_release_b_raw_ledger_retained d
      LEFT JOIN serial_pilot_release_b_raw_ledger_spends s ON s.round_id=d.round_id AND s.prepare_token=d.ledger_prepare_token
        AND s.request_digest=d.ledger_request_digest AND s.started_at>=d.ledger_prepared_at
      WHERE d.spreadsheet_id=? AND d.round_id=? AND d.incident_fingerprint=? AND d.job_id=?
        AND d.raw_operation_token=? AND d.raw_lease_token=? AND d.pause_digest=? AND d.grant_digest=?
        AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ledger_grants g WHERE g.grant_digest=d.grant_digest AND g.external_fence_digest=?)
        AND ${integrity}`).bind(book,...key).first<{requestDigest:string;evidence:'PREPARED'|'DISPATCH_RECORDED'}>();
    return row&&env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book?{...reconcile,...row}:unverified;
  } catch { return unverified; }
}

/** Dormant RAW writer. Only the same invocation that prepared the canonical
 * intent may race for its spend. Neither ACK nor timeout verifies the journal.
 */
export async function dispatchReleaseBRawLedger(env:RawEnv,job:SheetsSyncJob,selection:Selection) {
  const request={...selection};
  const key=selectionKey(request),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  if (!key||job.kind!=='SHEETS_SYNC'||!version||!pilotUuid.test(version)||!email||
    !/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email)) return unverified;
  let retained=false;
  const binding=new InvocationBindingBudget({d1:50,queue:1});
  const sheets={...env,DB:binding.wrapD1(env.DB)};
  const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets;
  const operation=key[3]!,lease=key[4]!;
  try {
    const profile=captureReleaseBAdoptionProfile(env);
    if (!profile||env.ISSUE348_ROUND_B_RAW_LEDGER_ENABLED!=='true') return unverified;
    const bound=await bindReleaseBLeaseScope(env,job);
    if (!bound) return unverified;
    const stable=()=>env.CF_VERSION_METADATA?.id===version&&env.GOOGLE_SERVICE_ACCOUNT_EMAIL===email&&
      env.ISSUE348_ROUND_B_RAW_LEDGER_ENABLED==='true'&&bound.stable()&&profile();
    if (!stable()||!await assertContinuousDailyActivated(sheets)||!stable()) return unverified;
    if ((await readReleaseBRawLedger(sheets,request)).outcome==='RECONCILE') return reconcile;
    const writer=await releaseBRawLedgerWriterDigest(email);
    const [workbook,worker,,entity,trace,...sheetScope]=bound.args;
    const args=[workbook,worker,writer,entity,trace,...sheetScope,...key];
    const scoped=await db.prepare(`SELECT source_revision,source_digest,pause_stamp,origin_notice_identity,notice_style_digest,
      notice_sheet_id,notice_sheet_name,daily_sheet_id,daily_sheet_name,raw_sheet_id,raw_sheet_name,detail_sheet_id,detail_sheet_name
      ${authority} ${fresh}`).bind(...args).first<Authority>();
    if (!scoped||!stable()) return unverified;
    const target=resolveCarrierLedgerTarget(sheets,projection);
    if (target.sheetId!==scoped.raw_sheet_id||target.sheet!==scoped.raw_sheet_name) return unverified;
    const budget=new ReviewRequestBudget(32,'invocation');
    let intent:readonly string[]|undefined;
    const allow=async()=>stable() &&
      (await db.prepare(`SELECT 1 AS ok ${authority} ${intent?prepared:fresh}`)
        .bind(...args,...(intent??[])).first<{ok:number}>())?.ok===1 && stable();
    if (!await allow()) return unverified;
    const oauth=await createGoogleOAuthLease(sheets,budget,60000);
    const policy={kind:'continuous-expense',budget,oauthLease:oauth,authorizeRead:allow,authorizeOnceWithOAuthLease:true,exactRanges:true} as const;
    const read=<T>(call:(p:typeof policy)=>Promise<T>)=>withProviderReadAuthority(sheets,policy,call);
    const readSource=()=>readStableExpenseSource(sheets,job,lease,operation);
    const source=await readSource();
    if (!source||source.revision!==scoped.source_revision||source.digest!==scoped.source_digest||!stable()) return unverified;
    const base:CarrierLedgerRow={projection,expenseId:job.entityKey,itemId:'',confirmedVersion:1,status:'CONFIRMED',
      cancelVersion:null,cancelledAt:'',values:planStableExpenseProjections(source).raw};
    const targets=[
      {sheetId:scoped.notice_sheet_id,title:scoped.notice_sheet_name},
      {sheetId:scoped.daily_sheet_id,title:scoped.daily_sheet_name},
      {sheetId:scoped.raw_sheet_id,title:scoped.raw_sheet_name,ledger:true},
      {sheetId:scoped.detail_sheet_id,title:scoped.detail_sheet_name,ledger:true},
    ];
    const capture=async():Promise<Grid>=>{
      const properties=await read(approved=>getSpreadsheetSheetProperties(sheets,approved));
      const raw=properties.filter(s=>s.sheetId===target.sheetId||s.title===target.sheet);
      const grid=raw[0];
      if (raw.length!==1||!grid||grid.sheetId!==target.sheetId||grid.title!==target.sheet||grid.columnCount!==26||
        !Number.isInteger(grid.rowCount)||grid.rowCount<2||grid.rowCount>5000) throw Error('RELEASE_B_RAW_GRID');
      // Read the RAW values after the report sweep. A non-marker edit can
      // invalidate the planned row without changing the conditional Z marker.
      await verifyInstalledReportFormulas(sheets,properties,policy);
      const range=`'${target.sheet.replaceAll("'","''")}'!A1:Z${grid.rowCount}`;
      const [formula]=await read(approved=>batchGetExactSheetValues(sheets,[range],'FORMULA',approved));
      const [effective]=await read(approved=>batchGetExactSheetValues(sheets,[range],'EFFECTIVE',approved));
      const freshSource=await readSource();
      if (freshSource?.digest!==source.digest||freshSource.revision!==source.revision||freshSource.fingerprint!==source.fingerprint||
        !formula||!effective||!stable()) throw Error('RELEASE_B_RAW_SOURCE_DRIFT');
      const pins=targets.map(tab=>tab.sheetId===target.sheetId?{...tab,rows:grid.rowCount}:tab);
      const canAppend=nextCarrierLedgerRow({formula,effective},grid.rowCount,projection)>grid.rowCount&&grid.rowCount<5000;
      if (canAppend) {
        const views=properties.filter(tab=>tab.title==='V52_EXPENSE_RAW_ALL');
        const legacy=properties.filter(tab=>tab.title===sheets.SHEET_EXPENSE_RAW);
        if (views.length!==1||legacy.length!==1||views[0]!.rowCount<legacy[0]!.rowCount+grid.rowCount)
          throw Error('RELEASE_B_RAW_CARRIER_CAPACITY');
        for (const tab of [views[0]!,legacy[0]!]) pins.push({sheetId:tab.sheetId,title:tab.title,rows:tab.rowCount});
      }
      const style=await stableNoticeStyleFingerprint(sheets,scoped.origin_notice_identity,'พักแก้ไฟล์',
        scoped.pause_stamp,budget,true,scoped.notice_sheet_id,allow,oauth,pins);
      if (style!==scoped.notice_style_digest||!stable()) throw Error('RELEASE_B_RAW_PAUSE_CHANGED');
      return {formula,effective,rows:grid.rowCount,canAppend};
    };

    const before=await capture(),nonce=crypto.randomUUID().replaceAll('-','');
    const plan=await planRaw(before,target.sheetId,base,nonce);
    await authenticateCarrierLedgerSnapshot(sheets,before,before.rows,projection,target.sheet,target.sheetId);
    if (!stable()||!budget.reserveMutation()) return unverified;
    try {
      const prepareToken=crypto.randomUUID();
      const requestHash=(body:string)=>hash(['MP348_B_RAW_LEDGER_POST_V1',book,key[0],operation,body]);
      const requestDigest=await requestHash(plan.requestBody);
      const applied=`AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ledger_retained d
        WHERE d.round_id=p.round_id AND d.grant_digest=p.grant_digest AND d.ledger_prepare_token=? AND d.ledger_request_digest=?
          AND d.ledger_state='IN_FLIGHT')`;
      if (!stable()) return unverified;
      try {
        await db.batch([
          db.prepare(`INSERT INTO serial_pilot_release_b_raw_ledger_preparations
            (round_id,grant_digest,prepare_token,nonce,reservation_marker,marker,target_row,before_rows,write_mode,
             before_digest,grid_digest,payload_digest,request_body,request_digest,prepared_at)
            SELECT p.round_id,p.grant_digest,?,?,?,?,?,?,?,?,?,?,?,?,${now} ${authority} ${fresh}`)
            .bind(prepareToken,nonce,plan.reservationMarker,plan.marker,plan.coordinates.row,before.rows,plan.coordinates.mode,
              plan.beforeDigest,plan.gridDigest,plan.payloadDigest,plan.requestBody,requestDigest,...args),
          db.prepare(`SELECT CASE WHEN EXISTS(SELECT 1 ${authority} ${applied}) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`)
            .bind(...args,prepareToken,requestDigest),
        ]);
      } catch {
        // A failed D1 response can follow a commit. Readback never authorizes spending it.
        return reconcile;
      }
      retained=true;
      intent=[prepareToken,requestDigest];
      const saved=await db.prepare(`SELECT d.request_body,d.grid_digest,d.ledger_target_row AS target_row FROM serial_pilot_release_b_raw_ledger_retained d
        WHERE d.round_id=? AND d.ledger_prepare_token=? AND d.ledger_request_digest=?`).bind(key[0],...intent)
        .first<{request_body:string;grid_digest:string;target_row:number}>();
      if (saved?.request_body!==plan.requestBody||saved.grid_digest!==plan.gridDigest||saved.target_row!==plan.coordinates.row||!stable()) return reconcile;
      await batchUpdateSpreadsheetWithReply(sheets,[plan.request],async()=>{
        const after=await capture();
        const checked=await planRaw(after,target.sheetId,base,nonce);
        if (checked.gridDigest!==saved.grid_digest||checked.beforeDigest!==plan.beforeDigest||
          checked.requestBody!==saved.request_body||await requestHash(checked.requestBody)!==requestDigest||!stable())
          throw Error('RELEASE_B_RAW_PRE_DISPATCH_CHANGED');
        oauth.tokenFor(sheets);
        const dispatch=crypto.randomUUID();
        const spent=await db.prepare(`INSERT INTO serial_pilot_release_b_raw_ledger_spends
          (round_id,prepare_token,dispatch_token,request_digest,started_at)
          SELECT p.round_id,?,?,?,${now} ${authority} ${prepared} RETURNING dispatch_token`)
          .bind(prepareToken,dispatch,requestDigest,...args,...intent!).first<{dispatch_token:string}>();
        if (spent?.dispatch_token!==dispatch||!stable()) throw Error('RELEASE_B_RAW_SEND_NOT_AUTHORIZED');
        const current=await db.prepare(`SELECT 1 AS ok ${authority}
          AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ledger_retained d
            JOIN serial_pilot_release_b_raw_ledger_spends s ON s.round_id=d.round_id
              AND s.prepare_token=d.ledger_prepare_token AND s.request_digest=d.ledger_request_digest
            WHERE d.round_id=p.round_id AND d.grant_digest=p.grant_digest AND d.ledger_prepare_token=?
              AND d.ledger_request_digest=? AND d.ledger_state='IN_FLIGHT' AND s.dispatch_token=?)`)
          .bind(...args,prepareToken,requestDigest,dispatch).first<{ok:number}>();
        if (current?.ok!==1||!stable()) throw Error('RELEASE_B_RAW_SEND_NOT_AUTHORIZED');
      },budget,oauth);
    } finally {
      budget.releaseMutation();
    }
    return reconcile;
  } catch {
    return retained|| (await readReleaseBRawLedger(sheets,request)).outcome==='RECONCILE'?reconcile:unverified;
  }
}
