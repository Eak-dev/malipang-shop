import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';

import { cutoverReadySql } from './helpers/cutover-ready.mjs';
import { expenseSqlite } from './helpers/expense-sqlite.mjs';

const require = createRequire(import.meta.url);
const round = '64444444-4444-4444-8444-444444444444';
const worker = '65555555-5555-4555-8555-555555555555';
const claim = '66666666-6666-4666-8666-666666666666';
const jobId = 'sync_63333333-3333-4333-8333-333333333333';
const epoch = 'normal_scoped348_' + round;
const email = 'writer@synthetic-book.iam.gserviceaccount.com';
const stamp = '2026-12-03 12:00:00';
const identity = JSON.stringify([1, 'pause-status', 'pause-time']);
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const style = sha(Array.from({ length: 2 }, () => Array(5).fill(null)));
const fingerprint = 'a'.repeat(64);
const grant = 'b'.repeat(64);
const preimage = 'c'.repeat(64);
const proof = 'd'.repeat(64);
const fence = 'e'.repeat(64);
const source = 'f'.repeat(64);
const job = { kind:'SHEETS_SYNC', entityType:'EXPENSE', entityKey:'exp_b', entityVersion:1, traceId:'trace-b' };

function fixture(t) {
  const h = expenseSqlite({ draft:false });
  t.after(() => h.close());
  Object.assign(h.env, {
    GOOGLE_SPREADSHEET_ID:'book', SHEET_EXPENSE_DAILY:'old', CF_VERSION_METADATA:{id:worker},
    GOOGLE_SERVICE_ACCOUNT_EMAIL:email, GOOGLE_PRIVATE_KEY_BASE64:'synthetic-key',
    STABLE_PHASE1_ENABLED:'true', STABLE_SHEETS_PACING_ENABLED:'true', STABLE_RECOVERY_GATE_ENABLED:'true',
    STABLE_CANCELLATION_PREIMAGE_ENABLED:'true', CONTINUOUS_DAILY_ENABLED:'true',
    CONTINUOUS_DAILY_SHEET:'draft', CONTINUOUS_DAILY_SHEET_ID:'2',
    CONTINUOUS_RAW_SHEET:'raw_new', CONTINUOUS_RAW_SHEET_ID:'3',
    CONTINUOUS_DETAIL_SHEET:'detail_new', CONTINUOUS_DETAIL_SHEET_ID:'4',
    ISSUE348_ROUND_B_RESERVATION_ENABLED:'true',
  });
  const sql = h.sqlite;
  sql.exec(`
    UPDATE stable_sync_cutover SET state='ACTIVE',activated_at='now';
    INSERT INTO expense_events(expense_id,message_id,line_user_id,description,amount_satang,payment_key,source_wallet,category,transaction_date,status,created_at,version)
      VALUES('exp_a','msg-a','synthetic','A',100,'transfer','SHOP_BANK','ingredients',date('now','+7 hours'),'CONFIRMED','now',1);
    INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,created_at,updated_at)
      VALUES('book','cutover','HELD','now','now');
    INSERT INTO continuous_cutover_operator(spreadsheet_id,operation_token,origin,state,created_at,updated_at)
      VALUES('book','cutover','NEW','STARTING','now','now');
    UPDATE continuous_cutover_operator SET state='HELD';
    UPDATE continuous_cutover_operator SET state='RELEASING';
    UPDATE continuous_cutover_operator SET state='COMPLETE';
    INSERT INTO continuous_daily_cutovers(spreadsheet_id,legacy_sheet_id,legacy_sheet_name,continuous_sheet_id,continuous_sheet_name,
      raw_sheet_id,raw_sheet_name,detail_sheet_id,detail_sheet_name,claim_token,source_revision,state,prepared_at)
      SELECT 'book',1,'old',2,'draft',3,'raw_new',4,'detail_new','cutover',revision,'PREPARED','now' FROM stable_source_revision;
    INSERT INTO continuous_daily_pre_cutover_expenses VALUES('book','exp_a');
    ${cutoverReadySql('cutover')}
    UPDATE continuous_daily_cutovers SET state='ACTIVE',activated_at='now';
    DELETE FROM stable_workbook_claims WHERE spreadsheet_id='book';
    INSERT INTO continuous_canary_operator(spreadsheet_id,expense_id,document_id,item_id,line_user_id,transaction_date,trace_id,state,created_at,updated_at)
      VALUES('book','exp_canary_test','doc_canary_test','item_canary_test','CANARY_NO_LINE_test','2026-11-15','trace_canary_test','DRAFT','now','now');
    UPDATE continuous_canary_operator SET state='CONFIRMING';
    UPDATE continuous_canary_operator SET state='CONFIRMED';
    UPDATE continuous_canary_operator SET state='ARMED_CONFIRM';
    UPDATE continuous_canary_operator SET state='DUPLICATE_ARMED',duplicate_epoch_id='duplicate_epoch';
    UPDATE continuous_canary_operator SET state='DUPLICATE_SEEN';
    UPDATE continuous_canary_operator SET state='DUPLICATE_VERIFIED';
    UPDATE continuous_canary_operator SET state='UNDOING';
    UPDATE continuous_canary_operator SET state='UNDONE';
    UPDATE continuous_canary_operator SET state='ARMED_UNDO';
    UPDATE continuous_canary_operator SET state='VERIFIED';
    INSERT INTO expense_events(expense_id,message_id,line_user_id,description,amount_satang,payment_key,source_wallet,category,transaction_date,status,created_at,version)
      VALUES('exp_b','msg-b','synthetic','B',100,'transfer','SHOP_BANK','ingredients',date('now','+7 hours'),'CONFIRMED','now',1);
    INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,updated_at)
      VALUES('a-job','EXPENSE','exp_a',1,'trace-a','REVIEW','now');
  `);
  sql.prepare("INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,updated_at) VALUES(?,'EXPENSE','exp_b',1,?,'PENDING','now')").run(jobId,job.traceId);
  sql.prepare(`INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,phase,review_reason,notice_stamp,notice_identity,created_at,updated_at)
    VALUES('book','origin-a','REVIEW','OPERATION','INSERT_DAILY_SNAPSHOT_UNVERIFIED',?,?,'now','now')`).run(stamp,identity);
  sql.prepare(`INSERT INTO stable_projection_writes VALUES('book','EXPENSE','exp_a','DAILY',2,'draft',1,?,'origin-a','VERIFIED','now')`).run(source);
  sql.prepare(`INSERT INTO stable_expense_projection_preimages
    (spreadsheet_id,entity_id,projection,sheet_id,sheet_name,source_version,source_digest,preimage_width,preimage_digest,created_at)
    VALUES('book','exp_a','DAILY',2,'draft',1,?,29,?,'now')`).run(source,preimage);
  sql.prepare("INSERT INTO serial_pilot_rounds(round_id,selected_count,state,created_at) VALUES(?,1,'PREPARING','now')").run(round);
  sql.prepare('INSERT INTO serial_pilot_round_items VALUES(?,0,?)').run(round,jobId);
  sql.prepare("INSERT INTO serial_pilot_round_bindings VALUES(?,'book',?)").run(round,fingerprint);
  sql.prepare("INSERT INTO serial_pilot_release_round_scopes SELECT ?,'book',?,revision FROM stable_source_revision").run(round,fingerprint);
  sql.prepare("INSERT INTO serial_pilot_release_round_open_receipts VALUES(?,'book','a-job','origin-a',?,?)").run(round,preimage,worker);
  sql.prepare("UPDATE serial_pilot_rounds SET state='OPEN' WHERE round_id=?").run(round);
  const writer = sha(['MP348_RELEASE_B_WRITER_V1',email]);
  const month = sql.prepare("SELECT strftime('%Y-%m','now','+7 hours') AS month").get().month;
  sql.prepare(`INSERT INTO serial_pilot_release_b_writer_grants
    (grant_digest,round_id,spreadsheet_id,incident_fingerprint,origin_job_id,origin_claim_token,preimage_digest,source_revision,
      job_id,expense_id,source_version,trace_id,posting_month,worker_version,notice_sheet_id,notice_sheet_name,daily_sheet_id,daily_sheet_name,
      raw_sheet_id,raw_sheet_name,detail_sheet_id,detail_sheet_name,writer_digest,external_fence_digest,provider_proof_digest,
      notice_style_digest,approved_at,expires_at)
    SELECT ?,?,'book',?,'a-job','origin-a',?,revision,?,'exp_b',1,?,?,?,1,'old',2,'draft',3,'raw_new',4,'detail_new',?,?,?,?,
      strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 minute'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+5 minutes') FROM stable_source_revision`)
    .run(grant,round,fingerprint,preimage,jobId,job.traceId,month,worker,writer,fence,proof,style);
  sql.prepare(`INSERT INTO serial_pilot_release_b_reservations
    (round_id,spreadsheet_id,incident_fingerprint,origin_job_id,origin_claim_token,origin_notice_stamp,origin_notice_identity,
     preimage_digest,source_revision,ordinal,job_id,expense_id,source_version,trace_id,posting_month,worker_version,
     daily_sheet_id,raw_sheet_id,detail_sheet_id,notice_sheet_id,writer_digest,owner_grant_digest,provider_proof_digest,
     notice_style_digest,claim_token,epoch_id,audit_id,reserved_at)
    SELECT round_id,spreadsheet_id,incident_fingerprint,origin_job_id,origin_claim_token,?,?,
     preimage_digest,source_revision,0,job_id,expense_id,source_version,trace_id,posting_month,worker_version,
     daily_sheet_id,raw_sheet_id,detail_sheet_id,notice_sheet_id,writer_digest,grant_digest,provider_proof_digest,
     notice_style_digest,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM serial_pilot_release_b_writer_grants`)
    .run(stamp,identity,claim,epoch,'issue348:release-b:'+round);
  return h;
}

function mockPause(t, { move = false, driftStamp = false, wrongRaw = false, afterFirstRead } = {}) {
  const oauth = require('../dist/sheets/google-auth.js');
  const auth = t.mock.method(oauth, 'createGoogleOAuthLease', async env =>
    new oauth.GoogleOAuthLease('synthetic-oauth-token',email,'synthetic-key','book',Date.now()+300000,Date.now()+60000));
  let reads = 0;
  const fetch = t.mock.method(globalThis, 'fetch', async (input, init) => {
    assert.equal(init.method ?? 'GET','GET');
    const url = new URL(input);
    assert.equal(url.origin + url.pathname,'https://sheets.googleapis.com/v4/spreadsheets/book');
    const sheet = {
      properties:{sheetId:1,title:'old',gridProperties:{rowCount:20,columnCount:29,frozenRowCount:2}},
      ...(url.searchParams.has('ranges') ? {data:['พักแก้ไฟล์',driftStamp ? 'different' : stamp].map((text,index) =>
        ({startColumn:index+1,rowData:[{values:[{userEnteredValue:{stringValue:text}}]}]}))} : {}),
    };
    const namedRanges = ['MLP_DAILY_STATUS','MLP_DAILY_STATUS_TIME'].map((name,index) => ({
      name,namedRangeId:['pause-status','pause-time'][index],
      range:{sheetId:1,startRowIndex:move ? 1 : 0,endRowIndex:move ? 2 : 1,startColumnIndex:index+1,endColumnIndex:index+2},
    }));
    const metadata = url.searchParams.get('fields')?.startsWith('spreadsheetId,sheets.properties');
    const others = metadata ? ['draft','raw_new','detail_new'].map((title,index) => ({
      properties:{sheetId:wrongRaw&&title==='raw_new' ? 99 : index+2,title,gridProperties:{rowCount:20,columnCount:29}},
    })) : [];
    if (++reads===1) afterFirstRead?.();
    return Response.json({spreadsheetId:'book',sheets:[sheet,...others],namedRanges});
  });
  return { auth, fetch };
}

test('release B adoption inherits the pause and admits only one exact first lease', async t => {
  const h = fixture(t);
  const provider = mockPause(t);
  const { adoptReleaseB } = require('../dist/sheets/release-b-adoption.js');
  const outcomes = await Promise.all([adoptReleaseB(h.env,job),adoptReleaseB(h.env,job)]);
  const adopted = outcomes.filter(result => result.outcome === 'ADOPTED');
  assert.equal(adopted.length,1,JSON.stringify(outcomes));
  assert.deepEqual(outcomes.find(result => result.outcome!=='ADOPTED'),{outcome:'UNVERIFIED'});
  const saved = h.sqlite.prepare('SELECT * FROM serial_pilot_release_b_adoptions').get();
  assert.equal(saved.lease_token,adopted[0].leaseToken);
  const paused = h.sqlite.prepare("SELECT notice_stamp,notice_identity,phase FROM stable_workbook_claims WHERE operation_token=?").get(claim);
  assert.deepEqual({...paused},{notice_stamp:stamp,notice_identity:identity,phase:'SERIAL_PILOT_ADOPTED'});
  assert.equal(h.sqlite.prepare("SELECT state FROM stable_recovery_operations WHERE operation_token=? AND epoch_id=?").get(claim,epoch).state,'ADMITTED');
  assert.equal(h.sqlite.prepare("SELECT total_admissions FROM stable_sheet_pacing WHERE spreadsheet_id='book'").get().total_admissions,1);
  assert.ok(provider.fetch.mock.callCount()>=2);
  assert.equal(h.queue.length,0);
});

function assertUnadopted(sql) {
  for (const table of ['serial_pilot_release_b_adoptions','serial_pilot_release_b_first_leases','stable_recovery_operations']) {
    assert.equal(sql.prepare(`SELECT count(*) AS n FROM ${table}`).get().n,0);
  }
  const current = sql.prepare("SELECT status,attempt_count,lease_token FROM sync_jobs WHERE job_id=?").get(jobId);
  assert.deepEqual({...current},{status:'PENDING',attempt_count:0,lease_token:null});
  assert.equal(sql.prepare("SELECT notice_stamp FROM stable_workbook_claims WHERE operation_token=?").get(claim).notice_stamp,null);
}

test('release B leaves original holds after pause, tab, writer or source drift', async t => {
  for (const mode of ['moved','stamp','tab','writer','revision']) {
    await t.test(mode,async t => {
      const h = fixture(t);
      const provider = mockPause(t,{move:mode==='moved',driftStamp:mode==='stamp',wrongRaw:mode==='tab'});
      if (mode==='writer') h.env.GOOGLE_SERVICE_ACCOUNT_EMAIL='other@synthetic-book.iam.gserviceaccount.com';
      if (mode==='revision') h.sqlite.exec('UPDATE stable_source_revision SET revision=revision+1');
      const { adoptReleaseB } = require('../dist/sheets/release-b-adoption.js');
      assert.deepEqual(await adoptReleaseB(h.env,job),{outcome:'UNVERIFIED'});
      assertUnadopted(h.sqlite);
      assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM stable_sheet_pacing').get().n,0);
      assert.equal(provider.auth.mock.callCount(),Number(!['writer','revision'].includes(mode)));
      assert.equal(h.queue.length,0);
    });
  }
});

test('release B fails closed before any adoption attempt on activation or competing-mode drift', async t => {
  for (const [flag,value] of [
    ['STABLE_CANCELLATION_PREIMAGE_ENABLED','false'],
    ['CONTINUOUS_NORMAL_QUEUE_PILOT_ENABLED','true'],
  ]) {
    await t.test(flag,async t => {
      const h = fixture(t);
      const provider = mockPause(t,{afterFirstRead: () => { h.env[flag]=value; }});
      let submissions = 0;
      h.DB.batch = async () => { submissions++; throw Error('submission after profile drift'); };
      const { adoptReleaseB } = require('../dist/sheets/release-b-adoption.js');
      assert.deepEqual(await adoptReleaseB(h.env,job),{outcome:'UNVERIFIED'});
      assert.equal(provider.fetch.mock.callCount(),1);
      assert.equal(submissions,0);
      assertUnadopted(h.sqlite);
      assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM stable_sheet_pacing').get().n,0);
    });
  }
});

test('release B rechecks grant revocation and pacing in the adoption transaction', async t => {
  for (const mode of ['revoked','pacing','batch-failure']) {
    await t.test(mode,async t => {
      const h = fixture(t);
      mockPause(t);
      const { adoptReleaseB } = require('../dist/sheets/release-b-adoption.js');
      const batch = h.DB.batch;
      h.DB.batch = async function (statements) {
        if (mode==='revoked') h.sqlite.exec("UPDATE serial_pilot_release_b_writer_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
        if (mode==='pacing') {
          const now = Date.now();
          h.sqlite.prepare("INSERT INTO stable_sheet_pacing VALUES('book',?,52,?,1)").run(Math.floor(now/60000),now);
        }
        this.failAt = mode==='batch-failure' ? 4 : null;
        try { return await batch.call(this,statements); } finally { this.failAt=null; }
      };
      assert.deepEqual(await adoptReleaseB(h.env,job),{outcome:'UNVERIFIED'});
      assertUnadopted(h.sqlite);
      assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM stable_sheet_pacing').get().n,Number(mode==='pacing'));
      assert.equal(h.queue.length,0);
    });
  }
});

test('release B leaves a committed receipt for reconciliation if the grant is revoked before ACK recovery', async t => {
  const h = fixture(t);
  mockPause(t);
  const { adoptReleaseB } = require('../dist/sheets/release-b-adoption.js');
  const batch = h.DB.batch;
  h.DB.batch = async function(statements) {
    await batch.call(this,statements);
    h.sqlite.exec("UPDATE serial_pilot_release_b_writer_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
    throw Error('synthetic committed D1 response lost');
  };
  assert.deepEqual(await adoptReleaseB(h.env,job),{outcome:'UNVERIFIED'});
  const retained = h.sqlite.prepare('SELECT lease_token FROM serial_pilot_release_b_adoptions').get();
  assert.ok(retained.lease_token);
  assert.deepEqual(await adoptReleaseB(h.env,job),{outcome:'UNVERIFIED'});
  assert.equal(h.sqlite.prepare('SELECT lease_token FROM sync_jobs WHERE job_id=?').get(jobId).lease_token,retained.lease_token);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM stable_projection_writes WHERE entity_id=?').get(job.entityKey).n,0);
});

test('release B retains the same committed receipt when profile drifts before ACK recovery', async t => {
  const h = fixture(t);
  const provider = mockPause(t);
  const { adoptReleaseB } = require('../dist/sheets/release-b-adoption.js');
  const batch = h.DB.batch;
  let submissions = 0;
  h.DB.batch = async function(statements) {
    submissions++;
    await batch.call(this,statements);
    h.env.CONTINUOUS_NORMAL_QUEUE_PILOT_ENABLED='true';
    throw Error('synthetic committed D1 response lost');
  };
  assert.deepEqual(await adoptReleaseB(h.env,job),{outcome:'UNVERIFIED'});
  const retained = h.sqlite.prepare('SELECT lease_token FROM serial_pilot_release_b_adoptions').get();
  assert.ok(retained.lease_token);
  assert.deepEqual(await adoptReleaseB(h.env,job),{outcome:'UNVERIFIED'});
  assert.equal(submissions,1);
  assert.equal(provider.fetch.mock.callCount(),3);
  assert.equal(h.sqlite.prepare('SELECT lease_token FROM sync_jobs WHERE job_id=?').get(jobId).lease_token,retained.lease_token);
});

test('release B treats an unreadable activation row as unverified without an adoption attempt', async t => {
  const h = fixture(t);
  const provider = mockPause(t);
  h.DB.prepare = () => { throw Error('synthetic D1 read unavailable'); };
  const { adoptReleaseB } = require('../dist/sheets/release-b-adoption.js');
  assert.deepEqual(await adoptReleaseB(h.env,job),{outcome:'UNVERIFIED'});
  assert.equal(provider.fetch.mock.callCount(),0);
  assertUnadopted(h.sqlite);
});

test('release B adoption cannot take ownership of an earlier bare first lease', async t => {
  const h = fixture(t);
  const provider = mockPause(t);
  const { acquireReleaseBFirstLease } = require('../dist/sheets/release-b-queue.js');
  const { adoptReleaseB } = require('../dist/sheets/release-b-adoption.js');
  const first = await acquireReleaseBFirstLease(h.env,job);
  assert.ok(first);
  assert.deepEqual(await adoptReleaseB(h.env,job),{outcome:'UNVERIFIED'});
  assert.equal(provider.fetch.mock.callCount(),0);
  assert.equal(h.sqlite.prepare("SELECT lease_token FROM sync_jobs WHERE job_id=?").get(jobId).lease_token,first);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM serial_pilot_release_b_adoptions').get().n,0);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM stable_recovery_operations').get().n,0);
});

const legacyEpoch = "INSERT INTO stable_recovery_epochs VALUES('normal_pilot296_old','legacy-book','ARMED','EXPENSE','unscoped',1,'now','now')";
const legacyAdmission = "INSERT INTO stable_recovery_operations VALUES('legacy-op','normal_pilot296_old','ADMITTED','now',NULL)";
const replaceAdmission = `INSERT OR REPLACE INTO stable_recovery_operations(rowid,operation_token,epoch_id,state,admitted_at)
  VALUES((SELECT rowid FROM stable_recovery_operations WHERE operation_token=?),'other-op','normal_pilot296_old','ADMITTED','now')`;
const replaceAdmissionByUpdate = `UPDATE OR REPLACE stable_recovery_operations SET
  rowid=(SELECT rowid FROM stable_recovery_operations WHERE operation_token=?),state='VERIFIED',verified_at='now'
  WHERE operation_token='legacy-op'`;

test('release B scoped admission prevents SQLite rowid replacement through an unrelated epoch', async t => {
  const h = fixture(t);
  mockPause(t);
  const { adoptReleaseB } = require('../dist/sheets/release-b-adoption.js');
  assert.equal((await adoptReleaseB(h.env,job)).outcome,'ADOPTED');
  h.sqlite.exec('PRAGMA recursive_triggers=OFF');
  assert.equal(h.sqlite.prepare('PRAGMA recursive_triggers').get().recursive_triggers,0);
  h.sqlite.exec(legacyEpoch);
  assert.throws(() => h.sqlite.prepare(replaceAdmission).run(claim),/release B provider operation fenced/);
  h.sqlite.exec(legacyAdmission);
  assert.throws(() => h.sqlite.prepare(replaceAdmissionByUpdate).run(claim),/release B provider operation fenced/);
  assert.equal(h.sqlite.prepare("SELECT state FROM stable_recovery_operations WHERE operation_token=?").get(claim).state,'ADMITTED');
  h.sqlite.exec("UPDATE stable_recovery_operations SET state='VERIFIED',verified_at='now' WHERE operation_token='legacy-op'");
  assert.equal(h.sqlite.prepare("SELECT state FROM stable_recovery_operations WHERE operation_token='legacy-op'").get().state,'VERIFIED');
});

async function workerdFixture(t,sql) {
  const { Miniflare } = await import('miniflare');
  const { mkdtempSync,readdirSync,copyFileSync,rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(),'release-b-adopt-d1-')), snapshot=join(dir,'fixture.sqlite');
  sql.exec(`VACUUM INTO '${snapshot.replaceAll("'","''")}'`);
  const options={modules:true,compatibilityDate:'2026-07-20',d1Databases:{DB:'release-b-adopt'},d1Persist:dir,
    script:'export default {async fetch(_r,e){await e.DB.prepare("SELECT 1").first();return new Response("ok")}}'};
  let mf=new Miniflare(options);
  t.after(async()=>{await mf.dispose();rmSync(dir,{recursive:true,force:true});});
  await mf.dispatchFetch('http://local/');
  await mf.dispose();
  const folder=join(dir,'miniflare-D1DatabaseObject'),file=readdirSync(folder).find(name=>name.endsWith('.sqlite'));
  for(const extension of ['-wal','-shm'])rmSync(join(folder,file+extension),{force:true});
  copyFileSync(snapshot,join(folder,file));
  mf=new Miniflare(options);
  return mf.getD1Database('DB');
}

test('Workerd commits adoption once after lost ACK and rejects old worker lease and provider mutations', async t => {
  const h = fixture(t);
  const provider = mockPause(t);
  const db = await workerdFixture(t,h.sqlite);
  const { adoptReleaseB } = require('../dist/sheets/release-b-adoption.js');
  const { claimSheetSyncJob } = require('../dist/sheets/sync.js');
  const legacy = {...h.env,DB:db,STABLE_PHASE1_ENABLED:'false',CF_VERSION_METADATA:{id:'77777777-7777-4777-8777-777777777777'}};
  await assert.rejects(claimSheetSyncJob(legacy,job),/RELEASE_B_QUEUE_FENCED/);
  await assert.rejects(db.prepare("INSERT INTO stable_recovery_operations VALUES(?,?,'ADMITTED','now',NULL)").bind(claim,epoch).run(),
    /release B provider operation fenced/);
  let lost = 0, unexpectedBatchError;
  h.env.DB = new Proxy(db,{get(target,member) {
    if (member==='batch') return async statements => {
      try { await target.batch(statements); }
      catch(error) { unexpectedBatchError=error; throw error; }
      lost++;
      throw Error('synthetic committed D1 response lost');
    };
    const value = target[member];
    return typeof value==='function' ? value.bind(target) : value;
  }});
  const adopted = await adoptReleaseB(h.env,job);
  assert.ifError(unexpectedBatchError);
  assert.equal(adopted.outcome,'ADOPTED');
  assert.equal(lost,1);
  assert.equal((await db.prepare('SELECT lease_token FROM serial_pilot_release_b_adoptions').first()).lease_token,adopted.leaseToken);
  await assert.rejects(claimSheetSyncJob(legacy,job,Date.now()+16*60000),/RELEASE_B_QUEUE_FENCED/);
  await assert.rejects(db.prepare("UPDATE stable_workbook_claims SET phase='PILOT_ADOPTED' WHERE operation_token=?").bind(claim).run(),
    /release B workbook claim retained/);
  await assert.rejects(db.prepare("UPDATE stable_recovery_operations SET state='VERIFIED',verified_at='now' WHERE operation_token=?").bind(claim).run(),
    /release B provider operation fenced/);
  await assert.rejects(db.prepare(`INSERT INTO stable_projection_writes VALUES
    ('book','EXPENSE','exp_b','DAILY',2,'draft',1,?,?,'IN_FLIGHT','now')`).bind(source,claim).run(),
    /release B provider journal fenced/);
  assert.equal((await db.prepare("SELECT notice_stamp FROM stable_workbook_claims WHERE operation_token=?").bind(claim).first()).notice_stamp,stamp);
  assert.equal((await db.prepare("SELECT state FROM stable_recovery_operations WHERE operation_token=?").bind(claim).first()).state,'ADMITTED');

  // An unrelated ordinary lease and the legacy #296 operation state remain usable.
  assert.ok(await claimSheetSyncJob(legacy,{...job,entityKey:'unscoped',traceId:'old-trace'}));
  await db.prepare(legacyEpoch).run();
  await assert.rejects(db.prepare(replaceAdmission).bind(claim).run(),/release B provider operation fenced/);
  await db.prepare(legacyAdmission).run();
  await assert.rejects(db.prepare(replaceAdmissionByUpdate).bind(claim).run(),/release B provider operation fenced/);
  assert.equal((await db.prepare("SELECT state FROM stable_recovery_operations WHERE operation_token=?").bind(claim).first()).state,'ADMITTED');
  await db.prepare("UPDATE stable_recovery_operations SET state='VERIFIED',verified_at='now' WHERE operation_token='legacy-op'").run();
  assert.equal((await db.prepare("SELECT state FROM stable_recovery_operations WHERE operation_token='legacy-op'").first()).state,'VERIFIED');
  assert.equal(h.queue.length,0);
  assert.equal(provider.fetch.mock.callCount(),3);
  assert.deepEqual(await adoptReleaseB(h.env,job),{outcome:'UNVERIFIED'});
  assert.equal(lost,1);
});

function dailyInput() {
  const transfer = Array(8).fill(null);
  transfer[7]='เงินโอน';
  return {sheetId:2,sheetName:'draft',rowCount:9,columnCount:29,
    before:{formula:[[],[],transfer],effective:[[],[],[...transfer]]}};
}

test('release B DAILY atomically prepares canonical intent and lets one final boundary spend it', async t => {
  const h = fixture(t);
  const provider = mockPause(t);
  const { adoptReleaseB } = require('../dist/sheets/release-b-adoption.js');
  const { prepareReleaseBDailyIntent } = require('../dist/sheets/release-b-daily-intent.js');
  const adopted = await adoptReleaseB(h.env,job);
  assert.equal(adopted.outcome,'ADOPTED');
  const googleReads = provider.fetch.mock.callCount();
  const input = dailyInput();
  const results = await Promise.all([prepareReleaseBDailyIntent(h.env,job,adopted,input),prepareReleaseBDailyIntent(h.env,job,adopted,input)]);
  const prepared = results.find(r => r.outcome==='PREPARED');
  assert.ok(prepared);
  assert.deepEqual(results.find(r => r!==prepared),{outcome:'UNVERIFIED'});
  const { marker, source_digest } = h.sqlite.prepare('SELECT * FROM serial_pilot_release_b_daily_preparations').get();
  assert.match(marker,/^INSERT_[0-9a-f]{32}$/);
  assert.deepEqual({...h.sqlite.prepare("SELECT operation_token,marker FROM atomic_daily_marker_reservations WHERE entity_id='exp_b'").get()},
    {operation_token:claim,marker});
  assert.deepEqual({...h.sqlite.prepare("SELECT operation_token,state,source_digest FROM stable_projection_writes WHERE entity_id='exp_b'").get()},
    {operation_token:claim,state:'IN_FLIGHT',source_digest});
  assert.deepEqual({...h.sqlite.prepare("SELECT operation_token,marker,source_digest FROM continuous_daily_write_evidence WHERE entity_id='exp_b'").get()},
    {operation_token:claim,marker,source_digest});
  const { authorizeDispatch, requestBody } = prepared;
  assert.match(requestBody,new RegExp(marker));
  const permits = await Promise.all([authorizeDispatch(requestBody,input),authorizeDispatch(requestBody,input)]);
  assert.deepEqual(permits.sort(),[false,true]);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM serial_pilot_release_b_daily_dispatches').get().n,1);
  assert.deepEqual(await prepareReleaseBDailyIntent(h.env,job,adopted,input),{outcome:'UNVERIFIED'});
  assert.equal(provider.fetch.mock.callCount(),googleReads);
  assert.equal(h.queue.length,0);
});

function interceptDailyInsert(db, intercept) {
  return new Proxy(db,{get(target,key) {
    if (key==='prepare') return sql => {
      const prepared = target.prepare(sql);
      const stage = /^INSERT INTO serial_pilot_release_b_daily_(preparations|dispatches)/.exec(sql)?.[1];
      if (!stage) return prepared;
      return {bind(...args) {
        const bound = prepared.bind(...args);
        return {first:() => intercept(stage,() => bound.first())};
      }};
    };
    const value = target[key];
    return typeof value==='function' ? value.bind(target) : value;
  }});
}

test('release B DAILY preparation failure rolls back marker, journal and evidence together', async t => {
  const h=fixture(t);
  mockPause(t);
  const {adoptReleaseB}=require('../dist/sheets/release-b-adoption.js');
  const {prepareReleaseBDailyIntent}=require('../dist/sheets/release-b-daily-intent.js');
  const adopted=await adoptReleaseB(h.env,job);
  assert.equal(adopted.outcome,'ADOPTED');
  h.sqlite.exec(`CREATE TRIGGER synthetic_evidence_failure BEFORE INSERT ON continuous_daily_write_evidence
    BEGIN SELECT RAISE(ABORT,'synthetic evidence failure'); END`);
  assert.deepEqual(await prepareReleaseBDailyIntent(h.env,job,adopted,dailyInput()),{outcome:'UNVERIFIED'});
  for (const table of ['serial_pilot_release_b_daily_preparations','serial_pilot_release_b_daily_dispatches',
    'atomic_daily_marker_reservations','continuous_daily_write_evidence','stable_projection_writes']) {
    const where=table==='stable_projection_writes' ? " WHERE entity_id='exp_b'" : '';
    assert.equal(h.sqlite.prepare(`SELECT count(*) AS n FROM ${table}${where}`).get().n,0,table);
  }
  assert.equal(h.sqlite.prepare("SELECT notice_stamp FROM stable_workbook_claims WHERE operation_token=?").get(claim).notice_stamp,stamp);
});

test('release B DAILY Workerd retains the canonical intent after a lost D1 or provider ACK', async t => {
  for (const lostStage of ['preparations','dispatches','provider']) await t.test(lostStage,async t => {
    const h=fixture(t);
    const provider=mockPause(t);
    const db=await workerdFixture(t,h.sqlite);
    let lost=0;
    h.env.DB=interceptDailyInsert(db,async (stage,run) => {
      const answer=await run();
      if (stage!==lostStage || !answer) return answer;
      lost++;
      throw Error('synthetic D1 committed reply lost');
    });
    const {adoptReleaseB}=require('../dist/sheets/release-b-adoption.js');
    const {prepareReleaseBDailyIntent}=require('../dist/sheets/release-b-daily-intent.js');
    const adopted=await adoptReleaseB(h.env,job);
    assert.equal(adopted.outcome,'ADOPTED');
    const input=dailyInput();
    const reads=provider.fetch.mock.callCount();
    const prepared=await prepareReleaseBDailyIntent(h.env,job,adopted,input);
    if (lostStage==='preparations') assert.deepEqual(prepared,{outcome:'UNVERIFIED'});
    else {
      assert.equal(prepared.outcome,'PREPARED');
      let mockDispatches = 0;
      const atProvider = async () => {
        if (!await prepared.authorizeDispatch(prepared.requestBody,input)) return;
        mockDispatches++;
        throw Error('synthetic provider reply lost');
      };
      if (lostStage==='provider') await assert.rejects(atProvider(),/synthetic provider reply lost/);
      else await atProvider();
      await atProvider();
      assert.equal(mockDispatches,Number(lostStage==='provider'));
    }
    assert.equal(lost,Number(lostStage!=='provider'));
    assert.deepEqual(await prepareReleaseBDailyIntent(h.env,job,adopted,input),{outcome:'UNVERIFIED'});
    const stored=await db.prepare("SELECT marker FROM serial_pilot_release_b_daily_preparations WHERE round_id=?").bind(round).first();
    assert.equal((await db.prepare("SELECT marker FROM continuous_daily_write_evidence WHERE entity_id='exp_b'").first()).marker,stored.marker);
    assert.equal((await db.prepare("SELECT state FROM stable_projection_writes WHERE entity_id='exp_b'").first()).state,'IN_FLIGHT');
    assert.equal((await db.prepare("SELECT notice_stamp FROM stable_workbook_claims WHERE operation_token=?").bind(claim).first()).notice_stamp,stamp);
    assert.equal((await db.prepare('SELECT count(*) AS n FROM serial_pilot_release_b_daily_dispatches').first()).n,Number(lostStage!=='preparations'));
    await assert.rejects(db.prepare("UPDATE stable_projection_writes SET state='VERIFIED' WHERE entity_id='exp_b'").run(),/release B provider journal fenced/);
    await assert.rejects(db.prepare(`INSERT OR REPLACE INTO atomic_daily_marker_reservations(rowid,spreadsheet_id,sheet_id,marker,
      entity_id,source_version,operation_token,created_at)
      VALUES((SELECT rowid FROM atomic_daily_marker_reservations WHERE operation_token=?),
        'legacy-book',4,'synthetic-other-marker','exp_legacy',1,'legacy-op','now')`).bind(claim).run(),/release B DAILY marker fenced/);
    await db.prepare("INSERT INTO atomic_daily_marker_reservations VALUES('legacy-book',4,'synthetic-other-marker','exp_legacy',1,'legacy-op','now')").run();
    assert.equal(provider.fetch.mock.callCount(),reads);
    assert.equal(h.queue.length,0);
  });
});

test('release B DAILY dispatch rejects provider body, snapshot, profile, authority and D1 read drift', async t => {
  for (const mode of ['body','snapshot','physical-tab','profile','revoked','source','legacy-index','read','broken-schema','dispatch-guard-missing','positive-ack-profile']) await t.test(mode,async t => {
    const h=fixture(t);
    const provider=mockPause(t);
    const {adoptReleaseB}=require('../dist/sheets/release-b-adoption.js');
    const {prepareReleaseBDailyIntent}=require('../dist/sheets/release-b-daily-intent.js');
    h.env.DB=interceptDailyInsert(h.DB,async (stage,run) => {
      if (stage==='dispatches' && mode==='revoked') {
        h.sqlite.exec("UPDATE serial_pilot_release_b_writer_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
      }
      if (stage==='dispatches' && mode==='source') h.sqlite.exec("UPDATE expense_events SET description='changed' WHERE expense_id='exp_b'");
      if (stage==='dispatches' && mode==='legacy-index') h.sqlite.exec("INSERT INTO sheet_row_index VALUES('legacy','exp_b',5)");
      if (stage==='dispatches' && mode==='broken-schema') h.sqlite.exec('DROP TRIGGER stable_source_revision_expense_events_update');
      if (stage==='dispatches' && mode==='dispatch-guard-missing') h.sqlite.exec('DROP TRIGGER serial_pilot_release_b_daily_dispatch_guard');
      const result=await run();
      if (stage==='dispatches' && mode==='positive-ack-profile') h.env.CONTINUOUS_NORMAL_QUEUE_PILOT_ENABLED='true';
      return result;
    });
    const adopted=await adoptReleaseB(h.env,job);
    assert.equal(adopted.outcome,'ADOPTED');
    const reads=provider.fetch.mock.callCount();
    const input=dailyInput();
    const prepared=await prepareReleaseBDailyIntent(h.env,job,adopted,input);
    assert.equal(prepared.outcome,'PREPARED');
    if (mode==='profile') h.env.STABLE_CANCELLATION_PREIMAGE_ENABLED='false';
    if (mode==='snapshot') input.before.effective[0]=['changed'];
    if (mode==='physical-tab') input.sheetId=99;
    if (mode==='read') h.DB.batch=async () => { throw Error('synthetic source read unavailable'); };
    const body=mode==='body' ? prepared.requestBody+' ' : prepared.requestBody;
    assert.equal(await prepared.authorizeDispatch(body,input),false);
    assert.equal(await prepared.authorizeDispatch(prepared.requestBody,dailyInput()),false);
    assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM serial_pilot_release_b_daily_dispatches').get().n,Number(mode==='positive-ack-profile'));
    assert.equal(h.sqlite.prepare("SELECT state FROM stable_projection_writes WHERE entity_id='exp_b'").get().state,'IN_FLIGHT');
    assert.equal(provider.fetch.mock.callCount(),reads);
  });
});

test('release B DAILY rejects disappearance of canonical retention guards in either D1 write window', async t => {
  for (const trigger of [
    'continuous_report_attempt_no_delete','continuous_expense_projection_target_fence',
    'stable_recovery_operation_no_delete','stable_recovery_epoch_no_delete',
  ]) {
    for (const interrupted of ['preparations','dispatches']) await t.test(trigger+' at '+interrupted,async t => {
      const h=fixture(t);
      const provider=mockPause(t);
      const {adoptReleaseB}=require('../dist/sheets/release-b-adoption.js');
      const {prepareReleaseBDailyIntent}=require('../dist/sheets/release-b-daily-intent.js');
      let removed=0;
      h.env.DB=interceptDailyInsert(h.DB,async (stage,run) => {
        if (stage===interrupted) {
          h.sqlite.exec(`DROP TRIGGER ${trigger}`);
          removed++;
        }
        return run();
      });
      const adopted=await adoptReleaseB(h.env,job);
      assert.equal(adopted.outcome,'ADOPTED');
      const reads=provider.fetch.mock.callCount();
      const input=dailyInput();
      const intent=await prepareReleaseBDailyIntent(h.env,job,adopted,input);
      if (interrupted==='preparations') assert.deepEqual(intent,{outcome:'UNVERIFIED'});
      else {
        assert.equal(intent.outcome,'PREPARED');
        assert.equal(await intent.authorizeDispatch(intent.requestBody,input),false);
      }
      assert.equal(removed,1);
      assert.equal(h.sqlite.prepare("SELECT count(*) AS n FROM stable_projection_writes WHERE entity_id='exp_b'").get().n,
        Number(interrupted==='dispatches'));
      assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM serial_pilot_release_b_daily_dispatches').get().n,0);
      assert.equal(h.sqlite.prepare('SELECT state FROM stable_recovery_operations WHERE operation_token=?').get(claim).state,'ADMITTED');
      assert.equal(h.sqlite.prepare('SELECT notice_stamp FROM stable_workbook_claims WHERE operation_token=?').get(claim).notice_stamp,stamp);
      assert.equal(provider.fetch.mock.callCount(),reads);
    });
  }
});

test('release B DAILY pins the original paced admission at both D1 writes', async t => {
  for (const [stage,edit] of [
    ['preparations','last_admission_ms=last_admission_ms+1'],
    ['dispatches','reserved_units=reserved_units+1'],
  ]) await t.test(stage,async t => {
    const h=fixture(t);
    mockPause(t);
    const {adoptReleaseB}=require('../dist/sheets/release-b-adoption.js');
    const {prepareReleaseBDailyIntent}=require('../dist/sheets/release-b-daily-intent.js');
    h.env.DB=interceptDailyInsert(h.DB,async (current,run) => {
      if (current===stage) h.sqlite.exec(`UPDATE stable_sheet_pacing SET ${edit} WHERE spreadsheet_id='book'`);
      return run();
    });
    const adopted=await adoptReleaseB(h.env,job);
    assert.equal(adopted.outcome,'ADOPTED');
    const input=dailyInput();
    const intent=await prepareReleaseBDailyIntent(h.env,job,adopted,input);
    if (stage==='preparations') assert.deepEqual(intent,{outcome:'UNVERIFIED'});
    else {
      assert.equal(intent.outcome,'PREPARED');
      assert.equal(await intent.authorizeDispatch(intent.requestBody,input),false);
    }
    assert.equal(h.sqlite.prepare("SELECT count(*) AS n FROM stable_sheet_pacing WHERE spreadsheet_id='book' AND total_admissions=1").get().n,1);
    assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM serial_pilot_release_b_daily_dispatches').get().n,0);
    assert.equal(h.sqlite.prepare("SELECT count(*) AS n FROM stable_projection_writes WHERE entity_id='exp_b'").get().n,Number(stage==='dispatches'));
    assert.equal(h.sqlite.prepare('SELECT notice_stamp FROM stable_workbook_claims WHERE operation_token=?').get(claim).notice_stamp,stamp);
  });
});
