import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import authority from '../dist/sheets/release-b-daily-proof.js';
import successor from '../dist/admin/serial-round-c-after-b.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const cAfterBPhases=['C_FROM_COMPLETED_B_READ','C_PREPARE_FROM_COMPLETED_B','C_FROM_COMPLETED_B'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const iso=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const postingMonth="strftime('%Y-%m','now','+7 hours')";
const pins='p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=?';
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_integrity)';
const fail=code=>{throw Error('ISSUE348_C_AFTER_B_'+code);};
const pending=`SELECT p.job_id,p.expense_id,p.close_token,p.close_digest,p.closed_at,p.close_observer_fence,p.source_revision,
    p.c_job_id,p.c_expense_id,p.c_trace_id,p.c_updated_at,p.posting_month
  FROM serial_pilot_release_c_after_b_scope p WHERE ${pins} AND ${integrity} LIMIT 2`;

function exactMembers(row){
  return identity.isPilotJobId(row.job_id,false)&&identity.isPilotJobId(row.c_job_id,false)&&row.c_job_id!==row.job_id&&
    identity.pilotUuid.test(row.close_token)&&digest.test(row.close_digest)&&
    Number.isSafeInteger(row.source_revision)&&[row.c_expense_id,row.c_trace_id,row.c_updated_at].every(value=>typeof value==='string'&&value.length>0);
}

export async function runCAfterB(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fingerprint=env.ORIGIN_FINGERPRINT,fence=env.ORIGIN_FENCE_SHA256,pin=env.ROUND_C_COMPLETED_B_SHA256;
  const scope=[roundId,book,fingerprint],unobserved={status:'C_AFTER_B_NOT_OBSERVED'};
  const ancestor=await d1(`SELECT 1 AS ok FROM serial_pilot_release_b_daily_dispatches b
    WHERE b.round_id=? AND ${authority.protectedBDailySpend}`,[roundId]);
  if(ancestor.length!==1||ancestor[0].ok!==1)return unobserved;
  const read=async()=>{
    const rows=await d1(`SELECT p.job_id,p.c_job_id,p.operation_token,p.close_token,p.close_digest,p.provider_digest,
        p.recorded_ready_status,p.recorded_ready_stamp,p.origin_notice_identity,p.notice_style_digest,p.source_revision,
        p.c_expense_id,p.c_trace_id,p.c_updated_at,p.c_source_revision,p.c_source_digest,p.successor_grant_digest,
        p.successor_fence,p.close_observer_fence,p.successor_worker,p.c_claim_token,p.c_epoch_id,p.receipt_digest,p.reserved_at
      FROM serial_pilot_release_c_after_b_lineage p WHERE ${pins} AND ${integrity} LIMIT 2`,scope);
    const row=rows[0];
    if(!row)return unobserved;
    const {job_id:bJobId,c_job_id:cJobId,close_token:bCloseToken,close_digest:bCloseDigest,c_source_digest:cSourceDigest,
      successor_grant_digest:grantDigest,successor_fence:externalFenceDigest}=row;
    if(rows.length!==1||!exactMembers(row)||row.c_source_revision!==row.source_revision||
      ![row.provider_digest,row.notice_style_digest,cSourceDigest,grantDigest,externalFenceDigest,row.receipt_digest].every(value=>digest.test(value))||
      ![row.operation_token,row.c_claim_token,row.successor_worker].every(value=>identity.pilotUuid.test(value))||
      row.c_epoch_id!=='normal_scoped348_c_'+roundId||!iso.test(row.reserved_at)||
      externalFenceDigest!==row.close_observer_fence)fail('READBACK_REQUIRED');
    if(pin&&pin!==bCloseDigest)fail('CLOSE_DRIFT');
    const expected=await successor.releaseCAfterBReceiptDigest(book,row,{roundId,fingerprint,bJobId,bCloseToken,bCloseDigest,cJobId,
      cSourceDigest,grantDigest,externalFenceDigest},row.c_claim_token,row.c_epoch_id,row.successor_worker);
    if(expected!==row.receipt_digest)fail('READBACK_REQUIRED');
    return {status:'C_RESERVED',bJobSha256:hash(bJobId),cJobSha256:hash(cJobId),cReservationSha256:row.receipt_digest,row};
  };
  const {row:historical,...retained}=await read();
  if(phase==='C_FROM_COMPLETED_B_READ'||historical)return retained;
  if(!digest.test(pin))fail('CLOSE_PIN_REQUIRED');
  const [prior]=await d1(`SELECT grant_digest,
      CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED' WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END AS state
    FROM serial_pilot_release_c_after_b_grants WHERE round_id=? AND park_bridge_digest IS NULL ORDER BY rowid DESC LIMIT 1`,[roundId]);
  if(prior&&(!digest.test(prior.grant_digest)||!['PENDING','REVOKED','EXPIRED'].includes(prior.state)))fail('READBACK_REQUIRED');
  if(prior?.state==='PENDING')return {status:'C_AFTER_B_APPROVAL_PENDING'};
  const rows=await d1(pending,scope),row=rows[0];
  if(rows.length!==1||!exactMembers(row)||row.expense_id===row.c_expense_id||!iso.test(row.closed_at)||
    !digest.test(fence)||row.close_observer_fence!==fence)fail('NOT_READY');
  if(pin!==row.close_digest)fail('CLOSE_DRIFT');
  const {job_id:bJobId,c_job_id:cJobId,close_token:bCloseToken,close_digest:bCloseDigest,posting_month:month}=row;
  const selection={roundId,fingerprint,bJobId,bCloseToken,bCloseDigest,cJobId,externalFenceDigest:fence};
  const changed=async()=>{
    const current=await d1(pending,scope);
    return current.length!==1||Object.keys(row).some(name=>current[0][name]!==row[name]);
  };
  const monthCurrent=clock=>new Date(clock+7*60*60*1000).toISOString().slice(0,7)===month;
  await verifyProfile(version,{ISSUE348_ROUND_C_AFTER_B_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const workbookSha256=hash(book),attested=await getScope(),reader=attested.cAfterBReaderSha256;
  if(attested.workbookSha256!==workbookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(reader))fail('SCOPE_DRIFT');
  const preview=await admin({action:'RUN_SCOPED_STAGE',stage:'C_FROM_COMPLETED_B_PREPARE',mode:'OBSERVE',jobId:bJobId,selection});
  const cSourceDigest=preview.body.cSourceDigest;
  if(!preview.ok||preview.body.servedVersion!==version||preview.body.outcome!=='C_PREPARED'||
    preview.body.sourceRevision!==row.source_revision||!digest.test(cSourceDigest)||await changed())fail('NOT_READY');
  const priorDigest=prior?.grant_digest??'',bJobSha256=hash(bJobId),cJobSha256=hash(cJobId);
  const approvalSha256=hash(JSON.stringify(['malipang-348-c-after-completed-b-approval-v1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,fence,
    fingerprint,env.ROUND_ID_SHA256,bJobSha256,cJobSha256,bCloseToken,bCloseDigest,row.closed_at,row.c_expense_id,row.c_trace_id,
    row.c_updated_at,row.source_revision,cSourceDigest,month,reader,priorDigest]));
  if(phase==='C_PREPARE_FROM_COMPLETED_B')return {status:'C_AFTER_B_PREPARED',bJobSha256,cJobSha256,approvalSha256};
  await requireOwnerApproval('Approved #348 C reservation after completed B SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try{
    if(await changed()||!monthCurrent(Date.now()))fail('SCOPE_DRIFT');
    // The 0097 trigger checks all completed-B and pending-C witnesses. Use keyed base records here to bound D1 expression depth.
    const issued=await d1(`INSERT INTO serial_pilot_release_c_after_b_grants
      (grant_digest,round_id,b_close_token,b_close_digest,c_job_id,c_expense_id,c_trace_id,c_updated_at,c_source_revision,c_source_digest,
       worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
      SELECT ?,r.round_id,r.close_token,r.close_digest,c.job_id,c.entity_key,c.trace_id,c.updated_at,CAST(? AS INTEGER),?,?,?,?,${now},
        min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'),?)
      FROM serial_pilot_release_b_final_closes r
      JOIN serial_pilot_round_items one ON one.round_id=r.round_id AND one.ordinal=0 AND one.job_id=?
      JOIN serial_pilot_round_items two ON two.round_id=r.round_id AND two.ordinal=1 AND two.job_id<>one.job_id
      JOIN sync_jobs c ON c.job_id=two.job_id AND c.status='PENDING' AND c.entity_type='EXPENSE' AND c.entity_version=1
        AND c.attempt_count=0 AND c.last_error IS NULL AND c.lease_token IS NULL AND c.lease_until IS NULL
      WHERE r.round_id=? AND r.close_token=? AND r.close_digest=? AND r.closed_at=?
        AND c.job_id=? AND c.entity_key=? AND c.trace_id=? AND c.updated_at=?
        AND ${postingMonth}=? AND ${now}<?
        AND COALESCE((SELECT grant_digest FROM serial_pilot_release_c_after_b_grants
          WHERE round_id=r.round_id AND park_bridge_digest IS NULL ORDER BY rowid DESC LIMIT 1),'')=?
      RETURNING grant_digest,expires_at`,[approvalSha256,row.source_revision,cSourceDigest,version,reader,fence,cutoff,bJobId,
        roundId,bCloseToken,bCloseDigest,row.closed_at,cJobId,row.c_expense_id,row.c_trace_id,row.c_updated_at,month,cutoff,priorDigest]);
    const grant=issued[0];
    if(issued.length!==1||grant.grant_digest!==approvalSha256||!iso.test(grant.expires_at)||grant.expires_at>cutoff)fail('READBACK_REQUIRED');
    const deadline=Date.parse(grant.expires_at);
    await preflightWrite();
    if(await changed()||Date.now()>=deadline||!monthCurrent(Date.now()))fail('SCOPE_DRIFT');
    const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'C_FROM_COMPLETED_B',mode:'RUN',jobId:bJobId,
      selection:{...selection,cSourceDigest,grantDigest:approvalSha256}});
    if(!reply.ok||reply.body.servedVersion!==version||reply.body.outcome!=='C_RESERVED'||reply.body.predecessor!=='COMPLETED_B'||
      reply.body.predecessorJobId!==bJobId||reply.body.successorJobId!==cJobId)fail('READBACK_REQUIRED');
    const {row:saved,...result}=await read();
    const clock=Date.now();
    if(!saved||saved.job_id!==bJobId||saved.c_job_id!==cJobId||saved.successor_grant_digest!==approvalSha256||
      saved.successor_worker!==version||saved.successor_fence!==fence||saved.c_source_digest!==cSourceDigest||
      saved.close_token!==bCloseToken||saved.receipt_digest!==reply.body.receiptDigest||saved.reserved_at!==reply.body.reservedAt||
      clock>=deadline||!monthCurrent(clock))fail('READBACK_REQUIRED');
    return result;
  }catch{
    fail('READBACK_REQUIRED');
  }
}
