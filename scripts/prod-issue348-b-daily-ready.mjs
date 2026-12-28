import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import authority from '../dist/sheets/release-b-daily-proof.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const bDailyReadyPhases=[
  'B_DAILY_READY_READ','B_PREPARE_DAILY_READY_DISPATCH','B_DAILY_READY_DISPATCH',
  'B_PREPARE_DAILY_READY_OBSERVE','B_DAILY_READY_OBSERVE',
];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const fail=code=>{throw new Error('ISSUE348_B_DAILY_READY_'+code);};
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_integrity)';

const candidate=`SELECT b.round_id,b.job_id,b.owner_grant_digest,b.proof_digest,b.source_revision,b.ready_status,
    a.attempt_token,s.dispatch_token,s.request_digest
  FROM serial_pilot_release_b_daily_ready_scope b
  JOIN serial_pilot_release_b_writer_grants writer ON writer.grant_digest=b.owner_grant_digest AND writer.external_fence_digest=?
  LEFT JOIN serial_pilot_release_b_daily_ready_attempts a ON a.round_id=b.round_id
  LEFT JOIN serial_pilot_release_b_daily_ready_spends s ON s.round_id=a.round_id AND s.attempt_token=a.attempt_token
    AND s.request_digest=a.request_digest
  WHERE b.round_id=? AND b.spreadsheet_id=? AND b.incident_fingerprint=? AND b.proof_digest=?
    AND (?='DISPATCH' AND a.attempt_token IS NULL OR ?='OBSERVE' AND s.dispatch_token IS NOT NULL)
    AND ${integrity} AND ${authority.protectedBDailySpend}
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_results r WHERE r.round_id=b.round_id)`;

export async function runBDailyReady(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fingerprint=env.ORIGIN_FINGERPRINT,scope=[roundId,book,fingerprint];
  const proofDigest=env.ROUND_B_DAILY_PROOF_SHA256;
  const mode=phase.endsWith('OBSERVE')?'OBSERVE':'DISPATCH';
  const read=async()=>{
    const rows=await d1(`SELECT b.job_id,p.proof_digest,a.attempt_token,s.dispatch_token,r.observation_digest,
        b.posting_month=strftime('%Y-%m','now','+7 hours') AS current_month
      FROM serial_pilot_release_b_daily_proof_intents b
      JOIN serial_pilot_release_b_daily_proofs p ON p.round_id=b.round_id AND p.dispatch_token=b.dispatch_token
        AND b.projection_state='VERIFIED' AND b.projection_updated_at=p.verified_at
      LEFT JOIN serial_pilot_release_b_daily_ready_attempts a ON a.round_id=b.round_id
      LEFT JOIN serial_pilot_release_b_daily_ready_spends s ON s.round_id=a.round_id AND s.attempt_token=a.attempt_token
        AND s.request_digest=a.request_digest
      LEFT JOIN serial_pilot_release_b_daily_ready_results r ON r.round_id=s.round_id AND r.dispatch_token=s.dispatch_token
        AND r.attempt_token=a.attempt_token AND r.next_stage='EXPENSE_RAW'
      WHERE b.round_id=? AND b.spreadsheet_id=? AND b.incident_fingerprint=?
        AND ${integrity} AND ${authority.protectedBDailySpend} LIMIT 2`,scope);
    if(!rows.length)return {status:'B_DAILY_READY_NOT_OBSERVED'};
    const row=rows[0];
    if(rows.length!==1||!identity.isPilotJobId(row.job_id,false)||!digest.test(row.proof_digest)||![0,1].includes(row.current_month)||
      (row.attempt_token!==null&&!identity.pilotUuid.test(row.attempt_token))||
      (row.dispatch_token!==null&&!identity.pilotUuid.test(row.dispatch_token))||
      (row.observation_digest!==null&&!digest.test(row.observation_digest)))fail('READBACK_REQUIRED');
    if(proofDigest&&proofDigest!==row.proof_digest)fail('PROOF_DRIFT');
    const jobSha256=hash(row.job_id);
    if(row.observation_digest)return {status:'B_DAILY_READY_RECORDED',jobSha256,bDailyReadySha256:row.observation_digest};
    if(row.current_month===0)return {status:'B_DAILY_READY_HISTORICAL_RECONCILE',jobSha256};
    if(row.dispatch_token)return {status:'B_DAILY_READY_NEEDS_OBSERVATION',jobSha256};
    if(row.attempt_token)return {status:'B_DAILY_READY_PREPARATION_RECORDED',jobSha256};
    return {status:'B_DAILY_READY_NOT_OBSERVED',jobSha256};
  };
  const retained=await read();
  if(phase==='B_DAILY_READY_READ'||retained.status==='B_DAILY_READY_RECORDED')return retained;
  if(mode==='DISPATCH'&&retained.status!=='B_DAILY_READY_NOT_OBSERVED')return retained;
  if(mode==='OBSERVE'&&retained.status!=='B_DAILY_READY_NEEDS_OBSERVATION')return retained;
  const [previous]=await d1(`SELECT g.grant_digest,
      CASE WHEN g.revoked_at IS NOT NULL THEN 'REVOKED' WHEN g.expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END state
    FROM serial_pilot_release_b_daily_ready_grants g
    JOIN serial_pilot_release_b_reservations b ON b.round_id=g.round_id
    WHERE b.round_id=? AND b.spreadsheet_id=? AND b.incident_fingerprint=? ORDER BY g.rowid DESC LIMIT 1`,scope);
  if(previous&&(!digest.test(previous.grant_digest)||!['PENDING','REVOKED','EXPIRED'].includes(previous.state)))fail('READBACK_REQUIRED');
  if(previous?.state==='PENDING')return {status:'B_DAILY_READY_APPROVAL_PENDING'};
  await verifyProfile(version,{ISSUE348_ROUND_B_DAILY_READY_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const workbookSha256=hash(book),attested=await getScope(),reader=attested.bDailyReadyReaderSha256;
  if(attested.workbookSha256!==workbookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(reader))
    fail('SCOPE_DRIFT');
  const args=[env.ORIGIN_FENCE_SHA256,...scope,proofDigest,mode,mode];
  const items=await d1(candidate,args);
  if(items.length!==1)fail('NOT_READY');
  const b=items[0],jobId=b.job_id,priorDigest=previous?.grant_digest??'';
  if(!identity.isPilotJobId(jobId,false)||!digest.test(b.owner_grant_digest)||!Number.isSafeInteger(b.source_revision)||
    (mode==='OBSERVE'&&(!identity.pilotUuid.test(b.attempt_token)||!identity.pilotUuid.test(b.dispatch_token)||!digest.test(b.request_digest))))
    fail('NOT_READY');
  const jobSha256=hash(jobId);
  const approvalSha256=hash(JSON.stringify(['malipang-348-b-daily-ready-approval-v1',mode,sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,
    fingerprint,env.ROUND_ID_SHA256,jobSha256,proofDigest,env.ORIGIN_FENCE_SHA256,b.owner_grant_digest,b.source_revision,
    b.ready_status,b.attempt_token,b.dispatch_token,b.request_digest,reader,priorDigest]));
  if(phase.startsWith('B_PREPARE_'))return {status:'B_DAILY_READY_PREPARED',jobSha256,approvalSha256};
  await requireOwnerApproval('Approved #348 B DAILY READY '+mode+' SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try{
    const issued=await d1(`INSERT INTO serial_pilot_release_b_daily_ready_grants
      (grant_digest,round_id,proof_digest,owner_grant_digest,worker_version,reader_digest,external_fence_digest,mode,
       attempt_token,approved_at,expires_at)
      SELECT ?,b.round_id,b.proof_digest,b.owner_grant_digest,?,?,?,?,b.attempt_token,${now},
        min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes'),?)
      FROM (${candidate}) b
      WHERE b.job_id=? AND b.owner_grant_digest=? AND b.source_revision=CAST(? AS INTEGER) AND b.ready_status=?
        AND COALESCE(b.attempt_token,'')=? AND COALESCE(b.dispatch_token,'')=? AND COALESCE(b.request_digest,'')=? AND ${now}<?
        AND COALESCE((SELECT grant_digest FROM serial_pilot_release_b_daily_ready_grants WHERE round_id=b.round_id
          ORDER BY rowid DESC LIMIT 1),'')=?
      RETURNING grant_digest`,[approvalSha256,version,reader,env.ORIGIN_FENCE_SHA256,mode,cutoff,...args,jobId,b.owner_grant_digest,
        b.source_revision,b.ready_status,b.attempt_token??'',b.dispatch_token??'',b.request_digest??'',cutoff,priorDigest]);
    if(issued.length!==1||issued[0].grant_digest!==approvalSha256)fail('READBACK_REQUIRED');
    const invoke=async action=>{
      await preflightWrite();
      const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'B_DAILY_READY',mode:action,jobId,
        selection:{roundId,grantDigest:approvalSha256,proofDigest,externalFenceDigest:env.ORIGIN_FENCE_SHA256}});
      if(!reply.ok||reply.body.servedVersion!==version||
        !['READY_RECORDED','READY_HISTORY','RECONCILE'].includes(reply.body.outcome))fail('READBACK_REQUIRED');
    };
    await invoke(mode);
    const original=await read();
    if(mode==='DISPATCH'&&original.status==='B_DAILY_READY_NEEDS_OBSERVATION'){
      await invoke('OBSERVE');
      return await read();
    }
    return original;
  }catch{
    fail('READBACK_REQUIRED');
  }
}
