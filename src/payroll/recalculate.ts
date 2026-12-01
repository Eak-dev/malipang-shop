import { enqueueSheetSync } from "../db/repositories";
import { calculatePayroll, WEEKDAY_FLAT_LATE_POLICY_CODE } from "../domain/payroll";
import { approvedOtSatangForDay, assertPayrollDayWrite, employeeWithDailyTerms, getEmployeeById, payrollDayContext, preservedWageSnapshot, resolveWageSnapshot, weeklyPayrollStatement } from "./repository";
import { payrollPeriodFor, weeklyPayrollEntityKey } from "../shared/time";
import type { Env } from "../types";

export async function recalculateDailyPayroll(env:Env,employeeId:string,workDate:string,options:{finalizeMissingPunch?:boolean;forceReview?:boolean;traceId?:string}={}):Promise<{version:number;weeklyVersion:number}>{
  for (let attempt = 0; attempt < 3; attempt++) {
    const employee = await getEmployeeById(env, employeeId);
    if (!employee) throw new Error("Employee not found");
    const row = await env.DB.prepare("SELECT * FROM attendance_daily WHERE employee_id=? AND work_date=?")
      .bind(employeeId, workDate).first<Record<string, unknown>>();
    if (!row) throw new Error("Daily payroll not found");
    const resolved = preservedWageSnapshot(row) || await resolveWageSnapshot(env, employee, workDate);
    const otApprovedSatang = await approvedOtSatangForDay(env, employeeId, workDate);
    const day = payrollDayContext(env, workDate, row, employee.lateDeductionSatang);
    const payroll = calculatePayroll({
      employee: { ...employeeWithDailyTerms(employee, row, day), dailyWageSatang: resolved.dailyWageSatang }, day,
      timeIn: row.time_in ? String(row.time_in) : null,
      timeOut: row.time_out ? String(row.time_out) : null,
      review: options.forceReview === true || Number(row.review_flag || 0) === 1,
      finalizeMissingPunch: options.finalizeMissingPunch === true, otApprovedSatang,
      otherAdjustmentSatang: Number(row.other_adjustment_satang || 0),
    });
    const observedVersion = Number(row.version);
    const version = observedVersion + 1;
    const now = new Date().toISOString();
    const fixedTerms = payroll.policyCode === WEEKDAY_FLAT_LATE_POLICY_CODE ? payroll : null;
    const update = env.DB.prepare(`UPDATE attendance_daily SET work_minutes=?,late_minutes=?,early_out_minutes=?,
      daily_wage_satang=?,confirmed_wage_satang=?,pending_wage_satang=?,pay_status=?,version=?,updated_at=?,
      wage_source_id=?,daily_wage_snapshot_satang=?,late_deduction_applied_satang=?,missing_punch_type=?,
      missing_punch_deduction_satang=?,ot_approved_satang=?,other_adjustment_satang=?,net_pay_satang=?,
      payroll_policy_code=?,finalized_at=?,scheduled_in=COALESCE(?,scheduled_in),
      grace_min=COALESCE(?,grace_min),late_deduction_satang=COALESCE(?,late_deduction_satang)
      WHERE employee_id=? AND work_date=? AND version=?`).bind(
        payroll.workMinutes,payroll.lateMinutes,payroll.earlyOutMinutes,resolved.dailyWageSatang,
        payroll.confirmedWageSatang,payroll.pendingWageSatang,payroll.payStatus,version,now,
        resolved.wageSourceId,resolved.dailyWageSatang,payroll.appliedLateDeductionSatang,
        payroll.missingPunchType,payroll.appliedMissingPunchDeductionSatang,payroll.otApprovedSatang,
        payroll.otherAdjustmentSatang,payroll.netPaySatang,payroll.policyCode,options.finalizeMissingPunch===true?now:null,
        fixedTerms?.scheduledIn ?? null,fixedTerms?.graceMin ?? null,fixedTerms?.lateDeductionSettingSatang ?? null,
        employeeId,workDate,observedVersion,
      );
    try {
      await env.DB.batch([update, assertPayrollDayWrite(env), weeklyPayrollStatement(env, employeeId, workDate, version, now)]);
    } catch (error) {
      if (attempt === 2) throw error;
      const current = await env.DB.prepare("SELECT version FROM attendance_daily WHERE employee_id=? AND work_date=?")
        .bind(employeeId, workDate).first<{version:number}>();
      if (!current || current.version === observedVersion) throw error;
      continue;
    }
    const weekly = await env.DB.prepare("SELECT version FROM payroll_weekly WHERE employee_id=? AND week_start=?")
      .bind(employeeId, payrollPeriodFor(workDate).weekStart).first<{version:number}>();
    const weeklyVersion = Number(weekly?.version || version);
    const traceId = options.traceId || `payroll_${crypto.randomUUID()}`;
    await enqueueSheetSync(env,{kind:"SHEETS_SYNC",entityType:"DAILY_PAYROLL",entityKey:`${employeeId}|${workDate}`,entityVersion:version,traceId});
    await enqueueSheetSync(env,{kind:"SHEETS_SYNC",entityType:"WEEKLY_PAYROLL",entityKey:weeklyPayrollEntityKey(employeeId,workDate),entityVersion:weeklyVersion,traceId});
    return {version, weeklyVersion};
  }
  throw new Error("Payroll day changed repeatedly");
}
