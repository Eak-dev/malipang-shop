import {roundEvidenceDb} from './prod-issue348-round-db.mjs';
import {createHash} from 'node:crypto';
import identity from '../dist/admin/serial-pilot-identity.js';
import admission from '../dist/sheets/release-c-final-admission.js';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

export const cFinalAdmissionPhases=['C_FINAL_ADMISSION_READ','C_PREPARE_FINAL_ADMISSION','C_FINAL_ADMISSION'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const month="strftime('%Y-%m','now','+7 hours')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_final_admission_integrity)';
const fail=code=>{throw Error('ISSUE348_C_FINAL_ADMISSION_'+code);};

export async function runCFinalAdmission(ctx,round){
  const {phase,sha,version,databaseId,env,d1,admin,verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt}=ctx;
  const {round_id:roundId,spreadsheet_id:book}=round;
  const readOnly=phase==='C_FINAL_ADMISSION_READ',pin=env.ROUND_C_FINAL_CURSOR_SHA256;
  if(!cFinalAdmissionPhases.includes(phase))fail('UNSUPPORTED');
  if((!readOnly||pin)&&!digest.test(pin))fail('CURSOR_PIN_REQUIRED');
  const index=env.ROUND_C_DETAIL_STAGE_INDEX??'1';
  if(!/^[1-9][0-9]{0,2}$/.test(index)||Number(index)>500)fail('STAGE_REQUIRED');
  const fingerprint=env.ORIGIN_FINGERPRINT,fence=env.ORIGIN_FENCE_SHA256;
  const pins=[roundId,book,fingerprint];
  const data=await d1(`SELECT p.* FROM serial_pilot_release_c_detail_transition p
    WHERE p.round_id=? AND p.spreadsheet_id=? AND p.incident_fingerprint=? AND ${integrity} LIMIT 2`,pins);
  if(!data.length&&readOnly){
    if((await d1('SELECT 1 AS ok FROM serial_pilot_release_c_final_admissions WHERE round_id=?',[roundId])).length)
      fail('READBACK_REQUIRED');
    return {status:'C_FINAL_ADMISSION_NOT_OBSERVED'};
  }
  const p=data[0];
  if(data.length!==1||!identity.isPilotJobId(p.c_job_id,false)||!Number.isSafeInteger(p.item_count)||p.item_count<0||
    p.item_count>500||!digest.test(p.detail_fence)||!digest.test(p.receipt_digest)||!digest.test(p.plan_digest))fail('READBACK_REQUIRED');
  const {c_job_id:cJobId,receipt_digest:receipt,plan_digest:plan,item_count:count,detail_fence:original}=p;
  if(Number(index)!==Math.max(1,count))fail('STAGE_REQUIRED');
  const predecessor=count?'DETAIL':'EMPTY_DETAIL';
  const view=count===0?'empty':count===1?'detail':'recurring';
  const db=roundEvidenceDb(ctx);
  const origin=async(request,live)=>{
    const guard=await admission.loadCFinalAdmissionOrigin(db,book,request,live);
    if(!guard)fail('ORIGIN_REQUIRED');
    if(guard.args.length>100)fail('ORIGIN_LIMIT');
    const evidence=await d1(guard.sql,guard.args);
    if(evidence.length!==1||evidence[0].ok!==1)fail('ORIGIN_REQUIRED');
    return guard;
  };
  const summary={cJobSha256:hash(cJobId),cFinalItemCount:count};
  const read=async expected=>{
    const records=await d1(`SELECT a.round_id,a.grant_digest,a.admission_token,a.recorded_at,a.scope_witness,
        a.manifest_digest,a.provider_digest,a.admission_digest,g.c_job_id,g.predecessor,g.cursor_digest,g.plan_digest,g.receipt_digest,
        g.external_fence_digest,g.operation_token,g.lease_token,g.approved_at,g.expires_at,g.revoked_at,g.worker_version,g.reader_digest FROM serial_pilot_release_c_final_admissions a
      JOIN serial_pilot_release_c_final_admission_grants g ON g.round_id=a.round_id AND g.grant_digest=a.grant_digest
      WHERE a.round_id=? AND g.spreadsheet_id=? AND ${integrity} LIMIT 2`,[roundId,book]);
    if(!records.length){
      if((await d1('SELECT 1 AS ok FROM serial_pilot_release_c_final_admissions WHERE round_id=?',[roundId])).length)
        fail('READBACK_REQUIRED');
      return null;
    }
    const r=records[0];
    if(records.length!==1||r.c_job_id!==cJobId||r.predecessor!==predecessor||r.plan_digest!==plan||r.receipt_digest!==receipt||
      r.external_fence_digest!==original||!digest.test(r.cursor_digest)||!digest.test(r.grant_digest)||!digest.test(r.provider_digest)||
      !identity.pilotUuid.test(r.admission_token)||!identity.pilotUuid.test(r.operation_token)||!identity.pilotUuid.test(r.lease_token)||
      ![r.approved_at,r.recorded_at,r.expires_at].every(value=>Number.isFinite(Date.parse(value)))||
      r.approved_at>r.recorded_at||r.expires_at<=r.recorded_at||(r.revoked_at!==null&&r.revoked_at<r.recorded_at)||
      !digest.test(r.manifest_digest)||(pin&&pin!==r.cursor_digest)||
      (expected&&(r.grant_digest!==expected.grant||r.reader_digest!==expected.reader||r.worker_version!==version)))
      fail('READBACK_REQUIRED');
    // A full manifest can exceed one D1 HTTP response. Hash the retained
    // projection fragments locally without printing any business fields.
    const manifest=createHash('sha256');
    const chunks=await d1(`SELECT length(projection_manifest) AS n FROM serial_pilot_release_c_final_admissions
      WHERE round_id=? AND grant_digest=? AND admission_digest=?`,[roundId,r.grant_digest,r.admission_digest]);
    const length=chunks[0]?.n;
    if(chunks.length!==1||!Number.isSafeInteger(length)||length<2||length>524288)fail('READBACK_REQUIRED');
    for(let start=1;start<=length;start+=32768){
      const part=await d1(`SELECT substr(projection_manifest,?,32768) AS fragment FROM serial_pilot_release_c_final_admissions
        WHERE round_id=? AND grant_digest=? AND admission_digest=?`,[start,roundId,r.grant_digest,r.admission_digest]);
      if(part.length!==1||typeof part[0].fragment!=='string'||[...part[0].fragment].length!==Math.min(32768,length-start+1))fail('READBACK_REQUIRED');
      manifest.update(part[0].fragment);
    }
    if(manifest.digest('hex')!==r.manifest_digest)fail('READBACK_REQUIRED');
    const request={roundId,cJobId,predecessor,cursorDigest:r.cursor_digest,planDigest:plan,receiptDigest:receipt,
      operationToken:r.operation_token,leaseToken:r.lease_token,grantDigest:r.grant_digest,externalFenceDigest:original};
    const key=[roundId,cJobId,predecessor,r.cursor_digest,plan,receipt,r.operation_token,r.lease_token,r.grant_digest,original];
    if(await admission.releaseCFinalAdmissionDigest(book,key,r)!==r.admission_digest)fail('READBACK_REQUIRED');
    await origin(request,false);
    return {status:'C_FINAL_ADMISSION_RECORDED',...summary,cFinalAdmissionSha256:r.admission_digest};
  };
  if(!readOnly&&fence!==original)fail('FENCE_DRIFT');
  const prior=await read();
  if(prior||readOnly)return prior??{status:'C_FINAL_ADMISSION_NOT_OBSERVED',...summary};
  const rows=await d1(`SELECT * FROM serial_pilot_release_c_final_${view}_predecessor
    WHERE round_id=? AND spreadsheet_id=? AND incident_fingerprint=? AND posting_month=${month}
      AND lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now','+30 seconds') AND ${integrity} LIMIT 2`,pins);
  const h=rows[0];
  if(rows.length!==1||h.c_job_id!==cJobId||h.receipt_digest!==receipt||h.plan_digest!==plan||h.item_count!==count||
    h.plan_json!==p.plan_json||h.c_epoch_id!==p.c_epoch_id||h.c_source_digest!==p.c_source_digest||
    h.c_source_revision!==p.c_source_revision)fail('NOT_READY');
  if(h.cursor_digest!==pin)fail('CURSOR_DRIFT');
  const {operation_token:operation,lease_token:lease}=h;
  const selection=grantDigest=>({roundId,cJobId,predecessor,cursorDigest:pin,planDigest:plan,receiptDigest:receipt,
    operationToken:operation,leaseToken:lease,grantDigest,externalFenceDigest:fence});
  const guard=await origin(selection('0'.repeat(64)),true);
  if(guard.args.length>=100)fail('ORIGIN_LIMIT');
  const [last]=await d1(`SELECT grant_digest,CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED'
    WHEN expires_at>${now} THEN 'PENDING' ELSE 'EXPIRED' END AS state FROM serial_pilot_release_c_final_admission_grants
    WHERE round_id=? ORDER BY rowid DESC LIMIT 1`,[roundId]);
  if(last&&(!digest.test(last.grant_digest)||!['PENDING','EXPIRED','REVOKED'].includes(last.state)))fail('READBACK_REQUIRED');
  if(last?.state==='PENDING')return {status:'C_FINAL_ADMISSION_APPROVAL_PENDING',...summary};
  await verifyProfile(version,{ISSUE348_ROUND_C_FINAL_ADMISSION_ENABLED:'true',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  const scope=await getScope(),workbook=hash(book),reader=scope.cFinalAdmissionReaderSha256;
  if(scope.workbookSha256!==workbook||scope.writerSha256!==env.ORIGIN_WRITER_SHA256||!digest.test(reader))fail('SCOPE_DRIFT');
  const previous=last?.grant_digest??'';
  const approvalSha256=hash(JSON.stringify(['MP348_C_FINAL_ADMISSION_APPROVAL_V1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbook,env.ORIGIN_WRITER_SHA256,fence,
    fingerprint,env.ROUND_ID_SHA256,hash(cJobId),receipt,plan,count,operation,lease,predecessor,pin,h.ready_at,
    h.ready_status,h.ready_stamp,h.pause_stamp,h.claim_updated_at,h.admitted_at,h.lease_until,h.pacing_total_admissions,
    h.posting_month,h.c_epoch_id,h.c_source_revision,h.c_source_digest,reader,previous]));
  if(phase==='C_PREPARE_FINAL_ADMISSION')return {status:'C_FINAL_ADMISSION_PREPARED',...summary,approvalSha256};
  await requireOwnerApproval('Approved #348 C FINAL admission SHA-256: '+approvalSha256);
  await preflightWrite();
  if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  const cutoff=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  const grantPins=JSON.stringify([approvalSha256,roundId,book,cJobId,predecessor,pin,plan,receipt,
    operation,lease,version,reader,fence,cutoff,h.lease_until,previous,h.posting_month]);
  try{
    const issued=await d1(`INSERT INTO serial_pilot_release_c_final_admission_grants
      (grant_digest,round_id,spreadsheet_id,c_job_id,predecessor,cursor_digest,plan_digest,receipt_digest,
       operation_token,lease_token,worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
      WITH lineage AS MATERIALIZED (${guard.sql}), approval AS MATERIALIZED (SELECT ? AS j)
      SELECT j->>0,j->>1,j->>2,j->>3,j->>4,j->>5,j->>6,j->>7,j->>8,j->>9,j->>10,j->>11,j->>12,
        ${now},min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'),j->>13,j->>14)
      FROM approval CROSS JOIN lineage WHERE ok=1 AND ${now}<(j->>13) AND ${month}=(j->>16)
        AND COALESCE((SELECT grant_digest FROM serial_pilot_release_c_final_admission_grants
          WHERE round_id=(j->>1) ORDER BY rowid DESC LIMIT 1),'')=(j->>15)
      RETURNING grant_digest,expires_at`,[...guard.args,grantPins]);
    const expires=Date.parse(issued[0]?.expires_at);
    if(issued.length!==1||issued[0].grant_digest!==approvalSha256||!Number.isFinite(expires)||expires>Date.parse(cutoff))fail('READBACK_REQUIRED');
    await preflightWrite();
    if(!historicalBackupFresh(backupCreatedAt)||Date.now()>=expires||
      new Date(Date.now()+7*3600000).toISOString().slice(0,7)!==h.posting_month)fail('NOT_READY');
    await admin({action:'RUN_SCOPED_STAGE',stage:'C_FINAL_ADMIT',mode:'RUN',jobId:cJobId,selection:selection(approvalSha256)});
  }catch{/* Resolve an ambiguous reply only through the original 0116 evidence. */}
  const recorded=await read({grant:approvalSha256,reader});
  if(!recorded)fail('READBACK_REQUIRED');
  return recorded;
}
