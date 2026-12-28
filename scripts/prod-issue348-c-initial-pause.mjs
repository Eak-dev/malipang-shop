import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import authority from '../dist/sheets/release-b-daily-proof.js';
import pause from '../dist/sheets/release-c-pause.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const cInitialPausePhases=[
  'C_INITIAL_PAUSE_READ','C_PREPARE_INITIAL_PAUSE_DISPATCH','C_INITIAL_PAUSE_DISPATCH',
  'C_PREPARE_INITIAL_PAUSE_OBSERVE','C_INITIAL_PAUSE_OBSERVE',
];

const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const iso=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const monthNow="strftime('%Y-%m','now','+7 hours')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_integrity)';
const fail=code=>{throw Error('ISSUE348_C_INITIAL_PAUSE_'+code);};

export async function runCInitialPause(ctx,round) {
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fingerprint=env.ORIGIN_FINGERPRINT,fence=env.ORIGIN_FENCE_SHA256,pin=env.ROUND_C_RESERVATION_SHA256;
  const mode=phase.endsWith('OBSERVE')?'OBSERVE':'DISPATCH';
  const installed=await d1(`SELECT 1 AS ok WHERE ${integrity}
    AND EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_dispatches b WHERE b.round_id=? AND ${authority.protectedBDailySpend})`,[roundId]);
  if(installed.length!==1||installed[0].ok!==1)fail('READBACK_REQUIRED');
  const rows=await d1(`SELECT p.job_id,p.close_token,p.close_digest,p.c_job_id,p.c_claim_token,p.c_epoch_id,p.c_source_revision,
      p.c_source_digest,p.receipt_digest,p.successor_grant_digest,p.successor_fence,p.close_observer_fence,p.reserved_at,
      p.posting_month,p.posting_month=${monthNow} AS current_month
    FROM serial_pilot_release_c_after_b_lineage p
    WHERE p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=? LIMIT 2`,[roundId,book,fingerprint]);
  const row=rows[0];
  if(!row)return {status:'C_INITIAL_PAUSE_NOT_OBSERVED'};
  const {job_id:bJobId,close_token:bCloseToken,close_digest:bCloseDigest,c_job_id:cJobId,c_claim_token:cClaimToken,
    c_epoch_id:cEpochId,c_source_revision:cSourceRevision,c_source_digest:cSourceDigest,receipt_digest:reservationDigest,
    successor_grant_digest:reservationGrant,successor_fence:reservationFence,posting_month:month,reserved_at:reservedAt}=row;
  if(rows.length!==1||bJobId===cJobId||![bJobId,cJobId].every(id=>identity.isPilotJobId(id,false))||
    ![bCloseToken,cClaimToken].every(id=>identity.pilotUuid.test(id))||cEpochId!=='normal_scoped348_c_'+roundId||
    ![bCloseDigest,cSourceDigest,reservationDigest,reservationGrant,reservationFence].every(value=>digest.test(value))||
    !Number.isSafeInteger(cSourceRevision)||!iso.test(reservedAt)||!/^\d{4}-\d{2}$/.test(month)||
    ![0,1].includes(row.current_month))fail('READBACK_REQUIRED');
  if(pin&&pin!==reservationDigest)fail('RESERVATION_DRIFT');
  if(row.close_observer_fence!==reservationFence||(fence&&reservationFence!==fence))fail('FENCE_DRIFT');
  const summary={bJobSha256:hash(bJobId),cJobSha256:hash(cJobId)};
  const choice=(grantDigest,externalFenceDigest)=>({roundId,fingerprint,bJobId,bCloseToken,bCloseDigest,cJobId,cClaimToken,cEpochId,
    cSourceDigest,reservationDigest,grantDigest,externalFenceDigest});
  const read=async()=>{
    const rows=await d1(`SELECT p.*,g.worker_version AS observation_worker
      FROM serial_pilot_release_c_pause_positive p
      JOIN serial_pilot_release_c_pause_grants g ON g.grant_digest=p.c_pause_observer_grant_digest
      WHERE p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=? AND p.c_job_id=? AND p.c_claim_token=?
        AND p.receipt_digest=? AND p.close_digest=? AND ${integrity} LIMIT 2`,
      [roundId,book,fingerprint,cJobId,cClaimToken,reservationDigest,bCloseDigest]);
    if(!rows.length)return null;
    const found=rows[0];
    if(rows.length!==1||!digest.test(found.c_pause_digest)||!identity.pilotUuid.test(found.observation_worker)||
      found.c_pause_observer_fence!==reservationFence||found.c_pause_dispatch_fence!==reservationFence||
      !await pause.verifyReleaseCPauseEvidence(book,choice(found.c_pause_observer_grant_digest,found.c_pause_observer_fence),found))
      fail('READBACK_REQUIRED');
    return found;
  };
  const recorded=p=>({status:'C_INITIAL_PAUSE_RECORDED',...summary,cInitialPauseSha256:p.c_pause_digest});
  const found=await read();
  if(found)return recorded(found);
  const readAttempt=async()=>{
    const attempts=await d1(`SELECT a.attempt_token,a.request_digest,s.dispatch_token
      FROM serial_pilot_release_c_pause_attempts a
      LEFT JOIN serial_pilot_release_c_pause_spends s ON s.c_claim_token=a.c_claim_token
        AND s.attempt_token=a.attempt_token AND s.request_digest=a.request_digest
      WHERE a.round_id=? AND a.c_claim_token=? LIMIT 2`,[roundId,cClaimToken]);
    const a=attempts[0];
    if(attempts.length>1||(a&&(!identity.pilotUuid.test(a.attempt_token)||!digest.test(a.request_digest)||
      (a.dispatch_token!==null&&!identity.pilotUuid.test(a.dispatch_token)))))fail('READBACK_REQUIRED');
    return a;
  };
  const statusOf=a=>a?.dispatch_token?'C_INITIAL_PAUSE_SPEND_HELD':a?'C_INITIAL_PAUSE_ATTEMPT_HELD':'C_INITIAL_PAUSE_NOT_OBSERVED';
  const attempt=await readAttempt(),dispatch=attempt?.dispatch_token;
  if(phase==='C_INITIAL_PAUSE_READ')return {status:statusOf(attempt),...summary};
  if(row.current_month!==1)return {status:'C_INITIAL_PAUSE_HISTORICAL_RECONCILE',...summary};
  if((mode==='DISPATCH'&&attempt)||(mode==='OBSERVE'&&!dispatch))return {status:statusOf(attempt),...summary};
  if(pin!==reservationDigest)fail('RESERVATION_PIN_REQUIRED');
  const live=async()=>{
    const current=await d1(`SELECT 1 AS ok FROM serial_pilot_release_c_pause_scope p
      WHERE p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=? AND p.c_job_id=? AND p.c_claim_token=?
        AND p.receipt_digest=? AND p.close_digest=? AND p.c_source_revision=? AND p.c_source_digest=?
        AND p.posting_month=${monthNow} AND ${integrity}`,
      [roundId,book,fingerprint,cJobId,cClaimToken,reservationDigest,bCloseDigest,cSourceRevision,cSourceDigest]);
    return current.length===1&&current[0].ok===1;
  };
  if(!await live())fail('NOT_READY');
  const [prior]=await d1(`SELECT grant_digest,
    CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED' WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END AS state
    FROM serial_pilot_release_c_pause_grants WHERE round_id=? AND c_claim_token=? ORDER BY rowid DESC LIMIT 1`,[roundId,cClaimToken]);
  if(prior&&(!digest.test(prior.grant_digest)||!['PENDING','REVOKED','EXPIRED'].includes(prior.state)))fail('READBACK_REQUIRED');
  if(prior?.state==='PENDING')return {status:'C_INITIAL_PAUSE_APPROVAL_PENDING',...summary};
  await verifyProfile(version,{ISSUE348_ROUND_C_PAUSE_ENABLED:'true',ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const scope=await getScope(),workbookSha256=hash(book);
  const reader=mode==='OBSERVE'?scope.cInitialPauseObserveReaderSha256:scope.cInitialPauseDispatchReaderSha256;
  if(fence!==reservationFence||scope.workbookSha256!==workbookSha256||scope.writerSha256!==env.ORIGIN_WRITER_SHA256||
    !digest.test(reader))fail('SCOPE_DRIFT');
  const priorDigest=prior?.grant_digest??'';
  const approvalSha256=hash(JSON.stringify(['malipang-348-c-initial-pause-approval-v1',mode,sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,fence,fingerprint,
    env.ROUND_ID_SHA256,summary.bJobSha256,summary.cJobSha256,bCloseToken,bCloseDigest,cClaimToken,cEpochId,cSourceRevision,
    cSourceDigest,reservationDigest,reservationGrant,reservedAt,attempt?.attempt_token,dispatch,attempt?.request_digest,reader,priorDigest]));
  if(phase.startsWith('C_PREPARE_'))return {status:'C_INITIAL_PAUSE_PREPARED',...summary,approvalSha256};
  await requireOwnerApproval('Approved #348 C INITIAL PAUSE '+mode+' SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try {
    if(!await live())fail('NOT_READY');
    const issued=await d1(`INSERT INTO serial_pilot_release_c_pause_grants
      (grant_digest,round_id,c_job_id,c_claim_token,c_epoch_id,reservation_digest,b_close_digest,c_source_revision,c_source_digest,
       worker_version,reader_digest,external_fence_digest,mode,observer_attempt_token,approved_at,expires_at)
      SELECT ?,r.round_id,r.c_job_id,r.c_claim_token,r.c_epoch_id,r.receipt_digest,r.b_close_digest,r.c_source_revision,r.c_source_digest,
        ?,?,?,?,NULLIF(?,''),${now},min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'),?)
      FROM serial_pilot_release_c_after_b_reservations r
      WHERE r.round_id=? AND r.c_job_id=? AND r.c_claim_token=? AND r.c_epoch_id=? AND r.receipt_digest=? AND r.b_close_digest=?
        AND r.c_source_revision=? AND r.c_source_digest=? AND r.grant_digest=? AND r.reserved_at=? AND ${now}<? AND ${monthNow}=?
        AND COALESCE((SELECT grant_digest FROM serial_pilot_release_c_pause_grants WHERE c_claim_token=r.c_claim_token
          ORDER BY rowid DESC LIMIT 1),'')=?
        AND (?='DISPATCH' OR EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_spends s WHERE s.c_claim_token=r.c_claim_token
          AND s.attempt_token=? AND s.dispatch_token=? AND s.request_digest=?))
      RETURNING grant_digest,expires_at`,[approvalSha256,version,reader,fence,mode,attempt?.attempt_token??'',cutoff,
        roundId,cJobId,cClaimToken,cEpochId,reservationDigest,bCloseDigest,cSourceRevision,cSourceDigest,reservationGrant,reservedAt,
        cutoff,month,priorDigest,mode,attempt?.attempt_token??'',dispatch??'',attempt?.request_digest??'']);
    const grant=issued[0];
    if(issued.length!==1||grant.grant_digest!==approvalSha256||!iso.test(grant.expires_at)||grant.expires_at>cutoff)fail('READBACK_REQUIRED');
    await preflightWrite();
    if(!await live()||Date.now()>=Date.parse(grant.expires_at))fail('NOT_READY');
    let reply;
    try{
      reply=await admin({action:'RUN_SCOPED_STAGE',stage:'C_INITIAL_PAUSE',mode,jobId:cJobId,selection:choice(approvalSha256,fence)});
    }catch{ /* Recover a committed OBSERVE receipt before considering another operation. */ }
    const accepted=await read();
    if(accepted){
      if(mode!=='OBSERVE'||accepted.c_pause_observer_grant_digest!==approvalSha256||accepted.observation_worker!==version)
        fail('READBACK_REQUIRED');
      return recorded(accepted);
    }
    if(!reply?.ok||reply.body.servedVersion!==version||reply.body.outcome!=='RECONCILE')fail('READBACK_REQUIRED');
    if(mode==='DISPATCH'&&await live()&&Date.now()<Date.parse(grant.expires_at)){
      await preflightWrite();
      const retired=await d1(`UPDATE serial_pilot_release_c_pause_grants SET revoked_at=${now}
        WHERE grant_digest=? AND round_id=? AND c_claim_token=? AND worker_version=? AND mode='DISPATCH'
          AND revoked_at IS NULL AND expires_at>${now} AND ${monthNow}=? RETURNING grant_digest`,
        [approvalSha256,roundId,cClaimToken,version,month]);
      if(retired.length!==1||retired[0].grant_digest!==approvalSha256)fail('READBACK_REQUIRED');
    }
    return {status:statusOf(await readAttempt()),...summary};
  }catch{
    fail('READBACK_REQUIRED');
  }
}
