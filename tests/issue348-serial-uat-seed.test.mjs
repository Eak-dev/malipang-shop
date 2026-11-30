import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Miniflare } from 'miniflare';
import { buildSerialUatFixture } from '../scripts/issue348-serial-uat-fixture.mjs';
import { runSerialUatIdentity } from '../scripts/issue348-serial-uat-runner.mjs';
import { expenseSqlite } from './helpers/expense-sqlite.mjs';
import { migrationFiles, releaseSchemaOnly } from './helpers/migration-files.mjs';
import { workerBundle } from './helpers/issue348-uat-bundle.mjs';

const require = createRequire(import.meta.url);
const worker = () => require('../dist/uat/issue348-serial-uat.js').default;
const token = 's'.repeat(43);
const workbook = 'synthetic-workbook-for-348-tests';
const database = '97efa68a-24ad-4e56-bc98-f5120294edf7';
const runId = 'a3a7858f-c585-44c3-9e8a-95906baf3ca1';
const version = '79bed332-7366-4bb1-ab2b-041145673eb1';
const sourceNamespace = '4'.repeat(32);
const binding = createHash('sha256').update(JSON.stringify(['malipang-issue348-serial-uat-v1', database, workbook])).digest('hex');

async function scenario(t, caseId, ready = false) {
  const h = expenseSqlite();
  t.after(() => h.close());
  for (const file of ['0001_issue348_serial_uat_round_identity.sql', '0002_issue348_serial_uat_binding_guard.sql']) {
    h.sqlite.exec(readFileSync(new URL(`../migrations-uat/${file}`, import.meta.url), 'utf8'));
  }
  h.sqlite.prepare('INSERT INTO issue348_uat_binding_guard VALUES (1, ?)').run(binding);
  if (ready) {
    // Local-only readiness fixture. The Worker does not remove barriers.
    if (releaseSchemaOnly) {
      const release = new Set(migrationFiles({ draft: false }).map(({ name }) => name));
      for (const { name, url } of migrationFiles({ draft: true })) {
        if (!release.has(name)) h.sqlite.exec(readFileSync(url, 'utf8'));
      }
    }
    h.sqlite.exec('DROP TRIGGER continuous_daily_cutover_prepared; DROP TRIGGER serial_job_provenance_not_ready; DROP TRIGGER serial_source_provenance_not_ready');
    h.sqlite.prepare("INSERT INTO continuous_daily_cutovers VALUES(?,1,'legacy',2,'daily',3,'raw',4,'detail','claim',0,'ACTIVE','now','now')").run(workbook);
    h.sqlite.prepare("INSERT INTO serial_source_provenance_activation VALUES(1,?,?,'now')").run(workbook, sourceNamespace);
    h.sqlite.prepare("INSERT INTO serial_job_provenance_activation VALUES(1,?,'now')").run(workbook);
  }
  const { planSha256 } = await buildSerialUatFixture({ runId, caseId, month: '2026-11' });
  const runnerEnv = {
    ISSUE348_UAT_WORKER_ORIGIN: 'http://127.0.0.1', ISSUE348_UAT_IDENTITY_TOKEN: token,
    ISSUE348_UAT_D1_ID: database, ISSUE348_UAT_SPREADSHEET_ID: workbook, ISSUE348_UAT_RUN_ID: runId,
    ISSUE348_UAT_CASE: caseId, ISSUE348_UAT_MONTH: '2026-11', ISSUE348_UAT_PLAN_SHA256: planSha256,
    ISSUE348_UAT_WORKER_VERSION: version,
  };
  const workerEnv = { ...runnerEnv, UAT_DB: h.DB, CF_VERSION_METADATA: { id: version },
    ISSUE348_UAT_IDENTITY_ENABLED: 'true', ISSUE348_UAT_SEED_ENABLED: 'true' };
  const fetch = (url, options) => worker().fetch(new Request(url, options), workerEnv);
  await runSerialUatIdentity('CLAIM_IDENTITY', runnerEnv, fetch);
  return { ...h, runnerEnv, workerEnv, fetch };
}

test('seed creates the canonical expense, detail and positively tagged outbox once per role', async t => {
  const h = await scenario(t, 'many-detail', true);
  const first = await runSerialUatIdentity('SEED_FIXTURE', h.runnerEnv, h.fetch);
  const second = await runSerialUatIdentity('SEED_FIXTURE', h.runnerEnv, h.fetch);
  assert.deepEqual(second, first);
  assert.deepEqual(first.members.map(({ role }) => role), ['A', 'B', 'C']);
  assert.match(first.members[1].jobId, /^[0-9a-f-]{36}$/);
  assert.equal(h.sqlite.prepare("SELECT COUNT(*) AS n FROM expense_events WHERE status='CONFIRMED'").get().n, 3);
  assert.equal(h.sqlite.prepare("SELECT COUNT(*) AS n FROM sync_jobs WHERE status='PENDING' AND serial_provenance_version=1 AND serial_lease_generation=0").get().n, 3);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM expense_document_items').get().n, 14);
  assert.equal(h.sqlite.prepare("SELECT COUNT(*) AS n FROM expense_audit_log WHERE action='CONFIRM'").get().n, 3);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM stable_workbook_claims').get().n, 0);
});

test('a stale Worker version, changed fixture or closed provenance gate cannot seed', async t => {
  const h = await scenario(t, 'success');
  await assert.rejects(runSerialUatIdentity('SEED_FIXTURE', h.runnerEnv, h.fetch), /SEED_NOT_READY/);
  await assert.rejects(runSerialUatIdentity('SEED_FIXTURE', { ...h.runnerEnv, ISSUE348_UAT_WORKER_VERSION: database }, h.fetch), /WORKER_VERSION_MISMATCH/);
  await assert.rejects(runSerialUatIdentity('SEED_FIXTURE', { ...h.runnerEnv, ISSUE348_UAT_MONTH: '2026-12' }, h.fetch), /INPUT_INVALID/);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM expense_events').get().n, 0);
});

test('missing source birth guard fails before a seed write and can be retried when restored', async t => {
  const h = await scenario(t, 'success', true);
  const trigger = h.sqlite.prepare("SELECT sql FROM sqlite_master WHERE name='serial_source_job_birth_guard'").get().sql;
  h.sqlite.exec('DROP TRIGGER serial_source_job_birth_guard');
  await assert.rejects(runSerialUatIdentity('SEED_FIXTURE', h.runnerEnv, h.fetch), /SEED_NOT_READY/);
  for (const table of ['expense_events', 'expense_audit_log', 'sync_jobs']) {
    assert.equal(h.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0);
  }
  h.sqlite.exec(trigger);
  await runSerialUatIdentity('SEED_FIXTURE', h.runnerEnv, h.fetch);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_jobs WHERE serial_provenance_version=1').get().n, 3);
});

test('drift between eligibility and outbox insertion rolls back an unproven job', async t => {
  const h = await scenario(t, 'success', true);
  const trigger = h.sqlite.prepare("SELECT sql FROM sqlite_master WHERE name='serial_source_job_birth_guard'").get().sql;
  let changed = false;
  const dropBeforeOutbox = statement => {
    if (!changed && /^INSERT INTO sync_jobs\(/.test(statement.sql)) {
      changed = true;
      h.sqlite.exec('DROP TRIGGER serial_source_job_birth_guard');
    }
  };
  const batch = h.DB.batch.bind(h.DB);
  h.DB.batch = statements => { statements.forEach(dropBeforeOutbox); return batch(statements); };
  const prepare = h.DB.prepare.bind(h.DB);
  h.DB.prepare = sql => {
    const statement = prepare(sql), run = statement.run.bind(statement);
    statement.run = () => { dropBeforeOutbox(statement); return run(); };
    return statement;
  };
  await assert.rejects(runSerialUatIdentity('SEED_FIXTURE', h.runnerEnv, h.fetch), /SEED_UNVERIFIED/);
  assert.equal(changed, true);
  assert.equal(h.sqlite.prepare("SELECT status FROM expense_events").get().status, 'WAITING_CONFIRM');
  assert.equal(h.sqlite.prepare("SELECT COUNT(*) AS n FROM expense_audit_log WHERE action='CONFIRM'").get().n, 0);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_jobs').get().n, 0);
  h.sqlite.exec(trigger);
  await runSerialUatIdentity('SEED_FIXTURE', h.runnerEnv, h.fetch);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_jobs WHERE serial_provenance_version=1').get().n, 3);
});

test('a named trigger without a positive source record cannot commit a draft and can be restored', async t => {
  const h = await scenario(t, 'success', true);
  const trigger = h.sqlite.prepare("SELECT sql FROM sqlite_master WHERE name='continuous_daily_record_post_cutover'").get().sql;
  h.sqlite.exec(`DROP TRIGGER continuous_daily_record_post_cutover;
    CREATE TRIGGER continuous_daily_record_post_cutover AFTER INSERT ON expense_events BEGIN SELECT 1; END`);
  await assert.rejects(runSerialUatIdentity('SEED_FIXTURE', h.runnerEnv, h.fetch), /SEED_UNVERIFIED/);
  for (const table of ['expense_events', 'expense_audit_log', 'sync_jobs']) {
    assert.equal(h.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0);
  }
  h.sqlite.exec('DROP TRIGGER continuous_daily_record_post_cutover');
  h.sqlite.exec(trigger);
  await runSerialUatIdentity('SEED_FIXTURE', h.runnerEnv, h.fetch);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_jobs WHERE serial_provenance_version=1').get().n, 3);
});

test('seed replay refuses a DETAIL that no longer matches the fixture', async t => {
  const h = await scenario(t, 'many-detail', true);
  const { members } = await runSerialUatIdentity('SEED_FIXTURE', h.runnerEnv, h.fetch);
  h.sqlite.prepare('UPDATE expense_document_items SET discount_satang=100 WHERE expense_id=?').run(members[1].expenseId);
  await assert.rejects(runSerialUatIdentity('SEED_FIXTURE', h.runnerEnv, h.fetch), /SEED_UNVERIFIED/);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_jobs').get().n, 3);
});

test('an opening round after readiness prevents seed writes in their D1 transaction', async t => {
  const h = await scenario(t, 'success', true);
  const { roundId } = await runSerialUatIdentity('RECOVER_IDENTITY', h.runnerEnv, h.fetch);
  const batch = h.DB.batch.bind(h.DB);
  let opened = false;
  h.DB.batch = statements => {
    if (!opened && statements.some(statement => /^INSERT INTO expense_events\(/.test(statement.sql))) {
      opened = true;
      h.sqlite.prepare("INSERT INTO serial_pilot_rounds VALUES(?,NULL,0,'PREPARING','now',NULL,NULL)").run(roundId);
    }
    return batch(statements);
  };
  await assert.rejects(runSerialUatIdentity('SEED_FIXTURE', h.runnerEnv, h.fetch), /SEED_UNVERIFIED/);
  assert.equal(opened, true);
  for (const table of ['expense_events', 'expense_audit_log', 'sync_jobs']) {
    assert.equal(h.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0);
  }
});

test('lost seed response is recovered by a retry on the same identity without creating a second B', async t => {
  const h = await scenario(t, 'success', true);
  let receipt;
  const loseB = async (url, options) => {
    const response = await h.fetch(url, options);
    if (url.endsWith('/round-fixture/seed') && options.headers['x-uat-role'] === 'B') {
      assert.equal(response.status, 200);
      receipt = (await response.json()).member;
      throw Error('response lost after B committed');
    }
    return response;
  };
  await assert.rejects(runSerialUatIdentity('SEED_FIXTURE', h.runnerEnv, loseB), /SEED_UNVERIFIED/);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_jobs').get().n, 2);
  const result = await runSerialUatIdentity('SEED_FIXTURE', h.runnerEnv, h.fetch);
  assert.deepEqual(result.members[1], receipt);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_jobs').get().n, 3);
  assert.equal(h.sqlite.prepare("SELECT COUNT(*) AS n FROM expense_audit_log WHERE action='CONFIRM'").get().n, 3);
});

test('two coordinators cannot create two drafts, confirmation audits, or outbox jobs for the same run', async t => {
  const h = await scenario(t, 'many-detail', true);
  const results = await Promise.all([1, 2].map(() => runSerialUatIdentity('SEED_FIXTURE', h.runnerEnv, h.fetch)));
  assert.deepEqual(results[0], results[1]);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_jobs').get().n, 3);
  assert.equal(h.sqlite.prepare("SELECT COUNT(*) AS n FROM expense_audit_log WHERE action='CONFIRM'").get().n, 3);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM expense_document_items').get().n, 14);
});

test('seed refuses an incorrect D1 pin or disabled seed flag before any expense is added', async t => {
  const h = await scenario(t, 'success', true);
  const trySeed = () => runSerialUatIdentity('SEED_FIXTURE', h.runnerEnv, h.fetch);
  h.workerEnv.ISSUE348_UAT_SEED_ENABLED = 'false';
  await assert.rejects(trySeed(), /SEED_NOT_READY/);
  h.workerEnv.ISSUE348_UAT_SEED_ENABLED = 'true';
  h.workerEnv.ISSUE348_UAT_D1_ID = version;
  await assert.rejects(trySeed(), /BINDING_CONFLICT/);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM expense_events').get().n, 0);
});

test('the actual Worker bundle seeds a many-detail case using the Workerd D1 binding', async t => {
  const h = await scenario(t, 'many-detail', true);
  const directory = mkdtempSync(join(tmpdir(), 'issue348-seed-d1-'));
  const fixture = join(directory, 'fixture.sqlite');
  const { UAT_DB: ignored, ...bindings } = h.workerEnv;
  const options = { modules: true, script: workerBundle(), compatibilityDate: '2026-07-20',
    d1Databases: { UAT_DB: 'seed-d1' }, d1Persist: directory, bindings };
  let miniflare = new Miniflare(options);
  t.after(async () => {
    await miniflare.dispose();
    rmSync(directory, { recursive: true, force: true });
  });
  h.sqlite.exec(`VACUUM INTO '${fixture.replaceAll("'", "''")}'`);
  await (await miniflare.getD1Database('UAT_DB')).prepare('SELECT 1').first();
  await miniflare.dispose();
  const storage = join(directory, 'miniflare-D1DatabaseObject');
  const dbFile = readdirSync(storage).find(file => file.endsWith('.sqlite'));
  assert.ok(dbFile);
  for (const suffix of ['-wal', '-shm']) rmSync(join(storage, dbFile + suffix), { force: true });
  copyFileSync(fixture, join(storage, dbFile));
  miniflare = new Miniflare(options);
  const dispatch = (url, request) => miniflare.dispatchFetch(url, request);
  const seeded = await runSerialUatIdentity('SEED_FIXTURE', h.runnerEnv, dispatch);
  assert.deepEqual(await runSerialUatIdentity('SEED_FIXTURE', h.runnerEnv, dispatch), seeded);
  const db = await miniflare.getD1Database('UAT_DB');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM expense_document_items').first()).n, 14);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM sync_jobs WHERE serial_provenance_version=1').first()).n, 3);
});
