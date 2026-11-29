import {createHash} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';
import {requireVerifiedBackup} from './prod-monthly-report.mjs';

const hash=/^[a-f0-9]{64}$/;
const versionId=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const cooldownMs=65_000,pollMs=60_000,maxInspections=16;
const mainUrl='https://api.github.com/repos/Eak-dev/malipang-shop/git/ref/heads/main';
const route='/admin/stable-sync/serial-held-raw-recovery';

class RecoveryStop extends Error{}
function stop(reason){throw new RecoveryStop(`RAW_RECOVERY_${reason}`);}

export async function runSerialHeldRawRecovery(env=process.env,send=fetch,
 {sleep=wait,now=Date.now,verifyBackup=requireVerifiedBackup}={}){
 const sha=env.EXPECTED_SHA??'',action=env.SERIAL_HELD_RAW_RECOVERY_ACTION;
 const fingerprint=env.MALIPANG_SERIAL_HELD_RAW_RECOVERY_FINGERPRINT??'';
 const workerHash=env.EXPECTED_WORKER_VERSION_SHA256??'';
 if(!['PROBE','RESUME','INSPECT'].includes(action)||!/^[a-f0-9]{40}$/.test(sha)||sha!==env.GITHUB_SHA||
    env.GITHUB_REF!=='refs/heads/main'||env.GITHUB_RUN_ATTEMPT!=='1'||!hash.test(workerHash)||!hash.test(fingerprint)||
    env.CONFIRMATION!==`OWNER APPROVES SERIAL HELD RAW ${action} ${sha.slice(0,7)}`||
    env.EXTERNAL_WRITERS_FENCED!=='true'||env.OWNER_SUPERVISING!=='true'||
    action==='RESUME'&&!/^[1-9][0-9]{0,19}$/.test(env.BACKUP_RUN_ID??''))stop('INPUT_INVALID');
 if(!env.GITHUB_TOKEN||!env.CLOUDFLARE_ACCOUNT_ID||!env.CLOUDFLARE_API_TOKEN||!env.MALIPANG_ADMIN_TOKEN)stop('ENV_INVALID');
 let base;
 try{base=new URL(env.MALIPANG_WORKER_URL);}catch{stop('URL_INVALID');}
 if(base.protocol!=='https:'||base.username||base.password||base.search||base.hash||base.pathname!=='/')stop('URL_INVALID');

 const getJson=async(url,token)=>{
  try{
   const response=await send(url,{method:'GET',headers:{authorization:`Bearer ${token}`,accept:'application/json'},
    redirect:'error',signal:AbortSignal.timeout(30_000)});
   if(response.ok)return await response.json();
  }catch{/* A missing provider read cannot authorize a request. */}
  return null;
 };
 const currentMain=async()=>{
  const ref=await getJson(mainUrl,env.GITHUB_TOKEN);
  if(ref?.ref!=='refs/heads/main'||ref.object?.type!=='commit'||ref.object.sha!==sha)stop('MAIN_CHANGED');
 };
 const deploymentUrl=`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}`+
  '/workers/scripts/malipang-backend-v5-2/deployments?per_page=1';
 const liveWorker=async()=>{
  const deployment=await getJson(deploymentUrl,env.CLOUDFLARE_API_TOKEN);
  const versions=deployment?.success===true?deployment.result?.deployments?.[0]?.versions:null;
  const version=versions?.[0]?.version_id;
  if(!Array.isArray(versions)||versions.length!==1||versions[0].percentage!==100||typeof version!=='string'||
    !versionId.test(version)||createHash('sha256').update(version).digest('hex')!==workerHash)stop('WORKER_CHANGED');
  return version;
 };
 await currentMain();
 const worker=await liveWorker();
 const invalidResponse={outcome:'INVALID'};
 const request=async(operation,pauseDigest)=>{
  let response;
  try{
   response=await send(new URL(route,base),{method:'POST',headers:{authorization:`Bearer ${env.MALIPANG_ADMIN_TOKEN}`,
    'content-type':'application/json','x-malipang-expected-worker-version':worker},redirect:'error',
    signal:AbortSignal.timeout(operation==='INSPECT'?30_000:240_000),body:JSON.stringify({action:operation,fingerprint,
     ...(operation==='RESUME'&&pauseDigest!==undefined?{pauseDigest}:{})})});
  }catch{return null;} // A missing acknowledgement may hide a committed transition.
  if(!response.ok&&response.status!==409)return null;
  let body;
  try{body=await response.json();}catch(error){return error instanceof SyntaxError?invalidResponse:null;}
  if(!body||typeof body!=='object'||Array.isArray(body)||body.servedVersion!==worker||
     Object.keys(body).some(key=>!['ok','outcome','servedVersion','pauseDigest'].includes(key)))return invalidResponse;
  const hasPauseDigest=Object.hasOwn(body,'pauseDigest');
  if(hasPauseDigest&&(operation!=='PROBE'||!response.ok||body.ok!==true||body.outcome!=='MATCHED'||
     typeof body.pauseDigest!=='string'||!hash.test(body.pauseDigest)))return invalidResponse;
  if(!response.ok)return body.ok===false&&body.outcome==='UNVERIFIED'?{outcome:body.outcome}:invalidResponse;
  const validOutcome=operation==='PROBE'?body.outcome==='MATCHED':['ADVANCED','RESOLVED'].includes(body.outcome);
  if(body.ok!==true||!validOutcome)return invalidResponse;
  return {outcome:body.outcome,...(hasPauseDigest?{pauseDigest:body.pauseDigest}:{})};
 };

 let resumeResult;
 if(action!=='INSPECT'){
  const checkedBackup=async()=>{
   let createdAt;
   try{createdAt=await verifyBackup(env,send,HISTORICAL_BACKUP_MAX_AGE_MS);}catch{stop('BACKUP_UNVERIFIED');}
   if(!historicalBackupFresh(createdAt,now()))stop('BACKUP_UNVERIFIED');
   return createdAt;
  };
  const backup=action==='RESUME'?await checkedBackup():undefined;
  const probe=await request('PROBE');
  if(probe?.outcome!=='MATCHED')stop('PROBE_UNVERIFIED');
  if(action==='PROBE'){
   await liveWorker();
   return 'MATCHED';
  }
  // Read the exact candidate again in RESUME after the preceding Sheets quota window expires.
  await sleep(cooldownMs);
  if(await checkedBackup()!==backup)stop('BACKUP_UNVERIFIED');
  await currentMain();
  await liveWorker();
  if(!historicalBackupFresh(backup,now()))stop('BACKUP_UNVERIFIED');
  resumeResult=await request('RESUME',probe.pauseDigest);
 }

 // INSPECT is the only request allowed after RESUME, including on a transport failure.
 for(let attempt=0;attempt<maxInspections;attempt++){
  const outcome=(await request('INSPECT'))?.outcome;
  if(outcome!=='ADVANCED'&&outcome!=='RESOLVED')stop('INSPECT_UNVERIFIED_NO_RETRY');
  if(resumeResult?.outcome==='UNVERIFIED'||resumeResult?.outcome==='INVALID')stop('RESUME_UNVERIFIED_NO_RETRY');
  await liveWorker();
  if(outcome==='RESOLVED')return outcome;
  if(attempt<maxInspections-1)await sleep(pollMs);
 }
 stop('INSPECT_TIMEOUT_NO_RETRY');
}

if(import.meta.url===pathToFileURL(process.argv[1]??'').href){
 try{
  const outcome=await runSerialHeldRawRecovery();
  console.log(`RAW_RECOVERY_${outcome}`);
 }catch(error){
  console.error(error instanceof RecoveryStop?error.message:'RAW_RECOVERY_FAILED_NO_RETRY');
  process.exitCode=1;
 }
}
