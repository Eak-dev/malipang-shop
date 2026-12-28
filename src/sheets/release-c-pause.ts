import { verifyReleaseCAfterBReservationEvidence, type ReleaseCAfterBReservationEvidence } from '../admin/serial-round-c-after-b';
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
import { bindReleaseBLeaseScope } from './release-b-queue';
import { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeCompareAndSwapRequests, stableNoticeTimestamp } from './stable-edit-notice';
import { planStableExpenseProjections } from './stable-expense-projection-plan';
import { readReleaseCPauseSource } from './stable-expense-source';

type PauseEnv=Env&{ ISSUE348_ROUND_C_PAUSE_ENABLED?:string };
type Mode='DISPATCH'|'OBSERVE';
export type ReleaseCPauseSelection={
  roundId:string;fingerprint:string;bJobId:string;bCloseToken:string;bCloseDigest:string;cJobId:string;
  cClaimToken:string;cEpochId:string;cSourceDigest:string;reservationDigest:string;grantDigest:string;externalFenceDigest:string;
};
type Scope=ReleaseCAfterBReservationEvidence&{expense_id:string;trace_id:string;source_version:number;observer_attempt_token:string|null};
type Intent={attempt_token:string;pause_stamp:string;request_body:string;request_digest:string};
type Spend=Intent&{dispatch_token:string;dispatch_grant_digest:string;dispatch_fence:string};
export type ReleaseCPauseEvidence=ReleaseCAfterBReservationEvidence&{
  c_pause_attempt_token:string;c_pause_stamp:string;c_pause_request_body:string;c_pause_request_digest:string;
  c_pause_dispatch_token:string;c_pause_dispatch_grant_digest:string;c_pause_dispatch_fence:string;
  c_pause_observer_grant_digest:string;c_pause_observer_fence:string;c_pause_digest:string;c_pause_verified_at:string;
};

const reconcile={outcome:'RECONCILE'} as const;
const pause='พักแก้ไฟล์';
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const hash=(values:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(values)).buffer);
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_integrity)';
const keyWhere=`p.round_id=? AND p.incident_fingerprint=? AND p.job_id=? AND p.close_token=? AND p.close_digest=?
  AND p.c_job_id=? AND p.c_claim_token=? AND p.c_epoch_id=? AND p.c_source_digest=? AND p.receipt_digest=?`;
const authority=`FROM serial_pilot_release_c_pause_authority p WHERE p.spreadsheet_id=? AND p.pause_worker=? AND p.pause_reader=?
  AND p.c_expense_id=? AND p.c_trace_id=? AND p.notice_sheet_name=? AND p.daily_sheet_id=? AND p.daily_sheet_name=?
  AND p.raw_sheet_id=? AND p.raw_sheet_name=? AND p.detail_sheet_id=? AND p.detail_sheet_name=?
  AND ${keyWhere} AND p.pause_grant_digest=? AND p.pause_fence=? AND p.mode=? AND ${integrity}`;
const witness=`AND p.c_source_revision=? AND p.source_digest=? AND p.provider_digest=?
  AND p.recorded_ready_status=? AND p.recorded_ready_stamp=? AND p.notice_style_digest=? AND p.origin_notice_identity=?`;
const fresh='NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_attempts a WHERE a.c_claim_token=p.c_claim_token)';
const original=`EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_attempts a WHERE a.c_claim_token=p.c_claim_token
  AND a.round_id=p.round_id AND a.grant_digest=p.pause_grant_digest AND a.attempt_token=? AND a.request_digest=?)`;
const spent=`EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_spent s WHERE s.c_claim_token=p.c_claim_token
  AND s.round_id=p.round_id AND s.attempt_token=? AND s.dispatch_token=? AND s.request_digest=?)`;

function selectionKey(selection:ReleaseCPauseSelection) {
  const {roundId,fingerprint,bJobId,bCloseToken,bCloseDigest,cJobId,cClaimToken,cEpochId,cSourceDigest,
    reservationDigest,grantDigest,externalFenceDigest}=selection;
  if(![roundId,bCloseToken,cClaimToken].every(value=>pilotUuid.test(value))||cEpochId!=='normal_scoped348_c_'+roundId||
    bJobId===cJobId||![bJobId,cJobId].every(id=>isPilotJobId(id,false))||
    ![fingerprint,bCloseDigest,cSourceDigest,reservationDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value))) return null;
  return [roundId,fingerprint,bJobId,bCloseToken,bCloseDigest,cJobId,cClaimToken,cEpochId,cSourceDigest,
    reservationDigest,grantDigest,externalFenceDigest] as const;
}

export function releaseCPauseReaderDigest(email:string,mode:Mode) {
  return hash(['MP348_RELEASE_C_PAUSE_AUTHORITY_V1',mode,email]);
}

function predecessor(book:string,request:ReleaseCPauseSelection,p:ReleaseCAfterBReservationEvidence) {
  return verifyReleaseCAfterBReservationEvidence(book,{...request,grantDigest:p.successor_grant_digest,
    externalFenceDigest:p.successor_fence},p);
}

function requestsFor(p:ReleaseCAfterBReservationEvidence,stamp:string) {
  return stableNoticeCompareAndSwapRequests(p.notice_sheet_id,[p.recorded_ready_status,p.recorded_ready_stamp],[pause,stamp]);
}

function requestDigest(book:string,request:ReleaseCPauseSelection,p:ReleaseCAfterBReservationEvidence,body:string) {
  return hash(['MP348_RELEASE_C_PAUSE_POST_V1',book,request.roundId,request.fingerprint,request.bJobId,request.bCloseToken,
    request.bCloseDigest,request.cJobId,request.cClaimToken,request.cEpochId,request.reservationDigest,p.c_source_revision,
    request.cSourceDigest,p.provider_digest,p.origin_notice_identity,p.notice_style_digest,':batchUpdate',body]);
}

function observationDigest(book:string,request:ReleaseCPauseSelection,p:ReleaseCAfterBReservationEvidence,original:Spend) {
  return hash(['MP348_RELEASE_C_PAUSE_RECEIPT_V1',book,request.roundId,request.cClaimToken,request.reservationDigest,
    request.grantDigest,request.externalFenceDigest,original.attempt_token,original.dispatch_token,original.dispatch_grant_digest,
    original.dispatch_fence,original.request_digest,p.notice_style_digest,pause,original.pause_stamp]);
}

async function verifyIntent(book:string,request:ReleaseCPauseSelection,p:ReleaseCAfterBReservationEvidence,intent:Intent) {
  return pilotUuid.test(intent.attempt_token)&&intent.pause_stamp!==p.pause_stamp&&intent.pause_stamp!==p.recorded_ready_stamp&&
    JSON.stringify({requests:requestsFor(p,intent.pause_stamp)})===intent.request_body&&
    await requestDigest(book,request,p,intent.request_body)===intent.request_digest;
}

/** Authenticate the original provider intent and observed PAUSE for a later typed handoff. */
export async function verifyReleaseCPauseEvidence(book:string,request:ReleaseCPauseSelection,p:ReleaseCPauseEvidence) {
  if(p.job_id!==request.bJobId||p.close_token!==request.bCloseToken||p.close_digest!==request.bCloseDigest||
    p.c_job_id!==request.cJobId||p.c_claim_token!==request.cClaimToken||p.c_epoch_id!==request.cEpochId||
    p.c_source_digest!==request.cSourceDigest||p.receipt_digest!==request.reservationDigest) return null;
  const original:Spend={attempt_token:p.c_pause_attempt_token,pause_stamp:p.c_pause_stamp,request_body:p.c_pause_request_body,
    request_digest:p.c_pause_request_digest,dispatch_token:p.c_pause_dispatch_token,dispatch_grant_digest:p.c_pause_dispatch_grant_digest,
    dispatch_fence:p.c_pause_dispatch_fence};
  const observer={...request,grantDigest:p.c_pause_observer_grant_digest,externalFenceDigest:p.c_pause_observer_fence};
  const projects=await predecessor(book,request,p);
  return projects&&pilotUuid.test(original.dispatch_token)&&await verifyIntent(book,request,p,original)&&
    await observationDigest(book,observer,p,original)===p.c_pause_digest?projects:null;
}

function receipt(p:ReleaseCPauseEvidence) {
  return {outcome:'C_PAUSE_OBSERVED',successorJobId:p.c_job_id,receiptDigest:p.c_pause_digest,noticeStamp:p.c_pause_stamp,
    verifiedAt:p.c_pause_verified_at} as const;
}

function loadHistory(db:D1Database,book:string,key:NonNullable<ReturnType<typeof selectionKey>>,observerOnly=false) {
  const observer='p.c_pause_observer_grant_digest=? AND p.c_pause_observer_fence=?';
  const grant=observerOnly?observer:`((${observer}) OR (p.c_pause_dispatch_grant_digest=? AND p.c_pause_dispatch_fence=?))`;
  return db.prepare(`SELECT p.* FROM serial_pilot_release_c_pause_positive p WHERE p.spreadsheet_id=? AND ${keyWhere}
    AND ${grant} AND ${integrity}`).bind(book,...key,...(observerOnly?[]:[key[10],key[11]])).first<ReleaseCPauseEvidence>();
}

/** Read an immutable observation with the stage read flag and current served Worker. */
export async function readReleaseCPause(env:Env,selection:ReleaseCPauseSelection,servedVersion:string) {
  const request={...selection},key=selectionKey(request),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true';
  if(!key||!book||!pilotUuid.test(servedVersion)||!stable()) return reconcile;
  try {
    const protectedStage=env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
    if(protectedStage&&!await hasProtectedBDailySpend(db,request.roundId)) return reconcile;
    const p=await loadHistory(db,book,key);
    if(protectedStage&&p&&(p.successor_fence!==p.close_observer_fence||p.c_pause_dispatch_fence!==p.successor_fence||
      p.c_pause_observer_fence!==p.successor_fence||request.externalFenceDigest!==p.successor_fence)) return reconcile;
    return p&&await verifyReleaseCPauseEvidence(book,request,p)&&stable()?receipt(p):reconcile;
  } catch {
    return reconcile;
  }
}

/** A reviewed external writer exclusion must cover each fresh proof and the physical two-cell transition. */
export async function transitionReleaseCPause(env:PauseEnv,cJob:SheetsSyncJob,selection:ReleaseCPauseSelection,mode:Mode) {
  try {
    const request={...selection},key=selectionKey(request),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    if(!key||!version||!pilotUuid.test(version)||!email||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email)||
      cJob.kind!=='SHEETS_SYNC'||(mode!=='DISPATCH'&&mode!=='OBSERVE')) return reconcile;
    const profile=captureReleaseBAdoptionProfile(env);
    if(!profile||env.ISSUE348_ROUND_C_PAUSE_ENABLED!=='true') return reconcile;
    const bound=await bindReleaseBLeaseScope(env,cJob);
    if(!bound) return reconcile;
    const stable=()=>bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===version&&env.GOOGLE_SERVICE_ACCOUNT_EMAIL===email&&
      env.ISSUE348_ROUND_C_PAUSE_ENABLED==='true';
    const [,,,entity,trace,...tabs]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets,reader=await releaseCPauseReaderDigest(email,mode);
    const pins=[book,version,reader,entity,trace,...tabs,...key,mode];
    const protectedStage=env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
    if(protectedStage&&(!await hasProtectedBDailySpend(db,request.roundId)||!stable())) return reconcile;
    const p=await db.prepare(`SELECT p.* ${authority}`).bind(...pins).first<Scope>();
    if(!p||!stable()||(protectedStage&&(p.successor_fence!==request.externalFenceDigest||
      p.close_observer_fence!==request.externalFenceDigest))||!await assertContinuousDailyActivated(sheets)||!stable()) return reconcile;

    const live=`${authority} ${witness}`;
    const args=[...pins,p.c_source_revision,p.source_digest,p.provider_digest,p.recorded_ready_status,p.recorded_ready_stamp,
      p.notice_style_digest,p.origin_notice_identity];
    const bJob:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:p.expense_id,entityVersion:p.source_version,traceId:p.trace_id};
    const binding={...request,worker:version,reader,mode};
    const readB=()=>readReleaseCPauseSource(sheets,bJob,request.cClaimToken,{...binding,role:'B'});
    const readC=()=>readReleaseCPauseSource(sheets,cJob,request.cClaimToken,{...binding,role:'C'});
    const [source,successor,projects]=await Promise.all([readB(),readC(),predecessor(book,request,p)]);
    if(!source||source.revision!==p.source_revision||source.digest!==p.source_digest||!successor||
      successor.revision!==p.c_source_revision||successor.digest!==p.c_source_digest||!projects||
      JSON.stringify(planStableExpenseProjections(source).details.map(item=>item.itemId))!==p.plan_json||!stable()) return reconcile;

    const hasAttempt=await db.prepare('SELECT attempt_token FROM serial_pilot_release_c_pause_attempts WHERE c_claim_token=?')
      .bind(request.cClaimToken).first<{attempt_token:string}>();
    if(mode==='DISPATCH'?hasAttempt!==null:!hasAttempt||hasAttempt.attempt_token!==p.observer_attempt_token) return reconcile;
    const budget=new ReviewRequestBudget(32,'invocation'),oauth=await createGoogleOAuthLease(sheets,budget,60_000);
    const absent={expenseId:p.c_expense_id,itemIds:planStableExpenseProjections(successor).details.map(item=>item.itemId)};
    const prove=async(status:string,stamp:string,predicate:string,parameters:string[])=>{
      const allow=async()=>stable()&&(await db.prepare(`SELECT 1 AS ok ${live} AND ${predicate}`)
        .bind(...args,...parameters).first<{ok:number}>())?.ok===1&&stable();
      const verified=await proveScopedFinalProvider('B',sheets,bJob,p,source,projects,{stable,allow,readSource:readB},
        {notice:{status,stamp},budget,oauth,absent});
      if(!verified||verified.providerDigest!==p.provider_digest||!stable()) return false;
      const latest=await readC();
      return latest?.revision===successor.revision&&latest.digest===successor.digest&&latest.fingerprint===successor.fingerprint&&stable();
    };
    if(mode==='OBSERVE'){
      const s=await db.prepare(`SELECT * FROM serial_pilot_release_c_pause_spent
        WHERE round_id=? AND c_claim_token=? AND attempt_token=?`).bind(request.roundId,request.cClaimToken,p.observer_attempt_token).first<Spend>();
      if(!s||!await verifyIntent(book,request,p,s)||!await prove(pause,s.pause_stamp,`p.observer_attempt_token=? AND ${spent}`,
        [s.attempt_token,s.attempt_token,s.dispatch_token,s.request_digest])) return reconcile;
      const result=await observationDigest(book,request,p,s);
      const apply=db.prepare(`INSERT INTO serial_pilot_release_c_pause_results
        (c_claim_token,round_id,c_job_id,c_epoch_id,reservation_digest,attempt_token,dispatch_token,observation_grant_digest,
         observation_digest,verified_at)
        SELECT p.c_claim_token,p.round_id,p.c_job_id,p.c_epoch_id,p.receipt_digest,?,?,p.pause_grant_digest,?,${now}
        ${live} AND p.observer_attempt_token=? AND ${spent}`)
        .bind(s.attempt_token,s.dispatch_token,result,...args,s.attempt_token,s.attempt_token,s.dispatch_token,s.request_digest);
      oauth.tokenFor(sheets);
      if(!stable()) return reconcile;
      try { await apply.run(); } catch { /* Resolve only to the exact positive observation. */ }
      const known=await loadHistory(db,book,key,true);
      return known&&known.c_pause_digest===result&&known.c_pause_attempt_token===s.attempt_token&&
        await verifyReleaseCPauseEvidence(book,request,known)&&stable()?receipt(known):reconcile;
    }

    const stamp=stableNoticeTimestamp();
    if(stamp===p.pause_stamp||stamp===p.recorded_ready_stamp||!stable()||!budget.reserveMutation()) return reconcile;
    try {
      const requests=requestsFor(p,stamp),body=JSON.stringify({requests}),digest=await requestDigest(book,request,p,body);
      const attempt=crypto.randomUUID(),dispatch=crypto.randomUUID();
      if(!stable()) return reconcile;
      const prepared=await db.prepare(`INSERT INTO serial_pilot_release_c_pause_attempts
        (c_claim_token,round_id,grant_digest,attempt_token,pause_stamp,request_body,request_digest,prepared_at)
        SELECT p.c_claim_token,p.round_id,p.pause_grant_digest,?,?,?,?,${now} ${live} AND ${fresh} RETURNING attempt_token`)
        .bind(attempt,stamp,body,digest,...args).first<{attempt_token:string}>();
      if(prepared?.attempt_token!==attempt||!stable()) return reconcile;
      const spend=db.prepare(`INSERT INTO serial_pilot_release_c_pause_spends
        (c_claim_token,attempt_token,dispatch_token,request_digest,started_at)
        SELECT p.c_claim_token,?,?,?,${now} ${live} AND ${original} RETURNING dispatch_token`)
        .bind(attempt,dispatch,digest,...args,attempt,digest);
      await batchUpdateSpreadsheetWithReply(sheets,requests,async()=>{
        if(!await prove(p.recorded_ready_status,p.recorded_ready_stamp,original,[attempt,digest])) throw Error('C_PAUSE_PREIMAGE');
        oauth.tokenFor(sheets);
        if(!stable()||(await spend.first<{dispatch_token:string}>())?.dispatch_token!==dispatch||!stable()) throw Error('C_PAUSE_SPEND');
        const checked=await db.prepare(`SELECT 1 AS ok ${live} AND ${original} AND ${spent}`)
          .bind(...args,attempt,digest,attempt,dispatch,digest).first<{ok:number}>();
        if(checked?.ok!==1||!stable()) throw Error('C_PAUSE_SPEND');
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
