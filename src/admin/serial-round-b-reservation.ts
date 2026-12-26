import type { Env, SheetsSyncJob } from '../types';
import { withProviderReadAuthority } from '../sheets/approved-sheet-read';
import { getSpreadsheetSheetProperties } from '../sheets/client';
import { assertContinuousDailyActivated } from '../sheets/continuous-daily-route';
import { proveDailyProviderPostimage } from '../sheets/exact-daily-provider-proof';
import { createGoogleOAuthLease } from '../sheets/google-auth';
import { normalExpenseNoPriorWorkSql, unwrittenExpenseSql } from '../sheets/normal-expense-admission-sql';
import { captureReleaseBOperatorProfile } from '../sheets/release-b-adoption';
import { releaseBQueueIntegrity, releaseBWriterDigest, releaseMonthlyWriterIdle } from '../sheets/release-b-queue';
import type { ParkedPilotEnv } from '../sheets/parked-notice-adoption';
import { ReviewRequestBudget } from '../sheets/review-request-budget';
import { stableNoticeStyleFingerprint } from '../sheets/stable-edit-notice';
import { stableExpensePreimageDigest } from '../sheets/stable-expense-preimage';
import { readObservedDailyIncidentSource } from '../sheets/stable-expense-source';
import { dailyFailedPayloadDigest, readFailedDailyIncidentEvidence } from './exact-daily-proof-evidence';
import { dailyIncidentScope, verifiedHeldDailyGuard } from './exact-daily-settlement';
import { isPilotJobId, pilotUuid } from './serial-pilot-identity';

type Selection = { roundId: string; fingerprint: string; jobId: string; grantDigest: string; proofDigest: string };
type Tab = readonly [id: number, name: string];
type ProofBinding = {
  roundId: string; book: string; fingerprint: string; originClaim: string; preimage: string; revision: number;
  jobId: string; expenseId: string; sourceVersion: number; traceId: string; postingMonth: string;
  worker: string; writer: string; fenceDigest: string; tabs: readonly Tab[]; style: string;
};
type LiveGrant = {
  origin_job_id: string; origin_claim_token: string; preimage_digest: string; source_revision: number;
  expense_id: string; source_version: number; trace_id: string; posting_month: string;
  external_fence_digest: string; notice_style_digest: string;
  notice_sheet_id: number; notice_sheet_name: string; daily_sheet_id: number; daily_sheet_name: string;
  raw_sheet_id: number; raw_sheet_name: string; detail_sheet_id: number; detail_sheet_name: string;
};
const hash = /^[a-f0-9]{64}$/;

type Preparation = { roundId: string; fingerprint: string; jobId: string; externalFenceDigest: string };
type ReservationCandidate = Omit<LiveGrant,'external_fence_digest'|'notice_style_digest'>;

export const prepareReleaseBReservationSql = `SELECT a.incident_job_id AS origin_job_id,a.incident_token AS origin_claim_token,
  a.preimage_digest,a.revision AS source_revision,e.expense_id,e.version AS source_version,j.trace_id,
  substr(e.transaction_date,1,7) AS posting_month,c.legacy_sheet_id AS notice_sheet_id,c.legacy_sheet_name AS notice_sheet_name,
  c.continuous_sheet_id AS daily_sheet_id,c.continuous_sheet_name AS daily_sheet_name,
  c.raw_sheet_id,c.raw_sheet_name,c.detail_sheet_id,c.detail_sheet_name
FROM serial_pilot_release_round_held_origin a
JOIN serial_pilot_release_round_scopes s ON s.round_id=a.round_id AND s.source_revision=a.revision
JOIN stable_workbook_claims claim ON claim.spreadsheet_id=a.spreadsheet_id AND claim.operation_token=a.incident_token
  AND claim.review_reason='INSERT_DAILY_SNAPSHOT_UNVERIFIED'
JOIN serial_pilot_round_items i ON i.round_id=a.round_id AND i.ordinal=0
JOIN sync_jobs j ON j.job_id=i.job_id AND j.entity_type='EXPENSE' AND j.entity_version=1
  AND j.status='PENDING' AND j.attempt_count=0 AND j.last_error IS NULL AND j.lease_token IS NULL AND j.lease_until IS NULL
  AND (j.next_attempt_at IS NULL OR j.next_attempt_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now'))
JOIN expense_events e ON e.expense_id=j.entity_key AND e.version=1 AND e.status='CONFIRMED'
  AND length(e.transaction_date)=10 AND date(e.transaction_date,'+0 days')=e.transaction_date
  AND substr(e.transaction_date,1,7)=strftime('%Y-%m','now','+7 hours')
JOIN continuous_daily_post_cutover_expenses p ON p.spreadsheet_id=a.spreadsheet_id AND p.expense_id=e.expense_id
JOIN continuous_daily_cutovers c ON c.spreadsheet_id=p.spreadsheet_id AND c.state='ACTIVE'
WHERE a.round_id=? AND a.spreadsheet_id=? AND a.fingerprint=? AND i.job_id=? AND a.state='OPEN' AND a.incident_expense_id<>e.expense_id
  AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.entity_type='EXPENSE' AND other.entity_key=e.expense_id AND other.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b WHERE b.round_id=a.round_id)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs old WHERE old.spreadsheet_id=a.spreadsheet_id AND old.state IN ('ARMED','REVIEW'))
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations op JOIN stable_recovery_epochs old ON old.epoch_id=op.epoch_id
    WHERE old.spreadsheet_id=a.spreadsheet_id AND op.state='ADMITTED')
  AND ${normalExpenseNoPriorWorkSql} AND ${unwrittenExpenseSql} AND ${releaseMonthlyWriterIdle('a.spreadsheet_id')}
  AND EXISTS(SELECT 1 FROM serial_pilot_release_b_grant_integrity) AND ${releaseBQueueIntegrity}`;
const receiptKey = 'b.round_id=? AND b.spreadsheet_id=? AND b.incident_fingerprint=? AND b.job_id=? AND b.owner_grant_digest=? AND b.provider_proof_digest=?';
export const retainedWriterGrant = `g.grant_digest=b.owner_grant_digest AND g.round_id=b.round_id AND g.spreadsheet_id=b.spreadsheet_id
  AND g.incident_fingerprint=b.incident_fingerprint AND g.origin_job_id=b.origin_job_id AND g.origin_claim_token=b.origin_claim_token
  AND g.preimage_digest=b.preimage_digest AND g.source_revision=b.source_revision AND g.job_id=b.job_id
  AND g.expense_id=b.expense_id AND g.source_version=b.source_version AND g.trace_id=b.trace_id AND g.posting_month=b.posting_month
  AND g.worker_version=b.worker_version AND g.writer_digest=b.writer_digest AND g.provider_proof_digest=b.provider_proof_digest
  AND g.daily_sheet_id=b.daily_sheet_id AND g.raw_sheet_id=b.raw_sheet_id AND g.detail_sheet_id=b.detail_sheet_id
  AND g.notice_sheet_id=b.notice_sheet_id AND g.notice_style_digest=b.notice_style_digest`;

type ReleaseBReconciliationReason =
  | 'PROVIDER_HISTORY_UNPROVEN' | 'SOURCE_DRIFT' | 'CLAIM_OR_EPOCH_DRIFT' | 'LEASE_OR_JOB_DRIFT'
  | 'LEASE_EXPIRED' | 'WRITER_GRANT_REVOKED' | 'WRITER_GRANT_EXPIRED' | 'GRANT_CLOCK_UNVERIFIED'
  | 'WORKER_REPLACED' | 'POSTING_MONTH_CHANGED' | 'LEASE_RETAINED' | 'PROVIDER_OUTCOME_UNPROVEN';

export { releaseBWriterDigest };

export function releaseBProviderProofDigest(binding: ProofBinding): Promise<string> {
  const { roundId, book, fingerprint, originClaim, preimage, revision, jobId, expenseId, sourceVersion, traceId,
    postingMonth, worker, writer, fenceDigest, tabs, style } = binding;
  return dailyFailedPayloadDigest(JSON.stringify(['MP348_RELEASE_B_PROOF_V1', roundId, book, fingerprint, originClaim,
    preimage, revision, jobId, expenseId, sourceVersion, traceId, postingMonth, worker, writer, fenceDigest, tabs, style]));
}

function exactSelection(body: Record<string, unknown>): Selection | null {
  const { roundId, fingerprint, jobId, grantDigest, proofDigest } = body;
  if (typeof roundId !== 'string' || !pilotUuid.test(roundId) || !isPilotJobId(jobId, false) ||
    typeof fingerprint !== 'string' || !hash.test(fingerprint) || typeof grantDigest !== 'string' || !hash.test(grantDigest) ||
    typeof proofDigest !== 'string' || !hash.test(proofDigest)) return null;
  return { roundId, fingerprint, jobId, grantDigest, proofDigest };
}

function selectionArgs(book: string, input: Selection) {
  return [input.roundId, book, input.fingerprint, input.jobId, input.grantDigest, input.proofDigest];
}

type ReservationReceiptRow = { worker_version: string; reserved_at: string };

function reservationReceipt(input: Selection, row: ReservationReceiptRow) {
  return { roundId: input.roundId, jobId: input.jobId, reservedByVersion: row.worker_version, reservedAt: row.reserved_at };
}

async function readReservation(db: D1Database, book: string, input: Selection) {
  const row = await db.prepare(`SELECT b.worker_version,b.reserved_at FROM serial_pilot_release_b_reservations b
    JOIN serial_pilot_release_b_writer_grants g ON ${retainedWriterGrant}
    WHERE ${receiptKey} AND EXISTS(SELECT 1 FROM serial_pilot_release_b_grant_integrity)`)
    .bind(...selectionArgs(book, input)).first<ReservationReceiptRow>();
  return row ? reservationReceipt(input, row) : null;
}

/** One D1 snapshot of the original scope. Local evidence cannot establish the
 * provider outcome, including an empty journal or a locally VERIFIED stage. */
async function observeReservation(db: D1Database, book: string, input: Selection, version: string) {
  const row = await db.prepare(`WITH receipt AS (
    SELECT b.*,g.revoked_at,g.approved_at,g.expires_at FROM serial_pilot_release_b_reservations b
    JOIN serial_pilot_release_b_writer_grants g ON ${retainedWriterGrant}
    WHERE ${receiptKey} AND EXISTS(SELECT 1 FROM serial_pilot_release_b_grant_integrity)
  )
  SELECT b.worker_version,b.reserved_at,CASE
    WHEN EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=b.epoch_id OR o.operation_token=b.claim_token)
      OR EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs n
        WHERE n.epoch_id=b.epoch_id OR n.operation_token=b.claim_token OR n.expense_id=b.expense_id)
      OR EXISTS(SELECT 1 FROM continuous_publication_intents p WHERE p.entity_id=b.expense_id OR p.claim_token=b.claim_token)
      OR EXISTS(SELECT 1 FROM stable_projection_writes p WHERE p.entity_type='EXPENSE'
        AND (p.operation_token=b.claim_token OR p.entity_id=b.expense_id OR substr(p.entity_id,1,length(b.expense_id)+1)=b.expense_id||'|'))
      OR EXISTS(SELECT 1 FROM stable_expense_cancellation_writes p
        WHERE p.operation_token=b.claim_token OR p.entity_id=b.expense_id OR substr(p.entity_id,1,length(b.expense_id)+1)=b.expense_id||'|')
      OR EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m WHERE m.operation_token=b.claim_token OR m.entity_id=b.expense_id)
      OR EXISTS(SELECT 1 FROM sheet_row_index i WHERE i.entity_key=b.expense_id OR substr(i.entity_key,1,length(b.expense_id)+1)=b.expense_id||'|')
      THEN 'PROVIDER_HISTORY_UNPROVEN'
    WHEN NOT EXISTS(SELECT 1 FROM expense_events source
      JOIN stable_source_revision rev ON rev.singleton=1 AND rev.revision=b.source_revision
      WHERE source.expense_id=b.expense_id AND source.status='CONFIRMED' AND source.version=b.source_version
        AND length(source.transaction_date)=10 AND date(source.transaction_date,'+0 days')=source.transaction_date
        AND substr(source.transaction_date,1,7)=b.posting_month)
      THEN 'SOURCE_DRIFT'
    WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_rounds r
      JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id AND s.spreadsheet_id=b.spreadsheet_id
        AND s.source_revision=b.source_revision AND s.fingerprint=b.incident_fingerprint
      JOIN serial_pilot_round_items i ON i.round_id=r.round_id AND i.ordinal=b.ordinal AND i.job_id=b.job_id
      JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=b.claim_token
        AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
      JOIN stable_recovery_epochs e ON e.epoch_id=b.epoch_id AND e.spreadsheet_id=b.spreadsheet_id
        AND e.target_type='EXPENSE' AND e.target_key=b.expense_id AND e.target_version=b.source_version AND e.state='ARMED'
      JOIN continuous_normal_recovery_admissions a ON a.epoch_id=e.epoch_id AND a.spreadsheet_id=e.spreadsheet_id
        AND a.expense_id=e.target_key AND a.source_version=e.target_version
      JOIN continuous_daily_cutovers cutover ON cutover.spreadsheet_id=b.spreadsheet_id AND cutover.state='ACTIVE'
        AND cutover.legacy_sheet_id=b.notice_sheet_id AND cutover.continuous_sheet_id=b.daily_sheet_id
        AND cutover.raw_sheet_id=b.raw_sheet_id AND cutover.detail_sheet_id=b.detail_sheet_id
      WHERE r.round_id=b.round_id AND r.state='OPEN')
      THEN 'CLAIM_OR_EPOCH_DRIFT'
    WHEN j.job_id IS NULL OR j.last_error IS NOT NULL
      OR EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs'
        AND f.job_key IN ('EXPENSE:'||b.expense_id||':1','EXPENSE:'||b.expense_id||':2'))
      OR (l.round_id IS NULL AND (j.status<>'PENDING' OR j.attempt_count<>0 OR j.next_attempt_at>b.reserved_at
        OR j.lease_token IS NOT NULL OR j.lease_until IS NOT NULL
        OR EXISTS(SELECT 1 FROM serial_pilot_release_b_first_leases other WHERE other.job_id=b.job_id OR other.epoch_id=b.epoch_id)))
      OR (l.round_id IS NOT NULL AND (j.status<>'PROCESSING' OR j.attempt_count<>1 OR j.next_attempt_at IS NOT NULL
        OR l.job_id<>b.job_id OR l.epoch_id<>b.epoch_id OR l.stage<>'DAILY' OR l.worker_version<>b.worker_version
        OR l.writer_digest<>b.writer_digest OR l.owner_grant_digest<>b.owner_grant_digest
        OR j.updated_at<>l.issued_at OR j.lease_token IS NOT l.lease_token OR j.lease_until IS NOT l.lease_until))
      THEN 'LEASE_OR_JOB_DRIFT'
    WHEN l.lease_until<=strftime('%Y-%m-%dT%H:%M:%fZ','now') THEN 'LEASE_EXPIRED'
    WHEN b.revoked_at IS NOT NULL THEN 'WRITER_GRANT_REVOKED'
    WHEN b.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') THEN 'GRANT_CLOCK_UNVERIFIED'
    WHEN b.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now') THEN 'WRITER_GRANT_EXPIRED'
    WHEN b.worker_version<>? THEN 'WORKER_REPLACED'
    WHEN b.posting_month<>strftime('%Y-%m','now','+7 hours') THEN 'POSTING_MONTH_CHANGED'
    WHEN l.round_id IS NOT NULL THEN 'LEASE_RETAINED'
    ELSE 'PROVIDER_OUTCOME_UNPROVEN'
  END AS reason FROM receipt b
  LEFT JOIN sync_jobs j ON j.job_id=b.job_id AND j.entity_type='EXPENSE' AND j.entity_key=b.expense_id
    AND j.entity_version=b.source_version AND j.trace_id=b.trace_id
  LEFT JOIN serial_pilot_release_b_first_leases l ON l.round_id=b.round_id`)
    .bind(...selectionArgs(book, input), version)
    .first<ReservationReceiptRow & { reason: ReleaseBReconciliationReason }>();
  return row ? {
    receipt: reservationReceipt(input, row),
    observation: { outcome: 'RECONCILE', reason: row.reason } as const,
  } : null;
}

export async function handleReleaseBReservationStatus(env: Env, body: Record<string, unknown>, version: string | null) {
  const reply = (status: number, details: object) => Response.json({ ...details, servedVersion: version },
    { status, headers: { 'cache-control': 'no-store' } });
  // Queue dispatch and abort recovery must land before the authenticated
  // reservation action can call the internal stage.
  if (body.action !== 'READ_B_RESERVATION' || env.ISSUE348_ROUND_READ_ENABLED !== 'true') return reply(404, { ok: false });
  const input = exactSelection(body);
  if (!input || Object.keys(body).length !== 6) return reply(400, { ok: false });
  const { DB: db, GOOGLE_SPREADSHEET_ID: book } = env;
  try {
    if (book && version && env.CF_VERSION_METADATA?.id === version) {
      const observed = await observeReservation(db, book, input, version);
      if (observed && env.DB === db && env.GOOGLE_SPREADSHEET_ID === book && env.CF_VERSION_METADATA?.id === version &&
        env.ISSUE348_ROUND_READ_ENABLED === 'true') return reply(200, { ok: true, outcome: 'RESERVED', ...observed });
    }
  } catch { /* An unavailable receipt is never evidence of an absent commit. */ }
  return reply(409, { ok: false, outcome: 'UNVERIFIED' });
}

export async function prepareReleaseBReservation(env: ParkedPilotEnv, input: Preparation, version: string) {
  const held = {ok:false,outcome:'HELD'} as const;
  const { DB: db, GOOGLE_SPREADSHEET_ID: book, GOOGLE_SERVICE_ACCOUNT_EMAIL: email } = env;
  const profile = captureReleaseBOperatorProfile(env);
  const scope = dailyIncidentScope(env);
  const { roundId, fingerprint, jobId, externalFenceDigest } = input;
  if (!profile || !book || !pilotUuid.test(version) || !pilotUuid.test(roundId) || !isPilotJobId(jobId,false) ||
    !hash.test(fingerprint) || !hash.test(externalFenceDigest) ||
    !email || !/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email) || !env.GOOGLE_PRIVATE_KEY_BASE64) return held;
  const stable = () => env.DB === db && env.CF_VERSION_METADATA?.id === version &&
    dailyIncidentScope(env) === scope && profile();
  if (!stable()) return held;
  try {
    const readCandidate = () => db.prepare(prepareReleaseBReservationSql)
      .bind(roundId,book,fingerprint,jobId).first<ReservationCandidate>();
    const candidate = await readCandidate();
    if (!candidate || !stable()) return held;
    const origin = await readFailedDailyIncidentEvidence(env,fingerprint);
    if (!origin || origin.projection_state!=='VERIFIED' || origin.job_id!==candidate.origin_job_id ||
      origin.claim_token!==candidate.origin_claim_token || origin.source_revision!==candidate.source_revision || !stable()) return held;
    const preimage = candidate.preimage_digest;
    const original = verifiedHeldDailyGuard(origin,preimage);
    const unchanged = JSON.stringify(candidate);
    const authorize = async () => stable() && JSON.stringify(await readCandidate()) === unchanged &&
      (await db.prepare(`SELECT 1 AS ok WHERE ${original.sql}`).bind(...original.args).first<{ok:number}>())?.ok===1 && stable();
    const target = await assertContinuousDailyActivated(env);
    const tabs:readonly Tab[] = [[candidate.notice_sheet_id,candidate.notice_sheet_name],
      [candidate.daily_sheet_id,candidate.daily_sheet_name],[candidate.raw_sheet_id,candidate.raw_sheet_name],
      [candidate.detail_sheet_id,candidate.detail_sheet_name]];
    if (!target || env.SHEET_EXPENSE_DAILY!==candidate.notice_sheet_name ||
      target.sheetId!==candidate.daily_sheet_id || target.sheet!==candidate.daily_sheet_name ||
      Number(env.CONTINUOUS_RAW_SHEET_ID)!==candidate.raw_sheet_id || env.CONTINUOUS_RAW_SHEET!==candidate.raw_sheet_name ||
      Number(env.CONTINUOUS_DETAIL_SHEET_ID)!==candidate.detail_sheet_id || env.CONTINUOUS_DETAIL_SHEET!==candidate.detail_sheet_name ||
      !await authorize()) return held;
    const budget = new ReviewRequestBudget(15,'invocation');
    const oauthLease = await createGoogleOAuthLease(env,budget,60000);
    const policy = {kind:'continuous-expense' as const,budget,oauthLease,authorizeRead:authorize,authorizeOnceWithOAuthLease:true as const};
    const current = await withProviderReadAuthority(env,policy,checked=>getSpreadsheetSheetProperties(env,checked));
    if (!tabs.every(([id,name])=>current.some(tab=>tab.title===name&&tab.sheetId===id))) return held;
    const style = await stableNoticeStyleFingerprint(env,origin.notice_identity,'พักแก้ไฟล์',origin.notice_stamp,
      budget,true,candidate.notice_sheet_id,authorize,oauthLease);
    if (!style || !hash.test(style) || !await authorize()) return held;
    const writer = await releaseBWriterDigest(email);
    const proofDigest = await releaseBProviderProofDigest({roundId,book,fingerprint,originClaim:origin.claim_token,preimage,
      revision:candidate.source_revision,jobId,expenseId:candidate.expense_id,sourceVersion:candidate.source_version,
      traceId:candidate.trace_id,postingMonth:candidate.posting_month,worker:version,writer,fenceDigest:externalFenceDigest,tabs,style});
    return stable()?{ok:true,outcome:'PREPARED',proofDigest,noticeStyleDigest:style,writerDigest:writer} as const:held;
  } catch {
    return held;
  }
}

/** Internal release stage. No Worker route invokes it until both the scoped
 * queue consumer and provider-free abort/recovery are ready for review. */
export async function reserveReleaseRoundB(env: ParkedPilotEnv, input: Selection, version: string) {
  const held = { ok: false, outcome: 'HELD' } as const;
  const unverified = { ok: false, outcome: 'UNVERIFIED' } as const;
  const { DB: db, GOOGLE_SPREADSHEET_ID: book, GOOGLE_SERVICE_ACCOUNT_EMAIL: email } = env;
  const profile = captureReleaseBOperatorProfile(env);
  const scope = dailyIncidentScope(env);
  if (!profile || !book || !pilotUuid.test(version) || !exactSelection(input) ||
    !email || !/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email) || !env.GOOGLE_PRIVATE_KEY_BASE64) return held;
  const stable = () => env.DB === db && env.CF_VERSION_METADATA?.id === version &&
    dailyIncidentScope(env) === scope && profile();
  if (!stable()) return held;
  let submitted = false;
  const observe = async () => {
    const receipt = await readReservation(db, book, input);
    return stable() && receipt?.reservedByVersion === version ? { ok: true, outcome: 'RESERVED', receipt } as const : null;
  };
  try {
    const prior = await observe();
    if (prior) return prior;
    const target = await assertContinuousDailyActivated(env);
    if (!target || !stable()) return held;

    const writer = await releaseBWriterDigest(email);
    const { roundId, fingerprint, jobId } = input;
    const grantKey = `round_id=? AND spreadsheet_id=? AND incident_fingerprint=? AND job_id=? AND grant_digest=? AND provider_proof_digest=?
      AND worker_version=? AND writer_digest=? AND notice_sheet_name=? AND daily_sheet_id=? AND daily_sheet_name=?
      AND raw_sheet_id=? AND raw_sheet_name=? AND detail_sheet_id=? AND detail_sheet_name=?`;
    const params = [...selectionArgs(book, input), version, writer, env.SHEET_EXPENSE_DAILY, target.sheetId, target.sheet,
      Number(env.CONTINUOUS_RAW_SHEET_ID), env.CONTINUOUS_RAW_SHEET!, Number(env.CONTINUOUS_DETAIL_SHEET_ID), env.CONTINUOUS_DETAIL_SHEET!];
    const query = `FROM serial_pilot_release_b_live_writer_grants WHERE ${grantKey}
      AND ${releaseMonthlyWriterIdle('serial_pilot_release_b_live_writer_grants.spreadsheet_id')}`;
    const grant = await db.prepare(`SELECT * ${query}`).bind(...params).first<LiveGrant>();
    if (!grant || !stable()) return held;
    const tabs: readonly Tab[] = [[grant.notice_sheet_id, grant.notice_sheet_name], [grant.daily_sheet_id, grant.daily_sheet_name],
      [grant.raw_sheet_id, grant.raw_sheet_name], [grant.detail_sheet_id, grant.detail_sheet_name]];
    const { preimage_digest: preimage, notice_style_digest: style } = grant;
    const approvedProof = await releaseBProviderProofDigest({
      roundId, book, fingerprint, originClaim: grant.origin_claim_token, preimage, revision: grant.source_revision, jobId,
      expenseId: grant.expense_id, sourceVersion: grant.source_version, traceId: grant.trace_id, postingMonth: grant.posting_month,
      worker: version, writer, fenceDigest: grant.external_fence_digest, tabs, style,
    });
    if (approvedProof !== input.proofDigest || !stable()) return held;

    const origin = await readFailedDailyIncidentEvidence(env, fingerprint);
    if (!origin || origin.projection_state !== 'VERIFIED' || origin.job_id !== grant.origin_job_id ||
      origin.claim_token !== grant.origin_claim_token || origin.source_revision !== grant.source_revision || !stable()) return held;
    const guard = verifiedHeldDailyGuard(origin, preimage);
    const job: SheetsSyncJob = { kind: 'SHEETS_SYNC', entityType: 'EXPENSE', entityKey: origin.entity_id,
      entityVersion: origin.source_version, traceId: origin.trace_id };
    const readSource = () => readObservedDailyIncidentSource(env, job, origin.claim_token, origin.source_digest, origin.marker, 'VERIFIED');
    const source = await readSource();
    const authorize = async () => stable() &&
      (await db.prepare(`SELECT 1 AS ok ${query} AND ${guard.sql}`).bind(...params, ...guard.args).first<{ ok: number }>())?.ok === 1 &&
      stable();
    if (!source || source.revision !== origin.source_revision || !await authorize()) return held;
    const budget = new ReviewRequestBudget(48, 'invocation');
    const oauthLease = await createGoogleOAuthLease(env, budget, 60000);
    const policy = { kind: 'continuous-expense' as const, budget, oauthLease, authorizeRead: authorize, authorizeOnceWithOAuthLease: true as const };
    const verifyTabs = async () => {
      const current = await withProviderReadAuthority(env, policy, checked => getSpreadsheetSheetProperties(env, checked));
      return tabs.every(([id, name]) => current.some(tab => tab.title === name && tab.sheetId === id)) && stable();
    };
    const verifyNotice = async () => style === await stableNoticeStyleFingerprint(env, origin.notice_identity, 'พักแก้ไฟล์',
      origin.notice_stamp, budget, true, grant.notice_sheet_id, authorize, oauthLease);
    if (!await verifyTabs() || !await verifyNotice()) return held;
    const proof = await proveDailyProviderPostimage(env, job, origin.claim_token, { ...origin, operation_token: origin.claim_token },
      source, target, policy, stable, readSource, verifyNotice, 'either', () => {}, true);
    const row = proof?.snapshot.formula[origin.target_row - 1];
    if (!row || await stableExpensePreimageDigest(row, origin.before_columns) !== preimage ||
      !await verifyTabs() || !await authorize()) return held;
    oauthLease.tokenFor(env);
    if (!stable()) return held;

    submitted = true;
    // 0073 writes the receipt, swaps the claim, arms the epoch and records
    // admission in one statement. The same D1 transaction checks the exact
    // grant clock/revocation and unchanged full original incident proof.
    await db.batch([
      db.prepare(`INSERT INTO serial_pilot_release_b_reservations
        (round_id,spreadsheet_id,incident_fingerprint,origin_job_id,origin_claim_token,origin_notice_stamp,origin_notice_identity,
         preimage_digest,source_revision,ordinal,job_id,expense_id,source_version,trace_id,posting_month,worker_version,
         daily_sheet_id,raw_sheet_id,detail_sheet_id,notice_sheet_id,writer_digest,owner_grant_digest,provider_proof_digest,
         notice_style_digest,claim_token,epoch_id,audit_id,reserved_at)
        SELECT round_id,spreadsheet_id,incident_fingerprint,origin_job_id,origin_claim_token,?,?,
         preimage_digest,source_revision,0,job_id,expense_id,source_version,trace_id,posting_month,worker_version,
         daily_sheet_id,raw_sheet_id,detail_sheet_id,notice_sheet_id,writer_digest,grant_digest,provider_proof_digest,
         notice_style_digest,?,'normal_scoped348_'||round_id,'issue348:release-b:'||round_id,strftime('%Y-%m-%dT%H:%M:%fZ','now')
        ${query} AND ${guard.sql} AND ${releaseBQueueIntegrity}`).bind(origin.notice_stamp, origin.notice_identity, crypto.randomUUID(), ...params, ...guard.args),
      db.prepare("SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END"),
    ]).catch(() => undefined);
    return await observe() ?? unverified;
  } catch {
    return submitted ? unverified : held;
  }
}
