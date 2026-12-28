import { detailStageEnabled } from '../../scripts/issue348-detail-profile.cjs';
import { loadCRecurringDetailAdmissionOrigin } from './release-c-detail-recurring-continuation';
import { loadReleaseCRecurringDetailReadyCheckpoint } from './release-c-detail-recurring-ready';
import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { resolveCarrierLedgerTarget } from './atomic-expense-ledger-writer';
import { batchUpdateSpreadsheetWithReply } from './client';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { createGoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { loadReleaseCDetailReady, verifyReleaseCDetailPlan, type ReleaseCDetailPlanEvidence } from './release-c-detail-admission';
import { loadReleaseCRawProofPause, proveReleaseCRawPhysical } from './release-c-raw-proof';
import { loadSealedReleaseCDetailProof } from './release-c-detail-proof';
import { verifyReleaseCDetailReadyEvidence, type ReleaseCDetailReadyEvidence } from './release-c-detail-ready';
import { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeCompareAndSwapRequests, stableNoticeStyleFingerprint, stableNoticeTimestamp } from './stable-edit-notice';
import { planStableExpenseProjections } from './stable-expense-projection-plan';
import { readReleaseCRecurringDetailPauseSource } from './stable-expense-source';

type PauseEnv=Env&{ISSUE348_ROUND_C_DETAIL_RECURRING_PAUSE_ENABLED?:string};
type Mode='DISPATCH'|'OBSERVE';
export type ReleaseCRecurringDetailPauseSelection={
  roundId:string;cJobId:string;receiptDigest:string;planDigest:string;continuationDigest:string;operationToken:string;leaseToken:string;
  stageIndex:number;itemId:string;grantDigest:string;externalFenceDigest:string;
};
type Selection=ReleaseCRecurringDetailPauseSelection;
export type ReleaseCRecurringDetailScope=ReleaseCDetailPlanEvidence&{
  stage_index:number;item_id:string;admitted_at:string;pacing_total_admissions:number;incident_fingerprint:string;continuation_digest:string;
  origin_notice_identity:string;notice_style_digest:string;notice_sheet_id:number;base_ready_status:string;base_ready_stamp:string;
  first_operation_token:string;first_lease_token:string;prior_ready_digest:string;prior_proof_digest:string;prior_pause_digest:string;
  prior_operation_token:string;prior_lease_token:string;prior_stage_index:number;prior_item_id:string;prior_detail_preimage_digest:string;
};
type Scope=ReleaseCRecurringDetailScope;
type Intent={attempt_token:string;pause_stamp:string;request_body:string;request_digest:string};
type Spend=Intent&{dispatch_token:string;dispatch_grant_digest:string;dispatch_fence:string};
export type ReleaseCRecurringDetailPauseEvidence=Scope&{
  detail_pause_attempt_token:string;detail_pause_dispatch_token:string;detail_pause_stamp:string;detail_pause_request_body:string;
  detail_pause_request_digest:string;detail_pause_dispatch_grant_digest:string;detail_pause_dispatch_fence:string;
  detail_pause_observer_grant_digest:string;detail_pause_observer_fence:string;detail_pause_digest:string;detail_pause_verified_at:string;
};

const reconcile={outcome:'RECONCILE'} as const;
const paused='พักแก้ไฟล์';
const digest=/^[a-f0-9]{64}$/;
const itemIdPattern=/^item_[A-Za-z0-9_-]{1,128}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const hash=(values:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(values)).buffer);
const integrity='SELECT verified FROM serial_pilot_release_c_detail_recurring_pause_integrity';
const keyWhere=`a.round_id=? AND a.c_job_id=? AND a.receipt_digest=? AND a.plan_digest=? AND a.continuation_digest=? AND a.operation_token=? AND a.lease_token=?
  AND a.stage_index=? AND a.item_id=?`;
const authority=`FROM serial_pilot_release_c_detail_recurring_pause_authority a WHERE a.spreadsheet_id=? AND a.pause_worker=? AND a.pause_reader=?
  AND a.c_expense_id=? AND a.c_trace_id=? AND a.notice_sheet_name=? AND a.daily_sheet_id=? AND a.daily_sheet_name=?
  AND a.raw_sheet_id=? AND a.raw_sheet_name=? AND a.detail_sheet_id=? AND a.detail_sheet_name=?
  AND ${keyWhere} AND a.pause_grant_digest=? AND a.pause_fence=? AND a.mode=?`;
const witness=`AND a.incident_fingerprint=? AND a.c_epoch_id=? AND a.c_source_revision=? AND a.c_source_digest=?
  AND a.ready_digest=? AND a.base_ready_status=? AND a.base_ready_stamp=? AND a.raw_proof_digest=? AND a.prior_ready_digest=? AND a.prior_proof_digest=?
  AND a.origin_notice_identity=? AND a.notice_style_digest=? AND a.admitted_at=? AND a.pacing_total_admissions=? AND a.plan_json=?`;
const fresh='NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_pause_attempts t WHERE t.operation_token=a.operation_token)';
const original=`EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_pause_attempts t WHERE t.operation_token=a.operation_token
  AND t.grant_digest=a.pause_grant_digest AND t.attempt_token=? AND t.request_digest=?)`;
const spent=`EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_pause_spent s WHERE s.operation_token=a.operation_token
  AND s.round_id=a.round_id AND s.receipt_digest=a.receipt_digest AND s.plan_digest=a.plan_digest AND s.continuation_digest=a.continuation_digest AND s.lease_token=a.lease_token
  AND s.stage_index=a.stage_index AND s.item_id=a.item_id AND s.attempt_token=? AND s.dispatch_token=? AND s.request_digest=?)`;

function selectionKey(request:Selection) {
  const {roundId,cJobId,receiptDigest,planDigest,continuationDigest,operationToken,leaseToken,stageIndex,itemId,grantDigest,externalFenceDigest}=request;
  if(![roundId,operationToken,leaseToken].every(value=>pilotUuid.test(value))||!isPilotJobId(cJobId,false)||
    ![receiptDigest,planDigest,continuationDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value))||
    !Number.isInteger(stageIndex)||stageIndex<2||stageIndex>500||!itemIdPattern.test(itemId))return null;
  return [roundId,cJobId,receiptDigest,planDigest,continuationDigest,operationToken,leaseToken,stageIndex,itemId,grantDigest,externalFenceDigest] as const;
}

export function releaseCRecurringDetailPauseReaderDigest(email:string,mode:Mode) {
  return hash(['MP348_RELEASE_C_RECURRING_DETAIL_PAUSE_AUTHORITY_V1',mode,email]);
}

function requestsFor(p:Scope,stamp:string) {
  return stableNoticeCompareAndSwapRequests(p.notice_sheet_id,[p.base_ready_status,p.base_ready_stamp],[paused,stamp]);
}

function requestDigest(book:string,p:Scope,body:string) {
  return hash(['MP348_RELEASE_C_RECURRING_DETAIL_PAUSE_POST_V1',book,p.round_id,p.c_job_id,p.incident_fingerprint,p.c_epoch_id,p.c_source_revision,
    p.c_source_digest,p.ready_digest,p.raw_proof_digest,p.prior_ready_digest,p.prior_proof_digest,p.receipt_digest,p.plan_digest,p.continuation_digest,p.operation_token,p.lease_token,p.stage_index,
    p.item_id,p.origin_notice_identity,p.notice_style_digest,':batchUpdate',body]);
}

function observationDigest(book:string,request:Selection,p:Scope,s:Spend) {
  return hash(['MP348_RELEASE_C_RECURRING_DETAIL_PAUSE_V1',book,...selectionKey(request)!,p.c_epoch_id,p.ready_digest,p.raw_proof_digest,p.prior_ready_digest,p.prior_proof_digest,
    p.admitted_at,p.pacing_total_admissions,s.attempt_token,s.dispatch_token,s.dispatch_grant_digest,s.dispatch_fence,
    s.request_digest,paused,s.pause_stamp]);
}

export async function verifyRecurringDetailPauseIntent(book:string,p:Scope,i:Intent) {
  return pilotUuid.test(i.attempt_token)&&i.pause_stamp>p.base_ready_stamp&&
    JSON.stringify({requests:requestsFor(p,i.pause_stamp)})===i.request_body&&await requestDigest(book,p,i.request_body)===i.request_digest;
}

/** Authenticate the retained notice against the original recurring admission. */
export async function verifyReleaseCRecurringDetailPauseEvidence(book:string,request:Selection,p:ReleaseCRecurringDetailPauseEvidence) {
  if(!selectionKey(request)||book!==p.spreadsheet_id||p.round_id!==request.roundId||p.c_job_id!==request.cJobId||
    p.receipt_digest!==request.receiptDigest||p.plan_digest!==request.planDigest||p.continuation_digest!==request.continuationDigest||
    p.operation_token!==request.operationToken||p.lease_token!==request.leaseToken||p.stage_index!==request.stageIndex||p.item_id!==request.itemId)
    return false;
  const writer=request.grantDigest===p.detail_pause_dispatch_grant_digest&&request.externalFenceDigest===p.detail_pause_dispatch_fence;
  const observer=request.grantDigest===p.detail_pause_observer_grant_digest&&request.externalFenceDigest===p.detail_pause_observer_fence;
  if(!writer&&!observer)return false;
  const observed={...request,grantDigest:p.detail_pause_observer_grant_digest,externalFenceDigest:p.detail_pause_observer_fence};
  const s:Spend={attempt_token:p.detail_pause_attempt_token,dispatch_token:p.detail_pause_dispatch_token,pause_stamp:p.detail_pause_stamp,
    request_body:p.detail_pause_request_body,request_digest:p.detail_pause_request_digest,
    dispatch_grant_digest:p.detail_pause_dispatch_grant_digest,dispatch_fence:p.detail_pause_dispatch_fence};
  return pilotUuid.test(s.dispatch_token)&&await verifyRecurringDetailPauseIntent(book,p,s)&&await observationDigest(book,observed,p,s)===p.detail_pause_digest;
}

function receipt(p:ReleaseCRecurringDetailPauseEvidence) {
  return {successorJobId:p.c_job_id,stageIndex:p.stage_index,itemId:p.item_id,pauseDigest:p.detail_pause_digest,verifiedAt:p.detail_pause_verified_at};
}

const productionScope=(env:Env)=>env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
type Origin={sql:string;args:(string|number|null)[];fence:string};

export async function loadCRecurringDetailPauseOrigin(db:D1Database,book:string,p:ReleaseCRecurringDetailPauseEvidence,live:boolean){
  const parent=await loadCRecurringDetailAdmissionOrigin(db,book,p,live);
  if(!parent||!p.operation_token||!p.lease_token||p.detail_pause_dispatch_fence!==parent.fence||p.detail_pause_observer_fence!==parent.fence)return null;
  const request={roundId:p.round_id,cJobId:p.c_job_id,receiptDigest:p.receipt_digest,planDigest:p.plan_digest,
    continuationDigest:p.continuation_digest,operationToken:p.operation_token,leaseToken:p.lease_token,stageIndex:p.stage_index,
    itemId:p.item_id,grantDigest:p.detail_pause_observer_grant_digest,externalFenceDigest:parent.fence};
  if(!await verifyReleaseCRecurringDetailPauseEvidence(book,request,p))return null;
  // 0113 consumes 88 bindings. Pass this immutable tuple as one bound value
  // to leave room for later guarded D1 statements without changing any pin.
  const pins=JSON.stringify([p.round_id,p.operation_token,p.lease_token,p.stage_index,p.item_id,p.continuation_digest,p.plan_digest,
    p.receipt_digest,p.detail_pause_digest,p.detail_pause_request_digest,p.detail_pause_attempt_token,p.detail_pause_dispatch_token,
    p.detail_pause_dispatch_grant_digest,parent.fence,p.detail_pause_observer_grant_digest,parent.fence]);
  const sql=`WITH admitted AS MATERIALIZED (${parent.sql}), proof_pins AS MATERIALIZED (SELECT ? AS tuple)
    SELECT 1 AS ok FROM admitted CROSS JOIN proof_pins v CROSS JOIN serial_pilot_release_c_detail_recurring_pause_results r
    JOIN serial_pilot_release_c_detail_recurring_pause_spent s ON s.operation_token=r.operation_token
      AND s.attempt_token=r.attempt_token AND s.dispatch_token=r.dispatch_token AND s.started_at<=r.verified_at
    JOIN serial_pilot_release_c_detail_recurring_pause_grants observer ON observer.grant_digest=r.observation_grant_digest
      AND observer.operation_token=r.operation_token AND observer.mode='OBSERVE' AND observer.observer_attempt_token=s.attempt_token
      AND observer.round_id=s.round_id AND observer.lease_token=s.lease_token AND observer.item_id=s.item_id
      AND observer.stage_index=s.stage_index AND observer.plan_digest=s.plan_digest AND observer.receipt_digest=s.receipt_digest
      AND observer.continuation_digest=s.continuation_digest AND observer.approved_at<=r.verified_at AND r.verified_at<observer.expires_at
      AND (observer.revoked_at IS NULL OR r.verified_at<=observer.revoked_at)
      AND (s.dispatch_revoked_at<=observer.approved_at OR s.dispatch_expires_at<=observer.approved_at)
    WHERE s.round_id=json_extract(v.tuple,'$[0]')
      AND s.operation_token=json_extract(v.tuple,'$[1]')
      AND s.lease_token=json_extract(v.tuple,'$[2]')
      AND s.stage_index=json_extract(v.tuple,'$[3]')
      AND s.item_id=json_extract(v.tuple,'$[4]')
      AND s.continuation_digest=json_extract(v.tuple,'$[5]')
      AND s.plan_digest=json_extract(v.tuple,'$[6]')
      AND s.receipt_digest=json_extract(v.tuple,'$[7]')
      AND r.pause_digest=json_extract(v.tuple,'$[8]')
      AND s.request_digest=json_extract(v.tuple,'$[9]')
      AND s.attempt_token=json_extract(v.tuple,'$[10]')
      AND s.dispatch_token=json_extract(v.tuple,'$[11]')
      AND s.dispatch_grant_digest=json_extract(v.tuple,'$[12]')
      AND s.dispatch_fence=json_extract(v.tuple,'$[13]')
      AND observer.grant_digest=json_extract(v.tuple,'$[14]')
      AND observer.external_fence_digest=json_extract(v.tuple,'$[15]')
      ${live?`AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_pause_grants active
        WHERE active.operation_token=r.operation_token AND active.revoked_at IS NULL AND active.expires_at>${now})`:''}`;
  const args=[...parent.args,pins];
  return {sql,args,fence:parent.fence,priorReady:parent.priorReady,priorProof:parent.priorProof,rawReady:parent.rawReady};
}

// Keep the live prefix and exact schema comparisons in the same D1 batch
// without forcing Workerd to combine their expression trees.
async function checkedPauseRow<T extends object>(db:D1Database,query:D1PreparedStatement,origin?:Origin):Promise<T|null> {
  const [value,schema,prior]=await db.batch<T|{verified:number}|{ok:number}>([query,db.prepare(integrity),
    ...(origin?[db.prepare(origin.sql).bind(...origin.args)]:[])]);
  if(origin&&(!prior?.success||prior.results?.length!==1||!('ok' in prior.results[0]!)||prior.results[0]!.ok!==1))return null;
  const proof=schema?.results?.[0];
  return value?.success&&value.results?.length===1&&schema?.success&&proof&&'verified' in proof&&proof.verified===1?value.results[0] as T:null;
}

function loadHistory(db:D1Database,book:string,key:NonNullable<ReturnType<typeof selectionKey>>,attached=false) {
  const relation=attached?'serial_pilot_release_c_detail_recurring_pause_attached':'serial_pilot_release_c_detail_recurring_pause_positive';
  const observer='a.detail_pause_observer_grant_digest=? AND a.detail_pause_observer_fence=?';
  return checkedPauseRow<ReleaseCRecurringDetailPauseEvidence>(db,db.prepare(`SELECT a.* FROM ${relation} a WHERE a.spreadsheet_id=? AND ${keyWhere}
    AND (${attached?observer:`(${observer}) OR (a.detail_pause_dispatch_grant_digest=? AND a.detail_pause_dispatch_fence=?)`})`)
    .bind(book,...key,...(attached?[]:[key[9],key[10]])));
}

/** Authenticate the inherited RAW plan and the exact preceding READY. */
export async function loadReleaseCRecurringDetailPhysical(sheets:Env,p:Scope,stable:()=>boolean,
  origin?:Pick<NonNullable<Awaited<ReturnType<typeof loadCRecurringDetailAdmissionOrigin>>>,'priorReady'|'priorProof'|'rawReady'>) {
  const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets;
  const ready=origin?.rawReady??await loadReleaseCDetailReady(db,book,{roundId:p.round_id,cJobId:p.c_job_id,readyDigest:p.ready_digest,
    rawOperationToken:p.raw_operation_token,rawLeaseToken:p.raw_lease_token});
  const ordered=ready&&await verifyReleaseCDetailPlan(book,{...p,operation_token:p.first_operation_token,
    lease_token:p.first_lease_token,next_stage:'DETAIL'},ready);
  if(!ready||!ordered||ordered[p.stage_index-1]!==p.item_id||ordered[p.prior_stage_index-1]!==p.prior_item_id||
    p.prior_stage_index+1!==p.stage_index||p.notice_sheet_id!==ready.notice_sheet_id||!stable())return null;
  const old={roundId:p.round_id,cJobId:p.c_job_id,receiptDigest:p.receipt_digest,planDigest:p.plan_digest,pauseDigest:p.prior_pause_digest,
    proofDigest:p.prior_proof_digest,operationToken:p.prior_operation_token,leaseToken:p.prior_lease_token,stageIndex:p.prior_stage_index,itemId:p.prior_item_id};
  if(p.prior_stage_index===1){
    const proof=origin?.priorProof??await loadSealedReleaseCDetailProof(db,book,old);
    const previous=origin?.priorReady??await db.prepare(`SELECT a.* FROM serial_pilot_release_c_detail_ready_positive a WHERE a.spreadsheet_id=? AND a.round_id=?
      AND a.operation_token=? AND a.lease_token=? AND a.detail_ready_digest=? AND a.detail_proof_digest=? AND a.stage_index=? AND a.first_item_id=?`)
      .bind(book,p.round_id,p.prior_operation_token,p.prior_lease_token,p.prior_ready_digest,p.prior_proof_digest,
        p.prior_stage_index,p.prior_item_id).first<ReleaseCDetailReadyEvidence>();
    if(!proof||proof.detail_preimage_digest!==p.prior_detail_preimage_digest||!previous||previous.detail_ready_digest!==p.prior_ready_digest||previous.detail_ready_status!==p.base_ready_status||
      previous.detail_ready_stamp!==p.base_ready_stamp||!await verifyReleaseCDetailReadyEvidence(book,{...old,
        grantDigest:previous.detail_ready_observer_grant_digest,externalFenceDigest:previous.detail_ready_observer_fence},previous,proof)||
      !stable())return null;
  }else{
    const prior=await loadReleaseCRecurringDetailReadyCheckpoint(db,book,{...old,continuationDigest:p.continuation_digest,
      readyDigest:p.prior_ready_digest});
    if(!prior||prior.proof.detail_preimage_digest!==p.prior_detail_preimage_digest||prior.ready.detail_ready_status!==p.base_ready_status||
      prior.ready.detail_ready_stamp!==p.base_ready_stamp||prior.ready.next_stage!=='DETAIL'||
      prior.ready.next_stage_index!==p.stage_index||prior.ready.next_item_id!==p.item_id||!stable())return null;
  }
  const parent=await loadReleaseCRawProofPause(db,book,ready,true);
  const target=await assertContinuousDailyActivated(sheets),raw=resolveCarrierLedgerTarget(sheets,'EXPENSE_RAW'),detail=resolveCarrierLedgerTarget(sheets,'DETAIL');
  if(!parent||target?.sheetId!==ready.daily_sheet_id||target.sheet!==ready.daily_sheet_name||ready.notice_sheet_name!=='รายวัน'||
    raw.sheetId!==ready.raw_sheet_id||raw.sheet!==ready.raw_sheet_name||detail.sheetId!==ready.detail_sheet_id||
    detail.sheet!==ready.detail_sheet_name||!stable())return null;
  return {ready,ordered,parent,target,detail};
}

/** A retained receipt may be read after replacement without granting control of the claim. */
export async function readReleaseCRecurringDetailPause(env:Env,selection:Selection,servedVersion:string) {
  const request={...selection},key=selectionKey(request),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env,production=productionScope(env);
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&env.ISSUE348_ROUND_READ_ENABLED==='true'&&productionScope(env)===production;
  if(!book||!key||!pilotUuid.test(servedVersion)||!stable())return reconcile;
  try {
    const p=await loadHistory(db,book,key);
    if(!p)return reconcile;
    if(production){
      const origin=await loadCRecurringDetailPauseOrigin(db,book,p,false);
      if(!origin||origin.fence!==request.externalFenceDigest||
        !(await db.prepare(origin.sql).bind(...origin.args).first<{ok:number}>())?.ok||!stable())return reconcile;
      return {outcome:'C_RECURRING_DETAIL_PAUSE_HISTORY',...receipt(p)} as const;
    }
    return await verifyReleaseCRecurringDetailPauseEvidence(book,request,p)&&stable()?
      {outcome:'C_RECURRING_DETAIL_PAUSE_HISTORY',...receipt(p)} as const:reconcile;
  } catch {
    return reconcile;
  }
}

/** The external writer fence covers both notice-cell predicates and the final grouped read. */
export async function transitionReleaseCRecurringDetailPause(env:PauseEnv,job:SheetsSyncJob,selection:Selection,mode:Mode) {
  try {
    const request={...selection},key=selectionKey(request),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    if(!key||!version||!pilotUuid.test(version)||!email||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email)||
      (mode!=='DISPATCH'&&mode!=='OBSERVE'))return reconcile;
    const profile=captureReleaseBAdoptionProfile(env);
    if(!profile||!detailStageEnabled(env, 'ISSUE348_ROUND_C_DETAIL_RECURRING_PAUSE_ENABLED'))return reconcile;
    const bound=await bindReleaseBLeaseScope(env,job);
    if(!bound)return reconcile;
    const production=productionScope(env);
    const unchanged=()=>bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===version&&env.GOOGLE_SERVICE_ACCOUNT_EMAIL===email&&detailStageEnabled(env, 'ISSUE348_ROUND_C_DETAIL_RECURRING_PAUSE_ENABLED')&&productionScope(env)===production;
    const [,,,...physical]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:49,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets,reader=await releaseCRecurringDetailPauseReaderDigest(email,mode);
    const pins=[book,version,reader,...physical,...key,mode];
    const origin=production?await loadCRecurringDetailAdmissionOrigin(db,book,{round_id:request.roundId,
      continuation_digest:request.continuationDigest,operation_token:request.operationToken,lease_token:request.leaseToken,
      stage_index:request.stageIndex,item_id:request.itemId},true):null;
    if(production&&(!origin||origin.fence!==request.externalFenceDigest))return reconcile;
    const p=await checkedPauseRow<Scope&{observer_attempt_token:string|null;posting_month:string;lease_until:string;grant_expires_at:string}>(db,db.prepare(
      `SELECT a.*,(SELECT expires_at FROM serial_pilot_release_c_detail_recurring_pause_grants WHERE grant_digest=a.pause_grant_digest) AS grant_expires_at ${authority} ${mode==='DISPATCH'?`AND ${fresh}`:''}`).bind(...pins),origin??undefined);
    if(!p||!unchanged())return reconcile;
    const until=Date.parse(p.grant_expires_at);
    const stable=()=>{
      const at=Date.now();
      return unchanged()&&(!production||at<until&&new Date(at+7*3600000).toISOString().slice(0,7)===p.posting_month&&
        (mode==='OBSERVE'||at<Date.parse(p.lease_until)));
    };
    if(!stable())return reconcile;
    const context=await loadReleaseCRecurringDetailPhysical(sheets,p,stable,origin??undefined);
    if(!context||!stable())return reconcile;
    const {ready,ordered,parent,target}=context;
    const args=[...pins,p.incident_fingerprint,p.c_epoch_id,p.c_source_revision,p.c_source_digest,p.ready_digest,p.base_ready_status,
      p.base_ready_stamp,p.raw_proof_digest,p.prior_ready_digest,p.prior_proof_digest,p.origin_notice_identity,p.notice_style_digest,p.admitted_at,p.pacing_total_admissions,p.plan_json];
    const allow=async(predicate:string,values:string[])=>stable()&&
      (await checkedPauseRow<{ok:number}>(db,db.prepare(`SELECT 1 AS ok ${authority} ${witness} AND ${predicate}`).bind(...args,...values),origin??undefined))?.ok===1&&stable();

    // Keep each evidence mutation atomic with prior authority. A failed D1
    // batch or a lost spend ACK can never confer permission to call Sheets.
    async function commit<T extends object>(statement:D1PreparedStatement,postcondition?:D1PreparedStatement){
      if(!production)return statement.first<T>();
      if(!origin||!stable())return null;
      const guard=db.prepare(`WITH predecessor AS MATERIALIZED (${origin.sql})
        SELECT CASE WHEN EXISTS(SELECT 1 FROM predecessor) AND ?=strftime('%Y-%m','now','+7 hours')
          THEN 1 ELSE json_extract('invalid-json','$') END AS ok`).bind(...origin.args,p!.posting_month);
      // Spend and prove the exact changed authority in one D1 transaction.
      // A missing postcondition suppresses the provider call even after commit.
      const result=await db.batch<T|{ok:number}|{verified:number}>([guard,statement,
        ...(postcondition?[postcondition,db.prepare(integrity),db.prepare(origin.sql).bind(...origin.args)]:[])]);
      if(postcondition){
        const post=result[2]?.results,proof=result[3]?.results?.[0],prior=result[4]?.results;
        if(post?.length!==1||!('ok' in post[0]!)||post[0]!.ok!==1||!proof||!('verified' in proof)||proof.verified!==1||
          prior?.length!==1||!('ok' in prior[0]!)||prior[0]!.ok!==1)return null;
      }
      return result[1]?.results?.[0] as T|undefined;
    }
    const readSource=()=>readReleaseCRecurringDetailPauseSource(sheets,job,request.operationToken,{...request,worker:version,reader,mode});
    const budget=new ReviewRequestBudget(34,'invocation'),oauth=await createGoogleOAuthLease(sheets,budget,60_000);
    const prove=async(status:string,stamp:string,predicate:string,values:string[])=>{
      const source=await readSource();
      if(!source||source.revision!==p.c_source_revision||source.digest!==p.c_source_digest||!stable())return false;
      const current=planStableExpenseProjections(source).details.map(item=>item.itemId);
      if(JSON.stringify(current)!==p.plan_json)return false;
      const image=await proveReleaseCRawPhysical(sheets,job,ready,parent,source,target,{budget,oauth,stable,readSource,
        authorize:()=>allow(predicate,values)},{status,stamp},ordered,undefined,{completedPrefix:p.stage_index-1});
      return image===ready.raw_preimage_digest&&stable();
    };

    if(mode==='OBSERVE'){
      const s=await db.prepare(`SELECT * FROM serial_pilot_release_c_detail_recurring_pause_spent WHERE operation_token=? AND attempt_token=?`)
        .bind(request.operationToken,p.observer_attempt_token).first<Spend>();
      if(!s||production&&s.dispatch_fence!==request.externalFenceDigest||!await verifyRecurringDetailPauseIntent(book,p,s)||!await prove(paused,s.pause_stamp,`a.observer_attempt_token=? AND ${spent}`,
        [s.attempt_token,s.attempt_token,s.dispatch_token,s.request_digest]))return reconcile;
      const observed=await observationDigest(book,request,p,s);
      oauth.tokenFor(sheets);
      if(!stable())return reconcile;
      try {
        await commit(db.prepare(`INSERT INTO serial_pilot_release_c_detail_recurring_pause_results
          (operation_token,attempt_token,dispatch_token,observation_grant_digest,pause_digest,verified_at)
          VALUES (?,?,?,?,?,${now}) RETURNING pause_digest`)
          .bind(request.operationToken,s.attempt_token,s.dispatch_token,request.grantDigest,observed));
      } catch { /* Accept only the exact positively observed attachment on readback. */ }
      const applied=await loadHistory(db,book,key,true);
      return applied?.detail_pause_digest===observed&&await verifyReleaseCRecurringDetailPauseEvidence(book,request,applied)&&stable()?
        {outcome:'C_RECURRING_DETAIL_PAUSE_RECORDED',stage:'DETAIL',...receipt(applied)} as const:reconcile;
    }

    if(await stableNoticeStyleFingerprint(sheets,p.origin_notice_identity,p.base_ready_status,p.base_ready_stamp,budget,true,p.notice_sheet_id,
      ()=>allow(fresh,[]),oauth)!==p.notice_style_digest||!stable()||!budget.reserveMutation())return reconcile;
    try {
      const stamp=stableNoticeTimestamp();
      if(stamp<=p.base_ready_stamp)return reconcile;
      const requests=requestsFor(p,stamp),body=JSON.stringify({requests}),digest=await requestDigest(book,p,body);
      const attempt=crypto.randomUUID(),dispatch=crypto.randomUUID();
      if(!stable())return reconcile;
      const saved=await commit<{attempt_token:string}>(db.prepare(`INSERT INTO serial_pilot_release_c_detail_recurring_pause_attempts
        (operation_token,grant_digest,attempt_token,pause_stamp,request_body,request_digest,prepared_at)
        VALUES (?,?,?,?,?,?,${now}) RETURNING attempt_token`)
        .bind(request.operationToken,request.grantDigest,attempt,stamp,body,digest));
      if(saved?.attempt_token!==attempt||!stable())return reconcile;
      const spend=db.prepare(`INSERT INTO serial_pilot_release_c_detail_recurring_pause_spends
        (operation_token,attempt_token,dispatch_token,request_digest,started_at)
        VALUES (?,?,?,?,${now}) RETURNING dispatch_token`).bind(request.operationToken,attempt,dispatch,digest);
      await batchUpdateSpreadsheetWithReply(sheets,requests,async()=>{
        if(!await prove(p.base_ready_status,p.base_ready_stamp,original,[attempt,digest]))throw Error('C_RECURRING_DETAIL_PAUSE_PREIMAGE');
        oauth.tokenFor(sheets);
        const spentPins=[attempt,digest,attempt,dispatch,digest];
        const afterSpend=production?db.prepare(`SELECT 1 AS ok ${authority} ${witness} AND ${original} AND ${spent}`)
          .bind(...args,...spentPins):undefined;
        if(!stable()||(await commit<{dispatch_token:string}>(spend,afterSpend))?.dispatch_token!==dispatch||!stable()||
          !production&&!await allow(`${original} AND ${spent}`,spentPins))throw Error('C_RECURRING_DETAIL_PAUSE_SPEND');
        oauth.tokenFor(sheets);
      },budget,oauth);
      return reconcile;
    } finally {
      budget.releaseMutation();
    }
  } catch {
    return reconcile;
  }
}
