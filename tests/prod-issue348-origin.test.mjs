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
const closePrior='a'.repeat(64);
const closeApprovalFor=(prior='')=>hash(JSON.stringify(['malipang-348-round-close-approval-v2',sha,workerHash,env.PRODUCTION_CHANGE,
  env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,fingerprint,roundRef,roundResult,prior]));
const roundApproval=closeApprovalFor();
const openJobsSha=hash('malipang:issue348:round-open-jobs:v1\n'+JSON.stringify([jobId]));
const openBits=hash(JSON.stringify(['malipang-348-round-open-id-v1',book,fingerprint,preimage])).slice(0,32);
const openId=openBits.slice(0,8)+'-'+openBits.slice(8,12)+'-4'+openBits.slice(13,16)+'-8'+openBits.slice(17,20)+'-'+openBits.slice(20);
const openRef=hash(openId);
const openPrior='c'.repeat(64);
const openApprovalFor=(prior='')=>hash(JSON.stringify(['malipang-348-round-open-approval-v2',sha,workerHash,env.PRODUCTION_CHANGE,
  env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,fingerprint,preimage,openRef,3,openJobsSha,prior]));
const openApproval=openApprovalFor();
const openEnv={...env,ORIGIN_PHASE:'ROUND_OPEN',ROUND_SELECTION_SHA256:openJobsSha,
  ORIGIN_CONFIRMATION:'OWNER APPROVES #348 ROUND_OPEN '+sha.slice(0,7)};
const localMigrations=readdirSync(new URL('../migrations/',import.meta.url)).filter(name=>/^\d{4}_.+\.sql$/.test(name)).sort();
const backupLog=['export','backup_upload','backup_checksum','restore','integrity_before','foreign_keys_before',
  'preexisting_rows_unchanged','integrity_after','foreign_keys_after','smoke_all'].map(step=>'- '+step+': PASS').join('\n');

function world(mode='ok'){
  const writes=[],workerActions=[],calls=[],issuedQueries=[];
  let settled=['readback','readback-other-book'].includes(mode),grant=null,closed=mode==='round-closed',closeGrant=null,openGrant=null,opened=false;
  const priorClose=mode==='round-approval-expired'?closePrior:null;
  closeGrant=priorClose;
  let closeGrantState=priorClose?'EXPIRED':'PENDING';
  const expectedCloseApproval=closeApprovalFor(priorClose??'');
  const priorOpen=['open-approval-pending','open-approval-expired'].includes(mode)?openPrior:null;
  openGrant=priorOpen;
  let openGrantState=mode==='open-approval-expired'?'EXPIRED':'PENDING';
  const expectedOpenApproval=openApprovalFor(priorOpen??'');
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
        '\nApproved #348 round close SHA-256: '+(mode==='round-approval-drift'?'0'.repeat(64):expectedCloseApproval)+
        '\nApproved #348 round open SHA-256: '+expectedOpenApproval,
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
        ISSUE348_ROUND_READ_ENABLED:'true',ISSUE348_ROUND_CLOSE_ENABLED:'true',ISSUE348_ROUND_OPEN_ENABLED:'true',
        ISSUE348_ROUND_MIXED_CLOSE_ENABLED:mode==='round-mixed-off'?'false':'true',
      }).map(([name,text])=>({name,text,type:'plain_text'})),
    ]}}});
    if(link.pathname.endsWith('/query')){
      const {sql,params}=JSON.parse(options.body);
      assert.ok(params.every(item=>typeof item==='string'));
      if(sql.includes('FROM d1_migrations'))return result((mode==='ledger-drift'?localMigrations.slice(0,-1):localMigrations).map(name=>({name})));
      if(sql.startsWith('SELECT spreadsheet_id, legacy_sheet_id'))return result([{spreadsheet_id:mode==='readback-other-book'?'other-book':book,legacy_sheet_id:1,
        continuous_sheet_id:2,continuous_sheet_name:'synthetic-daily'}]);
      if(sql.startsWith('SELECT o.round_id,o.spreadsheet_id')){
        assert.deepEqual(params,[fingerprint,preimage]);
        return result(opened?[{round_id:openId,spreadsheet_id:book,state:'OPEN',selected_count:1,
          ordered_jobs:JSON.stringify([jobId]),jobs_sha256:openJobsSha}]:[]);
      }
      if(sql.startsWith('SELECT g.grant_digest,g.round_id,g.spreadsheet_id,g.jobs_sha256')){
        assert.deepEqual(params,[fingerprint,preimage]);
        return result(openGrant?[{grant_digest:openGrant,round_id:openId,spreadsheet_id:book,jobs_sha256:openJobsSha,state:openGrantState}]:[]);
      }
      if(sql.startsWith('INSERT INTO issue348_round_open_approvals')){
        assert.ok(sql.includes('json_group_array(job_id)')&&sql.includes('stable_expense_projection_preimages'));
        assert.deepEqual(params.slice(0,8),[expectedOpenApproval,openId,book,fingerprint,preimage,'3',openJobsSha,version]);
        assert.ok(sql.includes("min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes'),?)"));
        assert.equal(params[8],params.at(-1));
        assert.equal(params.at(-3),priorOpen??'');
        assert.ok(params.includes(JSON.stringify([jobId])));
        if(mode==='open-source-drift')return result([]);
        openGrant=expectedOpenApproval;
        openGrantState='PENDING';
        writes.push('open-grant');
        issuedQueries.push({sql,params});
        if(mode==='open-lost-grant')throw Error(book);
        return result([{grant_digest:openGrant}]);
      }
      if(sql.startsWith('SELECT s.round_id, s.spreadsheet_id'))return result([{round_id:roundId,spreadsheet_id:book}]);
      if(sql.startsWith('SELECT revision,member_evidence FROM serial_pilot_release_round_mixed_ready')){
        assert.deepEqual(params,[roundId,book,fingerprint]);
        return result([{revision:3,member_evidence:mode==='round-preview-drift'?roundEvidence+' ':roundEvidence}]);
      }
      if(sql.startsWith('SELECT grant_digest,result_digest,')){
        assert.deepEqual(params,[roundId,book,fingerprint]);
        return result(closeGrant?[{grant_digest:closeGrant,result_digest:roundResult,state:closeGrantState}]:[]);
      }
      if(sql.startsWith('INSERT INTO serial_pilot_release_round_close_grants')){
        if(mode==='round-before-grant-drift'&&sql.includes('m.revision=CAST(? AS INTEGER) AND m.member_evidence=?'))return result([]);
        if(sql.includes('m.member_evidence=?')){
          assert.deepEqual(params.slice(0,3),[expectedCloseApproval,roundResult,version]);
          assert.deepEqual(params.slice(4,-2),[roundId,book,fingerprint,'3',roundEvidence]);
          assert.ok(sql.includes("min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes'),?)"));
          assert.ok(Number.isFinite(Date.parse(params[3])));
          assert.equal(params[3],params.at(-2));
          assert.equal(params.at(-1),priorClose??'');
        }
        writes.push('round-grant');
        closeGrant=expectedCloseApproval;
        closeGrantState='PENDING';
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
        if(mode==='verified-missing-preimage'||mode.startsWith('open-'))return result([{...incident,projection_state:'VERIFIED'}]);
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
      if(body.action==='PREPARE_SCOPED_ROUND_OPEN'){
        assert.deepEqual(body,{action:'PREPARE_SCOPED_ROUND_OPEN',fingerprint,preimageDigest:preimage});
        return Response.json({ok:true,outcome:'PREPARED',jobs:[jobId],jobsSha256:mode==='open-digest-drift'?'0'.repeat(64):openJobsSha,
          servedVersion:version,sourceRevision:3});
      }
      if(body.action==='OPEN_SCOPED_ROUND'){
        assert.equal(openGrant,expectedOpenApproval);
        assert.deepEqual(body,{action:'OPEN_SCOPED_ROUND',roundId:openId,fingerprint,preimageDigest:preimage,jobs:[jobId],grantDigest:expectedOpenApproval});
        writes.push('round-open');
        opened=true;
        if(mode==='open-ack-lost')throw Error(book);
        return Response.json({ok:true,outcome:'OPEN',roundId:openId,selected:1,servedVersion:version});
      }
      if(body.action==='PREPARE_ROUND_CLOSE'){
        assert.deepEqual(body,{action:'PREPARE_ROUND_CLOSE',roundId,fingerprint});
        return mode==='round-held'?Response.json({ok:false,outcome:'UNVERIFIED',servedVersion:version},{status:409}):
          Response.json({ok:true,outcome:closed?'CLOSED':'READY',servedVersion:version,resultDigest:roundResult});
      }
      if(body.action==='CLOSE_ROUND'){
        assert.equal(closeGrant,expectedCloseApproval);
        assert.deepEqual(body,{action:'CLOSE_ROUND',roundId,fingerprint,expectedResultDigest:roundResult,closeGrantDigest:expectedCloseApproval});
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

test('protected origin checks the next page of the same issue for exact owner approval',async()=>{
  for(const mode of ['ok','wrong-approver','approval-drift']){
    const w=world(mode), pages=[];
    const fetchPage=async(url,options)=>{
      const link=new URL(url);
      if(link.pathname.endsWith('/issues/450/comments')){
        assert.equal(link.origin,'https://api.github.com');
        assert.equal(link.searchParams.get('per_page'),'100');
        const page=Number(link.searchParams.get('page')??1);
        pages.push(page);
        if(page===1)return Response.json(Array(100).fill({body:'Earlier discussion'}));
        assert.equal(page,2);
      }
      return w.fetch(url,options);
    };
    if(mode==='ok')assert.deepEqual(await runOrigin(env,fetchPage),{status:'SETTLED'});
    else await assert.rejects(runOrigin(env,fetchPage),/ISSUE348_ORIGIN_APPROVAL_UNVERIFIED/);
    assert.deepEqual(w.writes,mode==='ok'?['grant']:[]);
    assert.deepEqual(pages,[1,2]);
  }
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
    if(link.pathname.endsWith('/query')&&JSON.parse(options.body).sql.startsWith('SELECT grant_digest,result_digest,'))now+=1000;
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
  assert.equal((await runOrigin(roundEnv,w.fetch)).status,'ROUND_CLOSE_GRANT_PENDING');
  assert.equal((await runOrigin({...roundEnv,ORIGIN_PHASE:'ROUND_READ'},w.fetch)).status,'ROUND_CLOSE_GRANT_PENDING');
  assert.deepEqual(w.writes,['round-grant']);
  assert.ok(!w.workerActions.includes('CLOSE_ROUND'));
});
test('a fresh exact close approval can supersede an expired grant without resealing a closed round',async()=>{
  const w=world('round-approval-expired');
  assert.equal((await runOrigin({...roundEnv,ORIGIN_PHASE:'ROUND_READ'},w.fetch)).status,'ROUND_CLOSE_GRANT_EXPIRED');
  const prepared=await runOrigin({...roundEnv,ORIGIN_PHASE:'ROUND_PREPARE_CLOSE'},w.fetch);
  assert.equal(prepared.approvalSha256,closeApprovalFor(closePrior));
  assert.notEqual(prepared.approvalSha256,roundApproval);
  assert.deepEqual(await runOrigin(roundEnv,w.fetch),{status:'ROUND_CLOSED',resultDigest:roundResult});
  assert.deepEqual(w.writes,['round-grant','round-close']);
});

test('prepare reveals only scoped open hashes and commits the approved selection once',async()=>{
  const w=world('open-ok'),prepared=await runOrigin({...openEnv,ORIGIN_PHASE:'ROUND_PREPARE_OPEN'},w.fetch);
  assert.deepEqual(prepared,{status:'ROUND_OPEN_READY',roundIdSha256:openRef,jobsSha256:openJobsSha,approvalSha256:openApproval,selectedCount:1});
  assert.deepEqual(w.writes,[]);
  const opened={status:'ROUND_OPEN',roundIdSha256:openRef,jobsSha256:openJobsSha,selectedCount:1};
  assert.deepEqual(await runOrigin(openEnv,w.fetch),opened);
  assert.deepEqual(w.writes,['open-grant','round-open']);
  assert.deepEqual(await runOrigin({...openEnv,ORIGIN_PHASE:'ROUND_OPEN_READ',MALIPANG_ADMIN_TOKEN:''},w.fetch),opened);
  assert.deepEqual(w.writes,['open-grant','round-open']);
});

test('the round open grant compares origin and selection on the canonical migration schema',async t=>{
  const w=world('open-ok');
  await runOrigin(openEnv,w.fetch);
  const {sql,params}=w.issuedQueries[0];
  const d1=expenseSqlite({draft:false});
  t.after(()=>d1.close());
  assert.deepEqual(d1.sqlite.prepare(sql).all(...params),[]);
  assert.equal(d1.sqlite.prepare('SELECT count(*) n FROM issue348_round_open_approvals').get().n,0);
});

test('the open operator holds on source or selection drift and reconciles lost acknowledgments from D1',async()=>{
  for(const mode of ['open-source-drift','open-digest-drift']){
    const w=world(mode);
    await assert.rejects(runOrigin(openEnv,w.fetch),/ISSUE348_ROUND_OPEN_/);
    assert.deepEqual(w.writes,[]);
  }
  const w=world('open-ack-lost');
  await assert.rejects(runOrigin(openEnv,w.fetch),/ISSUE348_ROUND_OPEN_READBACK_REQUIRED/);
  const actions=[...w.workerActions];
  assert.equal((await runOrigin({...openEnv,ORIGIN_PHASE:'ROUND_OPEN_READ',MALIPANG_ADMIN_TOKEN:''},w.fetch)).roundIdSha256,openRef);
  assert.deepEqual(w.workerActions,actions);
  assert.deepEqual(w.writes,['open-grant','round-open']);
});

test('open readback reports a retained grant and explicit renewal pins an expired grant',async()=>{
  const pending=world('open-lost-grant');
  await assert.rejects(runOrigin(openEnv,pending.fetch),/ISSUE348_ROUND_OPEN_READBACK_REQUIRED/);
  const actions=[...pending.workerActions];
  for(const env of [openEnv,{...openEnv,ORIGIN_PHASE:'ROUND_OPEN_READ',MALIPANG_ADMIN_TOKEN:''}]){
    const status=await runOrigin(env,pending.fetch);
    assert.equal(status.status,'ROUND_OPEN_GRANT_PENDING');
  }
  assert.deepEqual(pending.writes,['open-grant']);
  assert.deepEqual(pending.workerActions,actions);

  const expired=world('open-approval-expired');
  assert.equal((await runOrigin({...openEnv,ORIGIN_PHASE:'ROUND_OPEN_READ'},expired.fetch)).status,'ROUND_OPEN_GRANT_EXPIRED');
  const checked=await runOrigin({...openEnv,ORIGIN_PHASE:'ROUND_PREPARE_OPEN'},expired.fetch);
  assert.equal(checked.approvalSha256,openApprovalFor(openPrior));
  assert.notEqual(checked.approvalSha256,openApproval);
  assert.equal((await runOrigin(openEnv,expired.fetch)).status,'ROUND_OPEN');
  assert.deepEqual(expired.writes,['open-grant','round-open']);
});

test('protected B reserve requires the round, exact proof, writer and external fence pins',()=>{
  const b={...env,ORIGIN_PHASE:'B_RESERVE',ROUND_ID_SHA256:roundRef,ROUND_B_PROOF_SHA256:roundResult,
    ORIGIN_CONFIRMATION:'OWNER APPROVES #348 B_RESERVE '+sha.slice(0,7)};
  assert.equal(validateOriginInputs(b).phase,'B_RESERVE');
  for(const invalid of [{ROUND_ID_SHA256:''},{ROUND_B_PROOF_SHA256:''},{ORIGIN_WRITER_SHA256:''},
    {ORIGIN_FENCE_SHA256:''},{EXTERNAL_WRITERS_FENCED:'false'},{ORIGIN_CONFIRMATION:''}]){
    assert.throws(()=>validateOriginInputs({...b,...invalid}),/ISSUE348_/);
  }
  assert.equal(validateOriginInputs({...b,ORIGIN_PHASE:'B_RESERVATION_READ',MALIPANG_ADMIN_TOKEN:''}).phase,'B_RESERVATION_READ');
  const adoption={...b,ORIGIN_PHASE:'B_ADOPT',ORIGIN_CONFIRMATION:'OWNER APPROVES #348 B_ADOPT '+sha.slice(0,7)};
  assert.equal(validateOriginInputs(adoption).phase,'B_ADOPT');
  assert.throws(()=>validateOriginInputs({...adoption,ROUND_B_PROOF_SHA256:''}),/ISSUE348_B_PROOF_PIN_REQUIRED/);
  assert.equal(validateOriginInputs({...b,ORIGIN_PHASE:'B_ADOPTION_READ',MALIPANG_ADMIN_TOKEN:''}).phase,'B_ADOPTION_READ');
  const pair={...b,ORIGIN_PHASE:'B_RESERVE_ADOPT',ORIGIN_CONFIRMATION:'OWNER APPROVES #348 B_RESERVE_ADOPT '+sha.slice(0,7)};
  assert.throws(()=>validateOriginInputs(pair),/ISSUE348_B_ADOPTION_PIN_REQUIRED/);
  assert.equal(validateOriginInputs({...pair,ROUND_B_ADOPTION_APPROVAL_SHA256:roundResult}).phase,'B_RESERVE_ADOPT');
  const daily={...b,ORIGIN_PHASE:'B_DAILY_DISPATCH',ORIGIN_CONFIRMATION:'OWNER APPROVES #348 B_DAILY_DISPATCH '+sha.slice(0,7)};
  assert.throws(()=>validateOriginInputs(daily),/ISSUE348_B_LEASE_PIN_REQUIRED/);
  assert.equal(validateOriginInputs({...daily,ROUND_B_LEASE_SHA256:roundResult}).phase,'B_DAILY_DISPATCH');
  assert.equal(validateOriginInputs({...b,ORIGIN_PHASE:'B_DAILY_READ',MALIPANG_ADMIN_TOKEN:''}).phase,'B_DAILY_READ');
  const observation={...b,ORIGIN_PHASE:'B_OBSERVE_DAILY_PROOF',
    ORIGIN_CONFIRMATION:'OWNER APPROVES #348 B_OBSERVE_DAILY_PROOF '+sha.slice(0,7)};
  assert.throws(()=>validateOriginInputs(observation),/ISSUE348_B_DAILY_REQUEST_PIN_REQUIRED/);
  assert.equal(validateOriginInputs({...observation,ROUND_B_DAILY_REQUEST_SHA256:roundResult}).phase,'B_OBSERVE_DAILY_PROOF');
  assert.equal(validateOriginInputs({...b,ORIGIN_PHASE:'B_DAILY_PROOF_READ',MALIPANG_ADMIN_TOKEN:''}).phase,'B_DAILY_PROOF_READ');
  const ready={...b,ORIGIN_PHASE:'B_DAILY_READY_DISPATCH',ORIGIN_CONFIRMATION:'OWNER APPROVES #348 B_DAILY_READY_DISPATCH '+sha.slice(0,7)};
  assert.throws(()=>validateOriginInputs(ready),/ISSUE348_B_DAILY_VERIFICATION_PIN_REQUIRED/);
  assert.equal(validateOriginInputs({...ready,ROUND_B_DAILY_PROOF_SHA256:roundResult}).phase,'B_DAILY_READY_DISPATCH');
  assert.equal(validateOriginInputs({...b,ORIGIN_PHASE:'B_DAILY_READY_READ',MALIPANG_ADMIN_TOKEN:''}).phase,'B_DAILY_READY_READ');
  const raw={...b,ORIGIN_PHASE:'B_RAW_ADMISSION',ORIGIN_CONFIRMATION:'OWNER APPROVES #348 B_RAW_ADMISSION '+sha.slice(0,7)};
  assert.throws(()=>validateOriginInputs(raw),/ISSUE348_B_DAILY_READY_PIN_REQUIRED/);
  assert.equal(validateOriginInputs({...raw,ROUND_B_DAILY_READY_SHA256:roundResult}).phase,'B_RAW_ADMISSION');
  assert.equal(validateOriginInputs({...b,ORIGIN_PHASE:'B_RAW_ADMISSION_READ',MALIPANG_ADMIN_TOKEN:''}).phase,'B_RAW_ADMISSION_READ');
  const pause={...b,ORIGIN_PHASE:'B_RAW_PAUSE_OBSERVE',ORIGIN_CONFIRMATION:'OWNER APPROVES #348 B_RAW_PAUSE_OBSERVE '+sha.slice(0,7)};
  assert.throws(()=>validateOriginInputs(pause),/ISSUE348_B_RAW_ADMISSION_PIN_REQUIRED/);
  assert.equal(validateOriginInputs({...pause,ROUND_B_RAW_ADMISSION_SHA256:roundResult}).phase,'B_RAW_PAUSE_OBSERVE');
  assert.equal(validateOriginInputs({...b,ORIGIN_PHASE:'B_RAW_PAUSE_READ',MALIPANG_ADMIN_TOKEN:''}).phase,'B_RAW_PAUSE_READ');
  const send={...b,ORIGIN_PHASE:'B_RAW_SEND',ORIGIN_CONFIRMATION:'OWNER APPROVES #348 B_RAW_SEND '+sha.slice(0,7)};
  assert.throws(()=>validateOriginInputs(send),/ISSUE348_B_RAW_PAUSE_PIN_REQUIRED/);
  assert.equal(validateOriginInputs({...send,ROUND_B_RAW_PAUSE_SHA256:roundResult}).phase,'B_RAW_SEND');
  assert.equal(validateOriginInputs({...b,ORIGIN_PHASE:'B_RAW_SEND_READ',MALIPANG_ADMIN_TOKEN:''}).phase,'B_RAW_SEND_READ');
  const rawProof={...b,ORIGIN_PHASE:'B_OBSERVE_RAW_PROOF',ORIGIN_CONFIRMATION:'OWNER APPROVES #348 B_OBSERVE_RAW_PROOF '+sha.slice(0,7)};
  assert.throws(()=>validateOriginInputs(rawProof),/ISSUE348_B_RAW_REQUEST_PIN_REQUIRED/);
  assert.equal(validateOriginInputs({...rawProof,ROUND_B_RAW_REQUEST_SHA256:roundResult}).phase,'B_OBSERVE_RAW_PROOF');
  assert.equal(validateOriginInputs({...b,ORIGIN_PHASE:'B_RAW_PROOF_READ',MALIPANG_ADMIN_TOKEN:''}).phase,'B_RAW_PROOF_READ');
  const rawReady={...b,ORIGIN_PHASE:'B_RAW_READY_OBSERVE',ORIGIN_CONFIRMATION:'OWNER APPROVES #348 B_RAW_READY_OBSERVE '+sha.slice(0,7)};
  assert.throws(()=>validateOriginInputs(rawReady),/ISSUE348_B_RAW_PROOF_PIN_REQUIRED/);
  assert.equal(validateOriginInputs({...rawReady,ROUND_B_RAW_PROOF_SHA256:roundResult}).phase,'B_RAW_READY_OBSERVE');
  assert.equal(validateOriginInputs({...b,ORIGIN_PHASE:'B_RAW_READY_READ',MALIPANG_ADMIN_TOKEN:''}).phase,'B_RAW_READY_READ');
  const detail={...b,ORIGIN_PHASE:'B_DETAIL_ADMISSION',ORIGIN_CONFIRMATION:'OWNER APPROVES #348 B_DETAIL_ADMISSION '+sha.slice(0,7)};
  assert.throws(()=>validateOriginInputs(detail),/ISSUE348_B_RAW_READY_PIN_REQUIRED/);
  assert.equal(validateOriginInputs({...detail,ROUND_B_RAW_READY_SHA256:roundResult}).phase,'B_DETAIL_ADMISSION');
  assert.equal(validateOriginInputs({...b,ORIGIN_PHASE:'B_DETAIL_ADMISSION_READ',MALIPANG_ADMIN_TOKEN:''}).phase,'B_DETAIL_ADMISSION_READ');
  const detailPause={...b,ORIGIN_PHASE:'B_DETAIL_PAUSE_OBSERVE',ORIGIN_CONFIRMATION:'OWNER APPROVES #348 B_DETAIL_PAUSE_OBSERVE '+sha.slice(0,7)};
  assert.throws(()=>validateOriginInputs(detailPause),/ISSUE348_B_DETAIL_ADMISSION_PIN_REQUIRED/);
  assert.equal(validateOriginInputs({...detailPause,ROUND_B_DETAIL_ADMISSION_SHA256:roundResult,ROUND_B_DETAIL_STAGE_INDEX:'3'}).phase,'B_DETAIL_PAUSE_OBSERVE');
  const detailSend={...b,ORIGIN_PHASE:'B_DETAIL_SEND',ORIGIN_CONFIRMATION:'OWNER APPROVES #348 B_DETAIL_SEND '+sha.slice(0,7)};
  assert.throws(()=>validateOriginInputs(detailSend),/ISSUE348_B_DETAIL_PAUSE_PIN_REQUIRED/);
  assert.throws(()=>validateOriginInputs({...detailSend,ROUND_B_DETAIL_STAGE_INDEX:'501'}),/ISSUE348_B_DETAIL_STAGE_PIN_REQUIRED/);
  assert.equal(validateOriginInputs({...detailSend,ROUND_B_DETAIL_PAUSE_SHA256:roundResult}).phase,'B_DETAIL_SEND');
  assert.equal(validateOriginInputs({...b,ORIGIN_PHASE:'B_DETAIL_SEND_READ',MALIPANG_ADMIN_TOKEN:''}).phase,'B_DETAIL_SEND_READ');
  const detailProof={...b,ORIGIN_PHASE:'B_OBSERVE_DETAIL_PROOF',ORIGIN_CONFIRMATION:'OWNER APPROVES #348 B_OBSERVE_DETAIL_PROOF '+sha.slice(0,7)};
  assert.throws(()=>validateOriginInputs(detailProof),/ISSUE348_B_DETAIL_REQUEST_PIN_REQUIRED/);
  assert.equal(validateOriginInputs({...detailProof,ROUND_B_DETAIL_REQUEST_SHA256:roundResult,ROUND_B_DETAIL_STAGE_INDEX:'2'}).phase,'B_OBSERVE_DETAIL_PROOF');
  assert.equal(validateOriginInputs({...b,ORIGIN_PHASE:'B_DETAIL_PROOF_READ',MALIPANG_ADMIN_TOKEN:''}).phase,'B_DETAIL_PROOF_READ');
  const detailReady={...b,ORIGIN_PHASE:'B_DETAIL_READY_OBSERVE',ORIGIN_CONFIRMATION:'OWNER APPROVES #348 B_DETAIL_READY_OBSERVE '+sha.slice(0,7)};
  assert.throws(()=>validateOriginInputs(detailReady),/ISSUE348_B_DETAIL_PROOF_PIN_REQUIRED/);
  assert.equal(validateOriginInputs({...detailReady,ROUND_B_DETAIL_PROOF_SHA256:roundResult}).phase,'B_DETAIL_READY_OBSERVE');
  const continuation={...b,ORIGIN_PHASE:'B_DETAIL_CONTINUATION',ORIGIN_CONFIRMATION:'OWNER APPROVES #348 B_DETAIL_CONTINUATION '+sha.slice(0,7)};
  assert.throws(()=>validateOriginInputs({...continuation,ROUND_B_DETAIL_STAGE_INDEX:'1'}),/ISSUE348_B_DETAIL_STAGE_PIN_REQUIRED/);
  assert.throws(()=>validateOriginInputs({...continuation,ROUND_B_DETAIL_STAGE_INDEX:'2'}),/ISSUE348_B_DETAIL_READY_PIN_REQUIRED/);
  assert.equal(validateOriginInputs({...continuation,ROUND_B_DETAIL_STAGE_INDEX:'2',ROUND_B_DETAIL_READY_SHA256:roundResult}).phase,'B_DETAIL_CONTINUATION');
  const admission={...b,ORIGIN_PHASE:'B_FINAL_ADMISSION',ORIGIN_CONFIRMATION:'OWNER APPROVES #348 B_FINAL_ADMISSION '+sha.slice(0,7)};
  assert.throws(()=>validateOriginInputs(admission),/ISSUE348_B_FINAL_PREDECESSOR_PIN_REQUIRED/);
  assert.equal(validateOriginInputs({...admission,ROUND_B_FINAL_PREDECESSOR_SHA256:roundResult}).phase,'B_FINAL_ADMISSION');
  const finalPause={...b,ORIGIN_PHASE:'B_FINAL_PAUSE_OBSERVE',ORIGIN_CONFIRMATION:'OWNER APPROVES #348 B_FINAL_PAUSE_OBSERVE '+sha.slice(0,7)};
  assert.throws(()=>validateOriginInputs(finalPause),/ISSUE348_B_FINAL_ADMISSION_PIN_REQUIRED/);
  assert.equal(validateOriginInputs({...finalPause,ROUND_B_FINAL_ADMISSION_SHA256:roundResult}).phase,'B_FINAL_PAUSE_OBSERVE');
  const finalProof={...b,ORIGIN_PHASE:'B_OBSERVE_FINAL_PROOF',ORIGIN_CONFIRMATION:'OWNER APPROVES #348 B_OBSERVE_FINAL_PROOF '+sha.slice(0,7)};
  assert.throws(()=>validateOriginInputs(finalProof),/ISSUE348_B_FINAL_PAUSE_PIN_REQUIRED/);
  assert.equal(validateOriginInputs({...finalProof,ROUND_B_FINAL_PAUSE_SHA256:roundResult}).phase,'B_OBSERVE_FINAL_PROOF');
  const finalClose={...b,ORIGIN_PHASE:'B_FINAL_CLOSE_OBSERVE',ORIGIN_CONFIRMATION:'OWNER APPROVES #348 B_FINAL_CLOSE_OBSERVE '+sha.slice(0,7)};
  assert.throws(()=>validateOriginInputs(finalClose),/ISSUE348_B_FINAL_PROOF_PIN_REQUIRED/);
  assert.equal(validateOriginInputs({...finalClose,ROUND_B_FINAL_PROOF_SHA256:roundResult}).phase,'B_FINAL_CLOSE_OBSERVE');
  const completedB={...b,ORIGIN_PHASE:'C_FROM_COMPLETED_B',ORIGIN_CONFIRMATION:'OWNER APPROVES #348 C_FROM_COMPLETED_B '+sha.slice(0,7)};
  assert.throws(()=>validateOriginInputs(completedB),/ISSUE348_C_COMPLETED_B_PIN_REQUIRED/);
  assert.equal(validateOriginInputs({...completedB,ROUND_C_COMPLETED_B_SHA256:roundResult}).phase,'C_FROM_COMPLETED_B');
  const cPause={...b,ORIGIN_PHASE:'C_INITIAL_PAUSE_OBSERVE',ORIGIN_CONFIRMATION:'OWNER APPROVES #348 C_INITIAL_PAUSE_OBSERVE '+sha.slice(0,7)};
  assert.throws(()=>validateOriginInputs(cPause),/ISSUE348_C_RESERVATION_PIN_REQUIRED/);
  assert.equal(validateOriginInputs({...cPause,ROUND_C_RESERVATION_SHA256:roundResult}).phase,'C_INITIAL_PAUSE_OBSERVE');
  const parkedB={...b,ORIGIN_PHASE:'C_FROM_PARK',ORIGIN_CONFIRMATION:'OWNER APPROVES #348 C_FROM_PARK '+sha.slice(0,7)};
  assert.throws(()=>validateOriginInputs({...parkedB,ROUND_B_PROOF_SHA256:''}),/ISSUE348_C_FROM_PARK_B_PROOF_PIN_REQUIRED/);
  assert.throws(()=>validateOriginInputs({...parkedB,ROUND_B_PROOF_SHA256:roundResult}),/ISSUE348_C_FROM_PARK_PROOF_PIN_REQUIRED/);
  assert.equal(validateOriginInputs({...parkedB,ROUND_B_PROOF_SHA256:roundResult,
    ROUND_C_PARK_PROOF_SHA256:roundResult}).phase,'C_FROM_PARK');
  const cDaily={...b,ORIGIN_PHASE:'C_DAILY_SEND',ORIGIN_CONFIRMATION:'OWNER APPROVES #348 C_DAILY_SEND '+sha.slice(0,7)};
  assert.throws(()=>validateOriginInputs(cDaily),/ISSUE348_C_ADOPTION_PIN_REQUIRED/);
  assert.equal(validateOriginInputs({...cDaily,ROUND_C_ADOPTION_SHA256:roundResult}).phase,'C_DAILY_SEND');
  for(const [phase,key] of [['C_ADOPT','ROUND_C_INITIAL_PAUSE_SHA256'],['C_PARK_ADOPTION','ROUND_C_PARK_SHA256'],['C_PARK_BRIDGE','ROUND_C_PARK_SHA256'],
    ['C_OBSERVE_DAILY_PROOF','ROUND_C_DAILY_REQUEST_SHA256'],
    ['C_PREPARE_DAILY_READY_DISPATCH','ROUND_C_DAILY_PROOF_SHA256'],['C_DAILY_READY_DISPATCH','ROUND_C_DAILY_PROOF_SHA256'],
    ['C_PREPARE_DAILY_READY_OBSERVE','ROUND_C_DAILY_PROOF_SHA256'],['C_DAILY_READY_OBSERVE','ROUND_C_DAILY_PROOF_SHA256'],
    ['C_PREPARE_RAW_ADMISSION','ROUND_C_DAILY_READY_SHA256'],['C_RAW_ADMISSION','ROUND_C_DAILY_READY_SHA256'],
    ['C_PREPARE_RAW_PAUSE_DISPATCH','ROUND_C_RAW_ADMISSION_SHA256'],['C_RAW_PAUSE_DISPATCH','ROUND_C_RAW_ADMISSION_SHA256'],
    ['C_PREPARE_RAW_PAUSE_OBSERVE','ROUND_C_RAW_ADMISSION_SHA256'],['C_RAW_PAUSE_OBSERVE','ROUND_C_RAW_ADMISSION_SHA256'],
    ['C_PREPARE_RAW_SEND','ROUND_C_RAW_PAUSE_SHA256'],['C_RAW_SEND','ROUND_C_RAW_PAUSE_SHA256'],
    ['C_PREPARE_RAW_PROOF','ROUND_C_RAW_REQUEST_SHA256'],['C_OBSERVE_RAW_PROOF','ROUND_C_RAW_REQUEST_SHA256'],
    ['C_PREPARE_RAW_READY_DISPATCH','ROUND_C_RAW_PROOF_SHA256'],['C_RAW_READY_DISPATCH','ROUND_C_RAW_PROOF_SHA256'],
    ['C_PREPARE_RAW_READY_OBSERVE','ROUND_C_RAW_PROOF_SHA256'],['C_RAW_READY_OBSERVE','ROUND_C_RAW_PROOF_SHA256'],
    ['C_PREPARE_DETAIL_ADMISSION','ROUND_C_RAW_READY_SHA256'],['C_DETAIL_ADMISSION','ROUND_C_RAW_READY_SHA256'],
    ['C_PREPARE_DETAIL_PAUSE_DISPATCH','ROUND_C_DETAIL_ADMISSION_SHA256'],
    ['C_DETAIL_PAUSE_DISPATCH','ROUND_C_DETAIL_ADMISSION_SHA256'],
    ['C_PREPARE_DETAIL_PAUSE_OBSERVE','ROUND_C_DETAIL_ADMISSION_SHA256'],
    ['C_DETAIL_PAUSE_OBSERVE','ROUND_C_DETAIL_ADMISSION_SHA256'],
    ['C_PREPARE_DETAIL_SEND','ROUND_C_DETAIL_PAUSE_SHA256'],['C_DETAIL_SEND','ROUND_C_DETAIL_PAUSE_SHA256'],
    ['C_PREPARE_DETAIL_PROOF','ROUND_C_DETAIL_REQUEST_SHA256'],['C_OBSERVE_DETAIL_PROOF','ROUND_C_DETAIL_REQUEST_SHA256'],
    ['C_PREPARE_DETAIL_READY_DISPATCH','ROUND_C_DETAIL_PROOF_SHA256'],['C_DETAIL_READY_DISPATCH','ROUND_C_DETAIL_PROOF_SHA256'],
    ['C_PREPARE_DETAIL_READY_OBSERVE','ROUND_C_DETAIL_PROOF_SHA256'],['C_DETAIL_READY_OBSERVE','ROUND_C_DETAIL_PROOF_SHA256'],
    ['C_PREPARE_DETAIL_CONTINUATION','ROUND_C_DETAIL_READY_SHA256'],
    ['C_DETAIL_CONTINUATION','ROUND_C_DETAIL_READY_SHA256']]){
    const input={...b,ORIGIN_PHASE:phase,ORIGIN_CONFIRMATION:'OWNER APPROVES #348 '+phase+' '+sha.slice(0,7),ROUND_B_PROOF_SHA256:roundResult};
    if(phase.endsWith('DETAIL_SEND')){
      assert.throws(()=>validateOriginInputs({...input,[key]:roundResult,ROUND_C_RAW_READY_SHA256:''}),/PIN_REQUIRED/);
      input.ROUND_C_RAW_READY_SHA256=roundResult;
    }
    assert.throws(()=>validateOriginInputs({...input,[key]:''}),/PIN_REQUIRED/);
    assert.equal(validateOriginInputs({...input,[key]:roundResult}).phase,phase);
    if(phase.includes('_DETAIL_')&&!phase.endsWith('DETAIL_ADMISSION'))assert.throws(
      ()=>validateOriginInputs({...input,[key]:roundResult,ROUND_C_DETAIL_STAGE_INDEX:'2'}),/C_DETAIL_STAGE_REQUIRED/);
  }
});

test('workflow guards main and serializes with the protected production operations',()=>{
  const workflow=readFileSync(new URL('../.github/workflows/prod-issue348-origin.yml',import.meta.url),'utf8');
  const release=readFileSync(new URL('../.github/workflows/prod-release-migrate-deploy.yml',import.meta.url),'utf8');
  const setupNodePin=/uses: actions\/setup-node@([a-f0-9]{40})\s/;
  assert.match(workflow,setupNodePin);
  assert.equal(workflow.match(setupNodePin)[1],release.match(setupNodePin)[1]);
  assert.match(workflow,/environment: production/);
  assert.match(workflow,/group: malipang-release-control/);
  assert.match(workflow,/cancel-in-progress: false/);
  assert.match(workflow,/options: .*ROUND_PREPARE_CLOSE, ROUND_CLOSE/);
  assert.match(workflow,/refs\/heads\/main/);
  assert.doesNotMatch(workflow,/pull_request_target|schedule:|continue-on-error:/);
});

test('C recurring DETAIL PAUSE requires the prior immutable handoff at ordinal 2–500',()=>{
  for(const phase of ['C_PREPARE_DETAIL_RECURRING_PAUSE_DISPATCH','C_DETAIL_RECURRING_PAUSE_DISPATCH',
    'C_PREPARE_DETAIL_RECURRING_PAUSE_OBSERVE','C_DETAIL_RECURRING_PAUSE_OBSERVE']){
    const input={...env,ROUND_ID_SHA256:roundRef,ORIGIN_PHASE:phase,ORIGIN_CONFIRMATION:'OWNER APPROVES #348 '+phase+' '+sha.slice(0,7),
      ROUND_B_PROOF_SHA256:roundResult,ROUND_C_DETAIL_STAGE_INDEX:'2',ROUND_C_DETAIL_CONTINUATION_SHA256:roundResult};
    assert.throws(()=>validateOriginInputs({...input,ROUND_C_DETAIL_CONTINUATION_SHA256:''}),/PIN_REQUIRED/);
    for(const n of ['1','0','-1','02','501'])assert.throws(()=>validateOriginInputs({...input,ROUND_C_DETAIL_STAGE_INDEX:n}),/STAGE_REQUIRED/);
    for(const n of ['2','500'])assert.equal(validateOriginInputs({...input,ROUND_C_DETAIL_STAGE_INDEX:n}).phase,phase);
  }
});

test('C FINAL pins the exact last business receipt, independent PAUSE evidence and one READY observation',()=>{
  const check=(phase,changes={})=>validateOriginInputs({...env,ORIGIN_PHASE:phase,ROUND_ID_SHA256:roundRef,
    ROUND_B_PROOF_SHA256:roundResult,ORIGIN_CONFIRMATION:'OWNER APPROVES #348 '+phase+' '+sha.slice(0,7),...changes});
  for(const [step,pin] of [['ADMISSION','ROUND_C_FINAL_CURSOR_SHA256'],['PAUSE','ROUND_C_FINAL_ADMISSION_SHA256'],
    ['READY','ROUND_C_FINAL_ADMISSION_SHA256']]){
    const actions=step==='ADMISSION'?['C_PREPARE_FINAL_ADMISSION','C_FINAL_ADMISSION']:
      ['C_PREPARE_FINAL_'+step+'_DISPATCH','C_FINAL_'+step+'_DISPATCH','C_PREPARE_FINAL_'+step+'_OBSERVE','C_FINAL_'+step+'_OBSERVE'];
    for(const phase of actions){
      const pins={[pin]:roundResult};
      assert.throws(()=>check(phase),/PIN_REQUIRED/);
      if(step==='READY'){
        assert.throws(()=>check(phase,pins),/PIN_REQUIRED/);
        pins.ROUND_C_FINAL_PRIOR_SHA256=roundResult;
      }
      assert.equal(check(phase,pins).phase,phase);
      if(step==='ADMISSION'){
        for(const index of ['0','02','501'])assert.throws(()=>check(phase,{...pins,ROUND_C_DETAIL_STAGE_INDEX:index}),/STAGE_REQUIRED/);
        assert.equal(check(phase,{...pins,ROUND_C_DETAIL_STAGE_INDEX:'500'}).phase,phase);
      }
      assert.throws(()=>check(phase,{...pins,ORIGIN_FENCE_SHA256:''}),/APPROVAL_REQUIRED/);
    }
  }
});

test('later C DETAIL stages pin the exact spent request, proof and ordinal before D1',()=>{
  const cases=[
    ['C_DETAIL_RECURRING_SEND',['PAUSE','CONTINUATION'],500],
    ['C_OBSERVE_DETAIL_RECURRING_PROOF',['RECURRING_REQUEST'],500],
    ['C_DETAIL_RECURRING_READY_DISPATCH',['RECURRING_PROOF'],500],
    ['C_DETAIL_RECURRING_READY_OBSERVE',['RECURRING_PROOF'],500],
    ['C_DETAIL_RECURRING_CONTINUATION',['READY'],499],
  ];
  for(const [phase,required,limit] of cases){
    const input={...env,ROUND_ID_SHA256:roundRef,ORIGIN_PHASE:phase,ROUND_B_PROOF_SHA256:roundResult,
      ORIGIN_CONFIRMATION:'OWNER APPROVES #348 '+phase+' '+sha.slice(0,7),ROUND_C_DETAIL_STAGE_INDEX:'2'};
    const keys=required.map(field=>'ROUND_C_DETAIL_'+field+'_SHA256');
    for(const key of keys)input[key]=roundResult;
    for(const key of keys)assert.throws(()=>validateOriginInputs({...input,[key]:''}),/PIN_REQUIRED/);
    for(const n of ['1','-1','02',String(limit+1)])
      assert.throws(()=>validateOriginInputs({...input,ROUND_C_DETAIL_STAGE_INDEX:n}),/STAGE_REQUIRED/);
    for(const n of ['2',String(limit)])assert.equal(validateOriginInputs({...input,ROUND_C_DETAIL_STAGE_INDEX:n}).phase,phase);
    assert.throws(()=>validateOriginInputs({...input,EXTERNAL_WRITERS_FENCED:'false'}),/APPROVAL_REQUIRED/);
  }
});
