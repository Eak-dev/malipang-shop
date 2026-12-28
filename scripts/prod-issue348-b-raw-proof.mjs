import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import authority from '../dist/sheets/release-b-daily-proof.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const bRawProofPhases=['B_RAW_PROOF_READ','B_PREPARE_RAW_PROOF','B_OBSERVE_RAW_PROOF'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const fail=code=>{throw Error('ISSUE348_B_RAW_PROOF_'+code);};
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const scopeSql=`p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=?
  AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_proof_integrity)
  AND ${authority.protectedBDailySpendFor('p')}`;
const candidate=`SELECT p.job_id,p.owner_grant_digest,p.source_revision,p.source_digest,p.raw_operation_token,p.raw_lease_token,
    p.pause_digest,p.ledger_prepare_token,p.ledger_dispatch_token,p.ledger_started_at,p.ledger_request_digest,p.grant_digest
  FROM serial_pilot_release_b_raw_proof_scope p
  JOIN serial_pilot_release_b_raw_ledger_grants writer ON writer.grant_digest=p.grant_digest AND writer.external_fence_digest=?
  WHERE ${scopeSql} AND p.ledger_request_digest=? AND p.ledger_state='IN_FLIGHT'
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_proofs r WHERE r.round_id=p.round_id)`;

export async function runBRawProof(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fingerprint=env.ORIGIN_FINGERPRINT,scope=[roundId,book,fingerprint];
  const requestDigest=env.ROUND_B_RAW_REQUEST_SHA256;
  const read=async()=>{
    const rows=await d1(`SELECT p.job_id,r.request_digest,r.proof_digest,g.worker_version,r.grant_digest
      FROM serial_pilot_release_b_raw_proofs r
      JOIN serial_pilot_release_b_raw_ledger_retained p ON p.round_id=r.round_id AND p.ledger_prepare_token=r.prepare_token
        AND p.ledger_request_digest=r.request_digest AND p.ledger_state='VERIFIED'
      JOIN serial_pilot_release_b_raw_ledger_spends s ON s.round_id=r.round_id AND s.prepare_token=r.prepare_token
        AND s.dispatch_token=r.dispatch_token AND s.request_digest=r.request_digest AND s.started_at<=r.verified_at
      JOIN serial_pilot_release_b_raw_proof_grants g ON g.grant_digest=r.grant_digest AND g.round_id=r.round_id
        AND g.prepare_token=r.prepare_token AND g.dispatch_token=r.dispatch_token AND g.request_digest=r.request_digest
        AND g.owner_grant_digest=p.owner_grant_digest AND g.approved_at<=r.verified_at AND r.verified_at<g.expires_at
        AND (g.revoked_at IS NULL OR r.verified_at<=g.revoked_at)
      JOIN stable_projection_writes j ON j.rowid=p.ledger_journal_rowid AND j.updated_at=r.verified_at
      JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=p.spreadsheet_id AND i.entity_type='EXPENSE'
        AND i.entity_id=p.expense_id AND i.projection='EXPENSE_RAW' AND i.sheet_id=p.raw_sheet_id AND i.sheet_name=p.raw_sheet_name
        AND i.source_version=p.source_version AND i.source_digest=p.source_digest AND i.preimage_width=26
        AND i.preimage_digest=r.preimage_digest AND i.created_at=r.verified_at
      WHERE ${scopeSql} LIMIT 2`,scope);
    if(!rows.length)return {status:'B_RAW_PROOF_NOT_OBSERVED'};
    const row=rows[0];
    if(rows.length!==1||!identity.isPilotJobId(row.job_id,false)||!identity.pilotUuid.test(row.worker_version)||
      ![row.request_digest,row.proof_digest,row.grant_digest].every(value=>digest.test(value)))fail('READBACK_REQUIRED');
    if(requestDigest&&requestDigest!==row.request_digest)fail('REQUEST_DRIFT');
    return {status:'B_RAW_VERIFIED',jobSha256:hash(row.job_id),bRawProofSha256:row.proof_digest,
      grant:row.grant_digest,recordedBy:row.worker_version};
  };
  const {grant:_grant,recordedBy:_recordedBy,...retained}=await read();
  if(phase==='B_RAW_PROOF_READ'||retained.status==='B_RAW_VERIFIED')return retained;
  const [previous]=await d1(`SELECT g.grant_digest,
      CASE WHEN g.revoked_at IS NOT NULL THEN 'REVOKED' WHEN g.expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END state
    FROM serial_pilot_release_b_raw_proof_grants g JOIN serial_pilot_release_b_raw_ledger_retained p ON p.round_id=g.round_id
    WHERE ${scopeSql} ORDER BY g.rowid DESC LIMIT 1`,scope);
  if(previous&&(!digest.test(previous.grant_digest)||!['PENDING','REVOKED','EXPIRED'].includes(previous.state)))fail('READBACK_REQUIRED');
  if(previous?.state==='PENDING')return {status:'B_RAW_PROOF_APPROVAL_PENDING'};
  await verifyProfile(version,{ISSUE348_ROUND_B_RAW_PROOF_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const attested=await getScope(),workbookSha256=hash(book),reader=attested.bRawProofReaderSha256;
  if(attested.workbookSha256!==workbookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(reader))
    fail('SCOPE_DRIFT');
  const args=[env.ORIGIN_FENCE_SHA256,...scope,requestDigest];
  const rows=await d1(candidate,args),row=rows[0];
  if(rows.length!==1||!identity.isPilotJobId(row.job_id,false)||!Number.isSafeInteger(row.source_revision)||
    ![row.owner_grant_digest,row.source_digest,row.pause_digest,row.grant_digest].every(value=>digest.test(value))||
    ![row.raw_operation_token,row.raw_lease_token,row.ledger_prepare_token,row.ledger_dispatch_token]
      .every(token=>identity.pilotUuid.test(token)))fail('NOT_READY');
  const jobId=row.job_id,jobSha256=hash(jobId),priorDigest=previous?.grant_digest??'';
  const approvalSha256=hash(JSON.stringify(['malipang-348-b-raw-proof-approval-v1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,
    env.ORIGIN_FENCE_SHA256,fingerprint,env.ROUND_ID_SHA256,jobSha256,reader,requestDigest,row.grant_digest,row.pause_digest,
    row.owner_grant_digest,row.source_revision,row.source_digest,row.raw_operation_token,row.raw_lease_token,row.ledger_prepare_token,
    row.ledger_dispatch_token,row.ledger_started_at,priorDigest]));
  if(phase==='B_PREPARE_RAW_PROOF')return {status:'B_RAW_PROOF_PREPARED',jobSha256,approvalSha256};
  await requireOwnerApproval('Approved #348 B RAW proof SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try{
    const current=await d1(candidate,args);
    if(current.length!==1||Object.keys(row).some(key=>row[key]!==current[0][key]))fail('SCOPE_DRIFT');
    // The grant trigger compares the live source and exact completed spend.
    // A shallow insert leaves room for D1 to compile the trigger itself.
    const inserted=await d1(`INSERT INTO serial_pilot_release_b_raw_proof_grants
      (grant_digest,round_id,owner_grant_digest,prepare_token,dispatch_token,request_digest,worker_version,reader_digest,
       external_fence_digest,approved_at,expires_at)
      SELECT ?,s.round_id,?,s.prepare_token,s.dispatch_token,s.request_digest,?,?,?,${now},
        min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'),?)
      FROM serial_pilot_release_b_raw_ledger_spends s
      JOIN serial_pilot_release_b_raw_ledger_preparations p ON p.round_id=s.round_id AND p.prepare_token=s.prepare_token
        AND p.request_digest=s.request_digest AND p.grant_digest=?
      WHERE s.round_id=? AND s.prepare_token=? AND s.dispatch_token=? AND s.request_digest=? AND s.started_at=? AND ${now}<?
        AND COALESCE((SELECT grant_digest FROM serial_pilot_release_b_raw_proof_grants WHERE round_id=s.round_id
          ORDER BY rowid DESC LIMIT 1),'')=?
      RETURNING grant_digest`,[approvalSha256,row.owner_grant_digest,version,reader,env.ORIGIN_FENCE_SHA256,cutoff,row.grant_digest,
        roundId,row.ledger_prepare_token,row.ledger_dispatch_token,requestDigest,row.ledger_started_at,cutoff,priorDigest]);
    if(inserted.length!==1||inserted[0].grant_digest!==approvalSha256)fail('READBACK_REQUIRED');
    await preflightWrite();
    const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'B_RAW_PROOF',mode:'OBSERVE',jobId,
      selection:{roundId,fingerprint,jobId,pauseDigest:row.pause_digest,operationToken:row.raw_operation_token,
        leaseToken:row.raw_lease_token,grantDigest:approvalSha256,externalFenceDigest:env.ORIGIN_FENCE_SHA256,
        prepareToken:row.ledger_prepare_token,dispatchToken:row.ledger_dispatch_token,requestDigest}});
    if(!reply.ok||reply.body.servedVersion!==version||!['PROOF_RECORDED','RECONCILE'].includes(reply.body.outcome))fail('READBACK_REQUIRED');
    const {grant,recordedBy,...result}=await read();
    if(result.status==='B_RAW_VERIFIED'&&(grant!==approvalSha256||recordedBy!==version)||
      reply.body.outcome==='PROOF_RECORDED'&&result.status!=='B_RAW_VERIFIED')fail('READBACK_REQUIRED');
    return result;
  }catch{
    fail('READBACK_REQUIRED');
  }
}
