import type {UatOriginAuthorityEnv} from './issue348-serial-origin';
import type {captureContinuousReportInputs} from '../sheets/report-cutover-controller';

export interface UatCutoverEnv extends UatOriginAuthorityEnv {
  UAT_DB:D1Database;
  ISSUE348_UAT_D1_ID?:string;
  ISSUE348_UAT_SPREADSHEET_ID?:string;
  ISSUE348_UAT_CUTOVER_TABS?:string;
}

export const cutoverStartIntegrity=`(SELECT count(*) FROM sqlite_master WHERE type='trigger' AND
 ((tbl_name='issue348_uat_cutover_start_approvals' AND name IN ('issue348_uat_cutover_start_approval_insert',
   'issue348_uat_cutover_start_approval_revoke','issue348_uat_cutover_start_approval_no_delete')) OR
  (tbl_name='issue348_uat_cutover_starts' AND name IN ('issue348_uat_cutover_start_insert',
   'issue348_uat_cutover_start_record_pause','issue348_uat_cutover_start_no_delete'))))=6`;

export function parseUatCutoverTabs(json:string|undefined){
  if(!json||json.length>512)return null;
  let value:Record<string,unknown>;
  try{value=JSON.parse(json);}catch{return null;}
  const keys=['rawId','detailId','rawViewId','detailViewId','legacyRawId','legacyDetailId','dailyId','legacyDailyId'] as const;
  if(!value||typeof value!=='object'||Object.keys(value).length!==keys.length)return null;
  const entries=keys.map(key=>[key,value[key]] as const),ids=entries.map(([,id])=>id);
  if(new Set(ids).size!==keys.length||ids.some(id=>typeof id!=='number'||!Number.isSafeInteger(id)||id<0||id>2147483647))return null;
  return Object.fromEntries(entries) as Record<(typeof keys)[number],number>;
}

export function uatWorkbookCutoverEnv(db:D1Database,book:string,writer:string,key:string,
  ids:NonNullable<ReturnType<typeof parseUatCutoverTabs>>){
  return {DB:db,GOOGLE_SPREADSHEET_ID:book,GOOGLE_SERVICE_ACCOUNT_EMAIL:writer,GOOGLE_PRIVATE_KEY_BASE64:key,
    APP_ENV:'uat',RUNTIME_MODE:'shadow',STABLE_PHASE1_ENABLED:'true',STABLE_RECOVERY_GATE_ENABLED:'true',
    STABLE_SHEETS_PACING_ENABLED:'true',CONTINUOUS_REPORT_CUTOVER_ENABLED:'true',SHEET_EXPENSE_DAILY:'รายวัน',
    SHEET_EXPENSE_RAW:'V52_EXPENSE_RAW',SHEET_PURCHASE_DETAILS:'รายละเอียดการซื้อ',CONTINUOUS_DAILY_SHEET:'รายวันต่อเนื่อง_แบบร่าง',
    CONTINUOUS_DAILY_SHEET_ID:String(ids.dailyId),CONTINUOUS_RAW_SHEET:'RAW',CONTINUOUS_RAW_SHEET_ID:String(ids.rawId),
    CONTINUOUS_DETAIL_SHEET:'DETAIL',CONTINUOUS_DETAIL_SHEET_ID:String(ids.detailId),
    CONTINUOUS_RAW_VIEW_ID:String(ids.rawViewId),CONTINUOUS_DETAIL_VIEW_ID:String(ids.detailViewId)} as Parameters<typeof captureContinuousReportInputs>[0];
}

/** Coalesce reads of the exact synthetic workbook. The caller still checks
 * live D1 authority before obtaining OAuth and crossing a mutation boundary. */
export function uatReadAuthorization(authorize:()=>Promise<boolean>,scope:()=>boolean,expiresAt:number){
  let validThrough=0,refresh:Promise<boolean>|undefined;
  return async()=>{
    if(!scope()||Date.now()>=expiresAt)return false;
    if(Date.now()<validThrough)return true;
    refresh??=authorize().then(ok=>{
      validThrough=ok?Math.min(Date.now()+2000,expiresAt):0;
      return ok;
    }).finally(()=>{refresh=undefined;});
    return await refresh&&scope()&&Date.now()<expiresAt;
  };
}
