import type { Env } from '../types';
import type { ParkedPilotEnv } from '../sheets/parked-notice-adoption';
import { releaseBWriterDigest } from '../sheets/release-b-queue';
import { isPilotJobId, pilotUuid } from './serial-pilot-identity';

type ParkSelection = {
  roundId: string;
  fingerprint: string;
  bJobId: string;
  cJobId: string;
  grantDigest: string;
  proofDigest: string;
  externalFenceDigest: string;
  pauseStyleDigest: string;
};
type Receipt = {
  roundId: string;
  predecessorJobId: string;
  successorJobId: string;
  reservedByVersion: string;
  reservedAt: string;
};

const reconcile = { outcome: 'RECONCILE' } as const;
const sha256 = /^[a-f0-9]{64}$/;

function selectionKey(book: string, selection: ParkSelection) {
  const { roundId, fingerprint, bJobId, cJobId, grantDigest, proofDigest, externalFenceDigest, pauseStyleDigest } = selection;
  if (!pilotUuid.test(roundId) || !isPilotJobId(bJobId, false) || !isPilotJobId(cJobId, false) || bJobId === cJobId ||
    ![fingerprint, grantDigest, proofDigest, externalFenceDigest, pauseStyleDigest].every(value => sha256.test(value))) return null;
  return [roundId, book, fingerprint, bJobId, cJobId, grantDigest, proofDigest, externalFenceDigest, pauseStyleDigest];
}

async function readReceipt(db: D1Database, key: string[], current = true) {
  const result = await db.prepare(`SELECT p.round_id AS roundId,b.job_id AS predecessorJobId,p.c_job_id AS successorJobId,
    g.worker_version AS reservedByVersion,p.parked_at AS reservedAt
    FROM serial_pilot_release_c_park_reservations p
    JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id AND b.claim_token=p.b_claim_token
    JOIN serial_pilot_release_c_park_grants g ON g.grant_digest=p.grant_digest AND g.round_id=p.round_id
      AND g.c_job_id=p.c_job_id AND g.c_expense_id=p.c_expense_id AND g.worker_version=b.worker_version
      AND g.writer_digest=b.writer_digest
    JOIN serial_pilot_release_b_unadopted u ON u.round_id=b.round_id
    JOIN sync_jobs j ON j.job_id=b.job_id AND j.entity_type='EXPENSE' AND j.entity_key=b.expense_id
      AND j.entity_version=b.source_version AND j.trace_id=b.trace_id AND j.status='REVIEW'
      AND j.last_error='ISSUE348_RELEASE_B_PARKED_UNADOPTED' AND j.updated_at=p.parked_at
    JOIN stable_recovery_epochs previous ON previous.epoch_id=b.epoch_id AND previous.spreadsheet_id=b.spreadsheet_id
      AND previous.state='CLOSED' AND previous.target_type='EXPENSE' AND previous.target_key=b.expense_id
      AND previous.target_version=b.source_version AND previous.updated_at=p.parked_at
    JOIN stable_recovery_epochs next ON next.epoch_id=p.c_epoch_id AND next.spreadsheet_id=b.spreadsheet_id
      AND next.target_type='EXPENSE' AND next.target_key=p.c_expense_id AND next.target_version=1 AND next.created_at=p.parked_at
    JOIN continuous_normal_recovery_admissions a ON a.epoch_id=next.epoch_id AND a.spreadsheet_id=next.spreadsheet_id
      AND a.expense_id=next.target_key AND a.source_version=next.target_version AND a.created_at=p.parked_at
    JOIN serial_pilot_round_items member ON member.round_id=p.round_id AND member.ordinal=1 AND member.job_id=p.c_job_id
    WHERE p.round_id=? AND b.spreadsheet_id=? AND b.incident_fingerprint=? AND b.job_id=? AND p.c_job_id=?
      AND p.grant_digest=? AND g.proof_digest=? AND g.external_fence_digest=? AND p.pause_style_digest=?
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_preparations WHERE round_id=b.round_id)
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_dispatches WHERE round_id=b.round_id)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_integrity)
      ${current ? `AND next.state='ARMED'
        AND EXISTS(SELECT 1 FROM sync_jobs successor WHERE successor.job_id=p.c_job_id AND successor.entity_type='EXPENSE'
          AND successor.entity_key=p.c_expense_id AND successor.entity_version=1 AND successor.trace_id=g.c_trace_id
          AND successor.status='PENDING' AND successor.attempt_count=0 AND successor.lease_token IS NULL
          AND successor.lease_until IS NULL AND successor.last_error IS NULL)
        AND EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=next.spreadsheet_id AND c.operation_token=p.c_claim_token
          AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.notice_identity IS NULL AND c.notice_stamp IS NULL
          AND c.review_reason IS NULL)` : ''}`).bind(...key).first<Receipt>();
  return result ? { outcome: 'PARKED_UNADOPTED', ...result } as const : reconcile;
}

async function observeReceipt(env: Env, db: D1Database, book: string, key: string[], current = true) {
  if (env.DB !== db || env.GOOGLE_SPREADSHEET_ID !== book) return reconcile;
  try {
    const receipt = await readReceipt(db, key, current);
    return env.DB === db && env.GOOGLE_SPREADSHEET_ID === book ? receipt : reconcile;
  } catch {
    return reconcile;
  }
}

export async function readReleaseCPark(env: Env, selection: ParkSelection) {
  const { DB: db, GOOGLE_SPREADSHEET_ID: book } = env;
  const key = book && selectionKey(book, selection);
  return book && key ? observeReceipt(env, db, book, key) : reconcile;
}

/** Historical B park and its original ordinal-one edge. Carries no current C authority. */
export async function readOriginalReleaseCPark(env: Env, selection: ParkSelection) {
  const { DB: db, GOOGLE_SPREADSHEET_ID: book } = env;
  const key = book && selectionKey(book, selection);
  return book && key ? observeReceipt(env, db, book, key, false) : reconcile;
}

/** Internal, unconnected D1 stage. The caller must have positively observed the exact
 * unchanged pause and fenced external writers. The digests must match the owner's grant.
 */
export async function recordReleaseCPark(env: ParkedPilotEnv, selection: ParkSelection) {
  const { DB: db, GOOGLE_SPREADSHEET_ID: book, GOOGLE_SERVICE_ACCOUNT_EMAIL: email } = env;
  const version = env.CF_VERSION_METADATA?.id;
  const sheets = () => [env.SHEET_EXPENSE_DAILY, env.CONTINUOUS_DAILY_SHEET_ID, env.CONTINUOUS_DAILY_SHEET,
    env.CONTINUOUS_RAW_SHEET_ID, env.CONTINUOUS_RAW_SHEET, env.CONTINUOUS_DETAIL_SHEET_ID, env.CONTINUOUS_DETAIL_SHEET] as const;
  const sheetBinding = sheets();
  const [notice, dailyId, daily, rawId, raw, detailId, detail] = sheetBinding;
  const key = book && selectionKey(book, selection);
  if (!book || !key) return reconcile;
  const off = (flag?: string) => flag === undefined || flag === 'false';
  const stable = () => env.DB === db && env.GOOGLE_SPREADSHEET_ID === book && env.CF_VERSION_METADATA?.id === version &&
    env.GOOGLE_SERVICE_ACCOUNT_EMAIL === email && sheets().every((value, index) => value === sheetBinding[index]) &&
    env.ISSUE348_ROUND_B_RESERVATION_ENABLED === 'true' &&
    env.STABLE_SHEETS_PACING_ENABLED === 'true' && env.STABLE_RECOVERY_GATE_ENABLED === 'true' &&
    env.SHEETS_SYNC_ENABLED === 'true' && [
      env.CONTINUOUS_NORMAL_QUEUE_PILOT_ENABLED, env.CONTINUOUS_NORMAL_EXPENSE_RECOVERY_ENABLED,
      env.CONTINUOUS_PUBLICATION_ENABLED, env.CONTINUOUS_NORMAL_NOTICE_HANDOFF_ENABLED, env.CONTINUOUS_CANARY_OPERATOR_ENABLED,
      env.CANARY_UNWRITTEN_RECOVERY_ENABLED, env.MONTHLY_REPORT_OPERATOR_ENABLED, env.EXACT_DAILY_SETTLEMENT_ENABLED,
    ].every(off);

  try {
    const prior = await readReceipt(db, key);
    if (prior.outcome === 'PARKED_UNADOPTED') {
      return env.DB === db && env.GOOGLE_SPREADSHEET_ID === book ? prior : reconcile;
    }
    // The exact edge remains reserved even after its untouched-C observation ends.
    if ((await readReceipt(db, key, false)).outcome === 'PARKED_UNADOPTED') return reconcile;
    if (!version || !pilotUuid.test(version) || !email || !/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email) ||
      !notice || !daily || !raw || !detail || ![dailyId, rawId, detailId].every(
        id => id && /^(0|[1-9]\d*)$/.test(id) && Number(id) <= 2147483647) ||
      !stable()) return reconcile;
    const writer = await releaseBWriterDigest(email);
    if (!stable()) return reconcile;
    await db.prepare(`INSERT INTO serial_pilot_release_c_park_reservations
      (round_id,grant_digest,b_claim_token,c_job_id,c_expense_id,c_claim_token,c_epoch_id,pause_style_digest,parked_at)
      SELECT round_id,grant_digest,b_claim_token,c_job_id,c_expense_id,?,'normal_scoped348_c_'||round_id,
        notice_style_digest,strftime('%Y-%m-%dT%H:%M:%fZ','now')
      FROM serial_pilot_release_c_park_eligible
      WHERE round_id=? AND spreadsheet_id=? AND incident_fingerprint=? AND b_job_id=? AND c_job_id=? AND grant_digest=?
        AND proof_digest=? AND external_fence_digest=? AND notice_style_digest=? AND worker_version=? AND writer_digest=?
        AND notice_sheet_name=? AND daily_sheet_id=? AND daily_sheet_name=? AND raw_sheet_id=? AND raw_sheet_name=?
        AND detail_sheet_id=? AND detail_sheet_name=?`)
      .bind(crypto.randomUUID(), ...key, version, writer, notice, Number(dailyId), daily, Number(rawId), raw,
        Number(detailId), detail).run();
  } catch {
    // A concurrent commit or a lost response can be resolved only by the original receipt.
  }
  return observeReceipt(env, db, book, key);
}
