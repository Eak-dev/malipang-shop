import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { verifyPayrollAttendanceReport } from '../scripts/verify-prod-payroll-attendance-report.mjs';

const require = createRequire(import.meta.url);
const { handleAdmin } = require('../dist/admin/handler.js');
const token = 'fixture-admin-token-for-payroll-attendance-report';
const path = '/admin/payroll/attendance-report';
const workerVersion = '42700000-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
const expectedWorkerVersionSha256 = createHash('sha256').update(workerVersion).digest('hex');

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE employees(employee_id TEXT PRIMARY KEY, staff_name TEXT, status TEXT);
    CREATE TABLE attendance_daily(
      employee_id TEXT, work_date TEXT, time_in TEXT, time_out TEXT, pay_status TEXT, version INTEGER,
      daily_wage_satang INTEGER, daily_wage_snapshot_satang INTEGER,
      confirmed_wage_satang INTEGER, pending_wage_satang INTEGER, late_deduction_applied_satang INTEGER,
      missing_punch_deduction_satang INTEGER, net_pay_satang INTEGER,
      PRIMARY KEY(employee_id, work_date)
    );
    INSERT INTO employees VALUES ('staff-a', '=Example, Team', 'ACTIVE'), ('staff-b', 'No payroll row', 'ACTIVE'),
      ('staff-c', 'Former payroll record', 'INACTIVE'), ('staff-d', 'Inactive without payroll', 'INACTIVE');
  `);
  const insert = db.prepare('INSERT INTO attendance_daily VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const punches = [
    ['2026-11-18', '04:01'], ['2026-11-20', '04:00'], ['2026-11-21', '03:31'],
    ['2026-11-22', '03:30'], ['2026-11-23', '04:01'], ['2026-11-24', '03:59'],
    ['2026-11-25', null], ['2026-11-26', '04:99'],
  ];
  for (const [date, time] of punches) {
    const pending = date === '2026-11-25';
    const actualDeduction = date === '2026-11-23' ? 900 : 0;
    const net = 45000 - actualDeduction;
    insert.run('staff-a', date, time, '12:00', pending ? 'REVIEW' : 'READY',
      3, 50000, 45000, pending ? 0 : net, pending ? net : 0, actualDeduction, 0, net);
  }
  insert.run('staff-c', '2026-11-21', '03:20', '12:00', 'READY', 2, 50000, null, 50000, 0, 0, 0, 50000);
  let reads = 0;
  const env = { ADMIN_TOKEN: token, CF_VERSION_METADATA: { id: workerVersion }, DB: {
    prepare(sql) {
      assert.match(sql, /^\s*SELECT\b/i);
      reads += 1;
      return { bind: (...params) => ({ all: async () => ({ results: db.prepare(sql).all(...params) }) }) };
    },
  } };
  const get = (query, authenticated = true) => handleAdmin(
    new Request('https://fixture.local' + path + '?' + query, {
      headers: authenticated ? { authorization: 'Bearer ' + token } : {},
    }), env, {});
  const snapshot = () => db.prepare('SELECT * FROM attendance_daily ORDER BY employee_id, work_date').all();
  return { get, reads: () => reads, snapshot };
}

test('reports the Bangkok work-date cutoff and stored pay for every applicable employee', async t => {
  const h = fixture(t);
  const before = h.snapshot();
  const r = await h.get('fromDate=2026-11-18&toDate=2026-12-01');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('x-malipang-worker-version'), workerVersion);
  const data = await r.json();
  assert.equal(data.policy.effectiveFrom, '2026-11-19');
  assert.equal(data.policy.timeZone, 'Asia/Bangkok');
  assert.equal(data.rowCount, 9);
  assert.deepEqual(data.employees.map(e => e.employeeId), ['staff-a', 'staff-b', 'staff-c']);
  const [a, b, c] = data.employees;
  assert.deepEqual(a.days.map(d => [d.attendanceCutoff, d.attendanceStatus, d.minutesLate]), [
    [null, 'BEFORE_EFFECTIVE_DATE', null], ['04:00', 'ON_TIME', 0], ['03:30', 'LATE', 1],
    ['03:30', 'ON_TIME', 0], ['04:00', 'LATE', 1], ['04:00', 'ON_TIME', 0],
    ['04:00', 'MISSING_IN', null], ['04:00', 'INVALID_TIME', null],
  ]);
  assert.equal(a.days[2].lateDeductionSatang, 0);
  assert.equal(a.days[4].lateDeductionSatang, 900);
  assert.equal(a.days[0].dailyWageSatang, 45000);
  assert.deepEqual(a.totals, { lateDays: 2, confirmedWageSatang: 314100, pendingWageSatang: 45000, lateDeductionSatang: 900, netPaySatang: 359100 });
  assert.deepEqual(b.days, []);
  assert.equal(c.days[0].dailyWageSatang, 50000);
  assert.deepEqual(h.snapshot(), before);
  assert.equal(h.reads(), 1);
});

test('validates the date and format before D1 and requires the existing admin credential', async t => {
  const h = fixture(t);
  assert.equal((await h.get('fromDate=2026-11-19&toDate=2026-12-01', false)).status, 401);
  for (const request of [
    '', 'fromDate=2026-11-31&toDate=2026-12-01', 'fromDate=2026-12-02&toDate=2026-12-01',
    'fromDate=2026-11-01&toDate=2026-12-02', 'fromDate=2026-11-19&toDate=2026-12-01&format=xml',
  ]) assert.equal((await h.get(request)).status, 400, request);
  assert.equal(h.reads(), 0);
});

test('exports CSV from the same data, protecting spreadsheet cells and representing an empty payroll', async t => {
  const h = fixture(t);
  const r = await h.get('fromDate=2026-11-21&toDate=2026-11-21&format=csv');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /^text\/csv/);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.match(r.headers.get('content-disposition'), /payroll-attendance-2026-11-21/);
  const csv = await r.text();
  assert.match(csv, /Attendance_Cutoff/);
  assert.match(csv, /"staff-a","'=Example, Team","2026-11-21","03:31"/);
  assert.match(csv, /"staff-b","No payroll row"[^\n]+NO_RECORDED_PAYROLL/);
});

test('the production proof exercises the private JSON and CSV reports and emits only a digest', async t => {
  const h = fixture(t);
  const fetcher = async (url, { headers }) => {
    if (url.pathname === '/health') return Response.json({ ok: true, service: 'malipang-backend-v5.2-solo', mode: 'production' });
    if (url.pathname === '/admin/readiness') return Response.json({ ok: true });
    return h.get(url.searchParams.toString(), headers.authorization === 'Bearer ' + token);
  };
  const proof = await verifyPayrollAttendanceReport({ workerUrl: 'https://fixture.local', token, expectedWorkerVersionSha256, fetcher });
  assert.equal(proof.rows, 8);
  const recorded = h.snapshot().filter(r => r.work_date >= '2026-11-19').map(r => [
    r.employee_id, r.work_date, r.time_in, r.time_out, r.daily_wage_snapshot_satang ?? r.daily_wage_satang,
    r.confirmed_wage_satang, r.pending_wage_satang, r.late_deduction_applied_satang,
    r.missing_punch_deduction_satang, r.net_pay_satang, r.pay_status, r.version,
  ]);
  assert.equal(proof.d1ProjectionSha256, createHash('sha256').update(JSON.stringify(recorded)).digest('hex'));
  assert.deepEqual(Object.keys(proof), ['rows', 'd1ProjectionSha256']);
  assert.equal(h.reads(), 2);
  const verify = (fetcher, version = expectedWorkerVersionSha256) => verifyPayrollAttendanceReport({
    workerUrl: 'https://fixture.local', token, expectedWorkerVersionSha256: version, fetcher,
  });
  await assert.rejects(verify(fetcher, '0'.repeat(64)), /expected Worker/);
  await assert.rejects(verify((url, opts) => url.pathname === '/health'
    ? Response.json({ ok: true, service: 'malipang-backend-v5.2-solo', mode: 'shadow' }) : fetcher(url, opts)),
  /Production Worker health/);
  await assert.rejects(verify(async (url, opts) => {
    const original = await fetcher(url, opts);
    if (url.searchParams.get('format') !== 'csv') return original;
    const [header] = (await original.text()).split('\r\n');
    return new Response(header + '\r\n', { headers: original.headers });
  }), /CSV rows did not match/);
});
