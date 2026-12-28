import { detailStageEnabled } from '../../scripts/issue348-detail-profile.cjs';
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
import { cDetailAdmissionOrigin, loadReleaseCDetailReady, verifyReleaseCDetailPlan, type ReleaseCDetailPlanEvidence } from './release-c-detail-admission';
import { loadReleaseCRawProofPause, proveReleaseCRawPhysical } from './release-c-raw-proof';
import type { ReleaseCRawReadyEvidence } from './release-c-raw-ready';
import { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeCompareAndSwapRequests, stableNoticeStyleFingerprint, stableNoticeTimestamp } from './stable-edit-notice';
import { planStableExpenseProjections } from './stable-expense-projection-plan';
import { readReleaseCDetailPauseSource } from './stable-expense-source';

type PauseEnv=Env&{ISSUE348_ROUND_C_DETAIL_PAUSE_ENABLED?:string};
type Mode='DISPATCH'|'OBSERVE';
export type ReleaseCDetailPauseSelection={
  roundId:string;cJobId:string;receiptDigest:string;planDigest:string;operationToken:string;leaseToken:string;
  stageIndex:number;itemId:string;grantDigest:string;externalFenceDigest:string;
};
type Selection=ReleaseCDetailPauseSelection;
type Scope=ReleaseCDetailPlanEvidence&{
  stage_index:number;admitted_at:string;pacing_total_admissions:number;incident_fingerprint:string;
  origin_notice_identity:string;notice_style_digest:string;notice_sheet_id:number;raw_ready_status:string;raw_ready_stamp:string;
};
type Intent={attempt_token:string;pause_stamp:string;request_body:string;request_digest:string};
type Spend=Intent&{dispatch_token:string;dispatch_grant_digest:string;dispatch_fence:string};
export type ReleaseCDetailPauseEvidence=Scope&{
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
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_integrity)';
const keyWhere=`a.round_id=? AND a.c_job_id=? AND a.receipt_digest=? AND a.plan_digest=? AND a.operation_token=? AND a.lease_token=?
  AND a.stage_index=? AND a.first_item_id=?`;
const authority=`FROM serial_pilot_release_c_detail_pause_authority a WHERE a.spreadsheet_id=? AND a.pause_worker=? AND a.pause_reader=?
  AND a.c_expense_id=? AND a.c_trace_id=? AND a.notice_sheet_name=? AND a.daily_sheet_id=? AND a.daily_sheet_name=?
  AND a.raw_sheet_id=? AND a.raw_sheet_name=? AND a.detail_sheet_id=? AND a.detail_sheet_name=?
  AND ${keyWhere} AND a.pause_grant_digest=? AND a.pause_fence=? AND a.mode=? AND ${integrity}`;
const witness=`AND a.incident_fingerprint=? AND a.c_epoch_id=? AND a.c_source_revision=? AND a.c_source_digest=?
  AND a.ready_digest=? AND a.raw_ready_status=? AND a.raw_ready_stamp=? AND a.raw_proof_digest=?
  AND a.origin_notice_identity=? AND a.notice_style_digest=? AND a.admitted_at=? AND a.pacing_total_admissions=? AND a.plan_json=?`;
const fresh='NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_attempts t WHERE t.operation_token=a.operation_token)';
const original=`EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_attempts t WHERE t.operation_token=a.operation_token
  AND t.grant_digest=a.pause_grant_digest AND t.attempt_token=? AND t.request_digest=?)`;
const spent=`EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_spent s WHERE s.operation_token=a.operation_token
  AND s.round_id=a.round_id AND s.receipt_digest=a.receipt_digest AND s.plan_digest=a.plan_digest AND s.lease_token=a.lease_token
  AND s.stage_index=a.stage_index AND s.item_id=a.first_item_id AND s.attempt_token=? AND s.dispatch_token=? AND s.request_digest=?)`;

const productionScope=(env:Env)=>env.APP_ENV==='production'||env.RUNTIME_MODE==='production';

/** Immutable 0108 grant and exact receipt, independent of the expanded 0109 live view. */
export function cDetailPauseOrigin(prior:ReleaseCRawReadyEvidence,plan:ReleaseCDetailPlanEvidence,live:boolean){
  const parent=cDetailAdmissionOrigin(prior,live);
  const sql=parent.sql+`
    AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans plan
      JOIN serial_pilot_release_c_detail_admission_grants ad ON ad.grant_digest=plan.grant_digest AND ad.round_id=plan.round_id
        AND ad.c_job_id=? AND ad.external_fence_digest=? AND ad.raw_operation_token=? AND ad.raw_lease_token=?
        AND ad.ready_digest=plan.ready_digest AND ad.approved_at<=plan.admitted_at AND plan.admitted_at<ad.expires_at
        AND (ad.revoked_at IS NULL OR plan.admitted_at<=ad.revoked_at)
      WHERE plan.round_id=? AND plan.ready_digest=? AND plan.grant_digest=? AND plan.receipt_digest=? AND plan.plan_digest=?
        AND plan.admission_token=? AND plan.operation_token IS NULLIF(?,'') AND plan.lease_token IS NULLIF(?,''))`+
    (live?` AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_admission_grants active
      WHERE active.round_id=? AND active.revoked_at IS NULL AND active.expires_at>${now})`:'');
  const args=[...parent.args,plan.c_job_id,plan.detail_fence,plan.raw_operation_token,plan.raw_lease_token,
    plan.round_id,plan.ready_digest,plan.grant_digest,plan.receipt_digest,plan.plan_digest,plan.admission_token,
    plan.operation_token??'',plan.lease_token??'',...(live?[plan.round_id]:[])];
  return {sql,args};
}

export function cDetailPauseFenced(prior:ReleaseCRawReadyEvidence,p:ReleaseCDetailPlanEvidence,fence:string){
  return p.detail_fence===fence&&prior.raw_proof_fence===fence&&prior.raw_ready_dispatch_fence===fence&&prior.raw_ready_observer_fence===fence;
}

function selectionKey(request:Selection) {
  const {roundId,cJobId,receiptDigest,planDigest,operationToken,leaseToken,stageIndex,itemId,grantDigest,externalFenceDigest}=request;
  if(![roundId,operationToken,leaseToken].every(value=>pilotUuid.test(value))||!isPilotJobId(cJobId,false)||
    ![receiptDigest,planDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value))||
    stageIndex!==1||!itemIdPattern.test(itemId))return null;
  return [roundId,cJobId,receiptDigest,planDigest,operationToken,leaseToken,stageIndex,itemId,grantDigest,externalFenceDigest] as const;
}

export function releaseCDetailPauseReaderDigest(email:string,mode:Mode) {
  return hash(['MP348_RELEASE_C_DETAIL_PAUSE_AUTHORITY_V1',mode,email]);
}

function requestsFor(p:Scope,stamp:string) {
  return stableNoticeCompareAndSwapRequests(p.notice_sheet_id,[p.raw_ready_status,p.raw_ready_stamp],[paused,stamp]);
}

function requestDigest(book:string,p:Scope,body:string) {
  return hash(['MP348_RELEASE_C_DETAIL_PAUSE_POST_V1',book,p.round_id,p.c_job_id,p.incident_fingerprint,p.c_epoch_id,p.c_source_revision,
    p.c_source_digest,p.ready_digest,p.raw_proof_digest,p.receipt_digest,p.plan_digest,p.operation_token,p.lease_token,p.stage_index,
    p.first_item_id,p.origin_notice_identity,p.notice_style_digest,':batchUpdate',body]);
}

function observationDigest(book:string,request:Selection,p:Scope,s:Spend) {
  return hash(['MP348_RELEASE_C_DETAIL_PAUSE_V1',book,...selectionKey(request)!,p.c_epoch_id,p.ready_digest,p.raw_proof_digest,
    p.admitted_at,p.pacing_total_admissions,s.attempt_token,s.dispatch_token,s.dispatch_grant_digest,s.dispatch_fence,
    s.request_digest,paused,s.pause_stamp]);
}

async function verifyIntent(book:string,p:Scope,i:Intent) {
  return pilotUuid.test(i.attempt_token)&&i.pause_stamp>p.raw_ready_stamp&&
    JSON.stringify({requests:requestsFor(p,i.pause_stamp)})===i.request_body&&await requestDigest(book,p,i.request_body)===i.request_digest;
}

/** Authenticate the notice, independent observer, and underlying plan for the sealed ordinal. */
export async function verifyReleaseCDetailPauseEvidence(book:string,request:Selection,p:ReleaseCDetailPauseEvidence,prior:ReleaseCRawReadyEvidence) {
  if(!selectionKey(request)||book!==p.spreadsheet_id||p.round_id!==request.roundId||p.c_job_id!==request.cJobId||
    p.receipt_digest!==request.receiptDigest||p.plan_digest!==request.planDigest||p.operation_token!==request.operationToken||
    p.lease_token!==request.leaseToken||p.stage_index!==request.stageIndex||p.first_item_id!==request.itemId||p.next_stage!=='DETAIL')return false;
  const writer=request.grantDigest===p.detail_pause_dispatch_grant_digest&&request.externalFenceDigest===p.detail_pause_dispatch_fence;
  const observer=request.grantDigest===p.detail_pause_observer_grant_digest&&request.externalFenceDigest===p.detail_pause_observer_fence;
  if(!writer&&!observer)return false;
  const ordered=await verifyReleaseCDetailPlan(book,p,prior);
  if(!ordered||ordered[0]!==request.itemId||p.raw_ready_status!==prior.raw_ready_status||p.raw_ready_stamp!==prior.raw_ready_stamp||
    p.notice_sheet_id!==prior.notice_sheet_id||p.origin_notice_identity!==prior.origin_notice_identity||
    p.notice_style_digest!==prior.notice_style_digest||p.incident_fingerprint!==prior.incident_fingerprint)return false;
  const observed={...request,grantDigest:p.detail_pause_observer_grant_digest,externalFenceDigest:p.detail_pause_observer_fence};
  const s:Spend={attempt_token:p.detail_pause_attempt_token,dispatch_token:p.detail_pause_dispatch_token,pause_stamp:p.detail_pause_stamp,
    request_body:p.detail_pause_request_body,request_digest:p.detail_pause_request_digest,
    dispatch_grant_digest:p.detail_pause_dispatch_grant_digest,dispatch_fence:p.detail_pause_dispatch_fence};
  return pilotUuid.test(s.dispatch_token)&&await verifyIntent(book,p,s)&&await observationDigest(book,observed,p,s)===p.detail_pause_digest;
}

function receipt(p:ReleaseCDetailPauseEvidence) {
  return {successorJobId:p.c_job_id,stageIndex:p.stage_index,itemId:p.first_item_id,pauseDigest:p.detail_pause_digest,verifiedAt:p.detail_pause_verified_at};
}

function loadHistory(db:D1Database,book:string,key:NonNullable<ReturnType<typeof selectionKey>>,attached=false) {
  const relation=attached?'serial_pilot_release_c_detail_pause_attached':'serial_pilot_release_c_detail_pause_positive';
  const observer='a.detail_pause_observer_grant_digest=? AND a.detail_pause_observer_fence=?';
  return db.prepare(`SELECT a.* FROM ${relation} a WHERE a.spreadsheet_id=? AND ${keyWhere}
    AND (${attached?observer:`(${observer}) OR (a.detail_pause_dispatch_grant_digest=? AND a.detail_pause_dispatch_fence=?)`}) AND ${integrity}`)
    .bind(book,...key,...(attached?[]:[key[8],key[9]])).first<ReleaseCDetailPauseEvidence>();
}

function loadPrior(db:D1Database,book:string,p:Scope) {
  return loadReleaseCDetailReady(db,book,{roundId:p.round_id,cJobId:p.c_job_id,readyDigest:p.ready_digest,
    rawOperationToken:p.raw_operation_token,rawLeaseToken:p.raw_lease_token});
}

/** A retained receipt may be read after replacement without granting control of the claim. */
export async function readReleaseCDetailPause(env:Env,selection:Selection,servedVersion:string) {
  const request={...selection},key=selectionKey(request),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const production=productionScope(env);
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    productionScope(env)===production&&env.ISSUE348_ROUND_READ_ENABLED==='true';
  if(!book||!key||!pilotUuid.test(servedVersion)||!stable())return reconcile;
  try {
    const p=await loadHistory(db,book,key);
    if(!p)return reconcile;
    const prior=await loadPrior(db,book,p);
    if(production){
      if(!prior||!cDetailPauseFenced(prior,p,request.externalFenceDigest)||p.detail_pause_dispatch_fence!==p.detail_fence||
        p.detail_pause_observer_fence!==p.detail_fence)return reconcile;
      const origin=cDetailPauseOrigin(prior,p,false);
      if(!(await db.prepare(origin.sql).bind(...origin.args).first<{ok:number}>())?.ok)return reconcile;
    }
    return prior&&await verifyReleaseCDetailPauseEvidence(book,request,p,prior)&&stable()?
      {outcome:'C_DETAIL_PAUSE_HISTORY',...receipt(p)} as const:reconcile;
  } catch {
    return reconcile;
  }
}

/** The external writer fence covers both notice-cell predicates and the final grouped read. */
export async function transitionReleaseCDetailPause(env:PauseEnv,job:SheetsSyncJob,selection:Selection,mode:Mode) {
  try {
    const request={...selection},key=selectionKey(request),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    if(!key||!version||!pilotUuid.test(version)||!email||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email)||
      (mode!=='DISPATCH'&&mode!=='OBSERVE'))return reconcile;
    const profile=captureReleaseBAdoptionProfile(env);
    if(!profile||!detailStageEnabled(env, 'ISSUE348_ROUND_C_DETAIL_PAUSE_ENABLED'))return reconcile;
    const bound=await bindReleaseBLeaseScope(env,job);
    if(!bound)return reconcile;
    const production=productionScope(env);
    const stable=()=>bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===version&&productionScope(env)===production&&
      env.GOOGLE_SERVICE_ACCOUNT_EMAIL===email&&detailStageEnabled(env, 'ISSUE348_ROUND_C_DETAIL_PAUSE_ENABLED');
    const [,,,...physical]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets,reader=await releaseCDetailPauseReaderDigest(email,mode);
    const pins=[book,version,reader,...physical,...key,mode];
    if(production){
      const grant=await db.prepare(`SELECT 1 AS ok FROM serial_pilot_release_c_detail_pause_grants
        WHERE round_id=? AND receipt_digest=? AND plan_digest=? AND operation_token=? AND lease_token=? AND stage_index=?
          AND item_id=? AND grant_digest=? AND external_fence_digest=? AND worker_version=? AND reader_digest=? AND mode=?
          AND revoked_at IS NULL AND approved_at<=${now} AND expires_at>${now}`)
        .bind(request.roundId,request.receiptDigest,request.planDigest,request.operationToken,request.leaseToken,request.stageIndex,
          request.itemId,request.grantDigest,request.externalFenceDigest,version,reader,mode).first<{ok:number}>();
      if(!grant||!stable())return reconcile;
    }
    const p=await db.prepare(`SELECT a.* ${authority} ${mode==='DISPATCH'?`AND ${fresh}`:''}`).bind(...pins)
      .first<Scope&{observer_attempt_token:string|null}>();
    if(!p||!stable())return reconcile;
    const ready=await loadPrior(db,book,p),ordered=ready&&await verifyReleaseCDetailPlan(book,p,ready);
    if(!ready||!ordered||ordered[0]!==request.itemId||p.raw_ready_status!==ready.raw_ready_status||
      p.raw_ready_stamp!==ready.raw_ready_stamp||p.notice_sheet_id!==ready.notice_sheet_id||!stable())return reconcile;
    const origin=cDetailPauseOrigin(ready,p,true);
    const lineage=async()=>!production||cDetailPauseFenced(ready,p,request.externalFenceDigest)&&
      (await db.prepare(origin.sql).bind(...origin.args).first<{ok:number}>())?.ok===1;
    if(!await lineage()||!stable())return reconcile;
    const persist=async(statement:D1PreparedStatement):Promise<Record<string,unknown>|null>=>{
      if(!production)return statement.first();
      const guard=db.prepare(`WITH lineage AS MATERIALIZED (${origin.sql})
        SELECT CASE WHEN EXISTS(SELECT 1 FROM lineage) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`).bind(...origin.args);
      const applied=await db.batch<Record<string,unknown>>([guard,statement]);
      return applied[1]?.results?.[0]??null;
    };
    const parent=await loadReleaseCRawProofPause(db,book,ready,true);
    const target=await assertContinuousDailyActivated(sheets),raw=resolveCarrierLedgerTarget(sheets,'EXPENSE_RAW'),detail=resolveCarrierLedgerTarget(sheets,'DETAIL');
    if(!parent||target?.sheetId!==ready.daily_sheet_id||target.sheet!==ready.daily_sheet_name||ready.notice_sheet_name!=='รายวัน'||
      raw.sheetId!==ready.raw_sheet_id||raw.sheet!==ready.raw_sheet_name||detail.sheetId!==ready.detail_sheet_id||
      detail.sheet!==ready.detail_sheet_name||!stable())return reconcile;
    const args=[...pins,p.incident_fingerprint,p.c_epoch_id,p.c_source_revision,p.c_source_digest,p.ready_digest,p.raw_ready_status,
      p.raw_ready_stamp,p.raw_proof_digest,p.origin_notice_identity,p.notice_style_digest,p.admitted_at,p.pacing_total_admissions,p.plan_json];
    const allow=async(predicate:string,values:string[])=>stable()&&
      (await db.prepare(`SELECT 1 AS ok ${authority} ${witness} AND ${predicate}`).bind(...args,...values).first<{ok:number}>())?.ok===1&&stable();
    const readSource=()=>readReleaseCDetailPauseSource(sheets,job,request.operationToken,{...request,worker:version,reader,mode});
    const budget=new ReviewRequestBudget(34,'invocation'),oauth=await createGoogleOAuthLease(sheets,budget,60_000);
    const prove=async(status:string,stamp:string,predicate:string,values:string[])=>{
      const source=await readSource();
      if(!source||source.revision!==p.c_source_revision||source.digest!==p.c_source_digest||!stable())return false;
      const current=planStableExpenseProjections(source).details.map(item=>item.itemId);
      if(JSON.stringify(current)!==p.plan_json)return false;
      const image=await proveReleaseCRawPhysical(sheets,job,ready,parent,source,target,{budget,oauth,stable,readSource,
        authorize:()=>allow(predicate,values)},{status,stamp},ordered);
      return image===ready.raw_preimage_digest&&stable();
    };

    if(mode==='OBSERVE'){
      const s=await db.prepare(`SELECT * FROM serial_pilot_release_c_detail_pause_spent WHERE operation_token=? AND attempt_token=?`)
        .bind(request.operationToken,p.observer_attempt_token).first<Spend>();
      if(!s||production&&s.dispatch_fence!==request.externalFenceDigest||!await verifyIntent(book,p,s)||!await prove(paused,s.pause_stamp,`a.observer_attempt_token=? AND ${spent}`,
        [s.attempt_token,s.attempt_token,s.dispatch_token,s.request_digest]))return reconcile;
      const observed=await observationDigest(book,request,p,s);
      oauth.tokenFor(sheets);
      if(!stable())return reconcile;
      try {
        await persist(db.prepare(`INSERT INTO serial_pilot_release_c_detail_pause_results
          (operation_token,attempt_token,dispatch_token,observation_grant_digest,pause_digest,verified_at)
          VALUES (?,?,?,?,?,${now}) RETURNING pause_digest`)
          .bind(request.operationToken,s.attempt_token,s.dispatch_token,request.grantDigest,observed));
      } catch { /* Accept only the exact positively observed attachment on readback. */ }
      const applied=await loadHistory(db,book,key,true);
      return applied?.detail_pause_digest===observed&&await verifyReleaseCDetailPauseEvidence(book,request,applied,ready)&&stable()?
        {outcome:'C_DETAIL_PAUSE_RECORDED',stage:'DETAIL',...receipt(applied)} as const:reconcile;
    }

    if(await stableNoticeStyleFingerprint(sheets,p.origin_notice_identity,p.raw_ready_status,p.raw_ready_stamp,budget,true,p.notice_sheet_id,
      ()=>allow(fresh,[]),oauth)!==p.notice_style_digest||!stable()||!budget.reserveMutation())return reconcile;
    try {
      const stamp=stableNoticeTimestamp();
      if(stamp<=p.raw_ready_stamp)return reconcile;
      const requests=requestsFor(p,stamp),body=JSON.stringify({requests}),digest=await requestDigest(book,p,body);
      const attempt=crypto.randomUUID(),dispatch=crypto.randomUUID();
      if(!stable())return reconcile;
      const saved=await persist(db.prepare(`INSERT INTO serial_pilot_release_c_detail_pause_attempts
        (operation_token,grant_digest,attempt_token,pause_stamp,request_body,request_digest,prepared_at)
        VALUES (?,?,?,?,?,?,${now}) RETURNING attempt_token`)
        .bind(request.operationToken,request.grantDigest,attempt,stamp,body,digest));
      if(saved?.attempt_token!==attempt||!stable())return reconcile;
      const spend=db.prepare(`INSERT INTO serial_pilot_release_c_detail_pause_spends
        (operation_token,attempt_token,dispatch_token,request_digest,started_at)
        VALUES (?,?,?,?,${now}) RETURNING dispatch_token`).bind(request.operationToken,attempt,dispatch,digest);
      await batchUpdateSpreadsheetWithReply(sheets,requests,async()=>{
        if(!await prove(p.raw_ready_status,p.raw_ready_stamp,original,[attempt,digest]))throw Error('C_DETAIL_PAUSE_PREIMAGE');
        oauth.tokenFor(sheets);
        if(!stable()||(await persist(spend))?.dispatch_token!==dispatch||!stable()||
          !await lineage()||!await allow(`${original} AND ${spent}`,[attempt,digest,attempt,dispatch,digest]))throw Error('C_DETAIL_PAUSE_SPEND');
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
