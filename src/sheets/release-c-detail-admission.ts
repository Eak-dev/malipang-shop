import { detailStageEnabled } from '../../scripts/issue348-detail-profile.cjs';
import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { resolveCarrierLedgerTarget } from './atomic-expense-ledger-writer';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { createGoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { loadReleaseCRawProofPause, proveReleaseCRawPhysical } from './release-c-raw-proof';
import { priorCRawGrantsInactive, protectedCRawReadyOrigin, rawReadyOriginArgs, verifyReleaseCRawReadyEvidence,
  type ReleaseCRawReadyEvidence } from './release-c-raw-ready';
import { ReviewRequestBudget } from './review-request-budget';
import { planStableExpenseProjections } from './stable-expense-projection-plan';
import { readReleaseCDetailAdmissionSource } from './stable-expense-source';

type DetailEnv=Env&{ISSUE348_ROUND_C_DETAIL_ADMISSION_ENABLED?:string};
export type ReleaseCDetailAdmissionSelection={
  roundId:string;cJobId:string;readyDigest:string;rawOperationToken:string;rawLeaseToken:string;grantDigest:string;externalFenceDigest:string;
};
type Selection=ReleaseCDetailAdmissionSelection;
type Scope={posting_month:string;detail_expires_at:string}&Pick<ReleaseCRawReadyEvidence,'incident_fingerprint'|'c_epoch_id'|'c_source_revision'|'c_source_digest'|'raw_ready_status'|
  'raw_ready_stamp'|'raw_preimage_digest'|'preimage_digest'|'raw_pause_digest'|'raw_pacing_admitted_ms'|'raw_pacing_total_admissions'>;
export type ReleaseCDetailPlanEvidence={
  round_id:string;spreadsheet_id:string;c_job_id:string;c_source_revision:number;c_source_digest:string;c_epoch_id:string;
  ready_digest:string;raw_operation_token:string;raw_lease_token:string;raw_proof_digest:string;
  grant_digest:string;detail_fence:string;admission_token:string;plan_json:string;plan_digest:string;receipt_digest:string;
  item_count:number;first_item_id:string|null;next_stage:'DETAIL'|'FINAL';operation_token:string|null;lease_token:string|null;
};

type Plan=ReleaseCDetailPlanEvidence;

const unverified={outcome:'UNVERIFIED'} as const;
const digest=/^[a-f0-9]{64}$/;
const itemId=/^item_[A-Za-z0-9_-]{1,128}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_admission_integrity)';
const hash=(values:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(values)).buffer);
const readyWhere='a.round_id=? AND a.c_job_id=? AND a.raw_ready_digest=? AND a.raw_operation_token=? AND a.raw_lease_token=?';
const historyWhere='p.round_id=? AND p.c_job_id=? AND p.ready_digest=? AND p.raw_operation_token=? AND p.raw_lease_token=? AND p.grant_digest=? AND p.detail_fence=?';
const authority=`FROM serial_pilot_release_c_detail_admission_authority a WHERE a.spreadsheet_id=? AND a.detail_worker=?
  AND a.detail_reader=? AND a.c_expense_id=? AND a.c_trace_id=? AND a.notice_sheet_name=?
  AND a.daily_sheet_id=? AND a.daily_sheet_name=? AND a.raw_sheet_id=? AND a.raw_sheet_name=?
  AND a.detail_sheet_id=? AND a.detail_sheet_name=? AND ${readyWhere} AND a.detail_grant_digest=? AND a.detail_fence=? AND ${integrity}`;
const witnessed=`AND a.incident_fingerprint=? AND a.c_epoch_id=? AND a.c_source_revision=? AND a.c_source_digest=? AND a.raw_ready_status=?
  AND a.raw_ready_stamp=? AND a.raw_preimage_digest=? AND a.preimage_digest=? AND a.raw_pause_digest=?
  AND a.raw_pacing_admitted_ms=? AND a.raw_pacing_total_admissions=?`;

const protectedOrigin=protectedCRawReadyOrigin+`
  AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_results r
    JOIN serial_pilot_release_c_raw_ready_spent s ON s.round_id=r.round_id AND s.attempt_token=r.attempt_token
      AND s.dispatch_token=r.dispatch_token AND s.operation_token=raw.raw_operation_token AND s.lease_token=raw.raw_lease_token
      AND s.proof_digest=? AND s.dispatch_fence=writer.external_fence_digest AND s.dispatch_grant_digest=?
    JOIN serial_pilot_release_c_raw_ready_grants owner ON owner.round_id=r.round_id AND owner.mode='OBSERVE'
      AND owner.grant_digest=r.observation_grant_digest AND owner.grant_digest=? AND owner.observer_attempt_token=s.attempt_token
      AND owner.operation_token=s.operation_token AND owner.lease_token=s.lease_token AND owner.proof_digest=s.proof_digest
      AND owner.external_fence_digest=writer.external_fence_digest AND s.started_at<=owner.approved_at
      AND owner.approved_at<=r.verified_at AND r.verified_at<owner.expires_at
      AND (owner.revoked_at IS NULL OR r.verified_at<=owner.revoked_at)
    WHERE r.round_id=raw.round_id AND r.ready_digest=? AND r.next_stage='DETAIL'
      AND r.attempt_token=? AND r.dispatch_token=?)`;
const retired=priorCRawGrantsInactive+` AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_grants outstanding
  WHERE outstanding.round_id=raw.round_id AND outstanding.revoked_at IS NULL AND outstanding.expires_at>${now})`;
const protectedProfile=(env:Env)=>env.APP_ENV==='production'||env.RUNTIME_MODE==='production';

export function cDetailAdmissionOrigin(p:ReleaseCRawReadyEvidence,live:boolean){
  const args=[...rawReadyOriginArgs(p),p.raw_proof_digest,p.raw_ready_dispatch_grant_digest,p.raw_ready_observer_grant_digest,
    p.raw_ready_digest,p.raw_ready_attempt_token,p.raw_ready_dispatch_token];
  return {sql:live?protectedOrigin+' '+retired:protectedOrigin,args};
}
function sameFence(p:ReleaseCRawReadyEvidence,fence:string) {
  return p.raw_proof_fence===fence&&p.raw_ready_dispatch_fence===fence&&p.raw_ready_observer_fence===fence;
}

function selectionKey(request:Selection) {
  const {roundId,cJobId,readyDigest,rawOperationToken,rawLeaseToken,grantDigest,externalFenceDigest}=request;
  if(![roundId,rawOperationToken,rawLeaseToken].every(value=>pilotUuid.test(value))||!isPilotJobId(cJobId,false)||
    ![readyDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value)))return null;
  return [roundId,cJobId,readyDigest,rawOperationToken,rawLeaseToken,grantDigest,externalFenceDigest] as const;
}

export function releaseCDetailAdmissionReaderDigest(email:string) {
  return hash(['MP348_RELEASE_C_DETAIL_ADMISSION_READER_V1',email]);
}

export function releaseCDetailPlanDigest(book:string,roundId:string,readyDigest:string,sourceRevision:number,sourceDigest:string,ordered:readonly string[]) {
  return hash(['MP348_RELEASE_C_DETAIL_PLAN_V1',book,roundId,readyDigest,sourceRevision,sourceDigest,ordered]);
}

function receiptDigest(book:string,request:Selection,p:ReleaseCRawReadyEvidence,token:string,planDigest:string,op:string|null,lease:string|null) {
  return hash(['MP348_RELEASE_C_DETAIL_ADMISSION_V1',book,...selectionKey(request)!,p.incident_fingerprint,p.c_epoch_id,p.c_source_revision,
    p.c_source_digest,p.raw_proof_digest,p.raw_preimage_digest,p.raw_ready_status,p.raw_ready_stamp,p.raw_pacing_total_admissions,
    token,planDigest,op,lease]);
}

export function loadReleaseCDetailReady(db:D1Database,book:string,key:Pick<Selection,'roundId'|'cJobId'|'readyDigest'|'rawOperationToken'|'rawLeaseToken'>) {
  return db.prepare(`SELECT a.* FROM serial_pilot_release_c_raw_ready_positive a WHERE a.spreadsheet_id=? AND ${readyWhere} AND ${integrity}`)
    .bind(book,key.roundId,key.cJobId,key.readyDigest,key.rawOperationToken,key.rawLeaseToken).first<ReleaseCRawReadyEvidence>();
}

function verifyReady(book:string,p:ReleaseCRawReadyEvidence) {
  return verifyReleaseCRawReadyEvidence(book,{roundId:p.round_id,cJobId:p.c_job_id,rawProofDigest:p.raw_proof_digest,
    operationToken:p.raw_operation_token,leaseToken:p.raw_lease_token,grantDigest:p.raw_ready_observer_grant_digest,
    externalFenceDigest:p.raw_ready_observer_fence},p);
}

export async function verifyReleaseCDetailPlan(book:string,p:Plan,prior:ReleaseCRawReadyEvidence) {
  const request={roundId:p.round_id,cJobId:p.c_job_id,readyDigest:p.ready_digest,rawOperationToken:p.raw_operation_token,
    rawLeaseToken:p.raw_lease_token,grantDigest:p.grant_digest,externalFenceDigest:p.detail_fence};
  if(!selectionKey(request)||p.spreadsheet_id!==book||!pilotUuid.test(p.admission_token)||prior.round_id!==p.round_id||
    prior.c_job_id!==p.c_job_id||prior.raw_ready_digest!==p.ready_digest||prior.raw_operation_token!==p.raw_operation_token||
    prior.raw_lease_token!==p.raw_lease_token||prior.raw_proof_digest!==p.raw_proof_digest||prior.c_epoch_id!==p.c_epoch_id||
    prior.c_source_revision!==p.c_source_revision||prior.c_source_digest!==p.c_source_digest||!await verifyReady(book,prior))return null;
  const ordered:unknown=JSON.parse(p.plan_json);
  if(!Array.isArray(ordered)||ordered.length!==p.item_count||ordered.length>500||new Set(ordered).size!==ordered.length||
    !ordered.every(value=>typeof value==='string'&&itemId.test(value))||JSON.stringify(ordered)!==p.plan_json||
    (ordered[0]??null)!==p.first_item_id||p.next_stage!==(ordered.length?'DETAIL':'FINAL')||
    await releaseCDetailPlanDigest(book,p.round_id,p.ready_digest,p.c_source_revision,p.c_source_digest,ordered)!==p.plan_digest||
    await receiptDigest(book,request,prior,p.admission_token,p.plan_digest,p.operation_token,p.lease_token)!==p.receipt_digest)return null;
  return ordered as string[];
}

function planSummary(p:Plan) {
  return {successorJobId:p.c_job_id,nextStage:p.next_stage,itemCount:p.item_count,itemId:p.first_item_id,
    planDigest:p.plan_digest,receiptDigest:p.receipt_digest};
}

/** A historical plan and its first item are readable without current lease authority. */
export async function readReleaseCDetailAdmission(env:Env,selection:Selection,servedVersion:string) {
  const request={...selection},key=selectionKey(request),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true';
  if(!book||!key||!pilotUuid.test(servedVersion)||!stable())return unverified;
  try {
    const plan=await db.prepare(`SELECT p.* FROM serial_pilot_release_c_detail_transition p
      WHERE p.spreadsheet_id=? AND ${historyWhere} AND ${integrity}`).bind(book,...key).first<Plan>();
    if(!plan)return unverified;
    const prior=await loadReleaseCDetailReady(db,book,request);
    if(protectedProfile(env)){
      if(!prior||!sameFence(prior,request.externalFenceDigest))return unverified;
      const origin=cDetailAdmissionOrigin(prior,false);
      if(!(await db.prepare(origin.sql).bind(...origin.args).first<{ok:number}>())?.ok)return unverified;
    }
    if(!prior||!await verifyReleaseCDetailPlan(book,plan,prior)||!stable())return unverified;
    return {outcome:'C_DETAIL_ADMISSION_HISTORY',...planSummary(plan)} as const;
  } catch {
    return unverified;
  }
}

/** Inspect Sheets under external writer exclusion and admit only the canonical first item in D1. */
export async function admitReleaseCDetail(env:DetailEnv,job:SheetsSyncJob,selection:Selection) {
  try {
    const request={...selection},key=selectionKey(request),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    if(!key||!version||!pilotUuid.test(version)||!email||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email))return unverified;
    const profile=captureReleaseBAdoptionProfile(env);
    if(!profile||!detailStageEnabled(env, 'ISSUE348_ROUND_C_DETAIL_ADMISSION_ENABLED'))return unverified;
    const bound=await bindReleaseBLeaseScope(env,job);
    if(!bound)return unverified;
    const production=protectedProfile(env);
    const boundProfile=()=>bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===version&&protectedProfile(env)===production&&
      detailStageEnabled(env, 'ISSUE348_ROUND_C_DETAIL_ADMISSION_ENABLED');
    const [,,,...physical]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets,reader=await releaseCDetailAdmissionReaderDigest(email);
    const pins=[book,version,reader,...physical,...key];
    const current=await db.prepare(`SELECT a.incident_fingerprint,a.c_epoch_id,a.c_source_revision,a.c_source_digest,
      a.raw_ready_status,a.raw_ready_stamp,a.raw_preimage_digest,a.preimage_digest,a.raw_pause_digest,
      a.raw_pacing_admitted_ms,a.raw_pacing_total_admissions,a.posting_month,
      (SELECT expires_at FROM serial_pilot_release_c_detail_admission_grants WHERE grant_digest=a.detail_grant_digest)
        AS detail_expires_at ${authority}`).bind(...pins).first<Scope>();
    if(!current||!boundProfile())return unverified;
    const deadline=Date.parse(current.detail_expires_at);
    const stable=()=>{
      const clock=Date.now();
      return boundProfile()&&(!production||(clock<deadline&&
        new Date(clock+7*60*60*1000).toISOString().slice(0,7)===current.posting_month));
    };
    if(!stable())return unverified;
    const prior=await loadReleaseCDetailReady(db,book,request);
    if(!prior||!await verifyReady(book,prior)||prior.incident_fingerprint!==current.incident_fingerprint||
      prior.c_epoch_id!==current.c_epoch_id||prior.c_source_revision!==current.c_source_revision||prior.c_source_digest!==current.c_source_digest||
      prior.raw_ready_status!==current.raw_ready_status||prior.raw_ready_stamp!==current.raw_ready_stamp||
      prior.raw_preimage_digest!==current.raw_preimage_digest||prior.preimage_digest!==current.preimage_digest||
      prior.raw_pause_digest!==current.raw_pause_digest||prior.raw_pacing_admitted_ms!==current.raw_pacing_admitted_ms||
      prior.raw_pacing_total_admissions!==current.raw_pacing_total_admissions||!stable())return unverified;
    const origin=cDetailAdmissionOrigin(prior,true);
    if(production&&(!sameFence(prior,request.externalFenceDigest)||
      !(await db.prepare(origin.sql).bind(...origin.args).first<{ok:number}>())?.ok||!stable()))return unverified;
    const parent=await loadReleaseCRawProofPause(db,book,prior);
    const target=await assertContinuousDailyActivated(sheets),raw=resolveCarrierLedgerTarget(sheets,'EXPENSE_RAW'),
      detail=resolveCarrierLedgerTarget(sheets,'DETAIL');
    if(!parent||target?.sheetId!==prior.daily_sheet_id||target.sheet!==prior.daily_sheet_name||prior.notice_sheet_name!=='รายวัน'||
      raw.sheetId!==prior.raw_sheet_id||raw.sheet!==prior.raw_sheet_name||
      detail.sheetId!==prior.detail_sheet_id||detail.sheet!==prior.detail_sheet_name||!stable())return unverified;
    const args=[...pins,current.incident_fingerprint,current.c_epoch_id,current.c_source_revision,current.c_source_digest,
      current.raw_ready_status,current.raw_ready_stamp,current.raw_preimage_digest,current.preimage_digest,current.raw_pause_digest,
      current.raw_pacing_admitted_ms,current.raw_pacing_total_admissions];
    const authorize=async()=>stable()&&(await db.prepare(`SELECT 1 AS ok ${authority} ${witnessed}`).bind(...args).first<{ok:number}>())?.ok===1&&stable();
    const readSource=()=>readReleaseCDetailAdmissionSource(sheets,job,request.rawOperationToken,{...request,worker:version,reader});
    const source=await readSource();
    if(!source||source.revision!==prior.c_source_revision||source.digest!==prior.c_source_digest||!stable())return unverified;
    const ordered=planStableExpenseProjections(source).details.map(item=>item.itemId);
    const plan=JSON.stringify(ordered),planDigest=await releaseCDetailPlanDigest(book,request.roundId,request.readyDigest,source.revision,source.digest,ordered);
    const hasItems=ordered.length>0,token=crypto.randomUUID(),operation=hasItems?crypto.randomUUID():null,lease=hasItems?crypto.randomUUID():null;
    const pacing=hasItems?Number(sheets.STABLE_SHEETS_READ_BUDGET_PER_MINUTE??55):null;
    const total=hasItems?prior.raw_pacing_total_admissions+1:null;
    const sealed=await receiptDigest(book,request,prior,token,planDigest,operation,lease);
    const budget=new ReviewRequestBudget(34,'invocation'),oauth=await createGoogleOAuthLease(sheets,budget,60_000);
    const image=await proveReleaseCRawPhysical(sheets,job,prior,parent,source,target,{budget,oauth,stable,readSource,authorize},
      {status:prior.raw_ready_status,stamp:prior.raw_ready_stamp},ordered);
    if(image!==prior.raw_preimage_digest||!stable())return unverified;
    oauth.tokenFor(sheets);
    if(!stable())return unverified;
    try {
      const insert=db.prepare(`INSERT INTO serial_pilot_release_c_detail_plans
        (round_id,grant_digest,ready_digest,admission_token,plan_json,plan_digest,receipt_digest,operation_token,lease_token,
          pacing_limit,pacing_total_admissions,admitted_at,lease_until)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,${now},CASE WHEN ? IS NOT NULL THEN strftime('%Y-%m-%dT%H:%M:%fZ','now','+15 minutes') END)
        RETURNING receipt_digest`).bind(request.roundId,request.grantDigest,request.readyDigest,token,plan,planDigest,sealed,
          operation,lease,pacing,total,lease);
      if(production){
        // Keep protected spend, inactive grants and physical witness atomic
        // without expanding the full READY lineage into 0108 trigger expressions.
        const guard=db.prepare(`WITH lineage AS MATERIALIZED (${origin.sql})
          SELECT CASE WHEN EXISTS(SELECT 1 FROM lineage) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`)
          .bind(...origin.args);
        const cursor=db.prepare(`WITH current_cursor AS MATERIALIZED (SELECT 1 ${authority} ${witnessed})
          SELECT CASE WHEN EXISTS(SELECT 1 FROM current_cursor) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`).bind(...args);
        await db.batch([guard,cursor,insert]);
      }else await insert.first();
    } catch { /* Only this invocation's minted identity can resolve an unknown commit. */ }

    const relation=hasItems?'serial_pilot_release_c_detail_initial':'serial_pilot_release_c_empty_detail_final_cursors';
    const applied=await db.prepare(`SELECT p.* FROM ${relation} p JOIN serial_pilot_release_c_detail_admission_grants g
      ON g.grant_digest=p.grant_digest AND g.round_id=p.round_id
      WHERE p.spreadsheet_id=? AND ${historyWhere} AND p.admission_token=? AND p.plan_digest=? AND p.plan_json=? AND p.receipt_digest=?
      AND g.worker_version=? AND g.reader_digest=? AND g.revoked_at IS NULL AND g.expires_at>${now}
      AND p.operation_token IS ? AND p.lease_token IS ? AND (p.lease_until IS NULL OR p.lease_until>${now}) AND ${integrity}`)
      .bind(book,...key,token,planDigest,plan,sealed,version,reader,operation,lease).first<Plan>();
    if(!applied||!stable())return unverified;
    if(hasItems&&operation&&lease&&applied.next_stage==='DETAIL'&&applied.first_item_id===ordered[0]){
      return {outcome:'C_DETAIL_ADMITTED',...planSummary(applied),nextStage:'DETAIL',stageIndex:1,operationToken:operation,leaseToken:lease} as const;
    }
    return !hasItems&&applied.next_stage==='FINAL'?
      {outcome:'C_FINAL_CURSOR_RECORDED',...planSummary(applied),nextStage:'FINAL'} as const:unverified;
  } catch {
    return unverified;
  }
}
