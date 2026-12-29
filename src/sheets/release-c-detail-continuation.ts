import { detailStageEnabled } from '../../scripts/issue348-detail-profile.cjs';
import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { createGoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { verifyReleaseCDetailPauseEvidence, type ReleaseCDetailPauseEvidence } from './release-c-detail-pause';
import { loadReleaseCDetailPhysical, loadSealedReleaseCDetailProof, proveReleaseCDetailPhysical,
  verifyReleaseCDetailProofEvidence, type ReleaseCDetailProofEvidence } from './release-c-detail-proof';
import type { ReleaseCRawReadyEvidence } from './release-c-raw-ready';
import { loadCDetailReadyOrigin, verifyReleaseCDetailReadyEvidence, type ReleaseCDetailReadyEvidence } from './release-c-detail-ready';
import { ReviewRequestBudget } from './review-request-budget';
import { readReleaseCDetailContinuationSource } from './stable-expense-source';

type ContinuationEnv=Env&{ISSUE348_ROUND_C_DETAIL_CONTINUATION_ENABLED?:string};
export type ReleaseCDetailContinuationSelection={
  roundId:string;cJobId:string;receiptDigest:string;planDigest:string;priorReadyDigest:string;priorProofDigest:string;
  priorOperationToken:string;priorLeaseToken:string;priorStageIndex:number;priorItemId:string;grantDigest:string;externalFenceDigest:string;
};
type Selection=ReleaseCDetailContinuationSelection;
type Next={
  disposition:'DETAIL'|'FINAL';next_stage_index:number|null;next_item_id:string|null;
  next_operation_token:string|null;next_lease_token:string|null;pacing_limit:number|null;
};
type SourcePins={
  c_epoch_id:string;c_source_revision:number;c_source_digest:string;prior_admitted_at:string;
  prior_lease_until:string;prior_pacing_total_admissions:number;
};
type Scope=SourcePins&Pick<Next,'disposition'|'next_stage_index'|'next_item_id'>&{
  detail_pause_digest:string;detail_preimage_digest:string;ready_status:string;ready_stamp:string;
};
type Receipt=SourcePins&Next&{
  admission_token:string;continuation_digest:string;recorded_at:string;next_lease_until:string|null;
  continuation_worker:string;continuation_reader:string;continuation_revoked_at:string|null;continuation_expires_at:string;
};

const reconcile={outcome:'RECONCILE'} as const;
const digest=/^[a-f0-9]{64}$/;
const itemPattern=/^item_[A-Za-z0-9_-]{1,128}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_integrity)';
const priorWhere=`a.round_id=? AND a.c_job_id=? AND a.receipt_digest=? AND a.plan_digest=? AND a.prior_ready_digest=?
  AND a.detail_proof_digest=? AND a.operation_token=? AND a.lease_token=? AND a.stage_index=? AND a.first_item_id=?`;
const authority=`FROM serial_pilot_release_c_detail_continuation_authority a WHERE a.spreadsheet_id=? AND a.continuation_worker=?
  AND a.continuation_reader=? AND a.c_expense_id=? AND a.c_trace_id=? AND a.notice_sheet_name=? AND a.daily_sheet_id=? AND a.daily_sheet_name=?
  AND a.raw_sheet_id=? AND a.raw_sheet_name=? AND a.detail_sheet_id=? AND a.detail_sheet_name=? AND ${priorWhere}
  AND a.continuation_grant_digest=? AND a.continuation_fence=? AND ${integrity}`;
const witness=`AND a.c_epoch_id=? AND a.c_source_revision=? AND a.c_source_digest=? AND a.admitted_at=?
  AND a.lease_until=? AND a.pacing_total_admissions=? AND a.detail_pause_digest=? AND a.detail_preimage_digest=?
  AND a.ready_status=? AND a.ready_stamp=? AND a.disposition=? AND a.next_stage_index IS ? AND a.next_item_id IS ?`;
const historyKey=`r.round_id=? AND r.c_job_id=? AND r.receipt_digest=? AND r.plan_digest=? AND r.prior_ready_digest=?
  AND r.prior_proof_digest=? AND r.prior_operation_token=? AND r.prior_lease_token=? AND r.prior_stage_index=? AND r.prior_item_id=?
  AND r.grant_digest=? AND r.continuation_fence=?`;
const receiptFields=`r.c_epoch_id,r.c_source_revision,r.c_source_digest,r.prior_admitted_at,r.prior_lease_until,r.prior_pacing_total_admissions,
  r.disposition,r.next_stage_index,r.next_item_id,r.next_operation_token,r.next_lease_token,r.next_lease_until,r.pacing_limit,r.admission_token,
  r.continuation_digest,r.recorded_at,r.continuation_worker,r.continuation_reader,r.continuation_revoked_at,r.continuation_expires_at`;

function selectionKey(request:Selection) {
  const {roundId,cJobId,receiptDigest,planDigest,priorReadyDigest,priorProofDigest,priorOperationToken,priorLeaseToken,
    priorStageIndex,priorItemId,grantDigest,externalFenceDigest}=request;
  if(![roundId,priorOperationToken,priorLeaseToken].every(value=>pilotUuid.test(value))||!isPilotJobId(cJobId,false)||
    ![receiptDigest,planDigest,priorReadyDigest,priorProofDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value))||
    !Number.isInteger(priorStageIndex)||priorStageIndex<1||priorStageIndex>500||!itemPattern.test(priorItemId))return null;
  return [roundId,cJobId,receiptDigest,planDigest,priorReadyDigest,priorProofDigest,priorOperationToken,priorLeaseToken,
    priorStageIndex,priorItemId,grantDigest,externalFenceDigest] as const;
}

const hash=(values:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(values)).buffer);

export function releaseCDetailContinuationReaderDigest(email:string) {
  return hash(['MP348_RELEASE_C_DETAIL_CONTINUATION_AUTHORITY_V1',email]);
}

function continuationDigest(book:string,key:NonNullable<ReturnType<typeof selectionKey>>,p:SourcePins,
  n:Next,receiptToken:string,worker:string,reader:string) {
  return hash(['MP348_RELEASE_C_DETAIL_CONTINUATION_V1',book,...key,p.c_epoch_id,p.c_source_revision,p.c_source_digest,
    p.prior_admitted_at,p.prior_lease_until,p.prior_pacing_total_admissions,n.disposition,n.next_stage_index,n.next_item_id,
    n.next_operation_token,n.next_lease_token,n.pacing_limit,receiptToken,worker,reader]);
}

function summary(r:Receipt) {
  return {continuationDigest:r.continuation_digest,disposition:r.disposition,recordedAt:r.recorded_at,
    stageIndex:r.next_stage_index,itemId:r.next_item_id};
}

function historyStatement(db:D1Database,book:string,key:NonNullable<ReturnType<typeof selectionKey>>) {
  return db.prepare(`SELECT ${receiptFields} FROM serial_pilot_release_c_detail_continuation_receipts r
    WHERE r.spreadsheet_id=? AND ${historyKey} AND ${integrity}`).bind(book,...key);
}

async function verifyReceipt(book:string,key:NonNullable<ReturnType<typeof selectionKey>>,r:Receipt) {
  return pilotUuid.test(r.admission_token)&&pilotUuid.test(r.continuation_worker)&&digest.test(r.continuation_reader)&&
    await continuationDigest(book,key,r,r,r.admission_token,r.continuation_worker,r.continuation_reader)===r.continuation_digest;
}

const productionScope=(env:Env)=>env.APP_ENV==='production'||env.RUNTIME_MODE==='production';

export async function verifyCDetailContinuationReceipt(book:string,selection:Selection,row:Receipt) {
  const key=selectionKey(selection);
  return !!key&&await verifyReceipt(book,key,row);
}

type Handoff=Receipt&{
  round_id:string;c_job_id:string;receipt_digest:string;plan_digest:string;prior_ready_digest:string;prior_proof_digest:string;
  prior_operation_token:string;prior_lease_token:string;prior_stage_index:number;prior_item_id:string;grant_digest:string;
  continuation_fence:string;
};

// The immutable first-item chain can be read in one D1 snapshot. Keep each
// catalogue check in a separate statement to bound the Workerd expression tree.
async function readFirstDetailHistory(db:D1Database,book:string,roundId:string,continuation:string){
  const anchor=db.prepare(`SELECT * FROM serial_pilot_release_c_detail_continuation_receipts
    WHERE round_id=? AND spreadsheet_id=? AND continuation_digest=? AND prior_stage_index=1 AND ${integrity}`)
    .bind(roundId,book,continuation);
  // A first-only adapter falls back to sequential reads through the
  // same predecessor verifiers below.
  if(typeof db.batch!=='function')return {receipt:await anchor.first<Handoff>()};
  const item=(relation:string,clause:string)=>db.prepare(`SELECT a.* FROM serial_pilot_release_c_detail_${relation} a
    JOIN serial_pilot_release_c_detail_continuations n ON n.round_id=a.round_id
      AND n.receipt_digest=a.receipt_digest AND n.plan_digest=a.plan_digest AND n.prior_operation_token=a.operation_token
      AND n.prior_lease_token=a.lease_token AND n.prior_stage_index=a.stage_index AND n.prior_item_id=a.first_item_id
    WHERE a.spreadsheet_id=? AND a.round_id=? AND n.continuation_digest=? AND n.prior_stage_index=1 AND ${clause} LIMIT 2`)
    .bind(book,roundId,continuation);
  const rows=await db.batch([anchor,
    item('ready_positive','n.prior_ready_digest=a.detail_ready_digest AND n.prior_proof_digest=a.detail_proof_digest'),
    item('proof_positive','n.prior_proof_digest=a.detail_proof_digest AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_proof_integrity)'),
    item('pause_positive','EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_proof_integrity)'),
    db.prepare(`SELECT a.* FROM serial_pilot_release_c_raw_ready_positive a WHERE a.spreadsheet_id=? AND a.round_id=?
      AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_admission_integrity) LIMIT 2`).bind(book,roundId)]);
  if(rows.length!==5||rows.some(row=>!row.success||row.results?.length!==1))return null;
  return {receipt:rows[0]!.results![0] as Handoff,ready:rows[1]!.results![0] as ReleaseCDetailReadyEvidence,
    proof:rows[2]!.results![0] as ReleaseCDetailProofEvidence,pause:rows[3]!.results![0] as ReleaseCDetailPauseEvidence,
    raw:rows[4]!.results![0] as ReleaseCRawReadyEvidence};
}

/** A later ordinal must still identify the original, spent, release-scoped handoff. */
export async function loadCDetailContinuationOrigin(db:D1Database,book:string,cursor:{round_id:string;continuation_digest:string},live:boolean,
  context?:NonNullable<Awaited<ReturnType<typeof loadReleaseCDetailPhysical>>>){
  const history=await readFirstDetailHistory(db,book,cursor.round_id,cursor.continuation_digest);
  const r=history?.receipt;
  if(!r||r.round_id!==cursor.round_id||r.continuation_digest!==cursor.continuation_digest||r.prior_stage_index!==1)return null;
  const request={roundId:r.round_id,cJobId:r.c_job_id,receiptDigest:r.receipt_digest,planDigest:r.plan_digest,
    priorReadyDigest:r.prior_ready_digest,priorProofDigest:r.prior_proof_digest,priorOperationToken:r.prior_operation_token,
    priorLeaseToken:r.prior_lease_token,priorStageIndex:r.prior_stage_index,priorItemId:r.prior_item_id,
    grantDigest:r.grant_digest,externalFenceDigest:r.continuation_fence};
  const key=selectionKey(request);
  if(!key||!await verifyReceipt(book,key,r))return null;
  const ready=history.ready??await db.prepare(`SELECT * FROM serial_pilot_release_c_detail_ready_positive
    WHERE spreadsheet_id=? AND round_id=? AND c_job_id=? AND receipt_digest=? AND plan_digest=? AND detail_ready_digest=?
      AND detail_proof_digest=? AND operation_token=? AND lease_token=? AND stage_index=? AND first_item_id=?`)
    .bind(book,...key.slice(0,10)).first<ReleaseCDetailReadyEvidence>();
  if(!ready||ready.detail_ready_observer_fence!==r.continuation_fence||ready.c_epoch_id!==r.c_epoch_id||
    ready.c_source_revision!==r.c_source_revision||ready.c_source_digest!==r.c_source_digest||ready.admitted_at!==r.prior_admitted_at||
    ready.pacing_total_admissions!==r.prior_pacing_total_admissions)return null;
  const proof=history.proof,pause=history.pause,raw=history.raw;
  if(proof&&pause&&raw){
    const pins={roundId:r.round_id,cJobId:r.c_job_id,receiptDigest:r.receipt_digest,planDigest:r.plan_digest,
      pauseDigest:ready.detail_pause_digest,operationToken:r.prior_operation_token,leaseToken:r.prior_lease_token,
      stageIndex:r.prior_stage_index,itemId:r.prior_item_id};
    if(ready.spreadsheet_id!==book||ready.detail_ready_digest!==r.prior_ready_digest||
      ready.detail_proof_digest!==r.prior_proof_digest||proof.detail_proof_digest!==r.prior_proof_digest||
      !await verifyReleaseCDetailProofEvidence(book,{...pins,prepareToken:proof.ledger_prepare_token,dispatchToken:proof.ledger_dispatch_token,
        requestDigest:proof.ledger_request_digest,grantDigest:proof.detail_proof_grant_digest,externalFenceDigest:proof.detail_proof_fence},proof)||
      pause.detail_pause_digest!==pins.pauseDigest||pause.ready_digest!==proof.ready_digest||pause.raw_proof_digest!==proof.raw_proof_digest||
      pause.c_source_digest!==proof.c_source_digest||pause.c_source_revision!==proof.c_source_revision||pause.plan_json!==proof.plan_json||
      !await verifyReleaseCDetailPauseEvidence(book,{...pins,grantDigest:pause.detail_pause_observer_grant_digest,
        externalFenceDigest:pause.detail_pause_observer_fence},pause,raw))return null;
  }
  const parent=await loadCDetailReadyOrigin(db,book,ready,live,
    proof&&pause&&raw?{ready:raw,pause}:context,proof);
  if(!parent)return null;
  const sql=`WITH predecessor AS MATERIALIZED (${parent.sql})
    SELECT 1 AS ok FROM predecessor CROSS JOIN serial_pilot_release_c_detail_continuations n
    JOIN serial_pilot_release_c_detail_continuation_grants g ON g.grant_digest=n.grant_digest
      AND g.round_id=n.round_id AND g.prior_operation_token=n.prior_operation_token AND g.prior_lease_token=n.prior_lease_token
      AND g.prior_ready_digest=n.prior_ready_digest AND g.prior_proof_digest=n.prior_proof_digest AND g.prior_item_id=n.prior_item_id
      AND g.receipt_digest=n.receipt_digest AND g.plan_digest=n.plan_digest AND g.prior_stage_index=n.prior_stage_index
      AND g.approved_at<=n.recorded_at AND n.recorded_at<g.expires_at AND (g.revoked_at IS NULL OR n.recorded_at<=g.revoked_at)
    WHERE n.round_id=? AND n.continuation_digest=? AND n.grant_digest=? AND n.prior_ready_digest=? AND n.prior_stage_index=1
      AND g.external_fence_digest=? AND g.worker_version=? AND g.reader_digest=?
      ${live?`AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_grants active
        WHERE active.round_id=n.round_id AND active.revoked_at IS NULL AND active.expires_at>${now})`:''}`;
  return {sql,args:[...parent.args,r.round_id,r.continuation_digest,r.grant_digest,r.prior_ready_digest,
    r.continuation_fence,r.continuation_worker,r.continuation_reader],fence:r.continuation_fence,
    priorReady:ready,priorProof:parent.proof,rawReady:parent.rawReady};
}

/** Read the immutable original handoff without giving the caller its live lease. */
export async function readReleaseCDetailContinuation(env:Env,selection:Selection,servedVersion:string) {
  const key=selectionKey({...selection}),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const production=productionScope(env);
  const stable=()=>productionScope(env)===production&&env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true';
  if(!book||!key||!pilotUuid.test(servedVersion)||!stable())return reconcile;
  try {
    const row=await historyStatement(db,book,key).first<Receipt>();
    if(!row||!await verifyReceipt(book,key,row)||!stable())return reconcile;
    if(production){
      const p=await db.prepare(`SELECT * FROM serial_pilot_release_c_detail_ready_positive
        WHERE spreadsheet_id=? AND round_id=? AND c_job_id=? AND receipt_digest=? AND plan_digest=? AND detail_ready_digest=?
          AND detail_proof_digest=? AND operation_token=? AND lease_token=? AND stage_index=? AND first_item_id=?`)
        .bind(book,...key.slice(0,10)).first<ReleaseCDetailReadyEvidence>();
      if(!p||p.stage_index!==1||p.detail_ready_observer_fence!==key[11])return reconcile;
      const origin=await loadCDetailReadyOrigin(db,book,p,false);
      if(!origin||(await db.prepare(origin.sql).bind(...origin.args).first<{ok:number}>())?.ok!==1)return reconcile;
    }
    return stable()?{outcome:'C_DETAIL_CONTINUATION_HISTORY',...summary(row)} as const:reconcile;
  } catch {
    return reconcile;
  }
}

function currentReceipt(db:D1Database,book:string,key:NonNullable<ReturnType<typeof selectionKey>>,r:Pick<Receipt,'admission_token'|'continuation_digest'|'disposition'>,worker:string,reader:string) {
  if(r.disposition==='FINAL'){
    return db.prepare(`SELECT 1 AS ok FROM serial_pilot_release_c_detail_final_cursors r
      WHERE r.spreadsheet_id=? AND ${historyKey} AND r.admission_token=? AND r.continuation_digest=?
        AND r.continuation_worker=? AND r.continuation_reader=? AND r.continuation_revoked_at IS NULL AND r.continuation_expires_at>${now}
        AND ${integrity}`).bind(book,...key,r.admission_token,r.continuation_digest,worker,reader);
  }
  const availability=`r.next_lease_until>${now}
    AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=r.c_source_revision)
    AND EXISTS(SELECT 1 FROM serial_pilot_rounds z WHERE z.round_id=r.round_id AND z.state='OPEN')
    AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=r.c_job_id AND j.status='PROCESSING' AND j.attempt_count=r.next_stage_index+2
      AND j.lease_token=r.next_lease_token AND j.lease_until=r.next_lease_until AND j.updated_at=r.recorded_at
      AND j.last_error IS NULL AND j.next_attempt_at IS NULL)
    AND EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=r.spreadsheet_id AND c.operation_token=r.next_operation_token
      AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL AND c.updated_at=r.recorded_at
      AND c.created_at=r.reserved_at AND c.notice_stamp IS NULL AND c.notice_identity IS NULL)
    AND EXISTS(SELECT 1 FROM stable_recovery_operations o JOIN stable_recovery_epochs e ON e.epoch_id=o.epoch_id
      AND e.spreadsheet_id=r.spreadsheet_id AND e.target_type='EXPENSE' AND e.target_key=r.c_expense_id AND e.target_version=1 AND e.state='ARMED'
      WHERE o.operation_token=r.next_operation_token AND o.epoch_id=r.c_epoch_id
        AND o.state='ADMITTED' AND o.admitted_at=r.recorded_at AND o.verified_at IS NULL)
    AND EXISTS(SELECT 1 FROM stable_sheet_pacing p WHERE p.spreadsheet_id=r.spreadsheet_id AND p.reserved_units=52
      AND p.total_admissions=r.prior_pacing_total_admissions+1 AND p.window_minute=CAST(unixepoch(r.recorded_at)/60 AS INTEGER)
      AND p.last_admission_ms=CAST(round(unixepoch(r.recorded_at,'subsec')*1000) AS INTEGER))`;
  return db.prepare(`SELECT 1 AS ok FROM serial_pilot_release_c_detail_continuation_receipts r
    WHERE r.spreadsheet_id=? AND ${historyKey} AND r.admission_token=? AND r.continuation_digest=?
      AND r.continuation_worker=? AND r.continuation_reader=? AND r.continuation_revoked_at IS NULL AND r.continuation_expires_at>${now}
      AND ${availability} AND ${integrity}`).bind(book,...key,r.admission_token,r.continuation_digest,worker,reader);
}

/** Independently re-prove the completed ordinal. Select its successor only from the sealed plan. */
export async function continueReleaseCDetail(env:ContinuationEnv,job:SheetsSyncJob,selection:Selection) {
  try {
    const request={...selection},key=selectionKey(request),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    if(!key||(productionScope(env)&&request.priorStageIndex!==1)||!version||!pilotUuid.test(version)||!email||
      !/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email))return reconcile;
    const profile=captureReleaseBAdoptionProfile(env);
    if(!profile||!detailStageEnabled(env, 'ISSUE348_ROUND_C_DETAIL_CONTINUATION_ENABLED'))return reconcile;
    const bound=await bindReleaseBLeaseScope(env,job);
    if(!bound)return reconcile;
    const production=productionScope(env);
    const stable=()=>productionScope(env)===production&&bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===version&&env.GOOGLE_SERVICE_ACCOUNT_EMAIL===email&&
      detailStageEnabled(env, 'ISSUE348_ROUND_C_DETAIL_CONTINUATION_ENABLED');
    const [,,,...physical]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets,reader=await releaseCDetailContinuationReaderDigest(email);
    const pins=[book,version,reader,...physical,...key];
    const scope=await db.prepare(`SELECT a.c_epoch_id,a.c_source_revision,a.c_source_digest,a.admitted_at AS prior_admitted_at,
      a.lease_until AS prior_lease_until,a.pacing_total_admissions AS prior_pacing_total_admissions,a.detail_pause_digest,
      a.detail_preimage_digest,a.ready_status,a.ready_stamp,a.disposition,a.next_stage_index,a.next_item_id ${authority}`)
      .bind(...pins).first<Scope>();
    if(!scope||!stable())return reconcile;
    const predecessor={roundId:request.roundId,cJobId:request.cJobId,receiptDigest:request.receiptDigest,
      planDigest:request.planDigest,pauseDigest:scope.detail_pause_digest,proofDigest:request.priorProofDigest,
      operationToken:request.priorOperationToken,leaseToken:request.priorLeaseToken,stageIndex:request.priorStageIndex,itemId:request.priorItemId};
    const proof=await loadSealedReleaseCDetailProof(db,book,predecessor);
    if(!proof||proof.detail_preimage_digest!==scope.detail_preimage_digest||!stable())return reconcile;
    const ready=await db.prepare(`SELECT a.* FROM serial_pilot_release_c_detail_ready_current a WHERE a.spreadsheet_id=? AND a.round_id=?
      AND a.c_job_id=? AND a.receipt_digest=? AND a.plan_digest=? AND a.detail_ready_digest=? AND a.detail_proof_digest=?
      AND a.operation_token=? AND a.lease_token=? AND a.stage_index=? AND a.first_item_id=? AND ${integrity}`)
      .bind(book,...key.slice(0,10)).first<ReleaseCDetailReadyEvidence>();
    if(!ready||ready.detail_ready_status!==scope.ready_status||ready.detail_ready_stamp!==scope.ready_stamp||
      !await verifyReleaseCDetailReadyEvidence(book,{...predecessor,grantDigest:ready.detail_ready_observer_grant_digest,
        externalFenceDigest:ready.detail_ready_observer_fence},ready,proof)||!stable())return reconcile;
    const context=await loadReleaseCDetailPhysical(sheets,predecessor,proof,stable);
    if(!context||context.ready.notice_sheet_id!==ready.notice_sheet_id||!stable())return reconcile;
    const origin=production?await loadCDetailReadyOrigin(db,book,ready,true,context,proof):null;
    const lineage=async()=>!production||!!origin&&ready.detail_ready_observer_fence===request.externalFenceDigest&&
      (await db.prepare(origin.sql).bind(...origin.args).first<{ok:number}>())?.ok===1;
    if(!await lineage()||!stable())return reconcile;
    const exact=[...pins,scope.c_epoch_id,scope.c_source_revision,scope.c_source_digest,scope.prior_admitted_at,scope.prior_lease_until,
      scope.prior_pacing_total_admissions,scope.detail_pause_digest,scope.detail_preimage_digest,scope.ready_status,scope.ready_stamp,
      scope.disposition,scope.next_stage_index,scope.next_item_id];
    // Recheck both snapshots in one binding call before each physical read. Keep the
    // ancestry and live view in distinct statements so workerd can compile both.
    const authorize=async()=>{
      if(!stable())return false;
      const live=db.prepare(`SELECT 1 AS ok ${authority} ${witness}`).bind(...exact);
      if(!origin)return (await live.first<{ok:number}>())?.ok===1&&stable();
      const prior=db.prepare(origin.sql).bind(...origin.args);
      const results=await db.batch<{ok:number}>([prior,live]);
      return results.length===2&&results.every(r=>r.success&&r.results?.length===1&&r.results[0]?.ok===1)&&stable();
    };
    const readSource=()=>readReleaseCDetailContinuationSource(sheets,job,request.priorOperationToken,{...request,worker:version,reader});
    const budget=new ReviewRequestBudget(38,'invocation'),oauth=await createGoogleOAuthLease(sheets,budget,60_000);
    const evidence=await proveReleaseCDetailPhysical(sheets,job,proof,context,{budget,oauth,stable,readSource,authorize},
      {status:scope.ready_status,stamp:scope.ready_stamp});
    if(evidence!==scope.detail_preimage_digest||!stable())return reconcile;

    const token=crypto.randomUUID(),isDetail=scope.disposition==='DETAIL';
    const next={disposition:scope.disposition,next_stage_index:scope.next_stage_index,next_item_id:scope.next_item_id,
      next_operation_token:isDetail?crypto.randomUUID():null,next_lease_token:isDetail?crypto.randomUUID():null,
      pacing_limit:isDetail?Number(sheets.STABLE_SHEETS_READ_BUDGET_PER_MINUTE??55):null};
    const sealed=await continuationDigest(book,key,scope,next,token,version,reader);
    oauth.tokenFor(sheets);
    if(!stable())return reconcile;
    try {
      const insert=db.prepare(`INSERT INTO serial_pilot_release_c_detail_continuations
        (admission_token,round_id,grant_digest,prior_operation_token,prior_lease_token,prior_stage_index,prior_item_id,prior_ready_digest,
         prior_proof_digest,receipt_digest,plan_digest,prior_admitted_at,prior_lease_until,prior_pacing_total_admissions,disposition,
         next_stage_index,next_item_id,next_operation_token,next_lease_token,next_lease_until,pacing_limit,continuation_digest,recorded_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,CASE WHEN ?='DETAIL' THEN strftime('%Y-%m-%dT%H:%M:%fZ','now','+15 minutes') END,?,?,${now})
        RETURNING admission_token`).bind(token,request.roundId,request.grantDigest,request.priorOperationToken,request.priorLeaseToken,
          request.priorStageIndex,request.priorItemId,request.priorReadyDigest,request.priorProofDigest,request.receiptDigest,request.planDigest,
          scope.prior_admitted_at,scope.prior_lease_until,scope.prior_pacing_total_admissions,next.disposition,next.next_stage_index,next.next_item_id,
          next.next_operation_token,next.next_lease_token,next.disposition,next.pacing_limit,sealed);
      if(origin){
        const guard=db.prepare(`WITH lineage AS MATERIALIZED (${origin.sql})
          SELECT CASE WHEN EXISTS(SELECT 1 FROM lineage) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`).bind(...origin.args);
        const result=await db.batch([guard,insert]);
        if(result.length!==2||result.some(entry=>!entry.success))return reconcile;
      }else await insert.first();
    } catch { /* Only this invocation's exact committed receipt may grant the new lease. */ }
    // Even after a dropped commit acknowledgement, inspect the exact receipt,
    // original authority and still-live cursor together before returning a lease.
    const history=historyStatement(db,book,key);
    const current=currentReceipt(db,book,key,{admission_token:token,continuation_digest:sealed,disposition:next.disposition},version,reader);
    let applied:Receipt|null;
    if(origin){
      const [stored,prior,active]=await db.batch<Receipt|{ok:number}>([history,db.prepare(origin.sql).bind(...origin.args),current]);
      const row=stored?.results?.[0];
      if(!stored?.success||stored.results?.length!==1||!row||!('admission_token' in row))return reconcile;
      for(const check of [prior,active]){
        const value=check?.results?.[0];
        if(!check?.success||check.results?.length!==1||!value||!('ok' in value)||value.ok!==1)return reconcile;
      }
      applied=row;
    }else{
      applied=await history.first<Receipt>();
      if(!applied||(await current.first<{ok:number}>())?.ok!==1)return reconcile;
    }
    if(applied?.admission_token!==token||applied.continuation_digest!==sealed||!await verifyReceipt(book,key,applied)||!stable())return reconcile;
    return applied.disposition==='FINAL'?{outcome:'C_DETAIL_FINAL_RECORDED',...summary(applied)} as const:
      {outcome:'C_DETAIL_ADMITTED',...summary(applied),operationToken:applied.next_operation_token,leaseToken:applied.next_lease_token} as const;
  } catch {
    return reconcile;
  }
}
