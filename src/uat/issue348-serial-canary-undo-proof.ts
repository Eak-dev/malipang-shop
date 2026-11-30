import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {verifyReviewedDailyCancellation} from '../sheets/continuous-daily-cancel-positive-recovery';
import {verifyReviewedLedgerProjection,type ScopedLedgerCancellationProof} from '../sheets/continuous-ledger-positive-recovery';
import {createGoogleOAuthLease} from '../sheets/google-auth';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeStyleFingerprint} from '../sheets/stable-edit-notice';
import type {SheetsSyncJob} from '../types';
import type {UatCanaryCutoverContext} from './issue348-serial-canary-daily';
import {cancellationSendSchema,undoDailyPauseScope,type UatCanaryUndoSendEnv} from './issue348-serial-canary-undo-send';
import {isUndoProjection,undoAttempt,type UndoProjection} from './issue348-serial-canary-undo-pause';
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
export function cancellationProofSchema(raw:boolean){
  const grant=raw?'issue348_uat_canary_undo_ledger_proof_grant':'issue348_uat_canary_undo_proof_grant';
  const proof=raw?'issue348_uat_canary_undo_ledger_proof':'issue348_uat_canary_undo_daily_proof';
  const intact=`(SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND
    name IN ('${grant}_insert','${grant}_revoke','${grant}_no_delete','${proof}_insert','${proof}_no_update','${proof}_no_delete'))=6`;
  return {proofs:`${proof}s`,proofGrants:`${grant}s`,intact};
}

export function undoDailyProofEvidence(context:UatCanaryCutoverContext,
  identity:{preimage:string;finalProof:string;duplicateEpoch:string;undoEpoch:string},
  ids:NonNullable<ReturnType<typeof parseUatCutoverTabs>>,retained=false,projection:UndoProjection='DAILY'){
  const {book,binding,version}=context;
  const raw=projection!=='DAILY';
  const {sends,sendGrants}=cancellationSendSchema(raw),{intact}=cancellationProofSchema(raw);
  const stage=undoDailyPauseScope(context,identity,ids,retained,projection);
  const published=raw?`JOIN continuous_ledger_write_evidence c ON c.spreadsheet_id=w.spreadsheet_id AND c.operation_token=w.operation_token
      AND c.entity_id=w.entity_id AND c.projection=w.projection AND c.operation_kind='CANCEL' AND c.source_version=w.cancellation_version
      AND c.cancel_source_fingerprint IS NOT NULL AND c.cancel_source_revision=p.source_revision AND c.sheet_id=?
    JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=w.spreadsheet_id AND i.entity_type=w.entity_type
      AND i.entity_id=w.entity_id AND i.projection=w.projection AND i.sheet_id=c.sheet_id AND i.sheet_name=c.sheet_name
      AND i.source_version=w.previous_version AND i.preimage_digest=w.preimage_digest`:
    `JOIN continuous_daily_cancel_evidence c ON c.spreadsheet_id=w.spreadsheet_id AND c.operation_token=w.operation_token
      AND c.entity_id=w.entity_id AND c.cancellation_version=w.cancellation_version AND c.previous_version=w.previous_version
      AND c.source_revision=p.source_revision AND c.original_digest=w.preimage_digest AND c.sheet_id=?`;
  const evidence=`WITH paused AS (${stage.pause}) SELECT p.*,s.accepted_at,w.state AS journal_state,
    ${raw?'c.cancel_source_fingerprint':'c.source_fingerprint'} AS source_fingerprint,w.preimage_digest,
    ${raw?'c.before_digest':'c.masked_before_digest'} AS before_digest,${raw?'c.payload_digest':'c.tombstone'} AS outcome_digest
    FROM paused p
    JOIN ${sends} s ON s.operation_token=p.operation_token AND s.worker_version=?
    JOIN ${sendGrants} a ON a.operation_token=s.operation_token AND a.worker_version=s.worker_version
      AND a.isolation_sha256=s.isolation_sha256 AND a.binding_sha256=?
    JOIN stable_expense_cancellation_writes w ON w.spreadsheet_id=? AND w.operation_token=p.operation_token
      AND w.entity_type='EXPENSE' AND w.entity_id=p.target_entity AND w.projection=?
      AND w.cancellation_version=2 AND w.previous_version=1 AND w.state IN ('IN_FLIGHT','VERIFIED')
    ${published}
    WHERE ${intact}`;
  return {evidence,evidenceArgs:[...stage.bound,version,binding,book,projection,projection==='DETAIL'?ids.detailId:raw?ids.rawId:ids.dailyId]};
}

export async function controlUatCanaryUndoProof(readOnly:boolean,env:UatCanaryUndoProofEnv,context:UatCanaryCutoverContext,
  projection:string|null,preimage:string|null,finalProof:string|null,duplicateEpoch:string|null,undoEpoch:string|null){
  if(!isUndoProjection(projection)||!preimage||!sha.test(preimage)||!finalProof||!sha.test(finalProof)||!duplicateEpoch||
    !duplicatePattern.test(duplicateEpoch)||!undoEpoch||!undoPattern.test(undoEpoch))
    return {status:400,body:{error:'CANARY_UNDO_PROOF_INPUT_INVALID'}};
  const {db,book,binding,version,stable,readySql,readyArgs,proof}=context;
  const raw=projection!=='DAILY',{proofs,proofGrants}=cancellationProofSchema(raw);
  const attempt=undoAttempt(projection);
  const reviewReason=raw?'UAT_UNDO_LEDGER_PROOF_PENDING':'UAT_UNDO_DAILY_PROOF_PENDING';
  const tabs=env.ISSUE348_UAT_CUTOVER_TABS,ids=parseUatCutoverTabs(tabs);
  if(!ids)return unavailable;
  const sameScope=()=>stable()&&env.ISSUE348_UAT_CUTOVER_TABS===tabs;
  const observed=(cancellationProofDigest:string)=>({status:200,body:{state:'VERIFIED',projection,duplicateEpoch,undoEpoch,
    cancellationProofDigest,finalProofDigest:finalProof,proofSha256:proof,workerVersion:version}});
  const cutover=()=>db.prepare(readySql).bind(...readyArgs);
  const guard=(sql:string,args:unknown[])=>db.prepare(`SELECT CASE WHEN EXISTS(${sql}) THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...args);
  const cutoverGuard=()=>guard(readySql,readyArgs);
  const identity={preimage,finalProof,duplicateEpoch,undoEpoch};
  const {evidence,evidenceArgs}=undoDailyProofEvidence(context,identity,ids,false,projection);
  const history=raw?undoDailyProofEvidence(context,identity,ids,true,projection):{evidence,evidenceArgs};
  const read=async()=>{
    if(!sameScope())return null;
    const receipt=db.prepare(`WITH active AS (${history.evidence}) SELECT q.proof_sha256 FROM active a
      JOIN ${proofs} q ON q.operation_token=a.operation_token
        AND q.source_revision=a.source_revision AND q.worker_version=?
      JOIN ${proofGrants} g ON g.operation_token=q.operation_token AND g.worker_version=q.worker_version
        AND g.isolation_sha256=q.isolation_sha256 AND g.binding_sha256=? WHERE a.journal_state='VERIFIED'`)
      .bind(...history.evidenceArgs,version,binding);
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
    FROM active p JOIN ${proofGrants} g ON g.operation_token=p.operation_token
    JOIN stable_workbook_claims c ON c.operation_token=p.operation_token AND c.spreadsheet_id=?
      AND c.notice_stamp=p.notice_stamp AND c.notice_identity=p.notice_identity
    JOIN stable_recovery_operations o ON o.operation_token=c.operation_token AND o.epoch_id=p.undo_epoch_id AND o.state='ADMITTED'
    WHERE p.journal_state='IN_FLIGHT' AND p.attempt_count=${attempt} AND g.worker_version=? AND g.binding_sha256=? AND g.writer_sha256=?
      AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND ((c.state='REVIEW' AND c.phase='OPERATION' AND c.review_reason IN ('ATOMIC_CANCEL_OUTCOME_UNKNOWN','${reviewReason}')
          AND p.status='REVIEW' AND p.last_error='STABLE_SYNC_REVIEW' AND p.lease_token IS NULL AND p.lease_until IS NULL)
        OR (c.state='HELD' AND c.review_reason IS NULL AND p.status='PROCESSING' AND p.last_error IS NULL AND p.lease_token=p.pause_lease
          AND (p.accepted_at IS NOT NULL OR p.lease_until<=strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims w WHERE w.spreadsheet_id IS NOT c.spreadsheet_id
        OR w.operation_token IS NOT c.operation_token)
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations x WHERE (x.epoch_id=p.undo_epoch_id OR x.state='ADMITTED')
        AND NOT (x.epoch_id IS p.undo_epoch_id AND x.state='VERIFIED'
          AND (x.operation_token IS p.previous_operation OR x.operation_token IS p.daily_operation))
        AND (x.epoch_id IS NOT p.undo_epoch_id OR x.operation_token IS NOT p.operation_token OR x.state IS NOT 'ADMITTED'))`;
  const liveArgs=[...evidenceArgs,book,version,binding,writerHash];
  type Target={operation_token:string;pause_lease:string;notice_stamp:string;notice_identity:string;style_sha256:string;
    expense_id:string;item_id:string|null;trace_id:string;undo_job_id:string;expires_at:string;isolation_sha256:string;source_revision:number;claim_state:string;
    source_fingerprint:string;preimage_digest:string;before_digest:string;outcome_digest:string};
  const [released,targets]=await db.batch<Target>([cutover(),db.prepare(live).bind(...liveArgs)]);
  const target=released?.success===true&&released.results?.length===1&&targets?.success===true&&targets.results?.length===1?targets.results[0]:null;
  if(!target||!valid()||!sha.test(target.style_sha256))return unavailable;
  const operation=target.operation_token;
  const selected=`WITH candidates AS (${live}) SELECT 1 FROM candidates WHERE (SELECT count(*) FROM candidates)=1
    AND operation_token=? AND isolation_sha256=? AND expires_at=? AND source_revision=? AND source_fingerprint=?
    AND preimage_digest=? AND before_digest=? AND outcome_digest=? AND claim_state=?`;
  const selectedArgs=[...liveArgs,operation,target.isolation_sha256,target.expires_at,target.source_revision,target.source_fingerprint,
    target.preimage_digest,target.before_digest,target.outcome_digest];
  const authorize=async()=>{
    if(!valid())return false;
    const ready=await db.batch([cutover(),db.prepare(selected).bind(...selectedArgs,'REVIEW')]);
    return ready.length===2&&ready.every(row=>row.success===true&&row.results?.length===1)&&valid();
  };
  if(target.claim_state==='HELD'){
    try{
      const batch=await db.batch([cutoverGuard(),guard(selected,[...selectedArgs,'HELD']),
        db.prepare(`UPDATE stable_workbook_claims SET state='REVIEW',phase='OPERATION',review_reason='${reviewReason}'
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
  const cancellationProofDigest=await serialUatDigest([serialUatNamespace,projection==='DETAIL'?'canary-undo-detail-proof':raw?'canary-undo-raw-proof':'canary-undo-daily-proof',binding,operation,
    target.undo_job_id,target.source_revision,target.source_fingerprint,target.preimage_digest,target.before_digest,target.outcome_digest]);
  const sheets=Object.assign(uatWorkbookCutoverEnv(db,book,writer,key,ids),{
    SHEETS_SYNC_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',
    SERIAL_JOB_PROVENANCE_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true',
  });
  const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:target.expense_id,entityVersion:2,traceId:target.trace_id};
  const budget=new ReviewRequestBudget(48,'invocation');
  try{
    if(!await authorize())return unknown;
    const oauthLease=await createGoogleOAuthLease(sheets,budget,60000);
    const policy={kind:'continuous-expense',budget,oauthLease,authorizeRead:authorize,authorizeOnceWithOAuthLease:true} as const;
    const scoped:ScopedLedgerCancellationProof={
        sourceRevision:target.source_revision,
        authorize,
        paused:async()=>await stableNoticeStyleFingerprint(sheets,target.notice_identity,'พักแก้ไฟล์',target.notice_stamp,
          budget,true,ids.legacyDailyId,authorize,oauthLease)===target.style_sha256,
        guards:()=>[cutoverGuard(),guard(selected,[...selectedArgs,'REVIEW'])],
        receipt:()=>[db.prepare(`INSERT INTO ${proofs}
          (operation_token,worker_version,isolation_sha256,source_revision,proof_sha256,verified_at)
          SELECT ?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE changes()=1`)
          .bind(operation,version,target.isolation_sha256,target.source_revision,cancellationProofDigest),db.prepare(requireChange)],
    };
    if(projection!=='DAILY')await verifyReviewedLedgerProjection(sheets,job,operation,projection,'CANCEL',target.item_id??undefined,'PAUSED',policy,'REVIEW',scoped);
    else await verifyReviewedDailyCancellation(sheets,job,operation,'PAUSED',policy,'REVIEW',scoped);
  }catch{/* Only the retained proof can resolve an uncertain reply. */}
  const stored=await read();
  return stored===cancellationProofDigest?observed(stored):unknown;
}
