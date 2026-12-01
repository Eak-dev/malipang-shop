import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';
import {requireVerifiedBackup} from './prod-monthly-report.mjs';

const sha256=x=>createHash('sha256').update(x).digest('hex');
const hex=/^[0-9a-f]{64}$/;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const actionOutcomes=new Map([
 ['PROBE',new Set(['READY'])],
 ['RESUME',new Set(['DAILY_SENT'])],
 ['SETTLE',new Set(['DAILY_VERIFIED'])],
 ['WRITE_NOTICE',new Set(['NOTICE_SENT'])],
 ['FINALIZE',new Set(['RELEASED'])],
 ['INSPECT',new Set(['DAILY_MATCHED','DAILY_VERIFIED','NOTICE_MATCHED','RELEASED'])],
]);
const writeActions=new Set(['RESUME','SETTLE','WRITE_NOTICE','FINALIZE']);
const outcomes=new Set(['READY','DAILY_SENT','DAILY_MATCHED','DAILY_VERIFIED','NOTICE_SENT','NOTICE_MATCHED','RELEASED']);
const heldOutcomes=new Set(['HELD','KEEP_HELD','DISPATCH_UNKNOWN','SETTLEMENT_UNKNOWN','NOTICE_UNKNOWN','RELEASE_UNKNOWN']);
const origin='https://malipang-backend-v5-2.eakkachai-dev.workers.dev';
const main='https://api.github.com/repos/Eak-dev/malipang-shop/git/ref/heads/main';
class RecoveryStop extends Error{}
const stop=code=>{throw new RecoveryStop('PRE_DISPATCH_DAILY_'+code);};

function configuredPin(binding){
 const source=readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8');
 const pins=[...source.matchAll(new RegExp('"' + binding + '"\\s*:\\s*"([0-9a-f]{64})"','g'))];
 return pins.length===1?pins[0][1]:null;
}

export async function runPreDispatchDailyRecovery(env=process.env,send=fetch,{
 now=Date.now,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),verifyBackup=requireVerifiedBackup,pin:explicitPin,
}={}){
 const action=env.RECOVERY_ACTION,sha=env.EXPECTED_SHA,workerHash=env.EXPECTED_WORKER_VERSION_SHA256;
 const scope=env.RECOVERY_SCOPE||'DAILY';
 const scopes=new Map([
  ['DAILY',['PRE_DISPATCH_DAILY_INCIDENT_SHA256','PRE-DISPATCH DAILY']],
  ['NORMAL_NOTICE_429',['NORMAL_NOTICE_429_RECOVERY_SHA256','NORMAL NOTICE 429']],
  ['NORMAL_RAW_TIMEOUT',['NORMAL_RAW_TIMEOUT_RECOVERY_SHA256','NORMAL RAW TIMEOUT']],
  ['NORMAL_RAW_PREFLIGHT_429',['NORMAL_RAW_PREFLIGHT_429_RECOVERY_SHA256','NORMAL RAW PREFLIGHT 429']],
  ['NORMAL_EXPIRED_DETAIL',['NORMAL_EXPIRED_DETAIL_RECOVERY_SHA256','NORMAL EXPIRED DETAIL']],
  ['NORMAL_DETAIL_PREFLIGHT',['NORMAL_DETAIL_PREFLIGHT_RECOVERY_SHA256','NORMAL DETAIL PREFLIGHT']],
  ['NORMAL_COMPLETED_NOTICE',['NORMAL_COMPLETED_NOTICE_RECOVERY_SHA256','NORMAL COMPLETED NOTICE']],
 ]);
 const selected=scopes.get(scope);
 if(!selected||scope!=='DAILY'&&(action==='RESUME'||action==='SETTLE'))stop('INPUT_INVALID');
 const [binding,approval]=selected;
 const pin=explicitPin??configuredPin(binding);
 const write=writeActions.has(action);
 if(!actionOutcomes.has(action)||!/^[0-9a-f]{40}$/.test(sha??'')||env.GITHUB_SHA!==sha||env.GITHUB_REF!=='refs/heads/main'||
    env.GITHUB_RUN_ATTEMPT!=='1'||!hex.test(workerHash??'')||!pin||!hex.test(pin)||
    env.CONFIRMATION!==`OWNER APPROVES ${approval} ${action} ${sha.slice(0,7)}`||
    env.EXTERNAL_WRITERS_FENCED!=='true'||env.OWNER_SUPERVISING!=='true'||
    (write&&!/^[1-9][0-9]{0,19}$/.test(env.BACKUP_RUN_ID??'')))stop('INPUT_INVALID');
 if(!env.CLOUDFLARE_ACCOUNT_ID||!env.CLOUDFLARE_API_TOKEN||!env.GITHUB_TOKEN||!env.MALIPANG_ADMIN_TOKEN)stop('ENV_INVALID');
 const root=`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/workers/scripts/malipang-backend-v5-2`;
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
 const worker=async()=>{
  const r=await get(root+'/deployments?per_page=1',env.CLOUDFLARE_API_TOKEN);
  const v=r?.success===true?r.result?.deployments?.[0]?.versions:null;
  if(v?.length!==1||v[0].percentage!==100||!uuid.test(v[0].version_id)||sha256(v[0].version_id)!==workerHash)stop('WORKER_CHANGED');
  return v[0].version_id;
 };
 await assertMain();
 const served=await worker();
 const runtime=await get(root+'/versions/'+served,env.CLOUDFLARE_API_TOKEN);
 const bindings=runtime?.success===true&&runtime.result?.id===served?runtime.result?.resources?.bindings:null;
 const expected={[binding]:pin,STABLE_RECOVERY_GATE_ENABLED:'false',SHEETS_SYNC_ENABLED:'true',
  STABLE_PHASE1_ENABLED:'true',STABLE_SHEETS_PACING_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true'};
 if(!Array.isArray(bindings)||Object.entries(expected).some(([name,value])=>{
  const found=bindings.filter(x=>x?.name===name);
  return found.length!==1||found[0].type!=='plain_text'||found[0].text!==value;
 }))stop('PROFILE_UNVERIFIED');
 let backup;
 if(write){
  try{backup=await verifyBackup(env,send,HISTORICAL_BACKUP_MAX_AGE_MS);}catch{stop('BACKUP_UNVERIFIED');}
  if(!historicalBackupFresh(backup,now()))stop('BACKUP_UNVERIFIED');
 }
 await wait(65_000);
 await assertMain();
 if(await worker()!==served)stop('WORKER_CHANGED');
 if(write&&!historicalBackupFresh(backup,now()))stop('BACKUP_UNVERIFIED');
 try{
  const r=await send(origin+'/admin/stable-sync/pre-dispatch-daily-recovery',{method:'POST',
   headers:{authorization:`Bearer ${env.MALIPANG_ADMIN_TOKEN}`,'content-type':'application/json','x-malipang-expected-worker-version':served},
   body:JSON.stringify({action,fingerprint:pin,externalWritersFenced:true,ownerSupervising:true}),
   signal:AbortSignal.timeout(240_000),redirect:'error'});
  const data=await r.json();
  if(data?.servedVersion===served&&await worker()===served){
   if(r.ok&&data.ok===true&&actionOutcomes.get(action).has(data.outcome))return data.outcome;
   if(!r.ok&&data.ok===false&&heldOutcomes.has(data.outcome))return data.outcome;
  }
 }catch{/* Inspect the exact stored receipt if the write result is uncertain. */}
 return write?'RESULT_UNKNOWN':'HELD';
}

if(import.meta.url===pathToFileURL(process.argv[1]??'').href){
 try{
  const outcome=await runPreDispatchDailyRecovery();
  console.log(`- outcome: ${outcome}`);
  if(!outcomes.has(outcome))process.exitCode=1;
 }catch(error){
  console.log(`- outcome: ${error instanceof RecoveryStop?error.message:'PRE_DISPATCH_DAILY_UNVERIFIED'}`);
  process.exitCode=1;
 }
}
