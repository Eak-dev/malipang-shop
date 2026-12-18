import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { authenticateCarrierLedgerSnapshot } from './atomic-expense-ledger-auth';
import type { CarrierLedgerRow } from './atomic-expense-ledger-template';
import { resolveCarrierLedgerTarget } from './atomic-expense-ledger-writer';
import { batchUpdateSpreadsheetWithReply } from './client';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { createGoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { capturePublicationBatchSnapshot, type PublicationBatchSnapshot } from './publication-batch-snapshot';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { proveReleaseCDailyPhysical } from './release-c-daily-proof';
import { verifyReleaseCRawPauseEvidence, type ReleaseCRawPauseEvidence } from './release-c-raw-pause';
import { ReviewRequestBudget } from './review-request-budget';
import { planScopedLedgerConfirmation, type ScopedLedgerGrid } from './scoped-ledger-preparation';
import { stableNoticeStyleFingerprint } from './stable-edit-notice';
import { planStableExpenseProjections } from './stable-expense-projection-plan';
import { readReleaseCRawLedgerSource } from './stable-expense-source';

type RawEnv=Env&{ISSUE348_ROUND_C_RAW_LEDGER_ENABLED?:string};
export type ReleaseCRawLedgerSelection={
  roundId:string;cJobId:string;pauseDigest:string;operationToken:string;leaseToken:string;grantDigest:string;externalFenceDigest:string;
};
type Selection=ReleaseCRawLedgerSelection;
type RequestPins=Pick<ReleaseCRawPauseEvidence,'round_id'|'c_job_id'|'raw_operation_token'|'raw_lease_token'|
  'raw_receipt_digest'|'raw_pause_digest'|'c_source_digest'|'raw_sheet_id'>;
type Scope=Pick<ReleaseCRawPauseEvidence,'c_source_revision'|'c_source_digest'|'raw_pacing_admitted_ms'|'raw_pacing_total_admissions'|
  'c_epoch_id'|'c_ready_digest'|'raw_receipt_digest'|'raw_pause_stamp'|'preimage_digest'>;
type History=RequestPins&{
  request_body:string;ledger_request_digest:string;ledger_dispatch_token:string|null;
};

const reconcile={outcome:'RECONCILE'} as const;
const projection='EXPENSE_RAW';
const paused='พักแก้ไฟล์';
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const hash=(values:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(values)).buffer);
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_integrity)';
const scopeKey=`a.round_id=? AND a.c_job_id=? AND a.raw_pause_digest=? AND a.raw_operation_token=? AND a.raw_lease_token=?`;
const authority=`FROM serial_pilot_release_c_raw_ledger_authority a WHERE a.spreadsheet_id=? AND a.ledger_worker=? AND a.ledger_writer=?
  AND a.c_expense_id=? AND a.c_trace_id=? AND a.notice_sheet_name=? AND a.daily_sheet_id=? AND a.daily_sheet_name=?
  AND a.raw_sheet_id=? AND a.raw_sheet_name=? AND a.detail_sheet_id=? AND a.detail_sheet_name=?
  AND ${scopeKey} AND a.ledger_grant_digest=? AND a.ledger_fence=? AND ${integrity}`;
const witness=`AND a.c_epoch_id=? AND a.c_source_revision=? AND a.c_source_digest=? AND a.c_ready_digest=? AND a.raw_receipt_digest=?
  AND a.raw_pause_stamp=? AND a.preimage_digest=? AND a.raw_pacing_admitted_ms=? AND a.raw_pacing_total_admissions=?`;
const fresh='a.ledger_prepare_token IS NULL';
const prepared=`EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_prepared_rows d WHERE d.round_id=a.round_id
  AND d.grant_digest=a.ledger_grant_digest AND d.prepare_token=? AND d.request_digest=?)`;
const unspent='NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_spends s WHERE s.round_id=a.round_id)';
const spent=`EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_spends s WHERE s.round_id=a.round_id
  AND s.prepare_token=? AND s.request_digest=? AND s.dispatch_token=?)`;

function selectionKey(request:Selection) {
  const {roundId,cJobId,pauseDigest,operationToken,leaseToken,grantDigest,externalFenceDigest}=request;
  if(![roundId,operationToken,leaseToken].every(value=>pilotUuid.test(value))||!isPilotJobId(cJobId,false)||
    ![pauseDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value)))return null;
  return [roundId,cJobId,pauseDigest,operationToken,leaseToken,grantDigest,externalFenceDigest] as const;
}

export function releaseCRawLedgerWriterDigest(email:string) {
  return hash(['MP348_RELEASE_C_RAW_LEDGER_WRITER_V1',email]);
}

export function releaseCRawLedgerRequestDigest(book:string,p:RequestPins,body:string) {
  return hash(['MP348_C_RAW_LEDGER_POST_V1',book,p.round_id,p.c_job_id,p.raw_operation_token,p.raw_lease_token,p.raw_receipt_digest,
    p.raw_pause_digest,p.c_source_digest,p.raw_sheet_id,':batchUpdate',body]);
}

/** Historical intent is inspectable under a replacement Worker but cannot be spent by it. */
export async function readReleaseCRawLedger(env:Env,selection:Selection,servedVersion:string) {
  const request={...selection},key=selectionKey(request),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true';
  if(!key||!book||!pilotUuid.test(servedVersion)||!stable())return reconcile;
  try {
    const row=await db.prepare(`SELECT a.round_id,a.c_job_id,a.raw_operation_token,a.raw_lease_token,a.raw_receipt_digest,
      a.raw_pause_digest,a.c_source_digest,a.raw_sheet_id,a.request_body,a.ledger_request_digest,s.dispatch_token AS ledger_dispatch_token
      FROM serial_pilot_release_c_raw_ledger_retained a
      LEFT JOIN serial_pilot_release_c_raw_ledger_spends s ON s.round_id=a.round_id AND s.prepare_token=a.ledger_prepare_token
        AND s.request_digest=a.ledger_request_digest AND s.started_at>=a.ledger_prepared_at AND s.started_at<a.ledger_grant_expires_at
        AND (a.ledger_grant_revoked_at IS NULL OR s.started_at<=a.ledger_grant_revoked_at)
      WHERE a.spreadsheet_id=? AND ${scopeKey} AND a.ledger_grant_digest=? AND a.ledger_fence=? AND ${integrity}`)
      .bind(book,...key).first<History>();
    return row&&await releaseCRawLedgerRequestDigest(book,row,row.request_body)===row.ledger_request_digest&&stable()?
      {outcome:'C_RAW_LEDGER_HISTORY',requestDigest:row.ledger_request_digest,
        evidence:row.ledger_dispatch_token?'DISPATCH_RECORDED':'PREPARED'} as const:reconcile;
  } catch {
    return reconcile;
  }
}

function rawGrid(snapshot:PublicationBatchSnapshot,rawSheetId:number,legacyTitle:string) {
  const index=snapshot.specs.findIndex(spec=>spec.sheetId===rawSheetId);
  const raw=snapshot.specs[index],legacy=snapshot.metadata.find(tab=>tab.title===legacyTitle);
  const combined=snapshot.specs.find(spec=>spec.sheetName==='V52_EXPENSE_RAW_ALL');
  if(!raw||!legacy||!combined)throw Error('C_RAW_LEDGER_GRID');
  return {rows:raw.rows,formula:snapshot.formula[index]!,effective:snapshot.effective[index]!,
    canAppend:combined.rows>=legacy.rowCount+raw.rows} satisfies ScopedLedgerGrid;
}

/** Scope owner must exclude other workbook writers through both reads and the single dispatch. */
export async function dispatchReleaseCRawLedger(env:RawEnv,job:SheetsSyncJob,selection:Selection) {
  try {
    const request={...selection},key=selectionKey(request),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    if(!key||!version||!pilotUuid.test(version)||!email||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email))return reconcile;
    const profile=captureReleaseBAdoptionProfile(env);
    if(!profile||env.ISSUE348_ROUND_C_RAW_LEDGER_ENABLED!=='true')return reconcile;
    const bound=await bindReleaseBLeaseScope(env,job);
    if(!bound)return reconcile;
    const stable=()=>bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===version&&env.ISSUE348_ROUND_C_RAW_LEDGER_ENABLED==='true';
    const [,,,...physical]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets,writer=await releaseCRawLedgerWriterDigest(email);
    const pins=[book,version,writer,...physical,...key];
    const scoped=await db.prepare(`SELECT a.c_source_revision,a.c_source_digest,a.c_epoch_id,a.c_ready_digest,a.raw_receipt_digest,
      a.raw_pause_stamp,a.preimage_digest,a.raw_pacing_admitted_ms,a.raw_pacing_total_admissions
      ${authority} AND ${fresh}`).bind(...pins).first<Scope>();
    if(!scoped||!stable())return reconcile;
    const p=await db.prepare(`SELECT a.* FROM serial_pilot_release_c_raw_pause_attached a WHERE a.spreadsheet_id=? AND ${scopeKey}
      AND a.raw_receipt_digest=? AND a.c_source_revision=? AND a.c_source_digest=? AND a.raw_pause_stamp=? AND a.preimage_digest=?
      AND ${integrity}`).bind(book,...key.slice(0,5),scoped.raw_receipt_digest,scoped.c_source_revision,scoped.c_source_digest,
        scoped.raw_pause_stamp,scoped.preimage_digest).first<ReleaseCRawPauseEvidence>();
    if(!p||!await verifyReleaseCRawPauseEvidence(book,{...request,rawReceiptDigest:p.raw_receipt_digest,
      grantDigest:p.raw_pause_observer_grant_digest,externalFenceDigest:p.raw_pause_observer_fence},p)||!stable())return reconcile;
    const [daily,raw]=[await assertContinuousDailyActivated(sheets),resolveCarrierLedgerTarget(sheets,projection)];
    if(daily?.sheetId!==p.daily_sheet_id||daily.sheet!==p.daily_sheet_name||p.notice_sheet_name!=='รายวัน'||
      raw.sheetId!==p.raw_sheet_id||raw.sheet!==p.raw_sheet_name||!stable())return reconcile;
    const args=[...pins,p.c_epoch_id,p.c_source_revision,p.c_source_digest,p.c_ready_digest,p.raw_receipt_digest,p.raw_pause_stamp,
      p.preimage_digest,p.raw_pacing_admitted_ms,p.raw_pacing_total_admissions];
    const allow=async(predicate:string,values:string[])=>stable()&&
      (await db.prepare(`SELECT 1 AS ok ${authority} ${witness} AND ${predicate}`).bind(...args,...values).first<{ok:number}>())?.ok===1&&stable();
    const readSource=()=>readReleaseCRawLedgerSource(sheets,job,p.raw_operation_token,{...request,worker:version,writer});
    const source=await readSource();
    if(!source||source.revision!==p.c_source_revision||source.digest!==p.c_source_digest||!stable())return reconcile;
    const budget=new ReviewRequestBudget(36,'invocation'),oauth=await createGoogleOAuthLease(sheets,budget,60000);
    const captured:{snapshot?:PublicationBatchSnapshot}={};
    const image=await proveReleaseCDailyPhysical(sheets,job,p,source,daily,{budget,oauth,stable,readSource,authorize:()=>allow(fresh,[])},
      {status:paused,stamp:p.raw_pause_stamp,verifyNoticeBeforeFinalPostimage:true,verifyRawAbsence:true,
        retainRawSnapshot:snapshot=>{captured.snapshot=snapshot;}});
    const before=captured.snapshot;
    if(!before||image!==p.preimage_digest||!stable())return reconcile;
    const grid=rawGrid(before,p.raw_sheet_id,sheets.SHEET_EXPENSE_RAW);
    const base:CarrierLedgerRow={projection,expenseId:job.entityKey,itemId:'',confirmedVersion:1,status:'CONFIRMED',
      cancelVersion:null,cancelledAt:'',values:planStableExpenseProjections(source).raw};
    const nonce=crypto.randomUUID().replaceAll('-',''),plan=await planScopedLedgerConfirmation(grid,raw.sheetId,base,nonce);
    const beforeDigest=await hash([before]);
    await authenticateCarrierLedgerSnapshot(sheets,grid,grid.rows,projection,raw.sheet,raw.sheetId);
    if(!stable()||!budget.reserveMutation())return reconcile;
    try {
      const token=crypto.randomUUID(),digest=await releaseCRawLedgerRequestDigest(book,p,plan.requestBody);
      oauth.tokenFor(sheets);
      if(!stable())return reconcile;
      const inserted=await db.prepare(`INSERT INTO serial_pilot_release_c_raw_ledger_preparations
        (round_id,grant_digest,prepare_token,spreadsheet_id,c_expense_id,c_source_digest,raw_sheet_id,raw_sheet_name,
         raw_operation_token,raw_lease_token,nonce,reservation_marker,marker,target_row,before_rows,write_mode,
         before_digest,grid_digest,payload_digest,request_body,request_digest,prepared_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,${now}) RETURNING prepare_token`)
        .bind(request.roundId,request.grantDigest,token,book,p.c_expense_id,p.c_source_digest,raw.sheetId,raw.sheet,
          p.raw_operation_token,p.raw_lease_token,nonce,plan.reservationMarker,plan.marker,plan.coordinates.row,grid.rows,
          plan.coordinates.mode,plan.beforeDigest,plan.gridDigest,plan.payloadDigest,plan.requestBody,digest).first<{prepare_token:string}>();
      if(inserted?.prepare_token!==token||!stable())return reconcile;
      const saved=await db.prepare(`SELECT d.request_body,d.grid_digest,d.target_row FROM serial_pilot_release_c_raw_ledger_preparations d
        JOIN serial_pilot_release_c_raw_ledger_prepared_rows active ON active.round_id=d.round_id AND active.prepare_token=d.prepare_token
          AND active.request_digest=d.request_digest WHERE d.round_id=? AND d.grant_digest=? AND d.prepare_token=? AND d.request_digest=?`)
        .bind(request.roundId,request.grantDigest,token,digest).first<{request_body:string;grid_digest:string;target_row:number}>();
      if(saved?.request_body!==plan.requestBody||saved.grid_digest!==plan.gridDigest||saved.target_row!==plan.coordinates.row||!stable())return reconcile;
      const oneUse=()=>allow(`${prepared} AND ${unspent}`,[token,digest]);
      await batchUpdateSpreadsheetWithReply(sheets,[plan.request],async()=>{
        const targetIds=[p.notice_sheet_id,p.daily_sheet_id,p.raw_sheet_id,p.detail_sheet_id];
        const targets=before.metadata.filter(tab=>targetIds.includes(tab.sheetId)||tab.title==='V52_EXPENSE_RAW_ALL'||
          tab.title===sheets.SHEET_EXPENSE_RAW).map(tab=>({sheetId:tab.sheetId,title:tab.title,rows:tab.rowCount,columns:tab.columnCount,
            ledger:tab.sheetId===p.raw_sheet_id||tab.sheetId===p.detail_sheet_id}));
        if(await stableNoticeStyleFingerprint(sheets,p.origin_notice_identity,paused,p.raw_pause_stamp,budget,true,
          p.notice_sheet_id,oneUse,oauth,targets)!==p.notice_style_digest||!stable())throw Error('C_RAW_LEDGER_PAUSE_DRIFT');
        const last=await capturePublicationBatchSnapshot(sheets,before.specs,budget,oauth,oneUse);
        if(await hash([last])!==beforeDigest||!stable())throw Error('C_RAW_LEDGER_GRID_DRIFT');
        const checked=await planScopedLedgerConfirmation(rawGrid(last,p.raw_sheet_id,sheets.SHEET_EXPENSE_RAW),raw.sheetId,base,nonce);
        if(checked.requestBody!==saved.request_body||checked.beforeDigest!==plan.beforeDigest||checked.gridDigest!==saved.grid_digest)
          throw Error('C_RAW_LEDGER_REQUEST_DRIFT');
        oauth.tokenFor(sheets);
        const dispatch=crypto.randomUUID();
        const consumed=await db.prepare(`INSERT INTO serial_pilot_release_c_raw_ledger_spends
          (round_id,prepare_token,dispatch_token,request_digest,started_at)
          VALUES (?,?,?,?,${now}) RETURNING dispatch_token`)
          .bind(request.roundId,token,dispatch,digest).first<{dispatch_token:string}>();
        if(consumed?.dispatch_token!==dispatch||!stable()||
          !await allow(`${prepared} AND ${spent}`,[token,digest,token,digest,dispatch]))throw Error('C_RAW_LEDGER_SPEND');
        oauth.tokenFor(sheets);
      },budget,oauth);
      return reconcile;
    } finally {
      budget.releaseMutation();
    }
  } catch {
    // An uncertain D1 or provider outcome is never write authority.
    return reconcile;
  }
}
