import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import authority from '../dist/sheets/release-b-daily-proof.js';
import notice from '../dist/sheets/stable-edit-notice.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const bDetailPausePhases=[
  'B_DETAIL_PAUSE_READ','B_PREPARE_DETAIL_PAUSE_DISPATCH','B_DETAIL_PAUSE_DISPATCH',
  'B_PREPARE_DETAIL_PAUSE_OBSERVE','B_DETAIL_PAUSE_OBSERVE',
];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const stamp=/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const iso=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const bangkokMonth="strftime('%Y-%m','now','+7 hours')";
const paused='พักแก้ไฟล์';
const fail=code=>{throw Error('ISSUE348_B_DETAIL_PAUSE_'+code);};
const within=(at,approved,expires,revoked)=>iso.test(at)&&iso.test(approved)&&iso.test(expires)&&
  approved<=at&&at<expires&&(revoked===null||iso.test(revoked)&&at<=revoked);

export async function runBDetailPause(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fingerprint=env.ORIGIN_FINGERPRINT,fence=env.ORIGIN_FENCE_SHA256;
  const pin=env.ROUND_B_DETAIL_ADMISSION_SHA256;
  const ordinal=String(env.ROUND_B_DETAIL_STAGE_INDEX||'1');
  const stage=Number(ordinal);
  if(!/^[1-9]\d{0,2}$/.test(ordinal)||stage>500)fail('STAGE_REQUIRED');
  const mode=phase.endsWith('OBSERVE')?'OBSERVE':'DISPATCH',first=stage===1;
  const [admissions,admissionGrants]=first
    ? ['serial_pilot_release_b_detail_admissions','serial_pilot_release_b_detail_admission_grants']
    : ['serial_pilot_release_b_detail_continuations','serial_pilot_release_b_detail_continuation_grants'];
  const read=async()=>{
    const installed=await d1(`SELECT 1 AS ok
      WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_integrity)
        AND EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_dispatches b WHERE b.round_id=? AND ${authority.protectedBDailySpend})`,[roundId]);
    if(installed.length!==1||installed[0].ok!==1)fail('READBACK_REQUIRED');
    const rows=await d1(`SELECT p.job_id,p.predecessor_ready_digest,p.plan_digest,p.owner_grant_digest,p.source_revision,
        p.ready_status,p.ready_stamp,p.notice_sheet_id,p.origin_notice_identity,p.notice_style_digest,
        p.operation_token,p.lease_token,p.lease_until,p.posting_month,p.stage_index,p.item_id,
        p.posting_month=${bangkokMonth} AS current_month,p.lease_until>${now} AS lease_live,
        a.admission_token,a.grant_digest AS admission_grant_digest,g.external_fence_digest AS admission_fence
      FROM serial_pilot_release_b_detail_pause_lineage p
      JOIN ${admissions} a ON a.round_id=p.round_id AND a.stage_index=p.stage_index AND a.operation_token=p.operation_token
        AND a.lease_token=p.lease_token AND a.lease_until=p.lease_until AND a.plan_digest=p.plan_digest
      JOIN ${admissionGrants} g ON g.grant_digest=a.grant_digest AND g.round_id=p.round_id AND g.owner_grant_digest=p.owner_grant_digest
      WHERE p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=? AND p.stage_index=CAST(? AS INTEGER) LIMIT 2`,
      [roundId,book,fingerprint,stage]);
    const row=rows[0];
    if(!row)return {status:'B_DETAIL_PAUSE_NOT_OBSERVED',bDetailStageIndex:stage};
    const {job_id:jobId,predecessor_ready_digest:readyDigest,plan_digest:planDigest,admission_grant_digest:admissionGrant,
      admission_token:admission,operation_token:operation,lease_token:lease}=row;
    if(rows.length!==1||row.stage_index!==stage||!identity.isPilotJobId(jobId,false)||
      ![readyDigest,planDigest,admissionGrant].every(value=>digest.test(value))||
      ![admission,operation,lease].every(value=>identity.pilotUuid.test(value))||!iso.test(row.lease_until)||
      ![0,1].includes(row.current_month)||![0,1].includes(row.lease_live))fail('READBACK_REQUIRED');
    const admissionReceipt=hash(JSON.stringify(first
      ? ['malipang-348-b-detail-admission-receipt-v1',roundId,jobId,readyDigest,admissionGrant,admission,planDigest,operation,lease]
      : ['malipang-348-b-detail-continuation-receipt-v1',roundId,jobId,readyDigest,admissionGrant,admission,planDigest,stage,operation,lease]));
    if(pin&&pin!==admissionReceipt)fail('ADMISSION_DRIFT');
    const evidence=await d1(`SELECT a.attempt_token,a.pause_stamp,a.request_body,a.request_digest,a.prepared_at,
        writer.approved_at AS writer_approved,writer.expires_at AS writer_expires,writer.revoked_at AS writer_revoked,
        s.dispatch_token,s.started_at,r.observation_digest,r.observation_grant_digest,r.verified_at,
        observer.external_fence_digest AS observation_fence,observer.worker_version AS observation_worker,
        observer.approved_at AS observer_approved,observer.expires_at AS observer_expires,observer.revoked_at AS observer_revoked
      FROM serial_pilot_release_b_detail_pause_attempts a
      LEFT JOIN serial_pilot_release_b_detail_pause_grants writer ON writer.grant_digest=a.grant_digest AND writer.mode='DISPATCH'
        AND writer.operation_token=a.operation_token AND writer.round_id=a.round_id AND writer.stage_index=a.stage_index
        AND writer.owner_grant_digest=? AND writer.lease_token=? AND writer.plan_digest=? AND writer.expires_at<=?
      LEFT JOIN serial_pilot_release_b_detail_pause_spends s ON s.operation_token=a.operation_token
        AND s.attempt_token=a.attempt_token AND s.request_digest=a.request_digest
      LEFT JOIN serial_pilot_release_b_detail_pause_results r ON r.operation_token=a.operation_token
      LEFT JOIN serial_pilot_release_b_detail_pause_grants observer ON observer.grant_digest=r.observation_grant_digest
        AND observer.mode='OBSERVE' AND observer.operation_token=a.operation_token AND observer.round_id=a.round_id
        AND observer.stage_index=a.stage_index AND observer.observer_attempt_token=a.attempt_token
        AND observer.owner_grant_digest=writer.owner_grant_digest AND observer.lease_token=writer.lease_token
        AND observer.plan_digest=writer.plan_digest AND r.round_id=a.round_id AND r.stage_index=a.stage_index
        AND r.lease_token=observer.lease_token AND r.plan_digest=observer.plan_digest AND r.item_id=?
        AND r.attempt_token=a.attempt_token AND r.dispatch_token=s.dispatch_token
      WHERE a.operation_token=? AND a.round_id=? AND a.stage_index=CAST(? AS INTEGER) LIMIT 2`,
      [row.owner_grant_digest,lease,planDigest,row.lease_until,row.item_id,operation,roundId,stage]);
    if(evidence.length>1)fail('READBACK_REQUIRED');
    const item=evidence[0]??{attempt_token:null,dispatch_token:null,observation_digest:null};
    const {attempt_token:attempt,dispatch_token:dispatch,request_digest:request,observation_digest:receipt}=item;
    if(attempt!==null){
      if(!identity.pilotUuid.test(attempt)||!digest.test(request)||!stamp.test(item.pause_stamp)||
        !within(item.prepared_at,item.writer_approved,item.writer_expires,item.writer_revoked)||
        (dispatch!==null&&(!identity.pilotUuid.test(dispatch)||!within(item.started_at,item.writer_approved,item.writer_expires,item.writer_revoked)||
          item.started_at<item.prepared_at)))fail('READBACK_REQUIRED');
      const requests=notice.stableNoticeCompareAndSwapRequests(row.notice_sheet_id,[row.ready_status,row.ready_stamp],[paused,item.pause_stamp]);
      const body=JSON.stringify({requests});
      if(item.request_body!==body||request!==hash(JSON.stringify(['MP348_RELEASE_B_DETAIL_PAUSE_POST_V1',
        book,roundId,operation,lease,planDigest,readyDigest,stage,row.item_id,':batchUpdate',body])))fail('READBACK_REQUIRED');
    }
    const retained={row:{...row,...item},jobSha256:hash(jobId),bDetailStageIndex:stage};
    if(receipt!==null){
      const observed=hash(JSON.stringify(['MP348_RELEASE_B_DETAIL_PAUSE_OBSERVATION_V1',book,roundId,operation,lease,
        planDigest,readyDigest,stage,row.item_id,item.observation_grant_digest,item.observation_fence,attempt,dispatch,request,
        row.origin_notice_identity,row.notice_style_digest,paused,item.pause_stamp]));
      if(!dispatch||![item.observation_grant_digest,item.observation_fence].every(value=>digest.test(value))||
        !identity.pilotUuid.test(item.observation_worker)||item.started_at>item.observer_approved||
        !within(item.verified_at,item.observer_approved,item.observer_expires,item.observer_revoked)||receipt!==observed)fail('READBACK_REQUIRED');
      return {status:'B_DETAIL_PAUSE_RECORDED',bDetailPauseSha256:receipt,...retained};
    }
    if(row.current_month===0)return {status:'B_DETAIL_PAUSE_HISTORICAL_RECONCILE',...retained};
    // An original spend can be observed after expiry. This grants no Sheets write or further stage authority.
    if(dispatch)return {status:'B_DETAIL_PAUSE_NEEDS_OBSERVATION',...retained};
    if(attempt)return {status:'B_DETAIL_PAUSE_PREPARATION_RECORDED',...retained};
    if(row.lease_live===0)return {status:'B_DETAIL_PAUSE_LEASE_EXPIRED_RECONCILE',...retained};
    return {status:'B_DETAIL_PAUSE_NOT_OBSERVED',...retained};
  };
  const {row,status,...result}=await read();
  if(phase==='B_DETAIL_PAUSE_READ'||!row||
    status!==(mode==='DISPATCH'?'B_DETAIL_PAUSE_NOT_OBSERVED':'B_DETAIL_PAUSE_NEEDS_OBSERVATION'))return {status,...result};
  if(!digest.test(pin))fail('ADMISSION_PIN_REQUIRED');
  const {job_id:jobId,predecessor_ready_digest:readyDigest,plan_digest:planDigest,admission_grant_digest:admissionGrant,
    admission_token:admission,operation_token:operationToken,lease_token:leaseToken,lease_until:leaseUntil,
    owner_grant_digest:ownerGrant,posting_month:month,source_revision:sourceRevision,
    attempt_token:attempt,dispatch_token:dispatch,request_digest:request}=row;
  if(!digest.test(ownerGrant)||row.admission_fence!==fence||!Number.isSafeInteger(sourceRevision))fail('NOT_READY');
  const {jobSha256}=result;
  const live=async()=>{
    const rows=await d1(`SELECT 1 AS ok FROM serial_pilot_release_b_detail_pause_retained p
      WHERE p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=? AND p.job_id=? AND p.predecessor_ready_digest=?
        AND p.plan_digest=? AND p.owner_grant_digest=? AND p.stage_index=CAST(? AS INTEGER) AND p.operation_token=?
        AND p.lease_token=? AND p.lease_until=? AND p.source_revision=CAST(? AS INTEGER)
        AND (?='OBSERVE' OR p.lease_until>${now}) LIMIT 2`,
      [roundId,book,fingerprint,jobId,readyDigest,planDigest,ownerGrant,stage,operationToken,leaseToken,leaseUntil,sourceRevision,mode]);
    const clock=Date.now();
    return rows.length===1&&rows[0].ok===1&&(mode==='OBSERVE'||clock<Date.parse(leaseUntil))&&
      new Date(clock+7*60*60*1000).toISOString().slice(0,7)===month;
  };
  if(!await live())fail('NOT_READY');
  const [prior]=await d1(`SELECT grant_digest,
      CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED' WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END AS state
    FROM serial_pilot_release_b_detail_pause_grants WHERE round_id=? AND stage_index=CAST(? AS INTEGER)
      AND operation_token=? ORDER BY rowid DESC LIMIT 1`,[roundId,stage,operationToken]);
  if(prior&&(!digest.test(prior.grant_digest)||!['PENDING','REVOKED','EXPIRED'].includes(prior.state)))fail('READBACK_REQUIRED');
  if(prior?.state==='PENDING')return {status:'B_DETAIL_PAUSE_APPROVAL_PENDING',...result};
  await verifyProfile(version,{ISSUE348_ROUND_B_DETAIL_PAUSE_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const attested=await getScope(),workbookSha256=hash(book),reader=attested.bDetailPauseReaderSha256;
  if(attested.workbookSha256!==workbookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(reader))fail('SCOPE_DRIFT');
  const priorDigest=prior?.grant_digest??'';
  const approvalSha256=hash(JSON.stringify(['malipang-348-b-detail-pause-approval-v1',mode,sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,fence,
    fingerprint,env.ROUND_ID_SHA256,jobSha256,pin,stage,planDigest,sourceRevision,ownerGrant,operationToken,leaseToken,
    leaseUntil,attempt,dispatch,request,reader,priorDigest]));
  if(phase.startsWith('B_PREPARE_'))return {status:'B_DETAIL_PAUSE_PREPARED',...result,approvalSha256};
  await requireOwnerApproval('Approved #348 B DETAIL PAUSE '+mode+' SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try{
    if(!await live())fail('NOT_READY');
    // Use shallow input rows. The 0088 trigger checks the current provider scope and spent request.
    const issued=await d1(`INSERT INTO serial_pilot_release_b_detail_pause_grants
      (grant_digest,round_id,owner_grant_digest,stage_index,operation_token,lease_token,plan_digest,worker_version,reader_digest,
       external_fence_digest,mode,observer_attempt_token,approved_at,expires_at)
      SELECT ?,a.round_id,?,a.stage_index,a.operation_token,a.lease_token,a.plan_digest,?,?,?,?,NULLIF(?,''),${now},
        min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 minutes'),?,CASE WHEN ?='DISPATCH' THEN a.lease_until ELSE ? END)
      FROM ${admissions} a WHERE a.round_id=? AND a.stage_index=CAST(? AS INTEGER)
        AND a.operation_token=? AND a.lease_token=? AND a.lease_until=? AND a.plan_digest=? AND a.grant_digest=? AND a.admission_token=?
        AND ${now}<? AND ${bangkokMonth}=? AND (?='OBSERVE' OR a.lease_until>${now})
        AND COALESCE((SELECT grant_digest FROM serial_pilot_release_b_detail_pause_grants
          WHERE operation_token=a.operation_token ORDER BY rowid DESC LIMIT 1),'')=?
        AND (?='DISPATCH' OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_spends s
          WHERE s.operation_token=a.operation_token AND s.attempt_token=? AND s.dispatch_token=? AND s.request_digest=?))
      RETURNING grant_digest,expires_at`,
      [approvalSha256,ownerGrant,version,reader,fence,mode,attempt??'',cutoff,mode,cutoff,
        roundId,stage,operationToken,leaseToken,leaseUntil,planDigest,admissionGrant,admission,cutoff,month,mode,
        priorDigest,mode,attempt??'',dispatch??'',request??'']);
    const grant=issued[0];
    if(issued.length!==1||grant.grant_digest!==approvalSha256||!iso.test(grant.expires_at)||
      grant.expires_at>cutoff||(mode==='DISPATCH'&&grant.expires_at>leaseUntil))fail('READBACK_REQUIRED');
    await preflightWrite();
    if(!await live()||Date.now()>=Date.parse(grant.expires_at))fail('NOT_READY');
    const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'B_DETAIL_PAUSE',mode,jobId,
      selection:{roundId,fingerprint,jobId,readyDigest,planDigest,operationToken,leaseToken,
        grantDigest:approvalSha256,externalFenceDigest:fence}});
    const recorded=mode==='OBSERVE'&&reply.body.outcome==='PAUSE_RECORDED'&&reply.body.stage==='DETAIL'&&reply.body.stageIndex===stage;
    if(!reply.ok||reply.body.servedVersion!==version||(!recorded&&reply.body.outcome!=='RECONCILE'))fail('READBACK_REQUIRED');
    const {row:current,...outcome}=await read();
    if(!current||current.job_id!==jobId||current.operation_token!==operationToken||current.lease_token!==leaseToken||
      current.admission_grant_digest!==admissionGrant||current.plan_digest!==planDigest)fail('READBACK_REQUIRED');
    if(outcome.status==='B_DETAIL_PAUSE_RECORDED'&&(mode!=='OBSERVE'||current.observation_grant_digest!==approvalSha256||
      current.observation_worker!==version||current.observation_fence!==fence))fail('READBACK_REQUIRED');
    if(recorded&&outcome.status!=='B_DETAIL_PAUSE_RECORDED')fail('READBACK_REQUIRED');
    if(await live()&&Date.now()<Date.parse(grant.expires_at)){
      // Withdraw just this settled grant. An ambiguous response leaves it fenced until expiry or revocation.
      await preflightWrite();
      const revoked=await d1(`UPDATE serial_pilot_release_b_detail_pause_grants SET revoked_at=${now}
        WHERE grant_digest=? AND round_id=? AND stage_index=CAST(? AS INTEGER) AND worker_version=? AND mode=?
          AND lease_token=? AND operation_token=? AND revoked_at IS NULL AND expires_at>${now}
          AND ${bangkokMonth}=? RETURNING grant_digest`,[approvalSha256,roundId,stage,version,mode,leaseToken,operationToken,month]);
      if(revoked.length!==1||revoked[0].grant_digest!==approvalSha256)fail('READBACK_REQUIRED');
    }else if(outcome.status!=='B_DETAIL_PAUSE_HISTORICAL_RECONCILE'&&outcome.status!=='B_DETAIL_PAUSE_LEASE_EXPIRED_RECONCILE'){
      fail('READBACK_REQUIRED');
    }
    return outcome;
  }catch{
    fail('READBACK_REQUIRED');
  }
}
