import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';

const runner = new URL('../scripts/issue348-serial-uat-runner.mjs', import.meta.url);
const roundId = '45e87d77-67d8-4ed6-93fb-1ef6d36ea488';
const env = {
  ISSUE348_UAT_WORKER_ORIGIN: 'http://127.0.0.1:8787',
  ISSUE348_UAT_IDENTITY_TOKEN: 't'.repeat(43),
  ISSUE348_UAT_D1_ID: '97efa68a-24ad-4e56-bc98-f5120294edf7',
  ISSUE348_UAT_SPREADSHEET_ID: 'synthetic-workbook-identity-for-tests',
  ISSUE348_UAT_RUN_ID: '8fcdcf21-6285-4f5e-a3b7-355d88ec50a4',
  ISSUE348_UAT_CASE: 'worker-replacement',
  ISSUE348_UAT_PLAN_SHA256: 'a'.repeat(64),
};

async function loadRunner() {
  assert.ok(existsSync(runner), 'the isolated Worker needs a runner-side claim/recover entry point');
  return (await import(runner)).runSerialUatIdentity;
}

test('a restarted runner reads the same round after a Worker origin change', async () => {
  const run = await loadRunner();
  const requests = [];
  const send = async (url, options) => {
    const target = new URL(url);
    const headers = new Headers(options.headers);
    requests.push({ path: target.pathname, host: target.host, key: headers.get('x-uat-run-key'), scope: headers.get('x-uat-scope-sha256') });
    assert.equal(options.redirect, 'error');
    assert.equal(headers.get('authorization'), `Bearer ${env.ISSUE348_UAT_IDENTITY_TOKEN}`);
    return Response.json({ state: requests.length === 1 ? 'FRESH' : 'EXISTING', roundId });
  };
  assert.deepEqual(await run('CLAIM_IDENTITY', env, send), { state: 'FRESH', roundId });
  assert.deepEqual(await run('RECOVER_IDENTITY', { ...env, ISSUE348_UAT_WORKER_ORIGIN: 'http://127.0.0.1:8788' }, send), { state: 'EXISTING', roundId });
  assert.deepEqual(requests.map(x => x.path), ['/round-identity/claim', '/round-identity/read']);
  assert.notEqual(requests[0].host, requests[1].host);
  assert.match(requests[0].key, /^[a-f0-9]{64}$/);
  assert.equal(requests[0].key, requests[1].key);
  assert.equal(requests[0].scope, requests[1].scope);
});

test('an unknown claim result sends only one read and never a second claim', async () => {
  const run = await loadRunner();
  for (const committed of [true, false]) {
    const calls = [];
    const send = async url => {
      const path = new URL(url).pathname;
      calls.push(path);
      if (path.endsWith('/claim')) throw Error('synthetic lost response');
      return committed ? Response.json({ state: 'EXISTING', roundId }) : Response.json({ error: 'IDENTITY_NOT_FOUND' }, { status: 404 });
    };
    if (committed) assert.deepEqual(await run('CLAIM_IDENTITY', env, send), { state: 'EXISTING', roundId });
    else await assert.rejects(run('CLAIM_IDENTITY', env, send), { message: 'ISSUE348_UAT_IDENTITY_CLAIM_UNKNOWN' });
    assert.deepEqual(calls, ['/round-identity/claim', '/round-identity/read']);
  }
});

test('a changed plan retains the run key, changes scope, and fails on a scope conflict', async () => {
  const run = await loadRunner();
  const calls = [];
  const send = async (_url, options) => {
    const headers = new Headers(options.headers);
    calls.push({ key: headers.get('x-uat-run-key'), scope: headers.get('x-uat-scope-sha256') });
    return calls.length === 1 ? Response.json({ state: 'FRESH', roundId }) : Response.json({ error: 'SCOPE_CONFLICT' }, { status: 409 });
  };
  await run('CLAIM_IDENTITY', env, send);
  await assert.rejects(run('RECOVER_IDENTITY', { ...env, ISSUE348_UAT_PLAN_SHA256: 'b'.repeat(64) }, send), { message: 'ISSUE348_UAT_IDENTITY_SCOPE_CONFLICT' });
  assert.equal(calls[0].key, calls[1].key);
  assert.notEqual(calls[0].scope, calls[1].scope);
});

test('the runner rejects invalid input before sending identity requests', async () => {
  const run = await loadRunner();
  const never = () => assert.fail('invalid configuration must not be dispatched');
  for (const override of [
    { ISSUE348_UAT_WORKER_ORIGIN: 'http://worker.example.test' },
    { ISSUE348_UAT_WORKER_ORIGIN: 'https://a:b@worker.example.test' },
    { ISSUE348_UAT_WORKER_ORIGIN: 'https://worker.example.test/wrong-scope' },
    { ISSUE348_UAT_IDENTITY_TOKEN: undefined },
    { ISSUE348_UAT_PLAN_SHA256: 'bad' },
  ]) await assert.rejects(run('CLAIM_IDENTITY', { ...env, ...override }, never), { message: 'ISSUE348_UAT_IDENTITY_INPUT_INVALID' });
  await assert.rejects(run('RUN_SERIAL', env, never), { message: 'ISSUE348_UAT_IDENTITY_INPUT_INVALID' });
});
