import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {runPreDispatchDailyRecovery} from '../scripts/prod-pre-dispatch-daily-recovery.mjs';

const sha='a'.repeat(40),pin='b'.repeat(64),served='7bcb87a2-fe7b-47d0-ad16-f589cf1a377f';
const workerHash=createHash('sha256').update(served).digest('hex');
const now=1700000000000;
const bindings=Object.entries({
 PRE_DISPATCH_DAILY_INCIDENT_SHA256:pin,STABLE_RECOVERY_GATE_ENABLED:'false',SHEETS_SYNC_ENABLED:'true',
 STABLE_PHASE1_ENABLED:'true',STABLE_SHEETS_PACING_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true',
}).map(([name,text])=>({name,text,type:'plain_text'}));

function fixture(action='RESUME',outcome='DAILY_SENT'){
 const env={
  RECOVERY_ACTION:action,EXPECTED_SHA:sha,GITHUB_SHA:sha,GITHUB_REF:'refs/heads/main',GITHUB_RUN_ATTEMPT:'1',
  EXPECTED_WORKER_VERSION_SHA256:workerHash,CONFIRMATION:`OWNER APPROVES PRE-DISPATCH DAILY ${action} ${sha.slice(0,7)}`,
  EXTERNAL_WRITERS_FENCED:'true',OWNER_SUPERVISING:'true',BACKUP_RUN_ID:'101',
  CLOUDFLARE_ACCOUNT_ID:'account',CLOUDFLARE_API_TOKEN:'cloudflare',GITHUB_TOKEN:'github',MALIPANG_ADMIN_TOKEN:'admin',
 };
 const calls={post:0,backup:0,wait:0};
 const next={now,main:sha,reply:true,profile:bindings};
 const send=async (url,init)=>{
  if(url.startsWith('https://api.github.com/'))return Response.json({ref:'refs/heads/main',object:{type:'commit',sha:next.main}});
  if(url.endsWith('/deployments?per_page=1'))return Response.json({success:true,result:{deployments:[{versions:[{version_id:served,percentage:100}]}]}});
  if(url.endsWith('/versions/'+served))return Response.json({success:true,result:{id:served,resources:{bindings:next.profile}}});
  assert.ok(url.endsWith('/admin/stable-sync/pre-dispatch-daily-recovery'));
  assert.equal(init.method,'POST');
  assert.equal(init.headers['x-malipang-expected-worker-version'],served);
  assert.deepEqual(JSON.parse(init.body),{action,fingerprint:pin,externalWritersFenced:true,ownerSupervising:true});
  calls.post++;
  if(!next.reply)throw Error('synthetic lost response');
  return Response.json({ok:true,servedVersion:served,outcome});
 };
 const options={pin,now:()=>next.now,wait:async ms=>{assert.equal(ms,65000);calls.wait++;},
  verifyBackup:async()=>{calls.backup++;return now;}};
 return {env,calls,next,options,run:()=>runPreDispatchDailyRecovery(env,send,options)};
}

test('reserved DAILY workflow fails closed before sending if approval, profile or backup has changed',async()=>{
 const unconfirmed=fixture();
 unconfirmed.env.EXTERNAL_WRITERS_FENCED='false';
 await assert.rejects(unconfirmed.run(),/PRE_DISPATCH_DAILY_INPUT_INVALID/);
 assert.equal(unconfirmed.calls.post,0);

 const profile=fixture();
 profile.next.profile=bindings.filter(binding=>binding.name!=='PRE_DISPATCH_DAILY_INCIDENT_SHA256');
 await assert.rejects(profile.run(),/PRE_DISPATCH_DAILY_PROFILE_UNVERIFIED/);
 assert.equal(profile.calls.post,0);

 const expired=fixture();
 expired.options.wait=async()=>{expired.next.now+=60*60*1000+1;};
 await assert.rejects(expired.run(),/PRE_DISPATCH_DAILY_BACKUP_UNVERIFIED/);
 assert.equal(expired.calls.post,0);

 const changed=fixture();
 changed.options.wait=async()=>{changed.next.main='c'.repeat(40);};
 await assert.rejects(changed.run(),/PRE_DISPATCH_DAILY_MAIN_CHANGED/);
 assert.equal(changed.calls.post,0);
});

test('reserved DAILY workflow sends a write once and reports an unknown outcome without retry',async()=>{
 const lost=fixture();
 lost.next.reply=false;
 assert.equal(await lost.run(),'RESULT_UNKNOWN');
 assert.deepEqual(lost.calls,{post:1,backup:1,wait:1});
 const unexpected=fixture('FINALIZE','DAILY_SENT');
 assert.equal(await unexpected.run(),'RESULT_UNKNOWN');
 assert.equal(unexpected.calls.post,1);
});

test('reserved DAILY workflow can verify a positive result through the inspection action',async()=>{
 const inspection=fixture('INSPECT','NOTICE_MATCHED');
 delete inspection.env.BACKUP_RUN_ID;
 assert.equal(await inspection.run(),'NOTICE_MATCHED');
 assert.deepEqual(inspection.calls,{post:1,backup:0,wait:1});
});

for(const [scope,label,binding] of [
 ['NORMAL_NOTICE_429','NORMAL NOTICE 429','NORMAL_NOTICE_429_RECOVERY_SHA256'],
 ['NORMAL_RAW_TIMEOUT','NORMAL RAW TIMEOUT','NORMAL_RAW_TIMEOUT_RECOVERY_SHA256'],
 ['NORMAL_RAW_PREFLIGHT_429','NORMAL RAW PREFLIGHT 429','NORMAL_RAW_PREFLIGHT_429_RECOVERY_SHA256'],
 ['NORMAL_EXPIRED_DETAIL','NORMAL EXPIRED DETAIL','NORMAL_EXPIRED_DETAIL_RECOVERY_SHA256'],
 ['NORMAL_DETAIL_PREFLIGHT','NORMAL DETAIL PREFLIGHT','NORMAL_DETAIL_PREFLIGHT_RECOVERY_SHA256'],
 ['NORMAL_COMPLETED_NOTICE','NORMAL COMPLETED NOTICE','NORMAL_COMPLETED_NOTICE_RECOVERY_SHA256'],
])test(`${scope} requires its own pin and excludes DAILY mutation actions`,async()=>{
 const normal=fixture('PROBE','READY');
 normal.env.RECOVERY_SCOPE=scope;
 normal.env.CONFIRMATION=`OWNER APPROVES ${label} PROBE ${sha.slice(0,7)}`;
 await assert.rejects(normal.run(),/PRE_DISPATCH_DAILY_PROFILE_UNVERIFIED/);
 normal.next.profile=bindings.map(b=>b.name==='PRE_DISPATCH_DAILY_INCIDENT_SHA256'
  ?{...b,name:binding}:b);
 assert.equal(await normal.run(),'READY');
 const attemptedDaily=fixture();
 attemptedDaily.env.RECOVERY_SCOPE=scope;
 attemptedDaily.env.CONFIRMATION=`OWNER APPROVES ${label} RESUME ${sha.slice(0,7)}`;
 await assert.rejects(attemptedDaily.run(),/PRE_DISPATCH_DAILY_INPUT_INVALID/);
 assert.equal(attemptedDaily.calls.post,0);
});
