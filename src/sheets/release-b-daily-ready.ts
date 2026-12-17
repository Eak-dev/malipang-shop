import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { insertContinuousDailyRowRequests } from './append-daily-template';
import { batchUpdateSpreadsheetWithReply } from './client';
import { continuousDailyTarget } from './continuous-daily-route';
import { proveDailyProviderPostimage } from './exact-daily-provider-proof';
import { createGoogleOAuthLease } from './google-auth';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { protectedBDailySpend, protectedBDailySpendFor } from './release-b-daily-proof';
import { ReviewRequestBudget } from './review-request-budget';
import { stableExpensePreimageDigest } from './stable-expense-preimage';
import { readReleaseBDailyReadySource } from './stable-expense-source';
import { stableNoticeCompareAndSwapRequests, stableNoticeStyleFingerprint,
  stableNoticeTimestamp } from './stable-edit-notice';

type ReadyEnv = Env & { ISSUE348_ROUND_B_DAILY_READY_ENABLED?: string };
type Selection = { roundId:string; grantDigest:string; proofDigest:string; externalFenceDigest:string };
type Mode = 'DISPATCH' | 'OBSERVE';
type Authority = Parameters<typeof proveDailyProviderPostimage>[3] & {
  expense_id:string; trace_id:string; source_revision:number; daily_dispatch_token:string;
  daily_request_digest:string; daily_proof_grant_digest:string; daily_preimage_digest:string;
  mode:Mode; ready_status:string; notice_sheet_id:number; origin_notice_stamp:string; grant_expires_at:string; posting_month:string;
  origin_notice_identity:string; notice_style_digest:string;
};
type Attempt = {
  attempt_token:string; ready_status:string; ready_stamp:string;
  request_body:string; request_digest:string; dispatch_token:string|null;
};

const ready = {outcome:'READY_RECORDED',nextStage:'EXPENSE_RAW'} as const;
const history = {outcome:'READY_HISTORY'} as const;
const reconcile = {outcome:'RECONCILE'} as const;
const digest = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const integrity = 'EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_integrity)';
const now = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const readyAuthority = `FROM serial_pilot_release_b_daily_ready_authority b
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

/** Dormant B DAILY handoff. Each findReplace matches one physical cell.
 * The approved external writer fence must cover the send and readback. A
 * partial response leaves the original receipt and sentinel intact. */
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
    const production = env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
    const authority = production?`${readyAuthority} AND ${protectedBDailySpend}`:readyAuthority;
    const stable = () => env.CF_VERSION_METADATA?.id===servedVersion && env.SHEETS_SYNC_ENABLED==='true' &&
      profile() && binding().every((x,i) => x===initial[i]);
    const reader = await releaseBDailyReadyReaderDigest(email);
    if (!stable()) return reconcile;

    // Report a usable RAW cursor only while the original settlement still
    // owns the exact job and sentinel. A later stage may consume the cursor.
    const retained = async () => {
      const receipt = await db.prepare(`SELECT EXISTS(SELECT 1 FROM sync_jobs j JOIN stable_workbook_claims c
        ON c.spreadsheet_id=i.spreadsheet_id AND c.operation_token=i.claim_token AND c.state='HELD'
        AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL AND c.updated_at=adoption.adopted_at
        AND c.notice_identity=i.origin_notice_identity AND c.notice_stamp=i.origin_notice_stamp
        JOIN serial_pilot_rounds round ON round.round_id=i.round_id AND round.state='OPEN'
        JOIN stable_recovery_epochs epoch ON epoch.epoch_id=i.epoch_id AND epoch.state='ARMED'
          AND epoch.spreadsheet_id=i.spreadsheet_id
        JOIN stable_source_revision revision ON revision.singleton=1 AND revision.revision=i.source_revision
        WHERE j.job_id=i.job_id AND j.entity_type='EXPENSE' AND j.entity_key=i.expense_id
          AND j.entity_version=i.source_version AND j.trace_id=i.trace_id AND j.status='PENDING' AND j.attempt_count=1
          AND j.last_error='ISSUE348_RELEASE_B_RAW_READY' AND j.updated_at=r.verified_at
          AND j.lease_token IS NULL AND j.lease_until IS NULL AND j.next_attempt_at IS NULL) AS current_cursor
        FROM serial_pilot_release_b_daily_ready_results r
        JOIN serial_pilot_release_b_daily_ready_attempts a ON a.round_id=r.round_id AND a.attempt_token=r.attempt_token
        JOIN serial_pilot_release_b_daily_ready_spends s ON s.round_id=r.round_id AND s.attempt_token=a.attempt_token
          AND s.dispatch_token=r.dispatch_token AND s.request_digest=a.request_digest
        JOIN serial_pilot_release_b_daily_proof_intents i ON i.round_id=r.round_id AND i.projection_state='VERIFIED'
        JOIN serial_pilot_release_b_daily_proofs p ON p.round_id=i.round_id AND p.dispatch_token=i.dispatch_token
          AND p.verified_at=i.projection_updated_at
        JOIN serial_pilot_release_b_adoptions adoption ON adoption.round_id=i.round_id
        JOIN stable_recovery_operations o ON o.epoch_id=i.epoch_id AND o.operation_token=i.claim_token
          AND o.state='VERIFIED' AND o.verified_at=r.verified_at AND o.admitted_at=adoption.adopted_at
        JOIN serial_pilot_release_b_daily_ready_grants g ON g.round_id=r.round_id AND g.owner_grant_digest=i.owner_grant_digest
        WHERE r.round_id=? AND g.grant_digest=? AND g.proof_digest=? AND g.proof_digest=p.proof_digest
          AND g.external_fence_digest=? AND i.spreadsheet_id=? AND g.worker_version=? AND g.reader_digest=?
          AND r.next_stage='EXPENSE_RAW'
          AND (g.grant_digest=a.grant_digest OR (g.mode='OBSERVE' AND g.attempt_token=a.attempt_token))
          AND ${integrity} ${production?`AND ${protectedBDailySpendFor('i')}`:''}`)
        .bind(roundId,grantDigest,proofDigest,externalFenceDigest,book,servedVersion,reader)
        .first<{current_cursor:number}>();
      return receipt && stable() ? (receipt.current_cursor===1 ? ready : history) : undefined;
    };
    const recorded = await retained();
    if (recorded) return recorded;
    const target = continuousDailyTarget(env);
    if (!stable() || !target) return reconcile;
    const pins = [roundId,grantDigest,proofDigest,externalFenceDigest,book,servedVersion,reader,env.SHEET_EXPENSE_DAILY,
      target.sheetId,target.sheet,Number(env.CONTINUOUS_RAW_SHEET_ID),env.CONTINUOUS_RAW_SHEET,
      Number(env.CONTINUOUS_DETAIL_SHEET_ID),env.CONTINUOUS_DETAIL_SHEET];
    const scope = await db.prepare(`SELECT b.mode,b.ready_status,b.notice_sheet_id,b.origin_notice_stamp,b.posting_month,
      (SELECT expires_at FROM serial_pilot_release_b_daily_ready_grants grant_row WHERE grant_row.grant_digest=b.grant_digest) AS grant_expires_at,
      b.origin_notice_identity,b.notice_style_digest,b.expense_id,b.trace_id,b.source_revision,
      b.daily_sheet_id AS sheet_id,b.daily_sheet_name AS sheet_name,b.source_version,b.source_digest,
      b.claim_token AS operation_token,b.marker,b.target_row,b.before_rows,b.before_columns,b.before_digest,b.payload_digest,
      b.origin_notice_stamp AS notice_stamp,b.origin_notice_identity AS notice_identity,b.projection_state,
      b.dispatch_token AS daily_dispatch_token,b.request_digest AS daily_request_digest,
      (SELECT p.grant_digest FROM serial_pilot_release_b_daily_proofs p WHERE p.round_id=b.round_id) AS daily_proof_grant_digest,
      (SELECT p.preimage_digest FROM serial_pilot_release_b_daily_proofs p WHERE p.round_id=b.round_id) AS daily_preimage_digest
      ${authority}`).bind(...pins).first<Authority>();
    if (!scope || !stable() || (action==='DISPATCH' && scope.mode!=='DISPATCH')) return reconcile;
    const approvalExpiry = Date.parse(scope.grant_expires_at);
    const dispatchWindowOpen = () => {
      if (!production) return true;
      const at = Date.now();
      return at<approvalExpiry && new Date(at+7*60*60*1000).toISOString().slice(0,7)===scope.posting_month;
    };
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

    // A full provider proof belongs to one invocation. A send ACK or a lost
    // ACK both require a later OBSERVE invocation with its own bounded proof.
    const budget = new ReviewRequestBudget(36,'invocation');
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

    const job:SheetsSyncJob = {kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:scope.expense_id,
      entityVersion:scope.source_version,traceId:scope.trace_id};
    const readSource = () => readReleaseBDailyReadySource(env,job,scope.operation_token,
      {roundId,grantDigest,proofDigest,externalFenceDigest,worker:servedVersion,reader});
    const proveDaily = async (status:string,stamp:string,token?:string,dispatch?:string) => {
      const authorizeRead = () => allow(token,dispatch);
      const source = await readSource();
      if (!source || source.revision!==scope.source_revision || source.digest!==scope.source_digest || !stable()) return false;
      const policy = {kind:'continuous-expense',budget,oauthLease:oauth,authorizeRead,
        authorizeOnceWithOAuthLease:true,exactRanges:true} as const;
      const verifyNotice = async () => await notice(status,stamp,token,dispatch)===scope.notice_style_digest;
      const verifyRequest = async (payload:string,growth:number) => {
        for (const pad of [false,true]) {
          if (growth!==1 && !(pad && growth===2)) continue;
          const requests = insertContinuousDailyRowRequests(scope.sheet_id,scope.target_row,scope.before_rows,payload,undefined,pad);
          if (await hash(['MP348_B_DAILY_POST_V1',book,':batchUpdate',JSON.stringify({requests})])===scope.daily_request_digest) return true;
        }
        return false;
      };
      const checked = await proveDailyProviderPostimage(env,job,scope.operation_token,scope,source,target,policy,stable,readSource,
        verifyNotice,'either',()=>{},false,undefined,{legacySheetId:scope.notice_sheet_id,verifyRequest,
          recheckPostimageAfterReports:true,verifyNoticeBeforeFinalPostimage:true});
      const cells = checked?.snapshot.formula[scope.target_row-1];
      if (!cells) return false;
      const preimage = await stableExpensePreimageDigest(cells,scope.before_columns);
      return preimage===scope.daily_preimage_digest &&
        await hash(['MP348_RELEASE_B_DAILY_PROOF_V1',book,roundId,scope.daily_proof_grant_digest,scope.daily_dispatch_token,
          scope.daily_request_digest,scope.source_revision,scope.source_digest,scope.marker,scope.before_digest,
          scope.payload_digest,preimage])===proofDigest && stable();
    };

    const readyRequests = (status:string,stamp:string) => stableNoticeCompareAndSwapRequests(scope.notice_sheet_id,
      ['พักแก้ไฟล์',scope.origin_notice_stamp],[status,stamp]);
    const requestDigest = (body:string) => hash(['MP348_B_DAILY_READY_POST_V1',book,':batchUpdate',body]);
    const observe = async (saved: Attempt, dispatch: string) => {
      if (JSON.stringify({requests:readyRequests(saved.ready_status,saved.ready_stamp)})!==saved.request_body ||
          await requestDigest(saved.request_body)!==saved.request_digest || !stable()) return reconcile;
      if (!await proveDaily(saved.ready_status,saved.ready_stamp,saved.attempt_token,dispatch)) return reconcile;
      const proof = await hash(['MP348_B_DAILY_READY_OBSERVATION_V1',book,roundId,proofDigest,saved.attempt_token,dispatch,
        saved.ready_status,saved.ready_stamp,scope.notice_sheet_id,scope.origin_notice_identity,scope.notice_style_digest,saved.request_digest]);
      const finish = db.prepare(`INSERT INTO serial_pilot_release_b_daily_ready_results
        (round_id,attempt_token,dispatch_token,observation_grant_digest,observation_digest,next_stage,verified_at)
        SELECT b.round_id,?,?,b.grant_digest,?,'EXPENSE_RAW',${now} ${authority}
          AND ${attemptSql} AND ${spendSql} RETURNING attempt_token`)
        .bind(saved.attempt_token,dispatch,proof,...pins,saved.attempt_token,saved.attempt_token,dispatch);
      // Bracket the final DAILY values read with the exact notice under the workbook writer fence.
      if (await notice(saved.ready_status,saved.ready_stamp,saved.attempt_token,dispatch)!==scope.notice_style_digest ||
          !stable()) return reconcile;
      try {
        await finish.first<{attempt_token:string}>();
      } catch { /* Only the exact applied state can resolve the D1 ACK. */ }
      return await retained() ?? reconcile;
    };
    if (action==='OBSERVE' && attempt?.dispatch_token) return await observe(attempt,attempt.dispatch_token);

    const stamp = stableNoticeTimestamp();
    if (stamp===scope.origin_notice_stamp ||
        await notice('พักแก้ไฟล์',scope.origin_notice_stamp)!==scope.notice_style_digest ||
        !budget.reserveMutation()) return reconcile;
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
      const dispatch = crypto.randomUUID();
      await batchUpdateSpreadsheetWithReply(env,requests,async () => {
        if (!await proveDaily('พักแก้ไฟล์',scope.origin_notice_stamp) ||
            await notice('พักแก้ไฟล์',scope.origin_notice_stamp)!==scope.notice_style_digest) {
          throw Error('RELEASE_B_READY_PREIMAGE');
        }
        oauth.tokenFor(env);
        if (!stable() || !dispatchWindowOpen() ||
            (await prepare.first<{attempt_token:string}>())?.attempt_token!==token || !stable()) {
          throw Error('RELEASE_B_READY_DISPATCH_UNVERIFIED');
        }
        const spend = db.prepare(`INSERT INTO serial_pilot_release_b_daily_ready_spends
          (round_id,attempt_token,dispatch_token,request_digest,started_at)
          SELECT b.round_id,?,?,?,${now} ${authority} AND b.mode='DISPATCH'
            AND ${attemptSql} RETURNING dispatch_token`).bind(token,dispatch,bodyDigest,...pins,token);
        if (!stable() || (await spend.first<{dispatch_token:string}>())?.dispatch_token!==dispatch || !stable()) {
          throw Error('RELEASE_B_READY_DISPATCH_UNVERIFIED');
        }
        const current=await db.prepare(`SELECT 1 AS ok ${authority} AND b.mode='DISPATCH' AND b.ready_status=?
          AND ${attemptSql} AND ${spendSql}`).bind(...pins,scope.ready_status,token,token,dispatch).first<{ok:number}>();
        if (current?.ok!==1||!stable()||!dispatchWindowOpen()) throw Error('RELEASE_B_READY_DISPATCH_UNVERIFIED');
      },budget,oauth);
      return reconcile;
    } finally {
      budget.releaseMutation();
    }
  } catch {
    return reconcile;
  }
}
