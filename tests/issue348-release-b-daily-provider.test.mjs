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

async function setup(t, mode='ok', workerd=false) {
  const h=releaseBFixture(t,{canonicalLegacy:true});
  const sql=h.sqlite;
  const db=workerd ? await workerdFixture(t,sql) : h.DB;
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const bindingBudget=new InvocationBindingBudget({d1:50,queue:1});
  const lostStage=mode==='prepare-ack-lost' ? 'preparations' : mode==='dispatch-ack-lost' ? 'dispatches' : null;
  const guardedDb=lostStage ? new Proxy(db,{get(target,member) {
    if (member==='prepare') return query => {
      const statement=target.prepare(query);
      if (!query.startsWith('INSERT INTO serial_pilot_release_b_daily_'+lostStage)) return statement;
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
  const adopted=await adoptReleaseB(h.env,job);
  assert.equal(adopted.outcome,'ADOPTED');
  adopting=false;
  const replay=() => dispatchReleaseBDaily({...h.env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(guardedDb)},job,adopted);
  return {...h,adopted,dispatchReleaseBDaily,posts,auth,report,carriers,fetch,prepared,first,bindingBudget,replay};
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
