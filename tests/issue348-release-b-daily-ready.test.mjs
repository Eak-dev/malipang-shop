import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {releaseBFixture,claim,email,epoch,identity,job,jobId,round,stamp,worker,workerdFixture} from './helpers/issue348-release-b-fixture.mjs';

const require=createRequire(import.meta.url);
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const style=digest(Array.from({length:2},()=>Array(5).fill(null)));
const readyGrant='1'.repeat(64);
const proofGrant='2'.repeat(64);
const proofDigest='3'.repeat(64);
const fenceDigest='4'.repeat(64);
const preimageDigest='5'.repeat(64);
const owner='b'.repeat(64);
const readyWorker='76666666-6666-4666-8666-666666666666';
const paused='พักแก้ไฟล์';
const heldReady='พร้อมแก้ไข • มีรายการรอตรวจ';

async function setup(t,mode='ack',workerd=false) {
  const h=releaseBFixture(t);
  const sql=h.sqlite;
  const oauth=require('../dist/sheets/google-auth.js');
  const {adoptReleaseB}=require('../dist/sheets/release-b-adoption.js');
  const {prepareReleaseBDailyIntent}=require('../dist/sheets/release-b-daily-intent.js');
  const {settleReleaseBDailyReady,releaseBDailyReadyReaderDigest}=require('../dist/sheets/release-b-daily-ready.js');
  t.mock.method(oauth,'createGoogleOAuthLease',async env=>new oauth.GoogleOAuthLease('synthetic-token',
    env.GOOGLE_SERVICE_ACCOUNT_EMAIL,env.GOOGLE_PRIVATE_KEY_BASE64,env.GOOGLE_SPREADSHEET_ID,Date.now()+300000,Date.now()+60000));
  const props=['old','draft','raw_new','detail_new'].map((title,index)=>({title,sheetId:index+1,rowCount:20,columnCount:29}));
  const notice=require('../dist/sheets/stable-edit-notice.js');
  const client=require('../dist/sheets/client.js');
  const metadata=t.mock.method(client,'getSpreadsheetSheetProperties',async()=>props);
  const inherited=t.mock.method(notice,'stableNoticeStyleFingerprint',async()=>style);
  const adopted=await adoptReleaseB(h.env,job);
  metadata.mock.restore();
  inherited.mock.restore();
  assert.equal(adopted.outcome,'ADOPTED');
  const before=[[],[],Array(7).fill(null).concat('เงินโอน')];
  const grid={sheetId:2,sheetName:'draft',rowCount:9,columnCount:29,before:{formula:before,effective:before}};
  const prepared=await prepareReleaseBDailyIntent(h.env,job,adopted,grid);
  assert.equal(prepared.outcome,'PREPARED');
  assert.equal(await prepared.authorizeDispatch(prepared.requestBody,grid),true);
  const sent=sql.prepare('SELECT dispatch_token,request_digest FROM serial_pilot_release_b_daily_dispatches').get();
  sql.prepare(`INSERT INTO serial_pilot_release_b_daily_verification_grants
    VALUES(?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 second'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+5 minutes'),NULL)`)
    .run(proofGrant,round,sent.dispatch_token,sent.request_digest,worker,'a'.repeat(64));
  sql.prepare(`INSERT INTO serial_pilot_release_b_daily_proofs
    VALUES(?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).run(round,proofGrant,sent.dispatch_token,preimageDigest,proofDigest);
  h.env.CF_VERSION_METADATA={id:readyWorker};
  h.env.ISSUE348_ROUND_B_DAILY_READY_ENABLED='true';
  const reader=await releaseBDailyReadyReaderDigest(email);
  sql.prepare(`INSERT INTO serial_pilot_release_b_daily_ready_grants
    (grant_digest,round_id,proof_digest,owner_grant_digest,worker_version,reader_digest,external_fence_digest,mode,attempt_token,approved_at,expires_at)
    VALUES(?,?,?,?,?,?,?,'DISPATCH',NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+5 minutes'))`)
    .run(readyGrant,round,proofDigest,owner,readyWorker,reader,fenceDigest);
  if (workerd) h.env.DB=await workerdFixture(t,sql);
  const read=(query,...args)=>h.env.DB.prepare(query).bind(...args).first();
  const selection={roundId:round,grantDigest:readyGrant,proofDigest,externalFenceDigest:fenceDigest};
  const sentinel=sql.prepare('SELECT * FROM stable_workbook_claims WHERE operation_token=?').get(claim);
  let status=paused,time=stamp,posts=0,reads=0;
  t.mock.method(globalThis,'fetch',async (input,init)=>{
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
      if (mode==='lost') throw new TypeError('synthetic connection lost');
      if (mode==='malformed') return new Response('not-json');
      return Response.json({replies:[{findReplace:{valuesChanged:1,occurrencesChanged:1}},
        {findReplace:{valuesChanged:Number(mode!=='partial'),occurrencesChanged:Number(mode!=='partial')}}]});
    }
    reads++;
    assert.equal(init.method??'GET','GET');
    assert.equal(url.pathname,'/v4/spreadsheets/book');
    const ranged=url.searchParams.has('ranges');
    const sheet={properties:{title:'old',sheetId:1,gridProperties:{rowCount:20,columnCount:29,frozenRowCount:2}},
      ...(ranged?{data:[status,time].map((value,index)=>({startColumn:index+1,rowData:[{values:[{userEnteredValue:{stringValue:value},
        ...(mode==='changed-style'&&status!==paused ? {userEnteredFormat:{textFormat:{bold:true}}} : {})}]}]}))}:{})};
    return Response.json({spreadsheetId:'book',sheets:[sheet],namedRanges:['MLP_DAILY_STATUS','MLP_DAILY_STATUS_TIME']
      .map((name,index)=>({name,namedRangeId:['pause-status','pause-time'][index],
        range:{sheetId:1,startRowIndex:0,endRowIndex:1,startColumnIndex:index+1,endColumnIndex:index+2}}))});
  });
  return {...h,sql,sentinel,selection,read,settleReleaseBDailyReady,releaseBDailyReadyReaderDigest,posts:()=>posts,reads:()=>reads,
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
  assert.equal((await h.run('DISPATCH')).outcome,'READY_RECORDED');
  assert.equal(h.posts(),1);
  completed(h);
  assert.equal((await h.run('DISPATCH')).outcome,'READY_RECORDED');
  assert.equal(h.posts(),1);
  assert.equal(h.queue.length,0);
});

test('release B DAILY READY reconciles a lost or malformed ACK without another POST',async t=>{
  for(const mode of ['lost','malformed','partial','changed-style']) await t.test(mode,async t=>{
    const h=await setup(t,mode);
    assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
    assert.equal(h.posts(),1);
    assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
    const result=await h.run('OBSERVE');
    assert.equal(h.posts(),1);
    if(mode==='partial'||mode==='changed-style') {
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
    .run(observerGrant,round,proofDigest,owner,observerWorker,reader,observerFence,attempt.attempt_token);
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
  assert.equal((await h.read('SELECT status FROM sync_jobs WHERE job_id=?',jobId)).status,'PROCESSING');
  assert.equal(await h.read('SELECT next_stage FROM serial_pilot_release_b_daily_ready_results'),null);
  assert.deepEqual(await h.read('SELECT * FROM stable_workbook_claims WHERE operation_token=?',claim),h.sentinel);
});

test('release B DAILY READY in Workerd leaves the old claim fence, with ordinary #296 operations intact',async t=>{
  const h=await setup(t,'ack',true);
  assert.equal((await h.run('DISPATCH')).outcome,'READY_RECORDED');
  assert.equal(h.posts(),1);
  assert.equal((await h.read('SELECT next_stage FROM serial_pilot_release_b_daily_ready_results')).next_stage,'EXPENSE_RAW');
  assert.equal((await h.read('SELECT status FROM sync_jobs WHERE job_id=?',jobId)).status,'PENDING');
  assert.deepEqual({...await h.read('SELECT * FROM stable_workbook_claims WHERE operation_token=?',claim)},{...h.sentinel});
  const db=h.env.DB;
  await assert.rejects(db.prepare("INSERT OR REPLACE INTO stable_workbook_claims(spreadsheet_id,operation_token,state,created_at,updated_at) VALUES('book','stale-worker','HELD','now','now')").run(),/release B workbook claim retained/);
  await db.prepare("INSERT INTO stable_recovery_epochs VALUES('normal_pilot296_legacy','legacy-book','ARMED','EXPENSE','exp_legacy',1,'now','now')").run();
  await db.prepare("INSERT INTO stable_recovery_operations VALUES('legacy-296-op','normal_pilot296_legacy','ADMITTED','now',NULL)").run();
  await db.prepare("UPDATE stable_recovery_operations SET state='VERIFIED',verified_at='now' WHERE operation_token='legacy-296-op'").run();
  assert.equal((await h.read("SELECT state FROM stable_recovery_operations WHERE operation_token='legacy-296-op'")).state,'VERIFIED');
});

test('release B DAILY READY never dispatches twice across concurrent attempts',async t=>{
  const h=await setup(t);
  const results=await Promise.all([h.run('DISPATCH'),h.run('DISPATCH')]);
  assert.equal(h.posts(),1);
  assert.ok(results.some(result=>result.outcome==='READY_RECORDED'));
  completed(h);
});

test('release B DAILY READY migration reruns without changing existing ready history',async t=>{
  const h=await setup(t);
  assert.equal((await h.run('DISPATCH')).outcome,'READY_RECORDED');
  const schema=h.sql.prepare("SELECT name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name");
  const oldSchema=schema.all();
  const proof=await h.read('SELECT * FROM serial_pilot_release_b_daily_ready_results');
  h.sql.exec(readFileSync(new URL('../migrations/0081_issue348_release_b_daily_ready.sql',import.meta.url),'utf8'));
  assert.deepEqual(schema.all(),oldSchema);
  assert.deepEqual(await h.read('SELECT * FROM serial_pilot_release_b_daily_ready_results'),proof);
  completed(h);
  assert.equal(h.sql.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  assert.deepEqual(h.sql.prepare('PRAGMA foreign_key_check').all(),[]);
});
