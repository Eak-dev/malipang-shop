// Only invoked after the shared main, Worker, ledger and (for RELEASE)
// Production Change, successful deployment and restore gates.
import {createHash,randomBytes,randomUUID} from 'node:crypto';
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const fail=code=>{throw Error('ISSUE348_END_NOTICE_'+code)};
export const endNoticePhases=['END_NOTICE_INSPECT','END_NOTICE_READBACK','END_NOTICE_RELEASE'];

export function endNoticeApproval(env){
 return hash(JSON.stringify(['end-notice-437-v1',env.EXPECTED_SHA,env.EXPECTED_WORKER_VERSION_SHA256,
  env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,env.ORIGIN_FINGERPRINT,
  env.ORIGIN_PREIMAGE_SHA256,env.ORIGIN_FENCE_SHA256]));
}

export async function runEndNotice({env,version,base,send,d1,verifyProfile,requireOwnerApproval,preflightWrite,backupCreatedAt}){
 const pin=env.ORIGIN_FINGERPRINT,proof=env.ORIGIN_PREIMAGE_SHA256;
 const phase=env.ORIGIN_PHASE;
 if(!endNoticePhases.includes(phase)||!digest.test(pin))fail('INVALID');
 await verifyProfile(version,{STABLE_PHASE1_ENABLED:'true',SHEETS_SYNC_ENABLED:'true',
   STABLE_SHEETS_PACING_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true',
   STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true'});
 const call=async body=>{
  const response=await send(base+'/admin/stable-sync/end-notice-437',{
   method:'POST',redirect:'error',signal:AbortSignal.timeout(125000),
   headers:{authorization:'Bearer '+env.MALIPANG_ADMIN_TOKEN,'content-type':'application/json',
    'x-malipang-expected-worker-version':version},body:JSON.stringify(body)});
  const value=await response.json();
  if(!response.ok||value.ok!==true||value.servedVersion!==version)fail('UNVERIFIED');
  return value;
 };
 const receipt=async()=>{
  const rows=await d1("SELECT reason FROM admin_audit WHERE id=? AND action='END_NOTICE_437_RELEASED'",['end-notice-437:'+pin]);
  if(rows.length===1&&rows[0].reason===pin)return true;
  if(rows.length)fail('RECEIPT_DRIFT');
  return false;
 };
 if(await receipt()){
  if((await call({action:'READBACK',pin})).outcome!=='RECEIPT')fail('RECEIPT_DRIFT');
  return {status:'END_NOTICE_RECEIPT'};
 }
 if(phase==='END_NOTICE_READBACK')return {status:'END_NOTICE_NO_RECEIPT'};
 if(phase==='END_NOTICE_INSPECT'){
  const value=await call({action:'INSPECT',pin});
  if(value.outcome!=='PROVED'||!digest.test(value.proof))fail('PROOF_UNVERIFIED');
  return {status:'END_NOTICE_PROVED',noticeProof:value.proof};
 }
 if(!digest.test(proof)||!digest.test(env.ORIGIN_FENCE_SHA256)||env.OWNER_SUPERVISING!=='true'||
    env.EXTERNAL_WRITERS_FENCED!=='true'||!Number.isFinite(backupCreatedAt))fail('SCOPE');
 const approval=endNoticeApproval(env);
 await requireOwnerApproval('Approved #437 END_NOTICE SHA-256: '+approval);
 const grantId='end-notice-437-grant:'+randomUUID(),nonce=randomBytes(32).toString('hex');
 await preflightWrite();
 const expires=backupCreatedAt+3600000;
 if(expires<=Date.now()+120000)fail('BACKUP_EXPIRING');
 const rows=await d1(`INSERT INTO admin_audit(id,action,entity_key,reason,after_json,created_at)
  SELECT ?,'END_NOTICE_437_GRANT',?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now')
  WHERE NOT EXISTS(SELECT 1 FROM admin_audit WHERE action='END_NOTICE_437_RELEASED'
    OR (action='END_NOTICE_437_GRANT' AND julianday(created_at)>=julianday('now','-120 seconds')))
  AND EXISTS(SELECT 1 FROM stable_workbook_claims WHERE state='REVIEW' AND phase='END_NOTICE'
    AND review_reason='STABLE_NOTICE_READ:HTTP_429') RETURNING id`,
  [grantId,pin,hash(nonce),JSON.stringify({worker:version,proof,approval,expires:new Date(expires).toISOString()})]);
 if(rows.length!==1||rows[0].id!==grantId)fail('GRANT_UNVERIFIED');
 await preflightWrite();
 // Exactly one send. On timeout only read the append-only receipt.
 try{
  const reply=await call({action:'RELEASE',pin,proof,grantId,nonce});
  if(!['RELEASED','RECEIPT'].includes(reply.outcome))fail('UNVERIFIED');
 }catch{
  if(await receipt())return {status:'END_NOTICE_RECEIPT'};
  fail('READBACK_REQUIRED');
 }
 if(!await receipt())fail('READBACK_REQUIRED');
 return {status:'END_NOTICE_RELEASED'};
}
