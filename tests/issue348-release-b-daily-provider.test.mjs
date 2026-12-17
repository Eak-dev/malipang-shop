import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';

import { releaseBFixture, claim, email, stamp, job, workerdFixture } from './helpers/issue348-release-b-fixture.mjs';

const require = createRequire(import.meta.url);
const legacyGrid = {sheetId:1,rowCount:20,columnCount:29};
const dailyGrid = {sheetId:2,rowCount:9,columnCount:29};
const props = [{title:'รายวัน',...legacyGrid},{title:'draft',...dailyGrid},
  {sheetId:3,title:'raw_new',rowCount:20,columnCount:26},{sheetId:4,title:'detail_new',rowCount:20,columnCount:26}];
const names = ['MLP_DAILY_STATUS','MLP_DAILY_STATUS_TIME'];
const transfer = Array(8).fill(null);
transfer[7]='เงินโอน';
const before = [[],[],transfer];
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

async function setup(t, mode='ok', workerd=false, protectedDaily=false) {
  const h=releaseBFixture(t,{canonicalLegacy:true});
  const sql=h.sqlite;
  const db=workerd ? await workerdFixture(t,sql) : h.DB;
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const bindingBudget=new InvocationBindingBudget({d1:50,queue:1});
  const lostStage=mode==='prepare-ack-lost' ? 'preparations' : mode==='dispatch-ack-lost' ? 'dispatches' : null;
  const lostProtectedSpend=mode==='protected-spend-ack-lost';
  const lateProtectedSpend=mode==='protected-spend-ack-late';
  const interceptProtectedSpend=lostProtectedSpend||lateProtectedSpend;
  const protectedSpend=new WeakSet();
  let elapsedAfterSpend=0;
  if(lateProtectedSpend){
    const wallNow=Date.now.bind(Date);
    t.mock.method(Date,'now',()=>wallNow()+elapsedAfterSpend);
  }
  const guardedDb=lostStage||interceptProtectedSpend ? new Proxy(db,{get(target,member) {
    if (member==='batch' && interceptProtectedSpend) return async statements=>{
      const result=await target.batch(statements);
      if(statements.some(statement=>protectedSpend.has(statement))){
        if(lostProtectedSpend)throw Error('synthetic durable protected spend response lost');
        elapsedAfterSpend=11*60*1000;
      }
      return result;
    };
    if (member==='prepare') return query => {
      const statement=target.prepare(query);
      if (interceptProtectedSpend && query.startsWith('INSERT INTO issue348_b_daily_dispatch_approval_uses'))return {bind(...args){
        const bound=statement.bind(...args);
        protectedSpend.add(bound);
        return bound;
      }};
      if (!lostStage || !query.startsWith('INSERT INTO serial_pilot_release_b_daily_'+lostStage)) return statement;
      return {bind(...args) {
        const bound=statement.bind(...args);
        return {first:async () => { await bound.first(); throw Error('synthetic committed D1 response lost'); }};
      }};
    };
    const value=target[member];
    return typeof value==='function' ? value.bind(target) : value;
  }}) : db;
  h.env.DB=bindingBudget.wrapD1(guardedDb);
  const first=(query,...args) => db.prepare(query).bind(...args).first();
  const all=async(query,params=[])=>{
    const result=await db.prepare(query).bind(...params.map(String)).all();
    assert.equal(result.success,true);
    return result.results;
  };
  let expectedDailyApproval='8'.repeat(64);
  const oauth=require('../dist/sheets/google-auth.js');
  const {adoptReleaseB}=require('../dist/sheets/release-b-adoption.js');
  const {dispatchReleaseBDaily}=require('../dist/sheets/release-b-daily-provider.js');
  const auth=t.mock.method(oauth,'createGoogleOAuthLease',async () =>
    new oauth.GoogleOAuthLease('synthetic-pinned-token',email,'synthetic-key','book',Date.now()+300000,Date.now()+60000));
  h.env.EXTERNAL_API_TIMEOUT_MS=mode==='timeout' ? '60' : '3000';
  const {month:sourceMonth}=sql.prepare("SELECT substr(transaction_date,1,7) AS month FROM expense_events WHERE expense_id='exp_b'").get();
  const [year,month]=sourceMonth.split('-').map(Number);
  const legacy = (form,duplicate) => [
    [],[],[],[],[year,month,null,'รายรับทั้งหมดในบัญชี',1000],[],
    ['รวม',month,null,null,null,null,null,null,form ? '=SUM(I6:I6)' : 0],
    ...(duplicate ? [Object.assign(Array(24).fill(null),{23:'MALIPANG_EXPENSE:exp_b'})] : []),
  ];
  let latePauseDrift=false;
  const report=t.mock.method(require('../dist/sheets/continuous-report-health.js'),'readContinuousReportHealth',
    async (_env,expectation,_publication,policy) => {
      assert.deepEqual(expectation,{expenseId:job.entityKey,absent:true,absentFromViews:true,itemIds:[]});
      assert.equal(policy.oauthLease.tokenFor(h.env),'synthetic-pinned-token');
      // Match the canonical report proof's five guarded GETs and two D1
      // manifest reads without leaking a real provider name or request.
      for (let get=0;get<5;get++) {
        assert.equal(await policy.authorizeRead(),true);
        policy.budget.consumeRead();
      }
      for (let manifest=0;manifest<2;manifest++) await _env.DB.prepare('SELECT 1 AS ok').first();
      if (mode==='late-pause-drift' && await prepared()) latePauseDrift=true;
      return mode==='report-drift' && await prepared() ? 'CAPACITY' : 'OK';
    });
  const carriers=t.mock.method(require('../dist/sheets/daily-carrier-auth.js'),'verifyDailyCarrierEvidence',
    async (_env,sheet,id,width,_formula,current) => {
      assert.deepEqual([sheet,id,width],['draft',2,29]);
      const row=await _env.DB.prepare('SELECT 1 AS present FROM serial_pilot_release_b_daily_preparations').first();
      assert.deepEqual(current,row?.present===1 ? {entityId:job.entityKey,operationToken:claim,absent:true} : undefined);
      return true;
    });
  async function prepared() { return (await first('SELECT 1 AS present FROM serial_pilot_release_b_daily_preparations'))?.present===1; }
  const posts=[];
  let adopting=true, dailyReads=0;
  const fetch=t.mock.method(globalThis,'fetch',async (input,init) => {
    const url=new URL(input);
    assert.equal(url.origin,'https://sheets.googleapis.com');
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer synthetic-pinned-token');
    assert.equal(init.redirect,'manual');
    if (init.method==='POST') {
      assert.equal(url.pathname,'/v4/spreadsheets/book:batchUpdate');
      assert.equal((await first('SELECT count(*) AS n FROM serial_pilot_release_b_daily_dispatches')).n,1);
      const saved=await first('SELECT request_digest,marker FROM serial_pilot_release_b_daily_preparations');
      assert.equal(sha(['MP348_B_DAILY_POST_V1','book',':batchUpdate',init.body]),saved.request_digest);
      assert.match(String(init.body),new RegExp(saved.marker));
      if(protectedDaily){
        const approval=await first('SELECT grant_digest,request_digest FROM issue348_b_daily_dispatch_approval_uses');
        assert.equal(approval?.grant_digest,expectedDailyApproval);
        assert.equal(approval?.request_digest,saved.request_digest);
      }
      posts.push(String(init.body));
      if (mode==='timeout') return new Promise((_,reject) => init.signal.addEventListener('abort',() => reject(init.signal.reason),{once:true}));
      if (mode==='5xx') return new Response('synthetic gateway error',{status:503,headers:{'Retry-After':'1'}});
      if (mode==='redirect') return new Response(null,{status:307,headers:{Location:'https://example.invalid'}});
      if (mode==='lost-ack') throw new TypeError('synthetic lost provider connection');
      return Response.json({replies:[{},{},{}]});
    }
    assert.equal(init.method ?? 'GET','GET');
    if (!adopting) dailyReads++;
    if (!adopting && mode==='profile-drift' && dailyReads===1) h.env.CONTINUOUS_NORMAL_QUEUE_PILOT_ENABLED='true';
    if (url.pathname.endsWith('/values:batchGet')) {
      const ranges=url.searchParams.getAll('ranges');
      const changed=mode==='grid-drift' && await prepared();
      const duplicate=mode==='legacy-id' && await prepared();
      return Response.json({spreadsheetId:'book',valueRanges:ranges.map(range=>({
        range,majorDimension:'ROWS',
        values:range.startsWith("'draft'!") ? (changed ? [['changed'],[],transfer] : before)
          : legacy(url.searchParams.get('valueRenderOption')==='FORMULA',duplicate),
      }))});
    }
    assert.equal(url.pathname,'/v4/spreadsheets/book');
    const drift=latePauseDrift || (mode==='pause-drift' && await prepared());
    const movedTab=mode==='tab-drift' && await prepared();
    const ranged=url.searchParams.has('ranges');
    const namedRanges=names.map((name,index)=>({name,namedRangeId:['pause-status','pause-time'][index],
      range:{sheetId:1,startRowIndex:0,endRowIndex:1,startColumnIndex:index+1,endColumnIndex:index+2}}));
    const sheets=props.map(({title,sheetId,rowCount,columnCount})=>({properties:{title,sheetId:movedTab&&title==='raw_new' ? 99 : sheetId,
      gridProperties:{rowCount,columnCount,frozenRowCount:2}},...(ranged&&sheetId===1 ? {
      data:['พักแก้ไฟล์',drift ? 'changed' : stamp].map((text,index)=>({startColumn:index+1,
        rowData:[{values:[{userEnteredValue:{stringValue:text}}]}]})),
    } : {})}));
    return Response.json({spreadsheetId:'book',sheets,namedRanges});
  });
  const adoptionApproval=protectedDaily?'3'.repeat(64):undefined;
  if(protectedDaily){
    Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',STABLE_RECOVERY_GATE_ENABLED:'false',
      MONTHLY_REPORT_OPERATOR_ENABLED:'true'});
    await db.prepare(`INSERT INTO issue348_b_adoption_approvals
      SELECT ?,b.round_id,b.owner_grant_digest,b.spreadsheet_id,b.job_id,b.worker_version,
        min(g.expires_at,strftime('%Y-%m-%dT%H:%M:%fZ','now','+4 minutes'))
      FROM serial_pilot_release_b_reservations b JOIN serial_pilot_release_b_writer_grants g ON g.grant_digest=b.owner_grant_digest`)
      .bind(adoptionApproval).run();
  }
  const adopted=await adoptReleaseB(h.env,job,undefined,adoptionApproval);
  assert.equal(adopted.outcome,'ADOPTED');
  adopting=false;
  const issueDailyApproval=()=>db.prepare(`INSERT INTO issue348_b_daily_dispatch_approvals
    SELECT ?,b.round_id,u.grant_digest,u.lease_token,b.spreadsheet_id,b.job_id,b.worker_version,
      min(g.expires_at,l.lease_until,strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'))
    FROM serial_pilot_release_b_reservations b JOIN issue348_b_adoption_approval_uses u ON u.round_id=b.round_id
    JOIN serial_pilot_release_b_first_leases l ON l.round_id=b.round_id AND l.lease_token=u.lease_token
    JOIN serial_pilot_release_b_writer_grants g ON g.grant_digest=b.owner_grant_digest`).bind('8'.repeat(64)).run();
  const replay=approval=>dispatchReleaseBDaily({...h.env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(guardedDb)},job,adopted,approval);
  return {...h,adopted,dispatchReleaseBDaily,posts,auth,report,carriers,fetch,prepared,first,all,bindingBudget,replay,issueDailyApproval,
    pinDailyApproval:digest=>{expectedDailyApproval=digest;} };
}

test('release B provider dispatches canonical DAILY at most once even without a usable ACK', async t => {
  for (const mode of ['ok','timeout','5xx','redirect','lost-ack']) await t.test(mode,async t => {
    const h=await setup(t,mode);
    assert.equal((await h.dispatchReleaseBDaily(h.env,job,h.adopted)).outcome,'RECONCILE');
    assert.equal(h.posts.length,1);
    const reads=h.fetch.mock.callCount();
    assert.equal((await h.replay()).outcome,'RECONCILE');
    assert.equal(h.fetch.mock.callCount(),reads);
    assert.equal(h.posts.length,1);
    assert.equal(h.auth.mock.callCount(),2);
    assert.equal(h.report.mock.callCount(),2);
    assert.equal(h.carriers.mock.callCount(),2);
    assert.equal(h.sqlite.prepare("SELECT state FROM stable_projection_writes WHERE entity_id='exp_b'").get().state,'IN_FLIGHT');
    assert.equal(h.sqlite.prepare('SELECT notice_stamp FROM stable_workbook_claims WHERE operation_token=?').get(claim).notice_stamp,stamp);
    assert.equal(h.queue.length,0);
  });
});

test('release B provider withholds the POST when final grid, pause, report, or profile changes', async t => {
  for (const mode of ['grid-drift','legacy-id','tab-drift','pause-drift','late-pause-drift','report-drift','profile-drift']) await t.test(mode,async t => {
    const h=await setup(t,mode);
    const result=await h.dispatchReleaseBDaily(h.env,job,h.adopted);
    assert.equal(result.outcome,mode==='profile-drift' ? 'UNVERIFIED' : 'RECONCILE');
    assert.equal(await h.prepared(),mode!=='profile-drift');
    if (mode==='late-pause-drift') assert.equal(h.report.mock.callCount(),2);
    assert.equal(h.posts.length,0);
    assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM serial_pilot_release_b_daily_dispatches').get().n,0);
    assert.equal(h.sqlite.prepare('SELECT notice_stamp FROM stable_workbook_claims WHERE operation_token=?').get(claim).notice_stamp,stamp);
  });
});

test('release B provider keeps the original intent after either committed D1 ACK is lost', async t => {
  for (const mode of ['prepare-ack-lost','dispatch-ack-lost']) await t.test(mode,async t => {
    const h=await setup(t,mode);
    assert.equal((await h.dispatchReleaseBDaily(h.env,job,h.adopted)).outcome,'RECONCILE');
    assert.equal(await h.prepared(),true);
    assert.equal(h.posts.length,0);
    assert.equal((await h.first('SELECT count(*) AS n FROM serial_pilot_release_b_daily_dispatches')).n,Number(mode==='dispatch-ack-lost'));
    const reads=h.fetch.mock.callCount();
    assert.equal((await h.replay()).outcome,'RECONCILE');
    assert.equal(h.fetch.mock.callCount(),reads);
  });
});

test('release B provider uses the exact Workerd scope and stays within the 50-query bound alongside adoption', async t => {
  const h=await setup(t,'5xx',true);
  assert.equal((await h.dispatchReleaseBDaily(h.env,job,h.adopted)).outcome,'RECONCILE');
  assert.equal(h.posts.length,1);
  const d1Queries=h.bindingBudget.snapshot().used.d1;
  assert.ok(d1Queries<=50);
  t.diagnostic('D1 queries for adoption and the provider adapter: '+d1Queries);
  assert.equal((await h.first("SELECT state FROM stable_projection_writes WHERE entity_id='exp_b'")).state,'IN_FLIGHT');
  assert.equal((await h.first('SELECT notice_stamp FROM stable_workbook_claims WHERE operation_token=?',claim)).notice_stamp,stamp);
});


test('protected B DAILY consumes one approval and retains the original readback after Google acknowledgement loss', async t=>{
  const h=await setup(t,'lost-ack',true,true);
  const reads=h.fetch.mock.callCount(),digest='8'.repeat(64);
  assert.equal((await h.replay()).outcome,'UNVERIFIED');
  assert.equal((await h.replay(digest)).outcome,'UNVERIFIED');
  assert.equal(h.fetch.mock.callCount(),reads);
  assert.equal(await h.prepared(),false);
  await h.issueDailyApproval();
  assert.equal((await h.replay('9'.repeat(64))).outcome,'UNVERIFIED');
  assert.equal(h.fetch.mock.callCount(),reads);
  assert.equal((await h.replay(digest)).outcome,'RECONCILE');
  assert.equal(h.posts.length,1);
  const sent=h.fetch.mock.callCount();
  assert.equal((await h.replay(digest)).outcome,'RECONCILE');
  assert.equal(h.fetch.mock.callCount(),sent);
  assert.equal(h.posts.length,1);
  assert.equal((await h.first('SELECT count(*) n FROM issue348_b_daily_dispatch_approval_uses')).n,1);
});


test('protected B DAILY operator recovers an unknown result from the original Workerd D1 spend',async t=>{
  const h=await setup(t,'lost-ack',true,true);
  const {runBDaily}=await import('../scripts/prod-issue348-b-daily.mjs');
  const b=await h.first(`SELECT b.*,g.external_fence_digest FROM serial_pilot_release_b_reservations b
    JOIN serial_pilot_release_b_writer_grants g ON g.grant_digest=b.owner_grant_digest`);
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const leaseHash=hash(h.adopted.leaseToken),bookHash=hash(b.spreadsheet_id),writerHash=hash(email);
  let expected;
  let actions=0;
  const round={round_id:b.round_id,spreadsheet_id:b.spreadsheet_id};
  const ctx={sha:'a'.repeat(40),version:b.worker_version,databaseId:'d1-stub',backupCreatedAt:Date.now(),
    env:{ORIGIN_FINGERPRINT:b.incident_fingerprint,ROUND_ID_SHA256:hash(b.round_id),ROUND_B_PROOF_SHA256:b.provider_proof_digest,
      ROUND_B_LEASE_SHA256:leaseHash,ORIGIN_WRITER_SHA256:writerHash,ORIGIN_FENCE_SHA256:b.external_fence_digest,
      EXPECTED_WORKER_VERSION_SHA256:hash(b.worker_version),PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:h.all,verifyProfile:async()=>{},
    getScope:async()=>({workbookSha256:bookHash,writerSha256:writerHash}),
    requireOwnerApproval:async(value)=>assert.equal(value,'Approved #348 B DAILY SHA-256: '+expected),
    preflightWrite:async()=>{},admin:async(body)=>{
      actions++;
      assert.deepEqual(body,{action:'RUN_SCOPED_STAGE',stage:'B_DAILY_SEND',mode:'RUN',jobId:b.job_id,
        selection:{roundId:b.round_id,leaseToken:h.adopted.leaseToken},approvalDigest:expected});
      assert.equal((await h.replay(body.approvalDigest)).outcome,'RECONCILE');
      throw Error('synthetic worker response lost');
    },
  };
  await assert.rejects(runBDaily({...ctx,phase:'B_PREPARE_DAILY',env:{...ctx.env,ROUND_B_LEASE_SHA256:'0'.repeat(64)}},round),
    /ISSUE348_B_DAILY_PROOF_DRIFT/);
  const prepared=await runBDaily({...ctx,phase:'B_PREPARE_DAILY'},round);
  assert.equal(prepared.status,'B_DAILY_READY');
  assert.equal(h.posts.length,0);
  expected=prepared.approvalSha256;
  h.pinDailyApproval(expected);
  await assert.rejects(runBDaily({...ctx,phase:'B_DAILY_DISPATCH'},round),/ISSUE348_B_DAILY_READBACK_REQUIRED/);
  const observed=await runBDaily({...ctx,phase:'B_DAILY_READ'},round);
  assert.equal(observed.status,'B_DAILY_SPEND_RECORDED');
  assert.equal(observed.bLeaseSha256,leaseHash);
  assert.equal(observed.bDailyRequestSha256,(await h.first('SELECT request_digest FROM issue348_b_daily_dispatch_approval_uses')).request_digest);
  assert.deepEqual(await runBDaily({...ctx,phase:'B_DAILY_DISPATCH'},round),observed);
  assert.equal(actions,1);
  assert.equal(h.posts.length,1);
});


test('protected B DAILY never posts when D1 committed the spend but lost its reply',async t=>{
  const h=await setup(t,'protected-spend-ack-lost',true,true);
  const approval='8'.repeat(64);
  await h.issueDailyApproval();
  assert.equal((await h.replay(approval)).outcome,'RECONCILE');
  assert.equal((await h.first('SELECT count(*) n FROM issue348_b_daily_dispatch_approval_uses')).n,1);
  assert.equal((await h.first('SELECT count(*) n FROM serial_pilot_release_b_daily_dispatches')).n,1);
  assert.equal(h.posts.length,0);
  const reads=h.fetch.mock.callCount();
  assert.equal((await h.replay(approval)).outcome,'RECONCILE');
  assert.equal(h.fetch.mock.callCount(),reads);
  assert.equal(h.posts.length,0);
});


test('protected B DAILY withholds POST if a successful D1 reply arrives after approval expiry',async t=>{
  const h=await setup(t,'protected-spend-ack-late',true,true);
  const approval='8'.repeat(64);
  await h.issueDailyApproval();
  assert.equal((await h.replay(approval)).outcome,'RECONCILE');
  assert.equal((await h.first('SELECT count(*) n FROM issue348_b_daily_dispatch_approval_uses')).n,1);
  assert.equal((await h.first('SELECT count(*) n FROM serial_pilot_release_b_daily_dispatches')).n,1);
  assert.equal(h.posts.length,0);
});
