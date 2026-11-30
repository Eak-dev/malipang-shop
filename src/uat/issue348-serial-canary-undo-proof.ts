import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {verifyReviewedDailyCancellation} from '../sheets/continuous-daily-cancel-positive-recovery';
import {createGoogleOAuthLease} from '../sheets/google-auth';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeStyleFingerprint} from '../sheets/stable-edit-notice';
import type {SheetsSyncJob} from '../types';
import type {UatCanaryCutoverContext} from './issue348-serial-canary-daily';
import {undoDailyPauseScope,type UatCanaryUndoSendEnv} from './issue348-serial-canary-undo-send';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv} from './issue348-serial-cutover-config';

export interface UatCanaryUndoProofEnv extends UatCanaryUndoSendEnv {
  ISSUE348_UAT_CANARY_UNDO_PROOF_ENABLED?:string;
}
const sha=/^[a-f0-9]{64}$/;
const duplicatePattern=/^canary_duplicate_[a-f0-9]{32}$/;
const undoPattern=/^canary_epoch_[a-f0-9]{32}$/;
const requireChange="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END AS ok";
const unavailable={status:409,body:{error:'CANARY_UNDO_PROOF_NOT_READY'}};
const unknown={status:503,body:{error:'CANARY_UNDO_PROOF_UNVERIFIED'}};
const integrity=`(SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND
  name IN ('issue348_uat_canary_undo_proof_grant_insert','issue348_uat_canary_undo_proof_grant_revoke','issue348_uat_canary_undo_proof_grant_no_delete',
    'issue348_uat_canary_undo_daily_proof_insert','issue348_uat_canary_undo_daily_proof_no_update','issue348_uat_canary_undo_daily_proof_no_delete'))=6`;

export function undoDailyProofEvidence(context:UatCanaryCutoverContext,
  identity:{preimage:string;finalProof:string;duplicateEpoch:string;undoEpoch:string},
  ids:NonNullable<ReturnType<typeof parseUatCutoverTabs>>,retained=false){
  const {book,binding,version}=context;
  const {preimage,finalProof,duplicateEpoch,undoEpoch}=identity;
  const stage=undoDailyPauseScope(context,{preimage,finalProof,duplicateEpoch,undoEpoch},ids,retained);
  const evidence=`WITH paused AS (${stage.pause}) SELECT p.*,s.accepted_at,w.state AS journal_state,c.source_fingerprint,
    c.original_digest,c.masked_before_digest,c.tombstone FROM paused p
    JOIN issue348_uat_canary_undo_daily_sends s ON s.operation_token=p.operation_token AND s.worker_version=?
    JOIN issue348_uat_canary_undo_send_grants a ON a.operation_token=s.operation_token AND a.worker_version=s.worker_version
      AND a.isolation_sha256=s.isolation_sha256 AND a.binding_sha256=?
    JOIN stable_expense_cancellation_writes w ON w.spreadsheet_id=? AND w.operation_token=p.operation_token
      AND w.entity_type='EXPENSE' AND w.entity_id=p.expense_id AND w.projection='DAILY'
      AND w.cancellation_version=2 AND w.previous_version=1 AND w.state IN ('IN_FLIGHT','VERIFIED')
    JOIN continuous_daily_cancel_evidence c ON c.spreadsheet_id=w.spreadsheet_id AND c.operation_token=w.operation_token
      AND c.entity_id=w.entity_id AND c.cancellation_version=w.cancellation_version AND c.previous_version=w.previous_version
      AND c.source_revision=p.source_revision AND c.original_digest=w.preimage_digest AND c.sheet_id=?
    WHERE ${integrity}`;
  return {evidence,evidenceArgs:[...stage.bound,version,binding,book,ids.dailyId]};
}

export async function controlUatCanaryUndoProof(readOnly:boolean,env:UatCanaryUndoProofEnv,context:UatCanaryCutoverContext,
  projection:string|null,preimage:string|null,finalProof:string|null,duplicateEpoch:string|null,undoEpoch:string|null){
  if(projection!=='DAILY'||!preimage||!sha.test(preimage)||!finalProof||!sha.test(finalProof)||!duplicateEpoch||
    !duplicatePattern.test(duplicateEpoch)||!undoEpoch||!undoPattern.test(undoEpoch))
    return {status:400,body:{error:'CANARY_UNDO_PROOF_INPUT_INVALID'}};
  const {db,book,binding,version,stable,readySql,readyArgs,proof}=context;
  const tabs=env.ISSUE348_UAT_CUTOVER_TABS,ids=parseUatCutoverTabs(tabs);
  if(!ids)return unavailable;
  const sameScope=()=>stable()&&env.ISSUE348_UAT_CUTOVER_TABS===tabs;
  const observed=(cancellationProofDigest:string)=>({status:200,body:{state:'VERIFIED',projection,duplicateEpoch,undoEpoch,
    cancellationProofDigest,finalProofDigest:finalProof,proofSha256:proof,workerVersion:version}});
  const cutover=()=>db.prepare(readySql).bind(...readyArgs);
  const guard=(sql:string,args:unknown[])=>db.prepare(`SELECT CASE WHEN EXISTS(${sql}) THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...args);
  const cutoverGuard=()=>guard(readySql,readyArgs);
  const {evidence,evidenceArgs}=undoDailyProofEvidence(context,{preimage,finalProof,duplicateEpoch,undoEpoch},ids);
  const read=async()=>{
    if(!sameScope())return null;
    const receipt=db.prepare(`WITH active AS (${evidence}) SELECT q.proof_sha256 FROM active a
      JOIN issue348_uat_canary_undo_daily_proofs q ON q.operation_token=a.operation_token
        AND q.source_revision=a.source_revision AND q.worker_version=?
      JOIN issue348_uat_canary_undo_proof_grants g ON g.operation_token=q.operation_token AND g.worker_version=q.worker_version
        AND g.isolation_sha256=q.isolation_sha256 AND g.binding_sha256=? WHERE a.journal_state='VERIFIED'`)
      .bind(...evidenceArgs,version,binding);
    const [released,stored]=await db.batch<{proof_sha256:string}>([cutover(),receipt]);
    const row=stored?.results?.[0];
    return released?.success===true&&released.results?.length===1&&stored?.success===true&&stored.results?.length===1&&
      row&&sha.test(row.proof_sha256)&&sameScope()?row.proof_sha256:null;
  };
  const previous=await read();
  if(previous)return observed(previous);
  if(readOnly)return unknown;

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64;
  const valid=()=>sameScope()&&env.ISSUE348_UAT_CANARY_UNDO_PROOF_ENABLED==='true'&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!valid())return unavailable;
  const writerHash=await serialUatDigest([serialUatNamespace,'canary-undo-proof-writer',writer]);
  const live=`WITH active AS (${evidence}) SELECT p.*,g.isolation_sha256,g.expires_at,c.state AS claim_state
    FROM active p JOIN issue348_uat_canary_undo_proof_grants g ON g.operation_token=p.operation_token
    JOIN stable_workbook_claims c ON c.operation_token=p.operation_token AND c.spreadsheet_id=?
      AND c.notice_stamp=p.notice_stamp AND c.notice_identity=p.notice_identity
    JOIN stable_recovery_operations o ON o.operation_token=c.operation_token AND o.epoch_id=p.undo_epoch_id AND o.state='ADMITTED'
    WHERE p.journal_state='IN_FLIGHT' AND p.attempt_count=1 AND g.worker_version=? AND g.binding_sha256=? AND g.writer_sha256=?
      AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND ((c.state='REVIEW' AND c.phase='OPERATION' AND c.review_reason IN ('ATOMIC_CANCEL_OUTCOME_UNKNOWN','UAT_UNDO_DAILY_PROOF_PENDING')
          AND p.status='REVIEW' AND p.last_error='STABLE_SYNC_REVIEW' AND p.lease_token IS NULL AND p.lease_until IS NULL)
        OR (c.state='HELD' AND c.review_reason IS NULL AND p.status='PROCESSING' AND p.last_error IS NULL AND p.lease_token=p.pause_lease
          AND (p.accepted_at IS NOT NULL OR p.lease_until<=strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims w WHERE w.spreadsheet_id IS NOT c.spreadsheet_id
        OR w.operation_token IS NOT c.operation_token)
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations x WHERE (x.epoch_id=p.undo_epoch_id OR x.state='ADMITTED')
        AND (x.epoch_id IS NOT p.undo_epoch_id OR x.operation_token IS NOT p.operation_token OR x.state IS NOT 'ADMITTED'))`;
  const liveArgs=[...evidenceArgs,book,version,binding,writerHash];
  type Target={operation_token:string;pause_lease:string;notice_stamp:string;notice_identity:string;style_sha256:string;
    expense_id:string;trace_id:string;undo_job_id:string;expires_at:string;isolation_sha256:string;source_revision:number;claim_state:string;
    source_fingerprint:string;original_digest:string;masked_before_digest:string;tombstone:string};
  const [released,targets]=await db.batch<Target>([cutover(),db.prepare(live).bind(...liveArgs)]);
  const target=released?.success===true&&released.results?.length===1&&targets?.success===true&&targets.results?.length===1?targets.results[0]:null;
  if(!target||!valid()||!sha.test(target.style_sha256))return unavailable;
  const operation=target.operation_token;
  const selected=`WITH candidates AS (${live}) SELECT 1 FROM candidates WHERE (SELECT count(*) FROM candidates)=1
    AND operation_token=? AND isolation_sha256=? AND expires_at=? AND source_revision=? AND source_fingerprint=?
    AND original_digest=? AND masked_before_digest=? AND tombstone=? AND claim_state=?`;
  const selectedArgs=[...liveArgs,operation,target.isolation_sha256,target.expires_at,target.source_revision,target.source_fingerprint,
    target.original_digest,target.masked_before_digest,target.tombstone];
  const authorize=async()=>{
    if(!valid())return false;
    const ready=await db.batch([cutover(),db.prepare(selected).bind(...selectedArgs,'REVIEW')]);
    return ready.length===2&&ready.every(row=>row.success===true&&row.results?.length===1)&&valid();
  };
  if(target.claim_state==='HELD'){
    try{
      const batch=await db.batch([cutoverGuard(),guard(selected,[...selectedArgs,'HELD']),
        db.prepare(`UPDATE stable_workbook_claims SET state='REVIEW',phase='OPERATION',review_reason='UAT_UNDO_DAILY_PROOF_PENDING'
          WHERE spreadsheet_id=? AND operation_token=? AND state='HELD'`).bind(book,operation),db.prepare(requireChange),
        db.prepare(`UPDATE sync_jobs SET status='REVIEW',last_error='STABLE_SYNC_REVIEW',lease_token=NULL,lease_until=NULL,next_attempt_at=NULL,
          updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE job_id=? AND status='PROCESSING' AND lease_token=?`)
          .bind(target.undo_job_id,target.pause_lease),db.prepare(requireChange),
      ]);
      if(batch.length!==6||batch.some(row=>row.success!==true))return unknown;
    }catch{
      // A lost D1 response or a competing verifier can leave the original hold in REVIEW.
      if(!await authorize().catch(()=>false))return unknown;
    }
  }
  const cancellationProofDigest=await serialUatDigest([serialUatNamespace,'canary-undo-daily-proof',binding,operation,
    target.undo_job_id,target.source_revision,target.source_fingerprint,target.original_digest,target.masked_before_digest,target.tombstone]);
  const sheets=Object.assign(uatWorkbookCutoverEnv(db,book,writer,key,ids),{
    SHEETS_SYNC_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',
    SERIAL_JOB_PROVENANCE_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true',
  });
  const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:target.expense_id,entityVersion:2,traceId:target.trace_id};
  const budget=new ReviewRequestBudget(48,'invocation');
  try{
    if(!await authorize())return unknown;
    const oauthLease=await createGoogleOAuthLease(sheets,budget,60000);
    await verifyReviewedDailyCancellation(sheets,job,operation,'PAUSED',
      {kind:'continuous-expense',budget,oauthLease,authorizeRead:authorize,authorizeOnceWithOAuthLease:true},'REVIEW',{
        sourceRevision:target.source_revision,
        authorize,
        paused:async()=>await stableNoticeStyleFingerprint(sheets,target.notice_identity,'พักแก้ไฟล์',target.notice_stamp,
          budget,true,ids.legacyDailyId,authorize,oauthLease)===target.style_sha256,
        guards:()=>[cutoverGuard(),guard(selected,[...selectedArgs,'REVIEW'])],
        receipt:()=>[db.prepare(`INSERT INTO issue348_uat_canary_undo_daily_proofs
          (operation_token,worker_version,isolation_sha256,source_revision,proof_sha256,verified_at)
          SELECT ?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE changes()=1`)
          .bind(operation,version,target.isolation_sha256,target.source_revision,cancellationProofDigest),db.prepare(requireChange)],
      });
  }catch{/* Only the retained proof can resolve an uncertain reply. */}
  const stored=await read();
  return stored===cancellationProofDigest?observed(stored):unknown;
}
