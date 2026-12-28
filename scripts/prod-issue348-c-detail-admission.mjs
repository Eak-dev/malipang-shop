import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import ready from '../dist/sheets/release-c-raw-ready.js';
import detail from '../dist/sheets/release-c-detail-admission.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const cDetailAdmissionPhases=['C_DETAIL_ADMISSION_READ','C_PREPARE_DETAIL_ADMISSION','C_DETAIL_ADMISSION'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const sha256=/^[a-f0-9]{64}$/;
const fail=code=>{throw Error('ISSUE348_C_DETAIL_ADMISSION_'+code);};
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const month="strftime('%Y-%m','now','+7 hours')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_admission_integrity)';
const scope='p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=?';
const ordered=`SELECT item_id FROM expense_document_items WHERE expense_id=? ORDER BY created_at,item_id LIMIT 501`;

export async function runCDetailAdmission(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const pin=env.ROUND_C_RAW_READY_SHA256,externalFence=env.ORIGIN_FENCE_SHA256,fingerprint=env.ORIGIN_FINGERPRINT;
  const keys=[roundId,book,fingerprint];
  if(!cDetailAdmissionPhases.includes(phase))fail('UNSUPPORTED');
  if((phase!=='C_DETAIL_ADMISSION_READ'||pin)&&!sha256.test(pin))fail('READY_REQUIRED');

  const priorRows=await d1(`SELECT p.* FROM serial_pilot_release_c_raw_ready_positive p
    WHERE ${scope} AND ${integrity} LIMIT 2`,keys);
  if(!priorRows.length&&phase==='C_DETAIL_ADMISSION_READ')return {status:'C_DETAIL_ADMISSION_NOT_OBSERVED'};
  if(priorRows.length!==1)fail('NOT_READY');
  const p=priorRows[0],jobId=p.c_job_id,readyDigest=p.raw_ready_digest;
  if(pin&&pin!==readyDigest)fail('READY_DRIFT');
  if(!identity.isPilotJobId(jobId,false)||p.spreadsheet_id!==book||p.round_id!==roundId||p.incident_fingerprint!==fingerprint||
    ![p.raw_operation_token,p.raw_lease_token,p.raw_ready_attempt_token,p.raw_ready_dispatch_token].every(v=>identity.pilotUuid.test(v))||
    p.raw_operation_token===p.raw_lease_token||![readyDigest,p.raw_proof_digest,p.raw_preimage_digest,p.c_source_digest,p.raw_proof_fence,
      p.raw_ready_dispatch_grant_digest,p.raw_ready_observer_grant_digest,p.raw_ready_request_digest].every(v=>sha256.test(v))||
    ![p.c_source_revision,p.raw_pacing_total_admissions,p.raw_pacing_admitted_ms].every(Number.isSafeInteger)||
    p.raw_ready_dispatch_fence!==p.raw_proof_fence||p.raw_ready_observer_fence!==p.raw_proof_fence||
    !await ready.verifyReleaseCRawReadyEvidence(book,{roundId,cJobId:jobId,rawProofDigest:p.raw_proof_digest,
      operationToken:p.raw_operation_token,leaseToken:p.raw_lease_token,grantDigest:p.raw_ready_observer_grant_digest,
      externalFenceDigest:p.raw_ready_observer_fence},p))fail('READY_DRIFT');
  const cJobSha256=hash(jobId);
  const lineage=async live=>{
    const guard=detail.cDetailAdmissionOrigin(p,live);
    const rows=await d1(guard.sql,guard.args);
    if(rows.length!==1||rows[0].ok!==1)fail('LINEAGE_REQUIRED');
    return guard;
  };
  const read=async expected=>{
    const rows=await d1(`SELECT p.*,g.reader_digest FROM serial_pilot_release_c_detail_transition p
      JOIN serial_pilot_release_c_detail_admission_grants g ON g.round_id=p.round_id AND g.grant_digest=p.grant_digest
      WHERE ${scope} AND ${integrity} LIMIT 2`,keys);
    if(!rows.length){
      const orphan=await d1('SELECT receipt_digest FROM serial_pilot_release_c_detail_plans WHERE round_id=?',[roundId]);
      if(orphan.length)fail('READBACK_REQUIRED');
      return null;
    }
    const r=rows[0];
    if(rows.length!==1||r.c_job_id!==jobId||r.detail_fence!==p.raw_proof_fence||!identity.pilotUuid.test(r.detail_worker)||
      !sha256.test(r.reader_digest)||r.raw_operation_token!==p.raw_operation_token||r.raw_lease_token!==p.raw_lease_token||
      r.raw_lease_until!==p.raw_lease_until||r.raw_pacing_total_admissions!==p.raw_pacing_total_admissions||
      ![r.plan_digest,r.receipt_digest,r.grant_digest].every(v=>sha256.test(v))||
      (expected&&(expected.grant!==r.grant_digest||expected.reader!==r.reader_digest||version!==r.detail_worker||
        expected.plan!==r.plan_digest)))fail('READBACK_REQUIRED');
    const items=await detail.verifyReleaseCDetailPlan(book,r,p);
    if(!items)fail('READBACK_REQUIRED');
    if(items.length){
      if(r.stage_index!==1||r.pacing_total_admissions!==p.raw_pacing_total_admissions+1||
        ![r.operation_token,r.lease_token].every(v=>identity.pilotUuid.test(v))||
        new Set([r.operation_token,r.lease_token,r.admission_token,p.raw_operation_token,p.raw_lease_token]).size!==5)
        fail('READBACK_REQUIRED');
      const applied=await d1(`SELECT 1 AS ok FROM stable_recovery_operations operation
        JOIN stable_recovery_operations prior ON prior.epoch_id=operation.epoch_id AND prior.operation_token=?
          AND prior.state='VERIFIED' AND prior.verified_at=operation.admitted_at
        WHERE operation.epoch_id=? AND operation.operation_token=? AND operation.admitted_at=?
          AND (operation.state='ADMITTED' AND operation.verified_at IS NULL OR
            operation.state='VERIFIED' AND operation.verified_at>=operation.admitted_at)`,
        [p.raw_operation_token,p.c_epoch_id,r.operation_token,r.admitted_at]);
      if(applied.length!==1||applied[0].ok!==1)fail('READBACK_REQUIRED');
    }else if([r.operation_token,r.lease_token,r.lease_until,r.stage_index,r.pacing_limit,r.pacing_total_admissions].some(v=>v!==null))
      fail('READBACK_REQUIRED');
    await lineage(false);
    return {status:'C_DETAIL_ADMISSION_RECORDED',cJobSha256,cDetailAdmissionSha256:r.receipt_digest,
      cDetailPlanSha256:r.plan_digest,nextStage:r.next_stage,itemCount:r.item_count};
  };
  const retained=await read();
  if(retained||phase==='C_DETAIL_ADMISSION_READ')return retained??{status:'C_DETAIL_ADMISSION_NOT_OBSERVED',cJobSha256};
  if(externalFence!==p.raw_proof_fence)fail('FENCE_DRIFT');
  const ancestor=await lineage(true);
  const cursor=await d1(`SELECT p.posting_month,p.raw_ready_verified_at,p.c_source_revision,p.c_source_digest,p.c_epoch_id,
      p.raw_pacing_admitted_ms,p.raw_pacing_total_admissions,p.raw_lease_until,
      CAST(round(unixepoch(${now},'subsec')*1000) AS INTEGER)-p.raw_pacing_admitted_ms>=75000 AS pacing_ready
    FROM serial_pilot_release_c_detail_admission_scope p WHERE ${scope} AND ${integrity}
      AND p.c_job_id=? AND p.raw_ready_digest=? AND p.raw_operation_token=? AND p.raw_lease_token=?
      AND p.posting_month=${month} AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans v WHERE v.round_id=p.round_id)
    LIMIT 2`,[...keys,jobId,readyDigest,p.raw_operation_token,p.raw_lease_token]);
  const c=cursor[0];
  if(cursor.length!==1||['raw_ready_verified_at','c_source_revision','c_source_digest','c_epoch_id','raw_pacing_admitted_ms',
    'raw_pacing_total_admissions','raw_lease_until'].some(field=>c[field]!==p[field]))fail('NOT_READY');
  const [previous]=await d1(`SELECT grant_digest,
    CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED' WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END state
    FROM serial_pilot_release_c_detail_admission_grants WHERE round_id=? ORDER BY rowid DESC LIMIT 1`,[roundId]);
  if(previous&&(!sha256.test(previous.grant_digest)||!['PENDING','EXPIRED','REVOKED'].includes(previous.state)))fail('READBACK_REQUIRED');
  if(previous?.state==='PENDING')return {status:'C_DETAIL_ADMISSION_APPROVAL_PENDING',cJobSha256};
  const items=(await d1(ordered,[p.c_expense_id])).map(entry=>entry.item_id);
  if(items.length>500||new Set(items).size!==items.length||items.some(item=>!/^item_[a-zA-Z0-9_-]{1,128}$/.test(item)))fail('PLAN_DRIFT');
  if(items.length&&c.pacing_ready!==1)fail('PACE_REQUIRED');
  const plan=await detail.releaseCDetailPlanDigest(book,roundId,readyDigest,p.c_source_revision,p.c_source_digest,items);
  await verifyProfile(version,{ISSUE348_ROUND_C_DETAIL_ADMISSION_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const attested=await getScope(),workbookSha256=hash(book),reader=attested.cDetailAdmissionReaderSha256;
  if(attested.workbookSha256!==workbookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256||!sha256.test(reader))fail('SCOPE_DRIFT');
  const previousDigest=previous?.grant_digest??'';
  const approvalSha256=hash(JSON.stringify(['malipang-348-c-detail-admission-approval-v1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,externalFence,
    fingerprint,env.ROUND_ID_SHA256,cJobSha256,reader,readyDigest,p.raw_ready_verified_at,p.raw_ready_observer_grant_digest,
    p.raw_ready_dispatch_grant_digest,p.raw_ready_request_digest,p.raw_proof_digest,p.raw_preimage_digest,p.raw_receipt_digest,
    p.c_epoch_id,p.raw_operation_token,p.raw_lease_token,p.raw_lease_until,p.raw_pacing_total_admissions,p.raw_pacing_admitted_ms,
    c.posting_month,p.c_source_revision,p.c_source_digest,plan,items.length,previousDigest]));
  if(phase==='C_PREPARE_DETAIL_ADMISSION')return {status:'C_DETAIL_ADMISSION_PREPARED',cJobSha256,approvalSha256,
    cDetailPlanSha256:plan,nextStage:items.length?'DETAIL':'FINAL',itemCount:items.length};
  await requireOwnerApproval('Approved #348 C DETAIL admission SHA-256: '+approvalSha256);
  await preflightWrite();
  const cutoff=()=>{
    if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
    return new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  };
  const deadline=cutoff();
  try{
    // Use only immutable shallow roots here. 0108's own trigger rechecks the exact live cursor.
    const applied=await d1(`INSERT INTO serial_pilot_release_c_detail_admission_grants
      (grant_digest,round_id,c_job_id,ready_digest,raw_operation_token,raw_lease_token,
       worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
      SELECT ?,r.round_id,?,r.ready_digest,a.operation_token,a.lease_token,?,?,?,${now},
        min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+4 minutes'),?)
      FROM serial_pilot_release_c_raw_ready_results r JOIN serial_pilot_release_c_raw_admissions a ON a.round_id=r.round_id
      WHERE r.round_id=? AND r.ready_digest=? AND r.verified_at=? AND a.operation_token=? AND a.lease_token=? AND a.lease_until=?
        AND ${month}=? AND ${now}<? AND EXISTS(${ancestor.sql})
        AND (SELECT json_group_array(item_id) FROM (${ordered}))=?
        AND COALESCE((SELECT grant_digest FROM serial_pilot_release_c_detail_admission_grants WHERE round_id=r.round_id
          ORDER BY rowid DESC LIMIT 1),'')=?
      RETURNING grant_digest,expires_at`,[approvalSha256,jobId,version,reader,externalFence,deadline,roundId,pin,p.raw_ready_verified_at,
        p.raw_operation_token,p.raw_lease_token,p.raw_lease_until,c.posting_month,deadline,...ancestor.args,
        p.c_expense_id,JSON.stringify(items),previousDigest]);
    const expires=Date.parse(applied[0]?.expires_at);
    if(applied.length!==1||applied[0].grant_digest!==approvalSha256||!Number.isFinite(expires)||expires>Date.parse(deadline))
      fail('READBACK_REQUIRED');
    await preflightWrite();
    cutoff();
    const clock=Date.now();
    if(clock>=expires||new Date(clock+7*3600000).toISOString().slice(0,7)!==c.posting_month)fail('SCOPE_DRIFT');
    await admin({action:'RUN_SCOPED_STAGE',stage:'C_DETAIL_ADMIT',mode:'RUN',jobId,selection:{roundId,cJobId:jobId,readyDigest,
      rawOperationToken:p.raw_operation_token,rawLeaseToken:p.raw_lease_token,grantDigest:approvalSha256,externalFenceDigest:externalFence}});
  }catch{ /* A missing or racing reply can only be resolved by the grant-bound 0108 row. */ }
  const applied=await read({grant:approvalSha256,reader,plan});
  if(!applied)fail('READBACK_REQUIRED');
  return applied;
}
