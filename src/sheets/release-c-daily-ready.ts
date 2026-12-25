import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { batchUpdateSpreadsheetWithReply } from './client';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { createGoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { protectedBDailySpend } from './release-b-daily-proof';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { proveReleaseCDailyPhysical, verifyReleaseCDailyProofEvidence, type ReleaseCDailyProofEvidence } from './release-c-daily-proof';
import { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeCompareAndSwapRequests, stableNoticeStyleFingerprint, stableNoticeTimestamp } from './stable-edit-notice';
import { readReleaseCDailyReadySource } from './stable-expense-source';

type ReadyEnv=Env&{ ISSUE348_ROUND_C_DAILY_READY_ENABLED?:string };
type Mode='DISPATCH'|'OBSERVE';
export type ReleaseCDailyReadySelection={
  roundId:string;cJobId:string;adoptionDigest:string;leaseToken:string;proofDigest:string;grantDigest:string;externalFenceDigest:string;
};
type Selection=ReleaseCDailyReadySelection;
type Scope=ReleaseCDailyProofEvidence&{next_ready_status:string;observer_attempt_token:string|null};
type Intent={attempt_token:string;ready_status:string;ready_stamp:string;request_body:string;request_digest:string};
type Spend=Intent&{dispatch_token:string;dispatch_grant_digest:string;dispatch_fence:string};
export type ReleaseCDailyReadyEvidence=ReleaseCDailyProofEvidence&{
  c_ready_attempt_token:string;c_ready_dispatch_token:string;c_ready_status:string;c_ready_stamp:string;c_ready_request_body:string;
  c_ready_request_digest:string;c_ready_dispatch_grant_digest:string;c_ready_dispatch_fence:string;c_ready_observer_grant_digest:string;
  c_ready_observer_fence:string;c_ready_digest:string;c_ready_verified_at:string;c_ready_next_stage:'EXPENSE_RAW';
};

const reconcile={outcome:'RECONCILE'} as const;
const pause='พักแก้ไฟล์';
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const hash=(data:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(data)).buffer);
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_integrity)';
const keyWhere='a.round_id=? AND a.c_job_id=? AND a.adoption_digest=? AND a.lease_token=? AND a.proof_digest=?';
const authority=`FROM serial_pilot_release_c_daily_ready_authority a WHERE a.spreadsheet_id=? AND a.ready_worker=?
  AND a.ready_reader=? AND a.c_expense_id=? AND a.c_trace_id=? AND a.notice_sheet_name=?
  AND a.daily_sheet_id=? AND a.daily_sheet_name=? AND a.raw_sheet_id=? AND a.raw_sheet_name=?
  AND a.detail_sheet_id=? AND a.detail_sheet_name=? AND ${keyWhere} AND a.ready_grant_digest=? AND a.ready_fence=? AND a.mode=? AND ${integrity}`;
const witness=`AND a.c_claim_token=? AND a.c_epoch_id=? AND a.c_source_revision=? AND a.c_source_digest=?
  AND a.pause_digest=? AND a.c_pause_stamp=? AND a.preimage_digest=? AND a.next_ready_status=?`;
const fresh='NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_attempts t WHERE t.round_id=a.round_id)';
const original=`EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_attempts t WHERE t.round_id=a.round_id
  AND t.grant_digest=a.ready_grant_digest AND t.ready_status=a.next_ready_status AND t.attempt_token=? AND t.request_digest=?)`;
const spent=`EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_spent s WHERE s.round_id=a.round_id AND s.proof_digest=a.proof_digest
  AND s.adoption_digest=a.adoption_digest AND s.lease_token=a.lease_token AND s.ready_status=a.next_ready_status
  AND s.attempt_token=? AND s.dispatch_token=? AND s.request_digest=?)`;

// Bind the original 0099 handoff, 0100 spend and 0101 proof to one fence.
// A verified parked bridge precedes B DAILY and therefore has no B spend.
export const protectedCDailyReadyOrigin=`SELECT 1 AS ok FROM serial_pilot_release_c_after_b_adoptions adoption
  JOIN serial_pilot_release_c_after_b_adoption_grants origin ON origin.grant_digest=adoption.grant_digest
    AND origin.round_id=adoption.round_id AND origin.external_fence_digest=?
  JOIN serial_pilot_release_c_daily_preparations d ON d.round_id=adoption.round_id AND d.adoption_digest=adoption.adoption_digest
    AND d.lease_token=adoption.lease_token AND d.c_claim_token=adoption.c_claim_token
  JOIN serial_pilot_release_c_daily_dispatches s ON s.round_id=d.round_id AND s.prepare_token=d.prepare_token
    AND s.request_digest=d.request_digest
  JOIN serial_pilot_release_c_daily_grants writer ON writer.grant_digest=d.grant_digest AND writer.round_id=d.round_id
    AND writer.adoption_digest=d.adoption_digest AND writer.lease_token=d.lease_token AND writer.external_fence_digest=?
  JOIN serial_pilot_release_c_daily_proofs p ON p.round_id=d.round_id AND p.dispatch_token=s.dispatch_token
    AND p.request_digest=s.request_digest
  JOIN serial_pilot_release_c_daily_proof_grants proof ON proof.grant_digest=p.grant_digest AND proof.round_id=p.round_id
    AND proof.dispatch_token=p.dispatch_token AND proof.request_digest=p.request_digest AND proof.external_fence_digest=?
  WHERE adoption.round_id=? AND adoption.c_job_id=? AND adoption.adoption_digest=? AND adoption.lease_token=? AND p.proof_digest=?
    AND (adoption.park_bridge_digest IS NOT NULL OR EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_dispatches b
      WHERE b.round_id=adoption.round_id AND ${protectedBDailySpend}))`;
export const priorCDailyGrantsInactive=`AND (writer.revoked_at<=${now} OR writer.expires_at<=${now})
  AND (proof.revoked_at<=${now} OR proof.expires_at<=${now})`;
const productionReady=(env:Env)=>env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
function originArgs(request:Selection) {
  const fence=request.externalFenceDigest;
  return [fence,fence,fence,request.roundId,request.cJobId,request.adoptionDigest,request.leaseToken,request.proofDigest];
}

function selectionKey(request:Selection) {
  const {roundId,cJobId,adoptionDigest,leaseToken,proofDigest,grantDigest,externalFenceDigest}=request;
  if(![roundId,leaseToken].every(value=>pilotUuid.test(value))||!isPilotJobId(cJobId,false)||
    ![adoptionDigest,proofDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value)))return null;
  return [roundId,cJobId,adoptionDigest,leaseToken,proofDigest,grantDigest,externalFenceDigest] as const;
}

export function releaseCDailyReadyReaderDigest(email:string,mode:Mode) {
  return hash(['MP348_RELEASE_C_DAILY_READY_AUTHORITY_V1',mode,email]);
}

function priorProof(book:string,p:ReleaseCDailyProofEvidence) {
  return verifyReleaseCDailyProofEvidence(book,{
    roundId:p.round_id,cJobId:p.c_job_id,adoptionDigest:p.adoption_digest,leaseToken:p.lease_token,dispatchToken:p.dispatch_token,
    requestDigest:p.request_digest,grantDigest:p.proof_grant_digest,externalFenceDigest:p.proof_fence,
  },p);
}

function requestsFor(p:ReleaseCDailyProofEvidence,status:string,stamp:string) {
  return stableNoticeCompareAndSwapRequests(p.notice_sheet_id,[pause,p.c_pause_stamp],[status,stamp]);
}

function requestDigest(book:string,request:Selection,p:ReleaseCDailyProofEvidence,body:string) {
  return hash(['MP348_C_DAILY_READY_POST_V1',book,request.roundId,request.cJobId,request.adoptionDigest,request.leaseToken,
    request.proofDigest,p.c_claim_token,p.c_epoch_id,p.c_source_revision,p.c_source_digest,p.c_pause_stamp,p.origin_notice_identity,
    p.notice_style_digest,':batchUpdate',body]);
}

function readyDigest(book:string,request:Selection,p:ReleaseCDailyProofEvidence,s:Spend) {
  return hash(['MP348_RELEASE_C_DAILY_READY_V1',book,...selectionKey(request)!,p.preimage_digest,p.pause_digest,
    s.attempt_token,s.dispatch_token,s.dispatch_grant_digest,s.dispatch_fence,s.request_digest,s.ready_status,s.ready_stamp,'EXPENSE_RAW']);
}

async function verifyIntent(book:string,request:Selection,p:ReleaseCDailyProofEvidence,intent:Intent) {
  return pilotUuid.test(intent.attempt_token)&&intent.ready_stamp>p.c_pause_stamp&&
    JSON.stringify({requests:requestsFor(p,intent.ready_status,intent.ready_stamp)})===intent.request_body&&
    await requestDigest(book,request,p,intent.request_body)===intent.request_digest;
}

/** Authenticate the original business proof, READY request and independent observation receipt. */
export async function verifyReleaseCDailyReadyEvidence(book:string,request:Selection,p:ReleaseCDailyReadyEvidence) {
  if(!selectionKey(request)||p.spreadsheet_id!==book||p.round_id!==request.roundId||p.c_job_id!==request.cJobId||
    p.adoption_digest!==request.adoptionDigest||p.lease_token!==request.leaseToken||p.proof_digest!==request.proofDigest||
    p.c_ready_next_stage!=='EXPENSE_RAW')return false;
  const observer={...request,grantDigest:p.c_ready_observer_grant_digest,externalFenceDigest:p.c_ready_observer_fence};
  const s:Spend={attempt_token:p.c_ready_attempt_token,dispatch_token:p.c_ready_dispatch_token,ready_status:p.c_ready_status,
    ready_stamp:p.c_ready_stamp,request_body:p.c_ready_request_body,request_digest:p.c_ready_request_digest,
    dispatch_grant_digest:p.c_ready_dispatch_grant_digest,dispatch_fence:p.c_ready_dispatch_fence};
  return pilotUuid.test(s.dispatch_token)&&await priorProof(book,p)&&await verifyIntent(book,request,p,s)&&
    await readyDigest(book,observer,p,s)===p.c_ready_digest;
}

function receipt(p:ReleaseCDailyReadyEvidence) {
  return {successorJobId:p.c_job_id,readyDigest:p.c_ready_digest,verifiedAt:p.c_ready_verified_at};
}

function loadHistory(db:D1Database,book:string,key:NonNullable<ReturnType<typeof selectionKey>>,cursor=false) {
  const relation=cursor?'serial_pilot_release_c_daily_ready_cursor':'serial_pilot_release_c_daily_ready_positive';
  const observer='a.c_ready_observer_grant_digest=? AND a.c_ready_observer_fence=?';
  return db.prepare(`SELECT a.* FROM ${relation} a WHERE a.spreadsheet_id=? AND ${keyWhere}
    AND (${cursor?observer:`(${observer}) OR (a.c_ready_dispatch_grant_digest=? AND a.c_ready_dispatch_fence=?)`}) AND ${integrity}`)
    .bind(book,...key,...(cursor?[]:[key[5],key[6]])).first<ReleaseCDailyReadyEvidence>();
}

/** Historical notice evidence never claims that the RAW cursor is still available. */
export async function readReleaseCDailyReady(env:Env,selection:Selection,servedVersion:string) {
  const request={...selection},key=selectionKey(request),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const production=productionReady(env);
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true'&&productionReady(env)===production;
  if(!key||!book||!pilotUuid.test(servedVersion)||!stable())return reconcile;
  try {
    const p=await loadHistory(db,book,key);
    if(production&&(!p||p.c_ready_dispatch_fence!==request.externalFenceDigest||p.c_ready_observer_fence!==request.externalFenceDigest||
      !(await db.prepare(protectedCDailyReadyOrigin).bind(...originArgs(request)).first<{ok:number}>())?.ok))return reconcile;
    return p&&await verifyReleaseCDailyReadyEvidence(book,request,p)&&stable()?
      {outcome:'C_DAILY_READY_HISTORY',...receipt(p)} as const:reconcile;
  } catch {
    return reconcile;
  }
}

/** The reviewed external writer exclusion spans the DAILY proof and the two-cell notice write or readback. */
export async function transitionReleaseCDailyReady(env:ReadyEnv,job:SheetsSyncJob,selection:Selection,mode:Mode) {
  try {
    const request={...selection},key=selectionKey(request),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    if(!key||!version||!pilotUuid.test(version)||!email||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email)||
      job.kind!=='SHEETS_SYNC'||(mode!=='DISPATCH'&&mode!=='OBSERVE'))return reconcile;
    const profile=captureReleaseBAdoptionProfile(env);
    if(!profile||env.ISSUE348_ROUND_C_DAILY_READY_ENABLED!=='true')return reconcile;
    const bound=await bindReleaseBLeaseScope(env,job);
    if(!bound)return reconcile;
    const production=productionReady(env);
    const profileStable=()=>bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===version&&
      env.ISSUE348_ROUND_C_DAILY_READY_ENABLED==='true'&&productionReady(env)===production;
    const [,,,...physical]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets,reader=await releaseCDailyReadyReaderDigest(email,mode);
    const pins=[book,version,reader,...physical,...key,mode];
    const p=await db.prepare(`SELECT a.* ${authority} ${mode==='DISPATCH'?`AND ${fresh}`:''}`).bind(...pins).first<Scope>();
    if(!p||!profileStable()||!await priorProof(book,p))return reconcile;
    const lineage=protectedCDailyReadyOrigin+' '+priorCDailyGrantsInactive;
    const origin=originArgs(request);
    const expiry=production?await db.prepare(`SELECT expires_at FROM serial_pilot_release_c_daily_ready_grants
      WHERE round_id=? AND grant_digest=? AND mode=? AND revoked_at IS NULL`).bind(request.roundId,request.grantDigest,mode)
      .first<{expires_at:string}>():null;
    const deadline=expiry?Date.parse(expiry.expires_at):NaN;
    const stable=()=>{
      const at=Date.now();
      return profileStable()&&(!production||(at<deadline&&new Date(at+7*3600000).toISOString().slice(0,7)===p.posting_month));
    };
    if(!stable()||production&&!(await db.prepare(lineage).bind(...origin).first<{ok:number}>())?.ok||!stable())return reconcile;
    const target=await assertContinuousDailyActivated(sheets);
    if(target?.sheetId!==p.daily_sheet_id||target.sheet!==p.daily_sheet_name||p.notice_sheet_name!=='รายวัน'||!stable())return reconcile;
    const live=`${authority} ${witness}`;
    const args=[...pins,p.c_claim_token,p.c_epoch_id,p.c_source_revision,p.c_source_digest,p.pause_digest,p.c_pause_stamp,
      p.preimage_digest,p.next_ready_status];
    const allow=async(predicate:string,values:string[])=>stable()&&
      (await db.prepare(`SELECT 1 AS ok ${live} AND ${predicate}`).bind(...args,...values).first<{ok:number}>())?.ok===1&&stable();
    const apply=async<T>(statement:D1PreparedStatement,predicate:string,values:string[])=>{
      if(!production)return statement.first<T>();
      // Recheck the immutable authority and the live monthly witness in the same
      // transaction. Expanding these joins into the 0102 triggers exceeds D1 depth.
      const ancestor=db.prepare(`SELECT CASE WHEN EXISTS(${lineage}) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`)
        .bind(...origin);
      const exact=db.prepare(`WITH witness AS MATERIALIZED (SELECT 1 ${live} AND ${predicate})
        SELECT CASE WHEN EXISTS(SELECT 1 FROM witness) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`)
        .bind(...args,...values);
      const result=await db.batch<T>([ancestor,exact,statement]);
      return result[2]?.results?.[0];
    };
    const readSource=()=>readReleaseCDailyReadySource(sheets,job,p.c_claim_token,{...request,worker:version,reader,mode});
    const budget=new ReviewRequestBudget(34,'invocation'),oauth=await createGoogleOAuthLease(sheets,budget,60000);
    const prove=async(status:string,stamp:string,predicate:string,values:string[])=>{
      const source=await readSource();
      if(!source||source.revision!==p.c_source_revision||source.digest!==p.c_source_digest||!stable())return false;
      return await proveReleaseCDailyPhysical(sheets,job,p,source,target,{budget,oauth,stable,readSource,
        authorize:()=>allow(predicate,values)},{status,stamp,verifyNoticeBeforeFinalPostimage:true})===p.preimage_digest&&stable();
    };

    if(mode==='OBSERVE'){
      const s=await db.prepare(`SELECT * FROM serial_pilot_release_c_daily_ready_spent WHERE round_id=? AND attempt_token=?`)
        .bind(request.roundId,p.observer_attempt_token).first<Spend>();
      if(!s||s.ready_status!==p.next_ready_status||production&&s.dispatch_fence!==request.externalFenceDigest||!await verifyIntent(book,request,p,s)||
        !await prove(s.ready_status,s.ready_stamp,`a.observer_attempt_token=? AND ${spent}`,
          [s.attempt_token,s.attempt_token,s.dispatch_token,s.request_digest]))return reconcile;
      const observed=await readyDigest(book,request,p,s);
      oauth.tokenFor(sheets);
      if(!stable())return reconcile;
      try {
        await apply(db.prepare(`INSERT INTO serial_pilot_release_c_daily_ready_results
          (round_id,attempt_token,dispatch_token,observation_grant_digest,ready_digest,next_stage,verified_at)
          VALUES (?,?,?,?,?,'EXPENSE_RAW',${now}) RETURNING ready_digest`)
          .bind(request.roundId,s.attempt_token,s.dispatch_token,request.grantDigest,observed),`a.observer_attempt_token=? AND ${spent}`,
          [s.attempt_token,s.attempt_token,s.dispatch_token,s.request_digest]);
      } catch { /* Only the exact applied cursor resolves an uncertain D1 response. */ }
      const applied=await loadHistory(db,book,key,true);
      return applied?.c_ready_digest===observed&&await verifyReleaseCDailyReadyEvidence(book,request,applied)&&stable()?
        {outcome:'C_DAILY_READY_RECORDED',nextStage:'EXPENSE_RAW',...receipt(applied)} as const:reconcile;
    }

    if(await stableNoticeStyleFingerprint(sheets,p.origin_notice_identity,pause,p.c_pause_stamp,budget,true,p.notice_sheet_id,
      ()=>allow(fresh,[]),oauth)!==p.notice_style_digest||!stable()||!budget.reserveMutation())return reconcile;
    try {
      const stamp=stableNoticeTimestamp();
      if(stamp<=p.c_pause_stamp)return reconcile;
      const requests=requestsFor(p,p.next_ready_status,stamp),body=JSON.stringify({requests}),digest=await requestDigest(book,request,p,body);
      const attempt=crypto.randomUUID(),dispatch=crypto.randomUUID();
      if(!stable())return reconcile;
      const stored=await apply<{attempt_token:string}>(db.prepare(`INSERT INTO serial_pilot_release_c_daily_ready_attempts
        (round_id,grant_digest,attempt_token,ready_status,ready_stamp,request_body,request_digest,prepared_at)
        VALUES (?,?,?,?,?,?,?,${now}) RETURNING attempt_token`)
        .bind(request.roundId,request.grantDigest,attempt,p.next_ready_status,stamp,body,digest),fresh,[]);
      if(stored?.attempt_token!==attempt||!stable())return reconcile;
      const spend=db.prepare(`INSERT INTO serial_pilot_release_c_daily_ready_spends
        (round_id,attempt_token,dispatch_token,request_digest,started_at)
        VALUES (?,?,?,?,${now}) RETURNING dispatch_token`).bind(request.roundId,attempt,dispatch,digest);
      await batchUpdateSpreadsheetWithReply(sheets,requests,async()=>{
        if(!await prove(pause,p.c_pause_stamp,original,[attempt,digest]))throw Error('C_DAILY_READY_PREIMAGE');
        oauth.tokenFor(sheets);
        if(!stable()||(await apply<{dispatch_token:string}>(spend,original,[attempt,digest]))?.dispatch_token!==dispatch||!stable()||
          !await allow(`${original} AND ${spent}`,[attempt,digest,attempt,dispatch,digest]))throw Error('C_DAILY_READY_SPEND');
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
