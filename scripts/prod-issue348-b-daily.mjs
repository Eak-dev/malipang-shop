import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const bDailyPhases=['B_DAILY_READ','B_PREPARE_DAILY','B_DAILY_DISPATCH'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const fail=code=>{throw new Error('ISSUE348_B_DAILY_'+code);};
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";

const candidate=`SELECT b.round_id,b.spreadsheet_id,b.job_id,b.worker_version,b.lease_token,b.source_revision,
  u.grant_digest AS adoption_grant_digest,b.owner_grant_digest,g.expires_at AS writer_expiry,l.lease_until
  FROM serial_pilot_release_b_adopted_daily_scope b
  JOIN serial_pilot_release_b_writer_grants g ON g.grant_digest=b.owner_grant_digest
  JOIN serial_pilot_release_b_first_leases l ON l.round_id=b.round_id AND l.lease_token=b.lease_token
  JOIN issue348_b_adoption_approval_uses u ON u.round_id=b.round_id AND u.lease_token=b.lease_token
  WHERE b.round_id=? AND b.spreadsheet_id=? AND b.incident_fingerprint=? AND b.worker_version=?
    AND b.provider_proof_digest=? AND g.external_fence_digest=?
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_preparations d WHERE d.round_id=b.round_id)
    AND EXISTS(SELECT 1 FROM issue348_b_adoption_approval_integrity)
    AND EXISTS(SELECT 1 FROM issue348_b_daily_dispatch_approval_integrity)`;

export async function runBDaily(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fingerprint=env.ORIGIN_FINGERPRINT,scope=[roundId,book,fingerprint];
  const read=async()=>{
    const rows=await d1(`SELECT r.job_id,r.provider_proof_digest,p.lease_token,p.request_digest,
      d.dispatch_token,used.grant_digest FROM serial_pilot_release_b_daily_preparations p
      JOIN serial_pilot_release_b_reservations r ON r.round_id=p.round_id AND r.source_revision=p.source_revision
      JOIN issue348_b_adoption_approval_uses adoption ON adoption.round_id=p.round_id AND adoption.lease_token=p.lease_token
      LEFT JOIN serial_pilot_release_b_daily_dispatches d ON d.round_id=p.round_id AND d.prepare_token=p.prepare_token
        AND d.lease_token=p.lease_token AND d.request_digest=p.request_digest
      LEFT JOIN issue348_b_daily_dispatch_approval_uses used ON used.round_id=d.round_id
        AND used.dispatch_token=d.dispatch_token AND used.request_digest=d.request_digest
      LEFT JOIN issue348_b_daily_dispatch_approvals approval ON approval.grant_digest=used.grant_digest AND approval.round_id=p.round_id
        AND approval.job_id=r.job_id AND approval.worker_version=r.worker_version AND approval.spreadsheet_id=r.spreadsheet_id
        AND approval.lease_token=p.lease_token AND approval.adoption_grant_digest=adoption.grant_digest
      WHERE r.round_id=? AND r.spreadsheet_id=? AND r.incident_fingerprint=?
        AND EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_integrity)
        AND EXISTS(SELECT 1 FROM issue348_b_adoption_approval_integrity)
        AND EXISTS(SELECT 1 FROM issue348_b_daily_dispatch_approval_integrity)
        AND (d.dispatch_token IS NULL OR approval.grant_digest IS NOT NULL)
      LIMIT 2`,scope);
    if(!rows.length)return null;
    const row=rows[0];
    if(rows.length!==1||!identity.isPilotJobId(row.job_id,false)||!identity.pilotUuid.test(row.lease_token)||
      !digest.test(row.request_digest)||!digest.test(row.provider_proof_digest)||
      (row.dispatch_token!==null&&(!identity.pilotUuid.test(row.dispatch_token)||!digest.test(row.grant_digest))))
      fail('READBACK_REQUIRED');
    const bLeaseSha256=hash(row.lease_token);
    if(phase==='B_DAILY_DISPATCH'&&(bLeaseSha256!==env.ROUND_B_LEASE_SHA256||row.provider_proof_digest!==env.ROUND_B_PROOF_SHA256))
      fail('PROOF_DRIFT');
    return {status:row.dispatch_token?'B_DAILY_SPEND_RECORDED':'B_DAILY_PREPARATION_RECORDED',
      jobSha256:hash(row.job_id),bLeaseSha256,bDailyRequestSha256:row.request_digest};
  };
  const retained=await read();
  if(retained)return retained;
  const [previous]=await d1(`SELECT grant_digest,CASE WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END state
    FROM issue348_b_daily_dispatch_approvals WHERE round_id=? AND spreadsheet_id=? ORDER BY rowid DESC LIMIT 1`,[roundId,book]);
  if(previous&&(!digest.test(previous.grant_digest)||!['PENDING','EXPIRED'].includes(previous.state)))fail('READBACK_REQUIRED');
  if(phase==='B_DAILY_READ'||previous?.state==='PENDING')
    return await read()??{status:previous?'B_DAILY_APPROVAL_'+previous.state:'B_DAILY_NOT_OBSERVED'};

  await verifyProfile(version,{ISSUE348_ROUND_B_RESERVATION_ENABLED:'true',ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const workbookSha256=hash(book),attested=await getScope();
  if(attested.workbookSha256!==workbookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256)fail('SCOPE_DRIFT');
  const args=[...scope,version,env.ROUND_B_PROOF_SHA256,env.ORIGIN_FENCE_SHA256];
  const rows=await d1(candidate,args);
  if(rows.length!==1)fail('NOT_READY');
  const b=rows[0],jobId=b.job_id,leaseToken=b.lease_token,priorDigest=previous?.grant_digest??'';
  if(!identity.isPilotJobId(jobId,false)||!identity.pilotUuid.test(leaseToken)||
     !digest.test(b.adoption_grant_digest)||!digest.test(b.owner_grant_digest)||!Number.isSafeInteger(b.source_revision))fail('NOT_READY');
  const jobSha256=hash(jobId),bLeaseSha256=hash(leaseToken);
  if(bLeaseSha256!==env.ROUND_B_LEASE_SHA256)fail('PROOF_DRIFT');
  const approvalSha256=hash(JSON.stringify(['malipang-348-b-daily-dispatch-approval-v1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,
    fingerprint,env.ROUND_ID_SHA256,jobSha256,bLeaseSha256,env.ORIGIN_FENCE_SHA256,env.ROUND_B_PROOF_SHA256,
    b.adoption_grant_digest,b.owner_grant_digest,b.source_revision,b.writer_expiry,b.lease_until,priorDigest]));
  if(phase==='B_PREPARE_DAILY')return {status:'B_DAILY_READY',jobSha256,bLeaseSha256,approvalSha256};
  await requireOwnerApproval('Approved #348 B DAILY SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const backupExpiresAt=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try{
    const issued=await d1(`INSERT INTO issue348_b_daily_dispatch_approvals
      (grant_digest,round_id,adoption_grant_digest,lease_token,spreadsheet_id,job_id,worker_version,expires_at)
      SELECT ?,b.round_id,b.adoption_grant_digest,b.lease_token,b.spreadsheet_id,b.job_id,b.worker_version,
        min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes'),b.writer_expiry,b.lease_until,?)
      FROM (${candidate}) b
      WHERE b.job_id=? AND b.lease_token=? AND b.adoption_grant_digest=? AND b.owner_grant_digest=?
        AND b.source_revision=CAST(? AS INTEGER) AND b.writer_expiry=? AND b.lease_until=? AND ${now}<?
        AND COALESCE((SELECT grant_digest FROM issue348_b_daily_dispatch_approvals WHERE round_id=b.round_id
          ORDER BY rowid DESC LIMIT 1),'')=?
      RETURNING grant_digest`,[approvalSha256,backupExpiresAt,...args,jobId,leaseToken,b.adoption_grant_digest,b.owner_grant_digest,
        b.source_revision,b.writer_expiry,b.lease_until,backupExpiresAt,priorDigest]);
    if(issued.length!==1||issued[0].grant_digest!==approvalSha256)fail('READBACK_REQUIRED');
    await preflightWrite();
    const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'B_DAILY_SEND',mode:'RUN',jobId,
      selection:{roundId,leaseToken},approvalDigest:approvalSha256});
    const original=await read();
    if(!reply.ok||reply.body.outcome!=='RECONCILE'||reply.body.servedVersion!==version||!original)fail('READBACK_REQUIRED');
    return original;
  }catch{
    fail('READBACK_REQUIRED');
  }
}
