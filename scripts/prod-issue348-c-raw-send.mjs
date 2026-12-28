import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import lineage from '../dist/sheets/release-b-daily-proof.js';
import pause from '../dist/sheets/release-c-raw-pause.js';
import ledger from '../dist/sheets/release-c-raw-ledger.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const cRawSendPhases=['C_RAW_SEND_READ','C_PREPARE_RAW_SEND','C_RAW_SEND'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const fail=code=>{throw Error('ISSUE348_C_RAW_SEND_'+code);};
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const month="strftime('%Y-%m','now','+7 hours')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_integrity)';
const protectedOrigin=`(adoption.park_bridge_digest IS NOT NULL OR EXISTS(
  SELECT 1 FROM serial_pilot_release_b_daily_dispatches b WHERE b.round_id=adoption.round_id AND ${lineage.protectedBDailySpend}))`;
const candidate=`SELECT 1 AS ok FROM serial_pilot_release_c_raw_ledger_scope p
  WHERE p.round_id=? AND p.spreadsheet_id=? AND p.c_job_id=? AND p.raw_operation_token=? AND p.raw_lease_token=?
    AND p.raw_receipt_digest=? AND p.raw_pause_digest=? AND p.c_source_revision=CAST(? AS INTEGER) AND p.c_source_digest=?
    AND p.raw_lease_until=? AND p.raw_pause_verified_at=? AND p.ledger_prepare_token IS NULL
    AND p.posting_month=${month} AND p.raw_lease_until>${now} AND ${integrity}`;

export async function runCRawSend(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const pin=env.ROUND_C_RAW_PAUSE_SHA256,fence=env.ORIGIN_FENCE_SHA256,fingerprint=env.ORIGIN_FINGERPRINT;
  if(!cRawSendPhases.includes(phase))fail('UNSUPPORTED');
  if((phase!=='C_RAW_SEND_READ'||pin)&&!digest.test(pin))fail('PAUSE_REQUIRED');
  const rows=await d1(`SELECT ${ledger.releaseCRawLedgerPauseColumns('p')},adoption.park_bridge_digest,
      p.posting_month=${month} AS current_month,p.raw_lease_until>${now} AS lease_active
    FROM serial_pilot_release_c_raw_pause_positive p
    JOIN serial_pilot_release_c_after_b_adoptions adoption ON adoption.round_id=p.round_id AND adoption.c_job_id=p.c_job_id
      AND adoption.adoption_digest=p.adoption_digest AND adoption.lease_token=p.lease_token AND adoption.c_claim_token=p.c_claim_token
    WHERE p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=? AND ${integrity} LIMIT 2`,[roundId,book,fingerprint]);
  if(!rows.length&&phase==='C_RAW_SEND_READ')return {status:'C_RAW_SEND_NOT_OBSERVED'};
  if(rows.length!==1)fail('NOT_READY');
  const p=rows[0],jobId=p.c_job_id;
  if(pin&&pin!==p.raw_pause_digest)fail('PAUSE_DRIFT');
  if(!identity.isPilotJobId(jobId,false)||p.round_id!==roundId||p.spreadsheet_id!==book||p.incident_fingerprint!==fingerprint||
    ![p.raw_operation_token,p.raw_lease_token,p.raw_pause_attempt_token,p.raw_pause_dispatch_token].every(value=>identity.pilotUuid.test(value))||
    p.raw_operation_token===p.raw_lease_token||![p.raw_pause_digest,p.raw_receipt_digest,p.raw_pause_request_digest,
      p.raw_pause_dispatch_grant_digest,p.raw_pause_observer_grant_digest,p.raw_pause_observer_fence,p.c_source_digest].every(value=>digest.test(value))||
    !Number.isSafeInteger(p.c_source_revision)||!Number.isFinite(Date.parse(p.raw_lease_until))||!Number.isFinite(Date.parse(p.raw_pause_verified_at))||
    ![0,1].includes(p.current_month)||![0,1].includes(p.lease_active)||
    (p.close_token===null?!digest.test(p.park_bridge_digest):!identity.pilotUuid.test(p.close_token)||p.park_bridge_digest!==null))
    fail('READBACK_REQUIRED');
  if(p.raw_pause_dispatch_fence!==p.raw_pause_observer_fence||
    (phase!=='C_RAW_SEND_READ'&&p.raw_pause_observer_fence!==fence))fail('FENCE_DRIFT');
  if(p.close_token!==null){
    const guard=await d1(`SELECT 1 AS ok FROM serial_pilot_release_b_daily_dispatches b
      WHERE b.round_id=? AND ${lineage.protectedBDailySpend}`,[roundId]);
    if(guard.length!==1||guard[0].ok!==1)fail('LINEAGE_REQUIRED');
  }
  const lease=p.raw_lease_token,operation=p.raw_operation_token,cJobSha256=hash(jobId);
  if(!await pause.verifyReleaseCRawPauseEvidence(book,{roundId,cJobId:jobId,rawReceiptDigest:p.raw_receipt_digest,
    operationToken:operation,leaseToken:lease,grantDigest:p.raw_pause_observer_grant_digest,externalFenceDigest:p.raw_pause_observer_fence},p))
    fail('READBACK_REQUIRED');
  // Never infer write authority from a missing retained view or absent Sheets reply.
  const read=async()=>{
    const raw=await d1(`SELECT d.grant_digest,d.prepare_token,d.request_digest,s.dispatch_token
      FROM serial_pilot_release_c_raw_ledger_preparations d
      LEFT JOIN serial_pilot_release_c_raw_ledger_spends s ON s.round_id=d.round_id
      WHERE d.round_id=? LIMIT 2`,[roundId]);
    if(!raw.length)return null;
    const original=raw[0];
    if(raw.length!==1||!digest.test(original.grant_digest)||!digest.test(original.request_digest)||!identity.pilotUuid.test(original.prepare_token)||
      (original.dispatch_token!==null&&!identity.pilotUuid.test(original.dispatch_token)))fail('READBACK_REQUIRED');
    const retained=await d1(`SELECT d.ledger_grant_digest,d.ledger_prepare_token,d.ledger_request_digest,d.ledger_worker,d.ledger_writer,
        d.ledger_fence,d.request_body,s.dispatch_token AS ledger_dispatch_token,d.posting_month=${month} AS current_month
      FROM serial_pilot_release_c_raw_ledger_retained d
      LEFT JOIN serial_pilot_release_c_raw_ledger_spends s ON s.round_id=d.round_id AND s.prepare_token=d.ledger_prepare_token
        AND s.request_digest=d.ledger_request_digest AND s.started_at>=d.ledger_prepared_at AND s.started_at<d.ledger_grant_expires_at
        AND s.started_at<d.raw_lease_until AND (d.ledger_grant_revoked_at IS NULL OR s.started_at<=d.ledger_grant_revoked_at)
      WHERE d.round_id=? AND d.spreadsheet_id=? AND d.c_job_id=? AND d.raw_receipt_digest=? AND d.raw_pause_digest=?
        AND d.raw_operation_token=? AND d.raw_lease_token=? AND d.c_source_digest=? AND d.raw_sheet_id=CAST(? AS INTEGER)
        AND d.ledger_grant_digest=? AND d.ledger_prepare_token=? AND d.ledger_request_digest=? AND ${integrity} LIMIT 2`,
      [roundId,book,jobId,p.raw_receipt_digest,p.raw_pause_digest,operation,lease,p.c_source_digest,p.raw_sheet_id,
        original.grant_digest,original.prepare_token,original.request_digest]);
    const d=retained[0];
    if(retained.length!==1||![0,1].includes(d.current_month)||d.ledger_grant_digest!==original.grant_digest||d.ledger_prepare_token!==original.prepare_token||
      d.ledger_dispatch_token!==original.dispatch_token||d.ledger_fence!==p.raw_pause_observer_fence||
      !identity.pilotUuid.test(d.ledger_worker)||!digest.test(d.ledger_writer)||typeof d.request_body!=='string'||d.request_body.length>120000||
      d.ledger_request_digest!==original.request_digest||await ledger.releaseCRawLedgerRequestDigest(book,p,d.request_body)!==original.request_digest)
      fail('READBACK_REQUIRED');
    return {grantDigest:original.grant_digest,result:{status:d.current_month===0?'C_RAW_SEND_HISTORICAL_RECONCILE':
      original.dispatch_token?'C_RAW_SEND_NEEDS_PROOF':'C_RAW_SEND_PREPARATION_RECORDED',cJobSha256,cRawRequestSha256:original.request_digest}};
  };
  const observed=await read();
  if(observed)return observed.result;
  if(!p.current_month)return {status:'C_RAW_SEND_HISTORICAL_RECONCILE',cJobSha256};
  if(!p.lease_active)return {status:'C_RAW_SEND_LEASE_EXPIRED_RECONCILE',cJobSha256};
  const notObserved={status:'C_RAW_SEND_NOT_OBSERVED',cJobSha256};
  if(phase==='C_RAW_SEND_READ')return notObserved;
  const [previous]=await d1(`SELECT grant_digest,
    CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED' WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END state
    FROM serial_pilot_release_c_raw_ledger_grants WHERE round_id=? ORDER BY rowid DESC LIMIT 1`,[roundId]);
  if(previous&&(!digest.test(previous.grant_digest)||!['REVOKED','PENDING','EXPIRED'].includes(previous.state)))fail('READBACK_REQUIRED');
  if(previous?.state==='PENDING')return {status:'C_RAW_SEND_APPROVAL_PENDING',cJobSha256};
  const eligible=await d1(candidate,[roundId,book,jobId,operation,lease,p.raw_receipt_digest,pin,
    p.c_source_revision,p.c_source_digest,p.raw_lease_until,p.raw_pause_verified_at]);
  if(eligible.length!==1||eligible[0].ok!==1)fail('NOT_READY');
  await verifyProfile(version,{ISSUE348_ROUND_C_RAW_LEDGER_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const scope=await getScope(),workbookSha256=hash(book),writer=scope.cRawLedgerWriterSha256;
  if(scope.workbookSha256!==workbookSha256||scope.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(writer))fail('SCOPE_DRIFT');
  const prior=previous?.grant_digest??'';
  const approvalSha256=hash(JSON.stringify(['malipang-348-c-raw-send-approval-v1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,fence,fingerprint,
    env.ROUND_ID_SHA256,cJobSha256,writer,p.raw_receipt_digest,operation,lease,p.raw_lease_until,pin,p.raw_pause_verified_at,
    p.raw_pause_attempt_token,p.raw_pause_dispatch_token,p.raw_pause_request_digest,p.raw_pause_dispatch_grant_digest,
    p.raw_pause_observer_grant_digest,p.c_source_revision,p.c_source_digest,p.posting_month,p.raw_sheet_id,prior]));
  if(phase==='C_PREPARE_RAW_SEND')return {status:'C_RAW_SEND_PREPARED',cJobSha256,approvalSha256};
  await requireOwnerApproval('Approved #348 C RAW send SHA-256: '+approvalSha256);
  await preflightWrite();
  const deadlineForBackup=()=>{
    if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
    return new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  };
  const cutoff=deadlineForBackup();
  let settled=false;
  try{
    // The 0105 guard verifies the current scope. This shallow source also pins
    // the exact preceding PAUSE and latest approval under concurrent owners.
    const issued=await d1(`INSERT INTO serial_pilot_release_c_raw_ledger_grants
      (grant_digest,round_id,raw_receipt_digest,operation_token,lease_token,pause_digest,worker_version,writer_digest,external_fence_digest,
       approved_at,expires_at)
      SELECT ?,a.round_id,a.receipt_digest,a.operation_token,a.lease_token,r.pause_digest,?,?,?,${now},
        min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'),a.lease_until,?)
      FROM serial_pilot_release_c_raw_admissions a
      JOIN serial_pilot_release_c_after_b_adoptions adoption ON adoption.round_id=a.round_id AND adoption.c_job_id=?
      JOIN serial_pilot_release_c_raw_pause_results r ON r.round_id=a.round_id AND r.pause_digest=? AND r.verified_at=?
      JOIN serial_pilot_release_c_raw_pause_spent d ON d.round_id=a.round_id AND d.attempt_token=r.attempt_token
        AND d.dispatch_token=r.dispatch_token AND d.raw_receipt_digest=a.receipt_digest AND d.dispatch_fence=?
      JOIN serial_pilot_release_c_raw_pause_grants observer ON observer.round_id=r.round_id AND observer.mode='OBSERVE'
        AND observer.grant_digest=r.observation_grant_digest AND observer.observer_attempt_token=r.attempt_token
        AND observer.external_fence_digest=? AND observer.raw_receipt_digest=a.receipt_digest
      WHERE a.round_id=? AND a.receipt_digest=? AND a.operation_token=? AND a.lease_token=? AND a.lease_until=?
        AND r.observation_grant_digest=? AND r.attempt_token=? AND r.dispatch_token=? AND d.request_digest=?
        AND ${protectedOrigin} AND ${month}=? AND ${now}<? AND ${now}<a.lease_until
        AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations q WHERE q.round_id=a.round_id)
        AND COALESCE((SELECT grant_digest FROM serial_pilot_release_c_raw_ledger_grants WHERE round_id=a.round_id
          ORDER BY rowid DESC LIMIT 1),'')=?
      RETURNING grant_digest,expires_at`,[approvalSha256,version,writer,fence,cutoff,jobId,pin,p.raw_pause_verified_at,fence,fence,
        roundId,p.raw_receipt_digest,operation,lease,p.raw_lease_until,p.raw_pause_observer_grant_digest,p.raw_pause_attempt_token,
        p.raw_pause_dispatch_token,p.raw_pause_request_digest,p.posting_month,cutoff,prior]);
    const grant=issued[0],expires=Date.parse(grant?.expires_at);
    if(issued.length!==1||grant.grant_digest!==approvalSha256||!Number.isFinite(expires)||expires>Date.parse(p.raw_lease_until)||
      expires>Date.parse(cutoff))fail('READBACK_REQUIRED');
    await preflightWrite();
    deadlineForBackup();
    const clock=Date.now();
    if(clock>=expires||new Date(clock+7*3600000).toISOString().slice(0,7)!==p.posting_month)fail('SCOPE_DRIFT');
    const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'C_RAW_SEND',mode:'RUN',jobId,selection:{
      roundId,cJobId:jobId,pauseDigest:pin,operationToken:operation,leaseToken:lease,grantDigest:approvalSha256,externalFenceDigest:fence}});
    settled=reply.ok&&reply.body.servedVersion===version&&reply.body.outcome==='RECONCILE';
  }catch{ /* Resolve lost D1/Worker replies from immutable evidence only. Never resubmit. */ }
  const retained=await read();
  if(!retained)fail('READBACK_REQUIRED');
  const result=retained.result;
  if(settled&&retained.grantDigest===approvalSha256&&result.status==='C_RAW_SEND_NEEDS_PROOF'){
    await preflightWrite();
    deadlineForBackup();
    const retired=await d1(`UPDATE serial_pilot_release_c_raw_ledger_grants SET revoked_at=${now}
      WHERE grant_digest=? AND round_id=? AND worker_version=? AND operation_token=? AND lease_token=?
        AND revoked_at IS NULL AND expires_at>${now} AND ${month}=?
        AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
          JOIN serial_pilot_release_c_raw_ledger_spends s ON s.round_id=d.round_id AND s.prepare_token=d.prepare_token
            AND s.request_digest=d.request_digest AND s.started_at<=${now}
          WHERE d.round_id=? AND d.grant_digest=? AND d.request_digest=?)
      RETURNING grant_digest`,[approvalSha256,roundId,version,operation,lease,p.posting_month,roundId,approvalSha256,result.cRawRequestSha256]);
    if(retired.length>1||retired.length===1&&retired[0].grant_digest!==approvalSha256)fail('READBACK_REQUIRED');
  }
  return result;
}
