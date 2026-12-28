import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import authority from '../dist/sheets/release-b-daily-proof.js';
import notice from '../dist/sheets/stable-edit-notice.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const bRawPausePhases=[
  'B_RAW_PAUSE_READ','B_PREPARE_RAW_PAUSE_DISPATCH','B_RAW_PAUSE_DISPATCH',
  'B_PREPARE_RAW_PAUSE_OBSERVE','B_RAW_PAUSE_OBSERVE',
];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const stamp=/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const iso=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const paused='พักแก้ไฟล์';
const fail=code=>{throw Error('ISSUE348_B_RAW_PAUSE_'+code);};
const within=(at,approved,expires,revoked)=>iso.test(at)&&iso.test(approved)&&iso.test(expires)&&
  approved<=at&&at<expires&&(revoked===null||iso.test(revoked)&&at<=revoked);

const retained=`SELECT p.job_id,p.ready_digest,p.ready_status,p.ready_stamp,p.notice_sheet_id,
    p.origin_notice_identity,p.notice_style_digest,p.owner_grant_digest,p.posting_month,p.source_revision,
    a.grant_digest AS admission_grant_digest,a.operation_token,a.lease_token,a.lease_until,
    p.posting_month=strftime('%Y-%m','now','+7 hours') AS current_month,a.lease_until>${now} AS lease_live,
    attempt.attempt_token,attempt.pause_stamp,attempt.request_body,attempt.request_digest,attempt.prepared_at,
    writer.approved_at AS writer_approved,writer.expires_at AS writer_expires,writer.revoked_at AS writer_revoked,
    spend.dispatch_token,spend.started_at,r.observation_digest,r.observation_grant_digest,r.verified_at,
    observer.external_fence_digest AS observation_fence,observer.worker_version AS observation_worker,
    observer.approved_at AS observer_approved,observer.expires_at AS observer_expires,observer.revoked_at AS observer_revoked
  FROM serial_pilot_release_b_raw_predecessor p
  JOIN serial_pilot_release_b_raw_admissions a ON a.round_id=p.round_id AND a.stage_index=0
  JOIN serial_pilot_release_b_raw_grants g ON g.grant_digest=a.grant_digest AND g.round_id=p.round_id
    AND g.job_id=p.job_id AND g.ready_digest=p.ready_digest AND p.ready_verified_at<=g.approved_at
    AND g.approved_at<=a.admitted_at AND a.admitted_at<g.expires_at
    AND (g.revoked_at IS NULL OR a.admitted_at<=g.revoked_at)
  JOIN stable_recovery_operations applied ON applied.operation_token=a.operation_token AND applied.epoch_id=p.epoch_id
    AND applied.admitted_at=a.admitted_at AND (
      applied.state='ADMITTED' AND applied.verified_at IS NULL OR
      applied.state='VERIFIED' AND strftime('%Y-%m-%dT%H:%M:%fZ',applied.verified_at)=applied.verified_at
        AND applied.verified_at>=applied.admitted_at)
  LEFT JOIN serial_pilot_release_b_raw_pause_attempts attempt ON attempt.round_id=a.round_id
  LEFT JOIN serial_pilot_release_b_raw_pause_grants writer ON writer.grant_digest=attempt.grant_digest
    AND writer.round_id=a.round_id AND writer.owner_grant_digest=p.owner_grant_digest
    AND writer.admission_grant_digest=a.grant_digest AND writer.operation_token=a.operation_token AND writer.lease_token=a.lease_token
    AND writer.mode='DISPATCH' AND writer.expires_at<=a.lease_until
  LEFT JOIN serial_pilot_release_b_raw_pause_spends spend ON spend.round_id=a.round_id
    AND spend.attempt_token=attempt.attempt_token AND spend.request_digest=attempt.request_digest
  LEFT JOIN serial_pilot_release_b_raw_pause_results r ON r.round_id=a.round_id
  LEFT JOIN serial_pilot_release_b_raw_pause_grants observer ON observer.grant_digest=r.observation_grant_digest
    AND observer.round_id=a.round_id AND observer.owner_grant_digest=p.owner_grant_digest
    AND observer.admission_grant_digest=a.grant_digest AND observer.operation_token=a.operation_token AND observer.lease_token=a.lease_token
    AND observer.mode='OBSERVE' AND observer.observer_attempt_token=attempt.attempt_token AND observer.expires_at<=a.lease_until
    AND r.attempt_token=attempt.attempt_token AND r.dispatch_token=spend.dispatch_token
  WHERE p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=? AND ${authority.protectedBDailySpendFor('p')} LIMIT 2`;

export async function runBRawPause(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fingerprint=env.ORIGIN_FINGERPRINT,fence=env.ORIGIN_FENCE_SHA256;
  const admissionPin=env.ROUND_B_RAW_ADMISSION_SHA256;
  const mode=phase.endsWith('OBSERVE')?'OBSERVE':'DISPATCH';
  const read=async()=>{
    const installed=await d1('SELECT 1 AS ok FROM serial_pilot_release_b_raw_pause_integrity LIMIT 2');
    if(installed.length!==1||installed[0].ok!==1)fail('READBACK_REQUIRED');
    const rows=await d1(retained,[roundId,book,fingerprint]),row=rows[0];
    if(!row)return {status:'B_RAW_PAUSE_NOT_OBSERVED'};
    const {job_id:jobId,ready_digest:readyDigest,admission_grant_digest:admissionGrant,operation_token:operation,
      lease_token:lease,attempt_token:attempt,dispatch_token:dispatch,request_digest:request,observation_digest:proof}=row;
    if(rows.length!==1||!identity.isPilotJobId(jobId,false)||![readyDigest,admissionGrant].every(value=>digest.test(value))||
      ![operation,lease].every(value=>identity.pilotUuid.test(value))||!iso.test(row.lease_until)||
      ![0,1].includes(row.current_month)||![0,1].includes(row.lease_live))fail('READBACK_REQUIRED');
    const admissionReceipt=hash(JSON.stringify(['malipang-348-b-raw-admission-receipt-v1',roundId,jobId,
      readyDigest,admissionGrant,operation,lease]));
    if(admissionPin&&admissionPin!==admissionReceipt)fail('ADMISSION_DRIFT');
    if(attempt!==null){
      if(!identity.pilotUuid.test(attempt)||!digest.test(request)||!stamp.test(row.pause_stamp)||
        !within(row.prepared_at,row.writer_approved,row.writer_expires,row.writer_revoked)||
        (dispatch!==null&&(!identity.pilotUuid.test(dispatch)||!within(row.started_at,row.writer_approved,row.writer_expires,row.writer_revoked)||
          row.started_at<row.prepared_at)))fail('READBACK_REQUIRED');
      const requests=notice.stableNoticeCompareAndSwapRequests(row.notice_sheet_id,[row.ready_status,row.ready_stamp],[paused,row.pause_stamp]);
      const body=JSON.stringify({requests});
      if(row.request_body!==body||request!==hash(JSON.stringify(['MP348_RELEASE_B_RAW_PAUSE_POST_V1',
        book,roundId,admissionGrant,operation,lease,readyDigest,':batchUpdate',body])))fail('READBACK_REQUIRED');
    }
    const jobSha256=hash(jobId);
    if(proof!==null){
      const observed=hash(JSON.stringify(['MP348_RELEASE_B_RAW_PAUSE_OBSERVATION_V1',book,roundId,operation,lease,readyDigest,
        row.observation_grant_digest,row.observation_fence,attempt,dispatch,request,row.origin_notice_identity,row.notice_style_digest,
        paused,row.pause_stamp]));
      if(!dispatch||![row.observation_grant_digest,row.observation_fence].every(value=>digest.test(value))||
        !identity.pilotUuid.test(row.observation_worker)||row.started_at>row.observer_approved||
        !within(row.verified_at,row.observer_approved,row.observer_expires,row.observer_revoked)||proof!==observed)fail('READBACK_REQUIRED');
      return {status:'B_RAW_PAUSE_RECORDED',jobSha256,bRawPauseSha256:proof,row};
    }
    if(row.current_month===0)return {status:'B_RAW_PAUSE_HISTORICAL_RECONCILE',jobSha256,row};
    if(row.lease_live===0)return {status:'B_RAW_PAUSE_LEASE_EXPIRED_RECONCILE',jobSha256,row};
    if(dispatch)return {status:'B_RAW_PAUSE_NEEDS_OBSERVATION',jobSha256,row};
    if(attempt)return {status:'B_RAW_PAUSE_PREPARATION_RECORDED',jobSha256,row};
    return {status:'B_RAW_PAUSE_NOT_OBSERVED',jobSha256,row};
  };
  const {row,status,...result}=await read();
  if(phase==='B_RAW_PAUSE_READ'||!row||
    status!==(mode==='DISPATCH'?'B_RAW_PAUSE_NOT_OBSERVED':'B_RAW_PAUSE_NEEDS_OBSERVATION'))return {status,...result};
  if(!digest.test(admissionPin))fail('ADMISSION_PIN_REQUIRED');
  const {job_id:jobId,ready_digest:readyDigest,admission_grant_digest:admissionGrantDigest,
    operation_token:operationToken,lease_token:leaseToken,owner_grant_digest:ownerGrant,lease_until:leaseUntil,
    posting_month:month,source_revision:sourceRevision,attempt_token:attempt,dispatch_token:dispatch,request_digest:request}=row;
  if(!digest.test(ownerGrant)||!Number.isSafeInteger(sourceRevision))fail('NOT_READY');
  const {jobSha256}=result;
  const exact=[roundId,book,fingerprint,jobId,readyDigest,ownerGrant,admissionGrantDigest,operationToken,leaseToken,leaseUntil,fence];
  const live=async()=>{
    const rows=await d1(`SELECT 1 AS ok FROM serial_pilot_release_b_raw_pause_retained b
      JOIN serial_pilot_release_b_writer_grants writer ON writer.grant_digest=b.owner_grant_digest
      JOIN serial_pilot_release_b_raw_grants admission ON admission.grant_digest=b.admission_grant_digest
      WHERE b.round_id=? AND b.spreadsheet_id=? AND b.incident_fingerprint=? AND b.job_id=? AND b.ready_digest=?
        AND b.owner_grant_digest=? AND b.admission_grant_digest=? AND b.raw_operation_token=? AND b.raw_lease_token=?
        AND b.raw_lease_until=? AND writer.external_fence_digest=? AND admission.external_fence_digest=writer.external_fence_digest
        AND b.source_revision=CAST(? AS INTEGER) LIMIT 2`,[...exact,sourceRevision]);
    const clock=Date.now();
    return rows.length===1&&rows[0].ok===1&&clock<Date.parse(leaseUntil)&&
      new Date(clock+7*60*60*1000).toISOString().slice(0,7)===month;
  };
  if(!await live())fail('NOT_READY');
  const previous=await d1(`SELECT grant_digest,
      CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED' WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END AS state
    FROM serial_pilot_release_b_raw_pause_grants WHERE round_id=? ORDER BY rowid DESC LIMIT 1`,[roundId]);
  const prior=previous[0];
  if(prior&&(!digest.test(prior.grant_digest)||!['PENDING','REVOKED','EXPIRED'].includes(prior.state)))fail('READBACK_REQUIRED');
  if(prior?.state==='PENDING')return {status:'B_RAW_PAUSE_APPROVAL_PENDING',jobSha256};
  await verifyProfile(version,{ISSUE348_ROUND_B_RAW_PAUSE_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const attested=await getScope(),workbookSha256=hash(book),reader=attested.bRawPauseReaderSha256;
  if(attested.workbookSha256!==workbookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(reader))fail('SCOPE_DRIFT');
  const priorDigest=prior?.grant_digest??'';
  const approvalSha256=hash(JSON.stringify(['malipang-348-b-raw-pause-approval-v1',mode,sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,fence,
    fingerprint,env.ROUND_ID_SHA256,jobSha256,admissionPin,sourceRevision,ownerGrant,leaseUntil,attempt,dispatch,request,reader,priorDigest]));
  if(phase.startsWith('B_PREPARE_'))return {status:'B_RAW_PAUSE_PREPARED',jobSha256,approvalSha256};
  await requireOwnerApproval('Approved #348 B RAW PAUSE '+mode+' SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try{
    if(!await live())fail('NOT_READY');
    // The trigger checks the live claim and original lease inside this write.
    // Keep the input query shallow so D1 can compile the trigger predicates.
    const issued=await d1(`INSERT INTO serial_pilot_release_b_raw_pause_grants
      (grant_digest,round_id,owner_grant_digest,admission_grant_digest,operation_token,lease_token,worker_version,reader_digest,
       external_fence_digest,mode,observer_attempt_token,approved_at,expires_at)
      SELECT ?,a.round_id,?,a.grant_digest,a.operation_token,a.lease_token,?,?,?,?,NULLIF(?,''),${now},
        min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 minutes'),a.lease_until,?)
      FROM serial_pilot_release_b_raw_admissions a WHERE a.round_id=? AND a.grant_digest=?
        AND a.operation_token=? AND a.lease_token=? AND a.lease_until=? AND ${now}<min(a.lease_until,?)
        AND COALESCE((SELECT grant_digest FROM serial_pilot_release_b_raw_pause_grants WHERE round_id=a.round_id
          ORDER BY rowid DESC LIMIT 1),'')=?
        AND (?='DISPATCH' OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_pause_spends s
          WHERE s.round_id=a.round_id AND s.attempt_token=? AND s.dispatch_token=? AND s.request_digest=?))
      RETURNING grant_digest,expires_at`,[approvalSha256,ownerGrant,version,reader,fence,mode,attempt??'',cutoff,
        roundId,admissionGrantDigest,operationToken,leaseToken,leaseUntil,cutoff,priorDigest,mode,attempt??'',dispatch??'',request??'']);
    const grant=issued[0];
    if(issued.length!==1||grant.grant_digest!==approvalSha256||!iso.test(grant.expires_at)||grant.expires_at>leaseUntil||
      grant.expires_at>cutoff)fail('READBACK_REQUIRED');
    await preflightWrite();
    if(!await live()||Date.now()>=Date.parse(grant.expires_at))fail('NOT_READY');
    const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'B_RAW_PAUSE',mode,jobId,
      selection:{roundId,fingerprint,jobId,readyDigest,admissionGrantDigest,operationToken,leaseToken,
        grantDigest:approvalSha256,externalFenceDigest:fence}});
    if(!reply.ok||reply.body.servedVersion!==version||
      (reply.body.outcome!=='RECONCILE'&&!(mode==='OBSERVE'&&reply.body.outcome==='PAUSE_RECORDED')))fail('READBACK_REQUIRED');
    const {row:current,...outcome}=await read();
    if(!current||current.job_id!==jobId||current.lease_token!==leaseToken||current.operation_token!==operationToken||
      current.admission_grant_digest!==admissionGrantDigest)fail('READBACK_REQUIRED');
    if(outcome.status==='B_RAW_PAUSE_RECORDED'&&(mode!=='OBSERVE'||current.observation_grant_digest!==approvalSha256||
      current.observation_worker!==version||current.observation_fence!==fence))fail('READBACK_REQUIRED');
    if(reply.body.outcome==='PAUSE_RECORDED'&&outcome.status!=='B_RAW_PAUSE_RECORDED')fail('READBACK_REQUIRED');
    if(await live()&&Date.now()<Date.parse(grant.expires_at)){
      // A settled reply allows retiring this invocation's grant immediately.
      // An uncertain transport never revokes a potentially in-flight grant.
      await preflightWrite();
      const revoked=await d1(`UPDATE serial_pilot_release_b_raw_pause_grants SET revoked_at=${now}
        WHERE grant_digest=? AND round_id=? AND worker_version=? AND mode=? AND lease_token=? AND operation_token=?
          AND revoked_at IS NULL AND expires_at>${now} AND strftime('%Y-%m','now','+7 hours')=? RETURNING grant_digest`,
        [approvalSha256,roundId,version,mode,leaseToken,operationToken,month]);
      if(revoked.length!==1||revoked[0].grant_digest!==approvalSha256)fail('READBACK_REQUIRED');
    }else if(outcome.status!=='B_RAW_PAUSE_HISTORICAL_RECONCILE'&&outcome.status!=='B_RAW_PAUSE_LEASE_EXPIRED_RECONCILE'){
      fail('READBACK_REQUIRED');
    }
    return outcome;
  }catch{
    fail('READBACK_REQUIRED');
  }
}
