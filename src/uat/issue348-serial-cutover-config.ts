import type {UatOriginAuthorityEnv} from './issue348-serial-origin';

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
