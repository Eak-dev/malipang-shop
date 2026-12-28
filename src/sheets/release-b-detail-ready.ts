import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { batchUpdateSpreadsheetWithReply } from './client';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { createGoogleOAuthLease, type GoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { hasProtectedBDailySpend } from './release-b-daily-proof';
import { proveReleaseBDetailProvider, type ReleaseBDetailProviderScope } from './release-b-detail-postimage';
import { releaseBDetailProofDigest } from './release-b-detail-proof';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeCompareAndSwapRequests, stableNoticeTimestamp } from './stable-edit-notice';
import { readReleaseBDetailReadySource } from './stable-expense-source';

type ReadyEnv = Env & { ISSUE348_ROUND_B_DETAIL_READY_ENABLED?: string };
type Mode = 'DISPATCH' | 'OBSERVE';
type Selection = {
  roundId:string; fingerprint:string; jobId:string; operationToken:string; leaseToken:string;
  planDigest:string; pauseDigest:string; proofDigest:string; grantDigest:string; externalFenceDigest:string;
};
type Next = {
  stage_index:number; item_id:string; next_stage:'DETAIL'|'FINAL'; next_stage_index:number|null; next_item_id:string|null;
};
type CursorSource = Next & { detail_preimage_digest:string; notice_sheet_id:number; origin_notice_identity:string; notice_style_digest:string };
type Scope = ReleaseBDetailProviderScope & CursorSource & {
  next_ready_status:string; ledger_request_digest:string; ledger_prepare_token:string; ledger_dispatch_token:string;
  detail_proof_grant_digest:string; detail_proof_fence:string;
  posting_month:string; lease_until:string; grant_expires_at:string;
};
type Attempt = {
  attempt_token:string; ready_status:string; ready_stamp:string; request_body:string; request_digest:string; dispatch_token:string|null;
};
type Cursor = CursorSource & {
  observation_digest:string; observation_grant_digest:string; observer_fence:string; attempt_token:string; dispatch_token:string;
  ready_request_digest:string; recorded_ready_status:string; recorded_ready_stamp:string;
};

const paused='พักแก้ไฟล์';
const reconcile={outcome:'RECONCILE'} as const;
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_integrity)';
const authority=`FROM serial_pilot_release_b_detail_ready_authority p
  WHERE p.spreadsheet_id=? AND p.ready_worker=? AND p.ready_reader=? AND p.expense_id=? AND p.trace_id=?
  AND p.notice_sheet_name=? AND p.daily_sheet_id=? AND p.daily_sheet_name=? AND p.raw_sheet_id=? AND p.raw_sheet_name=?
  AND p.detail_sheet_id=? AND p.detail_sheet_name=? AND p.round_id=? AND p.incident_fingerprint=? AND p.job_id=?
  AND p.operation_token=? AND p.lease_token=? AND p.plan_digest=? AND p.pause_digest=? AND p.detail_proof_digest=?
  AND p.ready_grant_digest=? AND p.ready_fence=? AND p.mode=? AND ${integrity}`;
const witnessed=`AND p.stage_index=? AND p.item_id=? AND p.source_revision=? AND p.source_digest=? AND p.next_ready_status=?
  AND p.next_stage=? AND p.next_stage_index IS ? AND p.next_item_id IS ?`;
const noAttempt='NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_attempts a WHERE a.operation_token=p.operation_token)';
const originalAttempt=`EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_attempts a
  WHERE a.operation_token=p.operation_token AND a.round_id=p.round_id AND a.stage_index=p.stage_index
    AND a.grant_digest=p.ready_grant_digest AND a.ready_status=p.next_ready_status
    AND a.attempt_token=? AND a.request_digest=? AND a.request_body=?)`;
const spentAttempt=`EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_spent s
  WHERE s.operation_token=p.operation_token AND s.attempt_token=p.observer_attempt_token AND s.ready_status=p.next_ready_status
    AND s.attempt_token=? AND s.dispatch_token=? AND s.request_digest=?)`;
const hash=(value:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(value)).buffer);

function selectionKey(selection:Selection) {
  const {roundId,fingerprint,jobId,operationToken,leaseToken,planDigest,pauseDigest,proofDigest,grantDigest,externalFenceDigest}=selection;
  if (![roundId,operationToken,leaseToken].every(value=>pilotUuid.test(value))||!isPilotJobId(jobId,false)||
      ![fingerprint,planDigest,pauseDigest,proofDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value))) return null;
  return [roundId,fingerprint,jobId,operationToken,leaseToken,planDigest,pauseDigest,proofDigest,grantDigest,externalFenceDigest] as const;
}

export function releaseBDetailReadyReaderDigest(email:string) {
  return hash(['MP348_RELEASE_B_DETAIL_READY_READER_V1',email]);
}

function next(scope:Next) {
  return {stageIndex:scope.stage_index,itemId:scope.item_id,nextStage:scope.next_stage,
    nextStageIndex:scope.next_stage_index,nextItemId:scope.next_item_id};
}

export function releaseBDetailReadyCursorDigest(book:string,request:Pick<Selection,'roundId'|'operationToken'|'leaseToken'|
  'planDigest'|'pauseDigest'|'proofDigest'>,source:CursorSource,receipt:Pick<Cursor,'attempt_token'|'dispatch_token'|
  'ready_request_digest'|'recorded_ready_status'|'recorded_ready_stamp'|'observation_grant_digest'|'observer_fence'>) {
  const {roundId,operationToken,leaseToken,planDigest,pauseDigest,proofDigest}=request;
  return hash(['MP348_RELEASE_B_DETAIL_READY_OBSERVATION_V1',book,roundId,operationToken,leaseToken,planDigest,pauseDigest,proofDigest,
    source.stage_index,source.item_id,source.detail_preimage_digest,receipt.observation_grant_digest,receipt.observer_fence,
    receipt.attempt_token,receipt.dispatch_token,receipt.ready_request_digest,source.notice_sheet_id,source.origin_notice_identity,
    source.notice_style_digest,receipt.recorded_ready_status,receipt.recorded_ready_stamp,source.next_stage,source.next_stage_index,source.next_item_id]);
}

async function readCursor(db:D1Database,book:string,request:Selection,key:NonNullable<ReturnType<typeof selectionKey>>) {
  const row=await db.prepare(`SELECT p.stage_index,p.item_id,p.next_stage,p.next_stage_index,p.next_item_id,p.detail_preimage_digest,
      p.notice_sheet_id,p.origin_notice_identity,p.notice_style_digest,p.observation_digest,p.observation_grant_digest,p.observer_fence,
      p.attempt_token,p.dispatch_token,p.ready_request_digest,p.recorded_ready_status,p.recorded_ready_stamp
    FROM serial_pilot_release_b_detail_ready_cursors p
    WHERE p.spreadsheet_id=? AND p.round_id=? AND p.incident_fingerprint=? AND p.job_id=? AND p.operation_token=?
      AND p.lease_token=? AND p.plan_digest=? AND p.pause_digest=? AND p.detail_proof_digest=?
      AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_grants g WHERE g.grant_digest=?
        AND g.external_fence_digest=? AND g.grant_digest IN (p.origin_grant_digest,p.observation_grant_digest))
      AND ${integrity}`).bind(book,...key).first<Cursor>();
  return row&&await releaseBDetailReadyCursorDigest(book,request,row,row)===row.observation_digest?row:null;
}

/** Observation history remains readable under a replacement Worker and grants no live continuation authority. */
export async function readReleaseBDetailReady(env:Env,selection:Selection,servedVersion:string) {
  const request={...selection},key=selectionKey(request),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true';
  if (!key||!book||!pilotUuid.test(servedVersion)||!stable()) return reconcile;
  try {
    if ((env.APP_ENV==='production'||env.RUNTIME_MODE==='production')&&!await hasProtectedBDailySpend(db,request.roundId)) return reconcile;
    const row=await readCursor(db,book,request,key);
    return row&&stable()?{outcome:'READY_HISTORY',...next(row),receiptDigest:row.observation_digest} as const:reconcile;
  } catch {
    return reconcile;
  }
}

/** The approved physical writer exclusion covers the reads, discretionary notice POST,
 * and the observer's receipt transaction. Each invocation has exactly one mode. */
export async function transitionReleaseBDetailReady(env:ReadyEnv,job:SheetsSyncJob,selection:Selection,mode:Mode) {
  try {
    const request={...selection},key=selectionKey(request),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    if (!key||!version||!pilotUuid.test(version)||!email||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email)||
        job.kind!=='SHEETS_SYNC'||(mode!=='DISPATCH'&&mode!=='OBSERVE')) return reconcile;
    const {roundId,operationToken,leaseToken,planDigest,pauseDigest,proofDigest,grantDigest,externalFenceDigest}=request;
    const profile=captureReleaseBAdoptionProfile(env);
    if (!profile||env.ISSUE348_ROUND_B_DETAIL_READY_ENABLED!=='true') return reconcile;
    const bound=await bindReleaseBLeaseScope(env,job);
    if (!bound) return reconcile;
    const stable=()=>bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===version&&env.GOOGLE_SERVICE_ACCOUNT_EMAIL===email&&
      env.ISSUE348_ROUND_B_DETAIL_READY_ENABLED==='true';
    const [,,,entity,trace,...tabs]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets,reader=await releaseBDetailReadyReaderDigest(email);
    const pins=[book,version,reader,entity,trace,...tabs,...key,mode];
    const production=env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
    if (production&&!await hasProtectedBDailySpend(db,roundId)) return reconcile;
    const scope=await db.prepare(`SELECT p.*,(SELECT expires_at FROM serial_pilot_release_b_detail_ready_grants
      WHERE grant_digest=p.ready_grant_digest) AS grant_expires_at ${authority}`).bind(...pins).first<Scope>();
    if (!scope||!stable()||!await assertContinuousDailyActivated(sheets)||!stable()) return reconcile;
    const grantUntil=Date.parse(scope.grant_expires_at),leaseUntil=Date.parse(scope.lease_until);
    const active=()=>{
      if(!production)return true;
      const clock=Date.now();
      return clock<grantUntil&&(mode==='OBSERVE'||clock<leaseUntil)&&
        new Date(clock+7*60*60*1000).toISOString().slice(0,7)===scope.posting_month;
    };
    if (!active()) return reconcile;
    const exact=[...pins,scope.stage_index,scope.item_id,scope.source_revision,scope.source_digest,scope.next_ready_status,
      scope.next_stage,scope.next_stage_index,scope.next_item_id];
    const live=`${authority} ${witnessed}`;

    const budget=new ReviewRequestBudget(24,'invocation');
    const requests=(status:string,stamp:string)=>stableNoticeCompareAndSwapRequests(scope.notice_sheet_id,[paused,scope.pause_stamp],[status,stamp]);
    const hashRequest=(body:string)=>hash(['MP348_RELEASE_B_DETAIL_READY_POST_V1',book,roundId,operationToken,leaseToken,planDigest,
      pauseDigest,proofDigest,scope.stage_index,scope.item_id,':batchUpdate',body]);
    const readSource=()=>readReleaseBDetailReadySource(sheets,job,operationToken,
      {roundId,grantDigest,planDigest,proofDigest,mode,worker:version,reader,externalFenceDigest});
    const prove=async (status:string,stamp:string,predicate:string,parameters:readonly string[],oauth:GoogleOAuthLease)=>{
      const allow=async()=>stable()&&active()&&(await db.prepare(`SELECT 1 AS ok ${live} AND ${predicate}`)
        .bind(...exact,...parameters).first<{ok:number}>())?.ok===1&&stable()&&active();
      const verified=await proveReleaseBDetailProvider(sheets,scope,{roundId,operationToken,requestDigest:scope.ledger_request_digest,
        notice:{status,stamp},budget,oauthLease:oauth,stable,allow,readSource});
      return !!verified&&verified.preimage===scope.detail_preimage_digest&&await releaseBDetailProofDigest(book,{
        roundId,operationToken,leaseToken,planDigest,pauseDigest,grantDigest:scope.detail_proof_grant_digest,
        externalFenceDigest:scope.detail_proof_fence,prepareToken:scope.ledger_prepare_token,dispatchToken:scope.ledger_dispatch_token,
        requestDigest:scope.ledger_request_digest,
      },scope,verified.preimage)===proofDigest&&stable();
    };

    if (mode==='OBSERVE') {
      const attempt=await db.prepare(`SELECT s.attempt_token,s.ready_status,s.ready_stamp,s.request_body,s.request_digest,s.dispatch_token
        FROM serial_pilot_release_b_detail_ready_spent s
        WHERE s.operation_token=? AND s.attempt_token=(SELECT observer_attempt_token
          FROM serial_pilot_release_b_detail_ready_grants WHERE grant_digest=? AND operation_token=?)`)
        .bind(operationToken,grantDigest,operationToken).first<Attempt>();
      if (!attempt?.dispatch_token||attempt.ready_status!==scope.next_ready_status||
          JSON.stringify({requests:requests(attempt.ready_status,attempt.ready_stamp)})!==attempt.request_body||
          await hashRequest(attempt.request_body)!==attempt.request_digest||!stable()) return reconcile;
      const spent=[attempt.attempt_token,attempt.dispatch_token,attempt.request_digest];
      const proof=await releaseBDetailReadyCursorDigest(book,request,scope,{attempt_token:attempt.attempt_token,dispatch_token:attempt.dispatch_token,
        ready_request_digest:attempt.request_digest,recorded_ready_status:attempt.ready_status,recorded_ready_stamp:attempt.ready_stamp,
        observation_grant_digest:grantDigest,observer_fence:externalFenceDigest});
      const readApplied=async()=>{
        const cursor=await readCursor(db,book,request,key);
        return cursor?.observation_digest===proof&&stable()&&active();
      };
      const recorded={outcome:'READY_RECORDED',...next(scope)} as const;
      if (await readApplied()) return recorded;
      const oauth=await createGoogleOAuthLease(sheets,budget,60000);
      if (!await prove(attempt.ready_status,attempt.ready_stamp,spentAttempt,spent,oauth)) return reconcile;
      const apply=db.prepare(`INSERT INTO serial_pilot_release_b_detail_ready_results
        (operation_token,round_id,stage_index,item_id,next_stage,next_stage_index,next_item_id,attempt_token,dispatch_token,
         observation_grant_digest,observation_digest,verified_at)
        SELECT p.operation_token,p.round_id,p.stage_index,p.item_id,p.next_stage,p.next_stage_index,p.next_item_id,?,?,
          p.ready_grant_digest,?,${now} ${live} AND ${spentAttempt}`)
        .bind(attempt.attempt_token,attempt.dispatch_token,proof,...exact,...spent);
      oauth.tokenFor(sheets);
      if (!stable()||!active()) return reconcile;
      try { await apply.run(); } catch { /* The exact cursor resolves a lost D1 reply. */ }
      return await readApplied()?recorded:reconcile;
    }

    const stamp=stableNoticeTimestamp();
    if (stamp<=scope.pause_stamp||!stable()||!budget.reserveMutation()) return reconcile;
    try {
      const batch=requests(scope.next_ready_status,stamp),body=JSON.stringify({requests:batch}),requestDigest=await hashRequest(body);
      const attemptToken=crypto.randomUUID(),dispatch=crypto.randomUUID(),attempt=[attemptToken,requestDigest,body];
      if (!stable()) return reconcile;
      const prepared=await db.prepare(`INSERT INTO serial_pilot_release_b_detail_ready_attempts
        (operation_token,round_id,stage_index,grant_digest,attempt_token,ready_status,ready_stamp,request_body,request_digest,prepared_at)
        SELECT p.operation_token,p.round_id,p.stage_index,p.ready_grant_digest,?,?,?,?,?,${now}
        ${live} AND ${noAttempt} RETURNING attempt_token`)
        .bind(attemptToken,scope.next_ready_status,stamp,body,requestDigest,...exact).first<{attempt_token:string}>();
      if (prepared?.attempt_token!==attemptToken||!stable()) return reconcile;
      const oauth=await createGoogleOAuthLease(sheets,budget,60000);
      const spend=db.prepare(`INSERT INTO serial_pilot_release_b_detail_ready_spends
        (operation_token,attempt_token,dispatch_token,request_digest,started_at)
        SELECT p.operation_token,?,?,?,${now} ${live} AND ${originalAttempt} RETURNING dispatch_token`)
        .bind(attemptToken,dispatch,requestDigest,...exact,...attempt);
      await batchUpdateSpreadsheetWithReply(sheets,batch,async()=>{
        if (!await prove(paused,scope.pause_stamp,originalAttempt,attempt,oauth)) throw Error('RELEASE_B_DETAIL_READY_PREIMAGE');
        oauth.tokenFor(sheets);
        if (!stable()||!active()||(await spend.first<{dispatch_token:string}>())?.dispatch_token!==dispatch||!stable()) {
          throw Error('RELEASE_B_DETAIL_READY_SPEND_UNVERIFIED');
        }
        const current=await db.prepare(`SELECT 1 AS ok ${live} AND ${originalAttempt}
          AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_spends s
            WHERE s.operation_token=p.operation_token AND s.attempt_token=? AND s.dispatch_token=? AND s.request_digest=?)`)
          .bind(...exact,...attempt,attemptToken,dispatch,requestDigest).first<{ok:number}>();
        if (current?.ok!==1||!stable()||!active()) throw Error('RELEASE_B_DETAIL_READY_SPEND_UNVERIFIED');
        oauth.tokenFor(sheets);
      },budget,oauth);
    } finally {
      budget.releaseMutation();
    }
    return reconcile;
  } catch {
    return reconcile;
  }
}
