import {roundEvidenceDb} from './prod-issue348-round-db.mjs';
import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import notice from '../dist/sheets/release-c-final-notice.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

const steps=['PAUSE','READY'];
export const cFinalNoticePhases=steps.flatMap(part=>[
  'C_FINAL_'+part+'_READ','C_PREPARE_FINAL_'+part+'_DISPATCH','C_FINAL_'+part+'_DISPATCH',
  'C_PREPARE_FINAL_'+part+'_OBSERVE','C_FINAL_'+part+'_OBSERVE']);
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const month="strftime('%Y-%m','now','+7 hours')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_integrity)';
const fail=code=>{throw Error('ISSUE348_C_FINAL_NOTICE_'+code);};

export async function runCFinalNotice(ctx,round){
  const {phase,version,env,sha,databaseId,d1,getScope,verifyProfile,requireOwnerApproval,preflightWrite,backupCreatedAt,admin}=ctx;
  if(!cFinalNoticePhases.includes(phase))fail('UNSUPPORTED');
  const step=phase.includes('_PAUSE_')?'PAUSE':'READY',mode=phase.endsWith('_OBSERVE')?'OBSERVE':'DISPATCH';
  const reading=phase.endsWith('_READ'),prefix='C_FINAL_'+step+'_',pin=env.ROUND_C_FINAL_ADMISSION_SHA256;
  const priorPin=env.ROUND_C_FINAL_PRIOR_SHA256,fence=env.ORIGIN_FENCE_SHA256;
  if((!reading||pin)&&!digest.test(pin)||step==='READY'&&(!reading||priorPin)&&!digest.test(priorPin))fail('PIN_REQUIRED');
  const {round_id:roundId,spreadsheet_id:book}=round;
  const fingerprint=env.ORIGIN_FINGERPRINT;
  const rows=await d1(`SELECT a.admission_token,a.admission_digest,a.manifest_digest,a.provider_digest,a.scope_witness,a.recorded_at,
    g.c_job_id,g.operation_token,g.lease_token,g.external_fence_digest,g.grant_digest,b.posting_month,b.incident_fingerprint,
    b.posting_month=${month} AS same_month
    FROM serial_pilot_release_c_final_admissions a
    JOIN serial_pilot_release_c_final_admission_grants g ON g.round_id=a.round_id AND g.grant_digest=a.grant_digest
    JOIN serial_pilot_release_b_reservations b ON b.round_id=a.round_id AND b.spreadsheet_id=g.spreadsheet_id
    WHERE a.round_id=? AND b.spreadsheet_id=? AND b.incident_fingerprint=? AND ${integrity} LIMIT 2`,[roundId,book,fingerprint]);
  const missing={status:prefix+'NOT_OBSERVED'};
  if(reading&&!rows.length){
    if((await d1('SELECT 1 AS ok FROM serial_pilot_release_c_final_admissions WHERE round_id=?',[roundId])).length)fail('READBACK_REQUIRED');
    return missing;
  }
  const p=rows[0];
  if(rows.length!==1||!identity.isPilotJobId(p.c_job_id,false)||![p.grant_digest,p.admission_digest,p.external_fence_digest,
    p.manifest_digest,p.provider_digest].every(value=>digest.test(value))||
    ![p.admission_token,p.operation_token,p.lease_token].every(value=>identity.pilotUuid.test(value)))fail('READBACK_REQUIRED');
  if(pin&&pin!==p.admission_digest)fail('PIN_DRIFT');
  if(!reading&&fence!==p.external_fence_digest)fail('FENCE_DRIFT');
  const {admission_token:admissionToken,admission_digest:admissionDigest,c_job_id:cJobId,operation_token:operationToken,
    lease_token:leaseToken,external_fence_digest:original}=p;
  const request={roundId,cJobId,admissionToken,admissionDigest,operationToken,leaseToken,externalFenceDigest:original};
  const summary={cJobSha256:hash(cJobId),cFinalAdmissionSha256:admissionDigest};
  const db=roundEvidenceDb(ctx);
  const authority=async(live,part)=>{
    const guard=await notice.loadCFinalNoticeOrigin(db,book,{...request,phase:part},live);
    if(!guard||guard.args.length>100)fail('ORIGIN_REQUIRED');
    const checked=await d1(guard.sql,guard.args);
    if(checked.length!==1||checked[0].ok!==1)fail('ORIGIN_REQUIRED');
    return guard;
  };
  const read=async(part,expected)=>{
    const prior=await d1(`SELECT a.*,s.dispatch_token,s.started_at,o.observation_digest,g.external_fence_digest,g.worker_version,
        g.reader_digest,g.approved_at,g.expires_at,g.revoked_at
      FROM serial_pilot_release_c_final_notice_attempts a
      JOIN serial_pilot_release_c_final_notice_grants g ON g.grant_digest=a.grant_digest AND g.phase=a.phase AND g.round_id=a.round_id
        AND g.admission_digest=? AND g.admission_token=? AND g.mode='DISPATCH'
      LEFT JOIN serial_pilot_release_c_final_notice_spends s ON s.attempt_token=a.attempt_token AND s.request_digest=a.request_digest
      LEFT JOIN serial_pilot_release_c_final_notice_observations o ON o.round_id=a.round_id AND o.phase=a.phase
      WHERE a.round_id=? AND a.phase=? AND ${integrity} LIMIT 2`,[admissionDigest,admissionToken,roundId,part]);
    const label='C_FINAL_'+part+'_',a=prior[0];
    if(!prior.length){
      if((await d1('SELECT 1 AS ok FROM serial_pilot_release_c_final_notice_attempts WHERE round_id=? AND phase=?',[roundId,part])).length)
        fail('READBACK_REQUIRED');
      return {summary:{status:label+'NOT_OBSERVED',...summary}};
    }
    const key=[roundId,cJobId,admissionToken,admissionDigest,operationToken,leaseToken,part];
    if(prior.length!==1||!identity.pilotUuid.test(a.attempt_token)||!digest.test(a.grant_digest)||a.external_fence_digest!==original||
      a.approved_at>a.prepared_at||a.expires_at<=a.prepared_at||(a.revoked_at!==null&&a.revoked_at<a.prepared_at)||
      typeof a.request_body!=='string'||await notice.releaseCFinalNoticeRequestDigest(book,key,a.attempt_token,a.grant_digest,a.request_body)!==a.request_digest||
      (expected?.mode==='DISPATCH'&&(a.grant_digest!==expected.grant||a.worker_version!==version||a.reader_digest!==expected.reader)))fail('READBACK_REQUIRED');
    if(!a.dispatch_token){
      if(a.observation_digest)fail('READBACK_REQUIRED');
      return {attempt:a,summary:{status:label+'PREPARATION_HELD',...summary}};
    }
    if(!identity.pilotUuid.test(a.dispatch_token)||a.started_at<a.prepared_at||a.started_at>=a.expires_at||
      (a.revoked_at!==null&&a.started_at>a.revoked_at))fail('READBACK_REQUIRED');
    if(!a.observation_digest)return {attempt:a,summary:{status:label+'NEEDS_OBSERVATION',...summary}};
    const receipts=await d1(`SELECT r.* FROM serial_pilot_release_c_final_notice_receipts r
      WHERE r.round_id=? AND r.spreadsheet_id=? AND r.phase=? AND r.admission_token=? AND r.admission_digest=?
        AND r.operation_token=? AND r.lease_token=? AND r.attempt_token=? AND r.dispatch_token=?
        AND r.request_digest=? AND r.observation_digest=? AND ${integrity}
        ${part==='READY'?`AND EXISTS(SELECT 1 FROM serial_pilot_release_c_final_close_integrity)
          AND EXISTS(SELECT 1 FROM serial_pilot_release_c_final_closed done WHERE done.round_id=r.round_id
            AND done.operation_token=r.operation_token AND done.observation_token=r.observation_token)`:''} LIMIT 2`,
      [roundId,book,part,admissionToken,admissionDigest,operationToken,leaseToken,a.attempt_token,a.dispatch_token,a.request_digest,a.observation_digest]);
    const r=receipts[0];
    if(receipts.length!==1||r.external_fence_digest!==original||r.c_job_id!==cJobId||r.scope_witness!==p.scope_witness||
      r.provider_digest!==p.provider_digest||r.manifest_digest!==p.manifest_digest||r.observation_grant_digest===a.grant_digest||
      !identity.pilotUuid.test(r.observation_token)||!identity.pilotUuid.test(r.worker_version)||!digest.test(r.reader_digest)||
      (expected&&(expected.mode!=='OBSERVE'||r.observation_grant_digest!==expected.grant||r.worker_version!==version||
        r.reader_digest!==expected.reader))||await notice.releaseCFinalNoticeObservationDigest(book,[...key,r.observation_grant_digest,original],
        r,r,r.worker_version,r.reader_digest,r.observation_token)!==r.observation_digest)fail('READBACK_REQUIRED');
    return {attempt:a,observation:r,summary:{status:label+'OBSERVED',...summary,cFinalObservationSha256:r.observation_digest}};
  };
  const prior=step==='READY'?await read('PAUSE'):null;
  if(prior&&(!prior.observation||(priorPin&&prior.observation.observation_digest!==priorPin)))fail('PRIOR_PIN_DRIFT');
  await authority(false,step);
  const previous=await read(step);
  if(reading||previous.observation||mode==='DISPATCH'&&previous.attempt)return previous.summary;
  if(mode==='OBSERVE'&&!previous.attempt?.dispatch_token)fail('SPEND_REQUIRED');
  if(p.same_month!==1)fail('MONTH_DRIFT');
  const guard=await authority(true,step);
  const scopes=await d1(`SELECT previous_status,previous_stamp,next_status,lease_until,prior_verified_at,plan_digest,admission_digest
    FROM serial_pilot_release_c_final_notice_phases WHERE round_id=? AND phase=? AND admission_digest=? LIMIT 2`,
    [roundId,step,admissionDigest]);
  const h=scopes[0];
  if(scopes.length!==1||!Number.isFinite(Date.parse(h.lease_until))||mode==='DISPATCH'&&Date.now()>=Date.parse(h.lease_until))fail('NOT_READY');
  const [last]=await d1(`SELECT grant_digest,CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED'
    WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END AS state FROM serial_pilot_release_c_final_notice_grants
    WHERE round_id=? ORDER BY rowid DESC LIMIT 1`,[roundId]);
  if(last&&(!digest.test(last.grant_digest)||!['PENDING','REVOKED','EXPIRED'].includes(last.state)))fail('READBACK_REQUIRED');
  if(last?.state==='PENDING')return {status:prefix+'APPROVAL_PENDING',...summary};
  await verifyProfile(version,{ISSUE348_ROUND_C_FINAL_NOTICE_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const scope=await getScope(),workbook=hash(book);
  const dispatchReader=scope['cFinalNotice'+step+'DispatchReaderSha256'];
  const observeReader=scope['cFinalNotice'+step+'ObserveReaderSha256'];
  const reader=mode==='DISPATCH'?dispatchReader:observeReader;
  if(scope.workbookSha256!==workbook||scope.writerSha256!==env.ORIGIN_WRITER_SHA256||
    ![dispatchReader,observeReader].every(key=>digest.test(key))||dispatchReader===observeReader)fail('SCOPE_DRIFT');
  const a=previous.attempt,attempt=a?.attempt_token??'',spent=a?.dispatch_token??'',body=a?.request_digest??'';
  const priorGrant=last?.grant_digest??'';
  const approvalSha256=hash(JSON.stringify(['MP348_C_FINAL_NOTICE_APPROVAL_V1',step,mode,sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbook,env.ORIGIN_WRITER_SHA256,fence,fingerprint,
    env.ROUND_ID_SHA256,summary.cJobSha256,admissionToken,admissionDigest,operationToken,leaseToken,p.scope_witness,p.manifest_digest,
    p.provider_digest,h.plan_digest,h.previous_status,h.previous_stamp,h.next_status,h.prior_verified_at,h.lease_until,p.posting_month,
    prior?.observation.observation_digest??'',attempt,spent,body,reader,priorGrant]));
  if(phase.startsWith('C_PREPARE_'))return {status:prefix+'PREPARED',...summary,approvalSha256};
  await requireOwnerApproval('Approved #348 C FINAL '+step+' '+mode+' SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  // Grant pin values share a single JSON binding, preserving D1's 100-parameter ceiling.
  const pins=JSON.stringify([approvalSha256,roundId,admissionToken,admissionDigest,step,mode,attempt,version,reader,fence,
    cutoff,h.lease_until,priorGrant,p.posting_month,body,spent]);
  if(guard.args.length>=100)fail('ORIGIN_LIMIT');
  const granted=await d1(`WITH lineage AS MATERIALIZED (${guard.sql}), pins AS MATERIALIZED (SELECT ? AS j)
    INSERT INTO serial_pilot_release_c_final_notice_grants
      (grant_digest,round_id,admission_token,admission_digest,phase,mode,observer_attempt_token,worker_version,reader_digest,
       external_fence_digest,approved_at,expires_at)
    SELECT j->>0,j->>1,j->>2,j->>3,j->>4,j->>5,nullif(j->>6,''),j->>7,j->>8,j->>9,${now},
      min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'),j->>10,CASE WHEN j->>5='DISPATCH' THEN j->>11 ELSE j->>10 END)
    FROM pins CROSS JOIN lineage WHERE ok=1 AND ${now}<(j->>10) AND ${month}=(j->>13)
      AND COALESCE((SELECT grant_digest FROM serial_pilot_release_c_final_notice_grants WHERE round_id=(j->>1)
        ORDER BY rowid DESC LIMIT 1),'')=(j->>12)
      AND ((j->>5)='DISPATCH' OR EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_spends spend
        WHERE spend.attempt_token=(j->>6) AND spend.request_digest=(j->>14) AND spend.dispatch_token=(j->>15)))
    RETURNING grant_digest,expires_at`,[...guard.args,pins]);
  const expires=Date.parse(granted[0]?.expires_at);
  if(granted.length!==1||granted[0].grant_digest!==approvalSha256||!Number.isFinite(expires)||expires>Date.parse(cutoff)||
    mode==='DISPATCH'&&expires>Date.parse(h.lease_until))fail('READBACK_REQUIRED');
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt)||Date.now()>=expires||
    new Date(Date.now()+7*3600000).toISOString().slice(0,7)!==p.posting_month)fail('NOT_READY');
  let reply;
  try{reply=await admin({action:'RUN_SCOPED_STAGE',stage:'C_FINAL_NOTICE',mode,jobId:cJobId,
    selection:{...request,phase:step,grantDigest:approvalSha256}});}
  catch{/* Never repeat a POST after a lost acknowledgement. */}
  const applied=await read(step,{grant:approvalSha256,mode,reader});
  if(applied.observation)return applied.summary;
  if(mode!=='DISPATCH'||applied.attempt?.grant_digest!==approvalSha256)fail('READBACK_REQUIRED');
  if(reply?.ok&&reply.body?.servedVersion===version&&reply.body.outcome==='RECONCILE'&&Date.now()<expires){
    await preflightWrite();
    const retired=await d1(`UPDATE serial_pilot_release_c_final_notice_grants SET revoked_at=${now}
      WHERE grant_digest=? AND round_id=? AND phase=? AND worker_version=? AND mode='DISPATCH' AND external_fence_digest=?
        AND revoked_at IS NULL AND expires_at>${now} AND ${month}=? RETURNING grant_digest`,
      [approvalSha256,roundId,step,version,fence,p.posting_month]);
    if(retired.length!==1||retired[0].grant_digest!==approvalSha256)fail('READBACK_REQUIRED');
  }
  return applied.summary;
}
