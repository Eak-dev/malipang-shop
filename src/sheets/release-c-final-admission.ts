import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { createGoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { loadReleaseCDetailReady, verifyReleaseCDetailPlan, type ReleaseCDetailPlanEvidence } from './release-c-detail-admission';
import { loadCRecurringDetailReadyOrigin, type ReleaseCRecurringDetailReadyEvidence } from './release-c-detail-recurring-ready';
import { loadCDetailContinuationOrigin } from './release-c-detail-continuation';
import { cDetailPauseFenced, cDetailPauseOrigin } from './release-c-detail-pause';
import { readReleaseCFinalManifest } from './release-c-final-manifest';
import { proveScopedFinalProvider } from './release-final-postimage';
import { ReviewRequestBudget } from './review-request-budget';
import { planStableExpenseProjections } from './stable-expense-projection-plan';
import { readReleaseCFinalAdmissionSource } from './stable-expense-source';

export type ReleaseCFinalAdmissionSelection={
  roundId:string;cJobId:string;predecessor:'EMPTY_DETAIL'|'DETAIL';cursorDigest:string;
  planDigest:string;receiptDigest:string;operationToken:string;leaseToken:string;grantDigest:string;externalFenceDigest:string;
};
type Selection=ReleaseCFinalAdmissionSelection;
type FinalEnv=Env&{ISSUE348_ROUND_C_FINAL_ADMISSION_ENABLED?:string};
type Candidate=Parameters<typeof readReleaseCFinalManifest>[1]&{
  c_epoch_id:string;origin_notice_identity:string;notice_style_digest:string;
  notice_sheet_id:number;notice_sheet_name:string;lease_until:string;admitted_at:string;pacing_total_admissions:number;
  ready_status:string;ready_stamp:string;pause_stamp:string;claim_updated_at:string;item_count:number;
};
type Recorded={
  admission_token:string;admission_digest:string;manifest_digest:string;provider_digest:string;scope_witness:string;
};

const reconcile={outcome:'RECONCILE'} as const;
const sha=/^[a-f0-9]{64}$/;
const hash=(value:string)=>sha256Hex(new TextEncoder().encode(value).buffer);
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_final_admission_integrity)';
const cursorViews={
  EMPTY_DETAIL:'serial_pilot_release_c_final_empty_predecessor',
  DETAIL:'serial_pilot_release_c_final_detail_predecessor',
} as const;

function selectionKey(request:Selection){
  const {roundId,cJobId,predecessor,cursorDigest,planDigest,receiptDigest,operationToken,leaseToken,grantDigest,externalFenceDigest}=request;
  if(![roundId,operationToken,leaseToken].every(id=>pilotUuid.test(id))||!isPilotJobId(cJobId,false)||
    (predecessor!=='EMPTY_DETAIL'&&predecessor!=='DETAIL')||
    ![cursorDigest,planDigest,receiptDigest,grantDigest,externalFenceDigest].every(digest=>sha.test(digest)))return null;
  return [roundId,cJobId,predecessor,cursorDigest,planDigest,receiptDigest,operationToken,leaseToken,grantDigest,externalFenceDigest] as const;
}

export function releaseCFinalAdmissionReaderDigest(email:string){
  return hash(JSON.stringify(['MP348_RELEASE_C_FINAL_ADMISSION_READER_V1',email]));
}

function scopeWitness(scope:Candidate) {
  return JSON.stringify([scope.c_epoch_id,scope.c_source_revision,scope.c_source_digest,scope.admitted_at,
    scope.lease_until,scope.pacing_total_admissions,scope.ready_status,scope.ready_stamp,scope.pause_stamp,scope.claim_updated_at]);
}

export function releaseCFinalAdmissionDigest(book:string,key:NonNullable<ReturnType<typeof selectionKey>>,record:Omit<Recorded,'admission_digest'>){
  return hash(JSON.stringify(['MP348_RELEASE_C_FINAL_ADMISSION_V1',book,...key,record.scope_witness,
    record.admission_token,record.manifest_digest,record.provider_digest]));
}

const productionScope=(env:Env)=>env.APP_ENV==='production'||env.RUNTIME_MODE==='production';

/** FINAL reuses the operation of the last verified projection. Never infer it from a row count alone. */
export async function loadCFinalAdmissionOrigin(db:D1Database,book:string,request:Selection,live:boolean){
  const plan=await db.prepare(`SELECT * FROM serial_pilot_release_c_detail_transition
    WHERE round_id=? AND spreadsheet_id=? AND c_job_id=? AND plan_digest=? AND receipt_digest=? AND detail_fence=?
      AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_admission_integrity)`)
    .bind(request.roundId,book,request.cJobId,request.planDigest,request.receiptDigest,request.externalFenceDigest)
    .first<ReleaseCDetailPlanEvidence>();
  if(!plan)return null;
  if(request.predecessor==='EMPTY_DETAIL'){
    if(plan.item_count!==0||plan.receipt_digest!==request.cursorDigest||plan.raw_operation_token!==request.operationToken||
      plan.raw_lease_token!==request.leaseToken)return null;
    const ready=await loadReleaseCDetailReady(db,book,{roundId:plan.round_id,cJobId:plan.c_job_id,readyDigest:plan.ready_digest,
      rawOperationToken:plan.raw_operation_token,rawLeaseToken:plan.raw_lease_token});
    if(!ready||!cDetailPauseFenced(ready,plan,request.externalFenceDigest)||!await verifyReleaseCDetailPlan(book,plan,ready))return null;
    return cDetailPauseOrigin(ready,plan,live);
  }
  if(plan.item_count>1){
    // The positive receipt and sqlite_schema proof can exceed Workerd's
    // planner memory as a single expression. Require both in one D1 batch.
    const receipt=db.prepare(`SELECT * FROM serial_pilot_release_c_detail_recurring_ready_positive
      WHERE spreadsheet_id=? AND round_id=? AND c_job_id=? AND receipt_digest=? AND plan_digest=?
        AND operation_token=? AND lease_token=? AND stage_index=? AND detail_ready_digest=?
        AND next_stage='FINAL' AND next_stage_index IS NULL AND next_item_id IS NULL`)
      .bind(book,request.roundId,request.cJobId,request.receiptDigest,request.planDigest,request.operationToken,
        request.leaseToken,plan.item_count,request.cursorDigest);
    const [result,catalogue]=await db.batch<ReleaseCRecurringDetailReadyEvidence|{verified:number}>([
      receipt,db.prepare('SELECT verified FROM serial_pilot_release_c_detail_recurring_ready_integrity')]);
    const check=catalogue?.results?.[0];
    if(!result?.success||result.results?.length!==1||!catalogue?.success||!check||!('verified' in check)||check.verified!==1)return null;
    const last=result.results[0] as ReleaseCRecurringDetailReadyEvidence;
    if(last.detail_ready_observer_fence!==request.externalFenceDigest)return null;
    const origin=await loadCRecurringDetailReadyOrigin(db,book,last,live);
    if(!origin||origin.fence!==request.externalFenceDigest||origin.proof.plan_json!==plan.plan_json||
      origin.proof.c_source_revision!==plan.c_source_revision||origin.proof.c_source_digest!==plan.c_source_digest)return null;
    return origin;
  }
  if(plan.item_count!==1||plan.operation_token!==request.operationToken||plan.lease_token!==request.leaseToken)return null;
  const handoff=await loadCDetailContinuationOrigin(db,book,{round_id:request.roundId,continuation_digest:request.cursorDigest},live);
  if(!handoff||handoff.fence!==request.externalFenceDigest||handoff.priorReady.receipt_digest!==request.receiptDigest||
    handoff.priorReady.plan_digest!==request.planDigest||handoff.priorReady.operation_token!==request.operationToken||
    handoff.priorReady.lease_token!==request.leaseToken)return null;
  return handoff;
}

/** Return the original typed receipt even after the original lease was released. */
export async function readReleaseCFinalAdmission(env:Env,selection:Selection,servedVersion:string){
  const key=selectionKey(selection),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const production=productionScope(env);
  const stable=()=>productionScope(env)===production&&env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true';
  if(!key||!book||!pilotUuid.test(servedVersion)||!stable())return reconcile;
  try{
    if(production){
      const origin=await loadCFinalAdmissionOrigin(db,book,selection,false);
      if(!origin||(await db.prepare(origin.sql).bind(...origin.args).first<{ok:number}>())?.ok!==1)return reconcile;
    }
    const record=await db.prepare(`SELECT a.admission_token,a.scope_witness,a.admission_digest,a.manifest_digest,a.provider_digest,
      a.projection_manifest,p.item_count
      FROM serial_pilot_release_c_final_admissions a
      JOIN serial_pilot_release_c_final_admission_grants g ON g.round_id=a.round_id AND g.grant_digest=a.grant_digest
      JOIN serial_pilot_release_c_detail_plans p ON p.round_id=a.round_id AND p.plan_digest=g.plan_digest AND p.receipt_digest=g.receipt_digest
      WHERE g.spreadsheet_id=? AND g.round_id=? AND g.c_job_id=? AND g.predecessor=? AND g.cursor_digest=? AND g.plan_digest=?
        AND g.receipt_digest=? AND g.operation_token=? AND g.lease_token=? AND g.grant_digest=? AND g.external_fence_digest=?
        AND ${integrity}`).bind(book,...key).first<Recorded&{projection_manifest:string;item_count:number}>();
    if(!record||await hash(record.projection_manifest)!==record.manifest_digest||
      await releaseCFinalAdmissionDigest(book,key,record)!==record.admission_digest||!stable())return reconcile;
    return {outcome:'C_FINAL_ADMITTED',admissionToken:record.admission_token,admissionDigest:record.admission_digest,
      itemCount:record.item_count} as const;
  }catch{return reconcile;}
}

/** Independently prove all C projections and admit FINAL under the still-held
 * original operation. A later typed action owns any notice change. */
export async function admitReleaseCFinal(env:FinalEnv,job:SheetsSyncJob,selection:Selection){
  try{
    const request={...selection},key=selectionKey(request),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    if(!key||!version||!pilotUuid.test(version)||!email||!/^[-a-z0-9]+@[-a-z0-9]+\.iam\.gserviceaccount\.com$/.test(email)||
      job.kind!=='SHEETS_SYNC')return reconcile;
    const profile=captureReleaseBAdoptionProfile(env),bound=await bindReleaseBLeaseScope(env,job);
    if(!profile||!bound)return reconcile;
    const production=productionScope(env);
    const stable=()=>productionScope(env)===production&&bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===version&&
      env.GOOGLE_SERVICE_ACCOUNT_EMAIL===email&&env.ISSUE348_ROUND_C_FINAL_ADMISSION_ENABLED==='true';
    if(!stable())return reconcile;
    const db=new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db);
    const sheets={...env,DB:db};
    const [book,,,expense,trace,...tabs]=bound.args;
    if(typeof book!=='string')return reconcile;
    if(!(await db.prepare(`SELECT 1 AS ok WHERE ${integrity}`).first<{ok:number}>())?.ok||!stable())return reconcile;
    let cursorView:string=cursorViews[request.predecessor];
    if(request.predecessor==='DETAIL'){
      const plan=await db.prepare(`SELECT item_count FROM serial_pilot_release_c_detail_plans
        WHERE round_id=? AND plan_digest=? AND receipt_digest=?`).bind(request.roundId,request.planDigest,request.receiptDigest)
        .first<{item_count:number}>();
      if(!plan||plan.item_count<1||!stable())return reconcile;
      if(plan.item_count>1)cursorView='serial_pilot_release_c_final_recurring_predecessor';
    }
    const reader=await releaseCFinalAdmissionReaderDigest(email);
    const authority=`FROM ${cursorView} p
      JOIN serial_pilot_release_c_final_admission_grants g ON g.round_id=p.round_id AND g.spreadsheet_id=p.spreadsheet_id
        AND g.c_job_id=p.c_job_id AND g.cursor_digest=p.cursor_digest AND g.plan_digest=p.plan_digest
        AND g.receipt_digest=p.receipt_digest AND g.operation_token=p.operation_token AND g.lease_token=p.lease_token
      WHERE p.spreadsheet_id=? AND p.c_expense_id=? AND p.c_trace_id=? AND p.notice_sheet_name=?
        AND p.daily_sheet_id=? AND p.daily_sheet_name=? AND p.raw_sheet_id=? AND p.raw_sheet_name=?
        AND p.detail_sheet_id=? AND p.detail_sheet_name=? AND p.round_id=? AND p.c_job_id=? AND g.predecessor=?
        AND p.cursor_digest=? AND p.plan_digest=? AND p.receipt_digest=? AND p.operation_token=? AND p.lease_token=?
        AND g.grant_digest=? AND g.external_fence_digest=? AND g.worker_version=? AND g.reader_digest=?
        AND g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
        AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
    const args=[book,expense,trace,...tabs,...key,version,reader];
    const scope=await db.prepare(`SELECT p.* ${authority}`).bind(...args).first<Candidate>();
    if(!scope||!stable())return reconcile;
    const origin=production?await loadCFinalAdmissionOrigin(db,book,request,true):null;
    if(production&&(!origin||(await db.prepare(origin.sql).bind(...origin.args).first<{ok:number}>())?.ok!==1||!stable()))return reconcile;
    const recorded=async()=>{
      const outcome=await db.prepare(`SELECT a.admission_token,a.admission_digest,a.manifest_digest,a.provider_digest,a.scope_witness
        FROM serial_pilot_release_c_final_admissions a
        WHERE a.round_id=? AND a.grant_digest=?`).bind(request.roundId,request.grantDigest).first<Recorded>();
      if(!outcome||outcome.scope_witness!==scopeWitness(scope)||await releaseCFinalAdmissionDigest(book,key,outcome)!==outcome.admission_digest||!stable())return null;
      return {outcome:'C_FINAL_ADMITTED',admissionToken:outcome.admission_token,admissionDigest:outcome.admission_digest,
        itemCount:scope.item_count} as const;
    };
    const prior=await recorded();
    if(prior)return prior;
    if(!stable()||!await assertContinuousDailyActivated(sheets)||!stable())return reconcile;
    const witnessed=`AND p.c_epoch_id=? AND p.c_source_revision=? AND p.c_source_digest=? AND p.plan_json=?
      AND p.ready_status=? AND p.ready_stamp=? AND p.pause_stamp=? AND p.admitted_at=? AND p.lease_until=?
      AND p.pacing_total_admissions=? AND p.claim_updated_at=?`;
    const pins=[...args,scope.c_epoch_id,scope.c_source_revision,scope.c_source_digest,scope.plan_json,scope.ready_status,
      scope.ready_stamp,scope.pause_stamp,scope.admitted_at,scope.lease_until,scope.pacing_total_admissions,scope.claim_updated_at];
    const authorize=async()=>{
      if(!stable())return false;
      const current=db.prepare(`SELECT 1 AS ok ${authority} ${witnessed}`).bind(...pins);
      if(!origin)return (await current.first<{ok:number}>())?.ok===1&&stable();
      const results=await db.batch<{ok:number}>([db.prepare(origin.sql).bind(...origin.args),current]);
      return results.length===2&&results.every(r=>r.success&&r.results?.length===1&&r.results[0]?.ok===1)&&stable();
    };
    const readSource=()=>readReleaseCFinalAdmissionSource(sheets,job,request.operationToken,{...request,worker:version,reader});
    const source=await readSource();
    if(!source||source.revision!==scope.c_source_revision||source.digest!==scope.c_source_digest||!stable()||
      JSON.stringify(planStableExpenseProjections(source).details.map(item=>item.itemId))!==scope.plan_json)return reconcile;
    const projections=await readReleaseCFinalManifest(db,scope);
    if(!projections||!await authorize())return reconcile;
    const budget=new ReviewRequestBudget(32,'invocation'),oauth=await createGoogleOAuthLease(sheets,budget,60_000);
    const verified=await proveScopedFinalProvider('C',sheets,job,{...scope,raw_rows:projections.rawRows,detail_rows:projections.detailRows},
      source,projections.projections,{stable,allow:authorize,readSource},
      {notice:{status:scope.ready_status,stamp:scope.ready_stamp},budget,oauth});
    if(!verified||!stable())return reconcile;
    const receipt={admission_token:crypto.randomUUID(),scope_witness:scopeWitness(scope),manifest_digest:await hash(projections.manifest),
      provider_digest:verified.providerDigest};
    const digest=await releaseCFinalAdmissionDigest(book,key,receipt);
    if(!stable())return reconcile;
    const apply=db.prepare(`INSERT INTO serial_pilot_release_c_final_admissions
      (round_id,grant_digest,admission_token,scope_witness,projection_manifest,manifest_digest,provider_digest,admission_digest,recorded_at)
      SELECT p.round_id,g.grant_digest,?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now') ${authority} ${witnessed}`)
      .bind(receipt.admission_token,receipt.scope_witness,projections.manifest,receipt.manifest_digest,receipt.provider_digest,digest,...pins);
    try{
      if(origin){
        const guard=db.prepare(`WITH lineage AS MATERIALIZED (${origin.sql})
          SELECT CASE WHEN EXISTS(SELECT 1 FROM lineage) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`).bind(...origin.args);
        await db.batch([guard,apply]);
      }else await apply.run();
    }catch{/* Confirm only the retained admission for this exact grant. */}
    return await recorded()??reconcile;
  }catch{return reconcile;}
}
