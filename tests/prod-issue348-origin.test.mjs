import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
import test from 'node:test';
import evidence from '../dist/admin/exact-daily-proof-evidence.js';
import {expenseSqlite} from './helpers/expense-sqlite.mjs';
import {originApprovalDigest,runOrigin,validateOriginInputs} from '../scripts/prod-issue348-origin.mjs';

const sha='1'.repeat(40);
const version='11111111-2222-4333-8444-555555555555';
const workerHash=createHash('sha256').update(version).digest('hex');
const jobId='sync_11111111-2222-4333-8444-666666666666';
const book='synthetic-private-book';
const workbookSha256=createHash('sha256').update(book).digest('hex');
const databaseId=JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8')).d1_databases[0].database_id;
const scopeAction='READ_SCOPED_ORIGIN_SCOPE';
const preimage='2'.repeat(64);
const fence='3'.repeat(64);
const writer='4'.repeat(64);
const source='5'.repeat(64);
const incident={
  spreadsheet_id:book,claim_token:'synthetic-private-claim',job_id:jobId,trace_id:'private-trace',
  entity_id:'exp_private',source_version:1,source_revision:3,source_digest:source,
  sheet_id:2,sheet_name:'synthetic-daily',marker:'INSERT_'+'6'.repeat(32),target_row:6,
  before_rows:9,before_columns:29,before_digest:'7'.repeat(64),payload_digest:'8'.repeat(64),
  notice_stamp:'synthetic-stamp',notice_identity:'synthetic-notice',projection_state:'IN_FLIGHT',
  failed_id:'private-failed',failed_queue:'malipang-jobs',failed_trace:'private-trace',
  failed_key:'EXPENSE:exp_private:1',failed_error:'Error: STABLE_JOB_HOLD_UNCERTAIN',failed_attempts:1,
  failed_payload:JSON.stringify({kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_private',entityVersion:1,traceId:'private-trace'}),
  failed_created:'2026-12-12T00:00:01Z',failed_updated:'2026-12-12T00:00:01Z',failed_resolved:null,
};
const fingerprint=await evidence.failedDailyIncidentFingerprint(incident);
const env={
  EXPECTED_SHA:sha,GITHUB_SHA:sha,GITHUB_REF:'refs/heads/main',GITHUB_RUN_ATTEMPT:'1',
  GITHUB_REPOSITORY:'Eak-dev/malipang-shop',GITHUB_TOKEN:'synthetic-github',
  EXPECTED_WORKER_VERSION_SHA256:workerHash,ORIGIN_PHASE:'SETTLE',PRODUCTION_CHANGE:'450',
  BACKUP_RUN_ID:'123',DEPLOY_RUN_ID:'321',ORIGIN_CONFIRMATION:'OWNER APPROVES #348 SETTLE '+sha.slice(0,7),
  ORIGIN_FINGERPRINT:fingerprint,ORIGIN_PREIMAGE_SHA256:preimage,ORIGIN_FENCE_SHA256:fence,ORIGIN_WRITER_SHA256:writer,
  EXTERNAL_WRITERS_FENCED:'true',OWNER_SUPERVISING:'true',CLOUDFLARE_ACCOUNT_ID:'a'.repeat(32),
  CLOUDFLARE_API_TOKEN:'synthetic-cloudflare',MALIPANG_WORKER_URL:'https://worker.invalid',
  MALIPANG_ADMIN_TOKEN:'synthetic-admin-token-'.repeat(2),
};
const roundId='11111111-2222-4333-8444-999999999999';
const hash=value=>createHash('sha256').update(value).digest('hex');
const roundRef=hash(roundId);
const roundEvidence=JSON.stringify([[0,jobId,'VERIFIED','FULL_READBACK','e'.repeat(64),null]]);
const roundResult=hash(JSON.stringify(['MP348_RELEASE_ROUND_CLOSE_V2',roundId,book,fingerprint,3,roundEvidence]));
const roundEnv={...env,ORIGIN_PHASE:'ROUND_CLOSE',ROUND_ID_SHA256:roundRef,ROUND_RESULT_SHA256:roundResult,
  ORIGIN_CONFIRMATION:'OWNER APPROVES #348 ROUND_CLOSE '+sha.slice(0,7)};
const roundApproval=hash(JSON.stringify(['malipang-348-round-close-approval-v1',sha,workerHash,env.PRODUCTION_CHANGE,
  env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,fingerprint,roundRef,roundResult]));
const localMigrations=readdirSync(new URL('../migrations/',import.meta.url)).filter(name=>/^\d{4}_.+\.sql$/.test(name)).sort();
const backupLog=['export','backup_upload','backup_checksum','restore','integrity_before','foreign_keys_before',
  'preexisting_rows_unchanged','integrity_after','foreign_keys_after','smoke_all'].map(step=>'- '+step+': PASS').join('\n');

function world(mode='ok'){
  const writes=[],workerActions=[],calls=[],issuedQueries=[];
  let settled=['readback','readback-other-book'].includes(mode),grant=null,closed=mode==='round-closed',closeGrant=null;
  if(['existing','readback','readback-other-book'].includes(mode))grant={grant_id:'11111111-2222-4333-8444-777777777777',worker_version:version,preimage_digest:preimage};
  const result=rows=>Response.json({success:true,result:[{success:true,results:rows}]});
  const fetch=async(url,options={})=>{
    const link=new URL(url);
    calls.push(link.pathname);
    assert.notEqual(options.redirect,'follow');
    if(link.pathname.endsWith('/git/ref/heads/main'))
      return Response.json({ref:'refs/heads/main',object:{type:'commit',sha:(mode==='main-drift'||mode==='late-main-drift'&&grant)?'9'.repeat(40):sha}});
    if(link.pathname.endsWith('/issues/450'))return Response.json({state:'open',title:'[Production] #348',
      body:'Commit SHA: '+(mode==='issue-drift'?'9'.repeat(40):sha)+'\n#348',user:{login:'Eak-dev'},
      ...(mode==='pull-request-shape'?{pull_request:{}}:{})});
    if(link.pathname.endsWith('/issues/450/comments'))return Response.json([{
      user:{login:mode==='wrong-approver'?'outsider':'Eak-dev'},author_association:mode==='wrong-approver'?'MEMBER':'OWNER',
      body:'Approved #348 A operation SHA-256: '+originApprovalDigest(mode==='approval-drift'?{...env,ORIGIN_FENCE_SHA256:'1'.repeat(64)}:env,databaseId,workbookSha256)+
        '\nApproved #348 round close SHA-256: '+(mode==='round-approval-drift'?'0'.repeat(64):roundApproval),
    }]);
    if(link.pathname.endsWith('/runs/321'))return Response.json({path:'.github/workflows/prod-release-migrate-deploy.yml',
      event:'workflow_dispatch',status:'completed',conclusion:'success',head_sha:mode==='wrong-deployment-sha'?'8'.repeat(40):sha});
    if(link.pathname.endsWith('/runs/321/jobs'))return Response.json({jobs:[{id:4321,name:'release',status:'completed',
      conclusion:'success',steps:[{name:'Release operation',conclusion:'success'}]}]});
    if(link.pathname.endsWith('/jobs/4321/logs'))return new Response(null,{status:302,headers:{location:'https://logs.invalid/deploy'}});
    if(link.hostname==='logs.invalid'&&link.pathname==='/deploy')return new Response('- deployed_version_sha256: '+
      (mode==='wrong-deployment-version'?'8'.repeat(64):workerHash)+'\n- deploy: PASS');
    if(link.pathname.endsWith('/runs/123'))return Response.json({path:'.github/workflows/prod-ops-readonly.yml',
      event:'workflow_dispatch',status:'completed',conclusion:'success',head_sha:sha,created_at:new Date().toISOString()});
    if(link.pathname.endsWith('/runs/123/jobs'))return Response.json({jobs:[{id:1234,name:'ops',status:'completed',
      conclusion:'success',steps:[{name:'Backup and migration rehearsal',conclusion:'success'}]}]});
    if(link.pathname.endsWith('/jobs/1234/logs'))return new Response(null,{status:302,headers:{location:'https://logs.invalid/log'}});
    if(link.hostname==='logs.invalid')return new Response(mode==='bad-backup'?'':backupLog);
    if(link.pathname.endsWith('/deployments'))return Response.json({success:true,result:{deployments:
      [{versions:[{version_id:version,percentage:(mode==='mixed-rollout'||mode==='late-worker-drift'&&grant)?75:100}]}]}});
    if(link.pathname.endsWith('/versions/'+version))return Response.json({success:true,result:{id:version,resources:{bindings:[
      {name:'DB',type:'d1',database_id:mode==='db-mismatch'?'11111111-2222-4333-8444-000000000000':databaseId},
      ...Object.entries({ISSUE348_ROUND_ORIGIN_ENABLED:mode==='flags-off'?'false':'true',STABLE_RECOVERY_GATE_ENABLED:'false',
        MONTHLY_REPORT_OPERATOR_ENABLED:'true',APP_ENV:'production',RUNTIME_MODE:'production',
        ISSUE348_ROUND_READ_ENABLED:'true',ISSUE348_ROUND_CLOSE_ENABLED:'true',
        ISSUE348_ROUND_MIXED_CLOSE_ENABLED:mode==='round-mixed-off'?'false':'true',
      }).map(([name,text])=>({name,text,type:'plain_text'})),
    ]}}});
    if(link.pathname.endsWith('/query')){
      const {sql,params}=JSON.parse(options.body);
      assert.ok(params.every(item=>typeof item==='string'));
      if(sql.includes('FROM d1_migrations'))return result((mode==='ledger-drift'?localMigrations.slice(0,-1):localMigrations).map(name=>({name})));
      if(sql.startsWith('SELECT spreadsheet_id, legacy_sheet_id'))return result([{spreadsheet_id:mode==='readback-other-book'?'other-book':book,legacy_sheet_id:1,
        continuous_sheet_id:2,continuous_sheet_name:'synthetic-daily'}]);
      if(sql.startsWith('SELECT s.round_id, s.spreadsheet_id'))return result([{round_id:roundId,spreadsheet_id:book}]);
      if(sql.startsWith('SELECT revision,member_evidence FROM serial_pilot_release_round_mixed_ready')){
        assert.deepEqual(params,[roundId,book,fingerprint]);
        return result([{revision:3,member_evidence:mode==='round-preview-drift'?roundEvidence+' ':roundEvidence}]);
      }
      if(sql.startsWith('SELECT grant_digest FROM serial_pilot_release_round_close_grants'))return result(closeGrant?[{grant_digest:closeGrant}]:[]);
      if(sql.startsWith('INSERT INTO serial_pilot_release_round_close_grants')){
        if(mode==='round-before-grant-drift'&&sql.includes('m.revision=CAST(? AS INTEGER) AND m.member_evidence=?'))return result([]);
        if(sql.includes('m.member_evidence=?')){
          assert.deepEqual(params.slice(0,-1),[roundApproval,roundResult,version,roundId,book,fingerprint,'3',roundEvidence]);
          assert.ok(Number.isFinite(Date.parse(params.at(-1))));
        }
        writes.push('round-grant');
        closeGrant=roundApproval;
        if(mode==='round-grant-ack-lost')throw Error(book);
        return result([{grant_digest:closeGrant}]);
      }
      if(sql.includes("name='serial_pilot_release_round_mixed_integrity'"))return result([{ok:1}]);
      if(sql.startsWith('SELECT m.source_revision AS revision'))return result(closed?[{revision:3,
        member_evidence:roundEvidence,result_digest:roundResult,closed_at:'2026-12-13T00:00:00.000Z',selected_count:1}]:[]);
      if(sql.startsWith('SELECT grant_id, worker_version')){
        if(mode==='readback-other-book')assert.deepEqual(params,[fingerprint]);
        return result(grant?[grant]:[]);
      }
      if(sql.startsWith('SELECT r.grant_id FROM issue348_round_origin_receipts')){
        assert.deepEqual(params,[grant.grant_id,fingerprint]);
        return result(settled?[{grant_id:grant.grant_id}]:[]);
      }
      if(sql.startsWith('SELECT 1 AS present FROM issue348_round_origin_receipts'))return result([]);
      if(sql===evidence.DAILY_FAILED_INCIDENT_EVIDENCE_SQL){
        assert.deepEqual(params,[book]);
        if(mode==='no-candidate')return result([]);
        if(mode==='old-revision')return result([{...incident,source_version:2,failed_payload:
          JSON.stringify({...JSON.parse(incident.failed_payload),entityVersion:2})}]);
        if(mode==='verified-missing-preimage')return result([{...incident,projection_state:'VERIFIED'}]);
        return result([mode==='fingerprint-drift'?{...incident,trace_id:'drift'}:incident]);
      }
      if(sql.startsWith('SELECT preimage_digest FROM stable_expense_projection_preimages'))return result([]);
      if(sql.startsWith('SELECT 1 AS present FROM admin_audit'))return result(mode==='historical'?[{present:1}]:[]);
      if(sql.startsWith('INSERT INTO issue348_round_origin_grants')){
        assert.ok(sql.includes('RETURNING grant_id') && sql.includes('NOT EXISTS'));
        assert.ok(!sql.includes(book) && !sql.includes(jobId));
        assert.ok(params.includes(book) && params.includes(jobId));
        assert.equal(params[3],fence);
        writes.push('grant');
        issuedQueries.push({sql,params});
        grant={grant_id:params[0],worker_version:version,preimage_digest:preimage};
        if(mode==='lost-grant')throw new Error(book);
        return result([{grant_id:grant.grant_id}]);
      }
    }
    if(link.hostname==='worker.invalid'){
      assert.equal(options.headers['x-malipang-expected-worker-version'],version);
      const body=JSON.parse(options.body);
      workerActions.push(body.action);
      if(body.action===scopeAction){
        assert.deepEqual(body,{action:scopeAction});
        return Response.json({ok:true,outcome:'SCOPE_VERIFIED',servedVersion:version,
          workbookSha256:mode==='scope-book-drift'?'8'.repeat(64):workbookSha256,
          writerSha256:mode==='scope-writer-drift'?'8'.repeat(64):writer});
      }
      if(body.action==='PREPARE_ROUND_CLOSE'){
        assert.deepEqual(body,{action:'PREPARE_ROUND_CLOSE',roundId,fingerprint});
        return mode==='round-held'?Response.json({ok:false,outcome:'UNVERIFIED',servedVersion:version},{status:409}):
          Response.json({ok:true,outcome:closed?'CLOSED':'READY',servedVersion:version,resultDigest:roundResult});
      }
      if(body.action==='CLOSE_ROUND'){
        assert.equal(closeGrant,roundApproval);
        assert.deepEqual(body,{action:'CLOSE_ROUND',roundId,fingerprint,expectedResultDigest:roundResult,closeGrantDigest:roundApproval});
        writes.push('round-close');
        closed=true;
        if(mode==='round-ack-lost')throw Error(book);
        return Response.json({ok:true,outcome:'CLOSED',servedVersion:version,resultDigest:roundResult});
      }
      assert.equal(body.grantId,grant.grant_id);
      assert.equal(body.fingerprint,fingerprint);
      if(body.action==='SETTLE_SCOPED_ORIGIN'){
        assert.equal(body.jobId,jobId);
        if(mode==='held-worker')return Response.json({ok:false,outcome:'HELD',servedVersion:version,receipt:book},{status:409});
        settled=true;
        if(mode==='lost-worker')throw new Error(book);
      }
      if(!settled)return Response.json({ok:false,outcome:'NOT_FOUND',servedVersion:version},{status:409});
      return Response.json({ok:true,outcome:'SETTLED',servedVersion:version,receipt:{
        grantId:grant.grant_id,fingerprint,workerVersion:version,preimageDigest:preimage,jobId,externalFenceDigest:fence,
      }});
    }
    throw new Error('unexpected request '+link.pathname);
  };
  return {fetch,writes,workerActions,calls,issuedQueries};
}

test('protected origin rejects wrong branch, fork, unpinned confirmation, split fence, replay or a URL with credentials',()=>{
  assert.equal(validateOriginInputs(env).phase,'SETTLE');
  for(const changes of [{GITHUB_REF:'refs/heads/topic'},{GITHUB_REPOSITORY:'fork/malipang-shop'},{GITHUB_RUN_ATTEMPT:'2'},
    {ORIGIN_CONFIRMATION:'yes'},{EXTERNAL_WRITERS_FENCED:'false'},{ORIGIN_WRITER_SHA256:'invalid'},
    {MALIPANG_WORKER_URL:'https://token@worker.invalid'}]){
    assert.throws(()=>validateOriginInputs({...env,...changes}),/^Error: ISSUE348_/);
  }
});

test('protected origin issues one parameterized grant and performs one exact settlement',async()=>{
  const w=world();
  assert.deepEqual(await runOrigin(env,w.fetch),{status:'SETTLED'});
  assert.deepEqual(w.writes,['grant']);
  assert.deepEqual(w.workerActions,[scopeAction,'SETTLE_SCOPED_ORIGIN']);
});

test('preflight drift, missing candidate and an existing grant cause no production write',async()=>{
  for(const mode of ['main-drift','issue-drift','pull-request-shape','bad-backup','mixed-rollout','ledger-drift','fingerprint-drift',
    'flags-off','historical','existing','db-mismatch','wrong-deployment-sha','wrong-deployment-version']){
    const w=world(mode);
    await assert.rejects(runOrigin(env,w.fetch),/^Error: (ISSUE348_|MONTHLY_)/);
    assert.deepEqual(w.writes,[],mode);
    assert.deepEqual(w.workerActions,[],mode);
  }
  for(const mode of ['wrong-approver','approval-drift','scope-book-drift','scope-writer-drift']){
    const w=world(mode);
    await assert.rejects(runOrigin(env,w.fetch),/^Error: ISSUE348_/);
    assert.deepEqual(w.writes,[],mode);
    assert.deepEqual(w.workerActions,[scopeAction],mode);
  }
  for(const mode of ['no-candidate','old-revision','verified-missing-preimage']){
    const w=world(mode);
    assert.deepEqual(await runOrigin({...env,ORIGIN_PHASE:'INSPECT'},w.fetch),{status:'NO_ELIGIBLE_A'});
    assert.deepEqual(w.writes,[]);
    assert.deepEqual(w.workerActions,[]);
  }
});

test('inspect emits an approved-shape original fingerprint without credentials or raw identifiers',async()=>{
  const w=world();
  assert.deepEqual(await runOrigin({...env,ORIGIN_PHASE:'INSPECT',MALIPANG_ADMIN_TOKEN:''},w.fetch),{
    status:'ORIGIN_FOUND',fingerprintSha256:fingerprint,
  });
  assert.deepEqual(w.writes,[]);
  assert.deepEqual(w.workerActions,[]);
});

test('prepare emits only the exact approval digest and performs no mutation',async()=>{
  const w=world();
  const prep={...env,ORIGIN_PHASE:'PREPARE',ORIGIN_CONFIRMATION:''};
  assert.deepEqual(await runOrigin(prep,w.fetch),{status:'APPROVAL_READY',
    approvalSha256:originApprovalDigest(prep,databaseId,workbookSha256)});
  assert.deepEqual(w.writes,[]);
  assert.deepEqual(w.workerActions,[scopeAction]);
});

test('unknown grant or Worker acknowledgment stops without retry and recovery uses only a retained receipt',async()=>{
  for(const mode of ['lost-grant','lost-worker','held-worker','late-main-drift','late-worker-drift']){
    const w=world(mode);
    await assert.rejects(runOrigin(env,w.fetch),/ISSUE348_READBACK_REQUIRED/);
    assert.deepEqual(w.writes,['grant']);
    assert.deepEqual(w.workerActions,['lost-worker','held-worker'].includes(mode)?[scopeAction,'SETTLE_SCOPED_ORIGIN']:[scopeAction]);
    if(!mode.endsWith('drift')){
      const priorActions=[...w.workerActions];
      assert.deepEqual(await runOrigin({...env,ORIGIN_PHASE:'READBACK'},w.fetch),{
        status:mode==='lost-worker'?'SETTLED':'RECEIPT_NOT_OBSERVED',
      });
      assert.deepEqual(w.writes,['grant']);
      assert.deepEqual(w.workerActions,priorActions);
    }
  }
  for(const mode of ['readback','readback-other-book']){
    const w=world(mode);
    assert.deepEqual(await runOrigin({...env,ORIGIN_PHASE:'READBACK',MALIPANG_ADMIN_TOKEN:''},w.fetch),{status:'SETTLED'});
    assert.deepEqual(w.writes,[]);
    assert.deepEqual(w.workerActions,[]);
  }
});

test('an exact backup still needs to be fresh immediately before the grant and settlement',async t=>{
  for(const expiryPoint of ['approval','grant']){
    await t.test(expiryPoint,async t=>{
      const w=world(),originalTime=Date.now(),backupTime=originalTime-60*60*1000+500;
      let now=originalTime;
      t.mock.method(Date,'now',()=>now);
      const fetch=async(url,options)=>{
        const reply=await w.fetch(url,options),link=new URL(url);
        if(link.pathname.endsWith('/runs/123'))return Response.json({...await reply.json(),created_at:new Date(backupTime).toISOString()});
        if((expiryPoint==='approval'&&link.pathname.endsWith('/issues/450/comments'))||
           (expiryPoint==='grant'&&link.pathname.endsWith('/query')&&JSON.parse(options.body).sql.startsWith('INSERT INTO issue348_round_origin_grants')))now+=1000;
        return reply;
      };
      await assert.rejects(runOrigin(env,fetch),expiryPoint==='approval'?/ISSUE348_BACKUP_EXPIRED/:/ISSUE348_READBACK_REQUIRED/);
      assert.deepEqual(w.writes,expiryPoint==='approval'?[]:['grant']);
      assert.deepEqual(w.workerActions,[scopeAction]);
    });
  }
});

test('the parameterized grant statement runs on the migration schema and ignores an absent origin',async t=>{
  const w=world();
  await runOrigin(env,w.fetch);
  const {sql,params}=w.issuedQueries[0];
  const d1=expenseSqlite({draft:false});
  t.after(()=>d1.close());
  assert.deepEqual(d1.sqlite.prepare(sql).all(...params),[]);
  assert.equal(d1.sqlite.prepare('SELECT count(*) AS n FROM issue348_round_origin_grants').get().n,0);
});

test('round prepare reads only and protected close seals the exact approved snapshot once',async()=>{
  const w=world();
  assert.deepEqual(await runOrigin({...roundEnv,ORIGIN_PHASE:'ROUND_PREPARE_CLOSE'},w.fetch),{
    status:'ROUND_READY',resultDigest:roundResult,approvalSha256:roundApproval,
  });
  assert.deepEqual(w.writes,[]);
  assert.deepEqual(await runOrigin(roundEnv,w.fetch),{status:'ROUND_CLOSED',resultDigest:roundResult});
  assert.deepEqual(w.writes,['round-grant','round-close']);
  assert.deepEqual(await runOrigin(roundEnv,w.fetch),{status:'ROUND_CLOSED',resultDigest:roundResult});
  assert.deepEqual(w.writes,['round-grant','round-close']);
});

test('round close refuses missing mixed proof, disabled mixed close and changed approval',async()=>{
  for(const mode of ['round-held','round-mixed-off','round-approval-drift']){
    const w=world(mode);
    await assert.rejects(runOrigin(roundEnv,w.fetch),/^Error: ISSUE348_/);
    assert.deepEqual(w.writes,[]);
  }
  const w=world();
  await assert.rejects(runOrigin({...roundEnv,ROUND_RESULT_SHA256:'0'.repeat(64)},w.fetch),/ISSUE348_ROUND_PROOF_DRIFT/);
  assert.deepEqual(w.writes,[]);
});

test('the round grant requires the exact D1 snapshot approved through the Worker',async()=>{
  for(const mode of ['round-preview-drift','round-before-grant-drift']){
    const w=world(mode);
    await assert.rejects(runOrigin(roundEnv,w.fetch),/ISSUE348_ROUND_(PROOF_DRIFT|READBACK_REQUIRED)/);
    assert.deepEqual(w.writes,[]);
    assert.ok(!w.workerActions.includes('CLOSE_ROUND'));
  }
});

test('an expired backup cannot reserve a round grant after the prior-grant lookup',async t=>{
  const w=world(),originalTime=Date.now(),backupTime=originalTime-60*60*1000+500;
  let now=originalTime;
  t.mock.method(Date,'now',()=>now);
  const fetch=async(url,options)=>{
    const reply=await w.fetch(url,options),link=new URL(url);
    if(link.pathname.endsWith('/runs/123'))return Response.json({...await reply.json(),created_at:new Date(backupTime).toISOString()});
    if(link.pathname.endsWith('/query')&&JSON.parse(options.body).sql.startsWith('SELECT grant_digest FROM serial_pilot_release_round_close_grants'))now+=1000;
    return reply;
  };
  await assert.rejects(runOrigin(roundEnv,fetch),/ISSUE348_(BACKUP_EXPIRED|ROUND_READBACK_REQUIRED)/);
  assert.deepEqual(w.writes,[]);
  assert.ok(!w.workerActions.includes('CLOSE_ROUND'));
});

test('uncertain round close reads the durable original from canonical D1 without dispatch',async()=>{
  const w=world('round-ack-lost');
  await assert.rejects(runOrigin(roundEnv,w.fetch),/ISSUE348_ROUND_READBACK_REQUIRED/);
  const actions=[...w.workerActions];
  const result=await runOrigin({...roundEnv,ORIGIN_PHASE:'ROUND_READ',MALIPANG_ADMIN_TOKEN:''},w.fetch);
  assert.deepEqual(result,{status:'ROUND_CLOSED',resultDigest:roundResult});
  assert.deepEqual(w.writes,['round-grant','round-close']);
  assert.deepEqual(w.workerActions,actions);
});

test('an uncertain protected close grant never dispatches or issues a replacement grant',async()=>{
  const w=world('round-grant-ack-lost');
  await assert.rejects(runOrigin(roundEnv,w.fetch),/ISSUE348_ROUND_READBACK_REQUIRED/);
  await assert.rejects(runOrigin(roundEnv,w.fetch),/ISSUE348_ROUND_READBACK_REQUIRED/);
  assert.deepEqual(w.writes,['round-grant']);
  assert.ok(!w.workerActions.includes('CLOSE_ROUND'));
});
test('workflow guards main and serializes with the protected production operations',()=>{
  const workflow=readFileSync(new URL('../.github/workflows/prod-issue348-origin.yml',import.meta.url),'utf8');
  assert.match(workflow,/environment: production/);
  assert.match(workflow,/group: malipang-release-control/);
  assert.match(workflow,/cancel-in-progress: false/);
  assert.match(workflow,/options: .*ROUND_PREPARE_CLOSE, ROUND_CLOSE/);
  assert.match(workflow,/refs\/heads\/main/);
  assert.doesNotMatch(workflow,/pull_request_target|schedule:|continue-on-error:/);
});
