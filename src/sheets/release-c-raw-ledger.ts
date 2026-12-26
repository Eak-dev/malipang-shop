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
import { protectedBDailySpend } from './release-b-daily-proof';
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
type Scope=Pick<ReleaseCRawPauseEvidence,'posting_month'|'raw_lease_until'|'c_source_revision'|'c_source_digest'|'raw_pacing_admitted_ms'|'raw_pacing_total_admissions'|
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

// Project only the predecessor receipt chain and the physical proof inputs.
// Adding unrestricted lineage columns crosses the Workerd D1 result-width limit.
export function releaseCRawLedgerPauseColumns(alias:'p'|'a') {
  const names=`round_id spreadsheet_id incident_fingerprint c_job_id c_expense_id c_trace_id close_token c_claim_token c_epoch_id
    c_source_revision c_source_digest adoption_digest lease_token pause_digest c_pause_stamp origin_notice_identity notice_style_digest
    pacing_admitted_ms pacing_total_admissions posting_month notice_sheet_id notice_sheet_name daily_sheet_id daily_sheet_name
    raw_sheet_id raw_sheet_name detail_sheet_id detail_sheet_name daily_grant_digest daily_fence prepare_token dispatch_token
    request_body request_digest marker target_row before_rows before_columns blank_tail before_digest payload_digest journal_state
    proof_grant_digest proof_worker proof_reader proof_fence preimage_digest proof_digest
    c_ready_attempt_token c_ready_dispatch_token c_ready_status c_ready_stamp c_ready_request_body c_ready_request_digest
    c_ready_dispatch_grant_digest c_ready_dispatch_fence c_ready_observer_grant_digest c_ready_observer_fence
    c_ready_digest c_ready_verified_at c_ready_next_stage raw_grant_digest raw_worker raw_reader raw_fence
    raw_operation_token raw_lease_token raw_lease_until raw_admitted_at raw_pacing_limit raw_pacing_total_admissions
    raw_pacing_admitted_ms raw_receipt_digest raw_pause_attempt_token raw_pause_dispatch_token raw_pause_stamp
    raw_pause_request_body raw_pause_request_digest raw_pause_dispatch_grant_digest raw_pause_dispatch_fence
    raw_pause_observer_grant_digest raw_pause_observer_fence raw_pause_digest raw_pause_verified_at`;
  return names.split(/\s+/).map(field=>alias+'.'+field).join(',');
}
const pauseColumns=releaseCRawLedgerPauseColumns('a');

const fencedOrigin=`SELECT 1 AS ok FROM serial_pilot_release_c_after_b_adoptions adoption
  JOIN serial_pilot_release_c_raw_admissions raw ON raw.round_id=adoption.round_id AND raw.operation_token=? AND raw.lease_token=?
  JOIN serial_pilot_release_c_raw_pause_results r ON r.round_id=raw.round_id AND r.pause_digest=?
  JOIN serial_pilot_release_c_raw_pause_spent dispatch ON dispatch.round_id=r.round_id AND dispatch.attempt_token=r.attempt_token
    AND dispatch.dispatch_token=r.dispatch_token AND dispatch.raw_receipt_digest=raw.receipt_digest AND dispatch.dispatch_fence=?
  JOIN serial_pilot_release_c_raw_pause_grants observer ON observer.round_id=r.round_id AND observer.mode='OBSERVE'
    AND observer.grant_digest=r.observation_grant_digest AND observer.observer_attempt_token=r.attempt_token
    AND observer.external_fence_digest=? AND observer.raw_receipt_digest=raw.receipt_digest
  WHERE adoption.round_id=? AND adoption.c_job_id=?
    AND (adoption.park_bridge_digest IS NOT NULL OR EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_dispatches b
      WHERE b.round_id=adoption.round_id AND ${protectedBDailySpend}))`;
const requireOrigin=`SELECT CASE WHEN EXISTS(${fencedOrigin}) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`;
function originArgs(request:Selection){
  return [request.operationToken,request.leaseToken,request.pauseDigest,request.externalFenceDigest,request.externalFenceDigest,
    request.roundId,request.cJobId];
}
function productionScope(env:Env){
  return env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
}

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
  const production=productionScope(env);
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    productionScope(env)===production&&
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
    if(!row||production&&!(await db.prepare(fencedOrigin).bind(...originArgs(request)).first<{ok:number}>())?.ok)return reconcile;
    return await releaseCRawLedgerRequestDigest(book,row,row.request_body)===row.ledger_request_digest&&stable()?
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
    const production=productionScope(env),lineageArgs=originArgs(request);
    const stableProfile=()=>bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===version&&
      productionScope(env)===production&&env.ISSUE348_ROUND_C_RAW_LEDGER_ENABLED==='true';
    const [,,,...physical]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets,writer=await releaseCRawLedgerWriterDigest(email);
    const pins=[book,version,writer,...physical,...key];
    const scoped=await db.prepare(`SELECT a.posting_month,a.raw_lease_until,a.c_source_revision,a.c_source_digest,a.c_epoch_id,a.c_ready_digest,a.raw_receipt_digest,
      a.raw_pause_stamp,a.preimage_digest,a.raw_pacing_admitted_ms,a.raw_pacing_total_admissions
      ${authority} AND ${fresh}`).bind(...pins).first<Scope>();
    if(!scoped||!stableProfile())return reconcile;
    const lineage=async()=>!production||(await db.prepare(fencedOrigin).bind(...lineageArgs).first<{ok:number}>())?.ok===1;
    if(!await lineage()||!stableProfile())return reconcile;
    const grant=production?await db.prepare(`SELECT expires_at FROM serial_pilot_release_c_raw_ledger_grants
      WHERE round_id=? AND grant_digest=? AND operation_token=? AND lease_token=? AND pause_digest=?
        AND external_fence_digest=? AND revoked_at IS NULL AND expires_at>${now}`)
      .bind(request.roundId,request.grantDigest,request.operationToken,request.leaseToken,request.pauseDigest,request.externalFenceDigest)
      .first<{expires_at:string}>():null;
    const until=grant?Math.min(Date.parse(grant.expires_at),Date.parse(scoped.raw_lease_until)):NaN;
    const stable=()=>{
      const clock=Date.now();
      return stableProfile()&&(!production||(clock<until&&
        new Date(clock+7*60*60*1000).toISOString().slice(0,7)===scoped.posting_month));
    };
    if(!stable())return reconcile;
    const p=await db.prepare(`SELECT ${pauseColumns} FROM serial_pilot_release_c_raw_pause_attached a WHERE a.spreadsheet_id=? AND ${scopeKey}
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
    // Each physical permission is consumed only by an acknowledged, exact
    // receipt from this transaction. Never recover an ACK as write authority.
    const commit=async <T>(statement:D1PreparedStatement,predicate:string,values:string[])=>{
      if(!production)return statement.first<T>();
      const current=db.prepare(`WITH live AS MATERIALIZED (SELECT 1 ${authority} ${witness} AND ${predicate})
        SELECT CASE WHEN EXISTS(SELECT 1 FROM live) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`).bind(...args,...values);
      const results=await db.batch<T>([db.prepare(requireOrigin).bind(...lineageArgs),current,statement]);
      return results[2]?.results?.[0];
    };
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
      const save=db.prepare(`INSERT INTO serial_pilot_release_c_raw_ledger_preparations
        (round_id,grant_digest,prepare_token,spreadsheet_id,c_expense_id,c_source_digest,raw_sheet_id,raw_sheet_name,
         raw_operation_token,raw_lease_token,nonce,reservation_marker,marker,target_row,before_rows,write_mode,
         before_digest,grid_digest,payload_digest,request_body,request_digest,prepared_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,${now}) RETURNING prepare_token`)
        .bind(request.roundId,request.grantDigest,token,book,p.c_expense_id,p.c_source_digest,raw.sheetId,raw.sheet,
          p.raw_operation_token,p.raw_lease_token,nonce,plan.reservationMarker,plan.marker,plan.coordinates.row,grid.rows,
          plan.coordinates.mode,plan.beforeDigest,plan.gridDigest,plan.payloadDigest,plan.requestBody,digest);
      const inserted=await commit<{prepare_token:string}>(save,fresh,[]);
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
        const spend=db.prepare(`INSERT INTO serial_pilot_release_c_raw_ledger_spends
          (round_id,prepare_token,dispatch_token,request_digest,started_at)
          VALUES (?,?,?,?,${now}) RETURNING dispatch_token`)
          .bind(request.roundId,token,dispatch,digest);
        const consumed=await commit<{dispatch_token:string}>(spend,`${prepared} AND ${unspent}`,[token,digest]);
        if(consumed?.dispatch_token!==dispatch||!stable()||!await lineage()||
          !await allow(`${prepared} AND ${spent}`,[token,digest,token,digest,dispatch])||!stable())throw Error('C_RAW_LEDGER_SPEND');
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
