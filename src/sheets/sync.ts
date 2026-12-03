import {hasTerminalSheetHold} from './sheet-terminal-hold';
import type { Env,SheetsSyncJob } from "../types";
import { batchWriteValues,SheetsMutationOutcomeUnknownError } from "./client";
import { safeRecordMetric } from "../db/repositories";
import { clearCancelledExpenseFromDaily,writeConfirmedExpenseToDaily,writeConfirmedExpenseWithDocumentItemsToDaily,type DailyExpenseDocumentItem } from "./daily-expense";
import { markCancelledExpensePurchaseDetails,writeConfirmedExpensePurchaseDetails,type PurchaseDetailDocument,type PurchaseDetailRecord } from "./purchase-details";
import { queueRetryDelaySeconds } from "../shared/retry";
import { numberEnv } from "../shared/env";
import {buildExpenseRawSheetValues,buildPersonalUseRawSheetValues} from './raw-projection';
import {assertLegacyExpensePathAllowed} from './continuous-daily-route';
import {assertContinuousNoticeActivation} from './continuous-notice-activation';
import {authorizePayrollSheetWrite,PayrollSheetWriteBlocked} from './payroll-row-preflight';
export {buildExpenseRawSheetValues,buildPersonalUseRawSheetValues} from './raw-projection';
const baht=(value:unknown)=>Number(value||0)/100;
export const GOOGLE_SHEETS_MAX_SERVER_PROCESSING_MS=180*1000;
export const PERSONAL_USE_AMBIGUITY_LEASE_MS=15*60*1000;
export const PERSONAL_USE_AMBIGUITY_MARGIN_MS=60*1000;
export const SHEET_SYNC_LEASE_MS=PERSONAL_USE_AMBIGUITY_LEASE_MS;
const PERSONAL_USE_AMBIGUOUS_WRITE_PREFIX="SHEETS_MUTATION_OUTCOME_UNKNOWN:";
export const SHEET_SYNC_BUSY_RETRY_SECONDS=30;
/** One atomic snapshot of both source and this version's job. This only
 * suppresses a stale expense hint; it does not authorize source deletion. */
export async function deletedExpenseOutboxAbsent(env:Env,job:SheetsSyncJob):Promise<boolean>{
 if(env.EXPENSE_OUTBOX_SOURCE_GUARD_ENABLED!=='true'||job.entityType!=='EXPENSE')return false;
 const db=env.DB,result=await db.prepare("SELECT 1 AS absent WHERE NOT EXISTS(SELECT 1 FROM expense_events WHERE expense_id=?) AND NOT EXISTS(SELECT 1 FROM sync_jobs WHERE entity_type='EXPENSE' AND entity_key=? AND entity_version=?)").bind(job.entityKey,job.entityKey,job.entityVersion).first<{absent:number}>();
 if(env.DB!==db)throw Error('EXPENSE_OUTBOX_SOURCE_UNCERTAIN');return result?.absent===1;
}
// The provider mutation has already crossed the boundary. Losing this job
// lease must not release the workbook or resolve failure evidence.
export const STABLE_NONFINANCIAL_COMPLETION_UNCERTAIN='STABLE_NONFINANCIAL_COMPLETION_UNCERTAIN';
export type SheetSyncOutcome="PROCESSED"|"IGNORED"|"BUSY"|"REVIEW"|"DEFERRED";
interface PersonalUseProjectionRow extends Record<string,unknown>{version:unknown;sync_lease_owned?:unknown}
class PersonalUseWriteFenceUnavailableError extends Error{
  constructor(){super("PERSONAL_USE_SHEETS_WRITE_FENCE_UNAVAILABLE");this.name="PersonalUseWriteFenceUnavailableError";}
}
export interface LoadedExpenseDailyPosting{expense:Record<string,unknown>;summaryDocument:Record<string,unknown>|null;document:PurchaseDetailDocument|null;items:DailyExpenseDocumentItem[];record:PurchaseDetailRecord}
export async function loadExpenseDailyPosting(env:Env,expenseId:string):Promise<LoadedExpenseDailyPosting>{
  const expense=await env.DB.prepare(`SELECT * FROM expense_events WHERE expense_id=?`).bind(expenseId).first<Record<string,unknown>>();if(!expense)throw new Error(`Expense not found: ${expenseId}`);
  const primary=await env.DB.prepare(`SELECT d.document_id,d.document_type,d.vendor_name,d.legal_vendor_name,d.document_number,d.order_id,d.document_date FROM expense_document_links l JOIN expense_documents d ON d.document_id=l.document_id WHERE l.expense_id=? AND l.relation_type='PRIMARY_PURCHASE_DOCUMENT' ORDER BY l.created_at ASC LIMIT 1`).bind(expenseId).first<Record<string,unknown>>();
  const summaryDocument=primary||await env.DB.prepare(`SELECT document_id,document_type,vendor_name,legal_vendor_name,document_number,order_id FROM expense_documents WHERE expense_id=? ORDER BY created_at ASC LIMIT 1`).bind(expenseId).first<Record<string,unknown>>();
  let document:PurchaseDetailDocument|null=null,items:DailyExpenseDocumentItem[]=[];
  if(primary){
    document={documentId:String(primary.document_id),documentType:String(primary.document_type),vendorName:String(primary.vendor_name||""),legalVendorName:String(primary.legal_vendor_name||""),documentNumber:String(primary.document_number||""),orderId:String(primary.order_id||""),documentDate:String(primary.document_date||"")};
    const itemRows=await env.DB.prepare(`SELECT item_id,document_id,expense_id,seller_key,product_code,description,quantity,unit,unit_price_satang,discount_satang,line_total_satang FROM expense_document_items WHERE expense_id=? AND document_id=? ORDER BY created_at ASC,item_id ASC`).bind(expenseId,document.documentId).all<Record<string,unknown>>();
    items=(itemRows.results||[]).map(item=>({itemId:String(item.item_id),documentId:String(item.document_id),expenseId:item.expense_id==null?null:String(item.expense_id),sellerKey:String(item.seller_key||""),productCode:String(item.product_code||""),description:String(item.description||""),quantity:item.quantity==null?null:Number(item.quantity),unit:String(item.unit||""),unitPriceSatang:item.unit_price_satang==null?null:Number(item.unit_price_satang),discountSatang:item.discount_satang==null?null:Number(item.discount_satang),lineTotalSatang:item.line_total_satang==null?null:Number(item.line_total_satang)}));
  }
  const record={expenseId:String(expense.expense_id),transactionDate:String(expense.transaction_date),description:String(expense.description),amountBaht:baht(expense.amount_satang),paymentKey:String(expense.payment_key),sourceWallet:String(expense.source_wallet),category:String(expense.category),branchId:String(expense.branch_id||""),status:String(expense.status)==="CANCELLED"?"CANCELLED":"CONFIRMED",createdAt:String(expense.created_at||""),updatedAt:String(expense.updated_at||expense.created_at||"")} satisfies PurchaseDetailRecord;
  return{expense,summaryDocument,document,items,record};
}
export async function reconcileExpenseItemRows(env:Env,expenseId:string):Promise<{mode:"SUMMARY";rowCount:number;detailRowCount:number;replacedLegacySummary:boolean}>{
  if(await assertLegacyExpensePathAllowed(env))throw Error('CONTINUOUS_DAILY_LEGACY_WRITE_BLOCKED');
  const loaded=await loadExpenseDailyPosting(env,expenseId);if(String(loaded.expense.status)!=="CONFIRMED")throw new Error("Only CONFIRMED expenses can be reconciled");
  const result=await writeConfirmedExpenseWithDocumentItemsToDaily(env,loaded.record,loaded.document,loaded.items,{replaceLegacySummary:true});
  const detailRowCount=await writeConfirmedExpensePurchaseDetails(env,loaded.record,loaded.document,loaded.items);
  return{mode:"SUMMARY",rowCount:result.placements.length,detailRowCount,replacedLegacySummary:result.replacedLegacySummary};
}
async function allocateRow(env:Env,sheet:string,entityKey:string):Promise<number>{
  const existing=await env.DB.prepare(`SELECT row_number FROM sheet_row_index WHERE sheet_name=? AND entity_key=?`).bind(sheet,entityKey).first<{row_number:number}>();if(existing)return Number(existing.row_number);
  const allocated=await env.DB.prepare(`INSERT INTO sheet_cursors(sheet_name,next_row) VALUES(?,3) ON CONFLICT(sheet_name) DO UPDATE SET next_row=next_row+1 RETURNING next_row-1 AS row_number`).bind(sheet).first<{row_number:number}>(),candidate=Number(allocated?.row_number||2);
  await env.DB.prepare(`INSERT OR IGNORE INTO sheet_row_index(sheet_name,entity_key,row_number) VALUES(?,?,?)`).bind(sheet,entityKey,candidate).run();const finalRow=await env.DB.prepare(`SELECT row_number FROM sheet_row_index WHERE sheet_name=? AND entity_key=?`).bind(sheet,entityKey).first<{row_number:number}>();if(!finalRow)throw new Error("Unable to allocate sheet row");return Number(finalRow.row_number);
}
async function loadPersonalUseProjection(env:Env,entityKey:string):Promise<PersonalUseProjectionRow>{
  const item=await env.DB.prepare(`SELECT * FROM owner_personal_transactions WHERE personal_use_id=?`).bind(entityKey).first<PersonalUseProjectionRow>();
  if(!item)throw new Error(`Personal-use transaction not found: ${entityKey}`);
  return item;
}
async function loadFencedPersonalUseProjection(env:Env,job:SheetsSyncJob,leaseToken:string,nowIso:string):Promise<PersonalUseProjectionRow>{
  const item=await env.DB.prepare(`SELECT p.*,
    EXISTS(SELECT 1 FROM sync_jobs s WHERE s.entity_type='PERSONAL_USE' AND s.entity_key=p.personal_use_id AND s.entity_version=? AND s.status='PROCESSING' AND s.lease_token=? AND s.lease_until>?) AS sync_lease_owned
    FROM owner_personal_transactions p WHERE p.personal_use_id=?`).bind(job.entityVersion,leaseToken,nowIso,job.entityKey).first<PersonalUseProjectionRow>();
  if(!item)throw new Error(`Personal-use transaction not found: ${job.entityKey}`);
  return item;
}
async function renewPersonalUseWriteFence(env:Env,job:SheetsSyncJob,leaseToken:string,nowMs=Date.now()):Promise<string|null>{
  // Google documents a 180-second maximum server-side processing time for one
  // Sheets request: https://developers.google.com/workspace/sheets/api/limits
  // Renewing the entity lease to at least 15 minutes immediately before
  // dispatch leaves the fence in place well beyond that provider-side bound.
  // A configured client timeout longer than the normal 15 seconds also extends
  // the lease, because Google could accept the request near that local deadline.
  // The lease, rather than AbortController, is what protects an unknown outcome.
  const clientTimeoutMs=Math.max(0,numberEnv(env.EXTERNAL_API_TIMEOUT_MS,15000)),leaseMs=Math.max(PERSONAL_USE_AMBIGUITY_LEASE_MS,clientTimeoutMs+GOOGLE_SHEETS_MAX_SERVER_PROCESSING_MS+PERSONAL_USE_AMBIGUITY_MARGIN_MS),now=new Date(nowMs).toISOString(),leaseUntil=new Date(nowMs+leaseMs).toISOString();
  const result=await env.DB.prepare(`UPDATE sync_jobs SET updated_at=?,lease_until=?
    WHERE entity_type='PERSONAL_USE' AND entity_key=? AND entity_version=? AND status='PROCESSING' AND lease_token=? AND lease_until>?
      AND EXISTS(SELECT 1 FROM owner_personal_transactions p WHERE p.personal_use_id=? AND p.version=?)`).bind(now,leaseUntil,job.entityKey,job.entityVersion,leaseToken,now,job.entityKey,job.entityVersion).run();
  return Number(result.meta.changes||0)===1?leaseUntil:null;
}
async function retainAmbiguousPersonalUseWriteFence(env:Env,job:SheetsSyncJob,leaseToken:string,leaseUntil:string,error:Error):Promise<boolean>{
  const result=await env.DB.prepare(`UPDATE sync_jobs SET updated_at=?,next_attempt_at=?,last_error=?
    WHERE entity_type='PERSONAL_USE' AND entity_key=? AND entity_version=? AND status='PROCESSING' AND lease_token=?`).bind(new Date().toISOString(),leaseUntil,`${PERSONAL_USE_AMBIGUOUS_WRITE_PREFIX}${String(error)}`,job.entityKey,job.entityVersion,leaseToken).run();
  return Number(result.meta.changes||0)===1;
}
async function completeOwnedSheetSyncJob(env:Env,job:SheetsSyncJob,leaseToken:string,requireVerified=false):Promise<boolean>{
  const result=await env.DB.prepare(`UPDATE sync_jobs SET status='COMPLETED',updated_at=?,next_attempt_at=NULL,lease_until=NULL,lease_token=NULL,last_error=NULL WHERE entity_type=? AND entity_key=? AND entity_version=? AND status='PROCESSING' AND lease_token=?`).bind(new Date().toISOString(),job.entityType,job.entityKey,job.entityVersion,leaseToken).run();
  if(requireVerified && (result.success!==true || !Number.isSafeInteger(result.meta?.changes)))throw Error(STABLE_NONFINANCIAL_COMPLETION_UNCERTAIN);
  return Number(result.meta.changes||0)===1;
}
async function settleBlockedPayrollWrite(env:Env,job:SheetsSyncJob,leaseToken:string,error:PayrollSheetWriteBlocked,retryAttempt:number):Promise<SheetSyncOutcome>{
  if(error.reason==="PAYROLL_SHEET_LEASE_LOST")return "BUSY";
  let delay:number|null=null;
  if(error.reason==="PAYROLL_SHEET_READ_DEFERRED"){
    let attempt=retryAttempt;
    try{
      const owned=await env.DB.prepare("SELECT attempt_count FROM sync_jobs WHERE entity_type=? AND entity_key=? AND entity_version=? AND status='PROCESSING' AND lease_token=?")
        .bind(job.entityType,job.entityKey,job.entityVersion,leaseToken).first<{attempt_count:number}>();
      const persisted=owned?.attempt_count??0;
      if(Number.isSafeInteger(persisted))attempt=Math.max(attempt,persisted);
    }catch{/* The exact leased UPDATE still decides whether the job can defer safely. */}
    delay=queueRetryDelaySeconds(error.cause,attempt,()=>0)??Math.min(1800,SHEET_SYNC_BUSY_RETRY_SECONDS*2**Math.min(6,Math.max(0,attempt-1)));
  }
  const nowMs=Date.now(),now=new Date(nowMs).toISOString();
  const nextAttempt=delay===null?null:new Date(nowMs+delay*1000).toISOString();
  const result=await env.DB.prepare(`UPDATE sync_jobs SET status=?,updated_at=?,next_attempt_at=?,lease_until=NULL,lease_token=NULL,last_error=?
    WHERE entity_type=? AND entity_key=? AND entity_version=? AND status='PROCESSING' AND lease_token=? AND lease_until>? RETURNING job_id`)
    .bind(nextAttempt?"PENDING":"REVIEW",now,nextAttempt,error.reason,job.entityType,job.entityKey,job.entityVersion,leaseToken,now).all<{job_id:string}>();
  if(result.success!==true||!Array.isArray(result.results)||result.results.length>1||result.results.some(row=>!row?.job_id)){
    throw Error("PAYROLL_SHEET_JOB_TRANSITION_UNCERTAIN");
  }
  if(!result.results.length)return "BUSY";
  return nextAttempt?"DEFERRED":"REVIEW";
}
async function completeOwnedUndispatchedSupersededPersonalUseJob(env:Env,job:SheetsSyncJob,leaseToken:string):Promise<boolean>{
  const result=await env.DB.prepare(`UPDATE sync_jobs SET status='COMPLETED',updated_at=?,next_attempt_at=NULL,lease_until=NULL,lease_token=NULL,last_error=NULL
    WHERE entity_type='PERSONAL_USE' AND entity_key=? AND entity_version=? AND status='PROCESSING' AND lease_token=?
      AND EXISTS(SELECT 1 FROM owner_personal_transactions p WHERE p.personal_use_id=? AND p.version>?)`).bind(new Date().toISOString(),job.entityKey,job.entityVersion,leaseToken,job.entityKey,job.entityVersion).run();
  return Number(result.meta.changes||0)===1;
}
async function completeUnclaimedSupersededPersonalUseJob(env:Env,job:SheetsSyncJob):Promise<void>{
  await env.DB.prepare(`UPDATE sync_jobs SET status='COMPLETED',updated_at=?,next_attempt_at=NULL,lease_until=NULL,lease_token=NULL,last_error=NULL WHERE entity_type='PERSONAL_USE' AND entity_key=? AND entity_version=? AND status IN ('PENDING','FAILED') AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key=sync_jobs.entity_type||':'||sync_jobs.entity_key||':'||sync_jobs.entity_version AND f.status='OPEN' AND f.error='DEAD_LETTER_MAX_RETRIES')`).bind(new Date().toISOString(),job.entityKey,job.entityVersion).run();
}
async function personalUseClaimOutcome(env:Env,job:SheetsSyncJob,nowIso:string):Promise<Exclude<SheetSyncOutcome,"PROCESSED">>{
  const current=await loadPersonalUseProjection(env,job.entityKey),currentVersion=Number(current.version);
  if(currentVersion>job.entityVersion){await completeUnclaimedSupersededPersonalUseJob(env,job);return"IGNORED";}
  if(currentVersion<job.entityVersion)throw new Error(`Personal-use sync version ${job.entityVersion} is ahead of D1 version ${currentVersion}`);
  const state=await env.DB.prepare(`SELECT status,next_attempt_at,lease_until,last_error,
    EXISTS(SELECT 1 FROM sync_jobs active WHERE active.entity_type='PERSONAL_USE' AND active.entity_key=? AND active.entity_version<>? AND active.status='PROCESSING' AND active.lease_until>?) AS active_other_version
    FROM sync_jobs WHERE entity_type='PERSONAL_USE' AND entity_key=? AND entity_version=?`).bind(job.entityKey,job.entityVersion,nowIso,job.entityKey,job.entityVersion).first<{status:string;next_attempt_at:string|null;lease_until:string|null;last_error:string|null;active_other_version:number}>();
  if(!state)return"BUSY";
  if(Number(state.active_other_version||0)===1)return"BUSY";
  if((state.status==="PENDING"||state.status==="FAILED")&&(!state.next_attempt_at||state.next_attempt_at<=nowIso))return"BUSY";
  if(state.status==="PROCESSING"&&Boolean(state.lease_until)&&String(state.lease_until)>nowIso&&String(state.last_error||"").startsWith(PERSONAL_USE_AMBIGUOUS_WRITE_PREFIX))return"BUSY";
  if(state.status==="PROCESSING"&&Boolean(state.lease_until)&&String(state.lease_until)<=nowIso)return"BUSY";
  return"IGNORED";
}
/** Durable outbox row for a delivery, so acknowledging a message that cannot
 * run yet never loses the job; scheduled recovery re-sends it later. */
type OutboxEnv=Pick<Env,'DB'|'EXPENSE_OUTBOX_SOURCE_GUARD_ENABLED'|'SERIAL_JOB_PROVENANCE_ENABLED'|'GOOGLE_SPREADSHEET_ID'>;
const serialExpenseSourceProvenance=`EXISTS(SELECT 1 FROM serial_job_provenance_activation a JOIN continuous_daily_post_cutover_expenses p ON p.spreadsheet_id=a.spreadsheet_id JOIN continuous_daily_cutovers c ON c.spreadsheet_id=a.spreadsheet_id AND c.state='ACTIVE' JOIN expense_events e ON e.expense_id=p.expense_id AND e.version=1 AND e.status='CONFIRMED' JOIN serial_source_provenance_activation sp ON sp.singleton=1 AND sp.spreadsheet_id=a.spreadsheet_id AND sp.namespace=e.serial_source_namespace WHERE a.singleton=1 AND a.spreadsheet_id=? AND e.expense_id=? AND ?=1 AND NOT EXISTS(SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='serial_source_provenance_not_ready') AND (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN ('serial_source_provenance_no_update','serial_source_provenance_no_delete','serial_source_provenance_no_replace','serial_source_provenance_namespace_guard','serial_source_provenance_insert_guard','serial_source_provenance_update_guard','serial_source_provenance_delete_guard','serial_source_job_birth_guard'))=8)`;
const serialJobProvenanceReady=`EXISTS(SELECT 1 FROM serial_job_provenance_activation WHERE singleton=1 AND spreadsheet_id=?) AND NOT EXISTS(SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='serial_job_provenance_not_ready') AND (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN ('serial_job_provenance_insert_guard','serial_job_provenance_update_guard','serial_job_provenance_delete_guard','serial_job_provenance_activation_no_update','serial_job_provenance_activation_no_delete','serial_job_provenance_activation_no_replace','continuous_daily_post_no_delete','continuous_daily_post_no_update','continuous_daily_post_no_replace','continuous_daily_record_post_cutover'))=10`;
// The lease CAS itself fences previously recorded terminal financial jobs.
const terminalSyncJobFence=` AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key=sync_jobs.entity_type||':'||sync_jobs.entity_key||':'||sync_jobs.entity_version AND f.status='OPEN' AND f.error='DEAD_LETTER_MAX_RETRIES')`;

export function sheetSyncOutboxStatement(env:OutboxEnv,job:SheetsSyncJob,now:string):D1PreparedStatement{
 const guarded=env.EXPENSE_OUTBOX_SOURCE_GUARD_ENABLED==='true'&&job.entityType==='EXPENSE';
 if(job.entityType==='EXPENSE'&&env.SERIAL_JOB_PROVENANCE_ENABLED==='true'){
  // INSERT ... SELECT avoids a collision on normal redelivery. The statement
  // runs atomically; the active collision guard still fences REPLACE.
  return env.DB.prepare(`INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,attempt_count,updated_at,next_attempt_at,lease_until,lease_token,serial_provenance_version,serial_lease_generation)
   SELECT ?,?,?,?,?,'PENDING',0,?,?,NULL,NULL,CASE WHEN ${serialExpenseSourceProvenance} THEN 1 ELSE 0 END,0 WHERE CASE WHEN ${serialJobProvenanceReady} THEN (NOT EXISTS(SELECT 1 FROM sync_jobs WHERE entity_type=? AND entity_key=? AND entity_version=?) ${guarded?'AND EXISTS(SELECT 1 FROM expense_events WHERE expense_id=?)':''}) ELSE json_extract('invalid','$') END`)
   .bind(crypto.randomUUID(),job.entityType,job.entityKey,job.entityVersion,job.traceId,now,now,env.GOOGLE_SPREADSHEET_ID||'',job.entityKey,job.entityVersion,env.GOOGLE_SPREADSHEET_ID||'',job.entityType,job.entityKey,job.entityVersion,...(guarded?[job.entityKey]:[]));
 }
 const values=guarded?`SELECT ?,?,?,?,?,'PENDING',0,?,?,NULL,NULL WHERE EXISTS(SELECT 1 FROM expense_events WHERE expense_id=?)`:`VALUES(?,?,?,?,?,'PENDING',0,?,?,NULL,NULL)`;
 return env.DB.prepare(`INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,attempt_count,updated_at,next_attempt_at,lease_until,lease_token) ${values} ON CONFLICT(entity_type,entity_key,entity_version) DO NOTHING`).bind(crypto.randomUUID(),job.entityType,job.entityKey,job.entityVersion,job.traceId,now,now,...(guarded?[job.entityKey]:[]));
}
export async function ensureSheetSyncOutbox(env:Env,job:SheetsSyncJob,nowMs=Date.now()):Promise<void>{
 const scopeDb=env.DB,scopeFlag=env.SERIAL_JOB_PROVENANCE_ENABLED,scopeBook=env.GOOGLE_SPREADSHEET_ID;
 if(job.entityType==='EXPENSE'&&env.SERIAL_JOB_PROVENANCE_ENABLED==='true'){
  const ready=await env.DB.prepare(`SELECT ${serialJobProvenanceReady} AS ok`).bind(env.GOOGLE_SPREADSHEET_ID||'').first<{ok:number}>();
  if(ready?.ok!==1||env.DB!==scopeDb||(env.SERIAL_JOB_PROVENANCE_ENABLED!==scopeFlag||env.GOOGLE_SPREADSHEET_ID!==scopeBook))throw Error('SERIAL_JOB_PROVENANCE_NOT_READY');
 }
 const db=env.DB,result=await sheetSyncOutboxStatement(env,job,new Date(nowMs).toISOString()).run();
 if(env.DB!==db||job.entityType==='EXPENSE'&&(env.SERIAL_JOB_PROVENANCE_ENABLED!==scopeFlag||env.GOOGLE_SPREADSHEET_ID!==scopeBook)||result.success===false||!Number.isSafeInteger(result.meta?.changes)||Number(result.meta.changes)<0||Number(result.meta.changes)>1)throw Error('SHEET_SYNC_OUTBOX_UNCERTAIN');
}
/** First lease for an already reserved, positively tagged serial expense.
 * Callers add their own exact scope guard and assert one change in the same
 * D1 batch. There is no outbox birth, queue send, redrive or stale-lease take. */
export function firstSerialExpenseLeaseStatement(env:Env,job:SheetsSyncJob,jobId:string,nowMs:number){
  if(env.STABLE_PHASE1_ENABLED!=='true'||env.STABLE_REDRIVE_HOLD_ENABLED!=='true'||env.SERIAL_JOB_PROVENANCE_ENABLED!=='true'||
    !env.GOOGLE_SPREADSHEET_ID||job.kind!=='SHEETS_SYNC'||job.entityType!=='EXPENSE'||job.entityVersion!==1||
    !jobId||!job.entityKey||!job.traceId)return null;
  const now=new Date(nowMs).toISOString(),leaseUntil=new Date(nowMs+SHEET_SYNC_LEASE_MS).toISOString(),token=crypto.randomUUID();
  const statement=env.DB.prepare(`UPDATE sync_jobs SET status='PROCESSING',attempt_count=1,last_error=NULL,updated_at=?,
    next_attempt_at=NULL,lease_until=?,lease_token=?,serial_lease_generation=1
    WHERE job_id=? AND entity_type='EXPENSE' AND entity_key=? AND entity_version=1 AND trace_id=?
      AND status='PENDING' AND attempt_count=0 AND serial_lease_generation=0 AND serial_provenance_version=1
      AND lease_token IS NULL AND lease_until IS NULL AND (next_attempt_at IS NULL OR next_attempt_at<=?)
      AND ${serialJobProvenanceReady} AND ${serialExpenseSourceProvenance}${terminalSyncJobFence}`)
    .bind(now,leaseUntil,token,jobId,job.entityKey,job.traceId,now,env.GOOGLE_SPREADSHEET_ID,
      env.GOOGLE_SPREADSHEET_ID,job.entityKey,job.entityVersion);
  return {token,statement};
}
export async function claimSheetSyncJob(env:Env,job:SheetsSyncJob,nowMs=Date.now(),legacyCutoverSchema?:boolean):Promise<string|null>{
  const scopeDb=env.DB,scopeFlag=env.SERIAL_JOB_PROVENANCE_ENABLED,scopeBook=env.GOOGLE_SPREADSHEET_ID;
  const now=new Date(nowMs).toISOString(),leaseUntil=new Date(nowMs+SHEET_SYNC_LEASE_MS).toISOString(),leaseToken=crypto.randomUUID();
  await ensureSheetSyncOutbox(env,job,nowMs);
  if(env.DB!==scopeDb||job.entityType==='EXPENSE'&&(env.SERIAL_JOB_PROVENANCE_ENABLED!==scopeFlag||env.GOOGLE_SPREADSHEET_ID!==scopeBook))throw Error('SERIAL_JOB_PROVENANCE_SCOPE_CHANGED');
  // PERSONAL_USE is mutable (confirm/undo), so claim its per-entity lease in the
  // same D1 statement. Other entity types retain their existing per-version claims.
  const serializePersonalUse=job.entityType==="PERSONAL_USE";
  // A FAILED job or expired lease does not prove that a previous Sheets POST
  // failed before dispatch. In stable mode a queued duplicate must not claim
  // either state before the scheduled recovery has isolated it for review.
  // Keep both time placeholders so the personal-use serialization arguments
  // retain their existing positions in either mode.
  const eligible=env.STABLE_PHASE1_ENABLED==='true'&&env.STABLE_REDRIVE_HOLD_ENABLED==='true'
    ? "(status='PENDING' AND (next_attempt_at IS NULL OR next_attempt_at<=?) AND ? IS NOT NULL)"
    : "(((status='PENDING' OR status='FAILED') AND (next_attempt_at IS NULL OR next_attempt_at<=?)) OR (status='PROCESSING' AND lease_until IS NOT NULL AND lease_until<=?))";
  // This is part of the same CAS that acquires the legacy expense lease.
  // If schema was absent, migration appearing between read and claim blocks
  // the claim; if present, a PREPARED or ACTIVE cutover blocks the claim.
  const legacyFence=job.entityType==='EXPENSE'&&legacyCutoverSchema!==undefined
   ? legacyCutoverSchema?(env.GOOGLE_SPREADSHEET_ID?" AND NOT EXISTS(SELECT 1 FROM continuous_daily_cutovers WHERE spreadsheet_id=?)":" AND NOT EXISTS(SELECT 1 FROM continuous_daily_cutovers)")
    :" AND NOT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='continuous_daily_cutovers')"
   :'';
  const normalNoticeFence=job.entityType==='EXPENSE'&&env.CONTINUOUS_NORMAL_NOTICE_HANDOFF_ENABLED==='true'?(env.GOOGLE_SPREADSHEET_ID?" AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs h JOIN stable_workbook_claims c ON c.spreadsheet_id=h.spreadsheet_id AND c.operation_token=h.operation_token WHERE h.spreadsheet_id=? AND h.expense_id=sync_jobs.entity_key AND h.source_version=sync_jobs.entity_version AND c.state='HELD' AND c.phase='END_NOTICE_PENDING')":" AND 0"):'';
  const generation=job.entityType==='EXPENSE'&&env.SERIAL_JOB_PROVENANCE_ENABLED==='true'?",serial_lease_generation=serial_lease_generation+CASE WHEN serial_provenance_version=1 THEN 1 ELSE 0 END":"";
  const claimSql=`UPDATE sync_jobs SET status='PROCESSING',attempt_count=attempt_count+1,last_error=NULL,updated_at=?,next_attempt_at=NULL,lease_until=?,lease_token=?${generation} WHERE entity_type=? AND entity_key=? AND entity_version=? AND ${eligible}${serializePersonalUse?` AND NOT EXISTS(SELECT 1 FROM sync_jobs active WHERE active.entity_type='PERSONAL_USE' AND active.entity_key=? AND active.entity_version<>? AND active.status='PROCESSING' AND active.lease_until>?)`:""}`+terminalSyncJobFence+legacyFence+normalNoticeFence;
  const claimArgs:unknown[]=[now,leaseUntil,leaseToken,job.entityType,job.entityKey,job.entityVersion,now,now];if(serializePersonalUse)claimArgs.push(job.entityKey,job.entityVersion,now);
  if(job.entityType==='EXPENSE'&&legacyCutoverSchema===true&&env.GOOGLE_SPREADSHEET_ID)claimArgs.push(env.GOOGLE_SPREADSHEET_ID);
  if(job.entityType==='EXPENSE'&&env.CONTINUOUS_NORMAL_NOTICE_HANDOFF_ENABLED==='true'&&env.GOOGLE_SPREADSHEET_ID)claimArgs.push(env.GOOGLE_SPREADSHEET_ID);
  if(env.DB!==scopeDb||job.entityType==='EXPENSE'&&(env.SERIAL_JOB_PROVENANCE_ENABLED!==scopeFlag||env.GOOGLE_SPREADSHEET_ID!==scopeBook))throw Error('SERIAL_JOB_PROVENANCE_SCOPE_CHANGED');
  const claim=await scopeDb.prepare(claimSql).bind(...claimArgs).run();
  if(env.DB!==scopeDb||job.entityType==='EXPENSE'&&(env.SERIAL_JOB_PROVENANCE_ENABLED!==scopeFlag||env.GOOGLE_SPREADSHEET_ID!==scopeBook))throw Error('SERIAL_JOB_PROVENANCE_SCOPE_CHANGED');
  return Number(claim.meta.changes||0)===1?leaseToken:null;
}
export async function syncJob(env:Env,job:SheetsSyncJob,retryAttempt=1):Promise<SheetSyncOutcome>{
  if(await deletedExpenseOutboxAbsent(env,job))return 'IGNORED';
  await assertContinuousNoticeActivation(env,job);
  if(job.entityType==='EXPENSE'&&env.CONTINUOUS_PUBLICATION_ENABLED==='true')throw Error('PUBLICATION_LEGACY_DISABLED');
  const legacyCutoverSchema=job.entityType==='EXPENSE'?await assertLegacyExpensePathAllowed(env):undefined;
  if(env.SHEETS_SYNC_ENABLED!=="true")return"IGNORED";
  const payroll=job.entityType==="DAILY_PAYROLL"||job.entityType==="WEEKLY_PAYROLL";
  const claimNow=new Date().toISOString(),leaseToken=await claimSheetSyncJob(env,job,Date.parse(claimNow),legacyCutoverSchema);
  if(!leaseToken){
    if(job.entityType==='EXPENSE')await assertLegacyExpensePathAllowed(env);
    if(await hasTerminalSheetHold(env,job))return payroll?"DEFERRED":"IGNORED";
    if(payroll){
      const existing=await env.DB.prepare("SELECT status FROM sync_jobs WHERE entity_type=? AND entity_key=? AND entity_version=?")
        .bind(job.entityType,job.entityKey,job.entityVersion).first<{status:string}>();
      if(existing?.status==="COMPLETED")return "IGNORED";
      if(existing?.status==="REVIEW")return "REVIEW";
      if(existing?.status==="PROCESSING")return "BUSY";
      return "DEFERRED";
    }
    return job.entityType==="PERSONAL_USE"?personalUseClaimOutcome(env,job,claimNow):"IGNORED";
  }
  let personalUse:PersonalUseProjectionRow|null=null,personalUseWriteOutcomeUncertain=false,personalUseAmbiguityLeaseUntil:string|null=null;
  try{
    let sheet="",values:unknown[]=[],expense:Record<string,unknown>|null=null,expenseDocument:PurchaseDetailDocument|null=null,expenseItems:DailyExpenseDocumentItem[]=[],expenseRecord:PurchaseDetailRecord|null=null;
    if(job.entityType==="ATTENDANCE_EVENT"){
      const r=await env.DB.prepare(`SELECT a.*,e.staff_name FROM attendance_events a JOIN employees e ON e.employee_id=a.employee_id WHERE event_id=?`).bind(job.entityKey).first<Record<string,unknown>>();if(!r)throw new Error(`Attendance event not found: ${job.entityKey}`);sheet=env.SHEET_ATTENDANCE_RAW;values=[r.event_id,r.created_at,r.work_date,r.employee_id,r.staff_name,r.punch_type,r.official_time,r.line_time,r.line_diff_minutes,r.status,r.confidence,r.image_key,r.note,r.validation_code,r.message_id,r.trace_id,r.version,r.attendance_source,r.photo_datetime,r.gps_lat,r.gps_lng,r.distance_m,Number(r.clock_evidence)===1?"YES":"NO",r.clock_confidence,r.overlay_raw_text,r.image_sha256];
    }else if(job.entityType==="DAILY_PAYROLL"){
      const[employeeId,workDate]=job.entityKey.split("|"),r=await env.DB.prepare(`SELECT d.*,e.staff_name FROM attendance_daily d JOIN employees e ON e.employee_id=d.employee_id WHERE d.employee_id=? AND d.work_date=?`).bind(employeeId,workDate).first<Record<string,unknown>>();if(!r)throw new Error(`Daily payroll not found: ${job.entityKey}`);sheet=env.SHEET_DAILY_PAYROLL;values=[r.work_date,r.employee_id,r.staff_name,r.scheduled_in,r.scheduled_out,r.time_in,r.time_out,Number(r.work_minutes||0)/60,r.late_minutes,r.early_out_minutes,baht(r.daily_wage_satang),baht(r.confirmed_wage_satang),baht(r.pending_wage_satang),r.pay_status,Number(r.review_flag)===1?"YES":"NO",r.version,r.wage_source_id,baht(r.daily_wage_snapshot_satang),baht(r.late_deduction_applied_satang),r.missing_punch_type,baht(r.missing_punch_deduction_satang),baht(r.ot_approved_satang),baht(r.other_adjustment_satang),baht(r.net_pay_satang),r.payroll_policy_code,r.finalized_at];
    }else if(job.entityType==="WEEKLY_PAYROLL"){
      const[employeeId,weekStart]=job.entityKey.split("|"),r=await env.DB.prepare(`SELECT p.*,e.staff_name FROM payroll_weekly p JOIN employees e ON e.employee_id=p.employee_id WHERE p.employee_id=? AND p.week_start=?`).bind(employeeId,weekStart).first<Record<string,unknown>>();if(!r)throw new Error(`Weekly payroll not found: ${job.entityKey}`);sheet=env.SHEET_WEEKLY_PAYROLL;values=[r.pay_date||r.pay_sunday,r.week_start,r.employee_id,r.staff_name,r.work_days,baht(r.confirmed_amount_satang),baht(r.pending_amount_satang),r.status,r.version,baht(r.base_wage_satang),baht(r.late_deduction_total_satang),baht(r.missing_punch_deduction_total_satang),baht(r.ot_total_satang),baht(r.other_adjustment_total_satang),baht(r.net_pay_satang),r.pending_review_count,r.pay_sunday];
    }else if(job.entityType==="WAGE_HISTORY"){
      const r=await env.DB.prepare(`SELECT w.*,e.staff_name FROM employee_wage_history w JOIN employees e ON e.employee_id=w.employee_id WHERE w.wage_id=?`).bind(job.entityKey).first<Record<string,unknown>>();if(!r)throw new Error(`Wage history not found: ${job.entityKey}`);sheet=env.SHEET_WAGE_HISTORY;values=[r.wage_id,r.employee_id,r.staff_name,baht(r.daily_wage_satang),r.effective_from,r.effective_to,r.source,r.note,r.version,r.created_at,r.updated_at];
    }else if(job.entityType==="SHIFT_SCHEDULE"){
      const[employeeId,workDate]=job.entityKey.split("|"),r=await env.DB.prepare(`SELECT s.*,e.staff_name FROM employee_shift_days s JOIN employees e ON e.employee_id=s.employee_id WHERE s.employee_id=? AND s.work_date=?`).bind(employeeId,workDate).first<Record<string,unknown>>();if(!r)throw new Error(`Shift schedule not found: ${job.entityKey}`);sheet=env.SHEET_SHIFT_SCHEDULE;values=[r.work_date,r.employee_id,r.staff_name,r.scheduled_in,r.scheduled_out,baht(r.daily_wage_snapshot_satang),r.wage_source_id,r.status,r.note,r.version,r.updated_at];
    }else if(job.entityType==="OT_REQUEST"){
      const r=await env.DB.prepare(`SELECT o.*,e.staff_name FROM ot_requests o JOIN employees e ON e.employee_id=o.employee_id WHERE o.ot_id=?`).bind(job.entityKey).first<Record<string,unknown>>();if(!r)throw new Error(`OT request not found: ${job.entityKey}`);sheet=env.SHEET_OT_REQUESTS;values=[r.ot_id,r.work_date,r.employee_id,r.staff_name,r.reason,r.planned_start,r.planned_end,baht(r.fixed_amount_satang),r.requested_by,r.owner_preapproved_at,r.employee_confirm_status,r.employee_confirmed_at,r.owner_final_status,baht(r.owner_final_amount_satang),r.owner_final_at,r.actual_ot_minutes,r.status,r.note,r.version,r.updated_at];
    }else if(job.entityType==="EXPENSE"){
      const loaded=await loadExpenseDailyPosting(env,job.entityKey);expense=loaded.expense;expenseDocument=loaded.document;expenseItems=loaded.items;expenseRecord=loaded.record;sheet=env.SHEET_EXPENSE_RAW;values=buildExpenseRawSheetValues(expense,loaded.summaryDocument);
    }else if(job.entityType==="PERSONAL_USE"){
      personalUse=await loadPersonalUseProjection(env,job.entityKey);
      const currentVersion=Number(personalUse.version);
      if(currentVersion>job.entityVersion){if(!await completeOwnedSheetSyncJob(env,job,leaseToken))return"BUSY";return"IGNORED";}
      if(currentVersion<job.entityVersion)throw new Error(`Personal-use sync version ${job.entityVersion} is ahead of D1 version ${currentVersion}`);
      sheet=env.SHEET_PERSONAL_USE_RAW||"V52_PERSONAL_USE_RAW";values=buildPersonalUseRawSheetValues(personalUse);
    }else throw new Error(`Unsupported sheet entity type: ${job.entityType}`);
    const row=await allocateRow(env,sheet,job.entityKey);
    if(personalUse){
      // Row allocation may yield. Re-read both the authoritative version and lease
      // ownership together immediately before crossing the Google Sheets boundary.
      const fenced=await loadFencedPersonalUseProjection(env,job,leaseToken,new Date().toISOString());
      if(Number(fenced.sync_lease_owned||0)!==1)return"BUSY";
      const currentVersion=Number(fenced.version);
      if(currentVersion>job.entityVersion){if(!await completeOwnedSheetSyncJob(env,job,leaseToken))return"BUSY";return"IGNORED";}
      if(currentVersion<job.entityVersion)throw new Error(`Personal-use sync version ${job.entityVersion} is ahead of D1 version ${currentVersion}`);
      values=buildPersonalUseRawSheetValues(fenced);
    }
    const rowRange=`A${row}:${columnName(values.length)}${row}`,range=`'${sheet.replace(/'/g,"''")}'!${rowRange}`,started=Date.now();try{
      await batchWriteValues(env,[{range,values:[values]}],personalUse?async()=>{
        // batchWriteValues invokes this only after OAuth succeeds and immediately
        // before dispatch. If auth outlives the original lease, this CAS fails
        // closed and the stale request is never sent.
        personalUseAmbiguityLeaseUntil=await renewPersonalUseWriteFence(env,job,leaseToken);
        if(!personalUseAmbiguityLeaseUntil)throw new PersonalUseWriteFenceUnavailableError();
        personalUseWriteOutcomeUncertain=true;
      }:payroll?()=>authorizePayrollSheetWrite(env,job,leaseToken,sheet,row,rowRange,values):undefined);
      personalUseWriteOutcomeUncertain=false;
      if(expense){
        if(String(expense.status)==="CONFIRMED"&&expenseRecord){
          await writeConfirmedExpenseToDaily(env,expenseRecord);
          await writeConfirmedExpensePurchaseDetails(env,expenseRecord,expenseDocument,expenseItems);
        }else if(String(expense.status)==="CANCELLED"){
          await clearCancelledExpenseFromDaily(env,String(expense.expense_id));
          await markCancelledExpensePurchaseDetails(env,String(expense.expense_id));
        }
      }
    }catch(error){
      if(error instanceof PayrollSheetWriteBlocked)return await settleBlockedPayrollWrite(env,job,leaseToken,error,retryAttempt);
      if(error instanceof PersonalUseWriteFenceUnavailableError){
        // No Sheets request was dispatched. Release only this exact token when
        // D1 atomically proves the job is superseded; never touch a reclaimed
        // lease owned by another worker.
        if(await completeOwnedUndispatchedSupersededPersonalUseJob(env,job,leaseToken))return"IGNORED";
        return"BUSY";
      }
      throw error;
    }finally{await safeRecordMetric(env,job.traceId,"sheets_sync_ms",Date.now()-started,{sheet,entityType:job.entityType,...(expense?{dailySheet:env.SHEET_EXPENSE_DAILY}:{})});}
    const stableNonfinancial=env.STABLE_PHASE1_ENABLED==='true' && job.entityType!=='EXPENSE' && job.entityType!=='PERSONAL_USE';
    let completed:boolean;try{completed=await completeOwnedSheetSyncJob(env,job,leaseToken,stableNonfinancial)}catch(error){if(stableNonfinancial)throw Error(STABLE_NONFINANCIAL_COMPLETION_UNCERTAIN);throw error}
    if(personalUse&&!completed)return"BUSY";
    if(!completed && stableNonfinancial)throw Error(STABLE_NONFINANCIAL_COMPLETION_UNCERTAIN);
    return"PROCESSED";
  }catch(error){
    // Preserve the source job/lease for reconciliation; the shared workbook
    // wrapper retains REVIEW, so no subsequent provider write is authorized.
    if(error instanceof Error && error.message===STABLE_NONFINANCIAL_COMPLETION_UNCERTAIN)throw error;
    const attemptRow=await env.DB.prepare(`SELECT attempt_count FROM sync_jobs WHERE entity_type=? AND entity_key=? AND entity_version=? AND lease_token=?`).bind(job.entityType,job.entityKey,job.entityVersion,leaseToken).first<{attempt_count:number}>(),attempt=Math.max(retryAttempt,Number(attemptRow?.attempt_count||1)),retryError=error instanceof Error?error:new Error(String(error));
    Object.defineProperty(retryError,"retryAttempt",{value:attempt,configurable:true});
    if(personalUse&&personalUseWriteOutcomeUncertain&&personalUseAmbiguityLeaseUntil&&retryError instanceof SheetsMutationOutcomeUnknownError){
      const retained=await retainAmbiguousPersonalUseWriteFence(env,job,leaseToken,personalUseAmbiguityLeaseUntil,retryError);
      if(!retained)throw new Error(`PERSONAL_USE_SHEETS_AMBIGUITY_FENCE_LOST:v${job.entityVersion}`,{cause:retryError});
      throw retryError;
    }
    const nowMs=Date.now(),delaySeconds=queueRetryDelaySeconds(retryError,attempt,()=>0),nextAttemptAt=new Date(nowMs+(delaySeconds||0)*1000).toISOString();await env.DB.prepare(`UPDATE sync_jobs SET status='FAILED',updated_at=?,next_attempt_at=?,lease_until=NULL,lease_token=NULL,last_error=? WHERE entity_type=? AND entity_key=? AND entity_version=? AND status='PROCESSING' AND lease_token=?`).bind(new Date(nowMs).toISOString(),nextAttemptAt,String(retryError),job.entityType,job.entityKey,job.entityVersion,leaseToken).run();throw retryError;
  }
}
function columnName(index:number):string{let n=index,result="";while(n>0){n--;result=String.fromCharCode(65+n%26)+result;n=Math.floor(n/26);}return result;}
