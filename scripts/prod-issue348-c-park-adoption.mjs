import {createHash} from 'node:crypto';
import adoption from '../dist/sheets/release-c-adoption.js';
import identity from '../dist/admin/serial-pilot-identity.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const cParkAdoptionPhases=['C_PARK_ADOPTION_READ','C_PREPARE_PARK_ADOPTION','C_PARK_ADOPTION'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const iso=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const month="strftime('%Y-%m','now','+7 hours')";
const fail=code=>{throw Error('ISSUE348_C_PARK_ADOPTION_'+code);};

export async function runCParkAdoption(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fingerprint=env.ORIGIN_FINGERPRINT,fence=env.ORIGIN_FENCE_SHA256;
  const bPin=env.ROUND_B_PROOF_SHA256,parkPin=env.ROUND_C_PARK_SHA256,readOnly=phase==='C_PARK_ADOPTION_READ';
  if((!readOnly||bPin)&&!digest.test(bPin))fail('B_PROOF_PIN_REQUIRED');
  if((!readOnly||parkPin)&&!digest.test(parkPin))fail('PARK_RECEIPT_PIN_REQUIRED');
  const db={prepare:sql=>({bind:(...args)=>({first:async()=>{
    const rows=await d1(sql,args);
    if(rows.length>1)fail('READBACK_REQUIRED');
    return rows[0]??null;
  }})})};
  const installed=await d1('SELECT 1 AS ok WHERE EXISTS(SELECT 1 FROM serial_pilot_release_c_adoption_integrity)');
  if(installed.length!==1||installed[0].ok!==1)fail('READBACK_REQUIRED');
  const p=await adoption.readProtectedCParkPredecessor(db,book,roundId,fingerprint);
  if(!p)return {status:'C_PARK_ADOPTION_NOT_OBSERVED'};
  if(bPin&&p.bProofDigest!==bPin)fail('B_PROOF_DRIFT');
  if(parkPin&&p.cParkReceiptDigest!==parkPin)fail('PARK_RECEIPT_DRIFT');
  const {cJobId,cExpenseId,cTraceId,claimToken,epochId,parkedAt,parkGrant,parkProof,sourceRevision,postingMonth}=p;
  if(!identity.isPilotJobId(p.bJobId,false)||!identity.isPilotJobId(cJobId,false)||p.bJobId===cJobId||
    ![p.bProofDigest,p.cParkReceiptDigest,parkGrant,parkProof].every(d=>digest.test(d))||!Number.isSafeInteger(sourceRevision))
    fail('READBACK_REQUIRED');
  const summary={bProofSha256:p.bProofDigest,cParkSha256:p.cParkReceiptDigest,bJobSha256:hash(p.bJobId),cJobSha256:hash(cJobId)};
  const read=async()=>{
    const recorded=await d1('SELECT 1 AS ok FROM serial_pilot_release_c_adoptions WHERE round_id=?',[roundId]);
    if(!recorded.length)return null;
    const rows=await d1(`SELECT a.lease_token,a.adopted_at,a.lease_until,a.pacing_admitted_ms,g.grant_digest,g.worker_version,g.writer_digest,
        g.external_fence_digest
      FROM serial_pilot_release_c_adoptions a JOIN serial_pilot_release_c_adoption_grants g ON g.grant_digest=a.grant_digest
        AND g.round_id=a.round_id AND g.c_job_id=? AND g.approved_at<=a.adopted_at AND a.adopted_at<g.expires_at
        AND (g.revoked_at IS NULL OR a.adopted_at<=g.revoked_at)
      JOIN stable_recovery_operations o ON o.epoch_id=? AND o.operation_token=? AND o.admitted_at=a.adopted_at
        AND o.state IN ('ADMITTED','VERIFIED')
      WHERE a.round_id=? AND a.lease_token<>? AND a.adopted_at>=? LIMIT 2`,[cJobId,epochId,claimToken,roundId,claimToken,parkedAt]);
    const row=rows[0];
    if(recorded.length!==1||rows.length!==1||![row.lease_token,row.worker_version].every(id=>identity.pilotUuid.test(id))||
      ![row.grant_digest,row.writer_digest,row.external_fence_digest].every(d=>digest.test(d))||
      ![row.adopted_at,row.lease_until].every(time=>iso.test(time))||Date.parse(row.lease_until)-Date.parse(row.adopted_at)!==900000||
      !Number.isSafeInteger(row.pacing_admitted_ms)||Math.abs(row.pacing_admitted_ms-Date.parse(row.adopted_at))>5000)fail('READBACK_REQUIRED');
    const cParkAdoptionSha256=hash(JSON.stringify(['MP348_RELEASE_C_PARK_ADOPTION_RECEIPT_V1',roundId,book,fingerprint,
      p.bProofDigest,p.cParkReceiptDigest,cJobId,claimToken,epochId,parkGrant,parkProof,row.grant_digest,row.worker_version,row.writer_digest,
      row.external_fence_digest,row.lease_token,row.adopted_at,row.lease_until,row.pacing_admitted_ms]));
    return {row,output:{status:'C_PARK_ADOPTION_RECORDED',...summary,cParkAdoptionSha256,cLeaseSha256:hash(row.lease_token)}};
  };
  const original=await read();
  if(original)return original.output;
  const [previous]=await d1(`SELECT grant_digest,CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED'
    WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END AS state
    FROM serial_pilot_release_c_adoption_grants WHERE round_id=? ORDER BY rowid DESC LIMIT 1`,[roundId]);
  if(previous&&(!digest.test(previous.grant_digest)||!['PENDING','EXPIRED','REVOKED'].includes(previous.state)))fail('READBACK_REQUIRED');
  if(readOnly||previous?.state==='PENDING')return {status:previous?'C_PARK_ADOPTION_APPROVAL_'+previous.state:
    'C_PARK_ADOPTION_NOT_OBSERVED',...summary};
  if(!digest.test(fence))fail('FENCE_PIN_REQUIRED');
  const inMonth=()=>new Date(Date.now()+7*60*60*1000).toISOString().slice(0,7)===postingMonth;
  const live=async()=>{
    const candidate=await adoption.readProtectedCParkPredecessor(db,book,roundId,fingerprint,true);
    if(candidate?.cParkReceiptDigest!==parkPin||candidate.bProofDigest!==bPin||!inMonth())return false;
    const rows=await d1(`SELECT 1 AS ok FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s USING(round_id)
      JOIN stable_source_revision rev ON rev.singleton=1 AND rev.revision=s.source_revision
      WHERE r.round_id=? AND r.state='OPEN' AND s.spreadsheet_id=? AND s.fingerprint=? AND s.source_revision=CAST(? AS INTEGER)`,
    [roundId,book,fingerprint,sourceRevision]);
    return rows.length===1&&rows[0].ok===1&&inMonth();
  };
  if(!await live())fail('NOT_READY');
  await verifyProfile(version,{ISSUE348_ROUND_C_PARK_ADOPTION_ENABLED:'true',ISSUE348_ROUND_B_RESERVATION_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const attested=await getScope(),bookHash=hash(book),writer=attested.cParkAdoptionWriterSha256;
  if(attested.workbookSha256!==bookHash||attested.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(writer))fail('SCOPE_DRIFT');
  const prior=previous?.grant_digest??'';
  const approvalSha256=hash(JSON.stringify(['malipang-348-c-park-adoption-approval-v1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,bookHash,env.ORIGIN_WRITER_SHA256,fence,
    fingerprint,env.ROUND_ID_SHA256,summary.bJobSha256,summary.cJobSha256,bPin,parkPin,parkGrant,parkProof,claimToken,epochId,parkedAt,
    sourceRevision,postingMonth,writer,prior]));
  if(phase==='C_PREPARE_PARK_ADOPTION')return {status:'C_PARK_ADOPTION_PREPARED',...summary,approvalSha256};
  await requireOwnerApproval('Approved #348 C park adoption SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try{
    if(!await live())fail('NOT_READY');
    const issued=await d1(`INSERT INTO serial_pilot_release_c_adoption_grants
      (grant_digest,round_id,c_job_id,worker_version,writer_digest,external_fence_digest,approved_at,expires_at)
      SELECT ?,p.round_id,p.c_job_id,?,?,?,${now},min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 minutes'),?)
      FROM serial_pilot_release_c_park_reservations p JOIN serial_pilot_release_b_reservations b
        ON b.round_id=p.round_id AND b.claim_token=p.b_claim_token
      JOIN serial_pilot_rounds r ON r.round_id=p.round_id AND r.state='OPEN'
      JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id AND s.spreadsheet_id=b.spreadsheet_id
        AND s.fingerprint=b.incident_fingerprint AND s.source_revision=b.source_revision
      JOIN serial_pilot_release_c_park_grants g ON g.grant_digest=p.grant_digest AND g.round_id=p.round_id AND g.c_trace_id=?
      JOIN stable_source_revision rev ON rev.singleton=1 AND rev.revision=b.source_revision
      JOIN serial_pilot_release_b_unadopted u ON u.round_id=b.round_id
      JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=p.c_claim_token
        AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
      WHERE p.round_id=? AND b.spreadsheet_id=? AND b.incident_fingerprint=? AND p.c_job_id=? AND p.c_expense_id=?
        AND p.c_claim_token=? AND p.c_epoch_id=? AND p.parked_at=? AND p.grant_digest=? AND g.proof_digest=?
        AND b.provider_proof_digest=? AND b.source_revision=CAST(? AS INTEGER) AND b.posting_month=${month} AND ${now}<?
        AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_preparations row WHERE row.round_id=p.round_id)
        AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_dispatches row WHERE row.round_id=p.round_id)
        AND NOT EXISTS(SELECT 1 FROM issue348_b_daily_dispatch_approval_uses row WHERE row.round_id=p.round_id)
        AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_adoption_grants other WHERE other.round_id=p.round_id
          AND other.revoked_at IS NULL AND other.expires_at>${now})
        AND COALESCE((SELECT last.grant_digest FROM serial_pilot_release_c_adoption_grants last WHERE last.round_id=p.round_id
          ORDER BY last.rowid DESC LIMIT 1),'')=?
      RETURNING grant_digest,expires_at`,[approvalSha256,version,writer,fence,cutoff,cTraceId,roundId,book,fingerprint,cJobId,cExpenseId,
      claimToken,epochId,parkedAt,parkGrant,parkProof,bPin,sourceRevision,cutoff,prior]);
    const grant=issued[0];
    if(issued.length!==1||grant.grant_digest!==approvalSha256||!iso.test(grant.expires_at)||grant.expires_at>cutoff)fail('READBACK_REQUIRED');
    await preflightWrite();
    if(!inMonth()||Date.now()>=Date.parse(grant.expires_at))fail('NOT_READY');
    try{
      await admin({action:'RUN_SCOPED_STAGE',stage:'C_PARK_ADOPT',mode:'RUN',jobId:cJobId,
        selection:{roundId,fingerprint,jobId:cJobId,grantDigest:approvalSha256,externalFenceDigest:fence,
          bProofDigest:bPin,cParkReceiptDigest:parkPin}});
    }catch{/* Only the original applied lease resolves the acknowledgement. */}
    const retained=await read();
    if(retained?.row.grant_digest!==approvalSha256||retained.row.worker_version!==version||retained.row.writer_digest!==writer||
      retained.row.external_fence_digest!==fence)fail('READBACK_REQUIRED');
    return retained.output;
  }catch{
    fail('READBACK_REQUIRED');
  }
}
