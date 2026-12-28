import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {pilotUuid} from '../admin/serial-pilot-identity';
import {verifyReviewedLedgerProjection} from '../sheets/continuous-ledger-positive-recovery';
import {createGoogleOAuthLease} from '../sheets/google-auth';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeStyleFingerprint} from '../sheets/stable-edit-notice';
import {stableSourceIntegrity} from '../sheets/stable-source-cutover';
import type {SheetsSyncJob} from '../types';
import {cProjectionJournalScope,cProjectionJournalSource,cProjectionSendLineage} from './issue348-serial-c-projection-send';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv,type UatCutoverEnv} from './issue348-serial-cutover-config';

export interface UatCProjectionProofEnv extends UatCutoverEnv {
  ISSUE348_UAT_C_PROJECTION_PROOF_ENABLED?:string;
}
type Scope={roundId:string;bJobId:string;cJobId:string;cExpenseId:string;grantId:string;binding:string;month:string;fingerprint:string};
type Projection='EXPENSE_RAW'|'DETAIL';
type Candidate={operation_token:string;lease_token:string;epoch_id:string;stage_index:number;projection:Projection;item_id:string|null;
  entity_key:string;trace_id:string;notice_stamp:string;notice_identity:string;notice_style:string;claim_state:'HELD'|'REVIEW';
  source_revision:number;source_digest:string;expires_at:string};
type Receipt={worker_version:string;predecessor_kind:'VERIFIED'|'PARKED';stage_index:number;projection:Projection;preimage_sha256:string};
const digest=/^[a-f0-9]{64}$/;
const unavailable={state:'NOT_READY'} as const;
const unknown={state:'UNKNOWN'} as const;
const requireOne="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END";
const integrity=`(SELECT COUNT(*) FROM sqlite_schema WHERE type='trigger' AND name IN (
  'issue348_uat_c_projection_proof_grant_insert','issue348_uat_c_projection_proof_grant_revoke',
  'issue348_uat_c_projection_proof_grant_no_delete','issue348_uat_c_projection_proof_insert',
  'issue348_uat_c_projection_proof_no_update','issue348_uat_c_projection_proof_no_delete',
  'issue348_uat_c_projection_send_insert','issue348_uat_c_projection_send_finish','issue348_uat_c_projection_send_no_delete'))=9
  AND ${stableSourceIntegrity}`;
const lineage=`${cProjectionSendLineage} JOIN issue348_uat_c_projection_proof_grants approval
  ON approval.send_grant_id=sent.grant_id AND approval.binding_sha256=grant.binding_sha256`;
const preimageJoin=`JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=p.spreadsheet_id AND i.entity_type=p.entity_type
  AND i.entity_id=p.entity_id AND i.projection=p.projection AND i.sheet_id=p.sheet_id AND i.sheet_name=p.sheet_name
  AND i.source_version=p.source_version AND i.source_digest=p.source_digest`;

export async function controlUatCProjectionProof(readOnly:boolean,env:UatCProjectionProofEnv,{roundId,bJobId,cJobId,cExpenseId,grantId,binding,month,fingerprint}:Scope){
  const db=env.UAT_DB,book=env.ISSUE348_UAT_SPREADSHEET_ID,dbId=env.ISSUE348_UAT_D1_ID,version=env.CF_VERSION_METADATA?.id;
  const stable=()=>env.UAT_DB===db&&env.ISSUE348_UAT_SPREADSHEET_ID===book&&env.ISSUE348_UAT_D1_ID===dbId&&env.CF_VERSION_METADATA?.id===version;
  if(!book||!dbId||!version||![dbId,version,roundId,bJobId,cJobId,grantId].every(id=>pilotUuid.test(id))||
    bJobId===cJobId||!/^exp_[a-f0-9]{32}_[a-f0-9-]{36}$/.test(cExpenseId)||!pilotUuid.test(cExpenseId.slice(-36))||
    !digest.test(fingerprint)||!digest.test(binding)||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||await serialUatDigest([serialUatNamespace,dbId,book])!==binding||!stable())
    return unavailable;
  const scope=`approval.grant_id=? AND approval.binding_sha256=? AND round.round_id=? AND saved.predecessor_job_id=? AND j.job_id=? AND j.entity_key=?
    AND saved.spreadsheet_id=? AND saved.fingerprint=?
    AND substr(saved.transaction_date,1,7)=? AND ${integrity}`;
  const base=[grantId,binding,roundId,bJobId,cJobId,cExpenseId,book,fingerprint,month];
  const read=async()=>{
    if(!stable())return null;
    const result=await db.prepare(`SELECT approval.worker_version,saved.predecessor_kind,step.stage_index,pause.projection,receipt.preimage_sha256
      ${lineage} JOIN issue348_uat_c_projection_proofs receipt ON receipt.grant_id=approval.grant_id
        AND receipt.operation_token=step.operation_token AND receipt.source_revision=saved.source_revision
      WHERE ${scope} AND EXISTS(SELECT 1 ${cProjectionJournalSource} ${preimageJoin} ${cProjectionJournalScope}
        AND p.state='VERIFIED' AND i.preimage_digest=receipt.preimage_sha256) LIMIT 2`).bind(...base).all<Receipt>();
    const row=result.results?.[0];
    return stable()&&result.success&&result.results?.length===1&&row&&pilotUuid.test(row.worker_version)&&digest.test(row.preimage_sha256)
      ?{state:'VERIFIED' as const,roundId,jobId:cJobId,predecessorJobId:bJobId,predecessorState:row.predecessor_kind,stageIndex:row.stage_index,projection:row.projection,
        proofWorkerVersion:row.worker_version,preimageSha256:row.preimage_sha256}:null;
  };
  const prior=await read();
  if(prior)return prior;
  if(readOnly)return unknown;

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64,tabs=env.ISSUE348_UAT_CUTOVER_TABS;
  const ids=parseUatCutoverTabs(tabs);
  const valid=()=>stable()&&env.ISSUE348_UAT_C_PROJECTION_PROOF_ENABLED==='true'&&env.ISSUE348_UAT_CUTOVER_TABS===tabs&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!valid())return unavailable;
  const writerHash=await serialUatDigest([serialUatNamespace,'c-projection-proof-writer',writer]);
  const live=`SELECT step.operation_token,step.lease_token,step.epoch_id,step.stage_index,pause.projection,pause.item_id,j.entity_key,j.trace_id,
      step.paused_stamp AS notice_stamp,step.notice_identity,step.notice_style,saved.source_revision,daily.source_digest,approval.expires_at,
      c.state AS claim_state
    ${lineage}
    JOIN stable_source_revision revision ON revision.singleton=1 AND revision.revision=saved.source_revision
    JOIN expense_events e ON e.expense_id=j.entity_key AND e.trace_id=j.trace_id AND e.version=1 AND e.status='CONFIRMED'
      AND e.transaction_date=saved.transaction_date
    JOIN stable_workbook_claims c ON c.spreadsheet_id=saved.spreadsheet_id AND c.operation_token=step.operation_token
      AND c.notice_stamp=step.paused_stamp AND c.notice_identity=step.notice_identity
    WHERE ${scope} AND approval.worker_version=? AND approval.writer_sha256=? AND approval.revoked_at IS NULL
      AND approval.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND round.state='OPEN' AND epoch.state='ARMED' AND op.state='ADMITTED' AND step.released_at IS NULL
      AND j.serial_provenance_version=1 AND j.serial_lease_generation=step.stage_index+2 AND j.attempt_count=step.stage_index+2
      AND ((c.state='HELD' AND c.phase IS NULL AND c.review_reason IS NULL AND j.status='PROCESSING' AND j.last_error IS NULL
        AND j.lease_token=step.lease_token AND j.lease_until IS NOT NULL
        AND (sent.finished_at IS NOT NULL OR j.lease_until<=strftime('%Y-%m-%dT%H:%M:%fZ','now')))
        OR (c.state='REVIEW' AND c.phase='OPERATION' AND c.review_reason='UAT_C_PROJECTION_PROOF_PENDING' AND j.status='REVIEW'
          AND j.last_error='STABLE_SYNC_REVIEW' AND j.lease_token IS NULL AND j.lease_until IS NULL))
      AND cut.legacy_sheet_id=? AND cut.continuous_sheet_id=? AND cut.raw_sheet_id=? AND cut.detail_sheet_id=?
      AND EXISTS(SELECT 1 ${cProjectionJournalSource} ${cProjectionJournalScope} AND p.state IN ('IN_FLIGHT','VERIFIED'))
      AND NOT EXISTS(SELECT 1 FROM issue348_uat_c_projection_proofs existing WHERE existing.operation_token=step.operation_token)
      AND NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='serial_pilot_fence_not_ready')
      AND EXISTS(SELECT 1 FROM serial_pilot_round_fence_activation f WHERE f.singleton=1 AND julianday(audit.created_at)>=julianday(f.activated_at))
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_reservation_snapshots other WHERE other.round_id=round.round_id AND other.job_id NOT IN (saved.job_id,saved.predecessor_job_id))
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims other WHERE other.spreadsheet_id IS NOT c.spreadsheet_id OR other.operation_token IS NOT c.operation_token)
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations other WHERE other.state='ADMITTED'
        AND (other.epoch_id IS NOT op.epoch_id OR other.operation_token IS NOT op.operation_token))
      AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key='EXPENSE:'||j.entity_key||':1'
        AND f.status='OPEN' AND f.error='DEAD_LETTER_MAX_RETRIES')`;
  const args=[...base,version,writerHash,ids.legacyDailyId,ids.dailyId,ids.rawId,ids.detailId];
  const candidates=await db.prepare(live).bind(...args).all<Candidate>();
  const row=candidates.success&&candidates.results?.length===1?candidates.results[0]:null;
  if(!row||!valid()||!digest.test(row.notice_style))return unavailable;
  const pinned=`SELECT 1 FROM (${live}) WHERE operation_token=? AND lease_token=? AND epoch_id=? AND source_revision=? AND source_digest=?
    AND notice_stamp=? AND notice_identity=? AND notice_style=? AND expires_at=? AND claim_state=?`;
  const scopeArgs=[...args,row.operation_token,row.lease_token,row.epoch_id,row.source_revision,row.source_digest,row.notice_stamp,row.notice_identity,
    row.notice_style,row.expires_at];
  const authorize=async()=>valid()&&(await db.prepare(pinned).bind(...scopeArgs,'REVIEW').first())!==null&&valid();
  const guard=(state:'HELD'|'REVIEW')=>db.prepare(`SELECT CASE WHEN EXISTS(${pinned}) THEN 1 ELSE json_extract('invalid','$') END`).bind(...scopeArgs,state);
  const change=()=>db.prepare(requireOne);
  try{
    if(row.claim_state==='HELD')try{
      await db.batch([guard('HELD'),
        db.prepare(`UPDATE stable_workbook_claims SET state='REVIEW',phase='OPERATION',review_reason='UAT_C_PROJECTION_PROOF_PENDING'
          WHERE spreadsheet_id=? AND operation_token=? AND state='HELD' AND phase IS NULL`).bind(book,row.operation_token),change(),
        db.prepare(`UPDATE sync_jobs SET status='REVIEW',last_error='STABLE_SYNC_REVIEW',lease_token=NULL,lease_until=NULL,next_attempt_at=NULL,
          updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE job_id=? AND status='PROCESSING' AND lease_token=?`)
          .bind(cJobId,row.lease_token),change()]);
    }catch{/* Re-read the exact retained hold after an uncertain D1 response. */}
    if(!await authorize())return unknown;
    const sheets=Object.assign(uatWorkbookCutoverEnv(db,book,writer,key,ids),{
      SHEETS_SYNC_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',
      SERIAL_JOB_PROVENANCE_ENABLED:'true',EXPENSE_OUTBOX_SOURCE_GUARD_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true',
    });
    const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:row.entity_key,entityVersion:1,traceId:row.trace_id};
    const budget=new ReviewRequestBudget(48,'invocation'),oauthLease=await createGoogleOAuthLease(sheets,budget,60000);
    const policy={kind:'continuous-expense',budget,oauthLease,authorizeRead:authorize,authorizeOnceWithOAuthLease:true} as const;
    const paused=async()=>await stableNoticeStyleFingerprint(sheets,row.notice_identity,'พักแก้ไฟล์',row.notice_stamp,
      budget,true,ids.legacyDailyId,authorize,oauthLease)===row.notice_style;
    const receipt=()=>[db.prepare(`INSERT INTO issue348_uat_c_projection_proofs
      SELECT step.operation_token,approval.grant_id,saved.source_revision,
        (SELECT i.preimage_digest ${cProjectionJournalSource} ${preimageJoin} ${cProjectionJournalScope} AND p.state='VERIFIED'),
        strftime('%Y-%m-%dT%H:%M:%fZ','now') ${lineage} WHERE ${scope}`).bind(...base),change()];
    await verifyReviewedLedgerProjection(sheets,job,row.operation_token,row.projection,'CONFIRM',row.item_id??undefined,
      'PAUSED',policy,'REVIEW',{kind:'CONFIRM',sourceRevision:row.source_revision,authorize,paused,guards:()=>[guard('REVIEW')],receipt});
  }catch{/* The immutable proof is the only positive outcome. */}
  return await read()??unknown;
}
