import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {pilotUuid} from '../admin/serial-pilot-identity';
import {createGoogleOAuthLease} from '../sheets/google-auth';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeStyleFingerprint} from '../sheets/stable-edit-notice';
import {verifyStableExpenseProjections} from '../sheets/stable-expense-final-check';
import {readStableExpenseSource} from '../sheets/stable-expense-source';
import {stableSourceIntegrity} from '../sheets/stable-source-cutover';
import type {SheetsSyncJob} from '../types';
import {cProjectionPauseLineage} from './issue348-serial-c-projection-pause';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv,type UatCutoverEnv} from './issue348-serial-cutover-config';

export interface UatCFinalEnv extends UatCutoverEnv {
  ISSUE348_UAT_C_FINAL_ENABLED?:string;
}
type Scope={roundId:string;bJobId:string;cJobId:string;cExpenseId:string;grantId:string;binding:string;month:string;fingerprint:string};
type Target={operation_token:string;daily_token:string;lease_token:string;epoch_id:string;stage_index:number;entity_key:string;trace_id:string;
  paused_stamp:string;notice_identity:string;notice_style:string;source_revision:number;source_digest:string;expires_at:string};
type Journal=Parameters<typeof verifyStableExpenseProjections>[3][number]&{preimage_digest:string;has_receipt:number};
const digest=/^[a-f0-9]{64}$/;
const unavailable={state:'NOT_READY'} as const;
const unknown={state:'UNKNOWN'} as const;
export const cFinalProofIntegrity=`(SELECT COUNT(*) FROM sqlite_schema WHERE type='trigger' AND name IN (
  'issue348_uat_c_final_proof_grant_insert','issue348_uat_c_final_proof_grant_revoke','issue348_uat_c_final_proof_grant_no_delete',
  'issue348_uat_c_final_proof_insert','issue348_uat_c_final_proof_no_update','issue348_uat_c_final_proof_no_delete',
  'issue348_uat_c_projection_step_release_verified','issue348_uat_c_projection_ready_verify','issue348_uat_c_projection_proof_insert'))=9
  AND ${stableSourceIntegrity}`;
export const cFinalLineage=`${cProjectionPauseLineage} JOIN issue348_uat_c_projection_steps step
  ON step.grant_id=grant.grant_id AND step.daily_token=grant.daily_token AND step.stage_index=grant.stage_index
    AND step.epoch_id=epoch.epoch_id AND grant.projection='FINAL' AND step.paused_stamp IS NOT NULL
  JOIN issue348_uat_c_final_proof_grants approval ON approval.pause_grant_id=step.grant_id AND approval.binding_sha256=grant.binding_sha256
  JOIN stable_recovery_operations op ON op.operation_token=step.operation_token AND op.epoch_id=epoch.epoch_id
  JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=saved.spreadsheet_id AND cut.state='ACTIVE'
  JOIN stable_projection_writes root ON root.operation_token=step.daily_token AND root.spreadsheet_id=saved.spreadsheet_id
    AND root.entity_type='EXPENSE' AND root.entity_id=j.entity_key AND root.source_version=j.entity_version AND root.projection='DAILY'
    AND root.state='VERIFIED' AND root.sheet_id=cut.continuous_sheet_id AND root.sheet_name=cut.continuous_sheet_name`;

export async function controlUatCFinal(readOnly:boolean,env:UatCFinalEnv,{roundId,bJobId,cJobId,cExpenseId,grantId,binding,month,fingerprint}:Scope){
  const db=env.UAT_DB,book=env.ISSUE348_UAT_SPREADSHEET_ID,dbId=env.ISSUE348_UAT_D1_ID,version=env.CF_VERSION_METADATA?.id;
  const stable=()=>env.UAT_DB===db&&env.ISSUE348_UAT_SPREADSHEET_ID===book&&env.ISSUE348_UAT_D1_ID===dbId&&env.CF_VERSION_METADATA?.id===version;
  if(!book||!dbId||!version||![dbId,version,roundId,bJobId,cJobId,grantId].every(id=>pilotUuid.test(id))||
    bJobId===cJobId||!/^exp_[a-f0-9]{32}_[a-f0-9-]{36}$/.test(cExpenseId)||!pilotUuid.test(cExpenseId.slice(-36))||
    !digest.test(fingerprint)||!digest.test(binding)||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||await serialUatDigest([serialUatNamespace,dbId,book])!==binding||!stable())
    return unavailable;
  const scope=`approval.grant_id=? AND approval.binding_sha256=? AND round.round_id=? AND saved.predecessor_job_id=? AND j.job_id=? AND j.entity_key=?
    AND saved.spreadsheet_id=? AND saved.fingerprint=?
    AND substr(saved.transaction_date,1,7)=? AND ${cFinalProofIntegrity}`;
  const base=[grantId,binding,roundId,bJobId,cJobId,cExpenseId,book,fingerprint,month];
  const read=async()=>{
    if(!stable())return null;
    const result=await db.prepare(`SELECT approval.worker_version,saved.predecessor_kind,p.proof_sha256
      ${cFinalLineage} JOIN issue348_uat_c_final_proofs p ON p.grant_id=approval.grant_id AND p.operation_token=step.operation_token
        AND p.source_revision=saved.source_revision AND p.source_digest=root.source_digest
      WHERE ${scope} LIMIT 2`).bind(...base).all<{worker_version:string;predecessor_kind:'VERIFIED'|'PARKED';proof_sha256:string}>();
    const row=result.results?.[0];
    return stable()&&result.success&&result.results?.length===1&&row&&pilotUuid.test(row.worker_version)&&digest.test(row.proof_sha256)
      ?{state:'VERIFIED' as const,roundId,jobId:cJobId,predecessorJobId:bJobId,predecessorState:row.predecessor_kind,proofWorkerVersion:row.worker_version,proofSha256:row.proof_sha256}:null;
  };
  const prior=await read();
  if(prior)return prior;
  if(readOnly)return unknown;

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64,tabs=env.ISSUE348_UAT_CUTOVER_TABS;
  const ids=parseUatCutoverTabs(tabs);
  const valid=()=>stable()&&env.ISSUE348_UAT_C_FINAL_ENABLED==='true'&&env.ISSUE348_UAT_CUTOVER_TABS===tabs&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!valid())return unavailable;
  const writerHash=await serialUatDigest([serialUatNamespace,'c-final-proof-writer',writer]);
  const live=`SELECT step.operation_token,step.daily_token,step.lease_token,step.epoch_id,step.stage_index,j.entity_key,j.trace_id,
      step.paused_stamp,step.notice_identity,step.notice_style,saved.source_revision,root.source_digest,approval.expires_at
    ${cFinalLineage}
    JOIN stable_source_revision revision ON revision.singleton=1 AND revision.revision=saved.source_revision
    JOIN expense_events e ON e.expense_id=j.entity_key AND e.trace_id=j.trace_id AND e.status='CONFIRMED'
      AND e.version=1 AND e.transaction_date=saved.transaction_date
    JOIN stable_workbook_claims c ON c.spreadsheet_id=saved.spreadsheet_id AND c.operation_token=step.operation_token AND c.state='HELD'
      AND c.notice_stamp=step.paused_stamp AND c.notice_identity=step.notice_identity AND c.phase IS NULL
    WHERE ${scope} AND approval.worker_version=? AND approval.writer_sha256=? AND approval.revoked_at IS NULL
      AND approval.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND round.state='OPEN' AND epoch.state='ARMED' AND op.state='ADMITTED' AND step.released_at IS NULL
      AND j.status='PROCESSING' AND j.lease_token=step.lease_token AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND j.attempt_count=step.stage_index+2 AND j.serial_lease_generation=step.stage_index+2 AND j.serial_provenance_version=1
      AND cut.legacy_sheet_id=? AND cut.continuous_sheet_id=? AND cut.raw_sheet_id=? AND cut.detail_sheet_id=?
      AND step.stage_index=1+(SELECT count(*) FROM expense_document_items i WHERE i.expense_id=j.entity_key)
      AND step.stage_index=(SELECT count(*) FROM issue348_uat_c_projection_steps previous
        JOIN issue348_uat_c_projection_ready_receipts r ON r.operation_token=previous.operation_token
          AND r.ready_stamp=previous.ready_stamp AND r.verified_at=previous.released_at
        JOIN stable_recovery_operations o ON o.operation_token=previous.operation_token AND o.epoch_id=step.epoch_id AND o.state='VERIFIED'
        WHERE previous.daily_token=step.daily_token AND previous.stage_index<step.stage_index AND previous.released_at IS NOT NULL)
      AND NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='serial_pilot_fence_not_ready')
      AND EXISTS(SELECT 1 FROM serial_pilot_round_fence_activation f WHERE f.singleton=1 AND julianday(audit.created_at)>=julianday(f.activated_at))
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_reservation_snapshots other WHERE other.round_id=round.round_id AND other.job_id NOT IN (saved.job_id,saved.predecessor_job_id))
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims other WHERE other.spreadsheet_id IS NOT c.spreadsheet_id OR other.operation_token IS NOT c.operation_token)
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations other WHERE other.state='ADMITTED'
        AND (other.epoch_id IS NOT op.epoch_id OR other.operation_token IS NOT op.operation_token))
      AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key='EXPENSE:'||j.entity_key||':1'
        AND f.status='OPEN' AND f.error='DEAD_LETTER_MAX_RETRIES')`;
  const args=[...base,version,writerHash,ids.legacyDailyId,ids.dailyId,ids.rawId,ids.detailId];
  const candidates=await db.prepare(live).bind(...args).all<Target>();
  const target=candidates.success&&candidates.results?.length===1?candidates.results[0]:null;
  if(!target||!valid()||!digest.test(target.notice_style))return unavailable;
  const pinned=`SELECT 1 FROM (${live}) WHERE operation_token=? AND lease_token=? AND epoch_id=? AND source_revision=? AND source_digest=?
    AND paused_stamp=? AND notice_identity=? AND notice_style=? AND expires_at=?`;
  const exact=[...args,target.operation_token,target.lease_token,target.epoch_id,target.source_revision,target.source_digest,
    target.paused_stamp,target.notice_identity,target.notice_style,target.expires_at];
  const authorize=async()=>valid()&&(await db.prepare(pinned).bind(...exact).first())!==null&&valid();
  const sheets=Object.assign(uatWorkbookCutoverEnv(db,book,writer,key,ids),{
    SHEETS_SYNC_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',
    SERIAL_JOB_PROVENANCE_ENABLED:'true',EXPENSE_OUTBOX_SOURCE_GUARD_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true',
  });
  const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:target.entity_key,entityVersion:1,traceId:target.trace_id};
  try{
    const source=await readStableExpenseSource(sheets,job,target.lease_token,target.operation_token);
    if(!source||source.revision!==target.source_revision||source.digest!==target.source_digest||!await authorize())return unavailable;
    const evidence=await db.prepare(`SELECT w.entity_id,w.projection,w.sheet_id,w.sheet_name,w.source_version,w.source_digest,w.state,w.operation_token,
      i.preimage_digest,CASE WHEN w.operation_token=? AND w.projection='DAILY' THEN 1
       ELSE EXISTS(SELECT 1 FROM issue348_uat_c_projection_steps step
         JOIN issue348_uat_c_projection_ready_receipts r ON r.operation_token=step.operation_token AND r.verified_at=step.released_at
           AND r.ready_stamp=step.ready_stamp AND r.preimage_sha256=i.preimage_digest
         WHERE step.daily_token=? AND step.operation_token=w.operation_token AND step.epoch_id=? AND step.stage_index<?) END AS has_receipt
      FROM stable_projection_writes w LEFT JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=w.spreadsheet_id
        AND i.entity_type=w.entity_type AND i.entity_id=w.entity_id AND i.projection=w.projection AND i.sheet_id=w.sheet_id
        AND i.sheet_name=w.sheet_name AND i.source_version=w.source_version AND i.source_digest=w.source_digest
      WHERE w.spreadsheet_id=? AND w.entity_type='EXPENSE' AND (w.entity_id=? OR substr(w.entity_id,1,length(?)+1)=?||'|')
      ORDER BY w.projection,w.entity_id`).bind(target.daily_token,target.daily_token,target.epoch_id,target.stage_index,book,
      target.entity_key,target.entity_key,target.entity_key).all<Journal>();
    const journals=evidence.results;
    if(!evidence.success||!journals||journals.length!==target.stage_index+1||
      journals.some(entry=>entry.state!=='VERIFIED'||entry.source_version!==1||entry.source_digest!==source.digest||
        !digest.test(entry.preimage_digest)||entry.has_receipt!==1))return unavailable;
    const proof=await serialUatDigest([serialUatNamespace,'c-final-proof',binding,roundId,bJobId,cJobId,cExpenseId,fingerprint,month,target.operation_token,
      target.epoch_id,source.revision,source.digest,journals]);
    const budget=new ReviewRequestBudget(48,'invocation'),oauthLease=await createGoogleOAuthLease(sheets,budget,60000);
    const policy={kind:'continuous-expense',budget,oauthLease,authorizeRead:authorize,authorizeOnceWithOAuthLease:true} as const;
    const pause=async()=>await stableNoticeStyleFingerprint(sheets,target.notice_identity,'พักแก้ไฟล์',target.paused_stamp,
      budget,true,ids.legacyDailyId,authorize,oauthLease)===target.notice_style;
    if(!await pause())return unavailable;
    await verifyStableExpenseProjections(sheets,job,source,journals,undefined,policy);
    if(!await pause()||!await authorize())return unknown;
    await db.batch([db.prepare(`SELECT CASE WHEN EXISTS(${pinned}) THEN 1 ELSE json_extract('invalid','$') END`).bind(...exact),
      db.prepare('INSERT INTO issue348_uat_c_final_proofs VALUES(?,?,?,?,?,strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\'))')
        .bind(target.operation_token,grantId,target.source_revision,target.source_digest,proof),
      db.prepare("SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END")]);
  }catch{/* The retained final proof is the only positive outcome. */}
  return await read()??unknown;
}
