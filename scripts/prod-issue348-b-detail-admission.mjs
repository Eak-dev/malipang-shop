import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import authority from '../dist/sheets/release-b-daily-proof.js';
import detail from '../dist/sheets/release-b-detail-admission.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const bDetailAdmissionPhases=['B_DETAIL_ADMISSION_READ','B_PREPARE_DETAIL_ADMISSION','B_DETAIL_ADMISSION'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const itemId=/^item_[A-Za-z0-9_-]{1,128}$/;
const fail=code=>{throw Error('ISSUE348_B_DETAIL_ADMISSION_'+code);};
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const pins=`p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=?
  AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_integrity)`;
const candidate=`SELECT p.job_id,p.owner_grant_digest,p.source_revision,p.source_digest,p.detail_ready_digest,
    p.detail_ready_verified_at,p.raw_operation_token,p.raw_lease_token,p.raw_lease_until
  FROM serial_pilot_release_b_detail_admission_scope p
  JOIN serial_pilot_release_b_raw_ready_results ready ON ready.round_id=p.round_id AND ready.observation_digest=p.detail_ready_digest
  JOIN serial_pilot_release_b_raw_ready_grants observer ON observer.grant_digest=ready.observation_grant_digest
    AND observer.external_fence_digest=?
  WHERE ${pins} AND p.detail_ready_digest=?
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions a WHERE a.round_id=p.round_id)`;

export async function runBDetailAdmission(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fingerprint=env.ORIGIN_FINGERPRINT,scope=[roundId,book,fingerprint];
  const readyDigest=env.ROUND_B_RAW_READY_SHA256;
  const original=await d1(`SELECT 1 AS ok FROM serial_pilot_release_b_daily_dispatches b
    WHERE b.round_id=? AND ${authority.protectedBDailySpend}`,[roundId]);
  if(original.length!==1||original[0].ok!==1)return {status:'B_DETAIL_ADMISSION_NOT_OBSERVED'};
  const read=async()=>{
    const rows=await d1(`SELECT p.job_id,p.detail_ready_digest,p.detail_admission_grant_digest,p.detail_admission_token,
        p.plan_json,p.plan_digest,p.item_count,p.first_item_id,p.next_stage,p.source_revision,p.source_digest,p.detail_worker,
        p.detail_operation_token,p.detail_lease_token
      FROM serial_pilot_release_b_detail_admission_intents p
      WHERE ${pins}
        AND (p.next_stage='FINAL' OR EXISTS(SELECT 1 FROM stable_recovery_operations applied
          WHERE applied.operation_token=p.detail_operation_token AND applied.epoch_id=p.epoch_id
            AND applied.admitted_at=p.detail_admitted_at
            AND (applied.state='ADMITTED' AND applied.verified_at IS NULL OR
              applied.state='VERIFIED' AND applied.verified_at>=applied.admitted_at))) LIMIT 2`,scope);
    if(!rows.length)return {status:'B_DETAIL_ADMISSION_NOT_OBSERVED'};
    const row=rows[0];
    if(rows.length!==1||!identity.isPilotJobId(row.job_id,false)||!Number.isSafeInteger(row.source_revision)||
      ![row.detail_ready_digest,row.detail_admission_grant_digest,row.plan_digest,row.source_digest].every(value=>digest.test(value))||
      ![row.detail_admission_token,row.detail_worker].every(token=>identity.pilotUuid.test(token)))fail('READBACK_REQUIRED');
    if(readyDigest&&readyDigest!==row.detail_ready_digest)fail('READY_DRIFT');
    let ordered;
    try{ordered=JSON.parse(row.plan_json);}catch{fail('READBACK_REQUIRED');}
    if(!Array.isArray(ordered)||ordered.length!==row.item_count||ordered.length>500||
      !ordered.every(value=>typeof value==='string'&&itemId.test(value))||new Set(ordered).size!==ordered.length||
      JSON.stringify(ordered)!==row.plan_json||(ordered[0]??null)!==row.first_item_id||
      row.next_stage!==(ordered.length?'DETAIL':'FINAL')||
      (ordered.length?![row.detail_operation_token,row.detail_lease_token].every(token=>identity.pilotUuid.test(token))
        : row.detail_operation_token!==null||row.detail_lease_token!==null)||
      await detail.releaseBDetailPlanDigest(book,roundId,row.detail_ready_digest,row.source_revision,row.source_digest,ordered)!==row.plan_digest)
      fail('READBACK_REQUIRED');
    return {status:'B_DETAIL_ADMISSION_RECORDED',jobSha256:hash(row.job_id),nextStage:row.next_stage,itemCount:row.item_count,
      bDetailPlanSha256:row.plan_digest,bDetailAdmissionSha256:hash(JSON.stringify(['malipang-348-b-detail-admission-receipt-v1',
        roundId,row.job_id,row.detail_ready_digest,row.detail_admission_grant_digest,row.detail_admission_token,
        row.plan_digest,row.detail_operation_token,row.detail_lease_token])),grant:row.detail_admission_grant_digest,worker:row.detail_worker};
  };
  const {grant:_grant,worker:_worker,...retained}=await read();
  if(phase==='B_DETAIL_ADMISSION_READ'||retained.status==='B_DETAIL_ADMISSION_RECORDED')return retained;
  const [previous]=await d1(`SELECT g.grant_digest,
      CASE WHEN g.revoked_at IS NOT NULL THEN 'REVOKED' WHEN g.expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END state
    FROM serial_pilot_release_b_detail_admission_grants g JOIN serial_pilot_release_b_detail_ready_lineage p ON p.round_id=g.round_id
    WHERE ${pins} ORDER BY g.rowid DESC LIMIT 1`,scope);
  if(previous&&(!digest.test(previous.grant_digest)||!['PENDING','REVOKED','EXPIRED'].includes(previous.state)))fail('READBACK_REQUIRED');
  if(previous?.state==='PENDING')return {status:'B_DETAIL_ADMISSION_APPROVAL_PENDING'};
  await verifyProfile(version,{ISSUE348_ROUND_B_DETAIL_ADMISSION_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const attested=await getScope(),workbookSha256=hash(book),reader=attested.bDetailAdmissionReaderSha256;
  if(attested.workbookSha256!==workbookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(reader))
    fail('SCOPE_DRIFT');
  const args=[env.ORIGIN_FENCE_SHA256,...scope,readyDigest];
  const rows=await d1(candidate,args),row=rows[0];
  if(rows.length!==1||!identity.isPilotJobId(row.job_id,false)||!Number.isSafeInteger(row.source_revision)||
    ![row.source_digest,row.owner_grant_digest].every(value=>digest.test(value))||
    ![row.raw_operation_token,row.raw_lease_token].every(token=>identity.pilotUuid.test(token)))fail('NOT_READY');
  const jobId=row.job_id,jobSha256=hash(jobId),priorDigest=previous?.grant_digest??'';
  const approvalSha256=hash(JSON.stringify(['malipang-348-b-detail-admission-approval-v1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,
    env.ORIGIN_FENCE_SHA256,fingerprint,env.ROUND_ID_SHA256,jobSha256,reader,readyDigest,row.owner_grant_digest,
    row.source_revision,row.source_digest,row.detail_ready_verified_at,row.raw_operation_token,row.raw_lease_token,row.raw_lease_until,priorDigest]));
  if(phase==='B_PREPARE_DETAIL_ADMISSION')return {status:'B_DETAIL_ADMISSION_PREPARED',jobSha256,approvalSha256};
  await requireOwnerApproval('Approved #348 B DETAIL admission SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try{
    const current=await d1(candidate,args);
    if(current.length!==1||Object.keys(row).some(key=>row[key]!==current[0][key]))fail('SCOPE_DRIFT');
    // Existing D1 trigger proves the exact, still-live RAW predecessor.
    const inserted=await d1(`INSERT INTO serial_pilot_release_b_detail_admission_grants
      (grant_digest,round_id,owner_grant_digest,ready_digest,worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
      SELECT ?,r.round_id,?,r.observation_digest,?,?,?,${now},
        min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'),?,?)
      FROM serial_pilot_release_b_raw_ready_results r
      JOIN serial_pilot_release_b_raw_admissions a ON a.round_id=r.round_id AND a.operation_token=? AND a.lease_token=? AND a.lease_until=?
      WHERE r.round_id=? AND r.observation_digest=? AND r.verified_at=? AND ${now}<min(a.lease_until,?)
        AND COALESCE((SELECT grant_digest FROM serial_pilot_release_b_detail_admission_grants
          WHERE round_id=r.round_id ORDER BY rowid DESC LIMIT 1),'')=?
      RETURNING grant_digest`,[approvalSha256,row.owner_grant_digest,version,reader,env.ORIGIN_FENCE_SHA256,cutoff,
        row.raw_lease_until,row.raw_operation_token,row.raw_lease_token,row.raw_lease_until,roundId,readyDigest,
        row.detail_ready_verified_at,cutoff,priorDigest]);
    if(inserted.length!==1||inserted[0].grant_digest!==approvalSha256)fail('READBACK_REQUIRED');
    await preflightWrite();
    const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'B_DETAIL_ADMIT',mode:'RUN',jobId,
      selection:{roundId,fingerprint,jobId,readyDigest,grantDigest:approvalSha256,externalFenceDigest:env.ORIGIN_FENCE_SHA256}});
    if(!reply.ok||reply.body.servedVersion!==version||!['ADMITTED','FINAL_RECORDED'].includes(reply.body.outcome))fail('READBACK_REQUIRED');
    const {grant,worker,...result}=await read();
    if(result.status!=='B_DETAIL_ADMISSION_RECORDED'||grant!==approvalSha256||worker!==version||
      result.nextStage!==(reply.body.outcome==='ADMITTED'?'DETAIL':'FINAL'))fail('READBACK_REQUIRED');
    return result;
  }catch{
    fail('READBACK_REQUIRED');
  }
}
