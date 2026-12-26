import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import adoption from '../dist/sheets/release-c-after-b-adoption.js';
import authority from '../dist/sheets/release-b-daily-proof.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const cAfterBAdoptionPhases=['C_ADOPTION_READ','C_PREPARE_ADOPTION','C_ADOPT'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoption_integrity)';
const fail=code=>{throw Error('ISSUE348_C_ADOPTION_'+code);};
const notObserved={status:'C_ADOPTION_NOT_OBSERVED'};
const candidate=`WITH paused AS MATERIALIZED (
  SELECT p.round_id,p.job_id AS b_job_id,p.close_token,p.close_digest,p.c_job_id,p.c_claim_token,p.c_epoch_id,
    p.receipt_digest,p.c_pause_digest,p.c_source_revision,p.c_source_digest,p.c_pause_verified_at,p.posting_month
  FROM serial_pilot_release_c_after_b_adoption_scope p
  WHERE p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=? AND p.c_pause_digest=?
    AND p.c_pause_observer_fence=? AND p.c_pause_dispatch_fence=? AND p.c_pause_verified_at<=${now} AND ${integrity}
  LIMIT 2
) SELECT * FROM paused`;

export async function runCAfterBAdoption(ctx,round){
  const {phase,sha,version,databaseId,env,d1,DB,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fingerprint=env.ORIGIN_FINGERPRINT, pauseDigest=env.ROUND_C_INITIAL_PAUSE_SHA256??'';
  const fence=env.ORIGIN_FENCE_SHA256;
  if(!cAfterBAdoptionPhases.includes(phase))fail('PHASE_INVALID');
  const readOnly=phase==='C_ADOPTION_READ';
  if((!readOnly||pauseDigest)&&!digest.test(pauseDigest))fail('PAUSE_PIN_REQUIRED');
  if(!await authority.hasProtectedBDailySpend(DB,roundId))return notObserved;
  const select=(row,grantDigest,externalFenceDigest)=>({
    roundId,fingerprint,bJobId:row.b_job_id,bCloseToken:row.close_token,bCloseDigest:row.close_digest,
    cJobId:row.c_job_id,cClaimToken:row.c_claim_token,cEpochId:row.c_epoch_id,cSourceDigest:row.c_source_digest,
    reservationDigest:row.receipt_digest,pauseDigest:row.pause_digest??row.c_pause_digest,grantDigest,externalFenceDigest,
  });
  const read=async()=>{
    const rows=await d1(`WITH retained AS MATERIALIZED (
      SELECT a.round_id,a.b_job_id,a.close_token,a.close_digest,a.c_job_id,a.c_claim_token,a.c_epoch_id,
        a.receipt_digest,a.pause_digest,a.c_source_digest,a.grant_digest,a.external_fence_digest,a.worker_version
      FROM serial_pilot_release_c_after_b_adoption_lineage a
      WHERE a.round_id=? AND a.spreadsheet_id=? AND a.incident_fingerprint=? AND a.pause_digest IS NOT NULL
        AND ${integrity}
      LIMIT 2
    ) SELECT * FROM retained`,[roundId,book,fingerprint]);
    if(!rows.length){
      const saved=await d1(`SELECT 1 AS saved FROM serial_pilot_release_c_after_b_adoptions
        WHERE round_id=? AND pause_digest IS NOT NULL AND park_bridge_digest IS NULL`,[roundId]);
      if(saved.length)fail('READBACK_REQUIRED');
      return null;
    }
    if(rows.length!==1)fail('READBACK_REQUIRED');
    const row=rows[0];
    if(pauseDigest&&pauseDigest!==row.pause_digest)fail('PAUSE_DRIFT');
    const receipt=await adoption.readReleaseCAfterBAdoption({
      DB,GOOGLE_SPREADSHEET_ID:book,CF_VERSION_METADATA:{id:version},ISSUE348_ROUND_READ_ENABLED:'true',APP_ENV:'production',
    },select(row,row.grant_digest,row.external_fence_digest),version);
    if(receipt.outcome!=='C_ADOPTION_RECORDED'||receipt.successorJobId!==row.c_job_id||!digest.test(receipt.receiptDigest))
      fail('READBACK_REQUIRED');
    return {grant:row.grant_digest,worker:row.worker_version,result:{status:'C_ADOPTION_RECORDED',
      cJobSha256:hash(row.c_job_id),cAdoptionSha256:receipt.receiptDigest}};
  };
  const retained=await read();
  if(retained)return retained.result;
  if(readOnly)return notObserved;
  if(!digest.test(fence??''))fail('SCOPE_DRIFT');
  await verifyProfile(version,{ISSUE348_ROUND_C_AFTER_B_ADOPTION_ENABLED:'true',
    ISSUE348_ROUND_B_RESERVATION_ENABLED:'true',ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const attested=await getScope(),workbookSha256=hash(book),writer=attested.cAfterBAdoptionWriterSha256;
  if(attested.workbookSha256!==workbookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(writer))
    fail('SCOPE_DRIFT');
  const args=[roundId,book,fingerprint,pauseDigest,fence,fence];
  const rows=await d1(candidate,args),row=rows[0];
  if(rows.length!==1||!identity.isPilotJobId(row.c_job_id,false)||!identity.isPilotJobId(row.b_job_id,false)||
     row.c_job_id===row.b_job_id||![row.close_token,row.c_claim_token].every(token=>identity.pilotUuid.test(token))||
     row.c_epoch_id!=='normal_scoped348_c_'+roundId||
     ![row.close_digest,row.receipt_digest,row.c_source_digest].every(value=>digest.test(value))||
     !Number.isSafeInteger(row.c_source_revision)||row.c_source_revision<0)fail('NOT_READY');
  const [previous]=await d1(`SELECT grant_digest,
      CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED' WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END state
    FROM serial_pilot_release_c_after_b_adoption_grants
    WHERE round_id=? AND c_claim_token=? AND pause_digest=? AND park_bridge_digest IS NULL
    ORDER BY rowid DESC LIMIT 1`,[roundId,row.c_claim_token,pauseDigest]);
  if(previous&&(!digest.test(previous.grant_digest)||!['REVOKED','PENDING','EXPIRED'].includes(previous.state)))
    fail('READBACK_REQUIRED');
  if(previous?.state==='PENDING')return {status:'C_ADOPTION_APPROVAL_PENDING'};
  const prior=previous?.grant_digest??'',cJobSha256=hash(row.c_job_id);
  const approvalSha256=hash(JSON.stringify(['malipang-348-c-adoption-approval-v1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,
    writer,fence,fingerprint,env.ROUND_ID_SHA256,cJobSha256,row.b_job_id,row.close_token,row.close_digest,
    row.c_claim_token,row.c_epoch_id,row.receipt_digest,pauseDigest,row.c_pause_verified_at,row.c_source_revision,
    row.c_source_digest,row.posting_month,prior]));
  if(phase==='C_PREPARE_ADOPTION')return {status:'C_ADOPTION_PREPARED',cJobSha256,approvalSha256};
  await requireOwnerApproval('Approved #348 C adoption SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  const current=await d1(candidate,args);
  if(current.length!==1||Object.keys(row).some(key=>row[key]!==current[0][key]))fail('SCOPE_DRIFT');

  // The immutable PAUSE and reservation supply the pins. The grant trigger
  // independently rechecks the same-month live authority inside this write.
  try{
    const inserted=await d1(`INSERT INTO serial_pilot_release_c_after_b_adoption_grants
      (grant_digest,round_id,c_job_id,c_claim_token,c_epoch_id,reservation_digest,pause_digest,c_source_revision,c_source_digest,
       worker_version,writer_digest,external_fence_digest,approved_at,expires_at)
      SELECT ?,p.round_id,p.c_job_id,p.c_claim_token,p.c_epoch_id,p.reservation_digest,p.observation_digest,reserved.c_source_revision,
        reserved.c_source_digest,?,?,?,${now},min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'),?)
      FROM serial_pilot_release_c_pause_results p
      JOIN serial_pilot_release_c_after_b_reservations reserved ON reserved.round_id=p.round_id AND reserved.c_job_id=p.c_job_id
        AND reserved.c_claim_token=p.c_claim_token AND reserved.c_epoch_id=p.c_epoch_id
        AND reserved.receipt_digest=p.reservation_digest
      JOIN serial_pilot_release_c_pause_attempts attempt ON attempt.round_id=p.round_id AND attempt.c_claim_token=p.c_claim_token
        AND attempt.attempt_token=p.attempt_token
      JOIN serial_pilot_release_c_pause_grants observer ON observer.grant_digest=p.observation_grant_digest
        AND observer.external_fence_digest=?
      JOIN serial_pilot_release_c_pause_grants dispatcher ON dispatcher.grant_digest=attempt.grant_digest
        AND dispatcher.external_fence_digest=?
      WHERE p.round_id=? AND p.c_job_id=? AND p.c_claim_token=? AND p.c_epoch_id=? AND p.reservation_digest=?
        AND p.observation_digest=? AND p.verified_at=? AND p.verified_at<=${now}
        AND reserved.b_close_token=? AND reserved.b_close_digest=?
        AND reserved.c_source_revision=CAST(? AS INTEGER) AND reserved.c_source_digest=?
        AND ${now}<? AND EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes scope
          WHERE scope.round_id=p.round_id AND scope.spreadsheet_id=? AND scope.fingerprint=?)
        AND EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_dispatches b WHERE b.round_id=p.round_id AND ${authority.protectedBDailySpend})
        AND COALESCE((SELECT g.grant_digest FROM serial_pilot_release_c_after_b_adoption_grants g
          WHERE g.round_id=p.round_id ORDER BY g.rowid DESC LIMIT 1),'')=?
      RETURNING grant_digest`,[approvalSha256,version,writer,fence,cutoff,fence,fence,roundId,row.c_job_id,row.c_claim_token,
        row.c_epoch_id,row.receipt_digest,pauseDigest,row.c_pause_verified_at,row.close_token,row.close_digest,
        row.c_source_revision,row.c_source_digest,cutoff,book,fingerprint,prior]);
    if(inserted.length!==1||inserted[0].grant_digest!==approvalSha256)fail('READBACK_REQUIRED');
    await preflightWrite();
    const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'C_COMPLETED_B_ADOPT',mode:'RUN',jobId:row.c_job_id,
      selection:select(row,approvalSha256,fence)});
    if(!reply.ok||reply.body.servedVersion!==version||
       !['C_ADOPTED','C_ADOPTION_RECORDED'].includes(reply.body.outcome)||reply.body.successorJobId!==row.c_job_id)
      fail('READBACK_REQUIRED');
    const confirmed=await read();
    if(confirmed?.grant!==approvalSha256||confirmed.worker!==version||confirmed.result.cAdoptionSha256!==reply.body.receiptDigest)
      fail('READBACK_REQUIRED');
    return confirmed.result;
  }catch{
    const confirmed=await read().catch(()=>null);
    if(confirmed?.grant===approvalSha256&&confirmed.worker===version)return confirmed.result;
    fail('READBACK_REQUIRED');
  }
}
