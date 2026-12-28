import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import bAuthority from '../dist/sheets/release-b-daily-proof.js';
import proof from '../dist/sheets/release-c-daily-proof.js';
import send from '../dist/sheets/release-c-daily-provider.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const cDailyProofPhases=['C_DAILY_PROOF_READ','C_PREPARE_DAILY_PROOF','C_OBSERVE_DAILY_PROOF'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const fail=code=>{throw Error('ISSUE348_C_DAILY_PROOF_'+code);};
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const month="strftime('%Y-%m','now','+7 hours')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_proof_integrity)';
const protectedOrigin=`(adoption.park_bridge_digest IS NOT NULL OR EXISTS(SELECT 1
  FROM serial_pilot_release_b_daily_dispatches b WHERE b.round_id=adoption.round_id AND ${bAuthority.protectedBDailySpend}))`;

export async function runCDailyProof(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const pinned=env.ROUND_C_DAILY_REQUEST_SHA256,fingerprint=env.ORIGIN_FINGERPRINT,fence=env.ORIGIN_FENCE_SHA256;
  if((phase!=='C_DAILY_PROOF_READ'||pinned)&&!digest.test(pinned))fail('REQUEST_REQUIRED');
  const read=async()=>{
    const rows=await d1(`SELECT a.c_job_id,a.adoption_digest,a.lease_token,a.c_claim_token,a.c_epoch_id,a.c_source_revision,
        a.c_source_digest,a.close_token,adoption.park_bridge_digest,a.prepare_token,a.dispatch_token,a.started_at,
        a.daily_grant_digest,a.daily_fence,a.request_digest,a.request_body,a.pause_digest,a.pacing_admitted_ms,a.pacing_total_admissions,
        a.posting_month=${month} AS current_month,
        CASE WHEN a.daily_revoked_at<=${now} OR a.daily_expires_at<=${now} THEN 1 ELSE 0 END AS writer_inactive
      FROM serial_pilot_release_c_daily_spent a
      JOIN serial_pilot_release_c_after_b_adoptions adoption ON adoption.round_id=a.round_id
        AND adoption.adoption_digest=a.adoption_digest AND adoption.lease_token=a.lease_token AND adoption.c_claim_token=a.c_claim_token
      WHERE a.round_id=? AND a.spreadsheet_id=? AND a.incident_fingerprint=? AND a.external_fence_digest=? AND a.daily_fence=?
        AND ${integrity} LIMIT 2`,[roundId,book,fingerprint,fence,fence]);
    if(!rows.length)return {result:{status:'C_DAILY_PROOF_NOT_OBSERVED'}};
    const p=rows[0],parked=p.close_token===null;
    if(rows.length!==1||!identity.isPilotJobId(p.c_job_id,false)||
      ![p.lease_token,p.c_claim_token,p.prepare_token,p.dispatch_token].every(token=>identity.pilotUuid.test(token))||
      p.c_epoch_id!==('normal_scoped348_c_'+roundId)||
      ![p.adoption_digest,p.c_source_digest,p.request_digest,p.pause_digest,p.daily_grant_digest].every(value=>digest.test(value))||
      ![p.c_source_revision,p.pacing_admitted_ms,p.pacing_total_admissions].every(Number.isSafeInteger)||p.daily_fence!==fence||
      ![0,1].includes(p.current_month)||![0,1].includes(p.writer_inactive)||!Number.isFinite(Date.parse(p.started_at))||
      (parked?!digest.test(p.park_bridge_digest):(!identity.pilotUuid.test(p.close_token)||p.park_bridge_digest!==null))||
      typeof p.request_body!=='string'||p.request_body.length>25000)fail('READBACK_REQUIRED');
    if(pinned&&pinned!==p.request_digest)fail('REQUEST_DRIFT');
    if(!parked){
      const approved=await d1(`SELECT 1 AS ok FROM serial_pilot_release_b_daily_dispatches b
        WHERE b.round_id=? AND ${bAuthority.protectedBDailySpend}`,[roundId]);
      if(approved.length!==1||approved[0].ok!==1)fail('LINEAGE_REQUIRED');
    }
    const common={roundId,cJobId:p.c_job_id,adoptionDigest:p.adoption_digest,leaseToken:p.lease_token,externalFenceDigest:fence};
    if(await send.releaseCDailyRequestDigest(book,{...common,grantDigest:p.daily_grant_digest},p,p.request_body)!==p.request_digest)
      fail('READBACK_REQUIRED');
    const selection={...common,dispatchToken:p.dispatch_token,requestDigest:p.request_digest};
    const cJobSha256=hash(p.c_job_id);
    const journals=await d1(`SELECT grant_digest,proof_digest FROM serial_pilot_release_c_daily_proofs
      WHERE round_id=? LIMIT 2`,[roundId]);
    if(journals.length){
      const journal=journals[0];
      if(journals.length!==1||![journal.grant_digest,journal.proof_digest].every(value=>digest.test(value)))fail('READBACK_REQUIRED');
      const receipts=await d1(`SELECT a.* FROM serial_pilot_release_c_daily_proof_positive a
        WHERE a.round_id=? AND a.spreadsheet_id=? AND a.c_job_id=? AND a.adoption_digest=? AND a.lease_token=?
          AND a.dispatch_token=? AND a.request_digest=? AND a.proof_grant_digest=? AND a.proof_fence=? AND a.proof_digest=?
          AND ${integrity} LIMIT 2`,[roundId,book,p.c_job_id,p.adoption_digest,p.lease_token,p.dispatch_token,p.request_digest,
        journal.grant_digest,fence,journal.proof_digest]);
      if(receipts.length!==1||!await proof.verifyReleaseCDailyProofEvidence(book,{...selection,grantDigest:journal.grant_digest},receipts[0]))
        fail('READBACK_REQUIRED');
      return {result:{status:'C_DAILY_VERIFIED',cJobSha256,cDailyProofSha256:journal.proof_digest},
        grantDigest:journal.grant_digest,recordedBy:receipts[0].proof_worker};
    }
    return {result:{status:p.current_month===0?'C_DAILY_PROOF_HISTORICAL_RECONCILE'
      :p.writer_inactive===0?'C_DAILY_PROOF_WRITER_PENDING':'C_DAILY_PROOF_NOT_OBSERVED',cJobSha256},p,selection};
  };
  const {result,p,selection}=await read();
  if(phase==='C_DAILY_PROOF_READ'||result.status!=='C_DAILY_PROOF_NOT_OBSERVED')return result;
  if(!p)fail('NOT_READY');
  const candidate=await d1(`SELECT 1 AS ok FROM serial_pilot_release_c_daily_proof_scope a
    WHERE a.round_id=? AND a.adoption_digest=? AND a.lease_token=? AND a.c_claim_token=?
      AND a.dispatch_token=? AND a.request_digest=? AND a.spreadsheet_id=? AND a.daily_fence=?
      AND (a.daily_revoked_at<=${now} OR a.daily_expires_at<=${now}) AND ${integrity} LIMIT 2`,
    [roundId,p.adoption_digest,p.lease_token,p.c_claim_token,p.dispatch_token,p.request_digest,book,fence]);
  if(candidate.length!==1||candidate[0].ok!==1)fail('NOT_READY');
  const [previous]=await d1(`SELECT grant_digest,
    CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED' WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END state
    FROM serial_pilot_release_c_daily_proof_grants WHERE round_id=? ORDER BY rowid DESC LIMIT 1`,[roundId]);
  if(previous&&(!digest.test(previous.grant_digest)||!['PENDING','REVOKED','EXPIRED'].includes(previous.state)))fail('READBACK_REQUIRED');
  const cJobSha256=result.cJobSha256;
  if(previous?.state==='PENDING')return {status:'C_DAILY_PROOF_APPROVAL_PENDING',cJobSha256};
  await verifyProfile(version,{ISSUE348_ROUND_C_DAILY_PROOF_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const attested=await getScope(),workbookSha256=hash(book),reader=attested.cDailyProofReaderSha256,prior=previous?.grant_digest??'';
  if(attested.workbookSha256!==workbookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(reader))fail('SCOPE_DRIFT');
  const approvalSha256=hash(JSON.stringify(['malipang-348-c-daily-proof-approval-v1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,env.ORIGIN_WRITER_SHA256,fence,
    fingerprint,env.ROUND_ID_SHA256,cJobSha256,reader,p.adoption_digest,p.park_bridge_digest,p.close_token,p.c_claim_token,p.c_epoch_id,
    p.lease_token,p.c_source_revision,p.c_source_digest,p.pause_digest,p.daily_grant_digest,p.prepare_token,p.dispatch_token,
    p.request_digest,p.started_at,prior]));
  if(phase==='C_PREPARE_DAILY_PROOF')return {status:'C_DAILY_PROOF_PREPARED',cJobSha256,approvalSha256};
  await requireOwnerApproval('Approved #348 C DAILY proof SHA-256: '+approvalSha256);
  const cutoffForBackup=()=>{
    if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
    return new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  };
  await preflightWrite();
  const cutoff=cutoffForBackup();
  let outcome,ackDigest;
  try{
    // Read grants may settle the exact spent request after lease expiry. The 0101 trigger
    // enforces the original held source and same Bangkok month in this transaction.
    const grants=await d1(`INSERT INTO serial_pilot_release_c_daily_proof_grants
      (grant_digest,round_id,adoption_digest,lease_token,c_claim_token,c_source_revision,c_source_digest,dispatch_token,request_digest,
       worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
      SELECT ?,d.round_id,d.adoption_digest,d.lease_token,d.c_claim_token,d.c_source_revision,d.c_source_digest,s.dispatch_token,
        s.request_digest,?,?,?,${now},min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'),?)
      FROM serial_pilot_release_c_daily_dispatches s
      JOIN serial_pilot_release_c_daily_preparations d ON d.round_id=s.round_id AND d.prepare_token=s.prepare_token
        AND d.request_digest=s.request_digest
      JOIN serial_pilot_release_c_daily_grants writer ON writer.grant_digest=d.grant_digest AND writer.round_id=d.round_id
        AND writer.external_fence_digest=? AND (writer.revoked_at<=${now} OR writer.expires_at<=${now})
      JOIN serial_pilot_release_c_after_b_adoptions adoption ON adoption.round_id=d.round_id AND adoption.adoption_digest=d.adoption_digest
        AND adoption.lease_token=d.lease_token AND adoption.c_claim_token=d.c_claim_token AND adoption.c_job_id=?
      JOIN serial_pilot_release_c_after_b_adoption_grants origin ON origin.grant_digest=adoption.grant_digest
        AND origin.round_id=adoption.round_id AND origin.external_fence_digest=?
      WHERE d.round_id=? AND d.adoption_digest=? AND d.lease_token=? AND d.c_claim_token=? AND d.c_source_revision=CAST(? AS INTEGER)
        AND d.c_source_digest=? AND d.grant_digest=? AND d.prepare_token=? AND s.dispatch_token=? AND s.request_digest=?
        AND s.started_at=? AND ${now}<? AND ${protectedOrigin}
        AND COALESCE((SELECT grant_digest FROM serial_pilot_release_c_daily_proof_grants WHERE round_id=d.round_id
          ORDER BY rowid DESC LIMIT 1),'')=?
      RETURNING grant_digest`,[approvalSha256,version,reader,fence,cutoff,fence,p.c_job_id,fence,roundId,p.adoption_digest,p.lease_token,
        p.c_claim_token,p.c_source_revision,p.c_source_digest,p.daily_grant_digest,p.prepare_token,p.dispatch_token,p.request_digest,
        p.started_at,cutoff,prior]);
    if(grants.length!==1||grants[0].grant_digest!==approvalSha256)fail('READBACK_REQUIRED');
    await preflightWrite();
    cutoffForBackup();
    const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'C_DAILY_PROOF',mode:'OBSERVE',jobId:p.c_job_id,
      selection:{...selection,grantDigest:approvalSha256}});
    if(reply.ok&&reply.body.servedVersion===version){
      if(reply.body.outcome==='RECONCILE')outcome='RECONCILE';
      if(reply.body.outcome==='C_DAILY_VERIFIED'&&reply.body.successorJobId===p.c_job_id&&digest.test(reply.body.proofDigest)){
        outcome='C_DAILY_VERIFIED';
        ackDigest=reply.body.proofDigest;
      }
    }
  }catch{ /* An ambiguous response permits readback from the exact grant only. */ }
  const observed=await read();
  if(observed.result.status==='C_DAILY_VERIFIED'){
    if(observed.grantDigest!==approvalSha256||observed.recordedBy!==version||
      (ackDigest&&ackDigest!==observed.result.cDailyProofSha256))fail('READBACK_REQUIRED');
    return observed.result;
  }
  if(outcome!=='RECONCILE')fail('READBACK_REQUIRED');
  return observed.result;
}
