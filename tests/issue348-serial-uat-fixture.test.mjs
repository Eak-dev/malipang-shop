import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import test from 'node:test';

const moduleUrl = new URL('../scripts/issue348-serial-uat-fixture.mjs', import.meta.url);
const runId = 'a3a7858f-c585-44c3-9e8a-95906baf3ca1';
const selections = ['success', 'safe-hold', 'google-ack-lost', 'google-ack-stays-unknown',
  'runner-stops-after-b', 'runner-stops-after-c', 'successor-race', 'cross-month',
  'worker-replaced', 'worker-replaced-unreadable', 'many-detail', 'four-statuses'];

async function loadFixture() {
  assert.ok(existsSync(moduleUrl), 'UAT needs reproducible synthetic fixture inputs');
  return (await import(moduleUrl)).buildSerialUatFixture;
}

test('each UAT case has a stable fingerprint and excludes A from its selected jobs', async () => {
  const build = await loadFixture();
  const fixtures = await Promise.all(selections.map(caseId => build({ caseId, runId, month: '2026-11' })));
  assert.equal(new Set(fixtures.map(x => x.planSha256)).size, selections.length);
  for (const { plan, planSha256 } of fixtures) {
    assert.equal(plan.schema, 'MALIPANG_ISSUE348_SERIAL_UAT_FIXTURE_V1');
    assert.equal(planSha256, createHash('sha256').update(JSON.stringify(plan)).digest('hex'));
    assert.equal((await build({ caseId: plan.caseId, runId, month: '2026-11' })).planSha256, planSha256);
    assert.equal(plan.expenses[0].role, 'A');
    assert.deepEqual(plan.selectedRoles.slice(0, 2), ['B', 'C']);
    assert.ok(!plan.selectedRoles.includes('A'));
    assert.equal(new Set(plan.expenses.map(x => x.fixtureKey)).size, plan.expenses.length);
    assert.ok(plan.expenses.every(x => x.amountSatang > 0 && x.description.includes('Synthetic')));
  }
});

test('rollover spans two months, multiple DETAIL totals balance, and all four categories have one expected job', async () => {
  const build = await loadFixture();
  const cross = (await build({ caseId: 'cross-month', runId, month: '2026-12' })).plan;
  assert.deepEqual(cross.expenses.map(x => x.transactionDate), ['2026-12-31', '2026-12-31', '2026-12-31']);
  assert.equal(cross.readbackMonth, '2027-01');
  assert.deepEqual(cross.expectedCategories, { B: 'VERIFIED', C: 'NOT_STARTED' });
  assert.equal(cross.expectedSuccessorReservations, 0);
  const many = (await build({ caseId: 'many-detail', runId, month: '2026-11' })).plan;
  const b = many.expenses.find(x => x.role === 'B');
  assert.equal(b.details.length, 12);
  assert.equal(b.details.reduce((total, x) => total + x.lineTotalSatang, 0), b.amountSatang);
  const four = (await build({ caseId: 'four-statuses', runId, month: '2026-11' })).plan;
  assert.deepEqual(four.selectedRoles, ['B', 'C', 'D', 'E']);
  assert.deepEqual(four.expectedCategories, { B: 'PARKED', C: 'VERIFIED', D: 'RECONCILE', E: 'NOT_STARTED' });
  assert.equal(four.expectedSuccessorReservations, 1);
  const unknown = (await build({ caseId: 'google-ack-stays-unknown', runId, month: '2026-11' })).plan;
  assert.deepEqual(unknown.expectedCategories, { B: 'RECONCILE', C: 'NOT_STARTED' });
  assert.equal(unknown.expectedSuccessorReservations, 0);
});

test('fixture inputs reject unknown scenarios and malformed run IDs or months', async () => {
  const build = await loadFixture();
  const base = { caseId: 'success', runId, month: '2026-11' };
  for (const override of [{ caseId: 'other' }, { runId: '..' }, { month: '2026-13' }, { month: '2026-011' }]) {
    await assert.rejects(build({ ...base, ...override }), { message: 'ISSUE348_UAT_FIXTURE_INPUT_INVALID' });
  }
});
