import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {runHistoricalExpenseRecovery} from '../scripts/prod-historical-expense-recovery.mjs';

const sha='a'.repeat(40), worker='4bcb87a2-fe7b-47d0-ad16-f589cf1a377f',proof='b'.repeat(64);
const sha256=value=>createHash('sha256').update(value).digest('hex');
const book='fixture-spreadsheet-01',scope=['exp_second','exp_first'];
const approved=sha256(JSON.stringify(['malipang-historical-expenses-v1',book,scope.slice().sort()]));
const now=Date.parse('2026-11-30T01:00:00.000Z');

function fixture(action, {unknown=false,pin=approved}={}){
 const probe=action==='PROBE'||action==='REPROBE';
 const resume=action==='RESUME'||action==='RESUME_STATUS';
 const env={
  EXPECTED_SHA:sha,GITHUB_SHA:sha,GITHUB_REF:'refs/heads/main',GITHUB_RUN_ATTEMPT:'1',GITHUB_TOKEN:'fixture-git',
  EXPECTED_WORKER_VERSION_SHA256:sha256(worker),HISTORICAL_EXPENSE_ACTION:action,HISTORICAL_EXPENSE_POSITION:'1',
  EXTERNAL_WRITERS_FENCED:'true',OWNER_SUPERVISING:'true',
  CLOUDFLARE_ACCOUNT_ID:'fixture-account',CLOUDFLARE_API_TOKEN:'fixture-cf',MALIPANG_ADMIN_TOKEN:'fixture-admin',
  MALIPANG_HISTORICAL_EXPENSE_SCOPE:JSON.stringify({book,scope}),
  CONFIRMATION:`OWNER APPROVES HISTORICAL EXPENSE ${action} ${sha.slice(0,7)}`,
  ...(probe?{}:{HISTORICAL_EXPENSE_PROOF_SHA256:proof}),
  ...(action==='ADMIT'||action==='RESUME'?{BACKUP_RUN_ID:'123'}:{})
 };
 const posts=[];
 const send=async(url,options)=>{
  const target=String(url);
  if(options.method==='POST'){
   posts.push({body:JSON.parse(options.body),header:options.headers['x-malipang-expected-worker-version']});
   if(unknown)throw Error('fixture ACK lost');
   return Response.json({ok:true,outcome:probe?'READY':resume?'RESUMED':'ADMITTED',...(probe?{proofDigest:proof}:{}),servedVersion:worker});
  }
  if(target.includes('api.github.com'))return Response.json({ref:'refs/heads/main',object:{type:'commit',sha}});
  if(target.includes('/deployments?'))return Response.json({success:true,result:{deployments:[{versions:[{version_id:worker,percentage:100}]}]}});
  if(target.endsWith('/versions/'+worker))return Response.json({success:true,result:{id:worker,resources:{bindings:[
   ['HISTORICAL_EXPENSE_RECOVERY_SHA256',pin],['STABLE_RECOVERY_GATE_ENABLED','true'],['MONTHLY_REPORT_OPERATOR_ENABLED','false']
  ].map(([name,text])=>({name,text,type:'plain_text'}))}}});
  throw Error('fixture unexpected URL');
 };
 return {env,posts,go:()=>runHistoricalExpenseRecovery(env,send,{wait:async()=>{},now:()=>now,verifyBackup:async()=>now-1000})};
}

test('probe binds the exact sorted target and returns only its approved proof digest',async()=>{
 const x=fixture('PROBE');
 assert.deepEqual(await x.go(),{outcome:'READY',proofDigest:proof});
 assert.deepEqual(x.posts,[{body:{action:'PROBE',expenseId:'exp_first',scope:['exp_first','exp_second'],externalWritersFenced:true,ownerSupervising:true},header:worker}]);
});

test('admission rejects a changed profile before issuing any POST',async()=>{
 const x=fixture('ADMIT',{pin:'f'.repeat(64)});
 await assert.rejects(x.go,/HISTORICAL_EXPENSE_PROFILE_UNVERIFIED/);
 assert.deepEqual(x.posts,[]);
});

test('a lost admission reply sends at most once and requires a separate inspect',async()=>{
 const x=fixture('ADMIT',{unknown:true});
 assert.deepEqual(await x.go(),{outcome:'ADMISSION_UNKNOWN'});
 assert.equal(x.posts.length,1);
 assert.equal(x.posts[0].body.proofDigest,proof);
 const inspect=fixture('INSPECT');
 assert.deepEqual(await inspect.go(),{outcome:'ADMITTED'});
});

test('a historical resume requires a new proof and fresh backup, with a separate receipt read',async()=>{
 const p=fixture('REPROBE');
 assert.deepEqual(await p.go(),{outcome:'READY',proofDigest:proof});
 assert.equal(p.posts[0].body.proofDigest,undefined);
 const noBackup=fixture('RESUME');
 delete noBackup.env.BACKUP_RUN_ID;
 await assert.rejects(noBackup.go,/HISTORICAL_EXPENSE_INPUT_INVALID/);
 assert.deepEqual(noBackup.posts,[]);
 const lost=fixture('RESUME',{unknown:true});
 assert.deepEqual(await lost.go(),{outcome:'ADMISSION_UNKNOWN'});
 assert.equal(lost.posts.length,1);
 assert.equal(lost.posts[0].body.proofDigest,proof);
 assert.deepEqual(await fixture('RESUME_STATUS').go(),{outcome:'RESUMED'});
});
