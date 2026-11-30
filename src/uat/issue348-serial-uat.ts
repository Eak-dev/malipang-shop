import { pilotUuid } from '../admin/serial-pilot-identity';
import { buildSerialUatFixture, serialUatDigest, serialUatNamespace } from '../../scripts/issue348-serial-uat-plan.mjs';
import { seedSerialUatExpense } from './issue348-serial-seed';

interface IdentityEnv {
  UAT_DB: D1Database;
  ISSUE348_UAT_IDENTITY_ENABLED?: string;
  ISSUE348_UAT_IDENTITY_TOKEN?: string;
  ISSUE348_UAT_SEED_ENABLED?: string;
  ISSUE348_UAT_D1_ID?: string;
  ISSUE348_UAT_SPREADSHEET_ID?: string;
  CF_VERSION_METADATA?: { id: string };
}

interface IdentityRow {
  scope_sha256: string | null;
  round_id: string | null;
}

const digest = /^[0-9a-f]{64}$/;
const tokenFormat = /^[A-Za-z0-9_-]{43,128}$/;

function authorized(request: Request, token: string): boolean {
  const expected = `Bearer ${token}`;
  const received = request.headers.get('authorization') ?? '';
  if (received.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < expected.length; index++) {
    difference |= received.charCodeAt(index) ^ expected.charCodeAt(index);
  }
  return difference === 0;
}

function reply(status: number, body: object): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

function identityResponse(row: IdentityRow, scope: string, state: 'FRESH' | 'EXISTING'): Response {
  if (!row.scope_sha256 || !row.round_id || !digest.test(row.scope_sha256) || !pilotUuid.test(row.round_id)) {
    return reply(503, { error: 'IDENTITY_UNVERIFIED' });
  }
  if (row.scope_sha256 !== scope) return reply(409, { error: 'SCOPE_CONFLICT' });
  return reply(200, { state, roundId: row.round_id });
}

async function seed(request: Request, env: IdentityEnv, runKey: string, scope: string, binding: string): Promise<Response> {
  if (env.ISSUE348_UAT_SEED_ENABLED !== 'true') return reply(503, { error: 'SEED_NOT_READY' });
  const version = env.CF_VERSION_METADATA?.id;
  if (!version || !pilotUuid.test(version) || request.headers.get('x-uat-worker-version') !== version) {
    return reply(409, { error: 'WORKER_VERSION_MISMATCH' });
  }
  const database = env.ISSUE348_UAT_D1_ID, workbook = env.ISSUE348_UAT_SPREADSHEET_ID;
  if (!database || !pilotUuid.test(database) || !workbook || !/^[A-Za-z0-9_-]{20,128}$/.test(workbook) ||
      await serialUatDigest([serialUatNamespace, database, workbook]) !== binding) {
    return reply(409, { error: 'BINDING_CONFLICT' });
  }
  const runId = request.headers.get('x-uat-run-id') ?? '';
  const caseId = request.headers.get('x-uat-case') ?? '';
  const month = request.headers.get('x-uat-month') ?? '';
  const role = request.headers.get('x-uat-role');
  const roundId = request.headers.get('x-uat-round-id') ?? '';
  let fixture;
  try { fixture = await buildSerialUatFixture({ runId, caseId, month }); }
  catch { return reply(400, { error: 'SEED_INPUT_INVALID' }); }
  const expense = fixture.plan.expenses.find(entry => entry.role === role);
  if (!expense || !pilotUuid.test(roundId) || await serialUatDigest([serialUatNamespace, runId]) !== runKey ||
      await serialUatDigest([serialUatNamespace, database, workbook, caseId, fixture.planSha256]) !== scope) {
    return reply(409, { error: 'SCOPE_CONFLICT' });
  }

  const db = env.UAT_DB;
  const readySql = `SELECT s.namespace FROM issue348_uat_round_identity r JOIN issue348_uat_binding_guard b
    ON b.singleton=1 AND b.binding_sha256=? JOIN continuous_daily_cutovers c ON c.spreadsheet_id=? AND c.state='ACTIVE'
    JOIN serial_source_provenance_activation s ON s.singleton=1 AND s.spreadsheet_id=c.spreadsheet_id
    JOIN serial_job_provenance_activation j ON j.singleton=1 AND j.spreadsheet_id=c.spreadsheet_id
    WHERE r.run_key=? AND r.scope_sha256=? AND r.round_id=?
      AND NOT EXISTS (SELECT 1 FROM sqlite_master WHERE type='trigger' AND name IN ('serial_source_provenance_not_ready','serial_job_provenance_not_ready'))
      AND (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN (
        'serial_source_provenance_no_update','serial_source_provenance_no_delete','serial_source_provenance_no_replace',
        'serial_source_provenance_namespace_guard','serial_source_provenance_insert_guard','serial_source_provenance_update_guard',
        'serial_source_provenance_delete_guard','serial_source_job_birth_guard',
        'serial_job_provenance_insert_guard','serial_job_provenance_update_guard','serial_job_provenance_delete_guard',
        'serial_job_provenance_activation_no_update','serial_job_provenance_activation_no_delete','serial_job_provenance_activation_no_replace',
        'continuous_daily_post_no_delete','continuous_daily_post_no_update','continuous_daily_post_no_replace','continuous_daily_record_post_cutover'))=18
      AND NOT EXISTS (SELECT 1 FROM serial_pilot_rounds x WHERE x.round_id=r.round_id OR x.state IN ('PREPARING','OPEN'))`;
  const readiness = [binding, workbook, runKey, scope, roundId];
  const ready = await db.prepare(readySql).bind(...readiness)
    .first<{ namespace: string }>().catch(() => null);
  if (!ready || !/^[0-9a-f]{32}$/.test(ready.namespace)) return reply(409, { error: 'SEED_NOT_READY' });
  const guard = db.prepare(`SELECT CASE WHEN (${readySql})=? THEN 1 ELSE json_extract('invalid','$') END AS ok`)
    .bind(...readiness, ready.namespace);
  const member = await seedSerialUatExpense(db, workbook, ready.namespace, roundId, expense, guard);
  return reply(200, { roundId, workerVersion: version, member });
}

export default {
  async fetch(request: Request, env: IdentityEnv): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (!['/round-identity/claim', '/round-identity/read', '/round-fixture/seed'].includes(path)) {
      return reply(404, { error: 'NOT_FOUND' });
    }
    if (request.method !== 'POST') return reply(405, { error: 'METHOD_NOT_ALLOWED' });
    const token = env.ISSUE348_UAT_IDENTITY_TOKEN ?? '';
    if (env.ISSUE348_UAT_IDENTITY_ENABLED !== 'true' || !env.UAT_DB || !tokenFormat.test(token)) {
      return reply(503, { error: 'IDENTITY_DISABLED' });
    }
    if (!authorized(request, token)) return reply(401, { error: 'UNAUTHORIZED' });

    const runKey = request.headers.get('x-uat-run-key') ?? '';
    const scope = request.headers.get('x-uat-scope-sha256') ?? '';
    const binding = request.headers.get('x-uat-binding-sha256') ?? '';
    if (!digest.test(runKey) || !digest.test(scope) || !digest.test(binding)) {
      return reply(400, { error: 'INVALID_IDENTITY_REQUEST' });
    }

    try {
      if (path === '/round-fixture/seed') return await seed(request, env, runKey, scope, binding);
      const db = env.UAT_DB;
      const lookup = db.prepare(`
        SELECT i.scope_sha256, i.round_id FROM issue348_uat_binding_guard b
        LEFT JOIN issue348_uat_round_identity i ON i.run_key = ?
        WHERE b.singleton = 1 AND b.binding_sha256 = ?
      `).bind(runKey, binding);
      if (path === '/round-identity/read') {
        const row = await lookup.first<IdentityRow>();
        if (!row) return reply(409, { error: 'BINDING_CONFLICT' });
        if (row.round_id === null && row.scope_sha256 === null) return reply(404, { error: 'IDENTITY_NOT_FOUND' });
        return identityResponse(row, scope, 'EXISTING');
      }

      const roundId = crypto.randomUUID();
      const insert = db.prepare(`
        INSERT INTO issue348_uat_round_identity (run_key, scope_sha256, round_id)
        SELECT ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM issue348_uat_binding_guard WHERE singleton = 1 AND binding_sha256 = ?)
          AND NOT EXISTS (SELECT 1 FROM issue348_uat_round_identity WHERE run_key = ?)
      `).bind(runKey, scope, roundId, binding, runKey);
      const [claim, read] = await db.batch<IdentityRow>([insert, lookup]);
      const changes = claim?.meta.changes;
      if (!claim?.success || !read?.success || !Array.isArray(read.results) || (changes !== 0 && changes !== 1)) {
        return reply(503, { error: 'IDENTITY_UNVERIFIED' });
      }
      const row = read.results[0];
      if (read.results.length === 0 && changes === 0) return reply(409, { error: 'BINDING_CONFLICT' });
      if (read.results.length !== 1 || !row || (changes === 1 && row.round_id !== roundId)) {
        return reply(503, { error: 'IDENTITY_UNVERIFIED' });
      }
      return identityResponse(row, scope, changes === 1 ? 'FRESH' : 'EXISTING');
    } catch {
      return reply(503, { error: path === '/round-fixture/seed' ? 'SEED_UNVERIFIED' : 'IDENTITY_UNVERIFIED' });
    }
  },
};
