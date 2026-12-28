import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import authority from '../dist/sheets/release-b-daily-proof.js';
import detail from '../dist/sheets/release-b-detail-admission.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const bFinalAdmissionPhases=['B_FINAL_ADMISSION_READ','B_PREPARE_FINAL_ADMISSION','B_FINAL_ADMISSION'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const itemId=/^item_[A-Za-z0-9_-]{1,128}$/;
const iso=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const postingMonth="strftime('%Y-%m','now','+7 hours')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_b_final_admission_integrity)';
const scoped='p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=?';
const fail=code=>{throw Error('ISSUE348_B_FINAL_ADMISSION_'+code);};
const detailAdmission=`JOIN serial_pilot_release_b_detail_admissions a ON a.round_id=p.round_id
  AND a.plan_digest=p.plan_digest AND a.ready_digest=p.plan_ready_digest AND a.item_count=p.item_count`;

const pending=`SELECT p.job_id,p.owner_grant_digest,p.source_stage,p.stage_index,p.item_count,p.plan_digest,p.plan_ready_digest,p.plan_json,
    p.ready_digest,p.proof_digest,p.cursor_at,p.operation_token,p.lease_token,p.lease_until,p.admitted_at,p.pacing_limit,
    p.source_revision,p.source_digest,p.posting_month,a.admission_token AS detail_admission_token,a.grant_digest AS detail_admission_grant,
    CASE WHEN p.source_stage='EXPENSE_RAW' THEN empty_grant.external_fence_digest ELSE observer.external_fence_digest END AS predecessor_fence
  FROM serial_pilot_release_b_final_admission_scope p
  ${detailAdmission}
  JOIN serial_pilot_release_b_detail_admission_grants empty_grant ON empty_grant.grant_digest=a.grant_digest
  LEFT JOIN serial_pilot_release_b_detail_ready_results last ON last.round_id=p.round_id AND last.operation_token=p.operation_token
    AND last.observation_digest=p.ready_digest AND last.next_stage='FINAL' AND last.stage_index=p.item_count
  LEFT JOIN serial_pilot_release_b_detail_ready_grants observer ON observer.grant_digest=last.observation_grant_digest
  WHERE ${scoped} AND ${integrity} LIMIT 2`;

async function verifyPredecessor(row,roundId,book,pin){
  const {job_id:job,source_stage:source,item_count:count,stage_index:ordinal,plan_digest:plan,
    plan_ready_digest:planReady,ready_digest:ready,detail_admission_grant:grant,detail_admission_token:admission}=row;
  if(!identity.isPilotJobId(job,false)||!Number.isSafeInteger(count)||count<0||count>500||ordinal!==count||
    source!==(count===0?'EXPENSE_RAW':'DETAIL')||!Number.isSafeInteger(row.source_revision)||
    ![plan,planReady,ready,row.source_digest].every(value=>digest.test(value)))fail('READBACK_REQUIRED');
  let ordered;
  try{ordered=JSON.parse(row.plan_json);}catch{fail('READBACK_REQUIRED');}
  if(!Array.isArray(ordered)||ordered.length!==count||!ordered.every(value=>typeof value==='string'&&itemId.test(value))||
    new Set(ordered).size!==count||JSON.stringify(ordered)!==row.plan_json||
    await detail.releaseBDetailPlanDigest(book,roundId,planReady,row.source_revision,row.source_digest,ordered)!==plan)
    fail('READBACK_REQUIRED');
  if(count===0&&(ready!==planReady||!digest.test(grant)||!identity.pilotUuid.test(admission)))fail('READBACK_REQUIRED');
  const predecessor=count===0?hash(JSON.stringify(['malipang-348-b-detail-admission-receipt-v1',
    roundId,job,ready,grant,admission,plan,null,null])):ready;
  if(pin&&predecessor!==pin)fail('PREDECESSOR_DRIFT');
}

export async function runBFinalAdmission(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fingerprint=env.ORIGIN_FINGERPRINT,fence=env.ORIGIN_FENCE_SHA256,pin=env.ROUND_B_FINAL_PREDECESSOR_SHA256;
  const scope=[roundId,book,fingerprint],unobserved={status:'B_FINAL_ADMISSION_NOT_OBSERVED'};
  const original=await d1(`SELECT 1 AS ok FROM serial_pilot_release_b_daily_dispatches b
    WHERE b.round_id=? AND ${authority.protectedBDailySpend}`,[roundId]);
  if(original.length!==1||original[0].ok!==1)return unobserved;
  const read=async()=>{
    const rows=await d1(`SELECT p.job_id,p.source_stage,p.stage_index,p.item_count,p.plan_digest,p.plan_ready_digest,p.plan_json,
        p.ready_digest,p.operation_token,p.source_revision,p.source_digest,a.admission_token AS detail_admission_token,
        a.grant_digest AS detail_admission_grant,p.final_admission_token,p.final_admission_grant_digest,p.final_admission_worker,
        p.final_admission_fence,p.final_operation_token,p.final_lease_token,p.final_lease_until
      FROM serial_pilot_release_b_final_admission_lineage p ${detailAdmission}
      WHERE ${scoped} AND ${integrity} LIMIT 2`,scope);
    const row=rows[0];
    if(!row)return unobserved;
    const {job_id:jobId,source_stage:source,ready_digest:ready,item_count:itemCount,plan_digest:plan,
      final_admission_grant_digest:grant,final_admission_token:admission,final_operation_token:operation,
      final_lease_token:lease}=row;
    if(rows.length!==1||![grant,row.final_admission_fence].every(value=>digest.test(value))||
      ![admission,operation,lease,row.operation_token,row.final_admission_worker].every(value=>identity.pilotUuid.test(value))||
      !iso.test(row.final_lease_until))fail('READBACK_REQUIRED');
    await verifyPredecessor(row,roundId,book,pin);
    return {status:'B_FINAL_ADMISSION_RECORDED',jobSha256:hash(jobId),itemCount,
      bFinalAdmissionSha256:hash(JSON.stringify(['malipang-348-b-final-admission-receipt-v1',roundId,jobId,
        source,ready,grant,admission,plan,itemCount,operation,lease])),row};
  };
  const {row:historical,...retained}=await read();
  if(phase==='B_FINAL_ADMISSION_READ'||historical)return retained;
  if(!digest.test(pin))fail('PREDECESSOR_PIN_REQUIRED');
  const [prior]=await d1(`SELECT grant_digest,
      CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED' WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END AS state
    FROM serial_pilot_release_b_final_admission_grants WHERE round_id=? ORDER BY rowid DESC LIMIT 1`,[roundId]);
  if(prior&&(!digest.test(prior.grant_digest)||!['PENDING','REVOKED','EXPIRED'].includes(prior.state)))fail('READBACK_REQUIRED');
  if(prior?.state==='PENDING')return {status:'B_FINAL_ADMISSION_APPROVAL_PENDING'};
  const rows=await d1(pending,scope),row=rows[0];
  if(rows.length!==1||![row.operation_token,row.lease_token].every(value=>identity.pilotUuid.test(value))||
    ![row.owner_grant_digest,row.proof_digest].every(value=>digest.test(value))||!digest.test(fence)||row.predecessor_fence!==fence||
    ![row.cursor_at,row.admitted_at,row.lease_until].every(value=>iso.test(value))||!Number.isSafeInteger(row.pacing_limit))
    fail('NOT_READY');
  await verifyPredecessor(row,roundId,book,pin);
  const {job_id:jobId,source_stage:sourceStage,stage_index:priorOrdinal,item_count:itemCount,plan_digest:planDigest,
    ready_digest:readyDigest,operation_token:priorOperationToken,owner_grant_digest:ownerGrant,posting_month:month}=row;
  const changed=async()=>{
    const current=await d1(pending,scope);
    return current.length!==1||Object.keys(row).some(name=>current[0][name]!==row[name]);
  };
  const monthCurrent=clock=>new Date(clock+7*60*60*1000).toISOString().slice(0,7)===month;
  await verifyProfile(version,{ISSUE348_ROUND_B_FINAL_ADMISSION_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const workbookSha256=hash(book),attested=await getScope(),reader=attested.bFinalAdmissionReaderSha256;
  if(attested.workbookSha256!==workbookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(reader))fail('SCOPE_DRIFT');
  const priorDigest=prior?.grant_digest??'',jobSha256=hash(jobId);
  const approvalSha256=hash(JSON.stringify(['malipang-348-b-final-admission-approval-v1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,fence,
    fingerprint,env.ROUND_ID_SHA256,jobSha256,pin,readyDigest,sourceStage,priorOrdinal,itemCount,priorOperationToken,row.lease_token,
    row.lease_until,row.admitted_at,row.pacing_limit,planDigest,ownerGrant,row.proof_digest,row.cursor_at,row.source_revision,
    row.source_digest,reader,priorDigest]));
  if(phase==='B_PREPARE_FINAL_ADMISSION')return {status:'B_FINAL_ADMISSION_PREPARED',jobSha256,itemCount,approvalSha256};
  await requireOwnerApproval('Approved #348 B FINAL admission SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try{
    if(await changed()||!monthCurrent(Date.now()))fail('SCOPE_DRIFT');
    // The 0093 trigger rechecks all terminal witnesses. Keep the insert source compact.
    const issued=await d1(`INSERT INTO serial_pilot_release_b_final_admission_grants
      (grant_digest,round_id,owner_grant_digest,prior_operation_token,source_stage,ready_digest,plan_digest,item_count,
       worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
      SELECT ?,b.round_id,b.owner_grant_digest,?,?,?,?,CAST(? AS INTEGER),?,?,?,${now},
        min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'),?)
      FROM serial_pilot_release_b_reservations b WHERE b.round_id=? AND b.owner_grant_digest=?
        AND b.spreadsheet_id=? AND b.incident_fingerprint=? AND b.posting_month=? AND b.posting_month=${postingMonth} AND ${now}<?
        AND COALESCE((SELECT grant_digest FROM serial_pilot_release_b_final_admission_grants
          WHERE round_id=b.round_id ORDER BY rowid DESC LIMIT 1),'')=?
      RETURNING grant_digest,expires_at`,[approvalSha256,priorOperationToken,sourceStage,readyDigest,planDigest,itemCount,
        version,reader,fence,cutoff,roundId,ownerGrant,book,fingerprint,month,cutoff,priorDigest]);
    const grant=issued[0];
    if(issued.length!==1||grant.grant_digest!==approvalSha256||!iso.test(grant.expires_at)||grant.expires_at>cutoff)fail('READBACK_REQUIRED');
    const deadline=Date.parse(grant.expires_at);
    await preflightWrite();
    if(await changed()||Date.now()>=deadline||!monthCurrent(Date.now()))fail('SCOPE_DRIFT');
    const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'B_FINAL_ADMIT',mode:'RUN',jobId,
      selection:{roundId,fingerprint,jobId,priorOperationToken,sourceStage,readyDigest,planDigest,
        grantDigest:approvalSha256,externalFenceDigest:fence}});
    if(!reply.ok||reply.body.servedVersion!==version||reply.body.outcome!=='ADMITTED'||reply.body.stage!=='FINAL'||
      reply.body.itemCount!==itemCount)fail('READBACK_REQUIRED');
    const {row:saved,...result}=await read();
    const clock=Date.now();
    if(!saved||saved.job_id!==jobId||saved.final_admission_grant_digest!==approvalSha256||saved.final_admission_worker!==version||
      saved.final_admission_fence!==fence||saved.plan_digest!==planDigest||saved.operation_token!==priorOperationToken||
      saved.source_stage!==sourceStage||saved.final_operation_token!==reply.body.operationToken||
      saved.final_lease_token!==reply.body.leaseToken||clock>=deadline||clock>=Date.parse(saved.final_lease_until)||
      !monthCurrent(clock))fail('READBACK_REQUIRED');
    return result;
  }catch{
    fail('READBACK_REQUIRED');
  }
}
