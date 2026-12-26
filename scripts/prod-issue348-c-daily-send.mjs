import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import authority from '../dist/sheets/release-b-daily-proof.js';
import provider from '../dist/sheets/release-c-daily-provider.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const cDailySendPhases=['C_DAILY_SEND_READ','C_PREPARE_DAILY_SEND','C_DAILY_SEND'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const fail=code=>{throw Error('ISSUE348_C_DAILY_SEND_'+code);};
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const month="strftime('%Y-%m','now','+7 hours')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_integrity)';
const protectedOrigin=`(adoption.park_bridge_digest IS NOT NULL OR EXISTS(
  SELECT 1 FROM serial_pilot_release_b_daily_dispatches b
  WHERE b.round_id=adoption.round_id AND ${authority.protectedBDailySpend}))`;
const matchAdoption=`adoption.round_id=a.round_id AND adoption.adoption_digest=a.adoption_digest
  AND adoption.c_job_id=a.c_job_id AND adoption.lease_token=a.lease_token
  AND adoption.c_claim_token=a.c_claim_token`;

export async function runCDailySend(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const adoptionDigest=env.ROUND_C_ADOPTION_SHA256,fence=env.ORIGIN_FENCE_SHA256,fingerprint=env.ORIGIN_FINGERPRINT;
  if((phase!=='C_DAILY_SEND_READ'||adoptionDigest)&&!digest.test(adoptionDigest))fail('ADOPTION_REQUIRED');
  const selectOrigin=async()=>{
    const rows=await d1(`SELECT a.c_job_id,a.adoption_digest,a.lease_token,a.lease_until,a.adopted_at,a.c_claim_token,
        a.c_source_revision,a.c_source_digest,a.close_token,adoption.park_bridge_digest,a.posting_month,
        a.posting_month=${month} AS current_month,a.lease_until>${now} AS lease_active
      FROM serial_pilot_release_c_after_b_adoption_lineage a
      JOIN serial_pilot_release_c_after_b_adoptions adoption ON ${matchAdoption}
      WHERE a.round_id=? AND a.spreadsheet_id=? AND a.incident_fingerprint=? AND a.external_fence_digest=?
        AND ${integrity} LIMIT 2`,[roundId,book,fingerprint,fence]);
    if(!rows.length)return null;
    const p=rows[0];
    const parked=p.close_token===null;
    if(rows.length!==1||!identity.isPilotJobId(p.c_job_id,false)||!digest.test(p.adoption_digest)||
      ![p.lease_token,p.c_claim_token].every(token=>identity.pilotUuid.test(token))||
      !Number.isSafeInteger(p.c_source_revision)||!digest.test(p.c_source_digest)||
      ![p.lease_until,p.adopted_at].every(value=>typeof value==='string'&&Number.isFinite(Date.parse(value)))||
      !/^\d{4}-\d{2}$/.test(p.posting_month)||![0,1].includes(p.current_month)||![0,1].includes(p.lease_active)||
      (parked?!digest.test(p.park_bridge_digest):(!identity.pilotUuid.test(p.close_token)||p.park_bridge_digest!==null)))
      fail('READBACK_REQUIRED');
    if(adoptionDigest&&p.adoption_digest!==adoptionDigest)fail('ADOPTION_DRIFT');
    if(!parked){
      const protection=await d1(`SELECT 1 AS ok FROM serial_pilot_release_b_daily_dispatches b
        WHERE b.round_id=? AND ${authority.protectedBDailySpend}`,[roundId]);
      if(protection.length!==1||protection[0].ok!==1)fail('LINEAGE_REQUIRED');
    }
    return p;
  };
  const read=async()=>{
    const p=await selectOrigin();
    if(!p)return {result:{status:'C_DAILY_SEND_NOT_OBSERVED'}};
    const evidence={cJobSha256:hash(p.c_job_id)};
    const rows=await d1(`SELECT d.prepare_token,d.request_digest,d.grant_digest,s.dispatch_token
      FROM serial_pilot_release_c_daily_preparations d
      LEFT JOIN serial_pilot_release_c_daily_dispatches s ON s.round_id=d.round_id
      WHERE d.round_id=? LIMIT 2`,[roundId]);
    if(rows.length){
      const row=rows[0];
      if(rows.length!==1||!identity.pilotUuid.test(row.prepare_token)||!digest.test(row.request_digest)||!digest.test(row.grant_digest)||
        (row.dispatch_token!==null&&!identity.pilotUuid.test(row.dispatch_token)))fail('READBACK_REQUIRED');
      const receipts=await d1(`SELECT a.request_body,a.pause_digest,a.pacing_admitted_ms,a.pacing_total_admissions,
          a.daily_fence,a.daily_grant_digest ${row.dispatch_token?',a.dispatch_token':''}
        FROM serial_pilot_release_c_daily_${row.dispatch_token?'spent':'retained'} a
        WHERE a.round_id=? AND a.c_job_id=? AND a.adoption_digest=? AND a.lease_token=? AND a.c_claim_token=?
          AND a.daily_fence=? AND a.prepare_token=? AND a.request_digest=? AND a.daily_grant_digest=? LIMIT 2`,
        [roundId,p.c_job_id,p.adoption_digest,p.lease_token,p.c_claim_token,fence,row.prepare_token,row.request_digest,row.grant_digest]);
      const receipt=receipts[0];
      if(receipts.length!==1||receipt.daily_fence!==fence||receipt.daily_grant_digest!==row.grant_digest||
        (row.dispatch_token&&receipt.dispatch_token!==row.dispatch_token)||!digest.test(receipt.pause_digest)||
        !Number.isSafeInteger(receipt.pacing_admitted_ms)||!Number.isSafeInteger(receipt.pacing_total_admissions)||
        typeof receipt.request_body!=='string'||receipt.request_body.length>25000||
        await provider.releaseCDailyRequestDigest(book,{
          roundId,cJobId:p.c_job_id,adoptionDigest:p.adoption_digest,leaseToken:p.lease_token,
          grantDigest:row.grant_digest,externalFenceDigest:fence,
        },{...p,...receipt},receipt.request_body)!==row.request_digest)fail('READBACK_REQUIRED');
      evidence.cDailyRequestSha256=row.request_digest;
      return {result:{status:p.current_month===0?'C_DAILY_SEND_HISTORICAL_RECONCILE'
        :row.dispatch_token?'C_DAILY_SEND_NEEDS_PROOF':'C_DAILY_SEND_PREPARATION_RECORDED',...evidence},
        p,grantDigest:row.grant_digest};
    }
    return {result:{status:p.current_month===0?'C_DAILY_SEND_HISTORICAL_RECONCILE'
      :p.lease_active===0?'C_DAILY_SEND_LEASE_EXPIRED_RECONCILE':'C_DAILY_SEND_NOT_OBSERVED',...evidence},p};
  };
  const {result,p}=await read();
  if(phase==='C_DAILY_SEND_READ'||result.status!=='C_DAILY_SEND_NOT_OBSERVED')return result;
  if(!p)fail('NOT_READY');
  const candidate=await d1(`SELECT 1 AS ok FROM serial_pilot_release_c_daily_scope a
    WHERE a.round_id=? AND a.adoption_digest=? AND a.lease_token=? AND a.c_claim_token=?
      AND a.c_source_revision=CAST(? AS INTEGER) AND a.c_source_digest=? AND a.external_fence_digest=?
      AND a.spreadsheet_id=? AND a.posting_month=${month} AND a.lease_until>${now} AND ${integrity}
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_preparations d WHERE d.round_id=a.round_id) LIMIT 2`,
    [roundId,p.adoption_digest,p.lease_token,p.c_claim_token,p.c_source_revision,p.c_source_digest,fence,book]);
  if(candidate.length!==1||candidate[0].ok!==1)fail('NOT_READY');
  const [previous]=await d1(`SELECT grant_digest,
    CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED' WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END state
    FROM serial_pilot_release_c_daily_grants WHERE round_id=? ORDER BY rowid DESC LIMIT 1`,[roundId]);
  if(previous&&(!digest.test(previous.grant_digest)||!['PENDING','REVOKED','EXPIRED'].includes(previous.state)))fail('READBACK_REQUIRED');
  const cJobSha256=result.cJobSha256;
  if(previous?.state==='PENDING')return {status:'C_DAILY_SEND_APPROVAL_PENDING',cJobSha256};
  await verifyProfile(version,{ISSUE348_ROUND_C_DAILY_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const scope=await getScope(),workbookSha256=hash(book),writer=scope.cDailyWriterSha256,prior=previous?.grant_digest??'';
  if(scope.workbookSha256!==workbookSha256||scope.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(writer))fail('SCOPE_DRIFT');
  const approvalSha256=hash(JSON.stringify(['malipang-348-c-daily-send-approval-v1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,
    fence,fingerprint,env.ROUND_ID_SHA256,cJobSha256,writer,adoptionDigest,p.park_bridge_digest,p.close_token,p.adopted_at,
    p.c_source_revision,p.c_source_digest,p.c_claim_token,p.lease_token,p.lease_until,prior]));
  if(phase==='C_PREPARE_DAILY_SEND')return {status:'C_DAILY_SEND_PREPARED',cJobSha256,approvalSha256};
  await requireOwnerApproval('Approved #348 C DAILY send SHA-256: '+approvalSha256);
  const budgetUntil=()=>{
    if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
    return new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  };
  await preflightWrite();
  const cutoff=budgetUntil();
  let settled=false;
  try{
    // The grant trigger checks live 0100 scope. Pin the 0099 row and production ancestry in this statement.
    const inserted=await d1(`INSERT INTO serial_pilot_release_c_daily_grants
      (grant_digest,round_id,adoption_digest,lease_token,c_claim_token,c_source_revision,c_source_digest,
       worker_version,writer_digest,external_fence_digest,approved_at,expires_at)
      SELECT ?,adoption.round_id,adoption.adoption_digest,adoption.lease_token,adoption.c_claim_token,CAST(? AS INTEGER),?,
        ?,?,?,${now},min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'),adoption.lease_until,?)
      FROM serial_pilot_release_c_after_b_adoptions adoption
      JOIN serial_pilot_release_c_after_b_adoption_grants g ON g.grant_digest=adoption.grant_digest AND g.round_id=adoption.round_id
      WHERE adoption.round_id=? AND adoption.c_job_id=? AND adoption.adoption_digest=? AND adoption.lease_token=?
        AND adoption.c_claim_token=? AND adoption.adopted_at=? AND adoption.lease_until=? AND g.external_fence_digest=?
        AND adoption.lease_until>${now} AND ${now}<? AND ${protectedOrigin}
        AND COALESCE((SELECT grant_digest FROM serial_pilot_release_c_daily_grants WHERE round_id=? ORDER BY rowid DESC LIMIT 1),'')=?
      RETURNING grant_digest`,[approvalSha256,p.c_source_revision,p.c_source_digest,version,writer,fence,cutoff,
        roundId,p.c_job_id,adoptionDigest,p.lease_token,p.c_claim_token,p.adopted_at,p.lease_until,fence,cutoff,roundId,prior]);
    if(inserted.length!==1||inserted[0].grant_digest!==approvalSha256)fail('READBACK_REQUIRED');
    await preflightWrite();
    budgetUntil();
    const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'C_DAILY_SEND',mode:'RUN',jobId:p.c_job_id,
      selection:{roundId,cJobId:p.c_job_id,adoptionDigest,leaseToken:p.lease_token,grantDigest:approvalSha256,externalFenceDigest:fence}});
    settled=reply.ok&&reply.body.servedVersion===version&&reply.body.outcome==='RECONCILE';
  }catch{ /* Follow the immutable receipt only. This invocation never retries the Worker. */ }
  const observed=await read();
  if(!settled){
    if(observed.grantDigest===approvalSha256)return observed.result;
    fail('READBACK_REQUIRED');
  }
  if(observed.result.status==='C_DAILY_SEND_NEEDS_PROOF'&&observed.grantDigest===approvalSha256){
    await preflightWrite();
    budgetUntil();
    const retired=await d1(`UPDATE serial_pilot_release_c_daily_grants SET revoked_at=${now}
      WHERE grant_digest=? AND round_id=? AND adoption_digest=? AND lease_token=? AND worker_version=?
        AND revoked_at IS NULL AND expires_at>${now} AND ${month}=?
        AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_preparations d
          JOIN serial_pilot_release_c_daily_dispatches s ON s.round_id=d.round_id AND s.prepare_token=d.prepare_token
            AND s.request_digest=d.request_digest AND s.started_at<=${now}
          WHERE d.round_id=? AND d.grant_digest=? AND d.request_digest=?)
      RETURNING grant_digest`,[approvalSha256,roundId,adoptionDigest,p.lease_token,version,p.posting_month,roundId,approvalSha256,
        observed.result.cDailyRequestSha256]);
    if(retired.length>1||(retired.length===1&&retired[0].grant_digest!==approvalSha256))fail('READBACK_REQUIRED');
  }
  return observed.result;
}
