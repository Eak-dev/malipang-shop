import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { cutoverReadySql } from './helpers/cutover-ready.mjs';
import { expenseSqlite } from './helpers/expense-sqlite.mjs';
import { workerdFixture } from './helpers/issue348-release-b-fixture.mjs';

test('release B DAILY proof persists in the release schema', t => {
  const h = expenseSqlite({draft:false});
  t.after(() => h.close());
  const tables = h.sqlite.prepare(`SELECT name FROM sqlite_schema WHERE type='table' AND name IN
    ('serial_pilot_release_b_daily_verification_grants','serial_pilot_release_b_daily_proofs') ORDER BY name`).all();
  assert.deepEqual(tables.map(row => row.name), [
    'serial_pilot_release_b_daily_proofs','serial_pilot_release_b_daily_verification_grants',
  ]);
});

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

const verifier = '75555555-5555-4555-8555-555555555555';
const reader = 'reader@synthetic-book.iam.gserviceaccount.com';
const verificationGrant = '1'.repeat(64);

async function spentFixture(t, {spend=true, padding=true, badRequest=false, lateCarrierChange=false, protectedSpend=false}={}) {
  const h = fixture(t);
  const oauth = require('../dist/sheets/google-auth.js');
  t.mock.method(oauth,'createGoogleOAuthLease',async env => new oauth.GoogleOAuthLease('synthetic-token',
    env.GOOGLE_SERVICE_ACCOUNT_EMAIL,env.GOOGLE_PRIVATE_KEY_BASE64,env.GOOGLE_SPREADSHEET_ID,
    Date.now()+300000,Date.now()+60000));
  // Fail if a test attempts any unmocked call, including OAuth or a Sheets write.
  t.mock.method(globalThis,'fetch',async () => assert.fail('unexpected external fetch'));
  const client = require('../dist/sheets/client.js');
  const metadata = ['old','draft','raw_new','detail_new'].map((title,index) =>
    ({title,sheetId:index+1,rowCount:20,columnCount:29}));
  const sheets = t.mock.method(client,'getSpreadsheetSheetProperties',async () => metadata);
  const notice = require('../dist/sheets/stable-edit-notice.js');
  const paused = t.mock.method(notice,'stableNoticeStyleFingerprint',async (_env,identityArg,label,stampArg,_budget,strict,id,allowed)=>{
    assert.deepEqual([identityArg,label,stampArg,strict,id],[identity,'พักแก้ไฟล์',stamp,true,1]);
    return await allowed() ? style : null;
  });
  const {adoptReleaseB}=require('../dist/sheets/release-b-adoption.js');
  const adoptionApproval = protectedSpend?'9'.repeat(64):undefined;
  if (adoptionApproval) h.sqlite.prepare(`INSERT INTO issue348_b_adoption_approvals
    SELECT ?,round_id,owner_grant_digest,spreadsheet_id,job_id,worker_version,strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes')
    FROM serial_pilot_release_b_reservations WHERE round_id=?`).run(adoptionApproval,round);
  const adopted = await adoptReleaseB(h.env,job,round,adoptionApproval);
  assert.equal(adopted.outcome,'ADOPTED');
  const {readStableExpenseSource}=require('../dist/sheets/stable-expense-source.js');
  const expense = await readStableExpenseSource(h.env,job,adopted.leaseToken,claim);
  assert.ok(expense);

  const headers = Array(8).fill(null);
  headers[7] = 'เงินโอน';
  const before = {formula:[[],[],headers],effective:[[],[],[...headers]]};
  const {continuousDailyHelperFormulas}=require('../dist/sheets/continuous-daily-plan.js');
  function templateRow(position) {
    const row = Array(25).fill(null);
    for (const [column,formula] of Object.entries(continuousDailyHelperFormulas(position))) row[Number(column)] = formula;
    return row;
  }
  if (!padding) {
    before.formula.push([]);
    before.effective.push([]);
    for (let position=5;position<=9;position++) {
      before.formula.push(templateRow(position));
      before.effective.push([]);
    }
  }
  const coords = {sheetId:2,row:5,rowCount:9,columnCount:29};
  const marker = 'INSERT_'+'a'.repeat(32);
  const {encodeAtomicDailyPayload}=require('../dist/sheets/atomic-daily-template.js');
  const {verifiedInsertDailyPayment}=require('../dist/sheets/insert-daily-writer.js');
  const {legacySourceWallet}=require('../dist/sheets/daily-expense.js');
  const {insertContinuousDailyRowRequests,appendDailyRowFormulas}=require('../dist/sheets/append-daily-template.js');
  const {dailySnapshotDigest,dailyPayloadDigest}=require('../dist/sheets/continuous-daily-write-evidence.js');
  const [year,month,day] = expense.expense.transaction_date.split('-').map(Number);
  const payment = verifiedInsertDailyPayment(before.formula,'transfer',year,month,day);
  const wallet = legacySourceWallet('transfer','SHOP_BANK');
  const payload = encodeAtomicDailyPayload({
    expenseId:job.entityKey,postingYear:payment.postingYear,postingMonth:payment.postingMonth,postingDay:payment.postingDay,
    description:'B',amountColumn:payment.amountColumn,amountSatang:100,category:'ingredients',
    wallet,operationMarker:marker,
  });
  const requests = insertContinuousDailyRowRequests(2,5,9,payload,undefined,padding);
  const requestDigest = badRequest ? '2'.repeat(64) : sha(['MP348_B_DAILY_POST_V1','book',':batchUpdate',JSON.stringify({requests})]);
  const prepared = '76666666-6666-4666-8666-666666666666';
  const dispatch = '76666666-6666-4666-8666-666666666667';
  const timestamp = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  const dailyApproval='8'.repeat(64);
  if (protectedSpend) h.sqlite.prepare(`INSERT INTO issue348_b_daily_dispatch_approvals
    VALUES(?,?,?,?,'book',?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'))`)
    .run(dailyApproval,round,adoptionApproval,adopted.leaseToken,jobId,worker);
  h.sqlite.prepare(`INSERT INTO serial_pilot_release_b_daily_preparations
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,${timestamp})`).run(round,prepared,adopted.leaseToken,expense.revision,expense.digest,marker,5,9,29,
    await dailySnapshotDigest(before,coords),await dailyPayloadDigest(payload),requestDigest);
  if (spend) h.sqlite.prepare(`INSERT INTO serial_pilot_release_b_daily_dispatches VALUES(?,?,?,?,?,${timestamp})`)
    .run(round,prepared,dispatch,adopted.leaseToken,requestDigest);
  if (protectedSpend && spend) h.sqlite.prepare('INSERT INTO issue348_b_daily_dispatch_approval_uses VALUES(?,?,?,?)')
    .run(round,dailyApproval,dispatch,requestDigest);

  const proof = require('../dist/sheets/release-b-daily-proof.js');
  const grant = async (grantDigest=verificationGrant,workerVersion=verifier,readerAddress=reader,intentDigest=requestDigest) =>
    h.sqlite.prepare(`INSERT INTO serial_pilot_release_b_daily_verification_grants
      VALUES(?,?,?,?,?,?,${timestamp},strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 minutes'),NULL)`)
      .run(grantDigest,round,dispatch,intentDigest,workerVersion,await proof.releaseBDailyReaderDigest(readerAddress));
  Object.assign(h.env,{
    CF_VERSION_METADATA:{id:verifier},GOOGLE_SERVICE_ACCOUNT_EMAIL:reader,GOOGLE_PRIVATE_KEY_BASE64:'synthetic-reader-key',
    ISSUE348_ROUND_READ_ENABLED:'true',ISSUE348_ROUND_B_DAILY_PROOF_ENABLED:'true',ISSUE348_ROUND_B_RESERVATION_ENABLED:'false',
  });

  const row = Array(25).fill(null);
  for (const [column,formula] of Object.entries(appendDailyRowFormulas())) row[Number(column)] = formula;
  row[24] = payload;
  const after = structuredClone(before);
  after.formula[3] = [];
  after.formula[4] = row;
  after.effective[3] = [];
  const effective = Array(25).fill(null);
  const {stableDailyExpenseKey}=require('../dist/sheets/daily-stable-row-plan.js');
  effective[0] = payment.postingYear;
  effective[1] = payment.postingMonth;
  effective[2] = payment.postingDay;
  effective[3] = 'B';
  effective[payment.amountColumn.charCodeAt(0)-65] = 1;
  effective[8] = 1;
  effective[9] = effective[18] = 99;
  effective[20] = Math.floor((Date.UTC(payment.postingYear,payment.postingMonth-1,payment.postingDay)-Date.UTC(1899,11,30))/86400000);
  effective[21] = 'ingredients';
  effective[22] = wallet;
  effective[23] = stableDailyExpenseKey(job.entityKey);
  effective[24] = payload;
  after.effective[4] = effective;
  if (!padding) for (let position=6;position<=10;position++) {
    after.formula[position-1] = templateRow(position);
    after.effective[position-1] = [];
  }
  metadata[1].rowCount = 10;
  const publication = require('../dist/sheets/publication-batch-snapshot.js');
  const capture = t.mock.method(publication,'capturePublicationBatchSnapshot',async (_env,specs,_budget,_oauth,allowed)=>{
    assert.ok(await allowed());
    return structuredClone({specs,metadata,formula:[after.formula,[],[]],effective:[after.effective,[],[]]});
  });
  const formats = Array.from({length:17},(_x,i)=>i<15?{type:'NUMBER',pattern:'#,##0.00'}:i===16?{type:'DATE',pattern:'dd/MM/yyyy'}:null);
  t.mock.method(client,'getSheetCellNumberFormats',async (_env,sheet,id,position)=>{
    assert.deepEqual([sheet,id,position],['draft',2,5]);
    return formats;
  });
  const legacy = require('../dist/sheets/legacy-daily-coverage.js');
  t.mock.method(legacy,'readLegacyDailyCoverage',async ()=>({grid:metadata[0],
    coverage:{status:'VERIFIED',year:payment.postingYear,month:payment.postingMonth,legacyDebitSatang:0,openingSatang:10000}}));
  t.mock.method(require('../dist/sheets/daily-carrier-auth.js'),'verifyDailyCarrierEvidence',async ()=>true);
  let reports = 0;
  const report = t.mock.method(require('../dist/sheets/continuous-report-health.js'),'readContinuousReportHealth',async (_env,_expected,_publication,policy)=>{
    assert.ok(await policy.authorizeRead());
    if (++reports===2 && lateCarrierChange) {
      after.formula[4][24]='';
      after.effective[4][24]='';
    }
    return 'OK';
  });

  const keys = {roundId:round,grantDigest:verificationGrant,requestDigest};
  return {...h,after,sheets,metadata,paused,capture,report,grant,proof,keys,spent:dispatch};
}

function heldState(h) {
  return h.sqlite.prepare(`SELECT j.status,j.lease_token,j.lease_until,j.attempt_count,c.state,c.phase,c.notice_stamp,
    o.state AS operation FROM sync_jobs j JOIN stable_workbook_claims c ON c.operation_token=?
    JOIN stable_recovery_operations o ON o.operation_token=c.operation_token WHERE j.job_id=?`).get(claim,jobId);
}

function proofState(h) {
  return h.sqlite.prepare(`SELECT w.state,
    (SELECT count(*) FROM serial_pilot_release_b_daily_proofs) AS proofs,
    (SELECT count(*) FROM stable_expense_projection_preimages WHERE entity_id='exp_b') AS preimages,
    (SELECT count(*) FROM serial_pilot_release_b_daily_dispatches) AS spends
    FROM stable_projection_writes w WHERE w.entity_id='exp_b'`).get();
}

test('original DAILY spend is proved once after sender replacement and an expired lease',async t=>{
  const h = await spentFixture(t);
  // Advance SQLite's clock without changing any recorded lease or send data.
  const clock = new DatabaseSync(':memory:');
  t.after(()=>clock.close());
  const future = new Date(Date.now()+16*60000).toISOString();
  h.sqlite.function('strftime',{deterministic:true,varargs:true},(format,time,...modifiers)=>
    clock.prepare(`SELECT strftime(${['?','?',...modifiers.map(()=>'?')].join(',')}) AS at`)
      .get(format,time==='now'?future:time,...modifiers).at);
  assert.ok(h.sqlite.prepare("SELECT lease_until<strftime('%Y-%m-%dT%H:%M:%fZ','now') AS expired FROM serial_pilot_release_b_first_leases").get().expired);
  h.sqlite.exec("UPDATE serial_pilot_release_b_writer_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  assert.equal(h.sqlite.prepare('SELECT worker_version FROM serial_pilot_release_b_reservations').get().worker_version,worker);
  await h.grant();
  const old = heldState(h);
  const verify = () => h.proof.verifyReleaseBDailyProof(h.env,h.keys,verifier);
  const [answer,overlap] = await Promise.all([verify(),verify()]);
  assert.equal(answer.outcome,'VERIFIED');
  assert.deepEqual(answer,overlap);
  assert.deepEqual({...proofState(h)},{state:'VERIFIED',proofs:1,preimages:1,spends:1});
  assert.deepEqual(heldState(h),old);
  assert.ok(h.capture.mock.callCount()>0);
  assert.equal(h.queue.length,0);
  const captured = h.capture.mock.callCount();
  h.sqlite.exec("UPDATE serial_pilot_release_b_daily_verification_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  h.env.CF_VERSION_METADATA={id:worker};
  assert.equal((await h.proof.readReleaseBDailyProof(h.env,h.keys,verifier)).outcome,'UNVERIFIED');
  assert.deepEqual(await h.proof.readReleaseBDailyProof(h.env,h.keys,worker),answer);
  assert.deepEqual(await h.proof.readReleaseBDailyProof(h.env,{...h.keys,requestDigest:'3'.repeat(64)},worker),{outcome:'UNVERIFIED'});
  assert.equal(h.capture.mock.callCount(),captured);
  assert.throws(()=>h.sqlite.exec("UPDATE serial_pilot_release_b_daily_proofs SET proof_digest=preimage_digest"),/proof immutable/);
  assert.ok(h.report.mock.calls.every(({arguments:args})=>args[3].exactRanges===true));
});

test('late DAILY carrier drift during the final report read leaves the original spend held',async t=>{
  const h = await spentFixture(t,{lateCarrierChange:true});
  await h.grant();
  const original = heldState(h);
  assert.deepEqual(await h.proof.verifyReleaseBDailyProof(h.env,h.keys,verifier),{outcome:'UNVERIFIED'});
  assert.equal(h.report.mock.callCount(),2);
  assert.deepEqual(heldState(h),original);
  assert.deepEqual({...proofState(h)},{state:'IN_FLIGHT',proofs:0,preimages:0,spends:1});
  assert.equal(h.queue.length,0);
});

test('no proof when the immutable original spend or request identity cannot be established',async t=>{
  for (const mode of ['unspent','request','growth','marker','duplicate','effective ID','wrong grant','wrong reader','wrong Worker','disabled']) await t.test(mode,async t=>{
    const h = await spentFixture(t,{spend:mode!=='unspent',padding:mode!=='growth',badRequest:mode==='request'});
    if (mode==='unspent') await assert.rejects(h.grant(),/grant rejected/);
    else {
      await h.grant();
      if(mode==='wrong Worker') h.env.CF_VERSION_METADATA={id:worker};
      if(mode==='disabled') h.env.ISSUE348_ROUND_B_DAILY_PROOF_ENABLED='false';
      if(mode==='effective ID') h.after.effective[4][23]='unrelated';
      if(mode==='wrong reader') h.env.GOOGLE_SERVICE_ACCOUNT_EMAIL='other@synthetic-book.iam.gserviceaccount.com';
      if(mode==='wrong grant') h.keys.grantDigest='3'.repeat(64);
      if(mode==='growth') h.metadata[1].rowCount=11;
      if(mode==='marker') h.after.formula[4][24]='unrelated';
      if(mode==='duplicate') h.after.formula[7]=[...h.after.formula[4]];
    }
    assert.deepEqual(await h.proof.verifyReleaseBDailyProof(h.env,h.keys,verifier),{outcome:'UNVERIFIED'});
    assert.deepEqual({...proofState(h)},{state:'IN_FLIGHT',proofs:0,preimages:0,spends:Number(mode!=='unspent')});
  });
});

function atProofInsert(h, intercept) {
  const db = h.DB;
  h.env.DB = {
    ...db,
    prepare(sql) {
      const prepared = db.prepare(sql);
      if (!/^s*INSERT INTO serial_pilot_release_b_daily_proofs/.test(sql)) return prepared;
      return {bind(...args) {
        const statement = prepared.bind(...args);
        return {first:()=>intercept(()=>statement.first())};
      }};
    },
    batch:statements=>db.batch(statements),
  };
}

test('DAILY proof commit survives lost acknowledgment and rolls back on drift or preimage failure',async t=>{
  for (const mode of ['lost ACK','source drift','missing guard','missing report guard','missing recovery index','duplicate D1 marker','revoked','preimage failure']) await t.test(mode,async t=>{
    const h = await spentFixture(t);
    await h.grant();
    const old = heldState(h);
    let attempted = false;
    atProofInsert(h,async run=>{
      attempted = true;
      if(mode==='source drift') h.sqlite.exec("UPDATE expense_events SET description='changed' WHERE expense_id='exp_b'");
      if(mode==='duplicate D1 marker') h.sqlite.exec("INSERT INTO atomic_daily_marker_reservations VALUES('other-book',70,'legacy-shadow-marker','exp_b',1,'legacy-other-op','now')");
      if(mode==='missing recovery index') h.sqlite.exec('DROP INDEX stable_recovery_one_active_epoch');
      if(mode==='missing report guard') h.sqlite.exec('DROP TRIGGER continuous_report_attempt_no_delete');
      if(mode==='missing guard') h.sqlite.exec('DROP TRIGGER serial_pilot_release_b_daily_proof_apply');
      if(mode==='revoked') h.sqlite.exec("UPDATE serial_pilot_release_b_daily_verification_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
      if(mode==='preimage failure') h.sqlite.exec("CREATE TRIGGER synthetic_preimage_failure BEFORE INSERT ON stable_expense_projection_preimages BEGIN SELECT RAISE(ABORT,'test preimage failed'); END");
      const result = await run();
      if(mode==='lost ACK') throw Error('synthetic committed response lost');
      return result;
    });
    const result = await h.proof.verifyReleaseBDailyProof(h.env,h.keys,verifier);
    assert.ok(attempted);
    const completed = mode==='lost ACK';
    assert.equal(result.outcome,completed?'VERIFIED':'UNVERIFIED');
    assert.deepEqual({...proofState(h)},{state:completed?'VERIFIED':'IN_FLIGHT',proofs:Number(completed),preimages:Number(completed),spends:1});
    assert.deepEqual(heldState(h),old);
  });
});


test('Production DAILY observer requires the approved original spend before touching Sheets',async t=>{
  const h=await spentFixture(t);
  await h.grant();
  h.env.APP_ENV='production';
  const reads=h.sheets.mock.callCount();
  assert.deepEqual(await h.proof.verifyReleaseBDailyProof(h.env,h.keys,verifier),{outcome:'UNVERIFIED'});
  assert.equal(h.sheets.mock.callCount(),reads);
  assert.equal(proofState(h).proofs,0);
});

test('protected DAILY proof keeps the original Workerd receipt through a lost Worker reply',async t=>{
  const h=await spentFixture(t,{protectedSpend:true});
  const db=await workerdFixture(t,h.sqlite);
  const {runBDailyProof}=await import('../scripts/prod-issue348-b-daily-proof.mjs');
  const {handleAdmin}=require('../dist/admin/handler.js');
  const hashText=value=>createHash('sha256').update(value).digest('hex');
  const auth='synthetic-private-token-'.repeat(3),scope={round_id:round,spreadsheet_id:'book'};
  Object.assign(h.env,{DB:db,APP_ENV:'production',ADMIN_TOKEN:auth,ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true'});
  let expected,actions=0;
  const ctx={sha:'a'.repeat(40),version:verifier,databaseId:'synthetic-d1',backupCreatedAt:Date.now(),
    env:{ORIGIN_FINGERPRINT:fingerprint,ROUND_ID_SHA256:hashText(round),ROUND_B_DAILY_REQUEST_SHA256:h.keys.requestDigest,
      ORIGIN_WRITER_SHA256:hashText(reader),ORIGIN_FENCE_SHA256:fence,EXPECTED_WORKER_VERSION_SHA256:hashText(verifier),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,params=[])=>{
      const result=await db.prepare(sql).bind(...params.map(String)).all();
      assert.equal(result.success,true);
      return result.results;
    },
    verifyProfile:async(version,flags)=>{
      assert.equal(version,verifier);
      assert.equal(flags.ISSUE348_ROUND_B_DAILY_PROOF_ENABLED,'true');
    },
    getScope:async()=>({workbookSha256:hashText('book'),writerSha256:hashText(reader),
      bDailyReaderSha256:await h.proof.releaseBDailyReaderDigest(reader)}),
    requireOwnerApproval:async(value)=>assert.equal(value,'Approved #348 B DAILY proof SHA-256: '+expected),
    preflightWrite:async()=>{},
    admin:async(body)=>{
      actions++;
      const reply=await handleAdmin(new Request('https://example.invalid/admin/stable-sync/serial-round-recovery',{
        method:'POST',headers:{authorization:'Bearer '+auth,'x-malipang-expected-worker-version':verifier},
        body:JSON.stringify(body),
      }),h.env,{});
      assert.equal((await reply.json()).outcome,'VERIFIED');
      throw Error('synthetic response loss');
    },
  };
  const ready=await runBDailyProof({...ctx,phase:'B_PREPARE_DAILY_PROOF'},scope);
  assert.equal(ready.status,'B_DAILY_PROOF_READY');
  assert.equal(actions,0);
  expected=ready.approvalSha256;
  await assert.rejects(runBDailyProof({...ctx,phase:'B_OBSERVE_DAILY_PROOF'},scope),/ISSUE348_B_DAILY_PROOF_READBACK_REQUIRED/);
  const verified=await runBDailyProof({...ctx,phase:'B_DAILY_PROOF_READ'},scope);
  assert.equal(verified.status,'B_DAILY_VERIFIED');
  const reads=h.capture.mock.callCount();
  assert.ok(reads>0);
  assert.deepEqual(await runBDailyProof({...ctx,phase:'B_OBSERVE_DAILY_PROOF'},scope),verified);
  assert.equal(h.capture.mock.callCount(),reads);
  assert.equal(actions,1);
  assert.equal((await ctx.d1('SELECT count(*) n FROM serial_pilot_release_b_daily_proofs'))[0].n,1);
});
