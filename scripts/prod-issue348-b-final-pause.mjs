import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import authority from '../dist/sheets/release-b-daily-proof.js';
import plan from '../dist/sheets/release-b-detail-admission.js';
import pause from '../dist/sheets/release-b-final-pause.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const bFinalPausePhases=[
  'B_FINAL_PAUSE_READ','B_PREPARE_FINAL_PAUSE_DISPATCH','B_FINAL_PAUSE_DISPATCH',
  'B_PREPARE_FINAL_PAUSE_OBSERVE','B_FINAL_PAUSE_OBSERVE',
];

const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const iso=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const monthNow="strftime('%Y-%m','now','+7 hours')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_integrity)';
const fail=code=>{throw Error('ISSUE348_B_FINAL_PAUSE_'+code);};

export async function runBFinalPause(ctx,round) {
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fingerprint=env.ORIGIN_FINGERPRINT,fence=env.ORIGIN_FENCE_SHA256,pin=env.ROUND_B_FINAL_ADMISSION_SHA256;
  const mode=phase.endsWith('OBSERVE')?'OBSERVE':'DISPATCH';
  const installed=await d1(`SELECT 1 AS ok WHERE ${integrity}
    AND EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_dispatches b WHERE b.round_id=? AND ${authority.protectedBDailySpend})`,[roundId]);
  if(installed.length!==1||installed[0].ok!==1)fail('READBACK_REQUIRED');
  const rows=await d1(`SELECT p.job_id,p.source_stage,p.predecessor_ready_digest,p.plan_digest,p.admission_token,
      p.owner_grant_digest,p.source_revision,p.operation_token,p.lease_token,p.lease_until,p.posting_month,p.item_count,p.stage_index,
      a.grant_digest AS admission_grant_digest,g.external_fence_digest AS admission_fence,p.posting_month=${monthNow} AS current_month,p.lease_until>${now} AS lease_live
    FROM serial_pilot_release_b_final_pause_lineage p
    JOIN serial_pilot_release_b_final_admissions a ON a.round_id=p.round_id AND a.operation_token=p.operation_token
      AND a.admission_token=p.admission_token AND a.lease_token=p.lease_token AND a.prior_ready_digest=p.predecessor_ready_digest
    JOIN serial_pilot_release_b_final_admission_grants g ON g.grant_digest=a.grant_digest AND g.round_id=p.round_id
    WHERE p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=? LIMIT 2`,[roundId,book,fingerprint]);
  const row=rows[0];
  if(!row)return {status:'B_FINAL_PAUSE_NOT_OBSERVED'};
  const {job_id:jobId,source_stage:sourceStage,predecessor_ready_digest:readyDigest,plan_digest:planDigest,
    admission_token:admissionToken,admission_grant_digest:admissionGrant,owner_grant_digest:ownerGrant,
    source_revision:sourceRevision,operation_token:operationToken,lease_token:leaseToken,lease_until:leaseUntil,
    posting_month:month,item_count:itemCount,stage_index:stageIndex}=row;
  if(rows.length!==1||!identity.isPilotJobId(jobId,false)||
    !Number.isInteger(itemCount)||itemCount<0||itemCount>500||stageIndex!==itemCount+1||
    sourceStage!==(itemCount===0?'EXPENSE_RAW':'DETAIL')||!Number.isSafeInteger(sourceRevision)||
    ![planDigest,readyDigest,admissionGrant,ownerGrant].every(value=>digest.test(value))||
    ![operationToken,leaseToken,admissionToken].every(value=>identity.pilotUuid.test(value))||
    !iso.test(leaseUntil)||!/^\d{4}-\d{2}$/.test(month)||
    ![0,1].includes(row.current_month)||![0,1].includes(row.lease_live))fail('READBACK_REQUIRED');
  const admissionReceipt=hash(JSON.stringify(['malipang-348-b-final-admission-receipt-v1',roundId,jobId,sourceStage,
    readyDigest,admissionGrant,admissionToken,planDigest,itemCount,operationToken,leaseToken]));
  if(fence&&row.admission_fence!==fence)fail('ADMISSION_FENCE_DRIFT');
  if(pin&&pin!==admissionReceipt)fail('ADMISSION_DRIFT');
  const jobSha256=hash(jobId),result={jobSha256,itemCount};
  const selection=(grantDigest,externalFenceDigest)=>({roundId,fingerprint,jobId,readyDigest,planDigest,operationToken,leaseToken,
    grantDigest,externalFenceDigest});
  const read=async()=>{
    const evidence=await d1(`SELECT p.*,g.worker_version AS observation_worker
      FROM serial_pilot_release_b_final_pause_positive p
      JOIN serial_pilot_release_b_final_pause_grants g ON g.grant_digest=p.observation_grant_digest
      WHERE p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=? AND p.job_id=? AND p.operation_token=?
        AND p.lease_token=? AND p.plan_digest=? AND p.admission_token=? AND ${integrity} LIMIT 2`,
      [roundId,book,fingerprint,jobId,operationToken,leaseToken,planDigest,admissionToken]);
    if(!evidence.length)return null;
    const stored=evidence[0];
    const ordered=JSON.parse(stored.plan_json);
    if(evidence.length!==1||!Array.isArray(ordered)||ordered.length!==itemCount||
      await plan.releaseBDetailPlanDigest(book,roundId,stored.plan_ready_digest,stored.source_revision,stored.source_digest,ordered)!==planDigest||
      stored.predecessor_ready_digest!==readyDigest||stored.stage_index!==stageIndex||
      stored.item_count!==itemCount||!identity.pilotUuid.test(stored.observation_worker)||
      ![stored.pause_digest,stored.observation_grant_digest,stored.observer_fence].every(value=>digest.test(value))||
      !await pause.matchesReleaseBFinalPauseEvidence(book,selection(stored.observation_grant_digest,stored.observer_fence),stored))
      fail('READBACK_REQUIRED');
    return stored;
  };
  const recorded=stored=>({status:'B_FINAL_PAUSE_RECORDED',...result,bFinalPauseSha256:stored.pause_digest});
  const accepted=await read();
  if(accepted)return recorded(accepted);
  const attempts=await d1(`SELECT a.attempt_token,s.dispatch_token,a.request_digest
    FROM serial_pilot_release_b_final_pause_attempts a
    LEFT JOIN serial_pilot_release_b_final_pause_spends s ON s.operation_token=a.operation_token
      AND s.attempt_token=a.attempt_token AND s.request_digest=a.request_digest
    WHERE a.round_id=? AND a.operation_token=? AND a.stage_index=? LIMIT 2`,[roundId,operationToken,stageIndex]);
  const attempt=attempts[0], dispatch=attempt?.dispatch_token;
  if(attempts.length>1||(attempt&&(!identity.pilotUuid.test(attempt.attempt_token)||!digest.test(attempt.request_digest)))||
    (dispatch&&!identity.pilotUuid.test(dispatch)))fail('READBACK_REQUIRED');
  const heldStatus=dispatch?'B_FINAL_PAUSE_SPEND_HELD':attempt?'B_FINAL_PAUSE_ATTEMPT_HELD':'B_FINAL_PAUSE_NOT_OBSERVED';
  if(phase==='B_FINAL_PAUSE_READ')return {status:heldStatus,...result};
  if(row.current_month!==1)return {status:'B_FINAL_PAUSE_HISTORICAL_RECONCILE',...result};
  if((mode==='DISPATCH'&&attempt)||(mode==='OBSERVE'&&!dispatch))return {status:heldStatus,...result};
  if(mode==='DISPATCH'&&row.lease_live!==1)return {status:'B_FINAL_PAUSE_LEASE_EXPIRED_RECONCILE',...result};
  const live=async()=>{
    const current=await d1(`SELECT 1 AS ok FROM serial_pilot_release_b_final_pause_retained p
      WHERE p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=? AND p.job_id=? AND p.operation_token=?
        AND p.admission_token=? AND p.lease_token=? AND p.lease_until=? AND p.plan_digest=?
        AND p.posting_month=${monthNow} AND (?='OBSERVE' OR p.lease_until>${now}) AND ${integrity}`,
      [roundId,book,fingerprint,jobId,operationToken,admissionToken,leaseToken,leaseUntil,planDigest,mode]);
    return current.length===1&&current[0].ok===1;
  };
  if(!await live())fail('NOT_READY');
  const [prior]=await d1(`SELECT grant_digest,
    CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED' WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END AS state
    FROM serial_pilot_release_b_final_pause_grants WHERE round_id=? AND operation_token=? ORDER BY rowid DESC LIMIT 1`,
    [roundId,operationToken]);
  if(prior&&(!digest.test(prior.grant_digest)||!['PENDING','REVOKED','EXPIRED'].includes(prior.state)))fail('READBACK_REQUIRED');
  if(prior?.state==='PENDING')return {status:'B_FINAL_PAUSE_APPROVAL_PENDING',...result};
  await verifyProfile(version,{ISSUE348_ROUND_B_FINAL_PAUSE_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const scope=await getScope(),workbookSha256=hash(book);
  const reader=mode==='OBSERVE'?scope.bFinalPauseObserveReaderSha256:scope.bFinalPauseDispatchReaderSha256;
  if(scope.workbookSha256!==workbookSha256||scope.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(reader))fail('SCOPE_DRIFT');
  const priorDigest=prior?.grant_digest??'';
  const approvalSha256=hash(JSON.stringify(['malipang-348-b-final-pause-approval-v1',mode,sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,fence,
    fingerprint,env.ROUND_ID_SHA256,jobSha256,pin,sourceStage,itemCount,stageIndex,planDigest,sourceRevision,ownerGrant,
    operationToken,leaseToken,leaseUntil,attempt?.attempt_token,dispatch,attempt?.request_digest,reader,priorDigest]));
  if(phase.startsWith('B_PREPARE_'))return {status:'B_FINAL_PAUSE_PREPARED',...result,approvalSha256};
  await requireOwnerApproval('Approved #348 B FINAL PAUSE '+mode+' SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try {
    if(!await live())fail('NOT_READY');
    // The immutable 0094 insert trigger validates the retained cursor and the exact original spend.
    const issued=await d1(`INSERT INTO serial_pilot_release_b_final_pause_grants
      (grant_digest,round_id,owner_grant_digest,stage_index,operation_token,lease_token,admission_token,predecessor_ready_digest,
       plan_digest,worker_version,reader_digest,external_fence_digest,mode,observer_attempt_token,approved_at,expires_at)
      SELECT ?,a.round_id,?,a.stage_index,a.operation_token,a.lease_token,a.admission_token,a.prior_ready_digest,a.plan_digest,
        ?,?,?,?,NULLIF(?,''),${now},min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 minutes'),?,
          CASE WHEN ?='DISPATCH' THEN a.lease_until ELSE ? END)
      FROM serial_pilot_release_b_final_admissions a
      WHERE a.round_id=? AND a.operation_token=? AND a.admission_token=? AND a.lease_token=? AND a.lease_until=?
        AND a.plan_digest=? AND a.grant_digest=? AND a.prior_ready_digest=? AND ${now}<? AND ${monthNow}=?
        AND COALESCE((SELECT g.grant_digest FROM serial_pilot_release_b_final_pause_grants g
          WHERE g.operation_token=a.operation_token ORDER BY g.rowid DESC LIMIT 1),'')=?
        AND (?='DISPATCH' OR EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_spends s
          WHERE s.operation_token=a.operation_token AND s.attempt_token=? AND s.dispatch_token=? AND s.request_digest=?))
      RETURNING grant_digest,expires_at`,[approvalSha256,ownerGrant,version,reader,fence,mode,attempt?.attempt_token??'',cutoff,mode,cutoff,
        roundId,operationToken,admissionToken,leaseToken,leaseUntil,planDigest,admissionGrant,readyDigest,cutoff,month,priorDigest,
        mode,attempt?.attempt_token??'',dispatch??'',attempt?.request_digest??'']);
    const grant=issued[0];
    if(issued.length!==1||grant.grant_digest!==approvalSha256||!iso.test(grant.expires_at)||grant.expires_at>cutoff||
      (mode==='DISPATCH'&&grant.expires_at>leaseUntil))fail('READBACK_REQUIRED');
    await preflightWrite();
    if(!await live()||Date.now()>=Date.parse(grant.expires_at))fail('NOT_READY');
    const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'B_FINAL_PAUSE',mode,jobId,selection:selection(approvalSha256,fence)});
    const observed=mode==='OBSERVE'&&reply.body.outcome==='PAUSE_RECORDED'&&reply.body.stage==='FINAL'&&
      reply.body.stageIndex===stageIndex&&reply.body.itemCount===itemCount;
    if(!reply.ok||reply.body.servedVersion!==version||(!observed&&reply.body.outcome!=='RECONCILE'))fail('READBACK_REQUIRED');
    const stored=await read();
    if((observed&&!stored)||(stored&&(!observed||stored.observation_grant_digest!==approvalSha256||
      stored.observation_worker!==version||stored.observer_fence!==fence)))fail('READBACK_REQUIRED');
    if(await live()&&Date.now()<Date.parse(grant.expires_at)){
      await preflightWrite();
      const revoked=await d1(`UPDATE serial_pilot_release_b_final_pause_grants SET revoked_at=${now}
        WHERE grant_digest=? AND round_id=? AND worker_version=? AND mode=? AND operation_token=? AND lease_token=?
          AND revoked_at IS NULL AND expires_at>${now} AND ${monthNow}=? RETURNING grant_digest`,
        [approvalSha256,roundId,version,mode,operationToken,leaseToken,month]);
      if(revoked.length!==1||revoked[0].grant_digest!==approvalSha256)fail('READBACK_REQUIRED');
    }else if(!stored)fail('READBACK_REQUIRED');
    if(stored)return recorded(stored);
    const [current]=await d1(`SELECT a.attempt_token,s.dispatch_token FROM serial_pilot_release_b_final_pause_attempts a
      LEFT JOIN serial_pilot_release_b_final_pause_spends s ON s.operation_token=a.operation_token
        AND s.attempt_token=a.attempt_token AND s.request_digest=a.request_digest
      WHERE a.round_id=? AND a.operation_token=? AND a.stage_index=?`,[roundId,operationToken,stageIndex]);
    return {status:current?.dispatch_token?'B_FINAL_PAUSE_SPEND_HELD':current?'B_FINAL_PAUSE_ATTEMPT_HELD':'B_FINAL_PAUSE_NOT_OBSERVED',...result};
  } catch {
    fail('READBACK_REQUIRED');
  }
}
