import type { Env, SheetsSyncJob } from '../types';
import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import { withProviderReadAuthority } from './approved-sheet-read';
import { authenticateCarrierLedgerSnapshot } from './atomic-expense-ledger-auth';
import type { CarrierLedgerRow } from './atomic-expense-ledger-template';
import { nextCarrierLedgerRow, resolveCarrierLedgerTarget } from './atomic-expense-ledger-writer';
import { batchUpdateSpreadsheetWithReply, getSpreadsheetSheetProperties } from './client';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { planScopedLedgerConfirmation, releaseBDetailLedgerRequestDigest, type ScopedLedgerGrid } from './scoped-ledger-preparation';
import { verifyInstalledReportFormulas } from './continuous-report-health';
import { batchGetExactSheetValues } from './exact-range-read';
import { createGoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { hasProtectedBDailySpend } from './release-b-daily-proof';
import { releaseBDetailPlanDigest } from './release-b-detail-admission';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeStyleFingerprint } from './stable-edit-notice';
import { planStableExpenseProjections } from './stable-expense-projection-plan';
import { readStableExpenseSource } from './stable-expense-source';

type DetailEnv = Env & { ISSUE348_ROUND_B_DETAIL_LEDGER_ENABLED?: string };
type Selection = {
  roundId:string; fingerprint:string; jobId:string; operationToken:string; leaseToken:string;
  planDigest:string; pauseDigest:string; grantDigest:string; externalFenceDigest:string;
};
type Authority = {
  stage_index:number; item_id:string; plan_json:string; plan_ready_digest:string; raw_rows:number;
  posting_month:string; grant_expires_at:string; lease_until:string;
  source_revision:number; source_digest:string; pause_stamp:string; origin_notice_identity:string; notice_style_digest:string;
  notice_sheet_id:number; notice_sheet_name:string; daily_sheet_id:number; daily_sheet_name:string;
  raw_sheet_id:number; raw_sheet_name:string; detail_sheet_id:number; detail_sheet_name:string;
};

const unverified={outcome:'UNVERIFIED'} as const;
const reconcile={outcome:'RECONCILE'} as const;
const digest=/^[a-f0-9]{64}$/;
const projection='DETAIL';
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_integrity)';
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const authority=`FROM serial_pilot_release_b_detail_ledger_authority p
  WHERE p.spreadsheet_id=? AND p.ledger_worker=? AND p.ledger_writer=? AND p.expense_id=? AND p.trace_id=?
    AND p.notice_sheet_name=? AND p.daily_sheet_id=? AND p.daily_sheet_name=? AND p.raw_sheet_id=? AND p.raw_sheet_name=?
    AND p.detail_sheet_id=? AND p.detail_sheet_name=? AND p.round_id=? AND p.incident_fingerprint=? AND p.job_id=?
    AND p.operation_token=? AND p.lease_token=? AND p.plan_digest=? AND p.pause_digest=? AND p.grant_digest=? AND p.ledger_fence=? AND ${integrity}`;
const witnessed='AND p.stage_index=? AND p.item_id=? AND p.source_revision=? AND p.source_digest=? AND p.plan_json=?';
const fresh=`AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_preparations d WHERE d.operation_token=p.operation_token)`;
const prepared=`AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_retained d WHERE d.operation_token=p.operation_token
  AND d.grant_digest=p.grant_digest AND d.ledger_prepare_token=? AND d.ledger_request_digest=? AND d.ledger_state='IN_FLIGHT')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_spends s WHERE s.operation_token=p.operation_token)`;
const hash=(values:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(values)).buffer);

function selectionKey(selection:Selection) {
  const {roundId,fingerprint,jobId,operationToken,leaseToken,planDigest,pauseDigest,grantDigest,externalFenceDigest}=selection;
  if (![roundId,operationToken,leaseToken].every(value=>pilotUuid.test(value)) || !isPilotJobId(jobId,false) ||
    ![fingerprint,planDigest,pauseDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value))) return null;
  return [roundId,fingerprint,jobId,operationToken,leaseToken,planDigest,pauseDigest,grantDigest,externalFenceDigest] as const;
}

export function releaseBDetailLedgerWriterDigest(email:string) {
  return hash(['MP348_RELEASE_B_DETAIL_LEDGER_WRITER_V1',email]);
}

/** Retained intent is evidence for independent observation only. */
export async function readReleaseBDetailLedger(env:Env,selection:Selection) {
  const key=selectionKey(selection),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  if (!key||!book) return unverified;
  try {
    if ((env.APP_ENV==='production'||env.RUNTIME_MODE==='production')&&!await hasProtectedBDailySpend(db,key[0])) return unverified;
    const row=await db.prepare(`SELECT d.ledger_request_digest AS requestDigest,
      CASE WHEN s.dispatch_token IS NULL THEN 'PREPARED' ELSE 'DISPATCH_RECORDED' END AS evidence
      FROM serial_pilot_release_b_detail_ledger_retained d
      LEFT JOIN serial_pilot_release_b_detail_ledger_spends s ON s.operation_token=d.operation_token AND s.prepare_token=d.ledger_prepare_token
        AND s.request_digest=d.ledger_request_digest AND s.started_at>=d.ledger_prepared_at
      WHERE d.spreadsheet_id=? AND d.round_id=? AND d.incident_fingerprint=? AND d.job_id=?
        AND d.operation_token=? AND d.lease_token=? AND d.plan_digest=? AND d.pause_digest=? AND d.grant_digest=?
        AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_grants g WHERE g.grant_digest=d.grant_digest AND g.external_fence_digest=?)
        AND ${integrity}`).bind(book,...key).first<{requestDigest:string;evidence:'PREPARED'|'DISPATCH_RECORDED'}>();
    return row&&env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book?{...reconcile,...row}:unverified;
  } catch { return unverified; }
}

/** The approved physical writer fence must cover the reads and the POST.
 * Only the invocation that prepared the immutable intent can spend it.
 * A provider reply leaves the intent for independent verification.
 */
export async function dispatchReleaseBDetailLedger(env:DetailEnv,job:SheetsSyncJob,selection:Selection) {
  const request={...selection};
  const key=selectionKey(request),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  if (!key||job.kind!=='SHEETS_SYNC'||!version||!pilotUuid.test(version)||!email||
    !/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email)) return unverified;
  let retained=false;
  const binding=new InvocationBindingBudget({d1:50,queue:1});
  const sheets={...env,DB:binding.wrapD1(env.DB)};
  const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets;
  const [roundId,,,operation,lease,planDigest,pauseDigest]=key;
  try {
    const profile=captureReleaseBAdoptionProfile(env);
    if (!profile||env.ISSUE348_ROUND_B_DETAIL_LEDGER_ENABLED!=='true') return unverified;
    const production=env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
    if (production&&!await hasProtectedBDailySpend(db,roundId)) return unverified;
    const bound=await bindReleaseBLeaseScope(env,job);
    if (!bound) return unverified;
    const stable=()=>env.CF_VERSION_METADATA?.id===version&&env.GOOGLE_SERVICE_ACCOUNT_EMAIL===email&&
      env.ISSUE348_ROUND_B_DETAIL_LEDGER_ENABLED==='true'&&bound.stable()&&profile();
    if (!stable()||!await assertContinuousDailyActivated(sheets)||!stable()) return unverified;
    if ((await readReleaseBDetailLedger(sheets,request)).outcome==='RECONCILE') return reconcile;
    const writer=await releaseBDetailLedgerWriterDigest(email);
    const [workbook,worker,,entity,trace,...sheetScope]=bound.args;
    const pins=[workbook,worker,writer,entity,trace,...sheetScope,...key];
    const scoped=await db.prepare(`SELECT stage_index,item_id,plan_json,plan_ready_digest,raw_rows,
      source_revision,source_digest,pause_stamp,origin_notice_identity,notice_style_digest,
      p.posting_month,p.lease_until,(SELECT expires_at FROM serial_pilot_release_b_detail_ledger_grants g
        WHERE g.grant_digest=p.grant_digest) AS grant_expires_at,
      notice_sheet_id,notice_sheet_name,daily_sheet_id,daily_sheet_name,raw_sheet_id,raw_sheet_name,detail_sheet_id,detail_sheet_name
      ${authority} ${fresh}`).bind(...pins).first<Authority>();
    if (!scoped||!stable()) return unverified;
    const deadline=Math.min(Date.parse(scoped.grant_expires_at),Date.parse(scoped.lease_until));
    const dispatchWindowOpen=()=>{
      if(!production)return true;
      const at=Date.now();
      return at<deadline&&new Date(at+7*60*60*1000).toISOString().slice(0,7)===scoped.posting_month;
    };
    const args=[...pins,scoped.stage_index,scoped.item_id,scoped.source_revision,scoped.source_digest,scoped.plan_json];
    const live=`${authority} ${witnessed}`;
    const target=resolveCarrierLedgerTarget(sheets,projection);
    if (target.sheetId!==scoped.detail_sheet_id||target.sheet!==scoped.detail_sheet_name) return unverified;
    const budget=new ReviewRequestBudget(32,'invocation');
    let intent:readonly string[]|undefined;
    const allow=async()=>stable() &&
      (await db.prepare(`SELECT 1 AS ok ${live} ${intent?prepared:fresh}`)
        .bind(...args,...(intent??[])).first<{ok:number}>())?.ok===1 && stable();
    if (!await allow()) return unverified;
    const oauth=await createGoogleOAuthLease(sheets,budget,60000);
    const policy={kind:'continuous-expense',budget,oauthLease:oauth,authorizeRead:allow,authorizeOnceWithOAuthLease:true,exactRanges:true} as const;
    const read=<T>(call:(p:typeof policy)=>Promise<T>)=>withProviderReadAuthority(sheets,policy,call);
    const readSource=()=>readStableExpenseSource(sheets,job,lease,operation);
    const source=await readSource();
    if (!source||source.revision!==scoped.source_revision||source.digest!==scoped.source_digest||!stable()) return unverified;
    const details=planStableExpenseProjections(source).details;
    const ordered=details.map(item=>item.itemId);
    const item=details[scoped.stage_index-1];
    if (item?.itemId!==scoped.item_id||JSON.stringify(ordered)!==scoped.plan_json||
      await releaseBDetailPlanDigest(book,roundId,scoped.plan_ready_digest,source.revision,source.digest,ordered)!==planDigest||
      !stable()) return unverified;
    const base:CarrierLedgerRow={projection,expenseId:job.entityKey,itemId:item.itemId,confirmedVersion:1,status:'CONFIRMED',
      cancelVersion:null,cancelledAt:'',values:item.values};
    const targets=[
      {sheetId:scoped.notice_sheet_id,title:scoped.notice_sheet_name},
      {sheetId:scoped.daily_sheet_id,title:scoped.daily_sheet_name},
      {sheetId:scoped.raw_sheet_id,title:scoped.raw_sheet_name,ledger:true,rows:scoped.raw_rows},
      {sheetId:scoped.detail_sheet_id,title:scoped.detail_sheet_name,ledger:true},
    ];
    const capture=async():Promise<ScopedLedgerGrid>=>{
      const properties=await read(approved=>getSpreadsheetSheetProperties(sheets,approved));
      const detail=properties.filter(s=>s.sheetId===target.sheetId||s.title===target.sheet);
      const grid=detail[0];
      if (detail.length!==1||!grid||grid.sheetId!==target.sheetId||grid.title!==target.sheet||grid.columnCount!==26||
        !Number.isInteger(grid.rowCount)||grid.rowCount<2||grid.rowCount>5000) throw Error('RELEASE_B_DETAIL_GRID');
      const reports=await verifyInstalledReportFormulas(sheets,properties,policy);
      const range=`'${target.sheet.replaceAll("'","''")}'!A1:Z${grid.rowCount}`;
      const [formula]=await read(approved=>batchGetExactSheetValues(sheets,[range],'FORMULA',approved));
      const [effective]=await read(approved=>batchGetExactSheetValues(sheets,[range],'EFFECTIVE',approved));
      const freshSource=await readSource();
      if (freshSource?.digest!==source.digest||freshSource.revision!==source.revision||freshSource.fingerprint!==source.fingerprint||
        !formula||!effective||!stable()) throw Error('RELEASE_B_DETAIL_SOURCE_DRIFT');
      const physical=targets.map(tab=>tab.sheetId===target.sheetId?{...tab,rows:grid.rowCount}:tab);
      for (const report of reports) {
        if (!physical.some(tab=>tab.sheetId===report.sheetId)) physical.push({sheetId:report.sheetId,title:report.title,rows:report.rowCount});
      }
      const canAppend=nextCarrierLedgerRow({formula,effective},grid.rowCount,projection)>grid.rowCount&&grid.rowCount<5000;
      if (canAppend) {
        const views=properties.filter(tab=>tab.title==='V52_PURCHASE_DETAIL_ALL');
        const legacy=properties.filter(tab=>tab.title===(sheets.SHEET_PURCHASE_DETAILS||'รายละเอียดการซื้อ'));
        if (views.length!==1||legacy.length!==1||views[0]!.rowCount<legacy[0]!.rowCount+grid.rowCount)
          throw Error('RELEASE_B_DETAIL_CARRIER_CAPACITY');
        for (const tab of [views[0]!,legacy[0]!]) physical.push({sheetId:tab.sheetId,title:tab.title,rows:tab.rowCount});
      }
      const style=await stableNoticeStyleFingerprint(sheets,scoped.origin_notice_identity,'พักแก้ไฟล์',
        scoped.pause_stamp,budget,true,scoped.notice_sheet_id,allow,oauth,physical);
      if (style!==scoped.notice_style_digest||!stable()) throw Error('RELEASE_B_DETAIL_PAUSE_CHANGED');
      return {formula,effective,rows:grid.rowCount,canAppend};
    };

    const before=await capture(),nonce=crypto.randomUUID().replaceAll('-','');
    const plan=await planScopedLedgerConfirmation(before,target.sheetId,base,nonce);
    await authenticateCarrierLedgerSnapshot(sheets,before,before.rows,projection,target.sheet,target.sheetId);
    if (!stable()||!budget.reserveMutation()) return unverified;
    try {
      const prepareToken=crypto.randomUUID();
      const requestHash=(body:string)=>releaseBDetailLedgerRequestDigest(book,roundId,operation,lease,
        planDigest,pauseDigest,scoped.stage_index,scoped.item_id,body);
      const requestDigest=await requestHash(plan.requestBody);
      const applied=`AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_retained d
        WHERE d.operation_token=p.operation_token AND d.grant_digest=p.grant_digest AND d.ledger_prepare_token=? AND d.ledger_request_digest=?
          AND d.ledger_state='IN_FLIGHT')`;
      if (!stable()) return unverified;
      try {
        await db.batch([
          db.prepare(`INSERT INTO serial_pilot_release_b_detail_ledger_preparations
            (operation_token,round_id,stage_index,grant_digest,prepare_token,nonce,reservation_marker,marker,target_row,before_rows,write_mode,
             before_digest,grid_digest,payload_digest,request_body,request_digest,prepared_at)
            SELECT p.operation_token,p.round_id,p.stage_index,p.grant_digest,?,?,?,?,?,?,?,?,?,?,?,?,${now} ${live} ${fresh}`)
            .bind(prepareToken,nonce,plan.reservationMarker,plan.marker,plan.coordinates.row,before.rows,plan.coordinates.mode,
              plan.beforeDigest,plan.gridDigest,plan.payloadDigest,plan.requestBody,requestDigest,...args),
          db.prepare(`SELECT CASE WHEN EXISTS(SELECT 1 ${live} ${applied}) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`)
            .bind(...args,prepareToken,requestDigest),
        ]);
      } catch {
        // A failed D1 response can follow a commit. Readback never authorizes spending it.
        return reconcile;
      }
      retained=true;
      intent=[prepareToken,requestDigest];
      const saved=await db.prepare(`SELECT d.request_body,d.grid_digest,d.ledger_target_row AS target_row FROM serial_pilot_release_b_detail_ledger_retained d
        WHERE d.operation_token=? AND d.ledger_prepare_token=? AND d.ledger_request_digest=?`).bind(operation,...intent)
        .first<{request_body:string;grid_digest:string;target_row:number}>();
      if (saved?.request_body!==plan.requestBody||saved.grid_digest!==plan.gridDigest||saved.target_row!==plan.coordinates.row||!stable()) return reconcile;
      await batchUpdateSpreadsheetWithReply(sheets,[plan.request],async()=>{
        const after=await capture();
        const checked=await planScopedLedgerConfirmation(after,target.sheetId,base,nonce);
        if (checked.gridDigest!==saved.grid_digest||checked.beforeDigest!==plan.beforeDigest||
          checked.requestBody!==saved.request_body||await requestHash(checked.requestBody)!==requestDigest||!stable())
          throw Error('RELEASE_B_DETAIL_PRE_DISPATCH_CHANGED');
        oauth.tokenFor(sheets);
        const dispatch=crypto.randomUUID();
        const spent=await db.prepare(`INSERT INTO serial_pilot_release_b_detail_ledger_spends
          (operation_token,prepare_token,dispatch_token,request_digest,started_at)
          SELECT p.operation_token,?,?,?,${now} ${live} ${prepared} RETURNING dispatch_token`)
          .bind(prepareToken,dispatch,requestDigest,...args,...intent!).first<{dispatch_token:string}>();
        if (spent?.dispatch_token!==dispatch||!stable()) throw Error('RELEASE_B_DETAIL_SEND_NOT_AUTHORIZED');
        const current=await db.prepare(`SELECT 1 AS ok ${live}
          AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_retained d
            JOIN serial_pilot_release_b_detail_ledger_spends s ON s.operation_token=d.operation_token
              AND s.prepare_token=d.ledger_prepare_token AND s.request_digest=d.ledger_request_digest
            WHERE d.operation_token=p.operation_token AND d.grant_digest=p.grant_digest AND d.ledger_prepare_token=?
              AND d.ledger_request_digest=? AND d.ledger_state='IN_FLIGHT' AND s.dispatch_token=?)`)
          .bind(...args,prepareToken,requestDigest,dispatch).first<{ok:number}>();
        if (current?.ok!==1||!stable()||!dispatchWindowOpen()) throw Error('RELEASE_B_DETAIL_SEND_NOT_AUTHORIZED');
        oauth.tokenFor(sheets);
      },budget,oauth);
    } finally {
      budget.releaseMutation();
    }
    return reconcile;
  } catch {
    return retained|| (await readReleaseBDetailLedger(sheets,request)).outcome==='RECONCILE'?reconcile:unverified;
  }
}
