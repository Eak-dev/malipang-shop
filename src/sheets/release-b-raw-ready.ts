import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { batchUpdateSpreadsheetWithReply } from './client';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { createGoogleOAuthLease, type GoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { protectedBDailySpend } from './release-b-daily-proof';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { proveReleaseBRawProvider, releaseBRawPostimageDigest, type ReleaseBRawProviderScope } from './release-b-raw-postimage';
import { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeCompareAndSwapRequests, stableNoticeTimestamp } from './stable-edit-notice';
import { readReleaseBRawReadySource } from './stable-expense-source';

type ReadyEnv = Env & { ISSUE348_ROUND_B_RAW_READY_ENABLED?: string };
type Mode = 'DISPATCH' | 'OBSERVE';
type Selection = {
  roundId:string; fingerprint:string; jobId:string; operationToken:string; leaseToken:string;
  proofDigest:string; grantDigest:string; externalFenceDigest:string;
};
type Scope = ReleaseBRawProviderScope & {
  next_ready_status:string; ledger_request_digest:string; ledger_prepare_token:string; ledger_dispatch_token:string;
  raw_preimage_digest:string; raw_proof_grant_digest:string; raw_proof_fence:string;
  posting_month:string; raw_lease_until:string; grant_expires_at:string;
};
type Attempt = { attempt_token:string; ready_status:string; ready_stamp:string; request_body:string;
  request_digest:string; dispatch_token:string|null };

const paused='พักแก้ไฟล์';
const reconcile={outcome:'RECONCILE'} as const;
const recorded={outcome:'READY_RECORDED',nextStage:'DETAIL'} as const;
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_integrity)';
const authority=`FROM serial_pilot_release_b_raw_ready_authority p
  WHERE p.spreadsheet_id=? AND p.ready_worker=? AND p.ready_reader=? AND p.expense_id=? AND p.trace_id=?
  AND p.notice_sheet_name=? AND p.daily_sheet_id=? AND p.daily_sheet_name=? AND p.raw_sheet_id=? AND p.raw_sheet_name=?
  AND p.detail_sheet_id=? AND p.detail_sheet_name=? AND p.round_id=? AND p.incident_fingerprint=? AND p.job_id=?
  AND p.raw_operation_token=? AND p.raw_lease_token=? AND p.raw_proof_digest=? AND p.ready_grant_digest=? AND p.ready_fence=?
  AND p.mode=? AND p.raw_lease_until>${now} AND ${integrity}`;
const noAttempt='NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_attempts a WHERE a.round_id=p.round_id)';
const originalAttempt=`EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_attempts a
  WHERE a.round_id=p.round_id AND a.grant_digest=p.ready_grant_digest AND a.attempt_token=? AND a.request_digest=?
    AND a.ready_status=p.next_ready_status)`;
const spentAttempt=`EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_spends s
  JOIN serial_pilot_release_b_raw_ready_attempts a ON a.round_id=s.round_id AND a.attempt_token=s.attempt_token
    AND a.request_digest=s.request_digest AND a.ready_status=p.next_ready_status
  WHERE s.round_id=p.round_id AND s.attempt_token=p.observer_attempt_token AND s.attempt_token=? AND s.dispatch_token=?)`;
const hash=(values:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(values)).buffer);
const protectedLineage=`EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_dispatches b
  WHERE b.round_id=? AND ${protectedBDailySpend})`;
const requireLineage=`SELECT CASE WHEN ${protectedLineage} THEN 1 ELSE json_extract('invalid-json','$') END AS ok`;

async function hasProtectedLineage(db:D1Database,roundId:string) {
  return (await db.prepare(`SELECT 1 AS ok WHERE ${protectedLineage}`).bind(roundId).first<{ok:number}>())?.ok===1;
}

function selectionKey(selection:Selection) {
  const {roundId,fingerprint,jobId,operationToken,leaseToken,proofDigest,grantDigest,externalFenceDigest}=selection;
  if (![roundId,operationToken,leaseToken].every(value=>pilotUuid.test(value))||!isPilotJobId(jobId,false)||
      ![fingerprint,proofDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value))) return null;
  return [roundId,fingerprint,jobId,operationToken,leaseToken,proofDigest,grantDigest,externalFenceDigest] as const;
}

export function releaseBRawReadyReaderDigest(email:string) {
  return hash(['MP348_RELEASE_B_RAW_READY_READER_V1',email]);
}

/** A D1-only historical observation. A replaced Worker can recover the
 * original receipt, but this lookup never grants current cursor authority.
 */
export async function readReleaseBRawReady(env:Env,selection:Selection) {
  const key=selectionKey(selection),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  if (!key||!book) return reconcile;
  try {
    const row=await db.prepare(`SELECT result.next_stage AS nextStage,result.observation_digest AS receiptDigest
      FROM serial_pilot_release_b_raw_ready_lineage p JOIN serial_pilot_release_b_raw_ready_results result USING(round_id)
      JOIN serial_pilot_release_b_raw_ready_attempts a ON a.round_id=p.round_id AND a.attempt_token=result.attempt_token
      JOIN serial_pilot_release_b_raw_ready_spends s ON s.round_id=p.round_id AND s.attempt_token=a.attempt_token
        AND s.dispatch_token=result.dispatch_token AND s.request_digest=a.request_digest AND s.started_at>=a.prepared_at
      JOIN serial_pilot_release_b_raw_ready_grants origin ON origin.grant_digest=a.grant_digest AND origin.round_id=p.round_id
        AND origin.mode='DISPATCH' AND origin.proof_digest=p.raw_proof_digest AND origin.owner_grant_digest=p.owner_grant_digest
        AND origin.approved_at<=a.prepared_at AND s.started_at<origin.expires_at
        AND (origin.revoked_at IS NULL OR s.started_at<=origin.revoked_at)
      JOIN serial_pilot_release_b_raw_ready_grants observer ON observer.grant_digest=result.observation_grant_digest
        AND observer.round_id=p.round_id AND observer.mode='OBSERVE' AND observer.observer_attempt_token=a.attempt_token
        AND observer.proof_digest=p.raw_proof_digest AND observer.owner_grant_digest=p.owner_grant_digest
        AND s.started_at<=observer.approved_at AND observer.approved_at<=result.verified_at AND result.verified_at<observer.expires_at
        AND (observer.revoked_at IS NULL OR result.verified_at<=observer.revoked_at)
      JOIN serial_pilot_release_b_raw_ready_grants requested ON requested.grant_digest IN (origin.grant_digest,observer.grant_digest)
      WHERE p.spreadsheet_id=? AND p.round_id=? AND p.incident_fingerprint=? AND p.job_id=? AND p.raw_operation_token=?
        AND p.raw_lease_token=? AND p.raw_proof_digest=? AND requested.grant_digest=? AND requested.external_fence_digest=?
        AND result.next_stage='DETAIL' AND ${integrity}`).bind(book,...key).first<{nextStage:'DETAIL';receiptDigest:string}>();
    const production=env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
    return row&&digest.test(row.receiptDigest)&&(!production||await hasProtectedLineage(db,key[0]))&&
      env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book
      ? {outcome:'READY_HISTORY',...row} as const : reconcile;
  } catch {
    return reconcile;
  }
}

/** Dormant notice transition. The physical writer exclusion must span the
 * current grant's provider reads and optional one-use notice POST.
 */
export async function transitionReleaseBRawReady(env:ReadyEnv,job:SheetsSyncJob,selection:Selection,mode:Mode) {
  try {
    const key=selectionKey(selection),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    if (!key||!version||!pilotUuid.test(version)||!email||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email)||
        job.kind!=='SHEETS_SYNC'||(mode!=='DISPATCH'&&mode!=='OBSERVE')) return reconcile;
    const [roundId,,,operationToken,leaseToken,proofDigest,grantDigest,externalFenceDigest]=key;
    const profile=captureReleaseBAdoptionProfile(env);
    if (!profile||env.ISSUE348_ROUND_B_RAW_READY_ENABLED!=='true') return reconcile;
    const bound=await bindReleaseBLeaseScope(env,job);
    if (!bound) return reconcile;
    const stable=()=>bound.stable()&&profile()&&env.ISSUE348_ROUND_B_RAW_READY_ENABLED==='true';
    const [,worker,,entity,trace,...tabs]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets;
    const reader=await releaseBRawReadyReaderDigest(email);
    const pins=[book,worker,reader,entity,trace,...tabs,...key,mode];
    const scope=await db.prepare(`SELECT p.*,(SELECT expires_at FROM serial_pilot_release_b_raw_ready_grants
      WHERE grant_digest=p.ready_grant_digest) AS grant_expires_at ${authority}`).bind(...pins).first<Scope>();
    if (!scope||!stable()||!await assertContinuousDailyActivated(sheets)||!stable()) return reconcile;
    const production=env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
    const deadline=Math.min(Date.parse(scope.grant_expires_at),Date.parse(scope.raw_lease_until));
    const live=()=>{
      const clock=Date.now();
      return stable()&&clock<deadline&&new Date(clock+7*60*60*1000).toISOString().slice(0,7)===scope.posting_month;
    };
    const lineage=async()=>live()&&(!production||await hasProtectedLineage(db,roundId))&&live();
    if (!await lineage()) return reconcile;
    const attempt=await db.prepare(`SELECT a.attempt_token,a.ready_status,a.ready_stamp,a.request_body,a.request_digest,s.dispatch_token
      FROM serial_pilot_release_b_raw_ready_attempts a LEFT JOIN serial_pilot_release_b_raw_ready_spends s
        ON s.round_id=a.round_id AND s.attempt_token=a.attempt_token AND s.request_digest=a.request_digest
      WHERE a.round_id=? AND (a.grant_digest=? OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_grants g
        WHERE g.grant_digest=? AND g.mode='OBSERVE' AND g.observer_attempt_token=a.attempt_token))`)
      .bind(roundId,grantDigest,grantDigest).first<Attempt>();
    if (!live()||(mode==='DISPATCH'?attempt!==null:!attempt?.dispatch_token)) return reconcile;

    const budget=new ReviewRequestBudget(24,'invocation');
    const requests=(status:string,stamp:string)=>stableNoticeCompareAndSwapRequests(scope.notice_sheet_id,
      [paused,scope.pause_stamp],[status,stamp]);
    const hashRequest=(body:string)=>hash(['MP348_RELEASE_B_RAW_READY_POST_V1',book,roundId,operationToken,leaseToken,proofDigest,':batchUpdate',body]);
    const readSource=()=>readReleaseBRawReadySource(sheets,job,operationToken,
      {roundId,grantDigest,proofDigest,worker:version,reader,externalFenceDigest});
    const prove=async (status:string,stamp:string,predicate:string,parameters:string[],oauth:GoogleOAuthLease)=>{
      const allow=async()=>live()&&(await db.prepare(`SELECT 1 AS ok ${authority} AND ${predicate}`)
        .bind(...pins,...parameters).first<{ok:number}>())?.ok===1&&live();
      const verified=await proveReleaseBRawProvider(sheets,scope,{roundId,operationToken,requestDigest:scope.ledger_request_digest,
        notice:{status,stamp},budget,oauthLease:oauth,stable:live,allow,readSource});
      return !!verified&&verified.preimage===scope.raw_preimage_digest&&await releaseBRawPostimageDigest(book,scope,{
        roundId,grantDigest:scope.raw_proof_grant_digest,externalFenceDigest:scope.raw_proof_fence,
        prepareToken:scope.ledger_prepare_token,dispatchToken:scope.ledger_dispatch_token,requestDigest:scope.ledger_request_digest,
      },verified)===proofDigest&&live();
    };

    if (mode==='OBSERVE'&&attempt?.dispatch_token) {
      const dispatch=attempt.dispatch_token;
      if (JSON.stringify({requests:requests(attempt.ready_status,attempt.ready_stamp)})!==attempt.request_body||
          await hashRequest(attempt.request_body)!==attempt.request_digest||!live()) return reconcile;
      const proof=await hash(['MP348_RELEASE_B_RAW_READY_OBSERVATION_V1',book,roundId,operationToken,leaseToken,
        proofDigest,scope.raw_preimage_digest,grantDigest,externalFenceDigest,attempt.attempt_token,dispatch,attempt.request_digest,
        scope.notice_sheet_id,scope.origin_notice_identity,scope.notice_style_digest,attempt.ready_status,attempt.ready_stamp,'DETAIL']);
      const spent=[attempt.attempt_token,dispatch];
      const readApplied=async()=>{
        if (!await lineage()) return false;
        const row=await db.prepare(`SELECT 1 AS ok ${authority} AND ${spentAttempt}
          AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_results r WHERE r.round_id=p.round_id
            AND r.attempt_token=? AND r.dispatch_token=? AND r.observation_grant_digest=p.ready_grant_digest
            AND r.observation_digest=? AND r.next_stage='DETAIL')`).bind(...pins,...spent,...spent,proof).first<{ok:number}>();
        return row?.ok===1&&live();
      };
      if (await readApplied()) return recorded;
      const oauth=await createGoogleOAuthLease(sheets,budget,60000);
      const apply=db.prepare(`INSERT INTO serial_pilot_release_b_raw_ready_results
        (round_id,attempt_token,dispatch_token,observation_grant_digest,observation_digest,next_stage,verified_at)
        SELECT p.round_id,?,?,p.ready_grant_digest,?,'DETAIL',${now} ${authority} AND ${spentAttempt}`)
        .bind(...spent,proof,...pins,...spent);
      if (!await prove(attempt.ready_status,attempt.ready_stamp,spentAttempt,spent,oauth)) return reconcile;
      oauth.tokenFor(sheets);
      if (!live()) return reconcile;
      try {
        if (production) await db.batch([db.prepare(requireLineage).bind(roundId),apply]);
        else await apply.run();
      } catch { /* Only the exact applied typed cursor resolves this reply. */ }
      return await readApplied()?recorded:reconcile;
    }

    const oauth=await createGoogleOAuthLease(sheets,budget,60000);
    const stamp=stableNoticeTimestamp();
    if (stamp===scope.pause_stamp||!live()||!budget.reserveMutation()) return reconcile;
    try {
      const batch=requests(scope.next_ready_status,stamp),body=JSON.stringify({requests:batch}),requestDigest=await hashRequest(body);
      const attemptToken=crypto.randomUUID(),dispatch=crypto.randomUUID();
      if (!live()) return reconcile;
      const prepare=db.prepare(`INSERT INTO serial_pilot_release_b_raw_ready_attempts
        (round_id,grant_digest,attempt_token,ready_status,ready_stamp,request_body,request_digest,prepared_at)
        SELECT p.round_id,p.ready_grant_digest,?,?,?,?,?,${now} ${authority} AND ${noAttempt} RETURNING attempt_token`)
        .bind(attemptToken,scope.next_ready_status,stamp,body,requestDigest,...pins);
      // Run the protected predecessor assertion separately so Workerd can compile the stage triggers.
      const prepared=production ? (await db.batch<{attempt_token:string}>([db.prepare(requireLineage).bind(roundId),prepare]))[1]?.results?.[0]
        : await prepare.first<{attempt_token:string}>();
      if (prepared?.attempt_token!==attemptToken||!live()) return reconcile;
      const spend=db.prepare(`INSERT INTO serial_pilot_release_b_raw_ready_spends
        (round_id,attempt_token,dispatch_token,request_digest,started_at)
        SELECT p.round_id,?,?,?,${now} ${authority} AND ${originalAttempt} RETURNING dispatch_token`)
        .bind(attemptToken,dispatch,requestDigest,...pins,attemptToken,requestDigest);
      await batchUpdateSpreadsheetWithReply(sheets,batch,async()=>{
        if (!await prove(paused,scope.pause_stamp,originalAttempt,[attemptToken,requestDigest],oauth)) {
          throw Error('RELEASE_B_RAW_READY_PREIMAGE');
        }
        oauth.tokenFor(sheets);
        if (!live()) throw Error('RELEASE_B_RAW_READY_DISPATCH_UNVERIFIED');
        const spent=production ? (await db.batch<{dispatch_token:string}>([db.prepare(requireLineage).bind(roundId),spend]))[1]?.results?.[0]
          : await spend.first<{dispatch_token:string}>();
        if (spent?.dispatch_token!==dispatch||!await lineage()) throw Error('RELEASE_B_RAW_READY_DISPATCH_UNVERIFIED');
        const current=await db.prepare(`SELECT 1 AS ok ${authority} AND ${originalAttempt}
          AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_spends s
            WHERE s.round_id=p.round_id AND s.attempt_token=? AND s.dispatch_token=? AND s.request_digest=?)`)
          .bind(...pins,attemptToken,requestDigest,attemptToken,dispatch,requestDigest).first<{ok:number}>();
        if (current?.ok!==1||!live()) throw Error('RELEASE_B_RAW_READY_DISPATCH_UNVERIFIED');
      },budget,oauth);
      return reconcile;
    } finally {
      budget.releaseMutation();
    }
  } catch {
    return reconcile;
  }
}
