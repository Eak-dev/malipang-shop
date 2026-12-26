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

async function scenario(t, caseId, ready = false, month = '2026-11', dailyName = 'daily') {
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
    h.sqlite.prepare("INSERT INTO continuous_daily_cutovers VALUES(?,1,'legacy',2,?,3,'raw',4,'detail','claim',0,'ACTIVE','now','now')").run(workbook,dailyName);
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
  beforeProof, settled = true, noticeIdentity = 'identity', dailyName = 'daily' } = {}) {
  const month = new Date(Date.now() + 7 * 60 * 60_000).toISOString().slice(0, 7);
  const h = await scenario(t, caseId, true, month, dailyName);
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
    VALUES(?,?,'REVIEW','stamp',?,?,?,'OPERATION','INSERT_DAILY_SNAPSHOT_UNVERIFIED')`).run(workbook, claim, noticeIdentity, time, time);
  h.sqlite.prepare("INSERT INTO stable_projection_writes VALUES(?, 'EXPENSE',?,'DAILY',2,?,1,?,?,'IN_FLIGHT',?)")
    .run(workbook, expenseId, dailyName, sourceDigest, claim, time);
  h.sqlite.prepare('INSERT INTO atomic_daily_marker_reservations VALUES(?,2,?,?,1,?,?)').run(workbook, marker, expenseId, claim, time);
  h.sqlite.prepare(`INSERT INTO continuous_daily_write_evidence VALUES(?,?,2,?,1,?,?,?,5,8,29,?,?,?)`)
    .run(workbook, expenseId, dailyName, sourceDigest, claim, marker, 'c'.repeat(64), 'd'.repeat(64), time);
  if (settled) {
    h.sqlite.prepare("UPDATE stable_projection_writes SET state='VERIFIED' WHERE operation_token=?").run(claim);
    h.sqlite.prepare("INSERT INTO stable_expense_projection_preimages VALUES(?, 'EXPENSE',?,'DAILY',2,?,1,?,29,?,?)")
      .run(workbook, expenseId, dailyName, sourceDigest, preimageDigest, time);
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

async function reservedBForAdoption(t) {
  const h = await withOriginEvidence(t, { noticeIdentity: JSON.stringify([1, 'status-range', 'stamp-range']) });
  const opened = await runSerialUatIdentity('OPEN_ROUND', h.runnerEnv, h.fetch);
  const [b, c] = opened.members;
  const { sqlite } = h;
  const { claim_token: oldToken, failed_id: failed, failed_updated: failedUpdated, notice_stamp: stamp,
    notice_identity: identity, source_revision: revision, job_id: originJob } = h.evidence;
  const claim='a3b2858f-c585-44c3-9e8a-95906baf3ca9', epoch='normal_pilot296_synthetic_B', style='d'.repeat(64);
  const auditId='issue296:parked:'+oldToken, now=new Date().toISOString();
  // Completed cutover and canary are fixture inputs, as in the default-off UAT.
  const cutoverInsert=sqlite.prepare("SELECT sql FROM sqlite_schema WHERE name='continuous_operator_insert'").get().sql;
  sqlite.exec('DROP TRIGGER continuous_operator_insert');
  sqlite.prepare("INSERT INTO continuous_cutover_operator VALUES(?,'cutover-fixture','NEW',NULL,'COMPLETE',?,?)").run(workbook,now,now);
  sqlite.exec(cutoverInsert);
  sqlite.prepare(`INSERT INTO continuous_canary_operator(spreadsheet_id,expense_id,document_id,item_id,line_user_id,transaction_date,trace_id,state,created_at,updated_at)
    VALUES(?,'exp_canary_fixture','doc_canary_fixture','item_canary_fixture','CANARY_NO_LINE_fixture','2026-11-15','trace_canary_fixture','DRAFT',?,?)`).run(workbook,now,now);
  for(const state of ['CONFIRMING','CONFIRMED','ARMED_CONFIRM','DUPLICATE_ARMED','DUPLICATE_SEEN','DUPLICATE_VERIFIED','UNDOING','UNDONE','ARMED_UNDO','VERIFIED'])
    sqlite.prepare("UPDATE continuous_canary_operator SET state=?,duplicate_epoch_id=CASE WHEN ?='DUPLICATE_ARMED' THEN 'duplicate-epoch' ELSE duplicate_epoch_id END")
      .run(state,state);
  // Model the committed canonical RESERVE_B batch. The real round fence writes
  // the immutable reservation snapshot and checks the sealed B in SQLite.
  sqlite.exec('BEGIN');
  sqlite.prepare('INSERT INTO admin_audit(id,action,entity_key,reason,before_json,after_json,created_at) VALUES(?,?,?,?,?,?,?)')
    .run(auditId,'ISSUE296_PAUSED_NOTICE_HANDOVER',b.jobId,h.fingerprint,
      JSON.stringify({book:workbook,oldToken,job:originJob,failed,failedUpdated,stamp,identity,style,revision,preimage:'b'.repeat(64)}),
      JSON.stringify({version,epoch,token:claim,roundId:h.roundId}),now);
  sqlite.prepare('DELETE FROM stable_workbook_claims WHERE operation_token=?').run(oldToken);
  sqlite.prepare("INSERT INTO stable_recovery_epochs VALUES(?,?,'ARMED','EXPENSE',?,1,?,?)").run(epoch,workbook,b.expenseId,now,now);
  sqlite.prepare("INSERT INTO continuous_normal_recovery_admissions VALUES(?,?,?,1,?)").run(epoch,workbook,b.expenseId,now);
  sqlite.prepare(`INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,phase,created_at,updated_at)
    VALUES(?,?,'HELD','PILOT_RESERVED',?,?)`).run(workbook,claim,now,now);
  sqlite.exec('COMMIT');

  sqlite.exec(readFileSync(new URL('../migrations-uat/0033_issue348_uat_b_adoption.sql', import.meta.url), 'utf8'));
  const writer='synthetic@isolated-348.iam.gserviceaccount.com';
  const writerHash=createHash('sha256').update(JSON.stringify(['malipang-issue348-serial-uat-v1','b-adoption-writer',writer])).digest('hex');
  const expiresAt=new Date(Date.now()+60_000).toISOString(), isolationSha256='e'.repeat(64);
  const issueGrant=grantId=>{
    sqlite.prepare(`INSERT INTO issue348_uat_b_adoption_grants(grant_id,round_id,job_id,audit_id,claim_token,worker_version,notice_sheet_id,
      binding_sha256,writer_sha256,isolation_sha256,expires_at) VALUES(?,?,?,?,?,?,1,?,?,?,?)`)
      .run(grantId,h.roundId,b.jobId,auditId,claim,version,binding,writerHash,isolationSha256,expiresAt);
    return grantId;
  };
  const grantId=issueGrant('38f68d7a-72c8-43b5-89b0-4cbf93f35ddf');
  const revoke=grant=>sqlite.prepare("UPDATE issue348_uat_b_adoption_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_id=?").run(grant);
  sqlite.prepare('INSERT INTO stable_sheet_pacing VALUES(?,0,52,?,1)').run(workbook,Date.now()-76_000);
  const env={...h.workerEnv,ISSUE348_UAT_B_ADOPTION_ENABLED:'true',ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL:writer,
    ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64:'synthetic-local',ISSUE348_UAT_CUTOVER_TABS:JSON.stringify({
      legacyDailyId:1,dailyId:2,rawId:3,detailId:4,rawViewId:5,detailViewId:6,legacyRawId:7,legacyDetailId:8,
    })};
  const traceId=sqlite.prepare('SELECT trace_id FROM sync_jobs WHERE job_id=?').get(b.jobId).trace_id;
  const input={roundId:h.roundId,jobId:b.jobId,grantId,binding,fingerprint:h.fingerprint,workerVersion:version,isolationSha256,expiresAt,
    job:{kind:'SHEETS_SYNC',entityType:'EXPENSE',entityVersion:1,entityKey:b.expenseId,traceId}};
  t.mock.method(globalThis,'fetch',()=>assert.fail('The adoption integration test must stay offline'));
  const oauthLease={tokenFor:()=> 'synthetic'};
  t.mock.method(require('../dist/sheets/google-auth.js'),'createGoogleOAuthLease',async()=>oauthLease);
  const pauseRead=t.mock.method(require('../dist/sheets/stable-edit-notice.js'),'stableNoticeStyleFingerprint',
    async (_env,seenIdentity,expectedStatus,seenStamp,_budget,_strict,sheet,authorize,lease)=>{
      assert.deepEqual([seenIdentity,expectedStatus,seenStamp,sheet,lease],[identity,'พักแก้ไฟล์',stamp,1,oauthLease]);
      assert.equal(await authorize(),true);
      const beforeRead=sqlite.prepare('SELECT status,serial_lease_generation,lease_token FROM sync_jobs WHERE job_id=?').get(b.jobId);
      assert.deepEqual({...beforeRead},{status:'PENDING',serial_lease_generation:0,lease_token:null});
      return style;
    });
  const readJob=job=>({...sqlite.prepare('SELECT status,attempt_count,serial_lease_generation,lease_token,lease_until FROM sync_jobs WHERE job_id=?').get(job.jobId)});
  const blocked=()=>({job:readJob(b),jobC:readJob(c),phase:sqlite.prepare('SELECT phase FROM stable_workbook_claims').get().phase,
    admissions:sqlite.prepare('SELECT count(*) n FROM stable_recovery_operations').get().n,
    pacing:sqlite.prepare('SELECT total_admissions FROM stable_sheet_pacing').get().total_admissions,
    receipts:sqlite.prepare('SELECT count(*) n FROM issue348_uat_b_adoption_receipts').get().n});
  return {...h,env,input,epoch,claim,auditId,issueGrant,revoke,blocked,pauseRead};
}

for (const failure of ['approval revoked','pacing unavailable']) {
  test(`B adoption leaves its original outbox PENDING when ${failure} before the batch`, async t => {
    const { adoptUatReservedBPause }=require('../dist/uat/issue348-serial-adopt-b.js');
    const h=await reservedBForAdoption(t), before=h.blocked();
    const batch=h.DB.batch.bind(h.DB);
    h.DB.batch=statements=>{
      if (failure==='approval revoked') h.revoke(h.input.grantId);
      else h.sqlite.prepare('UPDATE stable_sheet_pacing SET last_admission_ms=?').run(Date.now());
      return batch(statements);
    };
    assert.equal(await adoptUatReservedBPause(h.env,h.input),'UNCERTAIN');
    assert.equal(h.pauseRead.mock.callCount(),1);
    assert.deepEqual(h.blocked(),before);
    assert.deepEqual(before.job,{status:'PENDING',attempt_count:0,serial_lease_generation:0,lease_token:null,lease_until:null});
    h.DB.batch=batch;
    const grantId=failure==='approval revoked'?h.issueGrant('b08b4faf-d9bd-40ce-bbc2-01497c9a20d7'):h.input.grantId;
    h.sqlite.prepare('UPDATE stable_sheet_pacing SET last_admission_ms=?').run(Date.now()-76_000);
    assert.equal(await adoptUatReservedBPause(h.env,{...h.input,grantId}),'ADOPTED');
    const after=h.blocked();
    assert.equal(after.job.serial_lease_generation,1);
    assert.equal(after.pacing,before.pacing+1);
    assert.equal(after.receipts,1);
    assert.deepEqual(after.jobC,before.jobC);
  });
}

test('B adoption commits the exact first lease once and retains history when the D1 ACK is lost',async t=>{
  const {adoptUatReservedBPause,readUatBAdoption}=require('../dist/uat/issue348-serial-adopt-b.js');
  const h=await reservedBForAdoption(t), before=h.blocked();
  const {SHEET_SYNC_LEASE_MS}=require('../dist/sheets/sync.js');
  const wallTime=Date.now, shortLeaseClock=wallTime()-SHEET_SYNC_LEASE_MS+2_500;
  // The lease uses the canonical duration. Shift the fixture's allocation clock
  // so SQLite can independently observe actual expiry within this test.
  h.sqlite.prepare('UPDATE stable_sheet_pacing SET last_admission_ms=?').run(shortLeaseClock-76_000);
  h.sqlite.prepare('UPDATE sync_jobs SET next_attempt_at=NULL WHERE job_id=?').run(h.input.jobId);
  t.mock.method(Date,'now',()=>shortLeaseClock);
  h.DB.failAfterCommit=true;
  assert.equal(await adoptUatReservedBPause(h.env,h.input),'UNCERTAIN');
  const after=h.blocked();
  assert.deepEqual({status:after.job.status,attempt:after.job.attempt_count,generation:after.job.serial_lease_generation},
    {status:'PROCESSING',attempt:1,generation:1});
  assert.equal(after.phase,'PILOT_ADOPTED');
  assert.equal(after.admissions,1);
  assert.equal(after.pacing,before.pacing+1);
  assert.deepEqual(after.jobC,before.jobC);
  const stored=h.sqlite.prepare('SELECT * FROM issue348_uat_b_adoption_receipts').get();
  assert.deepEqual([stored.lease_token,stored.lease_generation,stored.claim_token,stored.epoch_id,stored.audit_id,stored.grant_id],
    [after.job.lease_token,1,h.claim,h.epoch,h.auditId,h.input.grantId]);
  await new Promise(resolve=>setTimeout(resolve,Math.max(1,Date.parse(after.job.lease_until)-wallTime()+10)));
  const expired=h.sqlite.prepare("SELECT lease_until<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AS yes FROM sync_jobs WHERE job_id=?")
    .get(h.input.jobId);
  assert.equal(expired.yes,1);
  h.revoke(h.input.grantId);
  const replacement={...h.env,CF_VERSION_METADATA:{id:'b08b4faf-d9bd-40ce-bbc2-01497c9a20d7'},ISSUE348_UAT_B_ADOPTION_ENABLED:'false',
    ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64:undefined};
  assert.deepEqual(await readUatBAdoption(replacement,h.input),
    {state:'ADOPTED',roundId:h.input.roundId,jobId:h.input.jobId,adoptionWorkerVersion:version});
  assert.equal(await adoptUatReservedBPause(h.env,h.input),'NOT_READY');
  assert.equal(h.pauseRead.mock.callCount(),1);
  assert.deepEqual(h.blocked(),after);
});


for(const mode of ['accepted','lost','revoked'])test(`B DAILY adapter handles ${mode} and never sends a duplicate`,async t=>{
  const sheet='รายวันต่อเนื่อง_แบบร่าง';
  const h=await withOriginEvidence(t,{dailyName:sheet});
  const {controlUatBDailySend:control}=require('../dist/uat/issue348-serial-b-daily-send.js');
  const db=h.sqlite,roundId=h.roundId,{jobId,expenseId}=h.members[1];
  const claim='8aaf9d53-b756-4c6d-9442-8703762ee9cc',lease='379e646d-1114-4c9f-91cb-07aad67bb162';
  const adoptId='ad975088-4b51-42b0-a504-46ce084ac873',grantId='15605a6f-1d66-420d-8372-a850c15eaf54';
  const audit='issue296:parked:synthetic-uat-origin',epoch='normal_pilot296_caf0967e-949f-4e2e-9176-290e3ead9cd7';
  const writer='synthetic@isolated-348.iam.gserviceaccount.com',expiry=new Date(Date.now()+60000).toISOString();
  const hash=label=>createHash('sha256').update(JSON.stringify(['malipang-issue348-serial-uat-v1',label,writer])).digest('hex');
  const date=db.prepare('SELECT transaction_date FROM expense_events WHERE expense_id=?').get(expenseId).transaction_date;
  const revision=db.prepare('SELECT revision FROM stable_source_revision').get().revision;
  const month=date.slice(0,7),identity=JSON.stringify([1,'synthetic']),stamp='synthetic-stamp',style='e'.repeat(64);
  const now=new Date().toISOString(),pacing=Date.now(),sourceDigest='f'.repeat(64);
  for(const name of ['0033_issue348_uat_b_adoption.sql','0034_issue348_uat_b_daily_send.sql'])
    db.exec(readFileSync(new URL(`../migrations-uat/${name}`,import.meta.url),'utf8'));
  await runSerialUatIdentity('OPEN_ROUND',h.runnerEnv,h.fetch);
  db.prepare(`INSERT INTO admin_audit (id,action,entity_key,reason,before_json,after_json,created_at)
    VALUES(?,'ISSUE296_PAUSED_NOTICE_HANDOVER',?,?,?,?,?)`).run(audit,jobId,h.fingerprint,
      JSON.stringify({book:workbook,oldToken:'synthetic-uat-origin',identity,stamp,style}),
      JSON.stringify({roundId,epoch,token:claim,version}),now);
  db.prepare(`UPDATE stable_workbook_claims SET operation_token=?,state='HELD',phase='PILOT_RESERVED',
    notice_stamp=NULL,notice_identity=NULL,review_reason=NULL WHERE spreadsheet_id=?`).run(claim,workbook);
  db.prepare('INSERT INTO issue348_uat_b_adoption_grants VALUES(?,?,?,?,?,?,?,?,?,?,?,NULL)').run(
    adoptId,roundId,jobId,audit,claim,version,1,binding,hash('b-adoption-writer'),'a'.repeat(64),expiry);
  db.prepare(`UPDATE sync_jobs SET status='PROCESSING',attempt_count=1,lease_token=?,lease_until=?,serial_lease_generation=1 WHERE job_id=?`).run(lease,expiry,jobId);
  db.prepare(`INSERT INTO stable_recovery_epochs VALUES(?,?,'ARMED','EXPENSE',?,1,?,?)`).run(epoch,workbook,expenseId,now,now);
  db.prepare(`INSERT INTO stable_recovery_operations VALUES(?,?,'ADMITTED',?,NULL)`).run(claim,epoch,now);
  db.prepare('INSERT INTO stable_sheet_pacing VALUES(?,?,52,?,1)').run(workbook,Math.floor(pacing/60000),pacing);
  db.prepare(`UPDATE stable_workbook_claims SET phase='PILOT_ADOPTED',notice_stamp=?,notice_identity=? WHERE operation_token=?`).run(stamp,identity,claim);
  db.prepare('INSERT INTO issue348_uat_b_adoption_receipts VALUES(?,?,?,?,?,?,?,?,1,?,?)').run(adoptId,roundId,jobId,audit,claim,epoch,version,lease,pacing,now);
  db.prepare('INSERT INTO issue348_uat_b_daily_send_grants VALUES(?,?,?,?,?,?,?,NULL)').run(grantId,adoptId,month,version,binding,hash('b-daily-send-writer'),expiry);
  Object.assign(h.workerEnv,{ISSUE348_UAT_B_DAILY_SEND_ENABLED:'true',ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL:writer,
    ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64:'synthetic-test-only',ISSUE348_UAT_CUTOVER_TABS:JSON.stringify({legacyDailyId:1,dailyId:2,rawId:3,detailId:4,legacyRawId:5,legacyDetailId:6,rawViewId:7,detailViewId:8})});
  const input={roundId,jobId,binding,grantId,month};
  let posts=0, fixtureError;
  const source=require('../dist/sheets/stable-expense-source.js');
  t.mock.method(source,'readStableExpenseSource',async()=>({revision,digest:sourceDigest,expense:{transaction_date:date}}));
  const sheetId=2;
  t.mock.method(require('../dist/sheets/insert-daily-writer.js'),'insertDailyExpenseUnderClaim',async(_env,job,token,operation,_source,title,id,_unused,_budget,guard)=>{
    try{
      assert.equal(job.entityKey,expenseId);assert.equal(token,lease);assert.equal(operation,claim);
      assert.equal(title,sheet);assert.equal(id,sheetId);
      if(!await guard.authorize())return;
      assert.equal(await guard.authorizeDispatch(),false,'canonical journal does not exist yet');
      await h.DB.batch([guard.intentGuard,...guard.reserveIntent,h.DB.prepare(`INSERT INTO stable_projection_writes VALUES(?,'EXPENSE',?,'DAILY',?,?,1,?,?,'IN_FLIGHT',?)`).bind(workbook,expenseId,sheetId,sheet,sourceDigest,claim,now)]);
      const marker=`INSERT_${'a'.repeat(32)}`;
      db.prepare('INSERT INTO atomic_daily_marker_reservations VALUES(?,?,?,?,1,?,?)').run(workbook,sheetId,marker,expenseId,claim,now);
      db.prepare('INSERT INTO continuous_daily_write_evidence VALUES(?,?,?,?,1,?,?,?,5,8,29,?,?,?)').run(workbook,expenseId,sheetId,sheet,sourceDigest,claim,marker,'b'.repeat(64),'c'.repeat(64),now);
      if(mode==='revoked'){
        db.prepare("UPDATE issue348_uat_b_daily_send_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_id=?").run(grantId);
        assert.equal(await guard.authorizeDispatch(),false);
        return;
      }
      assert.equal(await guard.authorizeDispatch(),true);posts++;
      if(mode==='accepted')await guard.accepted();
    }catch(error){fixtureError=error;throw error;}
    throw Error(mode==='lost'?'synthetic provider ACK lost':'INSERT_DAILY_SNAPSHOT_UNVERIFIED');
  });
  const missing=await control(false,h.workerEnv,{...input,grantId:adoptId});
  assert.equal(missing.state,'NOT_READY');assert.equal(posts,0);
  const wrongMonth=await control(false,h.workerEnv,{...input,month:month==='2020-01'?'2020-02':'2020-01'});
  assert.equal(wrongMonth.state,'NOT_READY');
  const races=await Promise.all([control(false,h.workerEnv,input),control(false,h.workerEnv,input)]);
  const first=await control(true,h.workerEnv,input);
  assert.ifError(fixtureError);
  assert.equal(first.state,mode==='accepted'?'ACCEPTED':'IN_FLIGHT');
  assert.ok(races.some(result=>result.state===first.state));
  assert.deepEqual(await control(false,h.workerEnv,input),first);
  assert.deepEqual(await control(true,{...h.workerEnv,CF_VERSION_METADATA:{id:database}},input),first);
  assert.equal(posts,mode==='revoked'?0:1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM admin_audit WHERE action='ISSUE296_SERIAL_EXPENSE_HANDOVER'").get().n,0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM issue348_uat_b_daily_sends WHERE finished_at IS NOT NULL').get().n,1);
  assert.equal(db.prepare('SELECT operation_token FROM stable_workbook_claims').get().operation_token,claim);
  if(mode==='lost'){
    db.exec(readFileSync(new URL('../migrations-uat/0035_issue348_uat_b_daily_proof.sql',import.meta.url),'utf8'));
    const proofGrant='bc3f7de1-6bce-45a9-9998-c56679c0a64b';
    db.prepare('INSERT INTO issue348_uat_b_daily_proof_grants VALUES(?,?,?,?,?,?,NULL)')
      .run(proofGrant,grantId,version,binding,hash('b-daily-proof-writer'),expiry);
    const proofEnv={...h.runnerEnv,ISSUE348_UAT_B_JOB_ID:jobId,ISSUE348_UAT_B_DAILY_PROOF_GRANT_ID:proofGrant};
    Object.assign(h.workerEnv,{ISSUE348_UAT_B_DAILY_PROOF_ENABLED:'true'});
    t.mock.method(source,'readReviewedDailyExpenseSource',async()=>({revision,digest:sourceDigest,expense:{transaction_date:date}}));
    t.mock.method(require('../dist/sheets/google-auth.js'),'createGoogleOAuthLease',async()=>({tokenFor:()=> 'synthetic'}));
    t.mock.method(require('../dist/sheets/stable-edit-notice.js'),'stableNoticeStyleFingerprint',async()=>style);
    let matches=false;
    const prove=t.mock.method(require('../dist/sheets/exact-daily-provider-proof.js'),'proveDailyProviderPostimage',async()=>matches?
      {snapshot:{formula:Array.from({length:5},()=>['modeled exact original B row']),effective:[]}}:null);
    await assert.rejects(runSerialUatIdentity('SETTLE_B_DAILY',proofEnv,h.fetch),/B_DAILY_PROOF_UNKNOWN/);
    assert.equal(db.prepare("SELECT status FROM sync_jobs WHERE job_id=?").get(jobId).status,'REVIEW');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM issue348_uat_b_daily_proofs').get().n,0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM serial_pilot_reservation_snapshots WHERE round_id=?").get(roundId).n,1);
    matches=true;
    const fault=async (url,options)=>{
      const answer=await h.fetch(url,options);
      if(new URL(url).pathname==='/round-control/settle-b-daily'&&answer.ok)throw Error('modeled B proof response lost');
      return answer;
    };
    const evidence=await runSerialUatIdentity('SETTLE_B_DAILY',proofEnv,fault);
    assert.equal(evidence.state,'VERIFIED');
    assert.deepEqual(await runSerialUatIdentity('READ_B_DAILY_PROOF',proofEnv,h.fetch),evidence);
    assert.equal(prove.mock.callCount(),2);
    assert.equal(posts,1);
    assert.equal(db.prepare('SELECT state FROM stable_projection_writes WHERE operation_token=?').get(claim).state,'VERIFIED');
    assert.equal(db.prepare('SELECT state FROM stable_workbook_claims WHERE operation_token=?').get(claim).state,'REVIEW');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM serial_pilot_reservation_snapshots WHERE round_id=?").get(roundId).n,1);
    db.exec(readFileSync(new URL('../migrations-uat/0036_issue348_uat_b_daily_ready.sql',import.meta.url),'utf8'));
    const readyGrant='4ee5f98f-25a9-40aa-94c3-b1dbadd67824',recoveryGrant='adc48165-a1b7-4a15-8d0d-a1cedc0cb56e';
    const readyEnv={...proofEnv,ISSUE348_UAT_B_DAILY_READY_GRANT_ID:readyGrant};
    const insertReady=db.prepare('INSERT INTO issue348_uat_b_daily_ready_grants VALUES(?,?,?,?,?,?,NULL,?)');
    insertReady.run(readyGrant,proofGrant,version,binding,hash('b-daily-ready-writer'),expiry,null);
    Object.assign(h.workerEnv,{ISSUE348_UAT_B_DAILY_READY_ENABLED:'true'});
    let currentNotice='พักแก้ไฟล์',currentStamp=stamp,readyPosts=0;
    const notice=require('../dist/sheets/stable-edit-notice.js');
    notice.stableNoticeStyleFingerprint.mock.mockImplementation(async(_env,_identity,text,value)=>(
      text===currentNotice&&value===currentStamp?style:null
    ));
    t.mock.method(require('../dist/sheets/client.js'),'batchUpdateSpreadsheetWithReply',async(_env,_requests,preflight)=>{
      await preflight();
      readyPosts++;
      currentStamp=db.prepare('SELECT ready_stamp FROM issue348_uat_b_daily_ready_receipts').get().ready_stamp;
      throw Error('modeled provider applied only the stamp and its response was lost');
    });
    const started=await runSerialUatIdentity('RELEASE_B_DAILY',readyEnv,h.fetch);
    assert.equal(started.state,'IN_FLIGHT');
    assert.deepEqual(await runSerialUatIdentity('RELEASE_B_DAILY',readyEnv,h.fetch),started);
    assert.deepEqual(await runSerialUatIdentity('RECOVER_B_DAILY_READY',readyEnv,h.fetch),started);
    assert.equal(readyPosts,1);
    assert.equal(db.prepare('SELECT state FROM stable_workbook_claims WHERE operation_token=?').get(claim).state,'REVIEW');
    assert.throws(()=>insertReady.run(recoveryGrant,proofGrant,version,binding,hash('b-daily-ready-writer'),expiry,currentStamp),
      /grant invalid/);
    db.prepare("UPDATE issue348_uat_b_daily_ready_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_id=?").run(readyGrant);
    insertReady.run(recoveryGrant,proofGrant,version,binding,hash('b-daily-ready-writer'),expiry,currentStamp);
    currentNotice='พร้อมแก้ไข';
    const scoped={...readyEnv,ISSUE348_UAT_B_DAILY_READY_GRANT_ID:recoveryGrant};
    const released=await runSerialUatIdentity('RECOVER_B_DAILY_READY',scoped,h.fetch);
    assert.equal(released.state,'RELEASED');
    assert.deepEqual(await runSerialUatIdentity('READ_B_DAILY_READY',readyEnv,h.fetch),released);
    assert.equal(db.prepare('SELECT status,last_error FROM sync_jobs WHERE job_id=?').get(jobId).status,'PENDING');
    assert.equal(db.prepare('SELECT operation_token FROM stable_workbook_claims').get(),undefined);
    assert.equal(db.prepare('SELECT state FROM stable_recovery_epochs WHERE epoch_id=?').get(epoch).state,'ARMED');
    assert.equal(readyPosts,1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM serial_pilot_reservation_snapshots WHERE round_id=?").get(roundId).n,1);
  }
});


test('B adoption route recovers one committed claim after the Worker reply is lost',async t=>{
  const h=await reservedBForAdoption(t);
  Object.assign(h.workerEnv,h.env);
  const runner={...h.runnerEnv,ISSUE348_UAT_B_JOB_ID:h.input.jobId,ISSUE348_UAT_B_ADOPTION_GRANT_ID:h.input.grantId,
    ISSUE348_UAT_B_ADOPTION_ISOLATION_SHA256:h.input.isolationSha256,ISSUE348_UAT_B_ADOPTION_EXPIRES_AT:h.input.expiresAt};
  await assert.rejects(runSerialUatIdentity('ADOPT_B',{...runner,ISSUE348_UAT_B_JOB_ID:h.members[2].jobId},h.fetch),/B_ADOPTION_NOT_READY/);
  assert.equal(h.pauseRead.mock.callCount(),0);
  const paths=[];
  const drop=async (url,options)=>{
    const route=new URL(url).pathname;paths.push(route);
    const result=await h.fetch(url,options);
    if(route==='/round-control/adopt-b'&&result.ok)throw Error('modeled Worker response lost');
    return result;
  };
  const receipt=await runSerialUatIdentity('ADOPT_B',runner,drop);
  assert.equal(receipt.state,'ADOPTION_RECORDED');
  assert.deepEqual(paths.filter(route=>route.startsWith('/round-control/')),['/round-control/adopt-b','/round-control/read-b-adoption']);
  assert.equal(h.pauseRead.mock.callCount(),1);
  assert.equal(h.blocked().receipts,1);
  assert.equal(h.blocked().jobC.attempt_count,0);
  assert.deepEqual(await runSerialUatIdentity('RECOVER_B_ADOPTION',runner,h.fetch),receipt);
});

test('the UAT Worker recovers the sealed D1 round after a lost reply and exposes CLOSED to RECOVER_OPEN', async t => {
  const h = await withOriginEvidence(t);
  const opened = await runSerialUatIdentity('OPEN_ROUND', h.runnerEnv, h.fetch);
  assert.equal(opened.state, 'OPEN');
  const folder = new URL('../migrations-uat/', import.meta.url);
  for (const name of readdirSync(folder).filter(name => name.endsWith('.sql')).sort()) {
    h.sqlite.exec(readFileSync(new URL(name, folder), 'utf8'));
  }
  h.sqlite.exec('DELETE FROM stable_workbook_claims');
  h.sqlite.prepare("UPDATE sync_jobs SET status='REVIEW',attempt_count=1 WHERE job_id=?").run(opened.members[0].jobId);
  await assert.rejects(runSerialUatIdentity('CLOSE_ROUND', h.runnerEnv, h.fetch), /ROUND_CLOSE_NOT_READY/);
  h.workerEnv.ISSUE348_UAT_ROUND_CLOSE_ENABLED = 'true';
  let attempted = 0;
  const loseCloseReply = async (url, options) => {
    const result = await h.fetch(url, options);
    if (new URL(url).pathname === '/round-control/close') {
      attempted++;
      assert.equal(result.status, 200, await result.clone().text());
      throw Error('synthetic Worker acknowledgement loss');
    }
    return result;
  };
  const closed = await runSerialUatIdentity('CLOSE_ROUND', h.runnerEnv, loseCloseReply);
  assert.equal(attempted, 1);
  assert.deepEqual(closed.counts, { VERIFIED: 0, PARKED: 0, RECONCILE: 1, NOT_STARTED: 1 });
  const replacement = '47ab663a-ae8c-4985-b832-c7c6e6a080a1';
  h.workerEnv.CF_VERSION_METADATA = { id: replacement };
  const replacementEnv = { ...h.runnerEnv, ISSUE348_UAT_WORKER_VERSION: replacement };
  assert.deepEqual(await runSerialUatIdentity('READ_ROUND_EVIDENCE', replacementEnv, h.fetch), closed);
  assert.equal((await runSerialUatIdentity('RECOVER_OPEN', replacementEnv, h.fetch)).state, 'CLOSED');
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM issue348_uat_round_closes').get().n, 1);
});

test('synthetic D review requires the UAT flag, exact plan and completed B/C handover',async t=>{
  const h=await withOriginEvidence(t,{caseId:'four-statuses'});
  await runSerialUatIdentity('OPEN_ROUND',h.runnerEnv,h.fetch);
  for(const name of readdirSync(new URL('../migrations-uat/',import.meta.url)).filter(n=>n.endsWith('.sql')).sort())
    h.sqlite.exec(readFileSync(new URL('../migrations-uat/'+name,import.meta.url),'utf8'));
  h.runnerEnv.ISSUE348_UAT_D_JOB_ID=h.members[3].jobId;
  const simulate=()=>runSerialUatIdentity('SIMULATE_D_REVIEW',h.runnerEnv,h.fetch);
  await assert.rejects(simulate,/D_REVIEW_NOT_READY/);
  h.workerEnv.ISSUE348_UAT_D_REVIEW_ENABLED='true';
  await assert.rejects(simulate,/D_REVIEW_HELD/);
  const other=await withOriginEvidence(t,{caseId:'success'});
  other.workerEnv.ISSUE348_UAT_D_REVIEW_ENABLED='true';
  await assert.rejects(runSerialUatIdentity('SIMULATE_D_REVIEW',other.runnerEnv,other.fetch),/INPUT_INVALID/);
  const statuses=()=>h.members.slice(1).map(m=>h.sqlite.prepare('SELECT status,attempt_count FROM sync_jobs WHERE job_id=?').get(m.jobId));
  assert.deepEqual(statuses().map(x=>x.status),Array(4).fill('PENDING'));

  // Model only the prior B/C attestations. Keep the real member view for D and E,
  // the real job table, OPEN membership and both transactional snapshot checks.
  const db=h.sqlite;
  db.exec('DELETE FROM stable_workbook_claims');
  const [,b,c,d,e]=h.members;
  const {serialRoundObservationSql}=require('../dist/admin/serial-round-store.js');
  const actualPrepare=h.workerEnv.UAT_DB.prepare.bind(h.workerEnv.UAT_DB);
  const projection=(sql,fields)=>'SELECT '+Object.entries(fields)
    .map(([key,value])=>"CASE WHEN job_id='"+b.jobId+"' THEN "+value[0]+
      " WHEN job_id='"+c.jobId+"' THEN "+value[1]+' ELSE '+key+' END AS '+key)
    .join(',')+' FROM ('+sql+')';
  const receipt='SELECT * FROM issue348_uat_round_member_evidence';
  const cols=db.prepare('PRAGMA table_info(issue348_uat_round_member_evidence)').all().map(x=>x.name);
  const values={category:["'PARKED'","'VERIFIED'"],parked_proof:["'"+'a'.repeat(64)+"'",'NULL'],
    successor:["'"+c.jobId+"'",'NULL'],final_proof:['NULL',"'"+'b'.repeat(64)+"'"],
    final_worker:['NULL',"'"+h.runnerEnv.ISSUE348_UAT_WORKER_VERSION+"'"],audit_count:['1','1'],b_reserved:['1','0']};
  const receiptRows=projection(receipt,Object.fromEntries(cols.map(k=>[k,values[k]??[k,k]])));
  const observationKeys=Object.keys(db.prepare(serialRoundObservationSql).all(h.roundId)[0]);
  const snapshot=projection(serialRoundObservationSql,Object.fromEntries(observationKeys.map(k=>[k,{
    reservations:['1','1'],epoch_state:["'CLOSED'","'COMPLETE'"],
    job_state:["'REVIEW'","'COMPLETED'"],hold_reason:["'SERIAL_PILOT_B_REVIEW'",'NULL'],
  }[k]??[k,k]])));
  h.workerEnv.UAT_DB.prepare=sql=>actualPrepare(sql.replace(receipt,'SELECT * FROM ('+receiptRows+')')
    .replace(serialRoundObservationSql,snapshot));
  const before=statuses();
  await assert.rejects(runSerialUatIdentity('SIMULATE_D_REVIEW',{...h.runnerEnv,ISSUE348_UAT_D_JOB_ID:e.jobId},h.fetch),/D_REVIEW_HELD/);
  assert.deepEqual(statuses(),before);
  // A concurrent writer changing E invalidates the snapshot, even though D is idle.
  const batch=h.workerEnv.UAT_DB.batch.bind(h.workerEnv.UAT_DB);
  let raced=false;
  h.workerEnv.UAT_DB.batch=async statements=>{
    if(!raced&&statements.some(s=>s.sql.includes('ISSUE348_UAT_D_SIMULATED_REVIEW'))){
      raced=true;
      db.prepare("UPDATE sync_jobs SET status='REVIEW',last_error='fixture-race' WHERE job_id=?").run(e.jobId);
    }
    return batch(statements);
  };
  await assert.rejects(simulate,/D_REVIEW_UNVERIFIED/);
  assert.equal(raced,true);
  assert.deepEqual(statuses()[2],before[2]);
  db.prepare("UPDATE sync_jobs SET status='PENDING',last_error=NULL WHERE job_id=?").run(e.jobId);
  h.workerEnv.UAT_DB.batch=batch;
  const paths=[];
  const lost=async(url,opts)=>{
    const path=new URL(url).pathname;
    paths.push(path);
    const response=await h.fetch(url,opts);
    if(path==='/round-control/simulate-d-review'&&response.ok)throw Error('reply lost after commit');
    return response;
  };
  const seen=await runSerialUatIdentity('SIMULATE_D_REVIEW',h.runnerEnv,lost);
  assert.deepEqual(paths,['/round-identity/read','/round-control/simulate-d-review','/round-control/read-evidence']);
  assert.deepEqual(seen.counts,{PARKED:1,VERIFIED:1,RECONCILE:1,NOT_STARTED:1});
  assert.equal(seen.members[2].jobId,d.jobId);
  assert.equal(seen.members[2].nextRead,null);
  assert.equal(seen.members[2].missing,'FINAL_RECEIPT');
  assert.equal(seen.members[2].verifiedStages,0);
  assert.equal(db.prepare('SELECT last_error FROM sync_jobs WHERE job_id=?').get(d.jobId).last_error,'ISSUE348_UAT_D_SIMULATED_REVIEW');
  await assert.rejects(simulate,/D_REVIEW_HELD/);
  before[2].status='REVIEW';
  assert.deepEqual(statuses(),before);
  assert.equal(db.prepare('SELECT count(*) n FROM issue348_uat_round_closes').get().n,0);
});
