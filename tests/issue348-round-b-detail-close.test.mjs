import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {email,epoch,job,jobId,round} from './helpers/issue348-release-b-fixture.mjs';
import {
  assertFinalClosed,
  intercept,
  mockFinalAdmission,
  paused,
  require,
  setupCAfterB,
  setupCPause,
  setupDetailAdmission,
  setupFinalClose,
  setupFinalPause,
  setupFinalProof
} from './issue348-round-fixtures.mjs';

const threeDetailItems=[['item_b','2025-02-01'],['item_a','2025-02-01'],['item_z','2025-01-01']];

test('protected B DETAIL admission retains the ordered plan and admits the original job once',async t=>{
  for(const detailItems of [[],threeDetailItems])await t.test(detailItems.length?'ordered DETAIL':'empty FINAL in Workerd',async t=>{
    const h=await setupDetailAdmission(t,{workerd:!detailItems.length,detailItems,protectedSpend:true});
    const {runBDetailAdmission}=await import('../scripts/prod-issue348-b-detail-admission.mjs');
    const {handleAdmin}=require('../dist/admin/handler.js');
    const hash=value=>createHash('sha256').update(value).digest('hex');
    const auth='synthetic-private-token-'.repeat(3),scope={round_id:round,spreadsheet_id:'book'};
    const version=h.workerVersion,nextStage=detailItems.length?'DETAIL':'FINAL';
    Object.assign(h.env,{ADMIN_TOKEN:auth,ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true'});
    let approval,actions=0;
    const ctx={sha:'a'.repeat(40),version,databaseId:'synthetic-d1',backupCreatedAt:Date.now(),
      env:{ORIGIN_FINGERPRINT:'a'.repeat(64),ROUND_ID_SHA256:hash(round),ROUND_B_RAW_READY_SHA256:h.selection.readyDigest,
        ORIGIN_WRITER_SHA256:hash(email),ORIGIN_FENCE_SHA256:h.selection.externalFenceDigest,EXPECTED_WORKER_VERSION_SHA256:hash(version),
        PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
      d1:async(sql,params=[])=>{
        const result=await h.db.prepare(sql).bind(...params.map(String)).all();
        assert.equal(result.success,true);
        return result.results;
      },
      verifyProfile:async(_version,flags)=>assert.equal(flags.ISSUE348_ROUND_B_DETAIL_ADMISSION_ENABLED,'true'),
      getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),bDetailAdmissionReaderSha256:h.detailReader}),
      requireOwnerApproval:async(value)=>assert.equal(value,'Approved #348 B DETAIL admission SHA-256: '+approval),
      preflightWrite:async()=>{},
      admin:async body=>{
        actions++;
        const reply=await handleAdmin(new Request('https://example.invalid/admin/stable-sync/serial-round-recovery',{
          method:'POST',headers:{authorization:'Bearer '+auth,'x-malipang-expected-worker-version':version},
          body:JSON.stringify(body),
        }),h.env,{});
        assert.equal((await reply.json()).outcome,detailItems.length?'ADMITTED':'FINAL_RECORDED');
        throw Error('synthetic Worker reply lost');
      },
    };
    const run=phase=>runBDetailAdmission({...ctx,phase},scope);
    const prepared=await run('B_PREPARE_DETAIL_ADMISSION');
    assert.equal(prepared.status,'B_DETAIL_ADMISSION_PREPARED');
    approval=prepared.approvalSha256;
    assert.equal(h.reads(),0);
    await assert.rejects(run('B_DETAIL_ADMISSION'),/ISSUE348_B_DETAIL_ADMISSION_READBACK_REQUIRED/);
    const receipt=await run('B_DETAIL_ADMISSION_READ');
    assert.equal(receipt.status,'B_DETAIL_ADMISSION_RECORDED');
    assert.equal(receipt.nextStage,nextStage);
    assert.equal(receipt.itemCount,detailItems.length);
    assert.match(receipt.bDetailAdmissionSha256,/^[a-f0-9]{64}$/);
    const readCount=h.reads();
    assert.ok(readCount>0);
    assert.deepEqual(await run('B_DETAIL_ADMISSION'),receipt);
    assert.equal(h.reads(),readCount);
    assert.equal(actions,1);
    const row=await h.read('SELECT plan_json,lease_token FROM serial_pilot_release_b_detail_admissions');
    assert.deepEqual(JSON.parse(row.plan_json),detailItems.length?['item_z','item_a','item_b']:[]);
    assert.equal(Boolean(row.lease_token),Boolean(detailItems.length));
  });
});

test('release B DETAIL admission records an explicit zero-item FINAL cursor in Workerd',async t=>{
  const h=await setupDetailAdmission(t,{workerd:true});
  const worker='75555555-5555-4555-8555-555555555555',grant='6'.repeat(64);
  await h.db.prepare("UPDATE serial_pilot_release_b_detail_admission_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").run();
  assert.deepEqual(await h.admit(),{outcome:'UNVERIFIED'});
  assert.equal(h.reads(),0);
  await h.grant(grant,worker);
  h.selection.grantDigest=grant;
  h.env.CF_VERSION_METADATA={id:worker};
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const budget=new InvocationBindingBudget({d1:50,queue:1});
  h.env.DB=budget.wrapD1(h.db);
  const result=await h.admit();
  assert.equal(result.outcome,'FINAL_RECORDED');
  assert.equal(result.nextStage,'FINAL');
  const row=await h.read('SELECT * FROM serial_pilot_release_b_detail_admissions');
  assert.equal(row.plan_json,'[]');
  assert.equal(row.first_item_id,null);
  assert.equal(row.operation_token,null);
  assert.equal(row.lease_token,null);
  assert.deepEqual(await h.state(),h.before);
  assert.equal(h.queue.length,0);
  t.diagnostic('DETAIL admission D1 calls: empty='+budget.snapshot().used.d1);
});

test('release B DETAIL admission accepts only the live ordered plan and leases its first item once',async t=>{
  const h=await setupDetailAdmission(t,{detailItems:threeDetailItems});
  const old=h.before;
  const pretend=h.db.prepare(`INSERT INTO serial_pilot_release_b_detail_admissions
    (round_id,grant_digest,ready_digest,admission_token,plan_json,plan_digest,operation_token,lease_token,pacing_limit,admitted_at,lease_until)
    SELECT p.round_id,p.detail_grant_digest,p.detail_ready_digest,?,?,?,NULL,NULL,NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now'),NULL
    FROM serial_pilot_release_b_detail_admission_authority p`);
  await assert.rejects(pretend.bind('76666666-6666-4666-8666-666666666666','[]','d'.repeat(64)).run(),/DETAIL admission unverified/);
  const stale=h.db.prepare(`UPDATE sync_jobs SET attempt_count=attempt_count+1,lease_token='stale-worker-lease' WHERE job_id=?`);
  assert.equal((await stale.bind(jobId).run()).meta.changes,0);
  const prepare=h.db.prepare;
  h.db.prepare=function(sql){
    const statement=prepare.call(this,sql);
    if(sql.startsWith('INSERT INTO serial_pilot_release_b_detail_admissions')){
      const run=statement.run.bind(statement);
      statement.run=async()=>{await run();throw Error('synthetic lost first DETAIL admission reply')};
    }
    return statement;
  };
  const results=await Promise.all([h.admit(),h.admit()]);
  const owners=results.filter(result=>result.outcome==='ADMITTED');
  assert.equal(owners.length,1);
  const result=owners[0];
  assert.equal(result.stage,'DETAIL');
  assert.equal(result.itemId,'item_z');
  const row=await h.read('SELECT * FROM serial_pilot_release_b_detail_admissions');
  assert.deepEqual(JSON.parse(row.plan_json),['item_z','item_a','item_b']);
  assert.equal(row.item_count,3);
  assert.equal(row.first_item_id,result.itemId);
  assert.equal(row.lease_token,result.leaseToken);
  const [current,claim,prior,pacing,proof,ready]=await h.state();
  assert.equal(current.status,'PROCESSING');
  assert.equal(current.lease_token,row.lease_token);
  assert.equal(current.attempt_count,3);
  assert.equal(claim.operation_token,row.operation_token);
  assert.equal(claim.state,'HELD');
  assert.equal(prior.state,'VERIFIED');
  assert.equal((await h.read('SELECT state FROM stable_recovery_operations WHERE operation_token=?',row.operation_token)).state,'ADMITTED');
  assert.equal(pacing.total_admissions,old[3].total_admissions+1);
  assert.deepEqual([proof,ready],old.slice(4));
  assert.equal((await stale.bind(jobId).run()).meta.changes,0);
  assert.equal((await h.admit()).outcome,'UNVERIFIED');
  h.env.CF_VERSION_METADATA={id:'75555555-5555-4555-8555-555555555555'};
  h.env.ISSUE348_ROUND_B_DETAIL_ADMISSION_ENABLED='false';
  assert.equal((await h.history()).outcome,'ADMISSION_RECORDED');
  assert.equal(h.queue.length,0);
});

test('release B DETAIL admission holds the original RAW state on late paired Ready or source drift',async t=>{
  for(const drift of ['pair','source']) await t.test(drift,async sub=>{
    const h=await setupDetailAdmission(sub,{drift});
    assert.deepEqual(await h.admit(),{outcome:'UNVERIFIED'});
    assert.equal(h.reports(),true);
    assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_detail_admissions'),null);
    assert.deepEqual(await h.state(),h.before);
  });
});

test('release B DETAIL admission rolls the whole swap back if the new operation cannot be recorded',async t=>{
  const h=await setupDetailAdmission(t,{detailItems:threeDetailItems});
  await assert.rejects(h.grant('6'.repeat(64),'75555555-5555-4555-8555-555555555555'),/DETAIL admission grant unverified/);
  h.sql.exec(`CREATE TRIGGER synthetic_detail_admission_abort BEFORE INSERT ON stable_recovery_operations
    WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions a WHERE a.operation_token=NEW.operation_token)
    BEGIN SELECT RAISE(ABORT,'forced DETAIL operation failure'); END;`);
  assert.deepEqual(await h.admit(),{outcome:'UNVERIFIED'});
  assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_detail_admissions'),null);
  assert.deepEqual(await h.state(),h.before);
  h.sql.exec('DROP TRIGGER synthetic_detail_admission_abort');
  assert.equal((await h.admit()).outcome,'ADMITTED');
});

test('release B DETAIL admission keeps history without returning a lease after post-commit source drift',async t=>{
  const h=await setupDetailAdmission(t,{detailItems:threeDetailItems});
  const prepare=h.db.prepare;
  h.db.prepare=function(sql){
    const statement=prepare.call(this,sql);
    if(sql.startsWith('INSERT INTO serial_pilot_release_b_detail_admissions')){
      const run=statement.run.bind(statement);
      statement.run=async()=>{
        await run();
        await prepare.call(this,'UPDATE stable_source_revision SET revision=revision+1 WHERE singleton=1').run();
        throw Error('synthetic lost reply after committed admission and source drift');
      };
    }
    return statement;
  };
  assert.deepEqual(await h.admit(),{outcome:'UNVERIFIED'});
  assert.equal((await h.read('SELECT item_count FROM serial_pilot_release_b_detail_admissions')).item_count,3);
  assert.equal((await h.history()).outcome,'ADMISSION_RECORDED');
  assert.equal((await h.admit()).outcome,'UNVERIFIED');
});

test('release B DETAIL history checks the stored plan against its digest',async t=>{
  const h=await setupDetailAdmission(t);
  assert.equal((await h.admit()).outcome,'FINAL_RECORDED');
  const expected=await h.history();
  assert.equal(expected.outcome,'ADMISSION_RECORDED');
  const reads=h.reads();
  const prepare=h.db.prepare;
  h.db.prepare=function(sql){
    const statement=prepare.call(this,sql);
    if(sql.includes('p.plan_digest AS planDigest')){
      const first=statement.first.bind(statement);
      statement.first=async()=>({...await first(),planDigest:'0'.repeat(64)});
    }
    return statement;
  };
  assert.deepEqual(await h.history(),{outcome:'UNVERIFIED'});
  assert.equal(h.reads(),reads);
});

async function setupDetailPause(t,{workerd=false,mode='ACK',detailItems=threeDetailItems,protectedSpend=false,seedDetailPauseGrant=true}={}) {
  const h=await setupDetailAdmission(t,{workerd,detailItems,protectedSpend,seedDetailAdmissionGrant:true});
  if(workerd) {
    const due=Date.parse(h.before[2].admitted_at)+75100;
    await new Promise(resolve=>setTimeout(resolve,Math.max(1,due-Date.now())));
  }
  const admitted=await h.admit();
  assert.equal(admitted.outcome,'ADMITTED');
  const row=await h.read('SELECT * FROM serial_pilot_release_b_detail_admissions');
  const prior=await h.read(`SELECT a.ready_status,a.ready_stamp FROM serial_pilot_release_b_raw_ready_results r
    JOIN serial_pilot_release_b_raw_ready_attempts a USING(round_id)`);
  h.sql.exec(readFileSync(new URL('../migrations/0088_issue348_release_b_detail_pause.sql',import.meta.url),'utf8'));
  const {transitionReleaseBDetailPause,readReleaseBDetailPause,releaseBDetailPauseReaderDigest}=
    require('../dist/sheets/release-b-detail-pause.js');
  const db=h.db, read=(sql,...args)=>db.prepare(sql).bind(...args).first();
  const stableNotice=require('../dist/sheets/stable-edit-notice.js');
  let setNoticeClock;
  if(!workerd) {
    const stamp=await read("SELECT strftime('%Y-%m-%d %H:%M:%S','now','+7 hours') AS value");
    const clock=t.mock.method(stableNotice,'stableNoticeTimestamp',()=>stamp.value);
    setNoticeClock=value=>clock.mock.mockImplementation(()=>value);
  }
  h.env.ISSUE348_ROUND_B_DETAIL_PAUSE_ENABLED='true';
  const dispatchWorker='71111111-1111-4111-8111-111111111111',observer='72222222-2222-4222-8222-222222222222';
  const dispatchGrant='a'.repeat(64),observeGrant='b'.repeat(64),fence=protectedSpend?'e'.repeat(64):'c'.repeat(64);
  const reader=await releaseBDetailPauseReaderDigest(email);
  h.env.CF_VERSION_METADATA={id:dispatchWorker};
  const grant=(action,digest,version,attempt=null)=>db.prepare(`INSERT INTO serial_pilot_release_b_detail_pause_grants
    (grant_digest,round_id,owner_grant_digest,stage_index,operation_token,lease_token,plan_digest,worker_version,reader_digest,
     external_fence_digest,mode,observer_attempt_token,approved_at,expires_at)
    SELECT ?,a.round_id,b.owner_grant_digest,a.stage_index,a.operation_token,a.lease_token,a.plan_digest,?,?,?,?,?,
      strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 minutes')
    FROM serial_pilot_release_b_detail_admissions a JOIN serial_pilot_release_b_reservations b USING(round_id)`)
    .bind(digest,version,reader,fence,action,attempt).run();
  if(seedDetailPauseGrant)await grant('DISPATCH',dispatchGrant,dispatchWorker);
  let pair=[prior.ready_status,prior.ready_stamp],posts=0,reads=0,afterReport=false,drift;
  let reportAction;
  globalThis.fetch.mock.mockImplementation(async(input,init)=>{
    const url=new URL(input);
    assert.equal(url.origin,'https://sheets.googleapis.com');
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer synthetic-token');
    if(init.method==='POST'){
      posts++;
      assert.equal(url.pathname,'/v4/spreadsheets/book:batchUpdate');
      const intent=await read('SELECT * FROM serial_pilot_release_b_detail_pause_attempts');
      assert.equal(init.body,intent.request_body);
      const request=JSON.parse(init.body).requests;
      assert.deepEqual(request.map(part=>part.findReplace.find),[prior.ready_status,prior.ready_stamp]);
      pair=[paused,mode==='PARTIAL'?prior.ready_stamp:intent.pause_stamp];
      if(mode==='LOST') throw new TypeError('synthetic lost DETAIL PAUSE result');
      return Response.json({replies:[{findReplace:{valuesChanged:1,occurrencesChanged:1}},
        {findReplace:{valuesChanged:mode==='PARTIAL'?0:1,occurrencesChanged:mode==='PARTIAL'?0:1}}]});
    }
    reads++;
    const ranges=url.searchParams.getAll('ranges');
    if(url.pathname==='/v4/spreadsheets/book/values:batchGet'){
      assert.deepEqual(ranges,["'report'!A1:A1"]);
      afterReport=true;
      await reportAction?.();
      return Response.json({spreadsheetId:'book',valueRanges:ranges.map(range=>({range,majorDimension:'ROWS',values:[['=SUM(1,2)']]}))});
    }
    const tabs=[h.env.SHEET_EXPENSE_DAILY,h.env.CONTINUOUS_DAILY_SHEET,h.env.CONTINUOUS_RAW_SHEET,
      h.env.CONTINUOUS_DETAIL_SHEET,'report'].map((title,index)=>({properties:{title,sheetId:index+1,
      gridProperties:{rowCount:index===2?h.formula.length:20,columnCount:index>=2?26:29,frozenRowCount:2}}}));
    if(drift==='target'&&afterReport&&!ranges.length&&url.searchParams.get('fields').includes('namedRanges')) tabs[3].properties.title='other DETAIL';
    const found=drift==='pair'&&afterReport?[pair[0],prior.ready_stamp]:pair;
    const sheet={...tabs[0],data:found.map((value,index)=>({startColumn:index+1,
      rowData:[{values:[{userEnteredValue:{stringValue:value}}]}]}))};
    return Response.json({spreadsheetId:'book',sheets:ranges.length?[sheet]:tabs,namedRanges:['MLP_DAILY_STATUS','MLP_DAILY_STATUS_TIME']
      .map((name,index)=>({name,namedRangeId:['pause-status','pause-time'][index],
        range:{sheetId:1,startRowIndex:0,endRowIndex:1,startColumnIndex:index+1,endColumnIndex:index+2}}))});
  });
  const select=action=>({roundId:round,jobId,fingerprint:'a'.repeat(64),readyDigest:row.ready_digest,planDigest:row.plan_digest,
    operationToken:row.operation_token,leaseToken:row.lease_token,grantDigest:action==='DISPATCH'?dispatchGrant:observeGrant,externalFenceDigest:fence});
  const revoke=()=>db.prepare("UPDATE serial_pilot_release_b_detail_pause_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?").bind(dispatchGrant).run();
  const authorizeObserve=async()=>{
    const attempt=await read('SELECT attempt_token FROM serial_pilot_release_b_detail_pause_attempts');
    await revoke();
    await grant('OBSERVE',observeGrant,observer,attempt.attempt_token);
    h.env.CF_VERSION_METADATA={id:observer};
  };
  const state=async()=>[...await h.state(),await read('SELECT * FROM stable_recovery_operations WHERE operation_token=?',row.operation_token)];
  return {...h,db,read,row,state,before:await state(),grant,revoke,authorizeObserve,setNoticeClock,detailPauseReader:reader,
    detailPauseFence:fence,posts:()=>posts,reads:()=>reads,
    run:action=>{afterReport=false;return transitionReleaseBDetailPause(h.env,job,select(action),action)},
    history:()=>readReleaseBDetailPause(h.env,select('DISPATCH')),
    setDrift:value=>{drift=value},afterReport:fn=>{reportAction=fn}};
}

test('protected B DETAIL PAUSE observes one lost notice reply for the original ordinal in Workerd',async t=>{
  const h=await setupDetailPause(t,{workerd:true,mode:'LOST',protectedSpend:true,seedDetailPauseGrant:false});
  const {runBDetailPause}=await import('../scripts/prod-issue348-b-detail-pause.mjs');
  const {handleAdmin}=require('../dist/admin/handler.js');
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const auth='synthetic-private-token-'.repeat(3),scope={round_id:round,spreadsheet_id:'book'};
  const version=h.env.CF_VERSION_METADATA.id;
  const admission=hash(JSON.stringify(['malipang-348-b-detail-admission-receipt-v1',round,jobId,h.row.ready_digest,
    h.row.grant_digest,h.row.admission_token,h.row.plan_digest,h.row.operation_token,h.row.lease_token]));
  Object.assign(h.env,{ADMIN_TOKEN:auth,ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true'});
  let approval;
  const actions=[];
  const ctx={sha:'a'.repeat(40),version,databaseId:'synthetic-d1',backupCreatedAt:Date.now(),
    env:{ORIGIN_FINGERPRINT:'a'.repeat(64),ROUND_ID_SHA256:hash(round),ROUND_B_DETAIL_STAGE_INDEX:'1',
      ROUND_B_DETAIL_ADMISSION_SHA256:admission,ORIGIN_WRITER_SHA256:hash(email),ORIGIN_FENCE_SHA256:h.detailPauseFence,
      EXPECTED_WORKER_VERSION_SHA256:hash(version),PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,params=[])=>{
      const result=await h.db.prepare(sql).bind(...params.map(String)).all();
      assert.equal(result.success,true);
      return result.results;
    },
    verifyProfile:async(_version,flags)=>assert.equal(flags.ISSUE348_ROUND_B_DETAIL_PAUSE_ENABLED,'true'),
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),bDetailPauseReaderSha256:h.detailPauseReader}),
    requireOwnerApproval:async(value)=>assert.equal(value,approval),
    preflightWrite:async()=>{},
    admin:async body=>{
      actions.push(body.mode);
      const reply=await handleAdmin(new Request('https://example.invalid/admin/stable-sync/serial-round-recovery',{
        method:'POST',headers:{authorization:'Bearer '+auth,'x-malipang-expected-worker-version':version},
        body:JSON.stringify(body),
      }),h.env,{});
      return {ok:reply.ok,body:await reply.json()};
    },
  };
  const run=phase=>runBDetailPause({...ctx,phase},scope);
  const prepared=await run('B_PREPARE_DETAIL_PAUSE_DISPATCH');
  assert.equal(prepared.status,'B_DETAIL_PAUSE_PREPARED');
  approval='Approved #348 B DETAIL PAUSE DISPATCH SHA-256: '+prepared.approvalSha256;
  const sent=await run('B_DETAIL_PAUSE_DISPATCH');
  assert.equal(sent.status,'B_DETAIL_PAUSE_NEEDS_OBSERVATION');
  assert.deepEqual(await run('B_DETAIL_PAUSE_DISPATCH'),sent);
  const observe=await run('B_PREPARE_DETAIL_PAUSE_OBSERVE');
  approval='Approved #348 B DETAIL PAUSE OBSERVE SHA-256: '+observe.approvalSha256;
  const receipt=await run('B_DETAIL_PAUSE_OBSERVE');
  assert.equal(receipt.status,'B_DETAIL_PAUSE_RECORDED');
  assert.equal(receipt.bDetailStageIndex,1);
  assert.match(receipt.bDetailPauseSha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(await run('B_DETAIL_PAUSE_READ'),receipt);
  assert.deepEqual(actions,['DISPATCH','OBSERVE']);
  assert.equal(h.posts(),1);
  assert.deepEqual(await h.state(),h.before);
});

test('release B DETAIL PAUSE independently records one lost reply for the first immutable item',async t=>{
  const h=await setupDetailPause(t,{mode:'LOST'});
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const dispatch=new InvocationBindingBudget({d1:50,queue:1});
  h.env.DB=dispatch.wrapD1(h.db);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),1);
  assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_detail_pause_results'),null);
  await h.authorizeObserve();
  const observe=new InvocationBindingBudget({d1:50,queue:1});
  h.env.DB=observe.wrapD1(h.db);
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'PAUSE_RECORDED',stage:'DETAIL',stageIndex:1,itemId:'item_z'});
  assert.deepEqual(await h.state(),h.before);
  assert.equal(h.queue.length,0);
  t.diagnostic('DETAIL PAUSE D1 calls: dispatch='+dispatch.snapshot().used.d1+' observe='+observe.snapshot().used.d1);
  h.env.CF_VERSION_METADATA={id:'75555555-5555-4555-8555-555555555555'};
  h.env.ISSUE348_ROUND_B_DETAIL_PAUSE_ENABLED='false';
  const reads=h.reads();
  const result=await h.history();
  assert.equal(result.outcome,'PAUSE_HISTORY');
  assert.equal(result.itemId,'item_z');
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),1);
});

test('release B DETAIL PAUSE leaves the exact lease and blocks a late partial pair or physical target',async t=>{
  for(const mode of ['PARTIAL','pair','target']) await t.test(mode,async sub=>{
    const h=await setupDetailPause(sub,{mode});
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    assert.equal(h.posts(),1);
    await h.authorizeObserve();
    if(mode!=='PARTIAL') h.setDrift(mode);
    assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
    assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_detail_pause_results'),null);
    assert.deepEqual(await h.state(),h.before);
    assert.equal(h.posts(),1);
  });
});

test('release B DETAIL PAUSE denies changed authority immediately before or after the D1 spend',async t=>{
  for(const mode of ['pre-grant','pre-source','post-grant','post-source']) await t.test(mode,async sub=>{
    const h=await setupDetailPause(sub);
    await assert.rejects(h.grant('DISPATCH','d'.repeat(64),'73333333-3333-4333-8333-333333333333'),/DETAIL PAUSE grant unverified/);
    if(mode==='pre-grant') h.afterReport(h.revoke);
    else if(mode==='pre-source') h.afterReport(()=>h.db.prepare('UPDATE stable_source_revision SET revision=revision+1 WHERE singleton=1').run());
    else intercept(h,'serial_pilot_release_b_detail_pause_spends',async run=>{
      const spent=await run();
      if(mode==='post-grant') await h.revoke();
      else await h.db.prepare('UPDATE stable_source_revision SET revision=revision+1 WHERE singleton=1').run();
      return spent;
    });
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    assert.equal(h.posts(),0);
    assert.equal(!!await h.read('SELECT dispatch_token FROM serial_pilot_release_b_detail_pause_spends'),mode.startsWith('post'));
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    assert.equal(h.posts(),0);
    assert.deepEqual(await h.state(),h.before);
  });
});

test('release B DETAIL PAUSE recomputes the ordered plan digest before any sheet read',async t=>{
  const h=await setupDetailPause(t);
  const plan=require('../dist/sheets/release-b-detail-admission.js');
  const computed=t.mock.method(plan,'releaseBDetailPlanDigest',async()=> 'd'.repeat(64));
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(computed.mock.callCount(),1);
  assert.equal(h.reads(),0);
  assert.equal(h.posts(),0);
  assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_detail_pause_attempts'),null);
  assert.deepEqual(await h.state(),h.before);
});

test('release B DETAIL PAUSE observes the original spend after expiry without changing the lease',async t=>{
  const h=await setupDetailPause(t);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),1);
  const clock=new DatabaseSync(':memory:');
  const expiredNow=new Date(Date.parse(h.row.lease_until)+1000).toISOString();
  t.after(()=>clock.close());
  h.sql.function('strftime',{varargs:true},(...values)=>{
    const args=values.map(value=>value==='now'?expiredNow:value);
    return clock.prepare(`SELECT strftime(${args.map(()=>'?').join(',')}) AS value`).get(...args).value;
  });
  assert.ok(await h.read("SELECT 1 FROM sync_jobs WHERE job_id=? AND lease_until<=strftime('%Y-%m-%dT%H:%M:%fZ','now')",jobId));
  await h.authorizeObserve();
  const prepare=h.db.prepare;
  h.db.prepare=function(sql){
    const statement=prepare.call(this,sql);
    if(sql.startsWith('INSERT INTO serial_pilot_release_b_detail_pause_results')){
      const run=statement.run.bind(statement);
      statement.run=async()=>{await run();throw Error('synthetic lost DETAIL PAUSE receipt reply')};
    }
    return statement;
  };
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'PAUSE_RECORDED',stage:'DETAIL',stageIndex:1,itemId:'item_z'});
  assert.equal(h.posts(),1);
  assert.deepEqual(await h.state(),h.before);
  const receipt=await h.read('SELECT * FROM serial_pilot_release_b_detail_pause_results');
  h.sql.exec(readFileSync(new URL('../migrations/0088_issue348_release_b_detail_pause.sql',import.meta.url),'utf8'));
  assert.deepEqual(await h.read('SELECT * FROM serial_pilot_release_b_detail_pause_results'),receipt);
  assert.deepEqual(h.sql.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('release B DETAIL PAUSE rejects an inert result guard and preserves the original spent receipt',async t=>{
  const h=await setupDetailPause(t);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),1);
  await h.authorizeObserve();
  h.sql.exec(`DROP TRIGGER serial_pilot_release_b_detail_pause_result_guard;
     CREATE TRIGGER serial_pilot_release_b_detail_pause_result_guard BEFORE INSERT ON serial_pilot_release_b_detail_pause_results
     BEGIN SELECT 1; END;`);
  const reads=h.reads();
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_detail_pause_results'),null);
  assert.ok(await h.read('SELECT dispatch_token FROM serial_pilot_release_b_detail_pause_spends'));
  assert.deepEqual(await h.state(),h.before);
});

async function setupDetailLedger(t,{workerd=false,mode='ACK',append=false,detailItems,protectedSpend=false,
  seedDetailLedgerGrant=!protectedSpend}={}) {
  const h=await setupDetailPause(t,{workerd,detailItems,protectedSpend});
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  await h.authorizeObserve();
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'PAUSE_RECORDED',stage:'DETAIL',stageIndex:1,itemId:'item_z'});
  const pause=await h.read(`SELECT r.observation_digest,a.pause_stamp FROM serial_pilot_release_b_detail_pause_results r
    JOIN serial_pilot_release_b_detail_pause_attempts a USING(operation_token)`);
  const {dispatchReleaseBDetailLedger,readReleaseBDetailLedger,releaseBDetailLedgerWriterDigest}=
    require('../dist/sheets/release-b-detail-ledger.js');
  const db=h.db,read=(sql,...args)=>db.prepare(sql).bind(...args).first(),grantDigest='d'.repeat(64),externalFenceDigest='e'.repeat(64);
  const worker='74444444-4444-4444-8444-444444444444';
  h.env.CF_VERSION_METADATA={id:worker};
  h.env.ISSUE348_ROUND_B_DETAIL_LEDGER_ENABLED='true';
  if(append) h.env.SHEET_PURCHASE_DETAILS='legacy_detail';
  const detailWriter=await releaseBDetailLedgerWriterDigest(email);
  if(seedDetailLedgerGrant)await db.prepare(`INSERT INTO serial_pilot_release_b_detail_ledger_grants
    (grant_digest,round_id,owner_grant_digest,stage_index,operation_token,lease_token,plan_digest,pause_digest,
     worker_version,writer_digest,external_fence_digest,approved_at,expires_at)
    SELECT ?,a.round_id,b.owner_grant_digest,a.stage_index,a.operation_token,a.lease_token,a.plan_digest,p.observation_digest,?,?,?,
      strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 minutes')
    FROM serial_pilot_release_b_detail_admissions a JOIN serial_pilot_release_b_reservations b USING(round_id)
      JOIN serial_pilot_release_b_detail_pause_results p ON p.operation_token=a.operation_token`)
    .bind(grantDigest,worker,detailWriter,externalFenceDigest).run();
  const selection={roundId:round,jobId,fingerprint:'a'.repeat(64),planDigest:h.row.plan_digest,operationToken:h.row.operation_token,
    leaseToken:h.row.lease_token,pauseDigest:pause.observation_digest,grantDigest,externalFenceDigest};
  const {detailCarrierHeaders,decodeLedgerCarrier,ledgerCarrierDisplay,ledgerCarrierFormulas}=
    require('../dist/sheets/atomic-expense-ledger-template.js');
  const rowCount=8,formula=[[...detailCarrierHeaders]],effective=[[...detailCarrierHeaders]];
  for(let i=2;i<=rowCount;i++){
    const marker=`MPL1_EMPTY_${i}_${String(i).padStart(32,'0')}`;
    formula.push(Object.assign(Array(26).fill(''),ledgerCarrierFormulas('DETAIL',i),{25:marker}));
    effective.push(Object.assign(Array(26).fill(''),{25:marker}));
  }
  if(append) formula[rowCount-1][20]=effective[rowCount-1][20]='keep this existing note';
  const before=await h.state();
  let posts=0,reads=0,preimageReads=0,reportSweeps=0;
  globalThis.fetch.mock.mockImplementation(async(input,init)=>{
    const url=new URL(input);
    assert.equal(url.origin,'https://sheets.googleapis.com');
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer synthetic-token');
    if(init.method==='POST'){
      assert.equal(url.pathname,'/v4/spreadsheets/book:batchUpdate');
      posts++;
      const intent=await read('SELECT * FROM serial_pilot_release_b_detail_ledger_preparations');
      const spend=await read('SELECT * FROM serial_pilot_release_b_detail_ledger_spends');
      assert.equal(init.body,intent.request_body);
      assert.equal(spend.request_digest,intent.request_digest);
      const [{findReplace,appendCells}]=JSON.parse(init.body).requests;
      const payload=findReplace?.replacement??appendCells.rows[0].values[25].userEnteredValue.stringValue;
      const carrier=decodeLedgerCarrier(payload);
      assert.equal(carrier.projection,'DETAIL');
      assert.equal(carrier.expenseId,'exp_b');
      assert.equal(carrier.itemId,'item_z');
      assert.equal(carrier.writeMarker,intent.marker);
      const index=intent.target_row-1;
      if(appendCells) {
        assert.equal(appendCells.sheetId,4);
        assert.equal(index,formula.length);
        formula.push(appendCells.rows[0].values.map(({userEnteredValue:v})=>v?.formulaValue??v?.stringValue??''));
        effective.push(Array(26).fill(''));
      } else {
        assert.equal(findReplace.range.sheetId,4);
        assert.equal(findReplace.range.startColumnIndex,25);
        assert.equal(findReplace.range.startRowIndex,index);
        assert.equal(formula[index][25],findReplace.find);
        formula[index][25]=payload;
      }
      ledgerCarrierDisplay(carrier).forEach((value,i)=>{effective[index][i]=value});
      effective[index][25]=payload;
      if(mode==='LOST') throw new TypeError('synthetic accepted DETAIL and lost ACK');
      return Response.json({replies:[{findReplace:{valuesChanged:1,occurrencesChanged:1}}]});
    }
    reads++;
    const ranges=url.searchParams.getAll('ranges');
    if(url.pathname==='/v4/spreadsheets/book/values:batchGet'){
      const report=ranges[0]==="'report'!A1:A1";
      const formulaRead=url.searchParams.get('valueRenderOption')==='FORMULA';
      if(report) reportSweeps++;
      else if(formulaRead) {
        assert.equal(ranges[0],`'${h.env.CONTINUOUS_DETAIL_SHEET}'!A1:Z${formula.length}`);
        preimageReads++;
        if(mode==='DRIFT'&&reportSweeps===2&&preimageReads===2) effective[rowCount-1][20]='late synthetic edit';
      }
      const values=report?[['=SUM(1,2)']]:formulaRead?formula:effective;
      return Response.json({spreadsheetId:'book',valueRanges:ranges.map(range=>({range,majorDimension:'ROWS',values}))});
    }
    const tabs=[h.env.SHEET_EXPENSE_DAILY,h.env.CONTINUOUS_DAILY_SHEET,h.env.CONTINUOUS_RAW_SHEET,
      h.env.CONTINUOUS_DETAIL_SHEET,'report'].map((title,index)=>({properties:{title,sheetId:index+1,
      gridProperties:{rowCount:index===2?h.formula.length:index===3?formula.length:20,columnCount:index>=2?26:29,frozenRowCount:2}}}));
    if(append) tabs.push(...['legacy_detail','V52_PURCHASE_DETAIL_ALL'].map((title,index)=>({properties:{title,sheetId:index+6,
      gridProperties:{rowCount:20+10*index,columnCount:26,frozenRowCount:1}}})));
    const sheet={...tabs[0],data:[paused,pause.pause_stamp].map((value,index)=>({startColumn:index+1,
      rowData:[{values:[{userEnteredValue:{stringValue:value}}]}]}))};
    return Response.json({spreadsheetId:'book',sheets:ranges.length?[sheet]:tabs,namedRanges:['MLP_DAILY_STATUS','MLP_DAILY_STATUS_TIME']
      .map((name,index)=>({name,namedRangeId:['pause-status','pause-time'][index],
        range:{sheetId:1,startRowIndex:0,endRowIndex:1,startColumnIndex:index+1,endColumnIndex:index+2}}))});
  });
  return {...h,db,read,before,formula,effective,selection,detailWriter,posts:()=>posts,reads:()=>reads,
    dispatch:()=>dispatchReleaseBDetailLedger(h.env,job,selection),history:()=>readReleaseBDetailLedger(h.env,selection)};
}

test('release B DETAIL ledger sends only the first canonical item once and retains its unverified evidence',async t=>{
  const h=await setupDetailLedger(t,{mode:'LOST'});
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const budget=new InvocationBindingBudget({d1:50,queue:1});
  h.env.DB=budget.wrapD1(h.db);
  assert.equal((await h.dispatch()).outcome,'RECONCILE');
  const intent=await h.read('SELECT * FROM serial_pilot_release_b_detail_ledger_preparations');
  const evidence=await h.read("SELECT * FROM continuous_ledger_write_evidence WHERE projection='DETAIL'");
  const journal=await h.read("SELECT * FROM stable_projection_writes WHERE projection='DETAIL'");
  assert.equal(h.posts(),1);
  assert.equal(intent.write_mode,'REPLACE');
  assert.equal(evidence.entity_id,'exp_b|item_z');
  assert.equal(evidence.before_digest,intent.before_digest);
  assert.equal(evidence.marker,intent.marker);
  assert.equal(journal.state,'IN_FLIGHT');
  assert.equal(journal.operation_token,h.selection.operationToken);
  assert.equal((await h.read("SELECT state FROM stable_projection_writes WHERE projection='EXPENSE_RAW'")).state,'VERIFIED');
  assert.equal(await h.read("SELECT preimage_digest FROM stable_expense_projection_preimages WHERE projection='DETAIL'"),null);
  const reads=h.reads();
  assert.equal((await h.dispatch()).outcome,'RECONCILE');
  assert.equal(h.posts(),1);
  assert.equal(h.reads(),reads);
  assert.equal((await h.history()).evidence,'DISPATCH_RECORDED');
  assert.deepEqual(await h.state(),h.before);
  assert.equal(h.queue.length,0);
  t.diagnostic('DETAIL ledger binding count: '+budget.snapshot().used.d1+' D1 (dispatch, repeat and history)');
});

test('protected B DETAIL send retains just the selected original item after Google loses its reply',async t=>{
  const h=await setupDetailLedger(t,{protectedSpend:true,mode:'LOST'});
  const {runBDetailSend}=await import('../scripts/prod-issue348-b-detail-send.mjs');
  const {handleAdmin}=require('../dist/admin/handler.js');
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const auth='synthetic-private-token-'.repeat(3),scope={round_id:round,spreadsheet_id:'book'};
  const version=h.env.CF_VERSION_METADATA.id;
  Object.assign(h.env,{ADMIN_TOKEN:auth,ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true'});
  let approval,actions=0;
  const ctx={sha:'a'.repeat(40),version,databaseId:'synthetic-d1',backupCreatedAt:Date.now(),
    env:{ORIGIN_FINGERPRINT:'a'.repeat(64),ROUND_ID_SHA256:hash(round),ROUND_B_DETAIL_STAGE_INDEX:'1',
      ROUND_B_DETAIL_PAUSE_SHA256:h.selection.pauseDigest,ORIGIN_WRITER_SHA256:hash(email),
      ORIGIN_FENCE_SHA256:h.selection.externalFenceDigest,EXPECTED_WORKER_VERSION_SHA256:hash(version),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,params=[])=>{
      const result=await h.db.prepare(sql).bind(...params.map(String)).all();
      assert.equal(result.success,true);
      return result.results;
    },
    verifyProfile:async(_version,flags)=>assert.equal(flags.ISSUE348_ROUND_B_DETAIL_LEDGER_ENABLED,'true'),
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),bDetailLedgerWriterSha256:h.detailWriter}),
    requireOwnerApproval:async(value)=>assert.equal(value,'Approved #348 B DETAIL send SHA-256: '+approval),
    preflightWrite:async()=>{},
    admin:async body=>{
      actions++;
      const reply=await handleAdmin(new Request('https://example.invalid/admin/stable-sync/serial-round-recovery',{
        method:'POST',headers:{authorization:'Bearer '+auth,'x-malipang-expected-worker-version':version},
        body:JSON.stringify(body),
      }),h.env,{});
      return {ok:reply.ok,body:await reply.json()};
    },
  };
  const run=(phase,index='1')=>runBDetailSend({...ctx,phase,env:{...ctx.env,ROUND_B_DETAIL_STAGE_INDEX:index}},scope);
  await assert.rejects(run('B_PREPARE_DETAIL_SEND','2'),/ISSUE348_B_DETAIL_SEND_NOT_READY/);
  const prepared=await run('B_PREPARE_DETAIL_SEND');
  assert.equal(prepared.status,'B_DETAIL_SEND_PREPARED');
  assert.equal(prepared.bDetailStageIndex,1);
  approval=prepared.approvalSha256;
  assert.equal(h.reads(),0);
  const spent=await run('B_DETAIL_SEND');
  assert.equal(spent.status,'B_DETAIL_SEND_NEEDS_PROOF');
  assert.match(spent.bDetailRequestSha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(await run('B_DETAIL_SEND'),spent);
  assert.deepEqual(await run('B_DETAIL_SEND_READ'),spent);
  assert.equal(actions,1);
  assert.equal(h.posts(),1);
  assert.ok((await h.read('SELECT revoked_at FROM serial_pilot_release_b_detail_ledger_grants')).revoked_at);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_b_detail_ledger_spends')).n,1);
  assert.equal((await h.read("SELECT entity_id FROM stable_projection_writes WHERE projection='DETAIL'")).entity_id,'exp_b|item_z');
});

test('release B DETAIL ledger uses the canonical append row and keeps the existing grid intact',async t=>{
  const h=await setupDetailLedger(t,{append:true});
  assert.equal((await h.dispatch()).outcome,'RECONCILE');
  const intent=await h.read('SELECT * FROM serial_pilot_release_b_detail_ledger_preparations');
  assert.equal(intent.write_mode,'APPEND');
  assert.equal(intent.target_row,9);
  assert.equal(h.formula.length,9);
  assert.equal(h.formula[7][20],'keep this existing note');
  assert.equal(h.posts(),1);
  assert.deepEqual(await h.state(),h.before);
});

test('release B DETAIL ledger preserves its prepared carrier when the final grid changes',async t=>{
  const h=await setupDetailLedger(t,{mode:'DRIFT'});
  assert.equal((await h.dispatch()).outcome,'RECONCILE');
  assert.equal((await h.history()).evidence,'PREPARED');
  assert.equal(h.posts(),0);
  assert.equal(await h.read('SELECT dispatch_token FROM serial_pilot_release_b_detail_ledger_spends'),null);
  assert.equal((await h.read("SELECT state FROM stable_projection_writes WHERE projection='DETAIL'")).state,'IN_FLIGHT');
  const reads=h.reads();
  assert.equal((await h.dispatch()).outcome,'RECONCILE');
  assert.equal(h.reads(),reads);
  assert.deepEqual(await h.state(),h.before);
});

test('release B DETAIL ledger never spends a committed preparation after D1 loses its reply',async t=>{
  const h=await setupDetailLedger(t);
  const execute=h.db.batch.bind(h.db);
  h.db.batch=async statements=>{
    const rows=await execute(statements);
    if (rows.length===2) throw Error('synthetic committed DETAIL preparation reply lost');
    return rows;
  };
  assert.equal((await h.dispatch()).outcome,'RECONCILE');
  assert.equal((await h.history()).evidence,'PREPARED');
  assert.equal(await h.read('SELECT dispatch_token FROM serial_pilot_release_b_detail_ledger_spends'),null);
  assert.equal(h.posts(),0);
  assert.deepEqual(await h.state(),h.before);
});

test('release B DETAIL ledger leaves the spent attempt inert after revoked authority or lost D1 reply',async t=>{
  for(const kind of ['REVOKED','LOST']) await t.test(kind,async t=>{
    const h=await setupDetailLedger(t);
    intercept({DB:h.db},'serial_pilot_release_b_detail_ledger_spends',async run=>{
      const spent=await run();
      if(kind==='LOST') throw Error('synthetic committed DETAIL spend reply lost');
      await h.db.prepare(`UPDATE serial_pilot_release_b_detail_ledger_grants
        SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?`).bind(h.selection.grantDigest).run();
      return spent;
    });
    assert.equal((await h.dispatch()).outcome,'RECONCILE');
    assert.equal((await h.history()).evidence,'DISPATCH_RECORDED');
    const reads=h.reads();
    assert.equal((await h.dispatch()).outcome,'RECONCILE');
    assert.equal(h.posts(),0);
    assert.equal(h.reads(),reads);
    assert.deepEqual(await h.state(),h.before);
  });
});

async function setupDetailProof(t,{workerd=false,append=false,expired=false,detailItems,protectedSpend=false,
  seedDetailProofGrant=!protectedSpend}={}) {
  const h=await setupDetailLedger(t,{workerd,append,mode:'LOST',detailItems,protectedSpend,seedDetailLedgerGrant:true});
  assert.deepEqual(await h.dispatch(),{outcome:'RECONCILE'});
  assert.equal(h.posts(),1);
  const spent=await h.read(`SELECT d.*,s.dispatch_token FROM serial_pilot_release_b_detail_ledger_retained d
    JOIN serial_pilot_release_b_detail_ledger_spends s ON s.operation_token=d.operation_token
      AND s.prepare_token=d.ledger_prepare_token AND s.request_digest=d.ledger_request_digest`);
  assert.ok(spent.dispatch_token);
  h.sql.exec(readFileSync(new URL('../migrations/0090_issue348_release_b_detail_proof.sql',import.meta.url),'utf8'));
  const {observeReleaseBDetailProof,readReleaseBDetailProof,releaseBDetailProofReaderDigest}=
    require('../dist/sheets/release-b-detail-proof.js');
  const db=h.db,grantDigest='3'.repeat(64),externalFenceDigest=protectedSpend?'e'.repeat(64):'4'.repeat(64);
  const worker='75555555-5555-4555-8555-555555555555';
  if(expired) {
    const clock=new DatabaseSync(':memory:');
    const future=new Date(Date.now()+25*60*1000).toISOString();
    t.after(()=>clock.close());
    h.sql.function('strftime',{varargs:true},(...values)=>clock.prepare(
      `SELECT strftime(${values.map(()=>'?').join(',')}) AS value`).get(...values.map(value=>value==='now'?future:value)).value);
  }
  await db.prepare("UPDATE serial_pilot_release_b_detail_ledger_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").run();
  h.env.CF_VERSION_METADATA={id:worker};
  h.env.ISSUE348_ROUND_B_DETAIL_PROOF_ENABLED='true';
  const detailProofReader=await releaseBDetailProofReaderDigest(email);
  const grant=async (digest=grantDigest,version=worker)=>db.prepare(`INSERT INTO serial_pilot_release_b_detail_proof_grants
    (grant_digest,operation_token,round_id,owner_grant_digest,stage_index,lease_token,plan_digest,pause_digest,
     prepare_token,dispatch_token,request_digest,worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
    SELECT ?,d.operation_token,d.round_id,d.owner_grant_digest,d.stage_index,d.lease_token,d.plan_digest,d.pause_digest,
      d.ledger_prepare_token,s.dispatch_token,d.ledger_request_digest,?,?,?,
      strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+5 minutes')
    FROM serial_pilot_release_b_detail_ledger_retained d JOIN serial_pilot_release_b_detail_ledger_spends s USING(operation_token)`)
    .bind(digest,version,detailProofReader,externalFenceDigest).run();
  if(seedDetailProofGrant)await grant();

  const index=spent.ledger_target_row-1;
  let providerReads=0,proofPosts=0,reportRead=false,drift;
  const originalPayload=h.effective[index][25];
  globalThis.fetch.mock.mockImplementation(async (input,init)=>{
    const url=new URL(input),ranges=url.searchParams.getAll('ranges');
    assert.equal(url.origin,'https://sheets.googleapis.com');
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer synthetic-token');
    if(init.method==='POST'){proofPosts++;throw Error('DETAIL OBSERVE cannot POST')}
    providerReads++;
    if(url.pathname==='/v4/spreadsheets/book/values:batchGet'){
      const report=ranges[0]==="'report'!A1:A1";
      const formula=url.searchParams.get('valueRenderOption')==='FORMULA';
      if(report){
        reportRead=true;
        if(drift==='source') await db.prepare('UPDATE stable_source_revision SET revision=revision+1 WHERE singleton=1').run();
        if(drift==='grant') await db.prepare("UPDATE serial_pilot_release_b_detail_proof_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").run();
      } else {
        assert.equal(ranges[0],`'${h.env.CONTINUOUS_DETAIL_SHEET}'!A1:Z${h.formula.length}`);
        if(reportRead&&drift==='row') h.effective[index][25]='late synthetic edit';
      }
      const values=report?[['=SUM(1,2)']]:formula?h.formula:h.effective;
      return Response.json({spreadsheetId:'book',valueRanges:ranges.map(range=>({range,majorDimension:'ROWS',values}))});
    }
    const tabs=[h.env.SHEET_EXPENSE_DAILY,h.env.CONTINUOUS_DAILY_SHEET,h.env.CONTINUOUS_RAW_SHEET,
      h.env.CONTINUOUS_DETAIL_SHEET,'report'].map((title,i)=>({properties:{title,sheetId:i+1,
      gridProperties:{rowCount:i===2?spent.raw_rows:i===3?h.formula.length:20,columnCount:i>=2?26:29,frozenRowCount:2}}}));
    if(append) tabs.push(...['legacy_detail','V52_PURCHASE_DETAIL_ALL'].map((title,i)=>({properties:{title,sheetId:i+6,
      gridProperties:{rowCount:20+10*i,columnCount:26,frozenRowCount:1}}})));
    if(!ranges.length&&reportRead&&drift==='target'&&url.searchParams.get('fields')?.includes('namedRanges')) tabs[3].properties.title='late DETAIL rename';
    const stamp=ranges.length&&reportRead&&drift==='pair'?spent.ready_stamp:spent.pause_stamp;
    const sheet={...tabs[0],data:[paused,stamp].map((value,i)=>({startColumn:i+1,
      rowData:[{values:[{userEnteredValue:{stringValue:value}}]}]}))};
    return Response.json({spreadsheetId:'book',sheets:ranges.length?[sheet]:tabs,namedRanges:['MLP_DAILY_STATUS','MLP_DAILY_STATUS_TIME']
      .map((name,i)=>({name,namedRangeId:['pause-status','pause-time'][i],
        range:{sheetId:1,startRowIndex:0,endRowIndex:1,startColumnIndex:i+1,endColumnIndex:i+2}}))});
  });
  const selection={...h.selection,grantDigest,externalFenceDigest,prepareToken:spent.ledger_prepare_token,
    dispatchToken:spent.dispatch_token,requestDigest:spent.ledger_request_digest};
  return {...h,spent,selection,grant,detailProofReader,providerReads:()=>providerReads,proofPosts:()=>proofPosts,reportsRead:()=>reportRead,
    observe:(change)=>{
      drift=change;
      reportRead=false;
      h.effective[index][25]=drift==='partial'?null:originalPayload;
      return observeReleaseBDetailProof(h.env,job,selection);
    },
    evidence:(servedVersion,key=selection)=>readReleaseBDetailProof(h.env,key,servedVersion)};
}

test('protected B DETAIL proof verifies the original ordinal and recovers a lost Worker reply',async t=>{
  const h=await setupDetailProof(t,{protectedSpend:true});
  const {runBDetailProof}=await import('../scripts/prod-issue348-b-detail-proof.mjs');
  const {handleAdmin}=require('../dist/admin/handler.js');
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const auth='synthetic-private-token-'.repeat(3),scope={round_id:round,spreadsheet_id:'book'};
  const version=h.env.CF_VERSION_METADATA.id;
  Object.assign(h.env,{ADMIN_TOKEN:auth,ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true'});
  let approval,actions=0;
  const ctx={sha:'a'.repeat(40),version,databaseId:'synthetic-d1',backupCreatedAt:Date.now(),DB:h.db,
    env:{ORIGIN_FINGERPRINT:'a'.repeat(64),ROUND_ID_SHA256:hash(round),ROUND_B_DETAIL_STAGE_INDEX:'1',
      ROUND_B_DETAIL_REQUEST_SHA256:h.selection.requestDigest,ORIGIN_WRITER_SHA256:hash(email),
      ORIGIN_FENCE_SHA256:h.selection.externalFenceDigest,EXPECTED_WORKER_VERSION_SHA256:hash(version),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,params=[])=>{
      const result=await h.db.prepare(sql).bind(...params.map(String)).all();
      assert.equal(result.success,true);
      return result.results;
    },
    verifyProfile:async(_version,flags)=>assert.equal(flags.ISSUE348_ROUND_B_DETAIL_PROOF_ENABLED,'true'),
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),bDetailProofReaderSha256:h.detailProofReader}),
    requireOwnerApproval:async(value)=>assert.equal(value,'Approved #348 B DETAIL proof SHA-256: '+approval),
    preflightWrite:async()=>{},
    admin:async body=>{
      actions++;
      const reply=await handleAdmin(new Request('https://example.invalid/admin/stable-sync/serial-round-recovery',{
        method:'POST',headers:{authorization:'Bearer '+auth,'x-malipang-expected-worker-version':version},
        body:JSON.stringify(body),
      }),h.env,{});
      assert.equal((await reply.json()).outcome,'PROOF_RECORDED');
      throw Error('synthetic Worker reply lost');
    },
  };
  const run=phase=>runBDetailProof({...ctx,phase},scope);
  const original=await h.state();
  const prepared=await run('B_PREPARE_DETAIL_PROOF');
  assert.equal(prepared.status,'B_DETAIL_PROOF_PREPARED');
  approval=prepared.approvalSha256;
  assert.equal(h.providerReads(),0);
  await assert.rejects(run('B_OBSERVE_DETAIL_PROOF'),/ISSUE348_B_DETAIL_PROOF_READBACK_REQUIRED/);
  const verified=await run('B_DETAIL_PROOF_READ');
  assert.equal(verified.status,'B_DETAIL_VERIFIED');
  assert.equal(verified.bDetailStageIndex,1);
  assert.match(verified.bDetailProofSha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(await run('B_OBSERVE_DETAIL_PROOF'),verified);
  assert.equal(actions,1);
  assert.ok(h.providerReads()>0);
  assert.equal(h.proofPosts(),0);
  assert.deepEqual(await h.state(),original);
});

test('release B DETAIL positive proof atomically verifies the original accepted item without advancing it',async t=>{
  const h=await setupDetailProof(t);
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const budget=new InvocationBindingBudget({d1:50,queue:1});
  h.env.DB=budget.wrapD1(h.db);
  const priorRaw=await h.read("SELECT * FROM stable_projection_writes WHERE projection='EXPENSE_RAW'");
  assert.deepEqual(await h.observe(),{outcome:'PROOF_RECORDED',stage:'DETAIL',stageIndex:1,itemId:'item_z'});
  const n=budget.snapshot().used.d1;
  const proof=await h.read('SELECT * FROM serial_pilot_release_b_detail_proofs');
  const preimage=await h.read("SELECT * FROM stable_expense_projection_preimages WHERE projection='DETAIL'");
  assert.equal(proof.dispatch_token,h.spent.dispatch_token);
  assert.equal(proof.stage_index,1);
  assert.equal(proof.item_id,'item_z');
  assert.equal(preimage.entity_id,'exp_b|item_z');
  assert.equal(preimage.preimage_digest,proof.preimage_digest);
  assert.equal((await h.read("SELECT state FROM stable_projection_writes WHERE projection='DETAIL'")).state,'VERIFIED');
  assert.deepEqual(await h.read("SELECT * FROM stable_projection_writes WHERE projection='EXPENSE_RAW'"),priorRaw);
  assert.deepEqual(await h.state(),h.before);
  assert.equal(h.proofPosts(),0);
  assert.equal(h.queue.length,0);
  t.diagnostic('DETAIL READ/VERIFY D1 calls: '+n);
});

test('release B DETAIL positive proof excludes partial and late drift without sealing or resending',async t=>{
  const h=await setupDetailProof(t);
  for(const drift of ['partial','row','target','pair','source']) {
    assert.deepEqual(await h.observe(drift),{outcome:'RECONCILE'},drift);
    assert.equal(h.reportsRead(),drift!=='partial',drift);
    assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_detail_proofs'),null,drift);
    assert.equal((await h.read("SELECT state FROM stable_projection_writes WHERE projection='DETAIL'")).state,'IN_FLIGHT',drift);
    assert.equal(await h.read("SELECT preimage_digest FROM stable_expense_projection_preimages WHERE projection='DETAIL'"),null,drift);
  }
  assert.deepEqual(await h.state(),h.before);
  assert.equal(h.proofPosts(),0);
});

test('release B DETAIL positive proof accepts the exact APPEND under an expired retained lease and serves historical readback',async t=>{
  const h=await setupDetailProof(t,{append:true,expired:true});
  assert.ok(await h.read("SELECT 1 AS expired FROM sync_jobs WHERE job_id=? AND lease_until<=strftime('%Y-%m-%dT%H:%M:%fZ','now')",jobId));
  await assert.rejects(h.grant('5'.repeat(64),'76666666-6666-4666-8666-666666666666'),/DETAIL proof grant unverified/);
  const prepare=h.db.prepare;
  h.db.prepare=function(sql){
    const statement=prepare.call(this,sql);
    if(sql.startsWith('INSERT INTO serial_pilot_release_b_detail_proofs')){
      const run=statement.run.bind(statement);
      statement.run=async()=>{await run();throw Error('synthetic lost DETAIL proof D1 ACK')};
    }
    return statement;
  };
  const expected={outcome:'PROOF_RECORDED',stage:'DETAIL',stageIndex:1,itemId:'item_z'};
  assert.deepEqual(await h.observe(),expected);
  const providerCalls=h.providerReads();
  assert.deepEqual(await h.observe(),expected);
  assert.equal(h.providerReads(),providerCalls);
  const proof=await h.read('SELECT * FROM serial_pilot_release_b_detail_proofs');
  await h.db.prepare("UPDATE serial_pilot_release_b_detail_proof_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").run();
  const original=h.env.CF_VERSION_METADATA.id,replacement='76666666-6666-4666-8666-666666666666';
  h.env.CF_VERSION_METADATA={id:replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  assert.deepEqual(await h.evidence(replacement),{...expected,proofDigest:proof.proof_digest,verifiedByVersion:original});
  assert.deepEqual(await h.evidence(original),{outcome:'RECONCILE'});
  assert.deepEqual(await h.evidence(replacement,{...h.selection,planDigest:'5'.repeat(64)}),{outcome:'RECONCILE'});
  assert.equal(h.providerReads(),providerCalls);
  assert.equal(h.proofPosts(),0);
  assert.deepEqual(await h.state(),h.before);
});

test('release B DETAIL positive proof rolls back receipt and journal when the canonical preimage insertion fails',async t=>{
  const h=await setupDetailProof(t);
  h.sql.exec(`CREATE TRIGGER synthetic_detail_preimage_error BEFORE INSERT ON stable_expense_projection_preimages
    WHEN NEW.projection='DETAIL' BEGIN SELECT RAISE(ABORT,'synthetic DETAIL preimage error'); END;`);
  assert.deepEqual(await h.observe(),{outcome:'RECONCILE'});
  assert.equal(h.reportsRead(),true);
  assert.equal((await h.read("SELECT state FROM stable_projection_writes WHERE projection='DETAIL'")).state,'IN_FLIGHT');
  assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_detail_proofs'),null);
  assert.equal(h.proofPosts(),0);
  assert.deepEqual(await h.state(),h.before);
});

async function setupDetailReady(t,{workerd=false,mode='LOST',detailItems,protectedSpend=false,seedDetailReadyGrant=true}={}) {
  const h=await setupDetailProof(t,{workerd,detailItems,protectedSpend,seedDetailProofGrant:true});
  const verified=await h.observe();
  assert.equal(verified.outcome,'PROOF_RECORDED');
  const proof=await h.read('SELECT * FROM serial_pilot_release_b_detail_proofs');
  h.sql.exec(readFileSync(new URL('../migrations/0091_issue348_release_b_detail_ready.sql',import.meta.url),'utf8'));
  const {transitionReleaseBDetailReady,readReleaseBDetailReady,releaseBDetailReadyReaderDigest}=
    require('../dist/sheets/release-b-detail-ready.js');
  const stableNotice=require('../dist/sheets/stable-edit-notice.js');
  let advanceClock=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  if (workerd) {
    if(stableNotice.stableNoticeTimestamp()===h.spent.pause_stamp) await new Promise(resolve=>setTimeout(resolve,1010-Date.now()%1000));
  } else {
    const clock=new DatabaseSync(':memory:');
    const current=await h.read("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') AS stamp");
    let readyNow=new Date(Date.parse(current.stamp)+1000).toISOString();
    advanceClock=async ms=>{
      readyNow=new Date(Date.parse(readyNow)+ms).toISOString();
      const now=await h.read("SELECT strftime('%Y-%m-%d %H:%M:%S','now','+7 hours') AS stamp");
      h.setNoticeClock(now.stamp);
    };
    t.after(()=>clock.close());
    h.sql.function('strftime',{varargs:true},(...values)=>clock.prepare(
      `SELECT strftime(${values.map(()=>'?').join(',')}) AS value`).get(...values.map(value=>value==='now'?readyNow:value)).value);
    const now=await h.read("SELECT strftime('%Y-%m-%d %H:%M:%S','now','+7 hours') AS stamp");
    h.setNoticeClock(now.stamp);
  }
  const writer='76666666-6666-4666-8666-666666666666',observer='77777777-7777-4777-8777-777777777777';
  const dispatchGrant='6'.repeat(64),observeGrant='7'.repeat(64),externalFenceDigest=protectedSpend?'e'.repeat(64):'8'.repeat(64);
  const reader=await releaseBDetailReadyReaderDigest(email);
  h.env.CF_VERSION_METADATA={id:writer};
  h.env.ISSUE348_ROUND_B_DETAIL_READY_ENABLED='true';
  const issue=(action,digest,version,attempt=null)=>h.db.prepare(`INSERT INTO serial_pilot_release_b_detail_ready_grants
    (grant_digest,operation_token,round_id,owner_grant_digest,stage_index,lease_token,plan_digest,pause_digest,proof_digest,
     worker_version,reader_digest,external_fence_digest,mode,observer_attempt_token,approved_at,expires_at)
    SELECT ?,d.operation_token,d.round_id,d.owner_grant_digest,d.stage_index,d.lease_token,d.plan_digest,d.pause_digest,r.proof_digest,
      ?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 minutes')
    FROM serial_pilot_release_b_detail_proof_spent d JOIN serial_pilot_release_b_detail_proofs r USING(operation_token)`)
    .bind(digest,version,reader,externalFenceDigest,action,attempt).run();
  if(seedDetailReadyGrant)await issue('DISPATCH',dispatchGrant,writer);
  const pair=[paused,h.spent.pause_stamp],originalCarrier=h.effective[h.spent.ledger_target_row-1][25];
  let posts=0,reads=0,swept=false,drift;
  globalThis.fetch.mock.mockImplementation(async (input,init)=>{
    const url=new URL(input),ranges=url.searchParams.getAll('ranges');
    assert.equal(url.origin,'https://sheets.googleapis.com');
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer synthetic-token');
    if(init.method==='POST'){
      const attempt=await h.read('SELECT * FROM serial_pilot_release_b_detail_ready_attempts');
      const spend=await h.read('SELECT * FROM serial_pilot_release_b_detail_ready_spends');
      assert.equal(url.pathname,'/v4/spreadsheets/book:batchUpdate');
      assert.equal(init.body,attempt.request_body);
      assert.equal(spend.request_digest,attempt.request_digest);
      const {requests}=JSON.parse(init.body);
      assert.equal(requests.length,2);
      requests.forEach(({findReplace:r},index)=>{
        assert.deepEqual(r.range,{sheetId:1,startRowIndex:0,endRowIndex:1,startColumnIndex:index+1,endColumnIndex:index+2});
        assert.equal(pair[index],r.find);
        if(index===0||mode!=='PARTIAL') pair[index]=r.replacement;
      });
      posts++;
      if(mode==='LOST') throw new TypeError('synthetic paired Ready reply lost');
      return Response.json({replies:requests.map(()=>({findReplace:{valuesChanged:1,occurrencesChanged:1}}))});
    }
    reads++;
    if(url.pathname==='/v4/spreadsheets/book/values:batchGet'){
      const report=ranges[0]==="'report'!A1:A1";
      if(report) swept=true;
      else {
        assert.equal(ranges[0],`'${h.env.CONTINUOUS_DETAIL_SHEET}'!A1:Z${h.formula.length}`);
        if(swept&&drift==='carrier') h.effective[h.spent.ledger_target_row-1][25]='late changed carrier';
      }
      const values=report?[['=SUM(1,2)']]:url.searchParams.get('valueRenderOption')==='FORMULA'?h.formula:h.effective;
      return Response.json({spreadsheetId:'book',valueRanges:ranges.map(range=>({range,majorDimension:'ROWS',values}))});
    }
    const tabs=[h.env.SHEET_EXPENSE_DAILY,h.env.CONTINUOUS_DAILY_SHEET,h.env.CONTINUOUS_RAW_SHEET,
      h.env.CONTINUOUS_DETAIL_SHEET,'report'].map((title,i)=>({properties:{title,sheetId:i+1,
      gridProperties:{rowCount:i===2?h.spent.raw_rows:i===3?h.formula.length:20,columnCount:i>=2?26:29,frozenRowCount:2}}}));
    if(!ranges.length&&swept&&drift==='target'&&url.searchParams.get('fields')?.includes('namedRanges')) tabs[3].properties.title='late other DETAIL';
    const status=ranges.length&&swept&&drift==='pair'?[pair[0],h.spent.pause_stamp]:pair;
    const sheet={...tabs[0],data:status.map((value,i)=>({startColumn:i+1,
      rowData:[{values:[{userEnteredValue:{stringValue:value}}]}]}))};
    return Response.json({spreadsheetId:'book',sheets:ranges.length?[sheet]:tabs,namedRanges:['MLP_DAILY_STATUS','MLP_DAILY_STATUS_TIME']
      .map((name,i)=>({name,namedRangeId:['pause-status','pause-time'][i],
        range:{sheetId:1,startRowIndex:0,endRowIndex:1,startColumnIndex:i+1,endColumnIndex:i+2}}))});
  });
  const select=action=>({roundId:round,jobId,fingerprint:h.selection.fingerprint,operationToken:h.selection.operationToken,
    leaseToken:h.selection.leaseToken,planDigest:h.selection.planDigest,pauseDigest:h.selection.pauseDigest,
    proofDigest:proof.proof_digest,grantDigest:action==='DISPATCH'?dispatchGrant:observeGrant,externalFenceDigest});
  const revoke=()=>h.db.prepare("UPDATE serial_pilot_release_b_detail_ready_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?")
    .bind(dispatchGrant).run();
  const authorizeObserve=async()=>{
    const attempt=await h.read('SELECT attempt_token FROM serial_pilot_release_b_detail_ready_attempts');
    const prior=await h.read('SELECT revoked_at FROM serial_pilot_release_b_detail_ready_grants WHERE grant_digest=?',dispatchGrant);
    if (!prior.revoked_at) await revoke();
    await issue('OBSERVE',observeGrant,observer,attempt.attempt_token);
    h.env.CF_VERSION_METADATA={id:observer};
  };
  return {...h,issue,authorizeObserve,revoke,advanceClock,expireLease:()=>advanceClock(20*60*1000),pair,posts:()=>posts,reads:()=>reads,proof,
    detailReadyReader:reader,detailReadyFence:externalFenceDigest,
    run:(action,change)=>{
      swept=false;
      drift=change;
      h.effective[h.spent.ledger_target_row-1][25]=originalCarrier;
      return transitionReleaseBDetailReady(h.env,job,select(action),action);
    },
    history:()=>readReleaseBDetailReady(h.env,select('DISPATCH'),h.env.CF_VERSION_METADATA.id)};
}

test('protected B DETAIL READY observes one notice spend and recovers the exact next cursor',async t=>{
  for(const detailItems of [threeDetailItems,[['item_z','2025-01-01']]])await t.test(detailItems.length>1?'next DETAIL':'FINAL',async t=>{
    const h=await setupDetailReady(t,{protectedSpend:true,detailItems,seedDetailReadyGrant:false});
    const {runBDetailReady}=await import('../scripts/prod-issue348-b-detail-ready.mjs');
    const {handleAdmin}=require('../dist/admin/handler.js');
    const hash=value=>createHash('sha256').update(value).digest('hex');
    const auth='synthetic-private-token-'.repeat(3),scope={round_id:round,spreadsheet_id:'book'};
    const version=h.env.CF_VERSION_METADATA.id;
    Object.assign(h.env,{ADMIN_TOKEN:auth,ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true'});
    let approval;
    const actions=[];
    const ctx={sha:'a'.repeat(40),version,databaseId:'synthetic-d1',backupCreatedAt:Date.now(),
      env:{ORIGIN_FINGERPRINT:'a'.repeat(64),ROUND_ID_SHA256:hash(round),ROUND_B_DETAIL_STAGE_INDEX:'1',
        ROUND_B_DETAIL_PROOF_SHA256:h.proof.proof_digest,ORIGIN_WRITER_SHA256:hash(email),ORIGIN_FENCE_SHA256:h.detailReadyFence,
        EXPECTED_WORKER_VERSION_SHA256:hash(version),PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
      d1:async(sql,params=[])=>{
        const result=await h.db.prepare(sql).bind(...params.map(String)).all();
        assert.equal(result.success,true);
        return result.results;
      },
      verifyProfile:async(_version,flags)=>assert.equal(flags.ISSUE348_ROUND_B_DETAIL_READY_ENABLED,'true'),
      getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),bDetailReadyReaderSha256:h.detailReadyReader}),
      requireOwnerApproval:async(value)=>assert.equal(value,approval),
      preflightWrite:async()=>{},
      admin:async body=>{
        actions.push(body.mode);
        const reply=await handleAdmin(new Request('https://example.invalid/admin/stable-sync/serial-round-recovery',{
          method:'POST',headers:{authorization:'Bearer '+auth,'x-malipang-expected-worker-version':version},
          body:JSON.stringify(body),
        }),h.env,{});
        const result=await reply.json();
        if(body.mode==='OBSERVE'){
          assert.equal(result.outcome,'READY_RECORDED');
          throw Error('synthetic Worker reply lost');
        }
        return {ok:reply.ok,body:result};
      },
    };
    const run=phase=>runBDetailReady({...ctx,phase},scope);
    const prepared=await run('B_PREPARE_DETAIL_READY_DISPATCH');
    assert.equal(prepared.status,'B_DETAIL_READY_PREPARED');
    approval='Approved #348 B DETAIL READY DISPATCH SHA-256: '+prepared.approvalSha256;
    const spent=await run('B_DETAIL_READY_DISPATCH');
    assert.equal(spent.status,'B_DETAIL_READY_NEEDS_OBSERVATION');
    assert.deepEqual(await run('B_DETAIL_READY_DISPATCH'),spent);
    await h.expireLease();
    const observe=await run('B_PREPARE_DETAIL_READY_OBSERVE');
    assert.equal(observe.status,'B_DETAIL_READY_PREPARED');
    approval='Approved #348 B DETAIL READY OBSERVE SHA-256: '+observe.approvalSha256;
    const receipt=await run('B_DETAIL_READY_OBSERVE');
    assert.equal(receipt.status,'B_DETAIL_READY_RECORDED');
    assert.equal(receipt.nextStage,detailItems.length>1?'DETAIL':'FINAL');
    assert.equal(receipt.nextStageIndex,detailItems.length>1?2:null);
    assert.match(receipt.bDetailReadySha256,/^[a-f0-9]{64}$/);
    assert.deepEqual(await run('B_DETAIL_READY_READ'),receipt);
    assert.deepEqual(actions,['DISPATCH','OBSERVE']);
    assert.equal(h.posts(),1);
    assert.deepEqual(await h.state(),h.before);
  });
});

test('release B DETAIL READY observes a lost paired reply and records the immutable next item cursor',async t=>{
  const h=await setupDetailReady(t);
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const dispatch=new InvocationBindingBudget({d1:50,queue:1});
  h.env.DB=dispatch.wrapD1(h.db);
  await assert.rejects(h.issue('DISPATCH','9'.repeat(64),'78888888-8888-4888-8888-888888888888'),/DETAIL READY grant unverified/);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),1);
  assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_detail_ready_results'),null);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),1);
  await h.authorizeObserve();
  const observe=new InvocationBindingBudget({d1:50,queue:1});
  h.env.DB=observe.wrapD1(h.db);
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'READY_RECORDED',stageIndex:1,itemId:'item_z',
    nextStage:'DETAIL',nextStageIndex:2,nextItemId:'item_a'});
  const result=await h.read('SELECT * FROM serial_pilot_release_b_detail_ready_results');
  assert.equal(result.next_stage_index,2);
  assert.equal(result.next_item_id,'item_a');
  assert.deepEqual(await h.read('SELECT * FROM serial_pilot_release_b_detail_proofs'),h.proof);
  assert.deepEqual(await h.state(),h.before);
  assert.equal(h.posts(),1);
  assert.equal(h.queue.length,0);
  t.diagnostic('DETAIL READY D1 calls: dispatch and repeat='+dispatch.snapshot().used.d1+' observe='+observe.snapshot().used.d1);
  const reads=h.reads();
  h.env.CF_VERSION_METADATA={id:'78888888-8888-4888-8888-888888888888'};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  h.env.ISSUE348_ROUND_B_DETAIL_READY_ENABLED='false';
  assert.deepEqual(await h.history(),{outcome:'READY_HISTORY',stageIndex:1,itemId:'item_z',
    nextStage:'DETAIL',nextStageIndex:2,nextItemId:'item_a',receiptDigest:result.observation_digest});
  assert.equal(h.reads(),reads);
});

test('release B DETAIL READY records explicit FINAL after lost D1 ACK under the same expired lease',async t=>{
  const h=await setupDetailReady(t,{detailItems:[['item_z','2025-01-01']]});
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),1);
  await h.expireLease();
  assert.ok(await h.read("SELECT 1 AS expired FROM sync_jobs WHERE job_id=? AND lease_until<=strftime('%Y-%m-%dT%H:%M:%fZ','now')",jobId));
  await h.authorizeObserve();
  const prepare=h.db.prepare;
  h.db.prepare=function(sql){
    const statement=prepare.call(this,sql);
    if(sql.startsWith('INSERT INTO serial_pilot_release_b_detail_ready_results')){
      const run=statement.run.bind(statement);
      statement.run=async()=>{await run();throw Error('synthetic lost DETAIL READY result reply')};
    }
    return statement;
  };
  const expected={outcome:'READY_RECORDED',stageIndex:1,itemId:'item_z',nextStage:'FINAL',nextStageIndex:null,nextItemId:null};
  assert.deepEqual(await h.run('OBSERVE'),expected);
  const reads=h.reads();
  assert.deepEqual(await h.run('OBSERVE'),expected);
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),1);
  assert.deepEqual(await h.state(),h.before);
});

test('release B DETAIL READY preserves its hold after partial notice and later pair, row or target drift',async t=>{
  const h=await setupDetailReady(t,{mode:'PARTIAL'});
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),1);
  await h.authorizeObserve();
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_detail_ready_results'),null);
  const attempt=await h.read('SELECT * FROM serial_pilot_release_b_detail_ready_attempts');
  h.pair[1]=attempt.ready_stamp;
  for(const drift of ['pair','carrier','target']){
    assert.deepEqual(await h.run('OBSERVE',drift),{outcome:'RECONCILE'},drift);
    assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_detail_ready_results'),null,drift);
  }
  assert.deepEqual(await h.state(),h.before);
  assert.equal(h.posts(),1);
});

test('release B DETAIL READY blocks the paired POST when its grant is revoked during the spend reply',async t=>{
  const h=await setupDetailReady(t);
  intercept({DB:h.db},'serial_pilot_release_b_detail_ready_spends',async run=>{
    const spent=await run();
    await h.revoke();
    return spent;
  });
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.ok(await h.read('SELECT dispatch_token FROM serial_pilot_release_b_detail_ready_spends'));
  assert.equal(h.posts(),0);
  await h.authorizeObserve();
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_detail_ready_results'),null);
  assert.deepEqual(await h.state(),h.before);
});

test('protected B DETAIL continuation transfers the held predecessor once and recovers its original lease',async t=>{
  const h=await setupDetailReady(t,{protectedSpend:true});
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  await h.authorizeObserve();
  assert.equal((await h.run('OBSERVE')).nextStageIndex,2);
  const ready=await h.read('SELECT observation_digest,operation_token FROM serial_pilot_release_b_detail_ready_results');
  const {runBDetailContinuation}=await import('../scripts/prod-issue348-b-detail-continuation.mjs');
  const {releaseBDetailContinuationReaderDigest}=require('../dist/sheets/release-b-detail-continuation.js');
  const {handleAdmin}=require('../dist/admin/handler.js');
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const auth='synthetic-private-token-'.repeat(3),scope={round_id:round,spreadsheet_id:'book'};
  const version=h.env.CF_VERSION_METADATA.id;
  Object.assign(h.env,{ADMIN_TOKEN:auth,ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_B_DETAIL_CONTINUATION_ENABLED:'true'});
  await h.expireLease();
  let approval,actions=0;
  const ctx={sha:'a'.repeat(40),version,databaseId:'synthetic-d1',backupCreatedAt:Date.now(),
    env:{ORIGIN_FINGERPRINT:'a'.repeat(64),ROUND_ID_SHA256:hash(round),ROUND_B_DETAIL_STAGE_INDEX:'2',
      ROUND_B_DETAIL_READY_SHA256:ready.observation_digest,ORIGIN_WRITER_SHA256:hash(email),
      ORIGIN_FENCE_SHA256:h.detailReadyFence,EXPECTED_WORKER_VERSION_SHA256:hash(version),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,params=[])=>{
      const result=await h.db.prepare(sql).bind(...params.map(String)).all();
      assert.equal(result.success,true);
      return result.results;
    },
    verifyProfile:async(_version,flags)=>assert.equal(flags.ISSUE348_ROUND_B_DETAIL_CONTINUATION_ENABLED,'true'),
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),
      bDetailContinuationReaderSha256:await releaseBDetailContinuationReaderDigest(email)}),
    requireOwnerApproval:async(value)=>assert.equal(value,'Approved #348 B DETAIL continuation SHA-256: '+approval),
    preflightWrite:async()=>{},
    admin:async body=>{
      actions++;
      const reply=await handleAdmin(new Request('https://example.invalid/admin/stable-sync/serial-round-recovery',{
        method:'POST',headers:{authorization:'Bearer '+auth,'x-malipang-expected-worker-version':version},
        body:JSON.stringify(body),
      }),h.env,{});
      const result=await reply.json();
      assert.equal(result.outcome,'ADMITTED');
      assert.equal(result.itemId,'item_a');
      throw Error('synthetic Worker reply lost');
    },
  };
  const run=phase=>runBDetailContinuation({...ctx,phase},scope);
  const prepared=await run('B_PREPARE_DETAIL_CONTINUATION');
  assert.equal(prepared.status,'B_DETAIL_CONTINUATION_PREPARED');
  approval=prepared.approvalSha256;
  await assert.rejects(run('B_DETAIL_CONTINUATION'),/ISSUE348_B_DETAIL_CONTINUATION_READBACK_REQUIRED/);
  const receipt=await run('B_DETAIL_CONTINUATION_READ');
  assert.equal(receipt.status,'B_DETAIL_CONTINUATION_RECORDED');
  assert.equal(receipt.bDetailStageIndex,2);
  const row=await h.read('SELECT * FROM serial_pilot_release_b_detail_continuations');
  assert.equal(row.prior_operation_token,ready.operation_token);
  assert.notEqual(row.operation_token,ready.operation_token);
  assert.equal(row.item_id,'item_a');
  assert.equal(receipt.bDetailContinuationSha256,hash(JSON.stringify(['malipang-348-b-detail-continuation-receipt-v1',
    round,jobId,ready.observation_digest,row.grant_digest,row.admission_token,row.plan_digest,2,row.operation_token,row.lease_token])));
  assert.deepEqual(await run('B_DETAIL_CONTINUATION'),receipt);
  assert.equal(actions,1);
  assert.equal(h.posts(),1);
});

test('release B DETAIL continuation admits only the next immutable item and has restart-safe history',async t=>{
  const h=await setupDetailReady(t);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  await h.authorizeObserve();
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'READY_RECORDED',stageIndex:1,itemId:'item_z',
    nextStage:'DETAIL',nextStageIndex:2,nextItemId:'item_a'});
  const cursor=await h.read('SELECT * FROM serial_pilot_release_b_detail_ready_cursors');
  const first=await h.read('SELECT * FROM serial_pilot_release_b_detail_admissions');
  const priorProof=await h.read('SELECT * FROM serial_pilot_release_b_detail_proofs');
  const {continueReleaseBDetail,readReleaseBDetailContinuation,releaseBDetailContinuationReaderDigest}=
    require('../dist/sheets/release-b-detail-continuation.js');
  const grantDigest='a9'.repeat(32),externalFenceDigest='b9'.repeat(32),worker='79999999-9999-4999-8999-999999999999';
  h.env.CF_VERSION_METADATA={id:worker};
  h.env.ISSUE348_ROUND_B_DETAIL_CONTINUATION_ENABLED='true';
  await h.advanceClock(90_000);
  const reader=await releaseBDetailContinuationReaderDigest(email);
  const issue=(stage,item)=>h.db.prepare(`INSERT INTO serial_pilot_release_b_detail_continuation_grants
    (grant_digest,round_id,prior_operation_token,prior_ready_digest,plan_digest,stage_index,item_id,owner_grant_digest,
     worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
    SELECT ?,p.round_id,p.operation_token,p.observation_digest,p.plan_digest,?,?,p.owner_grant_digest,?,?,?,
      strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 minutes')
    FROM serial_pilot_release_b_detail_ready_cursors p`).bind(grantDigest,stage,item,worker,reader,externalFenceDigest).run();
  await assert.rejects(issue(3,'item_b'),/DETAIL continuation grant unverified/);
  await issue(2,'item_a');
  const selection={roundId:round,fingerprint:h.selection.fingerprint,jobId,priorOperationToken:cursor.operation_token,
    readyDigest:cursor.observation_digest,planDigest:cursor.plan_digest,grantDigest,externalFenceDigest};
  const sends=h.posts();
  const held=await h.state();
  h.sql.exec(`CREATE TRIGGER synthetic_continuation_insert_failure BEFORE INSERT ON stable_recovery_operations
    WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuations n WHERE n.operation_token=NEW.operation_token)
    BEGIN SELECT RAISE(ABORT,'synthetic operation insert failure'); END;`);
  assert.deepEqual(await continueReleaseBDetail(h.env,job,selection),{outcome:'RECONCILE'});
  assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_detail_continuations'),null);
  assert.deepEqual(await h.state(),held);
  h.sql.exec('DROP TRIGGER synthetic_continuation_insert_failure');
  const prepare=h.db.prepare;
  h.db.prepare=function(sql){
    const statement=prepare.call(this,sql);
    if(sql.startsWith('INSERT INTO serial_pilot_release_b_detail_continuations')){
      const run=statement.run.bind(statement);
      statement.run=async()=>{await run();throw Error('synthetic lost continuation D1 reply')};
    }
    return statement;
  };
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const budget=new InvocationBindingBudget({d1:50,queue:1});
  h.env.DB=budget.wrapD1(h.db);
  const apply=await continueReleaseBDetail(h.env,job,selection);
  h.env.DB=h.db;
  t.diagnostic('DETAIL continuation D1 calls: '+budget.snapshot().used.d1);
  assert.equal(apply.outcome,'ADMITTED');
  assert.equal(apply.stageIndex,2);
  assert.equal(apply.itemId,'item_a');
  assert.notEqual(apply.operationToken,first.operation_token);
  assert.notEqual(apply.leaseToken,first.lease_token);
  assert.equal((await h.read("SELECT operation_token FROM stable_workbook_claims WHERE spreadsheet_id='book'")).operation_token,apply.operationToken);
  assert.equal((await h.read('SELECT lease_token FROM sync_jobs WHERE job_id=?',jobId)).lease_token,apply.leaseToken);
  assert.equal((await h.read('SELECT state FROM stable_recovery_operations WHERE operation_token=?',first.operation_token)).state,'VERIFIED');
  assert.equal((await h.read('SELECT state FROM stable_recovery_operations WHERE operation_token=?',apply.operationToken)).state,'ADMITTED');
  assert.deepEqual(await h.read('SELECT * FROM serial_pilot_release_b_detail_admissions'),first);
  assert.deepEqual(await h.read('SELECT * FROM serial_pilot_release_b_detail_proofs'),priorProof);
  assert.equal(h.posts(),sends);
  const reads=h.reads();
  assert.equal((await continueReleaseBDetail(h.env,job,selection)).outcome,'RECONCILE');
  assert.equal(h.reads(),reads);
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const replacement='78888888-8888-4888-8888-888888888888';
  h.env.CF_VERSION_METADATA={id:replacement};
  assert.deepEqual(await readReleaseBDetailContinuation(h.env,selection,replacement),{outcome:'CONTINUATION_RECORDED',
    stage:'DETAIL',stageIndex:2,itemId:'item_a',planDigest:cursor.plan_digest});
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_b_detail_continuations')).n,1);
  assert.deepEqual(await proveContinuedDetail(h,apply,cursor),{outcome:'READY_RECORDED',stageIndex:2,itemId:'item_a',
    nextStage:'DETAIL',nextStageIndex:3,nextItemId:'item_b'});
  assert.deepEqual(await h.read('SELECT * FROM serial_pilot_release_b_detail_proofs WHERE operation_token=?',first.operation_token),priorProof);
  const second=await h.read('SELECT * FROM serial_pilot_release_b_detail_ready_cursors WHERE operation_token=?',apply.operationToken);
  assert.equal(second.predecessor_ready_digest,cursor.observation_digest);
  assert.equal(second.plan_ready_digest,cursor.plan_ready_digest);
  assert.deepEqual(await readReleaseBDetailContinuation(h.env,selection,h.env.CF_VERSION_METADATA.id),{outcome:'CONTINUATION_RECORDED',
    stage:'DETAIL',stageIndex:2,itemId:'item_a',planDigest:cursor.plan_digest});
  await h.advanceClock(90_000);
  const thirdGrant='aa'.repeat(32);
  h.env.CF_VERSION_METADATA={id:worker};
  await h.db.prepare(`INSERT INTO serial_pilot_release_b_detail_continuation_grants
    (grant_digest,round_id,prior_operation_token,prior_ready_digest,plan_digest,stage_index,item_id,owner_grant_digest,
     worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
    SELECT ?,p.round_id,p.operation_token,p.observation_digest,p.plan_digest,p.next_stage_index,p.next_item_id,p.owner_grant_digest,?,?,?,
      strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 minutes')
    FROM serial_pilot_release_b_detail_ready_cursors p WHERE p.operation_token=?`)
    .bind(thirdGrant,worker,reader,externalFenceDigest,apply.operationToken).run();
  const third=await continueReleaseBDetail(h.env,job,{...selection,priorOperationToken:apply.operationToken,
    readyDigest:second.observation_digest,grantDigest:thirdGrant});
  assert.equal(third.outcome,'ADMITTED');
  assert.equal(third.stageIndex,3);
  assert.equal(third.itemId,'item_b');
  assert.equal((await h.read('SELECT state FROM stable_recovery_operations WHERE operation_token=?',apply.operationToken)).state,'VERIFIED');
  assert.equal((await h.read('SELECT * FROM serial_pilot_release_b_detail_ready_results WHERE operation_token=?',third.operationToken)),null);
  assert.deepEqual(await readReleaseBDetailContinuation(h.env,selection,worker),{outcome:'CONTINUATION_RECORDED',
    stage:'DETAIL',stageIndex:2,itemId:'item_a',planDigest:cursor.plan_digest});
  assert.equal(h.queue.length,0);
  await t.test('FINAL admission consumes all three immutable DETAIL receipts only after the last READY',async sub=>{
    assert.equal(await h.read("SELECT operation_token FROM serial_pilot_release_b_final_admission_predecessor_keys WHERE source_stage='DETAIL'"),null);
    assert.deepEqual(await proveContinuedDetail(h,third,second),{outcome:'READY_RECORDED',stageIndex:3,itemId:'item_b',
      nextStage:'FINAL',nextStageIndex:null,nextItemId:null});
    const before=await h.db.prepare('SELECT * FROM serial_pilot_release_b_detail_ready_results ORDER BY stage_index').all();
    const final=await mockFinalAdmission(sub,h,'DETAIL');
    const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
    const budget=new InvocationBindingBudget({d1:50,queue:1});
    h.env.DB=budget.wrapD1(h.db);
    const finalLease=await final.admit();
    h.env.DB=h.db;
    assert.equal(finalLease.outcome,'ADMITTED');
    assert.equal(finalLease.stage,'FINAL');
    assert.equal(finalLease.itemCount,3);
    assert.equal(final.p.operation_token,third.operationToken);
    const current=await h.read('SELECT * FROM sync_jobs WHERE job_id=?',jobId);
    assert.equal(current.status,'PROCESSING');
    assert.equal(current.attempt_count,6);
    assert.equal(current.lease_token,finalLease.leaseToken);
    assert.equal((await h.read('SELECT state FROM stable_recovery_operations WHERE operation_token=?',third.operationToken)).state,'VERIFIED');
    assert.equal((await h.read('SELECT state FROM stable_recovery_operations WHERE operation_token=?',finalLease.operationToken)).state,'ADMITTED');
    assert.deepEqual((await h.db.prepare('SELECT * FROM serial_pilot_release_b_detail_ready_results ORDER BY stage_index').all()).results,before.results);
    assert.equal(final.providerPosts(),0);
    assert.equal(h.queue.length,0);
    sub.diagnostic('FINAL admission D1 calls from last DETAIL: '+budget.snapshot().used.d1);
    const pause=await setupFinalPause(sub,{detail:h,admittedFinal:{final,admission:finalLease}});
    const beforePause=await pause.state();
    assert.deepEqual(await pause.run('DISPATCH'),{outcome:'RECONCILE'});
    assert.equal(pause.posts(),1);
    await pause.authorizeObserve();
    assert.deepEqual(await pause.run('OBSERVE'),{outcome:'PAUSE_RECORDED',stage:'FINAL',stageIndex:4,itemCount:3});
    assert.deepEqual(await pause.state(),beforePause);
    assert.equal((await h.db.prepare('SELECT * FROM serial_pilot_release_b_detail_ready_results ORDER BY stage_index').all()).results.length,3);
    const verify=await setupFinalProof(sub,{pausedFinal:pause});
    const restore=verify.dropFirstDetail();
    assert.deepEqual(await verify.run(),{outcome:'RECONCILE'});
    assert.equal(await h.read('SELECT proof_digest FROM serial_pilot_release_b_final_proofs'),null);
    restore();
    const finalBudget=new InvocationBindingBudget({d1:50,queue:1});
    h.env.DB=finalBudget.wrapD1(h.db);
    const receipt=await verify.run();
    h.env.DB=h.db;
    assert.equal(receipt.outcome,'FINAL_PROOF_RECORDED');
    assert.equal(receipt.itemCount,3);
    assert.equal(verify.posts(),0);
    assert.deepEqual(await verify.state(),beforePause);
    sub.diagnostic('FINAL proof D1 calls for 3 DETAIL items: '+finalBudget.snapshot().used.d1);
    const close=await setupFinalClose(sub,{provedFinal:verify});
    assert.deepEqual(await close.run('DISPATCH'),{outcome:'RECONCILE'});
    assert.equal(close.posts(),1);
    await close.switchReader();
    const restoreOldest=verify.dropFirstDetail();
    assert.deepEqual(await close.run('OBSERVE'),{outcome:'RECONCILE'});
    assert.equal(await h.read('SELECT close_digest FROM serial_pilot_release_b_final_closes'),null);
    assert.deepEqual(await close.state(),beforePause);
    restoreOldest();
    const closed=await close.run('OBSERVE');
    assert.equal(closed.itemCount,3);
    await assertFinalClosed(close,closed);
    assert.equal(close.posts(),1);
  });
});

async function proveContinuedDetail(h,admitted,oldCursor) {
  const pause=require('../dist/sheets/release-b-detail-pause.js');
  const ledger=require('../dist/sheets/release-b-detail-ledger.js');
  const proof=require('../dist/sheets/release-b-detail-proof.js');
  const ready=require('../dist/sheets/release-b-detail-ready.js');
  const {decodeLedgerCarrier,ledgerCarrierDisplay}=require('../dist/sheets/atomic-expense-ledger-template.js');
  const db=h.db,query=(sql,...values)=>db.prepare(sql).bind(...values);
  const operation=admitted.operationToken,lease=admitted.leaseToken;
  const writer='71111111-1111-4111-8111-111111111111',observer='72222222-2222-4222-8222-222222222222';
  const grantFor=role=>(String(admitted.stageIndex).padStart(3,'0')+role).repeat(16);
  const fence='f8'.repeat(32),pauseWriter=grantFor(1),pauseObserver=grantFor(2);
  const ledgerWriter=grantFor(3),proofReader=grantFor(4),readyWriter=grantFor(5),readyObserver=grantFor(6);
  const baseSelection={roundId:round,fingerprint:h.selection.fingerprint,jobId,operationToken:operation,leaseToken:lease,
    planDigest:oldCursor.plan_digest,externalFenceDigest:fence};
  const postKinds=[];
  let currentPair=[oldCursor.recorded_ready_status,oldCursor.recorded_ready_stamp];
  globalThis.fetch.mock.mockImplementation(async(input,init)=>{
    const url=new URL(input),ranges=url.searchParams.getAll('ranges');
    assert.equal(url.origin,'https://sheets.googleapis.com');
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer synthetic-token');
    if(init.method==='POST'){
      const {requests}=JSON.parse(init.body);
      assert.equal(url.pathname,'/v4/spreadsheets/book:batchUpdate');
      if(requests.length===2) {
        assert.deepEqual(requests.map(({findReplace})=>findReplace.find),currentPair);
        assert.deepEqual(requests.map(({findReplace})=>findReplace.range.sheetId),[1,1]);
        currentPair=requests.map(({findReplace})=>findReplace.replacement);
        postKinds.push(currentPair[0]===paused?'PAUSE':'READY');
      } else {
        assert.equal(requests.length,1);
        const replace=requests[0].findReplace;
        assert.equal(replace.range.sheetId,4);
        assert.equal(replace.range.startColumnIndex,25);
        const row=replace.range.startRowIndex,carrier=decodeLedgerCarrier(replace.replacement);
        const sent=await h.read('SELECT request_body FROM serial_pilot_release_b_detail_ledger_preparations WHERE operation_token=?',operation);
        assert.equal(sent.request_body,init.body);
        assert.equal(carrier.itemId,admitted.itemId);
        assert.equal(h.formula[row][25],replace.find);
        h.formula[row][25]=h.effective[row][25]=replace.replacement;
        ledgerCarrierDisplay(carrier).forEach((value,i)=>{h.effective[row][i]=value});
        postKinds.push('DETAIL');
      }
      return Response.json({replies:requests.map(()=>({findReplace:{valuesChanged:1,occurrencesChanged:1}}))});
    }
    if(url.pathname==='/v4/spreadsheets/book/values:batchGet'){
      const report=ranges[0]==="'report'!A1:A1";
      if(!report) assert.equal(ranges[0],`'${h.env.CONTINUOUS_DETAIL_SHEET}'!A1:Z${h.formula.length}`);
      const values=report?[['=SUM(1,2)']]:url.searchParams.get('valueRenderOption')==='FORMULA'?h.formula:h.effective;
      return Response.json({spreadsheetId:'book',valueRanges:ranges.map(range=>({range,majorDimension:'ROWS',values}))});
    }
    const tabs=[h.env.SHEET_EXPENSE_DAILY,h.env.CONTINUOUS_DAILY_SHEET,h.env.CONTINUOUS_RAW_SHEET,
      h.env.CONTINUOUS_DETAIL_SHEET,'report'].map((title,i)=>({properties:{title,sheetId:i+1,
      gridProperties:{rowCount:i===2?h.spent.raw_rows:i===3?h.formula.length:20,columnCount:i>=2?26:29,frozenRowCount:2}}}));
    const notice={...tabs[0],data:currentPair.map((value,i)=>({startColumn:i+1,
      rowData:[{values:[{userEnteredValue:{stringValue:value}}]}]}))};
    return Response.json({spreadsheetId:'book',sheets:ranges.length?[notice]:tabs,namedRanges:['MLP_DAILY_STATUS','MLP_DAILY_STATUS_TIME']
      .map((name,i)=>({name,namedRangeId:['pause-status','pause-time'][i],
        range:{sheetId:1,startRowIndex:0,endRowIndex:1,startColumnIndex:i+1,endColumnIndex:i+2}}))});
  });
  const issuedAt="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  const expiresAt="strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 minutes')";
  const revoke=(stage,grant)=>query(`UPDATE serial_pilot_release_b_detail_${stage}_grants SET revoked_at=${issuedAt} WHERE grant_digest=?`,grant).run();
  const as=version=>{h.env.CF_VERSION_METADATA={id:version}};
  const pauseReaderDigest=await pause.releaseBDetailPauseReaderDigest(email);
  const issuePause=(mode,grant,version,attempt=null)=>query(`INSERT INTO serial_pilot_release_b_detail_pause_grants
    (grant_digest,round_id,owner_grant_digest,stage_index,operation_token,lease_token,plan_digest,worker_version,reader_digest,
     external_fence_digest,mode,observer_attempt_token,approved_at,expires_at)
    SELECT ?,p.round_id,p.owner_grant_digest,p.stage_index,p.operation_token,p.lease_token,p.plan_digest,?,?,?,?,?,${issuedAt},${expiresAt}
    FROM serial_pilot_release_b_detail_pause_lineage p WHERE p.operation_token=?`,
    grant,version,pauseReaderDigest,fence,mode,attempt,operation).run();
  const pauseSelection={...baseSelection,readyDigest:oldCursor.observation_digest};
  as(writer);
  await issuePause('DISPATCH',pauseWriter,writer);
  assert.deepEqual(await pause.transitionReleaseBDetailPause(h.env,job,{...pauseSelection,grantDigest:pauseWriter},'DISPATCH'),{outcome:'RECONCILE'});
  const pauseIntent=await h.read('SELECT * FROM serial_pilot_release_b_detail_pause_attempts WHERE operation_token=?',operation);
  await revoke('pause',pauseWriter);
  as(observer);
  await issuePause('OBSERVE',pauseObserver,observer,pauseIntent.attempt_token);
  assert.deepEqual(await pause.transitionReleaseBDetailPause(h.env,job,{...pauseSelection,grantDigest:pauseObserver},'OBSERVE'),
    {outcome:'PAUSE_RECORDED',stage:'DETAIL',stageIndex:admitted.stageIndex,itemId:admitted.itemId});
  const pauseReceipt=await h.read('SELECT * FROM serial_pilot_release_b_detail_pause_results WHERE operation_token=?',operation);
  const ledgerSelection={...baseSelection,pauseDigest:pauseReceipt.observation_digest};
  as(writer);
  await query(`INSERT INTO serial_pilot_release_b_detail_ledger_grants
    (grant_digest,round_id,owner_grant_digest,stage_index,operation_token,lease_token,plan_digest,pause_digest,
     worker_version,writer_digest,external_fence_digest,approved_at,expires_at)
    SELECT ?,p.round_id,p.owner_grant_digest,p.stage_index,p.operation_token,p.lease_token,p.plan_digest,p.pause_digest,?,?,?,
      ${issuedAt},${expiresAt} FROM serial_pilot_release_b_detail_ledger_lineage p WHERE p.operation_token=?`,
    ledgerWriter,writer,await ledger.releaseBDetailLedgerWriterDigest(email),fence,operation).run();
  assert.deepEqual(await ledger.dispatchReleaseBDetailLedger(h.env,job,{...ledgerSelection,grantDigest:ledgerWriter}),{outcome:'RECONCILE'});
  await revoke('ledger',ledgerWriter);
  const ledgerSpend=await h.read(`SELECT p.ledger_prepare_token,p.ledger_dispatch_token,p.ledger_request_digest
    FROM serial_pilot_release_b_detail_proof_spent p WHERE p.operation_token=?`,operation);
  as(observer);
  await query(`INSERT INTO serial_pilot_release_b_detail_proof_grants
    (grant_digest,operation_token,round_id,owner_grant_digest,stage_index,lease_token,plan_digest,pause_digest,
     prepare_token,dispatch_token,request_digest,worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
    SELECT ?,p.operation_token,p.round_id,p.owner_grant_digest,p.stage_index,p.lease_token,p.plan_digest,p.pause_digest,
      p.ledger_prepare_token,p.ledger_dispatch_token,p.ledger_request_digest,?,?,?,${issuedAt},${expiresAt}
    FROM serial_pilot_release_b_detail_proof_spent p WHERE p.operation_token=?`,
    proofReader,observer,await proof.releaseBDetailProofReaderDigest(email),fence,operation).run();
  assert.deepEqual(await proof.observeReleaseBDetailProof(h.env,job,{...ledgerSelection,grantDigest:proofReader,
    prepareToken:ledgerSpend.ledger_prepare_token,dispatchToken:ledgerSpend.ledger_dispatch_token,requestDigest:ledgerSpend.ledger_request_digest}),
    {outcome:'PROOF_RECORDED',stage:'DETAIL',stageIndex:admitted.stageIndex,itemId:admitted.itemId});
  const proofReceipt=await h.read('SELECT * FROM serial_pilot_release_b_detail_proofs WHERE operation_token=?',operation);
  await h.advanceClock(1000);
  const readyReaderDigest=await ready.releaseBDetailReadyReaderDigest(email);
  const readySelection={...ledgerSelection,proofDigest:proofReceipt.proof_digest};
  const issueReady=(mode,grant,version,attempt=null)=>query(`INSERT INTO serial_pilot_release_b_detail_ready_grants
    (grant_digest,operation_token,round_id,owner_grant_digest,stage_index,lease_token,plan_digest,pause_digest,proof_digest,
     worker_version,reader_digest,external_fence_digest,mode,observer_attempt_token,approved_at,expires_at)
    SELECT ?,p.operation_token,p.round_id,p.owner_grant_digest,p.stage_index,p.lease_token,p.plan_digest,p.pause_digest,p.detail_proof_digest,
      ?,?,?,?,?,${issuedAt},${expiresAt} FROM serial_pilot_release_b_detail_ready_verified_lineage p WHERE p.operation_token=?`,
    grant,version,readyReaderDigest,fence,mode,attempt,operation).run();
  as(writer);
  await issueReady('DISPATCH',readyWriter,writer);
  assert.deepEqual(await ready.transitionReleaseBDetailReady(h.env,job,{...readySelection,grantDigest:readyWriter},'DISPATCH'),{outcome:'RECONCILE'});
  const readyIntent=await h.read('SELECT * FROM serial_pilot_release_b_detail_ready_attempts WHERE operation_token=?',operation);
  await revoke('ready',readyWriter);
  as(observer);
  await issueReady('OBSERVE',readyObserver,observer,readyIntent.attempt_token);
  const result=await ready.transitionReleaseBDetailReady(h.env,job,{...readySelection,grantDigest:readyObserver},'OBSERVE');
  assert.deepEqual(postKinds,['PAUSE','DETAIL','READY']);
  return result;
}

test('release B FINAL admission consumes the explicit empty cursor without writing Sheets or completing the job',async t=>{
  const h=await setupDetailAdmission(t);
  assert.equal((await h.admit()).outcome,'FINAL_RECORDED');
  const rawProof=await h.read('SELECT * FROM serial_pilot_release_b_raw_proofs');
  const empty=await h.read('SELECT * FROM serial_pilot_release_b_empty_detail_final_cursors');
  const final=await mockFinalAdmission(t,h,'EXPENSE_RAW');
  const prev=h.db.prepare;
  h.db.prepare=function(sql){
    const statement=prev.call(this,sql);
    if(sql.startsWith('INSERT INTO serial_pilot_release_b_final_admissions')){
      const run=statement.run.bind(statement);
      statement.run=async()=>{await run();throw Error('synthetic lost FINAL admission reply')};
    }
    return statement;
  };
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const budget=new InvocationBindingBudget({d1:50,queue:1});
  h.env.DB=budget.wrapD1(h.db);
  const admitted=await final.admit();
  h.env.DB=h.db;
  assert.equal(admitted.outcome,'ADMITTED');
  assert.equal(admitted.stage,'FINAL');
  assert.equal(admitted.itemCount,0);
  const current=await h.read('SELECT * FROM sync_jobs WHERE job_id=?',jobId);
  assert.equal(current.status,'PROCESSING');
  assert.equal(current.attempt_count,3);
  assert.equal(current.lease_token,admitted.leaseToken);
  assert.equal((await h.read("SELECT operation_token FROM stable_workbook_claims WHERE spreadsheet_id='book'")).operation_token,admitted.operationToken);
  assert.equal((await h.read('SELECT state FROM stable_recovery_operations WHERE operation_token=?',final.p.operation_token)).state,'VERIFIED');
  assert.equal((await h.read('SELECT state FROM stable_recovery_operations WHERE operation_token=?',admitted.operationToken)).state,'ADMITTED');
  assert.deepEqual(await h.read('SELECT * FROM serial_pilot_release_b_empty_detail_final_cursors'),empty);
  assert.deepEqual(await h.read('SELECT * FROM serial_pilot_release_b_raw_proofs'),rawProof);
  const reads=final.providerReads();
  assert.deepEqual(await final.admit(),{outcome:'RECONCILE'});
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  h.env.CF_VERSION_METADATA={id:'76767676-7676-4676-8676-767676767676'};
  assert.deepEqual(await final.history(),{outcome:'FINAL_ADMISSION_RECORDED',stage:'FINAL',itemCount:0,planDigest:empty.plan_digest});
  assert.equal(final.providerReads(),reads);
  assert.equal(final.providerPosts(),0);
  assert.equal(h.queue.length,0);
  t.diagnostic('FINAL admission D1 calls from RAW: '+budget.snapshot().used.d1);
});

test('release B FINAL admission keeps the original hold on late source or paired READY drift',async t=>{
  for(const drift of ['source','pair']) await t.test(drift,async sub=>{
    const h=await setupDetailAdmission(sub);
    assert.equal((await h.admit()).outcome,'FINAL_RECORDED');
    const original=await h.state();
    const final=await mockFinalAdmission(sub,h,'EXPENSE_RAW',{drift});
    assert.deepEqual(await final.admit(),{outcome:'RECONCILE'});
    assert.equal(final.reportsRead(),true);
    assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_final_admissions'),null);
    assert.deepEqual(await h.state(),original);
    assert.equal(final.providerPosts(),0);
  });
});

test('release B FINAL admission fails closed if the scoped D1 apply is inert',async t=>{
  const h=await setupDetailAdmission(t);
  assert.equal((await h.admit()).outcome,'FINAL_RECORDED');
  const original=await h.state();
  const final=await mockFinalAdmission(t,h,'EXPENSE_RAW');
  h.sql.exec(`DROP TRIGGER serial_pilot_release_b_final_admission_apply;
    CREATE TRIGGER serial_pilot_release_b_final_admission_apply AFTER INSERT ON serial_pilot_release_b_final_admissions
    BEGIN SELECT 1; END;`);
  assert.deepEqual(await final.admit(),{outcome:'RECONCILE'});
  assert.equal(final.providerReads(),0);
  assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_final_admissions'),null);
  assert.deepEqual(await h.state(),original);
});

for(const workerd of [false,true])test('protected B FINAL and C startup recover original receipts after lost ACKs '+(workerd?'Workerd':'SQLite'),async t=>{
  const h=await setupDetailAdmission(t,{workerd,protectedSpend:true,seedDetailAdmissionGrant:true});
  assert.equal((await h.admit()).outcome,'FINAL_RECORDED');
  const final=await mockFinalAdmission(t,h,'EXPENSE_RAW',{workerd,seedGrant:false});
  const {runBFinalAdmission}=await import('../scripts/prod-issue348-b-final-admission.mjs');
  const {runBFinalPause}=await import('../scripts/prod-issue348-b-final-pause.mjs');
  const {runBFinalProof}=await import('../scripts/prod-issue348-b-final-proof.mjs');
  const {runBFinalClose}=await import('../scripts/prod-issue348-b-final-close.mjs');
  const {runCAfterB}=await import('../scripts/prod-issue348-c-after-b.mjs');
  const {runCInitialPause}=await import('../scripts/prod-issue348-c-initial-pause.mjs');
  const {handleAdmin}=require('../dist/admin/handler.js');
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const auth='synthetic-private-token-'.repeat(3),scope={round_id:round,spreadsheet_id:'book'};
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',ADMIN_TOKEN:auth,ISSUE348_ROUND_ORIGIN_ENABLED:'true',
    ISSUE348_ROUND_READ_ENABLED:'true',ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true'});
  const plan=await h.read('SELECT * FROM serial_pilot_release_b_detail_admissions');
  const predecessor=hash(JSON.stringify(['malipang-348-b-detail-admission-receipt-v1',round,jobId,plan.ready_digest,
    plan.grant_digest,plan.admission_token,plan.plan_digest,null,null]));
  const env={ORIGIN_FINGERPRINT:h.selection.fingerprint,ROUND_ID_SHA256:hash(round),ORIGIN_FENCE_SHA256:h.selection.externalFenceDigest,
    ORIGIN_WRITER_SHA256:hash(email),ROUND_B_FINAL_PREDECESSOR_SHA256:predecessor,PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'};
  let approval,loseWorkerAck=false,actions=0;
  const request=async(body,version)=>{
    const reply=await handleAdmin(new Request('https://example.invalid/admin/stable-sync/serial-round-recovery',{
      method:'POST',headers:{authorization:'Bearer '+auth,'x-malipang-expected-worker-version':version},body:JSON.stringify(body),
    }),h.env,{});
    return {ok:reply.ok,body:await reply.json()};
  };
  const run=(runner,phase)=>{
    const version=h.env.CF_VERSION_METADATA.id;
    return runner({phase,sha:'a'.repeat(40),version,databaseId:'synthetic-d1',backupCreatedAt:Date.now(),
      env:{...env,EXPECTED_WORKER_VERSION_SHA256:hash(version)},
      d1:async(sql,params=[])=>{
        const result=await h.db.prepare(sql).bind(...params.map(String)).all();
        assert.equal(result.success,true);
        return result.results;
      },
      verifyProfile:async()=>{},
      getScope:async()=>{
        const reply=await request({action:'READ_SCOPED_ORIGIN_SCOPE'},version);
        assert.equal(reply.body.outcome,'SCOPE_VERIFIED');
        return reply.body;
      },
      requireOwnerApproval:async(value)=>assert.equal(value,approval),
      preflightWrite:async()=>{},
      admin:async body=>{
        actions++;
        const reply=await request(body,version);
        assert.ok(reply.ok,JSON.stringify(reply.body));
        if(loseWorkerAck&&body.stage!=='C_FROM_COMPLETED_B_PREPARE')throw Error('synthetic committed Worker reply lost');
        return reply;
      },
    },scope);
  };
  const prepared=await run(runBFinalAdmission,'B_PREPARE_FINAL_ADMISSION');
  assert.equal(prepared.status,'B_FINAL_ADMISSION_PREPARED');
  approval='Approved #348 B FINAL admission SHA-256: '+prepared.approvalSha256;
  loseWorkerAck=true;
  await assert.rejects(run(runBFinalAdmission,'B_FINAL_ADMISSION'),/ISSUE348_B_FINAL_ADMISSION_READBACK_REQUIRED/);
  const admitted=await run(runBFinalAdmission,'B_FINAL_ADMISSION_READ');
  assert.equal(admitted.status,'B_FINAL_ADMISSION_RECORDED');
  assert.equal(admitted.itemCount,0);
  assert.equal(final.providerPosts(),0);
  env.ROUND_B_FINAL_ADMISSION_SHA256=admitted.bFinalAdmissionSha256;
  const lease=await h.read('SELECT * FROM serial_pilot_release_b_final_admissions');
  const pausing=await setupFinalPause(t,{workerd,detail:h,admittedFinal:{final,admission:{outcome:'ADMITTED',
    operationToken:lease.operation_token,leaseToken:lease.lease_token}},seedGrant:false});
  const before=await pausing.state();
  loseWorkerAck=false;
  const toDispatch=await run(runBFinalPause,'B_PREPARE_FINAL_PAUSE_DISPATCH');
  assert.equal(toDispatch.status,'B_FINAL_PAUSE_PREPARED');
  approval='Approved #348 B FINAL PAUSE DISPATCH SHA-256: '+toDispatch.approvalSha256;
  assert.equal((await run(runBFinalPause,'B_FINAL_PAUSE_DISPATCH')).status,'B_FINAL_PAUSE_SPEND_HELD');
  assert.equal((await run(runBFinalPause,'B_FINAL_PAUSE_DISPATCH')).status,'B_FINAL_PAUSE_SPEND_HELD');
  assert.equal(pausing.posts(),1);
  h.env.CF_VERSION_METADATA={id:'75757575-7575-4575-8575-757575757575'};
  const toObserve=await run(runBFinalPause,'B_PREPARE_FINAL_PAUSE_OBSERVE');
  assert.equal(toObserve.status,'B_FINAL_PAUSE_PREPARED');
  approval='Approved #348 B FINAL PAUSE OBSERVE SHA-256: '+toObserve.approvalSha256;
  loseWorkerAck=true;
  await assert.rejects(run(runBFinalPause,'B_FINAL_PAUSE_OBSERVE'),/ISSUE348_B_FINAL_PAUSE_READBACK_REQUIRED/);
  const accepted=await run(runBFinalPause,'B_FINAL_PAUSE_READ');
  assert.equal(accepted.status,'B_FINAL_PAUSE_RECORDED');
  assert.match(accepted.bFinalPauseSha256,/^[a-f0-9]{64}$/);
  assert.equal(accepted.itemCount,0);
  assert.deepEqual(await run(runBFinalPause,'B_FINAL_PAUSE_OBSERVE'),accepted);
  assert.deepEqual(await pausing.state(),before);
  const proving=await setupFinalProof(t,{workerd,pausedFinal:pausing,seedGrant:false});
  env.ROUND_B_FINAL_PAUSE_SHA256=accepted.bFinalPauseSha256;
  const toProve=await run(runBFinalProof,'B_PREPARE_FINAL_PROOF');
  assert.equal(toProve.status,'B_FINAL_PROOF_PREPARED');
  approval='Approved #348 B FINAL proof SHA-256: '+toProve.approvalSha256;
  await assert.rejects(run(runBFinalProof,'B_OBSERVE_FINAL_PROOF'),/ISSUE348_B_FINAL_PROOF_READBACK_REQUIRED/);
  const proved=await run(runBFinalProof,'B_FINAL_PROOF_READ');
  assert.equal(proved.status,'B_FINAL_PROOF_RECORDED');
  assert.match(proved.bFinalProofSha256,/^[a-f0-9]{64}$/);
  assert.equal(proved.itemCount,0);
  assert.deepEqual(await run(runBFinalProof,'B_OBSERVE_FINAL_PROOF'),proved);
  assert.deepEqual(await pausing.state(),before);
  assert.equal(pausing.posts(),1);
  assert.equal(proving.posts(),0);
  const closing=await setupFinalClose(t,{workerd,provedFinal:proving,seedGrant:false});
  env.ROUND_B_FINAL_PROOF_SHA256=proved.bFinalProofSha256;
  loseWorkerAck=false;
  const toClose=await run(runBFinalClose,'B_PREPARE_FINAL_CLOSE_DISPATCH');
  assert.equal(toClose.status,'B_FINAL_CLOSE_PREPARED');
  approval='Approved #348 B FINAL CLOSE DISPATCH SHA-256: '+toClose.approvalSha256;
  assert.equal((await run(runBFinalClose,'B_FINAL_CLOSE_DISPATCH')).status,'B_FINAL_CLOSE_NEEDS_OBSERVATION');
  assert.equal((await run(runBFinalClose,'B_FINAL_CLOSE_DISPATCH')).status,'B_FINAL_CLOSE_NEEDS_OBSERVATION');
  assert.equal(closing.posts(),1);
  assert.deepEqual(await closing.state(),before);
  h.env.CF_VERSION_METADATA={id:'75559999-9999-4999-8999-999999999999'};
  const toCloseObserve=await run(runBFinalClose,'B_PREPARE_FINAL_CLOSE_OBSERVE');
  assert.equal(toCloseObserve.status,'B_FINAL_CLOSE_PREPARED');
  approval='Approved #348 B FINAL CLOSE OBSERVE SHA-256: '+toCloseObserve.approvalSha256;
  loseWorkerAck=true;
  const closed=await run(runBFinalClose,'B_FINAL_CLOSE_OBSERVE');
  assert.equal(closed.status,'B_FINAL_CLOSE_RECORDED');
  assert.match(closed.bFinalCloseSha256,/^[a-f0-9]{64}$/);
  await assertFinalClosed(closing,{outcome:'FINAL_CLOSED'});
  h.env.CF_VERSION_METADATA={id:'76669999-9999-4999-8999-999999999999'};
  assert.deepEqual(await run(runBFinalClose,'B_FINAL_CLOSE_READ'),closed);
  assert.deepEqual(await run(runBFinalClose,'B_FINAL_CLOSE_OBSERVE'),closed);
  assert.equal(closing.posts(),1);
  assert.equal(actions,6);

  const reserving=await setupCAfterB(t,{workerd,closedB:closing,seedGrant:false});
  env.ROUND_C_COMPLETED_B_SHA256=closed.bFinalCloseSha256;
  loseWorkerAck=false;
  const toReserve=await run(runCAfterB,'C_PREPARE_FROM_COMPLETED_B');
  assert.equal(toReserve.status,'C_AFTER_B_PREPARED');
  approval='Approved #348 C reservation after completed B SHA-256: '+toReserve.approvalSha256;
  loseWorkerAck=true;
  await assert.rejects(run(runCAfterB,'C_FROM_COMPLETED_B'),/ISSUE348_C_AFTER_B_READBACK_REQUIRED/);
  const reserved=await run(runCAfterB,'C_FROM_COMPLETED_B_READ');
  assert.equal(reserved.status,'C_RESERVED');
  assert.match(reserved.cReservationSha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(await run(runCAfterB,'C_FROM_COMPLETED_B'),reserved);
  assert.equal(reserving.posts(),1);
  assert.equal((await reserving.state())[0].status,'PENDING');

  const pausingC=await setupCPause(t,{workerd,reservedC:reserving,seedGrant:false});
  env.ROUND_C_RESERVATION_SHA256=reserved.cReservationSha256;
  loseWorkerAck=false;
  const toPauseC=await run(runCInitialPause,'C_PREPARE_INITIAL_PAUSE_DISPATCH');
  assert.equal(toPauseC.status,'C_INITIAL_PAUSE_PREPARED');
  approval='Approved #348 C INITIAL PAUSE DISPATCH SHA-256: '+toPauseC.approvalSha256;
  assert.equal((await run(runCInitialPause,'C_INITIAL_PAUSE_DISPATCH')).status,'C_INITIAL_PAUSE_SPEND_HELD');
  assert.equal((await run(runCInitialPause,'C_INITIAL_PAUSE_DISPATCH')).status,'C_INITIAL_PAUSE_SPEND_HELD');
  assert.equal(pausingC.posts(),2);
  h.env.CF_VERSION_METADATA={id:pausingC.observer};
  const toPauseCObserve=await run(runCInitialPause,'C_PREPARE_INITIAL_PAUSE_OBSERVE');
  assert.equal(toPauseCObserve.status,'C_INITIAL_PAUSE_PREPARED');
  approval='Approved #348 C INITIAL PAUSE OBSERVE SHA-256: '+toPauseCObserve.approvalSha256;
  loseWorkerAck=true;
  const observedC=await run(runCInitialPause,'C_INITIAL_PAUSE_OBSERVE');
  assert.equal(observedC.status,'C_INITIAL_PAUSE_RECORDED');
  assert.match(observedC.cInitialPauseSha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(await run(runCInitialPause,'C_INITIAL_PAUSE_READ'),observedC);
  assert.deepEqual(await pausingC.state(),pausingC.before);
  assert.equal(pausingC.posts(),2);
});

test('release B FINAL PAUSE observes one exact paired send after a lost reply and preserves the admitted lease',async t=>{
  const h=await setupFinalPause(t);
  const original=await h.state();
  await assert.rejects(h.issue('DISPATCH','f9'.repeat(32),h.version,h.reader),/FINAL PAUSE grant unverified/);
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const dispatchBudget=new InvocationBindingBudget({d1:50,queue:1}),observeBudget=new InvocationBindingBudget({d1:50,queue:1});
  h.env.DB=dispatchBudget.wrapD1(h.db);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  h.env.DB=h.db;
  assert.equal(h.posts(),1);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),1);
  await h.authorizeObserve();
  const prepare=h.db.prepare;
  h.db.prepare=function(sql){
    const statement=prepare.call(this,sql);
    if(sql.startsWith('INSERT INTO serial_pilot_release_b_final_pause_results')){
      const run=statement.run.bind(statement);
      statement.run=async()=>{await run();throw Error('synthetic committed FINAL PAUSE result ACK lost');};
    }
    return statement;
  };
  h.env.DB=observeBudget.wrapD1(h.db);
  const accepted=await h.run('OBSERVE');
  h.env.DB=h.db;
  assert.deepEqual(accepted,{outcome:'PAUSE_RECORDED',stage:'FINAL',stageIndex:1,itemCount:0});
  assert.deepEqual(await h.state(),original);
  assert.equal(h.queue.length,0);
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const reads=h.reads();
  const evidence=await h.history();
  assert.equal(evidence.outcome,'PAUSE_HISTORY');
  assert.equal(evidence.stage,'FINAL');
  assert.equal(evidence.stageIndex,1);
  assert.equal(evidence.itemCount,0);
  assert.match(evidence.receiptDigest,/^[a-f0-9]{64}$/);
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),1);
  t.diagnostic('FINAL PAUSE D1 calls dispatch='+dispatchBudget.snapshot().used.d1+', observe='+observeBudget.snapshot().used.d1);
  h.restoreReadyStamp();
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  assert.deepEqual(await h.history(),evidence);
});

test('release B FINAL PAUSE retains partial pair or late physical target drift for reconciliation',async t=>{
  for(const mode of ['partial','physical']) await t.test(mode,async sub=>{
    const h=await setupFinalPause(sub,{partial:mode==='partial'});
    const original=await h.state();
    if(mode==='physical') h.drift();
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    if(mode==='partial'){
      assert.equal(h.posts(),1);
      await h.authorizeObserve();
      assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
    } else {
      assert.equal(h.report(),true);
      assert.equal(h.posts(),0);
      assert.equal(await h.read('SELECT dispatch_token FROM serial_pilot_release_b_final_pause_spends'),null);
    }
    assert.equal(await h.read('SELECT pause_digest FROM serial_pilot_release_b_final_pause_positive'),null);
    assert.deepEqual(await h.state(),original);
    assert.equal(h.queue.length,0);
  });
});

test('release B FINAL PAUSE does not send after the spend reply observes revocation',async t=>{
  const h=await setupFinalPause(t);
  const original=await h.state();
  intercept({DB:h.db},'serial_pilot_release_b_final_pause_spends',async run=>{
    const spent=await run();
    assert.ok(spent.dispatch_token);
    await h.db.prepare(`UPDATE serial_pilot_release_b_final_pause_grants
      SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?`).bind(h.writerGrant).run();
    return spent;
  });
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.ok(await h.read('SELECT dispatch_token FROM serial_pilot_release_b_final_pause_spends'));
  assert.equal(h.posts(),0);
  assert.equal(await h.read('SELECT pause_digest FROM serial_pilot_release_b_final_pause_positive'),null);
  assert.deepEqual(await h.state(),original);
});

test('release B FINAL proof records exact DAILY and RAW after a paired PAUSE with zero DETAIL',async t=>{
  const h=await setupFinalProof(t);
  const before=await h.state(),prepare=h.db.prepare;
  h.db.prepare=function(sql){
    const statement=prepare.call(this,sql);
    if(sql.startsWith('INSERT INTO serial_pilot_release_b_final_proofs')){
      const run=statement.run.bind(statement);
      statement.run=async()=>{await run();throw Error('synthetic committed FINAL proof ACK lost');};
    }
    return statement;
  };
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const budget=new InvocationBindingBudget({d1:50,queue:1});
  h.env.DB=budget.wrapD1(h.db);
  const proof=await h.run();
  h.env.DB=h.db;
  assert.equal(proof.outcome,'FINAL_PROOF_RECORDED');
  assert.equal(proof.itemCount,0);
  assert.equal(h.captures(),2);
  assert.equal(h.posts(),0);
  assert.deepEqual(await h.state(),before);
  const sealed=await h.read('SELECT * FROM serial_pilot_release_b_final_proofs');
  assert.equal(sealed.projection_manifest,h.manifest);
  assert.equal(sealed.proof_digest,proof.proofDigest);
  assert.equal(h.queue.length,0);
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  h.env.CF_VERSION_METADATA={id:'78999999-9999-4999-8999-999999999999'};
  const reads=h.reads();
  assert.deepEqual(await h.history(),{...proof,outcome:'FINAL_PROOF_HISTORY'});
  assert.equal(h.reads(),reads);
  t.diagnostic('FINAL proof D1 calls: '+budget.snapshot().used.d1);
});

test('release B FINAL proof keeps the original hold when DAILY or source changes during the final read',async t=>{
  for(const cause of ['daily','source']) await t.test(cause,async sub=>{
    const h=await setupFinalProof(sub);
    const before=await h.state();
    h.driftLate(cause);
    assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
    assert.equal(h.captures(),2);
    assert.equal(h.posts(),0);
    assert.equal(await h.read('SELECT proof_digest FROM serial_pilot_release_b_final_proofs'),null);
    assert.deepEqual(await h.state(),before);
  });
});

test('release B closes FINAL only after independent paired READY observation',async t=>{
  const h=await setupFinalClose(t);
  const initial=await h.state();
  await assert.rejects(h.db.prepare("UPDATE sync_jobs SET status='COMPLETED',lease_token=NULL,lease_until=NULL WHERE job_id=?").bind(jobId).run(),
    /release B job mutation fenced/);
  await assert.rejects(h.db.prepare("DELETE FROM stable_workbook_claims WHERE spreadsheet_id='book'").run(),/release B FINAL claim fenced/);
  await assert.rejects(h.issue('DISPATCH','8f'.repeat(32),h.writer),/FINAL close grant unverified/);
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const dispatch=new InvocationBindingBudget({d1:50,queue:1}),observe=new InvocationBindingBudget({d1:50,queue:1});
  h.env.DB=dispatch.wrapD1(h.db);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  h.env.DB=h.db;
  assert.equal(h.posts(),1);
  assert.deepEqual(await h.state(),initial);
  assert.equal(await h.read('SELECT close_digest FROM serial_pilot_release_b_final_closes'),null);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  await h.switchReader();
  const prepare=h.db.prepare;
  h.db.prepare=function(sql){
    const statement=prepare.call(this,sql);
    if(sql.startsWith('INSERT INTO serial_pilot_release_b_final_closes')){
      const run=statement.run.bind(statement);
      statement.run=async()=>{await run();throw Error('synthetic committed FINAL close ACK lost');};
    }
    return statement;
  };
  h.env.DB=observe.wrapD1(h.db);
  const result=await h.run('OBSERVE');
  h.env.DB=h.db;
  assert.equal(result.itemCount,0);
  await assertFinalClosed(h,result);
  const reads=h.reads();
  assert.deepEqual(await h.run('OBSERVE'),result);
  h.env.CF_VERSION_METADATA={id:'76669999-9999-4999-8999-999999999999'};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  assert.deepEqual(await h.history(),result);
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),1);
  t.diagnostic('FINAL close D1 calls dispatch='+dispatch.snapshot().used.d1+', observe='+observe.snapshot().used.d1);
});

test('release B queue acknowledges the original delivery only after a typed FINAL receipt',async t=>{
  const h=await setupFinalClose(t);
  const {default:workerEntry}=require('../dist/index.js');
  h.env.STABLE_RECOVERY_GATE_ENABLED='false';
  h.env.MONTHLY_REPORT_OPERATOR_ENABLED='true';
  const deliver=async (name,body=job)=>{
    let acknowledged=0,retried=0;
    const message={body,attempts:3,ack(){acknowledged++;},retry(){retried++;}};
    await workerEntry.queue({queue:name,messages:[message]},h.env,{});
    return {acknowledged,retried};
  };
  const DLQ='malipang-jobs-dlq';
  const queueName='malipang-jobs';
  assert.deepEqual(await deliver(queueName),{acknowledged:0,retried:1});
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.deepEqual(await deliver(DLQ),{acknowledged:0,retried:1});
  await h.switchReader();
  await assertFinalClosed(h,await h.run('OBSERVE'));
  const existing=await h.state(),posts=h.posts(),reads=h.reads();
  assert.deepEqual(await deliver(queueName),{acknowledged:1,retried:0});
  assert.deepEqual(await deliver(DLQ),{acknowledged:1,retried:0});
  assert.deepEqual(await deliver(queueName,{...job,traceId:'unrelated-delivery'}),{acknowledged:0,retried:1});
  assert.deepEqual(await deliver(queueName,{...job,traceId:undefined}),{acknowledged:0,retried:1});
  assert.deepEqual(await h.state(),existing);
  assert.equal(h.posts(),posts);
  assert.equal(h.reads(),reads);
});

test('release B FINAL close holds a partial READY or a post-send business drift',async t=>{
  for(const kind of ['partial','daily']) await t.test(kind,async sub=>{
    const h=await setupFinalClose(sub,{partial:kind==='partial'});
    const initial=await h.state();
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    assert.equal(h.posts(),1);
    await h.switchReader();
    if(kind==='daily') h.driftLate('daily');
    assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
    assert.equal(h.posts(),1);
    assert.equal(await h.read('SELECT close_digest FROM serial_pilot_release_b_final_closes'),null);
    assert.deepEqual(await h.state(),initial);
    assert.equal((await h.read('SELECT state FROM stable_recovery_epochs WHERE epoch_id=?',epoch)).state,'ARMED');
  });
});

test('release B FINAL READY retains the original spend when authority is revoked before the POST',async t=>{
  const h=await setupFinalClose(t);
  const initial=await h.state();
  intercept({DB:h.db},'serial_pilot_release_b_final_close_spends',async run=>{
    const spent=await run();
    assert.ok(spent.dispatch_token);
    await h.db.prepare(`UPDATE serial_pilot_release_b_final_close_grants
      SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?`).bind(h.writerGrant).run();
    return spent;
  });
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),0);
  assert.ok(await h.read('SELECT dispatch_token FROM serial_pilot_release_b_final_close_spends'));
  assert.equal(await h.read('SELECT close_digest FROM serial_pilot_release_b_final_closes'),null);
  assert.deepEqual(await h.state(),initial);
});

test('release B FINAL close rolls back job, operation and epoch if claim deletion fails',async t=>{
  const h=await setupFinalClose(t);
  const initial=await h.state();
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  await h.switchReader();
  h.sql.exec(`CREATE TRIGGER synthetic_scoped_final_claim_failure BEFORE DELETE ON stable_workbook_claims
    WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_final_closes r WHERE r.operation_token=OLD.operation_token)
    BEGIN SELECT RAISE(ABORT,'fixture claim release fails'); END;`);
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  assert.equal(await h.read('SELECT close_digest FROM serial_pilot_release_b_final_closes'),null);
  assert.deepEqual(await h.state(),initial);
  assert.equal((await h.read('SELECT state FROM stable_recovery_epochs WHERE epoch_id=?',epoch)).state,'ARMED');
  h.sql.exec('DROP TRIGGER synthetic_scoped_final_claim_failure');
  await assertFinalClosed(h,await h.run('OBSERVE'));
  assert.equal(h.posts(),1);
});
