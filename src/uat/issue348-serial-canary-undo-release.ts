import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {batchUpdateSpreadsheetWithReply} from '../sheets/client';
import {createGoogleOAuthLease} from '../sheets/google-auth';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeCompareAndSwapAcknowledged,stableNoticeCompareAndSwapRequests,stableNoticeStyleFingerprint,
  stableNoticeTimestamp} from '../sheets/stable-edit-notice';
import type {UatCanaryCutoverContext} from './issue348-serial-canary-daily';
import {cancellationProofSchema,undoDailyProofEvidence,type UatCanaryUndoProofEnv} from './issue348-serial-canary-undo-proof';
import {isUndoProjection,undoAttempt} from './issue348-serial-canary-undo-pause';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv} from './issue348-serial-cutover-config';

export interface UatCanaryUndoReleaseEnv extends UatCanaryUndoProofEnv {
  ISSUE348_UAT_CANARY_UNDO_RELEASE_ENABLED?:string;
}
type Action='release'|'read-release'|'recover-release';
type State='RELEASED'|'IN_FLIGHT';
const sha=/^[a-f0-9]{64}$/;
const duplicatePattern=/^canary_duplicate_[a-f0-9]{32}$/;
const undoPattern=/^canary_epoch_[a-f0-9]{32}$/;
const requireChange="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END AS ok";
const unavailable={status:409,body:{error:'CANARY_UNDO_RELEASE_NOT_READY'}};
const unknown={status:503,body:{error:'CANARY_UNDO_RELEASE_UNVERIFIED'}};
const ready='พร้อมแก้ไข',paused='พักแก้ไฟล์';
function releaseSchema(raw:boolean){
  const grant=raw?'issue348_uat_canary_undo_ledger_release_grant':'issue348_uat_canary_undo_release_grant';
  const release=raw?'issue348_uat_canary_undo_ledger_release':'issue348_uat_canary_undo_daily_release';
  const intact=`(SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND
    name IN ('${grant}_insert','${grant}_revoke','${grant}_no_delete','${release}_insert','${release}_verify','${release}_no_delete'))=6`;
  return {releases:`${release}s`,releaseGrants:`${grant}s`,intact};
}

export async function controlUatCanaryUndoRelease(action:Action,env:UatCanaryUndoReleaseEnv,context:UatCanaryCutoverContext,
  projection:string|null,preimage:string|null,finalProof:string|null,duplicateEpoch:string|null,undoEpoch:string|null,cancellationProofDigest:string|null){
  if(!isUndoProjection(projection)||!preimage||!sha.test(preimage)||!finalProof||!sha.test(finalProof)||!duplicateEpoch||
    !duplicatePattern.test(duplicateEpoch)||!undoEpoch||!undoPattern.test(undoEpoch)||!cancellationProofDigest||!sha.test(cancellationProofDigest))
    return {status:400,body:{error:'CANARY_UNDO_RELEASE_INPUT_INVALID'}};
  const {db,book,binding,version,stable,readySql,readyArgs,proof}=context;
  const raw=projection!=='DAILY';
  const {proofs,proofGrants}=cancellationProofSchema(raw),{releases,releaseGrants,intact}=releaseSchema(raw);
  const attempt=undoAttempt(projection);
  const reviewReason=raw?'UAT_UNDO_LEDGER_PROOF_PENDING':'UAT_UNDO_DAILY_PROOF_PENDING';
  const tabs=env.ISSUE348_UAT_CUTOVER_TABS,ids=parseUatCutoverTabs(tabs);
  if(!ids)return unavailable;
  const sameScope=()=>stable()&&env.ISSUE348_UAT_CUTOVER_TABS===tabs;
  const observed=(state:State)=>({status:200,body:{state,projection,duplicateEpoch,undoEpoch,cancellationProofDigest,
    finalProofDigest:finalProof,proofSha256:proof,workerVersion:version}});
  const cutover=()=>db.prepare(readySql).bind(...readyArgs);
  const guard=(sql:string,args:unknown[])=>db.prepare(`SELECT CASE WHEN EXISTS(${sql}) THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...args);
  const cutoverGuard=()=>guard(readySql,readyArgs);
  const witnessedProof=(retained=false)=>{
    const {evidence,evidenceArgs}=undoDailyProofEvidence(context,{preimage,finalProof,duplicateEpoch,undoEpoch},ids,retained,projection);
    const sql=`WITH confirmed AS (${evidence}) SELECT p.* FROM confirmed p
      JOIN ${proofs} q ON q.operation_token=p.operation_token AND q.source_revision=p.source_revision
        AND q.worker_version=? AND q.proof_sha256=?
      JOIN ${proofGrants} g ON g.operation_token=q.operation_token AND g.worker_version=q.worker_version
        AND g.isolation_sha256=q.isolation_sha256 AND g.binding_sha256=?
      WHERE p.journal_state='VERIFIED' AND ${intact}`;
    return {sql,args:[...evidenceArgs,version,cancellationProofDigest,binding]};
  };
  const history=witnessedProof(true);
  const observe=async()=>{
    if(!sameScope())return null;
    const receipt=db.prepare(`WITH verified AS (${history.sql})
      SELECT CASE WHEN r.verified_at IS NULL THEN 'IN_FLIGHT'
        WHEN o.state='VERIFIED' AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims w WHERE w.operation_token=r.operation_token)
        THEN 'RELEASED' END AS state
      FROM verified p JOIN ${releases} r ON r.operation_token=p.operation_token
        AND r.worker_version=? AND r.proof_sha256=? AND r.style_sha256=p.style_sha256
      JOIN ${releaseGrants} g ON g.operation_token=r.operation_token AND g.worker_version=r.worker_version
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
  const valid=()=>sameScope()&&env.ISSUE348_UAT_CANARY_UNDO_RELEASE_ENABLED==='true'&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!valid())return unavailable;
  const writerHash=await serialUatDigest([serialUatNamespace,'canary-undo-release-writer',writer]);
  const proven=witnessedProof();
  const releaseGrant=action==='recover-release'
    ? `r.operation_token IS NOT NULL AND (g.recovery_ready_stamp=r.ready_stamp OR
        (g.recovery_ready_stamp IS NULL AND r.isolation_sha256=g.isolation_sha256))`
    : 'g.recovery_ready_stamp IS NULL AND (r.operation_token IS NULL OR r.isolation_sha256=g.isolation_sha256)';
  const live=`WITH verified AS (${proven.sql}) SELECT p.*,g.isolation_sha256,g.expires_at,r.ready_stamp AS release_stamp
    FROM verified p JOIN ${releaseGrants} g ON g.operation_token=p.operation_token
    JOIN stable_workbook_claims c ON c.spreadsheet_id=? AND c.operation_token=p.operation_token AND c.state='REVIEW'
      AND c.phase='OPERATION' AND c.review_reason IN ('ATOMIC_CANCEL_OUTCOME_UNKNOWN','${reviewReason}')
      AND c.notice_stamp=p.notice_stamp AND c.notice_identity=p.notice_identity
    JOIN stable_recovery_operations o ON o.operation_token=c.operation_token AND o.epoch_id=p.undo_epoch_id AND o.state='ADMITTED'
    LEFT JOIN ${releases} r ON r.operation_token=g.operation_token
    WHERE p.status='REVIEW' AND p.last_error='STABLE_SYNC_REVIEW' AND p.attempt_count=${attempt} AND p.lease_token IS NULL AND p.lease_until IS NULL
      AND g.worker_version=? AND g.binding_sha256=? AND g.writer_sha256=? AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND (r.operation_token IS NULL OR (r.worker_version=g.worker_version
        AND r.proof_sha256=? AND r.style_sha256=p.style_sha256 AND r.verified_at IS NULL))
      AND (${releaseGrant})
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims w WHERE w.spreadsheet_id IS NOT c.spreadsheet_id OR w.operation_token IS NOT c.operation_token)
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations x WHERE (x.epoch_id=p.undo_epoch_id OR x.state='ADMITTED')
        AND NOT (x.epoch_id IS p.undo_epoch_id AND x.state='VERIFIED'
          AND (x.operation_token IS p.previous_operation OR x.operation_token IS p.daily_operation))
        AND (x.epoch_id IS NOT p.undo_epoch_id OR x.operation_token IS NOT p.operation_token OR x.state IS NOT 'ADMITTED'))`;
  const liveArgs=[...proven.args,book,version,binding,writerHash,cancellationProofDigest];
  type Target={operation_token:string;undo_job_id:string;source_revision:number;notice_stamp:string;notice_identity:string;
    style_sha256:string;release_stamp:string|null;isolation_sha256:string;expires_at:string};
  const [released,targets]=await db.batch<Target>([cutover(),db.prepare(live).bind(...liveArgs)]);
  const target=released?.success===true&&released.results?.length===1&&targets?.success===true&&targets.results?.length===1?targets.results[0]:null;
  if(!target||!valid()||!sha.test(target.style_sha256))return unavailable;
  const operation=target.operation_token;
  const selected=`WITH matches AS (${live}) SELECT 1 FROM matches WHERE (SELECT count(*) FROM matches)=1 AND operation_token=? AND undo_job_id=?
    AND source_revision=? AND notice_stamp=? AND notice_identity=? AND style_sha256=? AND isolation_sha256=? AND expires_at=? AND release_stamp IS ?`;
  const selectedArgs=[...liveArgs,operation,target.undo_job_id,target.source_revision,target.notice_stamp,target.notice_identity,
    target.style_sha256,target.isolation_sha256,target.expires_at];
  const authorize=async(stamp:string|null)=>{
    if(!valid())return false;
    const rows=await db.batch([cutover(),db.prepare(selected).bind(...selectedArgs,stamp)]);
    return rows.length===2&&rows.every(row=>row.success===true&&row.results?.length===1)&&valid();
  };
  const guards=(stamp:string|null)=>[cutoverGuard(),guard(selected,[...selectedArgs,stamp])];
  const sheets=uatWorkbookCutoverEnv(db,book,writer,key,ids);
  const budget=new ReviewRequestBudget(32,'invocation');
  let expected=target.release_stamp;
  if(!await authorize(expected))return unavailable;
  const oauthLease=await createGoogleOAuthLease(sheets,budget,60000);
  const notice=(text:string,stamp:string,stored:string|null)=>stableNoticeStyleFingerprint(sheets,target.notice_identity,text,stamp,
    budget,true,ids.legacyDailyId,()=>authorize(stored),oauthLease);
  if(action==='release'){
    if(expected)return observed('IN_FLIGHT');
    const stamp=stableNoticeTimestamp();
    if(stamp===target.notice_stamp||await notice(paused,target.notice_stamp,null)!==target.style_sha256)return unavailable;
    try{
      const saved=await db.batch([...guards(null),db.prepare(`INSERT INTO ${releases}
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
            throw Error('CANARY_UNDO_RELEASE_CHANGED');
        },budget,oauthLease);
      if(!stableNoticeCompareAndSwapAcknowledged(response))return observed('IN_FLIGHT');
    }catch{return observed('IN_FLIGHT');}
    finally{budget.releaseMutation();budget.releasePost();}
  }
  if(!expected||!await authorize(expected)||await notice(ready,expected,expected)!==target.style_sha256)return observed('IN_FLIGHT');
  const mark=()=>db.prepare(requireChange);
  const settlement=[...guards(expected),
    db.prepare(`UPDATE stable_recovery_operations SET state='VERIFIED',verified_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE epoch_id=? AND operation_token=? AND state='ADMITTED'`).bind(undoEpoch,operation),mark(),
    db.prepare(`UPDATE sync_jobs SET status='PENDING',last_error='STABLE_CANCELLATION_STAGE_CONTINUE',next_attempt_at=NULL,
      updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE job_id=? AND status='REVIEW' AND last_error='STABLE_SYNC_REVIEW'
      AND lease_token IS NULL AND lease_until IS NULL`).bind(target.undo_job_id),mark(),
    db.prepare(`UPDATE ${releases}
      SET verified_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),settled_isolation_sha256=?
      WHERE operation_token=? AND verified_at IS NULL`).bind(target.isolation_sha256,operation),mark(),
    db.prepare(`DELETE FROM stable_workbook_claims WHERE spreadsheet_id=? AND operation_token=? AND state='REVIEW'`)
      .bind(book,operation),mark(),
  ];
  try{
    const result=await db.batch(settlement);
    if(result.length!==settlement.length||result.some(row=>row.success!==true))return unknown;
  }catch{/* A matching retained release is authoritative after a missing D1 reply. */}
  const stored=await observe();
  return stored?observed(stored):unknown;
}
