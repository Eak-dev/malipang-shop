import {roundEvidenceDb} from './prod-issue348-round-db.mjs';
import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import ledger from '../dist/sheets/release-c-detail-recurring-ledger.js';
import {recurringProofFields} from './prod-issue348-c-detail-recurring-proof.mjs';
import ready from '../dist/sheets/release-c-detail-recurring-ready.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const cDetailRecurringReadyPhases=[
  'C_DETAIL_RECURRING_READY_READ','C_PREPARE_DETAIL_RECURRING_READY_DISPATCH','C_DETAIL_RECURRING_READY_DISPATCH',
  'C_PREPARE_DETAIL_RECURRING_READY_OBSERVE','C_DETAIL_RECURRING_READY_OBSERVE',
];

const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const iso=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const month="strftime('%Y-%m','now','+7 hours')";
const integrity='SELECT verified FROM serial_pilot_release_c_detail_recurring_ready_integrity';
const scope='a.round_id=? AND a.spreadsheet_id=? AND a.incident_fingerprint=?';
const fail=code=>{throw Error('ISSUE348_C_DETAIL_RECURRING_READY_'+code);};

export async function runCDetailRecurringReady(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  if(!cDetailRecurringReadyPhases.includes(phase))fail('PHASE_INVALID');
  const {round_id:roundId,spreadsheet_id:book}=round;
  const pin=env.ROUND_C_DETAIL_RECURRING_PROOF_SHA256,fingerprint=env.ORIGIN_FINGERPRINT,fence=env.ORIGIN_FENCE_SHA256;
  const readOnly=phase==='C_DETAIL_RECURRING_READY_READ',mode=phase.endsWith('OBSERVE')?'OBSERVE':'DISPATCH';
  const stageText=env.ROUND_C_DETAIL_STAGE_INDEX,index=Number(stageText);
  if(!Number.isInteger(index)||index<2||index>500||String(index)!==stageText)fail('STAGE_REQUIRED');
  if((!readOnly||pin!==undefined&&pin!=='')&&!digest.test(pin))fail('PROOF_REQUIRED');
  const db=roundEvidenceDb(ctx),schema=await d1(integrity);
  if(schema.length!==1||schema[0].verified!==1)fail('READBACK_REQUIRED');
  const results=await d1(`SELECT q.proof_digest,g.operation_token FROM serial_pilot_release_c_detail_recurring_ledger_proofs q
    JOIN serial_pilot_release_c_detail_recurring_ledger_grants g ON g.operation_token=q.operation_token AND g.grant_digest=q.grant_digest
    WHERE g.round_id=? AND g.stage_index=CAST(? AS INTEGER) LIMIT 2`,[roundId,index]);
  if(!results.length&&readOnly)return {status:'C_DETAIL_RECURRING_READY_NOT_OBSERVED',cDetailStageIndex:index};
  if(results.length!==1||!digest.test(results[0].proof_digest)||!identity.pilotUuid.test(results[0].operation_token))fail('READBACK_REQUIRED');
  if(pin&&pin!==results[0].proof_digest)fail('PROOF_DRIFT');
  const pins=[roundId,book,fingerprint];
  const records=await d1(`SELECT ${recurringProofFields('a')},a.posting_month=${month} AS current_month,a.lease_until>${now} AS lease_live
    FROM serial_pilot_release_c_detail_recurring_ledger_positive a WHERE ${scope} AND a.stage_index=CAST(? AS INTEGER)
      AND a.operation_token=? AND a.detail_proof_digest=? LIMIT 2`,[...pins,index,results[0].operation_token,results[0].proof_digest]);
  const p=records[0];
  if(records.length!==1||p.operation_token!==results[0].operation_token||p.detail_proof_digest!==results[0].proof_digest||
    !identity.isPilotJobId(p.c_job_id,false)||![0,1].includes(p.current_month)||![0,1].includes(p.lease_live)||!iso.test(p.lease_until)||
    !identity.pilotUuid.test(p.lease_token)||p.stage_index!==index||p.prior_stage_index!==index-1||
    !digest.test(p.detail_proof_fence)||p.detail_proof_fence!==p.ledger_fence)fail('READBACK_REQUIRED');
  if(fence&&p.detail_proof_fence!==fence)fail('FENCE_DRIFT');
  let ordered;
  try{ordered=JSON.parse(p.plan_json);}catch{fail('PLAN_DRIFT');}
  if(!Array.isArray(ordered)||ordered.length!==p.item_count||ordered.length>500||ordered.length<index||
    new Set(ordered).size!==ordered.length||JSON.stringify(ordered)!==p.plan_json||
    !ordered.every(item=>typeof item==='string'&&/^item_[A-Za-z0-9_-]{1,128}$/.test(item))||
    ordered[index-1]!==p.item_id||ordered[index-2]!==p.prior_item_id)fail('PLAN_DRIFT');
  const {c_job_id:cJobId,operation_token:operationToken,lease_token:leaseToken,receipt_digest:receiptDigest,
    plan_digest:planDigest,item_id:itemId,stage_index:stageIndex,lease_until:leaseUntil,posting_month:postingMonth}=p;
  const cursor={roundId,cJobId,receiptDigest,planDigest,operationToken,leaseToken,stageIndex,itemId,continuationDigest:p.continuation_digest,
    pauseDigest:p.detail_pause_digest,proofDigest:p.detail_proof_digest};
  if(!await ledger.verifyReleaseCRecurringDetailLedgerProof(book,{...cursor,grantDigest:p.detail_proof_grant_digest,
    prepareToken:p.ledger_prepare_token,dispatchToken:p.ledger_dispatch_token,requestDigest:p.ledger_request_digest,
    externalFenceDigest:p.detail_proof_fence},p))fail('READBACK_REQUIRED');
  const origin=async live=>{
    const guard=await ledger.loadCRecurringDetailReadyProofOrigin(db,book,p,live);
    if(!guard||guard.fence!==p.detail_proof_fence)return null;
    const witness=await d1(guard.sql,guard.args);
    return witness.length===1&&witness[0].ok===1?guard:null;
  };
  if(!await origin(false))fail('ORIGIN_REQUIRED');
  const summary={cJobSha256:hash(cJobId),cDetailPlanSha256:planDigest,cDetailStageIndex:stageIndex};
  const selection=grantDigest=>({...cursor,grantDigest,externalFenceDigest:p.detail_proof_fence});
  const read=async()=>{
    const results=await d1('SELECT ready_digest FROM serial_pilot_release_c_detail_recurring_ready_results WHERE operation_token=? LIMIT 2',[operationToken]);
    if(!results.length)return null;
    const receipts=await d1(`SELECT a.* FROM serial_pilot_release_c_detail_recurring_ready_positive a
      WHERE a.round_id=? AND a.spreadsheet_id=? AND a.receipt_digest=? AND a.plan_digest=? AND a.operation_token=? AND a.lease_token=?
        AND a.stage_index=CAST(? AS INTEGER) AND a.item_id=? AND a.detail_proof_digest=? LIMIT 2`,
      [roundId,book,receiptDigest,planDigest,operationToken,leaseToken,index,itemId,p.detail_proof_digest]);
    const row=receipts[0];
    if(results.length!==1||receipts.length!==1||row.detail_ready_digest!==results[0].ready_digest||
       row.next_stage!==(index===ordered.length?'FINAL':'DETAIL')||row.next_stage_index!==(index===ordered.length?null:index+1)||
       row.next_item_id!==(ordered[index]??null)||
       row.detail_ready_dispatch_fence!==p.detail_proof_fence||row.detail_ready_observer_fence!==p.detail_proof_fence||
       !await ready.verifyReleaseCRecurringDetailReadyEvidence(book,selection(row.detail_ready_observer_grant_digest),row,p))fail('READBACK_REQUIRED');
    return row;
  };
  const recorded=row=>({status:'C_RECURRING_DETAIL_READY_RECORDED',...summary,cDetailRecurringReadySha256:row.detail_ready_digest,
    nextStage:row.next_stage,nextStageIndex:row.next_stage_index});
  const retained=await read();
  if(retained){
    const history=await ready.loadCRecurringDetailReadyOrigin(db,book,retained,false,p);
    if(!history||(await d1(history.sql,history.args))[0]?.ok!==1)fail('ORIGIN_REQUIRED');
    return recorded(retained);
  }

  const readIntent=async()=>{
    const intents=await d1(`SELECT t.attempt_token,t.request_digest,t.grant_digest,s.dispatch_token,g.external_fence_digest
      FROM serial_pilot_release_c_detail_recurring_ready_attempts t
      JOIN serial_pilot_release_c_detail_recurring_ready_grants g ON g.grant_digest=t.grant_digest AND g.operation_token=t.operation_token AND g.mode='DISPATCH'
      LEFT JOIN serial_pilot_release_c_detail_recurring_ready_spends s ON s.operation_token=t.operation_token AND s.attempt_token=t.attempt_token
        AND s.request_digest=t.request_digest
      WHERE t.operation_token=? LIMIT 2`,[operationToken]);
    const attempt=intents[0];
    if(intents.length>1||attempt&&(!identity.pilotUuid.test(attempt.attempt_token)||!digest.test(attempt.request_digest)||
      attempt.external_fence_digest!==p.detail_proof_fence||!digest.test(attempt.grant_digest)||
      attempt.dispatch_token!==null&&!identity.pilotUuid.test(attempt.dispatch_token)))fail('READBACK_REQUIRED');
    return attempt;
  };
  const stateOf=i=>i?.dispatch_token?'C_DETAIL_RECURRING_READY_NEEDS_OBSERVATION':i?'C_DETAIL_RECURRING_READY_ATTEMPT_HELD':'C_DETAIL_RECURRING_READY_NOT_OBSERVED';
  const intent=await readIntent();
  if(!p.current_month&&(!readOnly||intent))return {status:'C_DETAIL_RECURRING_READY_HISTORICAL_RECONCILE',...summary};
  if(readOnly)return {status:stateOf(intent),...summary};
  if(mode==='DISPATCH'?intent:!intent?.dispatch_token)return {status:stateOf(intent),...summary};
  if(!p.lease_live)return {status:'C_DETAIL_RECURRING_READY_LEASE_EXPIRED_RECONCILE',...summary};
  if(fence!==p.detail_proof_fence)fail('FENCE_DRIFT');
  const live=async()=>{
    const current=await d1(`WITH live AS MATERIALIZED (
      SELECT round_id,spreadsheet_id,incident_fingerprint,c_job_id,receipt_digest,plan_digest,operation_token,lease_token,lease_until,
        stage_index,item_id,continuation_digest,detail_proof_digest,detail_pause_digest,posting_month
      FROM serial_pilot_release_c_detail_recurring_ready_hold WHERE operation_token=? LIMIT 2)
      SELECT 1 AS ok FROM live a WHERE ${scope} AND a.c_job_id=?
      AND a.receipt_digest=? AND a.plan_digest=? AND a.operation_token=? AND a.lease_token=? AND a.lease_until=?
      AND a.stage_index=CAST(? AS INTEGER) AND a.item_id=? AND a.lease_until>${now} AND a.continuation_digest=?
      AND a.detail_proof_digest=? AND a.detail_pause_digest=? AND a.posting_month=${month} LIMIT 2`,
      [operationToken,...pins,cJobId,receiptDigest,planDigest,operationToken,leaseToken,leaseUntil,index,itemId,p.continuation_digest,p.detail_proof_digest,p.detail_pause_digest]);
    return current.length===1&&current[0].ok===1;
  };
  const priorProof=await origin(true);
  if(!priorProof)fail('ORIGIN_REQUIRED');
  if(!await live())fail('NOT_READY');
  const [prior]=await d1(`SELECT grant_digest,CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED'
      WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END AS state
    FROM serial_pilot_release_c_detail_recurring_ready_grants WHERE operation_token=? ORDER BY rowid DESC LIMIT 1`,[operationToken]);
  if(prior&&(!digest.test(prior.grant_digest)||!['PENDING','REVOKED','EXPIRED'].includes(prior.state)))fail('READBACK_REQUIRED');
  if(prior?.state==='PENDING')return {status:'C_DETAIL_RECURRING_READY_APPROVAL_PENDING',...summary};
  await verifyProfile(version,{ISSUE348_ROUND_C_DETAIL_RECURRING_READY_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const attested=await getScope(),workbookSha256=hash(book);
  const reader=mode==='OBSERVE'?attested.cDetailRecurringReadyObserveReaderSha256:attested.cDetailRecurringReadyDispatchReaderSha256;
  if(attested.workbookSha256!==workbookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256||
    ![attested.cDetailRecurringReadyDispatchReaderSha256,attested.cDetailRecurringReadyObserveReaderSha256].every(value=>digest.test(value))||
    attested.cDetailRecurringReadyDispatchReaderSha256===attested.cDetailRecurringReadyObserveReaderSha256)fail('SCOPE_DRIFT');
  const priorDigest=prior?.grant_digest??'',attempt=intent?.attempt_token??'',dispatch=intent?.dispatch_token??'',request=intent?.request_digest??'';
  const approvalSha256=hash(JSON.stringify(['malipang-348-c-detail-recurring-ready-approval-v1',mode,sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,fence,fingerprint,
    env.ROUND_ID_SHA256,summary.cJobSha256,receiptDigest,planDigest,stageIndex,itemId,operationToken,leaseToken,leaseUntil,postingMonth,p.detail_pause_digest,p.detail_pause_stamp,
    p.continuation_digest,p.prior_ready_digest,p.prior_proof_digest,p.detail_proof_grant_digest,p.detail_proof_digest,p.detail_proof_verified_at,p.detail_preimage_digest,p.ledger_request_digest,p.ledger_journal_rowid,
    p.c_source_revision,p.c_source_digest,p.raw_proof_digest,p.ready_digest,attempt,dispatch,request,intent?.grant_digest,reader,priorDigest]));
  if(phase.startsWith('C_PREPARE_'))return {status:'C_DETAIL_RECURRING_READY_PREPARED',...summary,approvalSha256};
  await requireOwnerApproval('Approved #348 C recurring DETAIL READY '+mode+' SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(Math.min(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS,Date.parse(leaseUntil))).toISOString();
  try{
    if(!await live())fail('NOT_READY');
    // Bind the exact active ordinal as one canonical tuple: the predecessor witness can use nearly 100 binds.
    const cursorPin=JSON.stringify([roundId,operationToken,leaseToken,stageIndex,itemId,receiptDigest,planDigest,
      p.continuation_digest,p.detail_pause_digest,p.detail_proof_digest,leaseUntil,postingMonth,priorDigest]);
    const approval=JSON.stringify([approvalSha256,version,reader,fence,mode,attempt,cutoff,cursorPin]);
    const issued=await d1(`WITH verified AS MATERIALIZED (${priorProof.sql}), grant_pin AS MATERIALIZED (SELECT ? AS tuple),
      grant_data AS MATERIALIZED (SELECT json_extract(tuple,'$[0]') AS grant_digest,json_extract(tuple,'$[1]') AS version,
        json_extract(tuple,'$[2]') AS reader,json_extract(tuple,'$[3]') AS fence,json_extract(tuple,'$[4]') AS mode,
        json_extract(tuple,'$[5]') AS attempt,json_extract(tuple,'$[6]') AS cutoff,json_extract(tuple,'$[7]') AS pin FROM grant_pin)
      INSERT INTO serial_pilot_release_c_detail_recurring_ready_grants
        (grant_digest,round_id,operation_token,lease_token,stage_index,item_id,receipt_digest,plan_digest,continuation_digest,pause_digest,proof_digest,
          worker_version,reader_digest,external_fence_digest,mode,observer_attempt_token,approved_at,expires_at)
      SELECT a.grant_digest,s.round_id,s.operation_token,s.lease_token,s.stage_index,s.item_id,s.receipt_digest,s.plan_digest,
        s.continuation_digest,s.pause_digest,t.proof_digest,a.version,a.reader,a.fence,a.mode,NULLIF(a.attempt,''),${now},
        min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'),a.cutoff)
      FROM serial_pilot_release_c_detail_recurring_ledger_proofs t
      JOIN serial_pilot_release_c_detail_recurring_ledger_grants s ON s.grant_digest=t.grant_digest AND s.operation_token=t.operation_token
      CROSS JOIN grant_data a CROSS JOIN verified
      WHERE t.operation_token=? AND ${now}<a.cutoff AND s.external_fence_digest=a.fence AND s.mode='OBSERVE'
        AND json_array(s.round_id,s.operation_token,s.lease_token,s.stage_index,s.item_id,s.receipt_digest,s.plan_digest,
          s.continuation_digest,s.pause_digest,t.proof_digest,?,${month},COALESCE((
            SELECT grant_digest FROM serial_pilot_release_c_detail_recurring_ready_grants WHERE operation_token=t.operation_token
            ORDER BY rowid DESC LIMIT 1),''))=a.pin
        AND (a.mode='DISPATCH' OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_spends x
          WHERE x.operation_token=t.operation_token AND x.attempt_token=a.attempt AND x.dispatch_token=? AND x.request_digest=?))
      RETURNING grant_digest,expires_at`,[...priorProof.args,approval,
        operationToken,leaseUntil,dispatch,request]);
    const grant=issued[0],deadline=Date.parse(grant?.expires_at);
    if(issued.length!==1||grant.grant_digest!==approvalSha256||!iso.test(grant.expires_at)||!Number.isFinite(deadline)||
      grant.expires_at>cutoff||grant.expires_at>leaseUntil)fail('READBACK_REQUIRED');
    await preflightWrite();
    if(!historicalBackupFresh(backupCreatedAt)||Date.now()>=deadline||!await live())fail('NOT_READY');
    let reply;
    try{
      reply=await admin({action:'RUN_SCOPED_STAGE',stage:'C_DETAIL_RECURRING_READY',mode,jobId:cJobId,selection:selection(approvalSha256)});
    }catch{ /* D1 alone resolves either lost reply. A live uncertain grant remains held. */ }
    const applied=await read();
    if(applied){
      if(mode!=='OBSERVE'||applied.detail_ready_observer_grant_digest!==approvalSha256||applied.detail_ready_observer_worker!==version||applied.detail_ready_observer_reader!==reader)
        fail('READBACK_REQUIRED');
      return recorded(applied);
    }
    const updated=await readIntent();
    if(mode==='DISPATCH'&&updated?.grant_digest===approvalSha256){
      if(reply?.ok&&reply.body?.servedVersion===version&&reply.body.outcome==='RECONCILE'&&await live()&&Date.now()<deadline){
        await preflightWrite();
        const retired=await d1(`UPDATE serial_pilot_release_c_detail_recurring_ready_grants SET revoked_at=${now}
          WHERE grant_digest=? AND round_id=? AND operation_token=? AND worker_version=? AND mode='DISPATCH'
            AND revoked_at IS NULL AND expires_at>${now} AND ${month}=? RETURNING grant_digest`,[approvalSha256,roundId,operationToken,version,postingMonth]);
        if(retired.length!==1||retired[0].grant_digest!==approvalSha256)fail('READBACK_REQUIRED');
      }
      return {status:stateOf(updated),...summary};
    }
    fail('READBACK_REQUIRED');
  }catch{
    fail('READBACK_REQUIRED');
  }
}
