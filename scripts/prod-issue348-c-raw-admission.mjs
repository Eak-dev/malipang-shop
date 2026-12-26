import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import lineage from '../dist/sheets/release-b-daily-proof.js';
import pacing from '../dist/sheets/stable-sheet-pacing.js';
import ready from '../dist/sheets/release-c-daily-ready.js';
import admission from '../dist/sheets/release-c-raw-admission.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const cRawAdmissionPhases=['C_RAW_ADMISSION_READ','C_PREPARE_RAW_ADMISSION','C_RAW_ADMISSION'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const fail=code=>{throw Error('ISSUE348_C_RAW_ADMISSION_'+code);};
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const month="strftime('%Y-%m','now','+7 hours')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_integrity)';
const gap=`CAST(round(unixepoch(${now},'subsec')*1000) AS INTEGER)-adoption.pacing_admitted_ms>=${pacing.STABLE_SHEETS_ADMISSION_GAP_MS}`;
const scope='p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=?';
const adoption=`JOIN serial_pilot_release_c_after_b_adoptions adoption ON adoption.round_id=p.round_id
  AND adoption.adoption_digest=p.adoption_digest AND adoption.c_job_id=p.c_job_id AND adoption.c_claim_token=p.c_claim_token
  AND adoption.lease_token=p.lease_token`;
const protectedOrigin=`(adoption.park_bridge_digest IS NOT NULL OR EXISTS(
  SELECT 1 FROM serial_pilot_release_b_daily_dispatches b WHERE b.round_id=adoption.round_id AND ${lineage.protectedBDailySpend}))`;

export async function runCRawAdmission(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const pin=env.ROUND_C_DAILY_READY_SHA256,fence=env.ORIGIN_FENCE_SHA256,fingerprint=env.ORIGIN_FINGERPRINT;
  const pins=[roundId,book,fingerprint];
  if(!cRawAdmissionPhases.includes(phase))fail('UNSUPPORTED');
  if((phase!=='C_RAW_ADMISSION_READ'||pin)&&!digest.test(pin))fail('READY_REQUIRED');

  const checkOrigin=async p=>{
    if(pin&&pin!==p.c_ready_digest)fail('READY_DRIFT');
    if(!identity.isPilotJobId(p.c_job_id,false)||p.round_id!==roundId||p.spreadsheet_id!==book||p.incident_fingerprint!==fingerprint||
      ![p.adoption_digest,p.c_ready_digest,p.c_ready_observer_grant_digest,p.c_ready_observer_fence,p.c_ready_dispatch_fence,
        p.c_source_digest,p.proof_digest,p.preimage_digest].every(value=>digest.test(value))||
      ![p.c_claim_token,p.lease_token].every(token=>identity.pilotUuid.test(token))||!Number.isSafeInteger(p.c_source_revision)||
      !Number.isSafeInteger(p.pacing_admitted_ms)||!Number.isSafeInteger(p.pacing_total_admissions)||
      p.c_ready_next_stage!=='EXPENSE_RAW'||!Number.isFinite(Date.parse(p.c_ready_verified_at))||
      (p.close_token===null?!digest.test(p.park_bridge_digest):!identity.pilotUuid.test(p.close_token)||p.park_bridge_digest!==null))
      fail('READBACK_REQUIRED');
    if(p.close_token!==null){
      const guard=await d1(`SELECT 1 AS ok FROM serial_pilot_release_b_daily_dispatches b
        WHERE b.round_id=? AND ${lineage.protectedBDailySpend}`,[roundId]);
      if(guard.length!==1||guard[0].ok!==1)fail('LINEAGE_REQUIRED');
    }
  };
  // A retained receipt remains readable after the new lease has expired or moved to RAW PAUSE.
  // Resolve the base row first so an invalid lineage never masquerades as fresh authority.
  const read=async expected=>{
    const records=await d1(`SELECT a.grant_digest,a.receipt_digest FROM serial_pilot_release_c_raw_admissions a
      WHERE a.round_id=? LIMIT 2`,[roundId]);
    if(!records.length)return null;
    const record=records[0];
    if(records.length!==1||![record.grant_digest,record.receipt_digest].every(value=>digest.test(value)))fail('READBACK_REQUIRED');
    const rows=await d1(`SELECT ${admission.releaseCRawAdmissionEvidenceColumns('p')},adoption.park_bridge_digest FROM serial_pilot_release_c_raw_lineage p
      ${adoption} WHERE ${scope} AND p.raw_grant_digest=? AND p.raw_receipt_digest=? AND ${integrity} LIMIT 2`,
      [...pins,record.grant_digest,record.receipt_digest]);
    if(rows.length!==1)fail('READBACK_REQUIRED');
    const p=rows[0];
    await checkOrigin(p);
    const selection={roundId,cJobId:p.c_job_id,readyDigest:p.c_ready_digest,grantDigest:record.grant_digest,externalFenceDigest:p.raw_fence};
    if((expected&&(record.grant_digest!==expected.grantDigest||p.raw_worker!==version||p.raw_reader!==expected.reader))||
      p.raw_receipt_digest!==record.receipt_digest||p.raw_fence!==p.c_ready_observer_fence||p.raw_fence!==p.c_ready_dispatch_fence||
      !await admission.verifyReleaseCRawAdmissionEvidence(book,selection,p))fail('READBACK_REQUIRED');
    return {status:'C_RAW_ADMISSION_RECORDED',cJobSha256:hash(p.c_job_id),cRawAdmissionSha256:record.receipt_digest};
  };
  const retained=await read();
  if(retained)return retained;
  if(phase==='C_RAW_ADMISSION_READ')return {status:'C_RAW_ADMISSION_NOT_OBSERVED'};

  const rows=await d1(`SELECT p.*,adoption.park_bridge_digest,p.posting_month=${month} AS current_month
    FROM serial_pilot_release_c_daily_ready_positive p ${adoption}
    WHERE ${scope} AND ${integrity} LIMIT 2`,pins);
  if(rows.length!==1)fail('NOT_READY');
  const p=rows[0];
  await checkOrigin(p);
  if(p.c_ready_observer_fence!==fence||p.c_ready_dispatch_fence!==fence||!await ready.verifyReleaseCDailyReadyEvidence(book,{
    roundId,cJobId:p.c_job_id,adoptionDigest:p.adoption_digest,leaseToken:p.lease_token,proofDigest:p.proof_digest,
    grantDigest:p.c_ready_observer_grant_digest,externalFenceDigest:fence,
  },p))fail('READY_DRIFT');
  const jobId=p.c_job_id,cJobSha256=hash(jobId);
  if(p.current_month===0)return {status:'C_RAW_ADMISSION_HISTORICAL_RECONCILE',cJobSha256};
  if(p.current_month!==1)fail('READBACK_REQUIRED');
  const [previous]=await d1(`SELECT grant_digest,
    CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED' WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END state
    FROM serial_pilot_release_c_raw_grants WHERE round_id=? ORDER BY rowid DESC LIMIT 1`,[roundId]);
  if(previous&&(!digest.test(previous.grant_digest)||!['PENDING','EXPIRED','REVOKED'].includes(previous.state)))fail('READBACK_REQUIRED');
  if(previous?.state==='PENDING')return {status:'C_RAW_ADMISSION_APPROVAL_PENDING',cJobSha256};
  const pending=await d1(`SELECT 1 AS ok FROM serial_pilot_release_c_raw_pending p ${adoption}
    WHERE ${scope} AND ${integrity} AND ${gap}
    AND p.c_job_id=? AND p.c_ready_digest=? AND p.c_ready_observer_fence=? AND p.c_ready_dispatch_fence=?
    AND p.c_claim_token=? AND p.c_source_digest=? AND p.c_ready_verified_at=? LIMIT 2`,
    [...pins,jobId,pin,fence,fence,p.c_claim_token,p.c_source_digest,p.c_ready_verified_at]);
  if(pending.length!==1||pending[0].ok!==1)fail('NOT_READY');
  await verifyProfile(version,{ISSUE348_ROUND_C_RAW_ADMISSION_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const scopeInfo=await getScope(),workbookSha256=hash(book),reader=scopeInfo.cRawReaderSha256,prior=previous?.grant_digest??'';
  if(scopeInfo.workbookSha256!==workbookSha256||scopeInfo.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(reader))fail('SCOPE_DRIFT');
  const approvalSha256=hash(JSON.stringify(['malipang-348-c-raw-admission-approval-v1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,fence,fingerprint,
    env.ROUND_ID_SHA256,cJobSha256,reader,pin,p.c_ready_verified_at,p.c_ready_observer_grant_digest,p.adoption_digest,p.park_bridge_digest,
    p.close_token,p.c_claim_token,p.c_epoch_id,p.c_source_revision,p.c_source_digest,p.proof_digest,p.preimage_digest,
    p.posting_month,p.pacing_admitted_ms,p.pacing_total_admissions,prior]));
  if(phase==='C_PREPARE_RAW_ADMISSION')return {status:'C_RAW_ADMISSION_PREPARED',cJobSha256,approvalSha256};
  await requireOwnerApproval('Approved #348 C RAW admission SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try{
    // The trigger checks the complete 0103 pending cursor. Keep this source shallow on D1.
    const granted=await d1(`INSERT INTO serial_pilot_release_c_raw_grants
      (grant_digest,round_id,c_job_id,ready_digest,worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
      SELECT ?,r.round_id,adoption.c_job_id,r.ready_digest,?,?,?,${now},
        min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes'),?)
      FROM serial_pilot_release_c_daily_ready_results r
      JOIN serial_pilot_release_c_after_b_adoptions adoption ON adoption.round_id=r.round_id AND adoption.c_job_id=?
        AND adoption.c_claim_token=? AND adoption.adoption_digest=?
      JOIN serial_pilot_release_c_daily_ready_grants observer ON observer.grant_digest=r.observation_grant_digest
        AND observer.round_id=r.round_id AND observer.adoption_digest=adoption.adoption_digest AND observer.external_fence_digest=?
      WHERE r.round_id=? AND r.ready_digest=? AND r.observation_grant_digest=? AND r.verified_at=? AND r.next_stage='EXPENSE_RAW'
        AND ${protectedOrigin} AND ${gap} AND ${now}<? AND ${month}=?
        AND COALESCE((SELECT grant_digest FROM serial_pilot_release_c_raw_grants WHERE round_id=r.round_id
          ORDER BY rowid DESC LIMIT 1),'')=?
      RETURNING grant_digest,expires_at`,[approvalSha256,version,reader,fence,cutoff,jobId,p.c_claim_token,p.adoption_digest,fence,
        roundId,pin,p.c_ready_observer_grant_digest,p.c_ready_verified_at,cutoff,p.posting_month,prior]);
    const deadline=Date.parse(granted[0]?.expires_at);
    if(granted.length!==1||granted[0].grant_digest!==approvalSha256||!Number.isFinite(deadline)||deadline>Date.parse(cutoff))
      fail('READBACK_REQUIRED');
    await preflightWrite();
    const clock=Date.now();
    if(!historicalBackupFresh(backupCreatedAt,clock)||clock>=deadline||
      new Date(clock+7*60*60*1000).toISOString().slice(0,7)!==p.posting_month)fail('SCOPE_DRIFT');
    await admin({action:'RUN_SCOPED_STAGE',stage:'C_RAW_ADMIT',mode:'RUN',jobId,
      selection:{roundId,cJobId:jobId,readyDigest:pin,grantDigest:approvalSha256,externalFenceDigest:fence}});
  }catch{ /* An ambiguous or competing invocation permits only the original D1 receipt. */ }
  const applied=await read({grantDigest:approvalSha256,reader});
  if(!applied)fail('READBACK_REQUIRED');
  return applied;
}
