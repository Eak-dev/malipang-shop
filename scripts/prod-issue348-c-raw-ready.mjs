import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import proof from '../dist/sheets/release-c-raw-proof.js';
import ready from '../dist/sheets/release-c-raw-ready.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const cRawReadyPhases=['C_RAW_READY_READ','C_PREPARE_RAW_READY_DISPATCH','C_RAW_READY_DISPATCH',
  'C_PREPARE_RAW_READY_OBSERVE','C_RAW_READY_OBSERVE'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const month="strftime('%Y-%m','now','+7 hours')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_integrity)';
const fail=code=>{throw Error('ISSUE348_C_RAW_READY_'+code);};

export async function runCRawReady(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fence=env.ORIGIN_FENCE_SHA256,pin=env.ROUND_C_RAW_PROOF_SHA256,fingerprint=env.ORIGIN_FINGERPRINT;
  const mode=phase.endsWith('_OBSERVE')?'OBSERVE':'DISPATCH',readOnly=phase==='C_RAW_READY_READ';
  if(!cRawReadyPhases.includes(phase))fail('PHASE_INVALID');
  if((!readOnly||pin)&&!digest.test(pin))fail('PROOF_REQUIRED');

  const load=async()=>{
    const rows=await d1(`SELECT p.*,b.posting_month,b.posting_month=${month} AS current_month
      FROM serial_pilot_release_c_raw_proof_positive p
      JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id AND b.spreadsheet_id=p.spreadsheet_id
      WHERE p.round_id=? AND p.spreadsheet_id=? AND b.incident_fingerprint=? AND ${integrity} LIMIT 2`,[roundId,book,fingerprint]);
    if(!rows.length){
      if((await d1('SELECT 1 AS held FROM serial_pilot_release_c_raw_proofs WHERE round_id=?',[roundId])).length)fail('READBACK_REQUIRED');
      return null;
    }
    const p=rows[0];
    if(rows.length!==1||!digest.test(p.raw_proof_grant_digest)||!identity.pilotUuid.test(p.raw_proof_worker)||
       !identity.isPilotJobId(p.c_job_id,false)||!identity.pilotUuid.test(p.raw_lease_token)||
       !identity.pilotUuid.test(p.raw_operation_token)||!digest.test(p.raw_proof_digest)||![0,1].includes(p.current_month)||
       !await proof.verifyStoredReleaseCRawProof(book,p))fail('READBACK_REQUIRED');
    if(pin&&pin!==p.raw_proof_digest)fail('PROOF_DRIFT');
    if(!digest.test(p.raw_proof_fence)||(fence&&p.raw_proof_fence!==fence))fail('FENCE_DRIFT');
    const selection={roundId,cJobId:p.c_job_id,operationToken:p.raw_operation_token,leaseToken:p.raw_lease_token,
      rawProofDigest:p.raw_proof_digest,externalFenceDigest:p.raw_proof_fence};
    const origin=ready.rawReadyOriginArgs(p);
    const lineage=await d1(ready.protectedCRawReadyOrigin,origin);
    if(lineage.length!==1||lineage[0].ok!==1)fail('LINEAGE_REQUIRED');
    return {p,origin,selection,cJobSha256:hash(p.c_job_id)};
  };
  const source=await load();
  if(!source){
    if(!readOnly)fail('NOT_READY');
    return {status:'C_RAW_READY_NOT_OBSERVED'};
  }
  const {p,selection,origin,cJobSha256}=source;
  const recorded=async()=>{
    const rows=await d1(`WITH receipt AS MATERIALIZED (
        SELECT p.* FROM serial_pilot_release_c_raw_ready_positive p
        WHERE p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=? AND p.c_job_id=? AND p.raw_proof_digest=?
          AND ${integrity} LIMIT 2
      ) SELECT r.*,g.worker_version AS recorded_by FROM receipt r
        JOIN serial_pilot_release_c_raw_ready_grants g ON g.grant_digest=r.raw_ready_observer_grant_digest`,
      [roundId,book,fingerprint,p.c_job_id,p.raw_proof_digest]);
    if(!rows.length){
      if((await d1('SELECT 1 AS held FROM serial_pilot_release_c_raw_ready_results WHERE round_id=?',[roundId])).length)
        fail('READBACK_REQUIRED');
      return null;
    }
    const row=rows[0];
    if(rows.length!==1||!identity.pilotUuid.test(row.recorded_by)||row.raw_ready_dispatch_fence!==p.raw_proof_fence||
       row.raw_ready_observer_fence!==p.raw_proof_fence||row.raw_ready_dispatch_grant_digest===row.raw_ready_observer_grant_digest||
       ![row.raw_ready_dispatch_grant_digest,row.raw_ready_observer_grant_digest,row.raw_ready_digest].every(value=>digest.test(value))||
       !await ready.verifyReleaseCRawReadyEvidence(book,{...selection,grantDigest:row.raw_ready_observer_grant_digest},row))
      fail('READBACK_REQUIRED');
    return {grant:row.raw_ready_observer_grant_digest,worker:row.recorded_by,
      result:{status:'C_RAW_READY_RECORDED',cJobSha256,cRawReadySha256:row.raw_ready_digest}};
  };
  const known=await recorded();
  if(known)return known.result;
  const attempt=async()=>{
    const rows=await d1(`SELECT t.attempt_token,t.request_digest,t.grant_digest,s.dispatch_token,g.external_fence_digest,
        CASE WHEN g.revoked_at<=${now} OR g.expires_at<=${now} THEN 1 ELSE 0 END AS inactive
      FROM serial_pilot_release_c_raw_ready_attempts t
      LEFT JOIN serial_pilot_release_c_raw_ready_spends s ON s.round_id=t.round_id AND s.attempt_token=t.attempt_token
        AND s.request_digest=t.request_digest
      JOIN serial_pilot_release_c_raw_ready_grants g ON g.round_id=t.round_id AND g.grant_digest=t.grant_digest
        AND g.mode='DISPATCH' AND g.proof_digest=? AND g.operation_token=? AND g.lease_token=?
      WHERE t.round_id=? LIMIT 2`,[p.raw_proof_digest,p.raw_operation_token,p.raw_lease_token,roundId]);
    const row=rows[0];
    if(rows.length>1||row&&(!identity.pilotUuid.test(row.attempt_token)||!digest.test(row.request_digest)||
       !digest.test(row.grant_digest)||row.external_fence_digest!==p.raw_proof_fence||![0,1].includes(row.inactive)||
       row.dispatch_token!==null&&!identity.pilotUuid.test(row.dispatch_token)))fail('READBACK_REQUIRED');
    return row;
  };
  const report=row=>({status:row?.dispatch_token?'C_RAW_READY_NEEDS_OBSERVATION':
    row?'C_RAW_READY_PREPARATION_RECORDED':'C_RAW_READY_NOT_OBSERVED',cJobSha256});
  const held=await attempt();
  if(readOnly)return report(held);
  if(p.current_month===0)return {status:'C_RAW_READY_HISTORICAL_RECONCILE',cJobSha256};
  if((mode==='DISPATCH'&&held)||(mode==='OBSERVE'&&!held?.dispatch_token))return report(held);
  if(fence!==p.raw_proof_fence)fail('FENCE_DRIFT');
  const candidate=async()=>{
    if(mode==='DISPATCH'&&!(Date.now()<Date.parse(p.raw_lease_until)))fail('LEASE_EXPIRED');
    const rows=await d1(`WITH witness AS MATERIALIZED (
      SELECT p.next_ready_status FROM serial_pilot_release_c_raw_ready_hold p
      WHERE p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=? AND p.c_job_id=? AND p.raw_lease_token=?
        AND p.raw_operation_token=? AND p.raw_proof_digest=? AND p.posting_month=${month} AND ${integrity} LIMIT 2
    ) SELECT * FROM witness`,[roundId,book,fingerprint,p.c_job_id,p.raw_lease_token,p.raw_operation_token,p.raw_proof_digest]);
    if(rows.length!==1||!['พร้อมแก้ไข','พร้อมแก้ไข • มีรายการรอตรวจ'].includes(rows[0].next_ready_status))fail('NOT_READY');
    const allowed=await d1(ready.protectedCRawReadyOrigin+' '+ready.priorCRawGrantsInactive,origin);
    if(allowed.length!==1||allowed[0].ok!==1)fail('LINEAGE_REQUIRED');
    return rows[0].next_ready_status;
  };
  const [prior]=await d1(`SELECT grant_digest,CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED'
      WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END state
    FROM serial_pilot_release_c_raw_ready_grants WHERE round_id=? ORDER BY rowid DESC LIMIT 1`,[roundId]);
  if(prior&&(!digest.test(prior.grant_digest)||!['PENDING','EXPIRED','REVOKED'].includes(prior.state)))fail('READBACK_REQUIRED');
  if(prior?.state==='PENDING'||held?.inactive===0)return {status:'C_RAW_READY_APPROVAL_PENDING',cJobSha256};
  const target=await candidate();
  await verifyProfile(version,{ISSUE348_ROUND_C_RAW_READY_ENABLED:'true',ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',
    ISSUE348_ROUND_READ_ENABLED:'true'});
  const workbookSha256=hash(book),attested=await getScope();
  const reader=mode==='DISPATCH'?attested.cRawReadyDispatchReaderSha256:attested.cRawReadyObserveReaderSha256;
  if(attested.workbookSha256!==workbookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256||
    ![attested.cRawReadyDispatchReaderSha256,attested.cRawReadyObserveReaderSha256].every(value=>digest.test(value))||
    attested.cRawReadyDispatchReaderSha256===attested.cRawReadyObserveReaderSha256)fail('SCOPE_DRIFT');
  const previous=prior?.grant_digest??'';
  const approvalSha256=hash(JSON.stringify(['malipang-348-c-raw-ready-approval-v1',mode,sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,fence,
    fingerprint,env.ROUND_ID_SHA256,cJobSha256,reader,p.c_epoch_id,p.c_source_revision,p.c_source_digest,p.posting_month,
    p.raw_operation_token,p.raw_lease_token,p.raw_lease_until,p.raw_receipt_digest,p.raw_pause_digest,p.raw_pause_stamp,
    p.raw_proof_grant_digest,p.raw_proof_digest,p.raw_preimage_digest,p.raw_proof_verified_at,p.ledger_prepare_token,
    p.ledger_dispatch_token,p.ledger_request_digest,p.ledger_journal_rowid,p.preimage_digest,p.notice_style_digest,target,
    held?.attempt_token,held?.dispatch_token,held?.request_digest,held?.grant_digest,previous]));
  if(phase.startsWith('C_PREPARE_'))return {status:'C_RAW_READY_PREPARED',cJobSha256,approvalSha256};
  await requireOwnerApproval('Approved #348 C RAW READY '+mode+' SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  let acknowledged=false,claimedDigest;
  try{
    if(await candidate()!==target)fail('SCOPE_DRIFT');
    // 0107 checks the complete live scope in its trigger. Keep the insert's own
    // witness shallow so D1 can compile the trigger for either immutable lineage.
    const rows=await d1(`INSERT INTO serial_pilot_release_c_raw_ready_grants
      (grant_digest,round_id,proof_digest,operation_token,lease_token,worker_version,reader_digest,external_fence_digest,mode,
       observer_attempt_token,approved_at,expires_at)
      SELECT ?,q.round_id,q.proof_digest,?,?,?,?,?,?,NULLIF(?,''),${now},
        min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'),?,
          CASE WHEN ?='DISPATCH' THEN ? ELSE '9999-12-31T23:59:59.999Z' END)
      FROM serial_pilot_release_c_raw_proofs q
      WHERE q.round_id=? AND q.proof_digest=? AND q.grant_digest=? AND q.verified_at=? AND ${now}<? AND ${month}=?
        AND EXISTS(${ready.protectedCRawReadyOrigin} ${ready.priorCRawGrantsInactive})
        AND COALESCE((SELECT grant_digest FROM serial_pilot_release_c_raw_ready_grants prev WHERE prev.round_id=q.round_id
          ORDER BY prev.rowid DESC LIMIT 1),'')=?
        AND (?='DISPATCH' AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_attempts a WHERE a.round_id=q.round_id)
          OR ?='OBSERVE' AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_spent s
            WHERE s.round_id=q.round_id AND s.proof_digest=q.proof_digest AND s.attempt_token=? AND s.dispatch_token=? AND s.request_digest=?
              AND s.dispatch_grant_digest=? AND s.dispatch_fence=?))
      RETURNING grant_digest,expires_at`,[approvalSha256,p.raw_operation_token,p.raw_lease_token,version,reader,fence,mode,
        held?.attempt_token??'',cutoff,mode,p.raw_lease_until,roundId,p.raw_proof_digest,p.raw_proof_grant_digest,p.raw_proof_verified_at,cutoff,p.posting_month,
        ...origin,previous,mode,mode,held?.attempt_token??'',held?.dispatch_token??'',held?.request_digest??'',held?.grant_digest??'',fence]);
    const grant=rows[0];
    if(rows.length!==1||grant.grant_digest!==approvalSha256||!Number.isFinite(Date.parse(grant.expires_at))||grant.expires_at>cutoff)
      fail('READBACK_REQUIRED');
    await preflightWrite();
    if(!historicalBackupFresh(backupCreatedAt)||Date.now()>=Date.parse(grant.expires_at)||await candidate()!==target)
      fail('NOT_READY');
    const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'C_RAW_READY',mode,jobId:p.c_job_id,
      selection:{...selection,grantDigest:approvalSha256}});
    acknowledged=reply.ok&&reply.body.servedVersion===version&&reply.body.outcome==='RECONCILE';
    if(reply.ok&&reply.body.servedVersion===version&&reply.body.outcome==='C_RAW_READY_RECORDED'&&
      reply.body.nextStage==='DETAIL'&&reply.body.successorJobId===p.c_job_id)claimedDigest=reply.body.readyDigest;
  }catch{ /* An uncertain reply permits exact D1 readback only. */ }
  const retained=await recorded();
  if(retained){
    if(mode!=='OBSERVE'||retained.grant!==approvalSha256||retained.worker!==version||
      (claimedDigest&&claimedDigest!==retained.result.cRawReadySha256))fail('READBACK_REQUIRED');
    return retained.result;
  }
  const current=await attempt();
  if(mode==='DISPATCH'&&current?.grant_digest===approvalSha256){
    if(acknowledged&&await candidate()===target){
      await preflightWrite();
      if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
      await d1(`UPDATE serial_pilot_release_c_raw_ready_grants SET revoked_at=${now}
        WHERE grant_digest=? AND round_id=? AND worker_version=? AND mode='DISPATCH'
          AND expires_at>${now} AND revoked_at IS NULL AND ${month}=? RETURNING grant_digest`,
        [approvalSha256,roundId,version,p.posting_month]);
    }
    return report(current);
  }
  if(!acknowledged)fail('READBACK_REQUIRED');
  return report(current);
}
