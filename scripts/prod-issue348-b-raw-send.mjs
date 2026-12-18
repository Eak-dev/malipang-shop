import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import authority from '../dist/sheets/release-b-daily-proof.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const bRawSendPhases=['B_RAW_SEND_READ','B_PREPARE_RAW_SEND','B_RAW_SEND'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const fail=code=>{throw Error('ISSUE348_B_RAW_SEND_'+code);};
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ledger_integrity)';
const pins=`p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=?
  AND ${integrity} AND ${authority.protectedBDailySpendFor('p')}`;
const candidate=`SELECT p.job_id,p.source_revision,p.source_digest,p.raw_operation_token,p.raw_lease_token,
    p.raw_lease_until,p.pause_digest,p.pause_verified_at
  FROM serial_pilot_release_b_raw_ledger_lineage p
  JOIN serial_pilot_rounds round ON round.round_id=p.round_id AND round.state='OPEN'
  JOIN stable_source_revision source ON source.singleton=1 AND source.revision=p.source_revision
  JOIN serial_pilot_release_b_raw_grants admission ON admission.grant_digest=p.admission_grant_digest AND admission.external_fence_digest=?
  JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_type='EXPENSE' AND j.entity_key=p.expense_id
    AND j.entity_version=p.source_version AND j.trace_id=p.trace_id AND j.status='PROCESSING' AND j.attempt_count=2
    AND j.lease_token=p.raw_lease_token AND j.lease_until=p.raw_lease_until AND j.updated_at=p.raw_admitted_at
    AND j.last_error IS NULL AND j.next_attempt_at IS NULL
  JOIN stable_workbook_claims claim ON claim.spreadsheet_id=p.spreadsheet_id AND claim.operation_token=p.raw_operation_token
    AND claim.state='HELD' AND claim.phase='SERIAL_PILOT_ADOPTED' AND claim.review_reason IS NULL
    AND claim.notice_stamp IS NULL AND claim.notice_identity IS NULL AND claim.updated_at=p.raw_admitted_at
  WHERE ${pins} AND p.pause_digest=? AND p.raw_lease_until>${now} AND p.posting_month=strftime('%Y-%m','now','+7 hours')
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ledger_preparations a WHERE a.round_id=p.round_id)`;

export async function runBRawSend(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fingerprint=env.ORIGIN_FINGERPRINT,scope=[roundId,book,fingerprint];
  const pauseDigest=env.ROUND_B_RAW_PAUSE_SHA256;
  const read=async()=>{
    const rows=await d1(`SELECT p.job_id,p.pause_digest,p.posting_month=strftime('%Y-%m','now','+7 hours') AS current_month,
        p.raw_lease_until>${now} AS lease_active,d.ledger_request_digest,s.dispatch_token
      FROM serial_pilot_release_b_raw_ledger_lineage p
      LEFT JOIN serial_pilot_release_b_raw_ledger_retained d ON d.round_id=p.round_id
      LEFT JOIN serial_pilot_release_b_raw_ledger_spends s ON s.round_id=d.round_id AND s.prepare_token=d.ledger_prepare_token
        AND s.request_digest=d.ledger_request_digest AND s.started_at>=d.ledger_prepared_at
      WHERE ${pins} LIMIT 2`,scope);
    if(!rows.length)return {status:'B_RAW_SEND_NOT_OBSERVED'};
    const row=rows[0];
    if(rows.length!==1||!identity.isPilotJobId(row.job_id,false)||!digest.test(row.pause_digest)||
      ![0,1].includes(row.current_month)||![0,1].includes(row.lease_active)||
      (row.ledger_request_digest!==null&&!digest.test(row.ledger_request_digest))||
      (row.dispatch_token!==null&&!identity.pilotUuid.test(row.dispatch_token)))fail('READBACK_REQUIRED');
    if(pauseDigest&&pauseDigest!==row.pause_digest)fail('PAUSE_DRIFT');
    const evidence={jobSha256:hash(row.job_id)};
    if(row.ledger_request_digest)evidence.bRawRequestSha256=row.ledger_request_digest;
    if(row.current_month===0)return {status:'B_RAW_SEND_HISTORICAL_RECONCILE',...evidence};
    if(row.dispatch_token)return {status:'B_RAW_SEND_NEEDS_PROOF',...evidence};
    if(row.ledger_request_digest)return {status:'B_RAW_SEND_PREPARATION_RECORDED',...evidence};
    if(row.lease_active===0)return {status:'B_RAW_SEND_LEASE_EXPIRED_RECONCILE',...evidence};
    return {status:'B_RAW_SEND_NOT_OBSERVED',...evidence};
  };
  const retained=await read();
  if(phase==='B_RAW_SEND_READ'||retained.status!=='B_RAW_SEND_NOT_OBSERVED')return retained;
  const [previous]=await d1(`SELECT g.grant_digest,
      CASE WHEN g.revoked_at IS NOT NULL THEN 'REVOKED' WHEN g.expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END state
    FROM serial_pilot_release_b_raw_ledger_grants g JOIN serial_pilot_release_b_raw_ledger_lineage p ON p.round_id=g.round_id
    WHERE ${pins} ORDER BY g.rowid DESC LIMIT 1`,scope);
  if(previous&&(!digest.test(previous.grant_digest)||!['PENDING','REVOKED','EXPIRED'].includes(previous.state)))fail('READBACK_REQUIRED');
  if(previous?.state==='PENDING')return {status:'B_RAW_SEND_APPROVAL_PENDING'};
  await verifyProfile(version,{ISSUE348_ROUND_B_RAW_LEDGER_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const attested=await getScope(),workbookSha256=hash(book),writer=attested.bRawLedgerWriterSha256;
  if(attested.workbookSha256!==workbookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(writer))
    fail('SCOPE_DRIFT');
  const args=[env.ORIGIN_FENCE_SHA256,...scope,pauseDigest];
  const rows=await d1(candidate,args),row=rows[0];
  if(rows.length!==1||!identity.isPilotJobId(row.job_id,false)||!Number.isSafeInteger(row.source_revision)||!digest.test(row.source_digest)||
    ![row.raw_operation_token,row.raw_lease_token].every(token=>identity.pilotUuid.test(token)))fail('NOT_READY');
  const jobId=row.job_id,jobSha256=hash(jobId),priorDigest=previous?.grant_digest??'';
  const approvalSha256=hash(JSON.stringify(['malipang-348-b-raw-send-approval-v1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,
    env.ORIGIN_FENCE_SHA256,fingerprint,env.ROUND_ID_SHA256,jobSha256,writer,pauseDigest,row.pause_verified_at,
    row.source_revision,row.source_digest,row.raw_operation_token,row.raw_lease_token,row.raw_lease_until,priorDigest]));
  if(phase==='B_PREPARE_RAW_SEND')return {status:'B_RAW_SEND_PREPARED',jobSha256,approvalSha256};
  await requireOwnerApproval('Approved #348 B RAW send SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try{
    const inserted=await d1(`INSERT INTO serial_pilot_release_b_raw_ledger_grants
      (grant_digest,round_id,operation_token,lease_token,pause_digest,worker_version,writer_digest,external_fence_digest,approved_at,expires_at)
      SELECT ?,?,p.raw_operation_token,p.raw_lease_token,p.pause_digest,?,?,?,${now},
        min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'),p.raw_lease_until,?)
      FROM (${candidate}) p WHERE p.job_id=? AND p.source_revision=CAST(? AS INTEGER) AND p.source_digest=?
        AND p.raw_operation_token=? AND p.raw_lease_token=? AND p.raw_lease_until=? AND p.pause_verified_at=?
        AND ${now}<? AND COALESCE((SELECT grant_digest FROM serial_pilot_release_b_raw_ledger_grants
          WHERE round_id=? ORDER BY rowid DESC LIMIT 1),'')=?
      RETURNING grant_digest`,[approvalSha256,roundId,version,writer,env.ORIGIN_FENCE_SHA256,cutoff,...args,
        jobId,row.source_revision,row.source_digest,row.raw_operation_token,row.raw_lease_token,row.raw_lease_until,
        row.pause_verified_at,cutoff,roundId,priorDigest]);
    if(inserted.length!==1||inserted[0].grant_digest!==approvalSha256)fail('READBACK_REQUIRED');
    await preflightWrite();
    const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'B_RAW_SEND',mode:'RUN',jobId,
      selection:{roundId,fingerprint,jobId,pauseDigest,operationToken:row.raw_operation_token,
        leaseToken:row.raw_lease_token,grantDigest:approvalSha256,externalFenceDigest:env.ORIGIN_FENCE_SHA256}});
    if(!reply.ok||reply.body.servedVersion!==version||reply.body.outcome!=='RECONCILE')fail('READBACK_REQUIRED');
    const result=await read();
    if(result.status==='B_RAW_SEND_NEEDS_PROOF'){
      await preflightWrite();
      // Retire only this invocation's writer after its settled reply and
      // authoritative spend. The next grant may only observe that spend.
      const retired=await d1(`UPDATE serial_pilot_release_b_raw_ledger_grants SET revoked_at=${now}
        WHERE grant_digest=? AND round_id=? AND worker_version=? AND operation_token=? AND lease_token=?
          AND revoked_at IS NULL AND expires_at>${now}
          AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ledger_preparations p
            JOIN serial_pilot_release_b_raw_ledger_spends s ON s.round_id=p.round_id AND s.prepare_token=p.prepare_token
              AND s.request_digest=p.request_digest AND s.started_at<=${now}
            WHERE p.round_id=? AND p.grant_digest=? AND p.request_digest=?)
        RETURNING grant_digest`,[approvalSha256,roundId,version,row.raw_operation_token,row.raw_lease_token,
        roundId,approvalSha256,result.bRawRequestSha256]);
      if(retired.length>1||(retired.length===1&&retired[0].grant_digest!==approvalSha256))fail('READBACK_REQUIRED');
    }
    return result;
  }catch{
    fail('READBACK_REQUIRED');
  }
}
