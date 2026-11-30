import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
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
