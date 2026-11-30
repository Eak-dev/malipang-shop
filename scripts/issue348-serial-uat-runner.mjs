import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { buildSerialUatFixture, serialUatNamespace } from './issue348-serial-uat-plan.mjs';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const digest = /^[0-9a-f]{64}$/;

class IdentityError extends Error {
  constructor(code) {
    super(`ISSUE348_UAT_IDENTITY_${code}`);
    this.code = code;
  }
}

function hash(parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function runnerIdentity(env) {
  const {
    ISSUE348_UAT_WORKER_ORIGIN: workerOrigin,
    ISSUE348_UAT_IDENTITY_TOKEN: token,
    ISSUE348_UAT_D1_ID: databaseId,
    ISSUE348_UAT_SPREADSHEET_ID: spreadsheetId,
    ISSUE348_UAT_RUN_ID: runId,
    ISSUE348_UAT_CASE: caseId,
    ISSUE348_UAT_PLAN_SHA256: planDigest,
  } = env;

  let target;
  try { target = new URL(workerOrigin); }
  catch { throw new IdentityError('INPUT_INVALID'); }

  const local = ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname);
  if (!(target.protocol === 'https:' || (local && target.protocol === 'http:')) ||
      target.username || target.password || target.pathname !== '/' || target.search || target.hash ||
      !/^[A-Za-z0-9_-]{43,128}$/.test(token ?? '') || !uuid.test(databaseId ?? '') || !uuid.test(runId ?? '') ||
      !/^[A-Za-z0-9_-]{20,128}$/.test(spreadsheetId ?? '') || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(caseId ?? '') ||
      !digest.test(planDigest ?? '')) {
    throw new IdentityError('INPUT_INVALID');
  }

  // Worker endpoint/version and credentials can change during a run. The
  // identity remains tied to the same D1, workbook and selected test inputs.
  return {
    origin: target.origin,
    headers: {
      Authorization: `Bearer ${token}`,
      'x-uat-run-key': hash([serialUatNamespace, runId]),
      'x-uat-scope-sha256': hash([serialUatNamespace, databaseId, spreadsheetId, caseId, planDigest]),
      'x-uat-binding-sha256': hash([serialUatNamespace, databaseId, spreadsheetId]),
    },
  };
}

export async function runSerialUatIdentity(action, env, fetchImpl = fetch) {
  if (!['CLAIM_IDENTITY', 'RECOVER_IDENTITY', 'SEED_FIXTURE'].includes(action)) throw new IdentityError('INPUT_INVALID');
  const { origin, headers } = runnerIdentity(env);

  const request = async operation => {
    let response;
    try {
      response = await fetchImpl(`${origin}/round-identity/${operation}`, {
        method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(10000),
      });
    } catch { throw new IdentityError('UNVERIFIED'); }
    if (response.status === 401 || response.status === 403) throw new IdentityError('AUTH_DENIED');
    if (response.status === 409) {
      const failure = await response.json().catch(() => null);
      throw new IdentityError(failure?.error === 'BINDING_CONFLICT' ? 'BINDING_CONFLICT' : 'SCOPE_CONFLICT');
    }
    if (operation === 'read' && response.status === 404) throw new IdentityError('NOT_FOUND');
    if (!response.ok) throw new IdentityError('UNVERIFIED');

    let result;
    try { result = await response.json(); }
    catch { throw new IdentityError('UNVERIFIED'); }
    if (!result || !uuid.test(result.roundId ?? '') ||
        !(result.state === 'EXISTING' || (operation === 'claim' && result.state === 'FRESH'))) {
      throw new IdentityError('UNVERIFIED');
    }
    return { state: result.state, roundId: result.roundId };
  };

  if (action === 'SEED_FIXTURE') {
    const { ISSUE348_UAT_RUN_ID: runId, ISSUE348_UAT_CASE: caseId, ISSUE348_UAT_MONTH: month,
      ISSUE348_UAT_PLAN_SHA256: planDigest, ISSUE348_UAT_WORKER_VERSION: version } = env;
    let fixture;
    try { fixture = await buildSerialUatFixture({ runId, caseId, month }); }
    catch { throw new IdentityError('INPUT_INVALID'); }
    if (!uuid.test(version ?? '') || fixture.planSha256 !== planDigest) throw new IdentityError('INPUT_INVALID');
    const { roundId } = await request('read');
    const members = [];
    for (const { role } of fixture.plan.expenses) {
      let result, response;
      try {
        response = await fetchImpl(`${origin}/round-fixture/seed`, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
          headers: { ...headers, 'x-uat-worker-version': version, 'x-uat-round-id': roundId,
            'x-uat-run-id': runId, 'x-uat-case': caseId, 'x-uat-month': month, 'x-uat-role': role },
        });
        result = await response.json();
      } catch { throw new IdentityError('SEED_UNVERIFIED'); }
      if (!response.ok) {
        const code = result?.error;
        throw new IdentityError(['SEED_NOT_READY', 'WORKER_VERSION_MISMATCH', 'SCOPE_CONFLICT', 'BINDING_CONFLICT'].includes(code) ? code : 'SEED_UNVERIFIED');
      }
      const member = result?.member;
      if (result?.roundId !== roundId || result?.workerVersion !== version || member?.role !== role || !uuid.test(member?.jobId ?? '') ||
          !/^exp_[a-f0-9]{32}_[a-f0-9-]{36}$/.test(member?.expenseId ?? '') ||
          members.some(earlier => earlier.expenseId === member.expenseId || earlier.jobId === member.jobId)) {
        throw new IdentityError('SEED_UNVERIFIED');
      }
      members.push({ role, expenseId: member.expenseId, jobId: member.jobId });
    }
    return { roundId, members };
  }
  if (action === 'RECOVER_IDENTITY') return request('read');
  try { return await request('claim'); }
  catch (error) {
    if (['AUTH_DENIED', 'SCOPE_CONFLICT', 'BINDING_CONFLICT'].includes(error.code)) throw error;
    // The mutation may have reached D1. Resolve only by reading the same key.
    try { return await request('read'); }
    catch { throw new IdentityError('CLAIM_UNKNOWN'); }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    if (process.argv.length !== 3) throw new IdentityError('INPUT_INVALID');
    console.log(JSON.stringify(await runSerialUatIdentity(process.argv[2], process.env)));
  } catch (error) {
    console.error(error instanceof IdentityError ? error.message : 'ISSUE348_UAT_IDENTITY_UNVERIFIED');
    process.exitCode = 1;
  }
}
