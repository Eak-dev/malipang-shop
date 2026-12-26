import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import daily from '../dist/sheets/release-b-daily-proof.js';
import finalClose from '../dist/sheets/release-b-final-close.js';
import finalProof from '../dist/sheets/release-b-final-proof.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const bFinalClosePhases=[
  'B_FINAL_CLOSE_READ','B_PREPARE_FINAL_CLOSE_DISPATCH','B_FINAL_CLOSE_DISPATCH',
  'B_PREPARE_FINAL_CLOSE_OBSERVE','B_FINAL_CLOSE_OBSERVE',
];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const iso=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const monthSql="strftime('%Y-%m','now','+7 hours')";
const labels=['พร้อมแก้ไข','พร้อมแก้ไข • มีรายการรอตรวจ'];
const fail=code=>{throw Error('ISSUE348_B_FINAL_CLOSE_'+code);};
const protectedLineage=`EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_dispatches b WHERE b.round_id=p.round_id AND ${daily.protectedBDailySpend})`;
const inWindow=(at,approved,expires,revoked)=>iso.test(at)&&iso.test(approved)&&iso.test(expires)&&
  approved<=at&&at<expires&&(revoked===null||iso.test(revoked)&&at<=revoked);

export async function runBFinalClose(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fingerprint=env.ORIGIN_FINGERPRINT,fence=env.ORIGIN_FENCE_SHA256,pin=env.ROUND_B_FINAL_PROOF_SHA256;
  if((phase!=='B_FINAL_CLOSE_READ'||pin)&&!digest.test(pin))fail('PROOF_PIN_REQUIRED');
  const mode=phase.endsWith('OBSERVE')?'OBSERVE':'DISPATCH';
  const scope=[roundId,book,fingerprint];
  const choice=(p,grantDigest,externalFenceDigest)=>({roundId,fingerprint,jobId:p.job_id,operationToken:p.operation_token,
    leaseToken:p.lease_token,admissionToken:p.admission_token,planDigest:p.plan_digest,pauseDigest:p.pause_digest,
    proofSealToken:p.seal_token,proofDigest:p.proof_digest,grantDigest,externalFenceDigest});

  const read=async()=>{
    const installed=await d1(`SELECT 1 AS ok WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_integrity)
      AND EXISTS(SELECT 1 FROM issue348_b_daily_dispatch_approval_integrity)`);
    if(installed.length!==1||installed[0].ok!==1)fail('READBACK_REQUIRED');
    const rows=await d1(`SELECT p.*,p.posting_month=${monthSql} AS current_month,p.lease_until>${now} AS lease_live
      FROM serial_pilot_release_b_final_proof_lineage p
      WHERE p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=? AND ${protectedLineage} LIMIT 2`,scope);
    const p=rows[0];
    if(!p)return {output:{status:'B_FINAL_CLOSE_NOT_OBSERVED'}};
    const {job_id:jobId,operation_token:operation,lease_token:lease,admission_token:admission,seal_token:seal,
      owner_grant_digest:owner,proof_digest:proof,stage_index:stage,item_count:itemCount}=p;
    if(rows.length!==1||!identity.isPilotJobId(jobId,false)||
      ![operation,lease,admission,seal].every(value=>identity.pilotUuid.test(value))||
      ![owner,proof,p.plan_digest,p.pause_digest,p.source_digest,p.manifest_digest,p.provider_digest,
        p.final_proof_grant_digest,p.final_proof_fence].every(value=>digest.test(value))||
      !iso.test(p.lease_until)||!iso.test(p.final_verified_at)||![0,1].includes(p.current_month)||![0,1].includes(p.lease_live)||
      !Number.isSafeInteger(p.source_revision)||!Number.isInteger(itemCount)||itemCount<0||itemCount>500||stage!==itemCount+1)fail('READBACK_REQUIRED');
    if(pin&&pin!==proof)fail('PROOF_DRIFT');
    const originalProof=choice(p,p.final_proof_grant_digest,p.final_proof_fence);
    if(!await finalProof.verifyReleaseBFinalProofEvidence(book,originalProof,p))fail('READBACK_REQUIRED');
    const summary={jobSha256:hash(jobId),itemCount};
    const observed=await d1(`SELECT p.* FROM serial_pilot_release_b_final_close_lineage p
      WHERE p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=? AND p.operation_token=? AND p.proof_digest=? LIMIT 2`,
    [...scope,operation,proof]);
    if(observed.length){
      const row=observed[0];
      if(observed.length!==1||row.close_observer_fence!==p.final_proof_fence||row.close_dispatch_fence!==p.final_proof_fence||
        ![row.close_digest,row.close_observer_grant_digest].every(value=>digest.test(value))||
        ![row.close_observer_worker,row.close_token].every(value=>identity.pilotUuid.test(value))||
        !await finalClose.verifyReleaseBFinalCloseEvidence(book,originalProof,row))fail('READBACK_REQUIRED');
      return {p,row,output:{status:'B_FINAL_CLOSE_RECORDED',...summary,bFinalCloseSha256:row.close_digest}};
    }

    const attempts=await d1(`SELECT a.attempt_token,a.ready_status,a.ready_stamp,a.request_body,a.request_digest,a.prepared_at,
        g.approved_at AS writer_approved,g.expires_at AS writer_expires,g.revoked_at AS writer_revoked,s.dispatch_token,s.started_at,
        r.close_digest AS unapplied_close
      FROM serial_pilot_release_b_final_close_attempts a
      LEFT JOIN serial_pilot_release_b_final_close_grants g ON g.grant_digest=a.grant_digest AND g.mode='DISPATCH'
        AND g.operation_token=a.operation_token AND g.round_id=a.round_id AND g.stage_index=a.stage_index AND g.owner_grant_digest=?
        AND g.lease_token=? AND g.admission_token=? AND g.final_seal_token=? AND g.final_proof_digest=? AND g.plan_digest=?
        AND g.pause_digest=? AND g.external_fence_digest=? AND g.expires_at<=?
      LEFT JOIN serial_pilot_release_b_final_close_spends s ON s.operation_token=a.operation_token
        AND s.attempt_token=a.attempt_token AND s.request_digest=a.request_digest
      LEFT JOIN serial_pilot_release_b_final_closes r ON r.operation_token=a.operation_token
      WHERE a.operation_token=? AND a.round_id=? AND a.stage_index=CAST(? AS INTEGER) LIMIT 2`,
    [owner,lease,admission,seal,proof,p.plan_digest,p.pause_digest,p.final_proof_fence,p.lease_until,operation,roundId,stage]);
    const attempt=attempts[0];
    if(attempts.length>1)fail('READBACK_REQUIRED');
    if(attempt&&(attempt.unapplied_close!==null||!identity.pilotUuid.test(attempt.attempt_token)||
      !labels.includes(attempt.ready_status)||!inWindow(attempt.prepared_at,attempt.writer_approved,attempt.writer_expires,attempt.writer_revoked)||
      p.final_verified_at>attempt.writer_approved||
      (attempt.dispatch_token!==null&&(!identity.pilotUuid.test(attempt.dispatch_token)||attempt.started_at<attempt.prepared_at||
        !inWindow(attempt.started_at,attempt.writer_approved,attempt.writer_expires,attempt.writer_revoked)))||
      !await finalClose.matchesReleaseBFinalCloseRequest(book,originalProof,p,attempt)))fail('READBACK_REQUIRED');
    let status='B_FINAL_CLOSE_NOT_OBSERVED';
    if(p.current_month===0)status='B_FINAL_CLOSE_HISTORICAL_RECONCILE';
    else if(attempt?.dispatch_token)status='B_FINAL_CLOSE_NEEDS_OBSERVATION';
    else if(attempt)status='B_FINAL_CLOSE_PREPARATION_RECORDED';
    else if(p.lease_live===0)status='B_FINAL_CLOSE_LEASE_EXPIRED_RECONCILE';
    return {p,attempt,output:{status,...summary}};
  };

  const {p,attempt,output}=await read();
  if(phase==='B_FINAL_CLOSE_READ'||!p||
    output.status!==(mode==='DISPATCH'?'B_FINAL_CLOSE_NOT_OBSERVED':'B_FINAL_CLOSE_NEEDS_OBSERVATION'))return output;
  if(p.final_proof_fence!==fence)fail('FENCE_DRIFT');
  const {operation_token:operation,lease_token:lease,lease_until:leaseUntil,posting_month:month,owner_grant_digest:owner,
    admission_token:admission,seal_token:seal,plan_digest:plan,pause_digest:pause,final_proof_grant_digest:proofGrant,
    final_verified_at:proofTime,job_id:jobId,stage_index:stage}=p;
  const inMonth=()=>new Date(Date.now()+7*60*60*1000).toISOString().slice(0,7)===month;
  const live=async()=>{
    const rows=await d1(`SELECT p.next_ready_status FROM serial_pilot_release_b_final_close_scope p
      WHERE p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=? AND p.job_id=? AND p.operation_token=?
        AND p.stage_index=CAST(? AS INTEGER) AND p.lease_token=? AND p.lease_until=? AND p.admission_token=? AND p.owner_grant_digest=?
        AND p.seal_token=? AND p.proof_digest=? AND p.final_proof_grant_digest=? AND p.final_proof_fence=? AND p.final_verified_at=?
        AND p.plan_digest=? AND p.pause_digest=? AND p.source_revision=CAST(? AS INTEGER) AND p.source_digest=?
        AND (?='OBSERVE' OR p.lease_until>${now}) LIMIT 2`,[...scope,jobId,operation,stage,lease,leaseUntil,admission,owner,
      seal,pin,proofGrant,fence,proofTime,plan,pause,p.source_revision,p.source_digest,mode]);
    return rows.length===1&&labels.includes(rows[0].next_ready_status)&&inMonth()&&
      (mode==='OBSERVE'||Date.now()<Date.parse(leaseUntil))?rows[0].next_ready_status:null;
  };
  const label=await live();
  if(!label||(attempt&&attempt.ready_status!==label))fail('NOT_READY');
  const [prior]=await d1(`SELECT grant_digest,CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED'
    WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END AS state
    FROM serial_pilot_release_b_final_close_grants WHERE operation_token=? ORDER BY rowid DESC LIMIT 1`,[operation]);
  if(prior&&(!digest.test(prior.grant_digest)||!['PENDING','REVOKED','EXPIRED'].includes(prior.state)))fail('READBACK_REQUIRED');
  if(prior?.state==='PENDING')return {...output,status:'B_FINAL_CLOSE_APPROVAL_PENDING'};
  await verifyProfile(version,{ISSUE348_ROUND_B_FINAL_CLOSE_ENABLED:'true',ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const attested=await getScope(),bookSha256=hash(book),reader=mode==='OBSERVE'?attested.bFinalCloseObserveReaderSha256:attested.bFinalCloseDispatchReaderSha256;
  if(attested.workbookSha256!==bookSha256||attested.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(reader))fail('SCOPE_DRIFT');
  const priorDigest=prior?.grant_digest??'';
  const token=attempt?.attempt_token??null,dispatch=attempt?.dispatch_token??null,request=attempt?.request_digest??null;
  const approvalSha256=hash(JSON.stringify(['malipang-348-b-final-close-approval-v1',mode,sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,bookSha256,env.ORIGIN_WRITER_SHA256,fence,fingerprint,
    env.ROUND_ID_SHA256,output.jobSha256,output.itemCount,stage,admission,seal,pin,proofGrant,proofTime,owner,operation,lease,leaseUntil,
    p.source_revision,p.source_digest,plan,pause,token,dispatch,request,reader,priorDigest]));
  if(phase.startsWith('B_PREPARE_'))return {...output,status:'B_FINAL_CLOSE_PREPARED',approvalSha256};
  await requireOwnerApproval('Approved #348 B FINAL CLOSE '+mode+' SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  try{
    if(await live()!==label)fail('NOT_READY');
    const issued=await d1(`INSERT INTO serial_pilot_release_b_final_close_grants
      (grant_digest,round_id,owner_grant_digest,stage_index,operation_token,lease_token,admission_token,final_seal_token,
       final_proof_digest,pause_digest,plan_digest,worker_version,reader_digest,external_fence_digest,mode,observer_attempt_token,approved_at,expires_at)
      SELECT ?,p.round_id,g.owner_grant_digest,a.stage_index,p.operation_token,a.lease_token,p.admission_token,p.seal_token,
        p.proof_digest,p.pause_digest,a.plan_digest,?,?,?,?,NULLIF(?,''),${now},
        min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 minutes'),?,CASE WHEN ?='DISPATCH' THEN a.lease_until ELSE ? END)
      FROM serial_pilot_release_b_final_proofs p JOIN serial_pilot_release_b_final_admissions a
        ON a.round_id=p.round_id AND a.operation_token=p.operation_token AND a.admission_token=p.admission_token
      JOIN serial_pilot_release_b_final_admission_grants g ON g.grant_digest=a.grant_digest AND g.round_id=a.round_id
      WHERE p.round_id=? AND p.operation_token=? AND p.admission_token=? AND a.stage_index=CAST(? AS INTEGER)
        AND g.owner_grant_digest=? AND a.lease_token=? AND a.lease_until=? AND a.plan_digest=?
        AND p.seal_token=? AND p.proof_digest=? AND p.grant_digest=? AND p.pause_digest=? AND p.verified_at=?
        AND ${protectedLineage} AND ${now}<? AND ${monthSql}=? AND (?='OBSERVE' OR a.lease_until>${now})
        AND COALESCE((SELECT grant_digest FROM serial_pilot_release_b_final_close_grants WHERE operation_token=p.operation_token
          ORDER BY rowid DESC LIMIT 1),'')=?
        AND (?='DISPATCH' OR EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_spends s
          WHERE s.operation_token=p.operation_token AND s.attempt_token=? AND s.dispatch_token=? AND s.request_digest=?))
      RETURNING grant_digest,expires_at`,[approvalSha256,version,reader,fence,mode,token??'',cutoff,mode,cutoff,
      roundId,operation,admission,stage,owner,lease,leaseUntil,plan,seal,pin,proofGrant,pause,proofTime,cutoff,month,mode,
      priorDigest,mode,token??'',dispatch??'',request??'']);
    const grant=issued[0];
    if(issued.length!==1||grant.grant_digest!==approvalSha256||!iso.test(grant.expires_at)||grant.expires_at>cutoff||
      (mode==='DISPATCH'&&grant.expires_at>leaseUntil))fail('READBACK_REQUIRED');
    const expires=Date.parse(grant.expires_at);
    await preflightWrite();
    if(await live()!==label||Date.now()>=expires)fail('NOT_READY');
    let reply;
    try{reply=await admin({action:'RUN_SCOPED_STAGE',stage:'B_FINAL_CLOSE',mode,jobId,selection:choice(p,approvalSha256,fence)});}
    catch{/* The exact applied receipt can resolve a missing Worker acknowledgement. */}
    const retained=await read();
    if(!retained.p||retained.p.operation_token!==operation||retained.p.job_id!==jobId||retained.p.proof_digest!==pin||
      retained.p.seal_token!==seal||retained.p.lease_token!==lease)fail('READBACK_REQUIRED');
    if(retained.row){
      const row=retained.row;
      if(mode!=='OBSERVE'||row.close_observer_grant_digest!==approvalSha256||row.close_observer_fence!==fence||
        row.close_observer_worker!==version||row.ready_attempt_token!==token||row.ready_dispatch_token!==dispatch||
        row.ready_request_digest!==request)fail('READBACK_REQUIRED');
      return retained.output;
    }
    if(!reply?.ok||reply.body.servedVersion!==version||reply.body.outcome!=='RECONCILE')fail('READBACK_REQUIRED');
    if(mode==='DISPATCH'&&inMonth()&&Date.now()<expires){
      await preflightWrite();
      const retired=await d1(`UPDATE serial_pilot_release_b_final_close_grants SET revoked_at=${now}
        WHERE grant_digest=? AND operation_token=? AND worker_version=? AND mode='DISPATCH' AND final_proof_digest=?
          AND revoked_at IS NULL AND expires_at>${now} AND ${monthSql}=? RETURNING grant_digest`,
      [approvalSha256,operation,version,pin,month]);
      if(retired.length!==1||retired[0].grant_digest!==approvalSha256)fail('READBACK_REQUIRED');
    }
    return retained.output;
  }catch{
    fail('READBACK_REQUIRED');
  }
}
