import type {Env,SheetsSyncJob} from '../types';
import {sha256Hex} from '../shared/ids';
import {continuousAdmissionIntegrity,continuousDailyCutoverIntegrity,continuousReportCutoverIntegrity} from '../sheets/continuous-daily-cutover';
import {stableSourceIntegrity} from '../sheets/stable-source-cutover';
import {prepareStableExpensePreimage} from '../sheets/stable-expense-preimage';

export const preDispatchDailyReason='INSERT_DAILY_PRE_DISPATCH_CHANGED';
export const originalDailyWriterSha='9c79d9077c0d60e7d068836be1a7a0c93cbc6493';
const auditPrefix='issue296:historical-daily:pre-dispatch:';
export const digestPattern=/^[0-9a-f]{64}$/;
const workerPattern=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const checkOne="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid receipt','$') END AS ok";

export interface PreDispatchDailyEvidence {
 book:string; operation_token:string; notice_stamp:string; notice_identity:string; job_id:string; trace_id:string;
 entity_id:string; sheet_id:number; sheet_name:string; source_version:number; marker:string; target_row:number;
 before_rows:number; before_columns:number; before_digest:string; payload_digest:string; source_digest:string;
 projection_state:'IN_FLIGHT'|'VERIFIED'; source_revision:number; identity:string;
}

const selectEvidence=`WITH candidate AS (
 SELECT c.spreadsheet_id book,c.operation_token,c.notice_stamp,c.notice_identity,j.job_id,j.trace_id,
  w.entity_id,w.sheet_id,w.sheet_name,w.source_version,w.marker,w.target_row,w.before_rows,w.before_columns,w.before_digest,w.payload_digest,w.source_digest,
  p.state projection_state,r.revision source_revision,
  json_array(c.spreadsheet_id,c.operation_token,c.notice_stamp,c.notice_identity,c.created_at,c.updated_at,j.job_id,j.trace_id,j.updated_at,w.entity_id,w.sheet_id,w.sheet_name,w.source_version,w.marker,w.target_row,w.before_rows,w.before_columns,w.before_digest,w.payload_digest,w.source_digest,w.created_at) identity
 FROM stable_workbook_claims c
 JOIN continuous_daily_write_evidence w ON w.spreadsheet_id=c.spreadsheet_id AND w.operation_token=c.operation_token
 JOIN stable_projection_writes p ON p.spreadsheet_id=w.spreadsheet_id AND p.operation_token=w.operation_token
  AND p.entity_type='EXPENSE' AND p.entity_id=w.entity_id AND p.projection='DAILY' AND p.source_version=w.source_version
  AND p.source_digest=w.source_digest AND p.sheet_id=w.sheet_id AND p.sheet_name=w.sheet_name
 JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=w.spreadsheet_id AND m.operation_token=w.operation_token
  AND m.entity_id=w.entity_id AND m.sheet_id=w.sheet_id AND m.source_version=w.source_version AND m.marker=w.marker
 JOIN expense_events e ON e.expense_id=w.entity_id AND e.version=w.source_version AND e.status='CONFIRMED'
 JOIN sync_jobs j ON j.entity_type='EXPENSE' AND j.entity_key=e.expense_id AND j.entity_version=e.version
 JOIN continuous_daily_cutovers d ON d.spreadsheet_id=c.spreadsheet_id AND d.state='ACTIVE'
  AND d.continuous_sheet_id=w.sheet_id AND d.continuous_sheet_name=w.sheet_name
 JOIN continuous_daily_post_cutover_expenses o ON o.spreadsheet_id=d.spreadsheet_id AND o.expense_id=w.entity_id
 CROSS JOIN stable_source_revision r
 WHERE c.spreadsheet_id=? AND c.state='REVIEW' AND c.phase='OPERATION' AND c.review_reason='${preDispatchDailyReason}'
  AND c.notice_stamp IS NOT NULL AND c.notice_identity IS NOT NULL
  AND p.state IN ('IN_FLIGHT','VERIFIED') AND w.source_version=1 AND r.singleton=1
  AND j.status='REVIEW' AND j.last_error='STABLE_SYNC_REVIEW' AND j.attempt_count=1
  AND j.lease_token IS NULL AND j.lease_until IS NULL
  AND (SELECT count(*) FROM stable_workbook_claims)=1
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs WHERE state IN ('ARMED','REVIEW'))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs WHERE status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox WHERE status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM monthly_report_intents WHERE state IN ('IN_FLIGHT','RECEIPT_IN_FLIGHT','REVIEW'))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.entity_type='EXPENSE' AND other.entity_key=w.entity_id AND other.entity_version<>w.source_version)
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index i WHERE i.entity_key=w.entity_id OR instr(i.entity_key,w.entity_id||'|')=1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.status='OPEN' AND instr(f.job_key,'EXPENSE:'||e.expense_id||':')=1)
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes k WHERE k.spreadsheet_id=w.spreadsheet_id
   AND (k.entity_id=w.entity_id OR instr(k.entity_id,w.entity_id||'|')=1))
  AND (SELECT count(*) FROM stable_projection_writes q WHERE q.spreadsheet_id=w.spreadsheet_id AND q.entity_type='EXPENSE'
   AND (q.entity_id=w.entity_id OR instr(q.entity_id,w.entity_id||'|')=1))=1
  AND (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN
   ('issue296_historical_daily_audit_no_update','issue296_historical_daily_audit_no_delete','issue296_historical_daily_audit_no_replace',
    'continuous_daily_evidence_source','continuous_daily_evidence_no_update','continuous_daily_evidence_no_delete','continuous_daily_evidence_no_replace',
    'stable_projection_transition','stable_projection_no_delete','stable_projection_no_replace',
    'stable_expense_preimage_verified_source','stable_expense_preimage_no_update','stable_expense_preimage_no_delete','stable_expense_preimage_no_replace',
    'atomic_daily_marker_no_update','atomic_daily_marker_no_delete','atomic_daily_marker_no_replace'))=17
  AND ${stableSourceIntegrity} AND ${continuousDailyCutoverIntegrity} AND ${continuousReportCutoverIntegrity} AND ${continuousAdmissionIntegrity}
)`;
const guardedCandidate='FROM candidate WHERE identity=? AND source_revision=? AND projection_state=?';
const digest=(x:unknown)=>sha256Hex(new TextEncoder().encode(JSON.stringify(x)).buffer);

export function preDispatchDailyFingerprint(e:PreDispatchDailyEvidence):Promise<string>{
 return digest(['MP296_PRE_DISPATCH_DAILY_V1',originalDailyWriterSha,e.identity]);
}

export function pendingDailyJob(e:PreDispatchDailyEvidence):SheetsSyncJob{
 return {kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:e.entity_id,entityVersion:e.source_version,traceId:e.trace_id};
}

export async function readPreDispatchDailyEvidence(env:Env):Promise<PreDispatchDailyEvidence|null>{
 const db=env.DB,book=env.GOOGLE_SPREADSHEET_ID;
 const r=await db.prepare(`${selectEvidence} SELECT * FROM candidate LIMIT 2`).bind(book).all<PreDispatchDailyEvidence>();
 const e=r.results?.[0];
 if(env.DB!==db||env.GOOGLE_SPREADSHEET_ID!==book||r.success!==true||r.results?.length!==1||!e||
    !digestPattern.test(e.before_digest)||!digestPattern.test(e.payload_digest)||!digestPattern.test(e.source_digest)||
    !/^INSERT_[0-9a-f]{32}$/.test(e.marker)||!Number.isSafeInteger(e.source_revision))return null;
 return e;
}

type Phase='DISPATCH'|'NOTICE'|'RELEASE';
function auditKey(pin:string,phase:Phase):string{return auditPrefix+pin+':'+phase.toLowerCase();}
function auditAction(phase:Phase):string{return 'ISSUE296_PRE_DISPATCH_DAILY_'+phase;}

export interface DispatchReceipt {worker:string;style:string;blankTail:boolean;}
export interface NoticeReceipt {worker:string;style:string;stamp:string;}

function receiptMatches(phase:'DISPATCH'|'NOTICE',value:unknown):value is DispatchReceipt|NoticeReceipt{
 if(!value||typeof value!=='object')return false;
 const v=value as Record<string,unknown>;
 return typeof v.worker==='string'&&workerPattern.test(v.worker)&&typeof v.style==='string'&&digestPattern.test(v.style)&&
  (phase==='DISPATCH'?typeof v.blankTail==='boolean':typeof v.stamp==='string'&&v.stamp.length<=80);
}

export async function readPreDispatchReceipt(env:Env,pin:string,phase:'DISPATCH'):Promise<DispatchReceipt|null>;
export async function readPreDispatchReceipt(env:Env,pin:string,phase:'NOTICE'):Promise<NoticeReceipt|null>;
export async function readPreDispatchReceipt(env:Env,pin:string,phase:'DISPATCH'|'NOTICE'):Promise<DispatchReceipt|NoticeReceipt|null>{
 const r=await env.DB.prepare('SELECT after_json FROM admin_audit WHERE id=? AND action=? AND reason=?')
  .bind(auditKey(pin,phase),auditAction(phase),pin).first<{after_json:string}>();
 if(!r)return null;
 const value:unknown=JSON.parse(r.after_json);
 if(!receiptMatches(phase,value))throw Error('PRE_DISPATCH_DAILY_RECEIPT_UNVERIFIED');
 return value;
}

export async function preDispatchDailyReleased(env:Env,pin:string):Promise<boolean>{
 const r=await env.DB.prepare('SELECT 1 AS ok FROM admin_audit WHERE id=? AND action=? AND reason=?')
  .bind(auditKey(pin,'RELEASE'),auditAction('RELEASE'),pin).first<{ok:number}>();
 return r?.ok===1;
}

export async function recordPreDispatchIntent(env:Env,e:PreDispatchDailyEvidence,pin:string,
 phase:'DISPATCH'|'NOTICE',receipt:DispatchReceipt|NoticeReceipt):Promise<boolean>{
 if(!receiptMatches(phase,receipt))return false;
 const id=auditKey(pin,phase);
 const r=await env.DB.prepare(`${selectEvidence}
  INSERT INTO admin_audit(id,action,entity_key,reason,before_json,after_json,created_at)
  SELECT ?,?,entity_id,?,NULL,?,strftime('%Y-%m-%dT%H:%M:%fZ','now') ${guardedCandidate}
  AND (?='DISPATCH' OR EXISTS(SELECT 1 FROM admin_audit WHERE id=? AND action=? AND reason=?))
  ON CONFLICT(id) DO NOTHING RETURNING id`)
 .bind(e.book,id,auditAction(phase),pin,JSON.stringify(receipt),e.identity,e.source_revision,phase==='DISPATCH'?'IN_FLIGHT':'VERIFIED',
  phase,auditKey(pin,'DISPATCH'),auditAction('DISPATCH'),pin).all<{id:string}>();
 return r.success===true&&r.results?.length===1&&r.results[0]?.id===id;
}

export async function markPreDispatchDailyVerified(env:Env,e:PreDispatchDailyEvidence,pin:string,preimageDigest:string):Promise<boolean>{
 const db=env.DB;
 const results=await db.batch([
  db.prepare(`${selectEvidence} UPDATE stable_projection_writes SET state='VERIFIED',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
   WHERE spreadsheet_id=? AND operation_token=? AND entity_type='EXPENSE' AND entity_id=? AND projection='DAILY' AND state='IN_FLIGHT'
    AND EXISTS(SELECT 1 ${guardedCandidate}) AND EXISTS(SELECT 1 FROM admin_audit WHERE id=? AND action=? AND reason=? AND entity_key=?)
   RETURNING entity_id`)
   .bind(e.book,e.book,e.operation_token,e.entity_id,e.identity,e.source_revision,'IN_FLIGHT',
    auditKey(pin,'DISPATCH'),auditAction('DISPATCH'),pin,e.entity_id),
  prepareStableExpensePreimage(db,{book:e.book,entity:e.entity_id,projection:'DAILY',sheetId:e.sheet_id,
   sheetName:e.sheet_name,version:e.source_version,sourceDigest:e.source_digest,width:e.before_columns},preimageDigest),
  db.prepare(checkOne),
 ]);
 return results.length===3&&results.every(r=>r.success===true)&&results[0]?.results?.length===1&&Number(results[1]?.meta.changes)===1;
}

/** The READY receipt and original job transition must commit with the lock release. */
export async function releasePreDispatchDaily(env:Env,e:PreDispatchDailyEvidence,pin:string,notice:NoticeReceipt,preimageDigest:string):Promise<boolean>{
 const db=env.DB;
 const r=await db.batch([
  db.prepare(`${selectEvidence}
   INSERT INTO admin_audit(id,action,entity_key,reason,before_json,after_json,created_at)
   SELECT ?,?,entity_id,?,NULL,?,strftime('%Y-%m-%dT%H:%M:%fZ','now') ${guardedCandidate}
   AND EXISTS(SELECT 1 FROM admin_audit WHERE id=? AND action=? AND reason=? AND after_json=?)
   AND EXISTS(SELECT 1 FROM stable_expense_projection_preimages p WHERE p.spreadsheet_id=candidate.book
    AND p.entity_type='EXPENSE' AND p.entity_id=candidate.entity_id AND p.projection='DAILY' AND p.sheet_id=candidate.sheet_id
    AND p.sheet_name=candidate.sheet_name AND p.source_version=candidate.source_version
    AND p.source_digest=candidate.source_digest AND p.preimage_width=candidate.before_columns AND p.preimage_digest=?)`)
   .bind(e.book,auditKey(pin,'RELEASE'),auditAction('RELEASE'),pin,JSON.stringify({worker:notice.worker,preimageDigest}),
    e.identity,e.source_revision,'VERIFIED',auditKey(pin,'NOTICE'),auditAction('NOTICE'),pin,JSON.stringify(notice),preimageDigest),
  db.prepare(`UPDATE sync_jobs SET status='PENDING',last_error=NULL,next_attempt_at=NULL,
   updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE changes()=1 AND job_id=? AND trace_id=? AND status='REVIEW' RETURNING job_id`)
   .bind(e.job_id,e.trace_id),
  db.prepare(`DELETE FROM stable_workbook_claims WHERE changes()=1 AND spreadsheet_id=? AND operation_token=? AND state='REVIEW'
    AND phase='OPERATION' AND review_reason=? RETURNING operation_token`).bind(e.book,e.operation_token,preDispatchDailyReason),
  db.prepare(checkOne),
 ]);
 return r.length===4&&r.every(x=>x.success===true)&&r[1]?.results?.length===1&&r[2]?.results?.length===1;
}
