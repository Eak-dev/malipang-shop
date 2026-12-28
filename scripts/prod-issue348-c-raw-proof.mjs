import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import ledger from '../dist/sheets/release-c-raw-ledger.js';
import proof from '../dist/sheets/release-c-raw-proof.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const cRawProofPhases=['C_RAW_PROOF_READ','C_PREPARE_RAW_PROOF','C_OBSERVE_RAW_PROOF'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const fail=reason=>{throw Error('ISSUE348_C_RAW_PROOF_'+reason);};
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const month="strftime('%Y-%m','now','+7 hours')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_proof_integrity)';

export async function runCRawProof(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const source=env.ORIGIN_FINGERPRINT,pin=env.ROUND_C_RAW_REQUEST_SHA256,fence=env.ORIGIN_FENCE_SHA256;
  if(!cRawProofPhases.includes(phase))fail('PHASE_INVALID');
  if((phase!=='C_RAW_PROOF_READ'||pin)&&!digest.test(pin))fail('REQUEST_REQUIRED');
  const DB=ctx.DB??{prepare:sql=>({bind:(...args)=>({first:async()=>(await d1(sql,args))[0]??null})})};
  const originArgs=row=>[roundId,row.c_job_id,row.raw_pause_digest,row.raw_operation_token,row.raw_lease_token,
    row.ledger_prepare_token,row.ledger_dispatch_token,row.ledger_request_digest,row.ledger_fence];

  // A dispatch is a single-use spend, not evidence of provider success. Retain
  // that exact request for inspection even after the job lease or Worker changes.
  const rows=await d1(`WITH original AS MATERIALIZED (
      SELECT s.*,s.posting_month=${month} AS same_month,
        CASE WHEN s.ledger_grant_revoked_at<=${now} OR s.ledger_grant_expires_at<=${now} THEN 1 ELSE 0 END AS retired
      FROM serial_pilot_release_c_raw_ledger_spent s
      WHERE s.round_id=? AND s.spreadsheet_id=? AND s.incident_fingerprint=? AND ${integrity} LIMIT 2)
    SELECT * FROM original`,[roundId,book,source]);
  if(!rows.length){
    if(phase!=='C_RAW_PROOF_READ'||(await d1('SELECT 1 FROM serial_pilot_release_c_raw_ledger_spends WHERE round_id=?',[roundId])).length)
      fail('NOT_READY');
    return {status:'C_RAW_PROOF_NOT_OBSERVED'};
  }
  const p=rows[0];
  if(rows.length!==1||p.round_id!==roundId||p.spreadsheet_id!==book||p.incident_fingerprint!==source||
    !identity.isPilotJobId(p.c_job_id,false)||![p.raw_operation_token,p.raw_lease_token,p.ledger_prepare_token,p.ledger_dispatch_token]
      .every(value=>identity.pilotUuid.test(value))||p.raw_operation_token===p.raw_lease_token||
    ![p.ledger_request_digest,p.ledger_grant_digest,p.ledger_fence,p.raw_pause_digest,p.raw_receipt_digest,p.c_ready_digest,
      p.c_source_digest,p.grid_digest,p.ledger_before_digest,p.ledger_payload_digest].every(value=>digest.test(value))||
    ![p.c_source_revision,p.ledger_journal_rowid,p.raw_pacing_admitted_ms,p.raw_pacing_total_admissions].every(Number.isSafeInteger)||
    ![0,1].includes(p.same_month)||![0,1].includes(p.retired)||typeof p.request_body!=='string'||p.request_body.length>250000||
    !['IN_FLIGHT','VERIFIED'].includes(p.ledger_state))fail('READBACK_REQUIRED');
  if(pin&&pin!==p.ledger_request_digest)fail('REQUEST_DRIFT');
  if(fence&&fence!==p.ledger_fence)fail('FENCE_DRIFT');
  const lineage=await d1(proof.protectedCRawProofLineage,originArgs(p));
  if(lineage.length!==1||lineage[0].ok!==1)fail('LINEAGE_REQUIRED');
  if(await ledger.releaseCRawLedgerRequestDigest(book,p,p.request_body)!==p.ledger_request_digest)fail('REQUEST_DRIFT');
  const predecessor=await proof.loadReleaseCRawProofPause(DB,book,p,true);
  if(!predecessor||[predecessor.raw_fence,predecessor.raw_pause_dispatch_fence,predecessor.raw_pause_observer_fence,
      predecessor.c_ready_dispatch_fence,predecessor.c_ready_observer_fence].some(value=>value!==p.ledger_fence))fail('FENCE_DRIFT');
  const jobId=p.c_job_id,cJobSha256=hash(jobId);
  const selection={roundId,cJobId:jobId,pauseDigest:p.raw_pause_digest,operationToken:p.raw_operation_token,
    leaseToken:p.raw_lease_token,prepareToken:p.ledger_prepare_token,dispatchToken:p.ledger_dispatch_token,
    requestDigest:p.ledger_request_digest,externalFenceDigest:p.ledger_fence};
  const read=async expected=>{
    const sealed=await d1(`SELECT grant_digest,proof_digest FROM serial_pilot_release_c_raw_proofs
      WHERE round_id=? LIMIT 2`,[roundId]);
    if(!sealed.length)return null;
    const seal=sealed[0];
    if(sealed.length!==1||![seal.grant_digest,seal.proof_digest].every(value=>digest.test(value)))fail('READBACK_REQUIRED');
    const rows=await d1(`SELECT r.* FROM serial_pilot_release_c_raw_proof_positive r
      WHERE r.round_id=? AND r.spreadsheet_id=? AND r.c_job_id=? AND r.raw_proof_grant_digest=?
        AND r.raw_proof_digest=? AND r.raw_proof_fence=? AND r.ledger_request_digest=? AND ${integrity} LIMIT 2`,
      [roundId,book,jobId,seal.grant_digest,seal.proof_digest,p.ledger_fence,p.ledger_request_digest]);
    const r=rows[0];
    if(rows.length!==1||r.ledger_journal_rowid!==p.ledger_journal_rowid||r.raw_receipt_digest!==p.raw_receipt_digest||
      r.c_ready_digest!==p.c_ready_digest||r.c_source_digest!==p.c_source_digest||r.ledger_started_at!==p.ledger_started_at||
      expected&&(seal.grant_digest!==expected.grantDigest||r.raw_proof_worker!==version||r.raw_proof_reader!==expected.reader)||
      !await proof.verifyReleaseCRawProofEvidence(book,{...selection,grantDigest:seal.grant_digest},r))fail('READBACK_REQUIRED');
    return {status:'C_RAW_VERIFIED',cJobSha256,cRawProofSha256:seal.proof_digest};
  };
  const sealed=await read();
  if(sealed)return sealed;
  if(p.ledger_state!=='IN_FLIGHT')fail('READBACK_REQUIRED');
  if(phase==='C_RAW_PROOF_READ')return {status:'C_RAW_PROOF_NOT_OBSERVED',cJobSha256};
  if(p.same_month!==1)return {status:'C_RAW_PROOF_HISTORICAL_RECONCILE',cJobSha256};
  if(!p.retired)return {status:'C_RAW_PROOF_WRITER_PENDING',cJobSha256};
  if(p.ledger_fence!==fence)fail('FENCE_DRIFT');
  const previous=await d1(`SELECT grant_digest,CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED'
      WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END state
    FROM serial_pilot_release_c_raw_proof_grants WHERE round_id=? ORDER BY rowid DESC LIMIT 1`,[roundId]);
  const prior=previous[0];
  if(previous.length>1||prior&&(!digest.test(prior.grant_digest)||!['PENDING','REVOKED','EXPIRED'].includes(prior.state)))
    fail('READBACK_REQUIRED');
  if(prior?.state==='PENDING')return {status:'C_RAW_PROOF_APPROVAL_PENDING',cJobSha256};
  const live=async()=>{
    const matches=await d1(`WITH live AS MATERIALIZED (
      SELECT 1 AS ok FROM serial_pilot_release_c_raw_proof_scope q WHERE q.round_id=? AND q.spreadsheet_id=?
        AND q.c_job_id=? AND q.raw_operation_token=? AND q.raw_lease_token=? AND q.raw_pause_digest=?
        AND q.raw_receipt_digest=? AND q.ledger_prepare_token=? AND q.ledger_dispatch_token=? AND q.ledger_request_digest=?
        AND q.c_source_digest=? AND q.c_ready_digest=? AND q.ledger_journal_rowid=CAST(? AS INTEGER)
        AND q.ledger_started_at=? AND q.posting_month=${month} AND ${integrity} LIMIT 2)
      SELECT ok FROM live`,[roundId,book,jobId,p.raw_operation_token,p.raw_lease_token,p.raw_pause_digest,p.raw_receipt_digest,
      p.ledger_prepare_token,p.ledger_dispatch_token,pin,p.c_source_digest,p.c_ready_digest,p.ledger_journal_rowid,p.ledger_started_at]);
    if(matches.length!==1||matches[0].ok!==1)fail('NOT_READY');
  };
  await live();
  await verifyProfile(version,{ISSUE348_ROUND_C_RAW_PROOF_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const attested=await getScope(),workbookSha256=hash(book),reader=attested.cRawProofReaderSha256;
  if(attested.workbookSha256!==workbookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(reader))
    fail('SCOPE_DRIFT');
  const latest=prior?.grant_digest??'';
  const approvalSha256=hash(JSON.stringify(['malipang-348-c-raw-proof-approval-v1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,fence,
    source,env.ROUND_ID_SHA256,cJobSha256,reader,p.raw_receipt_digest,p.c_ready_digest,p.c_epoch_id,p.c_source_revision,
    p.c_source_digest,p.raw_operation_token,p.raw_lease_token,p.raw_lease_until,p.raw_pause_digest,p.raw_pause_verified_at,
    p.ledger_grant_digest,p.ledger_prepare_token,p.ledger_dispatch_token,pin,p.ledger_started_at,p.ledger_journal_rowid,
    p.posting_month,p.ledger_before_digest,p.grid_digest,p.ledger_payload_digest,latest]));
  if(phase==='C_PREPARE_RAW_PROOF')return {status:'C_RAW_PROOF_PREPARED',cJobSha256,approvalSha256};
  await requireOwnerApproval('Approved #348 C RAW proof SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  let reported;
  try{
    await live();
    const inserted=await d1(`INSERT INTO serial_pilot_release_c_raw_proof_grants
      (grant_digest,round_id,raw_pause_digest,raw_operation_token,raw_lease_token,prepare_token,dispatch_token,request_digest,
       worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
      SELECT ?,s.round_id,?,d.raw_operation_token,d.raw_lease_token,d.prepare_token,s.dispatch_token,s.request_digest,
        ?,?,?,${now},min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'),?)
      FROM serial_pilot_release_c_raw_ledger_spends s
      JOIN serial_pilot_release_c_raw_ledger_preparations d ON d.round_id=s.round_id AND d.prepare_token=s.prepare_token
        AND d.request_digest=s.request_digest AND d.grant_digest=? AND d.prepared_at=?
      WHERE s.round_id=? AND s.prepare_token=? AND s.dispatch_token=? AND s.request_digest=? AND s.started_at=?
        AND d.raw_operation_token=? AND d.raw_lease_token=? AND ${now}<? AND ${month}=?
        AND EXISTS(${proof.protectedCRawProofLineage} ${proof.protectedCRawProofRetired})
        AND COALESCE((SELECT grant_digest FROM serial_pilot_release_c_raw_proof_grants prior
          WHERE prior.round_id=s.round_id ORDER BY rowid DESC LIMIT 1),'')=?
      RETURNING grant_digest,expires_at`,[approvalSha256,p.raw_pause_digest,version,reader,fence,cutoff,p.ledger_grant_digest,
        p.ledger_prepared_at,roundId,p.ledger_prepare_token,p.ledger_dispatch_token,pin,p.ledger_started_at,p.raw_operation_token,
        p.raw_lease_token,cutoff,p.posting_month,...originArgs(p),latest]);
    const row=inserted[0],deadline=Date.parse(row?.expires_at);
    if(inserted.length!==1||row.grant_digest!==approvalSha256||!Number.isFinite(deadline)||row.expires_at>cutoff)fail('READBACK_REQUIRED');
    await preflightWrite();
    if(!historicalBackupFresh(backupCreatedAt)||Date.now()>=deadline)fail('BACKUP_EXPIRED');
    await live();
    const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'C_RAW_PROOF',mode:'OBSERVE',jobId,selection:{...selection,grantDigest:approvalSha256}});
    if(reply.ok&&reply.body.servedVersion===version&&reply.body.outcome==='C_RAW_VERIFIED'&&
      reply.body.stage==='EXPENSE_RAW'&&reply.body.successorJobId===jobId&&digest.test(reply.body.proofDigest))reported=reply.body.proofDigest;
  }catch{ /* Loss after commit can be resolved by only this grant's original D1 receipt. */ }
  const result=await read({grantDigest:approvalSha256,reader});
  if(reported&&reported!==result?.cRawProofSha256)fail('READBACK_REQUIRED');
  if(!result)fail('READBACK_REQUIRED');
  return result;
}
