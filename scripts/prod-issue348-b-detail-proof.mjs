import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import authority from '../dist/sheets/release-b-daily-proof.js';
import proof from '../dist/sheets/release-b-detail-proof.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const bDetailProofPhases=['B_DETAIL_PROOF_READ','B_PREPARE_DETAIL_PROOF','B_OBSERVE_DETAIL_PROOF'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const fail=code=>{throw Error('ISSUE348_B_DETAIL_PROOF_'+code);};
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const pins=`p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=? AND p.stage_index=CAST(? AS INTEGER)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_integrity)`;
const candidate=`SELECT p.job_id,p.owner_grant_digest,p.item_id,p.plan_digest,p.pause_digest,p.source_revision,p.source_digest,
    p.operation_token,p.lease_token,p.ledger_prepare_token,p.ledger_dispatch_token,p.ledger_started_at,p.ledger_request_digest,p.grant_digest
  FROM serial_pilot_release_b_detail_proof_scope p
  JOIN serial_pilot_release_b_detail_ledger_grants writer ON writer.grant_digest=p.grant_digest AND writer.external_fence_digest=?
  WHERE ${pins} AND p.ledger_request_digest=? AND p.ledger_state='IN_FLIGHT'
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proofs r WHERE r.operation_token=p.operation_token)`;

export async function runBDetailProof(ctx,round){
  const {phase,sha,version,databaseId,env,d1,DB,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fingerprint=env.ORIGIN_FINGERPRINT,ordinal=env.ROUND_B_DETAIL_STAGE_INDEX||'1';
  const stageIndex=Number(ordinal),requestDigest=env.ROUND_B_DETAIL_REQUEST_SHA256;
  if(!/^[1-9][0-9]{0,2}$/.test(ordinal)||stageIndex>500)fail('STAGE_PIN_REQUIRED');
  const scope=[roundId,book,fingerprint,stageIndex];
  const original=await d1(`SELECT 1 AS ok FROM serial_pilot_release_b_daily_dispatches b
    WHERE b.round_id=? AND ${authority.protectedBDailySpend}`,[roundId]);
  if(original.length!==1||original[0].ok!==1)return {status:'B_DETAIL_PROOF_NOT_OBSERVED'};
  const select=(row,grantDigest,externalFenceDigest)=>({roundId,fingerprint,jobId:row.job_id,pauseDigest:row.pause_digest,
    planDigest:row.plan_digest,operationToken:row.operation_token,leaseToken:row.lease_token,grantDigest,externalFenceDigest,
    prepareToken:row.ledger_prepare_token,dispatchToken:row.ledger_dispatch_token,requestDigest:row.ledger_request_digest});
  const read=async()=>{
    const rows=await d1(`SELECT p.job_id,p.operation_token,p.lease_token,p.plan_digest,p.pause_digest,p.ledger_prepare_token,
        p.ledger_dispatch_token,p.ledger_request_digest,r.grant_digest,g.external_fence_digest
      FROM serial_pilot_release_b_detail_proof_spent p
      JOIN serial_pilot_release_b_detail_proofs r ON r.operation_token=p.operation_token AND r.round_id=p.round_id
        AND r.stage_index=p.stage_index AND r.item_id=p.item_id
      JOIN serial_pilot_release_b_detail_proof_grants g ON g.grant_digest=r.grant_digest AND g.operation_token=r.operation_token
      WHERE ${pins} LIMIT 2`,scope);
    if(!rows.length)return {status:'B_DETAIL_PROOF_NOT_OBSERVED',bDetailStageIndex:stageIndex};
    const row=rows[0];
    if(rows.length!==1)fail('READBACK_REQUIRED');
    if(requestDigest&&requestDigest!==row.ledger_request_digest)fail('REQUEST_DRIFT');
    const receipt=await proof.readReleaseBDetailProof({DB,GOOGLE_SPREADSHEET_ID:book,
      CF_VERSION_METADATA:{id:version},ISSUE348_ROUND_READ_ENABLED:'true',APP_ENV:'production'},
      select(row,row.grant_digest,row.external_fence_digest),version);
    if(receipt.outcome!=='PROOF_RECORDED'||receipt.stageIndex!==stageIndex||!digest.test(receipt.proofDigest))
      fail('READBACK_REQUIRED');
    return {status:'B_DETAIL_VERIFIED',jobSha256:hash(row.job_id),bDetailStageIndex:stageIndex,bDetailProofSha256:receipt.proofDigest,
      grant:row.grant_digest,recordedBy:receipt.verifiedByVersion};
  };
  const {grant:_grant,recordedBy:_recordedBy,...retained}=await read();
  if(phase==='B_DETAIL_PROOF_READ'||retained.status==='B_DETAIL_VERIFIED')return retained;
  const [previous]=await d1(`SELECT g.grant_digest,
      CASE WHEN g.revoked_at IS NOT NULL THEN 'REVOKED' WHEN g.expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END state
    FROM serial_pilot_release_b_detail_proof_grants g JOIN serial_pilot_release_b_detail_proof_spent p
      ON p.operation_token=g.operation_token AND p.round_id=g.round_id AND p.stage_index=g.stage_index
    WHERE ${pins} ORDER BY g.rowid DESC LIMIT 1`,scope);
  if(previous&&(!digest.test(previous.grant_digest)||!['PENDING','REVOKED','EXPIRED'].includes(previous.state)))fail('READBACK_REQUIRED');
  if(previous?.state==='PENDING')return {status:'B_DETAIL_PROOF_APPROVAL_PENDING',bDetailStageIndex:stageIndex};
  await verifyProfile(version,{ISSUE348_ROUND_B_DETAIL_PROOF_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const attested=await getScope(),workbookSha256=hash(book),reader=attested.bDetailProofReaderSha256;
  if(attested.workbookSha256!==workbookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(reader))
    fail('SCOPE_DRIFT');
  const args=[env.ORIGIN_FENCE_SHA256,...scope,requestDigest];
  const rows=await d1(candidate,args),row=rows[0];
  if(rows.length!==1||!identity.isPilotJobId(row.job_id,false)||!Number.isSafeInteger(row.source_revision)||
    ![row.owner_grant_digest,row.source_digest,row.plan_digest,row.pause_digest,row.grant_digest].every(value=>digest.test(value))||
    ![row.operation_token,row.lease_token,row.ledger_prepare_token,row.ledger_dispatch_token].every(token=>identity.pilotUuid.test(token))||
    !/^item_[A-Za-z0-9_-]{1,128}$/.test(row.item_id))fail('NOT_READY');
  const jobId=row.job_id,jobSha256=hash(jobId),priorDigest=previous?.grant_digest??'';
  const approvalSha256=hash(JSON.stringify(['malipang-348-b-detail-proof-approval-v1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,
    env.ORIGIN_FENCE_SHA256,fingerprint,env.ROUND_ID_SHA256,jobSha256,reader,stageIndex,hash(row.item_id),requestDigest,
    row.grant_digest,row.plan_digest,row.pause_digest,row.owner_grant_digest,row.source_revision,row.source_digest,
    row.operation_token,row.lease_token,row.ledger_prepare_token,row.ledger_dispatch_token,row.ledger_started_at,priorDigest]));
  if(phase==='B_PREPARE_DETAIL_PROOF')return {status:'B_DETAIL_PROOF_PREPARED',jobSha256,bDetailStageIndex:stageIndex,approvalSha256};
  await requireOwnerApproval('Approved #348 B DETAIL proof SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try{
    const current=await d1(candidate,args);
    if(current.length!==1||Object.keys(row).some(key=>row[key]!==current[0][key]))fail('SCOPE_DRIFT');
    const inserted=await d1(`INSERT INTO serial_pilot_release_b_detail_proof_grants
      (grant_digest,operation_token,round_id,owner_grant_digest,stage_index,lease_token,plan_digest,pause_digest,
       prepare_token,dispatch_token,request_digest,worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
      SELECT ?,s.operation_token,p.round_id,?,p.stage_index,prior.lease_token,prior.plan_digest,prior.observation_digest,
        s.prepare_token,s.dispatch_token,s.request_digest,?,?,?,${now},min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'),?)
      FROM serial_pilot_release_b_detail_ledger_spends s
      JOIN serial_pilot_release_b_detail_ledger_preparations p ON p.operation_token=s.operation_token AND p.prepare_token=s.prepare_token
        AND p.request_digest=s.request_digest AND p.grant_digest=?
      JOIN serial_pilot_release_b_detail_pause_results prior ON prior.operation_token=p.operation_token AND prior.round_id=p.round_id
        AND prior.stage_index=p.stage_index AND prior.lease_token=? AND prior.plan_digest=? AND prior.observation_digest=?
      WHERE p.round_id=? AND p.stage_index=CAST(? AS INTEGER) AND s.operation_token=? AND s.prepare_token=?
        AND s.dispatch_token=? AND s.request_digest=? AND s.started_at=? AND ${now}<?
        AND COALESCE((SELECT grant_digest FROM serial_pilot_release_b_detail_proof_grants WHERE operation_token=s.operation_token
          ORDER BY rowid DESC LIMIT 1),'')=?
      RETURNING grant_digest`,[approvalSha256,row.owner_grant_digest,version,reader,env.ORIGIN_FENCE_SHA256,cutoff,
        row.grant_digest,row.lease_token,row.plan_digest,row.pause_digest,roundId,stageIndex,row.operation_token,row.ledger_prepare_token,
        row.ledger_dispatch_token,requestDigest,row.ledger_started_at,cutoff,priorDigest]);
    if(inserted.length!==1||inserted[0].grant_digest!==approvalSha256)fail('READBACK_REQUIRED');
    await preflightWrite();
    const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'B_DETAIL_PROOF',mode:'OBSERVE',jobId,
      selection:select(row,approvalSha256,env.ORIGIN_FENCE_SHA256)});
    const recorded=reply.body.outcome==='PROOF_RECORDED'&&reply.body.stage==='DETAIL'&&reply.body.stageIndex===stageIndex&&
      reply.body.itemId===row.item_id;
    if(!reply.ok||reply.body.servedVersion!==version||(!recorded&&reply.body.outcome!=='RECONCILE'))fail('READBACK_REQUIRED');
    const {grant,recordedBy,...result}=await read();
    if(result.status==='B_DETAIL_VERIFIED'&&(grant!==approvalSha256||recordedBy!==version)||
      recorded&&result.status!=='B_DETAIL_VERIFIED')fail('READBACK_REQUIRED');
    return result;
  }catch{
    fail('READBACK_REQUIRED');
  }
}
