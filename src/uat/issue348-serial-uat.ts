import { pilotUuid } from '../admin/serial-pilot-identity';

interface IdentityEnv {
  UAT_DB: D1Database;
  ISSUE348_UAT_IDENTITY_ENABLED?: string;
  ISSUE348_UAT_IDENTITY_TOKEN?: string;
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

export default {
  async fetch(request: Request, env: IdentityEnv): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path !== '/round-identity/claim' && path !== '/round-identity/read') {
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
      return reply(503, { error: 'IDENTITY_UNVERIFIED' });
    }
  },
};
