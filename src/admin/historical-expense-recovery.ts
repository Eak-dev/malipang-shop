import type {Env,SheetsSyncJob} from '../types';
import {sha256Hex} from '../shared/ids';
import {historicalExpenseEvidenceDigest} from '../sheets/historical-expense-evidence';
import {continuousAdmissionIntegrity,continuousDailyCutoverIntegrity,continuousReportCutoverIntegrity} from '../sheets/continuous-daily-cutover';
import {historicalExpensePreflightReviewReason as preflightReason,readHeldPreCutoverExpenseSource,type StableExpenseSource} from '../sheets/stable-expense-source';
import {stableSourceIntegrity} from '../sheets/stable-source-cutover';
import {recoveryGateValid} from '../sheets/stable-recovery-admission';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeReady} from '../sheets/stable-edit-notice';

export const historicalExpenseRecoveryPath='/admin/stable-sync/historical-expense-recovery';
const reason='CONTINUOUS_PRE_CUTOVER_UNRECONCILED';
const actionName='HISTORICAL_EXPENSE_ADMISSION';
const resumedAction='HISTORICAL_EXPENSE_PREFLIGHT_RESUMED';
const resumedPrefix='issue296:historical-daily:expense-preflight-resume:';
const hash=/^[0-9a-f]{64}$/;
const expenseKey=/^exp_[A-Za-z0-9_-]{1,128}$/;
const digest=(value:unknown)=>sha256Hex(new TextEncoder().encode(JSON.stringify(value)).buffer);
const actions=['PROBE','ADMIT','INSPECT','REPROBE','RESUME','RESUME_STATUS'] as const;
type Action=(typeof actions)[number];
type Input={action:Action;expenseId:string;scope:string[];proofDigest?:string};
type Held={job_id:string;trace_id:string;updated_at:string};
type RetryHeld=Held&{source_digest:string;provider_digest:string};
type Outcome={outcome:'HELD'|'ADMITTED'|'READY'|'RESUMED'|'ADMISSION_UNKNOWN';proofDigest?:string};

function parse(raw:unknown):Input|null{
 if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;
 const x=raw as Record<string,unknown>;
 const action=x.action as Action;
 if(!actions.includes(action)||typeof x.expenseId!=='string'||!expenseKey.test(x.expenseId)||
  x.externalWritersFenced!==true||x.ownerSupervising!==true||!Array.isArray(x.scope)||!x.scope.length||x.scope.length>40||
  x.scope.some(k=>typeof k!=='string'||!expenseKey.test(k))||new Set(x.scope).size!==x.scope.length||!x.scope.includes(x.expenseId))return null;
 if((action==='PROBE'||action==='REPROBE')?x.proofDigest!==undefined:typeof x.proofDigest!=='string'||!hash.test(x.proofDigest))return null;
 return {action,expenseId:x.expenseId,scope:(x.scope as string[]).slice().sort(),
  ...(typeof x.proofDigest==='string'?{proofDigest:x.proofDigest}:{})};
}

/** Use the normalized cohort hash as the protected Worker configuration pin. */
export function historicalExpenseScopeDigest(book:string,scope:string[]):Promise<string>{
 return digest(['malipang-historical-expenses-v1',book,scope.slice().sort()]);
}

const idle=`NOT EXISTS(SELECT 1 FROM stable_workbook_claims WHERE spreadsheet_id=?)
 AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs WHERE spreadsheet_id=? AND state IN ('ARMED','REVIEW'))
 AND NOT EXISTS(SELECT 1 FROM sync_jobs WHERE status='PROCESSING')`;
const unwritten=`j.entity_type='EXPENSE' AND j.entity_key=? AND j.entity_version=1 AND j.status='REVIEW'
 AND j.lease_token IS NULL AND j.lease_until IS NULL
 AND EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id=j.entity_key AND e.version=1 AND e.status='CONFIRMED')
 AND EXISTS(SELECT 1 FROM continuous_daily_pre_cutover_expenses p JOIN continuous_daily_cutovers c USING(spreadsheet_id)
  WHERE p.spreadsheet_id=? AND p.expense_id=j.entity_key AND c.state='ACTIVE')
 AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources p WHERE p.entity_type='EXPENSE' AND p.entity_id=j.entity_key)
 AND NOT EXISTS(SELECT 1 FROM sync_jobs newer WHERE newer.entity_type='EXPENSE' AND newer.entity_key=j.entity_key AND newer.entity_version<>1)
 AND NOT EXISTS(SELECT 1 FROM sheet_row_index i WHERE i.entity_key=j.entity_key OR instr(i.entity_key,j.entity_key||'|')=1)
 AND NOT EXISTS(SELECT 1 FROM stable_projection_writes p WHERE p.entity_type='EXPENSE' AND (p.entity_id=j.entity_key OR instr(p.entity_id,j.entity_key||'|')=1))
 AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes p WHERE p.entity_type='EXPENSE' AND (p.entity_id=j.entity_key OR instr(p.entity_id,j.entity_key||'|')=1))
 AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND instr(f.job_key,'EXPENSE:'||j.entity_key||':')=1)`;
const eligibility=`${unwritten} AND j.attempt_count=1 AND j.last_error='${reason}'
 AND NOT EXISTS(SELECT 1 FROM continuous_daily_source_admissions a WHERE a.expense_id=j.entity_key)`;
const retryEligibility=`${unwritten} AND j.attempt_count=2 AND j.last_error='${preflightReason}' AND j.next_attempt_at IS NULL
 AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox WHERE status='PROCESSING')
 AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m WHERE m.entity_id=j.entity_key OR instr(m.entity_id,j.entity_key||'|')=1)
 AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence w WHERE w.entity_id=j.entity_key)
 AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence w WHERE w.entity_id=j.entity_key OR instr(w.entity_id,j.entity_key||'|')=1)
 AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages p WHERE p.entity_type='EXPENSE' AND
   (p.entity_id=j.entity_key OR instr(p.entity_id,j.entity_key||'|')=1))
 AND NOT EXISTS(SELECT 1 FROM admin_audit WHERE id='${resumedPrefix}'||j.job_id)`;
const retainedAdmission=`continuous_daily_source_admissions a JOIN admin_audit initial
 ON initial.id='historical-expense-admission:'||j.job_id AND initial.entity_key=a.expense_id
 AND initial.action='${actionName}' AND initial.reason='${reason}'
 AND json_extract(initial.after_json,'$.source')=a.source_digest
 AND json_extract(initial.after_json,'$.proof')=a.provider_digest`;
const admissionScope=`a.spreadsheet_id=? AND a.expense_id=j.entity_key AND a.source_version=1
 AND json_extract(initial.after_json,'$.scope')=?`;
const retryAuditIntegrity=`(SELECT count(*) FROM sqlite_master WHERE type='trigger' AND tbl_name='admin_audit'
 AND name IN ('issue296_historical_daily_audit_no_update','issue296_historical_daily_audit_no_delete','issue296_historical_daily_audit_no_replace'))=3`;
const assertChangedOnce="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid historical admission','$') END AS ok";

async function readAdmitted(db:D1Database,book:string,expense:string,scope:string,proof?:string):Promise<boolean>{
 const saved=await db.prepare(`SELECT a.provider_digest FROM continuous_daily_source_admissions a
  JOIN admin_audit audit ON audit.entity_key=a.expense_id AND audit.action=? AND audit.reason=?
    AND json_extract(audit.after_json,'$.proof')=a.provider_digest AND json_extract(audit.after_json,'$.scope')=?
    AND json_extract(audit.after_json,'$.source')=a.source_digest
  WHERE a.spreadsheet_id=? AND a.expense_id=? AND a.source_version=1`)
  .bind(actionName,reason,scope,book,expense).all<{provider_digest:string}>();
 return saved.success===true&&saved.results?.length===1&&hash.test(saved.results[0]!.provider_digest)&&
  (proof===undefined||proof===saved.results[0]!.provider_digest);
}

async function readResumed(db:D1Database,book:string,expense:string,scope:string,proof?:string):Promise<boolean>{
 if(!proof)return false;
 const r=await db.prepare(`SELECT 1 AS resumed FROM sync_jobs j CROSS JOIN ${retainedAdmission}
  JOIN admin_audit receipt ON receipt.id='${resumedPrefix}'||j.job_id AND receipt.entity_key=j.entity_key
  AND receipt.action='${resumedAction}' AND receipt.reason='${preflightReason}'
  AND json_extract(receipt.after_json,'$.source')=a.source_digest
  AND json_extract(receipt.after_json,'$.admission')=a.provider_digest
  WHERE j.entity_type='EXPENSE' AND j.entity_key=? AND j.entity_version=1 AND ${admissionScope}
  AND json_extract(receipt.after_json,'$.scope')=? AND json_extract(receipt.after_json,'$.proof')=?
  AND ${retryAuditIntegrity}`).bind(expense,book,scope,scope,proof).all<{resumed:number}>();
 return r.success===true&&r.results?.length===1&&r.results[0]?.resumed===1;
}

async function resumeUnwrittenHistoricalExpense(env:Env,input:Input,served:string,db:D1Database,book:string,pin:string,stable:()=>boolean):Promise<Outcome>{
 const held:Outcome={outcome:'HELD'};
 const resumed=async()=>await readResumed(db,book,input.expenseId,pin,input.proofDigest)&&stable();
 if(input.action==='RESUME_STATUS')return {outcome:await resumed().catch(()=>false)?'RESUMED':'ADMISSION_UNKNOWN'};
 if(await resumed())return {outcome:'RESUMED'};
 const readHeld=()=>db.prepare(`SELECT j.job_id,j.trace_id,j.updated_at,a.source_digest,a.provider_digest
   FROM sync_jobs j CROSS JOIN ${retainedAdmission} WHERE ${retryEligibility} AND ${idle}
   AND ${admissionScope} AND ${retryAuditIntegrity}`)
  .bind(input.expenseId,book,book,book,book,pin).first<RetryHeld>();
 const row=await readHeld();
 if(!row||!hash.test(row.source_digest)||!hash.test(row.provider_digest)||!stable())return held;
 const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:input.expenseId,entityVersion:1,traceId:row.trace_id};
 const source=await readHeldPreCutoverExpenseSource(env,job,row.job_id,true);
 if(!source||source.digest!==row.source_digest||!stable())return held;
 const noticeBudget=new ReviewRequestBudget(8);
 if(!await stableNoticeReady(env,noticeBudget)||!stable())return held;
 const observed=await historicalExpenseEvidenceDigest(env,job,source);
 const current=await readHeldPreCutoverExpenseSource(env,job,row.job_id,true);
 if(!current||current.revision!==source.revision||current.digest!==source.digest||
   JSON.stringify(await readHeld())!==JSON.stringify(row)||!stable())return held;
 const proof=await digest(['historical-expense-preflight-resume-v1',pin,served,row,observed]);
 if(!stable())return held;
 if(input.action==='REPROBE')return {outcome:'READY',proofDigest:proof};
 if(input.proofDigest!==proof||!await stableNoticeReady(env,noticeBudget)||!stable())return held;
 const before=JSON.stringify({status:'REVIEW',attemptCount:2,updatedAt:row.updated_at});
 const after=JSON.stringify({status:'PENDING',scope:pin,proof,source:source.digest,admission:row.provider_digest});
 try{
  await db.batch([
   db.prepare(`UPDATE sync_jobs AS j SET status='PENDING',last_error=NULL,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE j.job_id=? AND j.trace_id=? AND j.updated_at=? AND ${retryEligibility} AND ${idle}
    AND EXISTS(SELECT 1 FROM ${retainedAdmission} WHERE ${admissionScope} AND a.source_digest=? AND a.provider_digest=?)
    AND EXISTS(SELECT 1 FROM stable_source_revision WHERE singleton=1 AND revision=?)
    AND ${stableSourceIntegrity} AND ${continuousDailyCutoverIntegrity} AND ${continuousReportCutoverIntegrity}
    AND ${continuousAdmissionIntegrity} AND ${retryAuditIntegrity}`)
    .bind(row.job_id,row.trace_id,row.updated_at,job.entityKey,book,book,book,book,pin,source.digest,row.provider_digest,source.revision),
   db.prepare(assertChangedOnce),
   db.prepare(`INSERT INTO admin_audit(id,action,entity_key,reason,before_json,after_json,created_at)
    VALUES(?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`)
    .bind(resumedPrefix+row.job_id,resumedAction,job.entityKey,preflightReason,before,after),
   db.prepare(assertChangedOnce)
  ]);
 }catch{/* The exact receipt resolves a failed or lost transaction response. */}
 return {outcome:await resumed().catch(()=>false)?'RESUMED':'ADMISSION_UNKNOWN'};
}

/** The provisional claim and lease exist only within a single D1 transaction.
 * No Sheet or Queue request occurs within this transaction. A rejected
 * admission leaves the exact historical job and its attempt count intact. */
export async function commitHistoricalExpenseAdmission(db:D1Database,book:string,job:SheetsSyncJob,held:Held,source:StableExpenseSource,scope:string,proof:string):Promise<void>{
 const claim=crypto.randomUUID(),lease=crypto.randomUUID();
 const actionId=`historical-expense-admission:${held.job_id}`;
 const prior=JSON.stringify({status:'REVIEW',reason,attemptCount:1,updatedAt:held.updated_at});
 const after=JSON.stringify({status:'PENDING',scope,proof,source:source.digest});
 const statements=[
  db.prepare(`UPDATE sync_jobs AS j SET status='PROCESSING',lease_token=?,lease_until=strftime('%Y-%m-%dT%H:%M:%fZ','now','+1 minute')
   WHERE j.job_id=? AND j.trace_id=? AND j.updated_at=? AND ${eligibility} AND ${idle}
   AND EXISTS(SELECT 1 FROM stable_source_revision WHERE singleton=1 AND revision=?)
   AND ${stableSourceIntegrity} AND ${continuousDailyCutoverIntegrity} AND ${continuousReportCutoverIntegrity}
   AND ${continuousAdmissionIntegrity}`)
   .bind(lease,held.job_id,held.trace_id,held.updated_at,job.entityKey,book,book,book,source.revision),
  db.prepare(assertChangedOnce),
  db.prepare(`INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,created_at,updated_at)
   VALUES(?,?,'HELD',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).bind(book,claim),
  db.prepare(`INSERT INTO continuous_daily_source_admissions(spreadsheet_id,expense_id,source_version,source_digest,provider_digest,source_revision,claim_token,admitted_at)
   VALUES(?,?,1,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).bind(book,job.entityKey,source.digest,proof,source.revision,claim),
  db.prepare(`INSERT INTO admin_audit(id,action,entity_key,reason,before_json,after_json,created_at)
   VALUES(?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).bind(actionId,actionName,job.entityKey,reason,prior,after),
  db.prepare(`UPDATE sync_jobs SET status='PENDING',last_error=NULL,lease_token=NULL,lease_until=NULL,next_attempt_at=NULL,
   updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE job_id=? AND status='PROCESSING' AND lease_token=?`).bind(held.job_id,lease),
  db.prepare(assertChangedOnce),
  db.prepare("DELETE FROM stable_workbook_claims WHERE spreadsheet_id=? AND operation_token=? AND state='HELD' AND notice_stamp IS NULL").bind(book,claim),
  db.prepare(assertChangedOnce),
 ];
 const results=await db.batch(statements);
 if(results.length!==statements.length||results.some(r=>r.success!==true))throw Error('HISTORICAL_ADMISSION_UNVERIFIED');
}

export async function operateHistoricalExpenseRecovery(env:Env,body:unknown,served:string):Promise<Outcome>{
 const input=parse(body),db=env.DB,book=env.GOOGLE_SPREADSHEET_ID,pin=env.HISTORICAL_EXPENSE_RECOVERY_SHA256;
 const held:Outcome={outcome:'HELD'};
 if(!input||!book||!pin||!hash.test(pin))return held;
 const profile=()=>JSON.stringify([env.GOOGLE_SPREADSHEET_ID,env.GOOGLE_SERVICE_ACCOUNT_EMAIL,env.GOOGLE_PRIVATE_KEY_BASE64,
  env.SHEET_EXPENSE_DAILY,env.SHEET_EXPENSE_RAW,env.SHEET_PURCHASE_DETAILS,env.CONTINUOUS_DAILY_SHEET,env.CONTINUOUS_DAILY_SHEET_ID,
  env.CONTINUOUS_RAW_SHEET,env.CONTINUOUS_RAW_SHEET_ID,env.CONTINUOUS_DETAIL_SHEET,env.CONTINUOUS_DETAIL_SHEET_ID]);
 const before=profile();
 const stable=()=>env.DB===db&&profile()===before&&env.HISTORICAL_EXPENSE_RECOVERY_SHA256===pin&&env.CF_VERSION_METADATA?.id===served&&
  env.APP_ENV==='production'&&env.RUNTIME_MODE==='production'&&recoveryGateValid(env)&&env.SHEETS_SYNC_ENABLED==='true'&&
  env.STABLE_REDRIVE_HOLD_ENABLED==='true'&&env.CONTINUOUS_DAILY_ENABLED==='true'&&env.MONTHLY_REPORT_OPERATOR_ENABLED==='false'&&
  env.CONTINUOUS_NORMAL_EXPENSE_RECOVERY_ENABLED!=='true'&&env.CONTINUOUS_NORMAL_QUEUE_PILOT_ENABLED!=='true'&&
  env.CONTINUOUS_PUBLICATION_ENABLED!=='true'&&env.CONTINUOUS_NORMAL_NOTICE_HANDOFF_ENABLED!=='true';
 if(!stable()||await historicalExpenseScopeDigest(book,input.scope)!==pin||!stable())return held;
 if(input.action==='REPROBE'||input.action==='RESUME'||input.action==='RESUME_STATUS'){
  try{return await resumeUnwrittenHistoricalExpense(env,input,served,db,book,pin,stable);}
  catch(error){
   const code=error instanceof Error&&/^(?:HISTORICAL_|INSERT_DAILY_|REPORT_HEALTH_|LEGACY_COVERAGE_|SHEETS_READ_)[A-Z0-9_]+$/.test(error.message)
    ?error.message:'HISTORICAL_REPROBE_UNVERIFIED';
   console.warn('historical-expense-resume-proof',code);
   return held;
  }
 }
 const admitted=async()=>await readAdmitted(db,book,input.expenseId,pin,input.proofDigest)&&stable();
 if(input.action==='INSPECT')return {outcome:await admitted().catch(()=>false)?'ADMITTED':'ADMISSION_UNKNOWN'};
 try{
  if(await admitted())return {outcome:'ADMITTED'};
  if(!stable())return held;
  const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:input.expenseId,entityVersion:1,traceId:''};
  const readHeld=()=>db.prepare(`SELECT j.job_id,j.trace_id,j.updated_at FROM sync_jobs j WHERE ${eligibility} AND ${idle}`)
   .bind(job.entityKey,book,book,book).first<Held>();
  const row=await readHeld();
  if(!row||!stable())return held;
  job.traceId=row.trace_id;
  const source=await readHeldPreCutoverExpenseSource(env,job,row.job_id);
  if(!source||!stable())return held;
  const observed=await historicalExpenseEvidenceDigest(env,job,source);
  const current=await readHeldPreCutoverExpenseSource(env,job,row.job_id);
  if(!current||current.revision!==source.revision||current.digest!==source.digest||
    JSON.stringify(await readHeld())!==JSON.stringify(row)||!stable())return held;
  const proof=await digest([pin,served,row.job_id,row.trace_id,row.updated_at,source.digest,observed]);
  if(!stable())return held;
  if(input.action==='PROBE')return {outcome:'READY',proofDigest:proof};
  if(input.proofDigest!==proof)return held;
  try{await commitHistoricalExpenseAdmission(db,book,job,row,source,pin,proof);}catch{/* Resolve a lost acknowledgment from the receipt. */}
  if(await admitted().catch(()=>false))return {outcome:'ADMITTED'};
  return {outcome:'ADMISSION_UNKNOWN'};
 }catch{return held;}
}
