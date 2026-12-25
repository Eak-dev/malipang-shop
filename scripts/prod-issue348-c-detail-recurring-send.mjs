import {roundEvidenceDb} from './prod-issue348-round-db.mjs';
import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import ledger from '../dist/sheets/release-c-detail-recurring-ledger.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const cDetailRecurringSendPhases=['C_DETAIL_RECURRING_SEND_READ','C_PREPARE_DETAIL_RECURRING_SEND','C_DETAIL_RECURRING_SEND'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const fail=reason=>{throw Error('ISSUE348_C_DETAIL_RECURRING_SEND_'+reason);};
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const month="strftime('%Y-%m','now','+7 hours')";
const integrity='SELECT verified FROM serial_pilot_release_c_detail_recurring_ledger_integrity';

export async function runCDetailRecurringSend(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fingerprint=env.ORIGIN_FINGERPRINT,fence=env.ORIGIN_FENCE_SHA256;
  const pin=env.ROUND_C_DETAIL_PAUSE_SHA256,continuationPin=env.ROUND_C_DETAIL_CONTINUATION_SHA256;
  if(!cDetailRecurringSendPhases.includes(phase))fail('PHASE_INVALID');
  const stageText=env.ROUND_C_DETAIL_STAGE_INDEX,index=Number(stageText);
  if(!Number.isInteger(index)||index<2||index>500||String(index)!==stageText)fail('STAGE_REQUIRED');
  if([pin,continuationPin].some(value=>(phase!=='C_DETAIL_RECURRING_SEND_READ'||value)&&!digest.test(value)))fail('PIN_REQUIRED');
  // Evaluate the exact catalogue independently. The live cursor has a large
  // expression plan and every mutating trigger independently verifies the schema.
  const schema=await d1(integrity);
  if(schema.length!==1||schema[0].verified!==1)fail('READBACK_REQUIRED');
  const rows=await d1(`SELECT p.*,p.posting_month=${month} AS same_month,p.lease_until>${now} AS held
    FROM serial_pilot_release_c_detail_recurring_pause_positive p
    WHERE p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=? AND p.stage_index=CAST(? AS INTEGER) LIMIT 2`,[roundId,book,fingerprint,index]);
  if(!rows.length){
    if(phase!=='C_DETAIL_RECURRING_SEND_READ')fail('NOT_READY');
    if((await d1('SELECT 1 AS ok FROM serial_pilot_release_c_detail_recurring_pause_results r JOIN serial_pilot_release_c_detail_continuations n ON n.next_operation_token=r.operation_token WHERE n.round_id=? AND n.next_stage_index=CAST(? AS INTEGER)',[roundId,index])).length)
      fail('READBACK_REQUIRED');
    return {status:'C_DETAIL_RECURRING_SEND_NOT_OBSERVED'};
  }
  const p=rows[0];
  if(rows.length!==1||p.round_id!==roundId||p.spreadsheet_id!==book||p.incident_fingerprint!==fingerprint||
    !identity.isPilotJobId(p.c_job_id,false)||p.stage_index!==index||p.prior_stage_index!==index-1||!/^item_[A-Za-z0-9_-]{1,128}$/.test(p.item_id)||
    ![p.operation_token,p.lease_token,p.prior_operation_token,p.prior_lease_token].every(value=>identity.pilotUuid.test(value))||
    new Set([p.operation_token,p.lease_token,p.prior_operation_token,p.prior_lease_token]).size!==4||
    ![p.detail_pause_digest,p.plan_digest,p.receipt_digest,p.continuation_digest,p.prior_ready_digest,p.prior_proof_digest,p.ready_digest,p.detail_pause_observer_grant_digest,
      p.raw_proof_digest,p.c_source_digest,p.detail_fence].every(value=>digest.test(value))||
    ![0,1].includes(p.same_month)||![0,1].includes(p.held)||!Number.isSafeInteger(p.c_source_revision))fail('READBACK_REQUIRED');
  if(pin&&pin!==p.detail_pause_digest||continuationPin&&continuationPin!==p.continuation_digest)fail('PIN_DRIFT');
  if(fence&&fence!==p.detail_fence||p.detail_pause_dispatch_fence!==p.detail_fence||p.detail_pause_observer_fence!==p.detail_fence)
    fail('FENCE_DRIFT');
  let plan;
  try{plan=JSON.parse(p.plan_json);}catch{fail('PLAN_DRIFT');}
  if(!Array.isArray(plan)||plan.length>500||plan.length<index||JSON.stringify(plan)!==p.plan_json||
    new Set(plan).size!==plan.length||!plan.every(id=>typeof id==='string'&&/^item_[A-Za-z0-9_-]{1,128}$/.test(id))||
    plan[index-1]!==p.item_id||plan[index-2]!==p.prior_item_id)fail('PLAN_DRIFT');
  const DB=roundEvidenceDb(ctx);
  const jobId=p.c_job_id,summary={cJobSha256:hash(jobId),cDetailStageIndex:index};
  const selection={roundId,cJobId:jobId,receiptDigest:p.receipt_digest,planDigest:p.plan_digest,
    continuationDigest:p.continuation_digest,pauseDigest:p.detail_pause_digest,
    operationToken:p.operation_token,leaseToken:p.lease_token,stageIndex:index,itemId:p.item_id,externalFenceDigest:p.detail_fence};
  const check=async live=>{
    const guard=await ledger.loadCRecurringDetailLedgerOrigin(DB,book,p,live);
    if(!guard||guard.fence!==p.detail_fence)fail('LINEAGE_REQUIRED');
    const results=await d1(guard.sql,guard.args);
    if(results.length!==1||results[0].ok!==1)fail('LINEAGE_REQUIRED');
    return guard;
  };
  await check(false);
  const inspect=async()=>{
    const prepared=await d1(`SELECT round_id,receipt_digest,plan_digest,continuation_digest,operation_token,lease_token,stage_index,item_id,c_job_id,
        c_source_revision,c_source_digest,detail_pause_digest,ledger_grant_digest,ledger_fence,ledger_prepare_token,
        ledger_request_digest,ledger_entity_id,detail_sheet_id,ledger_prepared_at,ledger_grant_expires_at,ledger_grant_revoked_at,
        c_epoch_id,incident_fingerprint,ready_digest,raw_proof_digest,prior_ready_digest,prior_proof_digest,detail_pause_stamp,
        detail_sheet_name,admitted_at,pacing_total_admissions,request_body FROM serial_pilot_release_c_detail_recurring_ledger_retained
      WHERE round_id=? AND spreadsheet_id=? AND operation_token=? LIMIT 2`,[roundId,book,p.operation_token]);
    const intents=await d1('SELECT prepare_token FROM serial_pilot_release_c_detail_recurring_ledger_preparations WHERE round_id=? AND stage_index=CAST(? AS INTEGER) LIMIT 2',[roundId,index]);
    if(!prepared.length&&!intents.length)return null;
    const d=prepared[0];
    if(prepared.length!==1||intents.length!==1||intents[0].prepare_token!==d.ledger_prepare_token||
      !identity.pilotUuid.test(d.ledger_prepare_token)||![d.ledger_grant_digest,d.ledger_request_digest].every(value=>digest.test(value))||
      d.round_id!==roundId||d.ledger_fence!==p.detail_fence||d.c_job_id!==jobId||d.plan_digest!==p.plan_digest||d.receipt_digest!==p.receipt_digest||
      d.detail_pause_digest!==p.detail_pause_digest||d.stage_index!==index||d.item_id!==p.item_id||d.continuation_digest!==p.continuation_digest||
      d.ledger_entity_id!==p.c_expense_id+'|'+p.item_id||d.lease_token!==p.lease_token||
      d.detail_sheet_id!==p.detail_sheet_id||d.c_source_digest!==p.c_source_digest||
      typeof d.request_body!=='string'||d.request_body.length>120000||
      await ledger.releaseCRecurringDetailLedgerRequestDigest(book,d,d.request_body)!==d.ledger_request_digest)fail('READBACK_REQUIRED');
    const spends=await d1(`SELECT dispatch_token FROM serial_pilot_release_c_detail_recurring_ledger_spends WHERE operation_token=?
      AND prepare_token=? AND request_digest=? AND started_at>=? AND started_at<?
      AND (?='' OR started_at<=?) LIMIT 2`,[p.operation_token,d.ledger_prepare_token,d.ledger_request_digest,d.ledger_prepared_at,
      d.ledger_grant_expires_at,d.ledger_grant_revoked_at??'',d.ledger_grant_revoked_at??'']);
    if(spends.length>1||spends.length&&!identity.pilotUuid.test(spends[0].dispatch_token)||
      !spends.length&&(await d1('SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_spends WHERE operation_token=?',[p.operation_token])).length)
      fail('READBACK_REQUIRED');
    return {status:spends.length?'C_DETAIL_RECURRING_SEND_NEEDS_PROOF':'C_DETAIL_RECURRING_SEND_PREPARATION_RECORDED',
      ...summary,cDetailRecurringRequestSha256:d.ledger_request_digest};
  };
  const history=await inspect();
  if(history)return history;
  if(phase==='C_DETAIL_RECURRING_SEND_READ')return {status:'C_DETAIL_RECURRING_SEND_NOT_OBSERVED',...summary};
  if(!p.same_month)return {status:'C_DETAIL_RECURRING_SEND_HISTORICAL_RECONCILE',...summary};
  if(!p.held)return {status:'C_DETAIL_RECURRING_SEND_LEASE_EXPIRED_RECONCILE',...summary};
  if(fence!==p.detail_fence)fail('FENCE_DRIFT');
  const origin=await check(true);
  const live=async()=>{
    // Materialize only this operation before testing the remaining pins. This
    // avoids pushdown of the entire prefix into the already tall scope view.
    const rows=await d1(`WITH live AS MATERIALIZED (
      SELECT round_id,spreadsheet_id,incident_fingerprint,c_job_id,receipt_digest,plan_digest,detail_pause_digest,
        continuation_digest,lease_token,lease_until,stage_index,item_id,c_source_digest,current_prepare_token,
        posting_month=${month} AS same_month,lease_until>${now} AS held
      FROM serial_pilot_release_c_detail_recurring_ledger_scope WHERE operation_token=? LIMIT 2)
      SELECT 1 AS ok FROM live a WHERE a.round_id=? AND a.spreadsheet_id=? AND a.incident_fingerprint=? AND a.c_job_id=?
        AND a.receipt_digest=? AND a.plan_digest=? AND a.detail_pause_digest=? AND a.continuation_digest=?
        AND a.lease_token=? AND a.stage_index=CAST(? AS INTEGER) AND a.item_id=? AND a.c_source_digest=? AND a.lease_until=?
        AND a.same_month=1 AND a.held=1 AND a.current_prepare_token IS NULL`,[p.operation_token,roundId,book,fingerprint,jobId,
        p.receipt_digest,p.plan_digest,pin,continuationPin,p.lease_token,index,p.item_id,p.c_source_digest,p.lease_until]);
    if(rows.length!==1||rows[0].ok!==1)fail('NOT_READY');
  };
  const previous=await d1(`SELECT grant_digest,CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED'
      WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END state
    FROM serial_pilot_release_c_detail_recurring_ledger_grants WHERE operation_token=? ORDER BY rowid DESC LIMIT 1`,[p.operation_token]);
  const last=previous[0];
  if(previous.length>1||last&&(!digest.test(last.grant_digest)||!['REVOKED','EXPIRED','PENDING'].includes(last.state)))fail('READBACK_REQUIRED');
  if(last?.state==='PENDING')return {status:'C_DETAIL_RECURRING_SEND_APPROVAL_PENDING',...summary};
  await live();
  await verifyProfile(version,{ISSUE348_ROUND_C_DETAIL_RECURRING_LEDGER_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const scope=await getScope(),workbookSha256=hash(book),writer=scope.cDetailRecurringLedgerWriterSha256;
  if(scope.workbookSha256!==workbookSha256||scope.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(writer))fail('SCOPE_DRIFT');
  const latest=last?.grant_digest??'';
  const approvalSha256=hash(JSON.stringify(['malipang-348-c-detail-recurring-send-approval-v1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,fence,
    fingerprint,env.ROUND_ID_SHA256,summary.cJobSha256,writer,continuationPin,p.prior_ready_digest,p.prior_proof_digest,p.receipt_digest,p.plan_digest,p.stage_index,hash(p.item_id),
    pin,p.detail_pause_verified_at,p.detail_pause_dispatch_grant_digest,p.detail_pause_observer_grant_digest,p.c_source_revision,
    p.c_source_digest,p.c_epoch_id,p.operation_token,p.lease_token,p.lease_until,p.admitted_at,p.pacing_total_admissions,latest]));
  if(phase==='C_PREPARE_DETAIL_RECURRING_SEND')return {status:'C_DETAIL_RECURRING_SEND_PREPARED',...summary,approvalSha256};
  await requireOwnerApproval('Approved #348 C recurring DETAIL send SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try{
    await live();
    // The complete admission/notice lineage shares D1's bind budget with the
    // grant. Compare this ordered cursor as data, never interpolate item identities.
    const cursor=JSON.stringify([roundId,p.operation_token,p.lease_token,continuationPin,p.receipt_digest,p.plan_digest,index,
      p.item_id,pin,p.detail_pause_verified_at,p.posting_month,latest]);
    const grants=await d1(`WITH verified AS MATERIALIZED (${origin.sql}),
      approval AS MATERIALIZED (SELECT ? AS grant_digest,? AS worker,? AS actor,? AS fence,? AS cutoff,? AS cursor)
      INSERT INTO serial_pilot_release_c_detail_recurring_ledger_grants
      (grant_digest,round_id,receipt_digest,plan_digest,continuation_digest,pause_digest,operation_token,lease_token,stage_index,item_id,
       worker_version,actor_digest,external_fence_digest,mode,approved_at,expires_at)
      SELECT a.grant_digest,n.round_id,n.receipt_digest,n.plan_digest,n.continuation_digest,r.pause_digest,n.next_operation_token,
        n.next_lease_token,n.next_stage_index,n.next_item_id,a.worker,a.actor,a.fence,'DISPATCH',${now},
        min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'),n.next_lease_until,a.cutoff)
      FROM serial_pilot_release_c_detail_continuations n
      JOIN serial_pilot_release_c_detail_recurring_pause_results r ON r.operation_token=n.next_operation_token
      CROSS JOIN verified CROSS JOIN approval a
      WHERE ${now}<min(n.next_lease_until,a.cutoff)
        AND json_array(n.round_id,n.next_operation_token,n.next_lease_token,n.continuation_digest,n.receipt_digest,n.plan_digest,
          n.next_stage_index,n.next_item_id,r.pause_digest,r.verified_at,${month},
          COALESCE((SELECT grant_digest FROM serial_pilot_release_c_detail_recurring_ledger_grants g
            WHERE g.operation_token=n.next_operation_token ORDER BY rowid DESC LIMIT 1),''))=a.cursor
      RETURNING grant_digest,expires_at`,[...origin.args,approvalSha256,version,writer,fence,cutoff,cursor]);
    const row=grants[0],deadline=Date.parse(row?.expires_at);
    if(grants.length!==1||row.grant_digest!==approvalSha256||!Number.isFinite(deadline)||row.expires_at>cutoff||row.expires_at>p.lease_until)
      fail('READBACK_REQUIRED');
    await preflightWrite();
    if(!historicalBackupFresh(backupCreatedAt)||Date.now()>=deadline)fail('BACKUP_EXPIRED');
    await live();
    await check(true);
    if(Date.now()>=deadline)fail('BACKUP_EXPIRED');
    await admin({action:'RUN_SCOPED_STAGE',stage:'C_DETAIL_RECURRING_SEND',mode:'RUN',jobId,selection:{...selection,grantDigest:approvalSha256}});
  }catch{ /* D1 decides whether the intent was committed, including after a lost Worker reply. */ }
  const result=await inspect();
  if(!result)fail('READBACK_REQUIRED');
  return result;
}
