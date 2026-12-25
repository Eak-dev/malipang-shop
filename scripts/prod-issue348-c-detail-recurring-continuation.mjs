import {roundEvidenceDb} from './prod-issue348-round-db.mjs';
import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import ready from '../dist/sheets/release-c-detail-recurring-ready.js';
import admission from '../dist/sheets/release-c-detail-admission.js';
import continuation from '../dist/sheets/release-c-detail-recurring-continuation.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const cDetailRecurringContinuationPhases=['C_DETAIL_RECURRING_CONTINUATION_READ','C_PREPARE_DETAIL_RECURRING_CONTINUATION','C_DETAIL_RECURRING_CONTINUATION'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const month="strftime('%Y-%m','now','+7 hours')";
const fail=code=>{throw Error('ISSUE348_C_DETAIL_RECURRING_CONTINUATION_'+code);};

export async function runCDetailRecurringContinuation(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const pin=env.ROUND_C_DETAIL_READY_SHA256,fence=env.ORIGIN_FENCE_SHA256,fingerprint=env.ORIGIN_FINGERPRINT;
  const readOnly=phase==='C_DETAIL_RECURRING_CONTINUATION_READ';
  if(!cDetailRecurringContinuationPhases.includes(phase))fail('UNSUPPORTED');
  const ordinal=env.ROUND_C_DETAIL_STAGE_INDEX,stage=Number(ordinal);
  if(!/^[1-9][0-9]{0,2}$/.test(ordinal)||stage<2||stage>499)fail('STAGE_REQUIRED');
  if((!readOnly||pin)&&!digest.test(pin))fail('READY_PIN_REQUIRED');
  const pins=[roundId,book,fingerprint,stage];
  const rows=await d1(`SELECT r.* FROM serial_pilot_release_c_detail_recurring_ready_positive r
    WHERE r.round_id=? AND r.spreadsheet_id=? AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
      WHERE b.round_id=r.round_id AND b.spreadsheet_id=r.spreadsheet_id AND b.incident_fingerprint=?) AND r.stage_index=CAST(? AS INTEGER) LIMIT 2`,pins);
  const missing={status:'C_DETAIL_RECURRING_CONTINUATION_NOT_OBSERVED',cDetailStageIndex:stage};
  if(!rows.length&&readOnly){
    if((await d1('SELECT 1 AS ok FROM serial_pilot_release_c_detail_recurring_continuations WHERE round_id=? AND prior_stage_index=CAST(? AS INTEGER)',[roundId,stage])).length)
      fail('READBACK_REQUIRED');
    return missing;
  }
  if(!rows.length)fail('NOT_READY');
  const p=rows[0];
  if(rows.length!==1||!identity.isPilotJobId(p.c_job_id,false)||p.stage_index!==stage||!digest.test(p.detail_ready_digest))fail('READBACK_REQUIRED');
  if(pin&&pin!==p.detail_ready_digest)fail('READY_DRIFT');
  if(p.next_stage!=='DETAIL'||p.next_stage_index!==stage+1||!/^item_[A-Za-z0-9_-]{1,128}$/.test(p.next_item_id))fail('DETAIL_REQUIRED');
  const {c_job_id:cJobId,operation_token:operation,lease_token:lease,item_id:item,detail_ready_digest:readyDigest,
    receipt_digest:receipt,plan_digest:plan,detail_proof_digest:proof,detail_ready_observer_fence:originalFence}=p;
  const schema=await d1('SELECT verified FROM serial_pilot_release_c_detail_recurring_continuation_integrity');
  if(schema.length!==1||schema[0].verified!==1)fail('READBACK_REQUIRED');
  const db=roundEvidenceDb(ctx);
  const origin=async live=>{
    const guard=await ready.loadCRecurringDetailReadyOrigin(db,book,p,live);
    if(!guard)fail('ORIGIN_REQUIRED');
    const result=await d1(guard.sql,guard.args);
    if(result.length!==1||result[0].ok!==1)fail('ORIGIN_REQUIRED');
    return guard;
  };
  if(!readOnly&&fence!==originalFence)fail('FENCE_DRIFT');
  await origin(false);
  const plans=await d1(`SELECT plan_json,item_count,ready_digest,operation_token,lease_token,first_item_id FROM serial_pilot_release_c_detail_plans
    WHERE round_id=? AND receipt_digest=? AND plan_digest=?`,[roundId,receipt,plan]);
  const sealed=plans[0];
  if(plans.length!==1||sealed.item_count<=stage)fail('PLAN_DRIFT');
  let items;
  try{items=JSON.parse(sealed.plan_json);}catch{fail('PLAN_DRIFT');}
  if(!Array.isArray(items)||!items.length||items.length>500||items.length!==sealed.item_count||items[0]!==sealed.first_item_id||items[stage-1]!==item||items[stage]!==p.next_item_id||
    !items.every(id=>typeof id==='string'&&/^item_[A-Za-z0-9_-]{1,128}$/.test(id))||new Set(items).size!==items.length||
    JSON.stringify(items)!==sealed.plan_json||await admission.releaseCDetailPlanDigest(book,roundId,sealed.ready_digest,
      p.c_source_revision,p.c_source_digest,items)!==plan)fail('PLAN_DRIFT');
  const nextItem=items[stage],nextStage='DETAIL',nextIndex=stage+1;
  const summary={cJobSha256:hash(cJobId),cDetailStageIndex:stage,nextStage,nextStageIndex:nextIndex};
  const selection=grantDigest=>({roundId,cJobId,receiptDigest:receipt,planDigest:plan,priorReadyDigest:readyDigest,
    priorProofDigest:proof,priorOperationToken:operation,priorLeaseToken:lease,priorItemId:item,continuationDigest:p.continuation_digest,priorStageIndex:stage,
    grantDigest,externalFenceDigest:originalFence});
  const read=async expected=>{
    const rows=await d1(`SELECT r.* FROM serial_pilot_release_c_detail_recurring_continuation_receipts r
      WHERE r.round_id=? AND r.spreadsheet_id=? AND r.prior_stage_index=CAST(? AS INTEGER) LIMIT 2`,[roundId,book,stage]);
    if(!rows.length){
      if((await d1('SELECT 1 AS ok FROM serial_pilot_release_c_detail_recurring_continuations WHERE round_id=? AND prior_stage_index=CAST(? AS INTEGER)',[roundId,stage])).length)
        fail('READBACK_REQUIRED');
      return null;
    }
    const r=rows[0];
    if(rows.length!==1||r.c_job_id!==cJobId||r.receipt_digest!==receipt||r.plan_digest!==plan||r.prior_operation_token!==operation||
      r.root_continuation_digest!==p.continuation_digest||r.prior_lease_token!==lease||r.prior_ready_digest!==readyDigest||r.prior_proof_digest!==proof||r.prior_item_id!==item||
      r.prior_admitted_at!==p.admitted_at||r.prior_pacing_total_admissions!==p.pacing_total_admissions||r.c_epoch_id!==p.c_epoch_id||
      r.c_source_revision!==p.c_source_revision||r.c_source_digest!==p.c_source_digest||r.continuation_fence!==originalFence||
      r.disposition!==nextStage||r.next_stage_index!==nextIndex||r.next_item_id!==nextItem||
      (expected&&(r.grant_digest!==expected.grant||r.continuation_worker!==version||r.continuation_reader!==expected.reader))||
      !await continuation.verifyCRecurringDetailContinuationReceipt(book,selection(r.grant_digest),r))fail('READBACK_REQUIRED');
    await origin(false);
    return {status:'C_DETAIL_RECURRING_CONTINUATION_RECORDED',...summary,cDetailContinuationSha256:r.continuation_digest};
  };
  const previous=await read();
  if(previous||readOnly)return previous??missing;
  if(!digest.test(fence))fail('FENCE_DRIFT');
  const guard=await origin(true);
  // D1 allows 100 parameters. The grant has six additional pins.
  if(guard.args.length>94)fail('ORIGIN_LIMIT');
  const live=await d1(`SELECT b.posting_month,a.lease_until,a.next_stage,a.next_stage_index,a.next_item_id,a.ready_verified_at,
      q.plan_json,CAST(round(unixepoch(${now},'subsec')*1000) AS INTEGER)-CAST(round(unixepoch(a.admitted_at,'subsec')*1000) AS INTEGER)>=75000 AS paced
    FROM serial_pilot_release_c_detail_recurring_continuation_scope a
    JOIN serial_pilot_release_b_reservations b ON b.round_id=a.round_id AND b.spreadsheet_id=a.spreadsheet_id
    JOIN serial_pilot_release_c_detail_plans q ON q.round_id=a.round_id AND q.plan_digest=a.plan_digest
    WHERE a.round_id=? AND a.spreadsheet_id=? AND a.stage_index=CAST(? AS INTEGER) AND a.prior_ready_digest=?
      AND a.operation_token=? AND a.lease_token=? AND a.plan_digest=? AND b.posting_month=${month} LIMIT 2`,
    [roundId,book,stage,readyDigest,operation,lease,plan]);
  const cursor=live[0];
  if(live.length!==1||cursor.plan_json!==sealed.plan_json||cursor.next_stage!==nextStage||cursor.next_stage_index!==nextIndex||
    cursor.next_item_id!==nextItem||cursor.ready_verified_at!==p.detail_ready_verified_at)fail('NOT_READY');
  if(cursor.paced!==1)fail('PACING_REQUIRED');
  const [latest]=await d1(`SELECT grant_digest,CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED'
    WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END AS state FROM serial_pilot_release_c_detail_recurring_continuation_grants
    WHERE prior_operation_token=? AND prior_stage_index=CAST(? AS INTEGER) ORDER BY rowid DESC LIMIT 1`,[operation,stage]);
  if(latest&&(!digest.test(latest.grant_digest)||!['PENDING','EXPIRED','REVOKED'].includes(latest.state)))fail('READBACK_REQUIRED');
  if(latest?.state==='PENDING')return {status:'C_DETAIL_RECURRING_CONTINUATION_APPROVAL_PENDING',...summary};
  await verifyProfile(version,{ISSUE348_ROUND_C_DETAIL_RECURRING_CONTINUATION_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const scope=await getScope(),workbook=hash(book),reader=scope.cDetailRecurringContinuationReaderSha256;
  if(scope.workbookSha256!==workbook||scope.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(reader))fail('SCOPE_DRIFT');
  const prior=latest?.grant_digest??'';
  const approvalSha256=hash(JSON.stringify(['MP348_C_DETAIL_RECURRING_CONTINUATION_APPROVAL_V1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbook,env.ORIGIN_WRITER_SHA256,fence,
    fingerprint,env.ROUND_ID_SHA256,hash(cJobId),receipt,plan,p.continuation_digest,operation,lease,stage,item,readyDigest,proof,p.detail_ready_observer_grant_digest,
    p.detail_ready_verified_at,p.admitted_at,cursor.lease_until,p.pacing_total_admissions,cursor.posting_month,
    p.c_epoch_id,p.c_source_revision,p.c_source_digest,nextStage,nextIndex,nextItem,reader,prior]));
  if(phase==='C_PREPARE_DETAIL_RECURRING_CONTINUATION')return {status:'C_DETAIL_RECURRING_CONTINUATION_PREPARED',...summary,approvalSha256};
  await requireOwnerApproval('Approved #348 C recurring DETAIL continuation SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try{
    // Bind the predecessor once, restrict the grant to this exact preflight
    // snapshot and let migration 0123 recheck live physical eligibility.
    const sealedCursor=JSON.stringify([operation,lease,stage,item,readyDigest,proof,receipt,plan,p.continuation_digest,
      p.detail_ready_verified_at,cursor.posting_month,prior,cursor.lease_until]);
    const issued=await d1(`WITH origin AS MATERIALIZED (${guard.sql}),expected AS MATERIALIZED (SELECT ? AS tuple,? AS cutoff)
      INSERT INTO serial_pilot_release_c_detail_recurring_continuation_grants
        (grant_digest,round_id,prior_operation_token,prior_lease_token,prior_stage_index,prior_item_id,prior_ready_digest,prior_proof_digest,
         receipt_digest,plan_digest,root_continuation_digest,worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
      SELECT ?,a.round_id,a.operation_token,a.lease_token,a.stage_index,a.item_id,u.ready_digest,a.proof_digest,
        a.receipt_digest,a.plan_digest,a.continuation_digest,?,?,?,${now},
        min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'),json_extract(e.tuple,'$[12]'),e.cutoff)
      FROM serial_pilot_release_c_detail_recurring_ready_results u
      JOIN serial_pilot_release_c_detail_recurring_ready_grants a ON a.grant_digest=u.observation_grant_digest AND a.mode='OBSERVE'
      JOIN serial_pilot_release_b_reservations b ON b.round_id=a.round_id
      CROSS JOIN origin CROSS JOIN expected e
      WHERE origin.ok=1 AND a.operation_token=json_extract(e.tuple,'$[0]') AND ${now}<e.cutoff AND b.posting_month=${month}
        AND u.operation_token=a.operation_token AND u.stage_index=a.stage_index AND u.next_stage='DETAIL'
        AND json_array(a.operation_token,a.lease_token,a.stage_index,a.item_id,u.ready_digest,a.proof_digest,
          a.receipt_digest,a.plan_digest,a.continuation_digest,u.verified_at,b.posting_month,
          COALESCE((SELECT grant_digest FROM serial_pilot_release_c_detail_recurring_continuation_grants g
            WHERE g.prior_operation_token=a.operation_token ORDER BY rowid DESC LIMIT 1),''),
          json_extract(e.tuple,'$[12]'))=e.tuple
      RETURNING grant_digest,expires_at`,[...guard.args,sealedCursor,cutoff,approvalSha256,version,reader,fence]);
    const expires=Date.parse(issued[0]?.expires_at);
    if(issued.length!==1||issued[0].grant_digest!==approvalSha256||!Number.isFinite(expires)||expires>Date.parse(cutoff))fail('READBACK_REQUIRED');
    await preflightWrite();
    if(!historicalBackupFresh(backupCreatedAt)||Date.now()>=expires||
      new Date(Date.now()+7*3600000).toISOString().slice(0,7)!==cursor.posting_month)fail('NOT_READY');
    await admin({action:'RUN_SCOPED_STAGE',stage:'C_DETAIL_RECURRING_CONTINUE',mode:'RUN',jobId:cJobId,selection:selection(approvalSha256)});
  }catch{ /* A lost reply is resolved only through the exact immutable 0123 receipt. */ }
  const recorded=await read({grant:approvalSha256,reader});
  if(!recorded)fail('READBACK_REQUIRED');
  return recorded;
}
