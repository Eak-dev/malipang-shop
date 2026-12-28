import {roundEvidenceDb} from './prod-issue348-round-db.mjs';
import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import ledger from '../dist/sheets/release-c-detail-recurring-ledger.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const cDetailRecurringProofPhases=['C_DETAIL_RECURRING_PROOF_READ','C_PREPARE_DETAIL_RECURRING_PROOF','C_OBSERVE_DETAIL_RECURRING_PROOF'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const fail=reason=>{throw Error('ISSUE348_C_DETAIL_RECURRING_PROOF_'+reason);};
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const month="strftime('%Y-%m','now','+7 hours')";
const integrity='SELECT verified FROM serial_pilot_release_c_detail_recurring_ledger_integrity';

// Keep the operator readback below D1's column limit as predecessor views grow.
const evidence=(alias,extra)=>[
  'spreadsheet_id','round_id','c_job_id','c_expense_id','c_epoch_id','c_source_revision','c_source_digest','receipt_digest','plan_digest','plan_json','item_count','continuation_digest','prior_ready_digest','prior_proof_digest','prior_operation_token','prior_lease_token',
  'prior_stage_index','prior_item_id','prior_pause_digest','prior_detail_preimage_digest','base_ready_status','base_ready_stamp',
  'ready_digest','raw_proof_digest','operation_token','lease_token','stage_index','item_id','detail_pause_digest','detail_pause_stamp',
  'admitted_at','pacing_total_admissions','detail_sheet_id','detail_sheet_name','ledger_target_row','ledger_before_rows',
  'ledger_write_mode','ledger_marker','ledger_reservation_marker','ledger_before_digest','ledger_payload_digest','grid_digest','request_body',
  'ledger_marker_rowid','ledger_evidence_rowid','ledger_journal_rowid','ledger_entity_id','ledger_prepare_token','ledger_dispatch_token',
  'ledger_request_digest','ledger_started_at','origin_notice_identity','notice_style_digest','notice_sheet_id','detail_pause_verified_at','detail_pause_dispatch_fence','detail_pause_observer_fence',
  'detail_pause_dispatch_grant_digest','detail_pause_observer_grant_digest','detail_pause_request_body','detail_pause_request_digest',
  'detail_pause_attempt_token','detail_pause_dispatch_token','raw_operation_token','raw_lease_token','first_operation_token','first_lease_token',
  'first_item_id','detail_fence','admission_token','grant_digest','c_claim_token',
  'incident_fingerprint','posting_month','lease_until','ledger_grant_digest','ledger_fence',...extra,
].map(field=>alias+'.'+field).join(',');
const spentFields=evidence('s',['ledger_prepared_at','ledger_state']);
export const recurringProofFields=alias=>evidence(alias,['detail_proof_grant_digest','detail_proof_worker','detail_proof_actor','detail_proof_fence',
  'detail_preimage_digest','detail_proof_digest','detail_proof_verified_at']);

export async function runCDetailRecurringProof(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const source=env.ORIGIN_FINGERPRINT,pin=env.ROUND_C_DETAIL_RECURRING_REQUEST_SHA256,fence=env.ORIGIN_FENCE_SHA256;
  const reading=phase==='C_DETAIL_RECURRING_PROOF_READ';
  if(!cDetailRecurringProofPhases.includes(phase))fail('PHASE_INVALID');
  const stageText=env.ROUND_C_DETAIL_STAGE_INDEX,index=Number(stageText);
  if(!Number.isInteger(index)||index<2||index>500||String(index)!==stageText)fail('STAGE_REQUIRED');
  if((!reading||pin!==undefined&&pin!=='')&&!digest.test(pin))fail('REQUEST_REQUIRED');
  const db=roundEvidenceDb(ctx);

  const schema=await d1(integrity);
  if(schema.length!==1||schema[0].verified!==1)fail('READBACK_REQUIRED');
  // Only the original operation's single-use spend can be observed, even after a replacement.
  const rows=await d1(`WITH original AS MATERIALIZED (
    SELECT ${spentFields},s.posting_month=${month} AS same_month,
      CASE WHEN s.ledger_grant_revoked_at<=${now} OR s.ledger_grant_expires_at<=${now} THEN 1 ELSE 0 END AS retired
    FROM serial_pilot_release_c_detail_recurring_ledger_spent s
    WHERE s.round_id=? AND s.spreadsheet_id=? AND s.incident_fingerprint=? AND s.stage_index=CAST(? AS INTEGER) LIMIT 2)
    SELECT * FROM original`,[roundId,book,source,index]);
  if(!rows.length){
    if(!reading||(await d1(`SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_preparations d
      JOIN serial_pilot_release_c_detail_recurring_ledger_spends s ON s.operation_token=d.operation_token WHERE d.round_id=? AND d.stage_index=CAST(? AS INTEGER)`,[roundId,index])).length)
      fail('NOT_READY');
    return {status:'C_DETAIL_RECURRING_PROOF_NOT_OBSERVED'};
  }
  const p=rows[0];
  if(rows.length!==1||p.round_id!==roundId||p.spreadsheet_id!==book||p.incident_fingerprint!==source||p.stage_index!==index||p.prior_stage_index!==index-1||
    !identity.isPilotJobId(p.c_job_id,false)||!/^item_[a-zA-Z0-9_-]{1,128}$/.test(p.item_id)||
    ![p.operation_token,p.lease_token,p.ledger_prepare_token,p.ledger_dispatch_token].every(value=>identity.pilotUuid.test(value))||
    new Set([p.operation_token,p.lease_token,p.ledger_prepare_token,p.ledger_dispatch_token]).size!==4||
    ![p.receipt_digest,p.plan_digest,p.detail_pause_digest,p.ready_digest,p.raw_proof_digest,p.c_source_digest,p.ledger_fence,
      p.ledger_grant_digest,p.ledger_request_digest,p.grid_digest,p.ledger_before_digest,p.ledger_payload_digest,
      p.continuation_digest,p.prior_ready_digest,p.prior_proof_digest,p.prior_pause_digest].every(value=>digest.test(value))||
    ![p.c_source_revision,p.ledger_journal_rowid].every(Number.isSafeInteger)||![0,1].includes(p.same_month)||![0,1].includes(p.retired)||
    !Number.isFinite(Date.parse(p.lease_until))||typeof p.request_body!=='string'||p.request_body.length>120000||!['IN_FLIGHT','VERIFIED'].includes(p.ledger_state))fail('READBACK_REQUIRED');
  let ordered;
  try{ordered=JSON.parse(p.plan_json);}catch{fail('PLAN_DRIFT');}
  if(!Array.isArray(ordered)||ordered.length!==p.item_count||ordered.length>500||ordered.length<index||JSON.stringify(ordered)!==p.plan_json||
    new Set(ordered).size!==ordered.length||ordered[index-1]!==p.item_id||ordered[index-2]!==p.prior_item_id||
    !ordered.every(id=>typeof id==='string'&&/^item_[A-Za-z0-9_-]{1,128}$/.test(id)))fail('PLAN_DRIFT');
  if(pin&&pin!==p.ledger_request_digest||
    await ledger.releaseCRecurringDetailLedgerRequestDigest(book,p,p.request_body)!==p.ledger_request_digest)fail('REQUEST_DRIFT');
  if(fence&&fence!==p.ledger_fence)fail('FENCE_DRIFT');
  const jobId=p.c_job_id,cJobSha256=hash(jobId),operation=p.operation_token;
  const selection={roundId,cJobId:jobId,receiptDigest:p.receipt_digest,planDigest:p.plan_digest,pauseDigest:p.detail_pause_digest,
    operationToken:operation,leaseToken:p.lease_token,stageIndex:index,itemId:p.item_id,continuationDigest:p.continuation_digest,prepareToken:p.ledger_prepare_token,
    dispatchToken:p.ledger_dispatch_token,requestDigest:p.ledger_request_digest,externalFenceDigest:p.ledger_fence};
  const lineage=async live=>{
    const origin=await ledger.loadCRecurringDetailProofOrigin(db,book,p,live);
    if(!origin||origin.fence!==p.ledger_fence)fail('LINEAGE_REQUIRED');
    const rows=await d1(origin.sql,origin.args);
    if(rows.length!==1||rows[0].ok!==1)fail('LINEAGE_REQUIRED');
    return origin;
  };
  await lineage(false);
  const summary={cJobSha256,cDetailStageIndex:index};
  const read=async expected=>{
    const sealed=await d1(`SELECT grant_digest,proof_digest FROM serial_pilot_release_c_detail_recurring_ledger_proofs
      WHERE operation_token=? LIMIT 2`,[operation]);
    if(!sealed.length)return null;
    const seal=sealed[0];
    if(sealed.length!==1||![seal.grant_digest,seal.proof_digest].every(value=>digest.test(value)))fail('READBACK_REQUIRED');
    const matches=await d1(`SELECT ${recurringProofFields('r')} FROM serial_pilot_release_c_detail_recurring_ledger_positive r
      WHERE r.round_id=? AND r.spreadsheet_id=? AND r.operation_token=? AND r.detail_proof_grant_digest=?
        AND r.detail_proof_digest=? AND r.detail_proof_fence=? AND r.ledger_request_digest=? LIMIT 2`,
      [roundId,book,operation,seal.grant_digest,seal.proof_digest,p.ledger_fence,p.ledger_request_digest]);
    const r=matches[0];
    if(matches.length!==1||r.detail_proof_digest!==seal.proof_digest||r.ledger_journal_rowid!==p.ledger_journal_rowid||
      r.ledger_started_at!==p.ledger_started_at||r.c_source_digest!==p.c_source_digest||r.ready_digest!==p.ready_digest||
      expected&&(seal.grant_digest!==expected.grantDigest||r.detail_proof_worker!==version||r.detail_proof_actor!==expected.reader)||
      !await ledger.verifyReleaseCRecurringDetailLedgerProof(book,{...selection,grantDigest:seal.grant_digest},r))fail('READBACK_REQUIRED');
    const exact=await ledger.loadCRecurringDetailReadyProofOrigin(db,book,r,false);
    if(!exact||(await d1(exact.sql,exact.args))[0]?.ok!==1)fail('LINEAGE_REQUIRED');
    return {status:'C_RECURRING_DETAIL_LEDGER_VERIFIED',cJobSha256,cDetailStageIndex:index,cDetailRecurringProofSha256:seal.proof_digest};
  };
  const sealed=await read();
  if(sealed)return sealed;
  if(p.ledger_state!=='IN_FLIGHT')fail('READBACK_REQUIRED');
  if(reading)return {status:'C_DETAIL_RECURRING_PROOF_NOT_OBSERVED',...summary};
  if(p.same_month!==1||Date.parse(p.lease_until)<=Date.now())return {status:'C_DETAIL_RECURRING_PROOF_HISTORICAL_RECONCILE',cJobSha256,cDetailStageIndex:index};
  if(!p.retired)return {status:'C_DETAIL_RECURRING_PROOF_WRITER_PENDING',...summary};
  if(fence!==p.ledger_fence)fail('FENCE_DRIFT');
  const previous=await d1(`SELECT grant_digest,CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED'
      WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END state
    FROM serial_pilot_release_c_detail_recurring_ledger_grants WHERE operation_token=? ORDER BY rowid DESC LIMIT 1`,[operation]);
  const prior=previous[0];
  if(previous.length>1||prior&&(!digest.test(prior.grant_digest)||!['PENDING','REVOKED','EXPIRED'].includes(prior.state)))
    fail('READBACK_REQUIRED');
  if(prior?.state==='PENDING')return {status:'C_DETAIL_RECURRING_PROOF_APPROVAL_PENDING',...summary};
  const origin=await lineage(true);
  const live=async()=>{
    const matches=await d1(`WITH live AS MATERIALIZED (
      SELECT round_id,spreadsheet_id,incident_fingerprint,c_job_id,receipt_digest,plan_digest,detail_pause_digest,
        continuation_digest,lease_token,lease_until,stage_index,item_id,c_source_digest,current_prepare_token,
        posting_month=${month} AS same_month,lease_until>${now} AS held
      FROM serial_pilot_release_c_detail_recurring_ledger_scope WHERE operation_token=? LIMIT 2)
      SELECT 1 AS ok FROM live q JOIN serial_pilot_release_c_detail_recurring_ledger_spends s ON s.operation_token=?
        AND s.prepare_token=q.current_prepare_token
      WHERE q.round_id=? AND q.spreadsheet_id=? AND q.incident_fingerprint=? AND q.c_job_id=? AND q.lease_token=?
        AND q.receipt_digest=? AND q.plan_digest=? AND q.detail_pause_digest=? AND q.continuation_digest=?
        AND q.stage_index=CAST(? AS INTEGER) AND q.item_id=? AND q.current_prepare_token=?
        AND s.dispatch_token=? AND s.request_digest=? AND s.started_at=? AND q.lease_until=? AND q.c_source_digest=?
        AND q.same_month=1 AND q.held=1`,[operation,operation,roundId,book,source,jobId,p.lease_token,p.receipt_digest,p.plan_digest,
      p.detail_pause_digest,p.continuation_digest,index,p.item_id,p.ledger_prepare_token,p.ledger_dispatch_token,pin,
      p.ledger_started_at,p.lease_until,p.c_source_digest]);
    if(matches.length!==1||matches[0].ok!==1)fail('NOT_READY');
  };
  await live();
  await verifyProfile(version,{ISSUE348_ROUND_C_DETAIL_RECURRING_LEDGER_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const attested=await getScope(),workbookSha256=hash(book),reader=attested.cDetailRecurringProofReaderSha256;
  if(attested.workbookSha256!==workbookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(reader))fail('SCOPE_DRIFT');
  const latest=prior?.grant_digest??'';
  const approvalSha256=hash(JSON.stringify(['malipang-348-c-detail-recurring-proof-approval-v1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,fence,
    source,env.ROUND_ID_SHA256,cJobSha256,reader,p.receipt_digest,p.plan_digest,p.ready_digest,p.raw_proof_digest,p.c_epoch_id,
    p.c_source_revision,p.c_source_digest,operation,p.lease_token,p.lease_until,p.stage_index,hash(p.item_id),p.detail_pause_digest,
    p.continuation_digest,p.prior_ready_digest,p.prior_proof_digest,p.detail_pause_stamp,
    p.ledger_grant_digest,p.ledger_prepare_token,p.ledger_dispatch_token,pin,p.ledger_started_at,p.ledger_journal_rowid,
    p.posting_month,p.ledger_before_digest,p.grid_digest,p.ledger_payload_digest,latest]));
  if(phase==='C_PREPARE_DETAIL_RECURRING_PROOF')return {status:'C_DETAIL_RECURRING_PROOF_PREPARED',cJobSha256,cDetailStageIndex:index,approvalSha256};
  await requireOwnerApproval('Approved #348 C recurring DETAIL proof SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  let reported;
  try {
    await live();
    const cursor=JSON.stringify([roundId,operation,p.lease_token,index,p.item_id,p.ledger_prepare_token,p.ledger_dispatch_token,
      pin,p.ledger_started_at,p.ledger_grant_digest,p.ledger_prepared_at,p.posting_month,latest,p.lease_until]);
    const inserted=await d1(`WITH verified AS MATERIALIZED (${origin.sql}),
      authorizer AS MATERIALIZED (SELECT ? AS tuple),
      approval AS MATERIALIZED (SELECT json_extract(tuple,'$[0]') AS grant_digest,json_extract(tuple,'$[1]') AS worker,
        json_extract(tuple,'$[2]') AS actor,json_extract(tuple,'$[3]') AS fence,json_extract(tuple,'$[4]') AS cutoff,
        json_extract(tuple,'$[5]') AS cursor FROM authorizer)
      INSERT INTO serial_pilot_release_c_detail_recurring_ledger_grants
        (grant_digest,round_id,operation_token,lease_token,stage_index,item_id,receipt_digest,plan_digest,pause_digest,
         continuation_digest,worker_version,actor_digest,external_fence_digest,mode,observer_dispatch_token,approved_at,expires_at)
      SELECT a.grant_digest,d.round_id,d.operation_token,d.lease_token,d.stage_index,d.item_id,w.receipt_digest,w.plan_digest,
         w.pause_digest,w.continuation_digest,a.worker,a.actor,a.fence,'OBSERVE',s.dispatch_token,${now},
         min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'),a.cutoff,c.next_lease_until)
      FROM serial_pilot_release_c_detail_recurring_ledger_preparations d
      JOIN serial_pilot_release_c_detail_recurring_ledger_spends s ON s.operation_token=d.operation_token
        AND s.prepare_token=d.prepare_token AND s.request_digest=d.request_digest
      JOIN serial_pilot_release_c_detail_recurring_ledger_grants w ON w.grant_digest=d.grant_digest
        AND w.operation_token=d.operation_token AND w.external_fence_digest=(SELECT fence FROM approval)
        AND w.mode='DISPATCH' AND (w.revoked_at<=${now} OR w.expires_at<=${now})
      JOIN serial_pilot_release_c_detail_continuations c ON c.next_operation_token=d.operation_token
        AND c.continuation_digest=w.continuation_digest AND c.round_id=d.round_id
      CROSS JOIN verified CROSS JOIN approval a
      WHERE d.round_id=? AND d.operation_token=? AND ${now}<a.cutoff AND c.next_lease_until>${now}
        AND json_array(d.round_id,d.operation_token,d.lease_token,d.stage_index,d.item_id,d.prepare_token,s.dispatch_token,
          s.request_digest,s.started_at,d.grant_digest,d.prepared_at,${month},
          COALESCE((SELECT grant_digest FROM serial_pilot_release_c_detail_recurring_ledger_grants prior
            WHERE prior.operation_token=d.operation_token ORDER BY rowid DESC LIMIT 1),''),c.next_lease_until)=a.cursor
      RETURNING grant_digest,expires_at`,[...origin.args,JSON.stringify([approvalSha256,version,reader,fence,cutoff,cursor]),roundId,operation]);
    const row=inserted[0],deadline=Date.parse(row?.expires_at);
    if(inserted.length!==1||row.grant_digest!==approvalSha256||!Number.isFinite(deadline)||row.expires_at>cutoff||row.expires_at>p.lease_until)fail('READBACK_REQUIRED');
    await preflightWrite();
    if(!historicalBackupFresh(backupCreatedAt)||Date.now()>=deadline)fail('BACKUP_EXPIRED');
    await live();
    const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'C_DETAIL_RECURRING_PROOF',mode:'OBSERVE',jobId,selection:{...selection,grantDigest:approvalSha256}});
    if(reply.ok&&reply.body.servedVersion===version&&reply.body.outcome==='C_RECURRING_DETAIL_LEDGER_VERIFIED'&&
      reply.body.stageIndex===index&&reply.body.itemId===p.item_id&&reply.body.successorJobId===jobId&&digest.test(reply.body.proofDigest))
      reported=reply.body.proofDigest;
  }catch{ /* Lost reply: only the original matching positive receipt can settle this approval. */ }
  const result=await read({grantDigest:approvalSha256,reader});
  if(!result||reported&&reported!==result.cDetailRecurringProofSha256)fail('READBACK_REQUIRED');
  return result;
}
