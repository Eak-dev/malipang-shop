import type { Env } from '../types';
import { pilotUuid } from './serial-pilot-identity';
import type { RoundResult } from './serial-round-store';

interface ResultRow {
  state: 'OPEN' | 'CLOSED';
  selected_count: number;
  closed_at: string | null;
  reason: string | null;
  revision: number;
  receipt_closed_at: string | null;
  job_id: string | null;
  ordinal: number | null;
  category: RoundResult['category'] | null;
  evidence: string | null;
  successor_job_id: string | null;
}

async function readRound(db: Env['DB'], scope: [string, string, string]) {
  const observed = await db.prepare(`SELECT r.state,r.selected_count,r.closed_at,r.reason,v.revision,sealed.closed_at AS receipt_closed_at,
    i.job_id,i.ordinal,o.category,o.evidence,o.successor_job_id
    FROM serial_pilot_release_round_scopes s JOIN serial_pilot_rounds r ON r.round_id=s.round_id
    JOIN serial_pilot_round_bindings b ON b.round_id=r.round_id AND b.spreadsheet_id=s.spreadsheet_id AND b.fingerprint=s.fingerprint
    JOIN stable_source_revision v ON v.singleton=1
    LEFT JOIN serial_pilot_release_round_closes sealed ON sealed.round_id=r.round_id
    LEFT JOIN serial_pilot_round_items i ON i.round_id=r.round_id
    LEFT JOIN serial_pilot_round_results o ON o.round_id=r.round_id AND o.job_id=i.job_id
    WHERE s.round_id=? AND s.spreadsheet_id=? AND s.fingerprint=? AND r.state IN ('OPEN','CLOSED')
    ORDER BY i.ordinal LIMIT 101`).bind(...scope).all<ResultRow>();
  const rows = observed.results ?? [];
  const first = rows[0];
  if (!observed.success || !first || first.selected_count > 100) return null;
  const members = rows.filter(row => row.job_id !== null);
  if (members.length !== first.selected_count || members.some((row, index) => row.ordinal !== index)) return null;
  const closed = first.state === 'CLOSED';
  if (closed ? !first.closed_at || first.receipt_closed_at !== first.closed_at || first.reason !== (members.length ? 'EVIDENCE_REQUIRED' : 'EMPTY_SELECTION') ||
    members.some(row => row.category !== 'RECONCILE' || row.evidence !== 'UNVERIFIED' || row.successor_job_id !== null)
    : first.receipt_closed_at !== null || members.some(row => row.category !== null)) return null;
  const results: RoundResult[] = closed ? members.map(row => ({
    jobId: row.job_id!, category: 'RECONCILE', evidence: 'UNVERIFIED', successorJobId: null,
  })) : [];
  return { revision: first.revision, receipt: {
    outcome: first.state, selected: first.selected_count, closedAt: first.closed_at, reason: first.reason, results,
  } };
}

async function closeRound(db: Env['DB'], scope: [string, string, string], revision: number) {
  await db.batch([
    db.prepare(`INSERT INTO serial_pilot_release_round_closes(round_id,source_revision,closed_at)
      SELECT round_id,revision,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM serial_pilot_release_round_ready
      WHERE round_id=? AND spreadsheet_id=? AND fingerprint=? AND revision=?`).bind(...scope, revision),
  ]);
}

export async function handleReleaseRoundResult(
  env: Env, body: Record<string, unknown>, servedVersion: string | null,
): Promise<Response> {
  const { DB: db, GOOGLE_SPREADSHEET_ID: workbook } = env;
  const closing = body.action === 'CLOSE_ROUND';
  const allowed = () => (closing ? env.ISSUE348_ROUND_CLOSE_ENABLED : env.ISSUE348_ROUND_READ_ENABLED) === 'true';
  const reply = (status: number, details: object) => Response.json({ ...details, servedVersion },
    { status, headers: { 'cache-control': 'no-store' } });
  const unverified = () => reply(409, { ok: false, outcome: 'UNVERIFIED' });
  if (!allowed()) return reply(404, { ok: false });
  const { roundId, fingerprint } = body;
  if (Object.keys(body).length !== 3 || typeof roundId !== 'string' || !pilotUuid.test(roundId) ||
    typeof fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(fingerprint)) return reply(400, { ok: false });
  if (!workbook || !servedVersion) return unverified();
  const scope: [string, string, string] = [roundId, workbook, fingerprint];
  const stable = () => allowed() && env.DB === db && env.GOOGLE_SPREADSHEET_ID === workbook &&
    env.CF_VERSION_METADATA?.id === servedVersion;
  try {
    let observed = await readRound(db, scope);
    if (!observed || !stable()) return unverified();
    if (closing && observed.receipt.outcome === 'OPEN') {
      // A failed call may have committed. Recover only from this round's immutable result.
      await closeRound(db, scope, observed.revision).catch(() => undefined);
      observed = await readRound(db, scope);
      if (observed?.receipt.outcome !== 'CLOSED' || !stable()) return unverified();
    }
    return reply(200, { ok: true, ...observed.receipt });
  } catch {
    return unverified();
  }
}
