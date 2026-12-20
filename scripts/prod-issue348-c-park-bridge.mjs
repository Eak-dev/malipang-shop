import {createHash} from 'node:crypto';
import bridge from '../dist/sheets/release-c-park-bridge.js';
import identity from '../dist/admin/serial-pilot-identity.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const cParkBridgePhases=['C_PARK_BRIDGE_READ','C_PREPARE_PARK_BRIDGE','C_PARK_BRIDGE'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const iso=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const monthSql="strftime('%Y-%m','now','+7 hours')";
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const fail=code=>{throw Error('ISSUE348_C_PARK_BRIDGE_'+code);};

export async function runCParkBridge(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fingerprint=env.ORIGIN_FINGERPRINT,fence=env.ORIGIN_FENCE_SHA256;
  const bPin=env.ROUND_B_PROOF_SHA256,parkPin=env.ROUND_C_PARK_SHA256;
  const readOnly=phase==='C_PARK_BRIDGE_READ';
  if((!readOnly||bPin)&&!digest.test(bPin))fail('B_PROOF_PIN_REQUIRED');
  if((!readOnly||parkPin)&&!digest.test(parkPin))fail('PARK_RECEIPT_PIN_REQUIRED');
  const scope=[roundId,book,fingerprint];
  const db={prepare:sql=>({bind:(...params)=>({first:async()=>{
    const rows=await d1(sql,params);
    if(rows.length>1)fail('READBACK_REQUIRED');
    return rows[0]??null;
  }})})};
  const installed=await d1('SELECT 1 AS ok WHERE EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_integrity)');
  if(installed.length!==1||installed[0].ok!==1)fail('READBACK_REQUIRED');
  const history=await d1(`SELECT p.*,p.posting_month=${monthSql} AS current_month,p.lease_until>${now} AS lease_live
    FROM serial_pilot_release_c_park_bridge_history p
    WHERE p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=? LIMIT 2`,scope);
  if(!history.length)return {status:'C_PARK_BRIDGE_NOT_OBSERVED'};
  const p=history[0];
  const {b_job_id:bJobId,c_job_id:cJobId,c_claim_token:claimToken,c_epoch_id:epoch,lease_token:leaseToken,
    adopted_at:adoptedAt,lease_until:leaseUntil,parked_at:parkedAt,c_source_revision:sourceRevision,posting_month:month,
    park_grant_digest:parkGrant,park_proof_digest:parkProof,adoption_grant_digest:adoptionGrant}=p;
  if(history.length!==1||!identity.isPilotJobId(bJobId,false)||!identity.isPilotJobId(cJobId,false)||bJobId===cJobId||
    ![claimToken,leaseToken].every(id=>identity.pilotUuid.test(id))||claimToken===leaseToken||epoch!==`normal_scoped348_c_${roundId}`||
    ![parkGrant,parkProof,adoptionGrant].every(d=>digest.test(d))||![adoptedAt,leaseUntil,parkedAt].every(time=>iso.test(time))||
    parkedAt>adoptedAt||adoptedAt>=leaseUntil||!Number.isSafeInteger(sourceRevision)||![0,1].includes(p.current_month)||
    ![0,1].includes(p.lease_live))fail('READBACK_REQUIRED');
  const edge=await bridge.readReleaseCParkBridgePredecessor(db,book,p);
  if(!edge)fail('READBACK_REQUIRED');
  if(bPin&&edge.bProofDigest!==bPin)fail('B_PROOF_DRIFT');
  if(parkPin&&edge.cParkReceiptDigest!==parkPin)fail('PARK_RECEIPT_DRIFT');
  const summary={bProofSha256:edge.bProofDigest,cParkSha256:edge.cParkReceiptDigest,
    bJobSha256:hash(bJobId),cJobSha256:hash(cJobId)};
  const stageSelection={roundId,cJobId,claimToken,leaseToken,bProofDigest:edge.bProofDigest,cParkReceiptDigest:edge.cParkReceiptDigest};
  const read=async()=>{
    const recorded=await d1('SELECT 1 AS ok FROM serial_pilot_release_c_park_bridges WHERE round_id=?',[roundId]);
    if(!recorded.length)return null;
    const rows=await d1(`SELECT p.* FROM serial_pilot_release_c_park_bridge_receipts p
      WHERE p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=? AND p.c_job_id=?
        AND p.c_claim_token=? AND p.c_epoch_id=? AND p.lease_token=? AND p.park_grant_digest=? AND p.park_proof_digest=?
        AND p.adoption_grant_digest=? LIMIT 2`,[...scope,cJobId,claimToken,epoch,leaseToken,parkGrant,parkProof,adoptionGrant]);
    const row=rows[0];
    if(recorded.length!==1||rows.length!==1||![row.receipt_digest,row.grant_digest,row.external_fence_digest].every(d=>digest.test(d))||
      !iso.test(row.recorded_at)||!await bridge.matchesReleaseCParkBridgeReceipt(book,{...stageSelection,grantDigest:row.grant_digest,
        externalFenceDigest:row.external_fence_digest},row))fail('READBACK_REQUIRED');
    return {row,output:{status:'C_PARK_BRIDGE_RECORDED',...summary,cParkBridgeSha256:row.receipt_digest}};
  };
  const original=await read();
  if(original)return original.output;
  if(p.current_month===0||p.lease_live===0)return {status:p.current_month===0?'C_PARK_BRIDGE_HISTORICAL_RECONCILE':
    'C_PARK_BRIDGE_LEASE_EXPIRED_RECONCILE',...summary};
  const [previous]=await d1(`SELECT grant_digest,CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED'
    WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END AS state
    FROM serial_pilot_release_c_park_bridge_grants WHERE round_id=? ORDER BY rowid DESC LIMIT 1`,[roundId]);
  if(previous&&(!digest.test(previous.grant_digest)||!['PENDING','EXPIRED','REVOKED'].includes(previous.state)))fail('READBACK_REQUIRED');
  if(readOnly||previous?.state==='PENDING')return {status:previous?'C_PARK_BRIDGE_APPROVAL_'+previous.state:'C_PARK_BRIDGE_NOT_OBSERVED',...summary};
  if(!digest.test(fence))fail('FENCE_PIN_REQUIRED');
  const timeOpen=()=>{
    const clock=Date.now();
    return clock<Date.parse(leaseUntil)&&new Date(clock+7*60*60*1000).toISOString().slice(0,7)===month;
  };
  if(!timeOpen())fail('NOT_READY');
  await verifyProfile(version,{ISSUE348_ROUND_C_PARK_BRIDGE_ENABLED:'true',ISSUE348_ROUND_B_RESERVATION_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const bookSha256=hash(book),attested=await getScope(),reader=attested.cParkBridgeReaderSha256;
  if(attested.workbookSha256!==bookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(reader))fail('SCOPE_DRIFT');
  const preview=async()=>{
    const reply=await admin({action:'RUN_SCOPED_STAGE',stage:'C_PARK_BRIDGE_PREPARE',mode:'OBSERVE',jobId:cJobId,selection:stageSelection});
    if(!timeOpen()||!reply.ok||reply.body.servedVersion!==version||reply.body.outcome!=='PREPARED'||!digest.test(reply.body.sourceDigest))
      fail('NOT_READY');
    return reply.body.sourceDigest;
  };
  const sourceDigest=await preview(),prior=previous?.grant_digest??'';
  const approvalSha256=hash(JSON.stringify(['malipang-348-c-park-bridge-approval-v1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,bookSha256,env.ORIGIN_WRITER_SHA256,fence,
    fingerprint,env.ROUND_ID_SHA256,summary.bJobSha256,summary.cJobSha256,bPin,parkPin,parkGrant,parkProof,adoptionGrant,
    claimToken,epoch,leaseToken,parkedAt,adoptedAt,leaseUntil,sourceRevision,sourceDigest,reader,prior]));
  if(phase==='C_PREPARE_PARK_BRIDGE')return {status:'C_PARK_BRIDGE_PREPARED',...summary,approvalSha256};
  await requireOwnerApproval('Approved #348 C park bridge SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try{
    if(await preview()!==sourceDigest)fail('SOURCE_DRIFT');
    const issued=await d1(`INSERT INTO serial_pilot_release_c_park_bridge_grants
      (grant_digest,round_id,c_job_id,c_claim_token,c_epoch_id,lease_token,c_source_revision,c_source_digest,
       worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
      SELECT ?,a.round_id,p.c_job_id,p.c_claim_token,p.c_epoch_id,a.lease_token,b.source_revision,?,?,?,?,${now},
        min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 minutes'),a.lease_until,?)
      FROM serial_pilot_release_c_adoptions a JOIN serial_pilot_release_c_park_reservations p ON p.round_id=a.round_id
      JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id AND b.claim_token=p.b_claim_token
      JOIN serial_pilot_release_c_park_grants g ON g.grant_digest=p.grant_digest AND g.round_id=p.round_id
      WHERE a.round_id=? AND b.spreadsheet_id=? AND b.incident_fingerprint=? AND p.c_job_id=? AND p.c_claim_token=?
        AND p.c_epoch_id=? AND a.lease_token=? AND a.lease_until=? AND a.adopted_at=? AND a.grant_digest=?
        AND p.grant_digest=? AND g.proof_digest=? AND p.parked_at=? AND b.provider_proof_digest=? AND b.source_revision=CAST(? AS INTEGER)
        AND b.posting_month=${monthSql} AND ${now}<min(a.lease_until,?)
        AND COALESCE((SELECT prior.grant_digest FROM serial_pilot_release_c_park_bridge_grants prior WHERE prior.round_id=a.round_id
          ORDER BY prior.rowid DESC LIMIT 1),'')=? RETURNING grant_digest,expires_at`,
    [approvalSha256,sourceDigest,version,reader,fence,cutoff,...scope,cJobId,claimToken,epoch,leaseToken,leaseUntil,adoptedAt,
      adoptionGrant,parkGrant,parkProof,parkedAt,bPin,sourceRevision,cutoff,prior]);
    const grant=issued[0];
    if(issued.length!==1||grant.grant_digest!==approvalSha256||!iso.test(grant.expires_at)||grant.expires_at>cutoff||grant.expires_at>leaseUntil)
      fail('READBACK_REQUIRED');
    await preflightWrite();
    if(!timeOpen()||Date.now()>=Date.parse(grant.expires_at))fail('NOT_READY');
    try{
      await admin({action:'RUN_SCOPED_STAGE',stage:'C_PARK_BRIDGE',mode:'RUN',jobId:cJobId,
        selection:{...stageSelection,grantDigest:approvalSha256,externalFenceDigest:fence}});
    }catch{/* Only the exact original bridge receipt resolves the acknowledgement. */}
    const retained=await read();
    if(retained?.row.grant_digest!==approvalSha256||retained.row.worker_version!==version||retained.row.reader_digest!==reader||
      retained.row.external_fence_digest!==fence||retained.row.c_source_digest!==sourceDigest)fail('READBACK_REQUIRED');
    return retained.output;
  }catch{
    fail('READBACK_REQUIRED');
  }
}
