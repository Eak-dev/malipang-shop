import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import authority from '../dist/sheets/release-b-daily-proof.js';
import proof from '../dist/sheets/release-b-final-proof.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const bFinalProofPhases=['B_FINAL_PROOF_READ','B_PREPARE_FINAL_PROOF','B_OBSERVE_FINAL_PROOF'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const iso=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const postingMonth="strftime('%Y-%m','now','+7 hours')";
const scoped='p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=?';
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proof_integrity)';
const fail=code=>{throw Error('ISSUE348_B_FINAL_PROOF_'+code);};
const pending=`SELECT p.job_id,p.item_count,p.stage_index,p.operation_token,p.lease_token,p.lease_until,p.admission_token,
    p.plan_digest,p.pause_digest,p.pause_verified_at,p.owner_grant_digest,p.observer_fence,p.observation_grant_digest,
    p.predecessor_ready_digest,p.predecessor_proof_digest,p.attempt_token,p.dispatch_token,p.request_digest,
    p.source_revision,p.source_digest,p.posting_month
  FROM serial_pilot_release_b_final_proof_scope p
  WHERE ${scoped} AND ${integrity}
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proofs q WHERE q.operation_token=p.operation_token) LIMIT 2`;

function validScope(row){
  return identity.isPilotJobId(row.job_id,false)&&Number.isSafeInteger(row.item_count)&&row.item_count>=0&&row.item_count<=500&&
    row.stage_index===row.item_count+1&&Number.isSafeInteger(row.source_revision)&&
    [row.plan_digest,row.pause_digest,row.source_digest,row.predecessor_ready_digest,row.predecessor_proof_digest].every(value=>digest.test(value))&&
    [row.operation_token,row.lease_token,row.admission_token].every(value=>identity.pilotUuid.test(value));
}

export async function runBFinalProof(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fingerprint=env.ORIGIN_FINGERPRINT,fence=env.ORIGIN_FENCE_SHA256,pin=env.ROUND_B_FINAL_PAUSE_SHA256;
  const scope=[roundId,book,fingerprint],unobserved={status:'B_FINAL_PROOF_NOT_OBSERVED'};
  const original=await d1(`SELECT 1 AS ok FROM serial_pilot_release_b_daily_dispatches b
    WHERE b.round_id=? AND ${authority.protectedBDailySpend}`,[roundId]);
  if(original.length!==1||original[0].ok!==1)return unobserved;
  const read=async()=>{
    // The signed proof binds the canonical manifest digest, so only compact evidence needs to leave D1.
    const rows=await d1(`SELECT p.job_id,p.item_count,p.stage_index,p.epoch_id,p.operation_token,p.lease_token,p.admission_token,
        p.plan_digest,p.pause_digest,p.predecessor_ready_digest,p.predecessor_proof_digest,p.source_revision,p.source_digest,
        p.final_proof_grant_digest,p.final_proof_fence,p.final_proof_worker,p.final_verified_at,p.proof_digest,p.seal_token,
        p.manifest_digest,p.provider_digest,json_array_length(p.projection_manifest) AS manifest_count,
        length(p.projection_manifest) AS manifest_length
      FROM serial_pilot_release_b_final_proof_lineage p WHERE ${scoped} AND ${integrity} LIMIT 2`,scope);
    const row=rows[0];
    if(!row)return unobserved;
    const {job_id:jobId,operation_token:operationToken,lease_token:leaseToken,admission_token:admissionToken,
      plan_digest:planDigest,pause_digest:pauseDigest,final_proof_grant_digest:grantDigest,final_proof_fence:externalFenceDigest}=row;
    if(rows.length!==1||!validScope(row)||typeof row.epoch_id!=='string'||!row.epoch_id||
      ![grantDigest,externalFenceDigest,row.manifest_digest,row.provider_digest,row.proof_digest].every(value=>digest.test(value))||
      ![row.seal_token,row.final_proof_worker].every(value=>identity.pilotUuid.test(value))||!iso.test(row.final_verified_at)||
      row.manifest_count!==row.item_count+2||!Number.isSafeInteger(row.manifest_length)||
      row.manifest_length<1||row.manifest_length>524288)fail('READBACK_REQUIRED');
    if(pin&&pin!==pauseDigest)fail('PAUSE_DRIFT');
    const expected=await proof.releaseBFinalProofDigest(book,{roundId,fingerprint,jobId,operationToken,leaseToken,
      admissionToken,planDigest,pauseDigest,grantDigest,externalFenceDigest},row,row.seal_token,row.manifest_digest,row.provider_digest);
    if(expected!==row.proof_digest)fail('READBACK_REQUIRED');
    return {status:'B_FINAL_PROOF_RECORDED',jobSha256:hash(jobId),itemCount:row.item_count,bFinalProofSha256:row.proof_digest,row};
  };
  const {row:historical,...retained}=await read();
  if(phase==='B_FINAL_PROOF_READ'||historical)return retained;
  if(!digest.test(pin))fail('PAUSE_PIN_REQUIRED');
  const [prior]=await d1(`SELECT grant_digest,
      CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED' WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END AS state
    FROM serial_pilot_release_b_final_proof_grants WHERE round_id=? ORDER BY rowid DESC LIMIT 1`,[roundId]);
  if(prior&&(!digest.test(prior.grant_digest)||!['PENDING','REVOKED','EXPIRED'].includes(prior.state)))fail('READBACK_REQUIRED');
  if(prior?.state==='PENDING')return {status:'B_FINAL_PROOF_APPROVAL_PENDING'};
  const rows=await d1(pending,scope),row=rows[0];
  if(rows.length!==1||!validScope(row)||!digest.test(fence)||row.observer_fence!==fence||
    ![row.owner_grant_digest,row.observation_grant_digest,row.request_digest].every(value=>digest.test(value))||
    ![row.attempt_token,row.dispatch_token].every(value=>identity.pilotUuid.test(value))||
    ![row.pause_verified_at,row.lease_until].every(value=>iso.test(value)))fail('NOT_READY');
  if(row.pause_digest!==pin)fail('PAUSE_DRIFT');
  const {job_id:jobId,item_count:itemCount,stage_index:stage,operation_token:operationToken,lease_token:leaseToken,
    admission_token:admissionToken,plan_digest:planDigest,pause_digest:pauseDigest,owner_grant_digest:ownerGrant,posting_month:month}=row;
  const changed=async()=>{
    const current=await d1(pending,scope);
    return current.length!==1||Object.keys(row).some(name=>current[0][name]!==row[name]);
  };
  const monthCurrent=clock=>new Date(clock+7*60*60*1000).toISOString().slice(0,7)===month;
  await verifyProfile(version,{ISSUE348_ROUND_B_FINAL_PROOF_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const workbookSha256=hash(book),attested=await getScope(),reader=attested.bFinalProofReaderSha256;
  if(attested.workbookSha256!==workbookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(reader))fail('SCOPE_DRIFT');
  const priorDigest=prior?.grant_digest??'',jobSha256=hash(jobId);
  const approvalSha256=hash(JSON.stringify(['malipang-348-b-final-proof-approval-v1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,fence,
    fingerprint,env.ROUND_ID_SHA256,jobSha256,operationToken,leaseToken,row.lease_until,admissionToken,planDigest,pauseDigest,
    row.pause_verified_at,row.observation_grant_digest,row.predecessor_ready_digest,row.predecessor_proof_digest,ownerGrant,
    row.attempt_token,row.dispatch_token,row.request_digest,itemCount,stage,row.source_revision,row.source_digest,reader,priorDigest]));
  if(phase==='B_PREPARE_FINAL_PROOF')return {status:'B_FINAL_PROOF_PREPARED',jobSha256,itemCount,approvalSha256};
  await requireOwnerApproval('Approved #348 B FINAL proof SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try{
    if(await changed()||!monthCurrent(Date.now()))fail('SCOPE_DRIFT');
    const issued=await d1(`INSERT INTO serial_pilot_release_b_final_proof_grants
      (grant_digest,operation_token,round_id,owner_grant_digest,admission_token,lease_token,plan_digest,pause_digest,
       worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
      SELECT ?,r.operation_token,r.round_id,?,r.admission_token,r.lease_token,r.plan_digest,r.observation_digest,
        ?,?,?,${now},min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'),?)
      FROM serial_pilot_release_b_final_pause_results r WHERE r.round_id=? AND r.operation_token=? AND r.admission_token=?
        AND r.lease_token=? AND r.plan_digest=? AND r.observation_digest=? AND r.verified_at=? AND r.observation_grant_digest=?
        AND r.attempt_token=? AND r.dispatch_token=? AND r.stage_index=CAST(? AS INTEGER) AND ${postingMonth}=? AND ${now}<?
        AND COALESCE((SELECT grant_digest FROM serial_pilot_release_b_final_proof_grants WHERE round_id=r.round_id
          ORDER BY rowid DESC LIMIT 1),'')=?
      RETURNING grant_digest,expires_at`,[approvalSha256,ownerGrant,version,reader,fence,cutoff,roundId,operationToken,
        admissionToken,leaseToken,planDigest,pauseDigest,row.pause_verified_at,row.observation_grant_digest,row.attempt_token,
        row.dispatch_token,stage,month,cutoff,priorDigest]);
    const grant=issued[0];
    if(issued.length!==1||grant.grant_digest!==approvalSha256||!iso.test(grant.expires_at)||grant.expires_at>cutoff)fail('READBACK_REQUIRED');
    const deadline=Date.parse(grant.expires_at);
    await preflightWrite();
    if(await changed()||Date.now()>=deadline||!monthCurrent(Date.now()))fail('SCOPE_DRIFT');
    const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'B_FINAL_PROOF',mode:'OBSERVE',jobId,
      selection:{roundId,fingerprint,jobId,operationToken,leaseToken,admissionToken,planDigest,pauseDigest,
        grantDigest:approvalSha256,externalFenceDigest:fence}});
    const recorded=reply.body.outcome==='FINAL_PROOF_RECORDED'&&reply.body.stage==='FINAL'&&reply.body.itemCount===itemCount;
    if(!reply.ok||reply.body.servedVersion!==version||(!recorded&&reply.body.outcome!=='RECONCILE'))fail('READBACK_REQUIRED');
    const {row:saved,...result}=await read();
    const clock=Date.now();
    if(saved&&(saved.job_id!==jobId||saved.final_proof_grant_digest!==approvalSha256||saved.final_proof_worker!==version||
      saved.final_proof_fence!==fence||saved.operation_token!==operationToken||saved.lease_token!==leaseToken||
      saved.admission_token!==admissionToken||saved.plan_digest!==planDigest||clock>=deadline||!monthCurrent(clock)))
      fail('READBACK_REQUIRED');
    if(recorded&&(!saved||saved.proof_digest!==reply.body.proofDigest))fail('READBACK_REQUIRED');
    return result;
  }catch{
    fail('READBACK_REQUIRED');
  }
}
