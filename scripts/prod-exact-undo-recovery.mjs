import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';
import {requireVerifiedBackup} from './prod-monthly-report.mjs';

const hash=/^[0-9a-f]{64}$/;
const versionId=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const mainUrl='https://api.github.com/repos/Eak-dev/malipang-shop/git/ref/heads/main';
const canonicalOrigin='https://malipang-backend-v5-2.eakkachai-dev.workers.dev';
const route='/admin/stable-sync/pre-cutover-undo-recovery';
const outcomes={
 PROBE:['READY'],
 WRITE_NOTICE:['NOTICE_SENT','NOTICE_UNKNOWN'],
 INSPECT:['NOTICE_MATCHED','COMPLETE'],
 COMMIT:['COMPLETE','COMMIT_UNKNOWN'],
};

class RecoveryStop extends Error{}
function stop(reason){throw new RecoveryStop(`PRE_CUTOVER_UNDO_${reason}`);}

export async function runExactUndoRecovery(env=process.env,send=fetch,{
 now=Date.now,verifyBackup=requireVerifiedBackup,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),
}={}){
 const sha=env.EXPECTED_SHA??'',action=env.EXACT_UNDO_RECOVERY_ACTION;
 const workerHash=env.EXPECTED_WORKER_VERSION_SHA256??'',fingerprint=env.PRE_CUTOVER_UNDO_RECOVERY_SHA256??'';
 const writes=action==='WRITE_NOTICE'||action==='COMMIT';
 if(!Object.hasOwn(outcomes,action??'')||!/^[0-9a-f]{40}$/.test(sha)||env.GITHUB_SHA!==sha||env.GITHUB_REF!=='refs/heads/main'||
    env.GITHUB_RUN_ATTEMPT!=='1'||!hash.test(workerHash)||!hash.test(fingerprint)||
    env.CONFIRMATION!==`OWNER APPROVES PRE-CUTOVER UNDO ${action} ${sha.slice(0,7)}`||
    writes&&(env.EXTERNAL_WRITERS_FENCED!=='true'||env.OWNER_SUPERVISING!=='true'||!(/^[1-9][0-9]{0,19}$/).test(env.BACKUP_RUN_ID??'')))stop('INPUT_INVALID');
 if(!env.GITHUB_TOKEN||!env.CLOUDFLARE_ACCOUNT_ID||!env.CLOUDFLARE_API_TOKEN||!env.MALIPANG_ADMIN_TOKEN)stop('ENV_INVALID');
 let base;
 try{base=new URL(env.MALIPANG_WORKER_URL);}catch{stop('URL_INVALID');}
 if(base.origin!==canonicalOrigin||base.username||base.password||base.pathname!=='/'||base.search||base.hash)stop('URL_INVALID');

 const getJson=async(url,token)=>{
  try{
   const response=await send(url,{method:'GET',headers:{authorization:`Bearer ${token}`,accept:'application/json'},
    redirect:'error',signal:AbortSignal.timeout(30_000)});
   if(response.ok)return await response.json();
  }catch{/* A missing read cannot authorize a mutation. */}
  return null;
 };
 const cloudflareUrl=`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}`+
  '/workers/scripts/malipang-backend-v5-2';
 const currentMain=async()=>{
  const ref=await getJson(mainUrl,env.GITHUB_TOKEN);
  if(ref?.ref!=='refs/heads/main'||ref.object?.type!=='commit'||ref.object.sha!==sha)stop('MAIN_CHANGED');
 };
 const currentWorker=async()=>{
  const deployment=await getJson(cloudflareUrl+'/deployments?per_page=1',env.CLOUDFLARE_API_TOKEN);
  const versions=deployment?.success===true?deployment.result?.deployments?.[0]?.versions:undefined;
  const version=versions?.[0]?.version_id;
  if(!Array.isArray(versions)||versions.length!==1||versions[0].percentage!==100||typeof version!=='string'||!versionId.test(version)||
     createHash('sha256').update(version).digest('hex')!==workerHash)stop('WORKER_CHANGED');
  return version;
 };
 await currentMain();
 const worker=await currentWorker();
 const immutable=await getJson(cloudflareUrl+'/versions/'+worker,env.CLOUDFLARE_API_TOKEN);
 const bindings=immutable?.success===true&&immutable.result?.id===worker?immutable.result?.resources?.bindings:undefined;
 const expected={
  PRE_CUTOVER_UNDO_RECOVERY_SHA256:fingerprint,STABLE_RECOVERY_GATE_ENABLED:'true',MONTHLY_REPORT_OPERATOR_ENABLED:'false',
 };
 if(!Array.isArray(bindings)||Object.entries(expected).some(([name,value])=>{
  const matches=bindings.filter(binding=>binding?.name===name);
  return matches.length!==1||matches[0].type!=='plain_text'||matches[0].text!==value;
 }))stop('BINDINGS_UNVERIFIED');
 let backup;
 if(writes){
  try{backup=await verifyBackup(env,send,HISTORICAL_BACKUP_MAX_AGE_MS);}catch{stop('BACKUP_UNVERIFIED');}
  if(!historicalBackupFresh(backup,now()))stop('BACKUP_UNVERIFIED');
 }
 // The same Sheets identity serves the probes and mutations. Give an
 // earlier workflow's reads one full quota window before issuing this call.
 await wait(65_000);
 await currentMain();
 if(await currentWorker()!==worker)stop('WORKER_CHANGED');
 if(writes&&!historicalBackupFresh(backup,now()))stop('BACKUP_UNVERIFIED');

 const unknown=action==='WRITE_NOTICE'?'NOTICE_UNKNOWN':action==='COMMIT'?'COMMIT_UNKNOWN':'HELD';
 let response,body;
 try{
  response=await send(new URL(route,base),{
   method:'POST',headers:{authorization:`Bearer ${env.MALIPANG_ADMIN_TOKEN}`,'content-type':'application/json',
    'x-malipang-expected-worker-version':worker},
   redirect:'error',signal:AbortSignal.timeout(240_000),
   body:JSON.stringify({action,fingerprint,...(writes?{externalWritersFenced:true,ownerSupervising:true}:{})}),
  });
  body=await response.json();
 }catch{return unknown;}
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==3||body.servedVersion!==worker)return unknown;
 if(response.status===409&&body.ok===false&&body.outcome==='HELD')return 'HELD';
 if(!response.ok||body.ok!==true||!outcomes[action].includes(body.outcome))return unknown;
 return body.outcome;
}

if(import.meta.url===pathToFileURL(process.argv[1]??'').href){
 try{
  const outcome=await runExactUndoRecovery();
  console.log(`- pre-cutover Undo recovery: ${outcome}`);
  if(['HELD','NOTICE_UNKNOWN','COMMIT_UNKNOWN'].includes(outcome))process.exitCode=1;
 }catch(error){
  console.log(`- stop: ${error instanceof RecoveryStop?error.message:'PRE_CUTOVER_UNDO_UNEXPECTED_ERROR'}`);
  process.exitCode=1;
 }
}
