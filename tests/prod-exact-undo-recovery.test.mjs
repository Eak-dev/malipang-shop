import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {runExactUndoRecovery} from '../scripts/prod-exact-undo-recovery.mjs';

const sha='1'.repeat(40),pin='2'.repeat(64),version='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const hash=value=>createHash('sha256').update(value).digest('hex');
const versionHash=hash(version);
const now=Date.parse('2026-03-01T00:00:00Z');
const origin='https://malipang-backend-v5-2.eakkachai-dev.workers.dev';
const envFor=action=>({
 EXACT_UNDO_RECOVERY_ACTION:action,EXPECTED_SHA:sha,GITHUB_SHA:sha,GITHUB_REF:'refs/heads/main',GITHUB_RUN_ATTEMPT:'1',
 EXPECTED_WORKER_VERSION_SHA256:versionHash,PRE_CUTOVER_UNDO_RECOVERY_SHA256:pin,CONFIRMATION:`OWNER APPROVES PRE-CUTOVER UNDO ${action} ${sha.slice(0,7)}`,
 EXTERNAL_WRITERS_FENCED:'true',OWNER_SUPERVISING:'true',BACKUP_RUN_ID:'1234',GITHUB_TOKEN:'fixture-github',
 CLOUDFLARE_ACCOUNT_ID:'fixture-account',CLOUDFLARE_API_TOKEN:'fixture-cloudflare',MALIPANG_ADMIN_TOKEN:'fixture-admin',
 MALIPANG_WORKER_URL:origin,
});

function world({main=sha,traffic=100,gate='true',binding=pin,reply='NOTICE_SENT',lost=false}={}){
 const attempts=[],waits=[];
 const send=async (url,options)=>{
  const target=new URL(url);
  if(target.hostname==='api.github.com')return Response.json({ref:'refs/heads/main',object:{type:'commit',sha:main}});
  if(target.pathname.endsWith('/deployments'))return Response.json({success:true,result:{deployments:[{versions:[{version_id:version,percentage:traffic}]}]}});
  if(target.pathname.endsWith('/versions/'+version))return Response.json({success:true,result:{id:version,resources:{bindings:[
   {name:'PRE_CUTOVER_UNDO_RECOVERY_SHA256',type:'plain_text',text:binding},
   {name:'STABLE_RECOVERY_GATE_ENABLED',type:'plain_text',text:gate},
   {name:'MONTHLY_REPORT_OPERATOR_ENABLED',type:'plain_text',text:'false'},
  ]}}});
  assert.equal(target.origin,origin);
  assert.equal(target.pathname,'/admin/stable-sync/pre-cutover-undo-recovery');
  assert.equal(options.headers['x-malipang-expected-worker-version'],version);
  attempts.push(JSON.parse(options.body));
  if(lost)throw Error('fixture lost response');
  return Response.json({ok:true,outcome:reply,servedVersion:version});
 };
 return {attempts,waits,send,opts:{now:()=>now,verifyBackup:async()=>now-1000,wait:async ms=>{waits.push(ms);}}};
}

test('recovery runner sends one approved notice request with an exact Worker version',async()=>{
 const w=world();
 assert.equal(await runExactUndoRecovery(envFor('WRITE_NOTICE'),w.send,w.opts),'NOTICE_SENT');
 assert.deepEqual(w.attempts,[{action:'WRITE_NOTICE',fingerprint:pin,externalWritersFenced:true,ownerSupervising:true}]);
 assert.deepEqual(w.waits,[65_000]);
});

test('the only recovery after a lost reply is observation, for either mutation',async()=>{
 for(const [action,unknown] of [['WRITE_NOTICE','NOTICE_UNKNOWN'],['COMMIT','COMMIT_UNKNOWN']]){
  const w=world({lost:true});
  assert.equal(await runExactUndoRecovery(envFor(action),w.send,w.opts),unknown);
  assert.equal(w.attempts.length,1);
 }
 const w=world({reply:'COMPLETE'});
 const env=envFor('INSPECT');
 env.EXTERNAL_WRITERS_FENCED='false';
 env.OWNER_SUPERVISING='false';
 delete env.BACKUP_RUN_ID;
 assert.equal(await runExactUndoRecovery(env,w.send,w.opts),'COMPLETE');
 assert.deepEqual(w.attempts,[{action:'INSPECT',fingerprint:pin}]);
});

test('rejects current main, traffic, gate, claim, backup, supervision and URL drift before POST',async()=>{
 for(const [overrides,envOverrides,backup,code] of [
  [{main:'0'.repeat(40)},{},now-1000,'MAIN_CHANGED'],
  [{traffic:99},{},now-1000,'WORKER_CHANGED'],
  [{gate:'false'},{},now-1000,'BINDINGS_UNVERIFIED'],
  [{binding:'3'.repeat(64)},{},now-1000,'BINDINGS_UNVERIFIED'],
  [{},{},0,'BACKUP_UNVERIFIED'],
  [{},{OWNER_SUPERVISING:'false'},now-1000,'INPUT_INVALID'],
  [{},{MALIPANG_WORKER_URL:'https://wrong.example.test'},now-1000,'URL_INVALID'],
 ]){
  const w=world(overrides);
  await assert.rejects(runExactUndoRecovery({...envFor('COMMIT'),...envOverrides},w.send,{...w.opts,verifyBackup:async()=>backup}),new RegExp(code));
  assert.deepEqual(w.attempts,[]);
 }
});

test('recovery workflow has manual trigger, production review and no credentials in test steps',()=>{
 const workflow=readFileSync(new URL('../.github/workflows/prod-pre-cutover-undo-recovery.yml',import.meta.url),'utf8');
 assert.match(workflow,/workflow_dispatch:/);
 assert.doesNotMatch(workflow,/\n {2}(push|pull_request|schedule):/);
 assert.match(workflow,/if: github\.ref == 'refs\/heads\/main'/);
 assert.match(workflow,/environment: production/);
 assert.match(workflow,/group: malipang-release-control/);
 for(const step of workflow.split('\n      - ').slice(1)){
  assert.equal(step.includes('secrets.CLOUDFLARE_API_TOKEN'),step.includes('run: node scripts/prod-exact-undo-recovery.mjs'));
 }
});
