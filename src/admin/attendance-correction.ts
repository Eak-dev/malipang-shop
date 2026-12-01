import { enqueueSheetSync } from "../db/repositories";
import { calculatePayroll, WEEKDAY_FLAT_LATE_POLICY_CODE } from "../domain/payroll";
import { approvedOtSatangForDay, assertPayrollDayWrite, employeeWithDailyTerms, getEmployeeById, payrollDayContext, preservedWageSnapshot, resolveWageSnapshot, weeklyPayrollStatement } from "../payroll/repository";
import { randomId } from "../shared/ids";
import { payrollPeriodFor,weeklyPayrollEntityKey } from "../shared/time";
import type { Env } from "../types";
import { validateCorrection } from "./correction-validation";
export function correctionWeeklySyncVersion(row:{version:number}|null,dailyVersion:number):number{return Number(row?.version||dailyVersion);}
export async function correctAttendance(env:Env,rawInput:unknown):Promise<{eventId:string;version:number}>{
  const input=validateCorrection(rawInput),employee=await getEmployeeById(env,input.employeeId);if(!employee)throw new Error("Employee not found");
  const before=await env.DB.prepare(`SELECT * FROM attendance_daily WHERE employee_id=? AND work_date=?`).bind(input.employeeId,input.workDate).first<Record<string,unknown>>();
  const observedVersion = Number(before?.version ?? 0);
  const version = observedVersion + 1;
  const resolved=preservedWageSnapshot(before)||await resolveWageSnapshot(env,employee,input.workDate),otApprovedSatang=await approvedOtSatangForDay(env,input.employeeId,input.workDate);
  const day = payrollDayContext(env, input.workDate, before, employee.lateDeductionSatang);
  const employeeOnDay = employeeWithDailyTerms(employee, before, day);
  const payroll = calculatePayroll({
    employee: { ...employeeOnDay, dailyWageSatang: resolved.dailyWageSatang },
    day,
    timeIn: input.timeIn, timeOut: input.timeOut, review: false, finalizeMissingPunch: true,
    otApprovedSatang, otherAdjustmentSatang: Number(before?.other_adjustment_satang || 0),
  });
  const eventId = randomId("admin_att"), messageId = randomId("admin_msg"), now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO attendance_events(event_id,webhook_event_id,message_id,employee_id,work_date,punch_type,official_time,status,confidence,line_time,line_diff_minutes,image_key,note,validation_code,trace_id,created_at,version) VALUES(?,?,?,?,?,'REVIEW',?,'NORMAL',1,'',0,'',?,'ADMIN_CORRECTION',?,?,?)`).bind(eventId,messageId,messageId,input.employeeId,input.workDate,input.timeOut,input.reason.trim(),eventId,now,version),
    env.DB.prepare(`INSERT INTO attendance_daily(
      employee_id,work_date,scheduled_in,scheduled_out,grace_min,late_deduction_satang,early_deduction_satang,time_in,time_out,work_minutes,late_minutes,early_out_minutes,daily_wage_satang,confirmed_wage_satang,pending_wage_satang,pay_status,review_flag,version,updated_at,
      wage_source_id,daily_wage_snapshot_satang,late_deduction_applied_satang,missing_punch_type,missing_punch_deduction_satang,ot_approved_satang,other_adjustment_satang,net_pay_satang,payroll_policy_code,finalized_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(employee_id,work_date) DO UPDATE SET
        scheduled_in=CASE WHEN excluded.payroll_policy_code='${WEEKDAY_FLAT_LATE_POLICY_CODE}' THEN excluded.scheduled_in ELSE attendance_daily.scheduled_in END,
        grace_min=CASE WHEN excluded.payroll_policy_code='${WEEKDAY_FLAT_LATE_POLICY_CODE}' THEN excluded.grace_min ELSE attendance_daily.grace_min END,
        late_deduction_satang=CASE WHEN excluded.payroll_policy_code='${WEEKDAY_FLAT_LATE_POLICY_CODE}' THEN excluded.late_deduction_satang ELSE attendance_daily.late_deduction_satang END,
        time_in=excluded.time_in,time_out=excluded.time_out,work_minutes=excluded.work_minutes,late_minutes=excluded.late_minutes,early_out_minutes=excluded.early_out_minutes,daily_wage_satang=excluded.daily_wage_satang,confirmed_wage_satang=excluded.confirmed_wage_satang,pending_wage_satang=excluded.pending_wage_satang,pay_status=excluded.pay_status,review_flag=0,version=excluded.version,updated_at=excluded.updated_at,wage_source_id=excluded.wage_source_id,daily_wage_snapshot_satang=excluded.daily_wage_snapshot_satang,late_deduction_applied_satang=excluded.late_deduction_applied_satang,missing_punch_type=excluded.missing_punch_type,missing_punch_deduction_satang=excluded.missing_punch_deduction_satang,ot_approved_satang=excluded.ot_approved_satang,other_adjustment_satang=excluded.other_adjustment_satang,net_pay_satang=excluded.net_pay_satang,payroll_policy_code=excluded.payroll_policy_code,finalized_at=excluded.finalized_at
      WHERE attendance_daily.version=?`).bind(
      input.employeeId,input.workDate,payroll.scheduledIn,employeeOnDay.scheduledOut,
      payroll.graceMin,payroll.lateDeductionSettingSatang,employeeOnDay.earlyDeductionSatang,input.timeIn,input.timeOut,payroll.workMinutes,payroll.lateMinutes,payroll.earlyOutMinutes,resolved.dailyWageSatang,payroll.confirmedWageSatang,payroll.pendingWageSatang,payroll.payStatus,version,now,resolved.wageSourceId,resolved.dailyWageSatang,payroll.appliedLateDeductionSatang,payroll.missingPunchType,payroll.appliedMissingPunchDeductionSatang,payroll.otApprovedSatang,payroll.otherAdjustmentSatang,payroll.netPaySatang,payroll.policyCode,now,observedVersion),
    assertPayrollDayWrite(env),
    weeklyPayrollStatement(env,input.employeeId,input.workDate,version,now),
    env.DB.prepare(`INSERT INTO admin_audit(id,action,entity_key,reason,before_json,after_json,created_at) VALUES(?,?,?,?,?,?,?)`).bind(crypto.randomUUID(),"ATTENDANCE_CORRECTION",`${input.employeeId}|${input.workDate}`,input.reason.trim(),JSON.stringify(before),JSON.stringify({timeIn:input.timeIn,timeOut:input.timeOut,wageSourceId:resolved.wageSourceId,payroll}),now)
  ]);
  const stub=env.ATTENDANCE_COORDINATOR.get(env.ATTENDANCE_COORDINATOR.idFromName(`${input.employeeId}|${input.workDate}`));await stub.fetch("https://attendance.local/sync",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({timeIn:input.timeIn,timeOut:input.timeOut,review:false,version})});
  const weeklyKey=weeklyPayrollEntityKey(input.employeeId,input.workDate),weekly=await env.DB.prepare(`SELECT version FROM payroll_weekly WHERE employee_id=? AND week_start=?`).bind(input.employeeId,payrollPeriodFor(input.workDate).weekStart).first<{version:number}>(),weeklyVersion=correctionWeeklySyncVersion(weekly,version);
  for(const job of [{entityType:"ATTENDANCE_EVENT" as const,entityKey:eventId,entityVersion:version},{entityType:"DAILY_PAYROLL" as const,entityKey:`${input.employeeId}|${input.workDate}`,entityVersion:version},{entityType:"WEEKLY_PAYROLL" as const,entityKey:weeklyKey,entityVersion:weeklyVersion}])await enqueueSheetSync(env,{kind:"SHEETS_SYNC",...job,traceId:eventId});
  return{eventId,version};
}
