import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { batchUpdateSpreadsheetWithReply } from './client';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { createGoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { hasProtectedBDailySpend } from './release-b-daily-proof';
import { proveScopedFinalProvider } from './release-final-postimage';
import { verifyReleaseBFinalProofEvidence, type ReleaseBFinalProofEvidence } from './release-b-final-proof';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeCompareAndSwapRequests, stableNoticeTimestamp } from './stable-edit-notice';
import { planStableExpenseProjections } from './stable-expense-projection-plan';
import { readReleaseBFinalCloseSource } from './stable-expense-source';

type CloseEnv=Env&{ ISSUE348_ROUND_B_FINAL_CLOSE_ENABLED?:string };
type Mode='DISPATCH'|'OBSERVE';
export type ReleaseBFinalCloseSelection={
  roundId:string;fingerprint:string;jobId:string;operationToken:string;leaseToken:string;admissionToken:string;
  planDigest:string;pauseDigest:string;proofSealToken:string;proofDigest:string;grantDigest:string;externalFenceDigest:string;
};
type Selection=ReleaseBFinalCloseSelection;
type Proof=ReleaseBFinalProofEvidence&{final_proof_grant_digest:string;final_proof_fence:string};
type Scope=Proof&{next_ready_status:string;observer_attempt_token:string|null;posting_month:string;lease_until:string;grant_expires_at:string};
type Attempt={attempt_token:string;ready_status:string;ready_stamp:string;request_body:string;request_digest:string;dispatch_token:string|null};
export type ReleaseBFinalCloseEvidence=Proof&{
  close_token:string;close_digest:string;recorded_ready_status:string;recorded_ready_stamp:string;
  ready_attempt_token:string;ready_dispatch_token:string;ready_request_body:string;ready_request_digest:string;
  close_observer_grant_digest:string;close_observer_fence:string;close_dispatch_fence:string;
};
type History=ReleaseBFinalCloseEvidence;

const reconcile={outcome:'RECONCILE'} as const;
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const hash=(values:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(values)).buffer);
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_integrity)';
const authority=`FROM serial_pilot_release_b_final_close_authority p
  WHERE p.spreadsheet_id=? AND p.close_worker=? AND p.close_reader=? AND p.expense_id=? AND p.trace_id=?
    AND p.notice_sheet_name=? AND p.daily_sheet_id=? AND p.daily_sheet_name=? AND p.raw_sheet_id=? AND p.raw_sheet_name=?
    AND p.detail_sheet_id=? AND p.detail_sheet_name=? AND p.round_id=? AND p.incident_fingerprint=? AND p.job_id=?
    AND p.operation_token=? AND p.lease_token=? AND p.admission_token=? AND p.plan_digest=? AND p.pause_digest=?
    AND p.seal_token=? AND p.proof_digest=? AND p.close_grant_digest=? AND p.close_fence=? AND p.mode=? AND ${integrity}`;
const witnessed=`AND p.stage_index=? AND p.item_count=? AND p.source_revision=? AND p.source_digest=?
  AND p.provider_digest=? AND p.manifest_digest=? AND p.next_ready_status=?`;
const fresh='NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_attempts a WHERE a.operation_token=p.operation_token)';
const original=`EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_attempts a WHERE a.operation_token=p.operation_token
  AND a.round_id=p.round_id AND a.stage_index=p.stage_index AND a.grant_digest=p.close_grant_digest
  AND a.ready_status=p.next_ready_status AND a.attempt_token=? AND a.request_digest=?)`;
const spent=`EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_spends s WHERE s.operation_token=p.operation_token
  AND s.attempt_token=? AND s.dispatch_token=? AND s.request_digest=?)`;
const evidence=`EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proof_manifests m
  WHERE m.round_id=p.round_id AND m.operation_token=p.operation_token AND m.projection_manifest=p.projection_manifest)`;
const history=`FROM serial_pilot_release_b_final_close_lineage p
  WHERE p.spreadsheet_id=? AND p.round_id=? AND p.incident_fingerprint=? AND p.job_id=? AND p.operation_token=?
    AND p.lease_token=? AND p.admission_token=? AND p.plan_digest=? AND p.pause_digest=? AND p.seal_token=? AND p.proof_digest=?`;

function selectionKey(selection:Selection) {
  const {roundId,fingerprint,jobId,operationToken,leaseToken,admissionToken,planDigest,pauseDigest,proofSealToken,
    proofDigest,grantDigest,externalFenceDigest}=selection;
  if(![roundId,operationToken,leaseToken,admissionToken,proofSealToken].every(value=>pilotUuid.test(value))||
    !isPilotJobId(jobId,false)||![fingerprint,planDigest,pauseDigest,proofDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value))) return null;
  return [roundId,fingerprint,jobId,operationToken,leaseToken,admissionToken,planDigest,pauseDigest,
    proofSealToken,proofDigest,grantDigest,externalFenceDigest] as const;
}

export function releaseBFinalCloseReaderDigest(email:string,mode:Mode) {
  return hash(['MP348_RELEASE_B_FINAL_CLOSE_AUTHORITY_V1',mode,email]);
}

function proofEvidence(book:string,selection:Selection,p:Proof) {
  return verifyReleaseBFinalProofEvidence(book,{...selection,grantDigest:p.final_proof_grant_digest,externalFenceDigest:p.final_proof_fence},p);
}

function readyRequest(p:Proof,readyStatus:string,readyStamp:string) {
  return stableNoticeCompareAndSwapRequests(p.notice_sheet_id,['พักแก้ไฟล์',p.pause_stamp],[readyStatus,readyStamp]);
}

function readyRequestDigest(book:string,request:Selection,p:Proof,body:string) {
  return hash(['MP348_RELEASE_B_FINAL_READY_POST_V1',book,request.roundId,request.operationToken,request.leaseToken,
    request.admissionToken,request.planDigest,request.pauseDigest,request.proofSealToken,request.proofDigest,
    p.stage_index,p.provider_digest,':batchUpdate',body]);
}

export async function matchesReleaseBFinalCloseRequest(book:string,request:Selection,p:Proof,attempt:Attempt) {
  return JSON.stringify({requests:readyRequest(p,attempt.ready_status,attempt.ready_stamp)})===attempt.request_body&&
    await readyRequestDigest(book,request,p,attempt.request_body)===attempt.request_digest;
}

function closeDigest(book:string,request:Selection,p:Proof,attempt:Attempt,token:string) {
  return hash(['MP348_RELEASE_B_FINAL_CLOSE_V1',book,request.roundId,request.fingerprint,request.jobId,request.operationToken,
    request.leaseToken,request.admissionToken,request.planDigest,request.pauseDigest,request.proofSealToken,request.proofDigest,
    p.source_revision,p.source_digest,p.stage_index,p.item_count,p.manifest_digest,p.provider_digest,request.grantDigest,request.externalFenceDigest,
    attempt.attempt_token,attempt.dispatch_token,attempt.request_digest,attempt.ready_status,attempt.ready_stamp,token]);
}

function receipt(p:Pick<History,'item_count'|'close_digest'>) {
  return {outcome:'FINAL_CLOSED',stage:'FINAL',itemCount:p.item_count,closeDigest:p.close_digest} as const;
}

function hasOriginalFence(p:History) {
  return p.final_proof_fence===p.close_observer_fence&&p.final_proof_fence===p.close_dispatch_fence;
}

async function loadHistory(db:D1Database,book:string,key:NonNullable<ReturnType<typeof selectionKey>>,version?:string) {
  const requested=version?`p.close_observer_grant_digest=? AND p.close_observer_fence=? AND p.close_observer_worker=?`:
    `(p.close_dispatch_grant_digest=? AND p.close_dispatch_fence=? OR p.close_observer_grant_digest=? AND p.close_observer_fence=?)`;
  return db.prepare(`SELECT p.* ${history} AND ${requested} AND ${integrity}`)
    .bind(book,...key,...(version?[version]:[key[10],key[11]])).first<History>();
}

/** Verify the sealed READY transition and return the bound original projection evidence. */
export async function verifyReleaseBFinalCloseEvidence(book:string,request:Selection,p:ReleaseBFinalCloseEvidence) {
  const originalObserver={...request,grantDigest:p.close_observer_grant_digest,externalFenceDigest:p.close_observer_fence};
  const attempt={attempt_token:p.ready_attempt_token,dispatch_token:p.ready_dispatch_token,request_body:p.ready_request_body,
    request_digest:p.ready_request_digest,ready_status:p.recorded_ready_status,ready_stamp:p.recorded_ready_stamp};
  const projects=await proofEvidence(book,request,p);
  if(!projects||!await matchesReleaseBFinalCloseRequest(book,request,p,attempt)||
    await closeDigest(book,originalObserver,p,attempt,p.close_token)!==p.close_digest) return null;
  return projects;
}

/** Read the exact applied receipt without reacquiring a lease or provider authority. */
export async function readReleaseBFinalClose(env:Env,selection:Selection,servedVersion:string) {
  const request={...selection},key=selectionKey(request),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true';
  if(!key||!book||!pilotUuid.test(servedVersion)||!stable()) return reconcile;
  try {
    const production=env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
    if(production&&!await hasProtectedBDailySpend(db,request.roundId)) return reconcile;
    const known=await loadHistory(db,book,key);
    return known&&(!production||hasOriginalFence(known))&&
      await verifyReleaseBFinalCloseEvidence(book,request,known)&&stable()?receipt(known):reconcile;
  } catch {
    return reconcile;
  }
}

/** A reviewed physical writer exclusion must cover the fresh proof and paired notice transition. */
export async function transitionReleaseBFinalClose(env:CloseEnv,job:SheetsSyncJob,selection:Selection,mode:Mode) {
  try {
    const request={...selection},key=selectionKey(request),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    if(!key||!version||!pilotUuid.test(version)||!email||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email)||
      job.kind!=='SHEETS_SYNC'||(mode!=='DISPATCH'&&mode!=='OBSERVE')) return reconcile;
    const profile=captureReleaseBAdoptionProfile(env);
    if(!profile||env.ISSUE348_ROUND_B_FINAL_CLOSE_ENABLED!=='true') return reconcile;
    const bound=await bindReleaseBLeaseScope(env,job);
    if(!bound) return reconcile;
    const stable=()=>bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===version&&env.GOOGLE_SERVICE_ACCOUNT_EMAIL===email&&
      env.ISSUE348_ROUND_B_FINAL_CLOSE_ENABLED==='true';
    const [,,,entity,trace,...tabs]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets,reader=await releaseBFinalCloseReaderDigest(email,mode);
    const pins=[book,version,reader,entity,trace,...tabs,...key,mode];
    const production=env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
    const {roundId,operationToken,admissionToken,planDigest,pauseDigest,grantDigest,externalFenceDigest,proofSealToken,proofDigest}=request;
    if(production&&!await hasProtectedBDailySpend(db,roundId)) return reconcile;
    const protectedAuthority=production?`${authority} AND p.final_proof_fence=p.close_fence`:authority;
    const p=await db.prepare(`SELECT p.*,(SELECT expires_at FROM serial_pilot_release_b_final_close_grants
      WHERE grant_digest=p.close_grant_digest) AS grant_expires_at ${protectedAuthority}`).bind(...pins).first<Scope>();
    if(!p&&mode==='OBSERVE'&&stable()){
      const known=await loadHistory(db,book,key,version);
      return known&&(!production||hasOriginalFence(known))&&
        await verifyReleaseBFinalCloseEvidence(book,request,known)&&stable()?receipt(known):reconcile;
    }
    if(!p||!stable()||!await assertContinuousDailyActivated(sheets)||!stable()) return reconcile;
    const deadline=Date.parse(p.grant_expires_at),leaseUntil=Date.parse(p.lease_until);
    const active=()=>{
      if(!stable()) return false;
      if(!production) return true;
      const clock=Date.now();
      return clock<deadline&&(mode==='OBSERVE'||clock<leaseUntil)&&
        new Date(clock+7*60*60*1000).toISOString().slice(0,7)===p.posting_month;
    };
    if(!active()) return reconcile;
    const args=[...pins,p.stage_index,p.item_count,p.source_revision,p.source_digest,p.provider_digest,p.manifest_digest,p.next_ready_status];
    const live=`${protectedAuthority} ${witnessed}`;
    const projects=await proofEvidence(book,request,p);
    if(!projects||!active()) return reconcile;
    const readSource=()=>readReleaseBFinalCloseSource(sheets,job,operationToken,
      {roundId,grantDigest,planDigest,pauseDigest,proofSealToken,proofDigest,admissionToken,worker:version,reader,externalFenceDigest,mode});
    const source=await readSource();
    if(!source||source.revision!==p.source_revision||source.digest!==p.source_digest||
      JSON.stringify(planStableExpenseProjections(source).details.map(item=>item.itemId))!==p.plan_json||!active()) return reconcile;
    const existing=await db.prepare(`SELECT a.attempt_token,a.ready_status,a.ready_stamp,a.request_body,a.request_digest,s.dispatch_token
      FROM serial_pilot_release_b_final_close_attempts a LEFT JOIN serial_pilot_release_b_final_close_spends s
        ON s.operation_token=a.operation_token AND s.attempt_token=a.attempt_token AND s.request_digest=a.request_digest
      WHERE a.operation_token=? AND a.round_id=? AND a.stage_index=?
        ${production?`AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_grants g
          WHERE g.grant_digest=a.grant_digest AND g.external_fence_digest=?)`:''}`)
      .bind(operationToken,roundId,p.stage_index,...(production?[p.final_proof_fence]:[])).first<Attempt>();
    if(!active()||(mode==='DISPATCH'?existing!==null:!existing?.dispatch_token||existing.attempt_token!==p.observer_attempt_token)) return reconcile;

    const budget=new ReviewRequestBudget(32,'invocation'),oauth=await createGoogleOAuthLease(sheets,budget,60_000);
    const prove=async(status:string,stamp:string,predicate:string,parameters:string[])=>{
      const allow=async()=>active()&&(await db.prepare(`SELECT 1 AS ok ${live} AND ${predicate}`)
        .bind(...args,...parameters).first<{ok:number}>())?.ok===1&&active();
      return (await proveScopedFinalProvider('B',sheets,job,p,source,projects,{stable:active,allow,readSource},
        {notice:{status,stamp},budget,oauth}))?.providerDigest===p.provider_digest&&active();
    };
    if(mode==='OBSERVE'&&existing?.dispatch_token){
      if(existing.ready_status!==p.next_ready_status||!await matchesReleaseBFinalCloseRequest(book,request,p,existing)||!active()) return reconcile;
      const proofPins=[existing.attempt_token,existing.dispatch_token,existing.request_digest];
      const token=crypto.randomUUID(),closed=await closeDigest(book,request,p,existing,token);
      const apply=db.prepare(`INSERT INTO serial_pilot_release_b_final_closes
        (operation_token,round_id,stage_index,lease_token,admission_token,final_seal_token,final_proof_digest,
         attempt_token,dispatch_token,observation_grant_digest,close_token,close_digest,closed_at)
        SELECT p.operation_token,p.round_id,p.stage_index,p.lease_token,p.admission_token,p.seal_token,p.proof_digest,
          ?,?,p.close_grant_digest,?,?,${now} ${live} AND p.observer_attempt_token=? AND ${spent} AND ${evidence}`)
        .bind(existing.attempt_token,existing.dispatch_token,token,closed,...args,existing.attempt_token,...proofPins);
      if(!await prove(existing.ready_status,existing.ready_stamp,`p.observer_attempt_token=? AND ${spent}`,
        [existing.attempt_token,...proofPins])) return reconcile;
      oauth.tokenFor(sheets);
      if(!active()) return reconcile;
      try { await apply.run(); } catch { /* Accept only a checked, applied receipt. */ }
      const known=await loadHistory(db,book,key,version);
      return known&&known.close_token===token&&known.close_digest===closed&&
        await verifyReleaseBFinalCloseEvidence(book,request,known)&&stable()?receipt(known):reconcile;
    }

    if(!budget.reserveMutation()) return reconcile;
    try {
      if(!await prove('พักแก้ไฟล์',p.pause_stamp,fresh,[])) return reconcile;
      const stamp=stableNoticeTimestamp();
      if(stamp===p.pause_stamp||!active()) return reconcile;
      const requests=readyRequest(p,p.next_ready_status,stamp),body=JSON.stringify({requests}),requestDigest=await readyRequestDigest(book,request,p,body);
      const attempt=crypto.randomUUID(),dispatch=crypto.randomUUID();
      if(!active()) return reconcile;
      const prepared=await db.prepare(`INSERT INTO serial_pilot_release_b_final_close_attempts
        (operation_token,round_id,stage_index,grant_digest,attempt_token,ready_status,ready_stamp,request_body,request_digest,prepared_at)
        SELECT p.operation_token,p.round_id,p.stage_index,p.close_grant_digest,?,?,?,?,?,${now}
        ${live} AND ${fresh} RETURNING attempt_token`)
        .bind(attempt,p.next_ready_status,stamp,body,requestDigest,...args).first<{attempt_token:string}>();
      if(prepared?.attempt_token!==attempt||!active()) return reconcile;
      const spend=db.prepare(`INSERT INTO serial_pilot_release_b_final_close_spends
        (operation_token,attempt_token,dispatch_token,request_digest,started_at)
        SELECT p.operation_token,?,?,?,${now} ${live} AND ${original} RETURNING dispatch_token`)
        .bind(attempt,dispatch,requestDigest,...args,attempt,requestDigest);
      await batchUpdateSpreadsheetWithReply(sheets,requests,async()=>{
        oauth.tokenFor(sheets);
        if(!active()||(await spend.first<{dispatch_token:string}>())?.dispatch_token!==dispatch||!active()) throw Error('FINAL_READY_SPEND');
        const current=await db.prepare(`SELECT 1 AS ok ${live} AND ${original} AND ${spent} AND ${evidence}`)
          .bind(...args,attempt,requestDigest,attempt,dispatch,requestDigest).first<{ok:number}>();
        if(current?.ok!==1||!active()) throw Error('FINAL_READY_SPEND');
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
