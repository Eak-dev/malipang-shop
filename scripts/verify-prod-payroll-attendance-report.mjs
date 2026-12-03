import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// This approved range includes weekday and weekend payroll already stored in D1.
const productionPeriod = { fromDate: "2026-11-19", toDate: "2026-12-01" };
class ReportProofError extends Error {}

function requireProof(condition, message) {
  if (!condition) throw new ReportProofError(message);
}

const sha256 = value => createHash("sha256").update(value).digest("hex");

function deployedVersionHash(receipt) {
  const hashes = [...receipt.matchAll(/^- deployed_version_sha256: ([0-9a-f]{64})\r?$/gm)];
  requireProof(hashes.length === 1 && /^- deploy: PASS\r?$/m.test(receipt), "The exact deploy receipt is required.");
  return hashes[0][1];
}

function verifyCsv(input, employees) {
  const text = input.replace(/^\ufeff/, "");
  const cell = /"((?:[^"]|"")*)"(?:(,)|\r\n)/gy;
  const records = [];
  let values = [];
  let offset = 0;
  for (let match; (match = cell.exec(text));) {
    offset = cell.lastIndex;
    values.push(match[1].replaceAll('""', '"'));
    if (!match[2]) {
      records.push(values);
      values = [];
    }
  }
  requireProof(offset === text.length && !values.length, "The CSV response was incomplete.");

  const columns = [
    "Employee_ID", "Staff_Name", "Work_Date", "Time_In", "Time_Out", "Attendance_Cutoff", "Attendance_Status", "Minutes_Late",
    "Daily_Wage_Baht", "Confirmed_Wage_Baht", "Pending_Review_Wage_Baht", "Recorded_Late_Deduction_Baht",
    "Missing_Punch_Deduction_Baht", "Net_Pay_Baht", "Pay_Status", "Version",
  ];
  const baht = value => (value / 100).toFixed(2);
  const spreadsheetValue = value => {
    const text = String(value ?? "");
    return typeof value === "string" && /^[\s\u0000-\u001f]*[=+\-@]/.test(text) ? "'" + text : text;
  };
  const expected = employees.flatMap(e => e.days.length ? e.days.map(d => [
    e.employeeId, e.staffName, d.workDate, d.timeIn, d.timeOut, d.attendanceCutoff, d.attendanceStatus, d.minutesLate,
    baht(d.dailyWageSatang), baht(d.confirmedWageSatang), baht(d.pendingWageSatang), baht(d.lateDeductionSatang),
    baht(d.missingPunchDeductionSatang), baht(d.netPaySatang), d.payStatus, d.version,
  ]) : [[e.employeeId, e.staffName, null, null, null, null, "NO_RECORDED_PAYROLL", null, null, null, null, null, null, null, null, null]]);
  requireProof(JSON.stringify(records) === JSON.stringify([columns, ...expected.map(row => row.map(spreadsheetValue))]),
    "The CSV rows did not match the JSON report.");
}

function expectedAttendance(date, timeIn) {
  if (date < "2026-11-19") return [null, "BEFORE_EFFECTIVE_DATE", null];
  const weekday = new Date(date + "T12:00:00+07:00").getUTCDay();
  const weekend = weekday === 0 || weekday === 6;
  const cutoff = weekend ? "03:30" : "04:00";
  if (!timeIn) return [cutoff, "MISSING_IN", null];
  const clock = /^(\d{1,2}):(\d{2})$/.exec(timeIn);
  if (!clock || Number(clock[1]) > 23 || Number(clock[2]) > 59) return [cutoff, "INVALID_TIME", null];
  const late = Math.max(0, Number(clock[1]) * 60 + Number(clock[2]) - (weekend ? 210 : 240));
  return [cutoff, late ? "LATE" : "ON_TIME", late];
}

export async function verifyPayrollAttendanceReport({ workerUrl, token, expectedWorkerVersionSha256, fetcher = fetch, period = productionPeriod }) {
  const origin = new URL(workerUrl);
  requireProof(origin.protocol === "https:" && !origin.username && !origin.password && !origin.hash && !origin.search,
    "A valid HTTPS Worker URL is required.");
  requireProof(typeof token === "string" && token.length >= 32, "The production admin credential is required.");
  requireProof(/^[0-9a-f]{64}$/.test(expectedWorkerVersionSha256), "The expected deployed Worker version is required.");
  const authorization = { authorization: "Bearer " + token };
  const get = (path, headers = {}, timeout = 30000) => fetcher(new URL(path, origin), {
    headers, redirect: "error", signal: AbortSignal.timeout(timeout),
  });
  const health = await get("/health");
  const live = await health.json();
  requireProof(health.ok && live.ok === true && live.service === "malipang-backend-v5.2-solo" && live.mode === "production",
    "Production Worker health did not pass.");
  const readiness = await get("/admin/readiness", authorization, 60000);
  requireProof(readiness.ok && (await readiness.json()).ok === true, "Production readiness did not pass.");

  const path = "/admin/payroll/attendance-report?" + new URLSearchParams(period).toString();
  requireProof((await get(path)).status === 401, "The payroll report must require authentication.");
  const verifiedVersion = response => {
    const id = response.headers.get("x-malipang-worker-version");
    return id && sha256(id) === expectedWorkerVersionSha256;
  };
  const response = await get(path, authorization);
  requireProof(response.ok && response.headers.get("cache-control") === "no-store" && verifiedVersion(response),
    "The report did not return a private response from the expected Worker.");
  const report = await response.json();
  requireProof(report.ok === true && report.fromDate === period.fromDate && report.toDate === period.toDate &&
    report.policy.effectiveFrom === "2026-11-19" && report.policy.timeZone === "Asia/Bangkok" &&
    report.policy.weekdayCutoff === "04:00" && report.policy.weekendCutoff === "03:30" && Array.isArray(report.employees),
    "The report period or attendance policy did not match.");

  const rows = [];
  const keys = new Set();
  for (const employee of report.employees) {
    for (const day of employee.days) {
      const key = employee.employeeId + "|" + day.workDate;
      requireProof(!keys.has(key) && day.workDate >= period.fromDate && day.workDate <= period.toDate, "The report returned a duplicate or out-of-period row.");
      keys.add(key);
      requireProof(JSON.stringify([day.attendanceCutoff, day.attendanceStatus, day.minutesLate]) ===
        JSON.stringify(expectedAttendance(day.workDate, day.timeIn)), "An attendance result did not match the Bangkok cutoff.");
      const amounts = [day.dailyWageSatang, day.confirmedWageSatang, day.pendingWageSatang, day.lateDeductionSatang,
        day.missingPunchDeductionSatang, day.netPaySatang];
      requireProof(amounts.every(Number.isInteger) && Number.isInteger(day.version), "A recorded payroll value had the wrong type.");
      rows.push([employee.employeeId, day.workDate, day.timeIn, day.timeOut, ...amounts, day.payStatus, day.version]);
    }
  }
  requireProof(rows.length > 0 && rows.length === report.rowCount, "The report did not return its recorded payroll rows.");
  const csv = await get(path + "&format=csv", authorization);
  requireProof(csv.ok && csv.headers.get("content-type")?.startsWith("text/csv") &&
    csv.headers.get("cache-control") === "no-store" && verifiedVersion(csv), "The CSV did not come from the expected Worker.");
  verifyCsv(await csv.text(), report.employees);
  return { rows: rows.length, d1ProjectionSha256: sha256(JSON.stringify(rows)) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await verifyPayrollAttendanceReport({
      workerUrl: process.env.MALIPANG_WORKER_URL, token: process.env.MALIPANG_ADMIN_TOKEN,
      expectedWorkerVersionSha256: deployedVersionHash(readFileSync(process.argv[2], "utf8")),
    });
    console.log("payroll_attendance_live: PASS");
    console.log("payroll_attendance_rows: " + result.rows);
    console.log("payroll_attendance_d1_projection_sha256: " + result.d1ProjectionSha256);
  } catch (error) {
    // Response bodies may contain employee payroll details.
    console.error("payroll_attendance_live: FAIL");
    if (error instanceof ReportProofError) console.error(error.message);
    process.exitCode = 1;
  }
}
