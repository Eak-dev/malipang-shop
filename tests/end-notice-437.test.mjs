import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {endNoticeApproval,runEndNotice} from '../scripts/prod-end-notice-437.mjs';
import {validateOriginInputs} from '../scripts/prod-issue348-origin.mjs';
import handler from '../dist/admin/handler.js';
import recovery from '../dist/admin/end-notice-recovery.js';

const version=crypto.randomUUID(),hash=v=>createHash('sha256').update(v).digest('hex');
const proof='d'.repeat(64),pin='a'.repeat(64),token='synthetic'.repeat(5);
const env={EXPECTED_SHA:'b'.repeat(40),GITHUB_SHA:'b'.repeat(40),GITHUB_REF:'refs/heads/main',
 GITHUB_RUN_ATTEMPT:'1',GITHUB_REPOSITORY:'Eak-dev/malipang-shop',GITHUB_TOKEN:'synthetic',
 EXPECTED_WORKER_VERSION_SHA256:hash(version),ORIGIN_PHASE:'END_NOTICE_RELEASE',PRODUCTION_CHANGE:'500',
 BACKUP_RUN_ID:'123',DEPLOY_RUN_ID:'321',ORIGIN_CONFIRMATION:'OWNER APPROVES #348 END_NOTICE_RELEASE bbbbbbb',
 ORIGIN_FINGERPRINT:pin,ORIGIN_PREIMAGE_SHA256:proof,ORIGIN_FENCE_SHA256:'c'.repeat(64),
 EXTERNAL_WRITERS_FENCED:'true',OWNER_SUPERVISING:'true',CLOUDFLARE_ACCOUNT_ID:'a'.repeat(32),
 CLOUDFLARE_API_TOKEN:'synthetic',MALIPANG_WORKER_URL:'https://worker.invalid',MALIPANG_ADMIN_TOKEN:token};

test('#437 write gate requires matching main, single attempt, approval, fresh external fence and proof',()=>{
 assert.equal(validateOriginInputs(env).phase,'END_NOTICE_RELEASE');
 for(const key of ['EXPECTED_SHA','GITHUB_SHA','GITHUB_REF','GITHUB_RUN_ATTEMPT','PRODUCTION_CHANGE','BACKUP_RUN_ID',
  'DEPLOY_RUN_ID','EXTERNAL_WRITERS_FENCED','OWNER_SUPERVISING','ORIGIN_FINGERPRINT','ORIGIN_PREIMAGE_SHA256',
  'ORIGIN_FENCE_SHA256','MALIPANG_ADMIN_TOKEN','ORIGIN_CONFIRMATION','EXPECTED_WORKER_VERSION_SHA256']){
  assert.throws(()=>validateOriginInputs({...env,[key]:''}),/ISSUE348/,key);
 }
 for(const key of ['EXPECTED_SHA','EXPECTED_WORKER_VERSION_SHA256','PRODUCTION_CHANGE','BACKUP_RUN_ID',
  'DEPLOY_RUN_ID','ORIGIN_FINGERPRINT','ORIGIN_PREIMAGE_SHA256','ORIGIN_FENCE_SHA256']){
  assert.notEqual(endNoticeApproval({...env,[key]:'changed'}),endNoticeApproval(env));
 }
});
test('#437 admin requires credentials and a matching Worker before D1',async()=>{
 const call=headers=>handler.handleAdmin(new Request('https://fixture.invalid/admin/stable-sync/end-notice-437',
  {method:'POST',headers,body:'{}'}),{ADMIN_TOKEN:token,CF_VERSION_METADATA:{id:version},get DB(){assert.fail('read before auth')}},{});
 assert.equal((await call({})).status,401);
 const auth={authorization:'Bearer '+token};
 assert.equal((await call(auth)).status,409);
 assert.equal((await call({...auth,'x-malipang-expected-worker-version':crypto.randomUUID()})).status,409);
});
test('#437 READY must follow the pause within this exact operation, near the hold',()=>{
 const e={notice_stamp:'2026-01-01 07:00:01',created_at:'2026-01-01T00:00:00.000Z',reviewed_at:'2026-01-01T00:00:45.220Z'};
 assert.ok(recovery.matchesReadyWindow(e,'2026-01-01 07:00:44'));
 for(const t of ['2026-01-01 07:00:01','2026-01-01 07:00:42','2026-01-01 07:00:46','not a timestamp'])
  assert.equal(recovery.matchesReadyWindow(e,t),false);
});
function harness({phase='END_NOTICE_RELEASE',lost=false,committed=true,old=false,already=false,denied=false}={}){
 const calls=[],ctx={env:{...env,ORIGIN_PHASE:phase},version,base:env.MALIPANG_WORKER_URL,
  backupCreatedAt:Date.now()-(old?3600000:1000),verifyProfile:async()=>calls.push('profile'),
  requireOwnerApproval:async line=>{calls.push('approval');if(denied)throw Error('missing');assert.equal(line,'Approved #437 END_NOTICE SHA-256: '+endNoticeApproval(env))},
  preflightWrite:async()=>calls.push('preflight'),
  d1:async(sql,args)=>{
   if(sql.startsWith('SELECT'))return already?[{reason:pin}]:[];
   assert.match(sql,/^INSERT INTO admin_audit/);calls.push('grant');
   const [id,p,secret,meta]=args;assert.equal(p,pin);assert.equal(JSON.parse(meta).proof,proof);
   ctx.secret=secret;return [{id}];
  },
  send:async(url,options)=>{
   assert.equal(url,env.MALIPANG_WORKER_URL+'/admin/stable-sync/end-notice-437');
   assert.equal(options.redirect,'error');assert.equal(options.headers['x-malipang-expected-worker-version'],version);
   const data=JSON.parse(options.body);calls.push(data.action);
   if(data.action==='RELEASE'){
    assert.equal(hash(data.nonce),ctx.secret);already=committed;
    if(lost)throw Error('timeout');
   }
   return Response.json({ok:true,outcome:({INSPECT:'PROVED',READBACK:'RECEIPT',RELEASE:'RELEASED'})[data.action],proof,servedVersion:version});
  }};
 return {calls,run:()=>runEndNotice(ctx)};
}
test('#437 INSPECT and READBACK issue no grant',async()=>{
 for(const phase of ['END_NOTICE_INSPECT','END_NOTICE_READBACK']){
  const {run,calls}=harness({phase});const result=await run();
  assert.equal(result.status,phase.endsWith('INSPECT')?'END_NOTICE_PROVED':'END_NOTICE_NO_RECEIPT');
  assert.ok(!calls.includes('grant')&&!calls.includes('RELEASE'));
 }
});
test('#437 approval and backup gates precede any grant',async()=>{
 for(const options of [{old:true},{denied:true}]){
  const {run,calls}=harness(options);await assert.rejects(run);assert.ok(!calls.includes('grant'));
 }
});
test('#437 acknowledgement loss reads one receipt and never resends',async()=>{
 for(const committed of [true,false]){
  const {run,calls}=harness({lost:true,committed});
  if(committed){assert.equal((await run()).status,'END_NOTICE_RECEIPT');assert.equal((await run()).status,'END_NOTICE_RECEIPT');}
  else await assert.rejects(run,/READBACK_REQUIRED/);
  assert.equal(calls.filter(c=>c==='RELEASE').length,1);assert.equal(calls.filter(c=>c==='grant').length,1);
 }
});
test('#437 prior release blocks new write and new authorization',async()=>{
 const {run,calls}=harness({already:true});
 assert.equal((await run()).status,'END_NOTICE_RECEIPT');assert.deepEqual(calls,['profile','READBACK']);
});
