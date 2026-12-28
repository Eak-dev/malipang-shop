import {roundEvidenceDb} from './prod-issue348-round-db.mjs';
import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import admission from '../dist/sheets/release-c-detail-admission.js';
import parent from '../dist/sheets/release-c-detail-recurring-continuation.js';
import pause from '../dist/sheets/release-c-detail-recurring-pause.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const cDetailRecurringPausePhases=[
  'C_DETAIL_RECURRING_PAUSE_READ','C_PREPARE_DETAIL_RECURRING_PAUSE_DISPATCH','C_DETAIL_RECURRING_PAUSE_DISPATCH',
  'C_PREPARE_DETAIL_RECURRING_PAUSE_OBSERVE','C_DETAIL_RECURRING_PAUSE_OBSERVE',
];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[0-9a-f]{64}$/;
const fail=reason=>{throw Error('ISSUE348_C_DETAIL_RECURRING_PAUSE_'+reason);};
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const month="strftime('%Y-%m','now','+7 hours')";
const table='serial_pilot_release_c_detail_recurring_pause_';
const integrity='EXISTS(SELECT 1 FROM '+table+'integrity)';

export async function runCDetailRecurringPause(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const pin=env.ROUND_C_DETAIL_CONTINUATION_SHA256,ordinal=env.ROUND_C_DETAIL_STAGE_INDEX,stage=Number(ordinal);
  const fingerprint=env.ORIGIN_FINGERPRINT,fence=env.ORIGIN_FENCE_SHA256;
  const reading=phase==='C_DETAIL_RECURRING_PAUSE_READ',mode=phase.endsWith('OBSERVE')?'OBSERVE':'DISPATCH';
  if(!cDetailRecurringPausePhases.includes(phase))fail('PHASE_INVALID');
  if(!/^[1-9][0-9]{0,2}$/.test(ordinal)||stage<2||stage>500)fail('STAGE_REQUIRED');
  if((!reading||pin)&&!digest.test(pin))fail('PIN_REQUIRED');
  const summary={cDetailStageIndex:stage};
  // Expanding the full schema witness into the physical lineage exceeds
  // Workerd's SQL memory limit. The migration also guards each mutation.
  const integrityRows=await d1('SELECT verified FROM '+table+'integrity');
  if(integrityRows.length!==1||integrityRows[0].verified!==1)fail('READBACK_REQUIRED');
  const rows=await d1(`SELECT p.*,p.posting_month=${month} AS same_month,p.lease_until>${now} AS lease_live
    FROM serial_pilot_release_c_detail_recurring_lineage p
    WHERE p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=? AND p.stage_index=CAST(? AS INTEGER)
      LIMIT 2`,[roundId,book,fingerprint,stage]);
  if(!rows.length){
    if(!reading)fail('NOT_READY');
    const records=await d1(`SELECT 1 FROM ${table}grants WHERE round_id=? AND stage_index=CAST(? AS INTEGER) LIMIT 1`,[roundId,stage]);
    if(records.length)fail('READBACK_REQUIRED');
    return {status:'C_DETAIL_RECURRING_PAUSE_NOT_OBSERVED',...summary};
  }
  const p=rows[0];
  if(rows.length!==1||p.stage_index!==stage||p.prior_stage_index!==stage-1||p.round_id!==roundId||
    p.spreadsheet_id!==book||p.incident_fingerprint!==fingerprint||!identity.isPilotJobId(p.c_job_id,false)||
    ![p.receipt_digest,p.plan_digest,p.continuation_digest,p.prior_ready_digest,p.prior_proof_digest,p.c_source_digest,
      p.notice_style_digest].every(value=>digest.test(value))||
    typeof p.origin_notice_identity!=='string'||!p.origin_notice_identity.length||p.origin_notice_identity.length>1024||
    ![p.operation_token,p.lease_token,p.prior_operation_token,p.prior_lease_token].every(value=>identity.pilotUuid.test(value))||
    new Set([p.operation_token,p.lease_token,p.prior_operation_token,p.prior_lease_token]).size!==4||
    !Number.isSafeInteger(p.c_source_revision)||![0,1].includes(p.same_month)||![0,1].includes(p.lease_live)||
    !Number.isSafeInteger(p.item_count)||p.item_count<stage||p.item_count>500||typeof p.plan_json!=='string')fail('READBACK_REQUIRED');
  let predecessor=p.continuation_digest;
  if(stage>2){
    const edges=await d1(`SELECT continuation_digest FROM serial_pilot_release_c_detail_recurring_continuation_receipts
      WHERE round_id=? AND root_continuation_digest=? AND next_operation_token=? AND next_lease_token=?
        AND next_stage_index=CAST(? AS INTEGER) AND next_item_id=? AND prior_ready_digest=? AND prior_proof_digest=?`,
      [roundId,p.continuation_digest,p.operation_token,p.lease_token,stage,p.item_id,p.prior_ready_digest,p.prior_proof_digest]);
    if(edges.length!==1||!digest.test(edges[0].continuation_digest))fail('LINEAGE_REQUIRED');
    predecessor=edges[0].continuation_digest;
  }
  if(pin&&pin!==predecessor)fail('PIN_DRIFT');
  let ordered;
  try{ordered=JSON.parse(p.plan_json);}catch{fail('PLAN_DRIFT');}
  if(!Array.isArray(ordered)||ordered.length!==p.item_count||new Set(ordered).size!==ordered.length||
    !ordered.every(id=>typeof id==='string'&&/^item_[A-Za-z0-9_-]{1,128}$/.test(id))||
    ordered[0]!==p.first_item_id||ordered[stage-2]!==p.prior_item_id||ordered[stage-1]!==p.item_id||
    JSON.stringify(ordered)!==p.plan_json||await admission.releaseCDetailPlanDigest(book,roundId,p.ready_digest,
      p.c_source_revision,p.c_source_digest,ordered)!==p.plan_digest)fail('PLAN_DRIFT');
  const DB=roundEvidenceDb(ctx);
  const prior=await parent.loadCRecurringDetailAdmissionOrigin(DB,book,p,false);
  if(!prior||prior.fence!==p.detail_fence||fence&&prior.fence!==fence)fail('LINEAGE_REQUIRED');
  const check=async origin=>{
    const matches=await d1(origin.sql,origin.args);
    if(matches.length!==1||matches[0].ok!==1)fail('LINEAGE_REQUIRED');
  };
  await check(prior);
  const op=p.operation_token,jobId=p.c_job_id;
  summary.cJobSha256=hash(jobId);
  const selection={roundId,cJobId:jobId,receiptDigest:p.receipt_digest,planDigest:p.plan_digest,continuationDigest:p.continuation_digest,
    operationToken:op,leaseToken:p.lease_token,stageIndex:stage,itemId:p.item_id,externalFenceDigest:prior.fence};
  const inspect=async(expected)=>{
    const attempts=await d1(`SELECT a.*,g.external_fence_digest AS dispatch_fence,g.worker_version AS dispatch_worker,
      g.reader_digest AS dispatch_reader,g.expires_at AS dispatch_expires_at,g.revoked_at AS dispatch_revoked_at,
      s.dispatch_token,s.started_at,r.pause_digest,r.observation_grant_digest FROM ${table}attempts a
      JOIN ${table}grants g ON g.operation_token=a.operation_token AND g.grant_digest=a.grant_digest AND g.mode='DISPATCH'
        AND g.round_id=? AND g.continuation_digest=? AND g.receipt_digest=? AND g.plan_digest=? AND g.lease_token=?
        AND g.item_id=? AND g.stage_index=CAST(? AS INTEGER) AND g.approved_at<=a.prepared_at AND a.prepared_at<g.expires_at
        AND (g.revoked_at IS NULL OR a.prepared_at<=g.revoked_at)
      LEFT JOIN ${table}spends s ON s.operation_token=a.operation_token
      LEFT JOIN ${table}results r ON r.operation_token=a.operation_token
      WHERE a.operation_token=? AND ${integrity} LIMIT 2`,[roundId,p.continuation_digest,p.receipt_digest,p.plan_digest,p.lease_token,p.item_id,stage,op]);
    if(!attempts.length){
      if((await d1(`SELECT 1 FROM ${table}attempts WHERE operation_token=?`,[op])).length)fail('READBACK_REQUIRED');
      return {attempt:null,result:{status:'C_DETAIL_RECURRING_PAUSE_NOT_OBSERVED',...summary}};
    }
    const a=attempts[0];
    if(attempts.length!==1||!identity.pilotUuid.test(a.attempt_token)||!digest.test(a.grant_digest)||!identity.pilotUuid.test(a.dispatch_worker)||
      !digest.test(a.dispatch_reader)||a.dispatch_fence!==prior.fence||!await pause.verifyRecurringDetailPauseIntent(book,p,a)||
      expected?.mode==='DISPATCH'&&(a.grant_digest!==expected.grant||a.dispatch_reader!==expected.reader||a.dispatch_worker!==version))
      fail('READBACK_REQUIRED');
    const evidence={...summary,cDetailPauseRequestSha256:a.request_digest};
    if(!a.dispatch_token){
      if(a.dispatch_token!==null||a.pause_digest!==null)fail('READBACK_REQUIRED');
      return {attempt:a,result:{status:'C_DETAIL_RECURRING_PAUSE_PREPARATION_RECORDED',...evidence}};
    }
    const dispatched=await d1(`SELECT 1 AS ok FROM ${table}spent
      WHERE operation_token=? AND dispatch_token=? AND attempt_token=? AND request_digest=? AND started_at=? AND dispatch_fence=?`,
      [op,a.dispatch_token,a.attempt_token,a.request_digest,a.started_at,prior.fence]);
    if(!identity.pilotUuid.test(a.dispatch_token)||dispatched.length!==1||dispatched[0].ok!==1)fail('READBACK_REQUIRED');
    if(a.pause_digest===null)return {attempt:a,result:{status:'C_DETAIL_RECURRING_PAUSE_NEEDS_OBSERVATION',...evidence}};
    const rows=await d1(`SELECT r.*,g.worker_version AS observer_worker,g.reader_digest AS observer_reader
      FROM ${table}positive r JOIN ${table}grants g ON g.grant_digest=r.detail_pause_observer_grant_digest
      WHERE r.round_id=? AND r.spreadsheet_id=? AND r.operation_token=? AND r.detail_pause_digest=? AND r.continuation_digest=?
        LIMIT 2`,[roundId,book,op,a.pause_digest,p.continuation_digest]);
    const r=rows[0];
    if(rows.length!==1||r.detail_pause_dispatch_fence!==prior.fence||r.detail_pause_observer_fence!==prior.fence||
      r.detail_pause_dispatch_grant_digest!==a.grant_digest||r.detail_pause_request_digest!==a.request_digest||
      expected?.mode==='OBSERVE'&&(r.detail_pause_observer_grant_digest!==expected.grant||r.observer_worker!==version||r.observer_reader!==expected.reader)||
      !await pause.verifyReleaseCRecurringDetailPauseEvidence(book,{...selection,grantDigest:r.detail_pause_observer_grant_digest},r))
      fail('READBACK_REQUIRED');
    return {attempt:a,result:{status:'C_DETAIL_RECURRING_PAUSE_RECORDED',...summary,cDetailPauseSha256:r.detail_pause_digest}};
  };
  const {result,attempt}=await inspect();
  if(reading||result.status!==(mode==='DISPATCH'?'C_DETAIL_RECURRING_PAUSE_NOT_OBSERVED':'C_DETAIL_RECURRING_PAUSE_NEEDS_OBSERVATION'))
    return result;
  if(!p.same_month)return {status:'C_DETAIL_RECURRING_PAUSE_HISTORICAL_RECONCILE',...summary};
  if(mode==='DISPATCH'&&!p.lease_live)return {status:'C_DETAIL_RECURRING_PAUSE_LEASE_EXPIRED_RECONCILE',...summary};
  if(fence!==prior.fence)fail('FENCE_DRIFT');
  const lineage=await parent.loadCRecurringDetailAdmissionOrigin(DB,book,p,true);
  if(!lineage||lineage.fence!==fence)fail('LINEAGE_REQUIRED');
  const pending=async()=>{
    const matches=await d1(`WITH live AS MATERIALIZED (SELECT 1 AS ok FROM ${table}pending c
      WHERE c.operation_token=? AND c.lease_token=? AND c.plan_digest=? AND c.round_id=? AND c.c_job_id=? AND c.receipt_digest=?
        AND c.stage_index=CAST(? AS INTEGER) AND c.item_id=? AND c.continuation_digest=? AND c.c_source_digest=? AND c.lease_until=?
        AND c.posting_month=${month} AND (?='OBSERVE' OR c.lease_until>${now}) LIMIT 2)
      SELECT ok FROM live`,[op,p.lease_token,p.plan_digest,roundId,jobId,p.receipt_digest,stage,p.item_id,p.continuation_digest,p.c_source_digest,p.lease_until,mode]);
    if(matches.length!==1||matches[0].ok!==1)fail('NOT_READY');
    await check(lineage);
  };
  await pending();
  const previous=await d1(`SELECT grant_digest,CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED'
      WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END state
    FROM ${table}grants WHERE operation_token=? ORDER BY rowid DESC LIMIT 1`,[op]);
  const latest=previous[0];
  if(previous.length>1||latest&&(!digest.test(latest.grant_digest)||!['REVOKED','EXPIRED','PENDING'].includes(latest.state)))fail('READBACK_REQUIRED');
  if(latest?.state==='PENDING')return {status:'C_DETAIL_RECURRING_PAUSE_APPROVAL_PENDING',...summary};
  await verifyProfile(version,{ISSUE348_ROUND_C_DETAIL_RECURRING_PAUSE_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const physical=await getScope(),workbookSha256=hash(book),reader=mode==='DISPATCH'?
    physical.cDetailRecurringPauseDispatchReaderSha256:physical.cDetailRecurringPauseObserveReaderSha256;
  if(physical.workbookSha256!==workbookSha256||physical.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(reader)||
    mode==='OBSERVE'&&reader===attempt.dispatch_reader)fail('SCOPE_DRIFT');
  const last=latest?.grant_digest??'',attemptToken=attempt?.attempt_token??'';
  const approvalSha256=hash(JSON.stringify(['malipang-348-c-detail-recurring-pause-approval-v1',mode,sha,
    env.EXPECTED_WORKER_VERSION_SHA256,env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,
    env.ORIGIN_WRITER_SHA256,fence,fingerprint,env.ROUND_ID_SHA256,summary.cJobSha256,pin,stage,hash(p.item_id),p.receipt_digest,p.plan_digest,
    p.c_epoch_id,p.c_source_revision,p.c_source_digest,p.ready_digest,p.raw_proof_digest,p.prior_proof_digest,p.prior_ready_digest,
    p.prior_item_id,p.prior_lease_token,p.prior_operation_token,op,p.lease_token,p.lease_until,p.admitted_at,p.pacing_total_admissions,
    p.posting_month,p.base_ready_status,p.base_ready_stamp,p.origin_notice_identity,p.notice_style_digest,reader,last,
    attemptToken,attempt?.dispatch_token,attempt?.request_digest]));
  if(phase.startsWith('C_PREPARE_'))return {status:'C_DETAIL_RECURRING_PAUSE_PREPARED',...summary,approvalSha256};
  await requireOwnerApproval('Approved #348 C recurring DETAIL PAUSE '+mode+' SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try{
    await pending();
    // Shallow predecessor and the unique ordinal are independently frozen.
    const rows=await d1(`WITH predecessor AS MATERIALIZED (${lineage.sql})
      INSERT INTO ${table}grants
        (grant_digest,round_id,receipt_digest,plan_digest,continuation_digest,operation_token,lease_token,stage_index,item_id,
         worker_version,reader_digest,external_fence_digest,mode,observer_attempt_token,approved_at,expires_at)
      SELECT ?,u.round_id,u.receipt_digest,u.plan_digest,u.continuation_digest,u.operation_token,u.lease_token,u.stage_index,
        u.item_id,?,?,?,pins.mode,nullif(pins.attempt,''),${now},
        min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'),pins.cutoff,CASE WHEN pins.mode='DISPATCH' THEN u.lease_until ELSE pins.cutoff END)
      FROM serial_pilot_release_c_detail_recurring_lineage u CROSS JOIN predecessor
      CROSS JOIN (SELECT ? AS mode,? AS attempt,? AS cutoff,? AS last) pins
      WHERE u.operation_token=? AND u.continuation_digest=? AND u.posting_month=${month}
        AND ${now}<pins.cutoff AND (pins.mode='OBSERVE' OR u.lease_until>${now})
        AND COALESCE((SELECT grant_digest FROM ${table}grants earlier WHERE earlier.operation_token=u.operation_token ORDER BY rowid DESC LIMIT 1),'')=pins.last
      RETURNING grant_digest,expires_at`,[...lineage.args,approvalSha256,version,reader,fence,mode,attemptToken,cutoff,last,op,p.continuation_digest]);
    const grant=rows[0],expiry=Date.parse(grant?.expires_at);
    if(rows.length!==1||grant.grant_digest!==approvalSha256||!Number.isFinite(expiry)||grant.expires_at>cutoff||
      mode==='DISPATCH'&&grant.expires_at>p.lease_until)fail('READBACK_REQUIRED');
    await preflightWrite();
    if(!historicalBackupFresh(backupCreatedAt)||Date.now()>=expiry)fail('BACKUP_EXPIRED');
    await pending();
    const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'C_DETAIL_RECURRING_PAUSE',mode,jobId,
      selection:{...selection,grantDigest:approvalSha256}});
    if(reply.ok&&reply.body.servedVersion===version&&
      (reply.body.outcome==='RECONCILE'||reply.body.outcome==='C_RECURRING_DETAIL_PAUSE_RECORDED')){
      await preflightWrite();
      await d1(`UPDATE ${table}grants SET revoked_at=${now}
        WHERE operation_token=? AND grant_digest=? AND worker_version=? AND mode=? AND revoked_at IS NULL AND expires_at>${now}
          AND external_fence_digest=? AND ${month}=?`,[op,approvalSha256,version,mode,fence,p.posting_month]);
    }
  }catch{ /* A lost reply never restores the original single-use notice attempt. */ }
  const applied=await inspect({mode,grant:approvalSha256,reader});
  if(!applied.attempt)fail('READBACK_REQUIRED');
  return applied.result;
}
