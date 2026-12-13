import type { Env } from '../types';
import { readFailedDailyIncidentEvidence } from './exact-daily-proof-evidence';
import { verifiedHeldDailyGuard } from './exact-daily-settlement';
import { pilotUuid } from './serial-pilot-identity';
import { closeMixedReleaseRound, hasScopedB, prepareMixedReleaseRoundClose, readMixedReleaseRound } from './serial-round-mixed-result';
import type { RoundResult } from './serial-round-store';

interface ResultRow {
  state: 'OPEN' | 'CLOSED';
  selected_count: number;
  closed_at: string | null;
  reason: string | null;
  revision: number;
  receipt_closed_at: string | null;
  retired_at: string | null;
  origin_superseded: number | null;
  job_id: string | null;
  ordinal: number | null;
  category: RoundResult['category'] | null;
  evidence: string | null;
  successor_job_id: string | null;
}

async function readRound(db: Env['DB'], scope: [string, string, string]) {
  const observed = await db.prepare(`SELECT r.state,r.selected_count,r.closed_at,r.reason,v.revision,sealed.closed_at AS receipt_closed_at,
    t.retired_at,t.origin_superseded,
    i.job_id,i.ordinal,o.category,o.evidence,o.successor_job_id
    FROM serial_pilot_release_round_scopes s JOIN serial_pilot_rounds r ON r.round_id=s.round_id
    JOIN serial_pilot_round_bindings b ON b.round_id=r.round_id AND b.spreadsheet_id=s.spreadsheet_id AND b.fingerprint=s.fingerprint
    JOIN stable_source_revision v ON v.singleton=1
    LEFT JOIN serial_pilot_release_round_closes sealed ON sealed.round_id=r.round_id
    LEFT JOIN serial_pilot_release_round_retirements t ON t.round_id=r.round_id
    LEFT JOIN serial_pilot_round_items i ON i.round_id=r.round_id
    LEFT JOIN serial_pilot_round_results o ON o.round_id=r.round_id AND o.job_id=i.job_id
    WHERE s.round_id=? AND s.spreadsheet_id=? AND s.fingerprint=? AND r.state IN ('OPEN','CLOSED')
      AND (t.round_id IS NULL OR EXISTS(SELECT 1 FROM serial_pilot_release_round_retirement_integrity))
    ORDER BY i.ordinal LIMIT 101`).bind(...scope).all<ResultRow>();
  const rows = observed.results ?? [];
  const first = rows[0];
  if (!observed.success || !first || first.selected_count > 100) return null;
  const members = rows.filter(row => row.job_id !== null);
  if (members.length !== first.selected_count || members.some((row, index) => row.ordinal !== index)) return null;
  const closed = first.state === 'CLOSED';
  if (closed ? !first.closed_at || first.receipt_closed_at !== first.closed_at || first.retired_at !== null && first.retired_at !== first.closed_at ||
    first.reason !== (members.length ? 'EVIDENCE_REQUIRED' : 'EMPTY_SELECTION') ||
    members.some(row => row.category !== 'RECONCILE' || row.evidence !== 'UNVERIFIED' || row.successor_job_id !== null)
    : first.receipt_closed_at !== null || first.retired_at !== null || members.some(row => row.category !== null)) return null;
  const results: RoundResult[] = closed ? members.map(row => ({
    jobId: row.job_id!, category: 'RECONCILE', evidence: 'UNVERIFIED', successorJobId: null,
  })) : [];
  return { revision: first.revision, receipt: {
    outcome: first.state, selected: first.selected_count, closedAt: first.closed_at, reason: first.reason, results,
    ...(first.retired_at ? { retired: true, ...(first.origin_superseded === 1 ? { originSuperseded: true } : {}) } : {}),
  } };
}

async function retireRound(env: Env, scope: [string, string, string], revision: number, stable: () => boolean) {
  const db = env.DB;
  const open = await db.prepare(`SELECT incident_job_id,incident_token,preimage_digest,origin_superseded
    FROM serial_pilot_release_round_retire_ready
    WHERE round_id=? AND spreadsheet_id=? AND fingerprint=? AND revision=?`)
    .bind(...scope, revision).first<{ incident_job_id: string; incident_token: string; preimage_digest: string; origin_superseded: number }>();
  if (!open || !stable()) return;
  let guard = { sql: '1', args: [] as unknown[] };
  if (open.origin_superseded === 0) {
    const incident = await readFailedDailyIncidentEvidence(env);
    if (!incident || incident.spreadsheet_id !== scope[1] || incident.job_id !== open.incident_job_id ||
      incident.claim_token !== open.incident_token || incident.source_revision !== revision ||
      incident.projection_state !== 'VERIFIED' || !stable()) return;
    guard = verifiedHeldDailyGuard(incident, open.preimage_digest);
  }
  await db.batch([
    db.prepare(`INSERT INTO serial_pilot_release_round_retirements(round_id,source_revision,origin_superseded,retired_at)
      SELECT round_id,revision,origin_superseded,strftime('%Y-%m-%dT%H:%M:%fZ','now')
      FROM serial_pilot_release_round_retire_ready
      WHERE round_id=? AND spreadsheet_id=? AND fingerprint=? AND revision=? AND origin_superseded=? AND ${guard.sql}`)
      .bind(...scope, revision, open.origin_superseded, ...guard.args),
  ]);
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
  const retiring = body.action === 'RETIRE_SCOPED_ROUND';
  const closing = retiring || body.action === 'CLOSE_ROUND';
  const preparing = body.action === 'PREPARE_ROUND_CLOSE';
  const allowed = () => (closing ? env.ISSUE348_ROUND_CLOSE_ENABLED : env.ISSUE348_ROUND_READ_ENABLED) === 'true';
  const reply = (status: number, details: object) => Response.json({ ...details, servedVersion },
    { status, headers: { 'cache-control': 'no-store' } });
  const unverified = () => reply(409, { ok: false, outcome: 'UNVERIFIED' });
  if (!allowed()) return reply(404, { ok: false });
  const { roundId, fingerprint, expectedResultDigest, closeGrantDigest } = body;
  const pinned = Object.hasOwn(body, 'expectedResultDigest');
  const granted = Object.hasOwn(body, 'closeGrantDigest');
  if (Object.keys(body).length !== 3 + Number(pinned) + Number(granted) || typeof roundId !== 'string' || !pilotUuid.test(roundId) ||
    typeof fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(fingerprint) ||
    pinned && (body.action !== 'CLOSE_ROUND' || typeof expectedResultDigest !== 'string' ||
      !/^[a-f0-9]{64}$/.test(expectedResultDigest)) ||
    granted && (!pinned || typeof closeGrantDigest !== 'string' || !/^[a-f0-9]{64}$/.test(closeGrantDigest)))
    return reply(400, { ok: false });
  const expected = pinned ? expectedResultDigest as string : undefined;
  const production = env.APP_ENV === 'production' || env.RUNTIME_MODE === 'production';
  if (!workbook || !servedVersion || production && closing && !granted) return unverified();
  const approval = granted ? {digest:closeGrantDigest as string,workerVersion:servedVersion} : undefined;
  const scope: [string, string, string] = [roundId, workbook, fingerprint];
  const stable = () => allowed() && env.DB === db && env.GOOGLE_SPREADSHEET_ID === workbook &&
    env.CF_VERSION_METADATA?.id === servedVersion;
  try {
    if (!retiring) {
      const retained=await readMixedReleaseRound(db,scope);
      if(retained)return stable()&&(expected===undefined||retained.resultDigest===expected)?
        reply(200,{ok:true,...retained}):unverified();
      const mixedAllowed=()=>stable()&&env.ISSUE348_ROUND_MIXED_CLOSE_ENABLED==='true';
      if(preparing){
        if(!mixedAllowed())return unverified();
        const resultDigest=await prepareMixedReleaseRoundClose(db,scope);
        return resultDigest&&mixedAllowed()?reply(200,{ok:true,outcome:'READY',resultDigest}):unverified();
      }
      if(closing&&mixedAllowed()&&await hasScopedB(db,scope)){
        await closeMixedReleaseRound(db,scope,mixedAllowed,expected,approval).catch(()=>undefined);
        const sealed=await readMixedReleaseRound(db,scope);
        return sealed&&mixedAllowed()&&(expected===undefined||sealed.resultDigest===expected)?
          reply(200,{ok:true,...sealed}):unverified();
      }
      if(pinned)return unverified();
    }
    let observed = await readRound(db, scope);
    if (!observed || !stable()) return unverified();
    if (closing && observed.receipt.outcome === 'OPEN') {
      // A failed call may have committed. Recover only from this round's immutable result.
      const mutation = retiring ? retireRound(env, scope, observed.revision, stable) : closeRound(db, scope, observed.revision);
      await mutation.catch(() => undefined);
      observed = await readRound(db, scope);
      if (observed?.receipt.outcome !== 'CLOSED' || !stable()) return unverified();
    }
    if (retiring && !observed.receipt.retired) return unverified();
    return reply(200, { ok: true, ...observed.receipt });
  } catch {
    return unverified();
  }
}
