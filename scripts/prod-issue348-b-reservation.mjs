import {createHash} from 'node:crypto';
import authority from '../dist/admin/serial-round-b-reservation.js';
import identity from '../dist/admin/serial-pilot-identity.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

import {bAdoptionApprovalDigest,bAdoptionIntegritySql,runBAdoption} from './prod-issue348-b-adoption.mjs';

export const bReservationPhases=['B_RESERVATION_READ','B_PREPARE_RESERVATION','B_RESERVE','B_RESERVE_ADOPT'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const fail=code=>{throw new Error('ISSUE348_B_'+code);};

function candidatePins(c){
  return [c.origin_job_id,c.origin_claim_token,c.preimage_digest,c.source_revision,c.expense_id,c.source_version,c.trace_id,
    c.posting_month,c.notice_sheet_id,c.notice_sheet_name,c.daily_sheet_id,c.daily_sheet_name,c.raw_sheet_id,c.raw_sheet_name,
    c.detail_sheet_id,c.detail_sheet_name];
}

export async function runBReservation(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const startingBoth=phase==='B_RESERVE_ADOPT';
  const adoptionReady=async()=>{
    try{return (await d1(`SELECT 1 AS ok WHERE ${bAdoptionIntegritySql}`))[0]?.ok===1;}
    catch{return false;}
  };
  const fingerprint=env.ORIGIN_FINGERPRINT,scope=[roundId,book,fingerprint];
  const read=async()=>{
    const rows=await d1(`SELECT b.job_id,b.provider_proof_digest FROM serial_pilot_release_b_reservations b
      JOIN serial_pilot_release_b_writer_grants g ON ${authority.retainedWriterGrant}
      WHERE b.round_id=? AND b.spreadsheet_id=? AND b.incident_fingerprint=?
        AND EXISTS(SELECT 1 FROM serial_pilot_release_b_grant_integrity) LIMIT 2`,scope);
    if(!rows.length)return null;
    const row=rows[0];
    if(rows.length!==1||!identity.isPilotJobId(row.job_id,false)||!digest.test(row.provider_proof_digest))fail('READBACK_REQUIRED');
    if((phase==='B_RESERVE'||startingBoth)&&row.provider_proof_digest!==env.ROUND_B_PROOF_SHA256)fail('PROOF_DRIFT');
    return {status:'B_RESERVED',bProofSha256:row.provider_proof_digest,jobSha256:hash(row.job_id)};
  };
  const original=await read();
  if(original)return original;
  const [previous]=await d1(`SELECT grant_digest,provider_proof_digest,job_id,
    CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED'
      WHEN expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now') THEN 'EXPIRED' ELSE 'PENDING' END state
    FROM serial_pilot_release_b_writer_grants WHERE round_id=? AND spreadsheet_id=? AND incident_fingerprint=?
      ORDER BY rowid DESC LIMIT 1`,scope);
  if(previous&&(!digest.test(previous.grant_digest)||!digest.test(previous.provider_proof_digest)||
    !identity.isPilotJobId(previous.job_id,false)||!['PENDING','EXPIRED','REVOKED'].includes(previous.state)))fail('READBACK_REQUIRED');
  if(phase==='B_RESERVATION_READ'||previous?.state==='PENDING'){
    if(!previous)return {status:'B_RESERVATION_NOT_OBSERVED'};
    return await read()??{status:'B_GRANT_'+previous.state,bProofSha256:previous.provider_proof_digest,jobSha256:hash(previous.job_id)};
  }

  await verifyProfile(version,{ISSUE348_ROUND_B_RESERVATION_ENABLED:'true',ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',
    ISSUE348_ROUND_READ_ENABLED:'true'});
  if(startingBoth&&!await adoptionReady())fail('ADOPTION_NOT_READY');
  const workbookSha256=hash(book),attested=await getScope();
  if(attested.workbookSha256!==workbookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256)fail('SCOPE_DRIFT');
  const members=await d1('SELECT job_id FROM serial_pilot_round_items WHERE round_id=? AND ordinal=0',[roundId]);
  const jobId=members[0]?.job_id;
  if(members.length!==1||!identity.isPilotJobId(jobId,false)||previous&&previous.job_id!==jobId)fail('NOT_READY');
  const candidates=await d1(authority.prepareReleaseBReservationSql,[...scope,jobId]);
  if(candidates.length!==1)fail('NOT_READY');
  const c=candidates[0],externalFenceDigest=env.ORIGIN_FENCE_SHA256;
  const base={roundId,fingerprint,jobId};
  const preview=await admin({action:'RUN_SCOPED_STAGE',stage:'B_RESERVE_PREPARE',mode:'OBSERVE',jobId,
    selection:{...base,externalFenceDigest}});
  const {proofDigest,noticeStyleDigest,writerDigest}=preview.body;
  if(!preview.ok||preview.body.ok!==true||preview.body.outcome!=='PREPARED'||preview.body.servedVersion!==version||
     ![proofDigest,noticeStyleDigest,writerDigest].every(value=>digest.test(value)))fail('NOT_READY');
  const expected=await authority.releaseBProviderProofDigest({roundId,book,fingerprint,originClaim:c.origin_claim_token,
    preimage:c.preimage_digest,revision:c.source_revision,jobId,expenseId:c.expense_id,sourceVersion:c.source_version,traceId:c.trace_id,
    postingMonth:c.posting_month,worker:version,writer:writerDigest,fenceDigest:externalFenceDigest,
    tabs:[[c.notice_sheet_id,c.notice_sheet_name],[c.daily_sheet_id,c.daily_sheet_name],[c.raw_sheet_id,c.raw_sheet_name],
      [c.detail_sheet_id,c.detail_sheet_name]],style:noticeStyleDigest});
  if(expected!==proofDigest)fail('PROOF_DRIFT');
  const priorDigest=previous?.grant_digest??'';
  const jobSha256=hash(jobId);
  const approvalSha256=hash(JSON.stringify(['malipang-348-b-reservation-approval-v1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,
    fingerprint,env.ROUND_ID_SHA256,jobSha256,externalFenceDigest,proofDigest,priorDigest]));
  const adoptionCtx={...ctx,env:{...env,ROUND_B_PROOF_SHA256:proofDigest}};
  const adoptionApprovalSha256=bAdoptionApprovalDigest(adoptionCtx,book,jobSha256,approvalSha256);
  if(phase==='B_PREPARE_RESERVATION')return {
    status:'B_RESERVATION_READY',bProofSha256:proofDigest,jobSha256,approvalSha256,
    ...(await adoptionReady()?{adoptionApprovalSha256}:{}),
  };
  if(proofDigest!==env.ROUND_B_PROOF_SHA256)fail('PROOF_DRIFT');
  await requireOwnerApproval('Approved #348 B reservation SHA-256: '+approvalSha256);
  if(startingBoth){
    if(env.ROUND_B_ADOPTION_APPROVAL_SHA256!==adoptionApprovalSha256)fail('APPROVAL_DRIFT');
    await requireOwnerApproval('Approved #348 B adoption SHA-256: '+adoptionApprovalSha256);
  }
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS;
  if(startingBoth&&cutoff-Date.now()<10*60*1000)fail('BACKUP_WINDOW_TOO_SHORT');
  const backupExpiresAt=new Date(cutoff).toISOString();
  try{
    const issued=await d1(`INSERT INTO serial_pilot_release_b_writer_grants
      (grant_digest,round_id,spreadsheet_id,incident_fingerprint,origin_job_id,origin_claim_token,preimage_digest,source_revision,
       job_id,expense_id,source_version,trace_id,posting_month,worker_version,notice_sheet_id,notice_sheet_name,daily_sheet_id,daily_sheet_name,
       raw_sheet_id,raw_sheet_name,detail_sheet_id,detail_sheet_name,writer_digest,external_fence_digest,provider_proof_digest,
       notice_style_digest,approved_at,expires_at)
      SELECT ?,?,?,?,c.origin_job_id,c.origin_claim_token,c.preimage_digest,c.source_revision,
        ?,c.expense_id,c.source_version,c.trace_id,c.posting_month,?,c.notice_sheet_id,c.notice_sheet_name,c.daily_sheet_id,c.daily_sheet_name,
        c.raw_sheet_id,c.raw_sheet_name,c.detail_sheet_id,c.detail_sheet_name,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),
        min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes'),?)
      FROM (${authority.prepareReleaseBReservationSql}) c
      WHERE json_array(c.origin_job_id,c.origin_claim_token,c.preimage_digest,c.source_revision,c.expense_id,c.source_version,c.trace_id,
        c.posting_month,c.notice_sheet_id,c.notice_sheet_name,c.daily_sheet_id,c.daily_sheet_name,c.raw_sheet_id,c.raw_sheet_name,
        c.detail_sheet_id,c.detail_sheet_name)=?
        AND COALESCE((SELECT g.grant_digest FROM serial_pilot_release_b_writer_grants g WHERE g.round_id=?
          ORDER BY g.rowid DESC LIMIT 1),'')=?
        AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_writer_grants g WHERE g.round_id=?
          AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<?
        ${startingBoth?`AND ${bAdoptionIntegritySql} AND strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes')<=?`:''}
      RETURNING grant_digest`,[approvalSha256,...scope,jobId,version,writerDigest,externalFenceDigest,proofDigest,
        noticeStyleDigest,backupExpiresAt,...scope,jobId,JSON.stringify(candidatePins(c)),roundId,priorDigest,roundId,backupExpiresAt,
        ...(startingBoth?[backupExpiresAt]:[])]);
    if(issued.length!==1||issued[0].grant_digest!==approvalSha256)fail('READBACK_REQUIRED');
    await preflightWrite();
    const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'B_RESERVE',mode:'RUN',jobId,
      selection:{...base,grantDigest:approvalSha256,proofDigest}});
    const receipt=reply.body.receipt,retained=await read();
    if(!reply.ok||reply.body.ok!==true||reply.body.outcome!=='RESERVED'||reply.body.servedVersion!==version||
       receipt?.roundId!==roundId||receipt.jobId!==jobId||receipt.reservedByVersion!==version||
       !retained||retained.bProofSha256!==proofDigest||retained.jobSha256!==jobSha256)fail('READBACK_REQUIRED');
    return retained;
  }catch{
    fail('READBACK_REQUIRED');
  }
}


export async function runBReserveAndAdopt(ctx,round){
  const reserved=await runBReservation(ctx,round);
  if(reserved.status!=='B_RESERVED')return reserved;
  return runBAdoption({...ctx,phase:'B_ADOPT'},round);
}
