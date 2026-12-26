import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import authority from '../dist/sheets/release-b-daily-proof.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const bDailyProofPhases=['B_DAILY_PROOF_READ','B_PREPARE_DAILY_PROOF','B_OBSERVE_DAILY_PROOF'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const fail=code=>{throw new Error('ISSUE348_B_DAILY_PROOF_'+code);};
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const proofIntegrity='EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_proof_integrity)';

const candidate=`SELECT b.round_id,b.dispatch_token,b.request_digest,b.job_id,b.source_revision,b.source_digest,
  b.projection_rowid
  FROM serial_pilot_release_b_daily_proof_intents b
  JOIN serial_pilot_rounds r ON r.round_id=b.round_id AND r.state='OPEN'
  JOIN serial_pilot_release_b_writer_grants g ON g.grant_digest=b.owner_grant_digest AND g.external_fence_digest=?
  JOIN stable_source_revision rev ON rev.singleton=1 AND rev.revision=b.source_revision
  WHERE b.round_id=? AND b.spreadsheet_id=? AND b.incident_fingerprint=?
    AND b.request_digest=? AND b.projection_state='IN_FLIGHT' AND b.projection_updated_at=b.prepared_at
    AND ${proofIntegrity} AND ${authority.protectedBDailySpend}
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_proofs p WHERE p.round_id=b.round_id)`;

export async function runBDailyProof(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fingerprint=env.ORIGIN_FINGERPRINT,scope=[roundId,book,fingerprint];
  const expectedRequest=env.ROUND_B_DAILY_REQUEST_SHA256;
  const read=async approval=>{
    const rows=await d1(`SELECT b.job_id,b.request_digest,p.proof_digest,p.grant_digest,g.worker_version FROM serial_pilot_release_b_daily_proofs p
      JOIN serial_pilot_release_b_daily_verification_grants g ON g.grant_digest=p.grant_digest AND g.round_id=p.round_id
        AND g.dispatch_token=p.dispatch_token
      JOIN serial_pilot_release_b_daily_proof_intents b ON b.round_id=p.round_id AND b.dispatch_token=p.dispatch_token
        AND b.request_digest=g.request_digest AND b.projection_state='VERIFIED' AND b.projection_updated_at=p.verified_at
      JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=b.spreadsheet_id AND i.entity_type='EXPENSE'
        AND i.entity_id=b.expense_id AND i.projection='DAILY' AND i.sheet_id=b.daily_sheet_id AND i.sheet_name=b.daily_sheet_name
        AND i.source_version=b.source_version AND i.source_digest=b.source_digest
        AND i.preimage_width=b.before_columns AND i.preimage_digest=p.preimage_digest AND i.created_at=p.verified_at
      WHERE b.round_id=? AND b.spreadsheet_id=? AND b.incident_fingerprint=?
        AND ${proofIntegrity} AND ${authority.protectedBDailySpend} LIMIT 2`,scope);
    if(!rows.length)return null;
    const row=rows[0];
    if(rows.length!==1||!identity.isPilotJobId(row.job_id,false)||!digest.test(row.request_digest)||!digest.test(row.proof_digest))
      fail('READBACK_REQUIRED');
    if(expectedRequest&&row.request_digest!==expectedRequest)fail('REQUEST_DRIFT');
    if(approval&&(row.grant_digest!==approval||row.worker_version!==version))fail('APPROVAL_DRIFT');
    return {status:'B_DAILY_VERIFIED',jobSha256:hash(row.job_id),
      bDailyRequestSha256:row.request_digest,bDailyProofSha256:row.proof_digest};
  };
  const retained=await read();
  if(retained)return retained;
  const [previous]=await d1(`SELECT g.grant_digest,g.request_digest,
      CASE WHEN g.revoked_at IS NOT NULL THEN 'REVOKED'
        WHEN g.expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END state
    FROM serial_pilot_release_b_daily_verification_grants g
    JOIN serial_pilot_release_b_reservations b ON b.round_id=g.round_id
    WHERE b.round_id=? AND b.spreadsheet_id=? AND b.incident_fingerprint=? ORDER BY g.rowid DESC LIMIT 1`,scope);
  if(previous&&(!digest.test(previous.grant_digest)||!digest.test(previous.request_digest)||
    !['PENDING','REVOKED','EXPIRED'].includes(previous.state)))fail('READBACK_REQUIRED');
  if(previous&&expectedRequest&&previous.request_digest!==expectedRequest)fail('REQUEST_DRIFT');
  if(phase==='B_DAILY_PROOF_READ'||previous?.state==='PENDING')
    return await read()??{status:previous?'B_DAILY_PROOF_APPROVAL_'+previous.state:'B_DAILY_PROOF_NOT_OBSERVED'};

  await verifyProfile(version,{ISSUE348_ROUND_B_DAILY_PROOF_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const workbookSha256=hash(book),attested=await getScope(),reader=attested.bDailyReaderSha256;
  if(attested.workbookSha256!==workbookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(reader))
    fail('SCOPE_DRIFT');
  const args=[env.ORIGIN_FENCE_SHA256,...scope,expectedRequest];
  const rows=await d1(candidate,args);
  if(rows.length!==1)fail('NOT_READY');
  const b=rows[0],jobId=b.job_id,priorDigest=previous?.grant_digest??'';
  if(!identity.isPilotJobId(jobId,false)||!identity.pilotUuid.test(b.dispatch_token)||
    !Number.isSafeInteger(b.source_revision)||!Number.isSafeInteger(b.projection_rowid)||!digest.test(b.source_digest))fail('NOT_READY');
  const jobSha256=hash(jobId);
  const approvalSha256=hash(JSON.stringify(['malipang-348-b-daily-proof-approval-v1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,
    fingerprint,env.ROUND_ID_SHA256,jobSha256,expectedRequest,env.ORIGIN_FENCE_SHA256,b.dispatch_token,b.source_revision,b.source_digest,reader,priorDigest]));
  if(phase==='B_PREPARE_DAILY_PROOF')return {status:'B_DAILY_PROOF_READY',jobSha256,bDailyRequestSha256:expectedRequest,approvalSha256};
  await requireOwnerApproval('Approved #348 B DAILY proof SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const backupExpiresAt=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try{
    const issued=await d1(`INSERT INTO serial_pilot_release_b_daily_verification_grants
      (grant_digest,round_id,dispatch_token,request_digest,worker_version,reader_digest,approved_at,expires_at)
      SELECT ?,b.round_id,b.dispatch_token,b.request_digest,?,?,${now},
        min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes'),?)
      FROM (${candidate}) b
      WHERE b.job_id=? AND b.dispatch_token=? AND b.source_revision=CAST(? AS INTEGER)
        AND b.source_digest=? AND b.projection_rowid=CAST(? AS INTEGER) AND ${now}<?
        AND COALESCE((SELECT grant_digest FROM serial_pilot_release_b_daily_verification_grants
          WHERE round_id=b.round_id ORDER BY rowid DESC LIMIT 1),'')=?
        AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_verification_grants existing
          WHERE existing.round_id=b.round_id AND existing.revoked_at IS NULL AND existing.expires_at>${now})
      RETURNING grant_digest`,[approvalSha256,version,reader,backupExpiresAt,...args,jobId,b.dispatch_token,
        b.source_revision,b.source_digest,b.projection_rowid,backupExpiresAt,priorDigest]);
    if(issued.length!==1||issued[0].grant_digest!==approvalSha256)fail('READBACK_REQUIRED');
    await preflightWrite();
    const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'B_DAILY_PROOF',mode:'OBSERVE',jobId,
      selection:{roundId,grantDigest:approvalSha256,requestDigest:expectedRequest}});
    if(!reply.ok||reply.body.servedVersion!==version)fail('READBACK_REQUIRED');
    const original=await read(approvalSha256);
    if(reply.body.outcome==='UNVERIFIED'&&!original)return {status:'B_DAILY_PROOF_UNVERIFIED',bDailyRequestSha256:expectedRequest,jobSha256};
    if(reply.body.outcome!=='VERIFIED'||!original||original.bDailyProofSha256!==reply.body.proofDigest)fail('READBACK_REQUIRED');
    return original;
  }catch{
    fail('READBACK_REQUIRED');
  }
}
