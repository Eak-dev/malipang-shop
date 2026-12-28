import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import authority from '../dist/sheets/release-b-daily-proof.js';
import detail from '../dist/sheets/release-b-detail-admission.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const bDetailContinuationPhases=['B_DETAIL_CONTINUATION_READ','B_PREPARE_DETAIL_CONTINUATION','B_DETAIL_CONTINUATION'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const itemId=/^item_[A-Za-z0-9_-]{1,128}$/;
const iso=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const postingMonth="strftime('%Y-%m','now','+7 hours')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_integrity)';
const fail=code=>{throw Error('ISSUE348_B_DETAIL_CONTINUATION_'+code);};
const scopePin='p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=?';
const pending=`SELECT p.job_id,p.operation_token,p.lease_token,p.lease_until,p.admitted_at,p.pacing_limit,p.observer_fence,
    p.observation_digest,p.verified_at,p.source_revision,p.source_digest,p.plan_digest,p.owner_grant_digest,p.posting_month,
    p.detail_proof_digest,p.next_item_id
  FROM serial_pilot_release_b_detail_continuation_scope p
  WHERE ${scopePin} AND p.next_stage_index=CAST(? AS INTEGER) AND p.stage_index=p.next_stage_index-1
    AND p.observation_digest=? AND p.observer_fence=? AND ${integrity} LIMIT 2`;

export async function runBDetailContinuation(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fingerprint=env.ORIGIN_FINGERPRINT,fence=env.ORIGIN_FENCE_SHA256;
  const ordinal=String(env.ROUND_B_DETAIL_STAGE_INDEX??''),stage=Number(ordinal),readyDigest=env.ROUND_B_DETAIL_READY_SHA256;
  if(!/^[1-9]\d{0,2}$/.test(ordinal)||stage<2||stage>500)fail('STAGE_REQUIRED');
  const scope=[roundId,book,fingerprint,stage],unobserved={status:'B_DETAIL_CONTINUATION_NOT_OBSERVED',bDetailStageIndex:stage};
  const original=await d1(`SELECT 1 AS ok FROM serial_pilot_release_b_daily_dispatches b
    WHERE b.round_id=? AND ${authority.protectedBDailySpend}`,[roundId]);
  if(original.length!==1||original[0].ok!==1)return unobserved;
  const read=async()=>{
    const rows=await d1(`SELECT p.job_id,p.stage_index,p.item_id,p.item_count,p.plan_ready_digest,p.plan_digest,p.plan_json,
        p.source_revision,p.source_digest,n.prior_ready_digest,n.prior_operation_token,n.grant_digest,n.admission_token,
        n.operation_token,n.lease_token,n.lease_until,g.worker_version,g.external_fence_digest
      FROM serial_pilot_release_b_detail_continuation_lineage p
      JOIN serial_pilot_release_b_detail_continuations n ON n.operation_token=p.operation_token
        AND n.round_id=p.round_id AND n.plan_digest=p.plan_digest AND n.stage_index=p.stage_index AND n.item_id=p.item_id
        AND n.lease_token=p.lease_token AND n.lease_until=p.lease_until AND n.prior_ready_digest=p.predecessor_ready_digest
      JOIN serial_pilot_release_b_detail_continuation_grants g ON g.grant_digest=n.grant_digest
      WHERE ${scopePin} AND p.stage_index=CAST(? AS INTEGER) AND ${integrity} LIMIT 2`,scope);
    const row=rows[0];
    if(!row)return unobserved;
    const {job_id:jobId,prior_ready_digest:priorReady,grant_digest:grant,admission_token:admission,operation_token:operation,
      lease_token:lease,plan_digest:plan}=row;
    if(rows.length!==1||row.stage_index!==stage||!identity.isPilotJobId(jobId,false)||!Number.isSafeInteger(row.source_revision)||
      ![priorReady,grant,plan,row.source_digest,row.plan_ready_digest,row.external_fence_digest].every(value=>digest.test(value))||
      ![admission,operation,lease,row.prior_operation_token,row.worker_version].every(value=>identity.pilotUuid.test(value))||
      !iso.test(row.lease_until))fail('READBACK_REQUIRED');
    if(readyDigest&&readyDigest!==priorReady)fail('READY_DRIFT');
    let ordered;
    try{ordered=JSON.parse(row.plan_json);}catch{fail('READBACK_REQUIRED');}
    if(!Array.isArray(ordered)||ordered.length!==row.item_count||ordered.length>500||ordered[stage-1]!==row.item_id||
      !ordered.every(value=>typeof value==='string'&&itemId.test(value))||new Set(ordered).size!==ordered.length||
      JSON.stringify(ordered)!==row.plan_json||
      await detail.releaseBDetailPlanDigest(book,roundId,row.plan_ready_digest,row.source_revision,row.source_digest,ordered)!==plan)
      fail('READBACK_REQUIRED');
    return {status:'B_DETAIL_CONTINUATION_RECORDED',jobSha256:hash(jobId),bDetailStageIndex:stage,
      bDetailContinuationSha256:hash(JSON.stringify(['malipang-348-b-detail-continuation-receipt-v1',roundId,jobId,
        priorReady,grant,admission,plan,stage,operation,lease])),row};
  };
  const {row:historical,...retained}=await read();
  if(phase==='B_DETAIL_CONTINUATION_READ'||historical)return retained;
  if(!digest.test(readyDigest))fail('READY_PIN_REQUIRED');
  const [prior]=await d1(`SELECT grant_digest,
      CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED' WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END AS state
    FROM serial_pilot_release_b_detail_continuation_grants WHERE round_id=? AND stage_index=CAST(? AS INTEGER)
      ORDER BY rowid DESC LIMIT 1`,[roundId,stage]);
  if(prior&&(!digest.test(prior.grant_digest)||!['PENDING','REVOKED','EXPIRED'].includes(prior.state)))fail('READBACK_REQUIRED');
  if(prior?.state==='PENDING')return {status:'B_DETAIL_CONTINUATION_APPROVAL_PENDING',bDetailStageIndex:stage};
  const args=[...scope,readyDigest,fence];
  const rows=await d1(pending,args),row=rows[0];
  if(rows.length!==1||!identity.isPilotJobId(row.job_id,false)||!itemId.test(row.next_item_id)||
    ![row.operation_token,row.lease_token].every(value=>identity.pilotUuid.test(value))||
    ![row.owner_grant_digest,row.plan_digest,row.source_digest,row.detail_proof_digest].every(value=>digest.test(value))||
    ![row.verified_at,row.admitted_at,row.lease_until].every(value=>iso.test(value))||
    !Number.isSafeInteger(row.source_revision)||!Number.isSafeInteger(row.pacing_limit))fail('NOT_READY');
  const {job_id:jobId,operation_token:priorOperationToken,plan_digest:planDigest,owner_grant_digest:ownerGrant,
    posting_month:month,next_item_id:nextItem}=row;
  const changed=async()=>{
    const current=await d1(pending,args);
    return current.length!==1||Object.keys(row).some(name=>current[0][name]!==row[name]);
  };
  const monthCurrent=clock=>new Date(clock+7*60*60*1000).toISOString().slice(0,7)===month;
  await verifyProfile(version,{ISSUE348_ROUND_B_DETAIL_CONTINUATION_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const workbookSha256=hash(book),attested=await getScope(),reader=attested.bDetailContinuationReaderSha256;
  if(attested.workbookSha256!==workbookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(reader))fail('SCOPE_DRIFT');
  const priorDigest=prior?.grant_digest??'',jobSha256=hash(jobId);
  const approvalSha256=hash(JSON.stringify(['malipang-348-b-detail-continuation-approval-v1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,fence,
    fingerprint,env.ROUND_ID_SHA256,jobSha256,readyDigest,stage,nextItem,priorOperationToken,row.lease_token,row.lease_until,
    row.admitted_at,row.pacing_limit,planDigest,ownerGrant,row.detail_proof_digest,row.verified_at,row.source_revision,row.source_digest,reader,priorDigest]));
  if(phase==='B_PREPARE_DETAIL_CONTINUATION')return {status:'B_DETAIL_CONTINUATION_PREPARED',jobSha256,bDetailStageIndex:stage,approvalSha256};
  await requireOwnerApproval('Approved #348 B DETAIL continuation SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try{
    if(await changed()||!monthCurrent(Date.now()))fail('SCOPE_DRIFT');
    // The 0092 trigger rechecks the full retained cursor. Keep the INSERT source shallow for D1.
    const issued=await d1(`INSERT INTO serial_pilot_release_b_detail_continuation_grants
      (grant_digest,round_id,prior_operation_token,prior_ready_digest,plan_digest,stage_index,item_id,owner_grant_digest,
       worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
      SELECT ?,r.round_id,r.operation_token,r.observation_digest,?,r.next_stage_index,r.next_item_id,?,?,?,?,${now},
        min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'),?)
      FROM serial_pilot_release_b_detail_ready_results r WHERE r.round_id=? AND r.operation_token=? AND r.observation_digest=?
        AND r.verified_at=? AND r.next_stage='DETAIL' AND r.next_stage_index=CAST(? AS INTEGER) AND r.next_item_id=?
        AND ${postingMonth}=? AND ${now}<?
        AND COALESCE((SELECT grant_digest FROM serial_pilot_release_b_detail_continuation_grants
          WHERE round_id=r.round_id AND stage_index=r.next_stage_index ORDER BY rowid DESC LIMIT 1),'')=?
      RETURNING grant_digest,expires_at`,[approvalSha256,planDigest,ownerGrant,version,reader,fence,cutoff,
        roundId,priorOperationToken,readyDigest,row.verified_at,stage,nextItem,month,cutoff,priorDigest]);
    const grant=issued[0];
    if(issued.length!==1||grant.grant_digest!==approvalSha256||!iso.test(grant.expires_at)||grant.expires_at>cutoff)fail('READBACK_REQUIRED');
    const deadline=Date.parse(grant.expires_at);
    await preflightWrite();
    if(await changed()||Date.now()>=deadline||!monthCurrent(Date.now()))fail('SCOPE_DRIFT');
    const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'B_DETAIL_CONTINUE',mode:'RUN',jobId,
      selection:{roundId,fingerprint,jobId,priorOperationToken,readyDigest,planDigest,grantDigest:approvalSha256,externalFenceDigest:fence}});
    if(!reply.ok||reply.body.servedVersion!==version||reply.body.outcome!=='ADMITTED'||reply.body.stage!=='DETAIL'||
      reply.body.stageIndex!==stage)fail('READBACK_REQUIRED');
    const {row:saved,...result}=await read();
    const clock=Date.now();
    if(!saved||saved.job_id!==jobId||saved.grant_digest!==approvalSha256||saved.worker_version!==version||
      saved.external_fence_digest!==fence||saved.plan_digest!==planDigest||saved.prior_operation_token!==priorOperationToken||
      saved.operation_token!==reply.body.operationToken||saved.lease_token!==reply.body.leaseToken||
      clock>=deadline||clock>=Date.parse(saved.lease_until)||!monthCurrent(clock))fail('READBACK_REQUIRED');
    return result;
  }catch{
    fail('READBACK_REQUIRED');
  }
}
