import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {runHistoricalAnchorRaw} from '../scripts/prod-historical-anchor-raw.mjs';

const sha='a'.repeat(40), worker='4bcb87a2-fe7b-47d0-ad16-f589cf1a377f',proof='b'.repeat(64),pin='c'.repeat(64);
const sha256=value=>createHash('sha256').update(value).digest('hex');
const now=Date.parse('2026-12-01T01:00:00.000Z');

function fixture(action,{lose=false,backupMs=now-1000,changedAfterWait=false}={}){
 const env={
  EXPECTED_SHA:sha,GITHUB_SHA:sha,GITHUB_REF:'refs/heads/main',GITHUB_RUN_ATTEMPT:'1',GITHUB_TOKEN:'fixture-git',
  EXPECTED_WORKER_VERSION_SHA256:sha256(worker),ANCHOR_RAW_ACTION:action,
  EXTERNAL_WRITERS_FENCED:'true',OWNER_SUPERVISING:'true',
  CLOUDFLARE_ACCOUNT_ID:'fixture-account',CLOUDFLARE_API_TOKEN:'fixture-cf',MALIPANG_ADMIN_TOKEN:'fixture-admin',
  MALIPANG_HISTORICAL_ANCHOR_RAW_PIN:pin,CONFIRMATION:`OWNER APPROVES HISTORICAL ANCHOR RAW ${action} ${sha.slice(0,7)}`,
  ...(action==='PROBE'?{}:{ANCHOR_RAW_PROOF_SHA256:proof}),
  ...(action==='MIRROR'||action==='VERIFY'?{BACKUP_RUN_ID:'123'}:{})
 };
 const posts=[],waits=[];
 let backupRequests=0;
 const send=async(url,options)=>{
  const target=String(url);
  if(options.method==='POST'){
   const body=JSON.parse(options.body);
   posts.push({body,header:options.headers['x-malipang-expected-worker-version']});
   if(lose&&body.action!=='INSPECT')throw Error('fixture ACK lost');
   const outcomes={PROBE:'READY',MIRROR:'RAW_SENT',INSPECT:'DISPATCHED',VERIFY:'VERIFIED'};
   return Response.json({ok:true,outcome:outcomes[body.action],...(body.action==='PROBE'?{proofDigest:proof}:{}),
    servedVersion:worker,rawProviderError:'fixture-private-data'});
  }
  if(target.includes('api.github.com'))return Response.json({ref:'refs/heads/main',object:{type:'commit',sha:changedAfterWait&&waits.length?'d'.repeat(40):sha}});
  if(target.includes('/deployments?'))return Response.json({success:true,result:{deployments:[{versions:[{version_id:worker,percentage:100}]}]}});
  if(target.endsWith('/versions/'+worker))return Response.json({success:true,result:{id:worker,resources:{bindings:[
   ['ISSUE296_HISTORICAL_ANCHOR_RAW_SHA256',pin],['STABLE_RECOVERY_GATE_ENABLED','true'],['MONTHLY_REPORT_OPERATOR_ENABLED','false'],
   ['STABLE_PHASE1_ENABLED','true'],['STABLE_SHEETS_PACING_ENABLED','true'],['STABLE_CANCELLATION_PREIMAGE_ENABLED','true'],
   ['SHEETS_SYNC_ENABLED','true'],['CONTINUOUS_DAILY_ENABLED','true'],['STABLE_REDRIVE_HOLD_ENABLED','true'],
   ['HISTORICAL_EXPENSE_RECOVERY_SHA256','d'.repeat(64)]
  ].map(([name,text])=>({name,text,type:'plain_text'}))}}});
  throw Error('fixture unexpected URL');
 };
 return {env,posts,waits,backupRequests:()=>backupRequests,
  go:()=>runHistoricalAnchorRaw(env,send,{wait:async ms=>waits.push(ms),now:()=>now,
   verifyBackup:async()=>{backupRequests++;return backupMs;}})};
}

test('approved PROBE remains available after November and returns a sanitized observation digest',async()=>{
 const x=fixture('PROBE');
 assert.deepEqual(await x.go(),{outcome:'READY',proofDigest:proof});
 assert.deepEqual(x.posts,[{body:{action:'PROBE',fingerprint:pin,externalWritersFenced:true,ownerSupervising:true},header:worker}]);
 assert.equal(x.backupRequests(),0);
});

test('protected runner never sends when the pin, SHA or backup cannot be verified',async()=>{
 const changed=fixture('MIRROR',{changedAfterWait:true}),stale=fixture('VERIFY',{backupMs:now-3601_000}),wrong=fixture('MIRROR');
 wrong.env.MALIPANG_HISTORICAL_ANCHOR_RAW_PIN='e'.repeat(64);
 await assert.rejects(changed.go,/ANCHOR_RAW_MAIN_CHANGED/);
 await assert.rejects(stale.go,/ANCHOR_RAW_BACKUP_UNVERIFIED/);
 await assert.rejects(wrong.go,/ANCHOR_RAW_PROFILE_UNVERIFIED/);
 assert.deepEqual([...changed.posts,...stale.posts,...wrong.posts],[]);
});

test('unknown MIRROR result triggers only an inspection of the same attempt',async()=>{
 const x=fixture('MIRROR',{lose:true});
 assert.deepEqual(await x.go(),{outcome:'RESULT_UNKNOWN',stage:'DISPATCHED'});
 assert.deepEqual(x.waits,[75_000]);
 assert.deepEqual(x.posts.map(({body})=>[body.action,body.fingerprint,body.proofDigest]),[['MIRROR',pin,proof],['INSPECT',pin,proof]]);
 assert.equal(x.backupRequests(),1);
});
