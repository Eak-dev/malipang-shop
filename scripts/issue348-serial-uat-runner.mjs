import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const digest = /^[0-9a-f]{64}$/;
const namespace = 'malipang-issue348-serial-uat-v1';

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
      'x-uat-run-key': hash([namespace, runId]),
      'x-uat-scope-sha256': hash([namespace, databaseId, spreadsheetId, caseId, planDigest]),
      'x-uat-binding-sha256': hash([namespace, databaseId, spreadsheetId]),
    },
  };
}

export async function runSerialUatIdentity(action, env, fetchImpl = fetch) {
  if (!['CLAIM_IDENTITY', 'RECOVER_IDENTITY'].includes(action)) throw new IdentityError('INPUT_INVALID');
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
