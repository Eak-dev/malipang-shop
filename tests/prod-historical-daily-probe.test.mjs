import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {parseProbeEvidence,runHistoricalDailyProbe} from '../scripts/prod-historical-daily-probe.mjs';

const sha='a'.repeat(40),version='11111111-2222-3333-4444-555555555555';
const digest=n=>String(n).repeat(64);
const receipt={incidentFingerprint:digest(1),archiveIdentityDigest:digest(2),archiveGridDigest:digest(3),
 approvedDeltaDigest:digest(4),liveGridDigest:digest(5)};
const expectedHash=createHash('sha256').update(JSON.stringify(['issue296-exact-daily-historical-receipt-v1',
 ...Object.values(receipt)])).digest('hex');
const evidence=JSON.stringify({receipt,preimageDigest:digest(6)});
const env={EXPECTED_SHA:sha,GITHUB_SHA:sha,GITHUB_REF:'refs/heads/main',GITHUB_RUN_ATTEMPT:'1',
 CONFIRMATION:'OWNER APPROVES HISTORICAL DAILY PROBE '+sha.slice(0,7),EXTERNAL_WRITERS_FENCED:'true',
 OWNER_SUPERVISING:'true',EXPECTED_WORKER_VERSION_SHA256:createHash('sha256').update(version).digest('hex'),
 CLOUDFLARE_ACCOUNT_ID:'account',CLOUDFLARE_API_TOKEN:'cf-test',MALIPANG_ADMIN_TOKEN:'admin-test',
 MALIPANG_WORKER_URL:'https://worker.example',MALIPANG_HISTORICAL_DAILY_PROBE:evidence};

function world({secondVersion=version,response={},status=200,workerResponse}={}){
 const calls=[];let deployments=0;
 const send=async (url,options)=>{
  calls.push({url:String(url),options});
  if(String(url).includes('api.github.com')){
   return Response.json({ref:'refs/heads/main',object:{type:'commit',sha}});
  }
  if(String(url).includes('api.cloudflare.com')){
   const id=deployments++===0?version:secondVersion;
   return Response.json({success:true,result:{deployments:[{versions:[{version_id:id,percentage:100}]}]}});
  }
  return workerResponse??Response.json({ok:true,outcome:'MATCHED',fingerprint:receipt.incidentFingerprint,
   servedVersion:version,historicalReceiptDigest:expectedHash,preimageDigest:digest(6),...response},{status});
 };
 return {calls,send};
}

test('incident-only release parses exactly a hash-only receipt and preserves canonical field order',()=>{
 assert.deepEqual(parseProbeEvidence(evidence),{receipt,preimageDigest:digest(6),pin:expectedHash});
 assert.equal(parseProbeEvidence(JSON.stringify({receipt:{...receipt,extra:'private'},preimageDigest:digest(6)})),null);
 assert.equal(parseProbeEvidence(JSON.stringify({receipt,preimageDigest:'bad'})),null);
});

test('operator reports only HTTP status and an allowlisted HELD stage',async()=>{
 const cases=[
  {status:409,response:{ok:false,outcome:'HELD',stage:'NOTICE',payload:'private'},diagnostic:' HTTP_409 STAGE_NOTICE'},
  {status:409,response:{ok:false,outcome:'HELD',stage:'NOTICE\nprivate'},diagnostic:' HTTP_409'},
  {status:409,response:{ok:false,outcome:'HELD',servedVersion:'other',stage:'FINAL_DAILY_GRID',reason:'SHEETS_HTTP_429'},diagnostic:' HTTP_409'},
  {status:409,response:{stage:'CONFIG'},diagnostic:' HTTP_409'},
  {status:503,response:{ok:false,outcome:'HELD',stage:'NOTICE'},diagnostic:' HTTP_503'},
  {workerResponse:new Response('private',{status:409}),diagnostic:' HTTP_409'},
  {response:{preimageDigest:digest(9)},diagnostic:' HTTP_200'},
 ];
 for(const {diagnostic,...options} of cases){
  const w=world(options);
  await assert.rejects(runHistoricalDailyProbe(env,w.send),{message:'PROBE_RESULT_UNVERIFIED'+diagnostic});
  assert.deepEqual(w.calls.map(c=>c.options.method),['GET','POST']);
 }
});

test('workflow CLI logs the bounded diagnostic on stderr and exits unsuccessfully',()=>{
 const fake=`globalThis.fetch=async url=>String(url).includes('api.cloudflare.com')
  ?Response.json({success:true,result:{deployments:[{versions:[{version_id:${JSON.stringify(version)},percentage:100}]}]}})
  :Response.json({ok:false,outcome:'HELD',servedVersion:${JSON.stringify(version)},stage:'POSTIMAGE',payload:'private-payload-marker',fingerprint:'private-fingerprint-marker'},{status:409});`;
 const script=fileURLToPath(new URL('../scripts/prod-historical-daily-probe.mjs',import.meta.url));
 const result=spawnSync(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(fake),script],{env,encoding:'utf8'});
 assert.equal(result.status,1);
 assert.equal(result.stdout,'');
 assert.equal(result.stderr,'PROBE_RESULT_UNVERIFIED HTTP_409 STAGE_POSTIMAGE\n');
});

test('operator workflow uses Production approval, shared release exclusion and a failing pipeline',()=>{
 const workflow=readFileSync(new URL('../.github/workflows/prod-historical-daily-probe.yml',import.meta.url),'utf8');
 assert.match(workflow,/workflow_dispatch:/);
 assert.match(workflow,/group: malipang-release-control\s+cancel-in-progress: false/);
 assert.match(workflow,/if: github\.ref == 'refs\/heads\/main'[\s\S]+environment: production/);
 assert.match(workflow,/timeout-minutes: \$\{\{ inputs\.action == 'SETTLE_HISTORICAL' && 20 \|\| 16 \}\}/);
 assert.match(workflow,/- name: Read the held DAILY incident\s+shell: bash[\s\S]+run: node scripts\/prod-historical-daily-probe\.mjs \| tee/);
 assert.match(workflow,/MALIPANG_HISTORICAL_DAILY_PROBE: \$\{\{ secrets\.MALIPANG_HISTORICAL_DAILY_PROBE \}\}/);
 assert.doesNotMatch(workflow,/inputs\.(receipt|fingerprint|preimageDigest)\b/);
});

test('operator sends only one historical PROBE between exact live-version reads',async()=>{
 const w=world();await runHistoricalDailyProbe(env,w.send);
 assert.deepEqual(w.calls.map(c=>c.options.method),['GET','POST','GET']);
 const r=w.calls[1];
 assert.equal(r.url,'https://worker.example/admin/stable-sync/exact-daily-settlement');
 assert.equal(r.options.headers['x-malipang-expected-worker-version'],version);
 assert.equal(r.options.redirect,'error');
 assert.deepEqual(JSON.parse(r.options.body),{action:'PROBE',fingerprint:receipt.incidentFingerprint,historicalReceipt:receipt});
});

test('historical settlement requires a fresh MATCHED proof and reads back once after a lost acknowledgement',async()=>{
 const approval=createHash('sha256').update(JSON.stringify(['issue296-historical-daily-settlement-v1',receipt.incidentFingerprint,expectedHash,digest(6)])).digest('hex');
 const config={...env,HISTORICAL_DAILY_ACTION:'SETTLE_HISTORICAL',CONFIRMATION:'OWNER APPROVES HISTORICAL DAILY SETTLE_HISTORICAL '+sha.slice(0,7),
  BACKUP_RUN_ID:'123',GITHUB_TOKEN:'fixture'};
 for(const mode of ['lost','missing-audit','bad-probe','expired-backup']){
  const actions=[],original=world().send;
  const send=async(url,options)=>{
   if(options.method==='GET')return original(url,options);
   const body=JSON.parse(options.body);actions.push(body.action);
   if(body.action==='PROBE')return world({response:mode==='bad-probe'?{preimageDigest:digest(9)}:{}}).send(url,options);
   if(body.action==='SETTLE_HISTORICAL')throw Error('private timeout');
   assert.deepEqual(body,{action:'INSPECT_HISTORICAL',fingerprint:receipt.incidentFingerprint});
   return Response.json({ok:true,outcome:'INSPECTED',servedVersion:version,fingerprint:receipt.incidentFingerprint,
    projectionState:'VERIFIED',preimageDigest:digest(6),historicalReceiptDigest:expectedHash,
    historicalSettlementDigest:mode==='missing-audit'?null:approval});
  };
  const verifyBackup=async()=>Date.now()-(mode==='expired-backup'?3600001:0);
  const run=runHistoricalDailyProbe(config,send,verifyBackup,{sleep:async()=>{}});
  if(mode==='lost')assert.equal(await run,'VERIFIED');
  else await assert.rejects(run,
   mode==='bad-probe'?/PROBE_RESULT_UNVERIFIED/:mode==='expired-backup'?/HISTORICAL_BACKUP_UNVERIFIED/:/HISTORICAL_SETTLEMENT_UNKNOWN_NO_RETRY/);
  assert.deepEqual(actions,['bad-probe','expired-backup'].includes(mode)?['PROBE']:['PROBE','SETTLE_HISTORICAL','INSPECT_HISTORICAL']);
 }
});

test('failed historical settlement retains only bounded diagnostics after one readback',async()=>{
 const config={...env,HISTORICAL_DAILY_ACTION:'SETTLE_HISTORICAL',
  CONFIRMATION:'OWNER APPROVES HISTORICAL DAILY SETTLE_HISTORICAL '+sha.slice(0,7),
  BACKUP_RUN_ID:'123',GITHUB_TOKEN:'fixture'};
 const approval='HISTORICAL_SETTLEMENT_APPROVAL',privateValue='private-response-marker';
 const cases=[
  {result:{ok:false,outcome:'HELD',stage:approval,payload:privateValue},diagnostic:'SETTLE_HTTP_409 SETTLE_OUTCOME_HELD SETTLE_STAGE_'+approval+' INSPECT_HTTP_200'},
  {result:{ok:false,outcome:'HELD',stage:'FINAL_DAILY_GRID',reason:'SHEETS_HTTP_429'},diagnostic:'SETTLE_HTTP_409 SETTLE_OUTCOME_HELD SETTLE_STAGE_FINAL_DAILY_GRID SETTLE_REASON_SHEETS_HTTP_429 INSPECT_HTTP_200'},
  {result:{ok:false,outcome:'HELD',stage:'FINAL_DAILY_GRID',reason:'SHEETS_HTTP_429',servedVersion:'other'},diagnostic:'SETTLE_HTTP_409 INSPECT_HTTP_200'},
  {result:{ok:false,outcome:'UNCERTAIN',stage:'SETTLEMENT',payload:privateValue},diagnostic:'SETTLE_HTTP_409 SETTLE_OUTCOME_UNCERTAIN SETTLE_STAGE_SETTLEMENT INSPECT_HTTP_200'},
  {result:{ok:false,outcome:'HELD',stage:'NOTICE\n'+privateValue},diagnostic:'SETTLE_HTTP_409 SETTLE_OUTCOME_HELD INSPECT_HTTP_200'},
  {result:{ok:false,outcome:privateValue,stage:'NOTICE'},diagnostic:'SETTLE_HTTP_409 INSPECT_HTTP_200'},
  {diagnostic:'SETTLE_NO_RESPONSE INSPECT_HTTP_200'},
  {result:{ok:false,outcome:'UNCERTAIN',stage:'READBACK'},verified:true},
 ];
 for(const {result,diagnostic,verified} of cases){
  const w=world(),actions=[];
  const send=async(url,options)=>{
   if(options.method==='GET')return w.send(url,options);
   const {action}=JSON.parse(options.body);
   actions.push(action);
   if(action==='PROBE')return w.send(url,options);
   if(action==='SETTLE_HISTORICAL'){
    if(!result)throw Error(privateValue);
    return Response.json({servedVersion:version,...result},{status:409});
   }
   const settlementDigest=createHash('sha256').update(JSON.stringify(
    ['issue296-historical-daily-settlement-v1',receipt.incidentFingerprint,expectedHash,digest(6)])).digest('hex');
   return Response.json({ok:true,outcome:'INSPECTED',servedVersion:version,fingerprint:receipt.incidentFingerprint,
    projectionState:verified?'VERIFIED':'IN_FLIGHT',preimageDigest:verified?digest(6):null,
    historicalReceiptDigest:verified?expectedHash:null,historicalSettlementDigest:verified?settlementDigest:null});
  };
  const run=runHistoricalDailyProbe(config,send,async()=>Date.now(),{sleep:async()=>{}});
  if(verified)assert.equal(await run,'VERIFIED');
  else await assert.rejects(run,{message:'HISTORICAL_SETTLEMENT_UNKNOWN_NO_RETRY '+diagnostic});
  assert.deepEqual(actions,['PROBE','SETTLE_HISTORICAL','INSPECT_HISTORICAL']);
 }
});

test('standalone historical inspection reports a missing response without a SETTLE diagnostic',async()=>{
 const config={...env,HISTORICAL_DAILY_ACTION:'INSPECT_HISTORICAL',
  CONFIRMATION:'OWNER APPROVES HISTORICAL DAILY INSPECT_HISTORICAL '+sha.slice(0,7)};
 const w=world(),actions=[];
 const send=async(url,options)=>{
  if(String(url).includes('api.cloudflare.com'))return w.send(url,options);
  actions.push(JSON.parse(options.body).action);
  throw Error('private-timeout-marker');
 };
 await assert.rejects(runHistoricalDailyProbe(config,send),{
  message:'HISTORICAL_SETTLEMENT_UNKNOWN_NO_RETRY INSPECT_NO_RESPONSE',
 });
 assert.deepEqual(actions,['INSPECT_HISTORICAL']);
});

test('historical settlement check makes one read-only request and verifies its evidence',async()=>{
 const action='CHECK_HISTORICAL_SETTLEMENT';
 const config={...env,HISTORICAL_DAILY_ACTION:action,
  CONFIRMATION:'OWNER APPROVES HISTORICAL DAILY '+action+' '+sha.slice(0,7)};
 const noBackup=async()=>assert.fail('read-only check must not consume a backup gate');
 const checked=world({response:{outcome:'READY_BEFORE_BATCH'}});
 assert.equal(await runHistoricalDailyProbe(config,checked.send,noBackup),'READY_BEFORE_BATCH');
 assert.deepEqual(checked.calls.map(call=>call.options.method),['GET','POST','GET']);
 assert.deepEqual(JSON.parse(checked.calls[1].options.body),{
  action,fingerprint:receipt.incidentFingerprint,historicalReceipt:receipt,preimageDigest:digest(6),
  externalWritersFenced:true,ownerSupervising:true,
 });
 const held=world({status:409,response:{ok:false,outcome:'HELD',stage:'HISTORICAL_AUDIT_GUARD',payload:'private-marker'}});
 await assert.rejects(runHistoricalDailyProbe(config,held.send,noBackup),{
  message:'CHECK_RESULT_UNVERIFIED HTTP_409 STAGE_HISTORICAL_AUDIT_GUARD',
 });
 assert.deepEqual(held.calls.map(call=>call.options.method),['GET','POST']);
 const stale=world({status:409,response:{ok:false,servedVersion:'different',outcome:'HELD',stage:'SETTLEMENT'}});
 await assert.rejects(runHistoricalDailyProbe(config,stale.send,noBackup),{message:'CHECK_RESULT_UNVERIFIED HTTP_409'});
 const mismatch=world({response:{outcome:'READY_BEFORE_BATCH',preimageDigest:digest(9)}});
 await assert.rejects(runHistoricalDailyProbe(config,mismatch.send,noBackup),{message:'CHECK_RESULT_UNVERIFIED HTTP_200'});
 const unfenced=world();
 await assert.rejects(runHistoricalDailyProbe({...config,EXTERNAL_WRITERS_FENCED:'false'},unfenced.send,noBackup),{message:'PROBE_INPUT_INVALID'});
 assert.equal(unfenced.calls.length,0);
});

test('operator rejects wrong authority or Worker before dispatch, and never retries a mismatched proof',async()=>{
 for(const bad of [{GITHUB_SHA:'b'.repeat(40)},{OWNER_SUPERVISING:'false'},{GITHUB_RUN_ATTEMPT:'2'}]){
  const w=world();await assert.rejects(runHistoricalDailyProbe({...env,...bad},w.send),/PROBE_INPUT_INVALID/);
  assert.equal(w.calls.length,0);
 }
 const wrongWorker=world();
 await assert.rejects(runHistoricalDailyProbe({...env,EXPECTED_WORKER_VERSION_SHA256:digest(9)},wrongWorker.send),/PROBE_WORKER_CHANGED/);
 assert.equal(wrongWorker.calls.length,1);
 const wrongProof=world({response:{preimageDigest:digest(9)}});
 await assert.rejects(runHistoricalDailyProbe(env,wrongProof.send),/PROBE_RESULT_UNVERIFIED/);
 assert.equal(wrongProof.calls.length,2);
 const drift=world({secondVersion:'22222222-2222-3333-4444-555555555555'});
 await assert.rejects(runHistoricalDailyProbe(env,drift.send),/PROBE_WORKER_CHANGED/);
 assert.equal(drift.calls.length,3);
});

test('paired diagnostic reproduces the dispatch cadence with two read-only requests and bounded evidence',async()=>{
 const action='CHECK_HISTORICAL_SETTLEMENT_PAIRED';
 const config={...env,HISTORICAL_DAILY_ACTION:action,
  CONFIRMATION:'OWNER APPROVES HISTORICAL DAILY '+action+' '+sha.slice(0,7)};
 for(const mode of ['ready','limited','untrusted','probe-drift','worker-drift']){
  const w=world(mode==='worker-drift'?{secondVersion:'22222222-2222-3333-4444-555555555555'}:{});
  const sequence=[];
  const send=async(url,options)=>{
   if(options.method==='GET'){sequence.push('VERSION');return w.send(url,options);}
   const body=JSON.parse(options.body);sequence.push(body.action);
   if(body.action==='PROBE')return world({response:mode==='probe-drift'?{preimageDigest:digest(9)}:{}}).send(url,options);
   assert.equal(body.action,'CHECK_HISTORICAL_SETTLEMENT');
   assert.equal(body.preimageDigest,digest(6));
   if(mode==='ready')return world({response:{outcome:'READY_BEFORE_BATCH'}}).send(url,options);
   return Response.json({ok:false,outcome:'HELD',stage:'FINAL_DAILY_GRID',servedVersion:version,
    reason:mode==='limited'?'SHEETS_HTTP_429':'SHEETS_HTTP_429\nprivate-marker',payload:'private-marker'},{status:409});
  };
  const run=runHistoricalDailyProbe(config,send,()=>assert.fail('paired read must never use the write gate'));
  if(mode==='ready')assert.equal(await run,'READY_BEFORE_BATCH_PAIRED');
  else await assert.rejects(run,{message:{
   limited:'CHECK_RESULT_UNVERIFIED HTTP_409 STAGE_FINAL_DAILY_GRID REASON_SHEETS_HTTP_429',
   untrusted:'CHECK_RESULT_UNVERIFIED HTTP_409 STAGE_FINAL_DAILY_GRID',
   'probe-drift':'PROBE_RESULT_UNVERIFIED HTTP_200','worker-drift':'PROBE_WORKER_CHANGED',
  }[mode]});
  assert.deepEqual(sequence,mode==='probe-drift'?['VERSION','PROBE']:mode==='worker-drift'?['VERSION','PROBE','VERSION']:
   ['VERSION','PROBE','VERSION','CHECK_HISTORICAL_SETTLEMENT',...(mode==='ready'?['VERSION']:[])]);
 }
});

test('historical SETTLE waits for the Sheets quota and revalidates main, Worker and backup before one dispatch',async()=>{
 const action='SETTLE_HISTORICAL';
 const config={...env,HISTORICAL_DAILY_ACTION:action,CONFIRMATION:'OWNER APPROVES HISTORICAL DAILY '+action+' '+sha.slice(0,7),
  BACKUP_RUN_ID:'123',GITHUB_TOKEN:'fixture'};
 const approval=createHash('sha256').update(JSON.stringify(['issue296-historical-daily-settlement-v1',receipt.incidentFingerprint,expectedHash,digest(6)])).digest('hex');
 for(const mode of ['ok','main-drift','worker-drift','backup-expired']){
  const calls=[];
  const start=Date.now();
  let now=start,sheetsReads=0,committed=false;
  const checked=world(mode==='worker-drift'?{secondVersion:'22222222-2222-3333-4444-555555555555'}:{});
  const send=async(url,options)=>{
   if(String(url).includes('api.cloudflare.com')){calls.push('VERSION');return checked.send(url,options);}
   if(String(url).includes('api.github.com')){
    calls.push('MAIN');
    assert.equal(String(url),'https://api.github.com/repos/Eak-dev/malipang-shop/git/ref/heads/main');
    return Response.json({ref:'refs/heads/main',object:{type:'commit',sha:mode==='main-drift'?'f'.repeat(40):sha}});
   }
   const {action}=JSON.parse(options.body);calls.push(action);
   if(action==='PROBE'){sheetsReads+=39;return checked.send(url,options);}
   if(action==='SETTLE_HISTORICAL'){
    sheetsReads+=39;
    if(sheetsReads>60)return Response.json({ok:false,outcome:'HELD',servedVersion:version,
     stage:'FINAL_LEGACY_COVERAGE',reason:'SHEETS_HTTP_429'},{status:409});
    committed=true;
    return checked.send(url,options);
   }
   assert.equal(action,'INSPECT_HISTORICAL');
   return Response.json({ok:true,outcome:'INSPECTED',
    servedVersion:version,fingerprint:receipt.incidentFingerprint,historicalReceiptDigest:expectedHash,
    preimageDigest:digest(6),projectionState:committed?'VERIFIED':'IN_FLIGHT',
    historicalSettlementDigest:committed?approval:null});
  };
  const sleep=async(ms)=>{
   calls.push('WAIT');assert.equal(ms,65000);
   now+=ms;sheetsReads=0;
  };
  const run=runHistoricalDailyProbe(config,send,async()=>start-(mode==='backup-expired'?3580000:0),{sleep,now:()=>now});
  if(mode==='ok')assert.equal(await run,'VERIFIED');
  else await assert.rejects(run,{message:{'main-drift':'PROBE_MAIN_CHANGED','worker-drift':'PROBE_WORKER_CHANGED',
   'backup-expired':'HISTORICAL_BACKUP_UNVERIFIED'}[mode]});
  assert.deepEqual(calls,['VERSION','PROBE','WAIT','MAIN',...(mode==='main-drift'?[]:['VERSION']),
   ...(mode==='ok'?['SETTLE_HISTORICAL','INSPECT_HISTORICAL','VERSION']:[])]);
 }
});
