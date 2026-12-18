import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import authority from '../dist/sheets/release-b-daily-proof.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const bRawAdmissionPhases=['B_RAW_ADMISSION_READ','B_PREPARE_RAW_ADMISSION','B_RAW_ADMISSION'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const fail=code=>{throw Error('ISSUE348_B_RAW_ADMISSION_'+code);};
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_integrity)';
const predecessor=`p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=?
  AND ${integrity} AND ${authority.protectedBDailySpendFor('p')}`;
const pending=`SELECT p.job_id,p.ready_digest,p.source_revision,p.ready_verified_at
  FROM serial_pilot_release_b_raw_predecessor p
  JOIN serial_pilot_rounds round ON round.round_id=p.round_id AND round.state='OPEN'
  JOIN serial_pilot_release_round_scopes scope ON scope.round_id=p.round_id AND scope.spreadsheet_id=p.spreadsheet_id
    AND scope.fingerprint=p.incident_fingerprint AND scope.source_revision=p.source_revision
  JOIN stable_source_revision source ON source.singleton=1 AND source.revision=p.source_revision
  JOIN serial_pilot_release_b_writer_grants writer ON writer.grant_digest=p.owner_grant_digest AND writer.external_fence_digest=?
  JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_key=p.expense_id AND j.entity_type='EXPENSE'
    AND j.entity_version=p.source_version AND j.trace_id=p.trace_id AND j.status='PENDING' AND j.attempt_count=1
    AND j.last_error='ISSUE348_RELEASE_B_RAW_READY' AND j.updated_at=p.ready_verified_at
    AND j.lease_token IS NULL AND j.lease_until IS NULL AND j.next_attempt_at IS NULL
  JOIN stable_workbook_claims claim ON claim.spreadsheet_id=p.spreadsheet_id AND claim.operation_token=p.claim_token
    AND claim.state='HELD' AND claim.phase='SERIAL_PILOT_ADOPTED' AND claim.updated_at=p.adopted_at
    AND claim.review_reason IS NULL AND claim.notice_stamp=p.origin_notice_stamp AND claim.notice_identity=p.origin_notice_identity
  WHERE ${predecessor} AND p.ready_digest=? AND p.posting_month=strftime('%Y-%m','now','+7 hours')
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions a WHERE a.round_id=p.round_id)
    AND NOT EXISTS(SELECT 1 FROM sync_jobs WHERE status='PROCESSING')
    AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox WHERE status='PROCESSING')`;

export async function runBRawAdmission(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fingerprint=env.ORIGIN_FINGERPRINT,scope=[roundId,book,fingerprint];
  const readyDigest=env.ROUND_B_DAILY_READY_SHA256;
  const read=async()=>{
    const rows=await d1(`SELECT p.job_id,p.ready_digest,a.operation_token,a.lease_token,a.grant_digest
      FROM serial_pilot_release_b_raw_admissions a
      JOIN serial_pilot_release_b_raw_predecessor p ON p.round_id=a.round_id
      JOIN serial_pilot_release_b_raw_grants g ON g.grant_digest=a.grant_digest AND g.round_id=p.round_id
        AND g.job_id=p.job_id AND g.ready_digest=p.ready_digest AND p.ready_verified_at<=g.approved_at
        AND g.approved_at<=a.admitted_at AND a.admitted_at<g.expires_at
        AND (g.revoked_at IS NULL OR a.admitted_at<=g.revoked_at)
      JOIN stable_recovery_operations applied ON applied.operation_token=a.operation_token AND applied.epoch_id=p.epoch_id
        AND applied.admitted_at=a.admitted_at AND (
          applied.state='ADMITTED' AND applied.verified_at IS NULL OR
          applied.state='VERIFIED' AND strftime('%Y-%m-%dT%H:%M:%fZ',applied.verified_at)=applied.verified_at
            AND applied.verified_at>=applied.admitted_at)
      WHERE ${predecessor} AND a.stage_index=0 LIMIT 2`,scope);
    if(!rows.length)return {status:'B_RAW_ADMISSION_NOT_OBSERVED'};
    const row=rows[0];
    if(rows.length!==1||!identity.isPilotJobId(row.job_id,false)||!digest.test(row.ready_digest)||!digest.test(row.grant_digest)||
      !identity.pilotUuid.test(row.operation_token)||!identity.pilotUuid.test(row.lease_token))fail('READBACK_REQUIRED');
    if(readyDigest&&readyDigest!==row.ready_digest)fail('READY_DRIFT');
    return {status:'B_RAW_ADMISSION_RECORDED',jobSha256:hash(row.job_id),
      bRawAdmissionSha256:hash(JSON.stringify(['malipang-348-b-raw-admission-receipt-v1',roundId,row.job_id,
        row.ready_digest,row.grant_digest,row.operation_token,row.lease_token]))};
  };
  const retained=await read();
  if(phase==='B_RAW_ADMISSION_READ'||retained.status==='B_RAW_ADMISSION_RECORDED')return retained;
  const [previous]=await d1(`SELECT g.grant_digest,
      CASE WHEN g.revoked_at IS NOT NULL THEN 'REVOKED' WHEN g.expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END state
    FROM serial_pilot_release_b_raw_grants g JOIN serial_pilot_release_b_raw_predecessor p ON p.round_id=g.round_id
    WHERE ${predecessor} ORDER BY g.rowid DESC LIMIT 1`,scope);
  if(previous&&(!digest.test(previous.grant_digest)||!['PENDING','REVOKED','EXPIRED'].includes(previous.state)))fail('READBACK_REQUIRED');
  if(previous?.state==='PENDING')return {status:'B_RAW_ADMISSION_APPROVAL_PENDING'};
  await verifyProfile(version,{ISSUE348_ROUND_B_RAW_ADMISSION_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const attested=await getScope(),workbookSha256=hash(book),reader=attested.bRawReaderSha256;
  if(attested.workbookSha256!==workbookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(reader))
    fail('SCOPE_DRIFT');
  const args=[env.ORIGIN_FENCE_SHA256,...scope,readyDigest];
  const rows=await d1(pending,args),row=rows[0];
  if(rows.length!==1||!identity.isPilotJobId(row.job_id,false)||!Number.isSafeInteger(row.source_revision))fail('NOT_READY');
  const jobId=row.job_id,jobSha256=hash(jobId),priorDigest=previous?.grant_digest??'';
  const approvalSha256=hash(JSON.stringify(['malipang-348-b-raw-admission-approval-v1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,
    env.ORIGIN_FENCE_SHA256,fingerprint,env.ROUND_ID_SHA256,jobSha256,reader,readyDigest,row.source_revision,row.ready_verified_at,priorDigest]));
  if(phase==='B_PREPARE_RAW_ADMISSION')return {status:'B_RAW_ADMISSION_PREPARED',jobSha256,approvalSha256};
  await requireOwnerApproval('Approved #348 B RAW admission SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try{
    const inserted=await d1(`INSERT INTO serial_pilot_release_b_raw_grants
      (grant_digest,round_id,job_id,ready_digest,worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
      SELECT ?,?,p.job_id,p.ready_digest,?,?,?,${now},min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes'),?)
      FROM (${pending}) p WHERE p.job_id=? AND p.source_revision=CAST(? AS INTEGER) AND p.ready_verified_at=?
        AND ${now}<? AND COALESCE((SELECT grant_digest FROM serial_pilot_release_b_raw_grants WHERE round_id=?
          ORDER BY rowid DESC LIMIT 1),'')=?
      RETURNING grant_digest`,[approvalSha256,roundId,version,reader,env.ORIGIN_FENCE_SHA256,cutoff,
        ...args,jobId,row.source_revision,row.ready_verified_at,cutoff,roundId,priorDigest]);
    if(inserted.length!==1||inserted[0].grant_digest!==approvalSha256)fail('READBACK_REQUIRED');
    await preflightWrite();
    const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'B_RAW_ADMIT',mode:'RUN',jobId,
      selection:{roundId,fingerprint,jobId,readyDigest,grantDigest:approvalSha256,externalFenceDigest:env.ORIGIN_FENCE_SHA256}});
    if(!reply.ok||reply.body.servedVersion!==version||reply.body.outcome!=='ADMITTED')fail('READBACK_REQUIRED');
    const result=await read();
    if(result.status!=='B_RAW_ADMISSION_RECORDED')fail('READBACK_REQUIRED');
    return result;
  }catch{
    fail('READBACK_REQUIRED');
  }
}
