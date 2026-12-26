import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Miniflare } from 'miniflare';
import { workerBundle } from './helpers/issue348-uat-bundle.mjs';

const migrations = ['0001_issue348_serial_uat_round_identity.sql', '0002_issue348_serial_uat_binding_guard.sql'];
const token = 't'.repeat(43);
const runKey = 'a'.repeat(64);
const scope = 'b'.repeat(64);
const databaseId = '97efa68a-24ad-4e56-bc98-f5120294edf7';
const spreadsheetId = 'synthetic-workbook-identity-for-tests';
const workbookBinding = createHash('sha256')
  .update(JSON.stringify(['malipang-issue348-serial-uat-v1', databaseId, spreadsheetId]))
  .digest('hex');

async function fixture(t, enabled = true, extraBindings = {}) {
  const mf = new Miniflare({
    modules: true, script: workerBundle(),
    compatibilityDate: '2026-07-20',
    d1Databases: { UAT_DB: 'issue348-serial-uat-test' },
    bindings: { ISSUE348_UAT_IDENTITY_ENABLED: String(enabled), ISSUE348_UAT_IDENTITY_TOKEN: token, ...extraBindings },
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('UAT_DB');
  for (const file of migrations) {
    const sql = readFileSync(new URL(`../migrations-uat/${file}`, import.meta.url), 'utf8');
    await db.batch(sql.trim().split(/;\r?\n\r?\n/).map(statement => db.prepare(statement)));
  }
  await db.prepare('INSERT INTO issue348_uat_binding_guard (singleton, binding_sha256) VALUES (1, ?)').bind(workbookBinding).run();
  const call = (path, { authorization = `Bearer ${token}`, key = runKey, scopeHash = scope,
    bindingHash = workbookBinding, method = 'POST', version = '', body } = {}) =>
    mf.dispatchFetch(`http://local${path}`, {
      method, body,
      headers: { Authorization: authorization, 'x-uat-run-key': key, 'x-uat-scope-sha256': scopeHash,
        'x-uat-binding-sha256': bindingHash, 'x-uat-worker-version': version },
    });
  return { db, call, origin: (await mf.ready).origin };
}

const claim = '/round-identity/claim';
const read = '/round-identity/read';

test('the UAT Worker profile has no public routes and only a placeholder UAT binding', () => {
  const template = new URL('../wrangler.issue348-serial-uat.example.jsonc', import.meta.url);
  assert.ok(existsSync(template), 'the identity Worker needs its own isolated config');
  const config = JSON.parse(readFileSync(template, 'utf8'));
  assert.equal(config.name, 'malipang-issue348-serial-uat');
  assert.equal(config.main, 'src/uat/issue348-serial-uat.ts');
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.deepEqual(config.routes, []);
  for (const key of ['env', 'route', 'triggers', 'queues', 'r2_buckets', 'services', 'kv_namespaces', 'ai', 'durable_objects']) {
    assert.equal(Object.hasOwn(config, key), false, `unexpected binding or ingress ${key}`);
  }
  assert.deepEqual(config.d1_databases, [{
    binding: 'UAT_DB',
    database_name: 'malipang-issue348-serial-uat',
    database_id: '00000000-0000-0000-0000-000000000000',
    migrations_dir: 'migrations-uat',
  }]);
  assert.deepEqual(config.vars, { ISSUE348_UAT_IDENTITY_ENABLED: 'false', ISSUE348_UAT_SEED_ENABLED: 'false', ISSUE348_UAT_OPEN_ENABLED: 'false', ISSUE348_UAT_D_REVIEW_ENABLED: 'false', ISSUE348_UAT_FAULTS_ENABLED: 'false',
    ISSUE348_UAT_RELEASE_ROUND_ENABLED: 'false',
    ISSUE348_UAT_ORIGIN_ENABLED: 'false', ISSUE348_UAT_VIEWS_ENABLED: 'false', ISSUE348_UAT_CUTOVER_START_ENABLED: 'false',
    ISSUE348_UAT_REPORT_STAGES_ENABLED:'false', ISSUE348_UAT_FINALIZE_ENABLED:'false',
    ISSUE348_UAT_PROVENANCE_ENABLED:'false', ISSUE348_UAT_ORIGIN_DISPATCH_ENABLED:'false',
    ISSUE348_UAT_B_RESERVATION_ENABLED:'false', ISSUE348_UAT_CANARY_SETUP_ENABLED:'false',
    ISSUE348_UAT_CANARY_DAILY_ENABLED:'false', ISSUE348_UAT_CANARY_DAILY_SEND_ENABLED:'false',
    ISSUE348_UAT_CANARY_DAILY_PROOF_ENABLED:'false', ISSUE348_UAT_CANARY_DAILY_RELEASE_ENABLED:'false', ISSUE348_UAT_CANARY_PROJECTION_PAUSE_ENABLED:'false', ISSUE348_UAT_CANARY_PROJECTION_SEND_ENABLED:'false', ISSUE348_UAT_CANARY_PROJECTION_RELEASE_ENABLED:'false', ISSUE348_UAT_CANARY_FINAL_ENABLED:'false', ISSUE348_UAT_CANARY_FINAL_CLOSE_ENABLED:'false', ISSUE348_UAT_CANARY_DUPLICATE_ENABLED:'false',
    ISSUE348_UAT_CANARY_UNDO_ENABLED:'false', ISSUE348_UAT_CANARY_UNDO_PAUSE_ENABLED:'false', ISSUE348_UAT_CANARY_UNDO_SEND_ENABLED:'false', ISSUE348_UAT_CANARY_UNDO_PROOF_ENABLED:'false', ISSUE348_UAT_CANARY_UNDO_RELEASE_ENABLED:'false', ISSUE348_UAT_CANARY_UNDO_FINAL_ENABLED:'false', ISSUE348_UAT_CANARY_UNDO_FINAL_CLOSE_ENABLED:'false', ISSUE348_UAT_ROUND_FENCE_ENABLED:'false', ISSUE348_UAT_B_ADOPTION_ENABLED:'false', ISSUE348_UAT_B_DAILY_SEND_ENABLED:'false', ISSUE348_UAT_B_DAILY_PROOF_ENABLED:'false', ISSUE348_UAT_B_DAILY_READY_ENABLED:'false', ISSUE348_UAT_B_PROJECTION_PAUSE_ENABLED:'false', ISSUE348_UAT_B_PROJECTION_SEND_ENABLED:'false', ISSUE348_UAT_B_PROJECTION_PROOF_ENABLED:'false', ISSUE348_UAT_B_PROJECTION_READY_ENABLED:'false', ISSUE348_UAT_B_FINAL_ENABLED:'false', ISSUE348_UAT_B_FINAL_CLOSE_ENABLED:'false', ISSUE348_UAT_C_RESERVATION_ENABLED:'false', ISSUE348_UAT_PARK_B_ENABLED:'false', ISSUE348_UAT_C_DAILY_PAUSE_ENABLED:'false', ISSUE348_UAT_C_DAILY_SEND_ENABLED:'false', ISSUE348_UAT_C_DAILY_PROOF_ENABLED:'false', ISSUE348_UAT_C_DAILY_READY_ENABLED:'false', ISSUE348_UAT_C_PROJECTION_PAUSE_ENABLED:'false', ISSUE348_UAT_C_PROJECTION_SEND_ENABLED:'false', ISSUE348_UAT_C_PROJECTION_PROOF_ENABLED:'false', ISSUE348_UAT_C_PROJECTION_READY_ENABLED:'false', ISSUE348_UAT_C_FINAL_ENABLED:'false', ISSUE348_UAT_ROUND_CLOSE_ENABLED:'false', ISSUE348_UAT_C_FINAL_CLOSE_ENABLED:'false' });
  assert.deepEqual(config.version_metadata, { binding: 'CF_VERSION_METADATA' });
});

test('the private UAT release route keeps the version, workbook and authentication guards', async t => {
  const inactive = await fixture(t);
  assert.equal((await inactive.call('/round-release')).status, 404);
  const version = '72727272-2727-4727-8272-727272727272';
  const {call} = await fixture(t,true,{
    ISSUE348_UAT_RELEASE_ROUND_ENABLED:'true',
    ISSUE348_UAT_D1_ID:databaseId,ISSUE348_UAT_SPREADSHEET_ID:spreadsheetId,
    ISSUE348_UAT_CUTOVER_TABS:JSON.stringify({rawId:1,detailId:2,rawViewId:3,detailViewId:4,
      legacyRawId:5,legacyDetailId:6,dailyId:7,legacyDailyId:8}),
    ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL:'test-uat@example.iam.gserviceaccount.com',
    ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64:'fixture-key-unused',CF_VERSION_METADATA:{id:version},ISSUE348_ROUND_READ_ENABLED:'true',
  });
  const request={version,body:JSON.stringify({action:'READ_ROUND_RESULT'})};
  assert.equal((await call('/round-release',{...request,authorization:''})).status,401);
  assert.equal((await (await call('/round-release',{...request,version:databaseId})).json()).error,'WORKER_VERSION_MISMATCH');
  assert.equal((await (await call('/round-release',{...request,bindingHash:'f'.repeat(64)})).json()).error,'BINDING_CONFLICT');
  assert.equal((await (await call('/round-release',{...request,body:'{"action":"RECONCILE"}'})).json()).error,'RELEASE_ROUND_INPUT_INVALID');
  const forwarded=await call('/round-release',request);
  assert.equal(forwarded.status,400);
  assert.equal((await forwarded.json()).servedVersion,version);
});

test('concurrent UAT identity claims have one winner and a recoverable durable receipt', async t => {
  const { db, call } = await fixture(t);
  assert.equal((await call(read)).status, 404);
  const responses = await Promise.all([call(claim), call(claim)]);
  assert.deepEqual(responses.map(response => response.status), [200, 200]);
  const results = await Promise.all(responses.map(response => response.json()));
  assert.deepEqual(results.map(x => x.state).sort(), ['EXISTING', 'FRESH']);
  assert.equal(results[0].roundId, results[1].roundId);
  assert.match(results[0].roundId, /^[0-9a-f-]{36}$/);
  // Discarding the initial response does not require another claim to recover.
  assert.deepEqual(await (await call(read)).json(), { state: 'EXISTING', roundId: results[0].roundId });
  assert.equal((await db.prepare('SELECT count(*) AS n FROM issue348_uat_round_identity').first()).n, 1);
});

test('UAT rejects a reused key with a different scope and mutations without authorization', async t => {
  const { db, call } = await fixture(t);
  assert.equal((await call(claim, { authorization: '' })).status, 401);
  assert.equal((await call(claim, { authorization: `Bearer ${'x'.repeat(43)}` })).status, 401);
  assert.equal((await call(claim, { key: '..' })).status, 400);
  assert.equal((await call(claim, { method: 'GET' })).status, 405);
  assert.equal((await call('/admin/stable-sync/normal-expense-pilot')).status, 404);
  assert.equal((await db.prepare('SELECT count(*) AS n FROM issue348_uat_round_identity').first()).n, 0);

  const original = await (await call(claim)).json();
  for (const path of [claim, read]) {
    const response = await call(path, { scopeHash: 'c'.repeat(64) });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: 'SCOPE_CONFLICT' });
  }
  assert.deepEqual(await (await call(read)).json(), { state: 'EXISTING', roundId: original.roundId });
});

test('a Worker bound to the wrong workbook does not create or disclose a round identity', async t => {
  const { db, call } = await fixture(t);
  for (const path of [claim, read]) {
    const response = await call(path, { bindingHash: 'f'.repeat(64) });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: 'BINDING_CONFLICT' });
  }
  assert.equal((await db.prepare('SELECT count(*) AS n FROM issue348_uat_round_identity').first()).n, 0);
});

test('the disabled UAT Worker does not claim an identity even with the right token', async t => {
  const { db, call } = await fixture(t, false);
  assert.equal((await call(claim)).status, 503);
  assert.equal((await db.prepare('SELECT count(*) AS n FROM issue348_uat_round_identity').first()).n, 0);
});

test('a fresh runner process recovers the first process identity from Workerd and D1', async t => {
  const { db, origin } = await fixture(t);
  const runner = fileURLToPath(new URL('../scripts/issue348-serial-uat-runner.mjs', import.meta.url));
  const run = promisify(execFile);
  const env = {
    ...process.env,
    ISSUE348_UAT_WORKER_ORIGIN: origin,
    ISSUE348_UAT_IDENTITY_TOKEN: token,
    ISSUE348_UAT_D1_ID: databaseId,
    ISSUE348_UAT_SPREADSHEET_ID: spreadsheetId,
    ISSUE348_UAT_RUN_ID: '8fcdcf21-6285-4f5e-a3b7-355d88ec50a4',
    ISSUE348_UAT_CASE: 'process-restart',
    ISSUE348_UAT_PLAN_SHA256: 'c'.repeat(64),
  };
  const first = JSON.parse((await run(process.execPath, [runner, 'CLAIM_IDENTITY'], { env, timeout: 5000 })).stdout);
  assert.equal(first.state, 'FRESH');
  const second = JSON.parse((await run(process.execPath, [runner, 'RECOVER_IDENTITY'], { env, timeout: 5000 })).stdout);
  assert.deepEqual(second, { state: 'EXISTING', roundId: first.roundId });
  assert.equal((await db.prepare('SELECT count(*) AS n FROM issue348_uat_round_identity').first()).n, 1);
});
