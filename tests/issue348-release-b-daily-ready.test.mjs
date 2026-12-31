import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import registerTest from 'node:test';
import {releaseBFixture,claim,email,epoch,identity,job,jobId,successorJobId,round,stamp,worker,workerdFixture} from './helpers/issue348-release-b-fixture.mjs';
import {migrationFiles} from './helpers/migration-files.mjs';

// Filter only top-level registrations. Each selected case runs all its nested tests.
const roundGroup = process.env.ISSUE348_UNIT_ROUND_GROUP;
if (roundGroup !== undefined && !['protected', 'remaining'].includes(roundGroup)) {
  throw new Error('Unexpected ISSUE348_UNIT_ROUND_GROUP');
}
function test(name, ...args) {
  const group = name.startsWith('protected ') ? 'protected' : 'remaining';
  if (roundGroup === undefined || roundGroup === group) return registerTest(name, ...args);
}

const require=createRequire(import.meta.url);
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const style=digest(Array.from({length:2},()=>Array(5).fill(null)));
const readyGrant='1'.repeat(64);
const proofGrant='2'.repeat(64);
const fenceDigest='4'.repeat(64);
const owner='b'.repeat(64);
const readyWorker='76666666-6666-4666-8666-666666666666';
const paused='พักแก้ไฟล์';
const heldReady='พร้อมแก้ไข • มีรายการรอตรวจ';
const reportViews=[
  {sheetId:3,title:'raw_new',kind:'LEDGER'},
  {sheetId:4,title:'detail_new',kind:'LEDGER'},
  {sheetId:7,title:'V52_EXPENSE_RAW_ALL',kind:'VIEW'},
  {sheetId:8,title:'V52_PURCHASE_DETAIL_ALL',kind:'VIEW'},
];

const fullDailyCarrierFixtures=new WeakSet();
const successorDetailFixtures=new WeakMap();
const protectedCAdoptionFixtures=new WeakSet();
const protectedCDailyFences=new WeakMap();

async function setup(t,mode='ack',workerd=false,reports,detailItems,protectedSpend=false,seedReadyGrant=!protectedSpend) {
  const before=[[],[],Array(7).fill(null).concat('เงินโอน')];
  const h=releaseBFixture(t,{canonicalLegacy:true,reports,views:reportViews,detailItems,successor:true,
    originDailyBefore:fullDailyCarrierFixtures.has(t)?before:undefined,successorDetailItems:successorDetailFixtures.get(t)});
  const beforeFormula=h.originDaily?[...before,[],h.originDaily.formula]:before;
  const beforeEffective=h.originDaily?[...before,[],h.originDaily.effective]:before;
  const sql=h.sqlite;
  const oauth=require('../dist/sheets/google-auth.js');
  const {adoptReleaseB}=require('../dist/sheets/release-b-adoption.js');
  const {prepareReleaseBDailyIntent}=require('../dist/sheets/release-b-daily-intent.js');
  const {settleReleaseBDailyReady,releaseBDailyReadyReaderDigest}=require('../dist/sheets/release-b-daily-ready.js');
  t.mock.method(oauth,'createGoogleOAuthLease',async env=>new oauth.GoogleOAuthLease('synthetic-token',
    env.GOOGLE_SERVICE_ACCOUNT_EMAIL,env.GOOGLE_PRIVATE_KEY_BASE64,env.GOOGLE_SPREADSHEET_ID,Date.now()+300000,Date.now()+60000));
  const props=['รายวัน','draft','raw_new','detail_new'].map((title,index)=>({title,sheetId:index+1,rowCount:index===1 ? 10 : 20,columnCount:29}));
  const notice=require('../dist/sheets/stable-edit-notice.js');
  const client=require('../dist/sheets/client.js');
  const metadata=t.mock.method(client,'getSpreadsheetSheetProperties',async()=>props);
  const inherited=t.mock.method(notice,'stableNoticeStyleFingerprint',async()=>style);
  const adoptionApproval=protectedSpend?'3'.repeat(64):undefined;
  if(protectedSpend){
    Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',STABLE_RECOVERY_GATE_ENABLED:'false',
      MONTHLY_REPORT_OPERATOR_ENABLED:'true'});
    sql.prepare(`INSERT INTO issue348_b_adoption_approvals
      SELECT ?,b.round_id,b.owner_grant_digest,b.spreadsheet_id,b.job_id,b.worker_version,
        min(g.expires_at,strftime('%Y-%m-%dT%H:%M:%fZ','now','+4 minutes'))
      FROM serial_pilot_release_b_reservations b JOIN serial_pilot_release_b_writer_grants g ON g.grant_digest=b.owner_grant_digest`)
      .run(adoptionApproval);
  }
  const adopted=await adoptReleaseB(h.env,job,undefined,adoptionApproval);
  metadata.mock.restore();
  inherited.mock.restore();
  assert.equal(adopted.outcome,'ADOPTED');
  const grid={sheetId:2,sheetName:'draft',rowCount:9,columnCount:29,before:{formula:beforeFormula,effective:beforeEffective}};
  const dailyApproval=protectedSpend?'8'.repeat(64):undefined;
  if(protectedSpend){
    sql.prepare(`INSERT INTO issue348_b_daily_dispatch_approvals
      SELECT ?,b.round_id,u.grant_digest,u.lease_token,b.spreadsheet_id,b.job_id,b.worker_version,
        min(g.expires_at,l.lease_until,strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'))
      FROM serial_pilot_release_b_reservations b JOIN issue348_b_adoption_approval_uses u ON u.round_id=b.round_id
      JOIN serial_pilot_release_b_first_leases l ON l.round_id=b.round_id AND l.lease_token=u.lease_token
      JOIN serial_pilot_release_b_writer_grants g ON g.grant_digest=b.owner_grant_digest`).run(dailyApproval);
  }
  const prepared=await prepareReleaseBDailyIntent(h.env,job,adopted,grid,dailyApproval);
  assert.equal(prepared.outcome,'PREPARED');
  assert.equal(await prepared.authorizeDispatch(prepared.requestBody,grid),true);
  const sent=sql.prepare(`SELECT s.dispatch_token,s.request_digest,d.source_revision,d.source_digest,d.marker,
    d.before_digest,d.payload_digest,d.target_row FROM serial_pilot_release_b_daily_dispatches s
    JOIN serial_pilot_release_b_daily_preparations d USING(round_id)`).get();
  const {transaction_date:date}=sql.prepare("SELECT transaction_date FROM expense_events WHERE expense_id='exp_b'").get();
  const [year,month,day]=date.split('-').map(Number);
  const {encodeAtomicDailyPayload}=require('../dist/sheets/atomic-daily-template.js');
  const {appendDailyRowFormulas}=require('../dist/sheets/append-daily-template.js');
  const {verifiedInsertDailyPayment}=require('../dist/sheets/insert-daily-writer.js');
  const {legacySourceWallet}=require('../dist/sheets/daily-expense.js');
  const {stableDailyExpenseKey}=require('../dist/sheets/daily-stable-row-plan.js');
  const {stableExpensePreimageDigest}=require('../dist/sheets/stable-expense-preimage.js');
  const payment=verifiedInsertDailyPayment(beforeFormula,'transfer',year,month,day);
  const wallet=legacySourceWallet('transfer','SHOP_BANK');
  const payload=encodeAtomicDailyPayload({expenseId:job.entityKey,postingYear:payment.postingYear,postingMonth:payment.postingMonth,
    postingDay:payment.postingDay,description:'B',amountColumn:payment.amountColumn,amountSatang:100,
    category:'ingredients',wallet,operationMarker:sent.marker});
  const row=Object.assign(Array(25).fill(null),appendDailyRowFormulas(),{24:payload});
  const evaluated=Object.assign(Array(25).fill(null),{
    0:payment.postingYear,1:payment.postingMonth,2:payment.postingDay,3:'B',8:1,9:h.originDaily?98:99,18:h.originDaily?98:99,
    20:Math.floor((Date.UTC(payment.postingYear,payment.postingMonth-1,payment.postingDay)-Date.UTC(1899,11,30))/86400000),
    21:'ingredients',22:wallet,23:stableDailyExpenseKey(job.entityKey),24:payload,
    [payment.amountColumn.charCodeAt(0)-65]:1,
  });
  const pad=Array.from({length:sent.target_row-1-beforeFormula.length},()=>[]);
  const daily={formula:[...beforeFormula,...pad,row],effective:[...beforeEffective,...pad,evaluated]};
  const legacy=formula=>[[],[],[],[],[year,month,null,'รายรับทั้งหมดในบัญชี',100],[],
    ['รวม',month,null,null,null,null,null,null,formula ? '=SUM(I6:I6)' : 0]];
  const formats=Array.from({length:17},(_value,i)=>i<15?{type:'NUMBER',pattern:'#,##0.00'}:i===16?{type:'DATE',pattern:'dd/MM/yyyy'}:null);
  const mockFormats=t.mock.method(client,'getSheetCellNumberFormats',async (_env,sheet,id,position,policy)=>{
    assert.deepEqual([sheet,id,position],['draft',2,sent.target_row]);
    policy.budget.consumeRead();
    return formats;
  });
  const mockCarrier=t.mock.method(require('../dist/sheets/daily-carrier-auth.js'),'verifyDailyCarrierEvidence',async env=>{
    await env.DB.prepare('SELECT 1 AS ok').first();
    return true;
  });
  let reportSweeps=0;
  const mockReportHealth=t.mock.method(require('../dist/sheets/continuous-report-health.js'),'readContinuousReportHealth',async (env,_expect,_pub,policy)=>{
    for (let read=0;read<5;read++) {
      assert.ok(await policy.authorizeRead());
      policy.budget.consumeRead();
    }
    for (let manifest=0;manifest<2;manifest++) await env.DB.prepare('SELECT 1 AS ok').first();
    if (++reportSweeps===2 && mode==='late-report-drift') changeDaily();
    return 'OK';
  });
  const preimageDigest=await stableExpensePreimageDigest(row,29);
  const proofDigest=digest(['MP348_RELEASE_B_DAILY_PROOF_V1','book',round,proofGrant,sent.dispatch_token,sent.request_digest,
    sent.source_revision,sent.source_digest,sent.marker,sent.before_digest,sent.payload_digest,preimageDigest]);
  sql.prepare(`INSERT INTO serial_pilot_release_b_daily_verification_grants
    VALUES(?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 second'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+5 minutes'),NULL)`)
    .run(proofGrant,round,sent.dispatch_token,sent.request_digest,worker,'a'.repeat(64));
  sql.prepare(`INSERT INTO serial_pilot_release_b_daily_proofs
    VALUES(?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).run(round,proofGrant,sent.dispatch_token,preimageDigest,proofDigest);
  h.env.CF_VERSION_METADATA={id:readyWorker};
  h.env.ISSUE348_ROUND_B_DAILY_READY_ENABLED='true';
  const reader=await releaseBDailyReadyReaderDigest(email);
  const readyFence=protectedSpend?'e'.repeat(64):fenceDigest;
  if(seedReadyGrant)sql.prepare(`INSERT INTO serial_pilot_release_b_daily_ready_grants
    (grant_digest,round_id,proof_digest,owner_grant_digest,worker_version,reader_digest,external_fence_digest,mode,attempt_token,approved_at,expires_at)
    VALUES(?,?,?,?,?,?,?,'DISPATCH',NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+5 minutes'))`)
    .run(readyGrant,round,proofDigest,owner,readyWorker,reader,readyFence);
  if (workerd) h.env.DB=await workerdFixture(t,sql);
  const read=(query,...args)=>h.env.DB.prepare(query).bind(...args).first();
  const selection={roundId:round,grantDigest:readyGrant,proofDigest,externalFenceDigest:readyFence};
  const sentinel=sql.prepare('SELECT * FROM stable_workbook_claims WHERE operation_token=?').get(claim);
  let status=paused,time=stamp,posts=0,reads=0;
  const deleteDaily=()=>{daily.formula[4]=[];daily.effective[4]=[];};
  const changeDaily=()=>{daily.formula[4][24]=payload+'-changed';};
  const duplicateDaily=()=>{daily.formula[5]=[...row];daily.effective[5]=[...evaluated];};
  const transport=t.mock.method(globalThis,'fetch',async (input,init)=>{
    const url=new URL(input);
    assert.equal(url.origin,'https://sheets.googleapis.com');
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer synthetic-token');
    assert.equal(init.redirect,'manual');
    if (init.method==='POST') {
      posts++;
      assert.equal(url.pathname,'/v4/spreadsheets/book:batchUpdate');
      const attempt=await read('SELECT request_body,ready_status,ready_stamp FROM serial_pilot_release_b_daily_ready_attempts');
      assert.equal((await read('SELECT count(*) AS n FROM serial_pilot_release_b_daily_ready_spends')).n,1);
      assert.equal(init.body,attempt.request_body);
      assert.equal(attempt.ready_status,heldReady);
      status=attempt.ready_status;
      if (mode!=='partial') time=attempt.ready_stamp;
      if (mode==='after-send') changeDaily();
      if (mode==='lost') throw new TypeError('synthetic connection lost');
      if (mode==='malformed') return new Response('not-json');
      return Response.json({replies:[{findReplace:{valuesChanged:1,occurrencesChanged:1}},
        {findReplace:{valuesChanged:Number(mode!=='partial'),occurrencesChanged:Number(mode!=='partial')}}]});
    }
    reads++;
    assert.equal(init.method??'GET','GET');
    if(url.pathname==='/v4/spreadsheets/book/values:batchGet') {
      const isFormula=url.searchParams.get('valueRenderOption')==='FORMULA';
      if (!isFormula && mode==='late-ready-reversion' && status===heldReady && reportSweeps===4) time=stamp;
      if (!isFormula && mode==='late-pause-drift' && status===paused && reportSweeps===2) time='2026-12-03 12:00:01';
      const valueRanges=url.searchParams.getAll('ranges').map(range=>({
        range,majorDimension:'ROWS',values:range.startsWith("'draft'!") ? (isFormula ? daily.formula : daily.effective)
          : range.startsWith("'รายวัน'!X") ? [] : legacy(isFormula),
      }));
      return Response.json({spreadsheetId:'book',valueRanges});
    }
    assert.equal(url.pathname,'/v4/spreadsheets/book');
    if(url.searchParams.get('fields')?.startsWith('spreadsheetId,sheets.properties')) return Response.json({
      spreadsheetId:'book',sheets:props.map(({title,sheetId,rowCount,columnCount})=>({properties:{title,sheetId,gridProperties:{rowCount,columnCount}}})),
    });
    const ranged=url.searchParams.has('ranges');
    const sheet={properties:{title:'รายวัน',sheetId:1,gridProperties:{rowCount:20,columnCount:29,frozenRowCount:2}},
      ...(ranged?{data:[status,time].map((value,index)=>({startColumn:index+1,rowData:[{values:[{userEnteredValue:{stringValue:value},
        ...(mode==='changed-style'&&status!==paused ? {userEnteredFormat:{textFormat:{bold:true}}} : {})}]}]}))}:{})};
    return Response.json({spreadsheetId:'book',sheets:[sheet],namedRanges:['MLP_DAILY_STATUS','MLP_DAILY_STATUS_TIME']
      .map((name,index)=>({name,namedRangeId:['pause-status','pause-time'][index],
        range:{sheetId:1,startRowIndex:0,endRowIndex:1,startColumnIndex:index+1,endColumnIndex:index+2}}))});
  });
  return {...h,sql,sentinel,selection,read,reader,settleReleaseBDailyReady,releaseBDailyReadyReaderDigest,deleteDaily,changeDaily,duplicateDaily,transport,
    daily,legacy,mockReportHealth,mockFormats,mockCarrier,posts:()=>posts,reads:()=>reads,
    run:kind=>settleReleaseBDailyReady(h.env,selection,readyWorker,kind)};
}

function completed(h) {
  assert.deepEqual({...h.sql.prepare('SELECT status,attempt_count,lease_token,lease_until,last_error FROM sync_jobs WHERE job_id=?').get(jobId)},
    {status:'PENDING',attempt_count:1,lease_token:null,lease_until:null,last_error:'ISSUE348_RELEASE_B_RAW_READY'});
  assert.equal(h.sql.prepare('SELECT state FROM stable_recovery_operations WHERE epoch_id=?').get(epoch).state,'VERIFIED');
  assert.equal(h.sql.prepare('SELECT next_stage FROM serial_pilot_release_b_daily_ready_results').get().next_stage,'EXPENSE_RAW');
  assert.deepEqual(h.sql.prepare('SELECT * FROM stable_workbook_claims WHERE operation_token=?').get(claim),h.sentinel);
}

test('release B DAILY READY acknowledges at most one exact POST and commits only a verified RAW cursor',async t=>{
  const h=await setup(t);
  h.sql.exec("UPDATE serial_pilot_release_b_writer_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
  assert.equal(h.posts(),1);
  assert.equal((await h.read('SELECT status FROM sync_jobs WHERE job_id=?',jobId)).status,'PROCESSING');
  assert.equal((await h.run('OBSERVE')).outcome,'READY_RECORDED');
  completed(h);
  assert.equal((await h.run('DISPATCH')).outcome,'READY_RECORDED');
  assert.equal(h.posts(),1);
  assert.equal(h.queue.length,0);
});

test('release B DAILY READY reconciles a lost or malformed ACK without another POST',async t=>{
  for(const mode of ['lost','malformed','partial','changed-style','after-send']) await t.test(mode,async t=>{
    const h=await setup(t,mode);
    assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
    assert.equal(h.posts(),1);
    assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
    const result=await h.run('OBSERVE');
    assert.equal(h.posts(),1);
    if(mode==='partial'||mode==='changed-style'||mode==='after-send') {
      assert.equal(result.outcome,'RECONCILE');
      assert.equal(h.sql.prepare('SELECT state FROM stable_recovery_operations WHERE epoch_id=?').get(epoch).state,'ADMITTED');
      assert.equal(h.sql.prepare('SELECT count(*) AS n FROM serial_pilot_release_b_daily_ready_results').get().n,0);
    } else {
      assert.equal(result.outcome,'READY_RECORDED');
      completed(h);
    }
  });
});

function intercept(h,table,action) {
  const prepare=h.DB.prepare;
  h.DB.prepare=function(query) {
    const statement=prepare.call(this,query);
    if (!query.startsWith('INSERT INTO '+table)) return statement;
    const run=statement.first.bind(statement);
    statement.first=()=>action(run);
    return statement;
  };
}

test('release B DAILY READY leaves committed attempts and spends inert after a lost D1 reply',async t=>{
  for(const phase of ['attempts','spends']) await t.test(phase,async t=>{
    const h=await setup(t);
    intercept(h,'serial_pilot_release_b_daily_ready_'+phase,async run=>{
      await run();
      throw Error('synthetic committed D1 reply lost');
    });
    assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
    assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
    assert.equal((await h.run('OBSERVE')).outcome,'RECONCILE');
    assert.equal(h.posts(),0);
    assert.ok(await h.read('SELECT attempt_token FROM serial_pilot_release_b_daily_ready_attempts'));
    assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_b_daily_ready_spends')).n,Number(phase==='spends'));
    assert.deepEqual(await h.read('SELECT * FROM stable_workbook_claims WHERE operation_token=?',claim),h.sentinel);
  });
});

test('release B DAILY READY leaves no attempt when the provider proof times out before sending',async t=>{
  const h=await setup(t);
  h.mockReportHealth.mock.mockImplementationOnce(async()=>{throw Error('synthetic Google read timeout');});
  assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
  assert.equal(h.posts(),0);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_b_daily_ready_attempts')).n,0);
  assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
  assert.equal(h.posts(),1);
  assert.equal((await h.run('OBSERVE')).outcome,'READY_RECORDED');
});

test('release B DAILY READY spend rejects same-window source, grant and D1 fence drift',async t=>{
  for(const mode of ['source','grant','schema']) await t.test(mode,async t=>{
    const h=await setup(t);
    intercept(h,'serial_pilot_release_b_daily_ready_spends',async run=>{
      if(mode==='source') h.sql.exec("UPDATE expense_events SET description='changed' WHERE expense_id='exp_b'");
      if(mode==='grant') h.sql.exec("UPDATE serial_pilot_release_b_daily_ready_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
      if(mode==='schema') h.sql.exec('DROP TRIGGER serial_pilot_release_b_daily_ready_spend_insert');
      return run();
    });
    assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
    assert.equal(h.posts(),0);
    assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_b_daily_ready_spends')).n,0);
    assert.equal((await h.read('SELECT state FROM stable_recovery_operations WHERE epoch_id=?',epoch)).state,'ADMITTED');
  });
});

test('release B DAILY READY uses a fresh observation grant after the old writer was revoked',async t=>{
  const h=await setup(t,'lost');
  assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
  assert.equal(h.posts(),1);
  h.sql.exec("UPDATE serial_pilot_release_b_daily_ready_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  assert.equal((await h.run('OBSERVE')).outcome,'RECONCILE');
  const attempt=await h.read('SELECT attempt_token FROM serial_pilot_release_b_daily_ready_attempts');
  const observerWorker='78888888-8888-4888-8888-888888888888';
  const observerGrant='8'.repeat(64),observerFence='9'.repeat(64);
  h.env.CF_VERSION_METADATA={id:observerWorker};
  h.env.GOOGLE_SERVICE_ACCOUNT_EMAIL='observer@synthetic-book.iam.gserviceaccount.com';
  const reader=await h.releaseBDailyReadyReaderDigest(h.env.GOOGLE_SERVICE_ACCOUNT_EMAIL);
  h.sql.prepare(`INSERT INTO serial_pilot_release_b_daily_ready_grants
    (grant_digest,round_id,proof_digest,owner_grant_digest,worker_version,reader_digest,external_fence_digest,mode,attempt_token,approved_at,expires_at)
    VALUES(?,?,?,?,?,?,?,'OBSERVE',?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+5 minutes'))`)
    .run(observerGrant,round,h.selection.proofDigest,owner,observerWorker,reader,observerFence,attempt.attempt_token);
  const selection={...h.selection,grantDigest:observerGrant,externalFenceDigest:observerFence};
  assert.equal((await h.settleReleaseBDailyReady(h.env,selection,observerWorker,'DISPATCH')).outcome,'RECONCILE');
  assert.equal((await h.settleReleaseBDailyReady(h.env,{...selection,externalFenceDigest:fenceDigest},observerWorker,'OBSERVE')).outcome,'RECONCILE');
  assert.equal((await h.settleReleaseBDailyReady(h.env,selection,observerWorker,'OBSERVE')).outcome,'READY_RECORDED');
  assert.equal(h.posts(),1);
  completed(h);
});

test('release B DAILY READY retains the grant at a destination rowid and rolls back an incomplete result',async t=>{
  const h=await setup(t);
  h.sql.exec('PRAGMA recursive_triggers=OFF');
  const attacker='9'.repeat(64);
  assert.throws(()=>h.sql.prepare(`INSERT OR REPLACE INTO serial_pilot_release_b_daily_ready_grants
    (rowid,grant_digest,round_id,proof_digest,owner_grant_digest,worker_version,reader_digest,external_fence_digest,mode,attempt_token,approved_at,expires_at)
    SELECT rowid,?,round_id,proof_digest,owner_grant_digest,worker_version,reader_digest,external_fence_digest,mode,attempt_token,approved_at,expires_at
    FROM serial_pilot_release_b_daily_ready_grants WHERE grant_digest=?`).run(attacker,readyGrant),/release B READY grant fenced/);
  h.sql.exec(`CREATE TRIGGER synthetic_ready_operation_failure BEFORE UPDATE ON stable_recovery_operations
    WHEN NEW.state='VERIFIED' BEGIN SELECT RAISE(ABORT,'synthetic operation failure'); END`);
  assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
  assert.equal(h.posts(),1);
  assert.equal((await h.run('OBSERVE')).outcome,'RECONCILE');
  assert.equal((await h.read('SELECT status FROM sync_jobs WHERE job_id=?',jobId)).status,'PROCESSING');
  assert.equal(await h.read('SELECT next_stage FROM serial_pilot_release_b_daily_ready_results'),null);
  assert.deepEqual(await h.read('SELECT * FROM stable_workbook_claims WHERE operation_token=?',claim),h.sentinel);
});

test('release B DAILY READY in Workerd leaves the old claim fence, with ordinary #296 operations intact',async t=>{
  const h=await setup(t,'ack',true);
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const db=h.env.DB;
  const send=new InvocationBindingBudget({d1:50,queue:1});
  h.env.DB=send.wrapD1(db);
  assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
  assert.equal(h.posts(),1);
  const observe=new InvocationBindingBudget({d1:50,queue:1});
  h.env.DB=observe.wrapD1(db);
  assert.equal((await h.run('OBSERVE')).outcome,'READY_RECORDED');
  t.diagnostic('READY D1 calls (including synthetic proof binding charges): dispatch='+send.snapshot().used.d1+
    ' observe='+observe.snapshot().used.d1);
  h.env.DB=db;
  assert.equal((await h.read('SELECT next_stage FROM serial_pilot_release_b_daily_ready_results')).next_stage,'EXPENSE_RAW');
  assert.equal((await h.read('SELECT status FROM sync_jobs WHERE job_id=?',jobId)).status,'PENDING');
  assert.deepEqual({...await h.read('SELECT * FROM stable_workbook_claims WHERE operation_token=?',claim)},{...h.sentinel});
  await assert.rejects(db.prepare("INSERT OR REPLACE INTO stable_workbook_claims(spreadsheet_id,operation_token,state,created_at,updated_at) VALUES('book','stale-worker','HELD','now','now')").run(),/release B workbook claim retained/);
  await db.prepare("INSERT INTO stable_recovery_epochs VALUES('normal_pilot296_legacy','legacy-book','ARMED','EXPENSE','exp_legacy',1,'now','now')").run();
  await db.prepare("INSERT INTO stable_recovery_operations VALUES('legacy-296-op','normal_pilot296_legacy','ADMITTED','now',NULL)").run();
  await db.prepare("UPDATE stable_recovery_operations SET state='VERIFIED',verified_at='now' WHERE operation_token='legacy-296-op'").run();
  assert.equal((await h.read("SELECT state FROM stable_recovery_operations WHERE operation_token='legacy-296-op'")).state,'VERIFIED');
});

test('Production DAILY READY rejects a proof without its approved original DAILY spend',async t=>{
  const h=await setup(t);
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',STABLE_RECOVERY_GATE_ENABLED:'false',
    MONTHLY_REPORT_OPERATOR_ENABLED:'true'});
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),0);
  assert.equal(h.reads(),0);
});

test('protected DAILY READY records exactly one provider write and one Workerd receipt',async t=>{
  const h=await setup(t,'ack',true,undefined,undefined,true);
  const {runBDailyReady}=await import('../scripts/prod-issue348-b-daily-ready.mjs');
  const {handleAdmin}=require('../dist/admin/handler.js');
  const db=h.env.DB;
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const auth='synthetic-private-token-'.repeat(3);
  const scope={round_id:round,spreadsheet_id:'book'};
  Object.assign(h.env,{ADMIN_TOKEN:auth,ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true'});
  let expected,afterRollover=false;
  const actions=[];
  const ctx={sha:'a'.repeat(40),version:readyWorker,databaseId:'synthetic-d1',backupCreatedAt:Date.now(),
    env:{ORIGIN_FINGERPRINT:'a'.repeat(64),ROUND_ID_SHA256:hash(round),ROUND_B_DAILY_PROOF_SHA256:h.selection.proofDigest,
      ORIGIN_WRITER_SHA256:hash(email),ORIGIN_FENCE_SHA256:'e'.repeat(64),EXPECTED_WORKER_VERSION_SHA256:hash(readyWorker),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,params=[])=>{
      const query=afterRollover?sql.replace("strftime('%Y-%m','now','+7 hours')","strftime('%Y-%m','now','+7 hours','+1 month')"):sql;
      const result=await db.prepare(query).bind(...params.map(String)).all();
      assert.equal(result.success,true);
      return result.results;
    },
    verifyProfile:async(version,flags)=>{
      assert.equal(version,readyWorker);
      assert.equal(flags.ISSUE348_ROUND_B_DAILY_READY_ENABLED,'true');
    },
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),bDailyReadyReaderSha256:h.reader}),
    requireOwnerApproval:async(value)=>assert.equal(value,'Approved #348 B DAILY READY DISPATCH SHA-256: '+expected),
    preflightWrite:async()=>{},
    admin:async body=>{
      actions.push(body.mode);
      const reply=await handleAdmin(new Request('https://example.invalid/admin/stable-sync/serial-round-recovery',{
        method:'POST',headers:{authorization:'Bearer '+auth,'x-malipang-expected-worker-version':readyWorker},
        body:JSON.stringify(body),
      }),h.env,{});
      return {ok:reply.ok,body:await reply.json()};
    },
  };
  afterRollover=true;
  assert.equal((await runBDailyReady({...ctx,phase:'B_DAILY_READY_OBSERVE'},scope)).status,'B_DAILY_READY_HISTORICAL_RECONCILE');
  assert.equal(h.reads(),0);
  assert.deepEqual(actions,[]);
  afterRollover=false;
  const prepared=await runBDailyReady({...ctx,phase:'B_PREPARE_DAILY_READY_DISPATCH'},scope);
  assert.equal(prepared.status,'B_DAILY_READY_PREPARED');
  assert.equal(h.posts(),0);
  expected=prepared.approvalSha256;
  const result=await runBDailyReady({...ctx,phase:'B_DAILY_READY_DISPATCH'},scope);
  assert.equal(result.status,'B_DAILY_READY_RECORDED');
  assert.match(result.bDailyReadySha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(actions,['DISPATCH','OBSERVE']);
  assert.equal(h.posts(),1);
  assert.deepEqual(await runBDailyReady({...ctx,phase:'B_DAILY_READY_DISPATCH'},scope),result);
  afterRollover=true;
  assert.deepEqual(await runBDailyReady({...ctx,phase:'B_DAILY_READY_READ'},scope),result);
  assert.equal(h.posts(),1);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_b_daily_ready_results')).n,1);
});

test('release B DAILY READY never dispatches twice across concurrent attempts',async t=>{
  const h=await setup(t);
  const results=await Promise.all([h.run('DISPATCH'),h.run('DISPATCH')]);
  assert.equal(h.posts(),1);
  assert.ok(results.every(result=>result.outcome==='RECONCILE'));
  assert.equal((await h.run('OBSERVE')).outcome,'READY_RECORDED');
  completed(h);
});

test('release B DAILY READY and its RAW successor rerun without changing ready history',async t=>{
  const h=await setup(t);
  assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
  assert.equal((await h.run('OBSERVE')).outcome,'READY_RECORDED');
  const schema=h.sql.prepare("SELECT name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name");
  const oldSchema=schema.all();
  const proof=await h.read('SELECT * FROM serial_pilot_release_b_daily_ready_results');
  const release=migrationFiles({draft:false});
  const first=release.findIndex(file=>file.name==='0081_issue348_release_b_daily_ready.sql');
  assert.ok(first>=0);
  // Later release migrations extend the same guards. Replay the ordered suffix as one chain.
  for(const file of release.slice(first)) h.sql.exec(readFileSync(file.url,'utf8'));
  assert.deepEqual(schema.all(),oldSchema);
  assert.deepEqual(await h.read('SELECT * FROM serial_pilot_release_b_daily_ready_results'),proof);
  completed(h);
  assert.equal(h.sql.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  assert.deepEqual(h.sql.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('READY refuses to advance after Google-only DAILY carrier drift',async t=>{
  for(const mutate of ['deleteDaily','changeDaily','duplicateDaily']) await t.test(mutate,async t=>{
    const h=await setup(t);
    h[mutate]();
    assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
    assert.equal(h.posts(),0);
    assert.equal(await h.read('SELECT next_stage FROM serial_pilot_release_b_daily_ready_results'),null);
  });
  await t.test('a late edit during final reports',async t=>{
    const h=await setup(t,'late-report-drift');
    assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
    assert.equal(h.posts(),0);
    assert.equal(await h.read('SELECT dispatch_token FROM serial_pilot_release_b_daily_ready_spends'),null);
  });
  await t.test('OBSERVE after a lost READY reply',async t=>{
    const h=await setup(t,'lost');
    assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
    assert.equal(h.posts(),1);
    h.deleteDaily();
    assert.equal((await h.run('OBSERVE')).outcome,'RECONCILE');
    assert.equal(await h.read('SELECT next_stage FROM serial_pilot_release_b_daily_ready_results'),null);
  });
});

test('READY rejects a missing apply action even if its trigger name survives on grants',async t=>{
  const h=await setup(t);
  h.sql.exec(`DROP TRIGGER serial_pilot_release_b_daily_ready_result_apply;
    CREATE TRIGGER serial_pilot_release_b_daily_ready_result_apply AFTER INSERT ON serial_pilot_release_b_daily_ready_grants
    BEGIN SELECT 1; END`);
  assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
  assert.equal(h.posts(),0);
  assert.equal((await h.read('SELECT status FROM sync_jobs WHERE job_id=?',jobId)).status,'PROCESSING');
  assert.equal(await h.read('SELECT next_stage FROM serial_pilot_release_b_daily_ready_results'),null);
});

test('READY refuses overlapping live dispatch grants for different Workers',async t=>{
  const h=await setup(t);
  const issue=()=>h.sql.prepare(`INSERT INTO serial_pilot_release_b_daily_ready_grants
    (grant_digest,round_id,proof_digest,owner_grant_digest,worker_version,reader_digest,external_fence_digest,mode,attempt_token,approved_at,expires_at)
    SELECT ?,round_id,proof_digest,owner_grant_digest,?,reader_digest,external_fence_digest,mode,attempt_token,
      strftime('%Y-%m-%dT%H:%M:%fZ','now'),expires_at FROM serial_pilot_release_b_daily_ready_grants WHERE grant_digest=?`)
    .run('8'.repeat(64),'78888888-8888-4888-8888-888888888888',readyGrant);
  assert.throws(issue,/release B READY grant fenced/);
  const insert='serial_pilot_release_b_daily_ready_grant_insert';
  const stored=h.sql.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(insert).sql;
  h.sql.exec(`DROP TRIGGER ${insert}`);
  try { issue(); } finally { h.sql.exec(stored); }
  assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
  assert.equal(h.posts(),0);
  h.sql.prepare("UPDATE serial_pilot_release_b_daily_ready_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?").run(readyGrant);
  const newWorker='78888888-8888-4888-8888-888888888888';
  h.env.CF_VERSION_METADATA={id:newWorker};
  const selection={...h.selection,grantDigest:'8'.repeat(64)};
  assert.equal((await h.settleReleaseBDailyReady(h.env,selection,newWorker,'DISPATCH')).outcome,'RECONCILE');
  assert.equal(h.posts(),1);
});

test('READY never reports a current cursor from an inert result trigger or a historical receipt',async t=>{
  await t.test('inert trigger on the correct table',async t=>{
    const h=await setup(t);
    assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
    const name='serial_pilot_release_b_daily_ready_result_apply';
    const canonical=h.sql.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(name).sql;
    h.sql.exec(`DROP TRIGGER ${name}; ${canonical.replace('BEGIN','WHEN 0 BEGIN')}`);
    assert.equal((await h.run('OBSERVE')).outcome,'RECONCILE');
    assert.equal((await h.read('SELECT status FROM sync_jobs WHERE job_id=?',jobId)).status,'PROCESSING');
    assert.equal((await h.read('SELECT state FROM stable_recovery_operations WHERE epoch_id=?',epoch)).state,'ADMITTED');
  });
  await t.test('advanced job sees only historical READY proof',async t=>{
    const h=await setup(t);
    assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
    assert.equal((await h.run('OBSERVE')).outcome,'READY_RECORDED');
    const name='serial_pilot_release_b_job_update';
    const canonical=h.sql.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(name).sql;
    h.sql.exec(`DROP TRIGGER ${name}; UPDATE sync_jobs SET status='PROCESSING',attempt_count=2,lease_token='synthetic-RAW'
      WHERE job_id='${jobId}'; ${canonical}`);
    const reads=h.reads();
    assert.equal((await h.run('OBSERVE')).outcome,'READY_HISTORY');
    assert.equal(h.reads(),reads);
    assert.equal(h.posts(),1);
  });
});

test('READY cannot replace a prepared attempt with no recorded spend',async t=>{
  const h=await setup(t);
  intercept(h,'serial_pilot_release_b_daily_ready_attempts',async run=>{
    await run();
    throw Error('synthetic committed prepare response lost');
  });
  assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
  assert.equal(h.posts(),0);
  const attempt=await h.read('SELECT attempt_token FROM serial_pilot_release_b_daily_ready_attempts');
  const issue=(mode,token)=>h.sql.prepare(`INSERT INTO serial_pilot_release_b_daily_ready_grants
    (grant_digest,round_id,proof_digest,owner_grant_digest,worker_version,reader_digest,external_fence_digest,mode,attempt_token,approved_at,expires_at)
    SELECT ?,round_id,proof_digest,owner_grant_digest,worker_version,reader_digest,external_fence_digest,?,?,
      strftime('%Y-%m-%dT%H:%M:%fZ','now'),expires_at FROM serial_pilot_release_b_daily_ready_grants WHERE grant_digest=?`)
    .run('8'.repeat(64),mode,token,readyGrant);
  h.sql.exec("UPDATE serial_pilot_release_b_daily_ready_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  assert.throws(()=>issue('DISPATCH',null),/release B READY grant fenced/);
  assert.throws(()=>issue('OBSERVE',attempt.attempt_token),/release B READY grant fenced/);
});

test('READY proves the current source with a replacement verifier after the DAILY lease and verification grant expire',async t=>{
  const h=await setup(t);
  const clock=new DatabaseSync(':memory:');
  t.after(()=>clock.close());
  const future=new Date(Date.now()+16*60_000).toISOString();
  h.sql.function('strftime',{deterministic:true,varargs:true},(format,time,...modifiers)=>
    clock.prepare(`SELECT strftime(${['?','?',...modifiers.map(()=>'?')].join(',')}) AS at`)
      .get(format,time==='now'?future:time,...modifiers).at);
  assert.equal((await h.read("SELECT lease_until<strftime('%Y-%m-%dT%H:%M:%fZ','now') AS expired FROM serial_pilot_release_b_first_leases")).expired,1);
  const newGrant='b'.repeat(63)+'1';
  h.sql.prepare(`INSERT INTO serial_pilot_release_b_daily_ready_grants
    (grant_digest,round_id,proof_digest,owner_grant_digest,worker_version,reader_digest,external_fence_digest,mode,attempt_token,approved_at,expires_at)
    SELECT ?,round_id,proof_digest,owner_grant_digest,worker_version,reader_digest,external_fence_digest,mode,attempt_token,
      strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 minutes')
    FROM serial_pilot_release_b_daily_ready_grants WHERE grant_digest=?`).run(newGrant,readyGrant);
  const run=kind=>h.settleReleaseBDailyReady(h.env,{...h.selection,grantDigest:newGrant},readyWorker,kind);
  assert.equal((await run('DISPATCH')).outcome,'RECONCILE');
  assert.equal(h.posts(),1);
  assert.equal((await run('OBSERVE')).outcome,'READY_RECORDED');
  completed(h);
});

test('READY rejects notice changes during the final DAILY values read',async t=>{
  await t.test('READY time reverts during OBSERVE',async t=>{
    const h=await setup(t,'late-ready-reversion');
    assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
    assert.equal(h.posts(),1);
    const readJob=()=>h.read('SELECT status,lease_token,lease_until FROM sync_jobs WHERE job_id=?',jobId);
    const original=await readJob();
    assert.equal(original.status,'PROCESSING');
    assert.ok(original.lease_token);
    assert.equal((await h.run('OBSERVE')).outcome,'RECONCILE');
    assert.equal(h.posts(),1);
    assert.equal(await h.read('SELECT next_stage FROM serial_pilot_release_b_daily_ready_results'),null);
    assert.deepEqual(await readJob(),original);
    assert.equal((await h.read('SELECT state FROM stable_recovery_operations WHERE epoch_id=?',epoch)).state,'ADMITTED');
    assert.deepEqual(await h.read('SELECT * FROM stable_workbook_claims WHERE operation_token=?',claim),h.sentinel);
  });
  await t.test('Pause time changes during DISPATCH',async t=>{
    const h=await setup(t,'late-pause-drift');
    assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
    assert.equal(h.posts(),0);
    assert.equal(await h.read('SELECT dispatch_token FROM serial_pilot_release_b_daily_ready_spends'),null);
  });
});

const rawGrant='6'.repeat(64),rawFence='7'.repeat(64),rawWorker='78888888-8888-4888-8888-888888888888';

async function setupRawAdmission(t,{workerd=false,label,clock,physical,namedRangeDrift=false,latePhysicalDrift=false,reportsDrift=false,
  grantExpiry='+5 minutes',lateRead,detailItems,protectedSpend=false,seedAdmissionGrant=!protectedSpend}={}) {
  const {admitReleaseBRaw,readReleaseBRawAdmission,releaseBRawReaderDigest}=require('../dist/sheets/release-b-raw-admission.js');
  const formula='=SUM(1,2)';
  const report={sheetId:5,sheetName:'report',row:1,column:1,after:createHash('sha256').update(formula).digest('hex')};
  const h=await setup(t,'ack',false,[report],detailItems,protectedSpend,true);
  assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
  assert.equal((await h.run('OBSERVE')).outcome,'READY_RECORDED');
  h.transport.mock.restore();
  const ready=h.sql.prepare(`SELECT a.ready_status,a.ready_stamp,r.verified_at,r.observation_digest
    FROM serial_pilot_release_b_daily_ready_attempts a JOIN serial_pilot_release_b_daily_ready_results r USING(round_id)`).get();
  const readyDigest=ready.observation_digest;
  const old=Date.now()-90000;
  h.sql.prepare("UPDATE stable_sheet_pacing SET last_admission_ms=?,window_minute=? WHERE spreadsheet_id='book'")
    .run(old,Math.floor(old/60000));
  h.env.CF_VERSION_METADATA={id:rawWorker};
  h.env.ISSUE348_ROUND_B_RAW_ADMISSION_ENABLED='true';
  const externalFenceDigest=protectedSpend?'e'.repeat(64):rawFence;
  const selection={roundId:round,fingerprint:'a'.repeat(64),jobId,readyDigest,grantDigest:rawGrant,externalFenceDigest};
  const reader=await releaseBRawReaderDigest(email);
  if(seedAdmissionGrant)h.sql.prepare(`INSERT INTO serial_pilot_release_b_raw_grants
    (grant_digest,round_id,job_id,ready_digest,worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now',?))`)
    .run(rawGrant,round,jobId,readyDigest,rawWorker,reader,externalFenceDigest,ready.verified_at,grantExpiry);
  const db=workerd?await workerdFixture(t,h.sql):h.DB;
  h.env.DB=db;
  let reads=0,pairs=0,renames=0;
  t.mock.method(globalThis,'fetch',async (input,init)=>{
    const url=new URL(input);
    assert.equal(url.origin,'https://sheets.googleapis.com');
    assert.equal(init.method??'GET','GET');
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer synthetic-token');
    reads++;
    if(url.pathname==='/v4/spreadsheets/book/values:batchGet'){
      assert.equal(url.searchParams.get('valueRenderOption'),'FORMULA');
      assert.deepEqual(url.searchParams.getAll('ranges'),["'report'!A1:A1"]);
      return Response.json({spreadsheetId:'book',valueRanges:[{range:"report!A1:A1",majorDimension:'ROWS',
        values:[[reportsDrift?'=SUM(1,3)':formula]]}]});
    }
    assert.equal(url.pathname,'/v4/spreadsheets/book');
    const ranged=url.searchParams.has('ranges');
    if(ranged)pairs++;
    const changed=ranged?await lateRead?.(h,pairs):undefined;
    const pair=changed??[label??ready.ready_status,clock??ready.ready_stamp];
    const tabTitles=[h.env.SHEET_EXPENSE_DAILY,h.env.CONTINUOUS_DAILY_SHEET,
      h.env.CONTINUOUS_RAW_SHEET,h.env.CONTINUOUS_DETAIL_SHEET,'report'];
    const tabs=tabTitles.map((title,index)=>({
      properties:{title,sheetId:index+1,gridProperties:{rowCount:20,columnCount:index>=2?26:29,frozenRowCount:2}},
    }));
    if (physical || latePhysicalDrift&&pairs===1&&!ranged&&reads>=5) {
      tabs[2].properties.title='wrong';
      renames++;
    }
    const sheet={...tabs[0],data:pair.map((value,index)=>({startColumn:index+1,rowData:[{values:[{userEnteredValue:{stringValue:value}}]}]}))};
    return Response.json({spreadsheetId:'book',sheets:ranged?[sheet]:tabs,namedRanges:['MLP_DAILY_STATUS','MLP_DAILY_STATUS_TIME']
      .map((name,index)=>({name,namedRangeId:[namedRangeDrift?'different-status-id':'pause-status','pause-time'][index],
        range:{sheetId:1,startRowIndex:0,endRowIndex:1,startColumnIndex:index+1,endColumnIndex:index+2}}))});
  });
  return {...h,db,ready,selection,rawReader:reader,admitReleaseBRaw,readReleaseBRawAdmission,reads:()=>reads,
    renames:()=>renames,admit:(env=h.env,key=selection)=>admitReleaseBRaw(env,job,key)};
}

test('release B RAW admission advances the exact READY once with no Google write',async t=>{
  const h=await setupRawAdmission(t);
  const original=h.sql.prepare('SELECT * FROM serial_pilot_release_b_daily_ready_results').get();
  const results=await Promise.all([h.admit(),h.admit()]);
  const owners=results.filter(result=>result.outcome==='ADMITTED');
  assert.equal(owners.length,1);
  const row=h.sql.prepare('SELECT * FROM serial_pilot_release_b_raw_admissions').get();
  assert.equal(row.lease_token,owners[0].leaseToken);
  const head=h.sql.prepare("SELECT operation_token,state,phase,notice_stamp FROM stable_workbook_claims WHERE spreadsheet_id='book'").get();
  assert.deepEqual({...head},{operation_token:row.operation_token,state:'HELD',phase:'SERIAL_PILOT_ADOPTED',notice_stamp:null});
  assert.equal(h.sql.prepare('SELECT count(*) AS n FROM stable_recovery_operations WHERE state=\'ADMITTED\'').get().n,1);
  assert.deepEqual(h.sql.prepare('SELECT * FROM serial_pilot_release_b_daily_ready_results').get(),original);
  assert.deepEqual(await h.admit(),{outcome:'UNVERIFIED'});
  assert.equal(h.posts(),1,'the only Google POST was the fixture’s previous READY');
});

test('Production RAW admission needs the protected DAILY spend even with an otherwise valid READY receipt',async t=>{
  const h=await setupRawAdmission(t);
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',STABLE_RECOVERY_GATE_ENABLED:'false',
    MONTHLY_REPORT_OPERATOR_ENABLED:'true'});
  assert.deepEqual(await h.admit(),{outcome:'UNVERIFIED'});
  assert.equal(h.reads(),0);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_b_raw_admissions')).n,0);
});

test('protected RAW admission recovers one original Workerd lease after losing the Worker reply',async t=>{
  const h=await setupRawAdmission(t,{workerd:true,protectedSpend:true});
  const {runBRawAdmission}=await import('../scripts/prod-issue348-b-raw-admission.mjs');
  const {handleAdmin}=require('../dist/admin/handler.js');
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const auth='synthetic-private-token-'.repeat(3);
  const scope={round_id:round,spreadsheet_id:'book'};
  Object.assign(h.env,{ADMIN_TOKEN:auth,ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true'});
  let approval,actions=0;
  const ctx={sha:'a'.repeat(40),version:rawWorker,databaseId:'synthetic-d1',backupCreatedAt:Date.now(),
    env:{ORIGIN_FINGERPRINT:'a'.repeat(64),ROUND_ID_SHA256:hash(round),ROUND_B_DAILY_READY_SHA256:h.ready.observation_digest,
      ORIGIN_WRITER_SHA256:hash(email),ORIGIN_FENCE_SHA256:'e'.repeat(64),EXPECTED_WORKER_VERSION_SHA256:hash(rawWorker),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,params=[])=>{
      const result=await h.db.prepare(sql).bind(...params.map(String)).all();
      assert.equal(result.success,true);
      return result.results;
    },
    verifyProfile:async(version,flags)=>{
      assert.equal(version,rawWorker);
      assert.equal(flags.ISSUE348_ROUND_B_RAW_ADMISSION_ENABLED,'true');
    },
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),bRawReaderSha256:h.rawReader}),
    requireOwnerApproval:async(value)=>assert.equal(value,'Approved #348 B RAW admission SHA-256: '+approval),
    preflightWrite:async()=>{},
    admin:async body=>{
      actions++;
      const reply=await handleAdmin(new Request('https://example.invalid/admin/stable-sync/serial-round-recovery',{
        method:'POST',headers:{authorization:'Bearer '+auth,'x-malipang-expected-worker-version':rawWorker},
        body:JSON.stringify(body),
      }),h.env,{});
      assert.equal((await reply.json()).outcome,'ADMITTED');
      throw Error('synthetic Worker ACK lost');
    },
  };
  const prepared=await runBRawAdmission({...ctx,phase:'B_PREPARE_RAW_ADMISSION'},scope);
  assert.equal(prepared.status,'B_RAW_ADMISSION_PREPARED');
  approval=prepared.approvalSha256;
  assert.equal(h.reads(),0);
  await assert.rejects(runBRawAdmission({...ctx,phase:'B_RAW_ADMISSION'},scope),/ISSUE348_B_RAW_ADMISSION_READBACK_REQUIRED/);
  const result=await runBRawAdmission({...ctx,phase:'B_RAW_ADMISSION_READ'},scope);
  assert.equal(result.status,'B_RAW_ADMISSION_RECORDED');
  assert.match(result.bRawAdmissionSha256,/^[a-f0-9]{64}$/);
  assert.equal(actions,1);
  const reads=h.reads();
  assert.ok(reads>0);
  assert.deepEqual(await runBRawAdmission({...ctx,phase:'B_RAW_ADMISSION'},scope),result);
  assert.equal(h.reads(),reads);
  assert.equal(actions,1);
  assert.equal(h.posts(),1);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_b_raw_admissions')).n,1);
  assert.equal((await h.read('SELECT attempt_count FROM sync_jobs WHERE job_id=?',jobId)).attempt_count,2);
});

function rawAdmissionState(sql) {
  return {
    job:sql.prepare('SELECT * FROM sync_jobs WHERE job_id=?').get(jobId),
    claims:sql.prepare('SELECT * FROM stable_workbook_claims ORDER BY spreadsheet_id').all(),
    operations:sql.prepare('SELECT * FROM stable_recovery_operations ORDER BY operation_token').all(),
    pacing:sql.prepare('SELECT * FROM stable_sheet_pacing ORDER BY spreadsheet_id').all(),
    admissions:sql.prepare('SELECT * FROM serial_pilot_release_b_raw_admissions ORDER BY round_id').all(),
  };
}

test('release B RAW admission retains READY on bad authority, physical drift or partial D1 failure',async t=>{
  const cases=[
    {name:'wrong expense source version',message:{...job,entityVersion:2},beforeProvider:true},
    {name:'wrong exact stage grant',change:h=>{h.selection.grantDigest='e'.repeat(64);},beforeProvider:true},
    {name:'replacement worker without own grant',change:h=>{h.env.CF_VERSION_METADATA={id:worker};},beforeProvider:true},
    {name:'expired fresh grant',options:{grantExpiry:'0.05 seconds'},
      change:()=>new Promise(resolve=>setTimeout(resolve,60)),beforeProvider:true},
    {name:'source revision already changed',change:h=>h.sql.exec('UPDATE stable_source_revision SET revision=revision+1 WHERE singleton=1'),beforeProvider:true},
    {name:'wrong READY label despite matching time',options:{label:'พร้อมแก้ไข'}},
    {name:'wrong exact READY time',options:{clock:'2026-12-03 00:00:00'}},
    {name:'moved named identity',options:{namedRangeDrift:true}},
    {name:'wrong physical RAW sheet',options:{physical:true}},
    {name:'current report formula drift',options:{reportsDrift:true}},
    {name:'READY changed after report read',options:{lateRead:(_h,pair)=>pair===2?['พร้อมแก้ไข','2026-12-03 00:00:01']:undefined}},
    {name:'source changed during last Sheets read',options:{lateRead:(h,pair)=>{
      if(pair===2)h.sql.exec('UPDATE stable_source_revision SET revision=revision+1 WHERE singleton=1');
    }}},
    {name:'insufficient workbook pacing',change:h=>h.sql.prepare("UPDATE stable_sheet_pacing SET last_admission_ms=?").run(Date.now())},
    {name:'operation insertion fails and rolls back pacing, lease and claim',change:h=>h.sql.exec(`CREATE TRIGGER raw_fixture_failure
      BEFORE INSERT ON stable_recovery_operations WHEN NEW.epoch_id='${epoch}'
      BEGIN SELECT RAISE(ABORT,'synthetic RAW operation failure'); END;`)},
  ];
  for(const {name,options,change,beforeProvider,message=job} of cases)await t.test(name,async sub=>{
    const h=await setupRawAdmission(sub,options);
    await change?.(h);
    const before=rawAdmissionState(h.sql);
    assert.deepEqual(await h.admitReleaseBRaw(h.env,message,h.selection),{outcome:'UNVERIFIED'});
    assert.deepEqual(rawAdmissionState(h.sql),before);
    assert.equal(h.reads()===0,Boolean(beforeProvider));
    assert.equal(h.posts(),1);
  });
});

test('release B RAW admission recovers one Workerd D1 ACK without a replay or provider permission',async t=>{
  const h=await setupRawAdmission(t,{workerd:true});
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const {claimSheetSyncJob}=require('../dist/sheets/sync.js');
  let lost=0;
  const lostAck=new Proxy(h.db,{get(target,member){
    const value=Reflect.get(target,member);
    if(member==='batch')return async statements=>{
      await target.batch(statements);
      lost++;
      throw Error('synthetic committed D1 ACK lost');
    };
    return typeof value==='function'?value.bind(target):value;
  }});
  const invocation=new InvocationBindingBudget({d1:50,queue:1});
  const env={...h.env,DB:invocation.wrapD1(lostAck),JOB_QUEUE:invocation.wrapQueue(h.env.JOB_QUEUE)};
  const result=await h.admit(env);
  const counts=invocation.snapshot().used;
  t.diagnostic(`RAW admission used ${counts.d1} real Workerd D1 binding calls and ${h.reads()} mocked provider GETs`);
  assert.equal(result.outcome,'ADMITTED');
  assert.equal(lost,1);
  assert.ok(counts.d1>0&&counts.d1<=50);
  assert.equal(counts.queue,0);
  const row=await h.db.prepare('SELECT * FROM serial_pilot_release_b_raw_admissions').first();
  assert.deepEqual([row.operation_token,row.lease_token],[result.operationToken,result.leaseToken]);
  const original=await h.readReleaseBRawAdmission(h.env,h.selection);
  assert.equal(original.outcome,'ADMISSION_RECORDED');
  const priorReads=h.reads();
  assert.deepEqual(await h.admit(),{outcome:'UNVERIFIED'});
  assert.equal(h.reads(),priorReads);
  await h.db.prepare("UPDATE serial_pilot_release_b_raw_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").run();
  const stale={...h.env,CF_VERSION_METADATA:{id:worker},ISSUE348_ROUND_B_RAW_ADMISSION_ENABLED:'false',
    ISSUE348_ROUND_B_RESERVATION_ENABLED:'false',STABLE_PHASE1_ENABLED:'false'};
  assert.deepEqual(await h.readReleaseBRawAdmission(stale,h.selection),original);
  assert.deepEqual(await h.readReleaseBRawAdmission(stale,{...h.selection,readyDigest:'e'.repeat(64)}),{outcome:'UNVERIFIED'});
  await assert.rejects(claimSheetSyncJob(stale,job,Date.now()+16*60000),/RELEASE_B_QUEUE_FENCED/);
  await assert.rejects(h.db.prepare('DELETE FROM stable_workbook_claims WHERE operation_token=?')
    .bind(row.operation_token).run(),/release B RAW claim fenced/);
  await assert.rejects(h.db.prepare("UPDATE stable_workbook_claims SET phase='OPERATION' WHERE operation_token=?")
    .bind(row.operation_token).run(),/release B workbook claim retained/);
  await assert.rejects(h.db.prepare("UPDATE stable_recovery_operations SET state='VERIFIED',verified_at='now' WHERE operation_token=?")
    .bind(row.operation_token).run(),/release B provider operation fenced/);
  await assert.rejects(h.db.prepare("INSERT INTO atomic_daily_marker_reservations VALUES('book',3,'synthetic','unscoped',1,?,'now')")
    .bind(row.operation_token).run(),/release B RAW provider marker fenced/);
  await assert.rejects(h.db.prepare(`INSERT INTO stable_projection_writes VALUES
    ('book','EXPENSE','unscoped','EXPENSE_RAW',3,'raw_new',1,?,?,'IN_FLIGHT','now')`)
    .bind('0'.repeat(64),row.operation_token).run(),/release B RAW provider journal fenced/);
  assert.ok(await claimSheetSyncJob(stale,{...job,entityKey:'unscoped',traceId:'ordinary'}));
  assert.equal((await h.db.prepare('SELECT count(*) AS n FROM serial_pilot_release_b_raw_admissions').first()).n,1);
  assert.equal(h.posts(),1);
});

test('release B RAW admission retains immutable evidence on migration rerun',async t=>{
  const h=await setupRawAdmission(t);
  assert.equal((await h.admit()).outcome,'ADMITTED');
  const before=rawAdmissionState(h.sql);
  const original=await h.readReleaseBRawAdmission(h.env,h.selection);
  h.sql.exec(readFileSync(new URL('../migrations/0082_issue348_release_b_raw_admission.sql',import.meta.url),'utf8'));
  assert.deepEqual(rawAdmissionState(h.sql),before);
  assert.deepEqual(await h.readReleaseBRawAdmission(h.env,h.selection),original);
  assert.deepEqual(h.sql.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('release B RAW admission withholds tokens if its grant is revoked while its D1 ACK is lost',async t=>{
  const h=await setupRawAdmission(t);
  const batch=h.DB.batch;
  h.DB.batch=async function(statements){
    await batch.call(this,statements);
    h.sql.exec("UPDATE serial_pilot_release_b_raw_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
    throw Error('synthetic ACK lost after grant revocation');
  };
  assert.deepEqual(await h.admit(),{outcome:'UNVERIFIED'});
  const row=h.sql.prepare('SELECT * FROM serial_pilot_release_b_raw_admissions').get();
  assert.ok(row.lease_token);
  assert.deepEqual(await h.admit(),{outcome:'UNVERIFIED'});
  assert.equal((await h.readReleaseBRawAdmission(h.env,h.selection)).outcome,'ADMISSION_RECORDED');
  assert.deepEqual(h.sql.prepare('SELECT * FROM serial_pilot_release_b_raw_admissions').get(),row);
  assert.equal(h.posts(),1);
});

test('release B RAW admits one live grant and rejects the replaced Worker',async t=>{
  const h=await setupRawAdmission(t);
  const replacement='79999999-9999-4999-8999-999999999999';
  const grantDigest='8'.repeat(64);
  const insert=()=>h.sql.prepare(`INSERT INTO serial_pilot_release_b_raw_grants
    SELECT ?,round_id,job_id,ready_digest,?,reader_digest,external_fence_digest,
      strftime('%Y-%m-%dT%H:%M:%fZ','now'),expires_at,NULL
    FROM serial_pilot_release_b_raw_grants WHERE grant_digest=?`).run(grantDigest,replacement,rawGrant);
  assert.throws(insert,/release B RAW grant unverified/);
  h.sql.exec("UPDATE serial_pilot_release_b_raw_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  insert();
  assert.deepEqual(await h.admit(),{outcome:'UNVERIFIED'});
  assert.equal(h.reads(),0);
  assert.equal((await h.admit({...h.env,CF_VERSION_METADATA:{id:replacement}},{...h.selection,grantDigest})).outcome,'ADMITTED');
});

test('release B RAW rejects overlapping grants retained before the guard was repaired',async t=>{
  const h=await setupRawAdmission(t);
  const guard=h.sql.prepare("SELECT sql FROM sqlite_schema WHERE name='serial_pilot_release_b_raw_grant_insert'").get().sql;
  h.sql.exec('DROP TRIGGER serial_pilot_release_b_raw_grant_insert');
  h.sql.prepare(`INSERT INTO serial_pilot_release_b_raw_grants
    SELECT ?,round_id,job_id,ready_digest,?,reader_digest,external_fence_digest,approved_at,expires_at,NULL
    FROM serial_pilot_release_b_raw_grants WHERE grant_digest=?`).run('8'.repeat(64),'79999999-9999-4999-8999-999999999999',rawGrant);
  h.sql.exec(guard);
  assert.deepEqual(await h.admit(),{outcome:'UNVERIFIED'});
  assert.equal(h.reads(),0);
  assert.equal(h.sql.prepare('SELECT count(*) AS n FROM serial_pilot_release_b_raw_admissions').get().n,0);
});

test('release B RAW rejects a wrong-table or no-op apply trigger',async t=>{
  const name='serial_pilot_release_b_raw_admission_apply';
  for(const table of ['stable_sheet_pacing','serial_pilot_release_b_raw_admissions'])await t.test(table,async sub=>{
    const h=await setupRawAdmission(sub);
    h.sql.exec(`DROP TRIGGER ${name}; CREATE TRIGGER ${name} AFTER INSERT ON ${table} BEGIN SELECT 1; END;`);
    assert.deepEqual(await h.admit(),{outcome:'UNVERIFIED'});
    assert.equal(h.reads(),0);
    assert.equal(h.sql.prepare('SELECT count(*) AS n FROM serial_pilot_release_b_raw_admissions').get().n,0);
  });
});

test('release B RAW history rejects an orphan even after canonical schema is restored',async t=>{
  const h=await setupRawAdmission(t);
  const names=['serial_pilot_release_b_raw_admission_guard','serial_pilot_release_b_raw_admission_apply'];
  const ddl=names.map(name=>h.sql.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(name).sql);
  h.sql.exec(names.map(name=>`DROP TRIGGER ${name};`).join(''));
  h.sql.prepare(`INSERT INTO serial_pilot_release_b_raw_admissions
    VALUES(?,?,0,?,?,55,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+15 minutes'))`)
    .run(round,rawGrant,'88888888-8888-4888-8888-888888888888','99999999-9999-4999-8999-999999999999');
  h.sql.exec(ddl.join(';'));
  assert.deepEqual(await h.readReleaseBRawAdmission(h.env,h.selection),{outcome:'UNVERIFIED'});
});

test('release B RAW history retains the exact operation after a later verified transition',async t=>{
  const h=await setupRawAdmission(t);
  const result=await h.admit();
  assert.equal(result.outcome,'ADMITTED');
  const historical=await h.readReleaseBRawAdmission(h.env,h.selection);
  const name='serial_pilot_release_b_adoption_no_operation_update';
  const guard=h.sql.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(name).sql;
  h.sql.exec(`DROP TRIGGER ${name};`);
  h.sql.prepare("UPDATE stable_recovery_operations SET state='VERIFIED',verified_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE operation_token=?")
    .run(result.operationToken);
  h.sql.exec(guard);
  assert.deepEqual(await h.readReleaseBRawAdmission(h.env,h.selection),historical);
  assert.deepEqual(await h.admit(),{outcome:'UNVERIFIED'});
});

test('release B RAW rejects a target rename in the final READY structure read',async t=>{
  const h=await setupRawAdmission(t,{latePhysicalDrift:true});
  const before=rawAdmissionState(h.sql);
  assert.deepEqual(await h.admit(),{outcome:'UNVERIFIED'});
  assert.equal(h.reads(),5);
  assert.equal(h.renames(),1);
  assert.deepEqual(rawAdmissionState(h.sql),before);
});

test('release B RAW rejects a corrupted grant overlap introduced during the last provider read',async t=>{
  const h=await setupRawAdmission(t,{lateRead:(fixture,pair)=>{
    if(pair!==2)return;
    const guard='serial_pilot_release_b_raw_grant_insert';
    const ddl=fixture.sql.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(guard).sql;
    fixture.sql.exec(`DROP TRIGGER ${guard};`);
    fixture.sql.prepare(`INSERT INTO serial_pilot_release_b_raw_grants
      SELECT ?,round_id,job_id,ready_digest,?,reader_digest,external_fence_digest,approved_at,expires_at,NULL
      FROM serial_pilot_release_b_raw_grants WHERE grant_digest=?`).run('8'.repeat(64),'79999999-9999-4999-8999-999999999999',rawGrant);
    fixture.sql.exec(ddl);
  }});
  const before=rawAdmissionState(h.sql);
  assert.deepEqual(await h.admit(),{outcome:'UNVERIFIED'});
  assert.equal(h.reads(),6);
  assert.deepEqual(rawAdmissionState(h.sql),before);
});

async function setupRawPause(t,{workerd=false,mode='ACK',detailItems,protectedSpend=false,seedPauseGrant=true}={}) {
  const h=await setupRawAdmission(t,{detailItems,protectedSpend,seedAdmissionGrant:true});
  const admitted=await h.admit();
  assert.equal(admitted.outcome,'ADMITTED');
  const {stableNoticeTimestamp}=require('../dist/sheets/stable-edit-notice.js');
  // The provider needs a distinguishable stamp for both cells to prove the send.
  if (stableNoticeTimestamp()===h.ready.ready_stamp) {
    await new Promise(resolve=>setTimeout(resolve,1005-Date.now()%1000));
  }
  h.sql.exec(readFileSync(new URL('../migrations/0083_issue348_release_b_raw_pause.sql',import.meta.url),'utf8'));
  const {transitionReleaseBRawPause,releaseBRawPauseReaderDigest}=require('../dist/sheets/release-b-raw-pause.js');
  const writer='8'.repeat(64),reader='9'.repeat(64),externalFenceDigest=protectedSpend?'e'.repeat(64):'3'.repeat(64);
  const readerDigest=await releaseBRawPauseReaderDigest(email);
  const grant=async (db,digest,grantMode,attempt=null,version=rawWorker)=>db.prepare(`INSERT INTO serial_pilot_release_b_raw_pause_grants
    (grant_digest,round_id,owner_grant_digest,admission_grant_digest,operation_token,lease_token,worker_version,reader_digest,
     external_fence_digest,mode,observer_attempt_token,approved_at,expires_at)
    SELECT ?,r.round_id,r.owner_grant_digest,a.grant_digest,a.operation_token,a.lease_token,?,?,?,?,?,
      strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 minutes')
      FROM serial_pilot_release_b_reservations r JOIN serial_pilot_release_b_raw_admissions a USING(round_id)`)
    .bind(digest,version,readerDigest,externalFenceDigest,grantMode,attempt).run();
  const db=workerd?await workerdFixture(t,h.sql):h.DB;
  h.env.DB=db;
  h.env.ISSUE348_ROUND_B_RAW_PAUSE_ENABLED='true';
  if(seedPauseGrant)await grant(db,writer,'DISPATCH');
  const select=digest=>({ ...h.selection, grantDigest:digest, admissionGrantDigest:h.selection.grantDigest,
    operationToken:admitted.operationToken,leaseToken:admitted.leaseToken,externalFenceDigest });
  const read=(sql,...args)=>db.prepare(sql).bind(...args).first();
  const state=async()=>Promise.all([
    read('SELECT * FROM sync_jobs WHERE job_id=?',jobId),
    read('SELECT * FROM stable_workbook_claims WHERE operation_token=?',admitted.operationToken),
    read('SELECT * FROM stable_recovery_operations WHERE operation_token=?',admitted.operationToken),
    read("SELECT * FROM stable_sheet_pacing WHERE spreadsheet_id='book'"),
  ]);
  const before=await state();
  let pair=[h.ready.ready_status,h.ready.ready_stamp],posts=0,tabChanged=false,latePair=null,afterReport,finalTargetDrift;
  const stampReady=pair[1];
  const noticeIdentity=['pause-status','pause-time'];
  t.mock.method(globalThis,'fetch',async (input,init)=>{
    const url=new URL(input);
    assert.equal(url.origin,'https://sheets.googleapis.com');
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer synthetic-token');
    if (init.method==='POST') {
      posts++;
      assert.equal(url.pathname,'/v4/spreadsheets/book:batchUpdate');
      const sent=await read('SELECT request_body,pause_stamp FROM serial_pilot_release_b_raw_pause_attempts');
      assert.equal(init.body,sent.request_body);
      const {requests}=JSON.parse(init.body);
      assert.deepEqual(requests.map(request=>request.findReplace.find),[h.ready.ready_status,h.ready.ready_stamp]);
      assert.deepEqual(requests.map(request=>request.findReplace.replacement),[paused,sent.pause_stamp]);
      pair=mode==='PARTIAL'?[paused,stampReady]:[paused,sent.pause_stamp];
      if (mode==='LOST') throw new TypeError('synthetic lost provider reply');
      return Response.json({replies:[{findReplace:{valuesChanged:1,occurrencesChanged:1}},
        {findReplace:{valuesChanged:mode==='PARTIAL'?0:1,occurrencesChanged:mode==='PARTIAL'?0:1}}]});
    }
    if (url.pathname==='/v4/spreadsheets/book/values:batchGet') {
      if (latePair) pair=latePair;
      afterReport?.();
      return Response.json({spreadsheetId:'book',valueRanges:[{range:'report!A1:A1',majorDimension:'ROWS',values:[['=SUM(1,2)']]}]});
    }
    assert.equal(url.pathname,'/v4/spreadsheets/book');
    const titles=[h.env.SHEET_EXPENSE_DAILY,h.env.CONTINUOUS_DAILY_SHEET,
      tabChanged?'wrong':h.env.CONTINUOUS_RAW_SHEET,h.env.CONTINUOUS_DETAIL_SHEET,'report'];
    const tabs=titles.map((title,index)=>({
      properties:{title,sheetId:index+1,gridProperties:{rowCount:20,columnCount:index>=2?26:29,frozenRowCount:2}},
    }));
    const ranged=url.searchParams.has('ranges');
    if (!ranged && url.searchParams.get('fields').includes('namedRanges(')) finalTargetDrift?.(tabs);
    const sheet={...tabs[0],data:pair.map((value,index)=>({startColumn:index+1,
      rowData:[{values:[{userEnteredValue:{stringValue:value}}]}]}))};
    return Response.json({spreadsheetId:'book',sheets:ranged?[sheet]:tabs,namedRanges:['MLP_DAILY_STATUS','MLP_DAILY_STATUS_TIME']
      .map((name,index)=>({name,namedRangeId:noticeIdentity[index],
        range:{sheetId:1,startRowIndex:0,endRowIndex:1,startColumnIndex:index+1,endColumnIndex:index+2}}))});
  });
  const observeGrant=async (version=rawWorker)=>{
    const attempt=await read('SELECT attempt_token FROM serial_pilot_release_b_raw_pause_attempts');
    await db.prepare("UPDATE serial_pilot_release_b_raw_pause_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?").bind(writer).run();
    await grant(db,reader,'OBSERVE',attempt.attempt_token,version);
    h.env.CF_VERSION_METADATA={id:version};
  };
  return {...h,env:h.env,db,admitted,before,read,state,grant,writer,reader,readerDigest,observeGrant,posts:()=>posts,
    driftNotice:()=>{latePair=[pair[0],stampReady]},afterReport:callback=>{afterReport=callback},
    driftTarget:()=>{tabChanged=true},
    driftTargetInNotice:change=>{finalTargetDrift=change},
    run:(mode,digest=mode==='DISPATCH'?writer:reader)=>transitionReleaseBRawPause(h.env,job,select(digest),mode)};
}

test('protected RAW PAUSE reconciles the original Workerd attempt once after Google accepts and loses its reply',async t=>{
  const h=await setupRawPause(t,{workerd:true,mode:'LOST',protectedSpend:true,seedPauseGrant:false});
  const {runBRawPause}=await import('../scripts/prod-issue348-b-raw-pause.mjs');
  const {handleAdmin}=require('../dist/admin/handler.js');
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const auth='synthetic-private-token-'.repeat(3);
  const scope={round_id:round,spreadsheet_id:'book'};
  const admission=hash(JSON.stringify(['malipang-348-b-raw-admission-receipt-v1',round,jobId,h.selection.readyDigest,
    h.selection.grantDigest,h.admitted.operationToken,h.admitted.leaseToken]));
  Object.assign(h.env,{ADMIN_TOKEN:auth,ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true'});
  let approval;
  const actions=[];
  const ctx={sha:'a'.repeat(40),version:rawWorker,databaseId:'synthetic-d1',backupCreatedAt:Date.now(),
    env:{ORIGIN_FINGERPRINT:'a'.repeat(64),ROUND_ID_SHA256:hash(round),ROUND_B_RAW_ADMISSION_SHA256:admission,
      ORIGIN_WRITER_SHA256:hash(email),ORIGIN_FENCE_SHA256:h.selection.externalFenceDigest,EXPECTED_WORKER_VERSION_SHA256:hash(rawWorker),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,params=[])=>{
      const result=await h.db.prepare(sql).bind(...params.map(String)).all();
      assert.equal(result.success,true);
      return result.results;
    },
    verifyProfile:async(version,flags)=>{
      assert.equal(version,rawWorker);
      assert.equal(flags.ISSUE348_ROUND_B_RAW_PAUSE_ENABLED,'true');
    },
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),bRawPauseReaderSha256:h.readerDigest}),
    requireOwnerApproval:async(value)=>assert.equal(value,approval),
    preflightWrite:async()=>{},
    admin:async body=>{
      actions.push(body.mode);
      const reply=await handleAdmin(new Request('https://example.invalid/admin/stable-sync/serial-round-recovery',{
        method:'POST',headers:{authorization:'Bearer '+auth,'x-malipang-expected-worker-version':rawWorker},
        body:JSON.stringify(body),
      }),h.env,{});
      return {ok:reply.ok,body:await reply.json()};
    },
  };
  const prepared=await runBRawPause({...ctx,phase:'B_PREPARE_RAW_PAUSE_DISPATCH'},scope);
  assert.equal(prepared.status,'B_RAW_PAUSE_PREPARED');
  approval='Approved #348 B RAW PAUSE DISPATCH SHA-256: '+prepared.approvalSha256;
  const sent=await runBRawPause({...ctx,phase:'B_RAW_PAUSE_DISPATCH'},scope);
  assert.equal(sent.status,'B_RAW_PAUSE_NEEDS_OBSERVATION');
  assert.equal(h.posts(),1);
  assert.deepEqual(await runBRawPause({...ctx,phase:'B_RAW_PAUSE_DISPATCH'},scope),sent);
  const observe=await runBRawPause({...ctx,phase:'B_PREPARE_RAW_PAUSE_OBSERVE'},scope);
  assert.equal(observe.status,'B_RAW_PAUSE_PREPARED');
  approval='Approved #348 B RAW PAUSE OBSERVE SHA-256: '+observe.approvalSha256;
  const receipt=await runBRawPause({...ctx,phase:'B_RAW_PAUSE_OBSERVE'},scope);
  assert.equal(receipt.status,'B_RAW_PAUSE_RECORDED');
  assert.match(receipt.bRawPauseSha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(await runBRawPause({...ctx,phase:'B_RAW_PAUSE_READ'},scope),receipt);
  assert.deepEqual(actions,['DISPATCH','OBSERVE']);
  assert.equal(h.posts(),1);
  assert.deepEqual(await h.state(),h.before);
});

test('release B RAW PAUSE spends one exact request and positively observes the lost reply in Workerd',async t=>{
  const h=await setupRawPause(t,{workerd:true,mode:'LOST'});
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const send=new InvocationBindingBudget({d1:50,queue:1});
  h.env.DB=send.wrapD1(h.db);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),1);
  assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_raw_pause_results'),null);
  await h.observeGrant('79999999-9999-4999-8999-999999999999');
  const observe=new InvocationBindingBudget({d1:50,queue:1});
  h.env.DB=observe.wrapD1(h.db);
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'PAUSE_RECORDED',stage:'EXPENSE_RAW'});
  assert.equal(h.posts(),1);
  assert.deepEqual(await h.state(),h.before);
  assert.equal(await h.read('SELECT operation_token FROM continuous_ledger_write_evidence WHERE operation_token=?',h.admitted.operationToken),null);
  assert.equal(h.queue.length,0);
  t.diagnostic('RAW PAUSE D1 calls: dispatch='+send.snapshot().used.d1+' observe='+observe.snapshot().used.d1);
});

test('release B RAW PAUSE retains the lease and prevents replay when PAUSE is partial or stale',async t=>{
  for (const mode of ['PARTIAL','LATE']) await t.test(mode,async t=>{
    const h=await setupRawPause(t,{mode});
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    assert.equal(h.posts(),1);
    if (mode==='LATE') h.driftNotice();
    await h.observeGrant();
    assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
    assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_raw_pause_results'),null);
    assert.deepEqual(await h.state(),h.before);
  });
});

test('release B RAW PAUSE rejects target drift revealed only by the final notice structure',async t=>{
  for (const mode of ['DISPATCH','OBSERVE','grid']) await t.test(mode,async t=>{
    const h=await setupRawPause(t);
    if (mode==='OBSERVE') {
      assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
      assert.equal(h.posts(),1);
      await h.observeGrant();
    }
    let driftReads=0;
    h.afterReport(()=>h.driftTargetInNotice(tabs=>{
      driftReads++;
      if (mode==='grid') tabs[3].properties.gridProperties.columnCount=27;
      else tabs[2].properties.title='renamed-raw';
    }));
    const outcome=await h.run(mode==='grid'?'DISPATCH':mode);
    assert.equal(driftReads,1);
    assert.deepEqual(outcome,{outcome:'RECONCILE'});
    assert.equal(h.posts(),mode==='OBSERVE'?1:0);
    assert.equal(!!await h.read('SELECT dispatch_token FROM serial_pilot_release_b_raw_pause_spends'),mode==='OBSERVE');
    assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_raw_pause_results'),null);
    assert.deepEqual(await h.state(),h.before);
  });
});

test('release B RAW PAUSE refuses overlap, stale target and a misbound guard',async t=>{
  for (const mode of ['overlap','target','schema','profile','pacing']) await t.test(mode,async t=>{
    const h=await setupRawPause(t);
    if (mode==='overlap') await assert.rejects(h.grant(h.db,h.reader,'DISPATCH',null,'79999999-9999-4999-8999-999999999999'),/RAW PAUSE grant/);
    if (mode==='target') h.afterReport(h.driftTarget);
    if (mode==='schema') h.sql.exec(`DROP TRIGGER serial_pilot_release_b_raw_pause_spend_guard;
      CREATE TRIGGER serial_pilot_release_b_raw_pause_spend_guard BEFORE INSERT ON serial_pilot_release_b_raw_pause_spends BEGIN SELECT 1; END;`);
    if (mode==='profile') h.afterReport(()=>{h.env.STABLE_CANCELLATION_PREIMAGE_ENABLED='false'});
    if (mode==='pacing') h.afterReport(()=>h.sql.exec("UPDATE stable_sheet_pacing SET last_admission_ms=last_admission_ms+1 WHERE spreadsheet_id='book'"));
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    assert.equal(h.posts(),mode==='overlap'?1:0);
    assert.equal(!!await h.read('SELECT dispatch_token FROM serial_pilot_release_b_raw_pause_spends'),mode==='overlap');
    const retained=await h.state();
    assert.deepEqual(retained.slice(0,3),h.before.slice(0,3));
    if (mode!=='pacing') assert.deepEqual(retained[3],h.before[3]);
  });
});

test('release B RAW PAUSE consumes a lost D1 spend once and recovers its exact result ACK',async t=>{
  await t.test('lost spend stays inert',async t=>{
    const h=await setupRawPause(t);
    intercept(h,'serial_pilot_release_b_raw_pause_spends',async run=>{
      await run();
      throw Error('synthetic committed spend reply lost');
    });
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    assert.ok(await h.read('SELECT dispatch_token FROM serial_pilot_release_b_raw_pause_spends'));
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    await h.observeGrant();
    assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
    assert.equal(h.posts(),0);
    assert.deepEqual(await h.state(),h.before);
  });
  await t.test('only exact applied receipt resolves a lost result',async t=>{
    const h=await setupRawPause(t);
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    await h.observeGrant();
    const prepare=h.db.prepare;
    h.db.prepare=function(query){
      const statement=prepare.call(this,query);
      if (query.startsWith('INSERT INTO serial_pilot_release_b_raw_pause_results')) {
        const run=statement.run.bind(statement);
        statement.run=async()=>{await run();throw Error('synthetic committed result reply lost')};
      }
      return statement;
    };
    assert.deepEqual(await h.run('OBSERVE'),{outcome:'PAUSE_RECORDED',stage:'EXPENSE_RAW'});
    assert.equal(h.posts(),1);
    assert.deepEqual(await h.state(),h.before);
    const receipt=await h.read('SELECT * FROM serial_pilot_release_b_raw_pause_results');
    h.sql.exec(readFileSync(new URL('../migrations/0083_issue348_release_b_raw_pause.sql',import.meta.url),'utf8'));
    assert.deepEqual(await h.read('SELECT * FROM serial_pilot_release_b_raw_pause_results'),receipt);
    assert.throws(()=>h.sql.exec('UPDATE serial_pilot_release_b_raw_pause_results SET observation_digest=observation_digest'),/RAW PAUSE evidence retained/);
    assert.deepEqual(h.sql.prepare('PRAGMA foreign_key_check').all(),[]);
  });
});

async function setupRawLedger(t,{workerd=false,mode='ACK',append=false,detailItems,protectedSpend=false,seedLedgerGrant=!protectedSpend}={}) {
  const {dispatchReleaseBRawLedger,releaseBRawLedgerWriterDigest,readReleaseBRawLedger}=require('../dist/sheets/release-b-raw-ledger.js');
  const h=await setupRawPause(t,{detailItems,protectedSpend});
  assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
  await h.observeGrant();
  assert.equal((await h.run('OBSERVE')).outcome,'PAUSE_RECORDED');
  const pause=await h.read(`SELECT p.observation_digest,a.pause_stamp FROM serial_pilot_release_b_raw_pause_results p
    JOIN serial_pilot_release_b_raw_pause_attempts a USING(round_id)`);
  const grantDigest='c'.repeat(64),externalFenceDigest=protectedSpend?'e'.repeat(64):'d'.repeat(64);
  const ledgerWriter=await releaseBRawLedgerWriterDigest(email);
  if(seedLedgerGrant)await h.db.prepare(`INSERT INTO serial_pilot_release_b_raw_ledger_grants
    (grant_digest,round_id,operation_token,lease_token,pause_digest,worker_version,writer_digest,external_fence_digest,approved_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 minutes'))`)
    .bind(grantDigest,round,h.admitted.operationToken,h.admitted.leaseToken,pause.observation_digest,rawWorker,
      ledgerWriter,externalFenceDigest).run();
  const db=workerd?await workerdFixture(t,h.sql):h.db;
  h.env.DB=db;
  h.env.ISSUE348_ROUND_B_RAW_LEDGER_ENABLED='true';
  if(append) h.env.SHEET_EXPENSE_RAW='legacy_raw';
  const selection={roundId:round,jobId,fingerprint:'a'.repeat(64),operationToken:h.admitted.operationToken,
    leaseToken:h.admitted.leaseToken,pauseDigest:pause.observation_digest,grantDigest,externalFenceDigest};
  const {rawCarrierHeaders,ledgerCarrierFormulas}=require('../dist/sheets/atomic-expense-ledger-template.js');
  const header=[...rawCarrierHeaders];
  header[17]='Sales_Addback_Basis';
  const formula=[header],effective=[header];
  let rowCount=8;
  for(let i=2;i<=rowCount;i++){
    const row=Array(26).fill(''),values=Array(26).fill('');
    for(const [column,f] of Object.entries(ledgerCarrierFormulas('EXPENSE_RAW',i)))row[Number(column)]=f;
    row[25]=values[25]=`MPL1_EMPTY_${i}_${String(i).padStart(32,'0')}`;
    formula.push(row);effective.push(values);
  }
  const reportFormulas=[['=SUM(1,2)']];
  if(mode==='APPEND'){
    h.env.SHEET_EXPENSE_RAW='legacy RAW';
    formula[rowCount-1][17]=effective[rowCount-1][17]='owner basis';
  }
  if(append) formula[rowCount-1][17]=effective[rowCount-1][17]=5;
  let posts=0,reads=0,rawFormulas=0,reportReads=0,noticeStructures=0;
  const read=(sql,...args)=>db.prepare(sql).bind(...args).first();
  globalThis.fetch.mock.mockImplementation(async(input,init)=>{
    const url=new URL(input);
    assert.equal(url.origin,'https://sheets.googleapis.com');
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer synthetic-token');
    if(init.method==='POST'){
      posts++;
      assert.equal(url.pathname,'/v4/spreadsheets/book:batchUpdate');
      const saved=await read('SELECT request_body FROM serial_pilot_release_b_raw_ledger_preparations');
      assert.equal(init.body,saved.request_body);
      assert.equal((await read('SELECT count(*) AS n FROM serial_pilot_release_b_raw_ledger_spends')).n,1);
      if(mode==='APPEND'){
        const [{appendCells}]=JSON.parse(init.body).requests;
        const [row]=appendCells.rows;
        formula.push(row.values.map(cell=>cell.userEnteredValue?.formulaValue??cell.userEnteredValue?.stringValue??''));
        effective.push(row.values.map(cell=>cell.userEnteredValue?.stringValue??''));
        rowCount++;
        return Response.json({replies:[{}]});
      }
      if(mode==='LOST'){
        const [{findReplace,appendCells}]=JSON.parse(init.body).requests;
        if(appendCells){
          const row=appendCells.rows[0].values.map(({userEnteredValue:v})=>v?.formulaValue??v?.stringValue??'');
          formula.push(row);
          effective.push(Object.assign(Array(26).fill(''),{25:row[25]}));
        }else{
          formula[findReplace.range.startRowIndex][25]=findReplace.replacement;
          effective[findReplace.range.startRowIndex][25]=findReplace.replacement;
        }
        throw new TypeError('synthetic accepted RAW and lost response');
      }
      return Response.json({replies:[{findReplace:{valuesChanged:1,occurrencesChanged:1}}]});
    }
    reads++;
    const ranges=url.searchParams.getAll('ranges');
    if(url.pathname==='/v4/spreadsheets/book/values:batchGet'){
      const report=ranges[0].includes("'report'!");
      const formulaRead=url.searchParams.get('valueRenderOption')==='FORMULA';
      if(report&&++reportReads===2&&mode==='LATE_REPORT_RAW_DRIFT'){
        formula[1][17]=effective[1][17]='changed during final report sweep';
      }
      if(!report&&formulaRead&&++rawFormulas===2&&mode==='ROW_DRIFT'){
        formula[1][25]=effective[1][25]=`MPL1_EMPTY_2_${'9'.repeat(32)}`;
      }
      if(!report&&formulaRead&&rawFormulas===2&&mode==='SOURCE_DRIFT'){
        await db.prepare('UPDATE stable_source_revision SET revision=revision+1 WHERE singleton=1').run();
      }
      const actual=report?reportFormulas:formulaRead?formula:effective;
      return Response.json({spreadsheetId:'book',valueRanges:ranges.map(range=>({range,majorDimension:'ROWS',values:actual}))});
    }
    const tabs=[h.env.SHEET_EXPENSE_DAILY,h.env.CONTINUOUS_DAILY_SHEET,h.env.CONTINUOUS_RAW_SHEET,
      h.env.CONTINUOUS_DETAIL_SHEET,'report'].map((title,index)=>({properties:{title,sheetId:index+1,
      gridProperties:{rowCount:index===2?rowCount:20,columnCount:index>=2?26:29,frozenRowCount:2}}}));
    if(mode==='APPEND'||append){
      tabs.push({properties:{title:h.env.SHEET_EXPENSE_RAW,sheetId:6,gridProperties:{rowCount:20,columnCount:26,frozenRowCount:2}}},
        {properties:{title:'V52_EXPENSE_RAW_ALL',sheetId:7,gridProperties:{rowCount:40,columnCount:26,frozenRowCount:2}}});
    }
    if(!ranges.length&&url.searchParams.get('fields')?.includes('namedRanges')&&++noticeStructures===2&&mode==='LATE_TAB_DRIFT'){
      tabs[2].properties.title='late renamed RAW';
    }
    if(noticeStructures===2&&ranges.length&&mode==='REVOKED'){
      await db.prepare("UPDATE serial_pilot_release_b_raw_ledger_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").run();
    }
    const sheet={...tabs[0],data:[paused,pause.pause_stamp].map((value,index)=>({startColumn:index+1,
      rowData:[{values:[{userEnteredValue:{stringValue:value}}]}]}))};
    return Response.json({spreadsheetId:'book',sheets:ranges.length?[sheet]:tabs,namedRanges:['MLP_DAILY_STATUS','MLP_DAILY_STATUS_TIME']
      .map((name,index)=>({name,namedRangeId:['pause-status','pause-time'][index],
        range:{sheetId:1,startRowIndex:0,endRowIndex:1,startColumnIndex:index+1,endColumnIndex:index+2}}))});
  });
  return {...h,db,read,selection,formula,effective,rawGrid:{formula,effective},reportFormulas,readReleaseBRawLedger,ledgerWriter,posts:()=>posts,reads:()=>reads,
    dispatch:(env=h.env,key=selection)=>dispatchReleaseBRawLedger(env,job,key)};
}

test('release B RAW ledger dispatches one retained canonical row and never marks it verified',async t=>{
  const h=await setupRawLedger(t);
  assert.deepEqual(await h.dispatch(),{outcome:'RECONCILE'});
  const saved=await h.read('SELECT * FROM serial_pilot_release_b_raw_ledger_preparations');
  assert.equal(saved.target_row,2);
  const {requests}=JSON.parse(saved.request_body);
  assert.deepEqual(requests[0].findReplace.range,{sheetId:3,startRowIndex:1,endRowIndex:2,startColumnIndex:25,endColumnIndex:26});
  assert.equal((await h.read("SELECT state FROM stable_projection_writes WHERE projection='EXPENSE_RAW'")).state,'IN_FLIGHT');
  assert.equal((await h.read("SELECT state FROM stable_recovery_operations WHERE operation_token=?",h.admitted.operationToken)).state,'ADMITTED');
  assert.equal(h.posts(),1);
  assert.deepEqual(await h.dispatch(),{outcome:'RECONCILE'});
  assert.equal(h.posts(),1);
});

test('Production RAW send stops before Sheets when the original DAILY spend is unapproved',async t=>{
  const h=await setupRawLedger(t);
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',STABLE_RECOVERY_GATE_ENABLED:'false',
    MONTHLY_REPORT_OPERATOR_ENABLED:'true'});
  assert.deepEqual(await h.dispatch(),{outcome:'UNVERIFIED'});
  assert.equal(h.reads(),0);
  assert.equal(h.posts(),0);
});

test('protected RAW send retains the original Workerd request after Google accepts and loses its reply',async t=>{
  const h=await setupRawLedger(t,{workerd:true,protectedSpend:true,mode:'LOST'});
  const {runBRawSend}=await import('../scripts/prod-issue348-b-raw-send.mjs');
  const {handleAdmin}=require('../dist/admin/handler.js');
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const auth='synthetic-private-token-'.repeat(3);
  const scope={round_id:round,spreadsheet_id:'book'};
  Object.assign(h.env,{ADMIN_TOKEN:auth,ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true'});
  let approval,actions=0;
  const ctx={sha:'a'.repeat(40),version:rawWorker,databaseId:'synthetic-d1',backupCreatedAt:Date.now(),
    env:{ORIGIN_FINGERPRINT:'a'.repeat(64),ROUND_ID_SHA256:hash(round),ROUND_B_RAW_PAUSE_SHA256:h.selection.pauseDigest,
      ORIGIN_WRITER_SHA256:hash(email),ORIGIN_FENCE_SHA256:h.selection.externalFenceDigest,EXPECTED_WORKER_VERSION_SHA256:hash(rawWorker),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,params=[])=>{
      const result=await h.db.prepare(sql).bind(...params.map(String)).all();
      assert.equal(result.success,true);
      return result.results;
    },
    verifyProfile:async(version,flags)=>{
      assert.equal(version,rawWorker);
      assert.equal(flags.ISSUE348_ROUND_B_RAW_LEDGER_ENABLED,'true');
    },
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),bRawLedgerWriterSha256:h.ledgerWriter}),
    requireOwnerApproval:async(value)=>assert.equal(value,'Approved #348 B RAW send SHA-256: '+approval),
    preflightWrite:async()=>{},
    admin:async body=>{
      actions++;
      const reply=await handleAdmin(new Request('https://example.invalid/admin/stable-sync/serial-round-recovery',{
        method:'POST',headers:{authorization:'Bearer '+auth,'x-malipang-expected-worker-version':rawWorker},
        body:JSON.stringify(body),
      }),h.env,{});
      return {ok:reply.ok,body:await reply.json()};
    },
  };
  const prepared=await runBRawSend({...ctx,phase:'B_PREPARE_RAW_SEND'},scope);
  assert.equal(prepared.status,'B_RAW_SEND_PREPARED');
  approval=prepared.approvalSha256;
  assert.equal(h.reads(),0);
  const saved=await runBRawSend({...ctx,phase:'B_RAW_SEND'},scope);
  assert.equal(saved.status,'B_RAW_SEND_NEEDS_PROOF');
  assert.match(saved.bRawRequestSha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(await runBRawSend({...ctx,phase:'B_RAW_SEND'},scope),saved);
  assert.deepEqual(await runBRawSend({...ctx,phase:'B_RAW_SEND_READ'},scope),saved);
  assert.equal(h.posts(),1);
  assert.equal(actions,1);
  assert.ok((await h.read('SELECT revoked_at FROM serial_pilot_release_b_raw_ledger_grants')).revoked_at);
  assert.equal((await h.read("SELECT state FROM stable_projection_writes WHERE projection='EXPENSE_RAW'")).state,'IN_FLIGHT');
});

test('release B RAW ledger retains accepted lost-ACK bytes in Workerd with no replay',async t=>{
  const h=await setupRawLedger(t,{workerd:true,mode:'LOST'});
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const budget=new InvocationBindingBudget({d1:50,queue:1});
  const env={...h.env,DB:budget.wrapD1(h.db),JOB_QUEUE:budget.wrapQueue(h.env.JOB_QUEUE)};
  assert.deepEqual(await h.dispatch(env),{outcome:'RECONCILE'});
  const first=budget.snapshot().used;
  t.diagnostic('RAW ledger binding calls: '+first.d1+' D1, '+h.reads()+' synthetic GETs');
  assert.ok(first.d1>0&&first.d1<=50);
  assert.equal(first.queue,0);
  const d=await h.read('SELECT * FROM serial_pilot_release_b_raw_ledger_preparations');
  const evidence=await h.read("SELECT * FROM continuous_ledger_write_evidence WHERE projection='EXPENSE_RAW'");
  assert.equal(d.target_row,2);
  assert.equal(evidence.before_digest,d.before_digest);
  assert.equal(evidence.payload_digest,d.payload_digest);
  assert.equal(evidence.marker,d.marker);
  assert.equal((await h.read('SELECT marker FROM atomic_daily_marker_reservations WHERE operation_token=?',h.admitted.operationToken)).marker,d.reservation_marker);
  assert.equal((await h.read("SELECT state FROM stable_projection_writes WHERE projection='EXPENSE_RAW'")).state,'IN_FLIGHT');
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_b_raw_ledger_spends')).n,1);
  assert.equal(h.formula[1][25],JSON.parse(d.request_body).requests[0].findReplace.replacement);
  const reads=h.reads();
  assert.deepEqual(await h.dispatch(),{outcome:'RECONCILE'});
  const replacement={...h.env,CF_VERSION_METADATA:{id:worker},ISSUE348_ROUND_B_RAW_LEDGER_ENABLED:'false'};
  assert.deepEqual(await h.readReleaseBRawLedger(replacement,h.selection),{outcome:'RECONCILE',requestDigest:d.request_digest,evidence:'DISPATCH_RECORDED'});
  assert.deepEqual(await h.readReleaseBRawLedger(replacement,{...h.selection,externalFenceDigest:'e'.repeat(64)}),{outcome:'UNVERIFIED'});
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),1);
});

test('release B RAW ledger appends exactly one canonical row after the existing RAW grid in Workerd',async t=>{
  const h=await setupRawLedger(t,{workerd:true,mode:'APPEND'});
  const {decodeLedgerCarrier,ledgerCarrierAppendRequest}=require('../dist/sheets/atomic-expense-ledger-template.js');
  const baseline=structuredClone({formula:h.formula,effective:h.effective,reports:h.reportFormulas});
  assert.deepEqual(await h.dispatch(),{outcome:'RECONCILE'});
  const saved=await h.read('SELECT * FROM serial_pilot_release_b_raw_ledger_preparations');
  assert.equal(saved.write_mode,'APPEND');
  assert.equal(saved.before_rows,baseline.formula.length);
  assert.equal(saved.target_row,baseline.formula.length+1);
  assert.equal(h.formula.length,saved.target_row);
  assert.equal(h.effective.length,saved.target_row);
  const payload=h.formula.at(-1)[25];
  assert.equal(decodeLedgerCarrier(payload)?.writeMarker,saved.marker);
  assert.deepEqual(JSON.parse(saved.request_body),{requests:[ledgerCarrierAppendRequest('EXPENSE_RAW',3,payload)]});
  assert.deepEqual({formula:h.formula.slice(0,-1),effective:h.effective.slice(0,-1),reports:h.reportFormulas},baseline);
  assert.deepEqual(await h.dispatch(),{outcome:'RECONCILE'});
  assert.equal(h.posts(),1);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_b_raw_ledger_spends')).n,1);
});

test('release B RAW ledger reconciles an unacknowledged D1 preparation without sending',async t=>{
  const h=await setupRawLedger(t);
  const batch=h.db.batch.bind(h.db);
  h.db.batch=async statements=>{
    const result=await batch(statements);
    if(statements.some(statement=>statement.sql.includes('INSERT INTO serial_pilot_release_b_raw_ledger_preparations')))
      throw Error('synthetic lost preparation response');
    return result;
  };
  assert.deepEqual(await h.dispatch(),{outcome:'RECONCILE'});
  const saved=await h.read('SELECT request_digest FROM serial_pilot_release_b_raw_ledger_preparations');
  assert.deepEqual(await h.readReleaseBRawLedger(h.env,h.selection),{
    outcome:'RECONCILE',requestDigest:saved.request_digest,evidence:'PREPARED',
  });
  assert.deepEqual(await h.dispatch(),{outcome:'RECONCILE'});
  assert.equal(h.posts(),0);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_b_raw_ledger_spends')).n,0);
});

test('release B RAW ledger blocks unchanged-marker RAW drift during the last reports sweep in Workerd',async t=>{
  const h=await setupRawLedger(t,{workerd:true,mode:'LATE_REPORT_RAW_DRIFT'});
  const originalMarker=h.formula[1][25];
  assert.deepEqual(await h.dispatch(),{outcome:'RECONCILE'});
  const saved=await h.read('SELECT target_row,reservation_marker FROM serial_pilot_release_b_raw_ledger_preparations');
  assert.equal(saved?.target_row,2);
  assert.equal(saved.reservation_marker,originalMarker);
  assert.equal(h.formula[1][25],originalMarker);
  assert.equal(h.formula[1][17],'changed during final report sweep');
  assert.equal(h.posts(),0);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_b_raw_ledger_spends')).n,0);
});

test('release B RAW ledger keeps the original preparation on exact pre-spend drift',async t=>{
  for(const mode of ['ROW_DRIFT','SOURCE_DRIFT','LATE_TAB_DRIFT','REVOKED'])await t.test(mode,async sub=>{
    const h=await setupRawLedger(sub,{mode});
    assert.deepEqual(await h.dispatch(),{outcome:'RECONCILE'});
    assert.equal(h.posts(),0);
    const d=await h.read('SELECT * FROM serial_pilot_release_b_raw_ledger_preparations');
    assert.equal(d.target_row,2);
    assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_b_raw_ledger_spends')).n,0);
    assert.deepEqual(await h.state(),h.before);
    assert.deepEqual(await h.dispatch(),{outcome:'RECONCILE'});
    assert.equal(h.posts(),0);
  });
});

test('release B RAW ledger rejects stale scope and a low D1 allowance',async t=>{
  const h=await setupRawLedger(t);
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const stale={...h.env,CF_VERSION_METADATA:{id:worker}};
  assert.deepEqual(await h.dispatch(stale),{outcome:'UNVERIFIED'});
  assert.equal(h.reads(),0);
  const low=new InvocationBindingBudget({d1:5,queue:1});
  assert.deepEqual(await h.dispatch({...h.env,DB:low.wrapD1(h.db)}),{outcome:'UNVERIFIED'});
  assert.equal(low.snapshot().used.d1,5);
  assert.equal(h.posts(),0);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_b_raw_ledger_preparations')).n,0);
  assert.throws(()=>h.sql.exec(`INSERT INTO serial_pilot_release_b_raw_ledger_grants
    (grant_digest,round_id,operation_token,lease_token,pause_digest,worker_version,writer_digest,external_fence_digest,approved_at,expires_at)
    SELECT '${'e'.repeat(64)}',round_id,operation_token,lease_token,pause_digest,worker_version,writer_digest,external_fence_digest,approved_at,expires_at
    FROM serial_pilot_release_b_raw_ledger_grants`),/RAW ledger grant unverified/);
});

test('release B RAW ledger migration reruns without changing the original prepared evidence',async t=>{
  const h=await setupRawLedger(t);
  assert.deepEqual(await h.dispatch(),{outcome:'RECONCILE'});
  const saved=await h.read('SELECT * FROM serial_pilot_release_b_raw_ledger_preparations');
  assert.ok(saved.prepare_token);
  h.sql.exec(readFileSync(new URL('../migrations/0084_issue348_release_b_raw_ledger.sql',import.meta.url),'utf8'));
  assert.deepEqual(await h.read('SELECT * FROM serial_pilot_release_b_raw_ledger_preparations'),saved);
  assert.equal((await h.read('SELECT verified FROM serial_pilot_release_b_raw_ledger_integrity')).verified,1);
  assert.deepEqual(h.sql.prepare('PRAGMA foreign_key_check').all(),[]);
  h.sql.exec(`DROP TRIGGER serial_pilot_release_b_raw_ledger_prepare_apply;
    CREATE TRIGGER serial_pilot_release_b_raw_ledger_prepare_apply AFTER INSERT ON serial_pilot_release_b_raw_ledger_preparations
    BEGIN SELECT 1; END;`);
  assert.equal(await h.read('SELECT verified FROM serial_pilot_release_b_raw_ledger_integrity'),null);
  assert.deepEqual(await h.readReleaseBRawLedger(h.env,h.selection),{outcome:'UNVERIFIED'});

});

async function setupRawProof(t,{workerd=false,drift,append=false,expired=false,detailItems,protectedSpend=false,
  seedProofGrant=!protectedSpend}={}) {
  const h=await setupRawLedger(t,{mode:'LOST',append,detailItems,protectedSpend,seedLedgerGrant:true});
  assert.deepEqual(await h.dispatch(),{outcome:'RECONCILE'});
  assert.equal(h.posts(),1);
  const sent=await h.read(`SELECT d.*,s.dispatch_token FROM serial_pilot_release_b_raw_ledger_retained d
    JOIN serial_pilot_release_b_raw_ledger_spends s ON s.round_id=d.round_id`);
  assert.ok(sent.dispatch_token);
  const {decodeLedgerCarrier,ledgerCarrierDisplay,ledgerCarrierFormulas}=require('../dist/sheets/atomic-expense-ledger-template.js');
  const target=sent.ledger_target_row-1;
  const carrier=decodeLedgerCarrier(h.formula[target][25]);
  assert.ok(carrier);
  ledgerCarrierDisplay(carrier).forEach((value,index)=>{h.effective[target][index]=value});
  if(drift==='append formula') Object.assign(h.formula[target],ledgerCarrierFormulas('EXPENSE_RAW',target+1));
  const {observeReleaseBRawProof,releaseBRawProofReaderDigest}=require('../dist/sheets/release-b-raw-proof.js');
  const db=workerd?await workerdFixture(t,h.sql):h.db;
  h.env.DB=db;
  const workerVersion='79999999-9999-4999-8999-999999999999', grantDigest='e'.repeat(64);
  const externalFenceDigest=protectedSpend?'e'.repeat(64):'f'.repeat(64);
  h.env.CF_VERSION_METADATA={id:workerVersion};
  h.env.ISSUE348_ROUND_B_RAW_PROOF_ENABLED='true';
  const read=(sql,...args)=>db.prepare(sql).bind(...args).first();
  const state=()=>Promise.all([
    read('SELECT * FROM sync_jobs WHERE job_id=?',jobId),
    read('SELECT * FROM stable_workbook_claims WHERE operation_token=?',h.admitted.operationToken),
    read('SELECT * FROM stable_recovery_operations WHERE operation_token=?',h.admitted.operationToken),
    read("SELECT * FROM stable_sheet_pacing WHERE spreadsheet_id='book'"),
  ]);
  if(expired) {
    const clock=new DatabaseSync(':memory:');
    const expiredNow=new Date(Date.now()+20*60*1000).toISOString();
    t.after(()=>clock.close());
    h.sql.function('strftime',{varargs:true},(...values)=>{
      const args=values.map(value=>value==='now'?expiredNow:value);
      return clock.prepare(`SELECT strftime(${args.map(()=>'?').join(',')}) AS value`).get(...args).value;
    });
  }
  await db.prepare("UPDATE serial_pilot_release_b_raw_ledger_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").run();
  const proofReader=await releaseBRawProofReaderDigest(email);
  const grant=async (id=grantDigest,version=workerVersion)=>db.prepare(`INSERT INTO serial_pilot_release_b_raw_proof_grants
    (grant_digest,round_id,owner_grant_digest,prepare_token,dispatch_token,request_digest,worker_version,reader_digest,
     external_fence_digest,approved_at,expires_at)
    SELECT ?,d.round_id,d.owner_grant_digest,d.ledger_prepare_token,s.dispatch_token,d.ledger_request_digest,?,?,?,
      strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+5 minutes')
    FROM serial_pilot_release_b_raw_ledger_retained d JOIN serial_pilot_release_b_raw_ledger_spends s USING(round_id)`)
    .bind(id,version,proofReader,externalFenceDigest).run();
  if(seedProofGrant)await grant();
  let rawReads=0,proofPosts=0,reportRead=false,noticePairs=0;
  globalThis.fetch.mock.mockImplementation(async(input,init)=>{
    const url=new URL(input);
    assert.equal(url.origin,'https://sheets.googleapis.com');
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer synthetic-token');
    if(init.method==='POST'){proofPosts++;throw Error('RAW OBSERVE cannot POST')}
    const ranges=url.searchParams.getAll('ranges');
    if(url.pathname==='/v4/spreadsheets/book/values:batchGet') {
      const isReport=ranges[0].includes("'report'!");
      const formula=url.searchParams.get('valueRenderOption')==='FORMULA';
      if(isReport) {
        reportRead=true;
        if(drift==='source') await db.prepare('UPDATE stable_source_revision SET revision=revision+1 WHERE singleton=1').run();
        if(drift==='grant') await db.prepare("UPDATE serial_pilot_release_b_raw_proof_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").run();
      }
      else if(formula) {
        rawReads++;
        if(reportRead&&drift==='row') h.effective[target][25]=h.formula[target+1]?.[25]??'changed';
      }
      const values=isReport?[['=SUM(1,2)']]:formula?h.formula:h.effective;
      return Response.json({spreadsheetId:'book',valueRanges:ranges.map(range=>({range,majorDimension:'ROWS',values}))});
    }
    const tabs=[h.env.SHEET_EXPENSE_DAILY,h.env.CONTINUOUS_DAILY_SHEET,h.env.CONTINUOUS_RAW_SHEET,
      h.env.CONTINUOUS_DETAIL_SHEET,'report'].map((title,index)=>({properties:{title,sheetId:index+1,
      gridProperties:{rowCount:index===2?h.formula.length:20,columnCount:index>=2?26:29,frozenRowCount:2}}}));
    if(append) tabs.push(...[h.env.SHEET_EXPENSE_RAW,'V52_EXPENSE_RAW_ALL'].map((title,index)=>({
      properties:{sheetId:6+index,title,gridProperties:{rowCount:20+10*index,columnCount:26,frozenRowCount:1}},
    })));
    if(!ranges.length&&reportRead&&drift==='target'&&url.searchParams.get('fields')?.includes('namedRanges')) tabs[2].properties.title='late RAW rename';
    if(ranges.length) noticePairs++;
    const stamp=ranges.length&&reportRead&&drift==='pair'?sent.ready_stamp:sent.pause_stamp;
    const sheet={...tabs[0],data:[paused,stamp].map((value,index)=>({startColumn:index+1,
      rowData:[{values:[{userEnteredValue:{stringValue:value}}]}]}))};
    return Response.json({spreadsheetId:'book',sheets:ranges.length?[sheet]:tabs,namedRanges:['MLP_DAILY_STATUS','MLP_DAILY_STATUS_TIME']
      .map((name,index)=>({name,namedRangeId:['pause-status','pause-time'][index],
        range:{sheetId:1,startRowIndex:0,endRowIndex:1,startColumnIndex:index+1,endColumnIndex:index+2}}))});
  });
  const selection={...h.selection,grantDigest,externalFenceDigest,prepareToken:sent.ledger_prepare_token,
    dispatchToken:sent.dispatch_token,requestDigest:sent.ledger_request_digest};
  return {...h,db,read,grant,sent,state,selection,proofReader,workerVersion,proofPosts:()=>proofPosts,rawReads:()=>rawReads,noticePairs:()=>noticePairs,reportsRead:()=>reportRead,
    observe:()=>observeReleaseBRawProof(h.env,job,selection)};
}

test('release B RAW positive proof seals the original accepted spend exactly once in Workerd',async t=>{
  const h=await setupRawProof(t,{workerd:true});
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const budget=new InvocationBindingBudget({d1:50,queue:1});
  h.env.DB=budget.wrapD1(h.db);
  const original=await h.state();
  assert.deepEqual(await h.observe(),{outcome:'PROOF_RECORDED',stage:'EXPENSE_RAW'});
  assert.equal((await h.read("SELECT state FROM stable_projection_writes WHERE projection='EXPENSE_RAW'")).state,'VERIFIED');
  const proof=await h.read('SELECT * FROM serial_pilot_release_b_raw_proofs');
  assert.equal(proof.dispatch_token,h.sent.dispatch_token);
  assert.equal((await h.read("SELECT preimage_digest FROM stable_expense_projection_preimages WHERE projection='EXPENSE_RAW'")).preimage_digest,proof.preimage_digest);
  assert.deepEqual(await h.state(),original);
  assert.equal(h.posts(),1);
  assert.equal(h.proofPosts(),0);
  assert.equal(h.queue.length,0);
  t.diagnostic('RAW proof D1 calls: '+budget.snapshot().used.d1);
});

test('protected RAW proof reads the original row in Workerd and recovers its lost Worker reply',async t=>{
  const h=await setupRawProof(t,{workerd:true,protectedSpend:true});
  const {runBRawProof}=await import('../scripts/prod-issue348-b-raw-proof.mjs');
  const {handleAdmin}=require('../dist/admin/handler.js');
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const auth='synthetic-private-token-'.repeat(3);
  const scope={round_id:round,spreadsheet_id:'book'};
  Object.assign(h.env,{ADMIN_TOKEN:auth,ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true'});
  let approval,actions=0;
  const ctx={sha:'a'.repeat(40),version:h.workerVersion,databaseId:'synthetic-d1',backupCreatedAt:Date.now(),
    env:{ORIGIN_FINGERPRINT:'a'.repeat(64),ROUND_ID_SHA256:hash(round),ROUND_B_RAW_REQUEST_SHA256:h.selection.requestDigest,
      ORIGIN_WRITER_SHA256:hash(email),ORIGIN_FENCE_SHA256:h.selection.externalFenceDigest,EXPECTED_WORKER_VERSION_SHA256:hash(h.workerVersion),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,params=[])=>{
      const result=await h.db.prepare(sql).bind(...params.map(String)).all();
      assert.equal(result.success,true);
      return result.results;
    },
    verifyProfile:async(version,flags)=>{
      assert.equal(version,h.workerVersion);
      assert.equal(flags.ISSUE348_ROUND_B_RAW_PROOF_ENABLED,'true');
    },
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),bRawProofReaderSha256:h.proofReader}),
    requireOwnerApproval:async(value)=>assert.equal(value,'Approved #348 B RAW proof SHA-256: '+approval),
    preflightWrite:async()=>{},
    admin:async body=>{
      actions++;
      const reply=await handleAdmin(new Request('https://example.invalid/admin/stable-sync/serial-round-recovery',{
        method:'POST',headers:{authorization:'Bearer '+auth,'x-malipang-expected-worker-version':h.workerVersion},
        body:JSON.stringify(body),
      }),h.env,{});
      assert.equal((await reply.json()).outcome,'PROOF_RECORDED');
      throw Error('synthetic Worker response loss');
    },
  };
  const original=await h.state();
  const prepared=await runBRawProof({...ctx,phase:'B_PREPARE_RAW_PROOF'},scope);
  assert.equal(prepared.status,'B_RAW_PROOF_PREPARED');
  assert.equal(h.rawReads(),0);
  approval=prepared.approvalSha256;
  await assert.rejects(runBRawProof({...ctx,phase:'B_OBSERVE_RAW_PROOF'},scope),/ISSUE348_B_RAW_PROOF_READBACK_REQUIRED/);
  const verified=await runBRawProof({...ctx,phase:'B_RAW_PROOF_READ'},scope);
  assert.equal(verified.status,'B_RAW_VERIFIED');
  assert.match(verified.bRawProofSha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(await runBRawProof({...ctx,phase:'B_OBSERVE_RAW_PROOF'},scope),verified);
  assert.equal(actions,1);
  assert.ok(h.rawReads()>0);
  assert.equal(h.proofPosts(),0);
  assert.deepEqual(await h.state(),original);
});

test('release B RAW positive proof holds the exact journal after late provider or authority drift',async t=>{
  for(const drift of ['row','target','pair','source','grant']) await t.test(drift,async sub=>{
    const h=await setupRawProof(sub,{drift});
    assert.deepEqual(await h.observe(),{outcome:'RECONCILE'});
    assert.equal(h.reportsRead(),true);
    assert.equal((await h.read("SELECT state FROM stable_projection_writes WHERE projection='EXPENSE_RAW'")).state,'IN_FLIGHT');
    assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_raw_proofs'),null);
    assert.equal(h.proofPosts(),0);
  });
});

test('release B RAW positive proof observes append under the same expired lease',async t=>{
  const h=await setupRawProof(t,{append:true,expired:true});
  assert.equal(h.sent.ledger_write_mode,'APPEND');
  const prior=await h.state();
  assert.ok(await h.read("SELECT 1 AS expired FROM sync_jobs WHERE job_id=? AND lease_until<=strftime('%Y-%m-%dT%H:%M:%fZ','now')",jobId));
  assert.deepEqual(await h.observe(),{outcome:'PROOF_RECORDED',stage:'EXPENSE_RAW'});
  assert.deepEqual(await h.state(),prior);
  assert.equal(h.proofPosts(),0);
});

test('release B RAW positive proof rejects an equivalent but different APPEND formula',async t=>{
  const h=await setupRawProof(t,{append:true,drift:'append formula'});
  assert.deepEqual(await h.observe(),{outcome:'RECONCILE'});
  assert.equal((await h.read("SELECT state FROM stable_projection_writes WHERE projection='EXPENSE_RAW'")).state,'IN_FLIGHT');
  assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_raw_proofs'),null);
  assert.equal(h.proofPosts(),0);
});

test('release B RAW positive proof excludes overlapping authority and resolves the original D1 reply',async t=>{
  const h=await setupRawProof(t);
  await assert.rejects(h.grant('b'.repeat(64),'71111111-1111-4111-8111-111111111111'),/RAW proof grant unverified/);
  const prepare=h.db.prepare;
  h.db.prepare=function(sql){
    const statement=prepare.call(this,sql);
    if(sql.startsWith('INSERT INTO serial_pilot_release_b_raw_proofs')){
      const run=statement.run.bind(statement);
      statement.run=async()=>{await run();throw Error('synthetic lost proof apply reply')};
    }
    return statement;
  };
  assert.deepEqual(await h.observe(),{outcome:'PROOF_RECORDED',stage:'EXPENSE_RAW'});
  const readCount=h.rawReads();
  assert.deepEqual(await h.observe(),{outcome:'PROOF_RECORDED',stage:'EXPENSE_RAW'});
  assert.equal(h.rawReads(),readCount);
  const result=await h.read('SELECT * FROM serial_pilot_release_b_raw_proofs');
  h.sql.exec(readFileSync(new URL('../migrations/0085_issue348_release_b_raw_proof.sql',import.meta.url),'utf8'));
  h.sql.exec(readFileSync(new URL('../migrations/0090_issue348_release_b_detail_proof.sql',import.meta.url),'utf8'));
  assert.deepEqual(await h.read('SELECT * FROM serial_pilot_release_b_raw_proofs'),result);
  assert.deepEqual(h.sql.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('release B RAW positive proof rejects a same-table inert apply trigger',async t=>{
  const h=await setupRawProof(t);
  assert.throws(()=>h.sql.exec("UPDATE stable_projection_writes SET state='VERIFIED' WHERE projection='EXPENSE_RAW'"),/provider journal fenced/);
  h.sql.exec(`DROP TRIGGER serial_pilot_release_b_raw_proof_apply;
    CREATE TRIGGER serial_pilot_release_b_raw_proof_apply AFTER INSERT ON serial_pilot_release_b_raw_proofs BEGIN SELECT 1; END;`);
  assert.deepEqual(await h.observe(),{outcome:'RECONCILE'});
  assert.equal(h.rawReads(),0);
  assert.equal(h.noticePairs(),0);
  assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_raw_proofs'),null);
});

test('release B RAW positive proof rolls back the journal and receipt if the canonical preimage fails',async t=>{
  const h=await setupRawProof(t);
  const prior=await h.state();
  h.sql.exec(`CREATE TRIGGER synthetic_raw_preimage_failure BEFORE INSERT ON stable_expense_projection_preimages
    WHEN NEW.projection='EXPENSE_RAW' BEGIN SELECT RAISE(ABORT,'synthetic RAW preimage failure'); END;`);
  assert.deepEqual(await h.observe(),{outcome:'RECONCILE'});
  assert.equal(h.reportsRead(),true);
  assert.equal((await h.read("SELECT state FROM stable_projection_writes WHERE projection='EXPENSE_RAW'")).state,'IN_FLIGHT');
  assert.equal(await h.read("SELECT preimage_digest FROM stable_expense_projection_preimages WHERE projection='EXPENSE_RAW'"),null);
  assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_raw_proofs'),null);
  assert.deepEqual(await h.state(),prior);
  assert.equal(h.proofPosts(),0);
});

test('release B RAW proof receipt stays readable after grant and Worker replacement',async t=>{
  const {readReleaseBRawProof}=require('../dist/sheets/release-b-raw-proof.js');
  const h=await setupRawProof(t);
  assert.deepEqual(await h.observe(),{outcome:'PROOF_RECORDED',stage:'EXPENSE_RAW'});
  const original=await h.read('SELECT * FROM serial_pilot_release_b_raw_proofs');
  assert.equal((await h.db.prepare(`UPDATE serial_pilot_release_b_raw_proof_grants
    SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?`).bind(original.grant_digest).run()).success,true);
  const originalWorker=h.env.CF_VERSION_METADATA.id;
  const replacement='77777777-7777-4777-8777-777777777777';
  h.env.CF_VERSION_METADATA={id:replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const seenGoogle=globalThis.fetch.mock.callCount();
  const expected={outcome:'PROOF_RECORDED',stage:'EXPENSE_RAW',proofDigest:original.proof_digest,verifiedByVersion:originalWorker};
  assert.deepEqual(await readReleaseBRawProof(h.env,h.selection,replacement),expected);
  assert.deepEqual(await readReleaseBRawProof(h.env,h.selection,replacement),expected);
  assert.deepEqual(await readReleaseBRawProof(h.env,{...h.selection,requestDigest:'1'.repeat(64)},replacement),{outcome:'RECONCILE'});
  assert.deepEqual(await readReleaseBRawProof(h.env,h.selection,originalWorker),{outcome:'RECONCILE'});
  assert.deepEqual(await readReleaseBRawProof({...h.env,GOOGLE_SPREADSHEET_ID:'unrelated'},h.selection,replacement),{outcome:'RECONCILE'});
  assert.equal(globalThis.fetch.mock.callCount(),seenGoogle);
  assert.deepEqual(await h.read('SELECT * FROM serial_pilot_release_b_raw_proofs'),original);
});

async function setupRawReady(t,{workerd=false,mode='ACK',detailItems,protectedSpend=false,seedRawReadyGrant=true}={}) {
  const h=await setupRawProof(t,{detailItems,protectedSpend,seedProofGrant:true});
  assert.deepEqual(await h.observe(),{outcome:'PROOF_RECORDED',stage:'EXPENSE_RAW'});
  const rawProof=await h.read('SELECT * FROM serial_pilot_release_b_raw_proofs');
  h.sql.exec(readFileSync(new URL('../migrations/0086_issue348_release_b_raw_ready.sql',import.meta.url),'utf8'));
  const {transitionReleaseBRawReady,readReleaseBRawReady,releaseBRawReadyReaderDigest}=require('../dist/sheets/release-b-raw-ready.js');
  const {stableNoticeTimestamp}=require('../dist/sheets/stable-edit-notice.js');
  if(stableNoticeTimestamp()===h.sent.pause_stamp) await new Promise(resolve=>setTimeout(resolve,1005-Date.now()%1000));
  const db=workerd?await workerdFixture(t,h.sql):h.db;
  h.env.DB=db;
  h.env.ISSUE348_ROUND_B_RAW_READY_ENABLED='true';
  const newWorker='72222222-2222-4222-8222-222222222222', observer='73333333-3333-4333-8333-333333333333';
  h.env.CF_VERSION_METADATA={id:newWorker};
  const dispatchGrant='2'.repeat(64),observeGrant='3'.repeat(64),fence=protectedSpend?'e'.repeat(64):'4'.repeat(64);
  const digest=await releaseBRawReadyReaderDigest(email);
  const read=(sql,...args)=>db.prepare(sql).bind(...args).first();
  const state=()=>Promise.all([
    read('SELECT * FROM sync_jobs WHERE job_id=?',jobId),
    read('SELECT * FROM stable_workbook_claims WHERE operation_token=?',h.admitted.operationToken),
    read('SELECT * FROM stable_recovery_operations WHERE operation_token=?',h.admitted.operationToken),
    read("SELECT * FROM stable_sheet_pacing WHERE spreadsheet_id='book'"),
    read('SELECT * FROM serial_pilot_release_b_raw_proofs'),
  ]);
  await db.prepare("UPDATE serial_pilot_release_b_raw_proof_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").run();
  const issue=async (action,grant,version,attempt=null)=>db.prepare(`INSERT INTO serial_pilot_release_b_raw_ready_grants
    (grant_digest,round_id,owner_grant_digest,proof_digest,worker_version,reader_digest,external_fence_digest,
     mode,observer_attempt_token,approved_at,expires_at)
    SELECT ?,r.round_id,r.owner_grant_digest,p.proof_digest,?,?,?,?,?,
      strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+5 minutes')
    FROM serial_pilot_release_b_reservations r JOIN serial_pilot_release_b_raw_proofs p USING(round_id)`)
    .bind(grant,version,digest,fence,action,attempt).run();
  if(seedRawReadyGrant)await issue('DISPATCH',dispatchGrant,newWorker);
  const selection=action=>({roundId:round,jobId,fingerprint:h.selection.fingerprint,operationToken:h.admitted.operationToken,
    leaseToken:h.admitted.leaseToken,proofDigest:rawProof.proof_digest,
    grantDigest:action==='DISPATCH'?dispatchGrant:observeGrant,externalFenceDigest:fence});
  const before=await state();
  let pair=[paused,h.sent.pause_stamp],posts=0,reads=0,reports=false,drift;
  globalThis.fetch.mock.mockImplementation(async(input,init)=>{
    const url=new URL(input);
    assert.equal(url.origin,'https://sheets.googleapis.com');
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer synthetic-token');
    if(init.method==='POST'){
      posts++;
      assert.equal(url.pathname,'/v4/spreadsheets/book:batchUpdate');
      const attempt=await read('SELECT * FROM serial_pilot_release_b_raw_ready_attempts');
      assert.equal(init.body,attempt.request_body);
      assert.deepEqual(JSON.parse(init.body).requests.map(r=>r.findReplace.find),[paused,h.sent.pause_stamp]);
      pair=[attempt.ready_status,mode==='PARTIAL'?h.sent.pause_stamp:attempt.ready_stamp];
      if(mode==='LOST') throw new TypeError('synthetic lost READY acknowledgement');
      return Response.json({replies:[{findReplace:{valuesChanged:1,occurrencesChanged:1}},
        {findReplace:{valuesChanged:mode==='PARTIAL'?0:1,occurrencesChanged:mode==='PARTIAL'?0:1}}]});
    }
    reads++;
    const ranges=url.searchParams.getAll('ranges');
    if(url.pathname==='/v4/spreadsheets/book/values:batchGet'){
      const report=ranges[0].includes("'report'!");
      const formula=url.searchParams.get('valueRenderOption')==='FORMULA';
      if(report) {
        reports=true;
        if(drift==='source') await db.prepare('UPDATE stable_source_revision SET revision=revision+1 WHERE singleton=1').run();
      }
      if(!report&&reports&&drift==='raw') h.effective[h.sent.ledger_target_row-1][25]='changed';
      const values=report?[['=SUM(1,2)']]:formula?h.formula:h.effective;
      return Response.json({spreadsheetId:'book',valueRanges:ranges.map(range=>({range,majorDimension:'ROWS',values}))});
    }
    const tabs=[h.env.SHEET_EXPENSE_DAILY,h.env.CONTINUOUS_DAILY_SHEET,h.env.CONTINUOUS_RAW_SHEET,
      h.env.CONTINUOUS_DETAIL_SHEET,'report'].map((title,index)=>({properties:{title,sheetId:index+1,
      gridProperties:{rowCount:index===2?h.formula.length:20,columnCount:index>=2?26:29,frozenRowCount:2}}}));
    if(reports&&drift==='target'&&!ranges.length&&url.searchParams.get('fields').includes('namedRanges')) tabs[2].properties.title='other RAW';
    const found=reports&&drift==='pair'?[pair[0],h.sent.pause_stamp]:pair;
    const sheet={...tabs[0],data:found.map((value,index)=>({startColumn:index+1,
      rowData:[{values:[{userEnteredValue:{stringValue:value}}]}]}))};
    return Response.json({spreadsheetId:'book',sheets:ranges.length?[sheet]:tabs,namedRanges:['MLP_DAILY_STATUS','MLP_DAILY_STATUS_TIME']
      .map((name,index)=>({name,namedRangeId:['pause-status','pause-time'][index],
        range:{sheetId:1,startRowIndex:0,endRowIndex:1,startColumnIndex:index+1,endColumnIndex:index+2}}))});
  });
  const authorizeObserve=async()=>{
    const attempt=await read('SELECT attempt_token FROM serial_pilot_release_b_raw_ready_attempts');
    await db.prepare("UPDATE serial_pilot_release_b_raw_ready_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?").bind(dispatchGrant).run();
    await issue('OBSERVE',observeGrant,observer,attempt.attempt_token);
    h.env.CF_VERSION_METADATA={id:observer};
  };
  return {...h,db,read,before,state,issue,authorizeObserve,rawProof,fence,readyReader:digest,posts:()=>posts,reads:()=>reads,
    run:action=>{reports=false;return transitionReleaseBRawReady(h.env,job,selection(action),action)},
    history:()=>readReleaseBRawReady(h.env,selection('DISPATCH')),
    setDrift:next=>{drift=next}};
}

test('protected B RAW READY verifies the original notice and retains its receipt after a late D1 reply',async t=>{
  const h=await setupRawReady(t,{workerd:true,mode:'LOST',protectedSpend:true,seedRawReadyGrant:false});
  const {runBRawReady}=await import('../scripts/prod-issue348-b-raw-ready.mjs');
  const {handleAdmin}=require('../dist/admin/handler.js');
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const auth='synthetic-private-token-'.repeat(3),scope={round_id:round,spreadsheet_id:'book'};
  const version=h.env.CF_VERSION_METADATA.id;
  Object.assign(h.env,{ADMIN_TOKEN:auth,ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true'});
  let approval,lateClock;
  const actions=[];
  const lateDB=new Proxy(h.db,{get(target,member){
    if(member==='batch')return async statements=>{
      const result=await target.batch(statements);
      const saved=await target.prepare('SELECT 1 AS ok FROM serial_pilot_release_b_raw_ready_results').first();
      if(saved?.ok===1&&!lateClock){
        const late=Date.now()+16*60000;
        lateClock=t.mock.method(Date,'now',()=>late);
      }
      return result;
    };
    const value=Reflect.get(target,member);
    return typeof value==='function'?value.bind(target):value;
  }});
  const ctx={sha:'a'.repeat(40),version,databaseId:'synthetic-d1',backupCreatedAt:Date.now(),
    env:{ORIGIN_FINGERPRINT:'a'.repeat(64),ROUND_ID_SHA256:hash(round),ROUND_B_RAW_PROOF_SHA256:h.rawProof.proof_digest,
      ORIGIN_WRITER_SHA256:hash(email),ORIGIN_FENCE_SHA256:h.fence,EXPECTED_WORKER_VERSION_SHA256:hash(version),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,params=[])=>{
      const result=await h.db.prepare(sql).bind(...params.map(String)).all();
      assert.equal(result.success,true);
      return result.results;
    },
    verifyProfile:async(_version,flags)=>assert.equal(flags.ISSUE348_ROUND_B_RAW_READY_ENABLED,'true'),
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),bRawReadyReaderSha256:h.readyReader}),
    requireOwnerApproval:async(value)=>assert.equal(value,approval),
    preflightWrite:async()=>{},
    admin:async body=>{
      actions.push(body.mode);
      const env=body.mode==='OBSERVE'?{...h.env,DB:lateDB}:h.env;
      const reply=await handleAdmin(new Request('https://example.invalid/admin/stable-sync/serial-round-recovery',{
        method:'POST',headers:{authorization:'Bearer '+auth,'x-malipang-expected-worker-version':version},
        body:JSON.stringify(body),
      }),env,{});
      return {ok:reply.ok,body:await reply.json()};
    },
  };
  const run=phase=>runBRawReady({...ctx,phase},scope);
  const prepared=await run('B_PREPARE_RAW_READY_DISPATCH');
  assert.equal(prepared.status,'B_RAW_READY_PREPARED');
  approval='Approved #348 B RAW READY DISPATCH SHA-256: '+prepared.approvalSha256;
  const spent=await run('B_RAW_READY_DISPATCH');
  assert.equal(spent.status,'B_RAW_READY_NEEDS_OBSERVATION');
  assert.deepEqual(await run('B_RAW_READY_DISPATCH'),spent);
  const observe=await run('B_PREPARE_RAW_READY_OBSERVE');
  assert.equal(observe.status,'B_RAW_READY_PREPARED');
  approval='Approved #348 B RAW READY OBSERVE SHA-256: '+observe.approvalSha256;
  await assert.rejects(run('B_RAW_READY_OBSERVE'),/ISSUE348_B_RAW_READY_READBACK_REQUIRED/);
  assert.ok(lateClock);
  lateClock.mock.restore();
  const receipt=await run('B_RAW_READY_READ');
  assert.equal(receipt.status,'B_RAW_READY_RECORDED');
  assert.match(receipt.bRawReadySha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(await run('B_RAW_READY_OBSERVE'),receipt);
  assert.deepEqual(actions,['DISPATCH','OBSERVE']);
  assert.equal(h.posts(),1);
  assert.deepEqual(await h.state(),h.before);
});

test('release B RAW READY observes an exact lost reply and records only the typed DETAIL cursor in Workerd',async t=>{
  const h=await setupRawReady(t,{workerd:true,mode:'LOST'});
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const dispatch=new InvocationBindingBudget({d1:50,queue:1});
  h.env.DB=dispatch.wrapD1(h.db);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),1);
  assert.equal(await h.read('SELECT next_stage FROM serial_pilot_release_b_raw_ready_results'),null);
  await h.authorizeObserve();
  const observe=new InvocationBindingBudget({d1:50,queue:1});
  h.env.DB=observe.wrapD1(h.db);
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'READY_RECORDED',nextStage:'DETAIL'});
  assert.equal((await h.read('SELECT next_stage FROM serial_pilot_release_b_raw_ready_results')).next_stage,'DETAIL');
  assert.deepEqual(await h.state(),h.before);
  assert.equal(h.queue.length,0);
  t.diagnostic('RAW READY D1 calls: dispatch='+dispatch.snapshot().used.d1+' observe='+observe.snapshot().used.d1);
  h.env.CF_VERSION_METADATA={id:'74444444-4444-4444-8444-444444444444'};
  h.env.ISSUE348_ROUND_B_RAW_READY_ENABLED='false';
  const reads=h.reads();
  assert.equal((await h.history()).outcome,'READY_HISTORY');
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),1);
});

test('release B RAW READY retains RAW and its proof after a partial notice or late provider drift',async t=>{
  for(const mode of ['PARTIAL','pair','raw','target','source']) await t.test(mode,async sub=>{
    const h=await setupRawReady(sub,{mode});
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    assert.equal(h.posts(),1);
    await h.authorizeObserve();
    if(mode!=='PARTIAL') h.setDrift(mode);
    assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
    assert.equal(await h.read('SELECT next_stage FROM serial_pilot_release_b_raw_ready_results'),null);
    assert.deepEqual(await h.state(),h.before);
    assert.equal(h.posts(),1);
  });
});

test('release B RAW READY rejects an overlapping grant and late RAW drift before spending',async t=>{
  const h=await setupRawReady(t);
  await assert.rejects(h.issue('DISPATCH','5'.repeat(64),'74444444-4444-4444-8444-444444444444'),/RAW READY grant unverified/);
  h.setDrift('raw');
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_raw_ready_spends'),null);
  assert.equal(h.posts(),0);
  assert.deepEqual(await h.state(),h.before);
});

test('release B RAW READY keeps an uncertain D1 spend inert and checks the installed result guard',async t=>{
  await t.test('spent acknowledgement lost',async sub=>{
    const h=await setupRawReady(sub);
    intercept(h,'serial_pilot_release_b_raw_ready_spends',async run=>{await run();throw Error('synthetic D1 spend reply lost')});
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    assert.ok(await h.read('SELECT dispatch_token FROM serial_pilot_release_b_raw_ready_spends'));
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    await h.authorizeObserve();
    assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
    assert.equal(h.posts(),0);
    assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_raw_ready_results'),null);
    assert.deepEqual(await h.state(),h.before);
  });
  await t.test('same-table no-op result guard',async sub=>{
    const h=await setupRawReady(sub);
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    await h.authorizeObserve();
    h.sql.exec(`DROP TRIGGER serial_pilot_release_b_raw_ready_result_guard;
      CREATE TRIGGER serial_pilot_release_b_raw_ready_result_guard BEFORE INSERT ON serial_pilot_release_b_raw_ready_results
      BEGIN SELECT 1; END;`);
    const reads=h.reads();
    assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
    assert.equal(h.reads(),reads);
    assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_raw_ready_results'),null);
  });
});

test('release B RAW READY derives the notice from current REVIEW state',async t=>{
  const h=await setupRawReady(t);
  assert.ok(await h.read("SELECT 1 AS ok FROM sync_jobs WHERE job_id='a-job' AND status='REVIEW'"));
  await h.db.prepare("UPDATE sync_jobs SET status='COMPLETED' WHERE job_id='a-job'").run();
  assert.equal(await h.read("SELECT 1 FROM sync_jobs WHERE status='REVIEW'"),null);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),1);
  assert.equal((await h.read('SELECT ready_status FROM serial_pilot_release_b_raw_ready_attempts')).ready_status,'พร้อมแก้ไข');
});

test('release B RAW READY resolves only the original applied D1 receipt after its reply is lost',async t=>{
  const h=await setupRawReady(t);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),1);
  await h.authorizeObserve();
  const prepare=h.db.prepare;
  h.db.prepare=function(sql){
    const statement=prepare.call(this,sql);
    if(sql.startsWith('INSERT INTO serial_pilot_release_b_raw_ready_results')){
      const run=statement.run.bind(statement);
      statement.run=async()=>{await run();throw Error('synthetic lost RAW READY result reply')};
    }
    return statement;
  };
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'READY_RECORDED',nextStage:'DETAIL'});
  const reads=h.reads();
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'READY_RECORDED',nextStage:'DETAIL'});
  assert.equal(h.reads(),reads);
  const result=await h.read('SELECT * FROM serial_pilot_release_b_raw_ready_results');
  h.sql.exec(readFileSync(new URL('../migrations/0086_issue348_release_b_raw_ready.sql',import.meta.url),'utf8'));
  assert.deepEqual(await h.read('SELECT * FROM serial_pilot_release_b_raw_ready_results'),result);
  assert.deepEqual(h.sql.prepare('PRAGMA foreign_key_check').all(),[]);
  assert.deepEqual(await h.state(),h.before);
  assert.equal(h.posts(),1);
});

test('release B RAW READY does not POST after authority changes during the spend reply',async t=>{
  const changes={
    revocation:"UPDATE serial_pilot_release_b_raw_ready_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE mode='DISPATCH'",
    source:'UPDATE stable_source_revision SET revision=revision+1 WHERE singleton=1',
  };
  for(const [reason,sql] of Object.entries(changes)) await t.test(reason,async sub=>{
    const h=await setupRawReady(sub);
    intercept(h,'serial_pilot_release_b_raw_ready_spends',async run=>{
      const saved=await run();
      assert.ok(saved.dispatch_token);
      assert.equal((await h.db.prepare(sql).run()).success,true);
      return saved;
    });
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    assert.ok(await h.read('SELECT dispatch_token FROM serial_pilot_release_b_raw_ready_spends'));
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    assert.equal(h.posts(),0);
    assert.equal(await h.read('SELECT next_stage FROM serial_pilot_release_b_raw_ready_results'),null);
    assert.deepEqual(await h.state(),h.before);
  });
});

test('earlier scoped B sends stay inert when the spend reply carries superseded authority',async t=>{
  const stages=[
    ['daily_ready',setup,h=>h.run('DISPATCH')],
    ['raw_pause',setupRawPause,h=>h.run('DISPATCH')],
    ['raw_ledger',setupRawLedger,h=>h.dispatch()],
  ];
  for(const [stage,make,send] of stages) await t.test(stage,async sub=>{
    const h=await make(sub);
    const spends='serial_pilot_release_b_'+stage+'_spends';
    intercept({...h,DB:h.db??h.DB},spends,async run=>{
      const spent=await run();
      assert.ok(spent.dispatch_token);
      h.sql.exec("UPDATE stable_source_revision SET revision=revision+1 WHERE singleton=1");
      return spent;
    });
    assert.equal((await send(h)).outcome,'RECONCILE');
    assert.ok(await h.read('SELECT dispatch_token FROM '+spends));
    assert.equal((await send(h)).outcome,'RECONCILE');
    assert.equal(h.posts(),0);
  });
});

const threeDetailItems=[['item_b','2025-02-01'],['item_a','2025-02-01'],['item_z','2025-01-01']];
async function setupDetailAdmission(t,{workerd=false,detailItems=[],paced=true,drift,protectedSpend=false,
  seedDetailAdmissionGrant=!protectedSpend}={}) {
  const h=await setupRawReady(t,{detailItems,protectedSpend});
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  await h.authorizeObserve();
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'READY_RECORDED',nextStage:'DETAIL'});
  const ready=await h.read(`SELECT r.observation_digest,a.ready_status,a.ready_stamp FROM serial_pilot_release_b_raw_ready_results r
    JOIN serial_pilot_release_b_raw_ready_attempts a USING(round_id)`);
  const {admitReleaseBDetail,readReleaseBDetailAdmission,releaseBDetailAdmissionReaderDigest}=
    require('../dist/sheets/release-b-detail-admission.js');
  if(paced&&detailItems.length&&!workerd) {
    const clock=new DatabaseSync(':memory:');
    const now=new Date(Date.now()+90000).toISOString();
    t.after(()=>clock.close());
    h.sql.function('strftime',{varargs:true},(...values)=>{
      const args=values.map(value=>value==='now'?now:value);
      return clock.prepare(`SELECT strftime(${args.map(()=>'?').join(',')}) AS value`).get(...args).value;
    });
  }
  const db=workerd?await workerdFixture(t,h.sql):h.db;
  h.env.DB=db;
  h.env.ISSUE348_ROUND_B_DETAIL_ADMISSION_ENABLED='true';
  const workerVersion='74444444-4444-4444-8444-444444444444',grantDigest='7'.repeat(64);
  const externalFenceDigest=protectedSpend?'e'.repeat(64):'8'.repeat(64);
  h.env.CF_VERSION_METADATA={id:workerVersion};
  const review=await releaseBDetailAdmissionReaderDigest(email);
  const read=(sql,...args)=>db.prepare(sql).bind(...args).first();
  const grant=async(digest=grantDigest,version=workerVersion)=>db.prepare(`INSERT INTO serial_pilot_release_b_detail_admission_grants
    (grant_digest,round_id,owner_grant_digest,ready_digest,worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
    SELECT ?,b.round_id,b.owner_grant_digest,r.observation_digest,?,?,?,
      strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+5 minutes')
    FROM serial_pilot_release_b_reservations b JOIN serial_pilot_release_b_raw_ready_results r USING(round_id)`)
    .bind(digest,version,review,externalFenceDigest).run();
  if(seedDetailAdmissionGrant)await grant();
  const selection={roundId:round,fingerprint:'a'.repeat(64),jobId,readyDigest:ready.observation_digest,grantDigest,externalFenceDigest};
  const state=()=>Promise.all([
    read('SELECT * FROM sync_jobs WHERE job_id=?',jobId),
    read("SELECT * FROM stable_workbook_claims WHERE spreadsheet_id='book'"),
    read('SELECT * FROM stable_recovery_operations WHERE operation_token=?',h.admitted.operationToken),
    read("SELECT * FROM stable_sheet_pacing WHERE spreadsheet_id='book'"),
    read('SELECT * FROM serial_pilot_release_b_raw_proofs'),
    read('SELECT * FROM serial_pilot_release_b_raw_ready_results'),
  ]);
  const before=await state();
  let reports=false,reads=0;
  globalThis.fetch.mock.mockImplementation(async(input,init)=>{
    const url=new URL(input);
    assert.equal(url.origin,'https://sheets.googleapis.com');
    assert.equal(init.method??'GET','GET');
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer synthetic-token');
    reads++;
    const ranges=url.searchParams.getAll('ranges');
    if(url.pathname==='/v4/spreadsheets/book/values:batchGet'){
      reports=true;
      if(drift==='source') await db.prepare('UPDATE stable_source_revision SET revision=revision+1 WHERE singleton=1').run();
      if(drift==='grant') await db.prepare("UPDATE serial_pilot_release_b_detail_admission_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").run();
      return Response.json({spreadsheetId:'book',valueRanges:ranges.map(range=>({range,majorDimension:'ROWS',values:[['=SUM(1,2)']]}))});
    }
    const tabs=[h.env.SHEET_EXPENSE_DAILY,h.env.CONTINUOUS_DAILY_SHEET,h.env.CONTINUOUS_RAW_SHEET,
      h.env.CONTINUOUS_DETAIL_SHEET,'report'].map((title,index)=>({properties:{title,sheetId:index+1,
      gridProperties:{rowCount:index===2?h.formula.length:20,columnCount:index>=2?26:29,frozenRowCount:2}}}));
    if(reports&&drift==='target'&&!ranges.length&&url.searchParams.get('fields').includes('namedRanges')) tabs[3].properties.title='other DETAIL';
    const found=[ready.ready_status,reports&&drift==='pair'?h.sent.pause_stamp:ready.ready_stamp];
    const sheet={...tabs[0],data:found.map((value,index)=>({startColumn:index+1,
      rowData:[{values:[{userEnteredValue:{stringValue:value}}]}]}))};
    return Response.json({spreadsheetId:'book',sheets:ranges.length?[sheet]:tabs,namedRanges:['MLP_DAILY_STATUS','MLP_DAILY_STATUS_TIME']
      .map((name,index)=>({name,namedRangeId:['pause-status','pause-time'][index],
        range:{sheetId:1,startRowIndex:0,endRowIndex:1,startColumnIndex:index+1,endColumnIndex:index+2}}))});
  });
  return {...h,db,read,state,before,grant,selection,detailReader:review,workerVersion,reads:()=>reads,reports:()=>reports,
    admit:()=>admitReleaseBDetail(h.env,job,selection),history:()=>readReleaseBDetailAdmission(h.env,selection)};
}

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

async function mockFinalAdmission(t,h,stage,{workerd=false,drift,seedGrant=true}={}) {
  h.sql.exec(readFileSync(new URL('../migrations/0093_issue348_release_b_final_admission.sql',import.meta.url),'utf8'));
  const {admitReleaseBFinal,readReleaseBFinalAdmission,releaseBFinalAdmissionReaderDigest}=
    require('../dist/sheets/release-b-final-admission.js');
  const p=await h.read('SELECT * FROM serial_pilot_release_b_final_admission_predecessors WHERE source_stage=?',stage);
  assert.ok(p);
  if(workerd){
    const due=Date.parse(p.admitted_at)+75100;
    await new Promise(resolve=>setTimeout(resolve,Math.max(1,due-Date.now())));
  } else if(stage==='EXPENSE_RAW'){
    const clock=new DatabaseSync(':memory:'),after=new Date(Date.now()+90000).toISOString();
    t.after(()=>clock.close());
    h.sql.function('strftime',{varargs:true},(...values)=>clock.prepare(
      `SELECT strftime(${values.map(()=>'?').join(',')}) AS value`).get(...values.map(value=>value==='now'?after:value)).value);
  } else await h.advanceClock(90_000);
  const version='79797979-7979-4979-8979-797979797979',grantDigest='a7'.repeat(32),externalFenceDigest=protectedCAdoptionFixtures.has(t)?h.selection.externalFenceDigest:'b7'.repeat(32);
  h.env.CF_VERSION_METADATA={id:version};
  h.env.ISSUE348_ROUND_B_FINAL_ADMISSION_ENABLED='true';
  const reader=await releaseBFinalAdmissionReaderDigest(email);
  if(seedGrant)await h.db.prepare(`INSERT INTO serial_pilot_release_b_final_admission_grants
    (grant_digest,round_id,owner_grant_digest,prior_operation_token,source_stage,ready_digest,plan_digest,item_count,
     worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
    SELECT ?,p.round_id,p.owner_grant_digest,p.operation_token,p.source_stage,p.ready_digest,p.plan_digest,p.item_count,?,?,?,
      strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 minutes')
    FROM serial_pilot_release_b_final_admission_predecessor_keys p WHERE p.operation_token=?`)
    .bind(grantDigest,version,reader,externalFenceDigest,p.operation_token).run();
  let providerReads=0,providerPosts=0,reportRead=false;
  globalThis.fetch.mock.mockImplementation(async(input,init)=>{
    const url=new URL(input),ranges=url.searchParams.getAll('ranges');
    assert.equal(url.origin,'https://sheets.googleapis.com');
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer synthetic-token');
    if(init.method==='POST'){providerPosts++;throw Error('FINAL admission cannot POST');}
    providerReads++;
    if(url.pathname==='/v4/spreadsheets/book/values:batchGet'){
      const report=ranges[0]==="'report'!A1:A1";
      if(report){
        reportRead=true;
        if(drift==='source') await h.db.prepare('UPDATE stable_source_revision SET revision=revision+1 WHERE singleton=1').run();
      }
      if(!report) {
        const sheet=stage==='EXPENSE_RAW'?h.env.CONTINUOUS_RAW_SHEET:h.env.CONTINUOUS_DETAIL_SHEET;
        assert.equal(ranges[0],`'${sheet}'!A1:Z${h.formula.length}`);
      }
      const values=report?[['=SUM(1,2)']]:url.searchParams.get('valueRenderOption')==='FORMULA'?h.formula:h.effective;
      return Response.json({spreadsheetId:'book',valueRanges:ranges.map(range=>({range,majorDimension:'ROWS',values}))});
    }
    const tabs=[h.env.SHEET_EXPENSE_DAILY,h.env.CONTINUOUS_DAILY_SHEET,h.env.CONTINUOUS_RAW_SHEET,
      h.env.CONTINUOUS_DETAIL_SHEET,'report'].map((title,i)=>({properties:{title,sheetId:i+1,
      gridProperties:{rowCount:i===2?p.raw_rows:i===3&&stage==='DETAIL'?h.formula.length:20,columnCount:i>=2?26:29,frozenRowCount:2}}}));
    const stamp=reportRead&&drift==='pair'?p.pause_stamp:p.recorded_ready_stamp;
    const notice={...tabs[0],data:[p.recorded_ready_status,stamp].map((value,i)=>({startColumn:i+1,
      rowData:[{values:[{userEnteredValue:{stringValue:value}}]}]}))};
    return Response.json({spreadsheetId:'book',sheets:ranges.length?[notice]:tabs,namedRanges:['MLP_DAILY_STATUS','MLP_DAILY_STATUS_TIME']
      .map((name,i)=>({name,namedRangeId:['pause-status','pause-time'][i],
        range:{sheetId:1,startRowIndex:0,endRowIndex:1,startColumnIndex:i+1,endColumnIndex:i+2}}))});
  });
  const selection={roundId:round,fingerprint:h.selection.fingerprint,jobId,priorOperationToken:p.operation_token,
    sourceStage:stage,readyDigest:p.ready_digest,planDigest:p.plan_digest,grantDigest,externalFenceDigest};
  return {p,selection,providerReads:()=>providerReads,providerPosts:()=>providerPosts,reportsRead:()=>reportRead,
    admit:()=>admitReleaseBFinal(h.env,job,selection),history:()=>readReleaseBFinalAdmission(h.env,selection,h.env.CF_VERSION_METADATA.id)};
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

async function setupFinalPause(t,{detail,admittedFinal,partial=false,workerd=false,seedGrant=true}={}) {
  const h=detail??await setupDetailAdmission(t,{workerd,protectedSpend:protectedCAdoptionFixtures.has(t),
    seedDetailAdmissionGrant:true});
  if(!detail&&!admittedFinal) assert.equal((await h.admit()).outcome,'FINAL_RECORDED');
  const final=admittedFinal?.final??await mockFinalAdmission(t,h,detail?'DETAIL':'EXPENSE_RAW',{workerd});
  const admission=admittedFinal?.admission??await final.admit();
  assert.equal(admission.outcome,'ADMITTED');
  assert.ok(await h.read('SELECT 1 FROM serial_pilot_release_b_final_pause_integrity'));
  const {transitionReleaseBFinalPause,readReleaseBFinalPause,releaseBFinalPauseReaderDigest}=
    require('../dist/sheets/release-b-final-pause.js');
  const version='74747474-7474-4474-8474-747474747474',observer='75757575-7575-4575-8575-757575757575';
  const writerGrant='c9'.repeat(32),observerGrant='d9'.repeat(32),externalFenceDigest=protectedCAdoptionFixtures.has(t)?final.selection.externalFenceDigest:'e9'.repeat(32);
  h.env.ISSUE348_ROUND_B_FINAL_PAUSE_ENABLED='true';
  h.env.CF_VERSION_METADATA={id:version};
  const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  const issue=(mode,grant,worker,reader,attempt=null)=>h.db.prepare(`INSERT INTO serial_pilot_release_b_final_pause_grants
    (grant_digest,round_id,owner_grant_digest,stage_index,operation_token,lease_token,admission_token,plan_digest,predecessor_ready_digest,
     worker_version,reader_digest,external_fence_digest,mode,observer_attempt_token,approved_at,expires_at)
    SELECT ?,p.round_id,p.owner_grant_digest,p.stage_index,p.operation_token,p.lease_token,p.admission_token,p.plan_digest,
      p.predecessor_ready_digest,?,?,?,?,?,${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 minutes')
    FROM serial_pilot_release_b_final_pause_lineage p WHERE p.operation_token=?`)
    .bind(grant,worker,reader,externalFenceDigest,mode,attempt,admission.operationToken).run();
  const reader=await releaseBFinalPauseReaderDigest(email,'DISPATCH');
  if(seedGrant)await issue('DISPATCH',writerGrant,version,reader);
  const selection={roundId:round,fingerprint:h.selection.fingerprint,jobId,operationToken:admission.operationToken,
    leaseToken:admission.leaseToken,readyDigest:final.p.ready_digest,planDigest:final.p.plan_digest,externalFenceDigest};
  const authorizeObserve=async()=>{
    const a=await h.read('SELECT attempt_token FROM serial_pilot_release_b_final_pause_attempts WHERE operation_token=?',admission.operationToken);
    await h.db.prepare(`UPDATE serial_pilot_release_b_final_pause_grants SET revoked_at=${now} WHERE grant_digest=?`).bind(writerGrant).run();
    h.env.CF_VERSION_METADATA={id:observer};
    await issue('OBSERVE',observerGrant,observer,await releaseBFinalPauseReaderDigest(email,'OBSERVE'),a?.attempt_token);
  };
  const state=()=>Promise.all([
    h.read('SELECT * FROM sync_jobs WHERE job_id=?',jobId),
    h.read("SELECT * FROM stable_workbook_claims WHERE spreadsheet_id='book'"),
    h.read('SELECT * FROM stable_recovery_operations WHERE operation_token=?',admission.operationToken),
    h.read('SELECT * FROM serial_pilot_release_b_final_admissions WHERE operation_token=?',admission.operationToken),
  ]);
  let pair=[final.p.recorded_ready_status,final.p.recorded_ready_stamp],posts=0,reads=0,report=false,physicalDrift=false;
  const stableNotice=require('../dist/sheets/stable-edit-notice.js');
  if(detail?.advanceClock&&!workerd) await detail.advanceClock(1000);
  const clock=await h.read("SELECT strftime('%Y-%m-%d %H:%M:%S','now','+7 hours') AS stamp");
  let setFinalNoticeClock;
  if(!workerd){
    setFinalNoticeClock=detail?.setNoticeClock;
    if(!setFinalNoticeClock){
      const mockClock=t.mock.method(stableNotice,'stableNoticeTimestamp',()=>clock.stamp);
      setFinalNoticeClock=value=>mockClock.mock.mockImplementation(()=>value);
    }
    setFinalNoticeClock(clock.stamp);
  }
  globalThis.fetch.mock.mockImplementation(async(input,init)=>{
    const url=new URL(input),ranges=url.searchParams.getAll('ranges');
    assert.equal(url.origin,'https://sheets.googleapis.com');
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer synthetic-token');
    if(init.method==='POST'){
      assert.equal(url.pathname,'/v4/spreadsheets/book:batchUpdate');
      posts++;
      const attempt=await h.read('SELECT request_body FROM serial_pilot_release_b_final_pause_attempts');
      assert.equal(init.body,attempt.request_body);
      assert.ok(await h.read('SELECT dispatch_token FROM serial_pilot_release_b_final_pause_spends'));
      const {requests}=JSON.parse(init.body);
      assert.equal(requests.length,2);
      assert.deepEqual(requests.map(({findReplace})=>findReplace.find),pair);
      assert.deepEqual(requests.map(({findReplace})=>findReplace.range.sheetId),[1,1]);
      pair=[requests[0].findReplace.replacement,partial?pair[1]:requests[1].findReplace.replacement];
      throw new TypeError('synthetic book processed notice and reply was lost');
    }
    reads++;
    if(url.pathname==='/v4/spreadsheets/book/values:batchGet'){
      report=true;
      return Response.json({spreadsheetId:'book',valueRanges:ranges.map(range=>({range,majorDimension:'ROWS',values:[['=SUM(1,2)']]}))});
    }
    const tabs=[h.env.SHEET_EXPENSE_DAILY,h.env.CONTINUOUS_DAILY_SHEET,h.env.CONTINUOUS_RAW_SHEET,h.env.CONTINUOUS_DETAIL_SHEET,'report']
      .map((title,i)=>({properties:{title:physicalDrift&&report&&!ranges.length&&i===3?'renamed':title,sheetId:i+1,
        gridProperties:{rowCount:i===2?final.p.raw_rows:i===3&&detail?h.formula.length:20,columnCount:i>=2?26:29,frozenRowCount:2}}}));
    const notice={...tabs[0],data:pair.map((value,i)=>({startColumn:i+1,rowData:[{values:[{userEnteredValue:{stringValue:value}}]}]}))};
    return Response.json({spreadsheetId:'book',sheets:ranges.length?[notice]:tabs,namedRanges:['MLP_DAILY_STATUS','MLP_DAILY_STATUS_TIME']
      .map((name,i)=>({name,namedRangeId:['pause-status','pause-time'][i],range:{sheetId:1,startRowIndex:0,endRowIndex:1,
        startColumnIndex:i+1,endColumnIndex:i+2}}))});
  });
  return {...h,admission,authorizeObserve,state,issue,version,reader,writerGrant,observerGrant,setFinalNoticeClock,
    posts:()=>posts,reads:()=>reads,report:()=>report,drift:()=>{physicalDrift=true;},
    restoreReadyStamp:()=>{pair[1]=final.p.recorded_ready_stamp;},
    run:mode=>transitionReleaseBFinalPause(h.env,job,
      {...selection,grantDigest:mode==='DISPATCH'?writerGrant:observerGrant},mode),
    history:()=>readReleaseBFinalPause(h.env,{...selection,grantDigest:writerGrant},h.env.CF_VERSION_METADATA.id)};
}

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

async function setupFinalProof(t,{workerd=false,detail,pausedFinal,seedGrant=true}={}) {
  const h=pausedFinal??await setupFinalPause(t,{detail,workerd});
  if(!pausedFinal){
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    assert.equal(h.posts(),1);
    await h.authorizeObserve();
    assert.equal((await h.run('OBSERVE')).outcome,'PAUSE_RECORDED');
  }
  assert.ok(await h.read('SELECT verified FROM serial_pilot_release_b_final_proof_integrity'));
  const {observeReleaseBFinalProof,readReleaseBFinalProof,releaseBFinalProofReaderDigest}=
    require('../dist/sheets/release-b-final-proof.js');
  const p=await h.read('SELECT * FROM serial_pilot_release_b_final_pause_positive');
  const manifest=await h.read('SELECT projection_manifest FROM serial_pilot_release_b_final_proof_manifests WHERE operation_token=?',p.operation_token);
  assert.ok(manifest);
  assert.deepEqual(JSON.parse(manifest.projection_manifest).map(m=>m[2]),['DAILY','EXPENSE_RAW',...Array(p.item_count).fill('DETAIL')]);
  const grantDigest='9d'.repeat(32),externalFenceDigest=protectedCAdoptionFixtures.has(t)?h.selection.externalFenceDigest:'9e'.repeat(32),version='79999999-9999-4999-8999-999999999999';
  h.env.ISSUE348_ROUND_B_FINAL_PROOF_ENABLED='true';
  h.env.CF_VERSION_METADATA={id:version};
  h.env.SHEET_EXPENSE_RAW='V52_EXPENSE_RAW';
  h.env.SHEET_PURCHASE_DETAILS='รายละเอียดการซื้อ';
  if(seedGrant)await h.db.prepare(`INSERT INTO serial_pilot_release_b_final_proof_grants
    (grant_digest,round_id,operation_token,owner_grant_digest,admission_token,lease_token,plan_digest,pause_digest,
     worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
    SELECT ?,p.round_id,p.operation_token,p.owner_grant_digest,p.admission_token,p.lease_token,p.plan_digest,p.pause_digest,?,?,?,
      strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 minutes')
    FROM serial_pilot_release_b_final_pause_positive p WHERE p.operation_token=?`)
    .bind(grantDigest,version,await releaseBFinalProofReaderDigest(email),externalFenceDigest,p.operation_token).run();
  const selection={roundId:round,fingerprint:p.incident_fingerprint,jobId,operationToken:p.operation_token,leaseToken:p.lease_token,
    admissionToken:p.admission_token,planDigest:p.plan_digest,pauseDigest:p.pause_digest,grantDigest,externalFenceDigest};
  const fixture=await installReleaseProviderFixture(h,p,manifest);
  return {...fixture,run:()=>observeReleaseBFinalProof(h.env,job,selection),
    history:()=>readReleaseBFinalProof(h.env,selection,h.env.CF_VERSION_METADATA.id)};
}

async function installReleaseProviderFixture(h,p,manifest,{parked=false}={}) {
  const {combinedLedgerSpillFormulas}=await import('../scripts/combined-ledger-report-formulas.mjs');
  const {detailCarrierHeaders,ledgerCarrierFormulas}=require('../dist/sheets/atomic-expense-ledger-template.js');
  const blankDetail={formula:[[...detailCarrierHeaders]],effective:[[...detailCarrierHeaders]]};
  for(let row=2;row<=8;row++){
    const marker='MPL1_EMPTY_'+row+'_'+String(row).padStart(32,'0');
    blankDetail.formula.push(Object.assign(Array(26).fill(''),ledgerCarrierFormulas('DETAIL',row),{25:marker}));
    blankDetail.effective.push(Object.assign(Array(26).fill(''),{25:marker}));
  }
  const raw=h.rawGrid;
  const detailGrid=p.item_count?{formula:h.formula,effective:h.effective}:blankDetail;
  assert.ok(raw);
  const views=combinedLedgerSpillFormulas({rawNew:p.raw_sheet_name,detailNew:p.detail_sheet_name,rawCombined:'V52_EXPENSE_RAW_ALL',
    detailCombined:'V52_PURCHASE_DETAIL_ALL',rawOldRows:30,rawNewRows:raw.formula.length,detailOldRows:30,detailNewRows:detailGrid.formula.length});
  const statusPair=[paused,p.pause_stamp];
  const legacy=mode=>{
    const sample=h.legacy(mode);
    sample[0]=[null,...statusPair];
    return sample;
  };
  const ordered=JSON.parse(p.plan_json);
  const date=(await h.read("SELECT transaction_date FROM expense_events WHERE expense_id='exp_b'")).transaction_date;
  const serial=Math.floor((Date.parse(date+'T00:00:00Z')-Date.UTC(1899,11,30))/86400000);
  const clean=[['Date','Expense_ID / Legacy row','Description','Amount','Wallet','Category','Source','Sales_Addback_Basis'],
    ...parked?[]:[[serial,'exp_b','B',1,'SHOP_BANK','ingredients','V52_CONFIRMED']]];
  const matrix={
    [p.notice_sheet_name]:{formula:legacy(true),effective:legacy(false)},
    [p.daily_sheet_name]:h.daily,
    [p.raw_sheet_name]:raw,
    [p.detail_sheet_name]:detailGrid,
    report:{formula:[['=SUM(1,2)']],effective:[[3]]},
    'V52_EXPENSE_RAW_ALL':{formula:[[views.raw]],effective:[['Expense_ID'],...parked?[]:[['exp_b']]]},
    'V52_PURCHASE_DETAIL_ALL':{formula:[[views.detail]],effective:[['Purchase_Item_ID','Expense_ID'],...ordered.map(id=>[id,'exp_b'])]},
    '97_EXPENSE_CLEAN':{formula:clean,effective:clean},
  };
  const properties=[
    [p.notice_sheet_name,1,20,29],[p.daily_sheet_name,2,10,29],[p.raw_sheet_name,3,raw.formula.length,26],
    [p.detail_sheet_name,4,detailGrid.formula.length,26],['report',5,20,26],['V52_EXPENSE_RAW',6,30,26],
    ['V52_EXPENSE_RAW_ALL',7,60,26],['V52_PURCHASE_DETAIL_ALL',8,60,26],['รายละเอียดการซื้อ',9,30,26],
    ['97_EXPENSE_CLEAN',10,4500,8],
  ];
  const tabs=properties.map(([title,sheetId,rowCount,columnCount])=>({properties:{title,sheetId,
    gridProperties:{rowCount,columnCount,frozenRowCount:2}}}));
  const column=letters=>[...letters].reduce((n,ch)=>n*26+ch.charCodeAt(0)-64,0);
  let reads=0,posts=0,captures=0,drift,driftAt,closeTransport,cDailyFormat,groupedPauseDrift=0,noticeCarrierDrift=0,onFinalNotice;
  h.mockReportHealth?.mock.restore();
  globalThis.fetch.mock.mockImplementation(async(input,init)=>{
    const url=new URL(input),ranges=url.searchParams.getAll('ranges'),render=url.searchParams.get('valueRenderOption');
    assert.equal(url.origin,'https://sheets.googleapis.com');
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer synthetic-token');
    if(init.method==='POST'){
      posts++;
      if(!closeTransport) throw Error('FINAL proof is read-only');
      assert.equal(url.pathname,'/v4/spreadsheets/book:batchUpdate');
      if(closeTransport.stage==='C_DAILY'){
        const d=await h.read('SELECT * FROM serial_pilot_release_c_daily_spent');
        assert.equal(init.body,d.request_body);
        const {requests}=JSON.parse(init.body);
        const insert=requests.find(request=>request.insertRange)?.insertRange;
        const update=requests.find(request=>request.updateCells)?.updateCells;
        assert.deepEqual(insert?.range,{sheetId:2,startRowIndex:d.target_row-1,endRowIndex:d.target_row,startColumnIndex:0,endColumnIndex:25});
        assert.deepEqual(update?.start,{sheetId:2,rowIndex:d.target_row-1,columnIndex:0});
        const cells=update.rows[0].values.map(({userEnteredValue})=>userEnteredValue?.stringValue??userEnteredValue?.formulaValue??null);
        const {decodeAtomicDailyPayload}=require('../dist/sheets/atomic-daily-template.js');
        const written=decodeAtomicDailyPayload(cells[24]);
        assert.equal(written.expenseId,'exp_c');
        assert.equal(written.operationMarker,d.marker);
        assert.deepEqual(requests.map(request=>Object.keys(request)[0]),[
          ...d.blank_tail?['appendDimension']:[], 'insertRange','updateCells',
        ]);
        const existing=matrix[p.daily_sheet_name];
        const paid=written.amountSatang/100,inCash=['F','G','H'].includes(written.amountColumn);
        const lastBalance=existing.effective.slice(0,d.target_row-1).findLast(row=>typeof row[9]==='number')?.[9]??100;
        const balance=lastBalance-(inCash?paid:0),amountIndex=written.amountColumn.charCodeAt(0)-65;
        const {stableDailyExpenseKey}=require('../dist/sheets/daily-stable-row-plan.js');
        const effective=Object.assign(Array(25).fill(null),{
          0:written.postingYear,1:written.postingMonth,2:written.postingDay,3:written.description,[amountIndex]:paid,
          8:inCash?paid:null,9:balance,17:inCash?null:paid,18:balance-(inCash?0:paid),
          20:Math.floor((Date.UTC(written.postingYear,written.postingMonth-1,written.postingDay)-Date.UTC(1899,11,30))/86400000),
          21:written.category,22:written.wallet,23:stableDailyExpenseKey(written.expenseId),24:cells[24],
        });
        existing.formula.splice(d.target_row-1,0,cells);
        existing.effective.splice(d.target_row-1,0,effective);
        tabs[1].properties.gridProperties.rowCount++;
        cDailyFormat={row:d.target_row,values:update.rows[0].values.slice(4,21).map(cell=>({userEnteredFormat:cell.userEnteredFormat}))};
        throw new TypeError('synthetic committed C DAILY reply lost');
      }
      if(closeTransport.stage==='C_RAW_LEDGER'){
        const d=await h.read('SELECT * FROM serial_pilot_release_c_raw_ledger_spent');
        assert.equal(init.body,d.request_body);
        const [request]=JSON.parse(init.body).requests;
        const row=d.ledger_target_row-1,appending=d.ledger_write_mode==='APPEND';
        const rawSheet=tabs.find(tab=>tab.properties.sheetId===d.raw_sheet_id);
        if(appending){
          assert.equal(row,raw.formula.length);
          assert.equal(request.appendCells.sheetId,d.raw_sheet_id);
          raw.formula.push(request.appendCells.rows[0].values.map(cell=>cell.userEnteredValue?.formulaValue??cell.userEnteredValue?.stringValue??null));
          raw.effective.push([]);
          rawSheet.properties.gridProperties.rowCount++;
        } else {
          assert.equal(request.findReplace.range.sheetId,d.raw_sheet_id);
          assert.equal(request.findReplace.range.startRowIndex,row);
          assert.equal(request.findReplace.find,raw.formula[row][25]);
          raw.formula[row][25]=request.findReplace.replacement;
        }
        const {decodeLedgerCarrier,ledgerCarrierDisplay}=require('../dist/sheets/atomic-expense-ledger-template.js');
        const payload=raw.formula[row][25],carrier=decodeLedgerCarrier(payload);
        assert.equal(carrier.expenseId,'exp_c');
        assert.equal(carrier.writeMarker,d.ledger_marker);
        for(const [index,value] of ledgerCarrierDisplay(carrier).entries())raw.effective[row][index]=value;
        raw.effective[row][25]=payload;
        matrix['V52_EXPENSE_RAW_ALL'].effective.push(['exp_c']);
        if(!clean.some(entry=>entry[1]==='exp_c'))clean.push([serial,'exp_c','C',2,'SHOP_BANK','ingredients','V52_CONFIRMED']);
        throw new TypeError('synthetic committed C RAW ledger reply lost');
      }
      if(['C_DETAIL_LEDGER','C_DETAIL_RECURRING_LEDGER'].includes(closeTransport.stage)){
        const recurring=closeTransport.stage==='C_DETAIL_RECURRING_LEDGER';
        const d=await h.read(`SELECT request_body,ledger_target_row,ledger_write_mode,detail_sheet_id,
          ${recurring?'item_id':'first_item_id'} AS item_id,ledger_marker
          FROM serial_pilot_release_c_detail_${recurring?'recurring_':''}ledger_spent${recurring?' WHERE operation_token=?':''}`,
          ...(recurring?[closeTransport.operationToken]:[]));
        assert.equal(init.body,d.request_body);
        const [request]=JSON.parse(init.body).requests;
        const row=d.ledger_target_row-1,appending=d.ledger_write_mode==='APPEND';
        const detailSheet=tabs.find(tab=>tab.properties.sheetId===d.detail_sheet_id);
        if(appending){
          assert.equal(row,detailGrid.formula.length);
          assert.equal(request.appendCells.sheetId,d.detail_sheet_id);
          detailGrid.formula.push(request.appendCells.rows[0].values.map(cell=>cell.userEnteredValue?.formulaValue??cell.userEnteredValue?.stringValue??null));
          detailGrid.effective.push([]);
          detailSheet.properties.gridProperties.rowCount++;
        }else{
          assert.equal(request.findReplace.range.sheetId,d.detail_sheet_id);
          assert.equal(request.findReplace.range.startRowIndex,row);
          assert.equal(request.findReplace.find,detailGrid.formula[row][25]);
          detailGrid.formula[row][25]=request.findReplace.replacement;
        }
        const {decodeLedgerCarrier,ledgerCarrierDisplay}=require('../dist/sheets/atomic-expense-ledger-template.js');
        const payload=detailGrid.formula[row][25],carrier=decodeLedgerCarrier(payload);
        assert.equal(carrier.expenseId,'exp_c');
        assert.equal(carrier.itemId,d.item_id);
        assert.equal(carrier.writeMarker,d.ledger_marker);
        for(const [index,value] of ledgerCarrierDisplay(carrier).entries())detailGrid.effective[row][index]=value;
        detailGrid.effective[row][25]=payload;
        matrix['V52_PURCHASE_DETAIL_ALL'].effective.push([carrier.itemId,carrier.expenseId]);
        throw new TypeError('synthetic committed C DETAIL ledger reply lost');
      }
      const tables=closeTransport.stage==='C_FINAL_NOTICE'?'serial_pilot_release_c_final_notice':
      closeTransport.stage==='C_DETAIL_RECURRING_READY'?'serial_pilot_release_c_detail_recurring_ready':
        closeTransport.stage==='C_DETAIL_RECURRING_PAUSE'?'serial_pilot_release_c_detail_recurring_pause':
        closeTransport.stage==='C_DETAIL_READY'?'serial_pilot_release_c_detail_ready':
        closeTransport.stage==='C_DETAIL_PAUSE'?'serial_pilot_release_c_detail_pause':
        closeTransport.stage==='C_RAW_READY'?'serial_pilot_release_c_raw_ready':
        closeTransport.stage==='C_RAW_PAUSE'?'serial_pilot_release_c_raw_pause':
        closeTransport.stage==='C_READY'?'serial_pilot_release_c_daily_ready':
        closeTransport.stage==='C'?'serial_pilot_release_c_pause':'serial_pilot_release_b_final_close';
      const finalPhase=closeTransport.stage==='C_FINAL_NOTICE'?closeTransport.phase??'PAUSE':null;
      const operationScope=closeTransport.operationToken?' WHERE operation_token=?':'';
      const tokens=closeTransport.operationToken?[closeTransport.operationToken]:[];
      const a=finalPhase?await h.read(`SELECT request_body FROM ${tables}_attempts WHERE phase=?`,finalPhase):
        await h.read(`SELECT request_body FROM ${tables}_attempts${operationScope}`,...tokens);
      assert.equal(init.body,a.request_body);
      const spend=finalPhase?await h.read(`SELECT s.dispatch_token FROM ${tables}_spends s
        JOIN ${tables}_attempts a USING(attempt_token) WHERE a.phase=?`,finalPhase):
        await h.read(`SELECT dispatch_token FROM ${tables}_spends${operationScope}`,...tokens);
      assert.ok(spend);
      const {requests}=JSON.parse(init.body);
      assert.equal(requests.length,2);
      assert.deepEqual(requests.map(({findReplace})=>findReplace.find),statusPair);
      assert.deepEqual(requests.map(({findReplace})=>findReplace.range.sheetId),[1,1]);
      const replacement=requests.map(({findReplace})=>findReplace.replacement);
      statusPair[0]=replacement[0];
      if(!closeTransport.partial) statusPair[1]=replacement[1];
      for(const render of ['formula','effective']) matrix[p.notice_sheet_name][render][0]=[null,...statusPair];
      throw new TypeError('synthetic committed notice reply lost');
    }
    reads++;
    if(url.pathname==='/v4/spreadsheets/book/values:batchGet'){
      if(render==='FORMULA'&&++captures===driftAt&&drift==='daily') h.daily.formula[4][24]+='-expired';
      if(render==='FORMULA'&&captures===driftAt&&drift==='source'){
        await h.db.prepare('UPDATE stable_source_revision SET revision=revision+1 WHERE singleton=1').run();
      }
      if(render==='FORMULA'&&groupedPauseDrift>0&&ranges.length===3&&ranges[2].startsWith(`'${p.notice_sheet_name}'!X1:X`)&&
          --groupedPauseDrift===0) matrix[p.notice_sheet_name].formula[0][2]='synthetic late PAUSE grid drift';
      const valueRanges=ranges.map(range=>{
        const match=/^'([^']+)'!([A-Z]+)([0-9]+)(?::([A-Z]+)([0-9]+))?$/.exec(range);
        assert.ok(match,range);
        const [,name,from,first,to=from,last=first]=match;
        const values=matrix[name][render==='FORMULA'?'formula':'effective'].slice(Number(first)-1,Number(last))
          .map(row=>row.slice(column(from)-1,column(to)));
        return {range,majorDimension:'ROWS',values};
      });
      return Response.json({spreadsheetId:'book',valueRanges});
    }
    assert.equal(url.pathname,'/v4/spreadsheets/book');
    if(noticeCarrierDrift>0&&ranges.includes('MLP_DAILY_STATUS')&&--noticeCarrierDrift===0)onFinalNotice();
    if(cDailyFormat&&ranges[0]===`'${p.daily_sheet_name}'!E${cDailyFormat.row}:U${cDailyFormat.row}`){
      return Response.json({sheets:[{...tabs[1],data:[{startRow:cDailyFormat.row-1,startColumn:4,rowData:[{values:cDailyFormat.values}]}]}]});
    }
    const notice={...tabs[0],data:statusPair.map((value,index)=>({startColumn:index+1,
      rowData:[{values:[{userEnteredValue:{stringValue:value}}]}]}))};
    return Response.json({spreadsheetId:'book',sheets:ranges.length?[notice]:tabs,namedRanges:['MLP_DAILY_STATUS','MLP_DAILY_STATUS_TIME']
      .map((name,index)=>({name,namedRangeId:['pause-status','pause-time'][index],range:{sheetId:1,startRowIndex:0,endRowIndex:1,
        startColumnIndex:index+1,endColumnIndex:index+2}}))});
  });
  return {...h,raw,manifest:manifest.projection_manifest,reads:()=>reads,posts:()=>posts,captures:()=>captures,
    driftLate:kind=>{drift=kind;driftAt=captures+2;},
    configureClose:options=>{closeTransport=options;},
    driftCarrierOnFinalCNotice:()=>{noticeCarrierDrift=2;onFinalNotice=()=>{h.daily.formula[cDailyFormat.row-1][24]=null;};},
    atFinalCNotice:action=>{noticeCarrierDrift=2;onFinalNotice=action;},
    expenseClean:clean,
    detailGrid,
    changeInstalledReportFormula:value=>{matrix.report.formula[0][0]=value;},
    changeCombinedDetailHeader:value=>{matrix['V52_PURCHASE_DETAIL_ALL'].effective[0][1]=value;},
    addPrematureCDetail:item=>{
      const ids=matrix['V52_PURCHASE_DETAIL_ALL'].effective;
      ids.push([item,'exp_c']);
      return ()=>ids.pop();
    },
    addReportedCRaw:()=>{
      const rawIds=matrix['V52_EXPENSE_RAW_ALL'].effective;
      rawIds.push(['exp_c']);
      return ()=>rawIds.pop();
    },
    addUnexpectedCRaw:()=>{
      const {decodeLedgerCarrier,encodeLedgerCarrier,ledgerCarrierDisplay}=require('../dist/sheets/atomic-expense-ledger-template.js');
      const slot=raw.formula.findIndex(row=>decodeLedgerCarrier(row[25])?.expenseId==='exp_b');
      assert.ok(slot>0);
      const original=[raw.formula[slot],raw.effective[slot]];
      const row=decodeLedgerCarrier(original[0][25]),values=[...row.values];
      values[0]='exp_c';
      const successor={...row,expenseId:'exp_c',values},encoded=encodeLedgerCarrier(successor);
      raw.formula[slot]=[...original[0]];
      raw.effective[slot]=[...original[1]];
      for(const [index,value] of ledgerCarrierDisplay(successor).entries())raw.effective[slot][index]=value;
      raw.formula[slot][25]=raw.effective[slot][25]=encoded;
      return ()=>{[raw.formula[slot],raw.effective[slot]]=original;};
    },
    driftGroupedCPause:()=>{groupedPauseDrift=2;},
    groupedCPauseDrifted:()=>matrix[p.notice_sheet_name].formula[0][2]!==statusPair[1],
    changeNoticeStamp:stamp=>{
      statusPair[1]=stamp;
      for(const render of ['formula','effective']) matrix[p.notice_sheet_name][render][0]=[null,...statusPair];
    },
    addReportedSuccessor:()=>clean.push([serial,'exp_c','C',2,'SHOP_BANK','ingredients','V52_CONFIRMED']),
    dropFirstDetail:()=>{
      const victim=JSON.parse(manifest.projection_manifest)[2][9]-1;
      const original=[detailGrid.formula[victim],detailGrid.effective[victim]];
      detailGrid.formula[victim]=[];
      detailGrid.effective[victim]=[];
      return ()=>{[detailGrid.formula[victim],detailGrid.effective[victim]]=original;};
    },
  };
}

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


async function setupFinalClose(t,{detail,workerd=false,provedFinal,partial=false,seedGrant=true}={}) {
  const h=provedFinal??await setupFinalProof(t,{detail,workerd});
  if(!provedFinal) assert.equal((await h.run()).outcome,'FINAL_PROOF_RECORDED');
  assert.ok(await h.read('SELECT verified FROM serial_pilot_release_b_final_close_integrity'));
  const {transitionReleaseBFinalClose,readReleaseBFinalClose,releaseBFinalCloseReaderDigest}=require('../dist/sheets/release-b-final-close.js');
  const p=await h.read('SELECT * FROM serial_pilot_release_b_final_proof_lineage');
  assert.ok(p);
  const writer='74449999-9999-4999-8999-999999999999',observer='75559999-9999-4999-8999-999999999999';
  const writerGrant='8c'.repeat(32),readerGrant='8d'.repeat(32),fence=protectedCAdoptionFixtures.has(t)?h.selection.externalFenceDigest:'8e'.repeat(32);
  const stableNotice=require('../dist/sheets/stable-edit-notice.js');
  const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  if(workerd){
    if(stableNotice.stableNoticeTimestamp()===p.pause_stamp) await new Promise(resolve=>setTimeout(resolve,1050-Date.now()%1000));
  } else {
    const at=await h.read(`SELECT ${now} AS now`);
    const clock=new DatabaseSync(':memory:'),time=new Date(Date.parse(at.now)+1000).toISOString();
    t.after(()=>clock.close());
    h.sql.function('strftime',{varargs:true},(...values)=>clock.prepare(
      `SELECT strftime(${values.map(()=>'?').join(',')}) AS value`).get(...values.map(value=>value==='now'?time:value)).value);
    const notice=await h.read("SELECT strftime('%Y-%m-%d %H:%M:%S','now','+7 hours') AS stamp");
    h.setFinalNoticeClock(notice.stamp);
  }
  h.env.ISSUE348_ROUND_B_FINAL_CLOSE_ENABLED='true';
  const issue=async(mode,grant,version,attempt=null)=>{
    const reader=await releaseBFinalCloseReaderDigest(email,mode);
    return h.db.prepare(`INSERT INTO serial_pilot_release_b_final_close_grants
      (grant_digest,round_id,owner_grant_digest,stage_index,operation_token,lease_token,admission_token,final_seal_token,
       final_proof_digest,pause_digest,plan_digest,worker_version,reader_digest,external_fence_digest,mode,observer_attempt_token,approved_at,expires_at)
      SELECT ?,p.round_id,p.owner_grant_digest,p.stage_index,p.operation_token,p.lease_token,p.admission_token,p.seal_token,
        p.proof_digest,p.pause_digest,p.plan_digest,?,?,?,?,?,${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 minutes')
      FROM serial_pilot_release_b_final_proof_lineage p WHERE p.operation_token=?`)
      .bind(grant,version,reader,fence,mode,attempt,p.operation_token).run();
  };
  h.env.CF_VERSION_METADATA={id:writer};
  if(seedGrant)await issue('DISPATCH',writerGrant,writer);
  const switchReader=async()=>{
    const attempt=await h.read('SELECT attempt_token FROM serial_pilot_release_b_final_close_attempts');
    await h.db.prepare(`UPDATE serial_pilot_release_b_final_close_grants SET revoked_at=${now} WHERE grant_digest=?`).bind(writerGrant).run();
    h.env.CF_VERSION_METADATA={id:observer};
    await issue('OBSERVE',readerGrant,observer,attempt.attempt_token);
  };
  const selection={roundId:round,fingerprint:p.incident_fingerprint,jobId,operationToken:p.operation_token,
    leaseToken:p.lease_token,admissionToken:p.admission_token,planDigest:p.plan_digest,pauseDigest:p.pause_digest,
    proofSealToken:p.seal_token,proofDigest:p.proof_digest,externalFenceDigest:fence};
  h.configureClose({partial});
  return {...h,p,writerGrant,readerGrant,switchReader,issue,writer,
    run:mode=>transitionReleaseBFinalClose(h.env,job,{...selection,grantDigest:mode==='DISPATCH'?writerGrant:readerGrant},mode),
    history:()=>readReleaseBFinalClose(h.env,{...selection,grantDigest:writerGrant},h.env.CF_VERSION_METADATA.id)};
}

async function assertFinalClosed(h,result){
  assert.equal(result.outcome,'FINAL_CLOSED');
  const [jobState,claimState,operationState,admissionState]=await h.state();
  assert.equal(jobState.status,'COMPLETED');
  assert.equal(jobState.lease_token,null);
  assert.equal(jobState.lease_until,null);
  assert.equal(jobState.attempt_count,h.p.stage_index+2);
  assert.equal(claimState,null);
  assert.equal(operationState.state,'VERIFIED');
  assert.equal(admissionState.admission_token,h.p.admission_token);
  assert.equal((await h.read("SELECT state FROM stable_recovery_epochs WHERE epoch_id=?",epoch)).state,'COMPLETE');
  assert.equal((await h.read("SELECT state FROM serial_pilot_rounds WHERE round_id=?",round)).state,'OPEN');
  assert.equal(await h.read('SELECT round_id FROM serial_pilot_release_c_park_reservations'),null);
  assert.equal((await h.read('SELECT proof_digest FROM serial_pilot_release_b_final_proofs')).proof_digest,h.p.proof_digest);
  assert.equal(h.queue.length,0);
}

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

async function setupCAfterB(t,{workerd=false,detail,closedB,seedGrant=true}={}) {
  const h=closedB??await setupFinalClose(t,{detail,workerd});
  if(!closedB){
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    await h.switchReader();
    await assertFinalClosed(h,await h.run('OBSERVE'));
  }
  assert.equal((await h.read('SELECT job_id FROM serial_pilot_round_items WHERE round_id=? AND ordinal=1',round)).job_id,successorJobId);
  assert.ok(await h.read('SELECT verified FROM serial_pilot_release_c_after_b_integrity'));
  const {readReleaseCAfterBCandidateSource}=require('../dist/sheets/stable-expense-source.js');
  const {reserveReleaseCAfterB,readReleaseCAfterB,releaseCAfterBReaderDigest}=require('../dist/admin/serial-round-c-after-b.js');
  const b=await h.read('SELECT * FROM serial_pilot_release_b_final_close_lineage');
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const cSource=await readReleaseCAfterBCandidateSource(h.env,cJob,b.close_token,{roundId:round,closeDigest:b.close_digest,cJobId:successorJobId});
  assert.ok(cSource);
  const grantDigest='c4'.repeat(32),externalFenceDigest=protectedCAdoptionFixtures.has(t)?h.selection.externalFenceDigest:'c5'.repeat(32),version='79998888-8888-4888-8888-888888888888';
  const selection={roundId:round,fingerprint:b.incident_fingerprint,bJobId:jobId,bCloseToken:b.close_token,bCloseDigest:b.close_digest,
    cJobId:successorJobId,cSourceDigest:cSource.digest,grantDigest,externalFenceDigest};
  const reader=await releaseCAfterBReaderDigest(email);
  h.env.CF_VERSION_METADATA={id:version};
  h.env.ISSUE348_ROUND_C_AFTER_B_ENABLED='true';
  if(seedGrant)await h.db.prepare(`INSERT INTO serial_pilot_release_c_after_b_grants
    (grant_digest,round_id,b_close_token,b_close_digest,c_job_id,c_expense_id,c_trace_id,c_updated_at,c_source_revision,c_source_digest,
     worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
    SELECT ?,p.round_id,p.close_token,p.close_digest,p.c_job_id,p.c_expense_id,p.c_trace_id,p.c_updated_at,p.source_revision,?,?,?,?,
      strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 minutes')
    FROM serial_pilot_release_c_after_b_scope p WHERE p.round_id=?`)
    .bind(grantDigest,cSource.digest,version,reader,externalFenceDigest,round).run();
  const state=()=>Promise.all([
    h.read('SELECT * FROM sync_jobs WHERE job_id=?',successorJobId),
    h.read("SELECT * FROM stable_workbook_claims WHERE spreadsheet_id='book'"),
    h.read("SELECT * FROM stable_recovery_epochs WHERE epoch_id=?",'normal_scoped348_c_'+round),
    h.read("SELECT * FROM continuous_normal_recovery_admissions WHERE epoch_id=?",'normal_scoped348_c_'+round),
  ]);
  return {...h,b,selection,state,run:(overrides={},env=h.env)=>reserveReleaseCAfterB(env,job,{...selection,...overrides}),
    history:()=>readReleaseCAfterB(h.env,selection,h.env.CF_VERSION_METADATA.id)};
}

async function assertSuccessorReserved(h,result,original){
  assert.equal(result.outcome,'C_RESERVED');
  assert.equal(result.predecessor,'COMPLETED_B');
  assert.equal(result.predecessorJobId,jobId);
  assert.equal(result.successorJobId,successorJobId);
  const [current,claim,epoch,admission]=await h.state();
  assert.deepEqual(current,original);
  const row=await h.read('SELECT * FROM serial_pilot_release_c_after_b_reservations');
  assert.equal(row.receipt_digest,result.receiptDigest);
  assert.equal(row.b_close_digest,h.b.close_digest);
  assert.equal(claim.operation_token,row.c_claim_token);
  assert.equal(claim.state,'HELD');
  assert.equal(claim.notice_stamp,null);
  assert.equal(claim.notice_identity,null);
  assert.equal(epoch.epoch_id,row.c_epoch_id);
  assert.equal(epoch.state,'ARMED');
  assert.equal(admission.expense_id,'exp_c');
  assert.equal(await h.read('SELECT operation_token FROM stable_recovery_operations WHERE epoch_id=?',epoch.epoch_id),null);
  assert.equal(await h.read('SELECT c_job_id FROM serial_pilot_release_c_park_reservations'),null);
  assert.equal(await h.read('SELECT lease_token FROM serial_pilot_release_c_adoptions'),null);
  assert.equal((await h.read('SELECT state FROM serial_pilot_rounds WHERE round_id=?',round)).state,'OPEN');
  assert.equal(h.queue.length,0);
}

test('release C reserves only ordered member one after completed B',async t=>{
  const h=await setupCAfterB(t);
  Object.assign(h.env,{STABLE_RECOVERY_GATE_ENABLED:'false',MONTHLY_REPORT_OPERATOR_ENABLED:'true'});
  const [original]=await h.state();
  const posts=h.posts(),prepare=h.db.prepare;
  h.db.prepare=function(sql){
    const statement=prepare.call(this,sql);
    if(sql.startsWith('INSERT INTO serial_pilot_release_c_after_b_reservations')){
      const run=statement.run.bind(statement);
      statement.run=async()=>{await run();throw Error('synthetic committed C reservation ACK lost');};
    }
    return statement;
  };
  assert.deepEqual(await h.run({cJobId:jobId}),{outcome:'RECONCILE'});
  const [one,two]=await Promise.all([h.run(),h.run()]);
  await assertSuccessorReserved(h,one,original);
  assert.deepEqual(two,one);
  await assert.rejects(h.db.prepare("UPDATE sync_jobs SET status='PROCESSING', attempt_count=attempt_count+1 WHERE job_id=?")
    .bind(successorJobId).run(),/RELEASE_B_QUEUE_FENCED/);
  h.env.CF_VERSION_METADATA={id:'79997777-7777-4777-8777-777777777777'};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const reads=h.reads();
  assert.deepEqual(await h.history(),one);
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts);
});

test('release C holds when completed B READY, D1 source, or workbook exclusion changes',async t=>{
  for(const kind of ['ready','source','epoch','failed']) await t.test(kind,async sub=>{
    const h=await setupCAfterB(sub);
    const original=await h.state(),reads=h.reads(),posts=h.posts();
    if(kind==='ready') h.changeNoticeStamp('2026-12-03 12:00:00');
    if(kind==='source') {
      await h.db.prepare("UPDATE expense_events SET description='C changed after authorization' WHERE expense_id='exp_c'").run();
    }
    if(kind==='epoch'){
      await h.db.prepare(`INSERT INTO stable_recovery_epochs(epoch_id,spreadsheet_id,state,target_type,target_key,target_version,created_at,updated_at)
        VALUES('other-workbook-epoch','book','ARMED','EXPENSE','exp_other',1,'now','now')`).run();
    }
    if(kind==='failed'){
      await h.db.prepare(`INSERT INTO failed_jobs (id,queue_name,job_key,trace_id,payload_json,error,status,created_at,updated_at)
        VALUES('synthetic-c-failure','malipang-jobs','EXPENSE:exp_c:1','trace-c','{}','UNSETTLED','OPEN','now','now')`).run();
    }
    assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
    assert.equal(await h.read('SELECT c_job_id FROM serial_pilot_release_c_after_b_reservations'),null);
    assert.equal(h.posts(),posts);
    if(kind==='ready') assert.ok(h.reads()>reads);
    else assert.equal(h.reads(),reads);
    const after=await h.state();
    assert.deepEqual(after[0],original[0]);
    assert.equal(after[2],null);
    assert.equal(after[3],null);
    assert.equal(after[1],null);
  });
});

test('release C cannot reserve a successor already present in the sealed B report snapshot',async t=>{
  const proof=await setupFinalProof(t);
  proof.addReportedSuccessor();
  assert.equal((await proof.run()).outcome,'FINAL_PROOF_RECORDED');
  const close=await setupFinalClose(t,{provedFinal:proof});
  assert.deepEqual(await close.run('DISPATCH'),{outcome:'RECONCILE'});
  await close.switchReader();
  await assertFinalClosed(close,await close.run('OBSERVE'));
  const h=await setupCAfterB(t,{closedB:close});
  const original=await h.state(),reads=h.reads(),posts=h.posts();
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.ok(h.reads()>reads);
  assert.equal(h.posts(),posts);
  assert.equal(await h.read('SELECT c_job_id FROM serial_pilot_release_c_after_b_reservations'),null);
  assert.deepEqual(await h.state(),original);
});

async function setupCPause(t,{workerd=false,detail,partial=false,writerExpires=false,reservedC,seedGrant=true}={}){
  const h=reservedC??await setupCAfterB(t,{workerd,detail});
  if(!reservedC)assert.equal((await h.run()).outcome,'C_RESERVED');
  const before=await h.state();
  assert.ok(await h.read('SELECT verified FROM serial_pilot_release_c_pause_integrity'));
  const p=await h.read('SELECT * FROM serial_pilot_release_c_after_b_lineage');
  const {transitionReleaseCPause,readReleaseCPause,releaseCPauseReaderDigest}=require('../dist/sheets/release-c-pause.js');
  const {stableNoticeTimestamp}=require('../dist/sheets/stable-edit-notice.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  const writer='74447777-7777-4777-8777-777777777777',observer='75557777-7777-4777-8777-777777777777';
  const writerGrant='e1'.repeat(32),readerGrant='e2'.repeat(32),fence=protectedCAdoptionFixtures.has(t)?h.selection.externalFenceDigest:'e3'.repeat(32);
  let advanceTime;
  if(workerd){
    if(stableNoticeTimestamp()===p.recorded_ready_stamp) await new Promise(resolve=>setTimeout(resolve,1050-Date.now()%1000));
  } else {
    const at=await h.read(`SELECT ${now} AS now`);
    const clock=new DatabaseSync(':memory:');
    let time=new Date(Date.parse(at.now)+1000).toISOString();
    advanceTime=seconds=>{time=new Date(Date.parse(time)+seconds*1000).toISOString();};
    t.after(()=>clock.close());
    h.sql.function('strftime',{varargs:true},(...values)=>clock.prepare(
      `SELECT strftime(${values.map(()=>'?').join(',')}) AS value`).get(...values.map(value=>value==='now'?time:value)).value);
    const notice=await h.read("SELECT strftime('%Y-%m-%d %H:%M:%S','now','+7 hours') AS stamp");
    h.setFinalNoticeClock(notice.stamp);
  }
  const issue=async(mode,grant,version,attempt=null)=>{
    const reader=await releaseCPauseReaderDigest(email,mode);
    return h.db.prepare(`INSERT INTO serial_pilot_release_c_pause_grants
      (grant_digest,round_id,c_job_id,c_claim_token,c_epoch_id,reservation_digest,b_close_digest,c_source_revision,c_source_digest,
       worker_version,reader_digest,external_fence_digest,mode,observer_attempt_token,approved_at,expires_at)
      SELECT ?,p.round_id,p.c_job_id,p.c_claim_token,p.c_epoch_id,p.receipt_digest,p.close_digest,p.c_source_revision,p.c_source_digest,
        ?,?,?,?,?,${now},strftime('%Y-%m-%dT%H:%M:%fZ','now',?)
      FROM serial_pilot_release_c_after_b_lineage p WHERE p.round_id=?`)
      .bind(grant,version,reader,fence,mode,attempt,writerExpires&&mode==='DISPATCH'?'+5 seconds':'+3 minutes',round).run();
  };
  h.env.ISSUE348_ROUND_C_PAUSE_ENABLED='true';
  h.env.CF_VERSION_METADATA={id:writer};
  if(seedGrant)await issue('DISPATCH',writerGrant,writer);
  const revokeWriter=()=>h.db.prepare(`UPDATE serial_pilot_release_c_pause_grants SET revoked_at=${now} WHERE grant_digest=?`).bind(writerGrant).run();
  const switchReader=async()=>{
    const a=await h.read('SELECT attempt_token FROM serial_pilot_release_c_pause_attempts');
    if(writerExpires) advanceTime(6);
    else await revokeWriter();
    h.env.CF_VERSION_METADATA={id:observer};
    await issue('OBSERVE',readerGrant,observer,a.attempt_token);
  };
  const selection={...h.selection,cClaimToken:p.c_claim_token,cEpochId:p.c_epoch_id,reservationDigest:p.receipt_digest,
    externalFenceDigest:fence};
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  h.configureClose({stage:'C',partial});
  const run=(mode,overrides={},env=h.env)=>transitionReleaseCPause(env,cJob,
    {...selection,grantDigest:mode==='DISPATCH'?writerGrant:readerGrant,...overrides},mode);
  const metered=async(mode)=>{
    const budget=new InvocationBindingBudget({d1:50,queue:1});
    const result=await run(mode,{}, {...h.env,DB:budget.wrapD1(h.db)});
    return {result,budget:budget.snapshot()};
  };
  return {...h,before,p,issue,switchReader,revokeWriter,writer,observer,writerGrant,readerGrant,run,metered,advanceTime,
    history:(grantDigest=writerGrant)=>readReleaseCPause(h.env,{...selection,grantDigest},h.env.CF_VERSION_METADATA.id)};
}

async function assertCPauseObserved(h,result){
  assert.equal(result.outcome,'C_PAUSE_OBSERVED');
  const row=await h.read('SELECT c_pause_digest,c_pause_stamp,c_pause_attempt_token,c_pause_dispatch_token FROM serial_pilot_release_c_pause_positive');
  assert.equal(result.receiptDigest,row.c_pause_digest);
  assert.equal(result.noticeStamp,row.c_pause_stamp);
  assert.ok(row.c_pause_attempt_token);
  assert.ok(row.c_pause_dispatch_token);
  assert.equal(await h.read('SELECT operation_token FROM stable_recovery_operations WHERE epoch_id=?',h.p.c_epoch_id),null);
  assert.deepEqual(await h.state(),h.before);
  assert.equal(h.queue.length,0);
}

test('release C PAUSE observes one exact paired send while C remains pending',async t=>{
  const h=await setupCPause(t,{writerExpires:true});
  await assert.rejects(h.issue('DISPATCH','e4'.repeat(32),h.observer),/PAUSE grant unverified/);
  const reads=h.reads(),posts=h.posts();
  assert.deepEqual(await h.run('DISPATCH',{cSourceDigest:'e5'.repeat(32)}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  const results=await Promise.all([h.run('DISPATCH'),h.run('DISPATCH')]);
  assert.deepEqual(results,[{outcome:'RECONCILE'},{outcome:'RECONCILE'}]);
  assert.equal(h.posts(),posts+1);
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  await h.switchReader();
  assert.deepEqual(await h.run('OBSERVE',{}, {...h.env,CF_VERSION_METADATA:{id:h.writer}}),{outcome:'RECONCILE'});

  const prepare=h.db.prepare;
  h.db.prepare=function(sql){
    const statement=prepare.call(this,sql);
    if(sql.startsWith('INSERT INTO serial_pilot_release_c_pause_results')){
      const run=statement.run.bind(statement);
      statement.run=async()=>{await run();throw Error('synthetic committed C PAUSE result ACK lost');};
    }
    return statement;
  };
  const {result,budget}=await h.metered('OBSERVE');
  await assertCPauseObserved(h,result);
  t.diagnostic('C PAUSE OBSERVE D1 calls '+budget.used.d1);
  assert.equal(h.posts(),posts+1);
  h.env.CF_VERSION_METADATA={id:'76667777-7777-4777-8777-777777777777'};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const historyReads=h.reads();
  assert.deepEqual(await h.history(),result);
  assert.deepEqual(await h.history(h.readerGrant),result);
  h.env.DB=await workerdFixture(t,h.sql);
  assert.deepEqual(await h.history(),result);
  assert.equal(h.reads(),historyReads);
});

test('release C PAUSE retains the pending job when the physical notice is partial',async t=>{
  const h=await setupCPause(t,{partial:true});
  const posts=h.posts();
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  await h.switchReader();
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  assert.deepEqual(await h.history(),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  assert.deepEqual(await h.state(),h.before);
});

test('release C PAUSE rejects late predecessor projection drift',async t=>{
  const h=await setupCPause(t);
  const posts=h.posts();
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  await h.switchReader();
  h.driftLate('daily');
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  assert.equal(await h.read('SELECT c_claim_token FROM serial_pilot_release_c_pause_results'),null);
  assert.deepEqual(await h.state(),h.before);
});

test('release C PAUSE keeps the original spend and sends nothing when revocation wins before POST',async t=>{
  const h=await setupCPause(t);
  const posts=h.posts(),prepare=h.db.prepare;
  h.db.prepare=function(sql){
    const statement=prepare.call(this,sql);
    if(sql.startsWith('INSERT INTO serial_pilot_release_c_pause_spends')){
      const first=statement.first.bind(statement);
      statement.first=async()=>{
        const spend=await first();
        assert.ok(spend);
        await h.revokeWriter();
        return spend;
      };
    }
    return statement;
  };
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts);
  assert.ok(await h.read('SELECT dispatch_token FROM serial_pilot_release_c_pause_spends'));
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts);
  assert.deepEqual(await h.state(),h.before);
});

async function setupCCompletedAdoption(t,{workerd=false,detail,seedAdoptionGrant=true}={}){
  const h=await setupCPause(t,{workerd,detail});
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  await h.switchReader();
  await assertCPauseObserved(h,await h.run('OBSERVE'));
  const pause=await h.read('SELECT * FROM serial_pilot_release_c_pause_positive');
  assert.equal((await h.read('SELECT verified FROM serial_pilot_release_c_after_b_adoption_integrity'))?.verified,1);
  const {adoptReleaseCAfterB,readReleaseCAfterBAdoption}=require('../dist/sheets/release-c-after-b-adoption.js');
  const {releaseBWriterDigest}=require('../dist/sheets/release-b-queue.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  const at=workerd?Date.now():Date.parse((await h.read(`SELECT ${now} AS at`)).at);
  const clock=workerd?null:t.mock.method(Date,'now',()=>at);
  const writerDigest=await releaseBWriterDigest(email);
  const version='79994444-4444-4444-8444-444444444444',grant='9c'.repeat(32),fence=protectedCAdoptionFixtures.has(t)?h.selection.externalFenceDigest:'9d'.repeat(32);
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  h.env.CF_VERSION_METADATA={id:version};
  h.env.ISSUE348_ROUND_C_AFTER_B_ADOPTION_ENABLED='true';
  const selection={...h.selection,cClaimToken:pause.c_claim_token,cEpochId:pause.c_epoch_id,reservationDigest:pause.receipt_digest,
    grantDigest:grant,externalFenceDigest:fence,pauseDigest:pause.c_pause_digest};
  const issue=async(grantDigest=grant,worker=version,pauseDigest=pause.c_pause_digest)=>h.db.prepare(`INSERT INTO serial_pilot_release_c_after_b_adoption_grants
    (grant_digest,round_id,c_job_id,c_claim_token,c_epoch_id,reservation_digest,pause_digest,c_source_revision,
     c_source_digest,worker_version,writer_digest,external_fence_digest,approved_at,expires_at)
    SELECT ?,p.round_id,p.c_job_id,p.c_claim_token,p.c_epoch_id,p.receipt_digest,?,p.c_source_revision,p.c_source_digest,?,?,?,
      ${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes')
    FROM serial_pilot_release_c_pause_positive p WHERE p.round_id=?`)
    .bind(grantDigest,pauseDigest,worker,writerDigest,fence,round).run();
  const revoke=()=>h.db.prepare(`UPDATE serial_pilot_release_c_after_b_adoption_grants SET revoked_at=${now} WHERE grant_digest=?`).bind(grant).run();
  const pace=seconds=>h.db.prepare("UPDATE stable_sheet_pacing SET last_admission_ms=?,window_minute=? WHERE spreadsheet_id='book'")
    .bind(at-seconds*1000,Math.floor((at-seconds*1000)/60000)).run();
  await pace(150);
  if(seedAdoptionGrant)await issue();
  const pacing=()=>h.read("SELECT * FROM stable_sheet_pacing WHERE spreadsheet_id='book'");
  const run=(overrides={},env=h.env)=>adoptReleaseCAfterB(env,cJob,{...selection,...overrides});
  const metered=async()=>{
    const budget=new InvocationBindingBudget({d1:50,queue:1});
    const result=await run({}, {...h.env,DB:budget.wrapD1(h.env.DB)});
    return {result,budget:budget.snapshot()};
  };
  return {...h,pause,pacing,pace,issue,revoke,run,metered,adoptionVersion:version,cJob,adoptionWriter:writerDigest,adoptionClock:clock,
    readPause:h.history,history:()=>readReleaseCAfterBAdoption(h.env,selection,h.env.CF_VERSION_METADATA.id)};
}

function interceptCAdoptionBatch(db,hook){
  const commits=new WeakSet();
  return {
    prepare(sql){
      const statement=db.prepare(sql);
      if(!sql.startsWith('INSERT INTO serial_pilot_release_c_after_b_adoptions'))return statement;
      return {bind(...args){
        const selected=statement.bind(...args);
        commits.add(selected);
        return selected;
      }};
    },
    batch(statements){
      const apply=()=>db.batch(statements);
      return statements.some(statement=>commits.has(statement))?hook(apply):apply();
    },
  };
}

async function assertCompletedCAdopted(h,result,pacing){
  assert.equal(result.outcome,'C_ADOPTED');
  const receipt=await h.read('SELECT * FROM serial_pilot_release_c_after_b_adoptions');
  const [current,claim,epoch,admission]=await h.state();
  assert.equal(current.status,'PROCESSING');
  assert.equal(current.attempt_count,1);
  assert.equal(current.lease_token,receipt.lease_token);
  assert.equal(current.lease_token,result.leaseToken);
  assert.equal(current.lease_until,result.leaseUntil);
  assert.equal(result.receiptDigest,receipt.adoption_digest);
  assert.equal(result.operationToken,claim.operation_token);
  assert.equal(claim.operation_token,h.pause.c_claim_token);
  assert.equal(claim.state,'HELD');
  assert.equal(claim.notice_stamp,h.pause.c_pause_stamp);
  assert.equal(claim.notice_identity,h.pause.origin_notice_identity);
  assert.deepEqual(epoch,h.before[2]);
  assert.deepEqual(admission,h.before[3]);
  assert.equal(epoch.state,'ARMED');
  const operation=await h.read('SELECT * FROM stable_recovery_operations WHERE operation_token=?',claim.operation_token);
  assert.equal(operation.epoch_id,epoch.epoch_id);
  assert.equal(operation.state,'ADMITTED');
  assert.equal(operation.admitted_at,receipt.adopted_at);
  assert.equal((await h.pacing()).total_admissions,pacing.total_admissions+1);
  assert.equal((await h.read('SELECT status FROM sync_jobs WHERE job_id=?',jobId)).status,'COMPLETED');
  assert.equal(await h.read('SELECT lease_token FROM serial_pilot_release_c_adoptions'),null);
  assert.equal(h.queue.length,0);
}

test('release C completed-B adoption requires the sealed PAUSE and grants the first lease once',async t=>{
  const h=await setupCCompletedAdoption(t);
  const pace=await h.pacing(),posts=h.posts();
  await assert.rejects(h.issue('9e'.repeat(32),h.writer),/adoption grant unverified/);
  const reads=h.reads();
  assert.deepEqual(await h.run({pauseDigest:'9e'.repeat(32)}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  let ackLost=false;
  h.env.DB=interceptCAdoptionBatch(h.db,async apply=>{await apply();ackLost=true;throw Error('synthetic committed adoption ACK lost');});
  const results=await Promise.all([h.metered(),h.metered()]);
  const winner=results.find(entry=>entry.result.outcome==='C_ADOPTED');
  assert.ok(winner);
  assert.equal(ackLost,true);
  assert.equal(results.filter(entry=>entry.result.outcome==='C_ADOPTED').length,1);
  t.diagnostic('C adoption D1 calls '+winner.budget.used.d1);
  await assertCompletedCAdopted(h,winner.result,pace);
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts);

  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  h.env.CF_VERSION_METADATA={id:h.observer};
  await h.revoke();
  const historyReads=h.reads(),known=await h.history();
  assert.equal(known.outcome,'C_ADOPTION_RECORDED');
  assert.equal(known.receiptDigest,winner.result.receiptDigest);
  assert.equal(Object.hasOwn(known,'leaseToken'),false);
  assert.equal((await h.readPause()).outcome,'C_PAUSE_OBSERVED');
  assert.equal(h.reads(),historyReads);
  await assert.rejects(h.db.prepare("UPDATE stable_recovery_operations SET state='VERIFIED',verified_at='now' WHERE operation_token=?")
    .bind(h.pause.c_claim_token).run(),/release C provider operation fenced/);
  await assert.rejects(h.db.prepare("UPDATE sync_jobs SET lease_token='old' WHERE job_id=?").bind(successorJobId).run(),/RELEASE_B_QUEUE_FENCED/);
});

test('release C completed-B adoption holds on changed PAUSE, pacing denial and revocation during commit',async t=>{
  const h=await setupCCompletedAdoption(t);
  const posts=h.posts();
  assert.deepEqual(await h.run({}, {...h.env,CF_VERSION_METADATA:{id:h.observer}}),{outcome:'RECONCILE'});
  h.changeNoticeStamp(h.pause.recorded_ready_stamp);
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  h.changeNoticeStamp(h.pause.c_pause_stamp);
  await h.pace(0);
  const currentPacing=await h.pacing();
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.deepEqual(await h.pacing(),currentPacing);
  await h.pace(150);
  const agedPacing=await h.pacing();
  let reachedCommit=false;
  h.env.DB=interceptCAdoptionBatch(h.db,async apply=>{reachedCommit=true;await h.revoke();return apply();});
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(reachedCommit,true);
  assert.deepEqual(await h.pacing(),agedPacing);
  assert.deepEqual(await h.state(),h.before);
  assert.equal(await h.read('SELECT lease_token FROM serial_pilot_release_c_after_b_adoptions'),null);
  assert.equal(h.posts(),posts);
});

test('release C completed-B adoption retains a revoked committed lease for history only',async t=>{
  const h=await setupCCompletedAdoption(t);
  h.env.DB=interceptCAdoptionBatch(h.db,async apply=>{await apply();await h.revoke();throw Error('synthetic applied then revoked ACK lost');});
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.ok(await h.read('SELECT lease_token FROM serial_pilot_release_c_after_b_adoptions'));
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  h.env.CF_VERSION_METADATA={id:h.observer};
  assert.equal((await h.history()).outcome,'C_ADOPTION_RECORDED');
  assert.equal((await h.state())[0].status,'PROCESSING');
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
});

test('Production C completed-B adoption rejects legacy B DAILY history before a provider read',async t=>{
  const h=await setupCCompletedAdoption(t);
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',STABLE_RECOVERY_GATE_ENABLED:'false',
    MONTHLY_REPORT_OPERATOR_ENABLED:'true'});
  const reads=h.reads(),posts=h.posts();
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts);
  assert.deepEqual(await h.state(),h.before);
});

test('protected completed-B C adoption returns one Workerd lease receipt through lost ACK and replacement reads',async t=>{
  const {runCAfterBAdoption}=await import('../scripts/prod-issue348-c-after-b-adoption.mjs');
  const {handleAdmin}=require('../dist/admin/handler.js');
  const auth='synthetic-private-token-'.repeat(3);
  protectedCAdoptionFixtures.add(t);
  const h=await setupCCompletedAdoption(t,{seedAdoptionGrant:false});
  const pause=h.pause,version=h.adoptionVersion;
  Object.assign(h.env,{ADMIN_TOKEN:auth,ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true'});
  assert.equal((await h.read('SELECT count(*) AS n FROM issue348_b_daily_dispatch_approval_uses')).n,1);
  const db=await workerdFixture(t,h.sql);
  h.adoptionClock.mock.restore();
  // SQLite rehearses the earlier B pacing gap with an advanced clock. Align
  // its immutable PAUSE receipt with Workerd's clock before issuing a grant.
  const resumeIn=Date.parse(pause.c_pause_verified_at)-Date.now()+50;
  assert.ok(resumeIn<95_000);
  if(resumeIn>0)await new Promise(resolve=>setTimeout(resolve,resumeIn));
  assert.equal((await db.prepare(`SELECT ?<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AS ready`)
    .bind(pause.c_pause_verified_at).first()).ready,1);
  h.env.DB={
    prepare(sql){
      const instrument=stmt=>({
        bind(...args){return instrument(stmt.bind(...args));},
        async first(...args){try{return await stmt.first(...args);}catch(error){t.diagnostic('Worker D1: '+error.message);throw error;}},
        async all(){try{return await stmt.all();}catch(error){t.diagnostic('Worker D1: '+error.message);throw error;}},
        run:()=>stmt.run(),
        statement:stmt,
      });
      return instrument(db.prepare(sql));
    },
    async batch(statements){
      try{return await db.batch(statements.map(statement=>statement.statement));}
      catch(error){t.diagnostic('Worker batch: '+error.message);throw error;}
    },
  };
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const scope={round_id:round,spreadsheet_id:'book'};
  const actions=[],writes=[];
  let approved,loseAck=true,queryDb=db;
  const ctx={
    sha:'a'.repeat(40),version,databaseId:'synthetic-d1',backupCreatedAt:Date.now(),DB:db,
    env:{ORIGIN_FINGERPRINT:pause.incident_fingerprint,ROUND_ID_SHA256:hash(round),
      ROUND_C_INITIAL_PAUSE_SHA256:pause.c_pause_digest,ORIGIN_WRITER_SHA256:hash(email),
      ORIGIN_FENCE_SHA256:pause.c_pause_observer_fence,EXPECTED_WORKER_VERSION_SHA256:hash(version),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,params=[])=>{
      if(sql.includes('INSERT INTO'))writes.push('GRANT');
      try{
        const result=await queryDb.prepare(sql).bind(...params.map(String)).all();
        assert.equal(result.success,true);
        return result.results;
      }catch(error){t.diagnostic('Operator D1: '+error.message);throw error;}
    },
    verifyProfile:async(id,flags)=>{
      assert.equal(id,version);
      assert.equal(flags.ISSUE348_ROUND_C_AFTER_B_ADOPTION_ENABLED,'true');
    },
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),cAfterBAdoptionWriterSha256:h.adoptionWriter}),
    requireOwnerApproval:async value=>assert.equal(value,'Approved #348 C adoption SHA-256: '+approved),
    preflightWrite:async()=>{},
    admin:async body=>{
      actions.push(body.stage);
      assert.equal(body.mode,'RUN');
      assert.equal(body.jobId,successorJobId);
      assert.equal(body.selection.pauseDigest,pause.c_pause_digest);
      const reply=await handleAdmin(new Request('https://example.invalid/admin/stable-sync/serial-round-recovery',{
        method:'POST',headers:{authorization:'Bearer '+auth,'x-malipang-expected-worker-version':version},
        body:JSON.stringify(body),
      }),h.env,{});
      const result=await reply.json();
      assert.equal(reply.status,200,JSON.stringify(result));
      assert.equal(result.outcome,'C_ADOPTED');
      if(loseAck){loseAck=false;throw Error('synthetic Worker ACK lost');}
      return {ok:true,body:result};
    },
  };
  const posts=h.posts();
  await assert.rejects(runCAfterBAdoption({...ctx,phase:'C_PREPARE_ADOPTION',
    env:{...ctx.env,ROUND_C_INITIAL_PAUSE_SHA256:'9'.repeat(64)}},scope),/PAUSE|NOT_READY/);
  await assert.rejects(runCAfterBAdoption({...ctx,phase:'C_PREPARE_ADOPTION',
    env:{...ctx.env,ORIGIN_FENCE_SHA256:'8'.repeat(64)}},scope),/NOT_READY/);
  const rollover=32*24*60*60;
  queryDb=h.db;
  h.advanceTime(rollover);
  await assert.rejects(runCAfterBAdoption({...ctx,phase:'C_PREPARE_ADOPTION'},scope),/NOT_READY/);
  h.advanceTime(-rollover);
  queryDb=db;
  assert.deepEqual(writes,[]);
  const prepared=await runCAfterBAdoption({...ctx,phase:'C_PREPARE_ADOPTION'},scope);
  assert.equal(prepared.status,'C_ADOPTION_PREPARED');
  approved=prepared.approvalSha256;
  assert.deepEqual(writes,[]);
  const result=await runCAfterBAdoption({...ctx,phase:'C_ADOPT'},scope).catch(async error=>{
    const [grant,adopted]=await Promise.all(['grants','adoptions'].map(table=>
      db.prepare('SELECT count(*) AS n FROM serial_pilot_release_c_after_b_adoption'+(table==='grants'?'_grants':'s')).first()));
    t.diagnostic(`Grant rows ${grant.n}, adoption rows ${adopted.n}, Worker calls ${actions.length}`);
    throw error;
  });
  assert.equal(result.status,'C_ADOPTION_RECORDED');
  assert.match(result.cAdoptionSha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(actions,['C_COMPLETED_B_ADOPT']);
  assert.deepEqual(writes,['GRANT']);
  const historical=await runCAfterBAdoption({...ctx,version:h.observer,phase:'C_ADOPTION_READ'},scope);
  assert.deepEqual(historical,result);
  assert.deepEqual(await runCAfterBAdoption({...ctx,phase:'C_ADOPT'},scope),result);
  assert.equal(h.posts(),posts);
  const row=await db.prepare('SELECT * FROM serial_pilot_release_c_after_b_adoptions').first();
  assert.equal(row.adoption_digest,result.cAdoptionSha256);
  assert.equal(row.pause_digest,pause.c_pause_digest);
  assert.ok(row.lease_token);
  assert.ok(!JSON.stringify(result).includes(row.lease_token));
  assert.equal((await db.prepare('SELECT count(*) AS n FROM serial_pilot_release_c_after_b_adoptions').first()).n,1);
  assert.equal((await db.prepare('SELECT attempt_count FROM sync_jobs WHERE job_id=?').bind(successorJobId).first()).attempt_count,1);
  assert.equal(h.queue.length,0);
});

async function setupCParkedExecution(t,{workerd=false}={}){
  const {recordReleaseCPark}=require('../dist/admin/serial-round-c-reservation.js');
  const {adoptReleaseC}=require('../dist/sheets/release-c-adoption.js');
  const {bridgeReleaseCParkedAdoption,releaseCParkBridgeReaderDigest}=require('../dist/sheets/release-c-park-bridge.js');
  const {readStableExpenseSource}=require('../dist/sheets/stable-expense-source.js');
  const {rawCarrierHeaders,ledgerCarrierFormulas}=require('../dist/sheets/atomic-expense-ledger-template.js');
  const oauth=require('../dist/sheets/google-auth.js');
  const noticeModule=require('../dist/sheets/stable-edit-notice.js');
  const before=[[],[],Array(7).fill(null).concat('เงินโอน')];
  const report={sheetId:5,sheetName:'report',row:1,column:1,after:createHash('sha256').update('=SUM(1,2)').digest('hex')};
  const h=releaseBFixture(t,{canonicalLegacy:true,views:reportViews,reports:[report],successor:true,originDailyBefore:before,
    successorDetailItems:successorDetailFixtures.get(t),extraRoundMembers:true});
  const {sqlite:sql,env}=h;
  env.SHEET_EXPENSE_RAW='V52_EXPENSE_RAW';
  env.SHEET_PURCHASE_DETAILS='รายละเอียดการซื้อ';
  env.STABLE_RECOVERY_GATE_ENABLED='false';
  env.MONTHLY_REPORT_OPERATOR_ENABLED='true';
  const db=workerd?await workerdFixture(t,sql):h.DB;
  env.DB=db;
  const read=(query,...args)=>db.prepare(query).bind(...args).first();
  const base=await read('SELECT * FROM serial_pilot_release_b_reservations WHERE round_id=?',round);
  const sourceDate=(await read("SELECT transaction_date FROM expense_events WHERE expense_id='exp_a'")).transaction_date;
  const [year,month]=sourceDate.split('-').map(Number);
  const choices={
    roundId:round,fingerprint:base.incident_fingerprint,bJobId:jobId,cJobId:successorJobId,
    grantDigest:'af'.repeat(32),proofDigest:'ad'.repeat(32),externalFenceDigest:'ab'.repeat(32),pauseStyleDigest:base.notice_style_digest,
  };
  const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  await db.prepare(`INSERT INTO serial_pilot_release_c_park_grants
    (grant_digest,round_id,c_job_id,c_expense_id,c_trace_id,worker_version,writer_digest,external_fence_digest,proof_digest,approved_at,expires_at)
    VALUES(?,?,?,'exp_c','trace-c',?,?,?,?,${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+5 minutes'))`)
    .bind(choices.grantDigest,round,successorJobId,worker,base.writer_digest,choices.externalFenceDigest,choices.proofDigest).run();
  const parked=await recordReleaseCPark(env,choices);
  assert.equal(parked.outcome,'PARKED_UNADOPTED');
  const native=await read('SELECT * FROM serial_pilot_release_c_park_reservations WHERE round_id=?',round);
  const actor='77773333-2222-4222-8222-222222222222',bridgeActor='77773333-3333-4333-8333-333333333333';
  const nativeGrant='8c'.repeat(32),bridgeGrant='8d'.repeat(32),fence='af'.repeat(32);
  await db.prepare(`INSERT INTO serial_pilot_release_c_adoption_grants
    (grant_digest,round_id,c_job_id,worker_version,writer_digest,external_fence_digest,approved_at,expires_at)
    VALUES(?,?,?,?,?,?,${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+5 minutes'))`)
    .bind(nativeGrant,round,successorJobId,actor,base.writer_digest,fence).run();
  env.CF_VERSION_METADATA={id:actor};
  t.mock.method(oauth,'createGoogleOAuthLease',async env=>new oauth.GoogleOAuthLease('synthetic-token',
    env.GOOGLE_SERVICE_ACCOUNT_EMAIL,env.GOOGLE_PRIVATE_KEY_BASE64,env.GOOGLE_SPREADSHEET_ID,Date.now()+300000,Date.now()+60000));
  t.mock.method(globalThis,'fetch',()=>{throw Error('provider fixture not initialized');});
  let fakeStamp=base.origin_notice_stamp;
  if(!workerd)t.mock.method(noticeModule,'stableNoticeTimestamp',()=>fakeStamp);
  const daily={formula:[...before,[],h.originDaily.formula],effective:[...before,[],h.originDaily.effective]};
  const rawHeaders=[...rawCarrierHeaders,'Sales_Addback_Basis'];
  const rawGrid={formula:[rawHeaders.slice()],effective:[rawHeaders.slice()]};
  for(let row=2;row<=20;row++){
    const marker='MPL1_EMPTY_'+row+'_'+String(row).padStart(32,'0');
    rawGrid.formula.push(Object.assign(Array(26).fill(''),ledgerCarrierFormulas('EXPENSE_RAW',row),{25:marker}));
    rawGrid.effective.push(Object.assign(Array(26).fill(''),{25:marker}));
  }
  const legacy=formula=>[[],[],[],[],[year,month,null,'รายรับทั้งหมดในบัญชี',100],[],
    ['รวม',month,null,null,null,null,null,null,formula?'=SUM(I6:I6)':0]];
  const reports={...h,sql,db,read,daily,rawGrid,legacy,setFinalNoticeClock:stamp=>{fakeStamp=stamp;},
    state:()=>Promise.all([read('SELECT * FROM sync_jobs WHERE job_id=?',successorJobId),
      read("SELECT * FROM stable_workbook_claims WHERE spreadsheet_id='book'"),
      read('SELECT * FROM stable_recovery_epochs WHERE epoch_id=?',native.c_epoch_id),
      read('SELECT * FROM serial_pilot_release_c_park_reservations WHERE round_id=?',round)]),
    pacing:()=>read("SELECT * FROM stable_sheet_pacing WHERE spreadsheet_id='book'"),
    replacement:'77773333-4444-4444-8444-444444444444'};
  const provider=await installReleaseProviderFixture(reports,{
    item_count:0,plan_json:'[]',pause_stamp:base.origin_notice_stamp,notice_sheet_name:env.SHEET_EXPENSE_DAILY,
    daily_sheet_name:env.CONTINUOUS_DAILY_SHEET,raw_sheet_name:env.CONTINUOUS_RAW_SHEET,detail_sheet_name:env.CONTINUOUS_DETAIL_SHEET,
  },{projection_manifest:'[]'},{parked:true});
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const adopted=await adoptReleaseC(env,cJob,{roundId:round,fingerprint:base.incident_fingerprint,jobId:successorJobId,
    grantDigest:nativeGrant,externalFenceDigest:fence});
  assert.equal(adopted.outcome,'ADOPTED');
  const source=await readStableExpenseSource(env,cJob,adopted.leaseToken,native.c_claim_token);
  assert.ok(source);
  env.CF_VERSION_METADATA={id:bridgeActor};
  env.ISSUE348_ROUND_C_PARK_BRIDGE_ENABLED='true';
  await db.prepare(`INSERT INTO serial_pilot_release_c_park_bridge_grants
    (grant_digest,round_id,c_job_id,c_claim_token,c_epoch_id,lease_token,c_source_revision,c_source_digest,
      worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+5 minutes'))`)
    .bind(bridgeGrant,round,successorJobId,native.c_claim_token,native.c_epoch_id,adopted.leaseToken,
      source.revision,source.digest,bridgeActor,await releaseCParkBridgeReaderDigest(email),fence).run();
  const bridge=await bridgeReleaseCParkedAdoption(env,cJob,{roundId:round,cJobId:successorJobId,claimToken:native.c_claim_token,
    leaseToken:adopted.leaseToken,grantDigest:bridgeGrant,externalFenceDigest:fence});
  assert.equal(bridge.outcome,'C_PARK_BRIDGE_RECORDED');
  await db.prepare(`UPDATE serial_pilot_release_c_park_bridge_grants SET revoked_at=${now} WHERE grant_digest=?`)
    .bind(bridgeGrant).run();
  return {...provider,run:async()=>({outcome:'C_ADOPTED',leaseToken:adopted.leaseToken,
    operationToken:native.c_claim_token,receiptDigest:bridge.receiptDigest})};
}

async function setupCDaily(t,{detail,workerd=false,parked=false,seedGrant=true}={}){
  const h=parked?await setupCParkedExecution(t,{workerd}):await setupCCompletedAdoption(t,{detail,workerd});
  const adopted=await h.run();
  assert.equal(adopted.outcome,'C_ADOPTED');
  assert.ok(await h.read('SELECT verified FROM serial_pilot_release_c_daily_integrity'));
  const {dispatchReleaseCDaily}=require('../dist/sheets/release-c-daily-provider.js');
  const {releaseBWriterDigest}=require('../dist/sheets/release-b-queue.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const worker='74441111-1111-4111-8111-111111111111',grant='fd'.repeat(32),fence=protectedCDailyFences.get(t)??'fe'.repeat(32);
  const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  h.env.CF_VERSION_METADATA={id:worker};
  h.env.ISSUE348_ROUND_C_DAILY_ENABLED='true';
  const issue=async(grantDigest=grant,version=worker)=>{
    return h.db.prepare(`INSERT INTO serial_pilot_release_c_daily_grants
      (grant_digest,round_id,adoption_digest,lease_token,c_claim_token,c_source_revision,c_source_digest,
       worker_version,writer_digest,external_fence_digest,approved_at,expires_at)
      SELECT ?,p.round_id,p.adoption_digest,p.lease_token,p.c_claim_token,p.c_source_revision,p.c_source_digest,
        ?,?,?,${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes')
      FROM serial_pilot_release_c_after_b_adoption_lineage p WHERE p.round_id=?`)
      .bind(grantDigest,version,await releaseBWriterDigest(email),fence,round).run();
  };
  if(seedGrant)await issue();
  const before=await h.state();
  const pacing=await h.pacing();
  const revoke=()=>h.db.prepare(`UPDATE serial_pilot_release_c_daily_grants SET revoked_at=${now} WHERE grant_digest=?`).bind(grant).run();
  const selection={roundId:round,cJobId:successorJobId,adoptionDigest:adopted.receiptDigest,leaseToken:adopted.leaseToken,
    grantDigest:grant,externalFenceDigest:fence};
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  h.configureClose({stage:'C_DAILY'});
  const run=(overrides={},env=h.env)=>dispatchReleaseCDaily(env,cJob,{...selection,...overrides});
  const metered=async()=>{
    const budget=new InvocationBindingBudget({d1:50,queue:1});
    const result=await run({}, {...h.env,DB:budget.wrapD1(h.env.DB)});
    return {result,budget:budget.snapshot()};
  };
  return {...h,adopted,before,pacingBefore:pacing,issue,revoke,selection,run,metered};
}

function interceptCDailyAcknowledgement(db,kind,hook){
  return {
    prepare(sql){
      const statement=db.prepare(sql);
      if(!sql.startsWith(`INSERT INTO serial_pilot_release_c_daily_${kind}`))return statement;
      return {bind(...args){
        const target=statement.bind(...args);
        return {first:(...fields)=>hook(()=>target.first(...fields))};
      }};
    },
    batch:statements=>db.batch(statements),
  };
}

async function assertCDailyRetained(h,spent){
  const d=await h.read('SELECT * FROM serial_pilot_release_c_daily_retained');
  assert.ok(d);
  assert.equal(d.journal_state,'IN_FLIGHT');
  assert.equal(d.c_job_id,successorJobId);
  assert.equal(d.lease_token,h.adopted.leaseToken);
  assert.equal(d.c_claim_token,h.adopted.operationToken);
  assert.ok(d.marker_rowid&&d.journal_rowid&&d.evidence_rowid);
  assert.equal(!!await h.read('SELECT dispatch_token FROM serial_pilot_release_c_daily_spent'),spent);
  assert.deepEqual(await h.state(),h.before);
  assert.deepEqual(await h.pacing(),h.pacingBefore);
  assert.equal(await h.read("SELECT entity_id FROM stable_projection_writes WHERE entity_id='exp_c' AND projection<>'DAILY'"),null);
  assert.equal(h.queue.length,0);
  return d;
}

test('release C DAILY requires one immutable scoped preparation and spend',async t=>{
  const h=await setupCDaily(t),posts=h.posts();
  await assert.rejects(h.issue('ff'.repeat(32),h.observer),/DAILY grant unverified/);
  const reads=h.reads();
  assert.deepEqual(await h.run({leaseToken:h.observer}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  const both=await Promise.all([h.metered(),h.metered()]);
  assert.deepEqual(both.map(entry=>entry.result),[{outcome:'RECONCILE'},{outcome:'RECONCILE'}]);
  t.diagnostic('C DAILY race D1 calls '+both.map(entry=>entry.budget.used.d1).join('/'));
  assert.equal(h.posts(),posts+1);
  const d=await assertCDailyRetained(h,true);
  const {decodeAtomicDailyPayload}=require('../dist/sheets/atomic-daily-template.js');
  assert.equal(h.daily.formula.filter(row=>decodeAtomicDailyPayload(row[24])?.expenseId==='exp_b').length,1);
  assert.equal(h.daily.formula.filter(row=>decodeAtomicDailyPayload(row[24])?.operationMarker===d.marker).length,1);
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  await h.revoke();
  await assertCDailyRetained(h,true);
  await assert.rejects(h.db.prepare("UPDATE stable_projection_writes SET state='VERIFIED' WHERE rowid=?").bind(d.journal_rowid).run(),/release C projection journal fenced/);
});

test('release C DAILY never sends after its exact prepare or spend acknowledgement is lost',async t=>{
  for(const kind of ['preparations','dispatches']) await t.test(kind,async sub=>{
    const h=await setupCDaily(sub),posts=h.posts();
    let ackLost=false;
    h.env.DB=interceptCDailyAcknowledgement(h.db,kind,async applied=>{
      assert.ok(await applied());
      ackLost=true;
      throw Error('synthetic D1 acknowledgement lost');
    });
    assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
    assert.equal(ackLost,true);
    await assertCDailyRetained(h,kind==='dispatches');
    assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
    assert.equal(h.posts(),posts);
  });
});

test('release C DAILY rechecks the current grant after a spend and retains the original hold',async t=>{
  const h=await setupCDaily(t),posts=h.posts();
  h.changeNoticeStamp(h.pause.recorded_ready_stamp);
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(await h.read('SELECT prepare_token FROM serial_pilot_release_c_daily_preparations'),null);
  h.changeNoticeStamp(h.pause.c_pause_stamp);
  let won=false;
  h.env.DB=interceptCDailyAcknowledgement(h.db,'dispatches',async apply=>{
    const row=await apply();
    await h.revoke();
    won=!!row;
    return row;
  });
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(won,true);
  await assertCDailyRetained(h,true);
  assert.equal(h.posts(),posts);
});

async function setupCDailyProof(t,{detail,workerd=false,age=false,parked=false,dispatched}={}){
  fullDailyCarrierFixtures.add(t);
  const h=dispatched??await setupCDaily(t,{detail,workerd,parked});
  if(!dispatched)assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  await assertCDailyRetained(h,true);
  const spent=await h.read('SELECT * FROM serial_pilot_release_c_daily_spent');
  assert.equal((await h.read('SELECT verified FROM serial_pilot_release_c_daily_proof_integrity'))?.verified,1);
  if(!dispatched)await h.revoke();
  h.mockCarrier?.mock.restore();
  h.mockFormats?.mock.restore();
  const {observeReleaseCDailyProof,readReleaseCDailyProof,releaseCDailyProofReaderDigest}=require('../dist/sheets/release-c-daily-proof.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const worker='78881111-1111-4111-8111-111111111111',replacement='79991111-1111-4111-8111-111111111111';
  const grant='de'.repeat(32),fence=protectedCDailyFences.get(t)??'df'.repeat(32),now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  if(age){
    const clock=new DatabaseSync(':memory:');
    t.after(()=>clock.close());
    const expired=new Date(Date.parse(spent.lease_until)+1000).toISOString();
    assert.equal((await h.read("SELECT strftime('%Y-%m','now','+7 hours') AS month")).month,spent.posting_month);
    h.sql.function('strftime',{varargs:true},(...args)=>clock.prepare(
      `SELECT strftime(${args.map(()=>'?').join(',')}) AS value`).get(...args.map(value=>value==='now'?expired:value)).value);
  }
  h.env.CF_VERSION_METADATA={id:worker};
  h.env.ISSUE348_ROUND_C_DAILY_PROOF_ENABLED='true';
  const reader=await releaseCDailyProofReaderDigest(email);
  const issue=async(grantDigest=grant,version=worker,requestDigest=spent.request_digest)=>h.db.prepare(`INSERT INTO serial_pilot_release_c_daily_proof_grants
    (grant_digest,round_id,adoption_digest,lease_token,c_claim_token,c_source_revision,c_source_digest,dispatch_token,
     request_digest,worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
    SELECT ?,p.round_id,p.adoption_digest,p.lease_token,p.c_claim_token,p.c_source_revision,p.c_source_digest,p.dispatch_token,
      ?,?,?,?,${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes')
    FROM serial_pilot_release_c_daily_spent p WHERE p.round_id=?`)
    .bind(grantDigest,requestDigest,version,reader,fence,round).run();
  const revokeProof=()=>h.db.prepare(`UPDATE serial_pilot_release_c_daily_proof_grants SET revoked_at=${now} WHERE grant_digest=?`).bind(grant).run();
  if(!dispatched)await issue();
  const selection={roundId:round,cJobId:successorJobId,adoptionDigest:spent.adoption_digest,leaseToken:spent.lease_token,
    dispatchToken:spent.dispatch_token,requestDigest:spent.request_digest,grantDigest:grant,externalFenceDigest:fence};
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const run=(overrides={},env=h.env)=>observeReleaseCDailyProof(env,cJob,{...selection,...overrides});
  const metered=async()=>{
    const budget=new InvocationBindingBudget({d1:50,queue:1});
    const result=await run({}, {...h.env,DB:budget.wrapD1(h.env.DB)});
    return {result,budget:budget.snapshot()};
  };
  return {...h,issue,revokeProof,worker,replacement,spent,run,metered,
    history:()=>readReleaseCDailyProof(h.env,selection,h.env.CF_VERSION_METADATA.id)};
}

async function assertCDailyVerified(h,result){
  assert.equal(result.outcome,'C_DAILY_VERIFIED');
  const row=await h.read('SELECT * FROM serial_pilot_release_c_daily_proof_positive');
  const {stableExpensePreimageDigest}=require('../dist/sheets/stable-expense-preimage.js');
  assert.equal(result.proofDigest,row.proof_digest);
  assert.equal(row.preimage_digest,await stableExpensePreimageDigest(h.daily.formula[h.spent.target_row-1],h.spent.before_columns));
  assert.equal(row.dispatch_token,h.spent.dispatch_token);
  assert.equal(row.journal_state,'VERIFIED');
  assert.deepEqual(await h.state(),h.before);
  assert.deepEqual(await h.pacing(),h.pacingBefore);
  assert.equal(await h.read("SELECT entity_id FROM stable_projection_writes WHERE entity_id='exp_c' AND projection<>'DAILY'"),null);
  assert.equal(h.queue.length,0);
}

test('protected parked C DAILY recovers the exact spend and verifies once through the authenticated Worker after ACK loss',async t=>{
  fullDailyCarrierFixtures.add(t);
  const h=await setupCDaily(t,{workerd:true,parked:true,seedGrant:false});
  const {runCDailySend}=await import('../scripts/prod-issue348-c-daily-send.mjs');
  const {runCDailyProof}=await import('../scripts/prod-issue348-c-daily-proof.mjs');
  const {handleAdmin}=require('../dist/admin/handler.js');
  const auth='synthetic-private-token-'.repeat(3),hash=value=>createHash('sha256').update(value).digest('hex');
  const d1=async(sql,parameters=[])=>{
    const r=await h.db.prepare(sql).bind(...parameters.map(String)).all();
    assert.equal(r.success,true);
    return r.results;
  };
  const origin=await h.read('SELECT * FROM serial_pilot_release_c_after_b_adoption_lineage');
  const roundScope={round_id:round,spreadsheet_id:'book'};
  const environment={ORIGIN_FINGERPRINT:origin.incident_fingerprint,ORIGIN_FENCE_SHA256:origin.external_fence_digest,
    ORIGIN_WRITER_SHA256:hash(email),ROUND_C_ADOPTION_SHA256:origin.adoption_digest,ROUND_ID_SHA256:hash(round),
    PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'};
  Object.assign(h.env,{ADMIN_TOKEN:auth,APP_ENV:'production',RUNTIME_MODE:'production',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true',ISSUE348_ROUND_ORIGIN_ENABLED:'true',
    STABLE_PHASE1_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',STABLE_SHEETS_PACING_ENABLED:'true',
    CONTINUOUS_DAILY_ENABLED:'true',STABLE_RECOVERY_GATE_ENABLED:'false',MONTHLY_REPORT_OPERATOR_ENABLED:'true'});
  let approval;
  const stages=[];
  const run=async(fn,phase)=>{
    const version=h.env.CF_VERSION_METADATA.id;
    const send=async body=>{
      const response=await handleAdmin(new Request('https://test.invalid/admin/stable-sync/serial-round-recovery',{
        method:'POST',headers:{authorization:'Bearer '+auth,'x-malipang-expected-worker-version':version},
        body:JSON.stringify(body),
      }),h.env,{});
      return {ok:response.ok,body:await response.json()};
    };
    return fn({phase,sha:'a'.repeat(40),version,databaseId:'synthetic-db',backupCreatedAt:Date.now(),
      env:{...environment,EXPECTED_WORKER_VERSION_SHA256:hash(version)},d1,
      getScope:async()=>{
        const answer=await send({action:'READ_SCOPED_ORIGIN_SCOPE'});
        assert.equal(answer.body.outcome,'SCOPE_VERIFIED');
        return answer.body;
      },
      verifyProfile:async()=>{},requireOwnerApproval:async value=>assert.equal(value,approval),preflightWrite:async()=>{},
      admin:async body=>{
        stages.push(body.stage);
        const response=await send(body);
        assert.equal(response.ok,true,JSON.stringify(response.body));
        if(body.stage==='C_DAILY_PROOF')throw Error('synthetic Worker reply lost');
        return response;
      },
    },roundScope);
  };
  const posts=h.posts();
  const prepared=await run(runCDailySend,'C_PREPARE_DAILY_SEND');
  assert.equal(prepared.status,'C_DAILY_SEND_PREPARED');
  approval='Approved #348 C DAILY send SHA-256: '+prepared.approvalSha256;
  const sent=await run(runCDailySend,'C_DAILY_SEND');
  assert.equal(sent.status,'C_DAILY_SEND_NEEDS_PROOF');
  assert.equal(sent.cDailyRequestSha256,(await h.read('SELECT request_digest FROM serial_pilot_release_c_daily_spent')).request_digest);
  assert.deepEqual(await run(runCDailySend,'C_DAILY_SEND'),sent);
  assert.equal(h.posts(),posts+1);
  await assertCDailyRetained(h,true);
  const proof=await setupCDailyProof(t,{workerd:true,dispatched:h});
  environment.ROUND_C_DAILY_REQUEST_SHA256=sent.cDailyRequestSha256;
  const preview=await run(runCDailyProof,'C_PREPARE_DAILY_PROOF');
  assert.equal(preview.status,'C_DAILY_PROOF_PREPARED');
  approval='Approved #348 C DAILY proof SHA-256: '+preview.approvalSha256;
  const receipt=await run(runCDailyProof,'C_OBSERVE_DAILY_PROOF');
  assert.equal(receipt.status,'C_DAILY_VERIFIED');
  await assertCDailyVerified(proof,{outcome:'C_DAILY_VERIFIED',proofDigest:receipt.cDailyProofSha256});
  h.env.CF_VERSION_METADATA={id:proof.replacement};
  const reads=h.reads();
  assert.deepEqual(await run(runCDailyProof,'C_DAILY_PROOF_READ'),receipt);
  assert.deepEqual(await run(runCDailySend,'C_DAILY_SEND_READ'),sent);
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts+1);
  assert.deepEqual(stages,['C_DAILY_SEND','C_DAILY_PROOF']);
});

test('release C DAILY proof seals only the original positive posting',async t=>{
  const h=await setupCDailyProof(t),posts=h.posts(),reads=h.reads();
  await assert.rejects(h.issue('dd'.repeat(32),h.replacement),/proof grant unverified/);
  assert.deepEqual(await h.run({requestDigest:'dd'.repeat(32)}),{outcome:'RECONCILE'});
  assert.deepEqual(await h.run({}, {...h.env,CF_VERSION_METADATA:{id:h.replacement}}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  let lost=false;
  h.env.DB=interceptCDailyAcknowledgement(h.db,'proofs',async apply=>{
    assert.ok(await apply());
    lost=true;
    throw Error('synthetic committed C DAILY proof ACK lost');
  });
  const {result,budget}=await h.metered();
  await assertCDailyVerified(h,result);
  assert.equal(lost,true);
  t.diagnostic('C DAILY proof D1 calls '+budget.used.d1);
  await h.revokeProof();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const beforeRead=h.reads();
  assert.deepEqual(await h.history(),result);
  assert.equal(h.reads(),beforeRead);
  assert.equal(h.posts(),posts);
});

test('release C DAILY proof holds the journal when display or the final paired PAUSE drifts',async t=>{
  const h=await setupCDailyProof(t),posts=h.posts();
  const cells=h.daily.effective[h.spent.target_row-1],payload=cells[24];
  cells[24]=null;
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  cells[24]=payload;
  h.driftGroupedCPause();
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(h.groupedCPauseDrifted(),true);
  assert.equal(await h.read('SELECT proof_digest FROM serial_pilot_release_c_daily_proofs'),null);
  await assertCDailyRetained(h,true);
  assert.equal(h.posts(),posts);
});

test('release C DAILY proof remains read-only with the original expired lease and denies a revoked settlement',async t=>{
  const h=await setupCDailyProof(t,{age:true}),posts=h.posts();
  const current=await h.read("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') AS clock");
  assert.ok(current.clock>h.spent.lease_until);
  let reached=false;
  h.env.DB=interceptCDailyAcknowledgement(h.db,'proofs',async apply=>{
    reached=true;
    await h.revokeProof();
    return apply();
  });
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(reached,true);
  assert.equal(await h.read('SELECT proof_digest FROM serial_pilot_release_c_daily_proofs'),null);
  await assertCDailyRetained(h,true);
  assert.equal(h.posts(),posts);
});

async function setupCDailyReady(t,{detail,workerd=false,partial=false,parked=false,seedReadyGrant=true}={}){
  const h=await setupCDailyProof(t,{detail,workerd,parked});
  await assertCDailyVerified(h,await h.run());
  await h.revokeProof();
  const proof=await h.read('SELECT * FROM serial_pilot_release_c_daily_proof_positive');
  assert.equal((await h.read('SELECT verified FROM serial_pilot_release_c_daily_ready_integrity'))?.verified,1);
  const {transitionReleaseCDailyReady,readReleaseCDailyReady,releaseCDailyReadyReaderDigest}=require('../dist/sheets/release-c-daily-ready.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const {stableNoticeTimestamp}=require('../dist/sheets/stable-edit-notice.js');
  const writer='74442222-2222-4222-8222-222222222222',observer='75552222-2222-4222-8222-222222222222';
  const writerGrant='9a'.repeat(32),readerGrant='9b'.repeat(32),fence=protectedCDailyFences.get(t)??'ac'.repeat(32);
  const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  if(workerd){
    if(stableNoticeTimestamp()===proof.c_pause_stamp)await new Promise(resolve=>setTimeout(resolve,1050-Date.now()%1000));
  } else {
    const at=await h.read(`SELECT ${now} AS now`);
    const clock=new DatabaseSync(':memory:'),time=new Date(Date.parse(at.now)+1000).toISOString();
    t.after(()=>clock.close());
    h.sql.function('strftime',{varargs:true},(...args)=>clock.prepare(
      `SELECT strftime(${args.map(()=>'?').join(',')}) AS value`).get(...args.map(value=>value==='now'?time:value)).value);
    const stamp=await h.read("SELECT strftime('%Y-%m-%d %H:%M:%S','now','+7 hours') AS stamp");
    h.setFinalNoticeClock(stamp.stamp);
  }
  h.env.CF_VERSION_METADATA={id:writer};
  h.env.ISSUE348_ROUND_C_DAILY_READY_ENABLED='true';
  const issue=async(mode,grant,version,attempt=null)=>h.db.prepare(`INSERT INTO serial_pilot_release_c_daily_ready_grants
    (grant_digest,round_id,proof_digest,adoption_digest,lease_token,worker_version,reader_digest,external_fence_digest,mode,
     observer_attempt_token,approved_at,expires_at)
    SELECT ?,a.round_id,a.proof_digest,a.adoption_digest,a.lease_token,?,?,?,?,?,${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes')
    FROM serial_pilot_release_c_daily_proof_positive a WHERE a.round_id=?`)
    .bind(grant,version,await releaseCDailyReadyReaderDigest(email,mode),fence,mode,attempt,round).run();
  const revoke=grant=>h.db.prepare(`UPDATE serial_pilot_release_c_daily_ready_grants SET revoked_at=${now} WHERE grant_digest=?`).bind(grant).run();
  if(seedReadyGrant)await issue('DISPATCH',writerGrant,writer);
  const chooseObserver=async()=>{
    const original=await h.read('SELECT attempt_token FROM serial_pilot_release_c_daily_ready_spent');
    await revoke(writerGrant);
    h.env.CF_VERSION_METADATA={id:observer};
    await issue('OBSERVE',readerGrant,observer,original.attempt_token);
  };
  h.configureClose({stage:'C_READY',partial});
  const selection={roundId:round,cJobId:successorJobId,adoptionDigest:proof.adoption_digest,leaseToken:proof.lease_token,
    proofDigest:proof.proof_digest,externalFenceDigest:fence};
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const run=(mode,overrides={},env=h.env)=>transitionReleaseCDailyReady(env,cJob,
    {...selection,grantDigest:mode==='DISPATCH'?writerGrant:readerGrant,...overrides},mode);
  const metered=async(mode)=>{
    const budget=new InvocationBindingBudget({d1:50,queue:1});
    const result=await run(mode,{}, {...h.env,DB:budget.wrapD1(h.env.DB)});
    return {result,budget:budget.snapshot()};
  };
  return {...h,proof,issue,revoke,chooseObserver,run,metered,writer,observer,writerGrant,readerGrant,readDailyProof:h.history,
    history:(grantDigest=writerGrant)=>readReleaseCDailyReady(h.env,{...selection,grantDigest},h.env.CF_VERSION_METADATA.id)};
}

async function assertCDailyReady(h,result){
  assert.equal(result.outcome,'C_DAILY_READY_RECORDED');
  assert.equal(result.nextStage,'EXPENSE_RAW');
  const a=await h.read('SELECT * FROM serial_pilot_release_c_daily_ready_cursor');
  assert.equal(a.c_ready_digest,result.readyDigest);
  assert.equal(a.c_ready_status,heldReady);
  assert.equal(a.proof_digest,h.proof.proof_digest);
  assert.equal(a.c_ready_next_stage,'EXPENSE_RAW');
  assert.ok(a.c_ready_stamp>a.c_pause_stamp);
  const [jobState,...remaining]=await h.state();
  assert.deepEqual(remaining,h.before.slice(1));
  assert.deepEqual({...jobState},{...h.before[0],status:'PENDING',last_error:'ISSUE348_RELEASE_C_RAW_READY',
    updated_at:a.c_ready_verified_at,lease_token:null,lease_until:null});
  const operation=await h.read('SELECT * FROM stable_recovery_operations WHERE operation_token=?',a.c_claim_token);
  assert.equal(operation.state,'VERIFIED');
  assert.equal(operation.verified_at,a.c_ready_verified_at);
  assert.equal(operation.epoch_id,a.c_epoch_id);
  assert.deepEqual(await h.pacing(),h.pacingBefore);
  assert.equal(h.queue.length,0);
}

test('protected C DAILY READY refuses a completed-B chain without its approved 0129 DAILY spend',async t=>{
  protectedCDailyFences.set(t,'9d'.repeat(32));
  const h=await setupCDailyReady(t),posts=h.posts(),reads=h.reads();
  assert.equal(h.proof.proof_fence,h.proof.daily_fence);
  assert.equal(h.proof.proof_fence,h.proof.external_fence_digest);
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production'});
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts);
  assert.equal(await h.read('SELECT attempt_token FROM serial_pilot_release_c_daily_ready_attempts'),null);
});

for(const [parked,workerd,label] of [[true,true,'Workerd parked'],[false,false,'SQLite completed B']])
test('protected C DAILY READY '+label+' pins proof and reconciles one dispatch after lost ACKs',async t=>{
  const {runCDailyReady}=await import('../scripts/prod-issue348-c-daily-ready.mjs');
  const {transitionReleaseCDailyReady,releaseCDailyReadyReaderDigest}=require('../dist/sheets/release-c-daily-ready.js');
  if(!parked)protectedCAdoptionFixtures.add(t);
  protectedCDailyFences.set(t,parked?'af'.repeat(32):'e'.repeat(64));
  const h=await setupCDailyReady(t,{parked,workerd,seedReadyGrant:false});
  const {proof}=h;
  assert.equal(proof.close_token===null,parked);
  assert.equal((await h.read('SELECT count(*) AS n FROM issue348_b_daily_dispatch_approval_uses')).n,parked?0:1);
  const reader=await releaseCDailyReadyReaderDigest(email,'OBSERVE');
  const writer=await releaseCDailyReadyReaderDigest(email,'DISPATCH');
  assert.notEqual(writer,reader);
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const scope={round_id:round,spreadsheet_id:'book'};
  const fence=proof.proof_fence,actions=[],approvals=[];
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const version='74442222-2222-4222-8222-222222222222';
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',ISSUE348_ROUND_C_DAILY_READY_ENABLED:'true',
    CF_VERSION_METADATA:{id:version},ISSUE348_ROUND_READ_ENABLED:'true'});
  let approved,historical=false;
  const ctx={sha:'a'.repeat(40),version,databaseId:'mock-d1',backupCreatedAt:Date.now(),DB:h.db,
    env:{ORIGIN_FINGERPRINT:proof.incident_fingerprint,ROUND_ID_SHA256:hash(round),ROUND_C_DAILY_PROOF_SHA256:proof.proof_digest,
      ORIGIN_WRITER_SHA256:hash(email),ORIGIN_FENCE_SHA256:fence,EXPECTED_WORKER_VERSION_SHA256:hash(version),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,params=[])=>{
      const query=historical?sql.replaceAll("strftime('%Y-%m','now','+7 hours')","strftime('%Y-%m','now','+7 hours','+1 month')"):sql;
      const result=await h.db.prepare(query).bind(...params.map(String)).all();
      assert.equal(result.success,true);
      return result.results;
    },
    verifyProfile:async(id,flags)=>{
      assert.equal(id,version);
      assert.equal(flags.ISSUE348_ROUND_C_DAILY_READY_ENABLED,'true');
    },
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),
      cDailyReadyDispatchReaderSha256:writer,cDailyReadyObserveReaderSha256:reader}),
    requireOwnerApproval:async value=>assert.equal(value,'Approved #348 C DAILY READY '+approvals.at(-1)+' SHA-256: '+approved),
    preflightWrite:async()=>{},
    admin:async request=>{
      assert.equal(request.stage,'C_DAILY_READY');
      assert.equal(request.jobId,successorJobId);
      assert.equal(request.selection.proofDigest,proof.proof_digest);
      actions.push(request.mode);
      const body=await transitionReleaseCDailyReady(h.env,cJob,request.selection,request.mode);
      assert.equal(body.outcome,request.mode==='DISPATCH'?'RECONCILE':'C_DAILY_READY_RECORDED');
      if(request.mode==='OBSERVE'||parked)throw Error('synthetic admin ACK lost');
      return {ok:true,body:{...body,servedVersion:version}};
    },
  };
  const run=(phase,extra={})=>runCDailyReady({...ctx,phase,...extra},scope);
  const posts=h.posts();
  for(const [name,value] of [['ROUND_C_DAILY_PROOF_SHA256','1'.repeat(64)],['ORIGIN_FENCE_SHA256','2'.repeat(64)]])
    await assert.rejects(run('C_PREPARE_DAILY_READY_DISPATCH',{env:{...ctx.env,[name]:value}}),/PROOF|FENCE|SCOPE|LINEAGE/);
  await assert.rejects(run('C_PREPARE_DAILY_READY_DISPATCH',{getScope:async()=>({
    ...await ctx.getScope(),cDailyReadyObserveReaderSha256:writer})}),/SCOPE_DRIFT/);
  historical=true;
  assert.equal((await run('C_PREPARE_DAILY_READY_DISPATCH')).status,'C_DAILY_READY_HISTORICAL_RECONCILE');
  historical=false;
  assert.equal((await run('C_DAILY_READY_OBSERVE')).status,'C_DAILY_READY_NOT_OBSERVED');
  const first=await run('C_PREPARE_DAILY_READY_DISPATCH');
  assert.equal(first.status,'C_DAILY_READY_PREPARED');
  approved=first.approvalSha256;
  approvals.push('DISPATCH');
  assert.deepEqual(actions,[]);
  await assert.rejects(run('C_DAILY_READY_DISPATCH',{backupCreatedAt:Date.now()-3600001}),/BACKUP_EXPIRED/);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_daily_ready_grants')).n,0);
  const spent=await run('C_DAILY_READY_DISPATCH');
  assert.equal(spent.status,'C_DAILY_READY_NEEDS_OBSERVATION');
  assert.deepEqual(await run('C_DAILY_READY_DISPATCH'),spent);
  assert.equal(h.posts(),posts+1);
  assert.deepEqual(actions,['DISPATCH']);
  if(parked){
    // A lost dispatch ACK leaves the writer approved until separately retired.
    assert.equal((await run('C_PREPARE_DAILY_READY_OBSERVE')).status,'C_DAILY_READY_APPROVAL_PENDING');
    await h.revoke(approved);
  }
  const second=await run('C_PREPARE_DAILY_READY_OBSERVE');
  assert.equal(second.status,'C_DAILY_READY_PREPARED');
  assert.notEqual(second.approvalSha256,approved);
  approvals.push('OBSERVE');
  approved=second.approvalSha256;
  const result=await run('C_DAILY_READY_OBSERVE');
  assert.equal(result.status,'C_DAILY_READY_RECORDED');
  assert.match(result.cDailyReadySha256,/^[a-f0-9]{64}$/);
  const retained=await h.read('SELECT * FROM serial_pilot_release_c_daily_ready_cursor');
  assert.equal(result.cDailyReadySha256,retained.c_ready_digest);
  assert.equal(retained.c_ready_next_stage,'EXPENSE_RAW');
  assert.equal(retained.c_ready_dispatch_fence,fence);
  assert.equal(retained.c_ready_observer_fence,fence);
  assert.notEqual(retained.c_ready_dispatch_grant_digest,retained.c_ready_observer_grant_digest);
  const current=await h.read('SELECT status,lease_token,last_error FROM sync_jobs WHERE job_id=?',successorJobId);
  assert.deepEqual({...current},{status:'PENDING',lease_token:null,last_error:'ISSUE348_RELEASE_C_RAW_READY'});
  historical=true;
  const reads=h.reads();
  assert.deepEqual(await run('C_DAILY_READY_READ',{version:h.replacement}),result);
  assert.deepEqual(await run('C_DAILY_READY_DISPATCH'),result);
  assert.deepEqual(actions,['DISPATCH','OBSERVE']);
  assert.equal(h.posts(),posts+1);
  assert.equal(h.reads(),reads);
  assert.equal(h.queue.length,0);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_daily_ready_spends')).n,1);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_daily_ready_grants')).n,2);
  assert.ok(!JSON.stringify(result).includes(proof.lease_token));
});

test('release C DAILY READY settles only its original verified DAILY and exact paired notice',async t=>{
  const h=await setupCDailyReady(t),posts=h.posts(),reads=h.reads();
  await assert.rejects(h.issue('DISPATCH','ad'.repeat(32),h.observer),/READY grant unverified/);
  assert.deepEqual(await h.run('DISPATCH',{proofDigest:'ad'.repeat(32)}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  const race=await Promise.all([h.metered('DISPATCH'),h.metered('DISPATCH')]);
  assert.ok(race.every(entry=>entry.result.outcome==='RECONCILE'));
  assert.equal(h.posts(),posts+1);
  assert.deepEqual(await h.state(),h.before);
  await h.chooseObserver();
  assert.deepEqual(await h.run('OBSERVE',{}, {...h.env,CF_VERSION_METADATA:{id:h.writer}}),{outcome:'RECONCILE'});
  let lost=false;
  h.env.DB=interceptCDailyAcknowledgement(h.db,'ready_results',async apply=>{
    assert.ok(await apply());
    lost=true;
    throw Error('synthetic committed C DAILY READY receipt ACK lost');
  });
  const {result,budget}=await h.metered('OBSERVE');
  await assertCDailyReady(h,result);
  assert.equal(lost,true);
  t.diagnostic('C DAILY READY race/observe D1 '+race.map(entry=>entry.budget.used.d1).join('/')+'/'+budget.used.d1);
  await h.revoke(h.readerGrant);
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const readBeforeHistory=h.reads();
  const expected={outcome:'C_DAILY_READY_HISTORY',successorJobId:result.successorJobId,readyDigest:result.readyDigest,verifiedAt:result.verifiedAt};
  assert.deepEqual(await h.history(),expected);
  assert.deepEqual(await h.history(h.readerGrant),expected);
  assert.equal((await h.readDailyProof()).outcome,'C_DAILY_VERIFIED');
  assert.equal(h.reads(),readBeforeHistory);
  assert.equal(h.posts(),posts+1);
  await assert.rejects(h.db.prepare("UPDATE sync_jobs SET status='PROCESSING',lease_token='stale' WHERE job_id=?").bind(successorJobId).run(),
    /RELEASE_B_QUEUE_FENCED/);
});

test('release C DAILY READY retains the C hold for partial READY or late paired notice drift',async t=>{
  for(const partial of [true,false])await t.test(partial?'partial':'late snapshot',async sub=>{
    const h=await setupCDailyReady(sub,{partial}),posts=h.posts();
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    assert.equal(h.posts(),posts+1);
    await h.chooseObserver();
    if(!partial){
      const cells=h.daily.formula[h.proof.target_row-1],original=cells[24];
      h.driftCarrierOnFinalCNotice();
      assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
      assert.equal(cells[24],null);
      assert.equal(await h.read('SELECT ready_digest FROM serial_pilot_release_c_daily_ready_results'),null);
      cells[24]=original;
      h.driftGroupedCPause();
    }
    assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
    if(!partial)assert.equal(h.groupedCPauseDrifted(),true);
    assert.equal(await h.read('SELECT ready_digest FROM serial_pilot_release_c_daily_ready_results'),null);
    assert.deepEqual(await h.state(),h.before);
    assert.equal(h.posts(),posts+1);
  });
});

test('release C DAILY READY retains the original spend when late authorization is lost',async t=>{
  const h=await setupCDailyReady(t),posts=h.posts();
  let committed=false;
  h.env.DB=interceptCDailyAcknowledgement(h.db,'ready_spends',async apply=>{
    const result=await apply();
    committed=!!result;
    await h.revoke(h.writerGrant);
    return result;
  });
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(committed,true);
  assert.ok(await h.read('SELECT dispatch_token FROM serial_pilot_release_c_daily_ready_spent'));
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts);
  assert.deepEqual(await h.state(),h.before);
});

test('release C RAW admission installs an independently checked release schema',t=>{
  const h=releaseBFixture(t);
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_raw_integrity').get()?.verified,1);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS count FROM serial_pilot_release_c_raw_admissions').get().count,0);
});

async function setupCRawAdmission(t,{detail,workerd=false,pace=true,parked=false,seedGrant=true,rawFence}={}){
  const h=await setupCDailyReady(t,{detail,workerd,parked});
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  await h.chooseObserver();
  await assertCDailyReady(h,await h.run('OBSERVE'));
  await h.revoke(h.readerGrant);
  const ready=await h.read('SELECT * FROM serial_pilot_release_c_daily_ready_cursor');
  const {admitReleaseCRaw,readReleaseCRawAdmission,releaseCRawAdmissionReaderDigest}=require('../dist/sheets/release-c-raw-admission.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const writer='76664422-2222-4222-8222-222222222222',grant='ab'.repeat(32),fence=rawFence??protectedCDailyFences.get(t)??'cb'.repeat(32);
  const sqlNow="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  const pacing=await h.pacing();
  const age=async()=>{
    if(workerd){
      const current=await h.read(`SELECT ${sqlNow} AS now`);
      const wait=pacing.last_admission_ms+75050-Date.parse(current.now);
      if(wait>0)await new Promise(resolve=>setTimeout(resolve,wait));
    } else {
      const current=await h.read(`SELECT ${sqlNow} AS now`);
      const clock=new DatabaseSync(':memory:');
      t.after(()=>clock.close());
      const at=new Date(Math.max(Date.parse(current.now),pacing.last_admission_ms+75050)).toISOString();
      h.sql.function('strftime',{varargs:true},(...args)=>clock.prepare(
        `SELECT strftime(${args.map(()=>'?').join(',')}) AS value`).get(...args.map(value=>value==='now'?at:value)).value);
    }
  };
  if(pace)await age();
  h.env.CF_VERSION_METADATA={id:writer};
  h.env.ISSUE348_ROUND_C_RAW_ADMISSION_ENABLED='true';
  const issue=async(grantDigest=grant,version=writer)=>h.db.prepare(`INSERT INTO serial_pilot_release_c_raw_grants
    (grant_digest,round_id,c_job_id,ready_digest,worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
    VALUES(?,?,?,?,?,?,?,${sqlNow},strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'))`)
    .bind(grantDigest,round,successorJobId,ready.c_ready_digest,version,await releaseCRawAdmissionReaderDigest(email),fence).run();
  if(seedGrant)await issue();
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const selection={roundId:round,cJobId:successorJobId,readyDigest:ready.c_ready_digest,grantDigest:grant,externalFenceDigest:fence};
  const run=(overrides={},env=h.env)=>admitReleaseCRaw(env,cJob,{...selection,...overrides});
  const metered=async()=>{
    const budget=new InvocationBindingBudget({d1:50,queue:1});
    const result=await run({}, {...h.env,DB:budget.wrapD1(h.env.DB)});
    return {result,budget:budget.snapshot()};
  };
  const revoke=(grantDigest=grant)=>h.db.prepare(`UPDATE serial_pilot_release_c_raw_grants SET revoked_at=${sqlNow} WHERE grant_digest=?`).bind(grantDigest).run();
  return {...h,ready,readDailyReady:h.history,pacingWitness:pacing,original:await h.state(),run,metered,issue,revoke,age,
    history:()=>readReleaseCRawAdmission(h.env,selection,h.env.CF_VERSION_METADATA.id)};
}

function interceptCRawAdmission(db,hook){
  return {
    prepare(sql){
      const statement=db.prepare(sql);
      if(!sql.startsWith('INSERT INTO serial_pilot_release_c_raw_admissions'))return statement;
      return {bind(...args){
        const target=statement.bind(...args);
        return {first:(...fields)=>hook(()=>target.first(...fields))};
      }};
    },
    batch:statements=>db.batch(statements),
  };
}

async function assertCRawAdmitted(h,result){
  assert.equal(result.outcome,'C_RAW_ADMITTED');
  assert.equal(result.stage,'EXPENSE_RAW');
  assert.notEqual(result.operationToken,h.ready.c_claim_token);
  assert.notEqual(result.leaseToken,h.ready.lease_token);
  const p=await h.read('SELECT * FROM serial_pilot_release_c_raw_initial');
  assert.equal(p.raw_receipt_digest,result.receiptDigest);
  assert.equal(p.c_ready_digest,h.ready.c_ready_digest);
  assert.equal(p.raw_operation_token,result.operationToken);
  assert.equal(p.raw_lease_token,result.leaseToken);
  const [jobState,claimState,epochState,admission]=await h.state();
  assert.deepEqual({...jobState},{...h.original[0],status:'PROCESSING',attempt_count:2,last_error:null,
    lease_token:p.raw_lease_token,lease_until:p.raw_lease_until,updated_at:p.raw_admitted_at});
  assert.deepEqual({...claimState},{...h.original[1],operation_token:p.raw_operation_token,notice_stamp:null,notice_identity:null,updated_at:p.raw_admitted_at});
  assert.deepEqual([epochState,admission],h.original.slice(2));
  const old=await h.read('SELECT * FROM stable_recovery_operations WHERE operation_token=?',p.c_claim_token);
  const raw=await h.read('SELECT * FROM stable_recovery_operations WHERE operation_token=?',p.raw_operation_token);
  assert.equal(old.state,'VERIFIED');
  assert.equal(old.verified_at,p.c_ready_verified_at);
  assert.deepEqual({...raw},{operation_token:p.raw_operation_token,epoch_id:p.c_epoch_id,state:'ADMITTED',
    admitted_at:p.raw_admitted_at,verified_at:null});
  assert.deepEqual({...await h.pacing()},{...h.pacingWitness,last_admission_ms:p.raw_pacing_admitted_ms,
    window_minute:Math.floor(p.raw_pacing_admitted_ms/60000),reserved_units:52,total_admissions:h.pacingWitness.total_admissions+1});
  assert.equal(await h.read('SELECT 1 FROM serial_pilot_release_c_daily_ready_cursor'),null);
  assert.equal(await h.read("SELECT entity_id FROM stable_projection_writes WHERE entity_id='exp_c' AND projection<>'DAILY'"),null);
  assert.equal(h.queue.length,0);
}

test('release C RAW admission atomically wins one claim and recovers its lost exact ACK',async t=>{
  const h=await setupCRawAdmission(t),posts=h.posts();
  const beforeRead=h.reads();
  await assert.rejects(h.issue('23'.repeat(32),h.writer),/RAW grant unverified/);
  assert.deepEqual(await h.run({readyDigest:'24'.repeat(32)}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),beforeRead);
  let lost=0;
  h.env.DB=interceptCRawAdmission(h.db,async apply=>{
    const row=await apply();
    if(row){lost++;throw Error('synthetic RAW admission committed and its reply was lost');}
    return row;
  });
  const runs=await Promise.all([h.metered(),h.metered()]);
  const [winner]=runs.filter(({result})=>result.outcome==='C_RAW_ADMITTED');
  assert.equal(runs.filter(({result})=>result.outcome==='C_RAW_ADMITTED').length,1);
  assert.equal(lost,1);
  await assertCRawAdmitted(h,winner.result);
  t.diagnostic('release C RAW admission race D1 '+runs.map(entry=>entry.budget.used.d1).join('/'));
  assert.equal(h.posts(),posts);
  await h.revoke();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const reads=h.reads();
  assert.deepEqual(await h.history(),{outcome:'C_RAW_ADMISSION_RECORDED',successorJobId,
    receiptDigest:winner.result.receiptDigest,admittedAt:winner.result.admittedAt});
  assert.equal((await h.readDailyProof()).outcome,'C_DAILY_VERIFIED');
  assert.equal((await h.readDailyReady()).outcome,'C_DAILY_READY_HISTORY');
  assert.equal(h.reads(),reads);
  await assert.rejects(h.db.prepare("UPDATE stable_workbook_claims SET notice_stamp='stale' WHERE spreadsheet_id='book'").run(),/RAW claim fenced/);
  await assert.rejects(h.db.prepare("UPDATE sync_jobs SET lease_token='stale' WHERE job_id=?").bind(successorJobId).run(),/RELEASE_B_QUEUE_FENCED/);
});

test('release C RAW admission keeps the old sentinel on wrong READY, invalid pacing, concurrent drift or failed apply',async t=>{
  const h=await setupCRawAdmission(t,{pace:false}),posts=h.posts();
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.deepEqual(await h.state(),h.original);
  await h.age();
  h.changeNoticeStamp(h.ready.c_pause_stamp);
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  h.changeNoticeStamp(h.ready.c_ready_stamp);
  const carrier=h.daily.formula[h.ready.target_row-1],value=carrier[24];
  carrier[24]=null;
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  carrier[24]=value;
  h.sql.exec(`CREATE TRIGGER synthetic_c_raw_operation_failure BEFORE INSERT ON stable_recovery_operations
    WHEN NEW.epoch_id='${h.ready.c_epoch_id}'
    BEGIN SELECT RAISE(ABORT,'synthetic RAW operation refused'); END;`);
  let reached=false;
  h.env.DB=interceptCRawAdmission(h.db,async apply=>{reached=true;return apply();});
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(reached,true);
  assert.deepEqual(await h.state(),h.original);
  assert.deepEqual(await h.pacing(),h.pacingWitness);
  h.sql.exec('DROP TRIGGER synthetic_c_raw_operation_failure');
  h.env.DB=interceptCRawAdmission(h.db,async apply=>{
    await h.revoke();
    return apply();
  });
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.deepEqual(await h.state(),h.original);
  assert.deepEqual(await h.pacing(),h.pacingWitness);
  const replacement='89'.repeat(32);
  await h.issue(replacement);
  h.env.DB=interceptCRawAdmission(h.db,async apply=>{
    await h.db.prepare("UPDATE stable_source_revision SET revision=revision+1 WHERE singleton=1").run();
    return apply();
  });
  assert.deepEqual(await h.run({grantDigest:replacement}),{outcome:'RECONCILE'});
  assert.deepEqual(await h.state(),h.original);
  assert.deepEqual(await h.pacing(),h.pacingWitness);
  assert.equal(await h.read('SELECT receipt_digest FROM serial_pilot_release_c_raw_admissions'),null);
  assert.equal(h.posts(),posts);
});

test('release C RAW PAUSE installs an independently checked release schema',t=>{
  const h=releaseBFixture(t);
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_raw_pause_integrity').get()?.verified,1);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS count FROM serial_pilot_release_c_raw_pause_results').get().count,0);
});

async function setupCRawPause(t,{detail,workerd=false,partial=false,parked=false}={}){
  const h=await setupCRawAdmission(t,{detail,workerd,parked});
  await assertCRawAdmitted(h,await h.run());
  await h.revoke();
  const p=await h.read('SELECT * FROM serial_pilot_release_c_raw_initial');
  const {transitionReleaseCRawPause,readReleaseCRawPause,releaseCRawPauseReaderDigest}=require('../dist/sheets/release-c-raw-pause.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const writer='78884422-2222-4222-8222-222222222222',observer='79994422-2222-4222-8222-222222222222';
  const writerGrant='a1'.repeat(32),readerGrant='a2'.repeat(32),fence=protectedCDailyFences.get(t)??'cd'.repeat(32);
  const sqlNow="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  if(!workerd){
    const stamp=await h.read("SELECT strftime('%Y-%m-%d %H:%M:%S','now','+7 hours') AS stamp");
    h.setFinalNoticeClock(stamp.stamp);
  }
  h.env.CF_VERSION_METADATA={id:writer};
  h.env.ISSUE348_ROUND_C_RAW_PAUSE_ENABLED='true';
  const issue=async(mode,grant,version,attempt=null)=>h.db.prepare(`INSERT INTO serial_pilot_release_c_raw_pause_grants
    (grant_digest,round_id,raw_receipt_digest,raw_operation_token,raw_lease_token,worker_version,reader_digest,external_fence_digest,
     mode,observer_attempt_token,approved_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,${sqlNow},strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'))`)
    .bind(grant,round,p.raw_receipt_digest,p.raw_operation_token,p.raw_lease_token,version,await releaseCRawPauseReaderDigest(email,mode),
      fence,mode,attempt).run();
  const revoke=(grant=writerGrant)=>h.db.prepare(`UPDATE serial_pilot_release_c_raw_pause_grants SET revoked_at=${sqlNow} WHERE grant_digest=?`).bind(grant).run();
  await issue('DISPATCH',writerGrant,writer);
  h.configureClose({stage:'C_RAW_PAUSE',partial});
  const chooseObserver=async()=>{
    const original=await h.read('SELECT attempt_token FROM serial_pilot_release_c_raw_pause_spent');
    await revoke();
    h.env.CF_VERSION_METADATA={id:observer};
    await issue('OBSERVE',readerGrant,observer,original.attempt_token);
  };
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const selection={roundId:round,cJobId:successorJobId,rawReceiptDigest:p.raw_receipt_digest,
    operationToken:p.raw_operation_token,leaseToken:p.raw_lease_token,externalFenceDigest:fence};
  const run=(mode,overrides={},env=h.env)=>transitionReleaseCRawPause(env,cJob,
    {...selection,grantDigest:mode==='DISPATCH'?writerGrant:readerGrant,...overrides},mode);
  const metered=async mode=>{
    const budget=new InvocationBindingBudget({d1:50,queue:1});
    const result=await run(mode,{}, {...h.env,DB:budget.wrapD1(h.env.DB)});
    return {result,budget:budget.snapshot()};
  };
  return {...h,p,issue,revoke,chooseObserver,run,metered,writer,observer,writerGrant,readerGrant,readRawAdmission:h.history,
    beforePause:await h.state(),paceBeforePause:await h.pacing(),
    history:(grantDigest=writerGrant)=>readReleaseCRawPause(h.env,{...selection,grantDigest},h.env.CF_VERSION_METADATA.id)};
}

function interceptCRawPause(db,suffix,hook){
  return {
    prepare(sql){
      const statement=db.prepare(sql);
      if(!sql.startsWith(`INSERT INTO serial_pilot_release_c_raw_pause_${suffix}`))return statement;
      return {bind(...args){
        const target=statement.bind(...args);
        return {first:(...fields)=>hook(()=>target.first(...fields))};
      }};
    },
    batch:statements=>db.batch(statements),
  };
}

async function assertCRawPauseAttached(h,result){
  assert.equal(result.outcome,'C_RAW_PAUSE_RECORDED');
  assert.equal(result.stage,'EXPENSE_RAW');
  const row=await h.read('SELECT * FROM serial_pilot_release_c_raw_pause_attached');
  assert.equal(row.raw_pause_digest,result.pauseDigest);
  assert.equal(row.raw_receipt_digest,h.p.raw_receipt_digest);
  assert.equal(row.raw_operation_token,h.p.raw_operation_token);
  assert.equal(row.raw_lease_token,h.p.raw_lease_token);
  const [jobState,claimState,...others]=await h.state();
  assert.deepEqual(jobState,h.beforePause[0]);
  assert.deepEqual({...claimState},{...h.beforePause[1],notice_stamp:row.raw_pause_stamp,
    notice_identity:row.origin_notice_identity,updated_at:row.raw_pause_verified_at});
  assert.deepEqual(others,h.beforePause.slice(2));
  const op=await h.read('SELECT * FROM stable_recovery_operations WHERE operation_token=?',row.raw_operation_token);
  assert.equal(op.state,'ADMITTED');
  assert.equal(op.verified_at,null);
  assert.deepEqual(await h.pacing(),h.paceBeforePause);
  assert.equal(await h.read("SELECT entity_id FROM stable_projection_writes WHERE entity_id='exp_c' AND projection<>'DAILY'"),null);
  assert.equal(h.queue.length,0);
}

test('release C RAW PAUSE attaches once after exact late proof and a replacement observer',async t=>{
  const h=await setupCRawPause(t),posts=h.posts();
  await assert.rejects(h.issue('DISPATCH','44'.repeat(32),h.observer),/RAW PAUSE grant unverified/);
  h.changeNoticeStamp(h.p.c_pause_stamp);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(await h.read('SELECT attempt_token FROM serial_pilot_release_c_raw_pause_attempts'),null);
  h.changeNoticeStamp(h.p.c_ready_stamp);
  const sends=await Promise.all([h.metered('DISPATCH'),h.metered('DISPATCH')]);
  assert.ok(sends.every(({result})=>result.outcome==='RECONCILE'));
  assert.equal(h.posts(),posts+1);
  assert.deepEqual(await h.state(),h.beforePause);
  await h.chooseObserver();
  const undo=h.addUnexpectedCRaw();
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  undo();
  const undoReport=h.addReportedCRaw();
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  undoReport();
  let undoLateRaw;
  h.atFinalCNotice(()=>{undoLateRaw=h.addUnexpectedCRaw();});
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  assert.equal(typeof undoLateRaw,'function');
  undoLateRaw();
  const cells=h.daily.formula[h.p.target_row-1],original=cells[24];
  h.driftCarrierOnFinalCNotice();
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  assert.equal(cells[24],null);
  cells[24]=original;
  assert.equal(await h.read('SELECT pause_digest FROM serial_pilot_release_c_raw_pause_results'),null);
  assert.deepEqual(await h.state(),h.beforePause);
  let lost=false;
  h.env.DB=interceptCRawPause(h.db,'results',async apply=>{
    assert.ok(await apply());
    lost=true;
    throw Error('synthetic RAW PAUSE attach committed but reply lost');
  });
  const {result,budget}=await h.metered('OBSERVE');
  await assertCRawPauseAttached(h,result);
  assert.equal(lost,true);
  t.diagnostic('release C RAW PAUSE D1 '+sends.map(entry=>entry.budget.used.d1).join('/')+'/'+budget.used.d1);
  await h.revoke(h.readerGrant);
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const reads=h.reads();
  assert.equal((await h.history()).pauseDigest,result.pauseDigest);
  assert.equal((await h.history(h.readerGrant)).pauseDigest,result.pauseDigest);
  assert.equal((await h.readRawAdmission()).outcome,'C_RAW_ADMISSION_RECORDED');
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts+1);
  await assert.rejects(h.db.prepare("UPDATE stable_workbook_claims SET notice_stamp='stale' WHERE spreadsheet_id='book'").run(),/RAW claim fenced/);
});

test('release C RAW PAUSE cannot attach a partial pair',async t=>{
  const h=await setupCRawPause(t,{partial:true}),posts=h.posts();
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  await h.chooseObserver();
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  assert.equal(await h.read('SELECT pause_digest FROM serial_pilot_release_c_raw_pause_results'),null);
  assert.deepEqual(await h.state(),h.beforePause);
  assert.deepEqual(await h.pacing(),h.paceBeforePause);
});

test('release C RAW PAUSE retains the original spend on late withdrawal without sending',async t=>{
  const h=await setupCRawPause(t),posts=h.posts();
  let reached=false;
  h.env.DB=interceptCRawPause(h.db,'spends',async apply=>{
    const spent=await apply();
    assert.ok(spent);
    reached=true;
    await h.revoke();
    return spent;
  });
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(reached,true);
  assert.ok(await h.read('SELECT dispatch_token FROM serial_pilot_release_c_raw_pause_spent'));
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts);
  assert.deepEqual(await h.state(),h.beforePause);
});

test('release C RAW ledger installs an independently checked release schema',t=>{
  const h=releaseBFixture(t);
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_raw_ledger_integrity').get()?.verified,1);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS count FROM serial_pilot_release_c_raw_ledger_preparations').get().count,0);
});

async function setupCRawLedger(t,{detail,workerd=false,parked=false}={}){
  const h=await setupCRawPause(t,{detail,workerd,parked});
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  await h.chooseObserver();
  await assertCRawPauseAttached(h,await h.run('OBSERVE'));
  await h.revoke(h.readerGrant);
  const p=await h.read('SELECT * FROM serial_pilot_release_c_raw_pause_attached');
  const {dispatchReleaseCRawLedger,readReleaseCRawLedger,releaseCRawLedgerWriterDigest}=require('../dist/sheets/release-c-raw-ledger.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const writer='79994433-2222-4222-8222-222222222222',grant='a6'.repeat(32),fence=protectedCDailyFences.get(t)??'c7'.repeat(32);
  const sqlNow="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  h.env.CF_VERSION_METADATA={id:writer};
  h.env.ISSUE348_ROUND_C_RAW_LEDGER_ENABLED='true';
  const issue=async(grantDigest=grant,version=writer)=>h.db.prepare(`INSERT INTO serial_pilot_release_c_raw_ledger_grants
    (grant_digest,round_id,raw_receipt_digest,operation_token,lease_token,pause_digest,worker_version,writer_digest,external_fence_digest,
     approved_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,${sqlNow},strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'))`)
    .bind(grantDigest,round,p.raw_receipt_digest,p.raw_operation_token,p.raw_lease_token,p.raw_pause_digest,version,
      await releaseCRawLedgerWriterDigest(email),fence).run();
  await issue();
  const revoke=()=>h.db.prepare(`UPDATE serial_pilot_release_c_raw_ledger_grants SET revoked_at=${sqlNow} WHERE grant_digest=?`).bind(grant).run();
  h.configureClose({stage:'C_RAW_LEDGER'});
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const selection={roundId:round,cJobId:successorJobId,pauseDigest:p.raw_pause_digest,
    operationToken:p.raw_operation_token,leaseToken:p.raw_lease_token,grantDigest:grant,externalFenceDigest:fence};
  const run=(overrides={},env=h.env)=>dispatchReleaseCRawLedger(env,cJob,{...selection,...overrides});
  const metered=async()=>{
    const budget=new InvocationBindingBudget({d1:50,queue:1});
    const result=await run({}, {...h.env,DB:budget.wrapD1(h.env.DB)});
    return {result,budget:budget.snapshot()};
  };
  return {...h,p,writer,grant,issue,revoke,run,metered,readRawPause:h.history,beforeLedger:await h.state(),paceBeforeLedger:await h.pacing(),
    history:()=>readReleaseCRawLedger(h.env,selection,h.env.CF_VERSION_METADATA.id)};
}

function interceptCRawLedger(db,suffix,hook){
  return {
    prepare(sql){
      const statement=db.prepare(sql);
      if(!sql.startsWith(`INSERT INTO serial_pilot_release_c_raw_ledger_${suffix}`))return statement;
      return {bind(...args){
        const target=statement.bind(...args);
        return {first:(...fields)=>hook(()=>target.first(...fields))};
      }};
    },
    batch:statements=>db.batch(statements),
  };
}

async function assertCRawLedgerRetained(h,spent){
  const row=await h.read('SELECT * FROM serial_pilot_release_c_raw_ledger_retained');
  assert.ok(row);
  assert.equal(row.ledger_state,'IN_FLIGHT');
  assert.equal(row.raw_operation_token,h.p.raw_operation_token);
  assert.equal(row.raw_pause_digest,h.p.raw_pause_digest);
  assert.equal(row.c_ready_digest,h.p.c_ready_digest);
  assert.equal(row.raw_lease_token,h.p.raw_lease_token);
  assert.ok(row.ledger_journal_rowid&&row.ledger_marker_rowid&&row.ledger_evidence_rowid);
  assert.equal(!!await h.read('SELECT ledger_dispatch_token FROM serial_pilot_release_c_raw_ledger_spent'),spent);
  assert.deepEqual(await h.state(),h.beforeLedger);
  assert.deepEqual(await h.pacing(),h.paceBeforeLedger);
  assert.equal((await h.read('SELECT state FROM stable_recovery_operations WHERE operation_token=?',row.raw_operation_token)).state,'ADMITTED');
  assert.equal(await h.read("SELECT entity_id FROM stable_projection_writes WHERE entity_id='exp_c' AND projection='DETAIL'"),null);
  assert.equal(h.queue.length,0);
  return row;
}

test('release C RAW ledger persists one exact business send across a lost provider reply',async t=>{
  const h=await setupCRawLedger(t),posts=h.posts(),reads=h.reads();
  await assert.rejects(h.issue('a7'.repeat(32),h.observer),/RAW ledger grant unverified/);
  assert.deepEqual(await h.run({pauseDigest:'22'.repeat(32)}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  const pair=await Promise.all([h.metered(),h.metered()]);
  assert.ok(pair.every(({result})=>result.outcome==='RECONCILE'));
  assert.equal(h.posts(),posts+1);
  const d=await assertCRawLedgerRetained(h,true);
  const {decodeLedgerCarrier}=require('../dist/sheets/atomic-expense-ledger-template.js');
  assert.equal(h.raw.formula.filter(row=>decodeLedgerCarrier(row[25])?.expenseId==='exp_b').length,1);
  assert.equal(h.raw.formula.filter(row=>decodeLedgerCarrier(row[25])?.writeMarker===d.ledger_marker).length,1);
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  await h.revoke();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  assert.deepEqual(await h.history(),{outcome:'C_RAW_LEDGER_HISTORY',requestDigest:d.ledger_request_digest,evidence:'DISPATCH_RECORDED'});
  assert.equal((await h.readRawPause()).outcome,'C_RAW_PAUSE_HISTORY');
  assert.equal(h.posts(),posts+1);
  // Independent guards can reject the same unauthorized transition in either order.
  await assert.rejects(h.db.prepare("UPDATE stable_projection_writes SET state='VERIFIED' WHERE rowid=?")
    .bind(d.ledger_journal_rowid).run(),/release C (RAW journal retained|projection journal fenced)/);
  const retained=await h.db.prepare('SELECT state FROM stable_projection_writes WHERE rowid=?')
    .bind(d.ledger_journal_rowid).first();
  assert.equal(retained?.state,'IN_FLIGHT');
  t.diagnostic('release C RAW ledger race D1 '+pair.map(entry=>entry.budget.used.d1).join('/'));
});

test('release C RAW ledger preserves preparation and sends nothing after a lost D1 reply',async t=>{
  for(const suffix of ['preparations','spends'])await t.test(suffix,async sub=>{
    const h=await setupCRawLedger(sub),posts=h.posts();
    let lost=false;
    h.env.DB=interceptCRawLedger(h.db,suffix,async apply=>{
      assert.ok(await apply());
      lost=true;
      throw Error('synthetic C RAW D1 reply lost');
    });
    assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
    assert.equal(lost,true);
    await assertCRawLedgerRetained(h,suffix==='spends');
    assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
    assert.equal(h.posts(),posts);
  });
});

test('release C RAW ledger refuses drift before preparation and after the final spend',async t=>{
  const h=await setupCRawLedger(t),posts=h.posts();
  const undo=h.addReportedCRaw();
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(await h.read('SELECT prepare_token FROM serial_pilot_release_c_raw_ledger_preparations'),null);
  undo();
  let spent=false;
  h.env.DB=interceptCRawLedger(h.db,'spends',async apply=>{
    const row=await apply();
    spent=!!row;
    await h.revoke();
    return row;
  });
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(spent,true);
  await assertCRawLedgerRetained(h,true);
  assert.equal(h.posts(),posts);
});

test('release C RAW ledger rejects an expired grant and detects a final DAILY preimage change',async t=>{
  const h=await setupCRawLedger(t),posts=h.posts(),reads=h.reads();
  const {expires_at:expiry}=await h.read('SELECT expires_at FROM serial_pilot_release_c_raw_ledger_grants');
  const db=new DatabaseSync(':memory:'),at=new Date(Date.parse(expiry)+1000).toISOString();
  t.after(()=>db.close());
  h.sql.function('strftime',{varargs:true},(...args)=>db.prepare(
    `SELECT strftime(${args.map(()=>'?').join(',')}) AS value`).get(...args.map(value=>value==='now'?at:value)).value);
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  assert.equal(await h.read('SELECT prepare_token FROM serial_pilot_release_c_raw_ledger_preparations'),null);
  const replacement='a8'.repeat(32);
  await h.issue(replacement,h.writer);
  let prepared=false;
  h.env.DB=interceptCRawLedger(h.db,'preparations',async apply=>{
    const row=await apply();
    assert.ok(row);
    prepared=true;
    h.daily.formula[h.p.target_row-1][24]=null;
    return row;
  });
  assert.deepEqual(await h.run({grantDigest:replacement}),{outcome:'RECONCILE'});
  assert.equal(prepared,true);
  await assertCRawLedgerRetained(h,false);
  assert.equal(h.posts(),posts);
});

test('release C RAW proof installs an independently checked release schema',t=>{
  const h=releaseBFixture(t);
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_raw_proof_integrity').get()?.verified,1);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS count FROM serial_pilot_release_c_raw_proofs').get().count,0);
});

async function setupCRawProof(t,{detail,workerd=false,append=false,ageHeldLease=false,parked=false}={}){
  const h=await setupCRawLedger(t,{detail,workerd,parked});
  if(append){
    h.raw.formula.at(-1)[17]='owner basis';
    h.raw.effective.at(-1)[17]='owner basis';
  }
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  const d=await assertCRawLedgerRetained(h,true);
  const spend=await h.read('SELECT * FROM serial_pilot_release_c_raw_ledger_spent');
  const {observeReleaseCRawProof,readReleaseCRawProof,releaseCRawProofReaderDigest}=require('../dist/sheets/release-c-raw-proof.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const version='78882211-2222-4222-8222-222222222222',grant='a9'.repeat(32),fence=protectedCDailyFences.get(t)??'da'.repeat(32);
  const sqlNow="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  h.env.CF_VERSION_METADATA={id:version};
  h.env.ISSUE348_ROUND_C_RAW_PROOF_ENABLED='true';
  const issue=async(grantDigest=grant,worker=version)=>h.db.prepare(`INSERT INTO serial_pilot_release_c_raw_proof_grants
    (grant_digest,round_id,raw_pause_digest,raw_operation_token,raw_lease_token,prepare_token,dispatch_token,request_digest,
     worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,${sqlNow},strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'))`)
    .bind(grantDigest,round,d.raw_pause_digest,d.raw_operation_token,d.raw_lease_token,d.ledger_prepare_token,
      spend.ledger_dispatch_token,d.ledger_request_digest,worker,await releaseCRawProofReaderDigest(email),fence).run();
  await assert.rejects(issue(),/RAW proof grant unverified/);
  await h.revoke();
  if(ageHeldLease){
    const clock=new DatabaseSync(':memory:'),at=new Date(Date.parse(d.raw_lease_until)+1000).toISOString();
    t.after(()=>clock.close());
    h.sql.function('strftime',{varargs:true},(...args)=>clock.prepare(
      `SELECT strftime(${args.map(()=>'?').join(',')}) AS value`).get(...args.map(value=>value==='now'?at:value)).value);
  }
  await issue();
  const revokeProof=()=>h.db.prepare(`UPDATE serial_pilot_release_c_raw_proof_grants SET revoked_at=${sqlNow} WHERE grant_digest=?`).bind(grant).run();
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const selection={roundId:round,cJobId:successorJobId,pauseDigest:d.raw_pause_digest,operationToken:d.raw_operation_token,
    leaseToken:d.raw_lease_token,grantDigest:grant,externalFenceDigest:fence,prepareToken:d.ledger_prepare_token,
    dispatchToken:spend.ledger_dispatch_token,requestDigest:d.ledger_request_digest};
  const run=(overrides={},env=h.env)=>observeReleaseCRawProof(env,cJob,{...selection,...overrides});
  const metered=async()=>{
    const budget=new InvocationBindingBudget({d1:50,queue:1});
    const result=await run({}, {...h.env,DB:budget.wrapD1(h.env.DB)});
    return {result,budget:budget.snapshot()};
  };
  return {...h,d,issue,revokeProof,run,metered,readLedger:h.history,mode:append?'APPEND':'REPLACE',
    history:()=>readReleaseCRawProof(h.env,selection,h.env.CF_VERSION_METADATA.id)};
}

function interceptCRawProof(db,hook){
  return {
    prepare(sql){
      const statement=db.prepare(sql);
      if(!sql.startsWith('INSERT INTO serial_pilot_release_c_raw_proofs'))return statement;
      return {bind(...args){
        const target=statement.bind(...args);
        return {first:(...fields)=>hook(()=>target.first(...fields))};
      }};
    },
    batch:statements=>db.batch(statements),
  };
}

async function assertCRawVerified(h,result){
  assert.equal(result.outcome,'C_RAW_VERIFIED');
  assert.equal(result.stage,'EXPENSE_RAW');
  const a=await h.read('SELECT * FROM serial_pilot_release_c_raw_proof_positive');
  assert.equal(a.raw_proof_digest,result.proofDigest);
  assert.equal(a.raw_operation_token,h.d.raw_operation_token);
  assert.equal(a.raw_lease_token,h.d.raw_lease_token);
  assert.equal(a.raw_pause_digest,h.d.raw_pause_digest);
  assert.equal(a.ledger_write_mode,h.mode);
  assert.equal(a.ledger_state,'VERIFIED');
  const {stableExpensePreimageDigest}=require('../dist/sheets/stable-expense-preimage.js');
  assert.equal(a.raw_preimage_digest,await stableExpensePreimageDigest(h.raw.formula[a.ledger_target_row-1],26));
  assert.deepEqual(await h.state(),h.beforeLedger);
  assert.deepEqual(await h.pacing(),h.paceBeforeLedger);
  assert.equal((await h.read('SELECT state FROM stable_recovery_operations WHERE operation_token=?',a.raw_operation_token)).state,'ADMITTED');
  assert.equal(await h.read("SELECT entity_id FROM stable_projection_writes WHERE entity_id='exp_c' AND projection='DETAIL'"),null);
  assert.equal(h.queue.length,0);
}

test('release C RAW proof reads the same spent row once and recovers a lost D1 receipt',async t=>{
  const h=await setupCRawProof(t,{ageHeldLease:true}),posts=h.posts(),reads=h.reads();
  await assert.rejects(h.issue('a1'.repeat(32),h.replacement),/RAW proof grant unverified/);
  assert.deepEqual(await h.run({dispatchToken:h.replacement}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  assert.ok((await h.read("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') AS now")).now>h.d.raw_lease_until);
  let lost=false;
  h.env.DB=interceptCRawProof(h.db,async apply=>{
    assert.ok(await apply());
    lost=true;
    throw Error('synthetic committed C RAW proof reply lost');
  });
  const {result,budget}=await h.metered();
  await assertCRawVerified(h,result);
  assert.equal(lost,true);
  assert.equal(h.posts(),posts);
  await h.revokeProof();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const after=h.reads();
  assert.deepEqual(await h.history(),{outcome:'C_RAW_PROOF_HISTORY',successorJobId,
    proofDigest:result.proofDigest,verifiedAt:result.verifiedAt});
  assert.equal((await h.readLedger()).evidence,'DISPATCH_RECORDED');
  assert.equal(h.reads(),after);
  assert.equal(h.posts(),posts);
  t.diagnostic('release C RAW proof D1 '+budget.used.d1);
});

test('release C RAW proof holds on late carrier or DAILY drift and a revoked settlement',async t=>{
  const h=await setupCRawProof(t),posts=h.posts();
  const raw=h.raw.formula[h.d.ledger_target_row-1],rawBefore=raw[25];
  const adjacent=h.raw.effective[h.d.ledger_target_row-2],adjacentBefore=adjacent[17];
  adjacent[17]='synthetic adjacent row changed';
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  adjacent[17]=adjacentBefore;
  h.atFinalCNotice(()=>{raw[25]=null;});
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(raw[25],null);
  raw[25]=rawBefore;
  const report=h.expenseClean.find(row=>row[1]==='exp_c'),amount=report[3];
  h.atFinalCNotice(()=>{report[3]=0;});
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(report[3],0);
  report[3]=amount;
  const day=h.daily.formula[h.p.target_row-1],dayBefore=day[24];
  h.driftCarrierOnFinalCNotice();
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(day[24],null);
  day[24]=dayBefore;
  let reached=false;
  h.env.DB=interceptCRawProof(h.db,async apply=>{reached=true;await h.revokeProof();return apply();});
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(reached,true);
  assert.equal(await h.read('SELECT proof_digest FROM serial_pilot_release_c_raw_proofs'),null);
  await assertCRawLedgerRetained(h,true);
  assert.equal(h.posts(),posts);
});

test('release C RAW READY installs an independently checked release schema',t=>{
  const h=releaseBFixture(t);
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_raw_ready_integrity').get()?.verified,1);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS count FROM serial_pilot_release_c_raw_ready_cursor').get().count,0);
  h.sqlite.exec(`DROP TRIGGER serial_pilot_release_c_raw_ready_result_guard;
    CREATE TRIGGER serial_pilot_release_c_raw_ready_result_guard BEFORE INSERT ON serial_pilot_release_c_raw_ready_results
    BEGIN SELECT 1; END;`);
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_raw_ready_integrity').get(),undefined);
});

async function setupCRawReady(t,{detail,workerd=false,append=false,partial=false,parked=false,seedRawReadyGrant=true}={}){
  const {transitionReleaseCRawReady,readReleaseCRawReady,releaseCRawReadyReaderDigest}=require('../dist/sheets/release-c-raw-ready.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const h=await setupCRawProof(t,{detail,workerd,append,parked});
  await assertCRawVerified(h,await h.run());
  await h.revokeProof();
  const p=await h.read('SELECT * FROM serial_pilot_release_c_raw_proof_positive');
  const writer='9ac44c22-2222-4222-8222-222222222222',observer='9ac44c33-2222-4222-8222-222222222222';
  const writerGrant='bd'.repeat(32),readerGrant='be'.repeat(32),fence=protectedCDailyFences.get(t)??'db'.repeat(32);
  const sqlNow="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  const {stableNoticeTimestamp}=require('../dist/sheets/stable-edit-notice.js');
  if(workerd){
    if(stableNoticeTimestamp()===p.raw_pause_stamp)await new Promise(resolve=>setTimeout(resolve,1050-Date.now()%1000));
  }else{
    const at=await h.read(`SELECT ${sqlNow} AS now`),clock=new DatabaseSync(':memory:');
    const following=new Date(Date.parse(at.now)+1000).toISOString();
    t.after(()=>clock.close());
    h.sql.function('strftime',{varargs:true},(...args)=>clock.prepare(
      `SELECT strftime(${args.map(()=>'?').join(',')}) AS value`).get(...args.map(value=>value==='now'?following:value)).value);
    const stamp=await h.read("SELECT strftime('%Y-%m-%d %H:%M:%S','now','+7 hours') AS stamp");
    h.setFinalNoticeClock(stamp.stamp);
  }
  h.env.CF_VERSION_METADATA={id:writer};
  h.env.ISSUE348_ROUND_C_RAW_READY_ENABLED='true';
  const issue=async(mode,grant,version,attempt=null)=>h.db.prepare(`INSERT INTO serial_pilot_release_c_raw_ready_grants
    (grant_digest,round_id,proof_digest,operation_token,lease_token,worker_version,reader_digest,external_fence_digest,
     mode,observer_attempt_token,approved_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,${sqlNow},strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'))`)
    .bind(grant,round,p.raw_proof_digest,p.raw_operation_token,p.raw_lease_token,version,await releaseCRawReadyReaderDigest(email,mode),
      fence,mode,attempt).run();
  const revokeReady=(grant=writerGrant)=>h.db.prepare(`UPDATE serial_pilot_release_c_raw_ready_grants SET revoked_at=${sqlNow} WHERE grant_digest=?`).bind(grant).run();
  if(seedRawReadyGrant)await issue('DISPATCH',writerGrant,writer);
  h.configureClose({stage:'C_RAW_READY',partial});
  const chooseObserver=async()=>{
    const original=await h.read('SELECT attempt_token FROM serial_pilot_release_c_raw_ready_spent');
    assert.ok(original);
    await revokeReady();
    h.env.CF_VERSION_METADATA={id:observer};
    await issue('OBSERVE',readerGrant,observer,original.attempt_token);
  };
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const selection={roundId:round,cJobId:successorJobId,rawProofDigest:p.raw_proof_digest,
    operationToken:p.raw_operation_token,leaseToken:p.raw_lease_token,externalFenceDigest:fence};
  const run=(mode,env=h.env)=>transitionReleaseCRawReady(env,cJob,
    {...selection,grantDigest:mode==='DISPATCH'?writerGrant:readerGrant},mode);
  const metered=async mode=>{
    const budget=new InvocationBindingBudget({d1:50,queue:1});
    const result=await run(mode,{...h.env,DB:budget.wrapD1(h.env.DB)});
    return {result,budget:budget.snapshot()};
  };
  return {...h,positiveRaw:p,issue,revokeReady,chooseObserver,run,metered,writer,observer,writerGrant,readerGrant,readRawProof:h.history,
    beforeReady:await h.state(),paceBeforeReady:await h.pacing(),
    history:(grantDigest=writerGrant)=>readReleaseCRawReady(h.env,{...selection,grantDigest},h.env.CF_VERSION_METADATA.id)};
}

function interceptCRawReady(db,suffix,hook){
  return {
    prepare(sql){
      const statement=db.prepare(sql);
      if(!sql.startsWith(`INSERT INTO serial_pilot_release_c_raw_ready_${suffix}`))return statement;
      return {bind(...args){
        const target=statement.bind(...args);
        return {first:(...fields)=>hook(()=>target.first(...fields))};
      }};
    },
    batch:statements=>db.batch(statements),
  };
}

async function assertCRawReady(h,outcome){
  const cursor=await h.read('SELECT * FROM serial_pilot_release_c_raw_ready_cursor');
  assert.equal(outcome.outcome,'C_RAW_READY_RECORDED');
  assert.equal(outcome.nextStage,'DETAIL');
  assert.equal(cursor.raw_ready_digest,outcome.readyDigest);
  assert.equal(cursor.raw_ready_next_stage,'DETAIL');
  assert.equal(cursor.raw_preimage_digest,h.positiveRaw.raw_preimage_digest);
  assert.equal(cursor.raw_operation_token,h.positiveRaw.raw_operation_token);
  assert.equal(cursor.raw_lease_token,h.positiveRaw.raw_lease_token);
  assert.deepEqual(await h.state(),h.beforeReady);
  assert.deepEqual(await h.pacing(),h.paceBeforeReady);
  assert.equal((await h.read('SELECT state FROM stable_recovery_operations WHERE operation_token=?',cursor.raw_operation_token)).state,'ADMITTED');
  assert.equal(await h.read("SELECT entity_id FROM stable_projection_writes WHERE entity_id='exp_c' AND projection='DETAIL'"),null);
  assert.equal(h.queue.length,0);
}

test('protected C RAW READY rejects an unfenced chain before Google access or a notice attempt',async t=>{
  const h=await setupCRawReady(t),posts=h.posts(),reads=h.reads();
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production'});
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts);
  assert.equal(h.reads(),reads);
  assert.equal(await h.read('SELECT attempt_token FROM serial_pilot_release_c_raw_ready_attempts'),null);
});

test('release C RAW READY sends once and records only its exact DETAIL planning cursor',async t=>{
  const h=await setupCRawReady(t),posts=h.posts();
  await assert.rejects(h.issue('DISPATCH','c1'.repeat(32),h.replacement),/RAW READY grant unverified/);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  await h.chooseObserver();
  const carrier=h.raw.formula[h.positiveRaw.ledger_target_row-1],marker=carrier[25];
  h.atFinalCNotice(()=>{carrier[25]=null;});
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  carrier[25]=marker;
  assert.equal(await h.read('SELECT round_id FROM serial_pilot_release_c_raw_ready_results'),null);
  let lost=false;
  h.env.DB=interceptCRawReady(h.db,'results',async apply=>{
    assert.ok(await apply());
    lost=true;
    throw Error('synthetic committed RAW READY receipt lost');
  });
  const {result,budget}=await h.metered('OBSERVE');
  await assertCRawReady(h,result);
  assert.equal(lost,true);
  await h.revokeReady(h.readerGrant);
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const reads=h.reads();
  assert.deepEqual(await h.history(),{outcome:'C_RAW_READY_HISTORY',successorJobId,readyDigest:result.readyDigest,verifiedAt:result.verifiedAt});
  assert.deepEqual(await h.history(h.readerGrant),await h.history());
  assert.equal((await h.readRawProof()).proofDigest,h.positiveRaw.raw_proof_digest);
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts+1);
  t.diagnostic('C RAW READY OBSERVE D1='+budget.used.d1);
});

test('release C RAW READY holds on a partially applied physical pair',async t=>{
  const h=await setupCRawReady(t,{partial:true}),posts=h.posts();
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  await h.chooseObserver();
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  assert.equal(await h.read('SELECT round_id FROM serial_pilot_release_c_raw_ready_cursor'),null);
  assert.deepEqual(await h.state(),h.beforeReady);
  assert.equal(h.posts(),posts+1);
});

test('release C RAW READY consumes the original spend without posting after late withdrawal',async t=>{
  const h=await setupCRawReady(t),posts=h.posts();
  let spent=false;
  h.env.DB=interceptCRawReady(h.db,'spends',async apply=>{
    const original=await apply();
    spent=!!original;
    await h.revokeReady();
    return original;
  });
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(spent,true);
  assert.equal(h.posts(),posts);
  assert.ok(await h.read('SELECT round_id FROM serial_pilot_release_c_raw_ready_spends'));
  assert.equal(await h.read('SELECT round_id FROM serial_pilot_release_c_raw_ready_results'),null);
  assert.deepEqual(await h.state(),h.beforeReady);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts);
});

test('release C DETAIL admission installs an independently checked release schema',t=>{
  const h=releaseBFixture(t);
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_detail_admission_integrity').get()?.verified,1);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS count FROM serial_pilot_release_c_detail_plans').get().count,0);
});

const successorDetailItems=[['item_c_a','2025-01-02'],['item_c_z','2025-01-01'],['item_c_b','2025-01-02']];
const orderedSuccessorDetailIds=['item_c_z','item_c_a','item_c_b'];

async function setupCDetailAdmission(t,{detail,workerd=false,append=false,items=[],parked=false,seedAdmissionGrant=true}={}){
  const {admitReleaseCDetail,readReleaseCDetailAdmission,releaseCDetailAdmissionReaderDigest}=require('../dist/sheets/release-c-detail-admission.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  successorDetailFixtures.set(t,items);
  const h=await setupCRawReady(t,{detail,workerd,append,parked});
  const posts=h.posts();
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  await h.chooseObserver();
  await assertCRawReady(h,await h.run('OBSERVE'));
  await h.revokeReady(h.readerGrant);
  const prior=await h.read('SELECT * FROM serial_pilot_release_c_raw_ready_cursor');
  const before=await h.state(),previousPacing=await h.pacing();
  const version='9ab11c33-2222-4222-8222-222222222222',grant='ba'.repeat(32),fence=protectedCDailyFences.get(t)??'de'.repeat(32);
  const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  const moment=await h.read(`SELECT ${now} AS now`),remaining=previousPacing.last_admission_ms+75050-Date.parse(moment.now);
  if(workerd){
    if(items.length&&remaining>0)await new Promise(resolve=>setTimeout(resolve,remaining));
  }else if(items.length&&remaining>0){
    const clock=new DatabaseSync(':memory:'),at=new Date(Date.parse(moment.now)+remaining).toISOString();
    t.after(()=>clock.close());
    h.sql.function('strftime',{varargs:true},(...args)=>clock.prepare(
      `SELECT strftime(${args.map(()=>'?').join(',')}) AS value`).get(...args.map(value=>value==='now'?at:value)).value);
  }
  h.env.CF_VERSION_METADATA={id:version};
  h.env.ISSUE348_ROUND_C_DETAIL_ADMISSION_ENABLED='true';
  const issue=async(grantDigest=grant,workerVersion=version)=>h.db.prepare(`INSERT INTO serial_pilot_release_c_detail_admission_grants
    (grant_digest,round_id,c_job_id,ready_digest,raw_operation_token,raw_lease_token,worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'))`)
    .bind(grantDigest,round,successorJobId,prior.raw_ready_digest,prior.raw_operation_token,prior.raw_lease_token,
      workerVersion,await releaseCDetailAdmissionReaderDigest(email),fence).run();
  if(seedAdmissionGrant)await issue();
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const selection={roundId:round,cJobId:successorJobId,readyDigest:prior.raw_ready_digest,rawOperationToken:prior.raw_operation_token,
    rawLeaseToken:prior.raw_lease_token,grantDigest:grant,externalFenceDigest:fence};
  const run=(env=h.env)=>admitReleaseCDetail(env,cJob,selection);
  const metered=async()=>{
    const budget=new InvocationBindingBudget({d1:50,queue:1});
    const result=await run({...h.env,DB:budget.wrapD1(h.env.DB)});
    return {result,budget:budget.snapshot()};
  };
  const revokeDetail=()=>h.db.prepare(`UPDATE serial_pilot_release_c_detail_admission_grants SET revoked_at=${now} WHERE grant_digest=?`).bind(grant).run();
  return {...h,run,metered,issue,prior,before,previousPacing,grant,revokeDetail,readRawReady:h.history,
    history:()=>readReleaseCDetailAdmission(h.env,selection,h.env.CF_VERSION_METADATA.id)};
}

function interceptCDetailAdmission(db,hook){
  return {
    prepare(sql){
      const statement=db.prepare(sql);
      if(!sql.startsWith('INSERT INTO serial_pilot_release_c_detail_plans'))return statement;
      return {bind(...args){
        const target=statement.bind(...args);
        return {first:(...fields)=>hook(()=>target.first(...fields))};
      }};
    },
    batch:statements=>db.batch(statements),
  };
}

async function assertCDetailAdmission(h,result,ordered){
  const t=await h.read('SELECT * FROM serial_pilot_release_c_detail_transition');
  assert.ok(t);
  assert.equal(result.receiptDigest,t.receipt_digest);
  assert.equal(result.planDigest,t.plan_digest);
  assert.equal(result.itemCount,ordered.length);
  assert.deepEqual(JSON.parse(t.plan_json),ordered);
  assert.equal(t.raw_operation_token,h.prior.raw_operation_token);
  assert.equal(t.raw_lease_token,h.prior.raw_lease_token);
  assert.equal(t.c_epoch_id,h.prior.c_epoch_id);
  assert.equal(t.ready_digest,h.prior.raw_ready_digest);
  if(!ordered.length){
    assert.equal(result.outcome,'C_FINAL_CURSOR_RECORDED');
    assert.equal(result.nextStage,'FINAL');
    assert.equal(t.operation_token,null);
    assert.equal(t.lease_token,null);
    assert.deepEqual(await h.state(),h.before);
    assert.deepEqual(await h.pacing(),h.previousPacing);
    assert.ok(await h.read('SELECT round_id FROM serial_pilot_release_c_empty_detail_final_cursors'));
  }else{
    assert.equal(result.outcome,'C_DETAIL_ADMITTED');
    assert.equal(result.itemId,ordered[0]);
    assert.equal(t.stage_index,1);
    assert.equal(t.operation_token,result.operationToken);
    assert.equal(t.lease_token,result.leaseToken);
    const [jobState,claimState]=await h.state();
    assert.equal(jobState.attempt_count,3);
    assert.equal(jobState.lease_token,t.lease_token);
    assert.equal(claimState.operation_token,t.operation_token);
    assert.equal(claimState.notice_stamp,null);
    assert.equal(claimState.notice_identity,null);
    assert.equal((await h.read('SELECT state FROM stable_recovery_operations WHERE operation_token=?',t.raw_operation_token)).state,'VERIFIED');
    assert.equal((await h.read('SELECT state FROM stable_recovery_operations WHERE operation_token=?',t.operation_token)).state,'ADMITTED');
    assert.equal((await h.pacing()).total_admissions,h.previousPacing.total_admissions+1);
    assert.ok(await h.read('SELECT round_id FROM serial_pilot_release_c_detail_initial'));
    for(let i=0;i<ordered.length;i++){
      const item=await h.read('SELECT stage_index,item_id FROM serial_pilot_release_c_detail_order WHERE stage_index=?',i+1);
      assert.equal(item.stage_index,i+1);
      assert.equal(item.item_id,ordered[i]);
    }
  }
  assert.equal((await h.read('SELECT state FROM stable_recovery_epochs WHERE epoch_id=?',t.c_epoch_id)).state,'ARMED');
  assert.equal(await h.read("SELECT entity_id FROM stable_projection_writes WHERE entity_id='exp_c' AND projection='DETAIL'"),null);
  assert.equal(h.queue.length,0);
}

test('release C DETAIL admission records an empty FINAL cursor with the original RAW hold',async t=>{
  const h=await setupCDetailAdmission(t),posts=h.posts();
  const {result,budget}=await h.metered();
  await assertCDetailAdmission(h,result,[]);
  assert.equal(h.posts(),posts);
  t.diagnostic('C empty DETAIL D1='+budget.used.d1);
});

test('release C DETAIL admission seals canonical order and recovers only one winning lease',async t=>{
  const h=await setupCDetailAdmission(t,{items:successorDetailItems}),posts=h.posts();
  await assert.rejects(h.issue('a8'.repeat(32),h.replacement),/C DETAIL grant unverified/);
  await assert.rejects(h.db.prepare(`INSERT INTO serial_pilot_release_c_detail_plans
    (round_id,grant_digest,ready_digest,admission_token,plan_json,plan_digest,receipt_digest,operation_token,lease_token,
      pacing_limit,pacing_total_admissions,admitted_at,lease_until)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+15 minutes'))`)
    .bind(round,h.grant,h.prior.raw_ready_digest,crypto.randomUUID(),JSON.stringify([...orderedSuccessorDetailIds].reverse()),
      '9e'.repeat(32),'9f'.repeat(32),crypto.randomUUID(),crypto.randomUUID(),55,h.previousPacing.total_admissions+1).run(),
  /C DETAIL admission unverified/);
  let applied=0;
  h.env.DB=interceptCDetailAdmission(h.db,async apply=>{
    if(await apply())applied++;
    throw Error('synthetic committed first DETAIL reply lost');
  });
  const [a,b]=await Promise.all([h.metered(),h.metered()]);
  const won=[a,b].filter(entry=>entry.result.outcome==='C_DETAIL_ADMITTED');
  assert.equal(won.length,1);
  assert.equal(applied,1);
  const {result,budget}=won[0];
  await assertCDetailAdmission(h,result,orderedSuccessorDetailIds);
  await h.revokeDetail();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const reads=h.reads();
  const history=await h.history();
  assert.equal(history.receiptDigest,result.receiptDigest);
  assert.equal(history.outcome,'C_DETAIL_ADMISSION_HISTORY');
  assert.equal(history.operationToken,undefined);
  assert.equal((await h.readRawReady()).readyDigest,h.prior.raw_ready_digest);
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts);
  t.diagnostic('C nonempty DETAIL D1='+budget.used.d1);
});

test('release C DETAIL admission keeps the RAW hold on late READY, report, or source changes',async t=>{
  const h=await setupCDetailAdmission(t,{items:successorDetailItems}),posts=h.posts(),report=h.expenseClean.find(row=>row[1]==='exp_c');
  const amount=report[3];
  h.atFinalCNotice(()=>{report[3]=0;});
  assert.deepEqual(await h.run(),{outcome:'UNVERIFIED'});
  assert.equal(report[3],0);
  report[3]=amount;
  h.atFinalCNotice(()=>h.changeNoticeStamp('2025-01-01 01:00:00'));
  assert.deepEqual(await h.run(),{outcome:'UNVERIFIED'});
  h.changeNoticeStamp(h.prior.raw_ready_stamp);
  let reached=false;
  h.env.DB=interceptCDetailAdmission(h.db,async apply=>{
    reached=true;
    await h.db.prepare("UPDATE expense_document_items SET description='updated after read' WHERE item_id='item_c_z'").run();
    return apply();
  });
  assert.deepEqual(await h.run(),{outcome:'UNVERIFIED'});
  assert.equal(reached,true);
  assert.equal(await h.read('SELECT round_id FROM serial_pilot_release_c_detail_plans'),null);
  assert.deepEqual(await h.state(),h.before);
  assert.deepEqual(await h.pacing(),h.previousPacing);
  assert.equal(h.posts(),posts);
});

test('release C DETAIL PAUSE installs an independently checked release schema',t=>{
  const h=releaseBFixture(t);
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_detail_pause_integrity').get()?.verified,1);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS count FROM serial_pilot_release_c_detail_pause_attached').get().count,0);
});

async function setupCDetailPause(t,{detail,workerd=false,append=false,partial=false,items=successorDetailItems,parked=false}={}){
  const {transitionReleaseCDetailPause,readReleaseCDetailPause,releaseCDetailPauseReaderDigest}=require('../dist/sheets/release-c-detail-pause.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const h=await setupCDetailAdmission(t,{detail,workerd,append,items,parked});
  const admission=await h.run();
  await assertCDetailAdmission(h,admission,orderedSuccessorDetailIds.filter(id=>items.some(([item])=>item===id)));
  await h.revokeDetail();
  const p=await h.read('SELECT * FROM serial_pilot_release_c_detail_initial');
  const writer='8bc99c11-2222-4222-8222-222222222222',observer='8bc99c22-2222-4222-8222-222222222222';
  const writerGrant='d1'.repeat(32),readerGrant='d2'.repeat(32),fence=protectedCDailyFences.get(t)??'f3'.repeat(32);
  const sqlNow="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  const {stableNoticeTimestamp}=require('../dist/sheets/stable-edit-notice.js');
  if(workerd){
    if(stableNoticeTimestamp()===p.raw_ready_stamp)await new Promise(resolve=>setTimeout(resolve,1050-Date.now()%1000));
  }else{
    const at=await h.read(`SELECT ${sqlNow} AS now`),clock=new DatabaseSync(':memory:');
    const following=new Date(Date.parse(at.now)+1000).toISOString();
    t.after(()=>clock.close());
    h.sql.function('strftime',{varargs:true},(...args)=>clock.prepare(
      `SELECT strftime(${args.map(()=>'?').join(',')}) AS value`).get(...args.map(value=>value==='now'?following:value)).value);
    const stamp=await h.read("SELECT strftime('%Y-%m-%d %H:%M:%S','now','+7 hours') AS stamp");
    h.setFinalNoticeClock(stamp.stamp);
  }
  h.env.CF_VERSION_METADATA={id:writer};
  h.env.ISSUE348_ROUND_C_DETAIL_PAUSE_ENABLED='true';
  const issue=async(mode,grant,version,attempt=null,item=p.first_item_id)=>h.db.prepare(`INSERT INTO serial_pilot_release_c_detail_pause_grants
    (grant_digest,round_id,receipt_digest,plan_digest,operation_token,lease_token,stage_index,item_id,worker_version,reader_digest,
     external_fence_digest,mode,observer_attempt_token,approved_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,${sqlNow},strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'))`)
    .bind(grant,round,p.receipt_digest,p.plan_digest,p.operation_token,p.lease_token,1,item,version,
      await releaseCDetailPauseReaderDigest(email,mode),fence,mode,attempt).run();
  const revokePause=(grant=writerGrant)=>h.db.prepare(`UPDATE serial_pilot_release_c_detail_pause_grants SET revoked_at=${sqlNow} WHERE grant_digest=?`).bind(grant).run();
  await assert.rejects(issue('DISPATCH',writerGrant,writer,null,orderedSuccessorDetailIds[1]),/DETAIL PAUSE grant unverified/);
  await issue('DISPATCH',writerGrant,writer);
  h.configureClose({stage:'C_DETAIL_PAUSE',partial});
  const chooseObserver=async()=>{
    const original=await h.read('SELECT attempt_token FROM serial_pilot_release_c_detail_pause_spent');
    assert.ok(original);
    await revokePause();
    h.env.CF_VERSION_METADATA={id:observer};
    await issue('OBSERVE',readerGrant,observer,original.attempt_token);
  };
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const selection={roundId:round,cJobId:successorJobId,receiptDigest:p.receipt_digest,planDigest:p.plan_digest,
    operationToken:p.operation_token,leaseToken:p.lease_token,stageIndex:1,itemId:p.first_item_id,externalFenceDigest:fence};
  const run=(mode,overrides={},env=h.env)=>transitionReleaseCDetailPause(env,cJob,
    {...selection,grantDigest:mode==='DISPATCH'?writerGrant:readerGrant,...overrides},mode);
  const metered=async mode=>{
    const budget=new InvocationBindingBudget({d1:50,queue:1});
    const result=await run(mode,{},{...h.env,DB:budget.wrapD1(h.env.DB)});
    return {result,budget:budget.snapshot()};
  };
  return {...h,p,issue,revokePause,chooseObserver,run,metered,writerGrant,readerGrant,readCDetailAdmission:h.history,
    beforeDetailPause:await h.state(),paceBeforeDetailPause:await h.pacing(),
    history:(grantDigest=writerGrant)=>readReleaseCDetailPause(h.env,{...selection,grantDigest},h.env.CF_VERSION_METADATA.id)};
}

function interceptCDetailPause(db,suffix,hook){
  return {
    prepare(sql){
      const statement=db.prepare(sql);
      if(!sql.startsWith(`INSERT INTO serial_pilot_release_c_detail_pause_${suffix}`))return statement;
      return {bind(...args){
        const target=statement.bind(...args);
        return {first:(...fields)=>hook(()=>target.first(...fields))};
      }};
    },
    batch:statements=>db.batch(statements),
  };
}

async function assertCDetailPaused(h,result){
  assert.equal(result.outcome,'C_DETAIL_PAUSE_RECORDED');
  assert.equal(result.stage,'DETAIL');
  assert.equal(result.itemId,orderedSuccessorDetailIds[0]);
  assert.equal(result.stageIndex,1);
  const p=await h.read('SELECT * FROM serial_pilot_release_c_detail_pause_attached');
  assert.equal(p.detail_pause_digest,result.pauseDigest);
  assert.equal(p.operation_token,h.p.operation_token);
  assert.equal(p.lease_token,h.p.lease_token);
  assert.equal(p.plan_digest,h.p.plan_digest);
  const [job,claim,...other]=await h.state();
  assert.deepEqual(job,h.beforeDetailPause[0]);
  assert.deepEqual({...claim},{...h.beforeDetailPause[1],notice_stamp:p.detail_pause_stamp,
    notice_identity:p.origin_notice_identity,updated_at:p.detail_pause_verified_at});
  assert.deepEqual(other,h.beforeDetailPause.slice(2));
  assert.equal((await h.read('SELECT state FROM stable_recovery_operations WHERE operation_token=?',p.operation_token)).state,'ADMITTED');
  assert.deepEqual(await h.pacing(),h.paceBeforeDetailPause);
  assert.equal(await h.read("SELECT entity_id FROM stable_projection_writes WHERE entity_id='exp_c' AND projection='DETAIL'"),null);
  assert.equal(h.queue.length,0);
}

test('release C DETAIL PAUSE attaches only the first item after one lost notice reply',async t=>{
  const h=await setupCDetailPause(t),posts=h.posts(),reads=h.reads();
  assert.deepEqual(await h.run('DISPATCH',{itemId:orderedSuccessorDetailIds[1]}),{outcome:'RECONCILE'});
  assert.deepEqual(await h.run('DISPATCH',{stageIndex:2}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  const send=await h.metered('DISPATCH');
  assert.deepEqual(send.result,{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  await h.chooseObserver();
  const carrier=h.raw.formula[h.prior.ledger_target_row-1],marker=carrier[25];
  h.atFinalCNotice(()=>{carrier[25]=null;});
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  assert.equal(carrier[25],null);
  carrier[25]=marker;
  let lost=false;
  h.env.DB=interceptCDetailPause(h.db,'results',async apply=>{
    lost=!!await apply();
    throw Error('synthetic committed C DETAIL PAUSE reply lost');
  });
  const observed=await h.metered('OBSERVE');
  await assertCDetailPaused(h,observed.result);
  assert.equal(lost,true);
  await h.revokePause(h.readerGrant);
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const historyReads=h.reads();
  assert.equal((await h.history()).pauseDigest,observed.result.pauseDigest);
  assert.equal((await h.history(h.readerGrant)).pauseDigest,observed.result.pauseDigest);
  assert.equal((await h.readCDetailAdmission()).receiptDigest,h.p.receipt_digest);
  assert.equal(h.reads(),historyReads);
  assert.equal(h.posts(),posts+1);
  t.diagnostic('C DETAIL PAUSE D1 dispatch='+send.budget.used.d1+' observe='+observed.budget.used.d1);
});

test('release C DETAIL PAUSE leaves claim blank on a partial notice pair',async t=>{
  const h=await setupCDetailPause(t,{partial:true}),posts=h.posts();
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  await h.chooseObserver();
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  assert.deepEqual(await h.state(),h.beforeDetailPause);
  assert.equal(await h.read('SELECT operation_token FROM serial_pilot_release_c_detail_pause_results'),null);
  assert.equal(h.posts(),posts+1);
});

test('release C DETAIL PAUSE leaves the retained spend at zero POST after withdrawal',async t=>{
  const h=await setupCDetailPause(t),posts=h.posts();
  let spent=false;
  h.env.DB=interceptCDetailPause(h.db,'spends',async apply=>{
    const original=await apply();
    spent=!!original;
    await h.revokePause();
    return original;
  });
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(spent,true);
  assert.equal(h.posts(),posts);
  assert.ok(await h.read('SELECT operation_token FROM serial_pilot_release_c_detail_pause_spends'));
  assert.equal(await h.read('SELECT operation_token FROM serial_pilot_release_c_detail_pause_results'),null);
  assert.deepEqual(await h.state(),h.beforeDetailPause);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts);
});

test('release C DETAIL PAUSE denies an empty FINAL cursor without reading Sheets',async t=>{
  const h=await setupCDetailAdmission(t);
  const final=await h.run();
  await assertCDetailAdmission(h,final,[]);
  const p=await h.read('SELECT * FROM serial_pilot_release_c_empty_detail_final_cursors');
  const {transitionReleaseCDetailPause,releaseCDetailPauseReaderDigest}=require('../dist/sheets/release-c-detail-pause.js');
  const version='8bc99c11-2222-4222-8222-222222222222',grant='d1'.repeat(32),fence='f3'.repeat(32);
  h.env.CF_VERSION_METADATA={id:version};
  h.env.ISSUE348_ROUND_C_DETAIL_PAUSE_ENABLED='true';
  await assert.rejects(h.db.prepare(`INSERT INTO serial_pilot_release_c_detail_pause_grants
    (grant_digest,round_id,receipt_digest,plan_digest,operation_token,lease_token,stage_index,item_id,worker_version,reader_digest,
     external_fence_digest,mode,approved_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,'DISPATCH',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'))`)
    .bind(grant,round,p.receipt_digest,p.plan_digest,p.raw_operation_token,p.raw_lease_token,1,'item_synthetic',version,
      await releaseCDetailPauseReaderDigest(email,'DISPATCH'),fence).run(),/DETAIL PAUSE grant unverified/);
  const reads=h.reads(),posts=h.posts();
  assert.deepEqual(await transitionReleaseCDetailPause(h.env,{kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',
    entityVersion:1,traceId:'trace-c'},{roundId:round,cJobId:successorJobId,receiptDigest:p.receipt_digest,planDigest:p.plan_digest,
    operationToken:p.raw_operation_token,leaseToken:p.raw_lease_token,stageIndex:1,itemId:'item_synthetic',grantDigest:grant,
    externalFenceDigest:fence},'DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts);
  assert.deepEqual(await h.state(),h.before);
});

test('release C DETAIL ledger installs an independently checked release schema',t=>{
  const h=releaseBFixture(t);
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_detail_ledger_integrity').get()?.verified,1);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS count FROM serial_pilot_release_c_detail_ledger_spent').get().count,0);
});

async function setupCDetailLedger(t,{detail,workerd=false,append=false,detailAppend=false,items=successorDetailItems,parked=false,seedLedgerGrant=true}={}){
  const {dispatchReleaseCDetailLedger,readReleaseCDetailLedger,releaseCDetailLedgerWriterDigest}=require('../dist/sheets/release-c-detail-ledger.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const h=await setupCDetailPause(t,{detail,workerd,append,items,parked});
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  await h.chooseObserver();
  await assertCDetailPaused(h,await h.run('OBSERVE'));
  await h.revokePause(h.readerGrant);
  const p=await h.read('SELECT * FROM serial_pilot_release_c_detail_pause_attached');
  const writer='88883377-2222-4222-8222-222222222222',grant='57'.repeat(32),fence=protectedCDailyFences.get(t)??'f8'.repeat(32);
  const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  h.env.CF_VERSION_METADATA={id:writer};
  h.env.ISSUE348_ROUND_C_DETAIL_LEDGER_ENABLED='true';
  const issue=async(grantDigest=grant,version=writer,item=p.first_item_id)=>h.db.prepare(`INSERT INTO serial_pilot_release_c_detail_ledger_grants
    (grant_digest,round_id,receipt_digest,plan_digest,pause_digest,operation_token,lease_token,stage_index,item_id,worker_version,
     writer_digest,external_fence_digest,approved_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'))`)
    .bind(grantDigest,round,p.receipt_digest,p.plan_digest,p.detail_pause_digest,p.operation_token,p.lease_token,1,item,version,
      await releaseCDetailLedgerWriterDigest(email),fence).run();
  await assert.rejects(issue(grant,writer,orderedSuccessorDetailIds[1]),/DETAIL ledger grant unverified/);
  if(seedLedgerGrant)await issue();
  const revokeLedger=()=>h.db.prepare(`UPDATE serial_pilot_release_c_detail_ledger_grants SET revoked_at=${now} WHERE grant_digest=?`).bind(grant).run();
  h.configureClose({stage:'C_DETAIL_LEDGER'});
  if(detailAppend){
    h.detailGrid.formula.at(-1)[20]='owner fixed DETAIL';
    h.detailGrid.effective.at(-1)[20]='owner fixed DETAIL';
  }
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const selection={roundId:round,cJobId:successorJobId,receiptDigest:p.receipt_digest,planDigest:p.plan_digest,
    pauseDigest:p.detail_pause_digest,operationToken:p.operation_token,leaseToken:p.lease_token,stageIndex:1,
    itemId:p.first_item_id,grantDigest:grant,externalFenceDigest:fence};
  const run=(overrides={},env=h.env)=>dispatchReleaseCDetailLedger(env,cJob,{...selection,...overrides});
  const metered=async()=>{
    const budget=new InvocationBindingBudget({d1:50,queue:1});
    const result=await run({}, {...h.env,DB:budget.wrapD1(h.env.DB)});
    return {result,budget:budget.snapshot()};
  };
  return {...h,attached:p,writer,grant,issue,revokeLedger,run,metered,readDetailPause:h.history,beforeDetailLedger:await h.state(),
    paceBeforeDetailLedger:await h.pacing(),
    history:()=>readReleaseCDetailLedger(h.env,selection,h.env.CF_VERSION_METADATA.id)};
}

function interceptCDetailLedger(db,suffix,hook,prefix='serial_pilot_release_c_detail_ledger_'){
  return {
    prepare(sql){
      const statement=db.prepare(sql);
      if(!sql.startsWith(`INSERT INTO ${prefix}${suffix}`))return statement;
      return {bind(...args){
        const target=statement.bind(...args);
        return {first:(...fields)=>hook(()=>target.first(...fields))};
      }};
    },
    batch:statements=>db.batch(statements),
  };
}

async function assertCDetailLedgerRetained(h,spent){
  const d=await h.read(`SELECT ledger_state,operation_token,lease_token,stage_index,first_item_id,detail_pause_digest,ledger_target_row,
    ledger_write_mode,ledger_journal_rowid,ledger_marker_rowid,ledger_evidence_rowid,ledger_request_digest,ledger_entity_id
    FROM serial_pilot_release_c_detail_ledger_retained`);
  assert.ok(d);
  assert.equal(d.ledger_state,'IN_FLIGHT');
  assert.equal(d.operation_token,h.attached.operation_token);
  assert.equal(d.lease_token,h.attached.lease_token);
  assert.equal(d.stage_index,1);
  assert.equal(d.first_item_id,orderedSuccessorDetailIds[0]);
  assert.equal(d.ledger_entity_id,'exp_c|'+orderedSuccessorDetailIds[0]);
  assert.equal(d.detail_pause_digest,h.attached.detail_pause_digest);
  assert.ok(d.ledger_journal_rowid&&d.ledger_marker_rowid&&d.ledger_evidence_rowid);
  assert.equal(!!await h.read('SELECT ledger_dispatch_token FROM serial_pilot_release_c_detail_ledger_spent'),spent);
  assert.deepEqual(await h.state(),h.beforeDetailLedger);
  assert.deepEqual(await h.pacing(),h.paceBeforeDetailLedger);
  assert.equal((await h.read('SELECT state FROM stable_recovery_operations WHERE operation_token=?',d.operation_token)).state,'ADMITTED');
  assert.equal((await h.read("SELECT count(*) AS n FROM stable_projection_writes WHERE projection='DETAIL' AND entity_id LIKE 'exp_c|%'")).n,1);
  assert.equal(h.queue.length,0);
  return d;
}

test('release C DETAIL ledger sends only the first item and retains the journal after a lost provider reply',async t=>{
  const h=await setupCDetailLedger(t),posts=h.posts(),reads=h.reads();
  await assert.rejects(h.issue('59'.repeat(32),h.replacement),/DETAIL ledger grant unverified/);
  assert.deepEqual(await h.run({itemId:orderedSuccessorDetailIds[1]}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  const {result,budget}=await h.metered();
  assert.deepEqual(result,{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  const d=await assertCDetailLedgerRetained(h,true);
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  await h.revokeLedger();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const after=h.reads();
  assert.deepEqual(await h.history(),{outcome:'C_DETAIL_LEDGER_HISTORY',requestDigest:d.ledger_request_digest,evidence:'DISPATCH_RECORDED'});
  assert.equal((await h.readDetailPause()).pauseDigest,h.attached.detail_pause_digest);
  assert.equal(h.reads(),after);
  t.diagnostic('C DETAIL ledger D1 '+budget.used.d1);
});

test('release C DETAIL ledger keeps the spent intent without POST if the D1 spend reply is lost',async t=>{
  const h=await setupCDetailLedger(t),posts=h.posts();
  let stored=false;
  h.env.DB=interceptCDetailLedger(h.db,'spends',async apply=>{
    assert.ok(await apply());
    stored=true;
    throw Error('synthetic committed C DETAIL spend acknowledgement lost');
  });
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(stored,true);
  await assertCDetailLedgerRetained(h,true);
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts);
});

test('release C DETAIL ledger blocks late installed report drift after durable preparation',async t=>{
  const h=await setupCDetailLedger(t),posts=h.posts();
  let prepared=false;
  h.env.DB=interceptCDetailLedger(h.db,'preparations',async apply=>{
    const result=await apply();
    prepared=!!result;
    h.changeInstalledReportFormula('=SUM(9,9)');
    return result;
  });
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(prepared,true);
  await assertCDetailLedgerRetained(h,false);
  assert.equal(h.posts(),posts);
});

test('release C DETAIL ledger denies an empty FINAL cursor without reading Sheets',async t=>{
  const h=await setupCDetailAdmission(t);
  await assertCDetailAdmission(h,await h.run(),[]);
  const p=await h.read('SELECT * FROM serial_pilot_release_c_empty_detail_final_cursors');
  const {dispatchReleaseCDetailLedger,releaseCDetailLedgerWriterDigest}=require('../dist/sheets/release-c-detail-ledger.js');
  const writer='88883377-2222-4222-8222-222222222222',grant='57'.repeat(32),fence=protectedCDailyFences.get(t)??'f8'.repeat(32);
  h.env.CF_VERSION_METADATA={id:writer};
  h.env.ISSUE348_ROUND_C_DETAIL_LEDGER_ENABLED='true';
  await assert.rejects(h.db.prepare(`INSERT INTO serial_pilot_release_c_detail_ledger_grants
    (grant_digest,round_id,receipt_digest,plan_digest,pause_digest,operation_token,lease_token,stage_index,item_id,worker_version,
     writer_digest,external_fence_digest,approved_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'))`)
    .bind(grant,round,p.receipt_digest,p.plan_digest,p.raw_pause_digest,p.raw_operation_token,p.raw_lease_token,1,'item_synthetic',
      writer,await releaseCDetailLedgerWriterDigest(email),fence).run(),/DETAIL ledger grant unverified/);
  const reads=h.reads(),posts=h.posts();
  assert.deepEqual(await dispatchReleaseCDetailLedger(h.env,{kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',
    entityVersion:1,traceId:'trace-c'},{roundId:round,cJobId:successorJobId,receiptDigest:p.receipt_digest,planDigest:p.plan_digest,
    pauseDigest:p.raw_pause_digest,operationToken:p.raw_operation_token,leaseToken:p.raw_lease_token,stageIndex:1,itemId:'item_synthetic',
    grantDigest:grant,externalFenceDigest:fence}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts);
  assert.deepEqual(await h.state(),h.before);
});

test('release C DETAIL proof installs an independently checked release schema',t=>{
  const h=releaseBFixture(t);
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_detail_proof_integrity').get()?.verified,1);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM serial_pilot_release_c_detail_proof_positive').get().n,0);
});

async function setupCDetailProof(t,options={}){
  const {observeReleaseCDetailProof,readReleaseCDetailProof,releaseCDetailProofReaderDigest}=require('../dist/sheets/release-c-detail-proof.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const h=await setupCDetailLedger(t,options);
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  const p=await h.read(`SELECT ledger_prepare_token,ledger_dispatch_token,ledger_request_digest,ledger_journal_rowid,
    ledger_write_mode,ledger_target_row FROM serial_pilot_release_c_detail_ledger_spent`);
  assert.ok(p);
  const worker='88883377-3333-4333-8333-333333333333',grantDigest='5a'.repeat(32),externalFenceDigest=protectedCDailyFences.get(t)??'f9'.repeat(32);
  h.env.CF_VERSION_METADATA={id:worker};
  h.env.ISSUE348_ROUND_C_DETAIL_PROOF_ENABLED='true';
  const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  const a=h.attached,select={roundId:round,cJobId:successorJobId,receiptDigest:a.receipt_digest,planDigest:a.plan_digest,
    pauseDigest:a.detail_pause_digest,operationToken:a.operation_token,leaseToken:a.lease_token,stageIndex:1,itemId:a.first_item_id,
    prepareToken:p.ledger_prepare_token,dispatchToken:p.ledger_dispatch_token,requestDigest:p.ledger_request_digest,grantDigest,externalFenceDigest};
  const issue=async(grant=grantDigest,version=worker)=>h.db.prepare(`INSERT INTO serial_pilot_release_c_detail_proof_grants
    (grant_digest,round_id,operation_token,lease_token,stage_index,item_id,receipt_digest,plan_digest,pause_digest,prepare_token,
      dispatch_token,request_digest,worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'))`)
    .bind(grant,round,a.operation_token,a.lease_token,1,a.first_item_id,a.receipt_digest,a.plan_digest,a.detail_pause_digest,
      p.ledger_prepare_token,p.ledger_dispatch_token,p.ledger_request_digest,version,await releaseCDetailProofReaderDigest(email),externalFenceDigest).run();
  await assert.rejects(issue(),/DETAIL proof grant unverified/);
  if(options.seedProofGrant!==false){
    await h.revokeLedger();
    await issue();
  }
  const revoke=()=>h.db.prepare(`UPDATE serial_pilot_release_c_detail_proof_grants SET revoked_at=${now} WHERE grant_digest=?`).bind(grantDigest).run();
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const run=(overrides={},env=h.env)=>observeReleaseCDetailProof(env,cJob,{...select,...overrides});
  const metered=async()=>{
    const budget=new InvocationBindingBudget({d1:50,queue:1});
    const result=await run({}, {...h.env,DB:budget.wrapD1(h.env.DB)});
    return {result,budget:budget.snapshot()};
  };
  return {...h,spent:p,proofWorker:worker,issueProof:issue,revokeProof:revoke,runProof:run,meterProof:metered,
    proofHistory:()=>readReleaseCDetailProof(h.env,select,h.env.CF_VERSION_METADATA.id)};
}

async function assertCDetailProved(h,result){
  assert.equal(result.outcome,'C_DETAIL_VERIFIED');
  assert.equal(result.stageIndex,1);
  assert.equal(result.itemId,orderedSuccessorDetailIds[0]);
  assert.match(result.proofDigest,/^[0-9a-f]{64}$/);
  const stored=await h.read(`SELECT detail_proof_digest,detail_preimage_digest,ledger_state,ledger_journal_rowid,operation_token
    FROM serial_pilot_release_c_detail_proof_positive`);
  assert.equal(stored?.detail_proof_digest,result.proofDigest);
  assert.match(stored?.detail_preimage_digest,/^[0-9a-f]{64}$/);
  assert.equal(stored?.ledger_state,'VERIFIED');
  assert.equal(stored?.ledger_journal_rowid,h.spent.ledger_journal_rowid);
  assert.equal(stored?.operation_token,h.attached.operation_token);
  assert.equal((await h.read('SELECT state FROM stable_recovery_operations WHERE operation_token=?',stored.operation_token)).state,'ADMITTED');
  assert.deepEqual(await h.state(),h.beforeDetailLedger);
  assert.deepEqual(await h.pacing(),h.paceBeforeDetailLedger);
  assert.equal(h.queue.length,0);
}

for(const withDetail of [false,true]) test(`release C FINAL manifest reads all sealed journals (${withDetail?'one DETAIL':'empty DETAIL'})`,async t=>{
  const {readReleaseCFinalManifest}=require('../dist/sheets/release-c-final-manifest.js');
  const h=withDetail?await setupCDetailProof(t,{items:[successorDetailItems[1]]}):await setupCDetailAdmission(t);
  if(!withDetail) await assertCDetailAdmission(h,await h.run(),[]);
  const scope=await h.read(`SELECT p.round_id,p.spreadsheet_id,p.c_job_id,p.c_expense_id,p.c_source_revision,p.c_source_digest,
    p.receipt_digest,p.plan_digest,p.plan_json,c.continuous_sheet_id AS daily_sheet_id,c.continuous_sheet_name AS daily_sheet_name,
    c.raw_sheet_id,c.raw_sheet_name,c.detail_sheet_id,c.detail_sheet_name
    FROM serial_pilot_release_c_detail_transition p JOIN continuous_daily_cutovers c ON c.spreadsheet_id=p.spreadsheet_id
    WHERE p.round_id=?`,round);
  const before=h.posts();
  if(withDetail){
    assert.equal(await readReleaseCFinalManifest(h.db,scope),null);
    await assertCDetailProved(h,await h.runProof());
  }
  const result=await readReleaseCFinalManifest(h.db,scope);
  const entities=['exp_c','exp_c'];
  if(withDetail) entities.push('exp_c|item_c_z');
  assert.deepEqual(result?.projections.map(row=>row.entity_id),entities);
  assert.deepEqual(result.projections.map(row=>row.ordinal),withDetail?[0,1,2]:[0,1]);
  assert.equal(result.detailRows===null,!withDetail);
  assert.equal(await readReleaseCFinalManifest(h.db,{...scope,receipt_digest:'0'.repeat(64)}),null);
  assert.equal(h.posts(),before);
});

test('release C DETAIL proof verifies the first applied row, with no POST even if the exact D1 reply is lost',async t=>{
  const h=await setupCDetailProof(t),posts=h.posts();
  await assert.rejects(h.issueProof('5b'.repeat(32),h.replacement),/DETAIL proof grant unverified/);
  await assert.rejects(h.db.prepare("UPDATE stable_projection_writes SET state='VERIFIED' WHERE rowid=?")
    .bind(h.spent.ledger_journal_rowid).run(),/journal (?:fenced|retained)/);
  let stored=false;
  h.env.DB=interceptCDetailLedger(h.db,'proofs',async apply=>{
    assert.ok(await apply());
    stored=true;
    throw Error('synthetic committed C DETAIL proof acknowledgement lost');
  },'serial_pilot_release_c_detail_');
  const {result,budget}=await h.meterProof();
  assert.equal(stored,true);
  await assertCDetailProved(h,result);
  h.env.DB=h.db;
  await h.revokeProof();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const reads=h.reads();
  assert.equal((await h.proofHistory()).proofDigest,result.proofDigest);
  assert.equal((await h.readDetailPause()).pauseDigest,h.attached.detail_pause_digest);
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts);
  t.diagnostic('C DETAIL proof D1 '+budget.used.d1);
});


test('release C DETAIL proof holds the original journal after late carrier or report drift and denied settlement',async t=>{
  const h=await setupCDetailProof(t),posts=h.posts(),target=h.spent.ledger_target_row-1;
  const state=async()=>{
    const j=await h.read('SELECT state FROM stable_projection_writes WHERE rowid=?',h.spent.ledger_journal_rowid);
    assert.equal(j.state,'IN_FLIGHT');
    assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_detail_proofs')).n,0);
    assert.equal(h.posts(),posts);
    assert.deepEqual(await h.state(),h.beforeDetailLedger);
  };
  for(const drift of ['carrier','header','report','next-item']){
    let restore;
    h.atFinalCNotice(()=>{
      if(drift==='carrier'){
        const values=[h.detailGrid.formula[target][25],h.detailGrid.effective[target][25]];
        h.detailGrid.formula[target][25]=h.detailGrid.effective[target][25]='synthetic missing DETAIL carrier';
        restore=()=>{[h.detailGrid.formula[target][25],h.detailGrid.effective[target][25]]=values;};
      }else if(drift==='header'){
        h.changeCombinedDetailHeader('synthetic unrelated key');
        restore=()=>h.changeCombinedDetailHeader('Expense_ID');
      }else if(drift==='report'){
        h.changeInstalledReportFormula('=SUM(9,9)');
        restore=()=>h.changeInstalledReportFormula('=SUM(1,2)');
      }else{
        restore=h.addPrematureCDetail(orderedSuccessorDetailIds[1]);
      }
    });
    assert.deepEqual(await h.runProof(),{outcome:'RECONCILE'},drift);
    assert.equal(typeof restore,'function',drift);
    restore();
    await state();
  }
  let rejected=false;
  h.env.DB=interceptCDetailLedger(h.db,'proofs',async apply=>{
    await h.revokeProof();
    await assert.rejects(apply(),/DETAIL proof unverified/);
    rejected=true;
    throw Error('synthetic denied late DETAIL settlement');
  },'serial_pilot_release_c_detail_');
  assert.deepEqual(await h.runProof(),{outcome:'RECONCILE'});
  assert.equal(rejected,true);
  await state();
});

test('release C DETAIL READY installs an independently checked release schema',t=>{
  const h=releaseBFixture(t);
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_detail_ready_integrity').get()?.verified,1);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM serial_pilot_release_c_detail_ready_positive').get().n,0);
});

async function setupCDetailReady(t,{partial=false,...options}={}){
  const {transitionReleaseCDetailReady,readReleaseCDetailReady,releaseCDetailReadyReaderDigest}=require('../dist/sheets/release-c-detail-ready.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const h=await setupCDetailProof(t,options);
  const proof=await h.runProof();
  await assertCDetailProved(h,proof);
  await h.revokeProof();
  const a=h.attached;
  const writer='88883377-4444-4444-8444-444444444444',observer='88883377-5555-4555-8555-555555555555';
  const writerGrant='5c'.repeat(32),readerGrant='5d'.repeat(32),fence=protectedCDailyFences.get(t)??'fa'.repeat(32);
  const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  const {stableNoticeTimestamp}=require('../dist/sheets/stable-edit-notice.js');
  if(options.workerd){
    if(stableNoticeTimestamp()===a.detail_pause_stamp)await new Promise(resolve=>setTimeout(resolve,1050-Date.now()%1000));
  }else{
    const at=await h.read(`SELECT ${now} AS now`),clock=new DatabaseSync(':memory:');
    const following=new Date(Date.parse(at.now)+1000).toISOString();
    t.after(()=>clock.close());
    h.sql.function('strftime',{varargs:true},(...args)=>clock.prepare(
      `SELECT strftime(${args.map(()=>'?').join(',')}) AS value`).get(...args.map(value=>value==='now'?following:value)).value);
    h.setFinalNoticeClock((await h.read("SELECT strftime('%Y-%m-%d %H:%M:%S','now','+7 hours') AS stamp")).stamp);
  }
  h.env.CF_VERSION_METADATA={id:writer};
  h.env.ISSUE348_ROUND_C_DETAIL_READY_ENABLED='true';
  const issue=async(mode,grant,version,attempt=null,item=a.first_item_id)=>h.db.prepare(`INSERT INTO serial_pilot_release_c_detail_ready_grants
    (grant_digest,round_id,operation_token,lease_token,stage_index,item_id,receipt_digest,plan_digest,pause_digest,proof_digest,
      worker_version,reader_digest,external_fence_digest,mode,observer_attempt_token,approved_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'))`)
    .bind(grant,round,a.operation_token,a.lease_token,1,item,a.receipt_digest,a.plan_digest,a.detail_pause_digest,proof.proofDigest,
      version,await releaseCDetailReadyReaderDigest(email,mode),fence,mode,attempt).run();
  await assert.rejects(issue('DISPATCH',writerGrant,writer,null,orderedSuccessorDetailIds[1]),/DETAIL READY grant unverified/);
  await issue('DISPATCH',writerGrant,writer);
  const revoke=(grant=writerGrant)=>h.db.prepare(`UPDATE serial_pilot_release_c_detail_ready_grants
    SET revoked_at=${now} WHERE grant_digest=?`).bind(grant).run();
  const chooseObserver=async()=>{
    const original=await h.read('SELECT attempt_token FROM serial_pilot_release_c_detail_ready_spent');
    assert.ok(original);
    await assert.rejects(issue('OBSERVE',readerGrant,observer,original.attempt_token),/DETAIL READY grant unverified/);
    await revoke();
    h.env.CF_VERSION_METADATA={id:observer};
    await issue('OBSERVE',readerGrant,observer,original.attempt_token);
  };
  h.configureClose({stage:'C_DETAIL_READY',partial});
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const select={roundId:round,cJobId:successorJobId,receiptDigest:a.receipt_digest,planDigest:a.plan_digest,
    pauseDigest:a.detail_pause_digest,proofDigest:proof.proofDigest,operationToken:a.operation_token,leaseToken:a.lease_token,
    stageIndex:1,itemId:a.first_item_id,externalFenceDigest:fence};
  const run=(mode,overrides={},env=h.env)=>transitionReleaseCDetailReady(env,cJob,
    {...select,grantDigest:mode==='DISPATCH'?writerGrant:readerGrant,...overrides},mode);
  const metered=async mode=>{
    const budget=new InvocationBindingBudget({d1:50,queue:1});
    const result=await run(mode,{},{...h.env,DB:budget.wrapD1(h.env.DB)});
    return {result,budget:budget.snapshot()};
  };
  return {...h,detailProof:proof,writerGrant,readerGrant,revoke,chooseObserver,runReady:run,meterReady:metered,
    readyHistory:(grantDigest=readerGrant)=>readReleaseCDetailReady(h.env,{...select,grantDigest},h.env.CF_VERSION_METADATA.id)};
}

async function assertCDetailReadyRecorded(h,result){
  assert.equal(result.outcome,'C_DETAIL_READY_RECORDED');
  assert.equal(result.stage,'DETAIL');
  assert.equal(result.stageIndex,1);
  assert.equal(result.itemId,orderedSuccessorDetailIds[0]);
  assert.equal('nextStage' in result,false);
  const retained=await h.read(`SELECT detail_ready_digest,detail_proof_digest,operation_token,lease_token,stage_index,first_item_id
    FROM serial_pilot_release_c_detail_ready_positive`);
  assert.equal(retained?.detail_ready_digest,result.readyDigest);
  assert.equal(retained?.detail_proof_digest,h.detailProof.proofDigest);
  assert.equal(retained?.operation_token,h.attached.operation_token);
  assert.equal(retained?.lease_token,h.attached.lease_token);
  assert.equal(retained?.stage_index,1);
  assert.equal(retained?.first_item_id,orderedSuccessorDetailIds[0]);
  assert.deepEqual(await h.state(),h.beforeDetailLedger);
  assert.deepEqual(await h.pacing(),h.paceBeforeDetailLedger);
  assert.equal((await h.read('SELECT state FROM stable_projection_writes WHERE rowid=?',h.spent.ledger_journal_rowid)).state,'VERIFIED');
  assert.equal(h.queue.length,0);
}

test('release C DETAIL READY sends one pair and recovers the independently recorded original receipt',async t=>{
  const h=await setupCDetailReady(t),posts=h.posts(),reads=h.reads();
  assert.deepEqual(await h.runReady('DISPATCH',{itemId:orderedSuccessorDetailIds[1]}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  const sent=await h.meterReady('DISPATCH');
  assert.deepEqual(sent.result,{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  assert.deepEqual(await h.runReady('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  await h.chooseObserver();
  let recorded=false;
  h.env.DB=interceptCDetailLedger(h.db,'results',async apply=>{
    assert.ok(await apply());
    recorded=true;
    throw Error('synthetic committed C DETAIL READY receipt acknowledgement lost');
  },'serial_pilot_release_c_detail_ready_');
  const observed=await h.meterReady('OBSERVE');
  assert.equal(recorded,true);
  await assertCDetailReadyRecorded(h,observed.result);
  h.env.DB=h.db;
  await h.revoke(h.readerGrant);
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const after=h.reads();
  assert.equal((await h.readyHistory()).readyDigest,observed.result.readyDigest);
  assert.equal((await h.readyHistory(h.writerGrant)).readyDigest,observed.result.readyDigest);
  assert.equal((await h.proofHistory()).proofDigest,h.detailProof.proofDigest);
  assert.equal(h.reads(),after);
  assert.equal(h.posts(),posts+1);
  t.diagnostic('C DETAIL READY D1 '+sent.budget.used.d1+'/'+observed.budget.used.d1);
});

async function assertCDetailReadyHeld(h) {
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_detail_ready_results')).n,0);
  assert.equal((await h.read('SELECT state FROM stable_projection_writes WHERE rowid=?',h.spent.ledger_journal_rowid)).state,'VERIFIED');
  assert.deepEqual(await h.state(),h.beforeDetailLedger);
  assert.deepEqual(await h.pacing(),h.paceBeforeDetailLedger);
  assert.equal(h.queue.length,0);
}

test('release C DETAIL READY rejects a partial pair and late grouped DETAIL or report drift',async t=>{
  const h=await setupCDetailReady(t,{partial:true}),posts=h.posts();
  assert.deepEqual(await h.runReady('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  const attempt=await h.read('SELECT ready_stamp FROM serial_pilot_release_c_detail_ready_spent');
  await h.chooseObserver();
  assert.deepEqual(await h.runReady('OBSERVE'),{outcome:'RECONCILE'});
  await assertCDetailReadyHeld(h);
  h.changeNoticeStamp(attempt.ready_stamp);
  for(const kind of ['header','carrier']){
    const target=h.spent.ledger_target_row-1;
    let restore;
    h.atFinalCNotice(()=>{
      if(kind==='header'){
        h.changeCombinedDetailHeader('late incorrect header');
        restore=()=>h.changeCombinedDetailHeader('Expense_ID');
      }else{
        const before=h.detailGrid.formula[target][25];
        h.detailGrid.formula[target][25]='late changed DETAIL marker';
        restore=()=>{h.detailGrid.formula[target][25]=before;};
      }
    });
    assert.deepEqual(await h.runReady('OBSERVE'),{outcome:'RECONCILE'},kind);
    assert.equal(typeof restore,'function');
    restore();
    await assertCDetailReadyHeld(h);
  }
  assert.equal(h.posts(),posts+1);
  assert.deepEqual(await h.runReady('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
});

test('release C DETAIL READY retains a lost D1 spend without granting a POST or replay',async t=>{
  const h=await setupCDetailReady(t),posts=h.posts();
  let committed=false;
  h.env.DB=interceptCDetailLedger(h.db,'spends',async apply=>{
    assert.ok(await apply());
    committed=true;
    throw Error('synthetic committed C DETAIL READY spend acknowledgement lost');
  },'serial_pilot_release_c_detail_ready_');
  assert.deepEqual(await h.runReady('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(committed,true);
  h.env.DB=h.db;
  assert.deepEqual(await h.runReady('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts);
  await h.chooseObserver();
  assert.deepEqual(await h.runReady('OBSERVE'),{outcome:'RECONCILE'});
  await assertCDetailReadyHeld(h);
  assert.equal(h.posts(),posts);
});

test('release C DETAIL continuation installs an independently checked release schema',t=>{
  const h=releaseBFixture(t);
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_detail_continuation_integrity').get()?.verified,1);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM serial_pilot_release_c_detail_final_cursors').get().n,0);
});

async function setupCDetailContinuation(t,{single=false,prodProfile=false,items=successorDetailItems,...options}={}){
  const {continueReleaseCDetail,readReleaseCDetailContinuation,releaseCDetailContinuationReaderDigest}=
    require('../dist/sheets/release-c-detail-continuation.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const h=await setupCDetailReady(t,{...options,items:single?[successorDetailItems[1]]:items});
  const originalPosts=h.posts();
  assert.deepEqual(await h.runReady('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),originalPosts+1);
  await h.chooseObserver();
  const ready=await h.runReady('OBSERVE');
  await assertCDetailReadyRecorded(h,ready);
  await h.revoke(h.readerGrant);
  const before=await h.state(),pace=await h.pacing(),p=h.attached;
  const worker='88883377-6666-4666-8666-666666666666',grantDigest='5e'.repeat(32),externalFenceDigest=protectedCDailyFences.get(t)??'fb'.repeat(32);
  const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  if(!single){
    const observed=await h.read(`SELECT ${now} AS now`),remaining=pace.last_admission_ms+75050-Date.parse(observed.now);
    if(options.workerd){
      if(remaining>0)await new Promise(resolve=>setTimeout(resolve,remaining));
    }else if(remaining>0){
      const tdb=new DatabaseSync(':memory:'),at=new Date(Date.parse(observed.now)+remaining).toISOString();
      t.after(()=>tdb.close());
      h.sql.function('strftime',{varargs:true},(...args)=>tdb.prepare(
        `SELECT strftime(${args.map(()=>'?').join(',')}) AS value`).get(...args.map(value=>value==='now'?at:value)).value);
    }
  }
  if(prodProfile){
    h.env.STABLE_RECOVERY_GATE_ENABLED='false';
    h.env.MONTHLY_REPORT_OPERATOR_ENABLED='true';
  }
  h.env.CF_VERSION_METADATA={id:worker};
  h.env.ISSUE348_ROUND_C_DETAIL_CONTINUATION_ENABLED='true';
  const issue=async(grant=grantDigest,version=worker,item=p.first_item_id)=>h.db.prepare(`INSERT INTO serial_pilot_release_c_detail_continuation_grants
    (grant_digest,round_id,prior_operation_token,prior_lease_token,prior_stage_index,prior_item_id,prior_ready_digest,prior_proof_digest,
      receipt_digest,plan_digest,worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'))`)
    .bind(grant,round,p.operation_token,p.lease_token,1,item,ready.readyDigest,h.detailProof.proofDigest,p.receipt_digest,
      p.plan_digest,version,await releaseCDetailContinuationReaderDigest(email),externalFenceDigest).run();
  await assert.rejects(issue(grantDigest,worker,orderedSuccessorDetailIds[1]),/DETAIL continuation grant unverified/);
  if(!options.operatorContinuation)await issue();
  const revokeContinuation=()=>h.db.prepare(`UPDATE serial_pilot_release_c_detail_continuation_grants
    SET revoked_at=${now} WHERE grant_digest=?`).bind(grantDigest).run();
  const selected={roundId:round,cJobId:successorJobId,receiptDigest:p.receipt_digest,planDigest:p.plan_digest,
    priorReadyDigest:ready.readyDigest,priorProofDigest:h.detailProof.proofDigest,priorOperationToken:p.operation_token,
    priorLeaseToken:p.lease_token,priorStageIndex:1,priorItemId:p.first_item_id,grantDigest,externalFenceDigest};
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const run=(overrides={},env=h.env)=>continueReleaseCDetail(env,cJob,{...selected,...overrides});
  const metered=async()=>{
    const budget=new InvocationBindingBudget({d1:50,queue:1});
    const result=await run({}, {...h.env,DB:budget.wrapD1(h.env.DB)});
    return {result,budget:budget.snapshot()};
  };
  return {...h,ready,beforeContinuation:before,paceBeforeContinuation:pace,issueContinuation:issue,revokeContinuation,
    runContinuation:run,meterContinuation:metered,continuationHistory:()=>readReleaseCDetailContinuation(h.env,selected,h.env.CF_VERSION_METADATA.id)};
}

async function assertCDetailContinued(h,result,single){
  const d=await h.read(`SELECT disposition,next_stage_index,next_item_id,next_operation_token,next_lease_token,prior_operation_token,prior_lease_token,
    prior_ready_digest,prior_proof_digest,continuation_digest FROM serial_pilot_release_c_detail_continuation_receipts`);
  assert.equal(result.continuationDigest,d?.continuation_digest);
  assert.equal(d.prior_operation_token,h.attached.operation_token);
  assert.equal(d.prior_lease_token,h.attached.lease_token);
  assert.equal(d.prior_ready_digest,h.ready.readyDigest);
  assert.equal(d.prior_proof_digest,h.detailProof.proofDigest);
  assert.equal(h.queue.length,0);
  if(single){
    assert.equal(result.outcome,'C_DETAIL_FINAL_RECORDED');
    assert.equal(d.disposition,'FINAL');
    assert.equal(d.next_operation_token,null);
    const cursor=await h.read(`SELECT prior_operation_token,prior_lease_token,continuation_digest
      FROM serial_pilot_release_c_detail_final_cursors`);
    assert.equal(cursor?.continuation_digest,d.continuation_digest);
    assert.deepEqual(await h.state(),h.beforeContinuation);
    assert.deepEqual(await h.pacing(),h.paceBeforeContinuation);
  }else{
    assert.equal(result.outcome,'C_DETAIL_ADMITTED');
    assert.equal(d.disposition,'DETAIL');
    assert.equal(result.stageIndex,2);
    assert.equal(d.next_stage_index,2);
    assert.equal(d.next_item_id,orderedSuccessorDetailIds[1]);
    assert.equal(d.next_operation_token,result.operationToken);
    assert.equal(d.next_lease_token,result.leaseToken);
    assert.equal((await h.read('SELECT state FROM stable_recovery_operations WHERE operation_token=?',d.prior_operation_token)).state,'VERIFIED');
    assert.equal((await h.read('SELECT state FROM stable_recovery_operations WHERE operation_token=?',d.next_operation_token)).state,'ADMITTED');
    const [job,claim]=await h.state();
    assert.equal(job.status,'PROCESSING');
    assert.equal(job.attempt_count,4);
    assert.equal(job.lease_token,result.leaseToken);
    assert.equal(claim.operation_token,result.operationToken);
    assert.equal(claim.notice_stamp,null);
    assert.equal(claim.notice_identity,null);
    assert.equal((await h.pacing()).total_admissions,h.paceBeforeContinuation.total_admissions+1);
  }
  return d;
}

test('release C DETAIL continuation atomically admits only the next item and recovers the exact lost D1 reply',async t=>{
  const h=await setupCDetailContinuation(t),posts=h.posts();
  await assert.rejects(h.issueContinuation('5f'.repeat(32),h.replacement),/DETAIL continuation grant unverified/);
  assert.deepEqual(await h.runContinuation({priorItemId:orderedSuccessorDetailIds[1]}),{outcome:'RECONCILE'});
  let stored=false;
  h.env.DB=interceptCDetailLedger(h.db,'continuations',async apply=>{
    assert.ok(await apply());
    stored=true;
    throw Error('synthetic committed C DETAIL continuation acknowledgement lost');
  },'serial_pilot_release_c_detail_');
  const {result,budget}=await h.meterContinuation();
  assert.equal(stored,true);
  await assertCDetailContinued(h,result,false);
  h.env.DB=h.db;
  await assert.rejects(h.db.prepare("UPDATE stable_workbook_claims SET notice_stamp='synthetic stale PAUSE' WHERE operation_token=?")
    .bind(result.operationToken).run(),/next DETAIL claim fenced/);
  assert.deepEqual(await h.runContinuation(),{outcome:'RECONCILE'});
  await h.revokeContinuation();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const reads=h.reads();
  assert.equal((await h.continuationHistory()).continuationDigest,result.continuationDigest);
  assert.equal((await h.readyHistory()).readyDigest,h.ready.readyDigest);
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts);
  t.diagnostic('C DETAIL continuation next D1 '+budget.used.d1);
});

test('release C DETAIL continuation records FINAL only for the completed singleton after a fresh paired read',async t=>{
  const h=await setupCDetailContinuation(t,{single:true,prodProfile:true}),posts=h.posts(),reads=h.reads();
  assert.deepEqual(await h.runContinuation({priorLeaseToken:'88883377-7777-4777-8777-777777777777'}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  let restore;
  h.atFinalCNotice(()=>{restore=h.addPrematureCDetail('item_unplanned');});
  assert.deepEqual(await h.runContinuation(),{outcome:'RECONCILE'});
  assert.equal(typeof restore,'function');
  restore();
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_detail_continuations')).n,0);
  assert.deepEqual(await h.state(),h.beforeContinuation);
  const {result,budget}=await h.meterContinuation();
  await assertCDetailContinued(h,result,true);
  assert.equal(h.posts(),posts);
  t.diagnostic('C DETAIL continuation FINAL D1 '+budget.used.d1);
});

test('release C recurring DETAIL PAUSE installs an independently checked release schema',t=>{
  const h=releaseBFixture(t);
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_detail_recurring_pause_integrity').get()?.verified,1);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM serial_pilot_release_c_detail_recurring_pause_attached').get().n,0);
});

async function setupCRecurringDetailPause(t,{partial=false,admission,seedPauseGrant=true,...options}={}){
  const {transitionReleaseCRecurringDetailPause,readReleaseCRecurringDetailPause,releaseCRecurringDetailPauseReaderDigest}=
    require('../dist/sheets/release-c-detail-recurring-pause.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const h=admission??await setupCDetailContinuation(t,options);
  const next=admission?.next??await h.runContinuation();
  if(!admission){
    await assertCDetailContinued(h,next,false);
    await h.revokeContinuation();
  }
  const before=await h.state(),pace=await h.pacing(),old=h.attached;
  const writer='88883377-7777-4777-8777-777777777777',observer='88883377-8888-4888-8888-888888888888';
  const writerGrant=(admission?'72':'62').repeat(32),readerGrant=(admission?'73':'63').repeat(32),fence=protectedCDailyFences.get(t)??'fc'.repeat(32);
  const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  const {stableNoticeTimestamp}=require('../dist/sheets/stable-edit-notice.js');
  if(options.workerd){
    const ready=admission?{detail_ready_stamp:admission.priorReadyStamp}:
      await h.read('SELECT detail_ready_stamp FROM serial_pilot_release_c_detail_ready_positive');
    if(stableNoticeTimestamp()===ready.detail_ready_stamp)await new Promise(resolve=>setTimeout(resolve,1050-Date.now()%1000));
  }else{
    const at=await h.read(`SELECT ${now} AS now`),clock=new DatabaseSync(':memory:');
    const following=new Date(Date.parse(at.now)+1000).toISOString();
    t.after(()=>clock.close());
    h.sql.function('strftime',{varargs:true},(...args)=>clock.prepare(
      `SELECT strftime(${args.map(()=>'?').join(',')}) AS value`).get(...args.map(value=>value==='now'?following:value)).value);
    h.setFinalNoticeClock((await h.read("SELECT strftime('%Y-%m-%d %H:%M:%S','now','+7 hours') AS stamp")).stamp);
  }
  h.env.CF_VERSION_METADATA={id:writer};
  h.env.ISSUE348_ROUND_C_DETAIL_RECURRING_PAUSE_ENABLED='true';
  const issue=async(mode,grant,version,attempt=null,item=next.itemId)=>h.db.prepare(`INSERT INTO serial_pilot_release_c_detail_recurring_pause_grants
    (grant_digest,round_id,receipt_digest,plan_digest,continuation_digest,operation_token,lease_token,stage_index,item_id,
     worker_version,reader_digest,external_fence_digest,mode,observer_attempt_token,approved_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'))`)
    .bind(grant,round,old.receipt_digest,old.plan_digest,next.continuationDigest,next.operationToken,next.leaseToken,next.stageIndex,item,
      version,await releaseCRecurringDetailPauseReaderDigest(email,mode),fence,mode,attempt).run();
  await assert.rejects(issue('DISPATCH',writerGrant,writer,null,orderedSuccessorDetailIds[0]),/recurring DETAIL PAUSE grant unverified/);
  if(seedPauseGrant)await issue('DISPATCH',writerGrant,writer);
  const revoke=(grant=writerGrant)=>h.db.prepare(`UPDATE serial_pilot_release_c_detail_recurring_pause_grants SET revoked_at=${now}
    WHERE grant_digest=?`).bind(grant).run();
  const chooseObserver=async()=>{
    const original=await h.read('SELECT attempt_token FROM serial_pilot_release_c_detail_recurring_pause_spent WHERE operation_token=?',next.operationToken);
    assert.ok(original);
    await assert.rejects(issue('OBSERVE',readerGrant,observer,original.attempt_token),/recurring DETAIL PAUSE grant unverified/);
    await revoke();
    h.env.CF_VERSION_METADATA={id:observer};
    await issue('OBSERVE',readerGrant,observer,original.attempt_token);
  };
  h.configureClose({stage:'C_DETAIL_RECURRING_PAUSE',partial,operationToken:next.operationToken});
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const selected={roundId:round,cJobId:successorJobId,receiptDigest:old.receipt_digest,planDigest:old.plan_digest,
    continuationDigest:next.continuationDigest,operationToken:next.operationToken,leaseToken:next.leaseToken,
    stageIndex:next.stageIndex,itemId:next.itemId,externalFenceDigest:fence};
  const run=(mode,overrides={},env=h.env)=>transitionReleaseCRecurringDetailPause(env,cJob,
    {...selected,grantDigest:mode==='DISPATCH'?writerGrant:readerGrant,...overrides},mode);
  const metered=async mode=>{
    const budget=new InvocationBindingBudget({d1:50,queue:1});
    const result=await run(mode,{},{...h.env,DB:budget.wrapD1(h.env.DB)});
    return {result,budget:budget.snapshot()};
  };
  return {...h,next,beforeRecurringPause:before,paceBeforeRecurringPause:pace,writerGrant,readerGrant,revoke,chooseObserver,
    runRecurringPause:run,meterRecurringPause:metered,recurringPauseHistory:(grantDigest=readerGrant)=>
      readReleaseCRecurringDetailPause(h.env,{...selected,grantDigest},h.env.CF_VERSION_METADATA.id)};
}

async function assertCRecurringDetailPaused(h,result){
  assert.equal(result.outcome,'C_RECURRING_DETAIL_PAUSE_RECORDED');
  assert.equal(result.stageIndex,h.next.stageIndex);
  assert.equal(result.itemId,h.next.itemId);
  const p=await h.read(`SELECT detail_pause_digest,detail_pause_stamp,detail_pause_verified_at,operation_token,lease_token,continuation_digest
    FROM serial_pilot_release_c_detail_recurring_pause_attached WHERE operation_token=?`,h.next.operationToken);
  assert.equal(p?.detail_pause_digest,result.pauseDigest);
  assert.equal(p.operation_token,h.next.operationToken);
  assert.equal(p.lease_token,h.next.leaseToken);
  assert.equal(p.continuation_digest,h.next.continuationDigest);
  const [job,claim,...rest]=await h.state(),[oldJob,oldClaim,...oldRest]=h.beforeRecurringPause;
  assert.deepEqual(job,oldJob);
  assert.deepEqual({...claim},{...oldClaim,notice_stamp:p.detail_pause_stamp,notice_identity:h.attached.origin_notice_identity,updated_at:p.detail_pause_verified_at});
  assert.equal((await h.read("SELECT count(*) AS n FROM stable_projection_writes WHERE operation_token=?",h.next.operationToken)).n,0);
  assert.deepEqual(rest,oldRest);
  assert.deepEqual(await h.pacing(),h.paceBeforeRecurringPause);
  assert.equal(h.queue.length,0);
}

test('release C recurring DETAIL PAUSE attaches the exact second ordinal once after independent observation',async t=>{
  const h=await setupCRecurringDetailPause(t,{prodProfile:true}),posts=h.posts(),reads=h.reads();
  assert.deepEqual(await h.runRecurringPause('DISPATCH',{itemId:orderedSuccessorDetailIds[2]}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  const sent=await h.meterRecurringPause('DISPATCH');
  assert.deepEqual(sent.result,{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  assert.deepEqual(await h.runRecurringPause('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  await h.chooseObserver();
  let stored=false;
  h.env.DB=interceptCDetailLedger(h.db,'results',async apply=>{
    assert.ok(await apply());
    stored=true;
    throw Error('synthetic committed recurring C DETAIL PAUSE acknowledgment lost');
  },'serial_pilot_release_c_detail_recurring_pause_');
  const observed=await h.meterRecurringPause('OBSERVE');
  assert.equal(stored,true);
  await assertCRecurringDetailPaused(h,observed.result);
  h.env.DB=h.db;
  await h.revoke(h.readerGrant);
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const readback=h.reads();
  assert.equal((await h.recurringPauseHistory()).pauseDigest,observed.result.pauseDigest);
  assert.equal((await h.recurringPauseHistory(h.writerGrant)).pauseDigest,observed.result.pauseDigest);
  assert.equal((await h.readyHistory()).readyDigest,h.ready.readyDigest);
  assert.equal(h.reads(),readback);
  assert.equal(h.posts(),posts+1);
  t.diagnostic('C recurring DETAIL PAUSE D1 '+sent.budget.used.d1+'/'+observed.budget.used.d1);
});

async function assertCRecurringDetailPauseHeld(h) {
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_detail_recurring_pause_results')).n,0);
  assert.deepEqual(await h.state(),h.beforeRecurringPause);
  assert.deepEqual(await h.pacing(),h.paceBeforeRecurringPause);
  assert.equal(h.queue.length,0);
}

test('release C recurring DETAIL PAUSE rejects a partial pair and late completed-prefix drift',async t=>{
  const h=await setupCRecurringDetailPause(t,{partial:true}),posts=h.posts();
  assert.deepEqual(await h.runRecurringPause('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  const attempt=await h.read('SELECT pause_stamp FROM serial_pilot_release_c_detail_recurring_pause_spent');
  await h.chooseObserver();
  assert.deepEqual(await h.runRecurringPause('OBSERVE'),{outcome:'RECONCILE'});
  await assertCRecurringDetailPauseHeld(h);
  h.changeNoticeStamp(attempt.pause_stamp);
  let changed=false;
  h.atFinalCNotice(()=>{
    changed=true;
    h.detailGrid.formula[h.spent.ledger_target_row-1][25]='late damaged first DETAIL';
  });
  assert.deepEqual(await h.runRecurringPause('OBSERVE'),{outcome:'RECONCILE'});
  assert.equal(changed,true);
  await assertCRecurringDetailPauseHeld(h);
  assert.equal(h.posts(),posts+1);
});

test('release C recurring DETAIL PAUSE preserves a lost spend receipt with zero POST and no replay',async t=>{
  const h=await setupCRecurringDetailPause(t),posts=h.posts();
  let spent=false;
  h.env.DB=interceptCDetailLedger(h.db,'spends',async apply=>{
    assert.ok(await apply());
    spent=true;
    throw Error('synthetic committed recurring C NOTICE spend acknowledgment lost');
  },'serial_pilot_release_c_detail_recurring_pause_');
  assert.deepEqual(await h.runRecurringPause('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(spent,true);
  h.env.DB=h.db;
  assert.deepEqual(await h.runRecurringPause('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts);
  await h.chooseObserver();
  assert.deepEqual(await h.runRecurringPause('OBSERVE'),{outcome:'RECONCILE'});
  await assertCRecurringDetailPauseHeld(h);
  assert.equal(h.posts(),posts);
});


async function setupCRecurringDetailLedger(t,options={}){
  const h=await setupCRecurringDetailPause(t,{prodProfile:true,...options});
  await h.runRecurringPause('DISPATCH');
  await h.chooseObserver();
  await assertCRecurringDetailPaused(h,await h.runRecurringPause('OBSERVE'));
  await h.revoke(h.readerGrant);
  const p=await h.read(`SELECT receipt_digest,plan_digest,continuation_digest,detail_pause_digest,operation_token,lease_token,stage_index,item_id
    FROM serial_pilot_release_c_detail_recurring_pause_attached WHERE operation_token=?`,h.next.operationToken);
  const {dispatchReleaseCRecurringDetailLedger,observeReleaseCRecurringDetailLedger,readReleaseCRecurringDetailLedgerProof,
    releaseCRecurringDetailLedgerAuthorityDigest}=require('../dist/sheets/release-c-detail-recurring-ledger.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const writer='88883377-9999-4999-8999-999999999999',reader='88883377-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const writerGrant=(options.admission?'74':'64').repeat(32),readerGrant=(options.admission?'75':'65').repeat(32),fence=protectedCDailyFences.get(t)??'fd'.repeat(32);
  const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  const key={roundId:round,cJobId:successorJobId,receiptDigest:p.receipt_digest,planDigest:p.plan_digest,
    continuationDigest:p.continuation_digest,pauseDigest:p.detail_pause_digest,operationToken:p.operation_token,leaseToken:p.lease_token,
    stageIndex:p.stage_index,itemId:p.item_id,externalFenceDigest:fence};
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const issue=async(mode,grant,version,spent=null,item=key.itemId)=>h.db.prepare(`INSERT INTO serial_pilot_release_c_detail_recurring_ledger_grants
    (grant_digest,round_id,receipt_digest,plan_digest,continuation_digest,pause_digest,operation_token,lease_token,stage_index,item_id,
     worker_version,actor_digest,external_fence_digest,mode,observer_dispatch_token,approved_at,expires_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'))`)
    .bind(grant,round,key.receiptDigest,key.planDigest,key.continuationDigest,key.pauseDigest,key.operationToken,key.leaseToken,key.stageIndex,item,
      version,await releaseCRecurringDetailLedgerAuthorityDigest(email,mode),fence,mode,spent?.ledger_dispatch_token??null).run();
  const revoke=(grant=writerGrant)=>h.db.prepare(`UPDATE serial_pilot_release_c_detail_recurring_ledger_grants SET revoked_at=${now}
    WHERE grant_digest=?`).bind(grant).run();
  const chosen=await h.state();
  h.env.CF_VERSION_METADATA={id:writer};
  h.env.ISSUE348_ROUND_C_DETAIL_RECURRING_LEDGER_ENABLED='true';
  await assert.rejects(issue('DISPATCH',writerGrant,writer,null,orderedSuccessorDetailIds[0]),/recurring DETAIL ledger grant unverified/);
  if(options.seedRecurringLedgerGrant!==false)await issue('DISPATCH',writerGrant,writer);
  h.configureClose({stage:'C_DETAIL_RECURRING_LEDGER',operationToken:key.operationToken});
  const send=(env=h.env,overrides={})=>dispatchReleaseCRecurringDetailLedger(env,cJob,{...key,grantDigest:writerGrant,...overrides});
  const spent=()=>h.read(`SELECT ledger_prepare_token,ledger_dispatch_token,ledger_request_digest,ledger_state,operation_token,stage_index,item_id,
    ledger_entity_id,ledger_target_row,ledger_write_mode FROM serial_pilot_release_c_detail_recurring_ledger_spent WHERE operation_token=?`,key.operationToken);
  const choose=async()=>{
    const d=await spent();
    assert.ok(d);
    await assert.rejects(issue('OBSERVE',readerGrant,reader,d),/recurring DETAIL ledger grant unverified/);
    await revoke();
    h.env.CF_VERSION_METADATA={id:reader};
    await issue('OBSERVE',readerGrant,reader,d);
    return {...key,grantDigest:readerGrant,prepareToken:d.ledger_prepare_token,dispatchToken:d.ledger_dispatch_token,requestDigest:d.ledger_request_digest};
  };
  const observe=(selection,env=h.env)=>observeReleaseCRecurringDetailLedger(env,cJob,selection);
  const metered=async run=>{
    const budget=new InvocationBindingBudget({d1:50,queue:1});
    const result=await run({...h.env,DB:budget.wrapD1(h.env.DB)});
    return {result,budget:budget.snapshot()};
  };
  return {...h,chosen,issueRecurringLedger:issue,revokeBusiness:revoke,writerGrant,readerGrant,send,spent,choose,observe,metered,
    readLedgerProof:s=>readReleaseCRecurringDetailLedgerProof(h.env,s,h.env.CF_VERSION_METADATA.id)};
}

test('release C recurring DETAIL ledger sends and proves the next ordered business row exactly once',async t=>{
  const h=await setupCRecurringDetailLedger(t),posts=h.posts();
  const sent=await h.metered(h.send);
  assert.deepEqual(sent.result,{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  assert.equal((await h.spent()).ledger_state,'IN_FLIGHT');
  assert.deepEqual(await h.send(),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  const selection=await h.choose();
  let late=false;
  h.atFinalCNotice(()=>{
    late=true;
    h.changeCombinedDetailHeader('changed header');
  });
  assert.deepEqual(await h.observe(selection),{outcome:'RECONCILE'});
  assert.equal(late,true);
  assert.equal((await h.spent()).ledger_state,'IN_FLIGHT');
  h.changeCombinedDetailHeader('Expense_ID');
  h.env.DB=interceptCDetailLedger(h.db,'proofs',async apply=>{
    assert.ok(await apply());
    throw Error('synthetic committed recurring C DETAIL proof acknowledgment lost');
  },'serial_pilot_release_c_detail_recurring_ledger_');
  const observed=await h.metered(env=>h.observe(selection,env));
  assert.equal(observed.result.outcome,'C_RECURRING_DETAIL_LEDGER_VERIFIED');
  assert.equal(observed.result.itemId,orderedSuccessorDetailIds[1]);
  assert.equal(observed.result.stageIndex,2);
  assert.equal((await h.spent()).ledger_state,'VERIFIED');
  assert.deepEqual(await h.state(),h.chosen);
  h.env.DB=h.db;
  await h.revokeBusiness(h.readerGrant);
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const reads=h.reads();
  assert.equal((await h.readLedgerProof(selection)).proofDigest,observed.result.proofDigest);
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts+1);
  t.diagnostic('C recurring DETAIL ledger D1 '+sent.budget.used.d1+'/'+observed.budget.used.d1);
});


test('release C recurring DETAIL ledger keeps one spend after lost D1 reply with zero outbound write',async t=>{
  const h=await setupCRecurringDetailLedger(t),posts=h.posts();
  let committed=false;
  h.env.DB=interceptCDetailLedger(h.db,'spends',async apply=>{
    assert.ok(await apply());
    committed=true;
    throw Error('synthetic committed recurring C DETAIL spend acknowledgment lost');
  },'serial_pilot_release_c_detail_recurring_ledger_');
  assert.deepEqual(await h.send(),{outcome:'RECONCILE'});
  assert.equal(committed,true);
  h.env.DB=h.db;
  const original=await h.spent();
  assert.deepEqual(await h.send(),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts);
  const selection=await h.choose();
  assert.deepEqual(await h.observe(selection),{outcome:'RECONCILE'});
  assert.deepEqual(await h.spent(),original);
  assert.equal(original.ledger_state,'IN_FLIGHT');
  assert.deepEqual(await h.state(),h.chosen);
  assert.equal(h.posts(),posts);
});

test('release C recurring DETAIL ledger requires the installed canonical schema and an original spend',t=>{
  const h=releaseBFixture(t),ddl=h.sqlite.prepare(`SELECT sql FROM sqlite_schema WHERE name='serial_pilot_release_c_detail_recurring_ledger_proof_apply'`).get();
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_detail_recurring_ledger_integrity').get()?.verified,1);
  h.sqlite.exec('DROP TRIGGER serial_pilot_release_c_detail_recurring_ledger_proof_apply');
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_detail_recurring_ledger_integrity').get(),undefined);
  h.sqlite.exec(ddl.sql);
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_detail_recurring_ledger_integrity').get()?.verified,1);
  assert.equal(h.sqlite.prepare('SELECT operation_token FROM serial_pilot_release_c_detail_recurring_ledger_positive').get(),undefined);
});


test('release C recurring DETAIL ledger compiles live authority and catalogue separately on local Workerd',async t=>{
  const h=releaseBFixture(t),prefix='serial_pilot_release_c_detail_recurring_ledger_';
  const keys=h.sqlite.prepare(`SELECT name FROM pragma_table_info('${prefix}positive')`).all().map(row=>row.name);
  assert.ok(keys.length<100);
  assert.ok(!keys.some(name=>name.includes(':')));
  const db=await workerdFixture(t,h.sqlite);
  const [authority,catalogue,receipt]=await db.batch([
    db.prepare(`SELECT a.* FROM ${prefix}authority a WHERE a.spreadsheet_id=? AND a.ledger_worker=? AND a.ledger_actor=?
      AND a.c_expense_id=? AND a.c_trace_id=? AND a.notice_sheet_name=? AND a.daily_sheet_id=? AND a.daily_sheet_name=?
      AND a.raw_sheet_id=? AND a.raw_sheet_name=? AND a.detail_sheet_id=? AND a.detail_sheet_name=? AND a.round_id=? AND a.c_job_id=?
      AND a.receipt_digest=? AND a.plan_digest=? AND a.continuation_digest=? AND a.detail_pause_digest=? AND a.operation_token=?
      AND a.lease_token=? AND a.stage_index=? AND a.item_id=? AND a.ledger_grant_digest=? AND a.ledger_fence=? AND a.mode=?
      AND a.current_prepare_token IS NULL`).bind('book','none','none','exp_c','trace-c','none',0,'none',0,'none',0,'none',
        round,successorJobId,'none','none','none','none','none','none',2,'item_none','none','none','DISPATCH'),
    db.prepare(`SELECT verified FROM ${prefix}integrity`),
    db.prepare(`SELECT a.* FROM ${prefix}positive a WHERE a.operation_token=?`).bind('none'),
  ]);
  assert.deepEqual(authority.results,[]);
  assert.deepEqual(catalogue.results,[{verified:1}]);
  assert.deepEqual(receipt.results,[]);
});

async function setupThreeCDetailsForFinal(t,{workerd,prodProfile,parked=false}){
  fullDailyCarrierFixtures.add(t);
  successorDetailFixtures.set(t,successorDetailItems);
  const start=await setupCRecurringDetailHandoff(t,{workerd,prodProfile,parked});
  if(protectedCDailyFences.has(t))Object.assign(start.env,{APP_ENV:'production',RUNTIME_MODE:'production'});
  const posts=start.posts();
  const {result:next,budget}=await start.meterHandoff();
  await assertCRecurringDetailHandoff(start,next);
  assert.equal(start.posts(),posts);
  assert.ok(budget.used.d1<=49);
  const prior=await start.read(`SELECT detail_ready_stamp FROM serial_pilot_release_c_detail_recurring_ready_positive
    WHERE operation_token=?`,start.p.operation_token);
  assert.ok(prior);
  await start.revokeHandoff();
  return setupCRecurringDetailReady(t,{
    workerd,prodProfile,admission:{...start,next,priorReadyStamp:prior.detail_ready_stamp},
  });
}

async function setupCFinalAdmission(t,{withDetail=false,withRecurring=false,workerd=false,prodProfile=true,parked=false,operatorFinal=false,terminal}={}){
  const {admitReleaseCFinal,readReleaseCFinalAdmission,releaseCFinalAdmissionReaderDigest}=
    require('../dist/sheets/release-c-final-admission.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const h=terminal??(withRecurring===3
    ?await setupThreeCDetailsForFinal(t,{workerd,prodProfile,parked})
    :withRecurring
    ?await setupCRecurringDetailReady(t,{last:true,workerd,prodProfile,parked})
    :withDetail
    ?await setupCDetailContinuation(t,{single:true,append:true,detailAppend:true,workerd,prodProfile,parked})
    :await setupCDetailAdmission(t,{workerd,parked}));
  if(terminal){
    assert.equal(withRecurring,2);
    assert.equal((await h.read("SELECT count(*) AS n FROM serial_pilot_release_c_detail_recurring_ready_positive WHERE next_stage='FINAL'")).n,1);
  }else if(withRecurring){
    if(operatorFinal)Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production'});
    const posts=h.posts();
    const dispatch=await h.meterRecurringReady('DISPATCH');
    assert.deepEqual(dispatch.result,{outcome:'RECONCILE'});
    assert.equal(h.posts(),posts+1,'READY must reach Sheets before independent observation');
    assert.ok(dispatch.budget.used.d1<=49);
    await h.chooseReadyObserver();
    const observed=await h.meterRecurringReady('OBSERVE');
    if(operatorFinal)t.diagnostic('protected final recurring READY D1 '+dispatch.budget.used.d1+'/'+observed.budget.used.d1);
    await assertCRecurringDetailReady(h,observed.result,true);
    assert.ok(observed.budget.used.d1<=49);
    assert.equal(h.posts(),posts+1);
    await h.revokeReady(h.readyReaderGrant);
  }else if(withDetail){
    await assertCDetailContinued(h,await h.runContinuation(),true);
    await h.revokeContinuation();
  }else{
    await assertCDetailAdmission(h,await h.run(),[]);
    await h.revokeDetail();
  }
  if(prodProfile){
    h.env.STABLE_RECOVERY_GATE_ENABLED='false';
    h.env.MONTHLY_REPORT_OPERATOR_ENABLED='true';
  }
  const predecessor=withDetail||withRecurring?'DETAIL':'EMPTY_DETAIL';
  const view=withRecurring?'recurring_predecessor':withDetail?'detail_predecessor':'empty_predecessor';
  const scope=await h.read('SELECT * FROM serial_pilot_release_c_final_'+view+' WHERE round_id=?',round);
  assert.ok(scope,'the live C FINAL predecessor is present');
  const selection={roundId:round,cJobId:successorJobId,predecessor,cursorDigest:scope.cursor_digest,
    planDigest:scope.plan_digest,receiptDigest:scope.receipt_digest,operationToken:scope.operation_token,leaseToken:scope.lease_token,
    grantDigest:'8b'.repeat(32),externalFenceDigest:protectedCDailyFences.get(t)??'af'.repeat(32)};
  const version='3388bcda-8888-4888-8888-888888888888';
  h.env.CF_VERSION_METADATA={id:version};
  h.env.ISSUE348_ROUND_C_FINAL_ADMISSION_ENABLED='true';
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  const issue=async (cursor=selection.cursorDigest)=>h.db.prepare(`INSERT INTO serial_pilot_release_c_final_admission_grants
    (grant_digest,round_id,spreadsheet_id,c_job_id,predecessor,cursor_digest,plan_digest,receipt_digest,
      operation_token,lease_token,worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+40 seconds'))`)
    .bind(selection.grantDigest,round,scope.spreadsheet_id,successorJobId,predecessor,cursor,selection.planDigest,
      selection.receiptDigest,selection.operationToken,selection.leaseToken,version,await releaseCFinalAdmissionReaderDigest(email),
      selection.externalFenceDigest).run();
  if(!operatorFinal){
    await assert.rejects(issue('1'.repeat(64)),/release C FINAL .* predecessor unverified/);
    await issue();
  }
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const run=(overrides={},env=h.env)=>admitReleaseCFinal(env,cJob,{...selection,...overrides});
  const metered=async()=>{
    const budget=new InvocationBindingBudget({d1:50,queue:1});
    const result=await run({}, {...h.env,DB:budget.wrapD1(h.env.DB)});
    return {result,budget:budget.snapshot()};
  };
  return {...h,scope,issue,cJob,selection,metered,runFinal:run,
    history:overrides=>readReleaseCFinalAdmission(h.env,{...selection,...overrides},h.env.CF_VERSION_METADATA.id),
    revokeFinal:()=>h.db.prepare(`UPDATE serial_pilot_release_c_final_admission_grants SET revoked_at=${now}
      WHERE grant_digest=?`).bind(selection.grantDigest).run(),
  };
}

for(const workerd of [false,true])test(`release C FINAL independently proves two ordered DETAIL rows (${workerd?'Workerd':'SQLite'})`,async t=>{
  const h=await setupCFinalAdmission(t,{withRecurring:true,workerd});
  const before={state:await h.state(),pace:await h.pacing(),reads:h.reads(),posts:h.posts()};
  const prior=await h.read('SELECT detail_proof_digest FROM serial_pilot_release_c_detail_recurring_ready_projection_receipts');
  const row=h.detailGrid.formula.find(row=>String(row[25]).includes(orderedSuccessorDetailIds[1]));
  assert.ok(row);
  const retained=row[25];
  row[25]='synthetic drift in final ordered DETAIL';
  assert.deepEqual(await h.runFinal(),{outcome:'RECONCILE'});
  row[25]=retained;
  const {result,budget}=await h.metered();
  assert.equal(result.outcome,'C_FINAL_ADMITTED');
  assert.equal(result.itemCount,2);
  const record=await h.read('SELECT projection_manifest FROM serial_pilot_release_c_final_admissions WHERE round_id=?',round);
  const manifest=JSON.parse(record.projection_manifest);
  assert.deepEqual(manifest.map(entry=>[entry[0],entry[1],entry[2]]),[
    [0,'exp_c','DAILY'],[1,'exp_c','EXPENSE_RAW'],
    [2,'exp_c|'+orderedSuccessorDetailIds[0],'DETAIL'],[3,'exp_c|'+orderedSuccessorDetailIds[1],'DETAIL'],
  ]);
  assert.equal(manifest[3][18],prior.detail_proof_digest);
  assert.deepEqual(await h.state(),before.state);
  assert.deepEqual(await h.pacing(),before.pace);
  await h.revokeFinal();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  assert.deepEqual(await h.history(),result);
  assert.ok(h.reads()>before.reads);
  assert.equal(h.posts(),before.posts);
  t.diagnostic(`C FINAL two DETAIL D1 ${budget.used.d1} business POST 0`);
});

function loseCFinalAdmissionReply(db,observe){
  return {
    prepare(sql){
      const statement=db.prepare(sql);
      if(!sql.startsWith('INSERT INTO serial_pilot_release_c_final_admissions'))return statement;
      return {bind(...args){
        const target=statement.bind(...args);
        return {run:async()=>{
          const result=await target.run();
          assert.equal(result.meta.changes,1);
          observe();
          throw Error('synthetic C FINAL admission D1 reply lost');
        }};
      }};
    },
    batch:statements=>db.batch(statements),
  };
}

for(const withDetail of [false,true]){
  const caseName=withDetail?'singleton DETAIL':'empty DETAIL';
  for(const workerd of [false,true]) test(`release C FINAL admission independently verifies ${caseName} (${workerd?'Workerd':'SQLite'})`,async t=>{
    const h=await setupCFinalAdmission(t,{workerd,withDetail});
    const before={posts:h.posts(),reads:h.reads(),state:await h.state(),pace:await h.pacing()};
    assert.deepEqual(await h.runFinal({cursorDigest:'1'.repeat(64)}),{outcome:'RECONCILE'});
    assert.equal(h.reads(),before.reads);
    let lost=false;
    if(!workerd) h.env.DB=loseCFinalAdmissionReply(h.db,()=>{lost=true;});
    const {result,budget}=await h.metered();
    assert.equal(result.outcome,'C_FINAL_ADMITTED');
    if(!workerd)assert.equal(lost,true);
    h.env.DB=h.db;
    const row=await h.read('SELECT * FROM serial_pilot_release_c_final_admissions WHERE round_id=?',round);
    assert.equal(row.admission_digest,result.admissionDigest);
    assert.equal(row.admission_token,result.admissionToken);
    assert.equal(result.itemCount,withDetail?1:0);
    assert.equal(JSON.parse(row.projection_manifest).length,result.itemCount+2);
    const after=h.reads();
    assert.ok(after>before.reads);
    assert.deepEqual(await h.runFinal(),result);
    await h.revokeFinal();
    h.env.CF_VERSION_METADATA={id:h.replacement};
    assert.deepEqual(await h.history(),result);
    assert.deepEqual(await h.history({leaseToken:h.replacement}),{outcome:'RECONCILE'});
    assert.deepEqual(await h.state(),before.state);
    assert.deepEqual(await h.pacing(),before.pace);
    assert.equal(h.reads(),after);
    assert.equal(h.posts(),before.posts);
    assert.equal((await h.read('SELECT count(*) AS total FROM serial_pilot_release_c_final_admissions')).total,1);
    t.diagnostic('C FINAL admission D1 '+budget.used.d1+' GET '+(after-before.reads)+' POST 0');
  });
}

for(const [workerd,parked,withRecurring] of [[false,false,false],[true,false,false],[true,true,false],[true,false,3]])test(
  `release C FINAL notice independently closes after paired PAUSE and READY (${parked?'parked B / ':withRecurring?'three DETAIL / ':''}${workerd?'Workerd':'SQLite'})`,async t=>{
  const {transitionReleaseCFinalNotice,readReleaseCFinalNotice,releaseCFinalNoticeReaderDigest}=
    require('../dist/sheets/release-c-final-notice.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const {stableNoticeTimestamp}=require('../dist/sheets/stable-edit-notice.js');
  const h=await setupCFinalAdmission(t,{workerd,parked,withRecurring});
  const admission=await h.runFinal();
  assert.equal(admission.outcome,'C_FINAL_ADMITTED');
  if(withRecurring===3){
    assert.equal(admission.itemCount,3);
    const record=await h.read('SELECT projection_manifest FROM serial_pilot_release_c_final_admissions WHERE round_id=?',round);
    assert.deepEqual(JSON.parse(record.projection_manifest).slice(2).map(row=>row[1]),
      orderedSuccessorDetailIds.map(item=>'exp_c|'+item));
  }
  await h.revokeFinal();
  const writer='3388bcda-9999-4999-8999-999999999999',observer='3388bcda-7777-4777-8777-777777777777';
  const writerGrant='87'.repeat(32),readerGrant='88'.repeat(32),externalFenceDigest='89'.repeat(32);
  const stable={...h.selection,admissionToken:admission.admissionToken,admissionDigest:admission.admissionDigest};
  const exact={roundId:round,cJobId:successorJobId,admissionToken:stable.admissionToken,admissionDigest:stable.admissionDigest,
    operationToken:stable.operationToken,leaseToken:stable.leaseToken,phase:'PAUSE',externalFenceDigest};
  const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  const nextNoticeSecond=noticeClock(t,h,workerd);
  await nextNoticeSecond(h.scope.ready_stamp);
  h.env.CF_VERSION_METADATA={id:writer};
  h.env.ISSUE348_ROUND_C_FINAL_NOTICE_ENABLED='true';
  h.configureClose({stage:'C_FINAL_NOTICE'});
  const issue=async(mode,grant,version,attempt=null,phase='PAUSE')=>h.db.prepare(`INSERT INTO serial_pilot_release_c_final_notice_grants
    (grant_digest,round_id,admission_token,admission_digest,phase,mode,observer_attempt_token,worker_version,reader_digest,
      external_fence_digest,approved_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+40 seconds'))`)
    .bind(grant,round,exact.admissionToken,exact.admissionDigest,phase,mode,attempt,version,
      await releaseCFinalNoticeReaderDigest(email,phase,mode),externalFenceDigest).run();
  const revoke=grant=>h.db.prepare(`UPDATE serial_pilot_release_c_final_notice_grants SET revoked_at=${now} WHERE grant_digest=?`).bind(grant).run();
  const run=async(mode,phase='PAUSE',grantDigest=mode==='OBSERVE'?readerGrant:writerGrant)=>{
    const budget=new InvocationBindingBudget({d1:50,queue:1});
    const result=await transitionReleaseCFinalNotice({...h.env,DB:budget.wrapD1(h.env.DB)},h.cJob,{...exact,phase,grantDigest},mode);
    return {result,d1:budget.snapshot().used.d1};
  };
  await assert.rejects(issue('DISPATCH',writerGrant,writer,null,'READY'),/FINAL notice grant unverified/);
  await issue('DISPATCH',writerGrant,writer);
  const before={state:await h.state(),pace:await h.pacing(),posts:h.posts(),reads:h.reads()};
  const sent=await run('DISPATCH');
  assert.deepEqual(sent.result,{outcome:'RECONCILE'});
  assert.equal(h.posts(),before.posts+1);
  const original=await h.read('SELECT a.*,s.dispatch_token FROM serial_pilot_release_c_final_notice_attempts a JOIN serial_pilot_release_c_final_notice_spends s USING(attempt_token)');
  assert.ok(original?.dispatch_token);
  assert.equal(original.next_status,paused);
  assert.deepEqual((await run('DISPATCH')).result,{outcome:'RECONCILE'});
  assert.equal(h.posts(),before.posts+1);
  await assert.rejects(issue('OBSERVE',readerGrant,observer,original.attempt_token),/FINAL notice grant unverified/);
  await revoke(writerGrant);
  h.env.CF_VERSION_METADATA={id:observer};
  await issue('OBSERVE',readerGrant,observer,original.attempt_token);
  const read=await run('OBSERVE');
  assert.equal(read.result.outcome,'C_FINAL_NOTICE_OBSERVED');
  assert.equal(read.result.phase,'PAUSE');
  const result=await h.read('SELECT * FROM serial_pilot_release_c_final_notice_receipts WHERE round_id=?',round);
  assert.equal(result.observation_digest,read.result.observationDigest);
  assert.equal(result.attempt_token,original.attempt_token);
  assert.equal(result.dispatch_token,original.dispatch_token);
  assert.deepEqual(await h.state(),before.state);
  assert.deepEqual(await h.pacing(),before.pace);
  await revoke(readerGrant);
  h.env.CF_VERSION_METADATA={id:h.replacement};
  const after=h.reads();
  assert.deepEqual(await readReleaseCFinalNotice(h.env,{...exact,grantDigest:readerGrant},h.replacement),read.result);
  assert.equal(h.posts(),before.posts+1);
  assert.equal(h.reads(),after);
  t.diagnostic(`C FINAL PAUSE D1 ${sent.d1}/${read.d1} GET ${after-before.reads} POST 1/0`);

  const readyWriter='3388bcda-6666-4666-8666-666666666666',readyObserver='3388bcda-5555-4555-8555-555555555555';
  const readyWriterGrant='86'.repeat(32),readyReaderGrant='83'.repeat(32);
  await nextNoticeSecond(original.next_stamp);
  h.env.CF_VERSION_METADATA={id:readyWriter};
  h.configureClose({stage:'C_FINAL_NOTICE',phase:'READY'});
  await issue('DISPATCH',readyWriterGrant,readyWriter,null,'READY');
  const sentReady=await run('DISPATCH','READY',readyWriterGrant);
  assert.deepEqual(sentReady.result,{outcome:'RECONCILE'});
  assert.equal(h.posts(),before.posts+2);
  assert.deepEqual(await h.state(),before.state);
  const {default:workerEntry}=require('../dist/index.js');
  const deliver=async (queue,body=h.cJob)=>{
    let ack=0,retry=0;
    await workerEntry.queue({queue,messages:[{body,attempts:3,ack(){ack++;},retry(){retry++;}}]},h.env,{});
    return {ack,retry};
  };
  assert.deepEqual(await deliver('malipang-jobs'),{ack:0,retry:1});
  const ready=await h.read(`SELECT a.attempt_token,s.dispatch_token FROM serial_pilot_release_c_final_notice_attempts a
    JOIN serial_pilot_release_c_final_notice_spends s USING(attempt_token) WHERE a.phase='READY'`);
  assert.ok(ready?.dispatch_token);
  await revoke(readyWriterGrant);
  h.env.CF_VERSION_METADATA={id:readyObserver};
  await issue('OBSERVE',readyReaderGrant,readyObserver,ready.attempt_token,'READY');
  let lost=false;
  if(!workerd){
    h.env.DB={
      prepare(sql){
        const statement=h.db.prepare(sql);
        if(!sql.startsWith('INSERT INTO serial_pilot_release_c_final_notice_observations'))return statement;
        return {bind(...args){
          const target=statement.bind(...args);
          return {run:async()=>{
            const applied=await target.run();
            assert.equal(applied.meta.changes,1);
            lost=true;
            throw Error('synthetic C FINAL READY D1 reply lost');
          }};
        }};
      },
      batch:statements=>h.db.batch(statements),
    };
  }
  const confirmed=await run('OBSERVE','READY',readyReaderGrant);
  assert.equal(confirmed.result.outcome,'C_FINAL_NOTICE_OBSERVED');
  if(!workerd)assert.ok(lost);
  h.env.DB=h.db;
  const closed=await h.read('SELECT * FROM serial_pilot_release_c_final_closed WHERE round_id=?',round);
  assert.equal(closed.observation_digest,confirmed.result.observationDigest);
  assert.equal(closed.operation_token,exact.operationToken);
  assert.equal(closed.lease_token,exact.leaseToken);
  assert.equal(await h.read("SELECT * FROM stable_workbook_claims WHERE spreadsheet_id='book'"),null);
  assert.deepEqual(await h.pacing(),before.pace);
  const observedReads=h.reads();
  assert.deepEqual((await run('OBSERVE','READY',readyReaderGrant)).result,confirmed.result);
  await revoke(readyReaderGrant);
  h.env.CF_VERSION_METADATA={id:h.replacement};
  assert.deepEqual(await readReleaseCFinalNotice(h.env,{...exact,phase:'READY',grantDigest:readyReaderGrant},h.replacement),confirmed.result);
  assert.deepEqual(await deliver('malipang-jobs'),{ack:1,retry:0});
  assert.deepEqual(await deliver('malipang-jobs-dlq'),{ack:1,retry:0});
  assert.deepEqual(await deliver('malipang-jobs',{...h.cJob,traceId:'stale-c-delivery'}),{ack:0,retry:1});
  assert.deepEqual(await deliver('malipang-jobs',{...h.cJob,traceId:undefined}),{ack:0,retry:1});
  assert.equal(h.reads(),observedReads);
  assert.equal(h.posts(),before.posts+2);
  t.diagnostic(`C FINAL READY D1 ${sentReady.d1}/${confirmed.d1} GET ${observedReads-after} POST 1/0`);

  await verifyMixedRoundReplay(h,parked,readyObserver);
  if(parked){
    const {decodeAtomicDailyPayload}=require('../dist/sheets/atomic-daily-template.js');
    const {decodeLedgerCarrier}=require('../dist/sheets/atomic-expense-ledger-template.js');
    const watched=['exp_b','exp_c','exp_reconcile','exp_not_started'];
    const counts=expense=>[
      h.daily.formula.filter(row=>decodeAtomicDailyPayload(row[24])?.expenseId===expense).length,
      h.rawGrid.formula.filter(row=>decodeLedgerCarrier(row[25])?.expenseId===expense).length,
      h.detailGrid.formula.filter(row=>decodeLedgerCarrier(row[25])?.expenseId===expense).length,
    ];
    const journals=await h.db.prepare(`SELECT entity_id,projection,state FROM stable_projection_writes
      WHERE entity_type='EXPENSE' AND entity_id IN (?,?,?,?) ORDER BY entity_id,projection`).bind(...watched).all();
    assert.deepEqual(watched.map(counts),[[0,0,0],[1,1,0],[0,0,0],[0,0,0]]);
    assert.deepEqual(journals.results,[
      {entity_id:'exp_c',projection:'DAILY',state:'VERIFIED'},
      {entity_id:'exp_c',projection:'EXPENSE_RAW',state:'VERIFIED'},
    ]);
  }
  assert.equal(h.posts(),before.posts+2);
});

test('release C recurring DETAIL READY installs immutable cursor and projection receipt schema',t=>{
  const h=releaseBFixture(t),p='serial_pilot_release_c_detail_recurring_ready_';
  assert.equal(h.sqlite.prepare(`SELECT verified FROM ${p}integrity`).get()?.verified,1);
  assert.equal(h.sqlite.prepare(`SELECT operation_token FROM ${p}projection_receipts`).get(),undefined);
  assert.equal(h.sqlite.prepare(`SELECT operation_token FROM ${p}current`).get(),undefined);
});


async function setupCRecurringDetailReady(t,{last=false,partial=false,...options}={}){
  const items=last?successorDetailItems.slice(0,2):successorDetailItems;
  const h=await setupCRecurringDetailLedger(t,{...options,items});
  const firstPosts=h.posts();
  assert.deepEqual(await h.send(),{outcome:'RECONCILE'});
  assert.equal(h.posts(),firstPosts+1);
  const proofSelection=await h.choose();
  const proof=await h.observe(proofSelection);
  assert.equal(proof.outcome,'C_RECURRING_DETAIL_LEDGER_VERIFIED');
  await h.revokeBusiness(h.readerGrant);
  const {transitionReleaseCRecurringDetailReady,readReleaseCRecurringDetailReady,releaseCRecurringDetailReadyReaderDigest}=
    require('../dist/sheets/release-c-detail-recurring-ready.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const {stableNoticeTimestamp}=require('../dist/sheets/stable-edit-notice.js');
  const p=await h.read(`SELECT detail_pause_stamp,receipt_digest,plan_digest,continuation_digest,detail_pause_digest,operation_token,
    lease_token,stage_index,item_id,detail_proof_digest,detail_preimage_digest,ledger_journal_rowid,ledger_marker_rowid,ledger_evidence_rowid
    FROM serial_pilot_release_c_detail_recurring_ledger_positive WHERE operation_token=?`,h.next.operationToken);
  const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  if(options.workerd){
    if(stableNoticeTimestamp()===p.detail_pause_stamp)await new Promise(resolve=>setTimeout(resolve,1050-Date.now()%1000));
  }else{
    const at=await h.read(`SELECT ${now} AS now`),clock=new DatabaseSync(':memory:');
    const following=new Date(Date.parse(at.now)+1000).toISOString();
    t.after(()=>clock.close());
    h.sql.function('strftime',{varargs:true},(...args)=>clock.prepare(
      `SELECT strftime(${args.map(()=>'?').join(',')}) AS value`).get(...args.map(value=>value==='now'?following:value)).value);
    h.setFinalNoticeClock((await h.read("SELECT strftime('%Y-%m-%d %H:%M:%S','now','+7 hours') AS stamp")).stamp);
  }
  const writer='88883377-bbbb-4bbb-8bbb-bbbbbbbbbbbb',reader='88883377-cccc-4ccc-8ccc-cccccccccccc';
  const writerGrant=(options.admission?'76':'66').repeat(32),readerGrant=(options.admission?'77':'67').repeat(32),fence=protectedCDailyFences.get(t)??'fe'.repeat(32);
  const chosen={roundId:round,cJobId:successorJobId,receiptDigest:p.receipt_digest,planDigest:p.plan_digest,
    continuationDigest:p.continuation_digest,pauseDigest:p.detail_pause_digest,proofDigest:p.detail_proof_digest,operationToken:p.operation_token,
    leaseToken:p.lease_token,stageIndex:p.stage_index,itemId:p.item_id,externalFenceDigest:fence};
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const issue=async(mode,grant,version,attempt=null,item=chosen.itemId)=>h.db.prepare(`INSERT INTO serial_pilot_release_c_detail_recurring_ready_grants
    (grant_digest,round_id,receipt_digest,plan_digest,continuation_digest,pause_digest,proof_digest,operation_token,lease_token,stage_index,item_id,
     worker_version,reader_digest,external_fence_digest,mode,observer_attempt_token,approved_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'))`)
    .bind(grant,round,chosen.receiptDigest,chosen.planDigest,chosen.continuationDigest,chosen.pauseDigest,chosen.proofDigest,
      chosen.operationToken,chosen.leaseToken,chosen.stageIndex,item,version,await releaseCRecurringDetailReadyReaderDigest(email,mode),
      fence,mode,attempt).run();
  const revoke=(grant=writerGrant)=>h.db.prepare(`UPDATE serial_pilot_release_c_detail_recurring_ready_grants SET revoked_at=${now}
    WHERE grant_digest=?`).bind(grant).run();
  h.env.CF_VERSION_METADATA={id:writer};
  h.env.ISSUE348_ROUND_C_DETAIL_RECURRING_READY_ENABLED='true';
  await assert.rejects(issue('DISPATCH',writerGrant,writer,null,orderedSuccessorDetailIds[0]),/recurring DETAIL READY grant unverified/);
  await issue('DISPATCH',writerGrant,writer);
  const choose=async()=>{
    const spent=await h.read('SELECT attempt_token,ready_stamp FROM serial_pilot_release_c_detail_recurring_ready_spent WHERE operation_token=?',chosen.operationToken);
    if(!spent){
      const {loadCRecurringDetailReadyProofOrigin}=require('../dist/sheets/release-c-detail-recurring-ledger.js');
      const retained=await h.read('SELECT * FROM serial_pilot_release_c_detail_recurring_ledger_positive WHERE operation_token=?',chosen.operationToken);
      const origin=retained&&await loadCRecurringDetailReadyProofOrigin(h.db,'book',retained,true);
      const verified=origin&&(await h.db.prepare(origin.sql).bind(...origin.args).first())?.ok;
      const evidence=await h.read(`SELECT count(*) AS attempts,
          EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_authority) AS holder,
          EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_grants
            WHERE revoked_at IS NULL AND expires_at>${now}) AS unexpired
          FROM serial_pilot_release_c_detail_recurring_ready_attempts WHERE operation_token=?`,chosen.operationToken);
      t.diagnostic('Recurring READY did not spend '+JSON.stringify({...evidence,verified,
        proof:!!retained,fenceMatches:origin?.fence===fence,production:h.env.APP_ENV==='production',exhausted:retained?.item_count===chosen.stageIndex}));
    }
    assert.ok(spent);
    await assert.rejects(issue('OBSERVE',readerGrant,reader,spent.attempt_token),/recurring DETAIL READY grant unverified/);
    await revoke();
    h.env.CF_VERSION_METADATA={id:reader};
    await issue('OBSERVE',readerGrant,reader,spent.attempt_token);
    return spent;
  };
  h.configureClose({stage:'C_DETAIL_RECURRING_READY',partial,operationToken:chosen.operationToken});
  const run=(mode,env=h.env,overrides={})=>transitionReleaseCRecurringDetailReady(env,cJob,
    {...chosen,grantDigest:mode==='DISPATCH'?writerGrant:readerGrant,...overrides},mode);
  const metered=async mode=>{
    const budget=new InvocationBindingBudget({d1:50,queue:1});
    const result=await run(mode,{...h.env,DB:budget.wrapD1(h.env.DB)});
    return {result,budget:budget.snapshot()};
  };
  return {...h,beforeRecurringReady:await h.state(),proofSelection,p,runRecurringReady:run,meterRecurringReady:metered,chooseReadyObserver:choose,
    revokeReady:revoke,readyReaderGrant:readerGrant,readyWriterGrant:writerGrant,
    recurringReadyHistory:grantDigest=>readReleaseCRecurringDetailReady(h.env,{...chosen,grantDigest},h.env.CF_VERSION_METADATA.id)};
}

async function assertCRecurringDetailReady(h,result,last){
  assert.equal(result.outcome,'C_RECURRING_DETAIL_READY_RECORDED');
  assert.equal(result.stageIndex,h.next.stageIndex);
  assert.equal(result.itemId,h.next.itemId);
  assert.equal(result.nextStage,last?'FINAL':'DETAIL');
  assert.equal(result.nextStageIndex,last?null:h.next.stageIndex+1);
  assert.equal(result.nextItemId,last?null:orderedSuccessorDetailIds[h.next.stageIndex]);
  const manifest=await h.read('SELECT * FROM serial_pilot_release_c_detail_recurring_ready_projection_receipts WHERE operation_token=?',h.next.operationToken);
  assert.equal(manifest.detail_ready_digest,result.readyDigest);
  assert.equal(manifest.detail_proof_digest,h.p.detail_proof_digest);
  assert.equal(manifest.detail_preimage_digest,h.p.detail_preimage_digest);
  assert.equal(manifest.ledger_journal_rowid,h.p.ledger_journal_rowid);
  assert.equal(manifest.ledger_marker_rowid,h.p.ledger_marker_rowid);
  assert.equal(manifest.ledger_evidence_rowid,h.p.ledger_evidence_rowid);
  assert.equal(manifest.operation_token,h.p.operation_token);
  assert.equal(manifest.lease_token,h.p.lease_token);
  assert.equal((await h.read('SELECT detail_ready_digest FROM serial_pilot_release_c_detail_recurring_ready_current')).detail_ready_digest,result.readyDigest);
  assert.deepEqual(await h.state(),h.beforeRecurringReady);
  assert.equal(h.queue.length,0);
}

test('release C recurring DETAIL READY confirms the same pair and orders the next exact item after lost OK',async t=>{
  const h=await setupCRecurringDetailReady(t),posts=h.posts();
  const sent=await h.meterRecurringReady('DISPATCH');
  assert.deepEqual(sent.result,{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  await h.chooseReadyObserver();
  let late=false,restore;
  h.atFinalCNotice(()=>{
    late=true;
    const carrier=h.detailGrid.formula.find(row=>String(row[25]).includes('item_c_z'));
    const old=carrier[25];
    carrier[25]='synthetic missing earlier DETAIL';
    restore=()=>{carrier[25]=old;};
  });
  assert.deepEqual(await h.runRecurringReady('OBSERVE'),{outcome:'RECONCILE'});
  assert.ok(late);
  restore();
  assert.equal(await h.read('SELECT operation_token FROM serial_pilot_release_c_detail_recurring_ready_results'),null);
  h.env.DB=interceptCDetailLedger(h.db,'results',async apply=>{
    assert.ok(await apply());
    throw Error('synthetic committed recurring C DETAIL READY proof acknowledgment lost');
  },'serial_pilot_release_c_detail_recurring_ready_');
  const observed=await h.meterRecurringReady('OBSERVE');
  await assertCRecurringDetailReady(h,observed.result,false);
  h.env.DB=h.db;
  await h.revokeReady(h.readyReaderGrant);
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const reads=h.reads();
  assert.equal((await h.recurringReadyHistory(h.readyReaderGrant)).readyDigest,observed.result.readyDigest);
  assert.equal((await h.recurringReadyHistory(h.readyWriterGrant)).readyDigest,observed.result.readyDigest);
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts+1);
  t.diagnostic('C recurring DETAIL READY D1 '+sent.budget.used.d1+'/'+observed.budget.used.d1);
});

test('release C recurring DETAIL READY records FINAL for the exact exhausted two-item plan after a full observed pair',async t=>{
  const h=await setupCRecurringDetailReady(t,{last:true,partial:true}),posts=h.posts();
  assert.deepEqual(await h.runRecurringReady('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  const sent=await h.chooseReadyObserver();
  assert.deepEqual(await h.runRecurringReady('OBSERVE'),{outcome:'RECONCILE'});
  assert.equal(await h.read('SELECT operation_token FROM serial_pilot_release_c_detail_recurring_ready_projection_receipts'),null);
  assert.deepEqual(await h.state(),h.beforeRecurringReady);
  h.changeNoticeStamp(sent.ready_stamp);
  await assertCRecurringDetailReady(h,await h.runRecurringReady('OBSERVE'),true);
  assert.equal(h.posts(),posts+1);
});

test('release C recurring DETAIL READY does not send after a committed but unacknowledged D1 spend',async t=>{
  const h=await setupCRecurringDetailReady(t),posts=h.posts();
  let committed=false;
  h.env.DB=interceptCDetailLedger(h.db,'spends',async apply=>{
    assert.ok(await apply());
    committed=true;
    throw Error('synthetic committed recurring C DETAIL READY spend acknowledgment lost');
  },'serial_pilot_release_c_detail_recurring_ready_');
  assert.deepEqual(await h.runRecurringReady('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(committed,true);
  h.env.DB=h.db;
  assert.deepEqual(await h.runRecurringReady('DISPATCH'),{outcome:'RECONCILE'});
  await h.chooseReadyObserver();
  assert.deepEqual(await h.runRecurringReady('OBSERVE'),{outcome:'RECONCILE'});
  assert.equal(await h.read('SELECT operation_token FROM serial_pilot_release_c_detail_recurring_ready_results'),null);
  assert.deepEqual(await h.state(),h.beforeRecurringReady);
  assert.equal(h.posts(),posts);
});

test('release C recurring DETAIL handoff installs a bounded prefix and immutable next receipt',t=>{
  const {sqlite}=releaseBFixture(t);
  const prefix='serial_pilot_release_c_detail_recurring_continuation_';
  assert.equal(sqlite.prepare(`SELECT verified FROM ${prefix}integrity`).get()?.verified,1);
  assert.equal(sqlite.prepare(`SELECT operation_token FROM ${prefix}prefix`).get(),undefined);
  assert.equal(sqlite.prepare(`SELECT next_operation_token FROM ${prefix}receipts`).get(),undefined);
});

async function setupCRecurringDetailHandoff(t,options={}){
  const h=await setupCRecurringDetailReady(t,options);
  assert.deepEqual(await h.runRecurringReady('DISPATCH'),{outcome:'RECONCILE'});
  await h.chooseReadyObserver();
  const ready=await h.runRecurringReady('OBSERVE');
  await assertCRecurringDetailReady(h,ready,false);
  await h.revokeReady(h.readyReaderGrant);
  const before=await h.state(),pace=await h.pacing();
  const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  const observed=await h.read(`SELECT ${now} AS now`),remaining=pace.last_admission_ms+75050-Date.parse(observed.now);
  if(options.workerd){
    if(remaining>0)await new Promise(resolve=>setTimeout(resolve,remaining));
  }else if(remaining>0){
    const tdb=new DatabaseSync(':memory:'),at=new Date(Date.parse(observed.now)+remaining).toISOString();
    t.after(()=>tdb.close());
    h.sql.function('strftime',{varargs:true},(...args)=>tdb.prepare(
      `SELECT strftime(${args.map(()=>'?').join(',')}) AS value`).get(...args.map(value=>value==='now'?at:value)).value);
    h.setFinalNoticeClock((await h.read("SELECT strftime('%Y-%m-%d %H:%M:%S','now','+7 hours') AS stamp")).stamp);
  }
  const {continueReleaseCRecurringDetail,readReleaseCRecurringDetailContinuation,releaseCRecurringDetailContinuationReaderDigest}=
    require('../dist/sheets/release-c-detail-recurring-continuation.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const version='88883377-dddd-4ddd-8ddd-dddddddddddd',grantDigest='78'.repeat(32),externalFenceDigest=protectedCDailyFences.get(t)??'ff'.repeat(32);
  h.env.CF_VERSION_METADATA={id:version};
  h.env.ISSUE348_ROUND_C_DETAIL_RECURRING_CONTINUATION_ENABLED='true';
  const selection={roundId:round,cJobId:successorJobId,receiptDigest:h.p.receipt_digest,planDigest:h.p.plan_digest,
    continuationDigest:h.p.continuation_digest,priorOperationToken:h.p.operation_token,priorLeaseToken:h.p.lease_token,
    priorStageIndex:h.p.stage_index,priorItemId:h.p.item_id,priorReadyDigest:ready.readyDigest,priorProofDigest:h.p.detail_proof_digest,
    grantDigest,externalFenceDigest};
  const issue=async(item=selection.priorItemId)=>h.db.prepare(`INSERT INTO serial_pilot_release_c_detail_recurring_continuation_grants
    (grant_digest,round_id,prior_operation_token,prior_lease_token,prior_stage_index,prior_item_id,prior_ready_digest,prior_proof_digest,
    receipt_digest,plan_digest,root_continuation_digest,worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'))`)
    .bind(selection.grantDigest,round,selection.priorOperationToken,selection.priorLeaseToken,selection.priorStageIndex,item,selection.priorReadyDigest,
      selection.priorProofDigest,selection.receiptDigest,selection.planDigest,selection.continuationDigest,version,
      await releaseCRecurringDetailContinuationReaderDigest(email),externalFenceDigest).run();
  await assert.rejects(issue(orderedSuccessorDetailIds[2]),/recurring DETAIL continuation grant unverified/);
  if(options.seedHandoffGrant!==false)await issue();
  const revoke=()=>h.db.prepare(`UPDATE serial_pilot_release_c_detail_recurring_continuation_grants SET revoked_at=${now}
    WHERE grant_digest=?`).bind(selection.grantDigest).run();
  const job={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const run=(overrides={},env=h.env)=>continueReleaseCRecurringDetail(env,job,{...selection,...overrides});
  const metered=async()=>{
    const budget=new InvocationBindingBudget({d1:50,queue:1});
    const result=await run({},{...h.env,DB:budget.wrapD1(h.env.DB)});
    return {result,budget:budget.snapshot()};
  };
  return {...h,beforeHandoff:before,paceBeforeHandoff:pace,ready,runHandoff:run,meterHandoff:metered,revokeHandoff:revoke,
    replaceHandoffGrant:async()=>{selection.grantDigest='79'.repeat(32);await issue();},
    handoffHistory:()=>readReleaseCRecurringDetailContinuation(h.env,selection,h.env.CF_VERSION_METADATA.id)};
}

async function assertCRecurringDetailHandoff(h,next){
  assert.equal(next.outcome,'C_RECURRING_DETAIL_ADMITTED');
  assert.equal(next.stageIndex,3);
  assert.equal(next.itemId,orderedSuccessorDetailIds[2]);
  assert.equal(next.continuationDigest,h.p.continuation_digest);
  assert.notEqual(next.handoffDigest,next.continuationDigest);
  const [job,claim]=await h.state();
  assert.equal(job.lease_token,next.leaseToken);
  assert.equal(job.attempt_count,5);
  assert.equal(claim.operation_token,next.operationToken);
  assert.equal(claim.notice_stamp,null);
  const pause=await h.read(`SELECT stage_index,prior_stage_index,continuation_digest FROM serial_pilot_release_c_detail_recurring_pause_pending
    WHERE operation_token=?`,next.operationToken);
  assert.deepEqual({...pause},{stage_index:3,prior_stage_index:2,continuation_digest:next.continuationDigest});
  const states=await h.read(`SELECT
    (SELECT state FROM stable_recovery_operations WHERE operation_token=?) AS prior_state,
    (SELECT state FROM stable_recovery_operations WHERE operation_token=?) AS next_state`,h.p.operation_token,next.operationToken);
  assert.deepEqual({...states},{prior_state:'VERIFIED',next_state:'ADMITTED'});
  assert.equal((await h.pacing()).total_admissions,h.paceBeforeHandoff.total_admissions+1);
  assert.equal(h.queue.length,0);
}

test('release C recurring DETAIL handoff recovers one admitted third lease and keeps the earlier checkpoints readable',async t=>{
  const h=await setupCRecurringDetailHandoff(t),posts=h.posts();
  assert.deepEqual(await h.runHandoff({priorItemId:orderedSuccessorDetailIds[0]}),{outcome:'RECONCILE'});
  const beforeRead=h.reads();
  await h.revokeHandoff();
  assert.deepEqual(await h.runHandoff(),{outcome:'RECONCILE'});
  assert.deepEqual(await h.runHandoff({priorStageIndex:500}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),beforeRead);
  await h.replaceHandoffGrant();
  let committed=false;
  const src=h.db;
  h.env.DB={prepare(sql){
    const statement=src.prepare(sql);
    if(!sql.startsWith('INSERT INTO serial_pilot_release_c_detail_recurring_continuations'))return statement;
    return {bind(...args){return {first:async()=>{
      assert.ok(await statement.bind(...args).first());
      committed=true;
      throw Error('synthetic committed C recurring DETAIL handoff reply lost');
    }};}};
  },batch:statements=>src.batch(statements)};
  const advanced=await h.meterHandoff();
  assert.equal(committed,true);
  await assertCRecurringDetailHandoff(h,advanced.result);
  h.env.DB=h.db;
  assert.deepEqual(await h.runHandoff(),{outcome:'RECONCILE'});
  await h.revokeHandoff();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const reads=h.reads();
  assert.equal((await h.handoffHistory()).handoffDigest,advanced.result.handoffDigest);
  assert.equal((await h.recurringReadyHistory(h.readyReaderGrant)).readyDigest,h.ready.readyDigest);
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts);
  t.diagnostic('C recurring DETAIL handoff D1 '+advanced.budget.used.d1);
});

test('release C recurring DETAIL handoff keeps the expanded PAUSE authority compilable in Workerd',async t=>{
  const h=releaseBFixture(t),db=await workerdFixture(t,h.sqlite);
  const [scope,catalogue]=await db.batch([
    db.prepare("SELECT a.* FROM serial_pilot_release_c_detail_recurring_pause_authority a WHERE a.operation_token=? AND a.mode='DISPATCH'").bind('none'),
    db.prepare("SELECT verified FROM serial_pilot_release_c_detail_recurring_pause_integrity"),
  ]);
  assert.deepEqual(scope.results,[]);
  assert.deepEqual(catalogue.results,[{verified:1}]);
});

test('scoped C RAW admission parked native race and ACK loss',async t=>{
  protectedCDailyFences.set(t,'af'.repeat(32));
  const h=await setupCRawAdmission(t,{workerd:true,parked:true,seedGrant:false});
  const {runCRawAdmission}=await import('../scripts/prod-issue348-c-raw-admission.mjs');
  const {releaseCRawAdmissionReaderDigest,readReleaseCRawAdmission}=require('../dist/sheets/release-c-raw-admission.js');
  const hash=x=>createHash('sha256').update(x).digest('hex');
  const p=h.ready,posts=h.posts(),reads=h.reads(),version=h.env.CF_VERSION_METADATA.id;
  assert.equal(p.close_token,null);
  assert.equal(await h.read('SELECT round_id FROM issue348_b_daily_dispatch_approval_uses'),null);
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',ISSUE348_ROUND_READ_ENABLED:'true'});
  const {handleAdmin}=require('../dist/admin/handler.js');
  const auth='synthetic-private-token-'.repeat(3);
  Object.assign(h.env,{ADMIN_TOKEN:auth,ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_ORIGIN_ENABLED:'true'});
  let requests=0,committed=0,winner,selectionUsed;
  const db={prepare:h.db.prepare.bind(h.db),batch:async args=>{
    const responses=await h.db.batch(args);
    if(args.length===3&&responses[2].results?.[0]?.receipt_digest){
      committed++;
      throw Error('synthetic D1 acknowledgement loss');
    }
    return responses;
  }};
  const ctx={sha:hash('main'),version,databaseId:'test',backupCreatedAt:Date.now(),
    env:{ORIGIN_FINGERPRINT:p.incident_fingerprint,ORIGIN_FENCE_SHA256:p.c_ready_observer_fence,ORIGIN_WRITER_SHA256:hash(email),
      ROUND_C_DAILY_READY_SHA256:p.c_ready_digest,ROUND_ID_SHA256:hash(round),EXPECTED_WORKER_VERSION_SHA256:hash(version)},
    d1:async(sql,args=[])=>{return (await h.db.prepare(sql).bind(...args.map(String)).all()).results;},
    verifyProfile:async()=>{},requireOwnerApproval:async()=>{},preflightWrite:async()=>{},
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),cRawReaderSha256:await releaseCRawAdmissionReaderDigest(email)}),
    admin:async call=>{
      assert.equal(call.stage,'C_RAW_ADMIT');
      assert.equal(call.mode,'RUN');
      requests++;
      selectionUsed=call.selection;
      const invoke=async()=>{
        const response=await handleAdmin(new Request('https://test.invalid/admin/stable-sync/serial-round-recovery',{
          method:'POST',headers:{authorization:'Bearer '+auth,'x-malipang-expected-worker-version':version},body:JSON.stringify(call),
        }),{...h.env,DB:db},{});
        return response.json();
      };
      const attempts=await Promise.all([invoke(),invoke()]);
      [winner]=attempts.filter(row=>row.outcome==='C_RAW_ADMITTED');
      assert.equal(attempts.filter(row=>row.outcome==='C_RAW_ADMITTED').length,1);
      throw Error('synthetic lost transport acknowledgement');
    },
  };
  const run=phase=>runCRawAdmission({...ctx,phase},{round_id:round,spreadsheet_id:'book'});
  assert.equal((await run('C_PREPARE_RAW_ADMISSION')).status,'C_RAW_ADMISSION_PREPARED');
  assert.equal(h.reads(),reads);
  const receipt=await run('C_RAW_ADMISSION');
  assert.equal(receipt.status,'C_RAW_ADMISSION_RECORDED');
  assert.equal(receipt.cRawAdmissionSha256,winner.receiptDigest);
  assert.equal(committed,1);
  assert.equal(requests,1);
  await assertCRawAdmitted(h,winner);
  assert.ok(h.reads()>reads);
  assert.equal(h.posts(),posts);
  const afterRead=h.reads();
  await h.revoke(selectionUsed.grantDigest);
  h.env.CF_VERSION_METADATA={id:h.replacement};
  assert.equal((await readReleaseCRawAdmission(h.env,selectionUsed,h.replacement)).receiptDigest,winner.receiptDigest);
  assert.deepEqual(await run('C_RAW_ADMISSION_READ'),receipt);
  assert.deepEqual(await run('C_RAW_ADMISSION'),receipt);
  assert.equal(h.reads(),afterRead);
  assert.equal(h.posts(),posts);
  assert.equal(requests,1);
});

test('scoped C RAW admission completed B missing protected 0129 fails before grant',async t=>{
  protectedCDailyFences.set(t,'9d'.repeat(32));
  const h=await setupCRawAdmission(t,{workerd:true,parked:false,pace:false,seedGrant:false});
  const {runCRawAdmission}=await import('../scripts/prod-issue348-c-raw-admission.mjs');
  const p=h.ready,posts=h.posts(),reads=h.reads();
  assert.ok(p.close_token);
  assert.equal(await h.read('SELECT round_id FROM issue348_b_daily_dispatch_approval_uses'),null);
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',ISSUE348_ROUND_READ_ENABLED:'true'});
  const ctx={phase:'C_RAW_ADMISSION',env:{ORIGIN_FINGERPRINT:p.incident_fingerprint,ORIGIN_FENCE_SHA256:p.c_ready_observer_fence,
      ROUND_C_DAILY_READY_SHA256:p.c_ready_digest},
    d1:async(sql,args=[])=>{assert.match(sql,/^SELECT /);return (await h.db.prepare(sql).bind(...args.map(String)).all()).results;}};
  await assert.rejects(runCRawAdmission(ctx,{round_id:round,spreadsheet_id:'book'}),/LINEAGE_REQUIRED/);
  assert.equal(await h.read('SELECT round_id FROM serial_pilot_release_c_raw_grants'),null);
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts);
});

for(const workerd of [false,true])test('protected C RAW PAUSE sends once and recovers both lost replies '+(workerd?'Workerd':'SQLite'),async t=>{
  const {runCRawPause}=await import('../scripts/prod-issue348-c-raw-pause.mjs');
  const {transitionReleaseCRawPause,releaseCRawPauseReaderDigest}=require('../dist/sheets/release-c-raw-pause.js');
  const fence='ac'.repeat(32),hash=value=>createHash('sha256').update(value).digest('hex');
  const h=await setupCRawAdmission(t,{parked:true,workerd,rawFence:fence});
  const admitted=await h.run();
  await assertCRawAdmitted(h,admitted);
  await h.revoke();
  const p=await h.read('SELECT * FROM serial_pilot_release_c_raw_initial');
  const version='78884422-2222-4222-8222-222222222222',posts=h.posts(),reads=h.reads();
  if(!workerd)h.setFinalNoticeClock((await h.read("SELECT strftime('%Y-%m-%d %H:%M:%S','now','+7 hours') AS stamp")).stamp);
  h.configureClose({stage:'C_RAW_PAUSE'});
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',CF_VERSION_METADATA:{id:version},ISSUE348_ROUND_C_RAW_PAUSE_ENABLED:'true'});
  const jobC={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const env={ORIGIN_FINGERPRINT:p.incident_fingerprint,ROUND_ID_SHA256:hash(round),ORIGIN_FENCE_SHA256:fence,
    ORIGIN_WRITER_SHA256:hash(email),ROUND_C_RAW_ADMISSION_SHA256:admitted.receiptDigest,
    EXPECTED_WORKER_VERSION_SHA256:hash(version),PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'};
  const scope={round_id:round,spreadsheet_id:'book'};
  let approval,calls=0,adminFailure,lostD1=false;
  const ctx={env,version,sha:'a'.repeat(40),databaseId:'synthetic',backupCreatedAt:Date.now(),
    d1:async(sql,params=[])=>{
      const reply=await h.db.prepare(sql).bind(...params.map(String)).all();
      assert.equal(reply.success,true);
      return reply.results;
    },
    verifyProfile:async(version,flags)=>assert.equal(flags.ISSUE348_ROUND_C_RAW_PAUSE_ENABLED,'true'),
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),
      cRawPauseDispatchReaderSha256:await releaseCRawPauseReaderDigest(email,'DISPATCH'),
      cRawPauseObserveReaderSha256:await releaseCRawPauseReaderDigest(email,'OBSERVE')}),
    requireOwnerApproval:async value=>assert.equal(value,approval),preflightWrite:async()=>{},
    admin:async({action,stage,mode,jobId,selection})=>{
      try{
        assert.deepEqual([action,stage,jobId],['RUN_SCOPED_STAGE','C_RAW_PAUSE',successorJobId]);
        calls++;
        const run=(changes={},env=h.env)=>transitionReleaseCRawPause(env,jobC,{...selection,...changes},mode);
        const before=h.reads();
        if(mode==='DISPATCH'){
          for(const change of [{rawReceiptDigest:'0'.repeat(64)},{operationToken:worker},{leaseToken:worker},
            {externalFenceDigest:'0'.repeat(64)},{grantDigest:'0'.repeat(64)}]){
            assert.deepEqual(await run(change),{outcome:'RECONCILE'});
          }
        }
        assert.deepEqual(await run({},{...h.env,ISSUE348_ROUND_C_RAW_PAUSE_ENABLED:undefined}),{outcome:'RECONCILE'});
        assert.equal(h.reads(),before);
        if(mode==='DISPATCH'){
          assert.deepEqual(await run(),{outcome:'RECONCILE'});
          assert.deepEqual(await run(),{outcome:'RECONCILE'});
        }else{
          const db={prepare:sql=>h.db.prepare(sql),batch:async statements=>{
            const applied=await h.db.batch(statements);
            if(statements.length!==2||!applied[1].results?.[0]?.pause_digest)return applied;
            assert.equal(applied[1].results.length,1);
            lostD1=true;
            throw Error('lost D1 reply');
          }};
          const outcome=await run({},{...h.env,DB:db});
          assert.ok(lostD1,'the observation batch must commit before its ACK is lost');
          assert.equal(outcome.outcome,'C_RAW_PAUSE_RECORDED');
        }
      }catch(error){adminFailure=error;}
      throw Error('lost Worker acknowledgement');
    },
  };
  const run=async(phase,changes={})=>{
    try{return await runCRawPause({...ctx,phase,env:{...env,...changes}},scope);}
    finally{if(adminFailure)throw adminFailure;}
  };
  await assert.rejects(run('C_RAW_PAUSE_DISPATCH',{ROUND_C_RAW_ADMISSION_SHA256:'0'.repeat(64)}),/ADMISSION_DRIFT/);
  await assert.rejects(run('C_RAW_PAUSE_DISPATCH',{ORIGIN_FENCE_SHA256:'0'.repeat(64)}),/FENCE_DRIFT/);
  assert.deepEqual([calls,h.posts(),h.reads()],[0,posts,reads]);
  const plan=await run('C_PREPARE_RAW_PAUSE_DISPATCH');
  approval='Approved #348 C RAW PAUSE DISPATCH SHA-256: '+plan.approvalSha256;
  assert.equal((await run('C_RAW_PAUSE_DISPATCH')).status,'C_RAW_PAUSE_NEEDS_OBSERVATION');
  assert.equal((await run('C_RAW_PAUSE_DISPATCH')).status,'C_RAW_PAUSE_NEEDS_OBSERVATION');
  assert.equal(h.posts(),posts+1);
  assert.equal(calls,1);
  const pending=await run('C_PREPARE_RAW_PAUSE_OBSERVE');
  assert.equal(pending.status,'C_RAW_PAUSE_APPROVAL_PENDING');
  await h.db.prepare("UPDATE serial_pilot_release_c_raw_pause_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?")
    .bind(plan.approvalSha256).run();
  const observation=await run('C_PREPARE_RAW_PAUSE_OBSERVE');
  assert.notEqual(observation.approvalSha256,plan.approvalSha256);
  approval='Approved #348 C RAW PAUSE OBSERVE SHA-256: '+observation.approvalSha256;
  const recorded=await run('C_RAW_PAUSE_OBSERVE');
  assert.equal(lostD1,true);
  const result=await h.read('SELECT pause_digest FROM serial_pilot_release_c_raw_pause_results');
  assert.deepEqual(recorded,{status:'C_RAW_PAUSE_RECORDED',cJobSha256:hash(successorJobId),cRawPauseSha256:result.pause_digest});
  const after=h.reads();
  ctx.version='77774422-2222-4222-8222-222222222222';
  assert.deepEqual(await run('C_RAW_PAUSE_READ'),recorded);
  assert.deepEqual(await run('C_RAW_PAUSE_DISPATCH'),recorded);
  assert.deepEqual([h.posts(),h.reads(),calls,h.queue.length],[posts+1,after,2,0]);
  assert.equal(await h.read("SELECT 1 FROM stable_projection_writes WHERE entity_id='exp_c' AND projection='RAW'"),null);
});

for(const workerd of [false,true])test('protected 0105 C RAW send preserves one immutable request after '+
  (workerd?'lost provider and Worker replies (Workerd)':'late D1 spend revocation (SQLite)'),async t=>{
  const h=await setupCRawLedger(t,{parked:true,workerd}),posts=h.posts(),reads=h.reads();
  const {runCRawSend}=await import('../scripts/prod-issue348-c-raw-send.mjs');
  const {readReleaseCRawLedger,releaseCRawLedgerWriterDigest}=require('../dist/sheets/release-c-raw-ledger.js');
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const pin=h.p.raw_pause_digest,fence=h.p.raw_pause_observer_fence;
  assert.equal(await h.read('SELECT round_id FROM issue348_b_daily_dispatch_approval_uses'),null);
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',ISSUE348_ROUND_READ_ENABLED:'true'});
  // The dormant fixture's legacy hand-issued grant has a different fence.
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  await h.revoke();
  const approvalScope={round_id:round,spreadsheet_id:'book'};
  let approval,selection,requests=0,interrupted=false;
  const db={prepare:h.db.prepare.bind(h.db),batch:async statements=>{
    const results=await h.db.batch(statements);
    if(!workerd&&results.some(row=>row.results[0]?.dispatch_token)){
      interrupted=true;
      await h.db.prepare(`UPDATE serial_pilot_release_c_raw_ledger_grants
        SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?`).bind(selection.grantDigest).run();
    }
    return results;
  }};
  const ctx={sha:'a'.repeat(40),version:h.writer,databaseId:'synthetic',backupCreatedAt:Date.now(),
    env:{ORIGIN_FINGERPRINT:h.p.incident_fingerprint,ORIGIN_FENCE_SHA256:fence,ORIGIN_WRITER_SHA256:hash(email),
      ROUND_C_RAW_PAUSE_SHA256:pin,ROUND_ID_SHA256:hash(round),EXPECTED_WORKER_VERSION_SHA256:hash(h.writer)},
    d1:async(sql,args=[])=>{const result=await h.db.prepare(sql).bind(...args.map(String)).all();return result.results;},
    preflightWrite:async()=>{},verifyProfile:async()=>{},
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),cRawLedgerWriterSha256:await releaseCRawLedgerWriterDigest(email)}),
    requireOwnerApproval:async phrase=>assert.equal(phrase,'Approved #348 C RAW send SHA-256: '+approval),
    admin:async call=>{
      requests++;
      assert.equal(call.action,'RUN_SCOPED_STAGE');
      assert.equal(call.stage,'C_RAW_SEND');
      assert.equal(call.mode,'RUN');
      assert.equal(call.jobId,successorJobId);
      selection=call.selection;
      assert.deepEqual(selection,{roundId:round,cJobId:successorJobId,pauseDigest:pin,operationToken:h.p.raw_operation_token,
        leaseToken:h.p.raw_lease_token,grantDigest:approval,externalFenceDigest:fence});
      const results=await Promise.all([h.run(selection,{...h.env,DB:db}),h.run(selection,{...h.env,DB:db})]);
      assert.ok(results.every(row=>row.outcome==='RECONCILE'));
      if(workerd)throw Error('synthetic lost Worker reply after provider commit');
      return {ok:true,body:{servedVersion:h.writer,outcome:'RECONCILE'}};
    },
  };
  const run=phase=>runCRawSend({...ctx,phase},approvalScope);
  const plan=await run('C_PREPARE_RAW_SEND');
  assert.equal(plan.status,'C_RAW_SEND_PREPARED');
  approval=plan.approvalSha256;
  assert.equal(h.reads(),reads);
  const outcome=await run('C_RAW_SEND');
  assert.equal(outcome.status,'C_RAW_SEND_NEEDS_PROOF');
  const dispatch=await assertCRawLedgerRetained(h,true);
  assert.equal(outcome.cRawRequestSha256,dispatch.ledger_request_digest);
  assert.equal(h.posts(),posts+Number(workerd));
  assert.equal(interrupted,!workerd);
  assert.equal(requests,1);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_raw_ledger_preparations')).n,1);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_raw_ledger_spends')).n,1);
  const observedReads=h.reads();
  if(workerd)await h.db.prepare(`UPDATE serial_pilot_release_c_raw_ledger_grants
    SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?`).bind(approval).run();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  assert.deepEqual(await readReleaseCRawLedger(h.env,selection,h.replacement),{
    outcome:'C_RAW_LEDGER_HISTORY',requestDigest:dispatch.ledger_request_digest,evidence:'DISPATCH_RECORDED'});
  assert.deepEqual(await run('C_RAW_SEND_READ'),outcome);
  assert.deepEqual(await run('C_RAW_SEND'),outcome);
  assert.equal(requests,1);
  assert.equal(h.reads(),observedReads);
  assert.equal(h.posts(),posts+Number(workerd));
});

for(const [parked,workerd,label] of [[true,true,'Workerd parked'],[false,false,'SQLite completed B']])
test('protected C RAW READY '+label+' pins proof and reconciles one dispatch after lost ACKs',async t=>{
  const {runCRawReady}=await import('../scripts/prod-issue348-c-raw-ready.mjs');
  const {transitionReleaseCRawReady,releaseCRawReadyReaderDigest}=require('../dist/sheets/release-c-raw-ready.js');
  if(!parked)protectedCAdoptionFixtures.add(t);
  protectedCDailyFences.set(t,parked?'af'.repeat(32):'e'.repeat(64));
  const h=await setupCRawReady(t,{parked,workerd,seedRawReadyGrant:false});
  const proof=h.positiveRaw;
  assert.equal((await h.read('SELECT COUNT(*) AS count FROM issue348_b_daily_dispatch_approval_uses')).count,parked?0:1);
  const reader=await releaseCRawReadyReaderDigest(email,'OBSERVE');
  const writer=await releaseCRawReadyReaderDigest(email,'DISPATCH');
  assert.notEqual(writer,reader);
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const scope={round_id:round,spreadsheet_id:'book'};
  const fence=proof.raw_proof_fence,actions=[],approvals=[];
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const version='74442222-2222-4222-8222-222222222222';
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',ISSUE348_ROUND_C_RAW_READY_ENABLED:'true',
    CF_VERSION_METADATA:{id:version},ISSUE348_ROUND_READ_ENABLED:'true'});
  let approved,historical=false;
  const ctx={sha:'a'.repeat(40),version,databaseId:'mock-d1',backupCreatedAt:Date.now(),DB:h.db,
    env:{ORIGIN_FINGERPRINT:(await h.read('SELECT incident_fingerprint FROM serial_pilot_release_b_reservations')).incident_fingerprint,ROUND_ID_SHA256:hash(round),ROUND_C_RAW_PROOF_SHA256:proof.raw_proof_digest,
      ORIGIN_WRITER_SHA256:hash(email),ORIGIN_FENCE_SHA256:fence,EXPECTED_WORKER_VERSION_SHA256:hash(version),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,params=[])=>{
      const query=historical?sql.replaceAll("strftime('%Y-%m','now','+7 hours')","strftime('%Y-%m','now','+7 hours','+1 month')"):sql;
      const result=await h.db.prepare(query).bind(...params.map(String)).all();
      assert.equal(result.success,true);
      return result.results;
    },
    verifyProfile:async(id,flags)=>{
      assert.equal(id,version);
      assert.equal(flags.ISSUE348_ROUND_C_RAW_READY_ENABLED,'true');
    },
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),
      cRawReadyDispatchReaderSha256:writer,cRawReadyObserveReaderSha256:reader}),
    requireOwnerApproval:async value=>assert.equal(value,'Approved #348 C RAW READY '+approvals.at(-1)+' SHA-256: '+approved),
    preflightWrite:async()=>{},
    admin:async request=>{
      assert.equal(request.stage,'C_RAW_READY');
      assert.equal(request.jobId,successorJobId);
      assert.equal(request.selection.rawProofDigest,proof.raw_proof_digest);
      actions.push(request.mode);
      const body=await transitionReleaseCRawReady(h.env,cJob,request.selection,request.mode);
      assert.equal(body.outcome,request.mode==='DISPATCH'?'RECONCILE':'C_RAW_READY_RECORDED');
      if(request.mode==='OBSERVE'||parked)throw Error('synthetic admin ACK lost');
      return {ok:true,body:{...body,servedVersion:version}};
    },
  };
  const run=(phase,extra={})=>runCRawReady({...ctx,phase,...extra},scope);
  const posts=h.posts();
  for(const [name,value] of [['ROUND_C_RAW_PROOF_SHA256','1'.repeat(64)],['ORIGIN_FENCE_SHA256','2'.repeat(64)]])
    await assert.rejects(run('C_PREPARE_RAW_READY_DISPATCH',{env:{...ctx.env,[name]:value}}),/PROOF|FENCE|SCOPE|LINEAGE/);
  await assert.rejects(run('C_PREPARE_RAW_READY_DISPATCH',{getScope:async()=>({
    ...await ctx.getScope(),cRawReadyObserveReaderSha256:writer})}),/SCOPE_DRIFT/);
  historical=true;
  assert.equal((await run('C_PREPARE_RAW_READY_DISPATCH')).status,'C_RAW_READY_HISTORICAL_RECONCILE');
  historical=false;
  assert.equal((await run('C_RAW_READY_OBSERVE')).status,'C_RAW_READY_NOT_OBSERVED');
  const first=await run('C_PREPARE_RAW_READY_DISPATCH');
  assert.equal(first.status,'C_RAW_READY_PREPARED');
  approved=first.approvalSha256;
  approvals.push('DISPATCH');
  assert.deepEqual(actions,[]);
  await assert.rejects(run('C_RAW_READY_DISPATCH',{backupCreatedAt:Date.now()-3600001}),/BACKUP_EXPIRED/);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_raw_ready_grants')).n,0);
  const spent=await run('C_RAW_READY_DISPATCH');
  assert.equal(spent.status,'C_RAW_READY_NEEDS_OBSERVATION');
  assert.deepEqual(await run('C_RAW_READY_DISPATCH'),spent);
  assert.equal(h.posts(),posts+1);
  assert.deepEqual(actions,['DISPATCH']);
  if(parked){
    // A lost dispatch ACK leaves the writer approved until separately retired.
    assert.equal((await run('C_PREPARE_RAW_READY_OBSERVE')).status,'C_RAW_READY_APPROVAL_PENDING');
    await h.revokeReady(approved);
  }
  const second=await run('C_PREPARE_RAW_READY_OBSERVE');
  assert.equal(second.status,'C_RAW_READY_PREPARED');
  assert.notEqual(second.approvalSha256,approved);
  approvals.push('OBSERVE');
  approved=second.approvalSha256;
  const result=await run('C_RAW_READY_OBSERVE');
  assert.equal(result.status,'C_RAW_READY_RECORDED');
  assert.match(result.cRawReadySha256,/^[a-f0-9]{64}$/);
  const retained=await h.read('SELECT * FROM serial_pilot_release_c_raw_ready_cursor');
  assert.equal(result.cRawReadySha256,retained.raw_ready_digest);
  assert.equal(retained.raw_ready_dispatch_fence,fence);
  assert.equal(retained.raw_ready_observer_fence,fence);
  assert.notEqual(retained.raw_ready_dispatch_grant_digest,retained.raw_ready_observer_grant_digest);
  assert.equal(retained.raw_ready_next_stage,'DETAIL');
  assert.equal((await h.read('SELECT state FROM stable_recovery_operations WHERE operation_token=?',retained.raw_operation_token)).state,'ADMITTED');
  assert.equal(await h.read("SELECT entity_id FROM stable_projection_writes WHERE entity_id='exp_c' AND projection='DETAIL'"),null);
  historical=true;
  const reads=h.reads();
  assert.deepEqual(await run('C_RAW_READY_READ',{version:h.replacement}),result);
  assert.deepEqual(await run('C_RAW_READY_DISPATCH'),result);
  assert.deepEqual(actions,['DISPATCH','OBSERVE']);
  assert.equal(h.posts(),posts+1);
  assert.equal(h.reads(),reads);
  assert.equal(h.queue.length,0);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_raw_ready_spends')).n,1);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_raw_ready_grants')).n,2);
  assert.ok(!JSON.stringify(result).includes(proof.raw_lease_token));
});

test('protected C RAW proof rejects the original spend under a different fence before provider reads',async t=>{
  const h=await setupCRawProof(t,{parked:true}),reads=h.reads(),posts=h.posts();
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production'});
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts);
  assert.equal(await h.read('SELECT proof_digest FROM serial_pilot_release_c_raw_proofs'),null);
});

for(const [parked,workerd,label] of [[true,true,'Workerd parked'],[false,false,'SQLite completed B']])
test('protected C RAW proof '+label+' observes one retired spend through lost ACKs and Worker replacement',async t=>{
  const {runCRawProof}=await import('../scripts/prod-issue348-c-raw-proof.mjs');
  const {releaseCRawProofReaderDigest,observeReleaseCRawProof}=require('../dist/sheets/release-c-raw-proof.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const fence=parked?'af'.repeat(32):'e'.repeat(64);
  protectedCDailyFences.set(t,fence);
  if(!parked)protectedCAdoptionFixtures.add(t);
  const h=await setupCRawLedger(t,{parked,workerd});
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  const retained=await assertCRawLedgerRetained(h,true);
  const spend=await h.read('SELECT * FROM serial_pilot_release_c_raw_ledger_spent');
  const version='71112222-aaaa-4aaa-8aaa-111111111111';
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const reader=await releaseCRawProofReaderDigest(email),scope={round_id:round,spreadsheet_id:'book'};
  const posts=h.posts(),reads=h.reads(),calls=[];
  const before=await h.state(),pacing=await h.pacing();
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',CF_VERSION_METADATA:{id:version},
    ISSUE348_ROUND_C_RAW_PROOF_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  let approved,commands=0,observed=false,late=false;
  const ctx={
    version,sha:'1'.repeat(40),databaseId:'mock-db',backupCreatedAt:Date.now(),DB:h.db,
    env:{ORIGIN_FINGERPRINT:retained.incident_fingerprint,ROUND_ID_SHA256:hash(round),ROUND_C_RAW_REQUEST_SHA256:retained.ledger_request_digest,
      EXPECTED_WORKER_VERSION_SHA256:hash(version),ORIGIN_FENCE_SHA256:fence,ORIGIN_WRITER_SHA256:hash(email),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,values=[])=>{
      if(sql.includes('INSERT INTO'))commands++;
      const query=late?sql.replaceAll("strftime('%Y-%m','now','+7 hours')","strftime('%Y-%m','now','+7 hours','+1 month')"):sql;
      return (await h.db.prepare(query).bind(...values.map(String)).all()).results;
    },
    verifyProfile:async(id,flags)=>{
      assert.equal(id,version);assert.equal(flags.ISSUE348_ROUND_C_RAW_PROOF_ENABLED,'true');
    },
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),cRawProofReaderSha256:reader}),
    requireOwnerApproval:async confirmation=>assert.equal(confirmation,'Approved #348 C RAW proof SHA-256: '+approved),
    preflightWrite:async()=>{},
    admin:async body=>{
      calls.push(body.stage);
      assert.equal(body.action,'RUN_SCOPED_STAGE');
      assert.equal(body.mode,'OBSERVE');
      assert.equal(body.jobId,successorJobId);
      const selection=body.selection;
      assert.equal(selection.operationToken,retained.raw_operation_token);
      assert.equal(selection.leaseToken,retained.raw_lease_token);
      assert.equal(selection.prepareToken,retained.ledger_prepare_token);
      assert.equal(selection.dispatchToken,spend.ledger_dispatch_token);
      assert.equal(selection.requestDigest,retained.ledger_request_digest);
      const budget=new InvocationBindingBudget({d1:50,queue:1});
      const env={...h.env,DB:budget.wrapD1(h.db)};
      const evidence=await observeReleaseCRawProof(env,cJob,selection);
      assert.equal(evidence.outcome,'C_RAW_VERIFIED');
      observed=true;
      t.diagnostic('C RAW proof Production D1 '+budget.snapshot().used.d1);
      throw Error('synthetic Worker response dropped after immutable C RAW proof');
    },
  };
  const run=(phase,extra={})=>runCRawProof({...ctx,phase,...extra},scope);
  assert.equal((await run('C_PREPARE_RAW_PROOF')).status,'C_RAW_PROOF_WRITER_PENDING');
  await assert.rejects(run('C_PREPARE_RAW_PROOF',{env:{...ctx.env,ROUND_C_RAW_REQUEST_SHA256:'a'.repeat(64)}}),/REQUEST_DRIFT/);
  await assert.rejects(run('C_PREPARE_RAW_PROOF',{env:{...ctx.env,ORIGIN_FENCE_SHA256:'2'.repeat(64)}}),/FENCE|LINEAGE/);
  assert.equal(h.reads(),reads);
  assert.equal(commands,0);
  await h.revoke();
  if(!workerd){
    const clock=new DatabaseSync(':memory:'),after=new Date(Date.parse(retained.raw_lease_until)+1000).toISOString();
    t.after(()=>clock.close());
    h.sql.function('strftime',{varargs:true},(...values)=>clock.prepare(
      `SELECT strftime(${values.map(()=>'?').join(',')}) AS value`).get(...values.map(v=>v==='now'?after:v)).value);
    assert.equal((await h.read("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') AS now")).now>retained.raw_lease_until,true);
  }
  late=true;
  assert.equal((await run('C_PREPARE_RAW_PROOF')).status,'C_RAW_PROOF_HISTORICAL_RECONCILE');
  late=false;
  const prepared=await run('C_PREPARE_RAW_PROOF');
  assert.equal(prepared.status,'C_RAW_PROOF_PREPARED');
  approved=prepared.approvalSha256;
  assert.equal(commands,0);
  await assert.rejects(run('C_OBSERVE_RAW_PROOF',{backupCreatedAt:Date.now()-3600001}),/BACKUP_EXPIRED/);
  const ack=await run('C_OBSERVE_RAW_PROOF');
  assert.equal(observed,true);
  assert.equal(ack.status,'C_RAW_VERIFIED');
  assert.match(ack.cRawProofSha256,/^[0-9a-f]{64}$/);
  const receipt=await h.read('SELECT * FROM serial_pilot_release_c_raw_proof_positive');
  assert.equal(ack.cRawProofSha256,receipt.raw_proof_digest);
  assert.equal(receipt.raw_operation_token,retained.raw_operation_token);
  assert.equal(receipt.raw_lease_token,retained.raw_lease_token);
  assert.equal(receipt.ledger_dispatch_token,spend.ledger_dispatch_token);
  assert.equal(receipt.ledger_request_digest,retained.ledger_request_digest);
  assert.equal(receipt.ledger_state,'VERIFIED');
  assert.deepEqual(await h.state(),before);
  assert.deepEqual(await h.pacing(),pacing);
  assert.equal((await h.read('SELECT state FROM stable_recovery_operations WHERE operation_token=?',retained.raw_operation_token)).state,'ADMITTED');
  assert.equal(h.posts(),posts);
  assert.equal(h.queue.length,0);
  const count=h.reads();
  late=true;
  assert.deepEqual(await run('C_RAW_PROOF_READ',{version:h.replacement}),ack);
  assert.deepEqual(await run('C_OBSERVE_RAW_PROOF'),ack);
  assert.deepEqual(calls,['C_RAW_PROOF']);
  assert.equal(commands,1);
  assert.equal(h.reads(),count);
  assert.equal(h.posts(),posts);
  assert.ok(!JSON.stringify(ack).includes(retained.raw_lease_token));
});

for(const [parked,nonempty] of [[true,false],[false,true]])test('protected C DETAIL admission authenticates the 0108 cursor after lost ACKs '+(parked?'parked zero':'completed multiple'),async t=>{
  const fence=parked?'af'.repeat(32):'e'.repeat(64);
  protectedCDailyFences.set(t,fence);
  if(!parked)protectedCAdoptionFixtures.add(t);
  const h=await setupCDetailAdmission(t,{parked,workerd:true,items:nonempty?successorDetailItems:[],seedAdmissionGrant:false});
  const {runCDetailAdmission}=await import('../scripts/prod-issue348-c-detail-admission.mjs');
  const {releaseCDetailAdmissionReaderDigest,admitReleaseCDetail,readReleaseCDetailAdmission,cDetailAdmissionOrigin}=
    require('../dist/sheets/release-c-detail-admission.js');
  const source=h.prior,posts=h.posts(),reads=h.reads(),version=h.env.CF_VERSION_METADATA.id;
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',ISSUE348_ROUND_READ_ENABLED:'true'});
  if(nonempty){
    const {group,stages}=require('../scripts/issue348-detail-profile.cjs');
    for(const stage of stages)delete h.env[stage];
    h.env[group]='true';
  }
  const origin=cDetailAdmissionOrigin(source,true);
  assert.equal((await h.db.prepare(origin.sql).bind(...origin.args).first())?.ok,1);
  const scope={round_id:round,spreadsheet_id:'book'};
  let requests=0,committed=0,applied,selection,approval,states=[];
  const db={prepare:h.db.prepare.bind(h.db),batch:async items=>{
    const response=await h.db.batch(items);
    if(response.some(item=>item.results[0]?.receipt_digest)){
      committed++;
      throw Error('synthetic committed operation ACK lost');
    }
    return response;
  }};
  const ctx={sha:hash('main'),version,databaseId:'test',backupCreatedAt:Date.now(),env:{ORIGIN_FINGERPRINT:source.incident_fingerprint,
    ORIGIN_FENCE_SHA256:fence,ORIGIN_WRITER_SHA256:hash(email),ROUND_ID_SHA256:hash(round),EXPECTED_WORKER_VERSION_SHA256:hash(version),
    ROUND_C_RAW_READY_SHA256:source.raw_ready_digest},
    d1:async(sql,args=[])=>{return (await h.db.prepare(sql).bind(...args.map(String)).all()).results;},
    verifyProfile:async()=>{},preflightWrite:async()=>{},requireOwnerApproval:async phrase=>assert.equal(phrase,'Approved #348 C DETAIL admission SHA-256: '+approval),
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),cDetailAdmissionReaderSha256:await releaseCDetailAdmissionReaderDigest(email)}),
    admin:async call=>{
      requests++;
      selection=call.selection;
      assert.equal(call.stage,'C_DETAIL_ADMIT');
      assert.equal(call.jobId,successorJobId);
      const deniedReads=h.reads();
      const altered=await admitReleaseCDetail(h.env,cJob,{...selection,externalFenceDigest:'3a'.repeat(32)});
      assert.equal(altered.outcome,'UNVERIFIED');
      assert.equal(h.reads(),deniedReads);
      const pair=await Promise.all([0,1].map(()=>admitReleaseCDetail({...h.env,DB:db},cJob,selection)));
      states=pair.map(entry=>entry.outcome);
      applied=pair.find(entry=>entry.outcome!=='UNVERIFIED');
      throw Error('synthetic transport reply missing');
    },
  };
  const run=phase=>runCDetailAdmission({...ctx,phase},scope);
  const stale={...ctx,phase:'C_DETAIL_ADMISSION',env:{...ctx.env,ROUND_C_RAW_READY_SHA256:'ab'.repeat(32)}};
  await assert.rejects(runCDetailAdmission(stale,scope),/READY_DRIFT/);
  const shifted={...ctx,phase:'C_DETAIL_ADMISSION',env:{...ctx.env,ORIGIN_FENCE_SHA256:'ab'.repeat(32)}};
  await assert.rejects(runCDetailAdmission(shifted,scope),/FENCE_DRIFT/);
  assert.equal(await h.read('SELECT grant_digest FROM serial_pilot_release_c_detail_admission_grants'),null);
  const plan=await run('C_PREPARE_DETAIL_ADMISSION');
  assert.equal(plan.status,'C_DETAIL_ADMISSION_PREPARED');
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts);
  assert.equal(plan.itemCount,nonempty?orderedSuccessorDetailIds.length:0);
  approval=plan.approvalSha256;
  const observed=await run('C_DETAIL_ADMISSION');
  assert.equal(requests,1);
  assert.equal(committed,1);
  assert.equal(states.filter(x=>x==='UNVERIFIED').length,1);
  assert.equal(observed.status,'C_DETAIL_ADMISSION_RECORDED');
  assert.equal(observed.cDetailAdmissionSha256,applied.receiptDigest);
  assert.equal(observed.cDetailPlanSha256,applied.planDigest);
  await assertCDetailAdmission(h,applied,nonempty?orderedSuccessorDetailIds:[]);
  await h.db.prepare(`UPDATE serial_pilot_release_c_detail_admission_grants
    SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?`).bind(approval).run();
  const after=h.reads();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  assert.equal((await readReleaseCDetailAdmission(h.env,selection,h.replacement)).receiptDigest,applied.receiptDigest);
  assert.deepEqual(await run('C_DETAIL_ADMISSION_READ'),observed);
  assert.deepEqual(await run('C_DETAIL_ADMISSION'),observed);
  assert.equal(h.reads(),after);
  assert.equal(h.posts(),posts);
  assert.equal(requests,1);
});

for(const workerd of [false,true])test('protected C DETAIL PAUSE sends once and recovers both lost replies '+(workerd?'Workerd':'SQLite'),async t=>{
  const {runCDetailPause}=await import('../scripts/prod-issue348-c-detail-pause.mjs');
  const {transitionReleaseCDetailPause,releaseCDetailPauseReaderDigest}=require('../dist/sheets/release-c-detail-pause.js');
  const fence='af'.repeat(32),hash=value=>createHash('sha256').update(value).digest('hex');
  protectedCDailyFences.set(t,fence);
  const h=await setupCDetailAdmission(t,{workerd,parked:true,items:successorDetailItems});
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production'});
  const admitted=await h.run();
  await assertCDetailAdmission(h,admitted,orderedSuccessorDetailIds);
  await h.revokeDetail();
  const p=await h.read('SELECT * FROM serial_pilot_release_c_detail_initial');
  const version='78884422-2222-4222-8222-222222222222',posts=h.posts(),reads=h.reads();
  const beforeState=await h.state(),beforePacing=await h.pacing();
  if(!workerd)h.setFinalNoticeClock((await h.read("SELECT strftime('%Y-%m-%d %H:%M:%S','now','+7 hours') AS stamp")).stamp);
  h.configureClose({stage:'C_DETAIL_PAUSE'});
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',CF_VERSION_METADATA:{id:version},ISSUE348_ROUND_C_DETAIL_PAUSE_ENABLED:'true'});
  const jobC={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const env={ORIGIN_FINGERPRINT:p.incident_fingerprint,ROUND_ID_SHA256:hash(round),ORIGIN_FENCE_SHA256:fence,
    ORIGIN_WRITER_SHA256:hash(email),ROUND_C_DETAIL_ADMISSION_SHA256:admitted.receiptDigest,
    EXPECTED_WORKER_VERSION_SHA256:hash(version),PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'};
  const scope={round_id:round,spreadsheet_id:'book'};
  let approval,calls=0,adminFailure,lostD1=false;
  const ctx={env,version,sha:'a'.repeat(40),databaseId:'synthetic',backupCreatedAt:Date.now(),
    d1:async(sql,params=[])=>{
      const reply=await h.db.prepare(sql).bind(...params.map(String)).all();
      assert.equal(reply.success,true);
      return reply.results;
    },
    verifyProfile:async(version,flags)=>assert.equal(flags.ISSUE348_ROUND_C_DETAIL_PAUSE_ENABLED,'true'),
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),
      cDetailPauseDispatchReaderSha256:await releaseCDetailPauseReaderDigest(email,'DISPATCH'),
      cDetailPauseObserveReaderSha256:await releaseCDetailPauseReaderDigest(email,'OBSERVE')}),
    requireOwnerApproval:async value=>assert.equal(value,approval),preflightWrite:async()=>{},
    admin:async({action,stage,mode,jobId,selection})=>{
      try{
        assert.deepEqual([action,stage,jobId],['RUN_SCOPED_STAGE','C_DETAIL_PAUSE',successorJobId]);
        assert.equal(selection.stageIndex,1);
        assert.equal(selection.itemId,orderedSuccessorDetailIds[0]);
        assert.equal(selection.planDigest,admitted.planDigest);
        calls++;
        const run=(changes={},env=h.env)=>transitionReleaseCDetailPause(env,jobC,{...selection,...changes},mode);
        const before=h.reads();
        if(mode==='DISPATCH'){
          for(const change of [{stageIndex:2},{itemId:orderedSuccessorDetailIds[1]},
            {planDigest:'0'.repeat(64)},{receiptDigest:'0'.repeat(64)},{operationToken:worker},{leaseToken:worker},
            {externalFenceDigest:'0'.repeat(64)},{grantDigest:'0'.repeat(64)}]){
            assert.deepEqual(await run(change),{outcome:'RECONCILE'});
          }
        }
        assert.deepEqual(await run({},{...h.env,ISSUE348_ROUND_C_DETAIL_PAUSE_ENABLED:undefined}),{outcome:'RECONCILE'});
        assert.equal(h.reads(),before);
        if(mode==='DISPATCH'){
          assert.deepEqual(await run(),{outcome:'RECONCILE'});
          assert.deepEqual(await run(),{outcome:'RECONCILE'});
        }else{
          const db={prepare:sql=>h.db.prepare(sql),batch:async statements=>{
            const applied=await h.db.batch(statements);
            if(statements.length!==2||!applied[1].results?.[0]?.pause_digest)return applied;
            assert.equal(applied[1].results.length,1);
            lostD1=true;
            throw Error('lost D1 reply');
          }};
          const outcome=await run({},{...h.env,DB:db});
          assert.ok(lostD1,'the observation batch must commit before its ACK is lost');
          assert.equal(outcome.outcome,'C_DETAIL_PAUSE_RECORDED');
        }
      }catch(error){adminFailure=error;}
      throw Error('lost Worker acknowledgement');
    },
  };
  const run=async(phase,changes={})=>{
    try{return await runCDetailPause({...ctx,phase,env:{...env,...changes}},scope);}
    finally{if(adminFailure)throw adminFailure;}
  };
  await assert.rejects(run('C_DETAIL_PAUSE_DISPATCH',{ROUND_C_DETAIL_ADMISSION_SHA256:'0'.repeat(64)}),/ADMISSION_DRIFT/);
  await assert.rejects(run('C_DETAIL_PAUSE_DISPATCH',{ORIGIN_FENCE_SHA256:'0'.repeat(64)}),/FENCE_DRIFT/);
  assert.deepEqual([calls,h.posts(),h.reads()],[0,posts,reads]);
  const plan=await run('C_PREPARE_DETAIL_PAUSE_DISPATCH');
  approval='Approved #348 C DETAIL PAUSE DISPATCH SHA-256: '+plan.approvalSha256;
  assert.equal((await run('C_DETAIL_PAUSE_DISPATCH')).status,'C_DETAIL_PAUSE_NEEDS_OBSERVATION');
  assert.equal((await run('C_DETAIL_PAUSE_DISPATCH')).status,'C_DETAIL_PAUSE_NEEDS_OBSERVATION');
  assert.equal(h.posts(),posts+1);
  assert.equal(calls,1);
  const pending=await run('C_PREPARE_DETAIL_PAUSE_OBSERVE');
  assert.equal(pending.status,'C_DETAIL_PAUSE_APPROVAL_PENDING');
  await h.db.prepare("UPDATE serial_pilot_release_c_detail_pause_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?")
    .bind(plan.approvalSha256).run();
  const observation=await run('C_PREPARE_DETAIL_PAUSE_OBSERVE');
  assert.notEqual(observation.approvalSha256,plan.approvalSha256);
  approval='Approved #348 C DETAIL PAUSE OBSERVE SHA-256: '+observation.approvalSha256;
  const recorded=await run('C_DETAIL_PAUSE_OBSERVE');
  assert.equal(lostD1,true);
  const result=await h.read('SELECT pause_digest FROM serial_pilot_release_c_detail_pause_results');
  assert.deepEqual(recorded,{status:'C_DETAIL_PAUSE_RECORDED',cJobSha256:hash(successorJobId),cDetailPauseSha256:result.pause_digest,
    cDetailStageIndex:1,itemCount:3,cDetailPlanSha256:admitted.planDigest});
  const [jobAfter,claimAfter,epochAfter]=await h.state();
  assert.deepEqual(jobAfter,beforeState[0]);
  assert.equal(claimAfter.operation_token,beforeState[1].operation_token);
  assert.deepEqual(epochAfter,beforeState[2]);
  assert.deepEqual(await h.pacing(),beforePacing);
  const after=h.reads();
  ctx.version='77774422-2222-4222-8222-222222222222';
  assert.deepEqual(await run('C_DETAIL_PAUSE_READ'),recorded);
  assert.deepEqual(await run('C_DETAIL_PAUSE_DISPATCH'),recorded);
  assert.deepEqual([h.posts(),h.reads(),calls,h.queue.length],[posts+1,after,2,0]);
  assert.equal(await h.read("SELECT 1 FROM stable_projection_writes WHERE entity_id='exp_c' AND projection='DETAIL'"),null);
});

for(const [parked,workerd,label] of [[true,true,'Workerd parked'],[false,false,'SQLite completed B']])
test('protected C DETAIL send '+label+' retains one exact first item after lost acknowledgements',async t=>{
  const {runCDetailSend}=await import('../scripts/prod-issue348-c-detail-send.mjs');
  const {dispatchReleaseCDetailLedger,readReleaseCDetailLedger,releaseCDetailLedgerWriterDigest}=require('../dist/sheets/release-c-detail-ledger.js');
  const {decodeLedgerCarrier}=require('../dist/sheets/atomic-expense-ledger-template.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const fence=parked?'af'.repeat(32):'e'.repeat(64);
  protectedCDailyFences.set(t,fence);
  if(!parked)protectedCAdoptionFixtures.add(t);
  const h=await setupCDetailLedger(t,{parked,workerd,detailAppend:!parked,seedLedgerGrant:false});
  const p=h.attached,hash=value=>createHash('sha256').update(value).digest('hex');
  const version=h.writer,writer=await releaseCDetailLedgerWriterDigest(email);
  const scope={round_id:round,spreadsheet_id:'book'},reads=h.reads(),posts=h.posts(),calls=[];
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',ISSUE348_ROUND_READ_ENABLED:'true'});
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  let approved,selection,grants=0,late=false,usage;
  const ctx={
    version,sha:'1'.repeat(40),databaseId:'mock-d1',backupCreatedAt:Date.now(),
    env:{ORIGIN_FINGERPRINT:p.incident_fingerprint,ROUND_ID_SHA256:hash(round),ROUND_C_DETAIL_PAUSE_SHA256:p.detail_pause_digest,
      ROUND_C_RAW_READY_SHA256:p.ready_digest,EXPECTED_WORKER_VERSION_SHA256:hash(version),ORIGIN_FENCE_SHA256:fence,
      ORIGIN_WRITER_SHA256:hash(email),PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,values=[])=>{
      if(sql.includes('INSERT INTO'))grants++;
      const query=late?sql.replaceAll("strftime('%Y-%m','now','+7 hours')","strftime('%Y-%m','now','+7 hours','+1 month')"):sql;
      return (await h.db.prepare(query).bind(...values.map(String)).all()).results;
    },
    verifyProfile:async(id,flags)=>{
      assert.equal(id,version);assert.equal(flags.ISSUE348_ROUND_C_DETAIL_LEDGER_ENABLED,'true');
    },
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),cDetailLedgerWriterSha256:writer}),
    requireOwnerApproval:async line=>assert.equal(line,'Approved #348 C DETAIL send SHA-256: '+approved),
    preflightWrite:async()=>{},
    admin:async body=>{
      calls.push(body.stage);
      assert.equal(body.action,'RUN_SCOPED_STAGE');
      assert.equal(body.mode,'RUN');
      assert.equal(body.jobId,successorJobId);
      selection=body.selection;
      assert.deepEqual(selection,{roundId:round,cJobId:successorJobId,receiptDigest:p.receipt_digest,
        planDigest:p.plan_digest,pauseDigest:p.detail_pause_digest,operationToken:p.operation_token,leaseToken:p.lease_token,
        stageIndex:1,itemId:orderedSuccessorDetailIds[0],externalFenceDigest:fence,grantDigest:approved});
      const observe=overrides=>dispatchReleaseCDetailLedger(h.env,cJob,{...selection,...overrides});
      for(const bad of [{itemId:orderedSuccessorDetailIds[1]},{stageIndex:2},{planDigest:'a'.repeat(64)},
        {leaseToken:p.raw_lease_token},{externalFenceDigest:'7'.repeat(64)}])
        assert.deepEqual(await observe(bad),{outcome:'RECONCILE'});
      assert.equal(h.reads(),reads);
      assert.equal(h.posts(),posts);
      const budget=new InvocationBindingBudget({d1:50,queue:1});
      const env={...h.env,DB:budget.wrapD1(h.db)};
      assert.deepEqual(await dispatchReleaseCDetailLedger(env,cJob,selection),{outcome:'RECONCILE'});
      usage=budget.snapshot().used.d1;
      throw Error('synthetic Worker reply dropped after provider ACK loss');
    },
  };
  const run=(phase,override={})=>runCDetailSend({...ctx,phase,...override},scope);
  for(const field of ['ROUND_C_DETAIL_PAUSE_SHA256','ROUND_C_RAW_READY_SHA256'])
    await assert.rejects(run('C_PREPARE_DETAIL_SEND',{env:{...ctx.env,[field]:'1'.repeat(64)}}),/PIN_DRIFT/);
  await assert.rejects(run('C_PREPARE_DETAIL_SEND',{env:{...ctx.env,ORIGIN_FENCE_SHA256:'2'.repeat(64)}}),/FENCE_DRIFT/);
  late=true;
  assert.equal((await run('C_PREPARE_DETAIL_SEND')).status,'C_DETAIL_SEND_HISTORICAL_RECONCILE');
  late=false;
  const preview=await run('C_PREPARE_DETAIL_SEND');
  approved=preview.approvalSha256;
  assert.equal(preview.status,'C_DETAIL_SEND_PREPARED');
  assert.equal(grants,0);
  assert.equal(h.posts(),posts);
  await assert.rejects(run('C_DETAIL_SEND',{backupCreatedAt:Date.now()-3600001}),/BACKUP_EXPIRED/);
  const sent=await run('C_DETAIL_SEND');
  assert.ok(usage<=49,'the typed stage reserves one D1 lookup');
  t.diagnostic('C first DETAIL send protected D1 '+usage);
  assert.equal(sent.status,'C_DETAIL_SEND_NEEDS_PROOF');
  assert.equal(h.posts(),posts+1);
  const d=await assertCDetailLedgerRetained(h,true);
  const original=await h.read('SELECT * FROM serial_pilot_release_c_detail_ledger_spent');
  assert.equal(sent.cDetailRequestSha256,d.ledger_request_digest);
  const payload=h.detailGrid.formula[original.ledger_target_row-1][25];
  const marker=decodeLedgerCarrier(payload);
  assert.equal(marker.writeMarker,original.ledger_marker);
  assert.equal(marker.itemId,orderedSuccessorDetailIds[0]);
  assert.equal(marker.expenseId,p.c_expense_id);
  assert.equal(original.ledger_write_mode,parked?'REPLACE':'APPEND');
  const after=h.reads();
  assert.deepEqual(await dispatchReleaseCDetailLedger(h.env,cJob,selection),{outcome:'RECONCILE'});
  h.env.CF_VERSION_METADATA={id:h.replacement};
  late=true;
  assert.deepEqual(await run('C_DETAIL_SEND_READ',{version:h.replacement}),sent);
  assert.deepEqual(await run('C_DETAIL_SEND'),sent);
  assert.deepEqual(await readReleaseCDetailLedger(h.env,selection,h.replacement),{
    outcome:'C_DETAIL_LEDGER_HISTORY',requestDigest:d.ledger_request_digest,evidence:'DISPATCH_RECORDED'});
  assert.deepEqual(calls,['C_DETAIL_SEND']);
  assert.equal(grants,1);
  assert.equal(h.reads(),after);
  assert.equal(h.posts(),posts+1);
  assert.ok(!JSON.stringify(sent).includes(p.first_item_id));
});

for(const [parked,workerd] of [[true,true],[false,true]])test('protected 0111 C DETAIL proves one spent row after ACK loss '+(parked?'parked':'completed multiple'),async t=>{
  const {runCDetailProof}=await import('../scripts/prod-issue348-c-detail-proof.mjs');
  const {releaseCDetailProofReaderDigest,observeReleaseCDetailProof,readReleaseCDetailProof}=require('../dist/sheets/release-c-detail-proof.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const fence=parked?'af'.repeat(32):'e'.repeat(64);
  protectedCDailyFences.set(t,fence);
  if(!parked)protectedCAdoptionFixtures.add(t);
  const h=await setupCDetailProof(t,{parked,workerd,items:successorDetailItems,seedProofGrant:false});
  const p=await h.read('SELECT * FROM serial_pilot_release_c_detail_ledger_spent'),posts=h.posts();
  assert.equal(p.stage_index,1);
  assert.equal(p.first_item_id,orderedSuccessorDetailIds[0]);
  assert.ok(JSON.parse(p.plan_json).length>1);
  const version=h.proofWorker,sha=value=>createHash('sha256').update(value).digest('hex');
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',ISSUE348_ROUND_C_DETAIL_PROOF_ENABLED:'true',
    ISSUE348_ROUND_READ_ENABLED:'true',CF_VERSION_METADATA:{id:version}});
  const scope={round_id:round,spreadsheet_id:'book'},job={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  let approval,selection,applied,commits=0,requests=0;
  const db={prepare:h.db.prepare.bind(h.db),batch:async items=>{
    const result=await h.db.batch(items);
    if(result.some(row=>row.results[0]?.proof_digest)){
      commits++;
      throw Error('synthetic lost D1 acknowledgement');
    }
    return result;
  }};
  const ctx={sha:'1'.repeat(40),databaseId:'synthetic',version,backupCreatedAt:Date.now(),
    env:{ORIGIN_FINGERPRINT:p.incident_fingerprint,ORIGIN_FENCE_SHA256:fence,ROUND_C_DETAIL_REQUEST_SHA256:p.ledger_request_digest,
      ROUND_C_DETAIL_STAGE_INDEX:'1',ORIGIN_WRITER_SHA256:sha(email),EXPECTED_WORKER_VERSION_SHA256:sha(version),ROUND_ID_SHA256:sha(round)},
    d1:async(sql,args=[])=>(await h.db.prepare(sql).bind(...args.map(String)).all()).results,
    verifyProfile:async()=>{},preflightWrite:async()=>{},requireOwnerApproval:async phrase=>assert.equal(phrase,'Approved #348 C DETAIL proof SHA-256: '+approval),
    getScope:async()=>({workbookSha256:sha('book'),writerSha256:sha(email),cDetailProofReaderSha256:await releaseCDetailProofReaderDigest(email)}),
    admin:async request=>{
      requests++;
      assert.equal(request.stage,'C_DETAIL_PROOF');
      assert.equal(request.mode,'OBSERVE');
      selection=request.selection;
      const baseline=h.reads();
      for(const mismatch of [{stageIndex:2},{externalFenceDigest:'a4'.repeat(32)},{requestDigest:'ef'.repeat(32)}])
        assert.deepEqual(await observeReleaseCDetailProof(h.env,job,{...selection,...mismatch}),{outcome:'RECONCILE'});
      assert.equal(h.reads(),baseline);
      const budget=new InvocationBindingBudget({d1:50,queue:1});
      applied=await observeReleaseCDetailProof({...h.env,DB:budget.wrapD1(db)},job,selection);
      t.diagnostic('protected 0111 D1 '+budget.snapshot().used.d1);
      assert.equal(applied.outcome,'C_DETAIL_VERIFIED');
      throw Error('synthetic transport reply lost');
    }};
  const run=phase=>runCDetailProof({...ctx,phase},scope);
  assert.equal((await run('C_PREPARE_DETAIL_PROOF')).status,'C_DETAIL_PROOF_WRITER_PENDING');
  await h.revokeLedger();
  const plan=await run('C_PREPARE_DETAIL_PROOF');
  assert.equal(plan.status,'C_DETAIL_PROOF_PREPARED');
  approval=plan.approvalSha256;
  const result=await run('C_OBSERVE_DETAIL_PROOF');
  assert.equal(requests,1);
  assert.equal(commits,1);
  assert.equal(result.cDetailProofSha256,applied.proofDigest);
  await assertCDetailProved({...h,spent:p},applied);
  const reads=h.reads();
  await h.db.prepare(`UPDATE serial_pilot_release_c_detail_proof_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE grant_digest=?`).bind(approval).run();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_C_DETAIL_PROOF_ENABLED='false';
  assert.equal((await readReleaseCDetailProof(h.env,selection,h.replacement)).proofDigest,applied.proofDigest);
  assert.deepEqual(await run('C_DETAIL_PROOF_READ'),result);
  assert.deepEqual(await run('C_OBSERVE_DETAIL_PROOF'),result);
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts);
  assert.equal(requests,1);
});

for(const workerd of [false,true])test('protected C DETAIL READY sends once and recovers both lost replies '+(workerd?'Workerd':'SQLite'),async t=>{
  const {runCDetailReady}=await import('../scripts/prod-issue348-c-detail-ready.mjs');
  const {transitionReleaseCDetailReady,releaseCDetailReadyReaderDigest}=require('../dist/sheets/release-c-detail-ready.js');
  const fence='af'.repeat(32),hash=value=>createHash('sha256').update(value).digest('hex');
  protectedCDailyFences.set(t,fence);
  const h=await setupCDetailProof(t,{workerd,parked:true,items:successorDetailItems});
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production'});
  const proof=await h.runProof();
  await assertCDetailProved(h,proof);
  const p=await h.read('SELECT incident_fingerprint FROM serial_pilot_release_c_detail_proof_positive');
  const version='78884422-2222-4222-8222-222222222222',posts=h.posts(),reads=h.reads();
  const beforeState=await h.state(),beforePacing=await h.pacing();
  const {stableNoticeTimestamp}=require('../dist/sheets/stable-edit-notice.js');
  if(workerd){
    if(stableNoticeTimestamp()===h.attached.detail_pause_stamp)await new Promise(resolve=>setTimeout(resolve,1050-Date.now()%1000));
  }else{
    const clock=new DatabaseSync(':memory:');
    t.after(()=>clock.close());
    const following=new Date(Date.parse((await h.read("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') AS now")).now)+1000).toISOString();
    t.mock.method(Date,'now',()=>Date.parse(following));
    h.sql.function('strftime',{varargs:true},(...args)=>clock.prepare(
      `SELECT strftime(${args.map(()=>'?').join(',')}) AS value`).get(...args.map(value=>value==='now'?following:value)).value);
    h.setFinalNoticeClock((await h.read("SELECT strftime('%Y-%m-%d %H:%M:%S','now','+7 hours') AS stamp")).stamp);
  }
  h.configureClose({stage:'C_DETAIL_READY'});
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',CF_VERSION_METADATA:{id:version},ISSUE348_ROUND_C_DETAIL_READY_ENABLED:'true'});
  const jobC={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const env={ORIGIN_FINGERPRINT:p.incident_fingerprint,ROUND_ID_SHA256:hash(round),ORIGIN_FENCE_SHA256:fence,
    ORIGIN_WRITER_SHA256:hash(email),ROUND_C_DETAIL_PROOF_SHA256:proof.proofDigest,
    EXPECTED_WORKER_VERSION_SHA256:hash(version),PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'};
  const scope={round_id:round,spreadsheet_id:'book'};
  let approval,calls=0,adminFailure,lostD1=false;
  const ctx={env,version,sha:'a'.repeat(40),databaseId:'synthetic',backupCreatedAt:Date.now(),
    d1:async(sql,params=[])=>{
      const reply=await h.db.prepare(sql).bind(...params.map(String)).all();
      assert.equal(reply.success,true);
      return reply.results;
    },
    verifyProfile:async(version,flags)=>assert.equal(flags.ISSUE348_ROUND_C_DETAIL_READY_ENABLED,'true'),
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),
      cDetailReadyDispatchReaderSha256:await releaseCDetailReadyReaderDigest(email,'DISPATCH'),
      cDetailReadyObserveReaderSha256:await releaseCDetailReadyReaderDigest(email,'OBSERVE')}),
    requireOwnerApproval:async value=>assert.equal(value,approval),preflightWrite:async()=>{},
    admin:async({action,stage,mode,jobId,selection})=>{
      try{
        assert.deepEqual([action,stage,jobId],['RUN_SCOPED_STAGE','C_DETAIL_READY',successorJobId]);
        assert.equal(selection.stageIndex,1);
        assert.equal(selection.itemId,orderedSuccessorDetailIds[0]);
        assert.equal(selection.planDigest,h.attached.plan_digest);
        assert.equal(selection.proofDigest,proof.proofDigest);
        calls++;
        const run=(changes={},env=h.env)=>transitionReleaseCDetailReady(env,jobC,{...selection,...changes},mode);
        const before=h.reads();
        if(mode==='DISPATCH'){
          for(const change of [{stageIndex:2},{itemId:orderedSuccessorDetailIds[1]},
            {proofDigest:'0'.repeat(64)},{planDigest:'0'.repeat(64)},{receiptDigest:'0'.repeat(64)},{operationToken:worker},{leaseToken:worker},
            {externalFenceDigest:'0'.repeat(64)},{grantDigest:'0'.repeat(64)}]){
            assert.deepEqual(await run(change),{outcome:'RECONCILE'});
          }
        }
        assert.deepEqual(await run({},{...h.env,ISSUE348_ROUND_C_DETAIL_READY_ENABLED:undefined}),{outcome:'RECONCILE'});
        assert.equal(h.reads(),before);
        if(mode==='DISPATCH'){
          const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
          const quota=new InvocationBindingBudget({d1:50,queue:1});
          assert.deepEqual(await run({},{...h.env,DB:quota.wrapD1(h.db)}),{outcome:'RECONCILE'});
          t.diagnostic('0112 dispatch D1 '+quota.snapshot().used.d1);
          assert.ok(quota.snapshot().used.d1<50);
          assert.equal(h.posts(),posts+1,'single dispatch, D1 calls '+quota.snapshot().used.d1);
          assert.deepEqual(await run(),{outcome:'RECONCILE'});
        }else{
          const db={prepare:sql=>h.db.prepare(sql),batch:async statements=>{
            const applied=await h.db.batch(statements);
            if(statements.length!==3||!applied.at(-1).results?.[0]?.ready_digest)return applied;
            assert.equal(applied.at(-1).results.length,1);
            lostD1=true;
            throw Error('lost D1 reply');
          }};
          const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
          const quota=new InvocationBindingBudget({d1:50,queue:1});
          const outcome=await run({},{...h.env,DB:quota.wrapD1(db)});
          t.diagnostic('0112 observation D1 '+quota.snapshot().used.d1);
          assert.ok(quota.snapshot().used.d1<50);
          assert.ok(lostD1,'the observation batch must commit before its ACK is lost');
          assert.equal(outcome.outcome,'C_DETAIL_READY_RECORDED');
        }
      }catch(error){adminFailure=error;}
      throw Error('lost Worker acknowledgement');
    },
  };
  const run=async(phase,changes={})=>{
    try{return await runCDetailReady({...ctx,phase,env:{...env,...changes}},scope);}
    finally{if(adminFailure)throw adminFailure;}
  };
  await assert.rejects(run('C_DETAIL_READY_DISPATCH',{ROUND_C_DETAIL_PROOF_SHA256:'0'.repeat(64)}),/PROOF_DRIFT/);
  await assert.rejects(run('C_DETAIL_READY_DISPATCH',{ORIGIN_FENCE_SHA256:'0'.repeat(64)}),/FENCE_DRIFT/);
  assert.deepEqual([calls,h.posts(),h.reads()],[0,posts,reads]);
  await assert.rejects(run('C_PREPARE_DETAIL_READY_DISPATCH'),/ORIGIN_REQUIRED/);
  await h.revokeProof();
  const plan=await run('C_PREPARE_DETAIL_READY_DISPATCH');
  approval='Approved #348 C DETAIL READY DISPATCH SHA-256: '+plan.approvalSha256;
  assert.equal((await run('C_DETAIL_READY_DISPATCH')).status,'C_DETAIL_READY_NEEDS_OBSERVATION');
  assert.equal((await run('C_DETAIL_READY_DISPATCH')).status,'C_DETAIL_READY_NEEDS_OBSERVATION');
  assert.equal(h.posts(),posts+1);
  assert.equal(calls,1);
  const pending=await run('C_PREPARE_DETAIL_READY_OBSERVE');
  assert.equal(pending.status,'C_DETAIL_READY_APPROVAL_PENDING');
  await h.db.prepare("UPDATE serial_pilot_release_c_detail_ready_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?")
    .bind(plan.approvalSha256).run();
  const observation=await run('C_PREPARE_DETAIL_READY_OBSERVE');
  assert.notEqual(observation.approvalSha256,plan.approvalSha256);
  approval='Approved #348 C DETAIL READY OBSERVE SHA-256: '+observation.approvalSha256;
  const recorded=await run('C_DETAIL_READY_OBSERVE').catch(async error=>{
    const row=await h.read(`SELECT (SELECT count(*) FROM serial_pilot_release_c_detail_ready_grants) AS granted,
      (SELECT count(*) FROM serial_pilot_release_c_detail_ready_results) AS sealed,
      (SELECT count(*) FROM serial_pilot_release_c_detail_ready_positive) AS retained`);
    t.diagnostic(JSON.stringify({calls,lostD1,...row}));
    throw error;
  });
  assert.equal(lostD1,true);
  const result=await h.read('SELECT ready_digest FROM serial_pilot_release_c_detail_ready_results');
  assert.deepEqual(recorded,{status:'C_DETAIL_READY_RECORDED',cJobSha256:hash(successorJobId),cDetailReadySha256:result.ready_digest,
    cDetailStageIndex:1,cDetailPlanSha256:h.attached.plan_digest});
  const [jobAfter,claimAfter,epochAfter]=await h.state();
  assert.deepEqual(jobAfter,beforeState[0]);
  assert.equal(claimAfter.operation_token,beforeState[1].operation_token);
  assert.deepEqual(epochAfter,beforeState[2]);
  assert.deepEqual(await h.pacing(),beforePacing);
  const after=h.reads();
  ctx.version='77774422-2222-4222-8222-222222222222';
  assert.deepEqual(await run('C_DETAIL_READY_READ'),recorded);
  assert.deepEqual(await run('C_DETAIL_READY_DISPATCH'),recorded);
  assert.deepEqual([h.posts(),h.reads(),calls,h.queue.length],[posts+1,after,2,0]);
  const ready=require('../dist/sheets/release-c-detail-ready.js');
  const row=await h.read('SELECT * FROM serial_pilot_release_c_detail_ready_positive');
  const past=await ready.loadCDetailReadyOrigin(h.db,'book',row,false);
  assert.ok(past);
  assert.equal((await h.read(past.sql,...past.args))?.ok,1);
  const active=await ready.loadCDetailReadyOrigin(h.db,'book',row,true);
  assert.ok(active);
  t.diagnostic('0112 live origin bindings '+active.args.length);
  assert.ok(active.args.length<=83);
  assert.equal(await h.read(active.sql,...active.args),null);
  await h.db.prepare("UPDATE serial_pilot_release_c_detail_ready_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?")
    .bind(observation.approvalSha256).run();
  assert.equal((await h.read(active.sql,...active.args)).ok,1);
  assert.equal(await ready.loadCDetailReadyOrigin(h.db,'book',{...row,detail_ready_dispatch_fence:'f0'.repeat(32)},true),null);
});

test('protected 0113 refuses a valid local READY chain before provider access',async t=>{
  const h=await setupCDetailContinuation(t,{single:true,prodProfile:true});
  const posts=h.posts(),reads=h.reads();
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production'});
  assert.deepEqual(await h.runContinuation(),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts);
  assert.equal(h.reads(),reads);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_detail_continuations')).n,0);
});

for(const single of [true,false])test('protected 0113 hands off exactly once despite lost replies '+(single?'FINAL':'DETAIL'),async t=>{
  const {releaseCDetailContinuationReaderDigest,continueReleaseCDetail}=require('../dist/sheets/release-c-detail-continuation.js');
  const fence=single?'af'.repeat(32):'e'.repeat(64),hash=value=>createHash('sha256').update(value).digest('hex');
  protectedCDailyFences.set(t,fence);
  if(!single)protectedCAdoptionFixtures.add(t);
  const h=await setupCDetailContinuation(t,{single,parked:single,prodProfile:true,operatorContinuation:true,workerd:true});
  const {runCDetailContinuation}=await import('../scripts/prod-issue348-c-detail-continuation.mjs');
  const version=h.env.CF_VERSION_METADATA.id,posts=h.posts();
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',ISSUE348_ROUND_READ_ENABLED:'true'});
  const cursor=await h.read('SELECT * FROM serial_pilot_release_c_detail_continuation_scope');
  const env={ORIGIN_FINGERPRINT:cursor.incident_fingerprint,ROUND_ID_SHA256:hash(round),ORIGIN_FENCE_SHA256:fence,
    ORIGIN_WRITER_SHA256:hash(email),ROUND_C_DETAIL_READY_SHA256:h.ready.readyDigest,
    EXPECTED_WORKER_VERSION_SHA256:hash(version),PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'};
  const scope={round_id:round,spreadsheet_id:'book'};
  let approval,calls=0,result,fault,selection,lost=false;
  const ctx={env,version,sha:'a'.repeat(40),databaseId:'synthetic',backupCreatedAt:Date.now(),DB:h.db,
    d1:async(sql,params=[])=>{
      assert.ok(params.length<=100);
      const reply=await h.db.prepare(sql).bind(...params.map(String)).all();
      assert.equal(reply.success,true);
      return reply.results;
    },
    verifyProfile:async(_,flags)=>assert.equal(flags.ISSUE348_ROUND_C_DETAIL_CONTINUATION_ENABLED,'true'),
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),
      cDetailContinuationReaderSha256:await releaseCDetailContinuationReaderDigest(email)}),
    requireOwnerApproval:async value=>assert.equal(value,approval),preflightWrite:async()=>{},
    admin:async({action,stage,mode,jobId,selection:cursor})=>{
      calls++;
      try{
        assert.deepEqual([action,stage,mode,jobId],['RUN_SCOPED_STAGE','C_DETAIL_CONTINUE','RUN',successorJobId]);
        selection=cursor;
        const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
        const budget=new InvocationBindingBudget({d1:49,queue:1});
        const db={prepare:sql=>h.db.prepare(sql),batch:async statements=>{
          const reply=await h.db.batch(statements);
          if(!lost&&reply.length===2&&reply[1].results[0]?.admission_token){lost=true;throw Error('lost D1 acknowledgement');}
          return reply;
        }};
        result=await continueReleaseCDetail({...h.env,DB:budget.wrapD1(db)},
          {kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'},cursor);
        t.diagnostic('protected 0113 D1 '+budget.snapshot().used.d1+' committed before reply loss '+lost);
        assert.ok(budget.snapshot().used.d1<=49);
        assert.ok(['C_DETAIL_FINAL_RECORDED','C_DETAIL_ADMITTED'].includes(result.outcome),result.outcome);
        await assertCDetailContinued(h,result,single);
      }catch(error){fault=error;}
      throw Error('lost Worker reply');
    }};
  const run=(phase,pins={})=>runCDetailContinuation({...ctx,phase,env:{...env,...pins}},scope);
  const prepare='C_PREPARE_DETAIL_CONTINUATION',apply='C_DETAIL_CONTINUATION';
  await assert.rejects(run(prepare,{ROUND_C_DETAIL_READY_SHA256:'b'.repeat(64)}),/READY_DRIFT/);
  await assert.rejects(run(prepare,{ORIGIN_FENCE_SHA256:'0'.repeat(64)}),/FENCE_DRIFT/);
  assert.equal(calls,0);
  const plan=await run(prepare);
  assert.equal(plan.nextStage,single?'FINAL':'DETAIL');
  approval='Approved #348 C DETAIL continuation SHA-256: '+plan.approvalSha256;
  const recorded=await run(apply).catch(error=>{throw fault??error;});
  assert.ifError(fault);
  assert.ok(lost);
  assert.equal(recorded.cDetailContinuationSha256,result.continuationDigest);
  const reads=h.reads();
  h.env.CF_VERSION_METADATA={id:'88883377-9999-4999-8999-999999999999'};
  assert.deepEqual(await run(apply),recorded);
  assert.deepEqual(await run('C_DETAIL_CONTINUATION_READ'),recorded);
  assert.deepEqual(await h.runContinuation({grantDigest:selection.grantDigest,externalFenceDigest:fence}),{outcome:'RECONCILE'});
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_detail_continuations')).n,1);
  assert.deepEqual([h.posts(),h.reads(),calls],[posts,reads,1]);
});

for(const [parked,workerd,label] of [[true,true,'Workerd parked'],[false,false,'SQLite completed B']])
test('protected C recurring DETAIL PAUSE '+label+' retires the one sender before independent attachment',async t=>{
  const fence=parked?'af'.repeat(32):'e'.repeat(64);
  protectedCDailyFences.set(t,fence);
  if(!parked)protectedCAdoptionFixtures.add(t);
  const h=await setupCRecurringDetailPause(t,{prodProfile:true,workerd,parked,seedPauseGrant:false});
  const {runCDetailRecurringPause}=await import('../scripts/prod-issue348-c-detail-recurring-pause.mjs');
  const {releaseCRecurringDetailPauseReaderDigest,transitionReleaseCRecurringDetailPause}=require('../dist/sheets/release-c-detail-recurring-pause.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const p=h.next,version=h.env.CF_VERSION_METADATA.id,hash=s=>createHash('sha256').update(s).digest('hex');
  const scope={round_id:round,spreadsheet_id:'book'},seed=await h.read('SELECT * FROM serial_pilot_release_c_detail_recurring_lineage');
  const posts=h.posts(),reads=h.reads(),calls=[],usage=[];
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',ISSUE348_ROUND_READ_ENABLED:'true'});
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const dispatch=await releaseCRecurringDetailPauseReaderDigest(email,'DISPATCH');
  const observe=await releaseCRecurringDetailPauseReaderDigest(email,'OBSERVE');
  let approved,late=false,grants=0,observed;
  const ctx={version,sha:'1'.repeat(40),databaseId:'mock-d1',backupCreatedAt:Date.now(),DB:h.db,
    env:{ORIGIN_FINGERPRINT:seed.incident_fingerprint,ROUND_ID_SHA256:hash(round),ROUND_C_DETAIL_CONTINUATION_SHA256:p.continuationDigest,
      ROUND_C_DETAIL_STAGE_INDEX:'2',EXPECTED_WORKER_VERSION_SHA256:hash(version),ORIGIN_FENCE_SHA256:fence,ORIGIN_WRITER_SHA256:hash(email),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,args=[])=>{
      const query=late?sql.replaceAll("strftime('%Y-%m','now','+7 hours')","strftime('%Y-%m','now','+7 hours','+1 month')"):sql;
      if(sql.includes('INSERT INTO'))grants++;
      return (await h.db.prepare(query).bind(...args.map(String)).all()).results;
    },
    verifyProfile:async(id,flags)=>{assert.equal(id,version);assert.equal(flags.ISSUE348_ROUND_C_DETAIL_RECURRING_PAUSE_ENABLED,'true');},
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),cDetailRecurringPauseDispatchReaderSha256:dispatch,
      cDetailRecurringPauseObserveReaderSha256:observe}),
    requireOwnerApproval:async line=>assert.equal(line,'Approved #348 C recurring DETAIL PAUSE '+(calls.length?'OBSERVE':'DISPATCH')+' SHA-256: '+approved),
    preflightWrite:async()=>{},
    admin:async body=>{
      assert.equal(body.stage,'C_DETAIL_RECURRING_PAUSE');
      assert.equal(body.jobId,successorJobId);
      const expected=calls.length?'OBSERVE':'DISPATCH';
      calls.push(body.mode);
      assert.equal(body.mode,expected);
      assert.deepEqual(body.selection,{roundId:round,cJobId:successorJobId,receiptDigest:seed.receipt_digest,planDigest:seed.plan_digest,
        continuationDigest:p.continuationDigest,operationToken:p.operationToken,leaseToken:p.leaseToken,stageIndex:2,itemId:orderedSuccessorDetailIds[1],
        grantDigest:approved,externalFenceDigest:fence});
      const budget=new InvocationBindingBudget({d1:50,queue:1}),env={...h.env,DB:budget.wrapD1(h.db)};
      const result=await transitionReleaseCRecurringDetailPause(env,cJob,body.selection,body.mode);
      usage.push(budget.snapshot().used.d1);
      if(body.mode==='OBSERVE')observed=result;
      throw Error('synthetic recurring notice Worker response dropped');
    },
  };
  const run=(phase,overrides={})=>runCDetailRecurringPause({...ctx,phase,...overrides},scope);
  const prepare='C_PREPARE_DETAIL_RECURRING_PAUSE_DISPATCH',send='C_DETAIL_RECURRING_PAUSE_DISPATCH',read='C_DETAIL_RECURRING_PAUSE_READ';
  const observePhase='C_DETAIL_RECURRING_PAUSE_OBSERVE',prepareObservation='C_PREPARE_DETAIL_RECURRING_PAUSE_OBSERVE';
  await assert.rejects(run(prepare,{env:{...ctx.env,ROUND_C_DETAIL_CONTINUATION_SHA256:'a'.repeat(64)}}),/PIN_DRIFT/);
  await assert.rejects(run(prepare,{env:{...ctx.env,ORIGIN_FENCE_SHA256:'2'.repeat(64)}}),/LINEAGE|FENCE/);
  await assert.rejects(run(prepare,{env:{...ctx.env,ROUND_C_DETAIL_STAGE_INDEX:'3'}}),/NOT_READY|PIN_DRIFT|LINEAGE/);
  late=true;
  assert.equal((await run(prepare)).status,'C_DETAIL_RECURRING_PAUSE_HISTORICAL_RECONCILE');
  late=false;
  const prepared=await run(prepare);
  approved=prepared.approvalSha256;
  assert.equal(prepared.status,'C_DETAIL_RECURRING_PAUSE_PREPARED');
  assert.equal(h.reads(),reads);
  assert.equal(grants,0);
  const lost=await run(send);
  t.diagnostic('Protected recurring PAUSE dispatch D1 '+usage.join('/'));
  assert.equal(lost.status,'C_DETAIL_RECURRING_PAUSE_NEEDS_OBSERVATION');
  assert.equal(h.posts(),posts+1);
  assert.equal((await run(send)).status,lost.status);
  assert.equal((await run(prepareObservation)).status,'C_DETAIL_RECURRING_PAUSE_APPROVAL_PENDING');
  assert.equal(grants,1);
  await h.revoke(approved);
  approved=(await run(prepareObservation)).approvalSha256;
  const applied=await run(observePhase);
  await assertCRecurringDetailPaused(h,observed);
  assert.equal(applied.status,'C_DETAIL_RECURRING_PAUSE_RECORDED');
  assert.match(applied.cDetailPauseSha256,/^[a-f0-9]{64}$/);
  await h.revoke(approved);
  const after=h.reads();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  assert.equal((await h.recurringPauseHistory(approved)).pauseDigest,applied.cDetailPauseSha256);
  late=true;
  assert.deepEqual(await run(read,{version:h.replacement}),applied);
  assert.deepEqual(await run(observePhase),applied);
  assert.deepEqual(await run(send),applied);
  assert.deepEqual(calls,['DISPATCH','OBSERVE']);
  assert.equal(grants,2);
  assert.equal(h.posts(),posts+1);
  assert.equal(h.reads(),after);
  assert.equal(usage.length,2);
  assert.ok(usage.every(n=>n<=49));
  t.diagnostic(label+' protected recurring PAUSE D1 '+usage.join('/'));
  assert.ok(!JSON.stringify(applied).includes(p.itemId));
});

test('protected 0116 refuses a local empty plan before issuing any provider request',async t=>{
  const h=await setupCFinalAdmission(t,{workerd:false,parked:true});
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production'});
  const before=[h.reads(),h.posts()];
  assert.deepEqual(await h.runFinal(),{outcome:'RECONCILE'});
  assert.deepEqual([h.reads(),h.posts()],before);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_final_admissions')).n,0);
});

test('protected 0117 refuses a local FINAL receipt before attempting PAUSE',async t=>{
  const h=await setupCFinalAdmission(t,{parked:true});
  const r=await h.runFinal();
  assert.equal(r.outcome,'C_FINAL_ADMITTED');
  await h.revokeFinal();
  const {transitionReleaseCFinalNotice,releaseCFinalNoticeReaderDigest}=require('../dist/sheets/release-c-final-notice.js');
  const grant='87'.repeat(32),fence=h.selection.externalFenceDigest,writer='3388bcda-9999-4999-8999-999999999999';
  const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  await h.db.prepare(`INSERT INTO serial_pilot_release_c_final_notice_grants
    (grant_digest,round_id,admission_token,admission_digest,phase,mode,observer_attempt_token,worker_version,reader_digest,
      external_fence_digest,approved_at,expires_at)
    VALUES(?,?,?,?,'PAUSE','DISPATCH',NULL,?,?,?,${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+40 seconds'))`)
    .bind(grant,round,r.admissionToken,r.admissionDigest,writer,
      await releaseCFinalNoticeReaderDigest(email,'PAUSE','DISPATCH'),fence).run();
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',CF_VERSION_METADATA:{id:writer},ISSUE348_ROUND_C_FINAL_NOTICE_ENABLED:'true'});
  h.configureClose({stage:'C_FINAL_NOTICE'});
  const before=[h.posts(),h.reads()];
  const request={roundId:round,cJobId:successorJobId,admissionToken:r.admissionToken,admissionDigest:r.admissionDigest,
    operationToken:h.selection.operationToken,leaseToken:h.selection.leaseToken,grantDigest:grant,externalFenceDigest:fence,phase:'PAUSE'};
  assert.deepEqual(await transitionReleaseCFinalNotice(h.env,h.cJob,request,'DISPATCH'),{outcome:'RECONCILE'});
  assert.deepEqual([h.posts(),h.reads()],before);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_final_notice_attempts')).n,0);
});

for(const count of [0,1,3])test('protected 0116 independently proves '+['empty','singleton','two','three'][count]+' DETAIL',async t=>{
  await proveProtectedFinal(t,count);
});

async function proveProtectedFinal(t,count,terminal){
  const withDetail=count===1,operatorFinal=count!==1;
  if(!terminal)protectedCDailyFences.set(t,'af'.repeat(32));
  const h=await setupCFinalAdmission(t,{workerd:true,parked:true,withDetail,withRecurring:count>1?count:false,operatorFinal,terminal});
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production'});
  const posts=h.posts(),reads=h.reads();
  assert.deepEqual(await h.runFinal({externalFenceDigest:'7'.repeat(64)}),{outcome:'RECONCILE'});
  assert.deepEqual([h.posts(),h.reads()],[posts,reads]);
  if(operatorFinal){
    const {runCFinalAdmission}=await import('../scripts/prod-issue348-c-final-admission.mjs');
    const {releaseCFinalAdmissionReaderDigest}=require('../dist/sheets/release-c-final-admission.js');
    const version=h.env.CF_VERSION_METADATA.id;
    const hash=value=>createHash('sha256').update(value).digest('hex');
    const env={ORIGIN_FINGERPRINT:h.scope.incident_fingerprint,ROUND_ID_SHA256:hash(round),
      ORIGIN_FENCE_SHA256:h.selection.externalFenceDigest,ORIGIN_WRITER_SHA256:hash(email),
      ROUND_C_FINAL_CURSOR_SHA256:h.selection.cursorDigest,ROUND_C_DETAIL_STAGE_INDEX:String(Math.max(1,count)),
      EXPECTED_WORKER_VERSION_SHA256:hash(version),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'};
    let approval,record,fault,calls=0;
    const ctx={version,sha:'a'.repeat(40),databaseId:'synthetic',backupCreatedAt:Date.now(),
      d1:async(sql,params=[])=>{
        assert.ok(params.length<=100);
        const rows=await h.db.prepare(sql).bind(...params.map(String)).all();
        assert.ok(rows.success);
        return rows.results;
      },
      verifyProfile:async(_,flags)=>assert.equal(flags.ISSUE348_ROUND_C_FINAL_ADMISSION_ENABLED,'true'),
      getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),
        cFinalAdmissionReaderSha256:await releaseCFinalAdmissionReaderDigest(email)}),
      requireOwnerApproval:async value=>assert.equal(value,approval),preflightWrite:async()=>{},
      admin:async({action,stage,mode,jobId,selection})=>{
        calls++;
        try{
          assert.deepEqual([action,stage,mode,jobId],['RUN_SCOPED_STAGE','C_FINAL_ADMIT','RUN',successorJobId]);
          Object.assign(h.selection,selection);
          record=await h.metered();
          t.diagnostic('protected 0116 D1 '+record.budget.used.d1);
          assert.equal(record.result.outcome,'C_FINAL_ADMITTED');
          assert.equal(record.result.itemCount,count);
          assert.ok(record.budget.used.d1<=49);
        }catch(error){fault=error;}
        throw Error('lost Worker reply');
      }};
    const run=(phase,pins={})=>runCFinalAdmission({...ctx,phase,env:{...env,...pins}},{round_id:round,spreadsheet_id:'book'});
    const prepare='C_PREPARE_FINAL_ADMISSION';
    await assert.rejects(run(prepare,{ROUND_C_FINAL_CURSOR_SHA256:'b'.repeat(64)}),/CURSOR_DRIFT/);
    await assert.rejects(run(prepare,{ORIGIN_FENCE_SHA256:'0'.repeat(64)}),/FENCE_DRIFT/);
    assert.equal(calls,0);
    if(count>1)await assert.rejects(run(prepare,{ROUND_C_DETAIL_STAGE_INDEX:'1'}),/STAGE_REQUIRED/);
    const plan=await run(prepare);
    approval='Approved #348 C FINAL admission SHA-256: '+plan.approvalSha256;
    const receipt=await run('C_FINAL_ADMISSION').catch(error=>{throw fault??error;});
    assert.ifError(fault);
    assert.equal(receipt.cFinalAdmissionSha256,record.result.admissionDigest);
    const reads=h.reads();
    assert.deepEqual(await run('C_FINAL_ADMISSION'),receipt);
    assert.deepEqual(await run('C_FINAL_ADMISSION_READ'),receipt);
    assert.deepEqual([calls,h.reads(),h.posts()],[1,reads,posts]);
    await h.revokeFinal();
    await verifyProtectedFinalNotice(t,h,record.result,ctx,env,!terminal);
    return;
  }
  const {result,budget}=await h.metered();
  t.diagnostic('protected 0116 D1 '+budget.used.d1);
  assert.equal(result.outcome,'C_FINAL_ADMITTED');
  assert.ok(budget.used.d1<=49);
  assert.equal(result.itemCount,count);
  assert.equal(h.posts(),posts);
  assert.ok(h.reads()>reads);
  const verifiedReads=h.reads();
  await h.revokeFinal();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  assert.deepEqual(await h.history(),result);
  assert.equal(h.reads(),verifiedReads);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_final_admissions')).n,1);
  await refuseExpiredFinalSpend(t,h,result);

}

async function refuseExpiredFinalSpend(t,h,admission){
  const {releaseCFinalNoticeReaderDigest,transitionReleaseCFinalNotice}=require('../dist/sheets/release-c-final-notice.js');
  const {stableNoticeTimestamp}=require('../dist/sheets/stable-edit-notice.js');
  if(stableNoticeTimestamp()===h.scope.ready_stamp)await new Promise(resolve=>setTimeout(resolve,1050-Date.now()%1000));
  const grant='87'.repeat(32),worker=h.replacement;
  const {operationToken,leaseToken,externalFenceDigest}=h.selection;
  const key={roundId:round,cJobId:successorJobId,admissionToken:admission.admissionToken,admissionDigest:admission.admissionDigest,
    operationToken,leaseToken,grantDigest:grant,externalFenceDigest,phase:'PAUSE'};
  Object.assign(h.env,{ISSUE348_ROUND_C_FINAL_NOTICE_ENABLED:'true'});
  h.configureClose({stage:'C_FINAL_NOTICE',phase:'PAUSE'});
  const row=await h.db.prepare(`INSERT INTO serial_pilot_release_c_final_notice_grants
    (grant_digest,round_id,admission_token,admission_digest,phase,mode,observer_attempt_token,worker_version,reader_digest,
      external_fence_digest,approved_at,expires_at)
    VALUES(?,?,?,?,'PAUSE','DISPATCH',NULL,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),
      strftime('%Y-%m-%dT%H:%M:%fZ','now','+40 seconds')) RETURNING expires_at`)
    .bind(grant,round,admission.admissionToken,admission.admissionDigest,worker,
      await releaseCFinalNoticeReaderDigest(email,'PAUSE','DISPATCH'),externalFenceDigest).first();
  const posts=h.posts(),batch=h.db.batch.bind(h.db);
  let delayed=false;
  const db={prepare:h.db.prepare.bind(h.db),batch:async statements=>{
    const result=await batch(statements);
    if(!delayed&&result[1]?.results?.[0]?.dispatch_token){
      delayed=true;
      t.mock.method(Date,'now',()=>Date.parse(row.expires_at));
    }
    return result;
  }};
  assert.deepEqual(await transitionReleaseCFinalNotice({...h.env,DB:db},h.cJob,key,'DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(delayed,true);
  assert.equal(h.posts(),posts);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_final_notice_spends')).n,1);
  assert.deepEqual(await transitionReleaseCFinalNotice(h.env,h.cJob,key,'DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts);
}

function noticeClock(t,h,workerd){
  const {stableNoticeTimestamp}=require('../dist/sheets/stable-edit-notice.js');
  const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  return async previous=>{
    if(workerd){
      if(stableNoticeTimestamp()===previous)await new Promise(resolve=>setTimeout(resolve,1050-Date.now()%1000));
    }else{
      const at=await h.read(`SELECT ${now} AS now`),clock=new DatabaseSync(':memory:'),following=new Date(Date.parse(at.now)+1000).toISOString();
      t.after(()=>clock.close());
      h.sql.function('strftime',{varargs:true},(...args)=>clock.prepare(
        `SELECT strftime(${args.map(()=>'?').join(',')}) AS value`).get(...args.map(value=>value==='now'?following:value)).value);
      h.setFinalNoticeClock((await h.read("SELECT strftime('%Y-%m-%d %H:%M:%S','now','+7 hours') AS stamp")).stamp);
    }
  };
}

async function verifyMixedRoundReplay(h,parked,readyObserver){
  const reads=h.reads(),posts=h.posts();
  const {handleAdmin}=require('../dist/admin/handler.js');
  h.env.ISSUE348_ROUND_CLOSE_ENABLED='true';
  h.env.ISSUE348_ROUND_MIXED_CLOSE_ENABLED='true';
  h.env.ADMIN_TOKEN='synthetic-scoped-close-token-only-for-test';
  const fingerprint=(await h.read('SELECT fingerprint FROM serial_pilot_release_round_scopes WHERE round_id=?',round)).fingerprint;
  const call=async (action,extra={})=>handleAdmin(new Request('https://example.invalid/admin/stable-sync/serial-round-recovery',{
    method:'POST',
    headers:{authorization:'Bearer '+h.env.ADMIN_TOKEN,'x-malipang-expected-worker-version':h.env.CF_VERSION_METADATA.id},
    body:JSON.stringify({action,roundId:round,fingerprint,...extra})
  }),h.env,{});
  const prepared=await call('PREPARE_ROUND_CLOSE');
  assert.equal(prepared.status,200);
  const preview=await prepared.json();
  assert.equal(preview.outcome,'READY');
  assert.match(preview.resultDigest,/^[a-f0-9]{64}$/);
  h.env.APP_ENV='production';
  h.env.RUNTIME_MODE='production';
  assert.equal((await call('CLOSE_ROUND')).status,409);
  assert.equal((await call('RETIRE_SCOPED_ROUND')).status,409);
  const closeGrantDigest='5'.repeat(64);
  const exactClose={expectedResultDigest:preview.resultDigest,closeGrantDigest};
  assert.equal((await call('CLOSE_ROUND',{expectedResultDigest:preview.resultDigest})).status,409);
  assert.equal((await call('CLOSE_ROUND',exactClose)).status,409);
  await h.db.prepare("INSERT INTO serial_pilot_release_round_close_grants VALUES(?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes'))")
    .bind(closeGrantDigest,round,'book',fingerprint,preview.resultDigest,h.env.CF_VERSION_METADATA.id).run();
  assert.equal((await call('CLOSE_ROUND',{...exactClose,expectedResultDigest:'0'.repeat(64)})).status,409);
  h.env.ISSUE348_ROUND_MIXED_CLOSE_ENABLED='false';
  assert.equal((await call('CLOSE_ROUND',exactClose)).status,409);
  h.env.ISSUE348_ROUND_MIXED_CLOSE_ENABLED='true';
  assert.equal((await h.read('SELECT count(*) AS total FROM serial_pilot_release_round_mixed_closes WHERE round_id=?',round)).total,0);
  const both=await Promise.all([call('CLOSE_ROUND',exactClose),call('CLOSE_ROUND',exactClose)]);
  assert.deepEqual(both.map(r=>r.status),[200,200]);
  const [first,second]=await Promise.all(both.map(r=>r.json()));
  assert.deepEqual(first,second);
  assert.equal(first.outcome,'CLOSED');
  assert.equal(first.resultDigest,preview.resultDigest);
  assert.equal((await call('CLOSE_ROUND',{...exactClose,expectedResultDigest:'0'.repeat(64)})).status,409);
  const expected = [
    [jobId,parked?'PARKED':'VERIFIED',successorJobId],
    [successorJobId,'VERIFIED',null],
  ];
  if(parked) expected.push(
    ['e1c2d333-3333-4333-8333-333333333333','RECONCILE',null],
    ['e1c2d444-4444-4444-8444-444444444444','NOT_STARTED',null],
  );
  assert.equal(first.selected,expected.length);
  assert.deepEqual(Object.fromEntries(first.results.map(r=>[r.jobId,[r.category,r.successorJobId]])),
    Object.fromEntries(expected.map(([id,category,successor])=>[id,[category,successor]])));
  assert.equal((await h.read('SELECT count(*) AS total FROM serial_pilot_release_round_mixed_closes WHERE round_id=?',round)).total,1);
  h.env.CF_VERSION_METADATA={id:readyObserver};
  h.env.ISSUE348_ROUND_MIXED_CLOSE_ENABLED='false';
  const reread=await call('READ_ROUND_RESULT');
  assert.equal(reread.status,200);
  assert.deepEqual(await reread.json(),{...first,servedVersion:readyObserver});
  assert.deepEqual([h.reads(),h.posts()],[reads,posts]);
}

async function verifyProtectedFinalNotice(t,h,admitted,base,env,workerd){
  const nextNoticeSecond=noticeClock(t,h,workerd);
  const {runCFinalNotice}=await import('../scripts/prod-issue348-c-final-notice.mjs');
  const {releaseCFinalNoticeReaderDigest,transitionReleaseCFinalNotice}=require('../dist/sheets/release-c-final-notice.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const hash=value=>createHash('sha256').update(value).digest('hex');
  Object.assign(h.env,{ISSUE348_ROUND_C_FINAL_NOTICE_ENABLED:'true'});
  const posts=h.posts(),usage=[],calls=[];
  let prior=admitted.admissionDigest,previous=h.scope.ready_stamp;
  for(const phase of ['PAUSE','READY']){
    const writer=phase==='PAUSE'?'3388bcda-9999-4999-8999-999999999999':'3388bcda-6666-4666-8666-666666666666';
    const reader=phase==='PAUSE'?'3388bcda-7777-4777-8777-777777777777':'3388bcda-5555-4555-8555-555555555555';
    h.configureClose({stage:'C_FINAL_NOTICE',phase});
    await nextNoticeSecond(previous);
    let approval,exception,observation;
    const run=async (step,override={})=>{
      const version=step.endsWith('OBSERVE')?reader:writer;
      const ctx={...base,version,phase:step,backupCreatedAt:Date.now(),
        env:{...env,EXPECTED_WORKER_VERSION_SHA256:hash(version),ROUND_C_FINAL_ADMISSION_SHA256:admitted.admissionDigest,
          ROUND_C_FINAL_PRIOR_SHA256:prior,...override},getScope:async()=>({
          workbookSha256:hash('book'),writerSha256:hash(email),
          ['cFinalNotice'+phase+'DispatchReaderSha256']:await releaseCFinalNoticeReaderDigest(email,phase,'DISPATCH'),
          ['cFinalNotice'+phase+'ObserveReaderSha256']:await releaseCFinalNoticeReaderDigest(email,phase,'OBSERVE')}),
        verifyProfile:async(_,flags)=>assert.equal(flags.ISSUE348_ROUND_C_FINAL_NOTICE_ENABLED,'true'),
        requireOwnerApproval:async value=>assert.equal(value,approval),
        admin:async body=>{
          calls.push([body.selection.phase,body.mode]);
          try{
            assert.deepEqual([body.action,body.stage,body.jobId,body.selection.admissionDigest],
              ['RUN_SCOPED_STAGE','C_FINAL_NOTICE',successorJobId,admitted.admissionDigest]);
            const budget=new InvocationBindingBudget({d1:49,queue:1});
            h.env.CF_VERSION_METADATA={id:version};
            const result=await transitionReleaseCFinalNotice({...h.env,DB:budget.wrapD1(h.db)},h.cJob,body.selection,body.mode);
            usage.push(budget.snapshot().used.d1);
            if(body.mode==='OBSERVE'){
              assert.equal(result.outcome,'C_FINAL_NOTICE_OBSERVED');
              observation=result;
            }else assert.equal(result.outcome,'RECONCILE');
          }catch(error){exception=error;}
          throw Error('lost Worker acknowledgement');
        }};
      try{return await runCFinalNotice(ctx,{round_id:round,spreadsheet_id:'book'});}
      finally{if(exception)throw exception;}
    };
    const prefix='C_FINAL_'+phase+'_',prepare='C_PREPARE_FINAL_'+phase+'_';
    await assert.rejects(run(prepare+'DISPATCH',{ROUND_C_FINAL_ADMISSION_SHA256:'0'.repeat(64)}),/PIN_DRIFT/);
    const dispatch=await run(prepare+'DISPATCH');
    approval='Approved #348 C FINAL '+phase+' DISPATCH SHA-256: '+dispatch.approvalSha256;
    const lost=await run(prefix+'DISPATCH');
    assert.equal(lost.status,prefix+'NEEDS_OBSERVATION');
    assert.deepEqual(await run(prefix+'DISPATCH'),lost);
    const spent=await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_final_notice_spends s JOIN serial_pilot_release_c_final_notice_attempts a USING(attempt_token) WHERE a.phase=?',phase);
    assert.equal(spent.n,1);
    await h.db.prepare(`UPDATE serial_pilot_release_c_final_notice_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE round_id=? AND grant_digest=?`).bind(round,dispatch.approvalSha256).run();
    const observe=await run(prepare+'OBSERVE');
    approval='Approved #348 C FINAL '+phase+' OBSERVE SHA-256: '+observe.approvalSha256;
    const retained=await run(prefix+'OBSERVE');
    assert.equal(retained.cFinalObservationSha256,observation.observationDigest);
    assert.deepEqual(await run(prefix+'OBSERVE'),retained);
    await h.db.prepare(`UPDATE serial_pilot_release_c_final_notice_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE round_id=? AND grant_digest=?`).bind(round,observe.approvalSha256).run();
    previous=(await h.read('SELECT next_stamp FROM serial_pilot_release_c_final_notice_receipts WHERE phase=?',phase)).next_stamp;
    prior=observation.observationDigest;
  }
  assert.equal(h.posts(),posts+2);
  assert.deepEqual(calls,[['PAUSE','DISPATCH'],['PAUSE','OBSERVE'],['READY','DISPATCH'],['READY','OBSERVE']]);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_final_closed WHERE round_id=?',round)).n,1);
  await verifyMixedRoundReplay(h,workerd,h.replacement);
  t.diagnostic('protected 0117 D1 '+usage.join('/'));
}

async function setupProtectedCRecurringDetailSend(t,{parked=false,workerd=false,loseSpend=false}={}){
  const {runCDetailRecurringSend}=await import('../scripts/prod-issue348-c-detail-recurring-send.mjs');
  const {dispatchReleaseCRecurringDetailLedger,releaseCRecurringDetailLedgerAuthorityDigest}=require('../dist/sheets/release-c-detail-recurring-ledger.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const fence=parked?'af'.repeat(32):'e'.repeat(64);
  protectedCDailyFences.set(t,fence);
  if(!parked)protectedCAdoptionFixtures.add(t);
  const h=await setupCRecurringDetailLedger(t,{parked,workerd,seedRecurringLedgerGrant:false});
  const p=await h.read('SELECT * FROM serial_pilot_release_c_detail_recurring_pause_positive WHERE operation_token=?',h.next.operationToken);
  assert.equal(p.stage_index,2);
  assert.equal(p.item_id,orderedSuccessorDetailIds[1]);
  const version=h.env.CF_VERSION_METADATA.id,hash=value=>createHash('sha256').update(value).digest('hex');
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',ISSUE348_ROUND_READ_ENABLED:'true'});
  const scope={round_id:round,spreadsheet_id:'book'},job={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const posts=h.posts(),reads=h.reads();
  let selection,approved,usage,grants=0,calls=0,spends=0;
  const db={prepare:h.db.prepare.bind(h.db),batch:async parts=>{
    const results=await h.db.batch(parts);
    if(results.some(row=>row.results[0]?.dispatch_token)){
      spends++;
      if(loseSpend)throw Error('synthetic D1 spend receipt ACK loss');
    }
    return results;
  }};
  const ctx={sha:'1'.repeat(40),databaseId:'fixture',version,backupCreatedAt:Date.now(),DB:h.db,
    env:{ORIGIN_FINGERPRINT:p.incident_fingerprint,ROUND_ID_SHA256:hash(round),ORIGIN_FENCE_SHA256:fence,ORIGIN_WRITER_SHA256:hash(email),
      EXPECTED_WORKER_VERSION_SHA256:hash(version),ROUND_C_DETAIL_PAUSE_SHA256:p.detail_pause_digest,
      ROUND_C_DETAIL_CONTINUATION_SHA256:p.continuation_digest,ROUND_C_DETAIL_STAGE_INDEX:'2'},
    d1:async(sql,args=[])=>{
      const rows=(await h.db.prepare(sql).bind(...args.map(String)).all()).results;
      if(sql.includes('INSERT INTO serial_pilot_release_c_detail_recurring_ledger_grants'))grants++;
      return rows;
    },
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),
      cDetailRecurringLedgerWriterSha256:await releaseCRecurringDetailLedgerAuthorityDigest(email,'DISPATCH')}),
    verifyProfile:async()=>{},preflightWrite:async()=>{},
    requireOwnerApproval:async phrase=>assert.equal(phrase,'Approved #348 C recurring DETAIL send SHA-256: '+approved),
    admin:async request=>{
      calls++;
      assert.equal(request.stage,'C_DETAIL_RECURRING_SEND');
      assert.equal(request.mode,'RUN');
      assert.equal(request.jobId,successorJobId);
      selection=request.selection;
      const invoke=(override={},env=h.env)=>dispatchReleaseCRecurringDetailLedger(env,job,{...selection,...override});
      for(const wrong of [{stageIndex:1},{stageIndex:3},{itemId:p.prior_item_id},{continuationDigest:'a3'.repeat(32)},{externalFenceDigest:'e1'.repeat(32)}])
        assert.deepEqual(await invoke(wrong),{outcome:'RECONCILE'});
      assert.equal(h.reads(),reads);
      const budget=new InvocationBindingBudget({d1:50,queue:1});
      assert.deepEqual(await invoke({},{...h.env,DB:budget.wrapD1(db)}),{outcome:'RECONCILE'});
      usage=budget.snapshot().used.d1;
      throw Error('synthetic Worker reply missing');
    }};
  const run=phase=>runCDetailRecurringSend({...ctx,phase},scope);
  if(parked){
    const {loadCDetailContinuationOrigin}=require('../dist/sheets/release-c-detail-continuation.js');
    let sealed;
    const snapshot={prepare:h.db.prepare.bind(h.db),batch:async statements=>{
      sealed=await h.db.batch(statements);
      return sealed;
    }};
    assert.ok(await loadCDetailContinuationOrigin(snapshot,'book',p,true));
    assert.equal(sealed.length,5);
    const substitute=async(index,patch)=>{
      const responses=sealed.map((row,i)=>i===index?{...row,results:[{...row.results[0],...patch}]}:row);
      const changed={prepare:snapshot.prepare,batch:async()=>responses};
      assert.equal(await loadCDetailContinuationOrigin(changed,'book',p,true),null);
    };
    await substitute(0,{prior_stage_index:2});
    await substitute(1,{detail_ready_digest:'c1'.repeat(32)});
    await substitute(2,{ledger_request_digest:'c2'.repeat(32)});
    await substitute(3,{detail_pause_digest:'c3'.repeat(32)});
    await substitute(4,{raw_ready_digest:'c4'.repeat(32)});
    const bridge=await h.read('SELECT receipt_digest FROM serial_pilot_release_c_park_bridges WHERE round_id=?',round);
    assert.ok(bridge);
    await assert.rejects(async()=>h.db.prepare(`UPDATE serial_pilot_release_c_park_bridges SET receipt_digest=?
      WHERE round_id=?`).bind('12'.repeat(32),round).run(),/bridge receipt immutable/);
    assert.equal((await h.read('SELECT receipt_digest FROM serial_pilot_release_c_park_bridges WHERE round_id=?',round)).receipt_digest,bridge.receipt_digest);
  }
  const exact=ctx.env.ORIGIN_FENCE_SHA256;
  ctx.env.ORIGIN_FENCE_SHA256='e1'.repeat(32);
  await assert.rejects(run('C_DETAIL_RECURRING_SEND'),/FENCE_DRIFT/);
  ctx.env.ORIGIN_FENCE_SHA256=exact;
  assert.equal(grants,0);
  assert.equal(calls,0);
  const plan=await run('C_PREPARE_DETAIL_RECURRING_SEND');
  assert.equal(plan.status,'C_DETAIL_RECURRING_SEND_PREPARED');
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts);
  approved=plan.approvalSha256;
  const receipt=await run('C_DETAIL_RECURRING_SEND');
  assert.equal(receipt.status,'C_DETAIL_RECURRING_SEND_NEEDS_PROOF');
  const p2=await h.spent();
  assert.equal(p2.stage_index,2);
  assert.equal(p2.item_id,orderedSuccessorDetailIds[1]);
  assert.equal(p2.operation_token,p.operation_token);
  assert.equal(p2.ledger_state,'IN_FLIGHT');
  assert.equal(receipt.cDetailRecurringRequestSha256,p2.ledger_request_digest);
  assert.ok(usage>0&&usage<=49);
  t.diagnostic('0115 guarded actor D1 '+usage);
  assert.equal(spends,1);
  assert.equal(grants,1);
  assert.equal(calls,1);
  const after=h.reads();
  assert.deepEqual(await h.send(h.env,{grantDigest:approved}),{outcome:'RECONCILE'});
  await h.revokeBusiness(approved);
  h.env.CF_VERSION_METADATA={id:h.replacement};
  assert.deepEqual(await run('C_DETAIL_RECURRING_SEND_READ'),receipt);
  assert.deepEqual(await run('C_DETAIL_RECURRING_SEND'),receipt);
  assert.equal(h.reads(),after);
  assert.equal(h.posts(),posts+Number(!loseSpend));
  assert.equal(calls,1);
  assert.equal(grants,1);
  assert.deepEqual(await h.state(),h.chosen);
  assert.equal(h.queue.length,0);
  return {...h,p,receipt,selection,approved};
}

test('protected 0115 C recurring DETAIL Workerd binds the parked bridge and handles reply loss without another POST',async t=>{
  await setupProtectedCRecurringDetailSend(t,{parked:true,workerd:true});
});
test('protected 0115 C recurring DETAIL SQLite records missing spend ACK without a POST',async t=>{
  await setupProtectedCRecurringDetailSend(t,{loseSpend:true});
});

async function protectedRecurringObservation(t,{workerd=false,parked=true,items=successorDetailItems}={}){
  const {runCDetailRecurringProof}=await import('../scripts/prod-issue348-c-detail-recurring-proof.mjs');
  const {releaseCRecurringDetailLedgerAuthorityDigest}=require('../dist/sheets/release-c-detail-recurring-ledger.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const fence=parked?'af'.repeat(32):'e'.repeat(64),hash=value=>createHash('sha256').update(value).digest('hex');
  protectedCDailyFences.set(t,fence);
  if(!parked)protectedCAdoptionFixtures.add(t);
  const h=await setupCRecurringDetailLedger(t,{workerd,parked,items});
  const posts=h.posts();
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',ISSUE348_ROUND_READ_ENABLED:'true'});
  const {result:out,budget:usage}=await h.metered(env=>h.send(env));
  t.diagnostic('0115 seeded synthetic spend uses '+usage.used.d1+' bindings');
  assert.deepEqual(out,{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  const p=await h.read('SELECT * FROM serial_pilot_release_c_detail_recurring_ledger_spent WHERE operation_token=?',h.next.operationToken);
  const version='88883377-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  assert.equal(p.stage_index,2);
  const reads=h.reads();
  h.env.CF_VERSION_METADATA={id:version};
  let calls=0,approval,lost=false,resolved;
  const db={prepare:h.db.prepare.bind(h.db),batch:async statements=>{
    const committed=await h.db.batch(statements);
    if(committed.at(-1)?.results?.[0]?.proof_digest&&statements.length===3){
      lost=true;
      throw Error('synthetic original proof ACK loss');
    }
    return committed;
  }};
  const env={ORIGIN_FINGERPRINT:p.incident_fingerprint,ROUND_ID_SHA256:hash(round),ORIGIN_FENCE_SHA256:fence,ORIGIN_WRITER_SHA256:hash(email),
    EXPECTED_WORKER_VERSION_SHA256:hash(version),ROUND_C_DETAIL_RECURRING_REQUEST_SHA256:p.ledger_request_digest,ROUND_C_DETAIL_STAGE_INDEX:'2'};
  const ctx={env,DB:h.db,sha:'1'.repeat(40),databaseId:'fixture',version,backupCreatedAt:Date.now(),
    d1:async(sql,args=[])=>{
      const result=await h.db.prepare(sql).bind(...args.map(String)).all();
      assert.ok(result.success);
      return result.results;
    },
    verifyProfile:async(_,flags)=>assert.equal(flags.ISSUE348_ROUND_C_DETAIL_RECURRING_LEDGER_ENABLED,'true'),
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),
      cDetailRecurringProofReaderSha256:await releaseCRecurringDetailLedgerAuthorityDigest(email,'OBSERVE')}),
    preflightWrite:async()=>{},requireOwnerApproval:async phrase=>assert.equal(phrase,approval),
    admin:async({stage,mode,jobId,selection})=>{
      calls++;
      assert.deepEqual([stage,mode,jobId],['C_DETAIL_RECURRING_PROOF','OBSERVE',successorJobId]);
      for(const changes of [{stageIndex:3},{itemId:p.prior_item_id},{externalFenceDigest:'c4'.repeat(32)},{dispatchToken:p.ledger_prepare_token}])
        assert.deepEqual(await h.observe({...selection,...changes}),{outcome:'RECONCILE'});
      assert.equal(h.reads(),reads);
      const budget=new InvocationBindingBudget({d1:50,queue:1});
      resolved=await h.observe(selection,{...h.env,DB:budget.wrapD1(db)});
      t.diagnostic('0115 observer D1 '+budget.snapshot().used.d1);
      throw Error('synthetic lost OBSERVE response');
    }};
  const scope={round_id:round,spreadsheet_id:'book'};
  const run=phase=>runCDetailRecurringProof({...ctx,phase},scope);
  const prepare='C_PREPARE_DETAIL_RECURRING_PROOF';
  assert.equal((await run(prepare)).status,'C_DETAIL_RECURRING_PROOF_WRITER_PENDING');
  await h.revokeBusiness();
  for(const [key,value] of [['ROUND_C_DETAIL_STAGE_INDEX','3'],['ROUND_C_DETAIL_RECURRING_REQUEST_SHA256','33'.repeat(32)],
    ['ORIGIN_FENCE_SHA256','ab'.repeat(32)]]){
    await assert.rejects(runCDetailRecurringProof({...ctx,phase:prepare,env:{...env,[key]:value}},scope),/NOT_READY|REQUEST_DRIFT|FENCE_DRIFT/);
  }
  const plan=await run(prepare);
  assert.equal(plan.status,'C_DETAIL_RECURRING_PROOF_PREPARED');
  assert.equal(h.reads(),reads);
  approval='Approved #348 C recurring DETAIL proof SHA-256: '+plan.approvalSha256;
  const result=await run('C_OBSERVE_DETAIL_RECURRING_PROOF').catch(async err=>{
    const sealed=await h.read('SELECT COUNT(*) AS n FROM serial_pilot_release_c_detail_recurring_ledger_proofs');
    t.diagnostic('0115 synthetic observe attempts '+calls+', reads '+(h.reads()-reads)+', receipts '+sealed.n+', outcome '+resolved?.outcome);
    throw err;
  });
  assert.equal(result.status,'C_RECURRING_DETAIL_LEDGER_VERIFIED');
  assert.equal(result.cDetailRecurringProofSha256,resolved.proofDigest);
  assert.equal(lost,true);
  assert.equal(calls,1);
  assert.equal(h.posts(),posts+1);
  const verified=await h.read('SELECT proof_digest FROM serial_pilot_release_c_detail_recurring_ledger_proofs WHERE operation_token=?',p.operation_token);
  assert.equal(verified.proof_digest,result.cDetailRecurringProofSha256);
  const after=h.reads();
  await h.revokeBusiness(plan.approvalSha256);
  h.env.CF_VERSION_METADATA={id:h.replacement};
  assert.deepEqual(await run('C_DETAIL_RECURRING_PROOF_READ'),result);
  assert.deepEqual(await run('C_OBSERVE_DETAIL_RECURRING_PROOF'),result);
  assert.deepEqual([calls,h.posts(),h.reads(),h.queue.length],[1,posts+1,after,0]);
  return {h,p,ctx,scope,result,fence,hash};
}
for(const workerd of [false,true])test('protected 0115 recurring proof closes exactly one spent row '+(workerd?'Workerd':'SQLite'),async t=>{
  await protectedRecurringObservation(t,{workerd,parked:true});
});

for(const workerd of [false,true])test('protected 0119 recurring READY confirms a terminal ordinal exactly once '+(workerd?'Workerd':'SQLite through FINAL'),async t=>{
  const ready=await completeProtectedTerminalReady(t,workerd);
  if(!workerd)await proveProtectedFinal(t,2,ready);
});

async function completeProtectedTerminalReady(t,workerd){
  const {h,p,ctx,scope,result,fence,hash}=await protectedRecurringObservation(t,{workerd,parked:workerd,items:successorDetailItems.slice(0,2)});
  const {runCDetailRecurringReady}=await import('../scripts/prod-issue348-c-detail-recurring-ready.mjs');
  const {transitionReleaseCRecurringDetailReady,releaseCRecurringDetailReadyReaderDigest,loadCRecurringDetailReadyOrigin}=
    require('../dist/sheets/release-c-detail-recurring-ready.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const {stableNoticeTimestamp}=require('../dist/sheets/stable-edit-notice.js');
  const clock=workerd?null:new DatabaseSync(':memory:');
  if(workerd){
    if(stableNoticeTimestamp()===p.detail_pause_stamp)await new Promise(resolve=>setTimeout(resolve,1100-Date.now()%1000));
  }else{
    const at=await h.read("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') AS now");
    const future=new Date(Date.parse(at.now)+1000).toISOString();
    t.after(()=>clock.close());
    // Reuse the adoption clock so teardown restores the real clock for the next test.
    h.adoptionClock.mock.mockImplementation(()=>Date.parse(future));
    h.sql.function('strftime',{varargs:true},(...args)=>clock.prepare(
      `SELECT strftime(${args.map(()=>'?').join(',')}) AS value`).get(...args.map(value=>value==='now'?future:value)).value);
    h.setFinalNoticeClock((await h.read("SELECT strftime('%Y-%m-%d %H:%M:%S','now','+7 hours') AS stamp")).stamp);
  }
  const writer='88883377-bbbb-4bbb-8bbb-bbbbbbbbbbbb',reader='88883377-cccc-4ccc-8ccc-cccccccccccc';
  const job={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const posts=h.posts(),reads=h.reads(),pace=await h.pacing(),prior=await h.state();
  h.configureClose({stage:'C_DETAIL_RECURRING_READY',operationToken:p.operation_token});
  h.env.ISSUE348_ROUND_C_DETAIL_RECURRING_READY_ENABLED='true';
  Object.assign(ctx.env,{ROUND_C_DETAIL_RECURRING_PROOF_SHA256:result.cDetailRecurringProofSha256});
  let approval,lost=false,calls=0,error;
  ctx.verifyProfile=async(_,flags)=>assert.equal(flags.ISSUE348_ROUND_C_DETAIL_RECURRING_READY_ENABLED,'true');
  ctx.getScope=async()=>({workbookSha256:hash('book'),writerSha256:hash(email),
    cDetailRecurringReadyDispatchReaderSha256:await releaseCRecurringDetailReadyReaderDigest(email,'DISPATCH'),
    cDetailRecurringReadyObserveReaderSha256:await releaseCRecurringDetailReadyReaderDigest(email,'OBSERVE')});
  ctx.requireOwnerApproval=async phrase=>assert.equal(phrase,approval);
  ctx.admin=async({action,stage,mode,jobId,selection})=>{
    try{
      calls++;
      assert.deepEqual([action,stage,jobId],['RUN_SCOPED_STAGE','C_DETAIL_RECURRING_READY',successorJobId]);
      const run=(changes={},env=h.env)=>transitionReleaseCRecurringDetailReady(env,job,{...selection,...changes},mode);
      for(const changes of [{stageIndex:3},{proofDigest:'a1'.repeat(32)},{itemId:p.prior_item_id},
        {externalFenceDigest:'a2'.repeat(32)},{continuationDigest:'a3'.repeat(32)}])
        assert.deepEqual(await run(changes),{outcome:'RECONCILE'});
      assert.deepEqual(await run({},{...h.env,ISSUE348_ROUND_C_DETAIL_RECURRING_READY_ENABLED:undefined}),{outcome:'RECONCILE'});
      const db={prepare:h.db.prepare.bind(h.db),batch:async statements=>{
        const committed=await h.db.batch(statements);
        if(statements.length===3&&committed.at(-1)?.results?.[0]?.ready_digest){
          lost=true;
          throw Error('synthetic recurring READY receipt ACK loss');
        }
        return committed;
      }};
      const budget=new InvocationBindingBudget({d1:50,queue:1});
      const outcome=await run({},{...h.env,DB:budget.wrapD1(db)});
      t.diagnostic('0119 '+mode+' D1 '+budget.snapshot().used.d1);
      assert.ok(budget.snapshot().used.d1<50);
      if(mode==='DISPATCH'){
        assert.deepEqual(outcome,{outcome:'RECONCILE'});
        assert.equal(h.posts(),posts+1);
        assert.deepEqual(await run(),{outcome:'RECONCILE'});
      }else{
        assert.ok(lost);
        assert.equal(outcome.outcome,'C_RECURRING_DETAIL_READY_RECORDED');
      }
    }catch(e){error=e;throw e;}
    throw Error('synthetic READY reply missing');
  };
  const run=async phase=>{
    const out=await runCDetailRecurringReady({...ctx,phase},scope).catch(async err=>{
      t.diagnostic('0119 synthetic '+phase+' calls '+calls+' posts '+(h.posts()-posts)+' reads '+(h.reads()-reads));
      throw error??err;
    });
    if(error)throw error;
    return out;
  };
  const issue=async(mode,version)=>{
    h.env.CF_VERSION_METADATA={id:version};
    ctx.version=version;
    ctx.env.EXPECTED_WORKER_VERSION_SHA256=hash(version);
    const plan=await run('C_PREPARE_DETAIL_RECURRING_READY_'+mode);
    assert.equal(plan.status,'C_DETAIL_RECURRING_READY_PREPARED');
    approval='Approved #348 C recurring DETAIL READY '+mode+' SHA-256: '+plan.approvalSha256;
    return plan.approvalSha256;
  };
  const revoke=grant=>h.db.prepare("UPDATE serial_pilot_release_c_detail_recurring_ready_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?").bind(grant).run();
  const dispatch=await issue('DISPATCH',writer);
  assert.equal(h.reads(),reads);
  assert.equal((await run('C_DETAIL_RECURRING_READY_DISPATCH')).status,'C_DETAIL_RECURRING_READY_NEEDS_OBSERVATION');
  assert.equal((await run('C_DETAIL_RECURRING_READY_DISPATCH')).status,'C_DETAIL_RECURRING_READY_NEEDS_OBSERVATION');
  assert.equal((await run('C_PREPARE_DETAIL_RECURRING_READY_OBSERVE')).status,'C_DETAIL_RECURRING_READY_APPROVAL_PENDING');
  await revoke(dispatch);
  const observe=await issue('OBSERVE',reader);
  const recorded=await run('C_DETAIL_RECURRING_READY_OBSERVE');
  assert.equal(recorded.status,'C_RECURRING_DETAIL_READY_RECORDED');
  assert.deepEqual([recorded.nextStage,recorded.nextStageIndex],['FINAL',null]);
  const row=await h.read('SELECT * FROM serial_pilot_release_c_detail_recurring_ready_positive WHERE operation_token=?',p.operation_token);
  assert.equal(row.detail_ready_digest,recorded.cDetailRecurringReadySha256);
  assert.equal(row.next_item_id,null);
  const next=await loadCRecurringDetailReadyOrigin(h.db,'book',row,true);
  assert.ok(next&&next.args.length<=95);
  assert.equal(await h.read(next.sql,...next.args),null);
  await revoke(observe);
  assert.equal((await h.read(next.sql,...next.args)).ok,1);
  const after=h.reads();
  ctx.version=h.replacement;
  assert.deepEqual(await run('C_DETAIL_RECURRING_READY_READ'),recorded);
  assert.deepEqual(await run('C_DETAIL_RECURRING_READY_DISPATCH'),recorded);
  assert.equal(JSON.stringify(recorded).includes(p.item_id),false);
  assert.deepEqual([h.posts(),h.reads(),calls,h.queue.length],[posts+1,after,2,0]);
  assert.deepEqual(await h.pacing(),pace);
  assert.deepEqual(await h.state(),prior);
  assert.equal(fence,row.detail_ready_observer_fence);
  return h;
}

for(const [workerd,label] of [[false,'SQLite'],[true,'Workerd']])
test('protected C recurring DETAIL continuation '+label+' retains exactly one third lease after losing the admission ACK',async t=>{
  // The completed-B path must carry the approved B writer fence through C DAILY.
  const parked=workerd,fence=parked?'af'.repeat(32):'e'.repeat(64);
  protectedCDailyFences.set(t,fence);
  if(!parked)protectedCAdoptionFixtures.add(t);
  fullDailyCarrierFixtures.add(t);
  const h=await setupCRecurringDetailHandoff(t,{workerd,parked,seedHandoffGrant:false});
  const {runCDetailRecurringContinuation}=await import('../scripts/prod-issue348-c-detail-recurring-continuation.mjs');
  const {continueReleaseCRecurringDetail,releaseCRecurringDetailContinuationReaderDigest,readReleaseCRecurringDetailContinuation,loadCRecurringDetailAdmissionOrigin}=
    require('../dist/sheets/release-c-detail-recurring-continuation.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const digest=value=>createHash('sha256').update(value).digest('hex'),version=h.env.CF_VERSION_METADATA.id;
  const reader=await releaseCRecurringDetailContinuationReaderDigest(email),scope={round_id:round,spreadsheet_id:'book'};
  const p=await h.read('SELECT * FROM serial_pilot_release_c_detail_recurring_ready_positive WHERE stage_index=2');
  const origin=await h.read('SELECT incident_fingerprint FROM serial_pilot_release_c_detail_recurring_lineage WHERE stage_index=2');
  const posts=h.posts(),calls=[];
  let approved,late=false,grants=0,result,usage,servedSelection;
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',ISSUE348_ROUND_READ_ENABLED:'true'});
  const job={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const ctx={version,sha:'3'.repeat(40),databaseId:'synthetic',backupCreatedAt:Date.now(),
    env:{ORIGIN_FINGERPRINT:origin.incident_fingerprint,ROUND_ID_SHA256:digest(round),ROUND_C_DETAIL_READY_SHA256:p.detail_ready_digest,
      ROUND_C_DETAIL_STAGE_INDEX:'2',EXPECTED_WORKER_VERSION_SHA256:digest(version),ORIGIN_FENCE_SHA256:fence,ORIGIN_WRITER_SHA256:digest(email),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,args=[])=>{
      if(sql.includes('INSERT INTO'))grants++;
      if(late)sql=sql.replaceAll("strftime('%Y-%m','now','+7 hours')","strftime('%Y-%m','now','+7 hours','+1 month')");
      const query=h.db.prepare(sql);
      return (await (args.length?query.bind(...args.map(String)):query).all()).results;
    },
    verifyProfile:async(id,flags)=>{assert.equal(id,version);assert.equal(flags.ISSUE348_ROUND_C_DETAIL_RECURRING_CONTINUATION_ENABLED,'true');},
    getScope:async()=>({workbookSha256:digest('book'),writerSha256:digest(email),cDetailRecurringContinuationReaderSha256:reader}),
    requireOwnerApproval:async line=>assert.equal(line,'Approved #348 C recurring DETAIL continuation SHA-256: '+approved),
    preflightWrite:async()=>{},
    admin:async body=>{
      calls.push(body.stage);
      assert.equal(body.stage,'C_DETAIL_RECURRING_CONTINUE');
      assert.equal(body.jobId,successorJobId);
      servedSelection=body.selection;
      assert.deepEqual(servedSelection,{roundId:round,cJobId:successorJobId,receiptDigest:p.receipt_digest,planDigest:p.plan_digest,
        continuationDigest:p.continuation_digest,priorOperationToken:p.operation_token,priorLeaseToken:p.lease_token,priorItemId:orderedSuccessorDetailIds[1],
        priorStageIndex:2,priorReadyDigest:p.detail_ready_digest,priorProofDigest:p.detail_proof_digest,
        grantDigest:approved,externalFenceDigest:fence});
      const budget=new InvocationBindingBudget({d1:50,queue:1});
      result=await continueReleaseCRecurringDetail({...h.env,DB:budget.wrapD1(h.db)},job,servedSelection);
      usage=budget.snapshot().used.d1;
      throw Error('synthetic recurring DETAIL continuation Worker reply lost');
    },
  };
  const run=(phase,overrides={})=>runCDetailRecurringContinuation({...ctx,phase,...overrides},scope);
  const prepare='C_PREPARE_DETAIL_RECURRING_CONTINUATION',advance='C_DETAIL_RECURRING_CONTINUATION',read='C_DETAIL_RECURRING_CONTINUATION_READ';
  await assert.rejects(run(prepare,{env:{...ctx.env,ROUND_C_DETAIL_READY_SHA256:'1'.repeat(64)}}),/READY_DRIFT/);
  await assert.rejects(run(prepare,{env:{...ctx.env,ORIGIN_FENCE_SHA256:'a'.repeat(64)}}),/ORIGIN|FENCE/);
  await assert.rejects(run(prepare,{env:{...ctx.env,ROUND_C_DETAIL_STAGE_INDEX:'3'}}),/NOT_READY|READY_DRIFT|READBACK/);
  late=true;
  await assert.rejects(run(prepare),/NOT_READY/);
  late=false;
  const prepared=await run(prepare);
  assert.equal(prepared.status,'C_DETAIL_RECURRING_CONTINUATION_PREPARED');
  assert.equal(grants,0);
  approved=prepared.approvalSha256;
  const applied=await run(advance);
  assert.equal(applied.status,'C_DETAIL_RECURRING_CONTINUATION_RECORDED');
  assert.equal(applied.nextStageIndex,3);
  assert.equal(applied.cDetailContinuationSha256,result.handoffDigest);
  await assertCRecurringDetailHandoff(h,result);
  assert.ok(usage<=49);
  assert.equal(h.posts(),posts);
  const after=h.reads(),pace=await h.pacing();
  await h.db.prepare("UPDATE serial_pilot_release_c_detail_recurring_continuation_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?").bind(approved).run();
  const third=await h.read('SELECT * FROM serial_pilot_release_c_detail_recurring_lineage WHERE stage_index=3');
  assert.equal(third.continuation_digest,p.continuation_digest);
  const witness=await loadCRecurringDetailAdmissionOrigin(h.db,'book',third,true);
  assert.equal(witness?.fence,fence);
  assert.equal((await h.db.prepare(witness.sql).bind(...witness.args).first())?.ok,1);
  const swapped=await loadCRecurringDetailAdmissionOrigin(h.db,'book',{...third,item_id:p.item_id},true);
  assert.equal(await h.db.prepare(swapped.sql).bind(...swapped.args).first(),null);
  h.env.CF_VERSION_METADATA={id:h.replacement};
  late=true;
  assert.deepEqual(await run(read,{version:h.replacement}),applied);
  assert.deepEqual(await run(advance),applied);
  assert.equal((await readReleaseCRecurringDetailContinuation(h.env,servedSelection,h.replacement)).handoffDigest,result.handoffDigest);
  assert.deepEqual(await h.pacing(),pace);
  assert.equal(h.reads(),after);
  assert.equal(h.posts(),posts);
  assert.equal(grants,1);
  assert.deepEqual(calls,['C_DETAIL_RECURRING_CONTINUE']);
  assert.ok(!JSON.stringify(applied).includes(p.operation_token));
  t.diagnostic(label+' production recurring DETAIL continuation D1 '+usage);
});
