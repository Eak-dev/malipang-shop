import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import authority from '../dist/sheets/release-b-daily-proof.js';
import ready from '../dist/sheets/release-b-detail-ready.js';
import notice from '../dist/sheets/stable-edit-notice.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const bDetailReadyPhases=[
  'B_DETAIL_READY_READ','B_PREPARE_DETAIL_READY_DISPATCH','B_DETAIL_READY_DISPATCH',
  'B_PREPARE_DETAIL_READY_OBSERVE','B_DETAIL_READY_OBSERVE',
];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const stamp=/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const iso=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const monthSql="strftime('%Y-%m','now','+7 hours')";
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const labels=['พร้อมแก้ไข','พร้อมแก้ไข • มีรายการรอตรวจ'];
const fail=code=>{throw Error('ISSUE348_B_DETAIL_READY_'+code);};

export async function runBDetailReady(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fingerprint=env.ORIGIN_FINGERPRINT,fence=env.ORIGIN_FENCE_SHA256,pin=env.ROUND_B_DETAIL_PROOF_SHA256;
  const ordinal=String(env.ROUND_B_DETAIL_STAGE_INDEX||'1'),stage=Number(ordinal);
  if(!/^[1-9]\d{0,2}$/.test(ordinal)||stage>500)fail('STAGE_REQUIRED');
  if((phase!=='B_DETAIL_READY_READ'||pin)&&!digest.test(pin))fail('PROOF_PIN_REQUIRED');
  const mode=phase.endsWith('OBSERVE')?'OBSERVE':'DISPATCH';
  const scope=[roundId,book,fingerprint,stage];
  const within=(at,approved,expires,revoked)=>iso.test(at)&&iso.test(approved)&&iso.test(expires)&&
    approved<=at&&at<expires&&(revoked===null||iso.test(revoked)&&at<=revoked);
  const selectionFor=(row,grantDigest,externalFenceDigest)=>({roundId,fingerprint,jobId:row.job_id,
    operationToken:row.operation_token,leaseToken:row.lease_token,planDigest:row.plan_digest,pauseDigest:row.pause_digest,
    proofDigest:row.detail_proof_digest,grantDigest,externalFenceDigest});

  const read=async()=>{
    const installed=await d1(`SELECT 1 AS ok WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_integrity)
      AND EXISTS(SELECT 1 FROM issue348_b_daily_dispatch_approval_integrity)`);
    if(installed.length!==1||installed[0].ok!==1)fail('READBACK_REQUIRED');
    const rows=await d1(`SELECT p.job_id,p.operation_token,p.lease_token,p.lease_until,p.owner_grant_digest,p.source_revision,p.source_digest,
        p.stage_index,p.item_id,p.plan_digest,p.pause_digest,p.pause_stamp,p.posting_month,p.detail_proof_digest,
        p.detail_proof_grant_digest,p.detail_proof_fence,p.detail_proof_verified_at,p.detail_preimage_digest,
        p.notice_sheet_id,p.origin_notice_identity,p.notice_style_digest,p.next_stage,p.next_stage_index,p.next_item_id,
        p.posting_month=${monthSql} AS current_month,p.lease_until>${now} AS lease_live
      FROM serial_pilot_release_b_detail_ready_verified_lineage p
      WHERE p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=? AND p.stage_index=CAST(? AS INTEGER)
        AND EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_dispatches b WHERE b.round_id=p.round_id AND ${authority.protectedBDailySpend})
      LIMIT 2`,scope);
    const row=rows[0];
    if(!row)return {status:'B_DETAIL_READY_NOT_OBSERVED',bDetailStageIndex:stage};
    const {job_id:jobId,operation_token:operation,lease_token:lease,plan_digest:plan,pause_digest:pause,detail_proof_digest:proof}=row;
    if(rows.length!==1||row.stage_index!==stage||!identity.isPilotJobId(jobId,false)||
      ![operation,lease].every(value=>identity.pilotUuid.test(value))||!iso.test(row.lease_until)||
      ![plan,pause,proof,row.detail_preimage_digest,row.detail_proof_grant_digest,row.detail_proof_fence,
        row.owner_grant_digest,row.source_digest,row.notice_style_digest].every(value=>digest.test(value))||
      ![0,1].includes(row.current_month)||![0,1].includes(row.lease_live)||!Number.isSafeInteger(row.source_revision)||
      !iso.test(row.detail_proof_verified_at)||!stamp.test(row.pause_stamp))fail('READBACK_REQUIRED');
    if(pin&&pin!==proof)fail('PROOF_DRIFT');
    const retained={row,jobSha256:hash(jobId),bDetailStageIndex:stage};
    const attempts=await d1(`SELECT a.attempt_token,a.ready_status,a.ready_stamp,a.request_body,a.request_digest,a.prepared_at,
        g.approved_at AS writer_approved,g.expires_at AS writer_expires,g.revoked_at AS writer_revoked,s.dispatch_token,s.started_at,
        result.observation_digest AS result_digest
      FROM serial_pilot_release_b_detail_ready_attempts a
      LEFT JOIN serial_pilot_release_b_detail_ready_grants g ON g.grant_digest=a.grant_digest AND g.mode='DISPATCH'
        AND g.operation_token=a.operation_token AND g.round_id=a.round_id AND g.stage_index=a.stage_index
        AND g.lease_token=? AND g.plan_digest=? AND g.pause_digest=? AND g.proof_digest=? AND g.owner_grant_digest=? AND g.expires_at<=?
      LEFT JOIN serial_pilot_release_b_detail_ready_spends s ON s.operation_token=a.operation_token
        AND s.attempt_token=a.attempt_token AND s.request_digest=a.request_digest
      LEFT JOIN serial_pilot_release_b_detail_ready_results result ON result.operation_token=a.operation_token
      WHERE a.operation_token=? AND a.round_id=? AND a.stage_index=CAST(? AS INTEGER) LIMIT 2`,
    [lease,plan,pause,proof,row.owner_grant_digest,row.lease_until,operation,roundId,stage]);
    if(attempts.length>1)fail('READBACK_REQUIRED');
    const evidence=attempts[0];
    if(evidence){
      const {attempt_token:attempt,dispatch_token:dispatch,ready_status:status,ready_stamp:time,request_body:body,request_digest:request}=evidence;
      const requests=notice.stableNoticeCompareAndSwapRequests(row.notice_sheet_id,['พักแก้ไฟล์',row.pause_stamp],[status,time]);
      if(!identity.pilotUuid.test(attempt)||!labels.includes(status)||!stamp.test(time)||time<=row.pause_stamp||
        !within(evidence.prepared_at,evidence.writer_approved,evidence.writer_expires,evidence.writer_revoked)||
        row.detail_proof_verified_at>evidence.writer_approved||
        (dispatch!==null&&(!identity.pilotUuid.test(dispatch)||!within(evidence.started_at,evidence.writer_approved,evidence.writer_expires,evidence.writer_revoked)||
          evidence.started_at<evidence.prepared_at))||body!==JSON.stringify({requests})||
        request!==hash(JSON.stringify(['MP348_RELEASE_B_DETAIL_READY_POST_V1',book,roundId,operation,lease,plan,pause,proof,
          stage,row.item_id,':batchUpdate',body])))fail('READBACK_REQUIRED');
      retained.evidence=evidence;
      if(evidence.result_digest!==null){
        const cursors=await d1(`SELECT p.*,observer.worker_version AS observation_worker
          FROM serial_pilot_release_b_detail_ready_cursors p
          JOIN serial_pilot_release_b_detail_ready_grants observer ON observer.grant_digest=p.observation_grant_digest
          WHERE p.operation_token=? AND p.round_id=? AND p.stage_index=CAST(? AS INTEGER) AND p.detail_proof_digest=? LIMIT 2`,
        [operation,roundId,stage,proof]);
        const cursor=cursors[0];
        if(cursors.length!==1||cursor.observation_digest!==evidence.result_digest||
          cursor.attempt_token!==attempt||cursor.dispatch_token!==dispatch||cursor.ready_request_digest!==request||
          ![cursor.observation_grant_digest,cursor.observer_fence,cursor.observation_digest].every(value=>digest.test(value))||
          !identity.pilotUuid.test(cursor.observation_worker)||
          await ready.releaseBDetailReadyCursorDigest(book,selectionFor(row),row,cursor)!==cursor.observation_digest)fail('READBACK_REQUIRED');
        return {status:'B_DETAIL_READY_RECORDED',...retained,cursor,bDetailReadySha256:cursor.observation_digest,
          nextStage:row.next_stage,nextStageIndex:row.next_stage_index};
      }
    }
    if(row.current_month===0)return {status:'B_DETAIL_READY_HISTORICAL_RECONCILE',...retained};
    if(evidence?.dispatch_token)return {status:'B_DETAIL_READY_NEEDS_OBSERVATION',...retained};
    if(evidence)return {status:'B_DETAIL_READY_PREPARATION_RECORDED',...retained};
    if(row.lease_live===0)return {status:'B_DETAIL_READY_LEASE_EXPIRED_RECONCILE',...retained};
    return {status:'B_DETAIL_READY_NOT_OBSERVED',...retained};
  };

  const {row,evidence,cursor,status,...result}=await read();
  if(phase==='B_DETAIL_READY_READ'||!row||
    status!==(mode==='DISPATCH'?'B_DETAIL_READY_NOT_OBSERVED':'B_DETAIL_READY_NEEDS_OBSERVATION'))return {status,...result};
  const {operation_token:operation,lease_token:lease,lease_until:leaseUntil,owner_grant_digest:owner,posting_month:month,
    plan_digest:plan,pause_digest:pause,detail_proof_grant_digest:proofGrant,detail_proof_verified_at:proofTime,job_id:jobId}=row;
  if(row.detail_proof_fence!==fence)fail('FENCE_DRIFT');
  const inMonth=()=>new Date(Date.now()+7*60*60*1000).toISOString().slice(0,7)===month;
  const live=async()=>{
    const rows=await d1(`SELECT p.next_ready_status FROM serial_pilot_release_b_detail_ready_scope p
      WHERE p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=? AND p.job_id=? AND p.stage_index=CAST(? AS INTEGER)
        AND p.operation_token=? AND p.lease_token=? AND p.lease_until=? AND p.owner_grant_digest=? AND p.plan_digest=?
        AND p.pause_digest=? AND p.detail_proof_digest=? AND p.detail_proof_grant_digest=? AND p.detail_proof_verified_at=?
        AND p.detail_proof_fence=? AND p.source_revision=CAST(? AS INTEGER) AND p.source_digest=? AND p.posting_month=${monthSql}
        AND (?='OBSERVE' OR p.lease_until>${now}) LIMIT 2`,
    [roundId,book,fingerprint,jobId,stage,operation,lease,leaseUntil,owner,plan,pause,pin,proofGrant,proofTime,fence,row.source_revision,row.source_digest,mode]);
    return rows.length===1&&labels.includes(rows[0].next_ready_status)&&inMonth()&&
      (mode==='OBSERVE'||Date.now()<Date.parse(leaseUntil))?rows[0].next_ready_status:null;
  };
  const label=await live();
  if(!label||(evidence&&evidence.ready_status!==label))fail('NOT_READY');
  const [prior]=await d1(`SELECT grant_digest,CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED'
      WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END AS state
    FROM serial_pilot_release_b_detail_ready_grants WHERE operation_token=? ORDER BY rowid DESC LIMIT 1`,[operation]);
  if(prior&&(!digest.test(prior.grant_digest)||!['PENDING','REVOKED','EXPIRED'].includes(prior.state)))fail('READBACK_REQUIRED');
  if(prior?.state==='PENDING')return {status:'B_DETAIL_READY_APPROVAL_PENDING',...result};
  await verifyProfile(version,{ISSUE348_ROUND_B_DETAIL_READY_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const attested=await getScope(),bookHash=hash(book),reader=attested.bDetailReadyReaderSha256;
  if(attested.workbookSha256!==bookHash||attested.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(reader))fail('SCOPE_DRIFT');
  const priorDigest=prior?.grant_digest??'';
  const attempt=evidence?.attempt_token??null,dispatch=evidence?.dispatch_token??null,request=evidence?.request_digest??null;
  const approvalSha256=hash(JSON.stringify(['malipang-348-b-detail-ready-approval-v1',mode,sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,bookHash,env.ORIGIN_WRITER_SHA256,fence,fingerprint,
    env.ROUND_ID_SHA256,result.jobSha256,stage,row.item_id,plan,pause,pin,proofGrant,proofTime,row.source_revision,row.source_digest,
    owner,operation,lease,leaseUntil,label,attempt,dispatch,request,reader,priorDigest]));
  if(phase.startsWith('B_PREPARE_'))return {status:'B_DETAIL_READY_PREPARED',...result,approvalSha256};
  await requireOwnerApproval('Approved #348 B DETAIL READY '+mode+' SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try{
    if(await live()!==label)fail('NOT_READY');
    const issued=await d1(`INSERT INTO serial_pilot_release_b_detail_ready_grants
      (grant_digest,operation_token,round_id,owner_grant_digest,stage_index,lease_token,plan_digest,pause_digest,proof_digest,
       worker_version,reader_digest,external_fence_digest,mode,observer_attempt_token,approved_at,expires_at)
      SELECT ?,p.operation_token,p.round_id,?,p.stage_index,?,?,proofGrant.pause_digest,p.proof_digest,?,?,?,?,NULLIF(?,''),${now},
        min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 minutes'),?,CASE WHEN ?='DISPATCH' THEN ? ELSE ? END)
      FROM serial_pilot_release_b_detail_proofs p
      JOIN serial_pilot_release_b_detail_proof_grants proofGrant ON proofGrant.grant_digest=p.grant_digest
        AND proofGrant.operation_token=p.operation_token AND proofGrant.round_id=p.round_id AND proofGrant.stage_index=p.stage_index
      WHERE p.operation_token=? AND p.round_id=? AND p.stage_index=CAST(? AS INTEGER)
        AND proofGrant.pause_digest=? AND p.proof_digest=? AND p.grant_digest=? AND p.verified_at=?
        AND ${now}<? AND ${monthSql}=? AND (?='OBSERVE' OR ?>${now})
        AND COALESCE((SELECT grant_digest FROM serial_pilot_release_b_detail_ready_grants WHERE operation_token=p.operation_token
          ORDER BY rowid DESC LIMIT 1),'')=?
        AND (?='DISPATCH' OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_spends s
          WHERE s.operation_token=p.operation_token AND s.attempt_token=? AND s.dispatch_token=? AND s.request_digest=?))
      RETURNING grant_digest,expires_at`,[approvalSha256,owner,lease,plan,version,reader,fence,mode,attempt??'',cutoff,mode,leaseUntil,cutoff,
      operation,roundId,stage,pause,pin,proofGrant,proofTime,cutoff,month,mode,leaseUntil,priorDigest,mode,attempt??'',dispatch??'',request??'']);
    if(issued.length!==1||issued[0].grant_digest!==approvalSha256||!iso.test(issued[0].expires_at)||
      issued[0].expires_at>cutoff||(mode==='DISPATCH'&&issued[0].expires_at>leaseUntil))fail('READBACK_REQUIRED');
    const expiry=Date.parse(issued[0].expires_at);
    await preflightWrite();
    if(await live()!==label||Date.now()>=expiry)fail('NOT_READY');
    let reply;
    try{reply=await admin({action:'RUN_SCOPED_STAGE',stage:'B_DETAIL_READY',mode,jobId,selection:selectionFor(row,approvalSha256,fence)});}
    catch{/* The durable receipt can resolve a missing Worker reply. */}
    const {row:current,cursor:observed,evidence:original,...outcome}=await read();
    if(!current||current.job_id!==jobId||current.operation_token!==operation||current.lease_token!==lease||
      current.detail_proof_digest!==pin)fail('READBACK_REQUIRED');
    if(outcome.status==='B_DETAIL_READY_RECORDED'){
      if(mode!=='OBSERVE'||observed.observation_grant_digest!==approvalSha256||observed.observer_fence!==fence||
        observed.observation_worker!==version||
        original.attempt_token!==attempt||original.dispatch_token!==dispatch||original.request_digest!==request)fail('READBACK_REQUIRED');
      if(reply&&(reply.body.servedVersion!==version||(reply.body.outcome==='READY_RECORDED'&&
        (reply.body.stageIndex!==stage||reply.body.nextStage!==outcome.nextStage||reply.body.nextStageIndex!==outcome.nextStageIndex))))
        fail('READBACK_REQUIRED');
      return outcome;
    }
    if(!reply?.ok||reply.body.servedVersion!==version||reply.body.outcome!=='RECONCILE')fail('READBACK_REQUIRED');
    if(mode==='DISPATCH'&&inMonth()&&Date.now()<expiry){
      await preflightWrite();
      await d1(`UPDATE serial_pilot_release_b_detail_ready_grants SET revoked_at=${now}
        WHERE grant_digest=? AND operation_token=? AND worker_version=? AND mode='DISPATCH' AND proof_digest=?
          AND revoked_at IS NULL AND expires_at>${now} AND ${monthSql}=?`,[approvalSha256,operation,version,pin,month]);
    }
    return outcome;
  }catch{
    fail('READBACK_REQUIRED');
  }
}
