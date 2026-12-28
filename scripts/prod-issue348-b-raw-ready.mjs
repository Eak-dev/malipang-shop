import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import authority from '../dist/sheets/release-b-daily-proof.js';
import notice from '../dist/sheets/stable-edit-notice.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const bRawReadyPhases=[
  'B_RAW_READY_READ','B_PREPARE_RAW_READY_DISPATCH','B_RAW_READY_DISPATCH',
  'B_PREPARE_RAW_READY_OBSERVE','B_RAW_READY_OBSERVE',
];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const stamp=/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const iso=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const paused='พักแก้ไฟล์';
const labels=['พร้อมแก้ไข','พร้อมแก้ไข • มีรายการรอตรวจ'];
const fail=code=>{throw Error('ISSUE348_B_RAW_READY_'+code);};
const within=(at,approved,expires,revoked)=>iso.test(at)&&iso.test(approved)&&iso.test(expires)&&
  approved<=at&&at<expires&&(revoked===null||iso.test(revoked)&&at<=revoked);

const retained=`SELECT p.job_id,p.raw_proof_digest,p.raw_proof_verified_at,p.raw_preimage_digest,p.raw_proof_grant_digest,
    p.owner_grant_digest,p.source_revision,p.posting_month,p.raw_operation_token,p.raw_lease_token,p.raw_lease_until,
    p.pause_stamp,p.notice_sheet_id,p.origin_notice_identity,p.notice_style_digest,
    p.posting_month=strftime('%Y-%m','now','+7 hours') AS current_month,p.raw_lease_until>${now} AS lease_live,
    attempt.attempt_token,attempt.ready_status,attempt.ready_stamp,attempt.request_body,attempt.request_digest,attempt.prepared_at,
    writer.approved_at AS writer_approved,writer.expires_at AS writer_expires,writer.revoked_at AS writer_revoked,
    spend.dispatch_token,spend.started_at,r.observation_digest,r.observation_grant_digest,r.verified_at,r.next_stage,
    observer.external_fence_digest AS observation_fence,observer.worker_version AS observation_worker,
    observer.approved_at AS observer_approved,observer.expires_at AS observer_expires,observer.revoked_at AS observer_revoked
  FROM serial_pilot_release_b_raw_ready_lineage p
  LEFT JOIN serial_pilot_release_b_raw_ready_attempts attempt ON attempt.round_id=p.round_id
  LEFT JOIN serial_pilot_release_b_raw_ready_grants writer ON writer.grant_digest=attempt.grant_digest
    AND writer.round_id=p.round_id AND writer.owner_grant_digest=p.owner_grant_digest AND writer.proof_digest=p.raw_proof_digest
    AND writer.mode='DISPATCH' AND writer.expires_at<=p.raw_lease_until
  LEFT JOIN serial_pilot_release_b_raw_ready_spends spend ON spend.round_id=p.round_id
    AND spend.attempt_token=attempt.attempt_token AND spend.request_digest=attempt.request_digest
  LEFT JOIN serial_pilot_release_b_raw_ready_results r ON r.round_id=p.round_id
  LEFT JOIN serial_pilot_release_b_raw_ready_grants observer ON observer.grant_digest=r.observation_grant_digest
    AND observer.round_id=p.round_id AND observer.owner_grant_digest=p.owner_grant_digest AND observer.proof_digest=p.raw_proof_digest
    AND observer.mode='OBSERVE' AND observer.observer_attempt_token=attempt.attempt_token AND observer.expires_at<=p.raw_lease_until
    AND r.attempt_token=attempt.attempt_token AND r.dispatch_token=spend.dispatch_token
  WHERE p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=? AND ${authority.protectedBDailySpendFor('p')} LIMIT 2`;

export async function runBRawReady(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fingerprint=env.ORIGIN_FINGERPRINT,fence=env.ORIGIN_FENCE_SHA256;
  const proofPin=env.ROUND_B_RAW_PROOF_SHA256;
  const mode=phase.endsWith('OBSERVE')?'OBSERVE':'DISPATCH';
  const read=async()=>{
    const installed=await d1('SELECT 1 AS ok FROM serial_pilot_release_b_raw_ready_integrity LIMIT 2');
    if(installed.length!==1||installed[0].ok!==1)fail('READBACK_REQUIRED');
    const rows=await d1(retained,[roundId,book,fingerprint]),row=rows[0];
    if(!row)return {status:'B_RAW_READY_NOT_OBSERVED'};
    const {job_id:jobId,raw_proof_digest:proofDigest,raw_operation_token:operation,raw_lease_token:lease,
      attempt_token:attempt,dispatch_token:dispatch,request_digest:request,observation_digest:receipt}=row;
    if(rows.length!==1||!identity.isPilotJobId(jobId,false)||!digest.test(proofDigest)||
      ![operation,lease].every(value=>identity.pilotUuid.test(value))||!iso.test(row.raw_lease_until)||
      ![0,1].includes(row.current_month)||![0,1].includes(row.lease_live))fail('READBACK_REQUIRED');
    if(proofPin&&proofPin!==proofDigest)fail('PROOF_DRIFT');
    if(attempt!==null){
      if(!identity.pilotUuid.test(attempt)||!digest.test(request)||!labels.includes(row.ready_status)||!stamp.test(row.ready_stamp)||
        !within(row.prepared_at,row.writer_approved,row.writer_expires,row.writer_revoked)||
        (dispatch!==null&&(!identity.pilotUuid.test(dispatch)||!within(row.started_at,row.writer_approved,row.writer_expires,row.writer_revoked)||
          row.started_at<row.prepared_at)))fail('READBACK_REQUIRED');
      const requests=notice.stableNoticeCompareAndSwapRequests(row.notice_sheet_id,[paused,row.pause_stamp],[row.ready_status,row.ready_stamp]);
      const body=JSON.stringify({requests});
      if(row.request_body!==body||request!==hash(JSON.stringify(['MP348_RELEASE_B_RAW_READY_POST_V1',
        book,roundId,operation,lease,proofDigest,':batchUpdate',body])))fail('READBACK_REQUIRED');
    }
    const jobSha256=hash(jobId);
    if(receipt!==null){
      const observed=hash(JSON.stringify(['MP348_RELEASE_B_RAW_READY_OBSERVATION_V1',book,roundId,operation,lease,proofDigest,
        row.raw_preimage_digest,row.observation_grant_digest,row.observation_fence,attempt,dispatch,request,
        row.notice_sheet_id,row.origin_notice_identity,row.notice_style_digest,row.ready_status,row.ready_stamp,'DETAIL']));
      if(!dispatch||row.next_stage!=='DETAIL'||![row.observation_grant_digest,row.observation_fence].every(value=>digest.test(value))||
        !identity.pilotUuid.test(row.observation_worker)||row.started_at>row.observer_approved||
        !within(row.verified_at,row.observer_approved,row.observer_expires,row.observer_revoked)||receipt!==observed)fail('READBACK_REQUIRED');
      return {status:'B_RAW_READY_RECORDED',jobSha256,bRawReadySha256:receipt,row};
    }
    if(row.current_month===0)return {status:'B_RAW_READY_HISTORICAL_RECONCILE',jobSha256,row};
    if(row.lease_live===0)return {status:'B_RAW_READY_LEASE_EXPIRED_RECONCILE',jobSha256,row};
    if(dispatch)return {status:'B_RAW_READY_NEEDS_OBSERVATION',jobSha256,row};
    if(attempt)return {status:'B_RAW_READY_PREPARATION_RECORDED',jobSha256,row};
    return {status:'B_RAW_READY_NOT_OBSERVED',jobSha256,row};
  };
  const {row,status,...result}=await read();
  if(phase==='B_RAW_READY_READ'||!row||
    status!==(mode==='DISPATCH'?'B_RAW_READY_NOT_OBSERVED':'B_RAW_READY_NEEDS_OBSERVATION'))return {status,...result};
  if(!digest.test(proofPin))fail('PROOF_PIN_REQUIRED');
  const {job_id:jobId,raw_proof_digest:proofDigest,raw_proof_grant_digest:proofGrant,raw_proof_verified_at:verifiedAt,
    raw_operation_token:operationToken,raw_lease_token:leaseToken,owner_grant_digest:ownerGrant,raw_lease_until:leaseUntil,
    posting_month:month,source_revision:sourceRevision,attempt_token:attempt,dispatch_token:dispatch,request_digest:request}=row;
  if(![ownerGrant,proofGrant].every(value=>digest.test(value))||!Number.isSafeInteger(sourceRevision)||!iso.test(verifiedAt))fail('NOT_READY');
  const {jobSha256}=result;
  const live=async()=>{
    const rows=await d1(`SELECT p.next_ready_status FROM serial_pilot_release_b_raw_ready_scope p
      WHERE p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=? AND p.job_id=? AND p.raw_proof_digest=?
        AND p.owner_grant_digest=? AND p.raw_proof_grant_digest=? AND p.raw_proof_verified_at=? AND p.raw_proof_fence=?
        AND p.raw_operation_token=? AND p.raw_lease_token=? AND p.raw_lease_until=? AND p.raw_lease_until>${now}
        AND p.source_revision=CAST(? AS INTEGER) LIMIT 2`,
      [roundId,book,fingerprint,jobId,proofDigest,ownerGrant,proofGrant,verifiedAt,fence,operationToken,leaseToken,leaseUntil,sourceRevision]);
    const clock=Date.now();
    if(rows.length!==1||!labels.includes(rows[0].next_ready_status)||clock>=Date.parse(leaseUntil)||
      new Date(clock+7*60*60*1000).toISOString().slice(0,7)!==month)return null;
    return rows[0].next_ready_status;
  };
  const label=await live();
  if(!label||(mode==='OBSERVE'&&label!==row.ready_status))fail('NOT_READY');
  const [prior]=await d1(`SELECT grant_digest,
      CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED' WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END AS state
    FROM serial_pilot_release_b_raw_ready_grants WHERE round_id=? ORDER BY rowid DESC LIMIT 1`,[roundId]);
  if(prior&&(!digest.test(prior.grant_digest)||!['PENDING','REVOKED','EXPIRED'].includes(prior.state)))fail('READBACK_REQUIRED');
  if(prior?.state==='PENDING')return {status:'B_RAW_READY_APPROVAL_PENDING',jobSha256};
  await verifyProfile(version,{ISSUE348_ROUND_B_RAW_READY_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const attested=await getScope(),workbookSha256=hash(book),reader=attested.bRawReadyReaderSha256;
  if(attested.workbookSha256!==workbookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(reader))fail('SCOPE_DRIFT');
  const priorDigest=prior?.grant_digest??'';
  const approvalSha256=hash(JSON.stringify(['malipang-348-b-raw-ready-approval-v1',mode,sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,fence,
    fingerprint,env.ROUND_ID_SHA256,jobSha256,proofDigest,proofGrant,verifiedAt,sourceRevision,ownerGrant,operationToken,leaseToken,
    leaseUntil,label,attempt,dispatch,request,reader,priorDigest]));
  if(phase.startsWith('B_PREPARE_'))return {status:'B_RAW_READY_PREPARED',jobSha256,approvalSha256};
  await requireOwnerApproval('Approved #348 B RAW READY '+mode+' SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try{
    if(await live()!==label)fail('NOT_READY');
    // 0086 checks the full scope in its trigger. Pin time and the original RAW lease in the input query.
    const issued=await d1(`INSERT INTO serial_pilot_release_b_raw_ready_grants
      (grant_digest,round_id,owner_grant_digest,proof_digest,worker_version,reader_digest,external_fence_digest,mode,
       observer_attempt_token,approved_at,expires_at)
      SELECT ?,p.round_id,?,p.proof_digest,?,?,?,?,NULLIF(?,''),${now},
        min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 minutes'),a.lease_until,?)
      FROM serial_pilot_release_b_raw_proofs p JOIN serial_pilot_release_b_raw_admissions a ON a.round_id=p.round_id
      WHERE p.round_id=? AND p.proof_digest=? AND p.grant_digest=? AND p.verified_at=?
        AND a.stage_index=0 AND a.operation_token=? AND a.lease_token=? AND a.lease_until=? AND ${now}<min(a.lease_until,?)
        AND COALESCE((SELECT grant_digest FROM serial_pilot_release_b_raw_ready_grants WHERE round_id=p.round_id
          ORDER BY rowid DESC LIMIT 1),'')=?
        AND (?='DISPATCH' OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_spends s
          WHERE s.round_id=p.round_id AND s.attempt_token=? AND s.dispatch_token=? AND s.request_digest=?))
      RETURNING grant_digest,expires_at`,[approvalSha256,ownerGrant,version,reader,fence,mode,attempt??'',cutoff,
        roundId,proofDigest,proofGrant,verifiedAt,operationToken,leaseToken,leaseUntil,cutoff,priorDigest,mode,attempt??'',dispatch??'',request??'']);
    const grant=issued[0];
    if(issued.length!==1||grant.grant_digest!==approvalSha256||!iso.test(grant.expires_at)||grant.expires_at>leaseUntil||
      grant.expires_at>cutoff)fail('READBACK_REQUIRED');
    await preflightWrite();
    if(await live()!==label||Date.now()>=Date.parse(grant.expires_at))fail('NOT_READY');
    const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'B_RAW_READY',mode,jobId,
      selection:{roundId,fingerprint,jobId,operationToken,leaseToken,proofDigest,grantDigest:approvalSha256,externalFenceDigest:fence}});
    const recorded=mode==='OBSERVE'&&reply.body.outcome==='READY_RECORDED'&&reply.body.nextStage==='DETAIL';
    if(!reply.ok||reply.body.servedVersion!==version||(!recorded&&reply.body.outcome!=='RECONCILE'))fail('READBACK_REQUIRED');
    const {row:current,...outcome}=await read();
    if(!current||current.job_id!==jobId||current.raw_lease_token!==leaseToken||current.raw_operation_token!==operationToken||
      current.raw_proof_digest!==proofDigest)fail('READBACK_REQUIRED');
    if(outcome.status==='B_RAW_READY_RECORDED'&&(mode!=='OBSERVE'||current.observation_grant_digest!==approvalSha256||
      current.observation_worker!==version||current.observation_fence!==fence))fail('READBACK_REQUIRED');
    if(recorded&&outcome.status!=='B_RAW_READY_RECORDED')fail('READBACK_REQUIRED');
    if(await live()===label&&Date.now()<Date.parse(grant.expires_at)){
      // A settled reply permits retiring this grant so the next mode can use its own approval.
      await preflightWrite();
      const revoked=await d1(`UPDATE serial_pilot_release_b_raw_ready_grants SET revoked_at=${now}
        WHERE grant_digest=? AND round_id=? AND worker_version=? AND mode=? AND proof_digest=?
          AND revoked_at IS NULL AND expires_at>${now} AND strftime('%Y-%m','now','+7 hours')=? RETURNING grant_digest`,
        [approvalSha256,roundId,version,mode,proofDigest,month]);
      if(revoked.length!==1||revoked[0].grant_digest!==approvalSha256)fail('READBACK_REQUIRED');
    }else if(outcome.status!=='B_RAW_READY_HISTORICAL_RECONCILE'&&outcome.status!=='B_RAW_READY_LEASE_EXPIRED_RECONCILE'){
      fail('READBACK_REQUIRED');
    }
    return outcome;
  }catch{
    fail('READBACK_REQUIRED');
  }
}
