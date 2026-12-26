import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

process.env.MALIPANG_TEST_SCHEMA = 'release';
const { expenseSqlite } = await import('./helpers/expense-sqlite.mjs');
const require = createRequire(import.meta.url);
const { handleAdmin } = require('../dist/admin/handler.js');

const roundId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const firstVersion = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const replacementVersion = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const token = 'synthetic-admin-token'.repeat(2);
const fingerprint = 'a'.repeat(64);
const workbook = 'synthetic-release-book';

function fixture(t) {
  const h = expenseSqlite();
  t.after(() => h.close());
  Object.assign(h.env, {
    ADMIN_TOKEN: token,
    CF_VERSION_METADATA: { id: firstVersion },
    GOOGLE_SPREADSHEET_ID: workbook,
    CONTINUOUS_NORMAL_QUEUE_PILOT_ENABLED: 'false',
    ISSUE348_ROUND_READ_ENABLED: 'true',
    ISSUE348_ROUND_CLOSE_ENABLED: 'true',
  });

  const sql = h.sqlite;
  sql.exec(`INSERT INTO expense_events (
      expense_id,message_id,line_user_id,description,amount_satang,payment_key,source_wallet,category,transaction_date,status,created_at,version
    ) VALUES ('expense','message','synthetic','synthetic',100,'cash','cash','other','2026-12-03','CONFIRMED','2026-12-03T00:00:00.000Z',1);
    INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,updated_at)
    VALUES ('original-job','EXPENSE','expense',1,'synthetic','REVIEW','2026-12-03T00:00:00.000Z');`);
  sql.prepare(`INSERT INTO serial_pilot_rounds(round_id,selected_count,state,created_at)
    VALUES(?,1,'PREPARING','2026-12-03T00:00:01.000Z')`).run(roundId);
  sql.prepare(`INSERT INTO serial_pilot_round_items(round_id,ordinal,job_id)
    VALUES(?,0,'original-job')`).run(roundId);
  sql.prepare(`INSERT INTO serial_pilot_round_bindings(round_id,spreadsheet_id,fingerprint)
    VALUES(?,?,?)`).run(roundId, workbook, fingerprint);
  sql.prepare(`INSERT INTO serial_pilot_release_round_scopes(round_id,spreadsheet_id,fingerprint,source_revision)
    SELECT ?,?,?,revision FROM stable_source_revision WHERE singleton=1`).run(roundId, workbook, fingerprint);
  sql.prepare(`UPDATE serial_pilot_rounds SET state='OPEN' WHERE round_id=?`).run(roundId);

  const call = (action, {auth = token, pin = firstVersion, proof = fingerprint} = {}) => handleAdmin(new Request(
    'https://example.invalid/admin/stable-sync/serial-round-recovery', {
      method: 'POST',
      headers: { authorization: `Bearer ${auth}`, 'x-malipang-expected-worker-version': pin },
      body: JSON.stringify({ action, roundId, fingerprint: proof }),
    }), h.env, {});
  const audit = (id, jobId, action = 'ISSUE296_SERIAL_EXPENSE_HANDOVER', incident = fingerprint) => sql.prepare(
    `INSERT INTO admin_audit VALUES(?,?,?,?,?,?,?)`,
  ).run(id, action, jobId, incident, JSON.stringify({ book: workbook }), '{}', '2026-12-03T00:00:02.000Z');
  return { h, sql, call, audit };
}

test('a release-schema D1 close retains one result when the commit acknowledgement is lost', async t => {
  const { h, sql, call } = fixture(t);
  const provider = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('D1 round recovery must not call a provider');
  });

  const businessState = () => ({
    expenses: sql.prepare('SELECT * FROM expense_events').all(),
    jobs: sql.prepare('SELECT * FROM sync_jobs').all(),
    claims: sql.prepare('SELECT * FROM stable_workbook_claims').all(),
    journals: sql.prepare('SELECT * FROM stable_projection_writes').all(),
  });
  const before = businessState();
  assert.equal((await call('CLOSE_ROUND', {auth: 'wrong'})).status, 401);
  assert.equal((await call('CLOSE_ROUND', {pin: replacementVersion})).status, 409);
  assert.equal((await call('CLOSE_ROUND', {proof: 'b'.repeat(64)})).status, 409);
  assert.equal(sql.prepare('SELECT state FROM serial_pilot_rounds').get().state, 'OPEN');

  const batch = h.DB.batch;
  let lostAcks = 0;
  h.DB.batch = async function (statements) {
    if (!statements.some(statement => /INSERT\s+INTO\s+serial_pilot_release_round_closes/i.test(statement.sql))) {
      return batch.call(this, statements);
    }
    this.failAfterCommit = ++lostAcks === 1;
    try {
      return await batch.call(this, statements);
    } finally {
      this.failAfterCommit = false;
    }
  };

  const first = await call('CLOSE_ROUND');
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('cache-control'), 'no-store');
  const closed = await first.json();
  assert.equal(closed.outcome, 'CLOSED');
  assert.equal(closed.selected, 1);
  assert.equal(closed.results.length, 1);
  assert.equal(closed.results[0].jobId, 'original-job');
  assert.equal(closed.results[0].category, 'RECONCILE');

  h.env.CF_VERSION_METADATA = { id: replacementVersion };
  for (const action of ['READ_ROUND_RESULT', 'CLOSE_ROUND']) {
    const response = await call(action, {pin: replacementVersion});
    assert.equal(response.status, 200);
    const observed = await response.json();
    assert.equal(observed.servedVersion, replacementVersion);
    assert.deepEqual(observed.results, closed.results);
    assert.equal(observed.closedAt, closed.closedAt);
  }
  assert.equal(lostAcks, 1);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM serial_pilot_round_results').get().n, 1);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM serial_pilot_release_round_closes').get().n, 1);
  assert.deepEqual(businessState(), before);
  assert.equal(provider.mock.callCount(), 0);
  assert.equal(h.queue.length, 0);
});

test('read and close flags are independent and a different workbook cannot close the release round', async t => {
  const { h, sql, call } = fixture(t);
  h.env.ISSUE348_ROUND_CLOSE_ENABLED = 'false';
  h.env.ISSUE348_ROUND_READ_ENABLED = 'false';
  assert.equal((await call('READ_ROUND_RESULT')).status, 404);
  assert.equal((await call('CLOSE_ROUND')).status, 404);

  h.env.ISSUE348_ROUND_READ_ENABLED = 'true';
  assert.equal((await (await call('READ_ROUND_RESULT')).json()).outcome, 'OPEN');
  assert.equal((await call('CLOSE_ROUND')).status, 404);
  h.env.ISSUE348_ROUND_READ_ENABLED = 'false';
  h.env.ISSUE348_ROUND_CLOSE_ENABLED = 'true';
  assert.equal((await call('READ_ROUND_RESULT')).status, 404);
  h.env.GOOGLE_SPREADSHEET_ID = 'a-different-book';
  assert.equal((await call('CLOSE_ROUND')).status, 409);
  assert.equal(sql.prepare('SELECT state FROM serial_pilot_rounds').get().state, 'OPEN');
});

test('a reservation committed immediately before close leaves the round open', async t => {
  const { h, sql, call, audit } = fixture(t);
  const batch = h.DB.batch;
  h.DB.batch = function (statements) {
    audit('reservation-wins', 'original-job');
    return batch.call(this, statements);
  };
  assert.equal((await call('CLOSE_ROUND')).status, 409);
  assert.equal(sql.prepare('SELECT state FROM serial_pilot_rounds').get().state, 'OPEN');
  assert.equal(sql.prepare('SELECT count(*) AS n FROM serial_pilot_round_results').get().n, 0);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM admin_audit').get().n, 1);
});

test('a closed release round fences only its own late reservation and preserves historical #296 audit', async t => {
  const { sql, call, audit } = fixture(t);
  assert.equal((await call('CLOSE_ROUND')).status, 200);
  assert.throws(() => audit('late', 'original-job'), /release round is closed/);
  assert.doesNotThrow(() => audit('unrelated', 'other-job'));
  assert.doesNotThrow(() => audit('different-incident', 'original-job', 'ISSUE296_PAUSED_NOTICE_HANDOVER', 'b'.repeat(64)));
  assert.doesNotThrow(() => audit('historical', 'original-job', 'ISSUE296_HISTORICAL_EXPENSE_RECOVERY'));
  assert.deepEqual(sql.prepare('PRAGMA foreign_key_check').all(), []);
});

test('a standalone result cannot leave an open release round with partial results', async t => {
  const { sql, call } = fixture(t);
  assert.throws(() => sql.prepare(`INSERT INTO serial_pilot_round_results VALUES(?,?,'RECONCILE','UNVERIFIED',NULL)`)
    .run(roundId, 'original-job'), /release round result unverified/);
  assert.equal((await (await call('READ_ROUND_RESULT')).json()).outcome, 'OPEN');
  assert.equal((await call('CLOSE_ROUND')).status, 200);
});

test('the close transaction rejects source drift after reading its round', async t => {
  const { h, sql, call } = fixture(t);
  const batch = h.DB.batch;
  h.DB.batch = function (statements) {
    sql.exec("UPDATE expense_events SET description='changed' WHERE expense_id='expense'");
    return batch.call(this, statements);
  };
  assert.equal((await call('CLOSE_ROUND')).status, 409);
  assert.equal(sql.prepare('SELECT state FROM serial_pilot_rounds').get().state, 'OPEN');
  assert.equal(sql.prepare('SELECT count(*) AS n FROM serial_pilot_round_results').get().n, 0);
});

for (const trigger of ['serial_pilot_release_receipt_seal', 'serial_pilot_release_late_reservation']) {
  test(`an incomplete release schema cannot persist a close without ${trigger}`, async t => {
    const { sql, call } = fixture(t);
    const definition = sql.prepare("SELECT sql FROM sqlite_schema WHERE type='trigger' AND name=?").get(trigger).sql;
    sql.exec(`DROP TRIGGER ${trigger}`);

    assert.equal((await call('CLOSE_ROUND')).status, 409);
    assert.equal(sql.prepare('SELECT count(*) AS n FROM serial_pilot_release_round_closes').get().n, 0);
    assert.equal(sql.prepare('SELECT count(*) AS n FROM serial_pilot_round_results').get().n, 0);

    sql.exec(definition);
    assert.equal((await call('CLOSE_ROUND')).status, 200);
    assert.equal(sql.prepare('SELECT count(*) AS n FROM serial_pilot_release_round_closes').get().n, 1);
  });
}

test('production does not fall back to legacy close or retire without an approved mixed-close grant',async t=>{
  const {h,sql,call}=fixture(t);
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',ISSUE348_ROUND_MIXED_CLOSE_ENABLED:'true'});
  assert.equal((await call('PREPARE_ROUND_CLOSE')).status,409);
  assert.equal((await call('CLOSE_ROUND')).status,409);
  assert.equal((await call('RETIRE_SCOPED_ROUND')).status,409);
  assert.equal(sql.prepare('SELECT state FROM serial_pilot_rounds WHERE round_id=?').get(roundId).state,'OPEN');
  assert.equal(sql.prepare('SELECT count(*) AS n FROM serial_pilot_release_round_closes').get().n,0);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM serial_pilot_release_round_mixed_closes').get().n,0);
  assert.equal((await call('READ_ROUND_RESULT')).status,200);
});
