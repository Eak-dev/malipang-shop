import {createHash} from 'node:crypto';
import park from '../dist/admin/serial-round-c-reservation.js';
import identity from '../dist/admin/serial-pilot-identity.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const cFromParkPhases=['C_FROM_PARK_READ','C_PREPARE_FROM_PARK','C_FROM_PARK'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const sha256=/^[a-f0-9]{64}$/;
const iso=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const fail=code=>{throw Error('ISSUE348_C_FROM_PARK_'+code);};

export async function runCFromPark(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fingerprint=env.ORIGIN_FINGERPRINT,fence=env.ORIGIN_FENCE_SHA256;
  const bPin=env.ROUND_B_PROOF_SHA256,parkPin=env.ROUND_C_PARK_PROOF_SHA256;
  if((phase!=='C_FROM_PARK_READ'||bPin)&&!sha256.test(bPin))fail('B_PROOF_PIN_REQUIRED');
  if((phase==='C_FROM_PARK'||parkPin)&&!sha256.test(parkPin))fail('PARK_PROOF_PIN_REQUIRED');
  const scope=[roundId,book,fingerprint];
  const getWitness=async()=>{
    const result=await d1(park.cParkWitnessSql+' LIMIT 2',scope);
    if(!result.length)return null;
    const w=result[0];
    if(result.length!==1||!identity.isPilotJobId(w.job_id,false)||!identity.isPilotJobId(w.c_job_id,false)||w.job_id===w.c_job_id||
      ![w.claim_token,w.worker_version].every(id=>identity.pilotUuid.test(id))||
      ![w.provider_proof_digest,w.writer_digest,w.notice_style_digest,w.owner_grant_digest,w.b_fence].every(d=>sha256.test(d))||
      !Number.isSafeInteger(w.source_revision)||!await park.hasOriginalBParkProof(w))fail('READBACK_REQUIRED');
    if(bPin&&bPin!==w.provider_proof_digest)fail('B_PROOF_DRIFT');
    return w;
  };
  const w=await getWitness();
  if(!w)return {status:'C_FROM_PARK_NOT_OBSERVED'};
  const summary={bProofSha256:w.provider_proof_digest,bJobSha256:hash(w.job_id),cJobSha256:hash(w.c_job_id)};
  const read=async()=>{
    const cons=await d1(`SELECT p.grant_digest,p.pause_style_digest,g.proof_digest,g.external_fence_digest
      FROM serial_pilot_release_c_park_reservations p JOIN serial_pilot_release_c_park_grants g
        ON g.grant_digest=p.grant_digest AND g.round_id=p.round_id AND g.c_job_id=p.c_job_id AND g.c_expense_id=p.c_expense_id
      WHERE p.round_id=? LIMIT 2`,[roundId]);
    if(!cons.length)return null;
    const edge=cons[0];
    if(cons.length!==1||![edge.grant_digest,edge.proof_digest,edge.external_fence_digest].every(d=>sha256.test(d))||
      edge.pause_style_digest!==w.notice_style_digest||await park.releaseCParkProofDigest(w,edge.external_fence_digest)!==edge.proof_digest)
      fail('READBACK_REQUIRED');
    if(parkPin&&parkPin!==edge.proof_digest)fail('PARK_PROOF_DRIFT');
    const receipts=await d1(park.cParkReceiptSql(false),[...scope,w.job_id,w.c_job_id,edge.grant_digest,edge.proof_digest,
      edge.external_fence_digest,edge.pause_style_digest]);
    const r=receipts[0];
    if(receipts.length!==1||r.roundId!==roundId||r.predecessorJobId!==w.job_id||r.successorJobId!==w.c_job_id||
      r.reservedByVersion!==w.worker_version||!iso.test(r.reservedAt)||!identity.pilotUuid.test(r.c_claim_token)||
      r.c_epoch_id!=='normal_scoped348_c_'+roundId)fail('READBACK_REQUIRED');
    const cParkSha256=hash(JSON.stringify(['MP348_RELEASE_C_FROM_PARK_RECEIPT_V1',roundId,book,fingerprint,w.provider_proof_digest,
      w.job_id,w.claim_token,w.c_job_id,r.c_claim_token,r.c_epoch_id,edge.grant_digest,edge.proof_digest,edge.external_fence_digest,r.reservedAt]));
    return {grant:edge.grant_digest,proof:edge.proof_digest,output:{status:'C_FROM_PARK_RESERVED',...summary,
      cParkProofSha256:edge.proof_digest,cParkSha256}};
  };
  const original=await read();
  if(original)return original.output;
  const [previous]=await d1(`SELECT grant_digest,CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED'
    WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END AS state
    FROM serial_pilot_release_c_park_grants WHERE round_id=? ORDER BY rowid DESC LIMIT 1`,[roundId]);
  if(previous&&(!sha256.test(previous.grant_digest)||!['PENDING','REVOKED','EXPIRED'].includes(previous.state)))fail('READBACK_REQUIRED');
  if(previous?.state==='PENDING'||phase==='C_FROM_PARK_READ')return {status:previous?'C_FROM_PARK_APPROVAL_'+previous.state:
    'C_FROM_PARK_NOT_OBSERVED',...summary};
  if(w.worker_version!==version)fail('WORKER_DRIFT');
  await verifyProfile(version,{ISSUE348_ROUND_C_FROM_PARK_ENABLED:'true',ISSUE348_ROUND_B_RESERVATION_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const bookHash=hash(book),attested=await getScope();
  if(attested.workbookSha256!==bookHash||attested.writerSha256!==env.ORIGIN_WRITER_SHA256)fail('SCOPE_DRIFT');
  const target={roundId,fingerprint,bJobId:w.job_id,cJobId:w.c_job_id,externalFenceDigest:fence};
  const preview=await admin({action:'RUN_SCOPED_STAGE',stage:'C_FROM_PARK_PREPARE',mode:'OBSERVE',jobId:w.c_job_id,
    selection:{...target,bProofDigest:bPin}});
  const proof=await park.releaseCParkProofDigest(w,fence);
  if(!preview.ok||preview.body.servedVersion!==version||preview.body.outcome!=='PREPARED'||preview.body.proofDigest!==proof||
    preview.body.pauseStyleDigest!==w.notice_style_digest||preview.body.writerDigest!==w.writer_digest)fail('NOT_READY');
  if(parkPin&&parkPin!==proof)fail('PARK_PROOF_DRIFT');
  const prior=previous?.grant_digest??'';
  const approvalSha256=hash(JSON.stringify(['malipang-348-c-from-park-approval-v1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,bookHash,env.ORIGIN_WRITER_SHA256,fingerprint,env.ROUND_ID_SHA256,
    summary.bJobSha256,summary.cJobSha256,bPin,proof,fence,prior]));
  if(phase==='C_PREPARE_FROM_PARK')return {status:'C_FROM_PARK_PREPARED',...summary,cParkProofSha256:proof,approvalSha256};
  await requireOwnerApproval('Approved #348 C from parked B SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try{
    const grant=await d1(`WITH witness AS MATERIALIZED (${park.cParkCandidateSql})
      INSERT INTO serial_pilot_release_c_park_grants (grant_digest,round_id,c_job_id,c_expense_id,c_trace_id,worker_version,writer_digest,
        external_fence_digest,proof_digest,approved_at,expires_at)
      SELECT ?,w.round_id,w.c_job_id,w.c_expense_id,w.c_trace_id,w.worker_version,w.writer_digest,?,?,${now},
        min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 minutes'),?) FROM witness w
      WHERE w.owner_grant_digest=? AND w.claim_token=? AND w.c_expense_id=? AND w.c_trace_id=? AND w.provider_proof_digest=?
        AND w.worker_version=? AND w.writer_digest=? AND w.source_revision=CAST(? AS INTEGER) AND ${now}<?
        AND COALESCE((SELECT grant_digest FROM serial_pilot_release_c_park_grants p WHERE p.round_id=w.round_id
          ORDER BY p.rowid DESC LIMIT 1),'')=?
        AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_grants p WHERE p.round_id=w.round_id
          AND p.revoked_at IS NULL AND p.expires_at>${now}) RETURNING grant_digest,expires_at`,
    [...scope,w.job_id,w.c_job_id,approvalSha256,fence,proof,cutoff,w.owner_grant_digest,w.claim_token,w.c_expense_id,w.c_trace_id,
      bPin,version,w.writer_digest,w.source_revision,cutoff,prior]);
    if(grant.length!==1||grant[0].grant_digest!==approvalSha256||!iso.test(grant[0].expires_at)||grant[0].expires_at>cutoff)
      fail('READBACK_REQUIRED');
    await preflightWrite();
    if(Date.now()>=Date.parse(grant[0].expires_at))fail('GRANT_EXPIRED');
    try{
      await admin({action:'RUN_SCOPED_STAGE',stage:'C_FROM_PARK',mode:'RUN',jobId:w.c_job_id,
        selection:{...target,grantDigest:approvalSha256,proofDigest:proof,pauseStyleDigest:w.notice_style_digest}});
    }catch{/* A lost acknowledgement can be resolved only by the exact applied edge. */}
    const retained=await read();
    if(retained?.grant!==approvalSha256||retained.proof!==proof)fail('READBACK_REQUIRED');
    return retained.output;
  }catch{
    fail('READBACK_REQUIRED');
  }
}
