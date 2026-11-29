import type {Env} from '../types';
import {exactUndoClaimFingerprint,exactUndoClaimJson,exactUndoClaimJsonSql,exactUndoClaimSql,parseExactUndoPreimage,type ExactUndoClaim,type ExactUndoPreimage} from './exact-pre-cutover-undo-claim';

type NoticeValues={workerVersion:string;style:string;stamp:string};
export type UndoNoticeReceipt=NoticeValues&{fingerprint:string;undoJob:string};
type AuditRow={entity_key:string;after_json:string};
const hex=/^[0-9a-f]{64}$/;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const noticeStamp=/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} • [0-9a-f]{32}$/;
const intentAction='ISSUE296_PRE_CUTOVER_UNDO_NOTICE';
const doneAction='ISSUE296_PRE_CUTOVER_UNDO_RELEASE';
const reviewReason='CONTINUOUS_CANCEL_PRE_CUTOVER_REVIEW';
const candidateQuery=`WITH candidate AS MATERIALIZED (${exactUndoClaimSql} LIMIT 2)`;
const candidateGuard=`FROM candidate p WHERE (SELECT count(*) FROM candidate)=1 AND p.source_revision=? AND ${exactUndoClaimJsonSql}=?`;

function receiptId(action:string,fingerprint:string):string{
 return `issue296:pre-cutover-undo:${action}:${fingerprint}`;
}

function noticeValuesValid(input:NoticeValues):boolean{
 return typeof input.workerVersion==='string'&&uuid.test(input.workerVersion)&&typeof input.style==='string'&&hex.test(input.style)&&
  typeof input.stamp==='string'&&noticeStamp.test(input.stamp);
}

async function readReceipt(env:Env,fingerprint:string,action:string):Promise<UndoNoticeReceipt|null>{
 if(!hex.test(fingerprint))return null;
 const row=await env.DB.prepare('SELECT entity_key,after_json FROM admin_audit WHERE id=? AND action=? AND reason=?')
  .bind(receiptId(action,fingerprint),action,fingerprint).first<AuditRow>();
 if(!row)return null;
 try{
  const value=JSON.parse(row.after_json) as UndoNoticeReceipt;
  return value.fingerprint===fingerprint&&value.undoJob===row.entity_key&&noticeValuesValid(value)?value:null;
 }catch{return null;}
}

export const readExactUndoNotice=(env:Env,fingerprint:string)=>readReceipt(env,fingerprint,intentAction);
export const readExactUndoCompletion=(env:Env,fingerprint:string)=>readReceipt(env,fingerprint,doneAction);

/** Confirm both exact receipts and the state left by the committed batch. */
export async function readExactUndoPostimage(env:Env,receipt:UndoNoticeReceipt):Promise<ExactUndoPreimage|null>{
 const db=env.DB,book=env.GOOGLE_SPREADSHEET_ID;
 const {fingerprint,undoJob}=receipt;
 const audit=await db.prepare(`SELECT done.before_json FROM admin_audit done JOIN admin_audit intent
   ON intent.entity_key=done.entity_key AND intent.reason=done.reason AND intent.before_json=done.before_json AND intent.after_json=done.after_json
   WHERE done.id=? AND done.action=? AND intent.id=? AND intent.action=? AND done.entity_key=? AND done.reason=? AND done.after_json=?`)
  .bind(receiptId(doneAction,fingerprint),doneAction,receiptId(intentAction,fingerprint),intentAction,undoJob,fingerprint,JSON.stringify(receipt))
  .first<{before_json:string}>();
 const prior=audit&&parseExactUndoPreimage(audit.before_json);
 if(!prior||prior.spreadsheet_id!==book||prior.undo_job!==undoJob||await exactUndoClaimFingerprint(prior)!==fingerprint)return null;
 const state=await db.prepare(`SELECT 1 AS ok FROM expense_events e
   JOIN sync_jobs v1 ON v1.entity_type='EXPENSE' AND v1.entity_key=e.expense_id AND v1.entity_version=1
   JOIN sync_jobs v2 ON v2.entity_type='EXPENSE' AND v2.entity_key=e.expense_id AND v2.entity_version=2
   WHERE e.expense_id=? AND e.status='CANCELLED' AND e.version=2 AND e.transaction_date=? AND e.payment_key=? AND e.created_at=? AND e.updated_at=?
   AND v1.job_id=? AND v1.trace_id=? AND v1.status='REVIEW' AND v1.attempt_count=0 AND v1.last_error=?
   AND v2.job_id=? AND v2.trace_id=? AND v2.updated_at=? AND v2.status='REVIEW' AND v2.attempt_count=1 AND v2.last_error='STABLE_SYNC_REVIEW'
   AND v1.lease_token IS NULL AND v1.lease_until IS NULL AND v1.next_attempt_at IS NULL
   AND v2.lease_token IS NULL AND v2.lease_until IS NULL AND v2.next_attempt_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims)
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs WHERE state IN ('ARMED','REVIEW'))
   AND NOT EXISTS(SELECT 1 FROM sync_jobs WHERE status='PROCESSING')
   AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox WHERE status='PROCESSING')`)
  .bind(prior.expense_id,prior.source_date,prior.source_payment,prior.source_created_at,prior.source_updated_at,prior.confirm_job,prior.confirm_trace,
   reviewReason,prior.undo_job,prior.undo_trace,prior.undo_updated_at).first<{ok:number}>();
 return env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&state?.ok===1?prior:null;
}

/** The caller has verified the provider preimage at the point of dispatch.
 * Only an acknowledged insertion can authorize its single notice request. */
export async function beginExactUndoNotice(env:Env,claim:ExactUndoClaim,fingerprint:string,input:NoticeValues):Promise<UndoNoticeReceipt|null>{
 const db=env.DB,book=env.GOOGLE_SPREADSHEET_ID,stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.STABLE_RECOVERY_GATE_ENABLED==='true';
 if(!stable()||book!==claim.spreadsheet_id||!hex.test(fingerprint)||!noticeValuesValid(input)||input.stamp===claim.notice_stamp||
    await exactUndoClaimFingerprint(claim)!==fingerprint||!stable())return null;
 const receipt:UndoNoticeReceipt={fingerprint,undoJob:claim.undo_job,workerVersion:input.workerVersion,style:input.style,stamp:input.stamp};
 const id=receiptId(intentAction,fingerprint),preimage=exactUndoClaimJson(claim);
 const result=await db.prepare(`${candidateQuery}
  INSERT INTO admin_audit(id,action,entity_key,reason,before_json,after_json,created_at)
  SELECT ?,?,p.undo_job,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now') ${candidateGuard}
  AND NOT EXISTS(SELECT 1 FROM admin_audit a WHERE a.action=? AND json_extract(a.before_json,'$[2]')=p.claim_token)
  ON CONFLICT(id) DO NOTHING RETURNING id`)
  .bind(book,id,intentAction,fingerprint,preimage,JSON.stringify(receipt),claim.source_revision,preimage,intentAction).all<{id:string}>();
 return stable()&&result.success===true&&result.results?.length===1&&result.results[0]?.id===id?receipt:null;
}

/** Run only after reading the exact stamped ready notice from Sheets.
 * The audit, targeted job hold and release succeed or roll back together. */
export async function finalizeExactUndoClaim(env:Env,claim:ExactUndoClaim,notice:UndoNoticeReceipt):Promise<boolean>{
 const db=env.DB,book=env.GOOGLE_SPREADSHEET_ID,stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.STABLE_RECOVERY_GATE_ENABLED==='true';
 const {fingerprint}=notice;
 if(!stable()||book!==claim.spreadsheet_id||notice.undoJob!==claim.undo_job||!noticeValuesValid(notice)||
    await exactUndoClaimFingerprint(claim)!==fingerprint||!stable())return false;

 const preimage=exactUndoClaimJson(claim),payload=JSON.stringify(notice);
 const doneId=receiptId(doneAction,fingerprint),intentId=receiptId(intentAction,fingerprint);
 const result=await db.batch([
  db.prepare(`${candidateQuery}
   INSERT INTO admin_audit(id,action,entity_key,reason,before_json,after_json,created_at)
   SELECT ?,?,p.undo_job,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now') ${candidateGuard}
   AND EXISTS(SELECT 1 FROM admin_audit a WHERE a.id=? AND a.action=? AND a.entity_key=p.undo_job AND a.reason=? AND a.before_json=? AND a.after_json=?)`)
   .bind(book,doneId,doneAction,fingerprint,preimage,payload,claim.source_revision,preimage,intentId,intentAction,fingerprint,preimage,payload),
  db.prepare(`UPDATE sync_jobs SET status='REVIEW',last_error=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),next_attempt_at=NULL
   WHERE changes()=1 AND job_id=? AND entity_type='EXPENSE' AND entity_key=? AND entity_version=1
   AND status='PENDING' AND attempt_count=0 AND lease_token IS NULL AND lease_until IS NULL
   RETURNING job_id`).bind(reviewReason,claim.confirm_job,claim.expense_id),
  db.prepare(`DELETE FROM stable_workbook_claims
   WHERE changes()=1 AND spreadsheet_id=? AND operation_token=? AND state='REVIEW' AND phase='OPERATION'
   AND review_reason='UNCLASSIFIED_ERROR' AND notice_stamp=? AND notice_identity=? RETURNING operation_token`)
   .bind(book,claim.claim_token,claim.notice_stamp,claim.notice_identity),
  db.prepare("SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid-json','$') END AS ok"),
 ]);
 const job=result[1]?.results?.[0] as {job_id?:unknown}|undefined;
 const released=result[2]?.results?.[0] as {operation_token?:unknown}|undefined;
 return stable()&&result.length===4&&result.every(item=>item.success===true)&&job?.job_id===claim.confirm_job&&released?.operation_token===claim.claim_token;
}
