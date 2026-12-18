import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {batchUpdateSpreadsheetWithReply} from '../sheets/client';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeCompareAndSwapAcknowledged,stableNoticeCompareAndSwapRequests,stableNoticeStyleFingerprint,stableNoticeTimestamp} from '../sheets/stable-edit-notice';
import type {SheetsSyncJob} from '../types';
import {readCanaryFinalJournalProof,verifyCanaryFinalWorkbook} from './issue348-serial-canary-final-provider';
import type {UatCanaryCutoverContext} from './issue348-serial-canary-daily';
import {canaryLedgerReceipt,type UatCanaryLedgerSendEnv} from './issue348-serial-canary-ledger-send';
import {canaryNextQuery} from './issue348-serial-canary-next';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv} from './issue348-serial-cutover-config';

export interface UatCanaryLedgerReleaseEnv extends UatCanaryLedgerSendEnv {
  ISSUE348_UAT_CANARY_PROJECTION_RELEASE_ENABLED?:string;
  ISSUE348_UAT_CANARY_FINAL_CLOSE_ENABLED?:string;
}

type Action='release'|'recover-release'|'read-release';
const sha=/^[a-f0-9]{64}$/;
export const canaryLedgerReleaseIntegrity=`(SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND tbl_name='issue348_uat_canary_projection_releases'
  AND name IN ('issue348_uat_canary_projection_release_insert','issue348_uat_canary_projection_release_verify',
    'issue348_uat_canary_projection_release_no_delete'))=3`;
export const canaryFinalCloseIntegrity=`(SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND tbl_name='issue348_uat_canary_final_closes'
  AND name IN ('issue348_uat_canary_final_close_insert','issue348_uat_canary_final_close_verify',
    'issue348_uat_canary_final_close_no_delete'))=3`;
const requireChange="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END AS ok";
const paused='พักแก้ไฟล์',ready='พร้อมแก้ไข';

export async function controlUatCanaryLedgerRelease(action:Action,env:UatCanaryLedgerReleaseEnv,context:UatCanaryCutoverContext,
  projection:string|null,preimage:string|null,projectionPreimage:string|null,finalReceipt?:ReturnType<typeof canaryLedgerReceipt>){
  const closingFinal=!!finalReceipt;
  const code=closingFinal?'CANARY_FINAL_CLOSE':'CANARY_PROJECTION_RELEASE';
  const unavailable={status:409,body:{error:`${code}_NOT_READY`}};
  const unknown={status:503,body:{error:`${code}_UNVERIFIED`}};
  if((closingFinal?projection!=='FINAL':projection!=='EXPENSE_RAW'&&projection!=='DETAIL')||
    !preimage||!sha.test(preimage)||!projectionPreimage||!sha.test(projectionPreimage))
    return {status:400,body:{error:`${code}_INPUT_INVALID`}};
  const {db,book,binding,proof,version,stable,readySql,readyArgs}=context;
  const observed=(state:'RELEASED'|'IN_FLIGHT')=>({status:200,body:{
    state,preimageDigest:preimage,proofSha256:proof,workerVersion:version,
    ...(closingFinal?{finalProofDigest:projectionPreimage}:{projection,projectionPreimageDigest:projectionPreimage}),
  }});
  const {scopeArgs,operationScope,receiptSql}=finalReceipt??canaryLedgerReceipt(context,projection as 'EXPENSE_RAW'|'DETAIL',preimage);
  const table=closingFinal?'issue348_uat_canary_final_closes':'issue348_uat_canary_projection_releases';
  const proofColumn=closingFinal?'final_proof_sha256':'projection_preimage_sha256';
  const schema=closingFinal?canaryFinalCloseIntegrity:canaryLedgerReleaseIntegrity;
  const terminalJob=closingFinal?`AND EXISTS(SELECT 1 FROM issue348_uat_canary_projection_pauses p
    JOIN stable_recovery_epochs e ON e.epoch_id=p.epoch_id AND e.epoch_id=o.epoch_id AND e.state IN ('COMPLETE','CLOSED')
    JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_type=e.target_type AND j.entity_key=e.target_key AND j.entity_version=e.target_version
      AND j.status='COMPLETED' AND j.lease_token IS NULL AND j.lease_until IS NULL
    WHERE p.operation_token=l.operation_token AND p.projection='FINAL')`:'';
  const cutover=()=>db.prepare(readySql).bind(...readyArgs);
  const guard=(sql:string,args:unknown[])=>db.prepare(`SELECT CASE WHEN EXISTS(${sql}) THEN 1 ELSE json_extract('invalid','$') END AS ok`)
    .bind(...args);
  const observe=async()=>{
    if(!stable())return null;
    const receipt=db.prepare(`WITH evidence AS (${receiptSql})
      SELECT CASE WHEN l.verified_at IS NULL THEN 'IN_FLIGHT' WHEN o.state='VERIFIED'
          AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims w WHERE w.operation_token=l.operation_token) ${terminalJob}
        THEN 'RELEASED' END AS state
      FROM evidence r JOIN ${table} l ON l.operation_token=r.operation_token
        AND l.${proofColumn}=r.preimage_digest
      JOIN stable_recovery_operations o ON o.operation_token=l.operation_token
      WHERE l.${proofColumn}=? AND ${schema}`).bind(...scopeArgs,projectionPreimage);
    const [released,saved]=await db.batch<{state:'IN_FLIGHT'|'RELEASED'|null}>([cutover(),receipt]);
    return released?.success===true&&released.results?.length===1&&saved?.success===true&&saved.results?.length===1&&stable()?
      saved.results[0]?.state??null:null;
  };
  const known=await observe();
  if(known&&(known==='RELEASED'||action!=='recover-release'))return observed(known);
  if(action==='read-release')return unknown;

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64,tabs=env.ISSUE348_UAT_CUTOVER_TABS;
  const ids=parseUatCutoverTabs(tabs);
  const valid=()=>stable()&&(closingFinal?env.ISSUE348_UAT_CANARY_FINAL_CLOSE_ENABLED:env.ISSUE348_UAT_CANARY_PROJECTION_RELEASE_ENABLED)==='true'&&
    env.ISSUE348_UAT_CUTOVER_TABS===tabs&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!valid())return unavailable;
  const writerHash=await serialUatDigest([serialUatNamespace,'canary-projection-writer',writer]);
  const live=`WITH active AS (${operationScope})
    SELECT a.*,l.style_sha256,l.ready_stamp FROM active a
    JOIN issue348_uat_canary_projection_grants g ON g.claim_token=a.claim_token AND g.job_id=a.job_id
      AND g.projection=a.projection AND g.worker_version=a.worker_version AND g.isolation_sha256=a.isolation_sha256
    JOIN stable_workbook_claims w ON w.spreadsheet_id=a.spreadsheet_id AND w.operation_token=a.operation_token AND w.state='HELD'
      AND w.notice_stamp=a.notice_stamp AND w.notice_identity=a.notice_identity
    JOIN stable_recovery_operations o ON o.epoch_id=a.epoch_id AND o.operation_token=w.operation_token AND o.state='ADMITTED'
    LEFT JOIN ${table} l ON l.operation_token=a.operation_token
    WHERE g.writer_sha256=? AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND l.verified_at IS NULL AND (l.operation_token IS NULL OR l.${proofColumn}=?) AND ${schema}`;
  const liveArgs=[...scopeArgs,writerHash,projectionPreimage];
  type Target={operation_token:string;epoch_id:string;job_id:string;lease_token:string;source_digest:string;source_revision:number;
    expires_at:string;notice_stamp:string;notice_identity:string;style_sha256:string|null;ready_stamp:string|null;entity_key:string;trace_id:string};
  const [released,rows]=await db.batch<Target>([cutover(),db.prepare(live).bind(...liveArgs)]);
  const target=released?.success===true&&released.results?.length===1&&rows?.success===true&&rows.results?.length===1?rows.results[0]:null;
  if(!target||!valid())return unavailable;
  const operation=target.operation_token,lease=target.lease_token;
  const prefix=canaryNextQuery(context,ids,preimage,projection==='FINAL'?{lease,operation}:
    {lease,operation,ledger:projection as 'EXPENSE_RAW'|'DETAIL',sourceDigest:target.source_digest});
  const continuity=`SELECT 1 FROM (${prefix.sql}) WHERE job_id=? AND epoch_id=? AND attempt_count=? AND source_revision=? AND source_digest=?`;
  const continuityArgs=[...prefix.args,target.job_id,target.epoch_id,projection==='FINAL'?3:projection==='EXPENSE_RAW'?1:2,target.source_revision,target.source_digest];
  const proofSql=`SELECT 1 FROM (${receiptSql}) WHERE operation_token=? AND preimage_digest=?`;
  const proofArgs=[...scopeArgs,operation,projectionPreimage];
  const chosen=`SELECT 1 FROM (${live}) WHERE operation_token=? AND lease_token=? AND expires_at=? AND notice_stamp=?
    AND notice_identity=? AND style_sha256 IS ? AND ready_stamp IS ?`;
  const chosenArgs=[...liveArgs,operation,lease,target.expires_at,target.notice_stamp,target.notice_identity];
  const allows=async(style:string|null,stamp:string|null)=>{
    if(!valid())return false;
    const checks=await db.batch([cutover(),db.prepare(continuity).bind(...continuityArgs),
      db.prepare(proofSql).bind(...proofArgs),db.prepare(chosen).bind(...chosenArgs,style,stamp)]);
    return checks.length===4&&checks.every(row=>row.success===true&&row.results?.length===1)&&valid();
  };
  const guards=(style:string|null,stamp:string|null)=>[
    guard(readySql,readyArgs),guard(continuity,continuityArgs),guard(proofSql,proofArgs),guard(chosen,[...chosenArgs,style,stamp]),
  ];
  const sheets=Object.assign(uatWorkbookCutoverEnv(db,book,writer,key,ids),closingFinal?{
    SHEETS_SYNC_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',
    SERIAL_JOB_PROVENANCE_ENABLED:'true',EXPENSE_OUTBOX_SOURCE_GUARD_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true',
  }:{});
  const budget=new ReviewRequestBudget(closingFinal?48:32,'invocation');
  const notice=(text:string,stamp:string,permit:()=>Promise<boolean>)=>
    stableNoticeStyleFingerprint(sheets,target.notice_identity,text,stamp,budget,true,ids.legacyDailyId,permit);
  let style=target.style_sha256,stamp=target.ready_stamp;
  if(action==='release'){
    if(style||stamp){const status=await observe();return status?observed(status):unknown;}
    const nextStamp=stableNoticeTimestamp();
    if(nextStamp===target.notice_stamp||!await allows(null,null))return unavailable;
    const priorStyle=await notice(paused,target.notice_stamp,()=>allows(null,null));
    if(!priorStyle)return unavailable;
    if(closingFinal){
      const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:target.entity_key,entityVersion:1,traceId:target.trace_id};
      const final=await readCanaryFinalJournalProof(sheets,job,{operation,lease,binding,
        sourceRevision:target.source_revision,sourceDigest:target.source_digest});
      if(!final||final.digest!==projectionPreimage)return unavailable;
      try{if(!await verifyCanaryFinalWorkbook(sheets,job,final,()=>allows(null,null),budget))return unavailable;}
      catch{return unknown;}
    }
    const intent=db.prepare(`INSERT INTO ${table}
      (operation_token,${proofColumn},style_sha256,ready_stamp,created_at)
      VALUES (?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).bind(operation,projectionPreimage,priorStyle,nextStamp);
    try{
      const saved=await db.batch([...guards(null,null),intent,db.prepare(requireChange)]);
      if(saved.length!==6||saved.some(row=>row.success!==true)||!valid())return unknown;
    }catch{
      const status=await observe();
      return status?observed(status):unknown;
    }
    style=priorStyle;stamp=nextStamp;
    const permit=()=>allows(priorStyle,nextStamp);
    try{
      if(!budget.reservePost(4)||!budget.reserveMutation())return observed('IN_FLIGHT');
      const reply=await batchUpdateSpreadsheetWithReply(sheets,stableNoticeCompareAndSwapRequests(ids.legacyDailyId,
        [paused,target.notice_stamp],[ready,nextStamp]),async()=>{
          if(await notice(paused,target.notice_stamp,permit)!==priorStyle||!await permit())throw Error('CANARY_LEDGER_READY_CHANGED');
        },budget);
      if(!stableNoticeCompareAndSwapAcknowledged(reply))return observed('IN_FLIGHT');
    }catch{return observed('IN_FLIGHT');}
    finally{budget.releaseMutation();budget.releasePost();}
  }
  if(!style||!stamp)return unavailable;
  const savedStyle=style,savedStamp=stamp,permit=()=>allows(savedStyle,savedStamp);
  if(!await permit()||await notice(ready,savedStamp,permit)!==savedStyle)return observed('IN_FLIGHT');

  const mark=()=>db.prepare(requireChange);
  const finishJob=closingFinal?`UPDATE sync_jobs SET status='COMPLETED',lease_token=NULL,lease_until=NULL,next_attempt_at=NULL,last_error=NULL,
    updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE job_id=? AND lease_token=? AND status='PROCESSING'`:
    `UPDATE sync_jobs SET status='PENDING',lease_token=NULL,lease_until=NULL,next_attempt_at=NULL,last_error='STABLE_STAGE_CONTINUE',
    updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE job_id=? AND lease_token=? AND status='PROCESSING'`;
  const finishEpoch=closingFinal?[db.prepare(`UPDATE stable_recovery_epochs SET state='COMPLETE',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE epoch_id=? AND spreadsheet_id=? AND state='ARMED'
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=stable_recovery_epochs.epoch_id AND o.state='ADMITTED')`)
    .bind(target.epoch_id,book),mark()]:[];
  const updates=[...guards(savedStyle,savedStamp),
    db.prepare(`UPDATE stable_recovery_operations SET state='VERIFIED',verified_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE epoch_id=? AND operation_token=? AND state='ADMITTED'`).bind(target.epoch_id,operation),mark(),
    db.prepare(finishJob).bind(target.job_id,lease),mark(),...finishEpoch,
    db.prepare(`UPDATE ${table} SET verified_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE operation_token=? AND verified_at IS NULL`).bind(operation),mark(),
    db.prepare(`DELETE FROM stable_workbook_claims WHERE spreadsheet_id=? AND operation_token=? AND state='HELD'`).bind(book,operation),mark()];
  try{
    const settled=await db.batch(updates);
    if(settled.length!==updates.length||settled.some(row=>row.success!==true))return unknown;
  }catch{
    const status=await observe();
    return status?observed(status):unknown;
  }
  return valid()&&await observe()==='RELEASED'?observed('RELEASED'):unknown;
}
