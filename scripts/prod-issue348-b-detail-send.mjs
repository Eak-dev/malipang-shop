import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import authority from '../dist/sheets/release-b-daily-proof.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const bDetailSendPhases=['B_DETAIL_SEND_READ','B_PREPARE_DETAIL_SEND','B_DETAIL_SEND'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const fail=code=>{throw Error('ISSUE348_B_DETAIL_SEND_'+code);};
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const pins=`p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=? AND p.stage_index=CAST(? AS INTEGER)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_integrity)`;
const candidate=`SELECT p.job_id,p.owner_grant_digest,p.item_id,p.plan_digest,p.source_revision,p.source_digest,
    p.operation_token,p.lease_token,p.lease_until,p.pause_digest,p.pause_verified_at
  FROM serial_pilot_release_b_detail_ledger_scope p
  JOIN serial_pilot_release_b_detail_pause_results pause ON pause.operation_token=p.operation_token
    AND pause.observation_digest=p.pause_digest
  JOIN serial_pilot_release_b_detail_pause_grants observer ON observer.grant_digest=pause.observation_grant_digest
    AND observer.external_fence_digest=?
  WHERE ${pins} AND p.pause_digest=?
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_preparations d WHERE d.operation_token=p.operation_token)`;

export async function runBDetailSend(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fingerprint=env.ORIGIN_FINGERPRINT,ordinal=env.ROUND_B_DETAIL_STAGE_INDEX||'1';
  const stageIndex=Number(ordinal),pauseDigest=env.ROUND_B_DETAIL_PAUSE_SHA256;
  if(!/^[1-9][0-9]{0,2}$/.test(ordinal)||stageIndex>500)fail('STAGE_PIN_REQUIRED');
  const scope=[roundId,book,fingerprint,stageIndex];
  const original=await d1(`SELECT 1 AS ok FROM serial_pilot_release_b_daily_dispatches b
    WHERE b.round_id=? AND ${authority.protectedBDailySpend}`,[roundId]);
  if(original.length!==1||original[0].ok!==1)return {status:'B_DETAIL_SEND_NOT_OBSERVED'};
  const read=async()=>{
    const rows=await d1(`SELECT p.job_id,p.pause_digest,p.posting_month=strftime('%Y-%m','now','+7 hours') AS current_month,
        p.lease_until>${now} AS lease_active,d.ledger_request_digest,s.dispatch_token
      FROM serial_pilot_release_b_detail_ledger_lineage p
      LEFT JOIN serial_pilot_release_b_detail_ledger_retained d ON d.operation_token=p.operation_token
      LEFT JOIN serial_pilot_release_b_detail_ledger_spends s ON s.operation_token=d.operation_token
        AND s.prepare_token=d.ledger_prepare_token AND s.request_digest=d.ledger_request_digest AND s.started_at>=d.ledger_prepared_at
      WHERE ${pins} LIMIT 2`,scope);
    if(!rows.length)return {status:'B_DETAIL_SEND_NOT_OBSERVED'};
    const row=rows[0];
    if(rows.length!==1||!identity.isPilotJobId(row.job_id,false)||!digest.test(row.pause_digest)||
      ![0,1].includes(row.current_month)||![0,1].includes(row.lease_active)||
      (row.ledger_request_digest!==null&&!digest.test(row.ledger_request_digest))||
      (row.dispatch_token!==null&&!identity.pilotUuid.test(row.dispatch_token)))fail('READBACK_REQUIRED');
    if(pauseDigest&&pauseDigest!==row.pause_digest)fail('PAUSE_DRIFT');
    const evidence={jobSha256:hash(row.job_id),bDetailStageIndex:stageIndex};
    if(row.ledger_request_digest)evidence.bDetailRequestSha256=row.ledger_request_digest;
    if(row.current_month===0)return {status:'B_DETAIL_SEND_HISTORICAL_RECONCILE',...evidence};
    if(row.dispatch_token)return {status:'B_DETAIL_SEND_NEEDS_PROOF',...evidence};
    if(row.ledger_request_digest)return {status:'B_DETAIL_SEND_PREPARATION_RECORDED',...evidence};
    if(row.lease_active===0)return {status:'B_DETAIL_SEND_LEASE_EXPIRED_RECONCILE',...evidence};
    return {status:'B_DETAIL_SEND_NOT_OBSERVED',...evidence};
  };
  const retained=await read();
  if(phase==='B_DETAIL_SEND_READ'||retained.status!=='B_DETAIL_SEND_NOT_OBSERVED')return retained;
  const [previous]=await d1(`SELECT g.grant_digest,
      CASE WHEN g.revoked_at IS NOT NULL THEN 'REVOKED' WHEN g.expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END state
    FROM serial_pilot_release_b_detail_ledger_grants g
    JOIN serial_pilot_release_b_detail_ledger_lineage p ON p.operation_token=g.operation_token
      AND p.round_id=g.round_id AND p.stage_index=g.stage_index
    WHERE ${pins} ORDER BY g.rowid DESC LIMIT 1`,scope);
  if(previous&&(!digest.test(previous.grant_digest)||!['PENDING','REVOKED','EXPIRED'].includes(previous.state)))fail('READBACK_REQUIRED');
  if(previous?.state==='PENDING')return {status:'B_DETAIL_SEND_APPROVAL_PENDING',bDetailStageIndex:stageIndex};
  await verifyProfile(version,{ISSUE348_ROUND_B_DETAIL_LEDGER_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const attested=await getScope(),workbookSha256=hash(book),writer=attested.bDetailLedgerWriterSha256;
  if(attested.workbookSha256!==workbookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(writer))
    fail('SCOPE_DRIFT');
  const args=[env.ORIGIN_FENCE_SHA256,...scope,pauseDigest];
  const rows=await d1(candidate,args),row=rows[0];
  if(rows.length!==1||!identity.isPilotJobId(row.job_id,false)||!Number.isSafeInteger(row.source_revision)||
    ![row.source_digest,row.plan_digest,row.owner_grant_digest].every(value=>digest.test(value))||
    ![row.operation_token,row.lease_token].every(token=>identity.pilotUuid.test(token))||
    !/^item_[A-Za-z0-9_-]{1,128}$/.test(row.item_id))fail('NOT_READY');
  const jobId=row.job_id,jobSha256=hash(jobId),priorDigest=previous?.grant_digest??'';
  const approvalSha256=hash(JSON.stringify(['malipang-348-b-detail-send-approval-v1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,
    env.ORIGIN_FENCE_SHA256,fingerprint,env.ROUND_ID_SHA256,jobSha256,writer,stageIndex,hash(row.item_id),row.plan_digest,
    pauseDigest,row.pause_verified_at,row.owner_grant_digest,row.source_revision,row.source_digest,
    row.operation_token,row.lease_token,row.lease_until,priorDigest]));
  if(phase==='B_PREPARE_DETAIL_SEND')return {status:'B_DETAIL_SEND_PREPARED',jobSha256,bDetailStageIndex:stageIndex,approvalSha256};
  await requireOwnerApproval('Approved #348 B DETAIL send SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try{
    const current=await d1(candidate,args);
    if(current.length!==1||Object.keys(row).some(key=>row[key]!==current[0][key]))fail('SCOPE_DRIFT');
    const inserted=await d1(`INSERT INTO serial_pilot_release_b_detail_ledger_grants
      (grant_digest,round_id,owner_grant_digest,stage_index,operation_token,lease_token,plan_digest,pause_digest,
       worker_version,writer_digest,external_fence_digest,approved_at,expires_at)
      SELECT ?,r.round_id,?,r.stage_index,r.operation_token,r.lease_token,r.plan_digest,r.observation_digest,?,?,?,${now},
        min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'),?,?)
      FROM serial_pilot_release_b_detail_pause_results r
      WHERE r.round_id=? AND r.stage_index=CAST(? AS INTEGER) AND r.operation_token=? AND r.lease_token=?
        AND r.plan_digest=? AND r.observation_digest=? AND r.verified_at=? AND ${now}<min(?,?)
        AND COALESCE((SELECT grant_digest FROM serial_pilot_release_b_detail_ledger_grants
          WHERE operation_token=r.operation_token ORDER BY rowid DESC LIMIT 1),'')=?
      RETURNING grant_digest`,[approvalSha256,row.owner_grant_digest,version,writer,env.ORIGIN_FENCE_SHA256,cutoff,row.lease_until,
        roundId,stageIndex,row.operation_token,row.lease_token,row.plan_digest,pauseDigest,row.pause_verified_at,
        cutoff,row.lease_until,priorDigest]);
    if(inserted.length!==1||inserted[0].grant_digest!==approvalSha256)fail('READBACK_REQUIRED');
    await preflightWrite();
    const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'B_DETAIL_SEND',mode:'RUN',jobId,
      selection:{roundId,fingerprint,jobId,pauseDigest,planDigest:row.plan_digest,operationToken:row.operation_token,
        leaseToken:row.lease_token,grantDigest:approvalSha256,externalFenceDigest:env.ORIGIN_FENCE_SHA256}});
    if(!reply.ok||reply.body.servedVersion!==version||reply.body.outcome!=='RECONCILE')fail('READBACK_REQUIRED');
    const result=await read();
    if(result.status==='B_DETAIL_SEND_NEEDS_PROOF'){
      await preflightWrite();
      const retired=await d1(`UPDATE serial_pilot_release_b_detail_ledger_grants SET revoked_at=${now}
        WHERE grant_digest=? AND round_id=? AND worker_version=? AND operation_token=? AND lease_token=?
          AND revoked_at IS NULL AND expires_at>${now}
          AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ledger_preparations p
            JOIN serial_pilot_release_b_detail_ledger_spends s ON s.operation_token=p.operation_token
              AND s.prepare_token=p.prepare_token AND s.request_digest=p.request_digest AND s.started_at<=${now}
            WHERE p.operation_token=? AND p.grant_digest=? AND p.request_digest=?)
        RETURNING grant_digest`,[approvalSha256,roundId,version,row.operation_token,row.lease_token,
        row.operation_token,approvalSha256,result.bDetailRequestSha256]);
      if(retired.length>1||(retired.length===1&&retired[0].grant_digest!==approvalSha256))fail('READBACK_REQUIRED');
    }
    return result;
  }catch{
    fail('READBACK_REQUIRED');
  }
}
