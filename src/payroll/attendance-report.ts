import { addDays, isIsoDate, minutesOf } from "../shared/time";
import type { Env } from "../types";

const policy = {
  effectiveFrom: "2026-11-19",
  timeZone: "Asia/Bangkok",
  weekdayCutoff: "04:00",
  weekendCutoff: "03:30",
} as const;

type AttendanceStatus = "BEFORE_EFFECTIVE_DATE" | "ON_TIME" | "LATE" | "MISSING_IN" | "INVALID_TIME";

interface PayrollRow {
  employeeId: string;
  staffName: string;
  workDate: string | null;
  timeIn: string | null;
  timeOut: string | null;
  payStatus: string | null;
  version: number | null;
  dailyWageSatang: number | null;
  confirmedWageSatang: number | null;
  pendingWageSatang: number | null;
  lateDeductionSatang: number | null;
  missingPunchDeductionSatang: number | null;
  netPaySatang: number | null;
}

interface DayReport {
  workDate: string;
  timeIn: string | null;
  timeOut: string | null;
  attendanceCutoff: string | null;
  attendanceStatus: AttendanceStatus;
  minutesLate: number | null;
  dailyWageSatang: number;
  confirmedWageSatang: number;
  pendingWageSatang: number;
  lateDeductionSatang: number;
  missingPunchDeductionSatang: number;
  netPaySatang: number;
  payStatus: string | null;
  version: number | null;
}

interface EmployeeReport {
  employeeId: string;
  staffName: string;
  days: DayReport[];
  totals: {
    lateDays: number;
    confirmedWageSatang: number;
    pendingWageSatang: number;
    lateDeductionSatang: number;
    netPaySatang: number;
  };
}

function arrival(workDate: string, timeIn: string | null): Pick<DayReport, "attendanceCutoff" | "attendanceStatus" | "minutesLate"> {
  if (workDate < policy.effectiveFrom) {
    return { attendanceCutoff: null, attendanceStatus: "BEFORE_EFFECTIVE_DATE", minutesLate: null };
  }
  const day = new Date(workDate + "T12:00:00+07:00").getUTCDay();
  const attendanceCutoff = day === 0 || day === 6 ? policy.weekendCutoff : policy.weekdayCutoff;
  if (!timeIn) {
    return { attendanceCutoff, attendanceStatus: "MISSING_IN", minutesLate: null };
  }
  let checkIn: number;
  try {
    checkIn = minutesOf(timeIn);
  } catch {
    return { attendanceCutoff, attendanceStatus: "INVALID_TIME", minutesLate: null };
  }
  const minutesLate = Math.max(0, checkIn - minutesOf(attendanceCutoff));
  return { attendanceCutoff, attendanceStatus: minutesLate > 0 ? "LATE" : "ON_TIME", minutesLate };
}

async function readAttendanceReport(env: Env, fromDate: string, toDate: string) {
  const { results } = await env.DB.prepare(`
    SELECT e.employee_id AS employeeId, e.staff_name AS staffName, d.work_date AS workDate,
      d.time_in AS timeIn, d.time_out AS timeOut, d.pay_status AS payStatus, d.version,
      COALESCE(d.daily_wage_snapshot_satang, d.daily_wage_satang) AS dailyWageSatang,
      d.confirmed_wage_satang AS confirmedWageSatang, d.pending_wage_satang AS pendingWageSatang,
      d.late_deduction_applied_satang AS lateDeductionSatang,
      d.missing_punch_deduction_satang AS missingPunchDeductionSatang,
      d.net_pay_satang AS netPaySatang
    FROM employees e
    LEFT JOIN attendance_daily d ON d.employee_id = e.employee_id AND d.work_date BETWEEN ? AND ?
    WHERE e.status = 'ACTIVE' OR d.work_date IS NOT NULL
    ORDER BY e.employee_id, d.work_date
    LIMIT 10001
  `).bind(fromDate, toDate).all<PayrollRow>();
  if (!results) throw new Error("Recorded payroll could not be read.");
  if (results.length > 10000) throw new Error("Payroll attendance report exceeds 10,000 rows. Use a shorter period.");

  const employees = new Map<string, EmployeeReport>();
  let rowCount = 0;
  for (const row of results) {
    let employee = employees.get(row.employeeId);
    if (!employee) {
      employee = {
        employeeId: row.employeeId,
        staffName: row.staffName,
        days: [],
        totals: { lateDays: 0, confirmedWageSatang: 0, pendingWageSatang: 0, lateDeductionSatang: 0, netPaySatang: 0 },
      };
      employees.set(row.employeeId, employee);
    }
    if (!row.workDate) continue;
    const day: DayReport = {
      workDate: row.workDate,
      timeIn: row.timeIn,
      timeOut: row.timeOut,
      ...arrival(row.workDate, row.timeIn),
      dailyWageSatang: row.dailyWageSatang ?? 0,
      confirmedWageSatang: row.confirmedWageSatang ?? 0,
      pendingWageSatang: row.pendingWageSatang ?? 0,
      lateDeductionSatang: row.lateDeductionSatang ?? 0,
      missingPunchDeductionSatang: row.missingPunchDeductionSatang ?? 0,
      netPaySatang: row.netPaySatang ?? 0,
      payStatus: row.payStatus,
      version: row.version,
    };
    employee.days.push(day);
    employee.totals.lateDays += Number(day.attendanceStatus === "LATE");
    employee.totals.confirmedWageSatang += day.confirmedWageSatang;
    employee.totals.pendingWageSatang += day.pendingWageSatang;
    employee.totals.lateDeductionSatang += day.lateDeductionSatang;
    employee.totals.netPaySatang += day.netPaySatang;
    rowCount += 1;
  }
  return { fromDate, toDate, policy, rowCount, employees: [...employees.values()] };
}

function exportCsv(employees: EmployeeReport[]): string {
  const header = [
    "Employee_ID", "Staff_Name", "Work_Date", "Time_In", "Time_Out", "Attendance_Cutoff", "Attendance_Status", "Minutes_Late",
    "Daily_Wage_Baht", "Confirmed_Wage_Baht", "Pending_Review_Wage_Baht", "Recorded_Late_Deduction_Baht",
    "Missing_Punch_Deduction_Baht", "Net_Pay_Baht", "Pay_Status", "Version",
  ];
  const baht = (satang: number) => (satang / 100).toFixed(2);
  const quote = (value: string | number | null) => {
    const text = String(value ?? "");
    const safe = typeof value === "string" && /^[\s\u0000-\u001f]*[=+\-@]/.test(text) ? "'" + text : text;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  const rows = employees.flatMap(({ employeeId, staffName, days }) => days.length ? days.map(d => [
    employeeId, staffName, d.workDate, d.timeIn, d.timeOut, d.attendanceCutoff, d.attendanceStatus, d.minutesLate,
    baht(d.dailyWageSatang), baht(d.confirmedWageSatang), baht(d.pendingWageSatang), baht(d.lateDeductionSatang),
    baht(d.missingPunchDeductionSatang), baht(d.netPaySatang), d.payStatus, d.version,
  ]) : [[employeeId, staffName, null, null, null, null, "NO_RECORDED_PAYROLL", null, null, null, null, null, null, null, null, null]]);
  return "\ufeff" + [header, ...rows].map(row => row.map(quote).join(",")).join("\r\n") + "\r\n";
}

export async function attendanceReportResponse(env: Env, params: URLSearchParams, servedVersion: string | null): Promise<Response> {
  const fromDate = params.get("fromDate") ?? "";
  const toDate = params.get("toDate") ?? "";
  const format = params.get("format") ?? "json";
  const headers = {
    "cache-control": "no-store",
    ...(servedVersion ? { "x-malipang-worker-version": servedVersion } : {}),
  };

  if (!isIsoDate(fromDate) || !isIsoDate(toDate) || toDate < fromDate || toDate > addDays(fromDate, 30)) {
    return Response.json({ ok: false, error: "Use an inclusive date range of 1 to 31 Bangkok workdays (YYYY-MM-DD)." }, { status: 400, headers });
  }
  if (format !== "json" && format !== "csv") {
    return Response.json({ ok: false, error: "Use format=json or format=csv." }, { status: 400, headers });
  }
  const report = await readAttendanceReport(env, fromDate, toDate);
  if (format === "json") return Response.json({ ok: true, ...report }, { headers });
  return new Response(exportCsv(report.employees), {
    headers: {
      ...headers,
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="payroll-attendance-${fromDate}-${toDate}.csv"`,
    },
  });
}
