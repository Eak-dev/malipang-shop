import type {Env,SheetsSyncJob} from '../types';
import {sha256Hex} from '../shared/ids';
import {batchUpdateSpreadsheetWithReply,continuousSheetsReadPolicy,getSheetGridInfo,getSpreadsheetSheetProperties} from '../sheets/client';
import {assertContinuousDailyActivated} from '../sheets/continuous-daily-route';
import {continuousAdmissionIntegrity,continuousDailyCutoverIntegrity,continuousReportCutoverIntegrity} from '../sheets/continuous-daily-cutover';
import {readContinuousReportHealth} from '../sheets/continuous-report-health';
import {assertContinuousNoticeActivation} from '../sheets/continuous-notice-activation';
import {stableSourceIntegrity} from '../sheets/stable-source-cutover';
import {columnName} from '../sheets/daily-expense';
import {batchGetExactSheetValues} from '../sheets/exact-range-read';
import {readVerifiedLegacyDailyIds,verifiedInsertDailyPayment,verifyInsertedDailyFinalSnapshot} from '../sheets/insert-daily-writer';
import {readLegacyDailyCoverage} from '../sheets/legacy-daily-coverage';
import {readHistoricalExpenseItemIds,readVerifiedExpenseNeighbor,type StableExpenseSource} from '../sheets/stable-expense-source';
import {planStableExpenseProjections} from '../sheets/stable-expense-projection-plan';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {readOriginalPauseInWindow,stableNoticeStyleFingerprint} from '../sheets/stable-edit-notice';
import {noticeReplace,noticeWasAccepted,stampedNonce} from './exact-pre-cutover-undo-operation';
import {normalRawTimeoutEvidenceSql,normalRawTimeoutFingerprint,proveNormalRawTimeout,type NormalDailyEvidence,type NormalRawTimeoutEvidence} from './normal-raw-timeout-evidence';
import {normalExpiredDetailEvidenceSql,normalExpiredDetailFingerprint,proveNormalExpiredDetail,type NormalExpiredDetailEvidence} from './normal-expired-detail-evidence';
import {detailPreflightReason,normalCompletedNoticeEvidenceSql,normalCompletedNoticeFingerprint,normalDetailPreflightEvidenceSql,
 normalDetailPreflightFingerprint,proveNormalCompletedNotice,proveNormalDetailPreflightLedgers,
 type NormalCompletedNoticeEvidence,type NormalDetailPreflightEvidence} from './normal-completed-notice-evidence';
export {normalExpiredDetailFingerprint} from './normal-expired-detail-evidence';
export {normalCompletedNoticeFingerprint} from './normal-completed-notice-evidence';
export {normalDetailPreflightFingerprint} from './normal-completed-notice-evidence';

const oldMain='fd24a198340632aa96a5d21c250ef2068909b0de';
const reason='STABLE_NOTICE_READ:HTTP_429';
const rawPreflightReason='SHEETS_HTTP:HTTP_429';
const ready='พร้อมแก้ไข • มีรายการรอตรวจ',paused='พักแก้ไฟล์';
const hex=/^[a-f0-9]{64}$/;
const workerId=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const checkOne="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid notice release','$') END AS ok";
type Action='PROBE'|'WRITE_NOTICE'|'INSPECT'|'FINALIZE';
type Receipt={worker:string;identity:string;style:string;stamp:string};
type Evidence=NormalDailyEvidence&{earliest:string;latest:string;notice_stamp:string|null;notice_identity:string|null};
type RecoveryEvidence=Evidence|NormalRawTimeoutEvidence|NormalExpiredDetailEvidence|NormalCompletedNoticeEvidence|NormalDetailPreflightEvidence;

// The ordinary queue has no recovery epoch. Match one retained claim to the
// only job which entered REVIEW within its exact hold window and pin the pair.
function dailyOnlyEvidenceSql(rawPreflight:boolean):string{
 const phase=rawPreflight?'OPERATION':'BEGIN_NOTICE';
 const error=rawPreflight?rawPreflightReason:reason;
 const source=rawPreflight?`JOIN continuous_daily_pre_cutover_expenses o ON o.spreadsheet_id=cut.spreadsheet_id AND o.expense_id=e.expense_id
 JOIN continuous_daily_source_admissions a ON a.spreadsheet_id=cut.spreadsheet_id AND a.expense_id=e.expense_id AND a.source_version=e.version
 JOIN admin_audit admission ON admission.id='historical-expense-admission:'||j.job_id AND admission.entity_key=e.expense_id
  AND admission.action='HISTORICAL_EXPENSE_ADMISSION' AND admission.reason='CONTINUOUS_PRE_CUTOVER_UNRECONCILED'
  AND json_extract(admission.after_json,'$.source')=a.source_digest AND json_extract(admission.after_json,'$.proof')=a.provider_digest
  AND length(json_extract(admission.after_json,'$.scope'))=64`
  :`JOIN continuous_daily_post_cutover_expenses o ON o.spreadsheet_id=cut.spreadsheet_id AND o.expense_id=e.expense_id`;
 const stamp=rawPreflight?`c.notice_stamp IS NOT NULL AND c.notice_identity IS NOT NULL AND a.source_digest=p.source_digest
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations x
   WHERE (x.entity_id=e.expense_id OR instr(x.entity_id,e.expense_id||'|')=1) AND
    (x.spreadsheet_id<>m.spreadsheet_id OR x.sheet_id<>m.sheet_id OR x.marker<>m.marker OR x.operation_token<>m.operation_token))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages x WHERE x.entity_type='EXPENSE'
   AND (x.entity_id=e.expense_id OR instr(x.entity_id,e.expense_id||'|')=1) AND x.projection<>'DAILY')`
  :`c.notice_stamp IS NULL AND c.notice_identity IS NULL`;
 return `WITH candidate AS (
 SELECT c.spreadsheet_id book,c.operation_token claim,j.job_id,j.trace_id,j.entity_key entity_id,j.entity_version version,
  strftime('%Y-%m-%d %H:%M:%S',c.created_at,'+7 hours') earliest,
  strftime('%Y-%m-%d %H:%M:%S',c.updated_at,'+7 hours') latest,
  r.revision,p.sheet_id,p.sheet_name,p.source_digest,p.operation_token,i.preimage_width width,c.notice_stamp,c.notice_identity,
  json_array(c.spreadsheet_id,c.operation_token,c.created_at,c.updated_at,j.job_id,j.trace_id,j.entity_key,j.entity_version,
   j.attempt_count,j.updated_at,p.sheet_id,p.sheet_name,p.source_digest,p.operation_token,m.marker,i.preimage_width,i.preimage_digest,pace.last_admission_ms
   ${rawPreflight?",c.notice_stamp,c.notice_identity,a.provider_digest,json_extract(admission.after_json,'$.scope')":""}) identity
 FROM stable_workbook_claims c
 JOIN stable_sheet_pacing pace ON pace.spreadsheet_id=c.spreadsheet_id
 JOIN sync_jobs j ON j.entity_type='EXPENSE' AND j.entity_version=1 AND j.status='REVIEW'
  AND j.attempt_count=${rawPreflight?4:2} AND j.last_error='STABLE_SYNC_REVIEW' AND j.lease_token IS NULL AND j.lease_until IS NULL
  AND j.updated_at>=c.updated_at AND (julianday(j.updated_at)-julianday(c.updated_at))*86400<2
 JOIN expense_events e ON e.expense_id=j.entity_key AND e.version=j.entity_version AND e.status='CONFIRMED'
 JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=c.spreadsheet_id AND cut.state='ACTIVE'
 ${source}
 JOIN stable_projection_writes p ON p.spreadsheet_id=c.spreadsheet_id AND p.entity_type='EXPENSE'
  AND p.entity_id=e.expense_id AND p.projection='DAILY' AND p.state='VERIFIED' AND p.source_version=e.version
  AND p.sheet_id=cut.continuous_sheet_id AND p.sheet_name=cut.continuous_sheet_name
  AND p.operation_token<>c.operation_token AND p.updated_at<c.created_at
 JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=p.spreadsheet_id AND m.sheet_id=p.sheet_id
  AND m.entity_id=p.entity_id AND m.source_version=p.source_version AND m.operation_token=p.operation_token AND m.marker GLOB 'INSERT_*'
 JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=p.spreadsheet_id AND i.entity_type=p.entity_type
  AND i.entity_id=p.entity_id AND i.projection=p.projection AND i.sheet_id=p.sheet_id AND i.sheet_name=p.sheet_name
  AND i.source_version=p.source_version AND i.source_digest=p.source_digest
 CROSS JOIN stable_source_revision r
 WHERE c.spreadsheet_id=? AND c.state='REVIEW' AND c.phase='${phase}' AND c.review_reason='${error}'
  AND ${stamp} AND c.updated_at>c.created_at
  AND (julianday(c.updated_at)-julianday(c.created_at))*86400<${rawPreflight?120:10}
  AND pace.last_admission_ms BETWEEN (strftime('%s',c.created_at)-1)*1000 AND (strftime('%s',c.updated_at)+1)*1000
  AND r.singleton=1 AND i.preimage_width BETWEEN 29 AND 100
  AND (SELECT count(*) FROM stable_workbook_claims)=1
  AND NOT EXISTS(SELECT 1 FROM sync_jobs WHERE status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox WHERE status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs WHERE state IN ('ARMED','REVIEW'))
  AND NOT EXISTS(SELECT 1 FROM monthly_report_intents WHERE state IN ('IN_FLIGHT','RECEIPT_IN_FLIGHT','REVIEW'))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs x WHERE x.entity_type='EXPENSE' AND x.entity_key=e.expense_id AND x.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND
   ${rawPreflight?"instr(f.job_key,'EXPENSE:'||e.expense_id||':')=1":"f.status='OPEN' AND f.job_key='EXPENSE:'||e.expense_id||':1'"})
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations x WHERE x.operation_token=c.operation_token)
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes x WHERE x.spreadsheet_id=c.spreadsheet_id AND
    (x.operation_token=c.operation_token OR x.entity_type='EXPENSE' AND (x.entity_id=e.expense_id OR instr(x.entity_id,e.expense_id||'|')=1) AND x.projection<>'DAILY'))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence x WHERE x.spreadsheet_id=c.spreadsheet_id AND (x.entity_id=e.expense_id OR instr(x.entity_id,e.expense_id||'|')=1))
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index x WHERE x.entity_key=e.expense_id OR instr(x.entity_key,e.expense_id||'|')=1)
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes x WHERE x.spreadsheet_id=c.spreadsheet_id AND (x.entity_id=e.expense_id OR instr(x.entity_id,e.expense_id||'|')=1))
  AND NOT EXISTS(SELECT 1 FROM expense_document_items x WHERE x.expense_id=e.expense_id)
  AND (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN
    ('issue296_historical_daily_audit_no_update','issue296_historical_daily_audit_no_delete','issue296_historical_daily_audit_no_replace',
     'stable_expense_preimage_verified_source','stable_expense_preimage_no_update','stable_expense_preimage_no_delete','stable_expense_preimage_no_replace'))=7
  AND ${stableSourceIntegrity} AND ${continuousDailyCutoverIntegrity} AND ${continuousReportCutoverIntegrity} AND ${continuousAdmissionIntegrity}
)`;
}
export const normalRawPreflight429EvidenceSql=dailyOnlyEvidenceSql(true);
const candidate='FROM candidate WHERE identity=? AND revision=?';
const cases={notice:{sql:dailyOnlyEvidenceSql(false),key:'normal-notice-429',audit:'ISSUE296_NORMAL_NOTICE_429',phase:'BEGIN_NOTICE',reason,pin:'NORMAL_NOTICE_429_RECOVERY_SHA256'},
 raw:{sql:normalRawTimeoutEvidenceSql,key:'normal-raw-timeout',audit:'ISSUE296_NORMAL_RAW_TIMEOUT',phase:'OPERATION',reason:'TIMEOUT',pin:'NORMAL_RAW_TIMEOUT_RECOVERY_SHA256'},
 rawPreflight:{sql:normalRawPreflight429EvidenceSql,key:'normal-raw-preflight-429',audit:'ISSUE296_NORMAL_RAW_PREFLIGHT_429',
  phase:'OPERATION',reason:rawPreflightReason,pin:'NORMAL_RAW_PREFLIGHT_429_RECOVERY_SHA256'},
 detail:{sql:normalExpiredDetailEvidenceSql,key:'normal-expired-detail',audit:'ISSUE296_NORMAL_EXPIRED_DETAIL',
  phase:null,reason:null,pin:'NORMAL_EXPIRED_DETAIL_RECOVERY_SHA256'},
 detailPreflight:{sql:normalDetailPreflightEvidenceSql,key:'normal-detail-preflight',audit:'ISSUE296_NORMAL_DETAIL_PREFLIGHT',
  phase:'OPERATION',reason:detailPreflightReason,pin:'NORMAL_DETAIL_PREFLIGHT_RECOVERY_SHA256'},
 completed:{sql:normalCompletedNoticeEvidenceSql,key:'normal-completed-notice',audit:'ISSUE296_NORMAL_COMPLETED_NOTICE',
  phase:null,reason:null,pin:'NORMAL_COMPLETED_NOTICE_RECOVERY_SHA256'}} as const;
type Incident=typeof cases[keyof typeof cases];
const auditId=(incident:Incident,pin:string,kind:'notice'|'release')=>'issue296:historical-daily:'+incident.key+':'+pin+':'+kind;
const noticeAudit=(incident:Incident)=>incident.audit+'_SENT';
const releaseAudit=(incident:Incident)=>incident.audit+'_RELEASED';

export async function readNormalNotice429Evidence(env:Env):Promise<Evidence|null>{
 return readEvidence<Evidence>(env,cases.notice);
}

async function readEvidence<T extends RecoveryEvidence>(env:Env,incident:Incident):Promise<T|null>{
 const rows=await env.DB.prepare(incident.sql+' SELECT * FROM candidate LIMIT 2').bind(env.GOOGLE_SPREADSHEET_ID).all<T>();
 return rows.success===true&&rows.results?.length===1?rows.results[0]!:null;
}

export function readNormalRawTimeoutEvidence(env:Env):Promise<NormalRawTimeoutEvidence|null>{
 return readEvidence<NormalRawTimeoutEvidence>(env,cases.raw);
}

export function readNormalRawPreflight429Evidence(env:Env):Promise<Evidence|null>{
 return readEvidence<Evidence>(env,cases.rawPreflight);
}

export function readNormalExpiredDetailEvidence(env:Env):Promise<NormalExpiredDetailEvidence|null>{
 return readEvidence<NormalExpiredDetailEvidence>(env,cases.detail);
}

export function readNormalCompletedNoticeEvidence(env:Env):Promise<NormalCompletedNoticeEvidence|null>{
 return readEvidence<NormalCompletedNoticeEvidence>(env,cases.completed);
}

export function readNormalDetailPreflightEvidence(env:Env):Promise<NormalDetailPreflightEvidence|null>{
 return readEvidence<NormalDetailPreflightEvidence>(env,cases.detailPreflight);
}

export function normalNotice429Fingerprint(e:Evidence):Promise<string>{
 return sha256Hex(new TextEncoder().encode(JSON.stringify(['MP296_NORMAL_NOTICE_429_V1',oldMain,e.identity])).buffer);
}

export function normalRawPreflight429Fingerprint(e:Evidence):Promise<string>{
 return sha256Hex(new TextEncoder().encode(JSON.stringify(['MP296_NORMAL_RAW_PREFLIGHT_429_V1',e.identity])).buffer);
}
async function receipt(env:Env,incident:Incident,pin:string):Promise<Receipt|null>{
 const r=await env.DB.prepare('SELECT after_json FROM admin_audit WHERE id=? AND action=? AND reason=?')
  .bind(auditId(incident,pin,'notice'),noticeAudit(incident),pin).first<{after_json:string}>();
 if(!r)return null;
 const v=JSON.parse(r.after_json) as Partial<Receipt>;
 if(!v||!workerId.test(v.worker??'')||!hex.test(v.style??'')||typeof v.identity!=='string'||
    !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d • [a-f0-9]{32}$/u.test(v.stamp??''))throw Error('NORMAL_NOTICE_RECEIPT_UNVERIFIED');
 return v as Receipt;
}

async function released(env:Env,incident:Incident,pin:string):Promise<boolean>{
 const r=await env.DB.prepare('SELECT 1 AS ok FROM admin_audit WHERE id=? AND action=? AND reason=?')
  .bind(auditId(incident,pin,'release'),releaseAudit(incident),pin).first<{ok:number}>();
 return r?.ok===1;
}

async function reserve(env:Env,incident:Incident,e:RecoveryEvidence,pin:string,value:Receipt):Promise<boolean>{
 const id=auditId(incident,pin,'notice');
 const r=await env.DB.prepare(`${incident.sql} INSERT INTO admin_audit(id,action,entity_key,reason,before_json,after_json,created_at)
  SELECT ?,?,entity_id,?,NULL,?,strftime('%Y-%m-%dT%H:%M:%fZ','now') ${candidate}
  ON CONFLICT(id) DO NOTHING RETURNING id`).bind(e.book,id,noticeAudit(incident),pin,JSON.stringify(value),e.identity,e.revision).all<{id:string}>();
 return r.success===true&&r.results?.length===1&&r.results[0]?.id===id;
}

async function release(env:Env,incident:Incident,e:RecoveryEvidence,pin:string,value:Receipt,preimage:D1PreparedStatement|null):Promise<void>{
 const db=env.DB;
 const ledger='raw_sheet_id' in e?{entity:e.entity_id,projection:'EXPENSE_RAW',sheetId:e.raw_sheet_id,sheet:e.raw_sheet_name}:
  'detail_entity_id' in e?{entity:e.detail_entity_id,projection:'DETAIL',sheetId:e.detail_sheet_id,sheet:e.detail_sheet_name}:null;
 if(ledger&&!preimage)throw Error('NORMAL_LEDGER_PREIMAGE_MISSING');
 await db.batch([
  db.prepare(`${incident.sql} INSERT INTO admin_audit(id,action,entity_key,reason,before_json,after_json,created_at)
   SELECT ?,?,entity_id,?,NULL,?,strftime('%Y-%m-%dT%H:%M:%fZ','now') ${candidate}
   AND EXISTS(SELECT 1 FROM admin_audit WHERE id=? AND action=? AND reason=? AND after_json=?)`)
   .bind(e.book,auditId(incident,pin,'release'),releaseAudit(incident),pin,JSON.stringify(value),e.identity,e.revision,
    auditId(incident,pin,'notice'),noticeAudit(incident),pin,JSON.stringify(value)),
  ...(ledger&&preimage?[db.prepare(`UPDATE stable_projection_writes SET state='VERIFIED',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE changes()=1 AND spreadsheet_id=? AND entity_type='EXPENSE' AND entity_id=? AND projection=? AND state='IN_FLIGHT'
     AND source_version=? AND source_digest=? AND sheet_id=? AND sheet_name=? AND operation_token=?`)
    .bind(e.book,ledger.entity,ledger.projection,e.version,e.source_digest,ledger.sheetId,ledger.sheet,e.claim),preimage]:[]),
  ...(incident===cases.completed?[]:[db.prepare(`UPDATE sync_jobs SET status='PENDING',last_error=NULL,next_attempt_at=strftime('%Y-%m-%dT%H:%M:%fZ','now','+90 seconds'),
   updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE changes()=1 AND job_id=? AND trace_id=? AND status='REVIEW'`).bind(e.job_id,e.trace_id)]),
  db.prepare(`DELETE FROM stable_workbook_claims WHERE changes()=1 AND spreadsheet_id=? AND operation_token=?
   AND phase IS ? AND state=? AND review_reason IS ? AND notice_stamp IS ? AND notice_identity IS ?`)
    .bind(e.book,e.claim,incident.phase,incident.phase===null?'HELD':'REVIEW',incident.reason,e.notice_stamp,e.notice_identity),
  db.prepare(checkOne),
 ]);
}

const quote=(name:string)=>`'${name.replaceAll("'","''")}'`;

export async function verifyDaily(env:Env,e:NormalDailyEvidence,job:SheetsSyncJob,source:StableExpenseSource,budget:ReviewRequestBudget,allowDetails=false):Promise<boolean>{
 const target=await assertContinuousDailyActivated(env);
 if(source.revision!==e.revision||target?.sheet!==e.sheet_name||target.sheetId!==e.sheet_id)return false;
 const policy={...continuousSheetsReadPolicy,budget,exactRanges:true as const};
 const grid=await getSheetGridInfo(env,target.sheet,policy);
 if(grid.sheetId!==e.sheet_id||grid.rowCount<4||grid.rowCount>5000||grid.columnCount!==e.width)return false;
 const range=`${quote(target.sheet)}!A1:${columnName(e.width)}${grid.rowCount}`;
 const [formula]=await batchGetExactSheetValues(env,[range],'FORMULA',policy);
 const [effective]=await batchGetExactSheetValues(env,[range],'EFFECTIVE',policy);
 if(!formula||!effective||JSON.stringify(await getSheetGridInfo(env,target.sheet,policy))!==JSON.stringify(grid))return false;
 const plan=planStableExpenseProjections(source),d=/^(\d{4})-(\d\d)-(\d\d)$/.exec(plan.record.transactionDate);
 if(!d||(!allowDetails&&plan.details.length!==0))return false;
 const payment=verifiedInsertDailyPayment(formula,plan.record.paymentKey,Number(d[1]),Number(d[2]),Number(d[3]));
 const legacy=await readLegacyDailyCoverage(env,payment.postingYear,payment.postingMonth,target.sheet,policy);
 if(!await readVerifiedLegacyDailyIds(env,`${quote(env.SHEET_EXPENSE_DAILY)}!X1:X${legacy.grid.rowCount}`,legacy.grid.rowCount,job.entityKey,policy))return false;
 await verifyInsertedDailyFinalSnapshot(env,job,source,target.sheet,target.sheetId,grid,{formula,effective},
  {...e,state:'VERIFIED',source_version:1},legacy.coverage,undefined,policy);
 return true;
}

export async function verifyAbsentLedgers(env:Env,e:Pick<NormalDailyEvidence,'entity_id'>,budget:ReviewRequestBudget,rawAlreadyWritten:boolean,itemIds:string[]=[]):Promise<boolean>{
 const policy={...continuousSheetsReadPolicy,budget,exactRanges:true as const};
 if(!rawAlreadyWritten&&await readContinuousReportHealth(env,{expenseId:e.entity_id,absent:true,absentFromViews:true,
  ...(itemIds.length?{itemIds}:{})},undefined,policy)!=='OK')return false;
 const sheets=await getSpreadsheetSheetProperties(env,policy);
 const names=[env.SHEET_EXPENSE_RAW,env.CONTINUOUS_RAW_SHEET,env.SHEET_PURCHASE_DETAILS||'รายละเอียดการซื้อ',env.CONTINUOUS_DETAIL_SHEET];
 const ranges=names.flatMap((name,idx)=>{
  if(rawAlreadyWritten&&idx===1)return [];
  const matches=sheets.filter(s=>s.title===name),s=matches[0];
  if(matches.length!==1||!s||s.rowCount<1||s.rowCount>5000||idx%2===1&&s.columnCount<26)throw Error('NORMAL_NOTICE_LEDGER_SCOPE');
  const cols=idx===0?['A']:idx===1?['A','Z']:idx===2?['B']:['B','Z'];
  if(idx>=2&&itemIds.length)cols.unshift('A');
  return cols.map(c=>`${quote(s.title)}!${c}1:${c}${s.rowCount}`);
 });
 const values=await Promise.all(['FORMULA','EFFECTIVE'].map(mode=>batchGetExactSheetValues(env,ranges,mode as 'FORMULA'|'EFFECTIVE',policy)));
 const key=new RegExp(`(?:^|[^A-Za-z0-9_-])(?:${[e.entity_id,...itemIds].join('|')})(?:$|[^A-Za-z0-9_-])`);
 return values.every(mode=>mode.every(rows=>rows.every(row=>row.length<=1&&!row.some(cell=>typeof cell==='string'&&key.test(cell)))));
}

export function operateNormalNotice429Recovery(env:Env,body:unknown,served:string):Promise<string>{
 return operateNormalClaimRecovery(env,body,served,cases.notice);
}

export function operateNormalRawTimeoutRecovery(env:Env,body:unknown,served:string):Promise<string>{
 return operateNormalClaimRecovery(env,body,served,cases.raw);
}

export function operateNormalRawPreflight429Recovery(env:Env,body:unknown,served:string):Promise<string>{
 return operateNormalClaimRecovery(env,body,served,cases.rawPreflight);
}

export function operateNormalExpiredDetailRecovery(env:Env,body:unknown,served:string):Promise<string>{
 return operateNormalClaimRecovery(env,body,served,cases.detail);
}

export function operateNormalCompletedNoticeRecovery(env:Env,body:unknown,served:string):Promise<string>{
 return operateNormalClaimRecovery(env,body,served,cases.completed);
}

export function operateNormalDetailPreflightRecovery(env:Env,body:unknown,served:string):Promise<string>{
 return operateNormalClaimRecovery(env,body,served,cases.detailPreflight);
}

// Send only the nonce-stamped notice, preserve the original job, and read
// the exact durable receipt if a response is lost.
async function operateNormalClaimRecovery(env:Env,body:unknown,served:string,incident:Incident):Promise<string>{
 if(!body||typeof body!=='object'||Array.isArray(body))return 'HELD';
 const input=body as Record<string,unknown>,action=input.action as Action;
 const pinFor=()=>env[incident.pin];
 const pin=pinFor();
 if(!['PROBE','WRITE_NOTICE','INSPECT','FINALIZE'].includes(action)||!pin||!hex.test(pin)||input.fingerprint!==pin||
    input.externalWritersFenced!==true||input.ownerSupervising!==true||!workerId.test(served))return 'HELD';
 const db=env.DB,book=env.GOOGLE_SPREADSHEET_ID;
 const scope=()=>JSON.stringify([env.GOOGLE_SPREADSHEET_ID,env.GOOGLE_SERVICE_ACCOUNT_EMAIL,env.GOOGLE_PRIVATE_KEY_BASE64,
  env.SHEET_EXPENSE_DAILY,env.SHEET_EXPENSE_RAW,env.SHEET_PURCHASE_DETAILS,env.CONTINUOUS_DAILY_SHEET,env.CONTINUOUS_DAILY_SHEET_ID,
  env.CONTINUOUS_RAW_SHEET,env.CONTINUOUS_RAW_SHEET_ID,env.CONTINUOUS_DETAIL_SHEET,env.CONTINUOUS_DETAIL_SHEET_ID]);
 const initial=scope(),stable=()=>db===env.DB&&scope()===initial&&env.CF_VERSION_METADATA?.id===served&&
  pinFor()===pin&&env.APP_ENV==='production'&&env.RUNTIME_MODE==='production'&&
  env.SHEETS_SYNC_ENABLED==='true'&&env.STABLE_PHASE1_ENABLED==='true'&&env.STABLE_SHEETS_PACING_ENABLED==='true'&&
  env.STABLE_CANCELLATION_PREIMAGE_ENABLED==='true'&&env.STABLE_RECOVERY_GATE_ENABLED==='false'&&
  env.STABLE_REDRIVE_HOLD_ENABLED==='true'&&env.CONTINUOUS_NORMAL_QUEUE_PILOT_ENABLED!=='true'&&env.CONTINUOUS_PUBLICATION_ENABLED!=='true'&&
  (incident!==cases.detailPreflight||env.CONTINUOUS_NORMAL_NOTICE_HANDOFF_ENABLED!=='true');
 if(!book||!stable())return 'HELD';
 try{
  if(await released(env,incident,pin)&&stable())return 'RELEASED';
  const read=()=>readEvidence<RecoveryEvidence>(env,incident);
  const e=await read();
  if(!e||!/^exp_[a-zA-Z0-9_-]{1,128}$/.test(e.entity_id))return 'HELD';
  const detailPreflight='verified_raw_token' in e&&'raw_preimage_digest' in e;
  const fingerprint='completed_at' in e?normalCompletedNoticeFingerprint(e):
   'raw_sheet_id' in e?normalRawTimeoutFingerprint(e):
   'detail_entity_id' in e?normalExpiredDetailFingerprint(e):
   detailPreflight?normalDetailPreflightFingerprint(e):
   incident===cases.rawPreflight?normalRawPreflight429Fingerprint(e):normalNotice429Fingerprint(e);
  if(await fingerprint!==pin||!stable())return 'HELD';
  const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:e.entity_id,entityVersion:e.version,traceId:e.trace_id};
  if(detailPreflight)await assertContinuousNoticeActivation(env,job);
  const existing=await receipt(env,incident,pin),budget=new ReviewRequestBudget(40);
  if(existing?.worker&&existing.worker!==served)return 'HELD';
  const fresh=async()=>{
   const next=await read();
   return next?.identity===e.identity&&next.revision===e.revision&&stable();
  };
  const before=async()=>{
   if(!e.notice_stamp||!e.notice_identity)return 'earliest' in e&&incident===cases.notice?
    readOriginalPauseInWindow(env,e.earliest,e.latest,budget):null;
   const style=await stableNoticeStyleFingerprint(env,e.notice_identity,paused,e.notice_stamp,budget,true);
   return style?{stamp:e.notice_stamp,identity:e.notice_identity,style}:null;
  };
  const source=await readVerifiedExpenseNeighbor(env,job,e.source_digest),policy={...continuousSheetsReadPolicy,budget};
  const rawWritten='raw_sheet_id' in e,detailWritten='detail_entity_id' in e,completed='completed_at' in e;
  if(!source)return 'HELD';
  if(completed){
   if(!await proveNormalCompletedNotice(env,e,job,source,policy))return 'HELD';
  }else if(!await verifyDaily(env,e,job,source,budget,detailWritten||detailPreflight))return 'HELD';
  if(!detailWritten){
   const itemIds=incident===cases.rawPreflight||detailPreflight?await readHistoricalExpenseItemIds(env,source):[];
   if(detailPreflight&&!itemIds.length||
      !await verifyAbsentLedgers(env,e,budget,rawWritten||completed||detailPreflight,itemIds))return 'HELD';
   if(detailPreflight&&!await proveNormalDetailPreflightLedgers(env,e,job,source,itemIds,policy))return 'HELD';
  }
  const preimage=rawWritten?await proveNormalRawTimeout(env,e,job,source,policy):
   detailWritten?await proveNormalExpiredDetail(env,e,job,source,policy):null;
  if((rawWritten||detailWritten)&&!preimage)return 'HELD';
  if(action==='PROBE')return !existing&&await before()&&await fresh()?'READY':'HELD';
  if(action==='WRITE_NOTICE'){
   if(existing)return 'HELD';
   const pause=await before();
   if(!pause||!await fresh()||!budget.reserveMutation())return 'HELD';
   const value={worker:served,identity:pause.identity,style:pause.style,stamp:stampedNonce()};
   let attempting=false;
   try{
    const result=await batchUpdateSpreadsheetWithReply(env,[noticeReplace(1,paused,ready),noticeReplace(2,pause.stamp,value.stamp)],async()=>{
     if(JSON.stringify(await before())!==JSON.stringify(pause)||!await fresh())throw Error('NORMAL_NOTICE_PREIMAGE_CHANGED');
     attempting=true;
     if(!await reserve(env,incident,e,pin,value)||!stable())throw Error('NORMAL_NOTICE_RESERVATION_UNVERIFIED');
    },budget);
    return noticeWasAccepted(result)&&stable()?'NOTICE_SENT':'NOTICE_UNKNOWN';
   }catch{return attempting?'NOTICE_UNKNOWN':'HELD';}
   finally{budget.releaseMutation();}
  }
  if(!existing||await stableNoticeStyleFingerprint(env,existing.identity,ready,existing.stamp,budget,true)!==existing.style||!await fresh())return 'HELD';
  if(action==='INSPECT')return 'NOTICE_MATCHED';
  try{await release(env,incident,e,pin,existing,preimage);return await released(env,incident,pin)&&stable()?'RELEASED':'RELEASE_UNKNOWN';}
  catch{return 'RELEASE_UNKNOWN';}
 }catch{return 'HELD';}
}
