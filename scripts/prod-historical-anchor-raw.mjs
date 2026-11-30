import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';
import {requireVerifiedBackup} from './prod-monthly-report.mjs';

const hash=/^[0-9a-f]{64}$/;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const sha256=value=>createHash('sha256').update(value).digest('hex');
const main='https://api.github.com/repos/Eak-dev/malipang-shop/git/ref/heads/main';
const endpoint='https://malipang-backend-v5-2.eakkachai-dev.workers.dev/admin/stable-sync/historical-anchor-raw';
const stages=new Set(['NOT_STARTED','RESERVED','PAUSE_DISPATCHED','DISPATCHED','RAW_VERIFIED','ABORTING','NOTICE_DISPATCHED','VERIFIED','ABORTED']);
const writes=new Set(['MIRROR','VERIFY']);
class RawStop extends Error{}
const stop=reason=>{throw new RawStop('ANCHOR_RAW_'+reason);};

export async function runHistoricalAnchorRaw(env=process.env,send=fetch,{
 now=Date.now,verifyBackup=requireVerifiedBackup,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),
}={}){
 const sha=env.EXPECTED_SHA??'',action=env.ANCHOR_RAW_ACTION,write=writes.has(action);
 const workerHash=env.EXPECTED_WORKER_VERSION_SHA256??'',proofDigest=env.ANCHOR_RAW_PROOF_SHA256??'';
 const pin=env.MALIPANG_HISTORICAL_ANCHOR_RAW_PIN??'';
 if(!['PROBE','MIRROR','VERIFY','INSPECT'].includes(action)||!/^[0-9a-f]{40}$/.test(sha)||env.GITHUB_SHA!==sha||
    env.GITHUB_REF!=='refs/heads/main'||env.GITHUB_RUN_ATTEMPT!=='1'||!hash.test(workerHash)||!hash.test(pin)||
    env.CONFIRMATION!==`OWNER APPROVES HISTORICAL ANCHOR RAW ${action} ${sha.slice(0,7)}`||
    env.EXTERNAL_WRITERS_FENCED!=='true'||env.OWNER_SUPERVISING!=='true'||
    (action==='PROBE'?proofDigest!=='':!hash.test(proofDigest))||
    (write&&!/^[1-9][0-9]{0,19}$/.test(env.BACKUP_RUN_ID??'')))stop('INPUT_INVALID');
 if(!env.GITHUB_TOKEN||!env.CLOUDFLARE_ACCOUNT_ID||!env.CLOUDFLARE_API_TOKEN||!env.MALIPANG_ADMIN_TOKEN)stop('ENV_INVALID');

 const cf=`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/workers/scripts/malipang-backend-v5-2`;
 const get=async(url,token)=>{
  try{
   const r=await send(url,{headers:{authorization:`Bearer ${token}`},redirect:'error',signal:AbortSignal.timeout(30_000)});
   return r.ok?await r.json():null;
  }catch{return null;}
 };
 const assertMain=async()=>{
  const r=await get(main,env.GITHUB_TOKEN);
  if(r?.ref!=='refs/heads/main'||r.object?.type!=='commit'||r.object.sha!==sha)stop('MAIN_CHANGED');
 };
 const readWorker=async()=>{
  const r=await get(cf+'/deployments?per_page=1',env.CLOUDFLARE_API_TOKEN);
  const versions=r?.success===true?r.result?.deployments?.[0]?.versions:null;
  if(versions?.length!==1||versions[0].percentage!==100||!uuid.test(versions[0].version_id)||
     sha256(versions[0].version_id)!==workerHash)stop('WORKER_CHANGED');
  return versions[0].version_id;
 };
 await assertMain();
 const served=await readWorker();
 const runtime=await get(cf+'/versions/'+served,env.CLOUDFLARE_API_TOKEN);
 const bindings=runtime?.success===true&&runtime.result?.id===served?runtime.result?.resources?.bindings:null;
 const required={
  ISSUE296_HISTORICAL_ANCHOR_RAW_SHA256:pin,STABLE_RECOVERY_GATE_ENABLED:'true',MONTHLY_REPORT_OPERATOR_ENABLED:'false',
  STABLE_PHASE1_ENABLED:'true',STABLE_SHEETS_PACING_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',
  STABLE_REDRIVE_HOLD_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',SHEETS_SYNC_ENABLED:'true',
 };
 if(!Array.isArray(bindings)||Object.entries(required).some(([name,value])=>{
  const matches=bindings.filter(b=>b?.name===name);
  return matches.length!==1||matches[0].type!=='plain_text'||matches[0].text!==value;
 }))stop('PROFILE_UNVERIFIED');

 let backup;
 if(write){
  try{backup=await verifyBackup(env,send,HISTORICAL_BACKUP_MAX_AGE_MS);}catch{stop('BACKUP_UNVERIFIED');}
  if(!historicalBackupFresh(backup,now()))stop('BACKUP_UNVERIFIED');
 }
 if(action!=='INSPECT')await wait(75_000);
 await assertMain();
 if(await readWorker()!==served)stop('WORKER_CHANGED');
 if(write&&!historicalBackupFresh(backup,now()))stop('BACKUP_UNVERIFIED');

 const request=async selected=>{
  const r=await send(endpoint,{
   method:'POST',headers:{authorization:`Bearer ${env.MALIPANG_ADMIN_TOKEN}`,'content-type':'application/json','x-malipang-expected-worker-version':served},
   body:JSON.stringify({action:selected,fingerprint:pin,externalWritersFenced:true,ownerSupervising:true,...selected==='PROBE'?{}:{proofDigest}}),
   redirect:'error',signal:AbortSignal.timeout(240_000),
  });
  const b=await r.json();
  return r.ok&&b?.ok===true&&b.servedVersion===served&&await readWorker()===served?b:null;
 };
 try{
  const result=await request(action);
  if(action==='PROBE'&&result?.outcome==='READY'&&typeof result.proofDigest==='string'&&hash.test(result.proofDigest)){
   return {outcome:'READY',proofDigest:result.proofDigest};
  }
  if(action==='INSPECT'&&stages.has(result?.outcome))return {outcome:result.outcome};
  if(write&&(result?.outcome==='VERIFIED'||action==='MIRROR'&&result?.outcome==='RAW_SENT'||action==='VERIFY'&&result?.outcome==='ABORTED'))return {outcome:result.outcome};
 }catch{/* Recover a lost write response by reading only its exact operation. */}
 if(!write)return {outcome:'HELD'};
 try{
  await assertMain();
  if(await readWorker()!==served)return {outcome:'RESULT_UNKNOWN'};
  const result=await request('INSPECT');
  if(result?.outcome==='VERIFIED'||action==='VERIFY'&&result?.outcome==='ABORTED')return {outcome:result.outcome};
  if(stages.has(result?.outcome))return {outcome:'RESULT_UNKNOWN',stage:result.outcome};
 }catch{/* Keep the report-only claim and inspect under the pinned version. */}
 return {outcome:'RESULT_UNKNOWN'};
}

if(import.meta.url===pathToFileURL(process.argv[1]??'').href){
 try{
  const result=await runHistoricalAnchorRaw();
  console.log(`- historical anchor RAW: ${result.outcome}`);
  if(result.stage)console.log(`- inspected stage: ${result.stage}`);
  if(result.proofDigest)console.log(`- proof_sha256: ${result.proofDigest}`);
  if(result.outcome==='HELD'||result.outcome==='RESULT_UNKNOWN')process.exitCode=1;
 }catch(error){
  console.log(`- stop: ${error instanceof RawStop?error.message:'ANCHOR_RAW_UNEXPECTED_ERROR'}`);
  process.exitCode=1;
 }
}
