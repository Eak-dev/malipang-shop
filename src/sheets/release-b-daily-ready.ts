import { sha256Hex } from '../shared/ids';
import type { Env } from '../types';
import { batchUpdateSpreadsheetWithReply } from './client';
import { continuousDailyTarget } from './continuous-daily-route';
import { createGoogleOAuthLease } from './google-auth';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeCompareAndSwapAcknowledged, stableNoticeCompareAndSwapRequests, stableNoticeStyleFingerprint,
  stableNoticeTimestamp } from './stable-edit-notice';

type ReadyEnv = Env & { ISSUE348_ROUND_B_DAILY_READY_ENABLED?: string };
type Selection = { roundId:string; grantDigest:string; proofDigest:string; externalFenceDigest:string };
type Mode = 'DISPATCH' | 'OBSERVE';
type Authority = {
  mode:Mode; ready_status:string; notice_sheet_id:number; origin_notice_stamp:string;
  origin_notice_identity:string; notice_style_digest:string;
};
type Attempt = {
  attempt_token:string; ready_status:string; ready_stamp:string;
  request_body:string; request_digest:string; dispatch_token:string|null;
};

const ready = {outcome:'READY_RECORDED',nextStage:'EXPENSE_RAW'} as const;
const reconcile = {outcome:'RECONCILE'} as const;
const digest = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const integrity = 'EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_integrity)';
const now = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const authority = `FROM serial_pilot_release_b_daily_ready_authority b
  WHERE b.round_id=? AND b.grant_digest=? AND b.proof_digest=? AND b.external_fence_digest=?
    AND b.spreadsheet_id=? AND b.ready_worker_version=? AND b.reader_digest=? AND b.notice_sheet_name=?
    AND b.daily_sheet_id=? AND b.daily_sheet_name=? AND b.raw_sheet_id=? AND b.raw_sheet_name=?
    AND b.detail_sheet_id=? AND b.detail_sheet_name=? AND ${integrity}`;

function hash(value: readonly unknown[]): Promise<string> {
  return sha256Hex(new TextEncoder().encode(JSON.stringify(value)).buffer);
}

export function releaseBDailyReadyReaderDigest(email: string): Promise<string> {
  return hash(['MP348_RELEASE_B_DAILY_READY_READER_V1',email]);
}

/** Dormant B DAILY handoff. A recovered Sheets response never recreates send
 * authority. The retained sentinel blocks ordinary acquisition between stages. */
export async function settleReleaseBDailyReady(env: ReadyEnv, selection: Selection, servedVersion: string, action: Mode) {
  try {
    const profile = captureReleaseBAdoptionProfile(env);
    const {roundId,grantDigest,proofDigest,externalFenceDigest} = selection;
    const {DB:db,GOOGLE_SPREADSHEET_ID:book,GOOGLE_SERVICE_ACCOUNT_EMAIL:email} = env;
    if (!profile || env.ISSUE348_ROUND_B_DAILY_READY_ENABLED!=='true' || !/^[A-Za-z0-9_-]{1,256}$/.test(book) ||
        !email || !/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email) ||
        !uuid.test(servedVersion) || !uuid.test(roundId) || ![grantDigest,proofDigest,externalFenceDigest].every(x => digest.test(x)) ||
        (action!=='DISPATCH' && action!=='OBSERVE')) return reconcile;
    const binding = () => [env.DB,env.GOOGLE_SPREADSHEET_ID,env.CF_VERSION_METADATA?.id,env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
      env.SHEET_EXPENSE_DAILY,env.CONTINUOUS_DAILY_SHEET_ID,env.CONTINUOUS_DAILY_SHEET,
      env.CONTINUOUS_RAW_SHEET_ID,env.CONTINUOUS_RAW_SHEET,env.CONTINUOUS_DETAIL_SHEET_ID,env.CONTINUOUS_DETAIL_SHEET,
      env.ISSUE348_ROUND_B_DAILY_READY_ENABLED,env.SHEETS_SYNC_ENABLED,env.STABLE_PHASE1_ENABLED,
      env.STABLE_RECOVERY_GATE_ENABLED,env.STABLE_SHEETS_PACING_ENABLED,env.CONTINUOUS_DAILY_ENABLED,
      selection.roundId,selection.grantDigest,selection.proofDigest,selection.externalFenceDigest] as const;
    const initial = binding();
    const stable = () => env.CF_VERSION_METADATA?.id===servedVersion && env.SHEETS_SYNC_ENABLED==='true' &&
      env.STABLE_RECOVERY_GATE_ENABLED==='true' && profile() && binding().every((x,i) => x===initial[i]);
    const reader = await releaseBDailyReadyReaderDigest(email);
    if (!stable()) return reconcile;

    // The immutable receipt is historical. It does not confer current notice
    // authority and remains readable after the old job and operation advance.
    const retained = async () => {
      const receipt = await db.prepare(`SELECT 1 AS ok FROM serial_pilot_release_b_daily_ready_results r
        JOIN serial_pilot_release_b_daily_ready_attempts a ON a.round_id=r.round_id AND a.attempt_token=r.attempt_token
        JOIN serial_pilot_release_b_reservations b ON b.round_id=r.round_id
        JOIN serial_pilot_release_b_daily_ready_grants g ON g.round_id=r.round_id AND g.owner_grant_digest=b.owner_grant_digest
        WHERE r.round_id=? AND g.grant_digest=? AND g.proof_digest=? AND g.external_fence_digest=? AND b.spreadsheet_id=?
          AND g.worker_version=? AND g.reader_digest=? AND r.next_stage='EXPENSE_RAW'
          AND (g.grant_digest=a.grant_digest OR (g.mode='OBSERVE' AND g.attempt_token=a.attempt_token))
          AND ${integrity}`).bind(roundId,grantDigest,proofDigest,externalFenceDigest,book,servedVersion,reader).first<{ok:number}>();
      return receipt?.ok===1 && stable();
    };
    if (await retained()) return ready;
    const target = continuousDailyTarget(env);
    if (!stable() || !target) return reconcile;
    const pins = [roundId,grantDigest,proofDigest,externalFenceDigest,book,servedVersion,reader,env.SHEET_EXPENSE_DAILY,
      target.sheetId,target.sheet,Number(env.CONTINUOUS_RAW_SHEET_ID),env.CONTINUOUS_RAW_SHEET,
      Number(env.CONTINUOUS_DETAIL_SHEET_ID),env.CONTINUOUS_DETAIL_SHEET];
    const scope = await db.prepare(`SELECT b.mode,b.ready_status,b.notice_sheet_id,b.origin_notice_stamp,
      b.origin_notice_identity,b.notice_style_digest ${authority}`).bind(...pins).first<Authority>();
    if (!scope || !stable() || (action==='DISPATCH' && scope.mode!=='DISPATCH')) return reconcile;
    const attemptSql = `EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_attempts a
      WHERE a.round_id=b.round_id AND a.attempt_token=?
        AND (a.grant_digest=b.grant_digest OR (b.mode='OBSERVE' AND b.observer_attempt_token=a.attempt_token)))`;
    const absentAttempt = `NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_attempts a WHERE a.round_id=b.round_id)`;
    const spendSql = `EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_spends s
      WHERE s.round_id=b.round_id AND s.attempt_token=? AND s.dispatch_token=?)`;
    const attempt = await db.prepare(`SELECT a.attempt_token,a.ready_status,a.ready_stamp,a.request_body,a.request_digest,
      s.dispatch_token FROM serial_pilot_release_b_daily_ready_attempts a
      LEFT JOIN serial_pilot_release_b_daily_ready_spends s ON s.round_id=a.round_id AND s.attempt_token=a.attempt_token
      WHERE a.round_id=? AND (a.grant_digest=? OR EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_grants g
        WHERE g.grant_digest=? AND g.mode='OBSERVE' AND g.attempt_token=a.attempt_token))`)
      .bind(roundId,grantDigest,grantDigest).first<Attempt>();
    if (action==='DISPATCH' ? attempt!==null : !attempt?.dispatch_token) return reconcile;

    const budget = new ReviewRequestBudget(16,'invocation');
    const oauth = await createGoogleOAuthLease(env,budget,60000);
    const allow = async (token?:string, dispatch?:string) => {
      if (!stable()) return false;
      const result = await db.prepare(`SELECT 1 AS ok ${authority} AND ${token ? attemptSql : absentAttempt}
        ${dispatch ? `AND ${spendSql}` : ''}`)
        .bind(...pins,...(token ? [token] : []),...(dispatch ? [token,dispatch] : [])).first<{ok:number}>();
      return result?.ok===1 && stable();
    };
    const notice = (text:string,time:string,token?:string,dispatch?:string) =>
      stableNoticeStyleFingerprint(env,scope.origin_notice_identity,text,time,budget,true,scope.notice_sheet_id,
        () => allow(token,dispatch),oauth);

    const readyRequests = (status:string,stamp:string) => stableNoticeCompareAndSwapRequests(scope.notice_sheet_id,
      ['พักแก้ไฟล์',scope.origin_notice_stamp],[status,stamp]);
    const requestDigest = (body:string) => hash(['MP348_B_DAILY_READY_POST_V1',book,':batchUpdate',body]);
    const observe = async (saved: Attempt, dispatch: string) => {
      if (JSON.stringify({requests:readyRequests(saved.ready_status,saved.ready_stamp)})!==saved.request_body ||
          await requestDigest(saved.request_body)!==saved.request_digest || !stable()) return reconcile;
      if (await notice(saved.ready_status,saved.ready_stamp,saved.attempt_token,dispatch)!==scope.notice_style_digest) return reconcile;
      const proof = await hash(['MP348_B_DAILY_READY_OBSERVATION_V1',book,roundId,proofDigest,saved.attempt_token,dispatch,
        saved.ready_status,saved.ready_stamp,scope.notice_sheet_id,scope.origin_notice_identity,scope.notice_style_digest,saved.request_digest]);
      const finish = db.prepare(`INSERT INTO serial_pilot_release_b_daily_ready_results
        (round_id,attempt_token,dispatch_token,observation_grant_digest,observation_digest,next_stage,verified_at)
        SELECT b.round_id,?,?,b.grant_digest,?,'EXPENSE_RAW',${now} ${authority}
          AND ${attemptSql} AND ${spendSql} RETURNING attempt_token`)
        .bind(saved.attempt_token,dispatch,proof,...pins,saved.attempt_token,saved.attempt_token,dispatch);
      if (!stable()) return reconcile;
      try {
        const committed = await finish.first<{attempt_token:string}>();
        if (committed?.attempt_token===saved.attempt_token && stable()) return ready;
      } catch { /* Only the original typed receipt can resolve the D1 ACK. */ }
      return await retained() ? ready : reconcile;
    };
    if (action==='OBSERVE' && attempt?.dispatch_token) return await observe(attempt,attempt.dispatch_token);

    const stamp = stableNoticeTimestamp();
    if (stamp===scope.origin_notice_stamp ||
        await notice('พักแก้ไฟล์',scope.origin_notice_stamp)!==scope.notice_style_digest ||
        !budget.reservePost(2) || !budget.reserveMutation()) return reconcile;
    try {
      const requests = readyRequests(scope.ready_status,stamp);
      const body = JSON.stringify({requests});
      const bodyDigest = await requestDigest(body);
      const token = crypto.randomUUID();
      const prepare = db.prepare(`INSERT INTO serial_pilot_release_b_daily_ready_attempts
        (round_id,grant_digest,attempt_token,ready_status,ready_stamp,request_body,request_digest,prepared_at)
        SELECT b.round_id,b.grant_digest,?,b.ready_status,?,?,?,${now} ${authority}
          AND b.mode='DISPATCH' AND b.ready_status=? AND ${absentAttempt} RETURNING attempt_token`)
        .bind(token,stamp,body,bodyDigest,...pins,scope.ready_status);
      if (!stable() || (await prepare.first<{attempt_token:string}>())?.attempt_token!==token || !stable()) return reconcile;
      const dispatch = crypto.randomUUID();
      const reply = await batchUpdateSpreadsheetWithReply(env,requests,async () => {
        if (await notice('พักแก้ไฟล์',scope.origin_notice_stamp,token)!==scope.notice_style_digest) throw Error('RELEASE_B_READY_PREIMAGE');
        oauth.tokenFor(env);
        const spend = db.prepare(`INSERT INTO serial_pilot_release_b_daily_ready_spends
          (round_id,attempt_token,dispatch_token,request_digest,started_at)
          SELECT b.round_id,?,?,?,${now} ${authority} AND b.mode='DISPATCH'
            AND ${attemptSql} RETURNING dispatch_token`).bind(token,dispatch,bodyDigest,...pins,token);
        if (!stable() || (await spend.first<{dispatch_token:string}>())?.dispatch_token!==dispatch || !stable()) {
          throw Error('RELEASE_B_READY_DISPATCH_UNVERIFIED');
        }
      },budget,oauth);
      budget.releasePost();
      if (!stableNoticeCompareAndSwapAcknowledged(reply)) return reconcile;
      return await observe({attempt_token:token,ready_status:scope.ready_status,ready_stamp:stamp,request_body:body,
        request_digest:bodyDigest,dispatch_token:dispatch},dispatch);
    } finally {
      budget.releaseMutation();
      budget.releasePost();
    }
  } catch {
    return reconcile;
  }
}
