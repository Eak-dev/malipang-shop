import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import proof from '../dist/sheets/release-c-detail-proof.js';
import ready from '../dist/sheets/release-c-detail-ready.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const cDetailReadyPhases=[
  'C_DETAIL_READY_READ','C_PREPARE_DETAIL_READY_DISPATCH','C_DETAIL_READY_DISPATCH',
  'C_PREPARE_DETAIL_READY_OBSERVE','C_DETAIL_READY_OBSERVE',
];

const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const iso=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const month="strftime('%Y-%m','now','+7 hours')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ready_integrity)';
const scope='a.round_id=? AND a.spreadsheet_id=? AND a.incident_fingerprint=?';
const fail=code=>{throw Error('ISSUE348_C_DETAIL_READY_'+code);};

export async function runCDetailReady(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  if(!cDetailReadyPhases.includes(phase))fail('UNSUPPORTED');
  const {round_id:roundId,spreadsheet_id:book}=round;
  const pin=env.ROUND_C_DETAIL_PROOF_SHA256,fingerprint=env.ORIGIN_FINGERPRINT,fence=env.ORIGIN_FENCE_SHA256;
  const readOnly=phase==='C_DETAIL_READY_READ',mode=phase.endsWith('OBSERVE')?'OBSERVE':'DISPATCH';
  if((env.ROUND_C_DETAIL_STAGE_INDEX??'1')!=='1')fail('STAGE_REQUIRED');
  if((!readOnly||pin!==undefined&&pin!=='')&&!digest.test(pin))fail('PROOF_PIN_REQUIRED');

  const pins=[roundId,book,fingerprint];
  const db=ctx.DB??{prepare:sql=>({bind:(...args)=>({first:async()=>(await d1(sql,args))[0]??null})})};
  const records=await d1(`SELECT q.proof_digest,w.operation_token FROM serial_pilot_release_c_detail_proofs q
    JOIN serial_pilot_release_c_detail_proof_grants w ON w.grant_digest=q.grant_digest WHERE w.round_id=? LIMIT 2`,[roundId]);
  if(!records.length&&readOnly)return {status:'C_DETAIL_READY_NOT_OBSERVED'};
  if(records.length!==1||!digest.test(records[0].proof_digest)||!identity.pilotUuid.test(records[0].operation_token))fail('READBACK_REQUIRED');
  if(pin&&pin!==records[0].proof_digest)fail('PROOF_DRIFT');
  const rows=await d1(`SELECT a.c_job_id,a.operation_token,a.lease_token,a.receipt_digest,a.plan_digest,a.first_item_id,
      a.detail_pause_digest,a.stage_index,a.lease_until,a.posting_month,a.posting_month=${month} AS current_month,a.lease_until>${now} AS lease_live
    FROM serial_pilot_release_c_detail_proof_positive a WHERE ${scope} AND a.operation_token=? AND a.detail_proof_digest=? AND ${integrity} LIMIT 2`,
    [...pins,records[0].operation_token,records[0].proof_digest]);
  const cursor=rows[0];
  if(rows.length!==1||!identity.isPilotJobId(cursor.c_job_id,false)||![0,1].includes(cursor.current_month)||
    ![0,1].includes(cursor.lease_live)||!iso.test(cursor.lease_until)||!identity.pilotUuid.test(cursor.lease_token)||
    cursor.stage_index!==1||!/^item_[A-Za-z0-9_-]{1,128}$/.test(cursor.first_item_id))fail('READBACK_REQUIRED');
  const {c_job_id:cJobId,operation_token:operationToken,lease_token:leaseToken,receipt_digest:receiptDigest,
    plan_digest:planDigest,first_item_id:itemId,stage_index:stageIndex,lease_until:leaseUntil,posting_month:postingMonth}=cursor;
  const pins0111={roundId,cJobId,receiptDigest,planDigest,operationToken,leaseToken,stageIndex,itemId,
    pauseDigest:cursor.detail_pause_digest,proofDigest:records[0].proof_digest};
  const p=await proof.loadSealedReleaseCDetailProof(db,book,pins0111);
  if(!p||p.detail_proof_digest!==pins0111.proofDigest||p.operation_token!==operationToken)fail('READBACK_REQUIRED');
  if(!digest.test(p.detail_proof_fence)||(fence&&p.detail_proof_fence!==fence))fail('FENCE_DRIFT');
  const origin=async live=>{
    const guard=await ready.cDetailReadyOrigin(db,book,pins0111,p,live);
    if(!guard)return null;
    const verified=await d1(guard.sql,guard.args);
    return verified.length===1&&verified[0].ok===1?guard:null;
  };
  if(!await origin(false))fail('ORIGIN_REQUIRED');
  const summary={cJobSha256:hash(cJobId),cDetailPlanSha256:planDigest,cDetailStageIndex:stageIndex};
  const selection=grantDigest=>({...pins0111,grantDigest,externalFenceDigest:p.detail_proof_fence});
  const read=async()=>{
    const results=await d1('SELECT ready_digest FROM serial_pilot_release_c_detail_ready_results WHERE operation_token=? LIMIT 2',[operationToken]);
    if(!results.length)return null;
    const receipts=await d1(`SELECT a.* FROM serial_pilot_release_c_detail_ready_positive a
      WHERE a.round_id=? AND a.spreadsheet_id=? AND a.receipt_digest=? AND a.plan_digest=? AND a.operation_token=? AND a.lease_token=?
        AND a.stage_index=1 AND a.first_item_id=? AND a.detail_proof_digest=? AND ${integrity} LIMIT 2`,
      [roundId,book,receiptDigest,planDigest,operationToken,leaseToken,itemId,p.detail_proof_digest]);
    const row=receipts[0];
    if(results.length!==1||receipts.length!==1||row.detail_ready_digest!==results[0].ready_digest||
       row.detail_ready_dispatch_fence!==p.detail_proof_fence||row.detail_ready_observer_fence!==p.detail_proof_fence||
       !await ready.verifyReleaseCDetailReadyEvidence(book,selection(row.detail_ready_observer_grant_digest),row,p))fail('READBACK_REQUIRED');
    return row;
  };
  const recorded=row=>({status:'C_DETAIL_READY_RECORDED',...summary,cDetailReadySha256:row.detail_ready_digest});
  const retained=await read();
  if(retained)return recorded(retained);

  const readIntent=async()=>{
    const intents=await d1(`SELECT t.attempt_token,t.request_digest,t.grant_digest,s.dispatch_token,g.external_fence_digest
      FROM serial_pilot_release_c_detail_ready_attempts t
      JOIN serial_pilot_release_c_detail_ready_grants g ON g.grant_digest=t.grant_digest AND g.operation_token=t.operation_token AND g.mode='DISPATCH'
      LEFT JOIN serial_pilot_release_c_detail_ready_spends s ON s.operation_token=t.operation_token AND s.attempt_token=t.attempt_token
        AND s.request_digest=t.request_digest
      WHERE t.operation_token=? LIMIT 2`,[operationToken]);
    const attempt=intents[0];
    if(intents.length>1||attempt&&(!identity.pilotUuid.test(attempt.attempt_token)||!digest.test(attempt.request_digest)||
      attempt.external_fence_digest!==p.detail_proof_fence||!digest.test(attempt.grant_digest)||
      attempt.dispatch_token!==null&&!identity.pilotUuid.test(attempt.dispatch_token)))fail('READBACK_REQUIRED');
    return attempt;
  };
  const stateOf=i=>i?.dispatch_token?'C_DETAIL_READY_NEEDS_OBSERVATION':i?'C_DETAIL_READY_ATTEMPT_HELD':'C_DETAIL_READY_NOT_OBSERVED';
  const intent=await readIntent();
  if(!cursor.current_month&&(!readOnly||intent))return {status:'C_DETAIL_READY_HISTORICAL_RECONCILE',...summary};
  if(readOnly)return {status:stateOf(intent),...summary};
  if(mode==='DISPATCH'?intent:!intent?.dispatch_token)return {status:stateOf(intent),...summary};
  if(mode==='DISPATCH'&&!cursor.lease_live)return {status:'C_DETAIL_READY_LEASE_EXPIRED_RECONCILE',...summary};
  if(fence!==p.detail_proof_fence)fail('FENCE_DRIFT');
  const live=async()=>{
    const current=await d1(`SELECT 1 AS ok FROM serial_pilot_release_c_detail_ready_hold a WHERE ${scope} AND a.c_job_id=?
      AND a.receipt_digest=? AND a.plan_digest=? AND a.operation_token=? AND a.lease_token=? AND a.lease_until=?
      AND a.stage_index=1 AND a.first_item_id=? AND (?='OBSERVE' OR a.lease_until>${now})
      AND a.detail_proof_digest=? AND a.detail_pause_digest=? AND a.posting_month=${month} AND ${integrity} LIMIT 2`,
      [...pins,cJobId,receiptDigest,planDigest,operationToken,leaseToken,leaseUntil,itemId,mode,p.detail_proof_digest,p.detail_pause_digest]);
    return current.length===1&&current[0].ok===1;
  };
  const priorProof=await origin(true);
  if(!priorProof)fail('ORIGIN_REQUIRED');
  if(!await live())fail('NOT_READY');
  const [prior]=await d1(`SELECT grant_digest,CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED'
      WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END AS state
    FROM serial_pilot_release_c_detail_ready_grants WHERE operation_token=? ORDER BY rowid DESC LIMIT 1`,[operationToken]);
  if(prior&&(!digest.test(prior.grant_digest)||!['PENDING','REVOKED','EXPIRED'].includes(prior.state)))fail('READBACK_REQUIRED');
  if(prior?.state==='PENDING')return {status:'C_DETAIL_READY_APPROVAL_PENDING',...summary};
  await verifyProfile(version,{ISSUE348_ROUND_C_DETAIL_READY_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const attested=await getScope(),workbookSha256=hash(book);
  const reader=mode==='OBSERVE'?attested.cDetailReadyObserveReaderSha256:attested.cDetailReadyDispatchReaderSha256;
  if(attested.workbookSha256!==workbookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256||
    ![attested.cDetailReadyDispatchReaderSha256,attested.cDetailReadyObserveReaderSha256].every(value=>digest.test(value))||
    attested.cDetailReadyDispatchReaderSha256===attested.cDetailReadyObserveReaderSha256)fail('SCOPE_DRIFT');
  const priorDigest=prior?.grant_digest??'',attempt=intent?.attempt_token??'',dispatch=intent?.dispatch_token??'',request=intent?.request_digest??'';
  const approvalSha256=hash(JSON.stringify(['malipang-348-c-detail-ready-approval-v1',mode,sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,fence,fingerprint,
    env.ROUND_ID_SHA256,summary.cJobSha256,receiptDigest,planDigest,stageIndex,itemId,operationToken,leaseToken,leaseUntil,postingMonth,p.detail_pause_digest,p.detail_pause_stamp,
    p.detail_proof_grant_digest,p.detail_proof_digest,p.detail_proof_verified_at,p.detail_preimage_digest,p.ledger_request_digest,p.ledger_journal_rowid,
    p.c_source_revision,p.c_source_digest,p.raw_proof_digest,p.ready_digest,attempt,dispatch,request,intent?.grant_digest,reader,priorDigest]));
  if(phase.startsWith('C_PREPARE_'))return {status:'C_DETAIL_READY_PREPARED',...summary,approvalSha256};
  await requireOwnerApproval('Approved #348 C DETAIL READY '+mode+' SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try{
    if(!await live())fail('NOT_READY');
    // Migration 0112 rechecks the full holder inside the write. Only OBSERVE may use an expired original lease.
    const issued=await d1(`WITH prior_proof AS MATERIALIZED (${priorProof.sql})
      INSERT INTO serial_pilot_release_c_detail_ready_grants
      (grant_digest,round_id,receipt_digest,plan_digest,operation_token,lease_token,stage_index,item_id,pause_digest,proof_digest,
       worker_version,reader_digest,external_fence_digest,mode,observer_attempt_token,approved_at,expires_at)
      SELECT ?,r.round_id,r.receipt_digest,r.plan_digest,r.operation_token,r.lease_token,r.stage_index,r.first_item_id,?, ?,
        ?,?,?,?,NULLIF(?,''),${now},min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'),?,CASE WHEN ?='DISPATCH' THEN r.lease_until ELSE ? END)
      FROM serial_pilot_release_c_detail_plans r WHERE r.round_id=? AND r.receipt_digest=?
        AND r.operation_token=? AND r.lease_token=? AND r.lease_until=? AND r.stage_index=1 AND r.first_item_id=?
        AND r.plan_digest=? AND EXISTS(SELECT 1 FROM prior_proof) AND ${now}<? AND ${month}=?
        AND (?='OBSERVE' OR r.lease_until>${now})
        AND COALESCE((SELECT grant_digest FROM serial_pilot_release_c_detail_ready_grants WHERE operation_token=r.operation_token
          ORDER BY rowid DESC LIMIT 1),'')=?
        AND (?='DISPATCH' OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ready_spends s WHERE s.operation_token=r.operation_token
          AND s.attempt_token=? AND s.dispatch_token=? AND s.request_digest=?))
      RETURNING grant_digest,expires_at`,[...priorProof.args,approvalSha256,p.detail_pause_digest,p.detail_proof_digest,version,reader,fence,
        mode,attempt,cutoff,mode,cutoff,roundId,receiptDigest,
        operationToken,leaseToken,leaseUntil,itemId,planDigest,cutoff,postingMonth,
        mode,priorDigest,mode,attempt,dispatch,request]);
    const grant=issued[0],deadline=Date.parse(grant?.expires_at);
    if(issued.length!==1||grant.grant_digest!==approvalSha256||!iso.test(grant.expires_at)||!Number.isFinite(deadline)||
      grant.expires_at>cutoff||mode==='DISPATCH'&&grant.expires_at>leaseUntil)fail('READBACK_REQUIRED');
    await preflightWrite();
    if(!historicalBackupFresh(backupCreatedAt)||Date.now()>=deadline||!await live())fail('NOT_READY');
    let reply;
    try{
      reply=await admin({action:'RUN_SCOPED_STAGE',stage:'C_DETAIL_READY',mode,jobId:cJobId,selection:selection(approvalSha256)});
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
        const retired=await d1(`UPDATE serial_pilot_release_c_detail_ready_grants SET revoked_at=${now}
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
