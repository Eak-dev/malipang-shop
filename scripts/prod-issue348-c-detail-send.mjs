import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import admission from '../dist/sheets/release-c-detail-admission.js';
import ledger from '../dist/sheets/release-c-detail-ledger.js';
import pause from '../dist/sheets/release-c-detail-pause.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const cDetailSendPhases=['C_DETAIL_SEND_READ','C_PREPARE_DETAIL_SEND','C_DETAIL_SEND'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const fail=reason=>{throw Error('ISSUE348_C_DETAIL_SEND_'+reason);};
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const month="strftime('%Y-%m','now','+7 hours')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_integrity)';

export async function runCDetailSend(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fingerprint=env.ORIGIN_FINGERPRINT,fence=env.ORIGIN_FENCE_SHA256;
  const pin=env.ROUND_C_DETAIL_PAUSE_SHA256,readyPin=env.ROUND_C_RAW_READY_SHA256;
  if(!cDetailSendPhases.includes(phase))fail('PHASE_INVALID');
  if((env.ROUND_C_DETAIL_STAGE_INDEX??'1')!=='1')fail('STAGE_REQUIRED');
  if([pin,readyPin].some(value=>(phase!=='C_DETAIL_SEND_READ'||value)&&!digest.test(value)))fail('PIN_REQUIRED');
  const rows=await d1(`SELECT p.*,p.posting_month=${month} AS same_month,p.lease_until>${now} AS held
    FROM serial_pilot_release_c_detail_pause_positive p
    WHERE p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=? AND ${integrity} LIMIT 2`,[roundId,book,fingerprint]);
  if(!rows.length){
    if(phase!=='C_DETAIL_SEND_READ')fail('NOT_READY');
    if((await d1('SELECT 1 AS ok FROM serial_pilot_release_c_detail_pause_results WHERE round_id=?',[roundId])).length)
      fail('READBACK_REQUIRED');
    return {status:'C_DETAIL_SEND_NOT_OBSERVED'};
  }
  const p=rows[0];
  if(rows.length!==1||p.round_id!==roundId||p.spreadsheet_id!==book||p.incident_fingerprint!==fingerprint||
    !identity.isPilotJobId(p.c_job_id,false)||p.stage_index!==1||!/^item_[A-Za-z0-9_-]{1,128}$/.test(p.first_item_id)||
    ![p.operation_token,p.lease_token,p.raw_operation_token,p.raw_lease_token].every(value=>identity.pilotUuid.test(value))||
    new Set([p.operation_token,p.lease_token,p.raw_operation_token,p.raw_lease_token]).size!==4||
    ![p.detail_pause_digest,p.plan_digest,p.receipt_digest,p.ready_digest,p.detail_pause_observer_grant_digest,
      p.raw_proof_digest,p.c_source_digest,p.detail_fence].every(value=>digest.test(value))||
    ![0,1].includes(p.same_month)||![0,1].includes(p.held)||!Number.isSafeInteger(p.c_source_revision))fail('READBACK_REQUIRED');
  if(pin&&pin!==p.detail_pause_digest||readyPin&&readyPin!==p.ready_digest)fail('PIN_DRIFT');
  if(fence&&fence!==p.detail_fence||p.detail_pause_dispatch_fence!==p.detail_fence||p.detail_pause_observer_fence!==p.detail_fence)
    fail('FENCE_DRIFT');
  const DB=ctx.DB??{prepare:sql=>({bind:(...args)=>({first:async()=>(await d1(sql,args))[0]??null})})};
  const jobId=p.c_job_id,summary={cJobSha256:hash(jobId),cDetailStageIndex:1};
  const prior=await admission.loadReleaseCDetailReady(DB,book,{roundId,cJobId:jobId,readyDigest:p.ready_digest,
    rawOperationToken:p.raw_operation_token,rawLeaseToken:p.raw_lease_token});
  const selection={roundId,cJobId:jobId,receiptDigest:p.receipt_digest,planDigest:p.plan_digest,pauseDigest:p.detail_pause_digest,
    operationToken:p.operation_token,leaseToken:p.lease_token,stageIndex:1,itemId:p.first_item_id,externalFenceDigest:p.detail_fence};
  if(!prior||!ledger.cDetailLedgerFenced(prior,p,p.detail_fence)||!await pause.verifyReleaseCDetailPauseEvidence(book,{...selection,grantDigest:p.detail_pause_observer_grant_digest},p,prior))
    fail('PAUSE_DRIFT');
  const check=async query=>{
    const matches=await d1(query.sql,query.args);
    if(matches.length!==1||matches[0].ok!==1)fail('LINEAGE_REQUIRED');
  };
  await check(ledger.cDetailLedgerOrigin(prior,p,false));
  const inspect=async()=>{
    const prepared=await d1(`SELECT * FROM serial_pilot_release_c_detail_ledger_retained
      WHERE round_id=? AND spreadsheet_id=? AND operation_token=? AND ${integrity} LIMIT 2`,[roundId,book,p.operation_token]);
    const intents=await d1('SELECT prepare_token FROM serial_pilot_release_c_detail_ledger_preparations WHERE round_id=? LIMIT 2',[roundId]);
    if(!prepared.length&&!intents.length)return null;
    const d=prepared[0];
    if(prepared.length!==1||intents.length!==1||intents[0].prepare_token!==d.ledger_prepare_token||
      !identity.pilotUuid.test(d.ledger_prepare_token)||![d.ledger_grant_digest,d.ledger_request_digest].every(value=>digest.test(value))||
      d.ledger_fence!==p.detail_fence||d.c_job_id!==jobId||d.plan_digest!==p.plan_digest||d.receipt_digest!==p.receipt_digest||
      d.detail_pause_digest!==p.detail_pause_digest||d.stage_index!==1||d.first_item_id!==p.first_item_id||
      d.ledger_entity_id!==p.c_expense_id+'|'+p.first_item_id||d.lease_token!==p.lease_token||
      d.detail_sheet_id!==p.detail_sheet_id||d.c_source_digest!==p.c_source_digest||
      typeof d.request_body!=='string'||d.request_body.length>120000||
      await ledger.releaseCDetailLedgerRequestDigest(book,d,d.request_body)!==d.ledger_request_digest)fail('READBACK_REQUIRED');
    const spends=await d1(`SELECT dispatch_token FROM serial_pilot_release_c_detail_ledger_spends WHERE operation_token=?
      AND prepare_token=? AND request_digest=? AND started_at>=? AND started_at<?
      AND (?='' OR started_at<=?) LIMIT 2`,[p.operation_token,d.ledger_prepare_token,d.ledger_request_digest,d.ledger_prepared_at,
      d.ledger_grant_expires_at,d.ledger_grant_revoked_at??'',d.ledger_grant_revoked_at??'']);
    if(spends.length>1||spends.length&&!identity.pilotUuid.test(spends[0].dispatch_token)||
      !spends.length&&(await d1('SELECT 1 FROM serial_pilot_release_c_detail_ledger_spends WHERE operation_token=?',[p.operation_token])).length)
      fail('READBACK_REQUIRED');
    return {status:spends.length?'C_DETAIL_SEND_NEEDS_PROOF':'C_DETAIL_SEND_PREPARATION_RECORDED',
      ...summary,cDetailRequestSha256:d.ledger_request_digest};
  };
  const history=await inspect();
  if(history)return history;
  if(phase==='C_DETAIL_SEND_READ')return {status:'C_DETAIL_SEND_NOT_OBSERVED',...summary};
  if(!p.same_month)return {status:'C_DETAIL_SEND_HISTORICAL_RECONCILE',...summary};
  if(!p.held)return {status:'C_DETAIL_SEND_LEASE_EXPIRED_RECONCILE',...summary};
  if(fence!==p.detail_fence)fail('FENCE_DRIFT');
  const origin=ledger.cDetailLedgerOrigin(prior,p,true);
  const live=async()=>{
    await check(origin);
    const rows=await d1(`WITH live AS MATERIALIZED (
      SELECT 1 AS ok FROM serial_pilot_release_c_detail_ledger_scope a
      WHERE a.round_id=? AND a.spreadsheet_id=? AND a.incident_fingerprint=? AND a.c_job_id=?
        AND a.receipt_digest=? AND a.plan_digest=? AND a.detail_pause_digest=? AND a.ready_digest=?
        AND a.operation_token=? AND a.lease_token=? AND a.stage_index=1 AND a.first_item_id=?
        AND a.c_source_digest=? AND a.lease_until=? AND a.lease_until>${now} AND a.posting_month=${month}
        AND a.ledger_prepare_token IS NULL AND ${integrity} LIMIT 2)
      SELECT ok FROM live`,[roundId,book,fingerprint,jobId,p.receipt_digest,p.plan_digest,pin,readyPin,p.operation_token,p.lease_token,
      p.first_item_id,p.c_source_digest,p.lease_until]);
    if(rows.length!==1||rows[0].ok!==1)fail('NOT_READY');
  };
  const previous=await d1(`SELECT grant_digest,CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED'
      WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END state
    FROM serial_pilot_release_c_detail_ledger_grants WHERE operation_token=? ORDER BY rowid DESC LIMIT 1`,[p.operation_token]);
  const last=previous[0];
  if(previous.length>1||last&&(!digest.test(last.grant_digest)||!['REVOKED','EXPIRED','PENDING'].includes(last.state)))fail('READBACK_REQUIRED');
  if(last?.state==='PENDING')return {status:'C_DETAIL_SEND_APPROVAL_PENDING',...summary};
  await live();
  await verifyProfile(version,{ISSUE348_ROUND_C_DETAIL_LEDGER_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const scope=await getScope(),workbookSha256=hash(book),writer=scope.cDetailLedgerWriterSha256;
  if(scope.workbookSha256!==workbookSha256||scope.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(writer))fail('SCOPE_DRIFT');
  const latest=last?.grant_digest??'';
  const approvalSha256=hash(JSON.stringify(['malipang-348-c-detail-send-approval-v1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,fence,
    fingerprint,env.ROUND_ID_SHA256,summary.cJobSha256,writer,readyPin,p.receipt_digest,p.plan_digest,p.stage_index,hash(p.first_item_id),
    pin,p.detail_pause_verified_at,p.detail_pause_dispatch_grant_digest,p.detail_pause_observer_grant_digest,p.c_source_revision,
    p.c_source_digest,p.c_epoch_id,p.operation_token,p.lease_token,p.lease_until,p.admitted_at,p.pacing_total_admissions,latest]));
  if(phase==='C_PREPARE_DETAIL_SEND')return {status:'C_DETAIL_SEND_PREPARED',...summary,approvalSha256};
  await requireOwnerApproval('Approved #348 C DETAIL send SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try{
    await live();
    const grants=await d1(`WITH verified AS MATERIALIZED (${origin.sql})
      INSERT INTO serial_pilot_release_c_detail_ledger_grants
      (grant_digest,round_id,receipt_digest,plan_digest,pause_digest,operation_token,lease_token,stage_index,item_id,
       worker_version,writer_digest,external_fence_digest,approved_at,expires_at)
      SELECT ?,d.round_id,d.receipt_digest,d.plan_digest,r.pause_digest,d.operation_token,d.lease_token,d.stage_index,d.first_item_id,
        ?,?,?,${now},min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'),d.lease_until,?)
      FROM serial_pilot_release_c_detail_plans d JOIN serial_pilot_release_c_detail_pause_results r ON r.operation_token=d.operation_token
      WHERE d.round_id=? AND d.operation_token=? AND d.lease_token=? AND d.ready_digest=? AND d.receipt_digest=?
        AND d.plan_digest=? AND d.stage_index=1 AND d.first_item_id=? AND r.pause_digest=? AND r.verified_at=? AND ${month}=?
        AND ${now}<min(d.lease_until,?) AND EXISTS(SELECT 1 FROM verified)
        AND COALESCE((SELECT grant_digest FROM serial_pilot_release_c_detail_ledger_grants g
          WHERE g.operation_token=d.operation_token ORDER BY rowid DESC LIMIT 1),'')=?
      RETURNING grant_digest,expires_at`,[...origin.args,approvalSha256,version,writer,fence,cutoff,roundId,p.operation_token,p.lease_token,readyPin,
        p.receipt_digest,p.plan_digest,p.first_item_id,pin,p.detail_pause_verified_at,p.posting_month,cutoff,latest]);
    const row=grants[0],deadline=Date.parse(row?.expires_at);
    if(grants.length!==1||row.grant_digest!==approvalSha256||!Number.isFinite(deadline)||row.expires_at>cutoff||row.expires_at>p.lease_until)
      fail('READBACK_REQUIRED');
    await preflightWrite();
    if(!historicalBackupFresh(backupCreatedAt)||Date.now()>=deadline)fail('BACKUP_EXPIRED');
    await live();
    await admin({action:'RUN_SCOPED_STAGE',stage:'C_DETAIL_SEND',mode:'RUN',jobId,selection:{...selection,grantDigest:approvalSha256}});
  }catch{ /* D1 decides whether the intent was committed, including after a lost Worker reply. */ }
  const result=await inspect();
  if(!result)fail('READBACK_REQUIRED');
  return result;
}
