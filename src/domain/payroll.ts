import { isIsoDate, minutesOf } from "../shared/time";
import type { Employee,Env,MissingPunchType } from "../types";

export const PAYROLL_POLICY_CODE="LATE_V1_CONFIG_OPT_OUT_FIXED_OT_V1";
export const LATE_GRACE_MIN=5;
export const WEEKDAY_FLAT_LATE_POLICY_CODE = "LATE_V2_WEEKDAY_FLAT50_FIXED_OT_V1";
const FIXED_LATE_SATANG = 5000;

export interface PayrollDayContext {
  workDate: string;
  fixedLateEffectiveFrom?: string | undefined;
  storedPolicyCode?: string | undefined;
  currentLateDeductionSatang?: number | undefined;
}

interface PayrollDayTerms {
  scheduledIn: string;
  graceMin: number;
  lateDeductionSettingSatang: number;
  policyCode: string;
}

export function invalidPayrollEffectiveDate(env:Env):boolean{
  const date = env.PAYROLL_FIXED_LATE_EFFECTIVE_FROM;
  return Boolean(date && !isIsoDate(date));
}

export function usesFixedLatePolicy(day?: PayrollDayContext): boolean {
  return day?.storedPolicyCode === WEEKDAY_FLAT_LATE_POLICY_CODE
    || Boolean(day?.fixedLateEffectiveFrom && day.workDate >= day.fixedLateEffectiveFrom);
}

export function payrollTermsForDay(employee: Employee, day?: PayrollDayContext): PayrollDayTerms {
  const storedFixedPolicy = day?.storedPolicyCode === WEEKDAY_FLAT_LATE_POLICY_CODE;
  const effectiveFrom = day?.fixedLateEffectiveFrom;
  if (!storedFixedPolicy && effectiveFrom && !isIsoDate(effectiveFrom)) {
    throw new Error("PAYROLL_FIXED_LATE_EFFECTIVE_FROM must be an ISO date");
  }
  if (day && (storedFixedPolicy || effectiveFrom) && !isIsoDate(day.workDate)) {
    throw new Error("Fixed late payroll requires a valid work date");
  }
  if (!day || !usesFixedLatePolicy(day)) {
    return {
      scheduledIn: employee.scheduledIn, graceMin: employee.graceMin,
      lateDeductionSettingSatang: employee.lateDeductionSatang, policyCode: PAYROLL_POLICY_CODE,
    };
  }
  if (!storedFixedPolicy && day.storedPolicyCode && day.storedPolicyCode !== PAYROLL_POLICY_CODE
    && day.storedPolicyCode !== "LATE_V1_FIXED_OT_V1") {
    throw new Error("Fixed late payroll cannot replace an unrecognized policy");
  }
  const weekday = new Date(`${day.workDate}T12:00:00+07:00`).getUTCDay();
  const configuredDeduction = storedFixedPolicy
    ? employee.lateDeductionSatang : day.currentLateDeductionSatang ?? employee.lateDeductionSatang;
  return {
    scheduledIn: weekday === 0 || weekday === 6 ? "03:30" : "04:00",
    graceMin: 0,
    lateDeductionSettingSatang: configuredDeduction > 0 ? FIXED_LATE_SATANG : 0,
    policyCode: WEEKDAY_FLAT_LATE_POLICY_CODE,
  };
}

export interface PayrollInput{
  employee:Employee;
  timeIn:string|null;
  timeOut:string|null;
  review:boolean;
  finalizeMissingPunch?:boolean;
  otApprovedSatang?:number;
  otherAdjustmentSatang?:number;
  day?: PayrollDayContext;
}
export interface PayrollResult extends PayrollDayTerms{
  workMinutes:number;
  lateMinutes:number;
  earlyOutMinutes:number;
  baseWageSatang:number;
  lateDeductionSatang:number;
  missingPunchType:MissingPunchType;
  missingPunchDeductionSatang:number;
  appliedLateDeductionSatang:number;
  appliedMissingPunchDeductionSatang:number;
  earlyDeductionSatang:number;
  totalDeductionSatang:number;
  otApprovedSatang:number;
  otherAdjustmentSatang:number;
  estimatedWageSatang:number;
  confirmedWageSatang:number;
  pendingWageSatang:number;
  netPaySatang:number;
  payStatus:"READY"|"REVIEW"|"NO_AMOUNT";
}

export function lateDeductionFor(dailyWageSatang:number,actualLateMinutes:number,graceMin=LATE_GRACE_MIN):number{
  if(actualLateMinutes<=Math.max(0,Math.round(graceMin)))return 0;
  if(actualLateMinutes<=29)return 5_000;
  if(actualLateMinutes<=89)return 10_000;
  return Math.round(Math.max(0,dailyWageSatang)/2);
}

export function missingPunchType(timeIn:string|null,timeOut:string|null):MissingPunchType{
  if(timeIn&&timeOut)return"NONE";
  if(timeIn)return"MISSING_OUT";
  if(timeOut)return"MISSING_IN";
  return"BOTH";
}

export function calculatePayroll(input:PayrollInput):PayrollResult{
  const{employee,timeIn,timeOut,review}=input;
  const terms = payrollTermsForDay(employee, input.day);
  const inMin=timeIn?minutesOf(timeIn):null,outMin=timeOut?minutesOf(timeOut):null;
  const workMinutes=inMin==null||outMin==null?0:Math.max(0,outMin-inMin);
  const lateMinutes=inMin==null?0:Math.max(0,inMin-minutesOf(terms.scheduledIn));
  const earlyOutMinutes=outMin==null?0:Math.max(0,minutesOf(employee.scheduledOut)-outMin);
  const missing=missingPunchType(timeIn,timeOut),inactiveSynthetic=employee.status==="INACTIVE"&&missing==="BOTH";
  const baseWageSatang=inactiveSynthetic?0:Math.max(0,Math.round(employee.dailyWageSatang));
  const lateDeductionEnabled = Math.round(terms.lateDeductionSettingSatang) > 0;
  const lateDeductionSatang = !lateDeductionEnabled || !lateMinutes ? 0
    : terms.policyCode === WEEKDAY_FLAT_LATE_POLICY_CODE ? Math.min(baseWageSatang, FIXED_LATE_SATANG)
    : lateDeductionFor(baseWageSatang, lateMinutes, terms.graceMin);
  const missingPunchDeductionSatang=missing==="NONE"?0:missing==="BOTH"?baseWageSatang:Math.round(baseWageSatang/2);
  const appliedLateDeductionSatang=lateDeductionSatang>missingPunchDeductionSatang?lateDeductionSatang:0;
  const appliedMissingPunchDeductionSatang=missingPunchDeductionSatang>=lateDeductionSatang?missingPunchDeductionSatang:0;
  const earlyDeductionSatang=missing==="NONE"&&earlyOutMinutes>0?Math.max(0,Math.round(employee.earlyDeductionSatang)):0;
  const totalDeductionSatang=Math.min(baseWageSatang,appliedLateDeductionSatang+appliedMissingPunchDeductionSatang+earlyDeductionSatang);
  const otApprovedSatang=Math.max(0,Math.round(input.otApprovedSatang||0));
  const otherAdjustmentSatang=Math.round(input.otherAdjustmentSatang||0);
  const netPaySatang=Math.max(0,baseWageSatang-totalDeductionSatang+otApprovedSatang+otherAdjustmentSatang);
  const base={...terms,workMinutes,lateMinutes,earlyOutMinutes,baseWageSatang,lateDeductionSatang,missingPunchType:missing,missingPunchDeductionSatang,appliedLateDeductionSatang,appliedMissingPunchDeductionSatang,earlyDeductionSatang,totalDeductionSatang,otApprovedSatang,otherAdjustmentSatang,estimatedWageSatang:netPaySatang,netPaySatang};
  if(inactiveSynthetic)return netPaySatang>0?{...base,confirmedWageSatang:netPaySatang,pendingWageSatang:0,payStatus:"READY"}:{...base,confirmedWageSatang:0,pendingWageSatang:0,payStatus:"NO_AMOUNT"};
  if(missing==="BOTH")return{...base,confirmedWageSatang:0,pendingWageSatang:0,payStatus:"REVIEW"};
  if((missing==="MISSING_IN"||missing==="MISSING_OUT")&&!input.finalizeMissingPunch)return{...base,confirmedWageSatang:0,pendingWageSatang:netPaySatang,payStatus:"REVIEW"};
  if(review)return{...base,confirmedWageSatang:0,pendingWageSatang:netPaySatang,payStatus:"REVIEW"};
  if(netPaySatang<=0)return{...base,confirmedWageSatang:0,pendingWageSatang:0,payStatus:"NO_AMOUNT"};
  return{...base,confirmedWageSatang:netPaySatang,pendingWageSatang:0,payStatus:"READY"};
}
