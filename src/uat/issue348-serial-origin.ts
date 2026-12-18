import { serialUatDigest, serialUatNamespace, type SerialUatExpense } from '../../scripts/issue348-serial-uat-plan.mjs';
import { failedDailyIncidentFingerprint, readFailedDailyIncidentEvidence } from '../admin/exact-daily-proof-evidence';
import { operateExactDailySettlement, verifiedHeldDailyGuard } from '../admin/exact-daily-settlement';
import { pilotUuid } from '../admin/serial-pilot-identity';
import type { Env } from '../types';
import { uatReadAuthorization } from './issue348-serial-cutover-config';
import { confirmedUatExpenseGuard, serialUatExpenseIdentity, serialUatExpenseProof } from './issue348-serial-seed';

export interface UatOriginAuthorityEnv {
  ISSUE348_UAT_ORIGIN_ENABLED?: string;
  ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL?: string;
  ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64?: string;
  CF_VERSION_METADATA?: { id: string };
}

export type OriginAction = 'inspect' | 'probe' | 'settle';

type Context = {
  db: D1Database;
  binding: string;
  workbook: string;
  roundId: string;
  namespace: string;
  expense: SerialUatExpense;
  version: string;
  fingerprint?: string;
  preimageDigest?: string;
  readiness: D1PreparedStatement;
};

interface Cutover {
  legacy_sheet_id: number;
  legacy_sheet_name: string;
  continuous_sheet_id: number;
  continuous_sheet_name: string;
  raw_sheet_id: number;
  raw_sheet_name: string;
  detail_sheet_id: number;
  detail_sheet_name: string;
}

const digest = /^[a-f0-9]{64}$/;

async function originProvider(env: UatOriginAuthorityEnv, { db, binding, workbook, version }: Context) {
  const writer = env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const key = env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64;
  if (!writer || !/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer) || !key) return null;
  const writerDigest = await serialUatDigest([serialUatNamespace, 'origin-writer', writer]);
  const activeSql = `SELECT expires_at,isolation_evidence_sha256 FROM issue348_uat_origin_approvals
    WHERE worker_version=? AND binding_sha256=? AND writer_sha256=? AND revoked_at IS NULL
    AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<expires_at
    AND (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND tbl_name='issue348_uat_origin_approvals'
      AND name IN ('issue348_uat_origin_approval_insert','issue348_uat_origin_approval_revoke','issue348_uat_origin_approval_no_delete'))=3`;
  const approvalArgs = [version, binding, writerDigest];
  const approvals = await db.prepare(activeSql).bind(...approvalArgs).all<{ expires_at: string; isolation_evidence_sha256: string }>();
  const approved = approvals.success && approvals.results?.length === 1 ? approvals.results[0] : null;
  if (!approved || !digest.test(approved.isolation_evidence_sha256)) return null;
  const expires = Date.parse(approved.expires_at);
  const valid = () => Date.now() < expires && env.CF_VERSION_METADATA?.id === version && env.ISSUE348_UAT_ORIGIN_ENABLED === 'true' &&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL === writer && env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64 === key;
  if (!valid()) return null;
  const approvedSql = `WITH active AS (${activeSql}) SELECT 1 AS ok FROM active
    WHERE (SELECT count(*) FROM active)=1 AND isolation_evidence_sha256=? AND expires_at=?`;
  const approvedArgs = [...approvalArgs, approved.isolation_evidence_sha256, approved.expires_at];
  const stillApproved = async () => valid() &&
    (await db.prepare(approvedSql).bind(...approvedArgs).first<{ ok: number }>())?.ok === 1 && valid();
  const approvalGuard = db.prepare(`SELECT CASE WHEN EXISTS(${approvedSql})
    THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...approvedArgs);
  const cutoverSql = `SELECT legacy_sheet_id,legacy_sheet_name,continuous_sheet_id,continuous_sheet_name,
    raw_sheet_id,raw_sheet_name,detail_sheet_id,detail_sheet_name FROM continuous_daily_cutovers WHERE spreadsheet_id=? AND state='ACTIVE'`;
  return { valid, stillApproved, authorizeRead:uatReadAuthorization(stillApproved,valid,expires),
    approvalGuard, writer, key, cutover: db.prepare(cutoverSql).bind(workbook), cutoverSql };
}

export async function controlUatOrigin(action: OriginAction, env: UatOriginAuthorityEnv, context: Context) {
  const { db, workbook, roundId, namespace, expense, version, fingerprint, preimageDigest, readiness } = context;
  const provider = action === 'inspect' ? null : await originProvider(env, context).catch(() => null);
  if (action !== 'inspect' && !provider) return { error: 'ORIGIN_NOT_READY' };
  const unverified = { error: 'ORIGIN_UNVERIFIED' } as const;
  const origin = await serialUatExpenseIdentity(namespace, roundId, expense);
  const sourceGuard = confirmedUatExpenseGuard(db, serialUatExpenseProof(workbook, namespace, expense, origin));
  const job = await db.prepare(`SELECT job_id FROM sync_jobs WHERE entity_type='EXPENSE' AND entity_key=?
    AND entity_version=1 AND trace_id=? AND serial_provenance_version=1`).bind(origin.expenseId, origin.traceId).first<{ job_id: string }>();
  if (!job || !pilotUuid.test(job.job_id) || (await sourceGuard.first<{ ok: number }>())?.ok !== 1) return unverified;
  const evidenceScope = { DB: db, GOOGLE_SPREADSHEET_ID: workbook };
  const evidence = await readFailedDailyIncidentEvidence(evidenceScope, fingerprint);
  if (!evidence || evidence.job_id !== job.job_id || evidence.entity_id !== origin.expenseId) return unverified;
  const observedFingerprint = await failedDailyIncidentFingerprint(evidence);
  const receipt = (state: 'VERIFIED' | 'IN_FLIGHT' | 'MATCHED', value: string | null) => ({ receipt: { state, roundId, workerVersion: version,
    fingerprint: observedFingerprint, preimageDigest: value } });
  const stored = await db.prepare(`SELECT preimage_digest FROM stable_expense_projection_preimages WHERE spreadsheet_id=?
    AND entity_type='EXPENSE' AND entity_id=? AND projection='DAILY' AND source_version=1`).bind(workbook, origin.expenseId)
    .first<{ preimage_digest: string }>();
  if (evidence.projection_state === 'VERIFIED') {
    if (!stored || !digest.test(stored.preimage_digest) || (preimageDigest !== undefined && stored.preimage_digest !== preimageDigest)) return unverified;
    const held = verifiedHeldDailyGuard(evidence, stored.preimage_digest);
    const exact = await db.prepare(`SELECT 1 AS ok WHERE ${held.sql}`).bind(...held.args).first<{ ok: number }>();
    if (!exact || (provider && (action === 'probe' || !await provider.stillApproved()))) return unverified;
    return receipt('VERIFIED', stored.preimage_digest);
  }
  if (evidence.projection_state !== 'IN_FLIGHT' || stored) return unverified;
  if (action === 'inspect') {
    const again = await readFailedDailyIncidentEvidence(evidenceScope, observedFingerprint);
    if (!again || JSON.stringify(again) !== JSON.stringify(evidence)) return unverified;
    return receipt('IN_FLIGHT', null);
  }
  if (!provider?.valid() || (await readiness.first<{ ok: number }>())?.ok !== 1 || !fingerprint ||
      (action === 'settle' && !preimageDigest)) return { error: 'ORIGIN_NOT_READY' };
  const cutover = await provider.cutover.first<Cutover>();
  if (!cutover || !provider.valid()) return { error: 'ORIGIN_NOT_READY' };

  // The shared operator receives only the explicit test bindings it needs.
  const operatorEnv = {
    DB: db, GOOGLE_SPREADSHEET_ID: workbook, CF_VERSION_METADATA: { id: version }, APP_ENV: 'uat', RUNTIME_MODE: 'shadow',
    GOOGLE_SERVICE_ACCOUNT_EMAIL: provider.writer, GOOGLE_PRIVATE_KEY_BASE64: provider.key,
    SHEET_EXPENSE_DAILY: cutover.legacy_sheet_name, SHEET_EXPENSE_RAW: 'V52_EXPENSE_RAW', SHEET_PURCHASE_DETAILS: 'รายละเอียดการซื้อ',
    CONTINUOUS_DAILY_SHEET: cutover.continuous_sheet_name, CONTINUOUS_DAILY_SHEET_ID: String(cutover.continuous_sheet_id),
    CONTINUOUS_RAW_SHEET: cutover.raw_sheet_name, CONTINUOUS_RAW_SHEET_ID: String(cutover.raw_sheet_id),
    CONTINUOUS_DETAIL_SHEET: cutover.detail_sheet_name, CONTINUOUS_DETAIL_SHEET_ID: String(cutover.detail_sheet_id),
    EXACT_DAILY_SETTLEMENT_ENABLED: 'true', STABLE_PHASE1_ENABLED: 'true', STABLE_CANCELLATION_PREIMAGE_ENABLED: 'true',
    STABLE_SHEETS_PACING_ENABLED: 'true', STABLE_RECOVERY_GATE_ENABLED: 'true', CONTINUOUS_DAILY_ENABLED: 'true',
  } as Env;
  const targetGuard = db.prepare(`SELECT CASE WHEN EXISTS(
    SELECT 1 FROM (${provider.cutoverSql}) WHERE legacy_sheet_id=? AND legacy_sheet_name=? AND continuous_sheet_id=?
    AND continuous_sheet_name=? AND raw_sheet_id=? AND raw_sheet_name=? AND detail_sheet_id=? AND detail_sheet_name=?
    ) THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(workbook,
    cutover.legacy_sheet_id, cutover.legacy_sheet_name, cutover.continuous_sheet_id, cutover.continuous_sheet_name,
    cutover.raw_sheet_id, cutover.raw_sheet_name, cutover.detail_sheet_id, cutover.detail_sheet_name);
  const operation = action === 'probe' ? { action: 'PROBE' as const, fingerprint } : {
    action: 'SETTLE' as const, fingerprint, preimageDigest: preimageDigest!, externalWritersFenced: true as const, ownerSupervising: true as const,
  };
  const outcome = await operateExactDailySettlement(operatorEnv, operation, version, {
    expenseId: origin.expenseId, jobId: job.job_id, noticeSheetId: cutover.legacy_sheet_id, valid: provider.valid,
    authorizeProvider: provider.stillApproved, authorizeProviderRead:provider.authorizeRead,
    settlementGuards: [readiness, provider.approvalGuard, targetGuard, sourceGuard],
  });
  if (!outcome.ok) return { error: action === 'settle' && outcome.outcome === 'UNCERTAIN' ? 'SETTLEMENT_UNVERIFIED' : 'ORIGIN_UNVERIFIED' };
  if (!await provider.stillApproved()) return { error: action === 'settle' ? 'SETTLEMENT_UNVERIFIED' : 'ORIGIN_NOT_READY' };
  if ((outcome.outcome !== 'MATCHED' && outcome.outcome !== 'SETTLED') || !digest.test(outcome.preimageDigest) ||
      outcome.fingerprint !== observedFingerprint) return unverified;
  return receipt(outcome.outcome === 'SETTLED' ? 'VERIFIED' : 'MATCHED', outcome.preimageDigest);
}
