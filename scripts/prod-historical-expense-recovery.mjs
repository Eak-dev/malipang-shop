import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';
import {requireVerifiedBackup} from './prod-monthly-report.mjs';

const hash=/^[0-9a-f]{64}$/;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const expense=/^exp_[A-Za-z0-9_-]{1,128}$/;
const sha256=value=>createHash('sha256').update(value).digest('hex');
const origin='https://malipang-backend-v5-2.eakkachai-dev.workers.dev';
const mainUrl='https://api.github.com/repos/Eak-dev/malipang-shop/git/ref/heads/main';
const probes=new Set(['PROBE','REPROBE']);
const mutations=new Set(['ADMIT','RESUME']);

class RecoveryStop extends Error{}
const stop=reason=>{throw new RecoveryStop(`HISTORICAL_EXPENSE_${reason}`);};

export async function runHistoricalExpenseRecovery(env=process.env,send=fetch,{
 now=Date.now,verifyBackup=requireVerifiedBackup,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),
}={}){
 const sha=env.EXPECTED_SHA??'',action=env.HISTORICAL_EXPENSE_ACTION;
 const workerHash=env.EXPECTED_WORKER_VERSION_SHA256??'',proofDigest=env.HISTORICAL_EXPENSE_PROOF_SHA256??'';
 const position=Number(env.HISTORICAL_EXPENSE_POSITION);
 const probe=probes.has(action),mutation=mutations.has(action);
 if((!probe&&!mutation&&!['INSPECT','RESUME_STATUS'].includes(action))||!/^[0-9a-f]{40}$/.test(sha)||env.GITHUB_SHA!==sha||
    env.GITHUB_REF!=='refs/heads/main'||env.GITHUB_RUN_ATTEMPT!=='1'||!hash.test(workerHash)||
    !Number.isInteger(position)||position<1||position>40||
    env.CONFIRMATION!==`OWNER APPROVES HISTORICAL EXPENSE ${action} ${sha.slice(0,7)}`||
    env.EXTERNAL_WRITERS_FENCED!=='true'||env.OWNER_SUPERVISING!=='true'||
    (probe?proofDigest!=='':!hash.test(proofDigest))||
    (mutation&&!/^[1-9][0-9]{0,19}$/.test(env.BACKUP_RUN_ID??'')))stop('INPUT_INVALID');
 if(!env.GITHUB_TOKEN||!env.CLOUDFLARE_ACCOUNT_ID||!env.CLOUDFLARE_API_TOKEN||!env.MALIPANG_ADMIN_TOKEN)stop('ENV_INVALID');
 let cohort;
 try{cohort=JSON.parse(env.MALIPANG_HISTORICAL_EXPENSE_SCOPE??'');}catch{stop('SCOPE_INVALID');}
 if(!cohort||typeof cohort.book!=='string'||!/^[A-Za-z0-9_-]{16,128}$/.test(cohort.book)||
    !Array.isArray(cohort.scope)||cohort.scope.length<position||cohort.scope.length>40||
    cohort.scope.some(id=>typeof id!=='string'||!expense.test(id))||new Set(cohort.scope).size!==cohort.scope.length)stop('SCOPE_INVALID');
 const scope=cohort.scope.slice().sort(),target=scope[position-1];
 const expectedPin=sha256(JSON.stringify(['malipang-historical-expenses-v1',cohort.book,scope]));
 const cf=`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}`+
  '/workers/scripts/malipang-backend-v5-2';
 const get=async(url,token)=>{
  try{const r=await send(url,{headers:{authorization:`Bearer ${token}`},redirect:'error',signal:AbortSignal.timeout(30_000)});
   return r.ok?await r.json():null;
  }catch{return null;}
 };
 const assertMain=async()=>{
  const r=await get(mainUrl,env.GITHUB_TOKEN);
  if(r?.ref!=='refs/heads/main'||r.object?.type!=='commit'||r.object.sha!==sha)stop('MAIN_CHANGED');
 };
 const readWorker=async()=>{
  const r=await get(cf+'/deployments?per_page=1',env.CLOUDFLARE_API_TOKEN);
  const v=r?.success===true?r.result?.deployments?.[0]?.versions:null;
  if(v?.length!==1||v[0].percentage!==100||!uuid.test(v[0].version_id)||sha256(v[0].version_id)!==workerHash)stop('WORKER_CHANGED');
  return v[0].version_id;
 };
 await assertMain();
 const served=await readWorker();
 const runtime=await get(cf+'/versions/'+served,env.CLOUDFLARE_API_TOKEN);
 const bindings=runtime?.success===true&&runtime.result?.id===served?runtime.result?.resources?.bindings:null;
 const expected={HISTORICAL_EXPENSE_RECOVERY_SHA256:expectedPin,STABLE_RECOVERY_GATE_ENABLED:'true',MONTHLY_REPORT_OPERATOR_ENABLED:'false'};
 if(!Array.isArray(bindings)||Object.entries(expected).some(([name,value])=>{
  const matches=bindings.filter(b=>b?.name===name);
  return matches.length!==1||matches[0].type!=='plain_text'||matches[0].text!==value;
 }))stop('PROFILE_UNVERIFIED');
 let backup;
 if(mutation){
  try{backup=await verifyBackup(env,send,HISTORICAL_BACKUP_MAX_AGE_MS);}catch{stop('BACKUP_UNVERIFIED');}
  if(!historicalBackupFresh(backup,now()))stop('BACKUP_UNVERIFIED');
 }
 await wait(65_000);
 await assertMain();
 if(await readWorker()!==served)stop('WORKER_CHANGED');
 if(mutation&&!historicalBackupFresh(backup,now()))stop('BACKUP_UNVERIFIED');
 const unknown={outcome:probe?'HELD':'ADMISSION_UNKNOWN'};
 try{
  const r=await send(origin+'/admin/stable-sync/historical-expense-recovery',{
   method:'POST',headers:{authorization:`Bearer ${env.MALIPANG_ADMIN_TOKEN}`,'content-type':'application/json','x-malipang-expected-worker-version':served},
   redirect:'error',signal:AbortSignal.timeout(240_000),
   body:JSON.stringify({action,expenseId:target,scope,externalWritersFenced:true,ownerSupervising:true,...(probe?{}:{proofDigest})}),
  });
  const body=await r.json();
  if(body?.servedVersion!==served)return unknown;
  if(r.status===409&&body.ok===false&&body.outcome==='HELD')return {outcome:'HELD'};
  if(!r.ok||body.ok!==true||await readWorker()!==served)return unknown;
  if(['PROBE','ADMIT','INSPECT'].includes(action)&&body.outcome==='ADMITTED')return {outcome:'ADMITTED'};
  if(['RESUME','RESUME_STATUS'].includes(action)&&body.outcome==='RESUMED')return {outcome:'RESUMED'};
  if(probe&&body.outcome==='READY'&&hash.test(body.proofDigest??''))return {outcome:'READY',proofDigest:body.proofDigest};
 }catch{/* A lost acknowledgment is recovered by inspecting the durable admission. */}
 return unknown;
}

if(import.meta.url===pathToFileURL(process.argv[1]??'').href){
 try{
  const result=await runHistoricalExpenseRecovery();
  console.log(`- historical expense admission: ${result.outcome}`);
  if(result.proofDigest)console.log(`- proof_sha256: ${result.proofDigest}`);
  if(result.outcome==='HELD'||result.outcome==='ADMISSION_UNKNOWN')process.exitCode=1;
 }catch(error){
  console.log(`- stop: ${error instanceof RecoveryStop?error.message:'HISTORICAL_EXPENSE_UNEXPECTED_ERROR'}`);
  process.exitCode=1;
 }
}
