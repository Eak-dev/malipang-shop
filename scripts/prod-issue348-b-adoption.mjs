import {createHash} from 'node:crypto';
import authority from '../dist/admin/serial-round-b-reservation.js';
import identity from '../dist/admin/serial-pilot-identity.js';
import queue from '../dist/sheets/release-b-queue.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const bAdoptionPhases=['B_ADOPTION_READ','B_PREPARE_ADOPTION','B_ADOPT'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const fail=code=>{throw new Error('ISSUE348_B_ADOPTION_'+code);};
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
export const bAdoptionIntegritySql=`EXISTS(SELECT 1 FROM serial_pilot_release_b_adoption_integrity)
  AND EXISTS(SELECT 1 FROM issue348_b_adoption_approval_integrity)`;

const candidate=`SELECT b.round_id,b.spreadsheet_id,b.job_id,b.owner_grant_digest,b.claim_token,b.epoch_id,b.source_revision,
  b.worker_version,g.expires_at AS writer_expiry
  FROM serial_pilot_release_b_reservations b
  JOIN serial_pilot_release_b_writer_grants g ON ${authority.retainedWriterGrant}
  JOIN serial_pilot_rounds r ON r.round_id=b.round_id AND r.state='OPEN'
  JOIN serial_pilot_release_b_unadopted u ON u.round_id=b.round_id AND u.spreadsheet_id=b.spreadsheet_id
  JOIN stable_source_revision rev ON rev.singleton=1 AND rev.revision=b.source_revision
  JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=b.claim_token
    AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
  JOIN stable_recovery_epochs e ON e.epoch_id=b.epoch_id AND e.spreadsheet_id=b.spreadsheet_id AND e.state='ARMED'
    AND e.target_type='EXPENSE' AND e.target_key=b.expense_id AND e.target_version=b.source_version
  JOIN sync_jobs j ON j.job_id=b.job_id AND j.entity_type='EXPENSE' AND j.entity_key=b.expense_id
    AND j.entity_version=b.source_version AND j.trace_id=b.trace_id AND j.status='PENDING' AND j.attempt_count=0
    AND j.lease_token IS NULL AND j.lease_until IS NULL AND j.last_error IS NULL
    AND (j.next_attempt_at IS NULL OR j.next_attempt_at<=${now})
  WHERE b.round_id=? AND b.spreadsheet_id=? AND b.incident_fingerprint=? AND b.worker_version=?
    AND b.provider_proof_digest=? AND g.external_fence_digest=? AND g.revoked_at IS NULL AND g.approved_at<=${now}
    AND g.expires_at>${now} AND b.posting_month=strftime('%Y-%m','now','+7 hours')
    AND ${queue.releaseMonthlyWriterIdle('b.spreadsheet_id')} AND ${queue.releaseBQueueIntegrity}
    AND EXISTS(SELECT 1 FROM serial_pilot_release_b_adoption_integrity)`;

/** A reservation grant identifies the exact round, member, provider proof,
 * owner-approved write scope and source revision before the random claim exists. */
export function bAdoptionApprovalDigest(ctx,book,jobSha256,reservationGrantDigest,priorDigest=''){
  const {sha,env,databaseId}=ctx;
  return hash(JSON.stringify(['malipang-348-b-adoption-approval-v2',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,hash(book),env.ORIGIN_WRITER_SHA256,
    env.ORIGIN_FINGERPRINT,env.ROUND_ID_SHA256,jobSha256,env.ORIGIN_FENCE_SHA256,env.ROUND_B_PROOF_SHA256,
    reservationGrantDigest,priorDigest]));
}

export async function runBAdoption(ctx,round){
  const {phase,version,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fingerprint=env.ORIGIN_FINGERPRINT,scope=[roundId,book,fingerprint];
  const read=async()=>{
    const rows=await d1(`SELECT a.lease_token,b.job_id,b.provider_proof_digest,used.grant_digest,
      CASE WHEN b.worker_version=? AND g.revoked_at IS NULL AND g.expires_at>${now}
        AND l.lease_until>${now} AND r.state='OPEN' AND j.status='PROCESSING'
        AND j.lease_token=l.lease_token AND j.lease_until=l.lease_until
        AND b.posting_month=strftime('%Y-%m','now','+7 hours')
        AND c.operation_token=b.claim_token AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED'
        AND c.notice_stamp=b.origin_notice_stamp AND c.notice_identity=b.origin_notice_identity
        AND EXISTS(SELECT 1 FROM stable_recovery_operations op WHERE op.epoch_id=b.epoch_id
          AND op.operation_token=b.claim_token AND op.state='ADMITTED')
        AND EXISTS(SELECT 1 FROM stable_source_revision WHERE singleton=1 AND revision=b.source_revision)
        THEN 1 ELSE 0 END active
      FROM issue348_b_adoption_approval_uses used
      JOIN serial_pilot_release_b_adoptions a ON a.round_id=used.round_id AND a.lease_token=used.lease_token
      JOIN issue348_b_adoption_approvals approval ON approval.grant_digest=used.grant_digest AND approval.round_id=a.round_id
      JOIN serial_pilot_release_b_reservations b ON b.round_id=a.round_id AND b.owner_grant_digest=approval.reservation_grant_digest
        AND b.spreadsheet_id=approval.spreadsheet_id AND b.job_id=approval.job_id AND b.worker_version=approval.worker_version
      JOIN serial_pilot_rounds r ON r.round_id=b.round_id
      JOIN serial_pilot_release_b_writer_grants g ON ${authority.retainedWriterGrant}
      JOIN serial_pilot_release_b_first_leases l ON l.round_id=a.round_id AND l.lease_token=a.lease_token
        AND l.job_id=b.job_id AND l.epoch_id=b.epoch_id AND l.worker_version=b.worker_version
        AND l.writer_digest=b.writer_digest AND l.owner_grant_digest=b.owner_grant_digest
      JOIN sync_jobs j ON j.job_id=b.job_id
      LEFT JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id
      WHERE b.round_id=? AND b.spreadsheet_id=? AND b.incident_fingerprint=?
        AND EXISTS(SELECT 1 FROM serial_pilot_release_b_adoption_integrity)
        AND EXISTS(SELECT 1 FROM issue348_b_adoption_approval_integrity) LIMIT 2`,[version,...scope]);
    if(!rows.length)return null;
    const row=rows[0];
    if(rows.length!==1||!identity.pilotUuid.test(row.lease_token)||
      !identity.isPilotJobId(row.job_id,false)||!digest.test(row.provider_proof_digest)||!digest.test(row.grant_digest))fail('READBACK_REQUIRED');
    if(phase==='B_ADOPT'&&row.provider_proof_digest!==env.ROUND_B_PROOF_SHA256)fail('PROOF_DRIFT');
    if(phase==='B_ADOPT'&&env.ROUND_B_ADOPTION_APPROVAL_SHA256&&
      row.grant_digest!==env.ROUND_B_ADOPTION_APPROVAL_SHA256)fail('APPROVAL_DRIFT');
    return {status:row.active===1?'B_ADOPTED':'B_ADOPTION_RECORDED',bLeaseSha256:hash(row.lease_token),
      bProofSha256:row.provider_proof_digest,jobSha256:hash(row.job_id)};
  };
  const original=await read();
  if(original)return original;
  const [previous]=await d1(`SELECT grant_digest,CASE WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END state
    FROM issue348_b_adoption_approvals WHERE round_id=? AND spreadsheet_id=? ORDER BY rowid DESC LIMIT 1`,[roundId,book]);
  if(previous&&(!digest.test(previous.grant_digest)||!['PENDING','EXPIRED'].includes(previous.state)))fail('READBACK_REQUIRED');
  if(phase==='B_ADOPTION_READ'||previous?.state==='PENDING')
    return await read()??{status:previous?'B_ADOPTION_APPROVAL_'+previous.state:'B_ADOPTION_NOT_OBSERVED'};

  await verifyProfile(version,{ISSUE348_ROUND_B_RESERVATION_ENABLED:'true',ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const workbookSha256=hash(book),attested=await getScope();
  if(attested.workbookSha256!==workbookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256)fail('SCOPE_DRIFT');
  const args=[...scope,version,env.ROUND_B_PROOF_SHA256,env.ORIGIN_FENCE_SHA256];
  const rows=await d1(candidate,args);
  if(rows.length!==1)fail('NOT_READY');
  const b=rows[0],jobId=b.job_id,priorDigest=previous?.grant_digest??'';
  if(!identity.isPilotJobId(jobId,false)||!digest.test(b.owner_grant_digest)||!identity.pilotUuid.test(b.claim_token)||
    !Number.isSafeInteger(b.source_revision)||!b.epoch_id)fail('NOT_READY');
  const jobSha256=hash(jobId);
  const approvalSha256=bAdoptionApprovalDigest(ctx,book,jobSha256,b.owner_grant_digest,priorDigest);
  if(phase==='B_PREPARE_ADOPTION')return {status:'B_ADOPTION_READY',jobSha256,approvalSha256};
  if(env.ROUND_B_ADOPTION_APPROVAL_SHA256!==undefined&&env.ROUND_B_ADOPTION_APPROVAL_SHA256!==''&&
     env.ROUND_B_ADOPTION_APPROVAL_SHA256!==approvalSha256)fail('APPROVAL_DRIFT');
  await requireOwnerApproval('Approved #348 B adoption SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const backupExpiresAt=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try{
    const issued=await d1(`INSERT INTO issue348_b_adoption_approvals
      (grant_digest,round_id,reservation_grant_digest,spreadsheet_id,job_id,worker_version,expires_at)
      SELECT ?,b.round_id,b.owner_grant_digest,b.spreadsheet_id,b.job_id,b.worker_version,
        min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes'),b.writer_expiry,?)
      FROM (${candidate}) b
      WHERE b.job_id=? AND b.owner_grant_digest=? AND b.claim_token=? AND b.epoch_id=? AND b.source_revision=CAST(? AS INTEGER)
        AND b.writer_expiry=? AND ${now}<?
        AND EXISTS(SELECT 1 FROM issue348_b_adoption_approval_integrity)
        AND COALESCE((SELECT grant_digest FROM issue348_b_adoption_approvals WHERE round_id=b.round_id ORDER BY rowid DESC LIMIT 1),'')=?
      RETURNING grant_digest`,[approvalSha256,backupExpiresAt,...args,jobId,b.owner_grant_digest,b.claim_token,b.epoch_id,b.source_revision,
        b.writer_expiry,backupExpiresAt,priorDigest]);
    if(issued.length!==1||issued[0].grant_digest!==approvalSha256)fail('READBACK_REQUIRED');
    await preflightWrite();
    const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'B_ADOPT',mode:'RUN',jobId,selection:{roundId},approvalDigest:approvalSha256});
    const original=await read();
    if(!reply.ok||reply.body.outcome!=='ADOPTED'||reply.body.roundId!==roundId||reply.body.servedVersion!==version||
      !identity.pilotUuid.test(reply.body.leaseToken)||original?.bLeaseSha256!==hash(reply.body.leaseToken))fail('READBACK_REQUIRED');
    return original;
  }catch{
    fail('READBACK_REQUIRED');
  }
}
