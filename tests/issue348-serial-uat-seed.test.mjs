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

async function scenario(t, caseId, ready = false, month = '2026-11') {
  const h = expenseSqlite();
  t.after(() => h.close());
  for (const file of ['0001_issue348_serial_uat_round_identity.sql', '0002_issue348_serial_uat_binding_guard.sql',
    '0003_issue348_uat_origin_approval.sql']) {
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
    const cutoverTrigger = h.sqlite.prepare("SELECT sql FROM sqlite_master WHERE name='continuous_daily_cutover_prepared'").get().sql;
    h.sqlite.exec('DROP TRIGGER continuous_daily_cutover_prepared; DROP TRIGGER serial_job_provenance_not_ready; DROP TRIGGER serial_source_provenance_not_ready');
    h.sqlite.prepare("INSERT INTO continuous_daily_cutovers VALUES(?,1,'legacy',2,'daily',3,'raw',4,'detail','claim',0,'ACTIVE','now','now')").run(workbook);
    h.sqlite.prepare("INSERT INTO serial_source_provenance_activation VALUES(1,?,?,'now')").run(workbook, sourceNamespace);
    h.sqlite.prepare("INSERT INTO serial_job_provenance_activation VALUES(1,?,'now')").run(workbook);
    h.sqlite.exec(cutoverTrigger);
  }
  const { planSha256 } = await buildSerialUatFixture({ runId, caseId, month });
  const runnerEnv = {
    ISSUE348_UAT_WORKER_ORIGIN: 'http://127.0.0.1', ISSUE348_UAT_IDENTITY_TOKEN: token,
    ISSUE348_UAT_D1_ID: database, ISSUE348_UAT_SPREADSHEET_ID: workbook, ISSUE348_UAT_RUN_ID: runId,
    ISSUE348_UAT_CASE: caseId, ISSUE348_UAT_MONTH: month, ISSUE348_UAT_PLAN_SHA256: planSha256,
    ISSUE348_UAT_WORKER_VERSION: version,
  };
  const workerEnv = { ...runnerEnv, UAT_DB: h.DB, CF_VERSION_METADATA: { id: version },
    ISSUE348_UAT_IDENTITY_ENABLED: 'true', ISSUE348_UAT_SEED_ENABLED: 'true' };
  const fetch = (url, options) => worker().fetch(new Request(url, options), workerEnv);
  await runSerialUatIdentity('CLAIM_IDENTITY', runnerEnv, fetch);
  return { ...h, runnerEnv, workerEnv, fetch };
}

test('origin dispatch is closed by default and rejects a seeded fixture without the exact dispatch grant',async t=>{
  const h=await scenario(t,'success',true);
  const seeded=await runSerialUatIdentity('SEED_FIXTURE',h.runnerEnv,h.fetch);
  for(const enabled of ['false','true']){
    h.workerEnv.ISSUE348_UAT_ORIGIN_DISPATCH_ENABLED=enabled;
    await assert.rejects(runSerialUatIdentity('DISPATCH_ORIGIN',h.runnerEnv,h.fetch),/ORIGIN_DISPATCH_NOT_READY/);
  }
  assert.equal(h.sqlite.prepare("SELECT count(*) AS n FROM sync_jobs WHERE status='PENDING' AND attempt_count=0").get().n,seeded.members.length);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS n FROM stable_workbook_claims").get().n,0);
});

async function withOriginEvidence(t, { openEnabled = true, settledRole = 'A', extraSource = false, caseId = 'success',
  beforeProof, settled = true } = {}) {
  const month = new Date(Date.now() + 7 * 60 * 60_000).toISOString().slice(0, 7);
  const h = await scenario(t, caseId, true, month);
  const { members, roundId } = await runSerialUatIdentity('SEED_FIXTURE', h.runnerEnv, h.fetch);
  if (extraSource) {
    h.sqlite.prepare(`INSERT INTO expense_events(expense_id,message_id,line_user_id,description,amount_satang,payment_key,source_wallet,
      category,transaction_date,status,created_at) VALUES('extra','extra-msg','synthetic','extra',123,'transfer','SHOP_BANK','ingredients',?,'CONFIRMED','now')`)
      .run(`${month}-15`);
  }
  beforeProof?.(h.sqlite, members);
  const { expenseId, jobId } = members.find(row => row.role === settledRole);
  const { trace_id: traceId } = h.sqlite.prepare('SELECT trace_id FROM sync_jobs WHERE job_id=?').get(jobId);
  const time = '2000-01-01T00:01:00.000Z', claim = 'synthetic-uat-origin', sourceDigest = 'a'.repeat(64);
  const preimageDigest = 'b'.repeat(64), marker = `INSERT_${'1'.repeat(32)}`;
  h.sqlite.prepare(`INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,notice_stamp,notice_identity,created_at,updated_at,phase,review_reason)
    VALUES(?,?,'REVIEW','stamp','identity',?,?,'OPERATION','INSERT_DAILY_SNAPSHOT_UNVERIFIED')`).run(workbook, claim, time, time);
  h.sqlite.prepare("INSERT INTO stable_projection_writes VALUES(?, 'EXPENSE',?,'DAILY',2,'daily',1,?,?,'IN_FLIGHT',?)")
    .run(workbook, expenseId, sourceDigest, claim, time);
  h.sqlite.prepare('INSERT INTO atomic_daily_marker_reservations VALUES(?,2,?,?,1,?,?)').run(workbook, marker, expenseId, claim, time);
  h.sqlite.prepare(`INSERT INTO continuous_daily_write_evidence VALUES(?,?,2,'daily',1,?,?,?,5,8,29,?,?,?)`)
    .run(workbook, expenseId, sourceDigest, claim, marker, 'c'.repeat(64), 'd'.repeat(64), time);
  if (settled) {
    h.sqlite.prepare("UPDATE stable_projection_writes SET state='VERIFIED' WHERE operation_token=?").run(claim);
    h.sqlite.prepare("INSERT INTO stable_expense_projection_preimages VALUES(?, 'EXPENSE',?,'DAILY',2,'daily',1,?,29,?,?)")
      .run(workbook, expenseId, sourceDigest, preimageDigest, time);
  }
  const { updated_at: updatedAt } = h.sqlite.prepare(`UPDATE sync_jobs SET status='REVIEW',attempt_count=1,last_error='STABLE_SYNC_REVIEW',
    updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE job_id=? RETURNING updated_at`).get(jobId);
  h.sqlite.prepare(`INSERT INTO failed_jobs(id,queue_name,trace_id,job_key,payload_json,error,status,attempt_count,created_at,updated_at)
    VALUES('synthetic-origin','malipang-jobs',?,?,?,'Error: STABLE_JOB_HOLD_UNCERTAIN','OPEN',1,?,?)`)
    .run(traceId, `EXPENSE:${expenseId}:1`, JSON.stringify({ kind: 'SHEETS_SYNC', entityType: 'EXPENSE', entityKey: expenseId, entityVersion: 1, traceId }), updatedAt, updatedAt);
  h.sqlite.exec("DROP TRIGGER serial_pilot_fence_not_ready; INSERT INTO serial_pilot_round_fence_activation VALUES(1,'2000-01-01T00:00:00.000Z')");
  const { readFailedDailyIncidentEvidence, failedDailyIncidentFingerprint } = require('../dist/admin/exact-daily-proof-evidence.js');
  const evidence = await readFailedDailyIncidentEvidence({ DB: h.DB, GOOGLE_SPREADSHEET_ID: workbook });
  assert.equal(evidence?.job_id, jobId);
  const fingerprint = await failedDailyIncidentFingerprint(evidence);
  Object.assign(h.runnerEnv, { ISSUE348_UAT_ORIGIN_FINGERPRINT: fingerprint, ISSUE348_UAT_ORIGIN_PREIMAGE_DIGEST: preimageDigest });
  h.workerEnv.ISSUE348_UAT_OPEN_ENABLED = String(openEnabled);
  return { ...h, roundId, members, fingerprint, evidence };
}

function allowOriginProvider(h, changes = {}) {
  const writer = 'synthetic@isolated-348.iam.gserviceaccount.com';
  Object.assign(h.workerEnv, { ISSUE348_UAT_ORIGIN_ENABLED: 'true', ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL: writer,
    ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64: 'synthetic-test-only',
  });
  const writerDigest = createHash('sha256').update(JSON.stringify(['malipang-issue348-serial-uat-v1', 'origin-writer', writer])).digest('hex');
  const approval = { version, writerDigest, proof: 'e'.repeat(64), expiresAt: new Date(Date.now() + 60_000).toISOString(), ...changes };
  h.sqlite.prepare(`INSERT INTO issue348_uat_origin_approvals(worker_version,binding_sha256,writer_sha256,isolation_evidence_sha256,expires_at)
    VALUES(?,?,?,?,?)`).run(approval.version, binding, approval.writerDigest, approval.proof, approval.expiresAt);
}

function mockOriginProvider(t, h, afterNotice, afterOAuth) {
  const source = require('../dist/sheets/stable-expense-source.js');
  const route = require('../dist/sheets/continuous-daily-route.js');
  const notice = require('../dist/sheets/stable-edit-notice.js');
  const auth = require('../dist/sheets/google-auth.js');
  const proof = require('../dist/sheets/exact-daily-provider-proof.js');
  const row = Array(29).fill(null);
  t.mock.method(source, 'readObservedDailyIncidentSource', async () => ({ revision: h.evidence.source_revision, digest: h.evidence.source_digest }));
  t.mock.method(route, 'assertContinuousDailyActivated', async () => ({ sheet: 'daily', sheetId: 2 }));
  const oauth = t.mock.method(auth,'createGoogleOAuthLease', async () => {
    afterOAuth?.();
    return {tokenFor(){return 'synthetic';}};
  });
  t.mock.method(notice, 'stableNoticeStyleFingerprint', async (env, _identity, _state, _stamp, _budget, _strict, noticeSheet) => {
    assert.equal(env.GOOGLE_SPREADSHEET_ID, workbook);
    assert.equal(env.DB, h.DB);
    assert.equal(noticeSheet, 1);
    afterNotice?.();
    return 'style';
  });
  const provider = t.mock.method(proof, 'proveDailyProviderPostimage', async () => ({ snapshot: { formula: [[], [], [], [], row] } }));
  const preimageDigest = createHash('sha256').update(JSON.stringify(row)).digest('hex');
  h.runnerEnv.ISSUE348_UAT_ORIGIN_PREIMAGE_DIGEST = preimageDigest;
  return { provider, preimageDigest, oauth };
}

test('origin inspection reads the exact A receipt without provider access or settlement authority', async t => {
  const h = await withOriginEvidence(t);
  assert.deepEqual(await runSerialUatIdentity('INSPECT_ORIGIN', h.runnerEnv, h.fetch), {
    roundId: h.roundId, state: 'VERIFIED', fingerprint: h.fingerprint, preimageDigest: 'b'.repeat(64),
  });
  const other = await withOriginEvidence(t, { settledRole: 'B' });
  await assert.rejects(runSerialUatIdentity('INSPECT_ORIGIN', other.runnerEnv, other.fetch), /ORIGIN_UNVERIFIED/);
});

test('origin checks deployment authority before reading Google and matches the fixture A', async t => {
  const h = await withOriginEvidence(t, { settled: false });
  const { provider, preimageDigest } = mockOriginProvider(t, h);
  await assert.rejects(runSerialUatIdentity('PROBE_ORIGIN', h.runnerEnv, h.fetch), /ORIGIN_NOT_READY/);
  allowOriginProvider(h, { writerDigest: 'd'.repeat(64), proof: 'a'.repeat(64) });
  await assert.rejects(runSerialUatIdentity('PROBE_ORIGIN', h.runnerEnv, h.fetch), /ORIGIN_NOT_READY/);
  allowOriginProvider(h, { expiresAt: '2000-01-01T00:00:00.000Z', proof: 'b'.repeat(64) });
  await assert.rejects(runSerialUatIdentity('PROBE_ORIGIN', h.runnerEnv, h.fetch), /ORIGIN_NOT_READY/);
  assert.equal(provider.mock.callCount(), 0);
  allowOriginProvider(h);
  assert.deepEqual(await runSerialUatIdentity('PROBE_ORIGIN', h.runnerEnv, h.fetch), {
    roundId: h.roundId, state: 'MATCHED', fingerprint: h.fingerprint, preimageDigest,
  });
  assert.equal(provider.mock.callCount(), 1);
  assert.equal(h.sqlite.prepare('SELECT state FROM stable_projection_writes').get().state, 'IN_FLIGHT');
});

test('the scoped A reader stops before Sheets if its grant is revoked while obtaining OAuth', async t => {
  const h = await withOriginEvidence(t, { settled: false });
  let notices=0;
  const { provider, oauth } = mockOriginProvider(t, h, () => {notices++;}, () => {
    h.sqlite.prepare("UPDATE issue348_uat_origin_approvals SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE worker_version=?").run(version);
  });
  allowOriginProvider(h);
  await assert.rejects(runSerialUatIdentity('PROBE_ORIGIN', h.runnerEnv, h.fetch), /ORIGIN_UNVERIFIED/);
  assert.equal(oauth.mock.callCount(),1);
  assert.equal(notices,0);
  assert.equal(provider.mock.callCount(),0);
});

test('lost SETTLE acknowledgement reads the exact receipt, retains A and supplies OPEN', async t => {
  const h = await withOriginEvidence(t, { settled: false });
  const { provider, preimageDigest } = mockOriginProvider(t, h);
  allowOriginProvider(h);
  const paths = [];
  const lostReply = async (url, options) => {
    const path = new URL(url).pathname;
    paths.push(path);
    const response = await h.fetch(url, options);
    if (path === '/round-origin/settle') {
      assert.equal(response.status, 200);
      h.workerEnv.ISSUE348_UAT_ORIGIN_ENABLED = 'false';
      throw Error('synthetic lost settlement reply after commit');
    }
    return response;
  };
  assert.deepEqual(await runSerialUatIdentity('SETTLE_ORIGIN', h.runnerEnv, lostReply), {
    roundId: h.roundId, state: 'VERIFIED', fingerprint: h.fingerprint, preimageDigest,
  });
  assert.deepEqual(paths, ['/round-identity/read', '/round-origin/settle', '/round-origin/inspect']);
  assert.equal(provider.mock.callCount(), 1);
  assert.equal(h.sqlite.prepare('SELECT state FROM stable_workbook_claims').get().state, 'REVIEW');
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM stable_expense_projection_preimages').get().n, 1);
  assert.equal((await runSerialUatIdentity('OPEN_ROUND', h.runnerEnv, h.fetch)).roundId, h.roundId);
});

test('an in-flight settlement is never redispatched by recovery', async t => {
  const h = await withOriginEvidence(t, { settled: false });
  const { provider, preimageDigest } = mockOriginProvider(t, h);
  allowOriginProvider(h);
  const paths = [];
  let finishOriginal;
  const delayed = async (url, options) => {
    const path = new URL(url).pathname;
    paths.push(path);
    if (path !== '/round-origin/settle') return h.fetch(url, options);
    finishOriginal = () => h.fetch(url, options);
    throw Error('synthetic interruption while the original request is in flight');
  };
  await assert.rejects(runSerialUatIdentity('SETTLE_ORIGIN', h.runnerEnv, delayed), /SETTLEMENT_UNKNOWN/);
  assert.deepEqual(paths, ['/round-identity/read', '/round-origin/settle', '/round-origin/inspect']);
  await assert.rejects(runSerialUatIdentity('RECOVER_SETTLE', h.runnerEnv, h.fetch), /SETTLEMENT_UNKNOWN/);
  assert.equal(provider.mock.callCount(), 0);
  assert.equal((await finishOriginal()).status, 200);
  assert.deepEqual(await runSerialUatIdentity('RECOVER_SETTLE', h.runnerEnv, h.fetch), {
    roundId: h.roundId, state: 'VERIFIED', fingerprint: h.fingerprint, preimageDigest,
  });
  assert.equal(provider.mock.callCount(), 1);
});

test('D1 time prevents provider access even when the Worker clock is behind', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() - 120_000 });
  const h = await withOriginEvidence(t, { settled: false });
  const { provider } = mockOriginProvider(t, h);
  allowOriginProvider(h);
  await assert.rejects(runSerialUatIdentity('PROBE_ORIGIN', h.runnerEnv, h.fetch), /ORIGIN_NOT_READY/);
  assert.equal(provider.mock.callCount(), 0);
});

test('replacing the Worker requires approval of its new version before provider access', async t => {
  const h = await withOriginEvidence(t, { settled: false });
  const { provider } = mockOriginProvider(t, h);
  allowOriginProvider(h);
  h.workerEnv.CF_VERSION_METADATA = { id: database };
  const runner = { ...h.runnerEnv, ISSUE348_UAT_WORKER_VERSION: database };
  await assert.rejects(runSerialUatIdentity('PROBE_ORIGIN', runner, h.fetch), /ORIGIN_NOT_READY/);
  assert.equal(provider.mock.callCount(), 0);
});

test('revoking origin approval during the notice read stops the next Sheets proof', async t => {
  const h = await withOriginEvidence(t, { settled: false });
  const { provider } = mockOriginProvider(t, h, () => {
    h.sqlite.prepare("UPDATE issue348_uat_origin_approvals SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE worker_version=?").run(version);
  });
  allowOriginProvider(h);
  await assert.rejects(runSerialUatIdentity('PROBE_ORIGIN', h.runnerEnv, h.fetch), /ORIGIN_UNVERIFIED/);
  assert.equal(provider.mock.callCount(), 0);
});

test('revoking the approval before D1 commits leaves the original A held', async t => {
  const h = await withOriginEvidence(t, { settled: false });
  const { provider } = mockOriginProvider(t, h);
  allowOriginProvider(h);
  const batch = h.DB.batch.bind(h.DB);
  h.DB.batch = statements => {
    if (statements.some(s => s.sql.includes("UPDATE stable_projection_writes SET state='VERIFIED'"))) {
      h.sqlite.prepare("UPDATE issue348_uat_origin_approvals SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE worker_version=?").run(version);
    }
    return batch(statements);
  };
  await assert.rejects(runSerialUatIdentity('SETTLE_ORIGIN', h.runnerEnv, h.fetch), /SETTLEMENT_UNKNOWN/);
  assert.equal(provider.mock.callCount(), 1);
  assert.equal(h.sqlite.prepare('SELECT state FROM stable_projection_writes').get().state, 'IN_FLIGHT');
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM stable_expense_projection_preimages').get().n, 0);
  assert.equal(h.sqlite.prepare('SELECT state FROM stable_workbook_claims').get().state, 'REVIEW');
});

test('opening a UAT round seals exactly the eligible B and C against the verified held A', async t => {
  const h = await withOriginEvidence(t);
  const result = await runSerialUatIdentity('OPEN_ROUND', h.runnerEnv, h.fetch);
  assert.deepEqual(result, { state: 'OPEN', roundId: h.roundId, members: h.members.slice(1) });
  assert.deepEqual(h.sqlite.prepare('SELECT job_id FROM serial_pilot_round_items ORDER BY ordinal').all().map(row => row.job_id),
    h.members.slice(1).map(row => row.jobId));
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM admin_audit').get().n, 0);
  assert.equal(h.sqlite.prepare('SELECT state FROM stable_workbook_claims').get().state, 'REVIEW');
});

test('opening refuses disabled mutations, a wrong preimage, or an incident from B', async t => {
  const h = await withOriginEvidence(t, { openEnabled: false });
  await assert.rejects(runSerialUatIdentity('OPEN_ROUND', h.runnerEnv, h.fetch), /OPEN_NOT_READY/);
  h.workerEnv.ISSUE348_UAT_OPEN_ENABLED = 'true';
  const wrong = { ...h.runnerEnv, ISSUE348_UAT_ORIGIN_PREIMAGE_DIGEST: '0'.repeat(64) };
  await assert.rejects(runSerialUatIdentity('OPEN_ROUND', wrong, h.fetch), /ORIGIN_UNVERIFIED/);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM serial_pilot_rounds').get().n, 0);
  const other = await withOriginEvidence(t, { settledRole: 'B' });
  await assert.rejects(runSerialUatIdentity('OPEN_ROUND', other.runnerEnv, other.fetch), /ORIGIN_UNVERIFIED/);
  assert.equal(other.sqlite.prepare('SELECT COUNT(*) AS n FROM serial_pilot_rounds').get().n, 0);
});

test('opening refuses an edited source or DETAIL even with a current verified fingerprint for A', async t => {
  const driftCases = [
    (db, expenseId) => db.prepare('UPDATE expense_events SET amount_satang=77777 WHERE expense_id=?').run(expenseId),
    (db, expenseId) => db.prepare('UPDATE expense_document_items SET discount_satang=100 WHERE expense_id=?').run(expenseId),
  ];
  for (const change of driftCases) {
    const h = await withOriginEvidence(t, { caseId: 'many-detail', beforeProof: (db, members) => change(db, members[1].expenseId) });
    await assert.rejects(runSerialUatIdentity('OPEN_ROUND', h.runnerEnv, h.fetch), /OPEN_UNKNOWN/);
    assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM serial_pilot_rounds').get().n, 0);
  }
});

test('a repeated OPEN cannot accept a different preimage while recovery still reads the sealed snapshot', async t => {
  const h = await withOriginEvidence(t);
  const receipt = await runSerialUatIdentity('OPEN_ROUND', h.runnerEnv, h.fetch);
  const wrong = { ...h.runnerEnv, ISSUE348_UAT_ORIGIN_PREIMAGE_DIGEST: '0'.repeat(64) };
  const paths = [];
  await assert.rejects(runSerialUatIdentity('OPEN_ROUND', wrong, (url, options) => {
    paths.push(new URL(url).pathname);
    return h.fetch(url, options);
  }), /ORIGIN_UNVERIFIED/);
  assert.deepEqual(paths, ['/round-identity/read', '/round-control/open']);
  await assert.rejects(runSerialUatIdentity('OPEN_ROUND', wrong, async (url, options) => {
    const response = await h.fetch(url, options);
    if (url.endsWith('/round-control/open')) {
      assert.equal(response.status, 409);
      throw Error('synthetic loss of the rejection response');
    }
    return response;
  }), /ORIGIN_UNVERIFIED/);
  assert.deepEqual(await runSerialUatIdentity('RECOVER_OPEN', wrong, h.fetch), receipt);
});

test('seed preserves A/B/C queue order when all three requests see the same clock instant', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-01T00:00:01.000Z') });
  const h = await scenario(t, 'success', true);
  const result = await runSerialUatIdentity('SEED_FIXTURE', h.runnerEnv, h.fetch);
  const jobs = h.sqlite.prepare('SELECT job_id,updated_at FROM sync_jobs ORDER BY updated_at,entity_key').all();
  assert.deepEqual(jobs.map(row => row.job_id), result.members.map(member => member.jobId));
  assert.equal(new Set(jobs.map(row => row.updated_at)).size, jobs.length);
});

test('opening aborts if another fixture adds an eligible job after the Worker has read A', async t => {
  const h = await withOriginEvidence(t, { extraSource: true });
  const batch = h.DB.batch.bind(h.DB);
  const revision = h.sqlite.prepare('SELECT revision FROM stable_source_revision').get().revision;
  let raced = false;
  h.DB.batch = statements => {
    if (!raced && statements.some(statement => statement.sql.includes('INSERT INTO serial_pilot_rounds'))) {
      raced = true;
      h.sqlite.prepare(`INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,updated_at)
        VALUES('aaaaaaaa-0000-4000-8000-000000000000','EXPENSE','extra',1,'extra-trace','PENDING','now')`).run();
    }
    return batch(statements);
  };
  await assert.rejects(runSerialUatIdentity('OPEN_ROUND', h.runnerEnv, h.fetch), /OPEN_UNKNOWN/);
  assert.equal(raced, true);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS n FROM sync_jobs WHERE entity_key='extra'").get().n, 1);
  assert.equal(h.sqlite.prepare('SELECT revision FROM stable_source_revision').get().revision, revision);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM serial_pilot_rounds').get().n, 0);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM serial_pilot_round_items').get().n, 0);
});

test('an empty read while the original OPEN is in flight does not dispatch another OPEN', async t => {
  const h = await withOriginEvidence(t);
  const paths = [];
  let finish;
  const interrupted = async (url, options) => {
    const path = new URL(url).pathname;
    paths.push(path);
    if (path !== '/round-control/open') return h.fetch(url, options);
    finish = () => h.fetch(url, options);
    throw Error('synthetic lost response before the opening batch was committed');
  };
  await assert.rejects(runSerialUatIdentity('OPEN_ROUND', h.runnerEnv, interrupted), /OPEN_UNKNOWN/);
  assert.deepEqual(paths, ['/round-identity/read', '/round-control/open', '/round-control/read']);
  await assert.rejects(runSerialUatIdentity('RECOVER_OPEN', h.runnerEnv, h.fetch), /OPEN_UNKNOWN/);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM serial_pilot_rounds').get().n, 0);
  assert.equal((await finish()).status, 200);
  assert.equal((await runSerialUatIdentity('RECOVER_OPEN', h.runnerEnv, h.fetch)).roundId, h.roundId);
});

test('a lost OPEN response reads only the original round, even when the Worker version changes', async t => {
  const h = await withOriginEvidence(t);
  let attempts = 0;
  const loseResponse = async (url, options) => {
    if (!url.endsWith('/round-control/open')) return h.fetch(url, options);
    attempts++;
    assert.equal((await h.fetch(url, options)).status, 200);
    throw Error('synthetic lost response after the opening batch');
  };
  const result = await runSerialUatIdentity('OPEN_ROUND', h.runnerEnv, loseResponse);
  assert.equal(result.roundId, h.roundId);
  assert.equal(attempts, 1);
  h.workerEnv.ISSUE348_UAT_OPEN_ENABLED = 'false';
  h.workerEnv.CF_VERSION_METADATA.id = database;
  const changedVersion = { ...h.runnerEnv, ISSUE348_UAT_WORKER_VERSION: database };
  delete changedVersion.ISSUE348_UAT_ORIGIN_PREIMAGE_DIGEST;
  assert.deepEqual(await runSerialUatIdentity('RECOVER_OPEN', changedVersion, h.fetch), result);
});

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

async function workerdFixture(t, h) {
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
  return { dispatch, db: await miniflare.getD1Database('UAT_DB') };
}

test('the actual Worker bundle seeds a many-detail case using the Workerd D1 binding', async t => {
  const h = await scenario(t, 'many-detail', true);
  const { dispatch, db } = await workerdFixture(t, h);
  const seeded = await runSerialUatIdentity('SEED_FIXTURE', h.runnerEnv, dispatch);
  assert.deepEqual(await runSerialUatIdentity('SEED_FIXTURE', h.runnerEnv, dispatch), seeded);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM expense_document_items').first()).n, 14);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM sync_jobs WHERE serial_provenance_version=1').first()).n, 3);
});

test('the Workerd D1 transaction opens once under two coordinators and leaves A held', async t => {
  const h = await withOriginEvidence(t);
  const { dispatch, db } = await workerdFixture(t, h);
  const receipts = await Promise.all([1, 2].map(() => runSerialUatIdentity('OPEN_ROUND', h.runnerEnv, dispatch)));
  assert.deepEqual(receipts[0], receipts[1]);
  assert.equal(receipts[0].roundId, h.roundId);
  assert.deepEqual(receipts[0].members, h.members.slice(1));
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM serial_pilot_rounds').first()).n, 1);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM admin_audit').first()).n, 0);
  assert.equal((await db.prepare('SELECT state FROM stable_workbook_claims').first()).state, 'REVIEW');
});

test('the Workerd route recovers only the pinned A settlement with provider access disabled', async t => {
  const h = await withOriginEvidence(t);
  const { dispatch } = await workerdFixture(t, h);
  assert.deepEqual(await runSerialUatIdentity('RECOVER_SETTLE', h.runnerEnv, dispatch), {
    roundId: h.roundId, state: 'VERIFIED', fingerprint: h.fingerprint, preimageDigest: 'b'.repeat(64),
  });
  const wrong = { ...h.runnerEnv, ISSUE348_UAT_ORIGIN_PREIMAGE_DIGEST: '0'.repeat(64) };
  await assert.rejects(runSerialUatIdentity('RECOVER_SETTLE', wrong, dispatch), /ORIGIN_UNVERIFIED/);
});
