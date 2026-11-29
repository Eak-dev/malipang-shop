import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {runSerialHeldRawRecovery} from '../scripts/prod-serial-held-raw-recovery.mjs';

const sha='a'.repeat(40),worker='aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',fingerprint='b'.repeat(64);
const workerHash=createHash('sha256').update(worker).digest('hex');
const time=Date.parse('2026-11-29T00:00:00Z');
const env={GITHUB_REF:'refs/heads/main',GITHUB_SHA:sha,EXPECTED_SHA:sha,GITHUB_RUN_ATTEMPT:'1',
 EXPECTED_WORKER_VERSION_SHA256:workerHash,EXTERNAL_WRITERS_FENCED:'true',OWNER_SUPERVISING:'true',
 BACKUP_RUN_ID:'123',GITHUB_TOKEN:'github-fixture-token',CLOUDFLARE_ACCOUNT_ID:'fixture',
 CLOUDFLARE_API_TOKEN:'cloudflare-fixture-token',MALIPANG_ADMIN_TOKEN:'admin-fixture-token',
 MALIPANG_WORKER_URL:'https://worker.invalid',MALIPANG_SERIAL_HELD_RAW_RECOVERY_FINGERPRINT:fingerprint};
const runEnv=action=>({...env,SERIAL_HELD_RAW_RECOVERY_ACTION:action,
 CONFIRMATION:`OWNER APPROVES SERIAL HELD RAW ${action} ${sha.slice(0,7)}`});

function fixture({lost=false,probe='MATCHED',resume='ADVANCED',inspect=['ADVANCED','RESOLVED'],drift,backupAge=10_000,
  replyFields={}}={}){
 let now=time,mainReads=0,workerReads=0,backupReads=0;
 const calls=[],sleeps=[],bodies=[];
 const send=async(url,options)=>{
  const path=new URL(url).pathname;
  if(path.endsWith('/git/ref/heads/main')){
   calls.push('MAIN');assert.equal(options.headers.authorization,'Bearer '+env.GITHUB_TOKEN);
   return Response.json({ref:'refs/heads/main',object:{type:'commit',sha:++mainReads===2&&drift==='main'?'c'.repeat(40):sha}});
  }
  if(path.endsWith('/deployments')){
   calls.push('WORKER');assert.equal(options.headers.authorization,'Bearer '+env.CLOUDFLARE_API_TOKEN);
   return Response.json({success:true,result:{deployments:[{versions:[{version_id:worker,
    percentage:++workerReads===2&&drift==='worker'||workerReads===3&&drift==='terminal-worker'?95:100}]}]}});
  }
  assert.equal(new URL(url).origin,'https://worker.invalid');
  assert.equal(path,'/admin/stable-sync/serial-held-raw-recovery');
  assert.equal(options.method,'POST');
  assert.equal(options.redirect,'error');
  assert.equal(options.headers.authorization,'Bearer '+env.MALIPANG_ADMIN_TOKEN);
  assert.equal(options.headers['x-malipang-expected-worker-version'],worker);
  const body=JSON.parse(options.body),{action}=body;
  assert.equal(body.fingerprint,fingerprint);
  bodies.push(body);
  calls.push(action);
  if(action==='RESUME'&&lost)throw Error('private incident payload');
  const outcome=action==='PROBE'?probe:action==='RESUME'?resume:inspect.length>1?inspect.shift():inspect[0];
  return Response.json({ok:outcome!=='UNVERIFIED',outcome,servedVersion:action==='INSPECT'&&drift==='reply-version'?'another-worker':worker,
   ...replyFields[action]},
   {status:outcome==='UNVERIFIED'?409:200});
 };
 const hooks={now:()=>now,sleep:async ms=>{sleeps.push(ms);now+=ms;},
  verifyBackup:async(got,fetcher,maxAge)=>{
   assert.equal(got.BACKUP_RUN_ID,env.BACKUP_RUN_ID);assert.equal(got.EXPECTED_SHA,sha);
   assert.equal(fetcher,send);assert.equal(maxAge,3_600_000);
   calls.push('BACKUP');return time-backupAge+(++backupReads===2&&drift==='backup'?1000:0);
  }};
 return {send,hooks,calls,sleeps,bodies};
}

test('one fenced RESUME follows exact PROBE, quota wait and guard rechecks; terminal readback is independent of its ACK',async()=>{
 for(const lost of [false,true]){
  const f=fixture({lost});
  assert.equal(await runSerialHeldRawRecovery(runEnv('RESUME'),f.send,f.hooks),'RESOLVED');
  assert.deepEqual(f.calls,['MAIN','WORKER','BACKUP','PROBE','BACKUP','MAIN','WORKER','RESUME','INSPECT','WORKER','INSPECT','WORKER']);
  assert.deepEqual(f.sleeps,[65_000,60_000]);
    assert.deepEqual(f.bodies,f.bodies.map(({action})=>({action,fingerprint})));
 }
});

test('PROBE pause evidence is carried unchanged only in the single RESUME, including after a lost ACK',async()=>{
 const pauseDigest='d'.repeat(64);
 for(const lost of [false,true]){
  const f=fixture({lost,replyFields:{PROBE:{pauseDigest}},inspect:['RESOLVED']});
  assert.equal(await runSerialHeldRawRecovery(runEnv('RESUME'),f.send,f.hooks),'RESOLVED');
  assert.deepEqual(f.bodies,[{action:'PROBE',fingerprint},{action:'RESUME',fingerprint,pauseDigest},{action:'INSPECT',fingerprint}]);
  assert.deepEqual(f.sleeps,[65_000]);
 }
 const drift=fixture({resume:'UNVERIFIED',replyFields:{PROBE:{pauseDigest}},inspect:['RESOLVED']});
 await assert.rejects(runSerialHeldRawRecovery(runEnv('RESUME'),drift.send,drift.hooks),{message:'RAW_RECOVERY_RESUME_UNVERIFIED_NO_RETRY'});
 assert.deepEqual(drift.bodies,[{action:'PROBE',fingerprint},{action:'RESUME',fingerprint,pauseDigest},{action:'INSPECT',fingerprint}]);
});

test('malformed or unexpected PROBE fields stop before waiting or dispatching RESUME',async()=>{
 const pauseDigest='d'.repeat(64);
 for(const options of [
  ...[null,0,[pauseDigest],'D'.repeat(64),'d'.repeat(63),'d'.repeat(65)].map(value=>({replyFields:{PROBE:{pauseDigest:value}}})),
  {replyFields:{PROBE:{pauseDigest,privateRow:'private incident payload'}}},
  {probe:'UNVERIFIED',replyFields:{PROBE:{pauseDigest}}},
  {probe:'RESOLVED',replyFields:{PROBE:{pauseDigest}}},
 ]){
  const f=fixture(options);
  await assert.rejects(runSerialHeldRawRecovery(runEnv('RESUME'),f.send,f.hooks),{message:'RAW_RECOVERY_PROBE_UNVERIFIED'});
  assert.deepEqual(f.bodies,[{action:'PROBE',fingerprint}]);
  assert.deepEqual(f.sleeps,[]);
 }
});

test('pause evidence outside a successful PROBE is rejected without a second mutation',async()=>{
 const pauseDigest='d'.repeat(64);
 for(const [replyFields,reason] of [
  [{RESUME:{pauseDigest}},'RESUME_UNVERIFIED_NO_RETRY'],
  [{INSPECT:{pauseDigest}},'INSPECT_UNVERIFIED_NO_RETRY'],
 ]){
  const f=fixture({replyFields,inspect:['RESOLVED']});
  await assert.rejects(runSerialHeldRawRecovery(runEnv('RESUME'),f.send,f.hooks),{message:`RAW_RECOVERY_${reason}`});
  assert.deepEqual(f.bodies,[{action:'PROBE',fingerprint},{action:'RESUME',fingerprint},{action:'INSPECT',fingerprint}]);
 }
});

test('reviewed SHA, live Worker, exact PROBE and live backup window must agree before RESUME',async()=>{
 for(const [options,reason] of [[{drift:'main'},'MAIN_CHANGED'],[{drift:'worker'},'WORKER_CHANGED'],
  [{backupAge:3_560_000},'BACKUP_UNVERIFIED'],[{drift:'backup'},'BACKUP_UNVERIFIED'],[{probe:'UNVERIFIED'},'PROBE_UNVERIFIED']]){
  const f=fixture(options);
  await assert.rejects(runSerialHeldRawRecovery(runEnv('RESUME'),f.send,f.hooks),{message:`RAW_RECOVERY_${reason}`});
  assert.ok(!f.calls.includes('RESUME'));
 }
 for(const override of [{OWNER_SUPERVISING:'false'},{EXTERNAL_WRITERS_FENCED:'false'},{GITHUB_REF:'refs/heads/branch'},
  {GITHUB_RUN_ATTEMPT:'2'},{CONFIRMATION:'YES'},{MALIPANG_SERIAL_HELD_RAW_RECOVERY_FINGERPRINT:'unsafely broad'}]){
  const f=fixture();
  await assert.rejects(runSerialHeldRawRecovery({...runEnv('RESUME'),...override},f.send,f.hooks),{message:'RAW_RECOVERY_INPUT_INVALID'});
  assert.deepEqual(f.calls,[]);
 }
});

test('an explicit refusal or wrong serving version cannot be converted into a terminal result',async()=>{
 for(const [options,reason] of [
  [{resume:'UNVERIFIED'},'RESUME_UNVERIFIED_NO_RETRY'],
  [{drift:'reply-version'},'INSPECT_UNVERIFIED_NO_RETRY'],
  [{drift:'terminal-worker'},'WORKER_CHANGED'],
 ]){
  const f=fixture({inspect:['RESOLVED'],...options});
  await assert.rejects(runSerialHeldRawRecovery(runEnv('RESUME'),f.send,f.hooks),{message:`RAW_RECOVERY_${reason}`});
  assert.deepEqual(f.calls.filter(x=>['PROBE','RESUME','INSPECT'].includes(x)),['PROBE','RESUME','INSPECT']);
 }
});

test('inspect-only does not send RESUME, and unverified evidence after lost ACK never repeats or grants success',async()=>{
 const read=fixture({inspect:['RESOLVED']});
 assert.equal(await runSerialHeldRawRecovery(runEnv('INSPECT'),read.send,read.hooks),'RESOLVED');
 assert.deepEqual(read.calls,['MAIN','WORKER','INSPECT','WORKER']);
 const proof=fixture();
 assert.equal(await runSerialHeldRawRecovery(runEnv('PROBE'),proof.send,proof.hooks),'MATCHED');
 assert.deepEqual(proof.calls,['MAIN','WORKER','PROBE','WORKER']);
 const lost=fixture({lost:true,inspect:['UNVERIFIED']});
 await assert.rejects(runSerialHeldRawRecovery(runEnv('RESUME'),lost.send,lost.hooks),{message:'RAW_RECOVERY_INSPECT_UNVERIFIED_NO_RETRY'});
 assert.deepEqual(lost.calls.filter(x=>['PROBE','RESUME','INSPECT'].includes(x)),['PROBE','RESUME','INSPECT']);
});

test('ADVANCED is nonterminal and terminal polling is bounded',async()=>{
 const f=fixture({inspect:['ADVANCED']});
 await assert.rejects(runSerialHeldRawRecovery(runEnv('INSPECT'),f.send,f.hooks),{message:'RAW_RECOVERY_INSPECT_TIMEOUT_NO_RETRY'});
 assert.equal(f.calls.filter(a=>a==='INSPECT').length,16);
 assert.equal(f.sleeps.length,15);
 assert.ok(!f.calls.includes('RESUME'));
});

test('CLI logs neither private provider errors nor the candidate pin',()=>{
 const fake=`globalThis.fetch=async (url)=>{
   const path=new URL(url).pathname;
   if(path.endsWith('/git/ref/heads/main'))return Response.json({ref:'refs/heads/main',object:{type:'commit',sha:${JSON.stringify(sha)}}});
   if(path.endsWith('/deployments'))return Response.json({success:true,result:{deployments:[{versions:[{version_id:${JSON.stringify(worker)},percentage:100}]}]}});
   throw Error('private incident payload');
  };`;
 const script=fileURLToPath(new URL('../scripts/prod-serial-held-raw-recovery.mjs',import.meta.url));
 const result=spawnSync(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(fake),script],{env:runEnv('PROBE'),encoding:'utf8'});
 assert.equal(result.status,1);
 assert.equal(result.stdout,'');
 assert.equal(result.stderr,'RAW_RECOVERY_PROBE_UNVERIFIED\n');
 assert.doesNotMatch(result.stderr,/private incident payload|fixture-token/);
 assert.ok(!result.stderr.includes(fingerprint));
});

test('CLI prints only MATCHED for a valid PROBE with private pause evidence',()=>{
 const pauseDigest='d'.repeat(64);
 const fake=`globalThis.fetch=async (url)=>{
   const path=new URL(url).pathname;
   if(path.endsWith('/git/ref/heads/main'))return Response.json({ref:'refs/heads/main',object:{type:'commit',sha:${JSON.stringify(sha)}}});
   if(path.endsWith('/deployments'))return Response.json({success:true,result:{deployments:[{versions:[{version_id:${JSON.stringify(worker)},percentage:100}]}]}});
   return Response.json({ok:true,outcome:'MATCHED',servedVersion:${JSON.stringify(worker)},pauseDigest:${JSON.stringify(pauseDigest)}});
  };`;
 const script=fileURLToPath(new URL('../scripts/prod-serial-held-raw-recovery.mjs',import.meta.url));
 const result=spawnSync(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(fake),script],{env:runEnv('PROBE'),encoding:'utf8'});
 assert.equal(result.status,0);
 assert.equal(result.stdout,'RAW_RECOVERY_MATCHED\n');
 assert.equal(result.stderr,'');
});

test('workflow uses exact main, protected production and the shared release lock, keeping the candidate out of dispatch inputs',()=>{
 const yaml=readFileSync(new URL('../.github/workflows/prod-serial-held-raw-recovery.yml',import.meta.url),'utf8');
 assert.match(yaml,/workflow_dispatch:/);
 assert.match(yaml,/group: malipang-release-control\s+cancel-in-progress: false/);
 assert.match(yaml,/if: github\.ref == 'refs\/heads\/main'[\s\S]+environment: production/);
 assert.match(yaml,/git ls-remote origin refs\/heads\/main/);
 assert.match(yaml,/MALIPANG_SERIAL_HELD_RAW_RECOVERY_FINGERPRINT: \$\{\{ secrets\.MALIPANG_SERIAL_HELD_RAW_RECOVERY_FINGERPRINT \}\}/);
 assert.doesNotMatch(yaml,/inputs\.(fingerprint|receipt)\b/);
});
