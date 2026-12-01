import test from 'node:test';
import assert from 'node:assert/strict';
import { calculatePayroll } from '../dist/domain/payroll.js';
import { generateDefaultSchedule } from '../dist/admin/shift-schedule.js';
import { correctAttendance } from '../dist/admin/attendance-correction.js';
import { AttendanceCoordinator } from '../dist/durable/attendance-coordinator.js';
import { applyPayrollRange, previewPayrollRange } from '../dist/payroll/range.js';
import { recalculateDailyPayroll } from '../dist/payroll/recalculate.js';
import workerModule from '../dist/index.js';
import { expenseSqlite } from './helpers/expense-sqlite.mjs';

const effectiveFrom = '2026-11-26';
const worker = workerModule.default;
const employee = {
  employeeId: 'TEST_PAYROLL', staffName: 'Synthetic payroll', lineUserId: 'PENDING_TEST_PAYROLL',
  scheduledIn: '04:00', scheduledOut: '16:00', dailyWageSatang: 55000,
  graceMin: 5, lateDeductionSatang: 10000, earlyDeductionSatang: 0,
  canSubmitExpense: false, status: 'ACTIVE',
};

function payroll(workDate, timeIn, options = {}) {
  return calculatePayroll({
    employee, timeIn, timeOut: '16:00', review: false,
    day: { workDate, fixedLateEffectiveFrom: effectiveFrom }, ...options,
  });
}

test('activated cutoff follows Bangkok work date and charges one flat amount', () => {
  const scenarios = [
    ['2026-11-27', '04:00', '04:00', 0, 0],
    ['2026-11-27', '04:01', '04:00', 1, 5000],
    ['2026-11-28', '03:29', '03:30', 0, 0],
    ['2026-11-28', '03:30', '03:30', 0, 0],
    ['2026-11-28', '03:31', '03:30', 1, 5000],
    ['2026-11-29', '05:00', '03:30', 90, 5000],
    ['2026-11-30', '04:01', '04:00', 1, 5000],
  ];
  for (const [workDate, timeIn, cutoff, minutes, deduction] of scenarios) {
    const result = payroll(workDate, timeIn);
    assert.equal(result.scheduledIn, cutoff, workDate);
    assert.equal(result.lateMinutes, minutes, workDate + ' ' + timeIn);
    assert.equal(result.appliedLateDeductionSatang, deduction);
    assert.equal(result.confirmedWageSatang, 55000 - deduction);
  }
});

test('activated rule preserves opt-outs and applies only one missing-punch or late deduction', () => {
  const exempt = payroll('2026-11-29', '04:00', { employee: { ...employee, lateDeductionSatang: 0 } });
  assert.equal(exempt.lateMinutes, 30);
  assert.equal(exempt.appliedLateDeductionSatang, 0);
  const missingOut = payroll('2026-11-29', '04:00', { timeOut: null });
  assert.equal(missingOut.lateDeductionSatang, 5000);
  assert.equal(missingOut.appliedLateDeductionSatang, 0);
  assert.equal(missingOut.appliedMissingPunchDeductionSatang, 27500);
  assert.equal(missingOut.pendingWageSatang, 27500);
  assert.equal(missingOut.confirmedWageSatang, 0);
});

test('older and disabled days retain the old tiered policy', () => {
  assert.equal(payroll('2026-11-22', '04:31').appliedLateDeductionSatang, 10000);
  const disabled = payroll('2026-11-29', '04:31', { day: { workDate: '2026-11-29' } });
  assert.equal(disabled.lateMinutes, 31);
  assert.equal(disabled.appliedLateDeductionSatang, 10000);
});

function payrollFixture(t) {
  const fixture = expenseSqlite();
  t.after(() => fixture.close());
  const { env, sqlite } = fixture;
  env.PAYROLL_FIXED_LATE_EFFECTIVE_FROM = effectiveFrom;
  sqlite.prepare(`INSERT INTO employees(employee_id,staff_name,line_user_id,scheduled_in,scheduled_out,
    daily_wage_satang,grace_min,late_deduction_satang,status,updated_at)
    VALUES(?,?,?,?,?,55000,5,5000,'ACTIVE','2026-11-19')`).run(
    employee.employeeId, employee.staffName, employee.lineUserId, employee.scheduledIn, employee.scheduledOut,
  );
  return fixture;
}

test('new default shifts use the date-specific cutoff and rerunning preserves existing rows', async t => {
  const { env, sqlite } = payrollFixture(t);
  const request = {
    employeeIds: [employee.employeeId], fromDate: '2026-11-27', toDate: '2026-11-29',
    scheduledIn: '04:00', scheduledOut: '16:00', changedBy: 'TEST_OWNER', reason: 'Synthetic roster',
  };
  assert.deepEqual(await generateDefaultSchedule(env, request), { inserted: 3, existing: 0, requested: 3 });
  const starts = () => sqlite.prepare('SELECT scheduled_in FROM employee_shift_days ORDER BY work_date').all().map(r => r.scheduled_in);
  assert.deepEqual(starts(), ['04:00', '03:30', '03:30']);
  assert.deepEqual(await generateDefaultSchedule(env, request), { inserted: 0, existing: 3, requested: 3 });
  assert.deepEqual(starts(), ['04:00', '03:30', '03:30']);
});

test('preview and apply agree, persist the new day terms, and replay the same run safely', async t => {
  const { env, sqlite } = payrollFixture(t);
  sqlite.prepare(`INSERT INTO attendance_daily(employee_id,work_date,scheduled_in,scheduled_out,grace_min,
    late_deduction_satang,early_deduction_satang,time_in,time_out,daily_wage_satang,confirmed_wage_satang,
    daily_wage_snapshot_satang,net_pay_satang,pay_status,wage_source_id,updated_at)
    VALUES(?,'2026-11-28','04:00','16:00',5,0,0,'03:31','16:00',55000,55000,55000,55000,
      'READY','SYNTHETIC_WAGE_SNAPSHOT','2026-11-28')`).run(employee.employeeId);
  const range = { fromDate: '2026-11-26', toDate: '2026-12-02', runId: 'synthetic-payroll-406' };
  const readDaily = () => sqlite.prepare(`SELECT scheduled_in,grace_min,late_deduction_satang,
    confirmed_wage_satang,daily_wage_snapshot_satang,payroll_policy_code,version FROM attendance_daily`).get();
  const before = readDaily();
  const preview = await previewPayrollRange(env, range);
  assert.deepEqual(readDaily(), before, 'preview is read only');
  assert.equal(preview.rows[0].lateMinutes, 1);
  assert.equal(preview.rows[0].lateDeductionBaht, 50);
  const applied = await applyPayrollRange(env, range);
  assert.deepEqual(applied.preview, preview);
  const stored = readDaily();
  assert.equal(stored.scheduled_in, '03:30');
  assert.equal(stored.grace_min, 0);
  assert.equal(stored.late_deduction_satang, 5000);
  assert.equal(stored.confirmed_wage_satang, 50000);
  assert.equal(stored.daily_wage_snapshot_satang, 55000);
  assert.notEqual(stored.payroll_policy_code, before.payroll_policy_code);
  const weekly = sqlite.prepare('SELECT late_deduction_total_satang,confirmed_amount_satang FROM payroll_weekly').get();
  assert.equal(weekly.late_deduction_total_satang, 5000);
  assert.equal(weekly.confirmed_amount_satang, 50000);
  assert.equal((await applyPayrollRange(env, range)).alreadyApplied, true);
  assert.deepEqual(readDaily(), stored);
  delete env.PAYROLL_FIXED_LATE_EFFECTIVE_FROM;
  sqlite.exec('UPDATE employees SET late_deduction_satang=0');
  assert.deepEqual(await previewPayrollRange(env, range), preview);
});

test('attendance persists the weekend cutoff and charges once across punches and redelivery', async t => {
  const { env, sqlite } = payrollFixture(t);
  const store = new Map();
  const coordinator = new AttendanceCoordinator({
    blockConcurrencyWhile: run => run(),
    storage: { transaction: run => run({ get: key => store.get(key), put: (key, value) => store.set(key, value) }) },
  }, env);
  async function punch(id, officialTime) {
    const input = {
      employee, workDate: '2026-11-29', officialTime, messageId: id, webhookEventId: id,
      imageSha256: id, imageKey: '', traceId: id, lineTime: officialTime, lineDiffMinutes: 0,
      photoDateTime: null, gpsLat: null, gpsLng: null, distanceM: null,
      attendanceSource: 'PHOTO_TIMESTAMP_GPS', clockEvidence: true, clockConfidence: 1, overlayRawText: '',
      validationCode: 'OK', validationNote: '', reading: { confidence: 1, needsNewPhoto: false },
    };
    const request = new Request('https://attendance.local/commit', { method: 'POST', body: JSON.stringify(input) });
    return (await coordinator.fetch(request)).json();
  }
  assert.equal((await punch('synthetic-in', '03:31')).punchType, 'IN');
  assert.equal((await punch('synthetic-out', '16:00')).confirmedWageSatang, 50000);
  assert.equal((await punch('synthetic-out', '16:00')).punchType, 'DUPLICATE');
  const daily = sqlite.prepare('SELECT scheduled_in,late_minutes,late_deduction_applied_satang FROM attendance_daily').get();
  assert.deepEqual({ ...daily }, { scheduled_in: '03:30', late_minutes: 1, late_deduction_applied_satang: 5000 });
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM attendance_events').get().count, 2);
});

test('admin correction records the new cutoff while preserving the saved wage and audit', async t => {
  const { env, sqlite } = payrollFixture(t);
  env.ATTENDANCE_COORDINATOR = {
    idFromName: key => key,
    get: () => ({ fetch: async () => Response.json({ ok: true }) }),
  };
  await correctAttendance(env, {
    employeeId: employee.employeeId, workDate: '2026-11-28',
    timeIn: '03:31', timeOut: '16:00', reason: 'Synthetic correction for verified clocks',
  });
  const daily = () => sqlite.prepare('SELECT scheduled_in,daily_wage_snapshot_satang,confirmed_wage_satang FROM attendance_daily').get();
  assert.deepEqual({ ...daily() }, { scheduled_in: '03:30', daily_wage_snapshot_satang: 55000, confirmed_wage_satang: 50000 });
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM admin_audit WHERE action='ATTENDANCE_CORRECTION'").get().count, 1);
});

function seedLegacyDay(sqlite, { review = 0, timeIn = '03:31', deduction = 0 } = {}) {
  sqlite.prepare(`INSERT INTO attendance_daily(employee_id,work_date,scheduled_in,scheduled_out,grace_min,
    late_deduction_satang,early_deduction_satang,time_in,time_out,daily_wage_satang,confirmed_wage_satang,
    daily_wage_snapshot_satang,net_pay_satang,pay_status,review_flag,wage_source_id,updated_at)
    VALUES(?,'2026-11-28','04:00','16:00',5,?,0,?,'16:00',55000,55000,55000,55000,
      'READY',?,'SYNTHETIC_WAGE_SNAPSHOT','2026-11-28')`).run(employee.employeeId, deduction, timeIn, review);
}

const workWeek = { fromDate: '2026-11-26', toDate: '2026-12-02', runId: 'synthetic-payroll-review' };

test('a future effective date keeps the previous write behavior on an older day', async t => {
  const { env, sqlite } = payrollFixture(t);
  seedLegacyDay(sqlite, { timeIn: '04:31', deduction: 5000 });
  sqlite.exec('UPDATE employees SET late_deduction_satang=0');
  env.PAYROLL_FIXED_LATE_EFFECTIVE_FROM = '2026-12-01';
  assert.equal((await previewPayrollRange(env, workWeek)).rows[0].lateDeductionBaht, 0);
  await recalculateDailyPayroll(env, employee.employeeId, '2026-11-28');
  assert.equal(sqlite.prepare('SELECT confirmed_wage_satang FROM attendance_daily').get().confirmed_wage_satang, 55000);
});

test('review estimates stay pending in the preview, run ledger, and weekly payable amount', async t => {
  const { env, sqlite } = payrollFixture(t);
  seedLegacyDay(sqlite, { review: 1 });
  const preview = await previewPayrollRange(env, workWeek);
  assert.equal(preview.totalConfirmedPayBaht, 0);
  assert.equal(preview.totalPendingPayBaht, 500);
  assert.equal(preview.totalNetPayBaht, 500);
  const applied = await applyPayrollRange(env, workWeek);
  assert.deepEqual(applied.preview, preview);
  assert.equal(sqlite.prepare('SELECT total_net_pay_satang FROM payroll_runs').get().total_net_pay_satang, 0);
  const week = sqlite.prepare('SELECT confirmed_amount_satang,pending_amount_satang FROM payroll_weekly').get();
  assert.deepEqual({ ...week }, { confirmed_amount_satang: 0, pending_amount_satang: 50000 });
});

test('overlapping recalculation cannot replace the fixed terms stored by the first commit', async t => {
  const { env, sqlite, DB } = payrollFixture(t);
  seedLegacyDay(sqlite);
  const reached = Promise.withResolvers(), release = Promise.withResolvers();
  let held = false;
  const prepare = DB.prepare.bind(DB);
  DB.prepare = sql => {
    const statement = prepare(sql);
    if (!held && sql.includes('FROM ot_requests')) {
      held = true;
      const read = statement.first.bind(statement);
      statement.first = async () => { reached.resolve(); await release.promise; return read(); };
    }
    return statement;
  };
  const initial = recalculateDailyPayroll(env, employee.employeeId, '2026-11-28');
  await reached.promise;
  sqlite.exec('UPDATE employees SET late_deduction_satang=0');
  try {
    await recalculateDailyPayroll(env, employee.employeeId, '2026-11-28');
  } finally {
    release.resolve();
  }
  await initial;
  const saved = sqlite.prepare('SELECT version,late_deduction_satang,confirmed_wage_satang FROM attendance_daily').get();
  assert.deepEqual({ ...saved }, { version: 3, late_deduction_satang: 0, confirmed_wage_satang: 55000 });
});

test('legacy apply reports the committed confirmed amount with the optional policy off', async t => {
  const { env, sqlite } = payrollFixture(t);
  delete env.PAYROLL_FIXED_LATE_EFFECTIVE_FROM;
  seedLegacyDay(sqlite, { timeIn: '04:31', deduction: 5000 });
  sqlite.exec('UPDATE employees SET late_deduction_satang=0');
  assert.equal((await previewPayrollRange(env, workWeek)).totalConfirmedPayBaht, 550);
  const applied = await applyPayrollRange(env, workWeek);
  assert.equal(applied.preview.totalConfirmedPayBaht, 550);
  assert.equal(sqlite.prepare('SELECT total_net_pay_satang FROM payroll_runs').get().total_net_pay_satang, 55000);
});

test('health rejects an impossible payroll date without blocking unrelated HTTP routing', async () => {
  const env = {
    PAYROLL_FIXED_LATE_EFFECTIVE_FROM: '2026-11-31', LINE_CHANNEL_SECRET: 'synthetic',
    LINE_CHANNEL_ACCESS_TOKEN: 'synthetic', LINE_OWNER_USER_ID: 'U' + 'a'.repeat(32), ADMIN_TOKEN: 'a'.repeat(40),
    GOOGLE_SERVICE_ACCOUNT_EMAIL: 'synthetic@example.invalid', GOOGLE_PRIVATE_KEY_BASE64: 'synthetic',
    GOOGLE_SPREADSHEET_ID: 'synthetic',
  };
  const health = await worker.fetch(new Request('https://fixture.invalid/health'), env, {});
  assert.equal(health.status, 503);
  assert.ok((await health.json()).missing.includes('PAYROLL_FIXED_LATE_EFFECTIVE_FROM'));
  const unrelated = await worker.fetch(new Request('https://fixture.invalid/unrelated'), env, {});
  assert.equal(unrelated.status, 404);
});
