import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expenseSqlite } from './helpers/expense-sqlite.mjs';
import { migrationFiles, releaseSchemaOnly } from './helpers/migration-files.mjs';
import test from 'node:test';

const checkerUrl = new URL('../scripts/issue348-serial-uat-results.mjs', import.meta.url);
const roundId = 'f69c4c53-94a6-420c-a074-d9a3ab2fb304';
const jobs = ['a', 'b', 'c', 'd'].map(character => `${character.repeat(8)}-ac57-430d-91d1-9142fa89bc77`);
const categories = ['PARKED', 'VERIFIED', 'RECONCILE', 'NOT_STARTED'];

function snapshot() {
  const [b, c] = jobs;
  return {
    round: { round_id: roundId, state: 'CLOSED', selected_count: jobs.length },
    items: jobs.map((job_id, ordinal) => ({ round_id: roundId, job_id, ordinal })),
    results: jobs.map((job_id, index) => ({
      round_id: roundId, job_id, category: categories[index], evidence: 'SYNTHETIC_TEST_RECEIPT',
      successor_job_id: index === 0 ? c : null,
    })),
    audit: [{ round_id: roundId, predecessor_job_id: b, successor_job_id: c }],
    predecessorJobId: b,
    expectedSuccessorJobId: c,
    expectedByJob: Object.fromEntries(jobs.map((jobId, index) => [jobId, categories[index]])),
  };
}

async function loadChecker() {
  assert.ok(existsSync(checkerUrl), 'the independent reviewer needs a D1 result-count checker');
  const { checkSerialUatResults } = await import(checkerUrl);
  return (evidence, expected = {}) => checkSerialUatResults(evidence, { roundId, successorReservations: 1, ...expected });
}

test('the independent checker counts four categories once and finds one committed B → C edge', async () => {
  const check = await loadChecker();
  assert.deepEqual(check(snapshot()), {
    scope: 'D1_ROUND_COUNTS', selected: 4,
    counts: { VERIFIED: 1, PARKED: 1, RECONCILE: 1, NOT_STARTED: 1 },
    predecessorCategory: 'PARKED', observedSuccessorReservations: 1,
  });
});

test('the checker rejects incomplete rounds, duplicate jobs and mismatched categories', async () => {
  const check = await loadChecker();
  for (const mutate of [
    x => { x.round.state = 'OPEN'; },
    x => { x.round.selected_count++; },
    x => { x.items[1].job_id = x.items[0].job_id; },
    x => { x.results[1] = { ...x.results[0] }; },
    x => { x.results[1].category = 'NOT_STARTED'; },
    x => { delete x.expectedByJob[jobs[1]]; },
  ]) {
    const evidence = snapshot();
    mutate(evidence);
    assert.throws(() => check(evidence), /ISSUE348_UAT_RESULT_UNVERIFIED/);
  }
});

test('the checker rejects two reservations or a parked result with no matching audit edge', async () => {
  const check = await loadChecker();
  for (const mutate of [
    x => { x.audit.push({ ...x.audit[0], successor_job_id: jobs[2] }); },
    x => { x.audit.push({ ...x.audit[0] }); },
    x => { x.audit[0].successor_job_id = jobs[2]; },
    x => { x.audit = []; },
    x => { x.results[0].successor_job_id = null; },
    x => { x.audit[0].round_id = '3c0d9431-813e-48e2-a240-6513f948069b'; },
  ]) {
    const evidence = snapshot();
    mutate(evidence);
    assert.throws(() => check(evidence), /ISSUE348_UAT_RESULT_UNVERIFIED/);
  }
});

test('an unresolved predecessor can have zero observed successor reservations', async () => {
  const check = await loadChecker();
  const evidence = snapshot();
  evidence.results[0] = { ...evidence.results[0], category: 'RECONCILE', successor_job_id: null };
  evidence.results[1].category = 'NOT_STARTED';
  evidence.expectedByJob[jobs[0]] = 'RECONCILE';
  evidence.expectedByJob[jobs[1]] = 'NOT_STARTED';
  evidence.audit = [];
  const result = check(evidence, { successorReservations: 0 });
  assert.equal(result.predecessorCategory, 'RECONCILE');
  assert.equal(result.observedSuccessorReservations, 0);
});

test('a recorded reservation cannot coexist with an unstarted successor', async () => {
  const check = await loadChecker();
  const evidence = snapshot();
  evidence.results[0].category = 'RECONCILE';
  evidence.results[1].category = 'NOT_STARTED';
  evidence.expectedByJob[jobs[0]] = 'RECONCILE';
  evidence.expectedByJob[jobs[1]] = 'NOT_STARTED';
  assert.throws(() => check(evidence), /ISSUE348_UAT_RESULT_UNVERIFIED/);
});

test('even a verified result needs the same successor ID recorded by the audit', async () => {
  const check = await loadChecker();
  const evidence = snapshot();
  evidence.results[0].category = 'VERIFIED';
  evidence.expectedByJob[jobs[0]] = 'VERIFIED';
  assert.equal(check(evidence).observedSuccessorReservations, 1);
  evidence.results[0].successor_job_id = null;
  assert.throws(() => check(evidence), /ISSUE348_UAT_RESULT_UNVERIFIED/);
});

test('a consistent snapshot for the wrong round or expected reservation count is rejected', async () => {
  const check = await loadChecker();
  const evidence = snapshot();
  assert.throws(() => check(evidence, { roundId: 'b050213f-c6d2-4938-966e-bfe94ca2104e' }), /ISSUE348_UAT_RESULT_UNVERIFIED/);
  assert.throws(() => check(evidence, { successorReservations: 0 }), /ISSUE348_UAT_RESULT_UNVERIFIED/);
});

test('the independent reader uses the stored round and rejects inconsistent member totals',async()=>{
  const {runSerialUatIdentity}=await import('../scripts/issue348-serial-uat-runner.mjs');
  const {buildSerialUatFixture}=await import('../scripts/issue348-serial-uat-plan.mjs');
  const runId='76735480-fcc8-4b8e-bfa1-e550a630b377',month='2026-11',caseId='four-statuses';
  const {planSha256}=await buildSerialUatFixture({runId,month,caseId});
  const workerVersion='6fdd6917-3431-4b8c-8f56-9b391ad3bfff';
  const env={
    ISSUE348_UAT_RUN_ID:runId,ISSUE348_UAT_MONTH:month,ISSUE348_UAT_CASE:caseId,
    ISSUE348_UAT_PLAN_SHA256:planSha256,ISSUE348_UAT_WORKER_VERSION:workerVersion,
    ISSUE348_UAT_WORKER_ORIGIN:'http://127.0.0.1:8787',ISSUE348_UAT_ORIGIN_FINGERPRINT:'a'.repeat(64),
    ISSUE348_UAT_IDENTITY_TOKEN:'f'.repeat(43),ISSUE348_UAT_D1_ID:runId,ISSUE348_UAT_SPREADSHEET_ID:'synthetic-uat-review-book',
  };
  const counts={VERIFIED:1,PARKED:1,RECONCILE:1,NOT_STARTED:1};
  const response={roundId,workerVersion,state:'OPEN',selected:jobs.length,counts,members:jobs.map((jobId,ordinal)=>({
    ordinal,jobId,category:categories[ordinal],successorJobId:ordinal===0?jobs[1]:null,
    reservation:ordinal<2?'RECORDED':'NO_RECORDED_RESERVATION',verifiedStages:ordinal===1?2:0,
    unresolvedStages:0,admittedOperations:0,proofSha256:ordinal<2?'a'.repeat(64):null,proofWorkerVersion:ordinal===1?workerVersion:null,
  }))};
  const requestPaths=[];
  const read=body=>runSerialUatIdentity('READ_ROUND_EVIDENCE',env,async(url,options)=>{
    const path=new URL(url).pathname;
    requestPaths.push(path);
    if(path==='/round-identity/read')return Response.json({state:'EXISTING',roundId});
    assert.equal(path,'/round-control/read-evidence');
    assert.equal(options.headers['x-uat-round-id'],roundId);
    return Response.json(body);
  });
  assert.deepEqual((await read(response)).counts,counts);
  assert.deepEqual(requestPaths,['/round-identity/read','/round-control/read-evidence']);
  for(const corrupt of [
    body=>{body.counts.PARKED=2;},
    body=>{body.members[3].jobId=body.members[2].jobId;},
    body=>{body.members[0].successorJobId=body.members[3].jobId;},
    body=>{body.members[1].verifiedStages=-1;},
    body=>{body.workerVersion=runId;},
  ]){
    const broken=structuredClone(response);
    corrupt(broken);
    await assert.rejects(read(broken),/ROUND_EVIDENCE_UNVERIFIED/);
  }
});

test('CLOSE_ROUND attempts the close once and reads the same closed snapshot after a lost reply', async () => {
  const { runSerialUatIdentity } = await import('../scripts/issue348-serial-uat-runner.mjs');
  const { buildSerialUatFixture } = await import('../scripts/issue348-serial-uat-plan.mjs');
  const runId = '76735480-fcc8-4b8e-bfa1-e550a630b377', month = '2026-11', caseId = 'four-statuses';
  const { planSha256 } = await buildSerialUatFixture({ runId, month, caseId });
  const workerVersion = '6fdd6917-3431-4b8c-8f56-9b391ad3bfff';
  const env = {
    ISSUE348_UAT_RUN_ID: runId, ISSUE348_UAT_MONTH: month, ISSUE348_UAT_CASE: caseId,
    ISSUE348_UAT_PLAN_SHA256: planSha256, ISSUE348_UAT_WORKER_VERSION: workerVersion,
    ISSUE348_UAT_WORKER_ORIGIN: 'http://127.0.0.1:8787', ISSUE348_UAT_ORIGIN_FINGERPRINT: 'a'.repeat(64),
    ISSUE348_UAT_IDENTITY_TOKEN: 'f'.repeat(43), ISSUE348_UAT_D1_ID: runId,
    ISSUE348_UAT_SPREADSHEET_ID: 'synthetic-uat-review-book',
  };
  const counts = { VERIFIED: 1, PARKED: 1, RECONCILE: 1, NOT_STARTED: 1 };
  const response = {
    state: 'CLOSED', roundId, workerVersion, selected: 4, counts,
    members: jobs.map((jobId, ordinal) => ({
      ordinal, jobId, category: categories[ordinal], closedCategory: categories[ordinal],
      successorJobId: ordinal === 0 ? jobs[1] : null,
      reservation: ordinal < 2 ? 'RECORDED' : 'NO_RECORDED_RESERVATION',
      verifiedStages: ordinal === 1 ? 4 : 0, admittedOperations: 0, unresolvedStages: 0,
      proofSha256: ordinal < 2 ? 'c'.repeat(64) : null, proofWorkerVersion: ordinal === 1 ? workerVersion : null,
    })),
  };
  for (const state of ['CLOSED', 'OPEN']) {
    const paths = [];
    const result = runSerialUatIdentity('CLOSE_ROUND', env, async url => {
      const path = new URL(url).pathname;
      paths.push(path);
      if (path === '/round-identity/read') return Response.json({ state: 'EXISTING', roundId });
      if (path === '/round-control/close') throw Error('synthetic lost response');
      assert.equal(path, '/round-control/read-evidence');
      return Response.json({ ...response, state });
    });
    if (state === 'CLOSED') assert.deepEqual((await result).counts, counts);
    else await assert.rejects(result, /ROUND_CLOSE_UNKNOWN/);
    assert.deepEqual(paths, ['/round-identity/read', '/round-control/close', '/round-control/read-evidence']);
  }
});

const require = createRequire(import.meta.url);
const { openSerialRound } = require('../dist/admin/serial-round-store.js');
const { closeUatRound, readUatRoundEvidence } = require('../dist/uat/issue348-serial-round-evidence.js');

async function closeFixture(t) {
  const h = expenseSqlite();
  t.after(() => h.close());
  if (releaseSchemaOnly) {
    const release = new Set(migrationFiles({ draft: false }).map(({ name }) => name));
    for (const { name, url } of migrationFiles({ draft: true })) {
      if (!release.has(name)) h.sqlite.exec(readFileSync(url, 'utf8'));
    }
  }
  const folder = new URL('../migrations-uat/', import.meta.url);
  for (const file of readdirSync(folder).filter(name => name.endsWith('.sql')).sort()) {
    h.sqlite.exec(readFileSync(new URL(file, folder), 'utf8'));
  }
  const now = '2026-11-30T10:00:00.000Z';
  const namespace = 'a'.repeat(32);
  const scope = { db: h.DB, roundId, workbook: 'synthetic-uat-review-book', binding: 'a'.repeat(64),
    fingerprint: 'b'.repeat(64), month: '2026-11', memberExpenses: jobs.slice(0, 2).map(id => `exp_${namespace}_${id}`) };
  // Model the synthetic activation receipt and the corresponding post-cutover source cohort.
  const cutoverTrigger = h.sqlite.prepare("SELECT sql FROM sqlite_master WHERE name='continuous_daily_cutover_prepared'").get().sql;
  h.sqlite.exec('DROP TRIGGER continuous_daily_cutover_prepared; DROP TRIGGER serial_job_provenance_not_ready; DROP TRIGGER serial_source_provenance_not_ready');
  h.sqlite.prepare("INSERT INTO continuous_daily_cutovers VALUES(?,1,'legacy',2,'daily',3,'raw',4,'detail','claim',0,'ACTIVE','now','now')").run(scope.workbook);
  h.sqlite.exec(cutoverTrigger);
  h.sqlite.prepare("INSERT INTO serial_source_provenance_activation VALUES(1,?,?,'now')").run(scope.workbook, namespace);
  h.sqlite.prepare("INSERT INTO serial_job_provenance_activation VALUES(1,?,'now')").run(scope.workbook);
  h.sqlite.prepare('INSERT INTO issue348_uat_round_identity VALUES(?,?,?)').run('c'.repeat(64), 'd'.repeat(64), roundId);
  h.sqlite.prepare('INSERT INTO issue348_uat_binding_guard VALUES(1,?)').run(scope.binding);
  const expense = h.sqlite.prepare(`INSERT INTO expense_events
    (expense_id,message_id,line_user_id,description,amount_satang,payment_key,source_wallet,category,transaction_date,status,created_at,serial_source_namespace)
    VALUES(?,?,'synthetic','fixture',123,'transfer','SHOP_BANK','ingredients','2026-11-30','WAITING_CONFIRM',?,?)`);
  const job = h.sqlite.prepare(`INSERT INTO sync_jobs
    (job_id,entity_type,entity_key,entity_version,trace_id,status,attempt_count,serial_provenance_version,updated_at)
    VALUES(?,'EXPENSE',?,1,?,'PENDING',0,1,?)`);
  scope.memberExpenses.forEach((id, i) => {
    expense.run(id, `message-${i}`, now, namespace);
    h.sqlite.prepare("UPDATE expense_events SET status='CONFIRMED' WHERE expense_id=?").run(id);
    job.run(jobs[i], id, `trace-${i}`, now);
  });
  h.sqlite.prepare("UPDATE sync_jobs SET status='REVIEW',attempt_count=1 WHERE job_id=?").run(jobs[0]);
  // The synthetic fixture activates only the round membership and reservation fence.
  h.sqlite.exec('DROP TRIGGER serial_pilot_fence_not_ready; DROP TRIGGER issue348_uat_round_fence_marker_guard');
  h.sqlite.prepare('INSERT INTO serial_pilot_round_fence_activation VALUES(1,?)').run(now);
  const bindGuard = h.sqlite.prepare("SELECT sql FROM sqlite_schema WHERE name='issue348_uat_round_fence_workbook_guard'").get().sql;
  h.sqlite.exec('DROP TRIGGER issue348_uat_round_fence_workbook_guard');
  assert.ok(await openSerialRound(h.DB, roundId, null, now, jobs.slice(0, 2),
    { spreadsheetId: scope.workbook, fingerprint: scope.fingerprint }));
  h.sqlite.exec(bindGuard);
  return { ...h, scope, now };
}

test('D1 records one result per round member, recovers the committed close and fences late reservations', async t => {
  const h = await closeFixture(t);
  assert.equal((await readUatRoundEvidence(h.scope)).state, 'OPEN');
  const batch = h.DB.batch;
  h.DB.batch = async function (statements) {
    const result = await batch.call(this, statements);
    if (statements.some(statement => statement.sql.includes('INSERT INTO issue348_uat_round_closes'))) {
      throw Error('synthetic lost commit acknowledgement');
    }
    return result;
  };
  const results = await Promise.all([closeUatRound(h.scope), closeUatRound(h.scope)]);
  assert.equal(results[0]?.state, 'CLOSED');
  assert.deepEqual(results[0], results[1]);
  assert.deepEqual(results[0].counts, { VERIFIED: 0, PARKED: 0, RECONCILE: 1, NOT_STARTED: 1 });
  assert.deepEqual(h.sqlite.prepare('SELECT job_id,category FROM issue348_uat_round_results ORDER BY ordinal').all().map(row => Object.values(row)),
    [[jobs[0], 'RECONCILE'], [jobs[1], 'NOT_STARTED']]);
  assert.throws(() => h.sqlite.prepare(`INSERT INTO admin_audit(id,action,entity_key,reason,before_json,after_json,created_at)
    VALUES('late-c','ISSUE296_SERIAL_EXPENSE_HANDOVER',?,'test','{}',?,?)`)
    .run(jobs[1], JSON.stringify({ roundId }), h.now), /closed to reservations/);
  assert.throws(() => h.sqlite.exec('UPDATE issue348_uat_round_closes SET closed_at=closed_at'), /immutable/);
  assert.throws(() => h.sqlite.exec('DELETE FROM issue348_uat_round_closes'), /retained/);
  h.sqlite.prepare("UPDATE sync_jobs SET status='REVIEW',attempt_count=1 WHERE job_id=?").run(jobs[1]);
  assert.deepEqual(await readUatRoundEvidence({ ...h.scope }), results[0]);
  assert.equal(await readUatRoundEvidence({ ...h.scope, fingerprint: 'e'.repeat(64) }), null);
  assert.deepEqual(h.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

test('D1 rechecks the unknown claim and rolls back a close when the observed state changes', async t => {
  const h = await closeFixture(t);
  const batch = h.DB.batch;
  h.DB.batch = async function (statements) {
    if (statements.some(statement => statement.sql.includes('INSERT INTO issue348_uat_round_closes'))) {
      h.sqlite.prepare(`INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,created_at,updated_at)
        VALUES(?,'unresolved','REVIEW',?,?)`).run(h.scope.workbook, h.now, h.now);
    }
    return batch.call(this, statements);
  };
  await assert.rejects(closeUatRound(h.scope), /malformed JSON/);
  assert.equal((await readUatRoundEvidence(h.scope)).state, 'OPEN');
  assert.equal(await closeUatRound(h.scope), null);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM issue348_uat_round_results').get().n, 0);
  assert.equal(h.sqlite.prepare('SELECT operation_token FROM stable_workbook_claims').get().operation_token, 'unresolved');
});

test('the unresolved reserved B retains its claim and original DETAIL journal when the round closes', async t => {
  const h = await closeFixture(t);
  const [b, c] = jobs;
  const epoch = 'normal_pilot296_synthetic_B', claim = 'synthetic-expired-operation';
  const after = JSON.stringify({ roundId, epoch, version: '6fdd6917-3431-4b8c-8f56-9b391ad3bfff' });
  h.sqlite.prepare(`INSERT INTO admin_audit(id,action,entity_key,reason,before_json,after_json,created_at)
    VALUES('synthetic-b-reserve','ISSUE296_PAUSED_NOTICE_HANDOVER',?,?,?,?,?)`)
    .run(b, h.scope.fingerprint, JSON.stringify({ book: h.scope.workbook }), after, h.now);
  h.sqlite.prepare("INSERT INTO stable_recovery_epochs VALUES(?,?,'REVIEW','EXPENSE',?,1,?,?)")
    .run(epoch, h.scope.workbook, h.scope.memberExpenses[0], h.now, h.now);
  h.sqlite.prepare("INSERT INTO stable_recovery_operations VALUES(?,?,'ADMITTED',?,NULL)").run(claim, epoch, h.now);
  h.sqlite.prepare(`INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,created_at,updated_at)
    VALUES(?,?,'REVIEW',?,?)`).run(h.scope.workbook, claim, h.now, h.now);
  h.sqlite.prepare("INSERT INTO stable_projection_writes VALUES(?,'EXPENSE',?,'DETAIL',4,'detail',1,?,?,'IN_FLIGHT',?)")
    .run(h.scope.workbook, h.scope.memberExpenses[0] + '|item_fixture', 'd'.repeat(64), claim, h.now);
  const result = await closeUatRound(h.scope);
  assert.equal(result?.state, 'CLOSED');
  assert.deepEqual(result.members.map(member => [member.jobId, member.category, member.reservation]), [
    [b, 'RECONCILE', 'RECORDED'], [c, 'NOT_STARTED', 'NO_RECORDED_RESERVATION'],
  ]);
  assert.equal(result.members[0].unresolvedStage, 'DETAIL');
  assert.equal(result.members[0].claim, 'EXACT_EPOCH_OPERATION');
  assert.deepEqual(Object.values(h.sqlite.prepare('SELECT operation_token,state FROM stable_workbook_claims').get()), [claim, 'REVIEW']);
  assert.deepEqual(Object.values(h.sqlite.prepare('SELECT operation_token,state FROM stable_projection_writes').get()), [claim, 'IN_FLIGHT']);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS n FROM admin_audit WHERE action='ISSUE296_SERIAL_EXPENSE_HANDOVER'").get().n, 0);
});

test('a source revision change during close rolls back even when categories are unchanged', async t => {
  const h = await closeFixture(t);
  const batch = h.DB.batch;
  h.DB.batch = async function (statements) {
    if (statements.some(statement => statement.sql.includes('INSERT INTO issue348_uat_round_closes'))) {
      h.sqlite.prepare("UPDATE expense_events SET description='changed fixture' WHERE expense_id=?").run(h.scope.memberExpenses[0]);
    }
    return batch.call(this, statements);
  };
  await assert.rejects(closeUatRound(h.scope), /malformed JSON/);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM issue348_uat_round_closes').get().n, 0);
  assert.equal((await readUatRoundEvidence(h.scope)).state, 'OPEN');
});

test('the D1 insert guard rejects fabricated FINAL proofs and a missing reservation fence', async t => {
  const h = await closeFixture(t);
  const open = await readUatRoundEvidence(h.scope);
  const fabricated = {
    ...open, state: 'CLOSED', counts: { VERIFIED: 2, PARKED: 0, RECONCILE: 0, NOT_STARTED: 0 },
    members: open.members.map(member => ({
      ...member, category: 'VERIFIED', closedCategory: 'VERIFIED', missing: null,
      proofSha256: 'd'.repeat(64), proofWorkerVersion: jobs[0],
    })),
  };
  assert.throws(() => h.sqlite.prepare(`INSERT INTO issue348_uat_round_closes
    (round_id,spreadsheet_id,binding_sha256,fingerprint,fixture_month,member_expenses,evidence,closed_at)
    VALUES(?,?,?,?,?,json(?),json(?),strftime('%Y-%m-%dT%H:%M:%fZ','now'))`)
    .run(roundId, h.scope.workbook, h.scope.binding, h.scope.fingerprint, h.scope.month,
      JSON.stringify(h.scope.memberExpenses), JSON.stringify(fabricated)), /scope or membership changed/);

  h.sqlite.exec('DROP TRIGGER issue348_uat_round_close_no_reservation');
  await assert.rejects(closeUatRound(h.scope), /scope or membership changed/);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM issue348_uat_round_closes').get().n, 0);
});

test('duplicate JSON labels cannot change the result read by a restarted Worker', async t => {
  const h = await closeFixture(t);
  const open = await readUatRoundEvidence(h.scope);
  const closed = { ...open, state: 'CLOSED',
    members: open.members.map(member => ({ ...member, closedCategory: member.category })) };
  const ambiguous = JSON.stringify(closed).replace('"category":"RECONCILE"', '"category":"RECONCILE","category":"VERIFIED"');
  assert.equal(JSON.parse(ambiguous).members[0].category, 'VERIFIED');
  assert.throws(() => h.sqlite.prepare(`INSERT INTO issue348_uat_round_closes
    (round_id,spreadsheet_id,binding_sha256,fingerprint,fixture_month,member_expenses,evidence,closed_at)
    VALUES(?,?,?,?,?,json(?),json(?),strftime('%Y-%m-%dT%H:%M:%fZ','now'))`)
    .run(roundId, h.scope.workbook, h.scope.binding, h.scope.fingerprint, h.scope.month,
      JSON.stringify(h.scope.memberExpenses), ambiguous), /scope or membership changed/);
  assert.equal((await readUatRoundEvidence(h.scope)).state, 'OPEN');
});
