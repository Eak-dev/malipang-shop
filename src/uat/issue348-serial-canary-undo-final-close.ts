import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {batchUpdateSpreadsheetWithReply} from '../sheets/client';
import {createGoogleOAuthLease} from '../sheets/google-auth';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeCompareAndSwapAcknowledged,stableNoticeCompareAndSwapRequests,stableNoticeStyleFingerprint,
  stableNoticeTimestamp} from '../sheets/stable-edit-notice';
import type {UatCanaryCutoverContext} from './issue348-serial-canary-daily';
import {canaryUndoFinalScope,verifyCanaryUndoFinalProvider,type UndoFinalTarget,type UatCanaryUndoFinalEnv} from './issue348-serial-canary-undo-final';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv} from './issue348-serial-cutover-config';

type Action='release'|'read-release'|'recover-release';
type State='RELEASED'|'IN_FLIGHT';
const sha=/^[a-f0-9]{64}$/;
const duplicatePattern=/^canary_duplicate_[a-f0-9]{32}$/;
const undoPattern=/^canary_epoch_[a-f0-9]{32}$/;
const requireChange="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END AS ok";
const unavailable={status:409,body:{error:'CANARY_UNDO_FINAL_CLOSE_NOT_READY'}};
const unknown={status:503,body:{error:'CANARY_UNDO_FINAL_CLOSE_UNVERIFIED'}};
const ready='พร้อมแก้ไข',paused='พักแก้ไฟล์';
const integrity=`(SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND
  name IN ('issue348_uat_canary_undo_final_close_grant_insert','issue348_uat_canary_undo_final_close_grant_revoke','issue348_uat_canary_undo_final_close_grant_no_delete',
    'issue348_uat_canary_undo_final_close_insert','issue348_uat_canary_undo_final_close_verify','issue348_uat_canary_undo_final_close_no_delete'))=6`;

export async function controlUatCanaryUndoFinalClose(action:Action,env:UatCanaryUndoFinalEnv,context:UatCanaryCutoverContext,
  projection:string|null,preimage:string|null,finalProof:string|null,duplicateEpoch:string|null,undoEpoch:string|null,cancellationProofDigest:string|null){
  if(projection!=='FINAL'||!preimage||!sha.test(preimage)||!finalProof||!sha.test(finalProof)||!duplicateEpoch||
    !duplicatePattern.test(duplicateEpoch)||!undoEpoch||!undoPattern.test(undoEpoch)||!cancellationProofDigest||!sha.test(cancellationProofDigest))
    return {status:400,body:{error:'CANARY_UNDO_FINAL_CLOSE_INPUT_INVALID'}};
  const {db,book,binding,version,stable,readySql,readyArgs,proof}=context;
  const tabs=env.ISSUE348_UAT_CUTOVER_TABS,ids=parseUatCutoverTabs(tabs);
  if(!ids)return unavailable;
  const sameScope=()=>stable()&&env.ISSUE348_UAT_CUTOVER_TABS===tabs;
  const observed=(state:State)=>({status:200,body:{state,projection,duplicateEpoch,undoEpoch,cancellationProofDigest,
    finalProofDigest:finalProof,proofSha256:proof,workerVersion:version}});
  const cutover=()=>db.prepare(readySql).bind(...readyArgs);
  const guard=(sql:string,args:unknown[])=>db.prepare(`SELECT CASE WHEN EXISTS(${sql}) THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...args);
  const cutoverGuard=()=>guard(readySql,readyArgs);
  const witnessedProof=(retained=false)=>{
    const stage=canaryUndoFinalScope(context,{preimage,finalProof,duplicateEpoch,undoEpoch},ids,retained);
    const sql=`WITH confirmed AS (${stage.scope}) SELECT p.* FROM confirmed p
      JOIN issue348_uat_canary_undo_final_proofs q ON q.operation_token=p.operation_token AND q.source_revision=p.source_revision
        AND q.worker_version=? AND q.proof_sha256=?
      JOIN issue348_uat_canary_undo_final_proof_grants g ON g.operation_token=q.operation_token AND g.worker_version=q.worker_version
        AND g.isolation_sha256=q.isolation_sha256 AND g.binding_sha256=?
      WHERE json_array_length(p.manifest)=3 AND ${integrity}`;
    return {sql,args:[...stage.args,version,cancellationProofDigest,binding]};
  };
  const history=witnessedProof(true);
  const observe=async()=>{
    if(!sameScope())return null;
    const receipt=db.prepare(`WITH verified AS (${history.sql})
      SELECT CASE WHEN r.verified_at IS NULL THEN 'IN_FLIGHT'
        WHEN o.state='VERIFIED' AND p.status='COMPLETED' AND p.lease_token IS NULL AND p.lease_until IS NULL
        AND EXISTS(SELECT 1 FROM stable_recovery_epochs e JOIN continuous_canary_operator c ON c.spreadsheet_id=e.spreadsheet_id
          AND c.expense_id=e.target_key AND c.state='VERIFIED' WHERE e.epoch_id=p.undo_epoch_id AND e.state='COMPLETE')
        AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims w WHERE w.operation_token=r.operation_token)
        THEN 'RELEASED' END AS state
      FROM verified p JOIN issue348_uat_canary_undo_final_closes r ON r.operation_token=p.operation_token
        AND r.worker_version=? AND r.proof_sha256=? AND r.style_sha256=p.style_sha256
      JOIN issue348_uat_canary_undo_final_close_grants g ON g.operation_token=r.operation_token AND g.worker_version=r.worker_version
        AND g.isolation_sha256=r.isolation_sha256 AND g.binding_sha256=? AND g.recovery_ready_stamp IS NULL
      JOIN stable_recovery_operations o ON o.epoch_id=p.undo_epoch_id AND o.operation_token=r.operation_token`)
      .bind(...history.args,version,cancellationProofDigest,binding);
    const [released,saved]=await db.batch<{state:State|null}>([cutover(),receipt]);
    return released?.success===true&&released.results?.length===1&&saved?.success===true&&saved.results?.length===1&&sameScope()
      ?saved.results[0]!.state:null;
  };
  const known=await observe();
  if(known&&(known==='RELEASED'||action!=='recover-release'))return observed(known);
  if(action==='read-release')return unknown;
  if(action==='recover-release'&&known!=='IN_FLIGHT')return unavailable;

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64;
  const valid=()=>sameScope()&&env.ISSUE348_UAT_CANARY_UNDO_FINAL_CLOSE_ENABLED==='true'&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!valid())return unavailable;
  const writerHash=await serialUatDigest([serialUatNamespace,'canary-undo-final-close-writer',writer]);
  const proven=witnessedProof();
  const releaseGrant=action==='recover-release'
    ? `r.operation_token IS NOT NULL AND (g.recovery_ready_stamp=r.ready_stamp OR
        (g.recovery_ready_stamp IS NULL AND r.isolation_sha256=g.isolation_sha256))`
    : 'g.recovery_ready_stamp IS NULL AND (r.operation_token IS NULL OR r.isolation_sha256=g.isolation_sha256)';
  const live=`WITH verified AS (${proven.sql}) SELECT p.*,g.isolation_sha256,g.expires_at,r.ready_stamp AS release_stamp
    FROM verified p JOIN issue348_uat_canary_undo_final_close_grants g ON g.operation_token=p.operation_token
    JOIN stable_workbook_claims c ON c.spreadsheet_id=? AND c.operation_token=p.operation_token AND c.state='HELD'
      AND c.review_reason IS NULL
      AND c.notice_stamp=p.notice_stamp AND c.notice_identity=p.notice_identity
    JOIN stable_recovery_operations o ON o.operation_token=c.operation_token AND o.epoch_id=p.undo_epoch_id AND o.state='ADMITTED'
    LEFT JOIN issue348_uat_canary_undo_final_closes r ON r.operation_token=g.operation_token
    WHERE p.status='PROCESSING' AND p.last_error IS NULL AND p.attempt_count=4 AND p.lease_token=p.pause_lease
      AND p.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND g.worker_version=? AND g.binding_sha256=? AND g.writer_sha256=? AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND (r.operation_token IS NULL OR (r.worker_version=g.worker_version
        AND r.proof_sha256=? AND r.style_sha256=p.style_sha256 AND r.verified_at IS NULL))
      AND (${releaseGrant})
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims w WHERE w.spreadsheet_id IS NOT c.spreadsheet_id OR w.operation_token IS NOT c.operation_token)
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations x WHERE (x.epoch_id=p.undo_epoch_id OR x.state='ADMITTED')
        AND NOT (x.epoch_id=p.undo_epoch_id AND x.state='VERIFIED' AND x.operation_token IN (p.daily_operation,p.raw_operation,p.previous_operation))
        AND (x.epoch_id IS NOT p.undo_epoch_id OR x.operation_token IS NOT p.operation_token OR x.state IS NOT 'ADMITTED'))`;
  const liveArgs=[...proven.args,book,version,binding,writerHash,cancellationProofDigest];
  type Target=UndoFinalTarget&{release_stamp:string|null;isolation_sha256:string;expires_at:string};
  const [released,targets]=await db.batch<Target>([cutover(),db.prepare(live).bind(...liveArgs)]);
  const target=released?.success===true&&released.results?.length===1&&targets?.success===true&&targets.results?.length===1?targets.results[0]:null;
  if(!target||!valid()||!sha.test(target.style_sha256))return unavailable;
  const operation=target.operation_token;
  const selected=`WITH matches AS (${live}) SELECT 1 FROM matches WHERE (SELECT count(*) FROM matches)=1 AND operation_token=? AND undo_job_id=?
    AND source_revision=? AND manifest=? AND cancelled_at=? AND notice_stamp=? AND notice_identity=? AND style_sha256=? AND isolation_sha256=? AND expires_at=? AND release_stamp IS ?`;
  const selectedArgs=[...liveArgs,operation,target.undo_job_id,target.source_revision,target.manifest,target.cancelled_at,target.notice_stamp,target.notice_identity,
    target.style_sha256,target.isolation_sha256,target.expires_at];
  const authorize=async(stamp:string|null)=>{
    if(!valid())return false;
    const rows=await db.batch([cutover(),db.prepare(selected).bind(...selectedArgs,stamp)]);
    return rows.length===2&&rows.every(row=>row.success===true&&row.results?.length===1)&&valid();
  };
  const guards=(stamp:string|null)=>[cutoverGuard(),guard(selected,[...selectedArgs,stamp])];
  const sheets=Object.assign(uatWorkbookCutoverEnv(db,book,writer,key,ids),{
    SHEETS_SYNC_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',
    SERIAL_JOB_PROVENANCE_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true',
  });
  const budget=new ReviewRequestBudget(48,'invocation');
  let expected=target.release_stamp;
  if(!await authorize(expected))return unavailable;
  const oauthLease=await createGoogleOAuthLease(sheets,budget,60000);
  const notice=(text:string,stamp:string,stored:string|null)=>stableNoticeStyleFingerprint(sheets,target.notice_identity,text,stamp,
    budget,true,ids.legacyDailyId,()=>authorize(stored),oauthLease);
  if(action==='release'){
    if(expected)return observed('IN_FLIGHT');
    const stamp=stableNoticeTimestamp();
    if(stamp===target.notice_stamp)return unavailable;
    try{
      const provider=await verifyCanaryUndoFinalProvider(sheets,context,ids,target,()=>authorize(null),budget,oauthLease);
      if(provider!==cancellationProofDigest)return unavailable;
    }catch{return unavailable;}
    try{
      const saved=await db.batch([...guards(null),db.prepare(`INSERT INTO issue348_uat_canary_undo_final_closes
        (operation_token,worker_version,isolation_sha256,proof_sha256,style_sha256,ready_stamp,created_at)
        VALUES(?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`)
        .bind(operation,version,target.isolation_sha256,cancellationProofDigest,target.style_sha256,stamp),db.prepare(requireChange)]);
      if(saved.length!==4||saved.some(row=>row.success!==true)||!valid())return unknown;
    }catch{
      const stored=await observe();
      return stored?observed(stored):unknown;
    }
    expected=stamp;
    try{
      if(!budget.reservePost(4)||!budget.reserveMutation())return observed('IN_FLIGHT');
      const response=await batchUpdateSpreadsheetWithReply(sheets,stableNoticeCompareAndSwapRequests(ids.legacyDailyId,
        [paused,target.notice_stamp],[ready,stamp]),async()=>{
          if(await notice(paused,target.notice_stamp,stamp)!==target.style_sha256||!await authorize(stamp))
            throw Error('CANARY_UNDO_FINAL_CLOSE_CHANGED');
        },budget,oauthLease);
      if(!stableNoticeCompareAndSwapAcknowledged(response))return observed('IN_FLIGHT');
    }catch{return observed('IN_FLIGHT');}
    finally{budget.releaseMutation();budget.releasePost();}
  }
  if(!expected||!await authorize(expected)||await notice(ready,expected,expected)!==target.style_sha256)return observed('IN_FLIGHT');
  if(action==='recover-release'){
    const readyStamp=expected;
    try{
      const provider=await verifyCanaryUndoFinalProvider(sheets,context,ids,target,()=>authorize(readyStamp),budget,oauthLease,readyStamp);
      if(provider!==cancellationProofDigest)return observed('IN_FLIGHT');
    }catch{return observed('IN_FLIGHT');}
  }
  const mark=()=>db.prepare(requireChange);
  const settlement=[...guards(expected),
    db.prepare(`UPDATE stable_recovery_operations SET state='VERIFIED',verified_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE epoch_id=? AND operation_token=? AND state='ADMITTED'`).bind(undoEpoch,operation),mark(),
    db.prepare(`UPDATE sync_jobs SET status='COMPLETED',last_error=NULL,next_attempt_at=NULL,lease_token=NULL,lease_until=NULL,
      updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE job_id=? AND status='PROCESSING' AND lease_token=?`)
      .bind(target.undo_job_id,target.pause_lease),mark(),
    db.prepare(`UPDATE stable_recovery_epochs SET state='COMPLETE',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE epoch_id=? AND state='ARMED' AND spreadsheet_id=? AND target_key=? AND target_version=2
        AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations WHERE epoch_id=? AND state='ADMITTED')`)
      .bind(undoEpoch,book,target.expense_id,undoEpoch),mark(),
    db.prepare(`UPDATE continuous_canary_operator SET state='VERIFIED',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE spreadsheet_id=? AND expense_id=? AND trace_id=? AND state='ARMED_UNDO' AND duplicate_epoch_id=?`)
      .bind(book,target.expense_id,target.trace_id,duplicateEpoch),mark(),
    db.prepare(`UPDATE issue348_uat_canary_undo_final_closes
      SET verified_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),settled_isolation_sha256=?
      WHERE operation_token=? AND verified_at IS NULL`).bind(target.isolation_sha256,operation),mark(),
    db.prepare(`DELETE FROM stable_workbook_claims WHERE spreadsheet_id=? AND operation_token=? AND state='HELD'`)
      .bind(book,operation),mark(),
  ];
  try{
    const result=await db.batch(settlement);
    if(result.length!==settlement.length||result.some(row=>row.success!==true))return unknown;
  }catch{/* A matching retained release is authoritative after a missing D1 reply. */}
  const stored=await observe();
  return stored?observed(stored):unknown;
}
