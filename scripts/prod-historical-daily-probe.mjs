import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
import {requireVerifiedBackup} from './prod-monthly-report.mjs';

export const HISTORICAL_DAILY_PIN='EXACT_DAILY_HISTORICAL_RECEIPT_SHA256';
const hex64=/^[a-f0-9]{64}$/;
const versionId=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const fields=['incidentFingerprint','archiveIdentityDigest','archiveGridDigest','approvedDeltaDigest','liveGridDigest'];
const finalStages=new Set(['FINAL_READS','FINAL_SOURCE','FINAL_DAILY_GRID','FINAL_LEGACY_COVERAGE','FINAL_LEGACY_IDS',
 'FINAL_FORMAT','FINAL_REPORT','FINAL_NOTICE']);
const readFailureReasons=new Set(['SHEETS_HTTP_429','SHEETS_HTTP_OTHER','SHEETS_NETWORK','READ_TIMEOUT',
 'READ_BUDGET','PROOF_UNVERIFIED','READ_ERROR']);
const heldStages=new Set([
 'CONFIG','HISTORICAL_RECEIPT','INCIDENT','SOURCE','NOTICE','GRID','SNAPSHOT','LEGACY',
 'FORMAT','POSTIMAGE','ACCOUNTING','CARRIER','REPORT','PREIMAGE',...finalStages,
]);
const settlementStages=new Set([
 ...heldStages,'HISTORICAL_SETTLEMENT_APPROVAL','HISTORICAL_AUDIT_GUARD','SETTLEMENT','READBACK',
]);
const hash=value=>createHash('sha256').update(value).digest('hex');
const validHash=value=>typeof value==='string'&&hex64.test(value);
const fail=code=>{throw Error(code)};
const finalReadReason=result=>finalStages.has(result.stage)&&readFailureReasons.has(result.reason)?result.reason:'';
export const HISTORICAL_BACKUP_MAX_AGE_MS=60*60*1000;
const SHEETS_QUOTA_COOLDOWN_MS=65000;
export function historicalBackupFresh(createdAt,now=Date.now()){
 return Number.isFinite(createdAt)&&now>=createdAt&&now-createdAt<=HISTORICAL_BACKUP_MAX_AGE_MS;
}
export const settlementDigest=({receipt,pin,preimageDigest})=>
 hash(JSON.stringify(['issue296-historical-daily-settlement-v1',receipt.incidentFingerprint,pin,preimageDigest]));

class UnverifiedProbeResult extends Error{
 constructor(status,result,checkOnly=false){
  const http=Number.isInteger(status)&&status>=100&&status<=599?` HTTP_${status}`:'';
  const stages=checkOnly?settlementStages:heldStages;
  const held=status===409&&result?.ok===false&&result.outcome==='HELD'&&stages.has(result.stage);
  const reason=held?finalReadReason(result):'';
  super((checkOnly?'CHECK_RESULT_UNVERIFIED':'PROBE_RESULT_UNVERIFIED')+http+
   (held?` STAGE_${result.stage}`:'')+(reason?` REASON_${reason}`:''));
 }
}

class UnverifiedSettlementResult extends Error{
 constructor(settle,inspect){
  const http=status=>Number.isInteger(status)&&status>=100&&status<=599?`HTTP_${status}`:'NO_RESPONSE';
  const details=[];
  if(settle){
   const {status,diagnostic:result}=settle;
   details.push('SETTLE_'+http(status));
   if(status===409&&result?.ok===false&&(result.outcome==='HELD'||result.outcome==='UNCERTAIN')){
    details.push('SETTLE_OUTCOME_'+result.outcome);
    if(settlementStages.has(result.stage))details.push('SETTLE_STAGE_'+result.stage);
    const reason=result.outcome==='HELD'?finalReadReason(result):'';
    if(reason)details.push('SETTLE_REASON_'+reason);
   }
  }
  details.push('INSPECT_'+http(inspect.status));
  super('HISTORICAL_SETTLEMENT_UNKNOWN_NO_RETRY '+details.join(' '));
 }
}

export function parseProbeEvidence(raw){
 if(typeof raw!=='string'||raw.length>2000)return null;
 let value;try{value=JSON.parse(raw)}catch{return null;}
 const {receipt,preimageDigest}=value??{};
 if(!value||Object.keys(value).length!==2||!validHash(preimageDigest)||
  !receipt||Object.keys(receipt).length!==fields.length||!fields.every(key=>validHash(receipt[key])))return null;
 const pin=hash(JSON.stringify(['issue296-exact-daily-historical-receipt-v1',...fields.map(key=>receipt[key])]));
 return {receipt,preimageDigest,pin};
}

export async function runHistoricalDailyProbe(env=process.env,send=fetch,verifyBackup=requireVerifiedBackup,{sleep=wait,now=Date.now}={}){
 const sha=env.EXPECTED_SHA??'';
 const action=env.HISTORICAL_DAILY_ACTION??'PROBE';
 const pairedCheck=action==='CHECK_HISTORICAL_SETTLEMENT_PAIRED';
 if(!/^[a-f0-9]{40}$/.test(sha)||sha!==env.GITHUB_SHA||env.GITHUB_REF!=='refs/heads/main'||
  !(pairedCheck||['PROBE','CHECK_HISTORICAL_SETTLEMENT','SETTLE_HISTORICAL','INSPECT_HISTORICAL'].includes(action))||env.GITHUB_RUN_ATTEMPT!=='1'||
  env.CONFIRMATION!==`OWNER APPROVES HISTORICAL DAILY ${action} ${sha.slice(0,7)}`||
  (action!=='INSPECT_HISTORICAL'&&(env.EXTERNAL_WRITERS_FENCED!=='true'||env.OWNER_SUPERVISING!=='true'))||
  !validHash(env.EXPECTED_WORKER_VERSION_SHA256))fail('PROBE_INPUT_INVALID');
 if(action==='SETTLE_HISTORICAL'&&(!/^[1-9][0-9]{0,19}$/.test(env.BACKUP_RUN_ID??'')||!env.GITHUB_TOKEN))fail('PROBE_INPUT_INVALID');
 const evidence=parseProbeEvidence(env.MALIPANG_HISTORICAL_DAILY_PROBE);
 if(!evidence||!env.MALIPANG_ADMIN_TOKEN||!env.CLOUDFLARE_ACCOUNT_ID||!env.CLOUDFLARE_API_TOKEN)fail('PROBE_ENV_INVALID');
 let url;try{url=new URL(env.MALIPANG_WORKER_URL)}catch{fail('PROBE_URL_INVALID');}
 if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.pathname!=='/')fail('PROBE_URL_INVALID');
 let backupCreatedAt;
 if(action==='SETTLE_HISTORICAL'){
  try{backupCreatedAt=await verifyBackup(env,send,HISTORICAL_BACKUP_MAX_AGE_MS);}catch{fail('HISTORICAL_BACKUP_UNVERIFIED');}
 }

 const {receipt,preimageDigest,pin}=evidence;
 const before=async()=>{
  const cf='https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)+
   '/workers/scripts/malipang-backend-v5-2/deployments?per_page=1';
  let data;
  try{
   const response=await send(cf,{method:'GET',headers:{authorization:'Bearer '+env.CLOUDFLARE_API_TOKEN},
    redirect:'error',signal:AbortSignal.timeout(30000)});
   if(response.ok)data=await response.json();
  }catch{}
  const versions=data?.success===true?data.result?.deployments?.[0]?.versions:null;
  const id=versions?.[0]?.version_id;
  if(versions?.length!==1||versions[0].percentage!==100||!versionId.test(id??'')||
   hash(id)!==env.EXPECTED_WORKER_VERSION_SHA256)fail('PROBE_WORKER_CHANGED');
  return id;
 };
 const worker=await before(),fingerprint=receipt.incidentFingerprint;
 const request=async body=>{
  let result,status,ok=false;
  try{
   const response=await send(new URL('/admin/stable-sync/exact-daily-settlement',url),{method:'POST',
    headers:{authorization:'Bearer '+env.MALIPANG_ADMIN_TOKEN,'content-type':'application/json',
     'x-malipang-expected-worker-version':worker},redirect:'error',signal:AbortSignal.timeout(240000),
    body:JSON.stringify({fingerprint,...body})});
   status=response.status;
   ok=response.ok;
   if(ok||status===409)result=await response.json();
  }catch{/* A missing response never authorizes another mutation. */}
  return {status,result,diagnostic:result?.servedVersion===worker?result:undefined,
   ok:ok&&result?.ok===true&&result.servedVersion===worker&&
   result.fingerprint===fingerprint&&result.historicalReceiptDigest===pin&&result.preimageDigest===preimageDigest};
 };
 if(action==='CHECK_HISTORICAL_SETTLEMENT'||pairedCheck){
  if(pairedCheck){
   const proof=await request({action:'PROBE',historicalReceipt:receipt});
   if(!proof.ok||proof.result.outcome!=='MATCHED')throw new UnverifiedProbeResult(proof.status,proof.diagnostic);
   await before();
  }
  const check=await request({action:'CHECK_HISTORICAL_SETTLEMENT',historicalReceipt:receipt,preimageDigest,
   externalWritersFenced:true,ownerSupervising:true});
  if(!check.ok||check.result.outcome!=='READY_BEFORE_BATCH'){
   throw new UnverifiedProbeResult(check.status,check.diagnostic,true);
  }
  await before();
  return pairedCheck?'READY_BEFORE_BATCH_PAIRED':'READY_BEFORE_BATCH';
 }
 let settleResponse;
 if(action!=='INSPECT_HISTORICAL'){
  const proof=await request({action:'PROBE',historicalReceipt:receipt});
  if(!proof.ok||proof.result.outcome!=='MATCHED')throw new UnverifiedProbeResult(proof.status,proof.diagnostic);
  if(action==='SETTLE_HISTORICAL'){
   // Each historical proof can consume 39 Sheets reads. Let the previous
   // quota window expire outside the Worker before its independent proof.
   await sleep(SHEETS_QUOTA_COOLDOWN_MS);
   let main;
   try{
    const response=await send('https://api.github.com/repos/Eak-dev/malipang-shop/git/ref/heads/main',{
     method:'GET',headers:{authorization:'Bearer '+env.GITHUB_TOKEN,accept:'application/vnd.github+json'},
     redirect:'error',signal:AbortSignal.timeout(30000)});
    if(response.ok)main=await response.json();
   }catch{/* A missing main readback cannot authorize a write. */}
   if(main?.ref!=='refs/heads/main'||main.object?.type!=='commit'||main.object.sha!==sha)fail('PROBE_MAIN_CHANGED');
  }
  await before();
  if(action==='PROBE')return 'MATCHED';
  if(!historicalBackupFresh(backupCreatedAt,now()))fail('HISTORICAL_BACKUP_UNVERIFIED');
  settleResponse=await request({action:'SETTLE_HISTORICAL',historicalReceipt:receipt,preimageDigest,
   externalWritersFenced:true,ownerSupervising:true});
 }
 const readback=await request({action:'INSPECT_HISTORICAL'});
 if(!readback.ok||readback.result.outcome!=='INSPECTED'||readback.result.projectionState!=='VERIFIED'||
  readback.result.historicalSettlementDigest!==settlementDigest(evidence))throw new UnverifiedSettlementResult(settleResponse,readback);
 await before();
 return 'VERIFIED';
}

if(import.meta.url===pathToFileURL(process.argv[1]??'').href){
 try{
  const outcome=await runHistoricalDailyProbe();
  const summary={
   MATCHED:'HISTORICAL_DAILY_PROBE: MATCHED; WORKER_VERSION_MATCH; EVIDENCE_MATCH',
   READY_BEFORE_BATCH:'HISTORICAL_DAILY_CHECK: READY_BEFORE_BATCH; WORKER_VERSION_MATCH; EVIDENCE_MATCH',
   READY_BEFORE_BATCH_PAIRED:'HISTORICAL_DAILY_PAIRED_CHECK: MATCHED; READY_BEFORE_BATCH; WORKER_VERSION_MATCH; EVIDENCE_MATCH',
   VERIFIED:'HISTORICAL_DAILY_SETTLEMENT: VERIFIED; WORKER_VERSION_MATCH; AUDIT_MATCH',
  };
  console.log(summary[outcome]);
 }
 catch(error){
  const allowed=error instanceof UnverifiedProbeResult||error instanceof UnverifiedSettlementResult||
   /^(PROBE_[A-Z_]+|HISTORICAL_BACKUP_UNVERIFIED)$/.test(error?.message??'');
  console.error(allowed?error.message:'PROBE_FAILED');
  process.exitCode=1;
 }
}
