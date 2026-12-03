import type { Env } from '../types';
import { readFailedDailyIncidentEvidence } from './exact-daily-proof-evidence';
import { verifiedHeldDailyGuard } from './exact-daily-settlement';
import { isPilotJobId, pilotUuid } from './serial-pilot-identity';
import { releaseSerialSelectionGuard } from './serial-round-store';

const digest = /^[a-f0-9]{64}$/;

type OpenRoundReceipt = {
  state: 'OPEN' | 'CLOSED';
  selected_count: number;
  created_at: string;
  ordered_jobs: string;
};

export async function handleReleaseRoundOpen(
  env: Env, body: Record<string, unknown>, servedVersion: string | null,
): Promise<Response> {
  const { DB: db, GOOGLE_SPREADSHEET_ID: workbook } = env;
  const reply = (status: number, details: object) => Response.json({ ...details, servedVersion },
    { status, headers: { 'cache-control': 'no-store' } });
  const unverified = () => reply(409, { ok: false, outcome: 'UNVERIFIED' });
  const allowed = () => env.ISSUE348_ROUND_OPEN_ENABLED === 'true';
  if (!allowed()) return reply(404, { ok: false });
  const reopening = body.action === 'REOPEN_SCOPED_ROUND';
  const { roundId, fingerprint, preimageDigest, jobs, previousRoundId } = body;
  if (Object.keys(body).length !== (reopening ? 6 : 5) ||
    reopening && (typeof previousRoundId !== 'string' || !pilotUuid.test(previousRoundId) || previousRoundId === roundId) ||
    typeof roundId !== 'string' || !pilotUuid.test(roundId) ||
    typeof fingerprint !== 'string' || !digest.test(fingerprint) ||
    typeof preimageDigest !== 'string' || !digest.test(preimageDigest) ||
    !Array.isArray(jobs) || jobs.length > 100 || jobs.some(job => !isPilotJobId(job, false)) ||
    new Set(jobs).size !== jobs.length) return reply(400, { ok: false });
  if (!workbook || !servedVersion) return unverified();
  const stable = () => allowed() && env.DB === db && env.GOOGLE_SPREADSHEET_ID === workbook &&
    env.CF_VERSION_METADATA?.id === servedVersion;
  const previous = reopening ? previousRoundId as string : null;
  const orderedJobs = JSON.stringify(jobs);
  const read = async () => {
    const row = await db.prepare(`SELECT r.state,r.selected_count,r.created_at,
      (SELECT json_group_array(job_id) FROM (
        SELECT job_id FROM serial_pilot_round_items WHERE round_id=r.round_id ORDER BY ordinal
      )) AS ordered_jobs
      FROM serial_pilot_release_round_open_sources AS o
      JOIN serial_pilot_release_round_scopes s ON s.round_id=o.round_id AND s.spreadsheet_id=o.spreadsheet_id
      JOIN serial_pilot_rounds r ON r.round_id=s.round_id
      WHERE r.round_id=? AND o.spreadsheet_id=? AND s.fingerprint=? AND o.preimage_digest=? AND o.previous_round_id IS ?
        AND r.state IN ('OPEN','CLOSED') AND EXISTS(SELECT 1 FROM serial_pilot_release_round_retirement_integrity)`)
      .bind(roundId, workbook, fingerprint, preimageDigest, previous).first<OpenRoundReceipt>();
    if (!stable() || !row || row.selected_count !== jobs.length || row.ordered_jobs !== orderedJobs) return null;
    return reply(200, { ok: true, outcome: row.state, roundId, selected: row.selected_count, openedAt: row.created_at,
      ...(previous ? { previousRoundId: previous } : {}) });
  };
  try {
    const existing = await read();
    if (existing) return existing;
    const incident = await readFailedDailyIncidentEvidence(env, fingerprint);
    if (!stable() || !incident || incident.spreadsheet_id !== workbook || incident.projection_state !== 'VERIFIED') return unverified();
    const original = verifiedHeldDailyGuard(incident, preimageDigest);
    const guard = db.prepare(`SELECT CASE WHEN ${original.sql} AND EXISTS(SELECT 1 FROM serial_pilot_release_round_retirement_integrity)
      THEN 1 ELSE json_extract('invalid','$') END`).bind(...original.args);
    if (!stable()) return unverified();
    const opened = previous
      ? db.prepare(`INSERT INTO serial_pilot_release_round_reopens
        (round_id,previous_round_id,spreadsheet_id,incident_job_id,incident_token,preimage_digest,opened_by_version)
        VALUES(?,?,?,?,?,?,?)`).bind(roundId, previous, workbook, incident.job_id, incident.claim_token, preimageDigest, servedVersion)
      : db.prepare(`INSERT INTO serial_pilot_release_round_open_receipts
        (round_id,spreadsheet_id,incident_job_id,incident_token,preimage_digest,opened_by_version)
        VALUES(?,?,?,?,?,?)`).bind(roundId, workbook, incident.job_id, incident.claim_token, preimageDigest, servedVersion);
    // The only write is the round identity and ordered snapshot. The existing
    // incident keeps its claim, and no member receives authority to write.
    await db.batch([
      guard,
      releaseSerialSelectionGuard(db, workbook, jobs),
      db.prepare(`INSERT INTO serial_pilot_rounds(round_id,recovery_of,selected_count,state,created_at)
        VALUES(?,?,?,'PREPARING',strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).bind(roundId, previous, jobs.length),
      db.prepare('INSERT INTO serial_pilot_round_bindings VALUES(?,?,?)').bind(roundId, workbook, fingerprint),
      db.prepare('INSERT INTO serial_pilot_release_round_scopes VALUES(?,?,?,?)')
        .bind(roundId, workbook, fingerprint, incident.source_revision),
      db.prepare(`INSERT INTO serial_pilot_round_items(round_id,ordinal,job_id)
        SELECT ?,CAST(key AS INTEGER),value FROM json_each(?)`).bind(roundId, orderedJobs),
      opened,
      db.prepare("UPDATE serial_pilot_rounds SET state='OPEN' WHERE round_id=? AND state='PREPARING'").bind(roundId),
      db.prepare("SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END"),
    ]).catch(() => undefined);
    // A failed request may have committed. The same durable receipt wins.
    return await read() ?? unverified();
  } catch {
    return unverified();
  }
}
