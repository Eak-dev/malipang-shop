import { releaseCRecurringDetailLedgerAuthorityDigest } from '../sheets/release-c-detail-recurring-ledger';
import { releaseCRecurringDetailReadyReaderDigest } from '../sheets/release-c-detail-recurring-ready';
import { releaseCRecurringDetailContinuationReaderDigest } from '../sheets/release-c-detail-recurring-continuation';
import { releaseCFinalAdmissionReaderDigest } from '../sheets/release-c-final-admission';
import { releaseCFinalNoticeReaderDigest } from '../sheets/release-c-final-notice';
import { releaseBDailyReaderDigest } from '../sheets/release-b-daily-proof';
import { releaseBDailyReadyReaderDigest } from '../sheets/release-b-daily-ready';
import { releaseBRawReaderDigest } from '../sheets/release-b-raw-admission';
import { releaseBRawLedgerWriterDigest } from '../sheets/release-b-raw-ledger';
import { releaseBRawPauseReaderDigest } from '../sheets/release-b-raw-pause';
import { releaseBRawProofReaderDigest } from '../sheets/release-b-raw-proof';
import { releaseBRawReadyReaderDigest } from '../sheets/release-b-raw-ready';
import { releaseBDetailAdmissionReaderDigest } from '../sheets/release-b-detail-admission';
import { releaseBDetailPauseReaderDigest } from '../sheets/release-b-detail-pause';
import { releaseBDetailLedgerWriterDigest } from '../sheets/release-b-detail-ledger';
import { releaseBDetailProofReaderDigest } from '../sheets/release-b-detail-proof';
import { releaseBDetailReadyReaderDigest } from '../sheets/release-b-detail-ready';
import { releaseBFinalAdmissionReaderDigest } from '../sheets/release-b-final-admission';
import { releaseCParkBridgeReaderDigest } from '../sheets/release-c-park-bridge';
import { releaseCDailyReadyReaderDigest } from '../sheets/release-c-daily-ready';
import { releaseCRawPauseReaderDigest } from '../sheets/release-c-raw-pause';
import { releaseCRawLedgerWriterDigest } from '../sheets/release-c-raw-ledger';
import { releaseCRecurringDetailPauseReaderDigest } from '../sheets/release-c-detail-recurring-pause';
import { releaseCDetailContinuationReaderDigest } from '../sheets/release-c-detail-continuation';
import { releaseCDetailLedgerWriterDigest } from '../sheets/release-c-detail-ledger';
import { releaseCDetailProofReaderDigest } from '../sheets/release-c-detail-proof';
import { releaseCDetailReadyReaderDigest } from '../sheets/release-c-detail-ready';
import { releaseCDetailPauseReaderDigest } from '../sheets/release-c-detail-pause';
import { releaseCDetailAdmissionReaderDigest } from '../sheets/release-c-detail-admission';
import { releaseCRawProofReaderDigest } from '../sheets/release-c-raw-proof';
import { releaseCRawReadyReaderDigest } from '../sheets/release-c-raw-ready';
import { releaseCRawAdmissionReaderDigest } from '../sheets/release-c-raw-admission';
import { releaseCDailyProofReaderDigest } from '../sheets/release-c-daily-proof';
import { releaseBWriterDigest } from '../sheets/release-b-queue';
import { releaseCAfterBReaderDigest } from './serial-round-c-after-b';
import { releaseCPauseReaderDigest } from '../sheets/release-c-pause';
import { releaseBFinalCloseReaderDigest } from '../sheets/release-b-final-close';
import { releaseBFinalProofReaderDigest } from '../sheets/release-b-final-proof';
import { releaseBFinalPauseReaderDigest } from '../sheets/release-b-final-pause';
import { releaseBDetailContinuationReaderDigest } from '../sheets/release-b-detail-continuation';
import type {Env, SheetsSyncJob} from '../types';
import {assertContinuousDailyActivated} from '../sheets/continuous-daily-route';
import {proveDailyProviderPostimage} from '../sheets/exact-daily-provider-proof';
import {createGoogleOAuthLease} from '../sheets/google-auth';
import {InvocationBindingBudget} from '../sheets/invocation-binding-budget';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeStyleFingerprint} from '../sheets/stable-edit-notice';
import {stableExpensePreimageDigest} from '../sheets/stable-expense-preimage';
import {readObservedDailyIncidentSource} from '../sheets/stable-expense-source';
import {
  dailyFailedPayloadDigest, failedDailyIncidentFingerprint, readFailedDailyIncidentEvidence,
} from './exact-daily-proof-evidence';
import {dailyIncidentScope, exactPendingDaily} from './exact-daily-settlement';

/** #348 pre-OPEN settlement of one existing natural-A DAILY under the Production
 * profile. Provider access is read only. The only write is one D1 batch: journal
 * VERIFIED, immutable preimage and immutable receipt. The claim, sync job and
 * failed job stay held. Nothing is seeded, dispatched, released or transferred. */
const sha = /^[a-f0-9]{64}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Operation =
  | {action: 'READ_SCOPED_ORIGIN'; grantId: string; fingerprint: string}
  | {action: 'SETTLE_SCOPED_ORIGIN'; grantId: string; fingerprint: string; jobId: string;
      preimageDigest: string; externalFenceDigest: string};

function parse(body: Record<string, unknown>): Operation | null {
  const {grantId, fingerprint, jobId, preimageDigest, externalFenceDigest} = body;
  const size = Object.keys(body).length;
  if (typeof grantId !== 'string' || !uuid.test(grantId) || typeof fingerprint !== 'string' || !sha.test(fingerprint)) return null;
  if (body.action === 'READ_SCOPED_ORIGIN') return size === 3 ? {action: body.action, grantId, fingerprint} : null;
  if (body.action !== 'SETTLE_SCOPED_ORIGIN' || size !== 8 || typeof jobId !== 'string' || !jobId || jobId.length > 128 ||
      typeof preimageDigest !== 'string' || !sha.test(preimageDigest) ||
      typeof externalFenceDigest !== 'string' || !sha.test(externalFenceDigest) ||
      body.externalWritersFenced !== true || body.ownerSupervising !== true) return null;
  return {action: body.action, grantId, fingerprint, jobId, preimageDigest, externalFenceDigest};
}

interface Grant {
  worker_version: string; writer_sha256: string; external_fence_sha256: string; notice_sheet_id: number;
  daily_sheet_id: number; daily_sheet_name: string; fingerprint: string; job_id: string; expense_id: string;
  source_revision: number; source_digest: string; preimage_digest: string; expires_at: string;
}

interface Receipt {
  grantId: string; fingerprint: string; jobId: string; expenseId: string; sourceRevision: number; sourceDigest: string;
  preimageDigest: string; externalFenceDigest: string; workerVersion: string; createdAt: string;
}

const readReceipt = (db: D1Database, book: string, grantId: string) => db.prepare(`SELECT grant_id AS grantId,fingerprint,
  job_id AS jobId,expense_id AS expenseId,source_revision AS sourceRevision,source_digest AS sourceDigest,
  preimage_digest AS preimageDigest,external_fence_sha256 AS externalFenceDigest,worker_version AS workerVersion,
  created_at AS createdAt FROM issue348_round_origin_receipts WHERE grant_id=? AND spreadsheet_id=?`)
  .bind(grantId, book).first<Receipt>();

const activeGrant = `SELECT * FROM issue348_round_origin_grants WHERE grant_id=? AND spreadsheet_id=? AND revoked_at IS NULL
  AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN
    ('issue348_round_origin_grant_insert','issue348_round_origin_grant_revoke','issue348_round_origin_grant_no_delete',
     'issue348_round_origin_receipt_insert','issue348_round_origin_receipt_apply','issue348_round_origin_receipt_no_update',
     'issue348_round_origin_receipt_no_delete'))=7`;

const historical = `SELECT 1 FROM admin_audit WHERE action='ISSUE296_HISTORICAL_DAILY_SETTLED' AND entity_key=?`;

const off = (value: string | undefined) => value === undefined || value === 'false';

function productionProfile(env: Env & {CONTINUOUS_CANARY_OPERATOR_ENABLED?: string; CONTINUOUS_NORMAL_EXPENSE_RECOVERY_ENABLED?: string}) {
  return env.APP_ENV === 'production' && env.RUNTIME_MODE === 'production' &&
    env.STABLE_PHASE1_ENABLED === 'true' && env.STABLE_CANCELLATION_PREIMAGE_ENABLED === 'true' &&
    env.STABLE_SHEETS_PACING_ENABLED === 'true' && env.CONTINUOUS_DAILY_ENABLED === 'true' &&
    env.STABLE_RECOVERY_GATE_ENABLED === 'false' && env.MONTHLY_REPORT_OPERATOR_ENABLED === 'true' &&
    [env.CONTINUOUS_NORMAL_EXPENSE_RECOVERY_ENABLED, env.CONTINUOUS_PUBLICATION_ENABLED,
      env.CONTINUOUS_NORMAL_NOTICE_HANDOFF_ENABLED, env.CONTINUOUS_CANARY_OPERATOR_ENABLED,
      env.CANARY_UNWRITTEN_RECOVERY_ENABLED].every(off);
}

export async function handleReleaseRoundOrigin(env: Env, body: Record<string, unknown>, served: string | null) {
  const reply = (status: number, outcome: string, extra: object = {}) =>
    Response.json({ok: status === 200, outcome, ...extra, servedVersion: served},
      {status, headers: {'cache-control': 'no-store'}});
  if (env.ISSUE348_ROUND_ORIGIN_ENABLED !== 'true') return reply(409, 'DISABLED');
  if (body.action === 'READ_SCOPED_ORIGIN_SCOPE') {
    if (Object.keys(body).length !== 1) return reply(400, 'INVALID');
    if (!served || env.CF_VERSION_METADATA?.id !== served || !productionProfile(env) ||
        !env.GOOGLE_SPREADSHEET_ID || !env.GOOGLE_SERVICE_ACCOUNT_EMAIL) return reply(409, 'HELD');
    const [workbookSha256, writerSha256, bDailyReaderSha256, bDailyReadyReaderSha256, bRawReaderSha256,
      bRawPauseReaderSha256,bRawLedgerWriterSha256,bRawProofReaderSha256,bRawReadyReaderSha256,
      bDetailAdmissionReaderSha256,bDetailPauseReaderSha256,bDetailLedgerWriterSha256,bDetailProofReaderSha256,
      bDetailReadyReaderSha256,bDetailContinuationReaderSha256,bFinalAdmissionReaderSha256,
      bFinalPauseDispatchReaderSha256,bFinalPauseObserveReaderSha256,bFinalProofReaderSha256,
      bFinalCloseDispatchReaderSha256,bFinalCloseObserveReaderSha256,cAfterBReaderSha256,
      cInitialPauseDispatchReaderSha256,cInitialPauseObserveReaderSha256,cDailyWriterSha256,cDailyProofReaderSha256,
      cDailyReadyDispatchReaderSha256,cDailyReadyObserveReaderSha256,cRawReaderSha256,
      cRawPauseDispatchReaderSha256,cRawPauseObserveReaderSha256,cRawLedgerWriterSha256,
      cDetailRecurringLedgerWriterSha256,cDetailRecurringProofReaderSha256,
      cDetailRecurringReadyDispatchReaderSha256,cDetailRecurringReadyObserveReaderSha256,cDetailRecurringContinuationReaderSha256,
      cFinalAdmissionReaderSha256,
      cFinalNoticePAUSEDispatchReaderSha256,cFinalNoticePAUSEObserveReaderSha256,
      cFinalNoticeREADYDispatchReaderSha256,cFinalNoticeREADYObserveReaderSha256,
      cDetailRecurringPauseDispatchReaderSha256,cDetailRecurringPauseObserveReaderSha256,
      cDetailContinuationReaderSha256,cDetailLedgerWriterSha256,cDetailProofReaderSha256,cDetailReadyDispatchReaderSha256,cDetailReadyObserveReaderSha256,cDetailPauseDispatchReaderSha256,cDetailPauseObserveReaderSha256,cDetailAdmissionReaderSha256,
      cRawProofReaderSha256,cRawReadyDispatchReaderSha256,cRawReadyObserveReaderSha256,cParkBridgeReaderSha256] = await Promise.all([
      dailyFailedPayloadDigest(env.GOOGLE_SPREADSHEET_ID),
      dailyFailedPayloadDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
      releaseBDailyReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
      releaseBDailyReadyReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
      releaseBRawReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
      releaseBRawPauseReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
      releaseBRawLedgerWriterDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
      releaseBRawProofReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
      releaseBRawReadyReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
      releaseBDetailAdmissionReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
      releaseBDetailPauseReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
      releaseBDetailLedgerWriterDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
      releaseBDetailProofReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
      releaseBDetailReadyReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
      releaseBDetailContinuationReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
      releaseBFinalAdmissionReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
      releaseBFinalPauseReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL,'DISPATCH'),
      releaseBFinalPauseReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL,'OBSERVE'),
      releaseBFinalProofReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
      releaseBFinalCloseReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL,'DISPATCH'),
      releaseBFinalCloseReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL,'OBSERVE'),
      releaseCAfterBReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
      releaseCPauseReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL,'DISPATCH'),
      releaseCPauseReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL,'OBSERVE'),
      releaseBWriterDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
      releaseCDailyProofReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
      releaseCDailyReadyReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL,'DISPATCH'),
      releaseCDailyReadyReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL,'OBSERVE'),
      releaseCRawAdmissionReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
      releaseCRawPauseReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL,'DISPATCH'),
      releaseCRawPauseReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL,'OBSERVE'),
      releaseCRawLedgerWriterDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
      releaseCRecurringDetailLedgerAuthorityDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL,'DISPATCH'),
      releaseCRecurringDetailLedgerAuthorityDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL,'OBSERVE'),
      releaseCRecurringDetailReadyReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL,'DISPATCH'),
      releaseCRecurringDetailReadyReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL,'OBSERVE'),
      releaseCRecurringDetailContinuationReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
      releaseCFinalAdmissionReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
      releaseCFinalNoticeReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL,'PAUSE','DISPATCH'),
      releaseCFinalNoticeReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL,'PAUSE','OBSERVE'),
      releaseCFinalNoticeReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL,'READY','DISPATCH'),
      releaseCFinalNoticeReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL,'READY','OBSERVE'),
      releaseCRecurringDetailPauseReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL,'DISPATCH'),
      releaseCRecurringDetailPauseReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL,'OBSERVE'),
      releaseCDetailContinuationReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
      releaseCDetailLedgerWriterDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
      releaseCDetailProofReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
      releaseCDetailReadyReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL,'DISPATCH'),
      releaseCDetailReadyReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL,'OBSERVE'),
      releaseCDetailPauseReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL,'DISPATCH'),
      releaseCDetailPauseReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL,'OBSERVE'),
      releaseCDetailAdmissionReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
      releaseCRawProofReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
      releaseCRawReadyReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL,'DISPATCH'),
      releaseCRawReadyReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL,'OBSERVE'),
      releaseCParkBridgeReaderDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
    ]);
    return reply(200, 'SCOPE_VERIFIED', {workbookSha256, writerSha256, bDailyReaderSha256, bDailyReadyReaderSha256,
      bRawReaderSha256,bRawPauseReaderSha256,bRawLedgerWriterSha256,bRawProofReaderSha256,bRawReadyReaderSha256,
      bDetailAdmissionReaderSha256,bDetailPauseReaderSha256,bDetailLedgerWriterSha256,bDetailProofReaderSha256,
      bDetailReadyReaderSha256,bDetailContinuationReaderSha256,bFinalAdmissionReaderSha256,
      bFinalPauseDispatchReaderSha256,bFinalPauseObserveReaderSha256,bFinalProofReaderSha256,
      bFinalCloseDispatchReaderSha256,bFinalCloseObserveReaderSha256,cAfterBReaderSha256,
      cInitialPauseDispatchReaderSha256,cInitialPauseObserveReaderSha256,cDailyWriterSha256,cDailyProofReaderSha256,cAfterBAdoptionWriterSha256:cDailyWriterSha256,
      cDailyReadyDispatchReaderSha256,cDailyReadyObserveReaderSha256,cRawReaderSha256,
      cRawPauseDispatchReaderSha256,cRawPauseObserveReaderSha256,cRawLedgerWriterSha256,
      cDetailRecurringLedgerWriterSha256,cDetailRecurringProofReaderSha256,
      cDetailRecurringReadyDispatchReaderSha256,cDetailRecurringReadyObserveReaderSha256,cDetailRecurringContinuationReaderSha256,
      cFinalAdmissionReaderSha256,
      cFinalNoticePAUSEDispatchReaderSha256,cFinalNoticePAUSEObserveReaderSha256,
      cFinalNoticeREADYDispatchReaderSha256,cFinalNoticeREADYObserveReaderSha256,
      cDetailRecurringPauseDispatchReaderSha256,cDetailRecurringPauseObserveReaderSha256,
      cDetailContinuationReaderSha256,cDetailLedgerWriterSha256,cDetailProofReaderSha256,cDetailReadyDispatchReaderSha256,cDetailReadyObserveReaderSha256,cDetailPauseDispatchReaderSha256,cDetailPauseObserveReaderSha256,cDetailAdmissionReaderSha256,
      cRawProofReaderSha256,cRawReadyDispatchReaderSha256,cRawReadyObserveReaderSha256,
      cParkAdoptionWriterSha256:cDailyWriterSha256,cParkBridgeReaderSha256});
  }
  const operation = parse(body);
  if (!operation) return reply(400, 'INVALID');
  const originalDb = env.DB, book = env.GOOGLE_SPREADSHEET_ID;
  const bindings = new InvocationBindingBudget({d1: 50, queue: 1});
  const db = bindings.wrapD1(originalDb);
  const invoked = {...env, DB: db};
  let stage = 'CONFIG', dispatched = false;
  const held = () => dispatched ? reply(409, 'UNCERTAIN', {stage}) : reply(409, 'HELD', {stage});
  if (!served || !book) return held();
  try {
    // The receipt is immutable history: it answers READ and repeated SETTLE
    // without a provider call, including after the grant expires or is revoked.
    stage = 'RECEIPT';
    const prior = await readReceipt(db, book, operation.grantId);
    if (operation.action === 'READ_SCOPED_ORIGIN') {
      if (!prior) return reply(409, 'NOT_FOUND');
      return prior.fingerprint === operation.fingerprint ? reply(200, 'SETTLED', {receipt: prior}) : held();
    }
    if (prior) {
      return prior.fingerprint === operation.fingerprint && prior.jobId === operation.jobId &&
        prior.preimageDigest === operation.preimageDigest && prior.externalFenceDigest === operation.externalFenceDigest
        ? reply(200, 'SETTLED', {receipt: prior}) : held();
    }

    stage = 'CONFIG';
    const scope = () => JSON.stringify([dailyIncidentScope(env), env.ISSUE348_ROUND_ORIGIN_ENABLED]);
    const initial = scope();
    const profile = () => env.DB === originalDb && productionProfile(env) && scope() === initial;
    if (!profile() || env.CF_VERSION_METADATA?.id !== served || !env.GOOGLE_SERVICE_ACCOUNT_EMAIL) return held();

    stage = 'GRANT';
    const grantArgs = [operation.grantId, book];
    const grant = await db.prepare(activeGrant).bind(...grantArgs).first<Grant>();
    const writer = await dailyFailedPayloadDigest(env.GOOGLE_SERVICE_ACCOUNT_EMAIL);
    if (!grant || grant.worker_version !== served || grant.writer_sha256 !== writer ||
        grant.external_fence_sha256 !== operation.externalFenceDigest || grant.fingerprint !== operation.fingerprint ||
        grant.job_id !== operation.jobId || grant.preimage_digest !== operation.preimageDigest) return held();
    const expires = Date.parse(grant.expires_at);
    const stable = () => profile() && Date.now() < expires;
    const grantSql = `SELECT 1 AS ok FROM (${activeGrant}) WHERE expires_at=?`;
    const stillGranted = async () => stable() &&
      (await db.prepare(grantSql).bind(...grantArgs, grant.expires_at).first<{ok: number}>())?.ok === 1 && stable();

    stage = 'INCIDENT';
    const evidence = await readFailedDailyIncidentEvidence(invoked, operation.fingerprint);
    if (!evidence || evidence.projection_state !== 'IN_FLIGHT' || evidence.source_version !== 1 ||
        evidence.job_id !== grant.job_id || evidence.entity_id !== grant.expense_id ||
        evidence.source_revision !== grant.source_revision || evidence.source_digest !== grant.source_digest ||
        evidence.sheet_id !== grant.daily_sheet_id || evidence.sheet_name !== grant.daily_sheet_name ||
        await db.prepare(historical).bind(evidence.entity_id).first() || !stable()) return held();

    stage = 'SOURCE';
    const job: SheetsSyncJob = {kind: 'SHEETS_SYNC', entityType: 'EXPENSE', entityKey: evidence.entity_id,
      entityVersion: evidence.source_version, traceId: evidence.trace_id};
    const readSource = () => readObservedDailyIncidentSource(invoked, job, evidence.claim_token, evidence.source_digest, evidence.marker);
    const source = await readSource(), target = await assertContinuousDailyActivated(invoked);
    const cutoverSql = `SELECT 1 AS ok FROM continuous_daily_cutovers WHERE spreadsheet_id=? AND state='ACTIVE'
      AND legacy_sheet_id=? AND continuous_sheet_id=? AND continuous_sheet_name=?`;
    const cutoverArgs = [book, grant.notice_sheet_id, grant.daily_sheet_id, grant.daily_sheet_name];
    if (!source || source.revision !== grant.source_revision || source.digest !== grant.source_digest ||
        !target || target.sheetId !== grant.daily_sheet_id || target.sheet !== grant.daily_sheet_name ||
        !await db.prepare(cutoverSql).bind(...cutoverArgs).first() || !await stillGranted()) return held();

    const monthlyJournal = `SELECT (SELECT count(*) FROM monthly_report_intents) AS intents,
      (SELECT count(*) FROM monthly_report_receipts) AS receipts
      WHERE NOT EXISTS(SELECT 1 FROM monthly_report_intents WHERE state IN ('IN_FLIGHT','RECEIPT_IN_FLIGHT','REVIEW'))`;
    const monthly = await db.prepare(monthlyJournal).first<{intents: number; receipts: number}>();
    if (!monthly || !stable()) return held();

    stage = 'NOTICE';
    const budget = new ReviewRequestBudget(48, 'invocation');
    const oauthLease = await createGoogleOAuthLease(invoked, budget, 60000);
    if (!await stillGranted()) return held();
    const policy = {kind: 'continuous-expense' as const, budget, authorizeRead: stillGranted, oauthLease,
      authorizeOnceWithOAuthLease: true, exactRanges: true} as const;
    // The notice read checks the live grant before each request using this
    // pinned lease. The D1 transaction checks it again before recording proof.
    const notice = () => stableNoticeStyleFingerprint(invoked, evidence.notice_identity, 'พักแก้ไฟล์',
      evidence.notice_stamp, budget, true, grant.notice_sheet_id, stillGranted, oauthLease);
    const style = await notice();
    if (!style || !stable()) return held();
    const proof = await proveDailyProviderPostimage(invoked, job, evidence.claim_token,
      {...evidence, operation_token: evidence.claim_token}, source, target, policy, stable, readSource,
      async () => await notice() === style, 'either', next => { stage = next; }, false, undefined,
      {legacySheetId: grant.notice_sheet_id, recheckPostimageAfterReports: true});
    if (!proof || !stable()) return held();

    stage = 'PREIMAGE';
    const row = proof.snapshot.formula[evidence.target_row - 1];
    if (!row || await stableExpensePreimageDigest(row, evidence.before_columns) !== grant.preimage_digest || !stable()) return held();

    stage = 'SETTLEMENT';
    const assert = (sql: string, ...args: unknown[]) =>
      db.prepare(`SELECT CASE WHEN ${sql} THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...args);
    // The CAS inside this batch re-evaluates the full incident predicate: claim,
    // job lease, recovery epochs, processing jobs, monthly intents and failed job.
    const pending = exactPendingDaily(evidence);
    const insert = db.prepare(`INSERT INTO issue348_round_origin_receipts(grant_id,spreadsheet_id,fingerprint,job_id,expense_id,
      claim_token,source_revision,source_digest,preimage_digest,external_fence_sha256,worker_version,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`)
      .bind(operation.grantId, book, grant.fingerprint, grant.job_id, grant.expense_id, evidence.claim_token,
        grant.source_revision, grant.source_digest, grant.preimage_digest, grant.external_fence_sha256, served);
    if (!stable()) return held();
    dispatched = true;
    await db.batch([
      assert(`EXISTS(${grantSql})`, ...grantArgs, grant.expires_at),
      assert(`EXISTS(${cutoverSql}) AND NOT EXISTS(${historical})`, ...cutoverArgs, evidence.entity_id),
      assert(`EXISTS(SELECT 1 FROM stable_projection_writes WHERE ${pending.sql})`, ...pending.args),
      assert(`EXISTS(SELECT 1 FROM (${monthlyJournal}) WHERE intents=? AND receipts=?)`, monthly.intents, monthly.receipts),
      insert,
      assert('changes()=1'),
    ]);
    stage = 'READBACK';
    const receipt = await readReceipt(db, book, operation.grantId);
    const after = await readFailedDailyIncidentEvidence(invoked, operation.fingerprint);
    if (!receipt || after?.projection_state !== 'VERIFIED' ||
        JSON.stringify({...after, projection_state: evidence.projection_state}) !== JSON.stringify(evidence) || !profile()) return held();
    return reply(200, 'SETTLED', {receipt});
  } catch {
    // Provider and D1 errors are not echoed. After dispatch the caller must READ.
    return held();
  }
}
