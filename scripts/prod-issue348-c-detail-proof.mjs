import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import ledger from '../dist/sheets/release-c-detail-ledger.js';
import proof from '../dist/sheets/release-c-detail-proof.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const cDetailProofPhases=['C_DETAIL_PROOF_READ','C_PREPARE_DETAIL_PROOF','C_OBSERVE_DETAIL_PROOF'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const fail=reason=>{throw Error('ISSUE348_C_DETAIL_PROOF_'+reason);};
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const month="strftime('%Y-%m','now','+7 hours')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_proof_integrity)';

// Keep the operator readback below D1's column limit as predecessor views grow.
const evidence=(alias,extra)=>[
  'spreadsheet_id','round_id','c_job_id','c_expense_id','c_epoch_id','c_source_revision','c_source_digest','receipt_digest','plan_digest','plan_json',
  'ready_digest','raw_proof_digest','operation_token','lease_token','stage_index','first_item_id','detail_pause_digest','detail_pause_stamp',
  'admitted_at','pacing_total_admissions','detail_sheet_id','detail_sheet_name','ledger_target_row','ledger_before_rows',
  'ledger_write_mode','ledger_marker','ledger_reservation_marker','ledger_before_digest','ledger_payload_digest','grid_digest','request_body',
  'ledger_marker_rowid','ledger_evidence_rowid','ledger_journal_rowid','ledger_entity_id','ledger_prepare_token','ledger_dispatch_token',
  'ledger_request_digest','ledger_started_at','origin_notice_identity','notice_style_digest',...extra,
].map(field=>alias+'.'+field).join(',');
const spentFields=evidence('s',['incident_fingerprint','posting_month','lease_until','ledger_grant_digest','ledger_fence',
  'ledger_prepared_at','ledger_state']);
const positiveFields=evidence('r',['detail_proof_grant_digest','detail_proof_worker','detail_proof_reader','detail_proof_fence',
  'detail_preimage_digest','detail_proof_digest','detail_proof_verified_at']);

export async function runCDetailProof(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const source=env.ORIGIN_FINGERPRINT,pin=env.ROUND_C_DETAIL_REQUEST_SHA256,fence=env.ORIGIN_FENCE_SHA256;
  const reading=phase==='C_DETAIL_PROOF_READ';
  if(!cDetailProofPhases.includes(phase))fail('PHASE_INVALID');
  if((env.ROUND_C_DETAIL_STAGE_INDEX??'1')!=='1')fail('STAGE_REQUIRED');
  if((!reading||pin)&&!digest.test(pin))fail('REQUEST_REQUIRED');
  const db=ctx.DB??{prepare:sql=>({bind:(...args)=>({first:async()=>(await d1(sql,args))[0]??null})})};

  // Only the original operation's single-use spend can be observed, even after a replacement.
  const rows=await d1(`WITH original AS MATERIALIZED (
    SELECT ${spentFields},s.posting_month=${month} AS same_month,
      CASE WHEN s.ledger_grant_revoked_at<=${now} OR s.ledger_grant_expires_at<=${now} THEN 1 ELSE 0 END AS retired
    FROM serial_pilot_release_c_detail_ledger_spent s
    WHERE s.round_id=? AND s.spreadsheet_id=? AND s.incident_fingerprint=? AND s.stage_index=1 AND ${integrity} LIMIT 2)
    SELECT * FROM original`,[roundId,book,source]);
  if(!rows.length){
    if(!reading||(await d1(`SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d
      JOIN serial_pilot_release_c_detail_ledger_spends s ON s.operation_token=d.operation_token WHERE d.round_id=?`,[roundId])).length)
      fail('NOT_READY');
    return {status:'C_DETAIL_PROOF_NOT_OBSERVED'};
  }
  const p=rows[0];
  if(rows.length!==1||p.round_id!==roundId||p.spreadsheet_id!==book||p.incident_fingerprint!==source||p.stage_index!==1||
    !identity.isPilotJobId(p.c_job_id,false)||!/^item_[a-zA-Z0-9_-]{1,128}$/.test(p.first_item_id)||
    ![p.operation_token,p.lease_token,p.ledger_prepare_token,p.ledger_dispatch_token].every(value=>identity.pilotUuid.test(value))||
    new Set([p.operation_token,p.lease_token,p.ledger_prepare_token,p.ledger_dispatch_token]).size!==4||
    ![p.receipt_digest,p.plan_digest,p.detail_pause_digest,p.ready_digest,p.raw_proof_digest,p.c_source_digest,p.ledger_fence,
      p.ledger_grant_digest,p.ledger_request_digest,p.grid_digest,p.ledger_before_digest,p.ledger_payload_digest].every(value=>digest.test(value))||
    ![p.c_source_revision,p.ledger_journal_rowid].every(Number.isSafeInteger)||![0,1].includes(p.same_month)||![0,1].includes(p.retired)||
    typeof p.request_body!=='string'||p.request_body.length>120000||!['IN_FLIGHT','VERIFIED'].includes(p.ledger_state))fail('READBACK_REQUIRED');
  if(pin&&pin!==p.ledger_request_digest||
    await ledger.releaseCDetailLedgerRequestDigest(book,p,p.request_body)!==p.ledger_request_digest)fail('REQUEST_DRIFT');
  if(fence&&fence!==p.ledger_fence)fail('FENCE_DRIFT');
  const jobId=p.c_job_id,cJobSha256=hash(jobId),operation=p.operation_token;
  const selection={roundId,cJobId:jobId,receiptDigest:p.receipt_digest,planDigest:p.plan_digest,pauseDigest:p.detail_pause_digest,
    operationToken:operation,leaseToken:p.lease_token,stageIndex:1,itemId:p.first_item_id,prepareToken:p.ledger_prepare_token,
    dispatchToken:p.ledger_dispatch_token,requestDigest:p.ledger_request_digest,externalFenceDigest:p.ledger_fence};
  const lineage=async live=>{
    const origin=await proof.loadCDetailProofOrigin(db,book,selection,p,live);
    if(!origin||(await d1(origin.sql,origin.args))[0]?.ok!==1)fail('LINEAGE_REQUIRED');
    return origin;
  };
  await lineage(false);
  const read=async expected=>{
    const sealed=await d1(`SELECT grant_digest,proof_digest FROM serial_pilot_release_c_detail_proofs
      WHERE operation_token=? LIMIT 2`,[operation]);
    if(!sealed.length)return null;
    const seal=sealed[0];
    if(sealed.length!==1||![seal.grant_digest,seal.proof_digest].every(value=>digest.test(value)))fail('READBACK_REQUIRED');
    const matches=await d1(`SELECT ${positiveFields} FROM serial_pilot_release_c_detail_proof_positive r
      WHERE r.round_id=? AND r.spreadsheet_id=? AND r.operation_token=? AND r.detail_proof_grant_digest=?
        AND r.detail_proof_digest=? AND r.detail_proof_fence=? AND r.ledger_request_digest=? AND ${integrity} LIMIT 2`,
      [roundId,book,operation,seal.grant_digest,seal.proof_digest,p.ledger_fence,p.ledger_request_digest]);
    const r=matches[0];
    if(matches.length!==1||r.detail_proof_digest!==seal.proof_digest||r.ledger_journal_rowid!==p.ledger_journal_rowid||
      r.ledger_started_at!==p.ledger_started_at||r.c_source_digest!==p.c_source_digest||r.ready_digest!==p.ready_digest||
      expected&&(seal.grant_digest!==expected.grantDigest||r.detail_proof_worker!==version||r.detail_proof_reader!==expected.reader)||
      !await proof.verifyReleaseCDetailProofEvidence(book,{...selection,grantDigest:seal.grant_digest},r))fail('READBACK_REQUIRED');
    return {status:'C_DETAIL_VERIFIED',cJobSha256,cDetailStageIndex:1,cDetailProofSha256:seal.proof_digest};
  };
  const sealed=await read();
  if(sealed)return sealed;
  if(p.ledger_state!=='IN_FLIGHT')fail('READBACK_REQUIRED');
  if(reading)return {status:'C_DETAIL_PROOF_NOT_OBSERVED',cJobSha256};
  if(p.same_month!==1)return {status:'C_DETAIL_PROOF_HISTORICAL_RECONCILE',cJobSha256};
  if(!p.retired)return {status:'C_DETAIL_PROOF_WRITER_PENDING',cJobSha256};
  if(fence!==p.ledger_fence)fail('FENCE_DRIFT');
  const previous=await d1(`SELECT grant_digest,CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED'
      WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END state
    FROM serial_pilot_release_c_detail_proof_grants WHERE operation_token=? ORDER BY rowid DESC LIMIT 1`,[operation]);
  const prior=previous[0];
  if(previous.length>1||prior&&(!digest.test(prior.grant_digest)||!['PENDING','REVOKED','EXPIRED'].includes(prior.state)))
    fail('READBACK_REQUIRED');
  if(prior?.state==='PENDING')return {status:'C_DETAIL_PROOF_APPROVAL_PENDING',cJobSha256};
  const origin=await lineage(true);
  const live=async()=>{
    const matches=await d1(`WITH live AS MATERIALIZED (
      SELECT 1 AS ok FROM serial_pilot_release_c_detail_proof_scope q WHERE q.round_id=? AND q.spreadsheet_id=?
        AND q.c_job_id=? AND q.operation_token=? AND q.lease_token=? AND q.receipt_digest=? AND q.plan_digest=?
        AND q.detail_pause_digest=? AND q.stage_index=1 AND q.first_item_id=? AND q.ledger_prepare_token=?
        AND q.ledger_dispatch_token=? AND q.ledger_request_digest=? AND q.ledger_journal_rowid=CAST(? AS INTEGER)
        AND q.ledger_started_at=? AND q.posting_month=${month} AND ${integrity} LIMIT 2)
      SELECT ok FROM live`,[roundId,book,jobId,operation,p.lease_token,p.receipt_digest,p.plan_digest,p.detail_pause_digest,
      p.first_item_id,p.ledger_prepare_token,p.ledger_dispatch_token,pin,p.ledger_journal_rowid,p.ledger_started_at]);
    if(matches.length!==1||matches[0].ok!==1)fail('NOT_READY');
  };
  await live();
  await verifyProfile(version,{ISSUE348_ROUND_C_DETAIL_PROOF_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const attested=await getScope(),workbookSha256=hash(book),reader=attested.cDetailProofReaderSha256;
  if(attested.workbookSha256!==workbookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(reader))fail('SCOPE_DRIFT');
  const latest=prior?.grant_digest??'';
  const approvalSha256=hash(JSON.stringify(['malipang-348-c-detail-proof-approval-v1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,fence,
    source,env.ROUND_ID_SHA256,cJobSha256,reader,p.receipt_digest,p.plan_digest,p.ready_digest,p.raw_proof_digest,p.c_epoch_id,
    p.c_source_revision,p.c_source_digest,operation,p.lease_token,p.lease_until,p.stage_index,p.first_item_id,p.detail_pause_digest,
    p.ledger_grant_digest,p.ledger_prepare_token,p.ledger_dispatch_token,pin,p.ledger_started_at,p.ledger_journal_rowid,
    p.posting_month,p.ledger_before_digest,p.grid_digest,p.ledger_payload_digest,latest]));
  if(phase==='C_PREPARE_DETAIL_PROOF')return {status:'C_DETAIL_PROOF_PREPARED',cJobSha256,cDetailStageIndex:1,approvalSha256};
  await requireOwnerApproval('Approved #348 C DETAIL proof SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  let reported;
  try {
    await live();
    const inserted=await d1(`WITH verified AS MATERIALIZED (${origin.sql})
      INSERT INTO serial_pilot_release_c_detail_proof_grants
      (grant_digest,round_id,operation_token,lease_token,stage_index,item_id,receipt_digest,plan_digest,pause_digest,
       prepare_token,dispatch_token,request_digest,worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
      SELECT ?,d.round_id,d.operation_token,d.lease_token,d.stage_index,d.item_id,?,?,?,d.prepare_token,s.dispatch_token,s.request_digest,
        ?,?,?,${now},min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'),?)
      FROM serial_pilot_release_c_detail_ledger_preparations d JOIN serial_pilot_release_c_detail_ledger_spends s
        ON s.operation_token=d.operation_token AND s.prepare_token=d.prepare_token AND s.request_digest=d.request_digest
      CROSS JOIN verified
      WHERE d.round_id=? AND d.operation_token=? AND d.lease_token=? AND d.item_id=? AND d.stage_index=1
        AND d.prepare_token=? AND s.dispatch_token=? AND s.request_digest=? AND s.started_at=? AND d.grant_digest=? AND d.prepared_at=?
        AND ${month}=? AND ${now}<?
        AND COALESCE((SELECT grant_digest FROM serial_pilot_release_c_detail_proof_grants prior
          WHERE prior.operation_token=d.operation_token ORDER BY rowid DESC LIMIT 1),'')=?
      RETURNING grant_digest,expires_at`,[...origin.args,approvalSha256,p.receipt_digest,p.plan_digest,p.detail_pause_digest,version,reader,fence,cutoff,
        roundId,operation,p.lease_token,p.first_item_id,p.ledger_prepare_token,p.ledger_dispatch_token,pin,p.ledger_started_at,p.ledger_grant_digest,
        p.ledger_prepared_at,p.posting_month,cutoff,latest]);
    const row=inserted[0],deadline=Date.parse(row?.expires_at);
    if(inserted.length!==1||row.grant_digest!==approvalSha256||!Number.isFinite(deadline)||row.expires_at>cutoff)fail('READBACK_REQUIRED');
    await preflightWrite();
    if(!historicalBackupFresh(backupCreatedAt)||Date.now()>=deadline)fail('BACKUP_EXPIRED');
    await live();
    const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'C_DETAIL_PROOF',mode:'OBSERVE',jobId,selection:{...selection,grantDigest:approvalSha256}});
    if(reply.ok&&reply.body.servedVersion===version&&reply.body.outcome==='C_DETAIL_VERIFIED'&&reply.body.stage==='DETAIL'&&
      reply.body.stageIndex===1&&reply.body.itemId===p.first_item_id&&reply.body.successorJobId===jobId&&digest.test(reply.body.proofDigest))
      reported=reply.body.proofDigest;
  }catch{ /* Lost reply: only the original matching positive receipt can settle this approval. */ }
  const result=await read({grantDigest:approvalSha256,reader});
  if(!result||reported&&reported!==result.cDetailProofSha256)fail('READBACK_REQUIRED');
  return result;
}
