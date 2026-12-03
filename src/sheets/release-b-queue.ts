import {sha256Hex} from '../shared/ids';
import type {Env, SheetsSyncJob} from '../types';

export const RELEASE_B_FAILURE_FENCED = 'RELEASE_B_FAILURE_FENCED';

export function isReleaseBQueueFence(error: unknown): boolean {
  return error instanceof Error &&
    (error.message.includes('RELEASE_B_QUEUE_FENCED') || error.message.includes('release B job mutation fenced'));
}

/** Reservations and their typed first leases share the same exact opt-in.
 * With it off, D1 still fences existing scoped outbox and failure writes. */
export const releaseBQueueChecksEnabled = (env: Env): boolean => env.ISSUE348_ROUND_B_RESERVATION_ENABLED === 'true';
export const releaseBQueueIntegrity = `EXISTS(SELECT 1 FROM serial_pilot_release_b_queue_integrity)
  AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND tbl_name='sync_jobs'
    AND name='serial_pilot_release_b_job_insert' AND instr(sql,'RELEASE_B_QUEUE_FENCED')>0)`;

export function isReleaseBFailureFence(error: unknown): boolean {
  return error instanceof Error && error.message.includes(RELEASE_B_FAILURE_FENCED);
}

const releaseBEpochPrefix = 'normal_scoped348_';
export const isReleaseBEpoch = (epochId: string): boolean => epochId.startsWith(releaseBEpochPrefix);

export const isReleaseBSource = (job: SheetsSyncJob): boolean =>
  job.entityType === 'EXPENSE' && job.entityVersion === 1;

/** A completed typed receipt acknowledges only its own original delivery.
 * A stale or unverifiable delivery stays in the existing retry path. */
export async function readCompletedReleaseBDeliveries(env: Env, keys: ReadonlySet<string>) {
  const {DB:db,GOOGLE_SPREADSHEET_ID:book} = env;
  if (!book || !keys.size) return new Map<string,string>();
  const result = await db.prepare(`WITH requested AS (SELECT value FROM json_each(?))
    SELECT b.expense_id,b.trace_id FROM serial_pilot_release_b_reservations b
    JOIN serial_pilot_release_b_final_closes f ON f.round_id=b.round_id
    JOIN serial_pilot_release_b_final_admissions a ON a.round_id=f.round_id
      AND a.operation_token=f.operation_token AND a.admission_token=f.admission_token AND a.lease_token=f.lease_token
      AND a.stage_index=f.stage_index
    JOIN sync_jobs j ON j.job_id=b.job_id AND j.entity_type='EXPENSE' AND j.entity_key=b.expense_id
      AND j.entity_version=b.source_version AND j.trace_id=b.trace_id AND j.status='COMPLETED'
      AND j.updated_at=f.closed_at AND j.lease_token IS NULL AND j.lease_until IS NULL
      AND j.attempt_count=f.stage_index+2 AND j.last_error IS NULL AND j.next_attempt_at IS NULL
    JOIN stable_recovery_epochs e ON e.epoch_id=b.epoch_id AND e.spreadsheet_id=b.spreadsheet_id
      AND e.target_type='EXPENSE' AND e.target_key=b.expense_id AND e.target_version=b.source_version
      AND e.state='COMPLETE' AND e.updated_at=f.closed_at
    JOIN stable_recovery_operations o ON o.epoch_id=e.epoch_id AND o.operation_token=f.operation_token
      AND o.state='VERIFIED' AND o.admitted_at=a.admitted_at AND o.verified_at=f.closed_at
    WHERE b.spreadsheet_id=? AND b.source_version=1 AND b.expense_id IN (SELECT value FROM requested)
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.operation_token=o.operation_token)
      AND ${releaseBQueueIntegrity}
      AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_integrity)`)
    .bind(JSON.stringify([...keys]), book)
    .all<{expense_id:string;trace_id:string}>();
  if (env.DB!==db || env.GOOGLE_SPREADSHEET_ID!==book || !releaseBQueueChecksEnabled(env) ||
      result.success!==true || !Array.isArray(result.results) ||
      result.results.some(row=>!keys.has(row.expense_id)||!row.trace_id))
    throw Error('RELEASE_B_QUEUE_TARGET_UNVERIFIED');
  return new Map(result.results.map(row=>[row.expense_id,row.trace_id]));
}

/** Only the original trace of a verified C FINAL disposition can ACK. */
export async function readCompletedReleaseCDeliveries(env:Env,keys:ReadonlySet<string>){
  const {DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&releaseBQueueChecksEnabled(env)&&
    env.ISSUE348_ROUND_C_FINAL_NOTICE_ENABLED==='true';
  if(!stable()||!book||!keys.size)return new Map<string,string>();
  const result=await db.prepare(`WITH requested AS (SELECT value FROM json_each(?))
    SELECT d.c_expense_id AS expense_id,d.c_trace_id AS trace_id FROM serial_pilot_release_c_final_closed d
    WHERE d.spreadsheet_id=? AND d.c_expense_id IN (SELECT value FROM requested)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_c_final_close_integrity)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_integrity)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_c_final_admission_integrity)`)
    .bind(JSON.stringify([...keys]),book).all<{expense_id:string;trace_id:string}>();
  const rows=result.results;
  if(!stable()||!result.success||!Array.isArray(rows)||new Set(rows.map(row=>row.expense_id)).size!==rows.length||
    rows.some(row=>!keys.has(row.expense_id)||!row.trace_id))throw Error('RELEASE_C_QUEUE_TARGET_UNVERIFIED');
  return new Map(rows.map(row=>[row.expense_id,row.trace_id]));
}

/** Read the exact scope and its schema proof in one opt-in D1 snapshot.
 * An epoch or receipt excludes work regardless of delivery trace. Missing
 * or inconsistent scoped storage must retry, never look like an empty set. */
export async function readReleaseBTargets(db: D1Database, keys: readonly string[]): Promise<Set<string>> {
  if (!keys.length) return new Set();
  const result = await db.prepare(`WITH requested AS (SELECT value FROM json_each(?))
    SELECT NULL AS entity_key, (${releaseBQueueIntegrity}) AS release_b_scope_ready
    UNION ALL SELECT target_key,0 FROM stable_recovery_epochs
      WHERE target_type='EXPENSE' AND target_version=1 AND epoch_id GLOB ?
        AND target_key IN (SELECT value FROM requested)
    UNION ALL SELECT expense_id,0 FROM serial_pilot_release_b_reservations
      WHERE source_version=1 AND expense_id IN (SELECT value FROM requested)`)
    .bind(JSON.stringify(keys), releaseBEpochPrefix + '*')
    .all<{entity_key: string | null; release_b_scope_ready: number}>();
  if (result.success !== true || !Array.isArray(result.results) ||
    result.results.filter(row => row.entity_key === null && row.release_b_scope_ready === 1).length !== 1 ||
    result.results.some(row => row.entity_key !== null && !keys.includes(row.entity_key))) {
    throw Error('RELEASE_B_QUEUE_TARGET_UNVERIFIED');
  }
  return new Set(result.results.flatMap(row => row.entity_key === null ? [] : [row.entity_key]));
}

export async function releaseBDeliveryRequiresRetry(env: Env, job: SheetsSyncJob): Promise<boolean> {
  if (!releaseBQueueChecksEnabled(env) || !isReleaseBSource(job)) return false;
  try {
    return (await readReleaseBTargets(env.DB, [job.entityKey])).has(job.entityKey);
  } catch {
    return true;
  }
}

export function releaseBWriterDigest(email: string): Promise<string> {
  const encoded = new TextEncoder().encode(JSON.stringify(['MP348_RELEASE_B_WRITER_V1', email]));
  return sha256Hex(encoded.buffer);
}

export const releaseRecoveryModeConfigured = (mode: string | undefined): boolean =>
  mode === 'true' || mode === 'false';

/** The monthly operator records its intent before sending and requires its
 * original held incident immediately before dispatch. Check for its unfinished
 * intents again in the statement that transfers or acquires the workbook claim. */
export const releaseMonthlyWriterIdle = (workbook: string): string => `NOT EXISTS(
  SELECT 1 FROM monthly_report_intents intent
  JOIN monthly_report_runs run ON run.run_id=intent.run_id
  WHERE run.spreadsheet_id=${workbook} AND intent.state IN ('IN_FLIGHT','RECEIPT_IN_FLIGHT','REVIEW'))`;

function leaseBinding(env: Env) {
  return [env.DB, env.GOOGLE_SPREADSHEET_ID, env.CF_VERSION_METADATA?.id, env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
    env.SHEET_EXPENSE_DAILY, env.CONTINUOUS_DAILY_SHEET_ID, env.CONTINUOUS_DAILY_SHEET, env.CONTINUOUS_RAW_SHEET_ID,
    env.CONTINUOUS_RAW_SHEET, env.CONTINUOUS_DETAIL_SHEET_ID, env.CONTINUOUS_DETAIL_SHEET,
    env.STABLE_RECOVERY_GATE_ENABLED, env.SHEETS_SYNC_ENABLED, env.STABLE_PHASE1_ENABLED,
    env.STABLE_SHEETS_PACING_ENABLED, env.CONTINUOUS_DAILY_ENABLED, env.ISSUE348_ROUND_B_RESERVATION_ENABLED] as const;
}

export const releaseBLeaseAuthority = `FROM serial_pilot_release_b_reservations b
  JOIN serial_pilot_release_b_writer_grants g ON g.grant_digest=b.owner_grant_digest
    AND g.round_id=b.round_id AND g.spreadsheet_id=b.spreadsheet_id AND g.job_id=b.job_id
    AND g.worker_version=b.worker_version AND g.writer_digest=b.writer_digest AND g.provider_proof_digest=b.provider_proof_digest
  JOIN serial_pilot_rounds r ON r.round_id=b.round_id AND r.state='OPEN'
  JOIN stable_source_revision rev ON rev.singleton=1 AND rev.revision=b.source_revision
  JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=b.claim_token
    AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
  JOIN stable_recovery_epochs e ON e.epoch_id=b.epoch_id AND e.state='ARMED' AND e.spreadsheet_id=b.spreadsheet_id
    AND e.target_type='EXPENSE' AND e.target_key=b.expense_id AND e.target_version=b.source_version
  JOIN continuous_normal_recovery_admissions a ON a.epoch_id=e.epoch_id AND a.spreadsheet_id=e.spreadsheet_id
    AND a.expense_id=e.target_key AND a.source_version=e.target_version
  JOIN expense_events source ON source.expense_id=b.expense_id AND source.version=b.source_version AND source.status='CONFIRMED'
    AND substr(source.transaction_date,1,7)=b.posting_month AND b.posting_month=strftime('%Y-%m','now','+7 hours')
  JOIN continuous_daily_post_cutover_expenses p ON p.spreadsheet_id=b.spreadsheet_id AND p.expense_id=b.expense_id
  JOIN continuous_daily_cutovers cutover ON cutover.spreadsheet_id=b.spreadsheet_id AND cutover.state='ACTIVE'
    AND cutover.legacy_sheet_id=b.notice_sheet_id AND cutover.legacy_sheet_name=g.notice_sheet_name
    AND cutover.continuous_sheet_id=b.daily_sheet_id AND cutover.continuous_sheet_name=g.daily_sheet_name
    AND cutover.raw_sheet_id=b.raw_sheet_id AND cutover.raw_sheet_name=g.raw_sheet_name
    AND cutover.detail_sheet_id=b.detail_sheet_id AND cutover.detail_sheet_name=g.detail_sheet_name
  JOIN sync_jobs j ON j.job_id=b.job_id AND j.entity_type='EXPENSE' AND j.entity_key=b.expense_id
    AND j.entity_version=b.source_version AND j.trace_id=b.trace_id`;

export const exactReleaseBLeaseScope = `b.spreadsheet_id=? AND b.worker_version=? AND b.writer_digest=?
  AND b.expense_id=? AND b.source_version=1 AND b.trace_id=?
  AND g.notice_sheet_name=? AND b.daily_sheet_id=? AND g.daily_sheet_name=?
  AND b.raw_sheet_id=? AND g.raw_sheet_name=? AND b.detail_sheet_id=? AND g.detail_sheet_name=?
  AND g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs'
    AND f.job_key IN ('EXPENSE:'||b.expense_id||':1','EXPENSE:'||b.expense_id||':2'))
  AND ${releaseBQueueIntegrity}`;

export async function bindReleaseBLeaseScope(env: Env, job: SheetsSyncJob) {
  const { entityKey, traceId } = job;
  if (!isReleaseBSource(job) || !entityKey || !traceId) return null;
  const binding = leaseBinding(env);
  const [db, book, worker, email, notice, dailyId, daily, rawId, raw, detailId, detail, recoveryMode, ...flags] = binding;
  if (!book || !worker || !email || !notice || !daily || !raw || !detail ||
    !releaseRecoveryModeConfigured(recoveryMode) || flags.some(flag => flag !== 'true') ||
    ![dailyId, rawId, detailId].every(id => id && /^(0|[1-9]\d*)$/.test(id) && Number(id) <= 2147483647)) return null;
  const stable = () => isReleaseBSource(job) && job.entityKey===entityKey && job.traceId===traceId &&
    leaseBinding(env).every((value, index) => value === binding[index]);
  const writer = await releaseBWriterDigest(email);
  if (!stable()) return null;
  const args = [book, worker, writer, entityKey, traceId, notice, Number(dailyId), daily, Number(rawId), raw, Number(detailId), detail];
  return { db, stable, args };
}

/** Retained for the existing bare-lease protocol tests. A bare lease cannot
 * acquire an adoption receipt and has no provider authority. */
export async function acquireReleaseBFirstLease(env: Env, job: SheetsSyncJob): Promise<string | null> {
  const bound = await bindReleaseBLeaseScope(env, job);
  if (!bound) return null;
  const { db, stable, args } = bound;
  const token = crypto.randomUUID();
  try {
    await db.prepare(`INSERT INTO serial_pilot_release_b_first_leases
      (round_id,job_id,epoch_id,stage,worker_version,writer_digest,owner_grant_digest,lease_token,issued_at,lease_until)
      SELECT b.round_id,b.job_id,b.epoch_id,'DAILY',b.worker_version,b.writer_digest,b.owner_grant_digest,?,
        strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+15 minutes')
      ${releaseBLeaseAuthority}
      WHERE ${exactReleaseBLeaseScope} AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_first_leases l WHERE l.round_id=b.round_id)
      AND j.status='PENDING' AND j.attempt_count=0 AND j.lease_token IS NULL AND j.lease_until IS NULL`)
      .bind(token, ...args).run();
  } catch { /* An unacknowledged CAS is resolved only by the read below. */ }
  if (!stable()) return null;
  try {
    const owned = await db.prepare(`SELECT 1 AS owned ${releaseBLeaseAuthority}
      JOIN serial_pilot_release_b_first_leases l ON l.round_id=b.round_id AND l.job_id=b.job_id AND l.epoch_id=b.epoch_id
        AND l.stage='DAILY' AND l.worker_version=b.worker_version AND l.writer_digest=b.writer_digest
        AND l.owner_grant_digest=b.owner_grant_digest
      WHERE ${exactReleaseBLeaseScope} AND l.lease_token=? AND j.status='PROCESSING' AND j.attempt_count=1
        AND j.lease_token=l.lease_token AND j.updated_at=l.issued_at AND j.lease_until=l.lease_until
        AND l.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')`)
      .bind(...args, token).first<{owned: number}>();
    return stable() && owned?.owned === 1 ? token : null;
  } catch {
    return null;
  }
}
