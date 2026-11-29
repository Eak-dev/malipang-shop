import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import test from 'node:test';
import {expenseSqlite} from './helpers/expense-sqlite.mjs';

const require = createRequire(import.meta.url);
const {continuousDailyCutoverStatements} = require('../dist/sheets/continuous-daily-cutover.js');
const {readExactUndoClaim, exactUndoClaimFingerprint} = require('../dist/admin/exact-pre-cutover-undo-claim.js');
const {
 beginExactUndoNotice, readExactUndoNotice, finalizeExactUndoClaim, readExactUndoCompletion,
} = require('../dist/admin/exact-pre-cutover-undo-audit.js');
const {verifyExactUndoProviderBoundary} = require('../dist/admin/exact-pre-cutover-undo-provider.js');
const {dailyCancelTombstone} = require('../dist/sheets/continuous-daily-cancel-evidence.js');
const {ReviewRequestBudget} = require('../dist/sheets/review-request-budget.js');
const client = require('../dist/sheets/client.js');
const exactReader = require('../dist/sheets/exact-range-read.js');
const report = require('../dist/sheets/continuous-report-health.js');
const workerVersion = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const style = 'b'.repeat(64);
const stamp = '2026-03-01 01:23:45 • ' + 'c'.repeat(32);
const dateAt = offset => new Date(Date.now() + offset).toISOString();

async function fixture() {
 const h = expenseSqlite();
 const {sqlite,DB,env} = h;
 env.GOOGLE_SPREADSHEET_ID = 'fixture-book';
 env.STABLE_RECOVERY_GATE_ENABLED = 'true';
 sqlite.exec(`
  UPDATE stable_sync_cutover SET state='ACTIVE',activated_at='2020-01-01T00:00:00.000Z';
  INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,created_at,updated_at)
  VALUES('fixture-book','fixture-claim','HELD','now','now');
  INSERT INTO expense_events(expense_id,message_id,line_user_id,description,amount_satang,payment_key,source_wallet,category,transaction_date,status,created_at,updated_at,version)
  VALUES('exp_fixture','fixture-message','fixture-user','synthetic purchase',123,'transfer','SHOP_BANK','ingredients','2020-01-01','CANCELLED','2020-01-01T00:00:00.000Z','2020-01-01T00:00:01.000Z',2);
  INSERT INTO expense_audit_log(audit_id,action,expense_id,before_json,after_json,created_at)
  VALUES('fixture-undo-audit','UNDO','exp_fixture','{"status":"CONFIRMED","version":1}','{"status":"CANCELLED","version":2}','2020-01-01T00:00:01.000Z');
 `);
 const insertStage = sqlite.prepare(`
  INSERT INTO continuous_report_cutover_attempts
  (spreadsheet_id,stage,operation_token,manifest_digest,manifest_json,cell_count,state,created_at,updated_at)
  VALUES('fixture-book',?,'fixture-claim',?,'[{}]',1,'IN_FLIGHT','now','now')
 `);
 const verifyStage = sqlite.prepare("UPDATE continuous_report_cutover_attempts SET state='VERIFIED' WHERE stage=?");
 const manifestHash = createHash('sha256').update('[{}]').digest('hex');
 for(const stage of ['VIEWS','DAILY_J','REPORTS']){
  insertStage.run(stage,manifestHash);
  verifyStage.run(stage);
 }
 const revision = sqlite.prepare('SELECT revision FROM stable_source_revision WHERE singleton=1').get().revision;
 await DB.batch(continuousDailyCutoverStatements(env,{
  book:'fixture-book', legacySheetId:1, legacySheetName:'รายวัน', continuousSheetId:2, continuousSheetName:'draft',
  rawSheetId:3, rawSheetName:'raw', detailSheetId:4, detailSheetName:'detail', claim:'fixture-claim',
  revision, mustBeCancelledOrAbsentExpenseIds:['exp_missing1','exp_missing2'],
 }));
 const start=dateAt(1000), claimUpdated=dateAt(2500), undoUpdated=dateAt(2900);
 sqlite.prepare(`
  UPDATE stable_workbook_claims SET state='REVIEW',phase='OPERATION',review_reason='UNCLASSIFIED_ERROR',
  notice_stamp='fixture-notice',notice_identity='fixture-style',created_at=?,updated_at=?
 `).run(start,claimUpdated);
 const addJob=sqlite.prepare(`
  INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,attempt_count,last_error,updated_at)
  VALUES(?,'EXPENSE','exp_fixture',?,?,?, ?,?,?)
 `);
 addJob.run('fixture-confirm',1,'confirm-trace','PENDING',0,'STABLE_SHEETS_PACING_BLOCKED',dateAt(500));
 addJob.run('fixture-undo',2,'undo-trace','REVIEW',1,'STABLE_SYNC_REVIEW',undoUpdated);
 return h;
}

test('reads one exact held pair and builds a stable, hash-only certificate', async () => {
 const h=await fixture();
 try{
  const proof=await readExactUndoClaim(h.env);
  assert.equal(proof.claim_token,'fixture-claim');
  assert.equal(proof.confirm_job,'fixture-confirm');
  assert.equal(proof.undo_job,'fixture-undo');
  assert.match(await exactUndoClaimFingerprint(proof),/^[0-9a-f]{64}$/);
  assert.equal(await exactUndoClaimFingerprint(proof),await exactUndoClaimFingerprint(await readExactUndoClaim(h.env)));
  assert.notEqual(await exactUndoClaimFingerprint({...proof,claim_token:'different'}),await exactUndoClaimFingerprint(proof));
  assert.equal(h.DB.runs.length,0);
 }finally{h.close();}
});

for(const [name,sql] of [
 ['queued predecessor has already attempted',"UPDATE sync_jobs SET attempt_count=1 WHERE job_id='fixture-confirm'"],
 ['Undo preceded the claim write',"UPDATE sync_jobs SET updated_at='2020-01-01T00:00:00.000Z' WHERE job_id='fixture-undo'"],
 ['the source has no matching Undo audit',"UPDATE expense_audit_log SET created_at='2020-01-01T00:00:00.000Z' WHERE audit_id='fixture-undo-audit'"],
 ['another job version is present',"INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,updated_at) VALUES('extra-job','EXPENSE','exp_fixture',3,'extra-trace','PENDING','now')"],
 ['a retained row index contradicts the target',"INSERT INTO sheet_row_index(sheet_name,entity_key,row_number) VALUES('รายวัน','exp_fixture',4)"],
 ['a competing job is processing',"INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,updated_at) VALUES('other','ATTENDANCE_EVENT','test-other',1,'trace-other','PROCESSING','now')"],
 ['another workbook claim exists',"INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,created_at,updated_at) VALUES('other-book','other-token','HELD','now','now')"],
])test(`declines when ${name}`,async()=>{
 const h=await fixture();
 try{h.sqlite.exec(sql);assert.equal(await readExactUndoClaim(h.env),null);assert.equal(h.DB.runs.length,0);}
 finally{h.close();}
});

async function begin(h) {
 const claim=await readExactUndoClaim(h.env);
 const fingerprint=await exactUndoClaimFingerprint(claim);
 const notice=await beginExactUndoNotice(h.env,claim,fingerprint,{workerVersion,style,stamp});
 assert.ok(notice);
 return {claim,fingerprint,notice};
}

test('reserves notice intent once and preserves it after acknowledgement loss',async()=>{
 const h=await fixture(),prepare=h.DB.prepare;
 try{
  let injected=false;
  h.DB.prepare=function(sql){
   const stmt=prepare.call(this,sql);
   if(sql.includes('INSERT INTO admin_audit')&&sql.includes('RETURNING id')){
    const all=stmt.all;
    stmt.all=async function(){
     const result=await all.call(this);
     if(!injected){injected=true;throw Error('lost D1 acknowledgement');}
     return result;
    };
   }
   return stmt;
  };
  const claim=await readExactUndoClaim(h.env),fingerprint=await exactUndoClaimFingerprint(claim);
  await assert.rejects(beginExactUndoNotice(h.env,claim,fingerprint,{workerVersion,style,stamp}),/lost D1 acknowledgement/);
  assert.deepEqual(await readExactUndoNotice(h.env,fingerprint),{fingerprint,undoJob:claim.undo_job,workerVersion,style,stamp});
  assert.equal(await beginExactUndoNotice(h.env,claim,fingerprint,{workerVersion,style,stamp}),null);
  assert.equal(h.sqlite.prepare('SELECT count(*) n FROM admin_audit').get().n,1);
  assert.equal(h.sqlite.prepare('SELECT count(*) n FROM stable_workbook_claims').get().n,1);
 }finally{h.close();}
});

test('a changed pin cannot authorize another notice for the same workbook claim',async()=>{
 const h=await fixture();
 try{
  const {fingerprint}=await begin(h);
  h.sqlite.exec("UPDATE sync_jobs SET trace_id='replacement-trace' WHERE job_id='fixture-confirm'");
  const after=await readExactUndoClaim(h.env),changed=await exactUndoClaimFingerprint(after);
  assert.notEqual(changed,fingerprint);
  assert.equal(await beginExactUndoNotice(h.env,after,changed,{workerVersion,style,stamp}),null);
  assert.equal(h.sqlite.prepare('SELECT count(*) n FROM admin_audit').get().n,1);
 }finally{h.close();}
});

test('commit atomically releases the pinned claim and preserves the cancelled source',async()=>{
 const h=await fixture();
 try{
  const {claim,fingerprint,notice}=await begin(h);
  assert.equal(await readExactUndoCompletion(h.env,fingerprint),null);
  assert.equal(await finalizeExactUndoClaim(h.env,claim,notice),true);
  assert.deepEqual(await readExactUndoCompletion(h.env,fingerprint),notice);
  assert.equal(h.sqlite.prepare('SELECT count(*) n FROM stable_workbook_claims').get().n,0);
  assert.deepEqual(h.sqlite.prepare("SELECT entity_version AS version,status,last_error FROM sync_jobs WHERE entity_key='exp_fixture' ORDER BY entity_version").all().map(x=>({...x})),[
   {version:1,status:'REVIEW',last_error:'CONTINUOUS_CANCEL_PRE_CUTOVER_REVIEW'},
   {version:2,status:'REVIEW',last_error:'STABLE_SYNC_REVIEW'},
  ]);
  assert.deepEqual({...h.sqlite.prepare("SELECT status,version FROM expense_events WHERE expense_id='exp_fixture'").get()},{status:'CANCELLED',version:2});
 }finally{h.close();}
});

test('changes after positive readback roll back claim release and its audit',async()=>{
 const h=await fixture();
 try{
  const {claim,fingerprint,notice}=await begin(h);
  h.sqlite.exec("UPDATE sync_jobs SET updated_at='2020-01-01T00:00:00.000Z' WHERE job_id='fixture-confirm'");
  await assert.rejects(finalizeExactUndoClaim(h.env,claim,notice),/malformed JSON/);
  assert.equal(await readExactUndoCompletion(h.env,fingerprint),null);
  assert.equal(h.sqlite.prepare("SELECT status FROM sync_jobs WHERE job_id='fixture-confirm'").get().status,'PENDING');
  assert.equal(h.sqlite.prepare("SELECT state FROM stable_workbook_claims").get().state,'REVIEW');
  assert.equal(h.sqlite.prepare("SELECT count(*) n FROM admin_audit").get().n,1);
 }finally{h.close();}
});

test('lost final commit acknowledgement is readable without permitting another notice write',async()=>{
 const h=await fixture();
 try{
  const {claim,fingerprint,notice}=await begin(h);
  h.DB.failAfterCommit=true;
  await assert.rejects(finalizeExactUndoClaim(h.env,claim,notice),/fixture crash after commit/);
  h.DB.failAfterCommit=false;
  assert.deepEqual(await readExactUndoCompletion(h.env,fingerprint),notice);
  assert.equal(await readExactUndoClaim(h.env),null);
  assert.equal(await beginExactUndoNotice(h.env,claim,fingerprint,{workerVersion,style,stamp}),null);
  assert.equal(h.sqlite.prepare('SELECT count(*) n FROM admin_audit').get().n,2);
 }finally{h.close();}
});

test('strict Sheets reads require exact workbook, ranges and row dimensions, including empty ranges',()=>{
 const requested=["'รายวัน'!X4:X100", "'raw'!Z2:Z100"];
 const valueRanges=[{range:"'รายวัน'!X4:X100",majorDimension:'ROWS'},{range:'raw!Z2:Z100',majorDimension:'ROWS',values:[['value']]}];
 assert.deepEqual(exactReader.exactBatchSheetValues('fixture-book',requested,{spreadsheetId:'fixture-book',valueRanges}),[[],[['value']]]);
 for(const response of [
  {spreadsheetId:'other-book',valueRanges},
  {spreadsheetId:'fixture-book',valueRanges:[{},{}]},
  {spreadsheetId:'fixture-book',valueRanges:[...valueRanges].reverse()},
  {spreadsheetId:'fixture-book',valueRanges:[{...valueRanges[0],majorDimension:'COLUMNS'},valueRanges[1]]},
  {spreadsheetId:'fixture-book',valueRanges:[{...valueRanges[0],range:"'รายวัน'!X4:X99"},valueRanges[1]]},
 ])assert.throws(()=>exactReader.exactBatchSheetValues('fixture-book',requested,response),/IDENTITY_UNVERIFIED/);
});

test('exact provider read uses a single bounded request and rejects target binding changes',async()=>{
 const oauth=require('../dist/sheets/google-auth.js'),network=require('../dist/shared/async.js');
 const savedToken=oauth.getGoogleAccessToken,savedFetch=network.fetchWithTimeout;
 const env={DB:{},GOOGLE_SPREADSHEET_ID:'fixture-book'},range="'draft'!X4:Y100";
 const policy={kind:'continuous-expense',budget:new ReviewRequestBudget(40)};
 try{
  oauth.getGoogleAccessToken=async()=> 'synthetic-token';
  let moved=false,calls=0;
  network.fetchWithTimeout=async(value,init,timeout)=>{
   calls++;
   const url=new URL(value);
   assert.equal(url.origin,'https://sheets.googleapis.com');
   assert.equal(url.pathname,'/v4/spreadsheets/fixture-book/values:batchGet');
   assert.deepEqual(url.searchParams.getAll('ranges'),[range]);
   assert.equal(url.searchParams.get('majorDimension'),'ROWS');
   assert.equal(url.searchParams.get('valueRenderOption'),'UNFORMATTED_VALUE');
   assert.equal(url.searchParams.get('dateTimeRenderOption'),'SERIAL_NUMBER');
   assert.equal(init.redirect,'manual');assert.equal(timeout,15000);
   if(moved)env.GOOGLE_SPREADSHEET_ID='moved-book';
   return Response.json({spreadsheetId:'fixture-book',valueRanges:[{range:'draft!X4:Y100',majorDimension:'ROWS'}]});
  };
  assert.deepEqual(await exactReader.batchGetExactSheetValues(env,[range],'EFFECTIVE',policy),[[]]);
  assert.equal(calls,1);assert.equal(policy.budget.used,1);
  moved=true;
  await assert.rejects(exactReader.batchGetExactSheetValues(env,[range],'EFFECTIVE',policy),/IDENTITY_UNVERIFIED/);
  assert.equal(calls,2);assert.equal(policy.budget.used,2);
 }finally{oauth.getGoogleAccessToken=savedToken;network.fetchWithTimeout=savedFetch;}
});

for(const mode of ['clear','hidden-carrier','exact-tombstone','anonymous-same-day','anonymous-undated','anonymous-invalid-date','anonymous-credit-posting','provider-view-mismatch','short-response','grid-drift']){
 test(`provider boundary ${mode} evaluates markers, legacy rows, reports and grid identity`,async()=>{
  const h=await fixture();
  const savedGrid=client.getSpreadsheetSheetProperties,savedExactRead=exactReader.batchGetExactSheetValues;
  const readReport=report.readContinuousReportHealth;
  try{
   Object.assign(h.env,{
    STABLE_PHASE1_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',
    SHEET_EXPENSE_DAILY:'รายวัน',CONTINUOUS_DAILY_SHEET:'draft',CONTINUOUS_DAILY_SHEET_ID:'2',
    SHEET_EXPENSE_RAW:'V52_EXPENSE_RAW',CONTINUOUS_RAW_SHEET:'raw',CONTINUOUS_RAW_SHEET_ID:'3',
    SHEET_PURCHASE_DETAILS:'รายละเอียดการซื้อ',CONTINUOUS_DETAIL_SHEET:'detail',CONTINUOUS_DETAIL_SHEET_ID:'4',
   });
   let reads=0, reportReads=0;
   const grids=[
    {sheetId:1,title:'รายวัน',rowCount:8,columnCount:25},{sheetId:2,title:'draft',rowCount:9,columnCount:29},
    {sheetId:5,title:'V52_EXPENSE_RAW',rowCount:8,columnCount:26},{sheetId:3,title:'raw',rowCount:9,columnCount:26},
    {sheetId:6,title:'รายละเอียดการซื้อ',rowCount:8,columnCount:20},{sheetId:4,title:'detail',rowCount:9,columnCount:26},
   ];
   client.getSpreadsheetSheetProperties=async()=>{
    reads++;
    return mode==='grid-drift'&&reads===2?grids.map(x=>x.sheetId===2?{...x,rowCount:10}:x):grids;
   };
   const fill=async(ranges,formula)=>ranges.map(async range=>{
    if(formula&&mode==='hidden-carrier'&&range.includes("'raw'!Z2")){
     return [["MPL1␟EXPENSE_RAW␟exp_fixture␟␟1␟CONFIRMED"]];
    }
    if(formula&&mode==='exact-tombstone'&&range.includes("'draft'!X4")){
     return [[null,await dailyCancelTombstone('fixture-claim')]];
    }
    if(!formula&&mode.startsWith('anonymous-')&&range.includes("'รายวัน'!A4")){
     const row=Array(24).fill(null);
     row[1]=1;
     row[5]=1.23;
     if(mode==='anonymous-same-day')row[20]='2020-01-01';
     if(mode==='anonymous-invalid-date')row[20]='2020-02-30';
     if(mode==='anonymous-credit-posting')row[20]='2020-02-01';
     return [row];
    }
    return [];
   });
   // Use Promise.all because the test carrier for the exact operation is hashed.
   exactReader.batchGetExactSheetValues=async(_env,ranges,render)=>mode==='short-response'?[]:Promise.all(await fill(ranges,render==='FORMULA'));
   report.readContinuousReportHealth=async(_env,expected)=>{
    reportReads++;
    assert.deepEqual(expected,{expenseId:'exp_fixture',absent:true,absentFromViews:true});
    return mode==='provider-view-mismatch'?'CAPACITY':'OK';
   };
   const evidence=await readExactUndoClaim(h.env);
   if(mode==='anonymous-credit-posting')evidence.source_payment='kbank';
   assert.equal(await verifyExactUndoProviderBoundary(h.env,evidence,new ReviewRequestBudget(40)),mode==='clear');
   if(mode==='clear')assert.equal(reportReads,1);
  }finally{client.getSpreadsheetSheetProperties=savedGrid;exactReader.batchGetExactSheetValues=savedExactRead;report.readContinuousReportHealth=readReport;h.close();}
 });
}

const operations = require('../dist/admin/exact-pre-cutover-undo-operation.js');
const proofModule = require('../dist/admin/exact-pre-cutover-undo-provider.js');
const notices = require('../dist/sheets/stable-edit-notice.js');

test('the admin route requires authorization, exact Worker and explicit opt-in',async()=>{
 const h=await fixture();
 const {handleAdmin}=require('../dist/admin/handler.js');
 try{
  h.env.ADMIN_TOKEN='a'.repeat(32);
  h.env.CF_VERSION_METADATA={id:workerVersion};
  const fingerprint=await exactUndoClaimFingerprint(await readExactUndoClaim(h.env));
  const send=(authorization,version,action='PROBE')=>handleAdmin(new Request('https://fixture.local'+operations.exactUndoRecoveryPath,{
   method:'POST',headers:{authorization,'x-malipang-expected-worker-version':version,'content-type':'application/json'},
   body:JSON.stringify({action,fingerprint}),
  }),h.env,{});
  assert.equal((await send('',workerVersion)).status,401);
  const bearer='Bearer '+h.env.ADMIN_TOKEN;
  assert.equal((await send(bearer,'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb')).status,409);
  assert.equal((await send(bearer,workerVersion,'WRITE_NOTICE')).status,400);
  const disabled=await send(bearer,workerVersion);
  assert.equal(disabled.status,409);
  assert.deepEqual(await disabled.json(),{ok:false,outcome:'HELD',servedVersion:workerVersion});
  assert.equal(h.sqlite.prepare('SELECT count(*) n FROM admin_audit').get().n,0);
  assert.equal(h.sqlite.prepare('SELECT count(*) n FROM stable_workbook_claims').get().n,1);
 }finally{h.close();}
});

for(const mode of ['success','lost-provider-response','lost-commit-response','provider-did-not-apply','source-drift','missing-writer-fence']){
 test(`operator ${mode} always re-reads exact evidence and never resends the notice`,async()=>{
  const h=await fixture();
  const saved=[proofModule.verifyExactUndoProviderBoundary,notices.stableNoticeStyleFingerprint,client.batchUpdateSpreadsheetWithReply];
  let status='พักแก้ไฟล์',noticeStamp='fixture-notice',posts=0;
  try{
   const claim=await readExactUndoClaim(h.env),fingerprint=await exactUndoClaimFingerprint(claim);
   Object.assign(h.env,{
    APP_ENV:'production',RUNTIME_MODE:'production',CF_VERSION_METADATA:{id:workerVersion},MONTHLY_REPORT_OPERATOR_ENABLED:'false',
    STABLE_PHASE1_ENABLED:'true',STABLE_SCOPED_REVIEW_ENABLED:'true',STABLE_SHEETS_PACING_ENABLED:'true',
    SHEETS_SYNC_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',
    PRE_CUTOVER_UNDO_RECOVERY_SHA256:fingerprint,
   });
   proofModule.verifyExactUndoProviderBoundary=async()=>true;
   notices.stableNoticeStyleFingerprint=async(_env,identity,wantedStatus,wantedStamp)=>
     identity==='fixture-style'&&wantedStatus===status&&wantedStamp===noticeStamp?style:null;
   client.batchUpdateSpreadsheetWithReply=async(_env,requests,before)=>{
    await before();
    posts++;
    assert.equal(h.sqlite.prepare("SELECT count(*) n FROM admin_audit").get().n,1);
    assert.equal(requests.length,2);
    assert.ok(requests.every(r=>r.findReplace.range.sheetId===1815870717&&r.findReplace.range.startRowIndex===0&&r.findReplace.range.endRowIndex===1&&r.findReplace.matchCase===true));
    if(mode==='provider-did-not-apply')throw Error('unknown provider response');
    for(const {findReplace:r} of requests){
     if(r.range.startColumnIndex===1){assert.equal(r.find,status);status=r.replacement;}
     else{assert.equal(r.range.startColumnIndex,2);assert.equal(r.find,noticeStamp);noticeStamp=r.replacement;}
    }
    if(mode==='lost-provider-response')throw Error('lost provider ACK');
    return {replies:requests.map(()=>({findReplace:{valuesChanged:1,occurrencesChanged:1,formulasChanged:0}}))};
   };
   const run=(action,approval=true)=>operations.operateExactUndoRecovery(h.env,{action,fingerprint,
    ...(action==='WRITE_NOTICE'||action==='COMMIT'?{externalWritersFenced:approval,ownerSupervising:approval}:{})
   },workerVersion);
   assert.equal(await run('PROBE'),'READY');
   assert.equal(posts,0);
   assert.equal(h.sqlite.prepare("SELECT count(*) n FROM admin_audit").get().n,0);
   if(mode==='missing-writer-fence'){
    assert.equal(await run('WRITE_NOTICE',false),'HELD');
    assert.equal(await run('COMMIT',false),'HELD');
    assert.equal(posts,0);
    return;
   }
   const outcome=await run('WRITE_NOTICE');
   assert.equal(outcome,mode==='lost-provider-response'||mode==='provider-did-not-apply'?'NOTICE_UNKNOWN':'NOTICE_SENT');
   assert.equal(posts,1);
   assert.equal(h.sqlite.prepare("SELECT state FROM stable_workbook_claims").get().state,'REVIEW');
   assert.equal(await run('WRITE_NOTICE'),'HELD');
   if(mode==='source-drift')h.sqlite.exec("UPDATE sync_jobs SET updated_at='2020-01-01T00:00:00.000Z' WHERE job_id='fixture-confirm'");
   const eligible=['success','lost-provider-response','lost-commit-response'].includes(mode);
   assert.equal(await run('INSPECT'),eligible?'NOTICE_MATCHED':'HELD');
   h.DB.failAfterCommit=mode==='lost-commit-response';
   assert.equal(await run('COMMIT'),mode==='lost-commit-response'?'COMMIT_UNKNOWN':eligible?'COMPLETE':'HELD');
   h.DB.failAfterCommit=false;
   if(eligible){
    assert.equal(await run('INSPECT'),'COMPLETE');
    h.sqlite.exec("INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,created_at,updated_at) VALUES('other-book','other-token','HELD','now','now')");
    assert.equal(await run('INSPECT'),'HELD');
    h.sqlite.exec("DELETE FROM stable_workbook_claims WHERE spreadsheet_id='other-book'");
    const correctStamp=noticeStamp;
    noticeStamp='unexpected change';
    assert.equal(await run('INSPECT'),'HELD');
    noticeStamp=correctStamp;
    assert.equal(await run('INSPECT'),'COMPLETE');
   }
   assert.equal(posts,1);
   assert.equal(h.sqlite.prepare("SELECT count(*) n FROM stable_workbook_claims").get().n,eligible?0:1);
   assert.equal(h.sqlite.prepare("SELECT count(*) n FROM admin_audit").get().n,eligible?2:1);
  }finally{
   [proofModule.verifyExactUndoProviderBoundary,notices.stableNoticeStyleFingerprint,client.batchUpdateSpreadsheetWithReply]=saved;
   h.close();
  }
 });
}
