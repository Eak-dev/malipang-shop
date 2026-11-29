import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,createReadStream,mkdtempSync,openSync,readdirSync,rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {requireVerifiedBackup} from './prod-monthly-report.mjs';
import {parseProbeEvidence,settlementDigest} from './prod-historical-daily-probe.mjs';

const require=createRequire(import.meta.url);
const incident=()=>require('../dist/admin/exact-daily-proof-evidence.js');
const settlement=()=>require('../dist/admin/exact-daily-settlement.js');
const preimages=()=>require('../dist/sheets/stable-expense-preimage.js');
const sha=/^[a-f0-9]{40}$/;
const runId=/^[1-9][0-9]{0,19}$/;
const migrations=()=>readdirSync('migrations').filter(name=>/^\d{4}_[a-z0-9_]+\.sql$/.test(name)).sort();

export function backupObjectEtag(objects,key,run){
 if(!Array.isArray(objects))return null;
 const matches=objects.filter(object=>object?.key===key);
 if(matches.length!==1)return null;
 const [object]=matches,start=Date.parse(run?.created_at),end=Date.parse(run?.updated_at);
 const modified=Date.parse(object.last_modified);
 if(!Number.isFinite(start)||!Number.isFinite(end)||!Number.isFinite(modified)||modified<start||modified>end||
  !/^[a-f0-9]{32}$/i.test(object.etag??''))return null;
 return object.etag.toLowerCase();
}

/** Runs the Worker statements in one rolled-back transaction on an isolated copy. */
export async function rehearseHistoricalBatch(sqlite,evidence){
 const db={prepare(sql){
  const statement=sqlite.prepare(sql);
  return {bind(...args){return {
   all:()=>({success:true,results:statement.all(...args)}),
   run:()=>statement.run(...args),
  };}};
 }};
 const read=sql=>sqlite.prepare(sql).get();
 const getHeld=()=>read("SELECT spreadsheet_id FROM stable_workbook_claims WHERE state='REVIEW'");
 const readIncident=()=>incident().readFailedDailyIncidentEvidence(
  {DB:db,GOOGLE_SPREADSHEET_ID:getHeld()?.spreadsheet_id},evidence.receipt.incidentFingerprint);
 const privateCounts=row=>[
  sqlite.prepare(`SELECT count(*) AS n FROM stable_expense_projection_preimages
   WHERE spreadsheet_id=? AND entity_type='EXPENSE' AND entity_id=? AND projection='DAILY'`)
   .get(row.spreadsheet_id,row.entity_id).n,
  read("SELECT count(*) AS n FROM admin_audit WHERE action='ISSUE296_HISTORICAL_DAILY_SETTLED'").n,
 ];
 let stage='INCIDENT',started=false;
 try{
  const prior=await readIncident();
  if(!prior||prior.projection_state!=='IN_FLIGHT')return stage;
  const beforeCounts=privateCounts(prior);
  const {preimageDigest,pin}=evidence;
  const proof={receiptDigest:pin,settlementDigest:settlementDigest(evidence)};
  const preimage=preimages().prepareStableExpensePreimage(db,{
   book:prior.spreadsheet_id,entity:prior.entity_id,projection:'DAILY',sheetId:prior.sheet_id,
   sheetName:prior.sheet_name,version:prior.source_version,sourceDigest:prior.source_digest,width:prior.before_columns,
  },preimageDigest);
  const {statements}=settlement().prepareExactDailySettlementBatch(db,prior,preimage,preimageDigest,proof);
  stage='TRANSACTION';
  sqlite.exec('BEGIN IMMEDIATE');
  started=true;
  const [update,insert,history,assertion]=statements;
  stage='PROJECTION_TRANSITION';
  if(update.all().results.length!==1)return stage;
  stage='PREIMAGE_INSERT';
  if(insert.run().changes!==1)return stage;
  stage='AUDIT_INSERT';
  if(history.run().changes!==1)return stage;
  stage='BATCH_ASSERTION';
  if(assertion.all().results[0]?.ok!==1)return stage;
  stage='READBACK';
  const after=await readIncident();
  if(!after||after.projection_state!=='VERIFIED'||JSON.stringify({...after,projection_state:'IN_FLIGHT'})!==JSON.stringify(prior))return stage;
  const guard=settlement().verifiedHeldDailyGuard(after,preimageDigest,proof);
  if(!sqlite.prepare(`SELECT 1 WHERE ${guard.sql}`).get(...guard.args))return stage;
  if(read('SELECT count(*) AS n FROM pragma_foreign_key_check')?.n!==0)return 'FOREIGN_KEYS';
  sqlite.exec('ROLLBACK');
  started=false;
  stage='ROLLBACK_READBACK';
  if(JSON.stringify(await readIncident())!==JSON.stringify(prior)||
   JSON.stringify(privateCounts(prior))!==JSON.stringify(beforeCounts))return stage;
  return 'VERIFIED_ON_COPY';
 }catch{return stage;}
 finally{if(started)sqlite.exec('ROLLBACK');}
}

async function restoreCopy(env,dir,key,etag){
 const archive=join(dir,'backup.sql.gz'),sql=join(dir,'backup.sql'),db=join(dir,'restored.sqlite');
 const localEnv={PATH:process.env.PATH};
 const downloadEnv={...localEnv,CI:'true',CLOUDFLARE_ACCOUNT_ID:env.CLOUDFLARE_ACCOUNT_ID,CLOUDFLARE_API_TOKEN:env.CLOUDFLARE_API_TOKEN};
 execFileSync('node_modules/.bin/wrangler',['r2','object','get',
  `malipang-private-backups/${key}`,'--file',archive,'--remote'],
  {env:downloadEnv,stdio:'ignore',timeout:120000});
 const digest=createHash('md5');
 for await(const chunk of createReadStream(archive))digest.update(chunk);
 if(digest.digest('hex')!==etag)return null;
 const dump=openSync(sql,'wx',0o600);
 try{execFileSync('gzip',['-dc',archive],{env:localEnv,cwd:dir,stdio:['ignore',dump,'ignore'],timeout:120000});}
 finally{closeSync(dump);}
 const input=openSync(sql,'r');
 try{execFileSync('sqlite3',['-init','/dev/null','-safe','-batch','-bail',db],{env:localEnv,cwd:dir,stdio:[input,'ignore','ignore'],timeout:120000});}
 finally{closeSync(input);}
 return new DatabaseSync(db);
}

async function run(env){
 if(env.GITHUB_ACTIONS!=='true'||env.GITHUB_REF!=='refs/heads/main'||env.GITHUB_RUN_ATTEMPT!=='1'||
  !sha.test(env.EXPECTED_SHA??'')||env.GITHUB_SHA!==env.EXPECTED_SHA||!sha.test(env.BACKUP_SHA??'')||
  !runId.test(env.BACKUP_RUN_ID??'')||!env.RUNNER_TEMP||!env.GITHUB_TOKEN||!env.CLOUDFLARE_ACCOUNT_ID||
  !env.CLOUDFLARE_API_TOKEN||env.CONFIRMATION!==`REHEARSE HISTORICAL COPY ${env.EXPECTED_SHA.slice(0,7)}`)
  return 'INPUT';
 const evidence=parseProbeEvidence(env.MALIPANG_HISTORICAL_DAILY_PROBE);
 if(!evidence)return 'EVIDENCE_INPUT';
 const runUrl=`https://api.github.com/repos/Eak-dev/malipang-shop/actions/runs/${env.BACKUP_RUN_ID}`;
 let backup;
 const firstAttemptFetch=async(url,options)=>{
  const response=await fetch(url,options);
  if(url===runUrl){
   backup=await response.clone().json();
   if(backup.run_attempt!==1||backup.head_branch!=='main')throw Error('BACKUP_ATTEMPT');
  }
  return response;
 };
 try{await requireVerifiedBackup({...env,EXPECTED_SHA:env.BACKUP_SHA},firstAttemptFetch);}
 catch{return 'BACKUP_PROVENANCE';}
 const key=`d1/ops-rehearsal/${env.BACKUP_RUN_ID}-1.sql.gz`;
 const metadataUrl=new URL(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/r2/buckets/malipang-private-backups/objects`);
 metadataUrl.searchParams.set('prefix',key);
 let etag;
 try{
  const response=await fetch(metadataUrl,{headers:{authorization:'Bearer '+env.CLOUDFLARE_API_TOKEN},
   redirect:'error',signal:AbortSignal.timeout(20000)});
  const metadata=await response.json();
  if(!response.ok||metadata.success!==true)return 'BACKUP_OBJECT_PROVENANCE';
  etag=backupObjectEtag(metadata.result,key,backup);
  if(!etag)return 'BACKUP_OBJECT_PROVENANCE';
 }catch{return 'BACKUP_OBJECT_PROVENANCE';}
 const dir=mkdtempSync(join(env.RUNNER_TEMP,'issue296-isolated-'));
 let copy;
 try{
  try{copy=await restoreCopy(env,dir,key,etag);}
  catch{return 'RESTORE_COPY';}
  if(!copy)return 'BACKUP_OBJECT_CHECKSUM';
  copy.exec('PRAGMA foreign_keys=ON');
  if(copy.prepare('PRAGMA integrity_check').get()?.integrity_check!=='ok'||
   copy.prepare('SELECT count(*) AS n FROM pragma_foreign_key_check').get()?.n!==0)return 'COPY_INTEGRITY';
  const ledger=copy.prepare('SELECT name FROM d1_migrations ORDER BY id').all().map(row=>row.name);
  if(JSON.stringify(ledger)!==JSON.stringify(migrations()))return 'COPY_LEDGER';
  return await rehearseHistoricalBatch(copy,evidence);
 }finally{
  try{copy?.close();}finally{rmSync(dir,{recursive:true,force:true});}
 }
}

if(import.meta.url===pathToFileURL(process.argv[1]??'').href){
 process.umask(0o077);
 const result=await run(process.env).catch(()=> 'UNVERIFIED');
 console.log('HISTORICAL_BATCH_REHEARSAL '+result);
 if(result!=='VERIFIED_ON_COPY')process.exitCode=1;
}
