process.env.MALIPANG_TEST_CANDIDATE_FLAGS='1'; // candidate behaviour flags on for this file
import test from 'node:test';import assert from 'node:assert/strict';import {createRequire} from 'node:module';import {expenseSqlite} from './helpers/expense-sqlite.mjs';import {cutoverReadySql} from './helpers/cutover-ready.mjs';
const require=createRequire(import.meta.url),route=require('../dist/sheets/continuous-daily-route.js'),{armNextContinuousExpense,holdContinuousHistoricalExpenses,holdContinuousUndoVersionGaps,holdContinuousConfirmationVersionGaps,holdContinuousExpenseHistory,holdContinuousExpiredLease}=require('../dist/sheets/continuous-normal-recovery.js'),{sweepSyncFailureAlerts}=require('../dist/line/sync-failure-alerts.js');
function fixture(){
 const h=expenseSqlite(),original=route.assertContinuousDailyActivated,prepare=h.DB.prepare,batch=h.DB.batch;
 h.DB.prepare=function(sql){const s=prepare.call(this,sql),run=s.run;s.run=async function(){return {...await run.call(this),success:true}};return s};h.DB.batch=async function(s){return(await batch.call(this,s)).map(x=>({...x,success:true}))};
 Object.assign(h.env,{GOOGLE_SPREADSHEET_ID:'book',STABLE_PHASE1_ENABLED:'true',STABLE_SHEETS_PACING_ENABLED:'true',STABLE_RECOVERY_GATE_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',CONTINUOUS_DAILY_SHEET:'draft',CONTINUOUS_DAILY_SHEET_ID:'2',CONTINUOUS_RAW_SHEET:'raw_new',CONTINUOUS_RAW_SHEET_ID:'3',CONTINUOUS_DETAIL_SHEET:'detail_new',CONTINUOUS_DETAIL_SHEET_ID:'4',CONTINUOUS_NORMAL_EXPENSE_RECOVERY_ENABLED:'true'});
 h.sqlite.exec(`UPDATE stable_sync_cutover SET state='ACTIVE',activated_at='now';
 INSERT INTO expense_events(expense_id,message_id,line_user_id,description,amount_satang,payment_key,source_wallet,category,transaction_date,status,created_at,version) VALUES('exp_old','oldmsg','owner','old',100,'transfer','SHOP_BANK','ingredients','2026-11-15','CONFIRMED','now',1);
 INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,updated_at) VALUES('oldjob','EXPENSE','exp_old',1,'oldtrace','PENDING','2020');
 INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,created_at,updated_at) VALUES('book','claim','HELD','now','now');
 INSERT INTO continuous_cutover_operator(spreadsheet_id,operation_token,origin,state,created_at,updated_at) VALUES('book','claim','NEW','STARTING','now','now');
 UPDATE continuous_cutover_operator SET state='HELD';UPDATE continuous_cutover_operator SET state='RELEASING';UPDATE continuous_cutover_operator SET state='COMPLETE';
 INSERT INTO continuous_daily_cutovers(spreadsheet_id,legacy_sheet_id,legacy_sheet_name,continuous_sheet_id,continuous_sheet_name,raw_sheet_id,raw_sheet_name,detail_sheet_id,detail_sheet_name,claim_token,source_revision,state,prepared_at) SELECT 'book',1,'old',2,'draft',3,'raw_new',4,'detail_new','claim',revision,'PREPARED','now' FROM stable_source_revision;
 INSERT INTO continuous_daily_pre_cutover_expenses VALUES('book','exp_old');${cutoverReadySql('claim')}
 UPDATE continuous_daily_cutovers SET state='ACTIVE',activated_at='now';DELETE FROM stable_workbook_claims;
 INSERT INTO continuous_canary_operator(spreadsheet_id,expense_id,document_id,item_id,line_user_id,transaction_date,trace_id,state,created_at,updated_at) VALUES('book','exp_canary_test','doc_canary_test','item_canary_test','CANARY_NO_LINE_test','2026-11-15','trace_canary_test','DRAFT','now','now');
 UPDATE continuous_canary_operator SET state='CONFIRMING';UPDATE continuous_canary_operator SET state='CONFIRMED';UPDATE continuous_canary_operator SET state='ARMED_CONFIRM';
 UPDATE continuous_canary_operator SET state='DUPLICATE_ARMED',duplicate_epoch_id='duplicate_epoch';UPDATE continuous_canary_operator SET state='DUPLICATE_SEEN';UPDATE continuous_canary_operator SET state='DUPLICATE_VERIFIED';UPDATE continuous_canary_operator SET state='UNDOING';UPDATE continuous_canary_operator SET state='UNDONE';UPDATE continuous_canary_operator SET state='ARMED_UNDO';UPDATE continuous_canary_operator SET state='VERIFIED';`);
 route.assertContinuousDailyActivated=async()=>({sheet:'draft',sheetId:2});
 const make=(id,version=1)=>{h.sqlite.prepare("INSERT INTO expense_events(expense_id,message_id,line_user_id,description,amount_satang,payment_key,source_wallet,category,transaction_date,status,created_at,version) VALUES(?,?, 'owner','new',100,'transfer','SHOP_BANK','ingredients','2026-11-15',?,'now',?)").run(id,`${id}_message`,version===1?'CONFIRMED':'CANCELLED',version);h.sqlite.prepare("INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,updated_at) VALUES(?,'EXPENSE',?,?,?,'PENDING','2021')").run(`${id}_1`,id,1,`${id}_trace`);if(version===2)h.sqlite.prepare("INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,updated_at) VALUES(?,'EXPENSE',?,2,?,'PENDING','2022')").run(`${id}_2`,id,`${id}_trace`);};
 return {...h,make,close(){route.assertContinuousDailyActivated=original;h.close()}};
}
test('automatically arms only one new confirmed expense, never an older source',async()=>{const h=fixture();try{
 h.make('exp_new');assert.equal(await armNextContinuousExpense(h.env),true);
 const row=h.sqlite.prepare("SELECT target_key,target_version,state FROM stable_recovery_epochs").get();assert.deepEqual({...row},{target_key:'exp_new',target_version:1,state:'ARMED'});
 assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM continuous_normal_recovery_admissions').get().n,1);assert.equal(await armNextContinuousExpense(h.env),false);assert.equal(h.sqlite.prepare("SELECT status FROM sync_jobs WHERE job_id='oldjob'").get().status,'PENDING');
 }finally{h.close()}});
test('canary verification and opt-in gate are required',async()=>{const h=fixture();try{h.make('exp_new');h.env.CONTINUOUS_NORMAL_EXPENSE_RECOVERY_ENABLED='false';assert.equal(await armNextContinuousExpense(h.env),false);h.env.CONTINUOUS_NORMAL_EXPENSE_RECOVERY_ENABLED='true';h.sqlite.exec('DROP TRIGGER continuous_canary_transition; UPDATE continuous_canary_operator SET state=\'ABORTED\'');assert.equal(await armNextContinuousExpense(h.env),false);assert.equal(h.sqlite.prepare('SELECT count(*) n FROM stable_recovery_epochs').get().n,0);}finally{h.close()}});
test('unwritten Undo version is selected while original untouched pending job stays parked',async()=>{const h=fixture();try{h.make('exp_new',2);assert.equal(await armNextContinuousExpense(h.env),true);const row=h.sqlite.prepare('SELECT target_key,target_version FROM stable_recovery_epochs').get();assert.deepEqual({...row},{target_key:'exp_new',target_version:2});assert.equal(h.sqlite.prepare("SELECT status FROM sync_jobs WHERE job_id='exp_new_1'").get().status,'PENDING');}finally{h.close()}});
test('a prior failed delivery or active workbook claim blocks automatic admission',async()=>{for(const mode of ['failure','claim']){const h=fixture();try{h.make('exp_new');if(mode==='failure')h.sqlite.exec("INSERT INTO failed_jobs(id,queue_name,job_key,trace_id,payload_json,error,status,created_at,updated_at) VALUES('failure','malipang-jobs','EXPENSE:exp_new:1','trace','{}','ERROR','OPEN','now','now')");else h.sqlite.exec("INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,created_at,updated_at) VALUES('book','other','HELD','now','now')");assert.equal(await armNextContinuousExpense(h.env),false);assert.equal(h.sqlite.prepare('SELECT count(*) n FROM stable_recovery_epochs').get().n,0);}finally{h.close()}}});
test('uncertain provider intent or altered fencing trigger blocks all automatic admissions',async()=>{for(const mode of ['intent','trigger']){const h=fixture();try{
 h.make('exp_new');if(mode==='intent')h.sqlite.prepare("INSERT INTO stable_projection_writes(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,source_version,source_digest,operation_token,state,updated_at) VALUES('book','EXPENSE','exp_other','DAILY',2,'draft',1,?,'other-token','IN_FLIGHT','now')").run('a'.repeat(64));else h.sqlite.exec('DROP TRIGGER continuous_expense_projection_target_fence');
 assert.equal(await armNextContinuousExpense(h.env),false);assert.equal(h.sqlite.prepare('SELECT count(*) n FROM stable_recovery_epochs').get().n,0);
 }finally{h.close()}}});
test('a previously closed target is never automatically rearmed even if its job remains pending',async()=>{const h=fixture();try{h.make('exp_new');assert.equal(await armNextContinuousExpense(h.env),true);h.sqlite.exec("UPDATE stable_recovery_epochs SET state='COMPLETE'");assert.equal(await armNextContinuousExpense(h.env),false);assert.equal(h.sqlite.prepare('SELECT count(*) n FROM stable_recovery_epochs').get().n,1);}finally{h.close()}});
test('a new Undo with a version gap is held without writing and reports the exact reason to the owner',async()=>{const h=fixture();try{
 h.make('exp_new',2);h.sqlite.exec("UPDATE expense_events SET version=3 WHERE expense_id='exp_new'; INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,attempt_count,updated_at) VALUES('exp_new_3','EXPENSE','exp_new',3,'gaptrace','PENDING',0,'2023')");
 assert.equal(await holdContinuousUndoVersionGaps(h.env),1);const j=h.sqlite.prepare("SELECT status,last_error FROM sync_jobs WHERE job_id='exp_new_3'").get();assert.deepEqual({...j},{status:'REVIEW',last_error:'CONTINUOUS_UNDO_VERSION_GAP'});assert.equal(h.sqlite.prepare("SELECT status FROM sync_jobs WHERE job_id='oldjob'").get().status,'PENDING');assert.equal(h.sqlite.prepare('SELECT count(*) n FROM stable_recovery_epochs').get().n,0);
 const notifications=[];Object.assign(h.env,{LINE_OWNER_USER_ID:'owner',SHADOW_LINE_OUTPUT:'true'});h.env.JOB_QUEUE.send=async job=>notifications.push(job);assert.equal(await sweepSyncFailureAlerts(h.env),1);assert.match(notifications[0].messages[0].text,/รุ่นของรายการยกเลิกไม่ต่อเนื่อง/);assert.match(notifications[0].messages[0].text,/CONTINUOUS_UNDO_VERSION_GAP/);
 }finally{h.close()}});
test('attempted post-cutover version-gap is held while pre-cutover gap is untouched',async()=>{const h=fixture();try{
 h.sqlite.exec("UPDATE expense_events SET status='CANCELLED',version=3 WHERE expense_id='exp_old'; INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,attempt_count,updated_at) VALUES('oldgap','EXPENSE','exp_old',3,'oldgap','PENDING',0,'now')");h.make('exp_new',2);h.sqlite.exec("UPDATE expense_events SET version=3 WHERE expense_id='exp_new'; INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,attempt_count,updated_at) VALUES('newgap','EXPENSE','exp_new',3,'newgap','PENDING',1,'now')");
 assert.equal(await holdContinuousUndoVersionGaps(h.env),1);assert.equal(h.sqlite.prepare("SELECT status FROM sync_jobs WHERE job_id='oldgap'").get().status,'PENDING');assert.equal(h.sqlite.prepare("SELECT status FROM sync_jobs WHERE job_id='newgap'").get().status,'REVIEW');
 }finally{h.close()}});
test('version-gap Undo is not held while another version of that expense is active',async()=>{for(const mode of ['epoch','processing']){const h=fixture();try{
 h.make('exp_new',2);h.sqlite.exec("UPDATE expense_events SET version=3 WHERE expense_id='exp_new'; INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,attempt_count,updated_at) VALUES('newgap','EXPENSE','exp_new',3,'trace3','PENDING',0,'now')");
 if(mode==='epoch')h.sqlite.exec("INSERT INTO stable_recovery_epochs(epoch_id,spreadsheet_id,state,target_type,target_key,target_version,created_at,updated_at) VALUES('epoch-active','book','ARMED','EXPENSE','exp_new',1,'now','now')");
 else h.sqlite.exec("UPDATE sync_jobs SET status='PROCESSING',lease_token='worker',lease_until='2099-01-01T00:00:00.000Z' WHERE job_id='exp_new_1'");
 assert.equal(await holdContinuousUndoVersionGaps(h.env),0);assert.equal(h.sqlite.prepare("SELECT status FROM sync_jobs WHERE job_id='newgap'").get().status,'PENDING');
 }finally{h.close()}}});
test('confirmed version above v1 is held with a specific alert after no matching work remains active',async()=>{const h=fixture();try{
 h.make('exp_new');h.sqlite.exec("UPDATE expense_events SET version=2 WHERE expense_id='exp_new'; INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,attempt_count,updated_at) VALUES('confirmgap','EXPENSE','exp_new',2,'trace2','PENDING',1,'now')");
 assert.equal(await holdContinuousConfirmationVersionGaps(h.env),1);assert.deepEqual({...h.sqlite.prepare("SELECT status,last_error FROM sync_jobs WHERE job_id='confirmgap'").get()},{status:'REVIEW',last_error:'CONTINUOUS_CONFIRM_VERSION_GAP'});
 const sent=[];Object.assign(h.env,{LINE_OWNER_USER_ID:'owner',SHADOW_LINE_OUTPUT:'true'});h.env.JOB_QUEUE.send=async job=>sent.push(job);assert.equal(await sweepSyncFailureAlerts(h.env),1);assert.match(sent[0].messages[0].text,/CONTINUOUS_CONFIRM_VERSION_GAP/);
 }finally{h.close()}});
test('confirmed version gap does not interrupt the same expense active epoch or processing job',async()=>{for(const mode of ['epoch','processing']){const h=fixture();try{
 h.make('exp_new');h.sqlite.exec("UPDATE expense_events SET version=2 WHERE expense_id='exp_new'; INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,updated_at) VALUES('confirmgap','EXPENSE','exp_new',2,'trace2','PENDING','now')");
 if(mode==='epoch')h.sqlite.exec("INSERT INTO stable_recovery_epochs(epoch_id,spreadsheet_id,state,target_type,target_key,target_version,created_at,updated_at) VALUES('epoch-active','book','ARMED','EXPENSE','exp_new',1,'now','now')");
 else h.sqlite.exec("UPDATE sync_jobs SET status='PROCESSING',lease_token='worker',lease_until='2099-01-01T00:00:00.000Z' WHERE job_id='exp_new_1'");
 assert.equal(await holdContinuousConfirmationVersionGaps(h.env),0);assert.equal(h.sqlite.prepare("SELECT status FROM sync_jobs WHERE job_id='confirmgap'").get().status,'PENDING');
 }finally{h.close()}}});
test('a confirmed pre-cutover expense is held once and owner receives its specific reason',async()=>{const h=fixture();try{
 h.make('exp_new');assert.equal(await holdContinuousHistoricalExpenses(h.env),1);assert.equal(await holdContinuousHistoricalExpenses(h.env),0);
 assert.deepEqual({...h.sqlite.prepare("SELECT status,last_error FROM sync_jobs WHERE job_id='oldjob'").get()},{status:'REVIEW',last_error:'CONTINUOUS_PRE_CUTOVER_UNRECONCILED'});
 assert.equal(h.sqlite.prepare("SELECT status FROM sync_jobs WHERE job_id='exp_new_1'").get().status,'PENDING');
 const sent=[];Object.assign(h.env,{LINE_OWNER_USER_ID:'owner',SHADOW_LINE_OUTPUT:'true'});h.env.JOB_QUEUE.send=async job=>sent.push(job);
 assert.equal(await sweepSyncFailureAlerts(h.env),1);assert.match(sent[0].messages[0].text,/CONTINUOUS_PRE_CUTOVER_UNRECONCILED/);assert.equal(await sweepSyncFailureAlerts(h.env),0);
 }finally{h.close()}});
test('historical hold leaves cancelled sources, leased jobs, other entities and busy claims untouched',async()=>{for(const mode of ['cancelled','leased','claim','gate']){const h=fixture();try{
 if(mode==='cancelled')h.sqlite.exec("UPDATE expense_events SET status='CANCELLED',version=2 WHERE expense_id='exp_old'");
 else if(mode==='leased')h.sqlite.exec("UPDATE sync_jobs SET lease_token='worker',lease_until='2099-01-01T00:00:00.000Z' WHERE job_id='oldjob'");
 else if(mode==='claim')h.sqlite.exec("INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,created_at,updated_at) VALUES('book','other','HELD','now','now')");
 else h.env.CONTINUOUS_NORMAL_EXPENSE_RECOVERY_ENABLED='false';
 h.sqlite.exec("INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,updated_at) VALUES('attendance','ATTENDANCE_EVENT','old',1,'trace','PENDING','now')");
 assert.equal(await holdContinuousHistoricalExpenses(h.env),0);assert.equal(h.sqlite.prepare("SELECT status FROM sync_jobs WHERE job_id='oldjob'").get().status,'PENDING');assert.equal(h.sqlite.prepare("SELECT status FROM sync_jobs WHERE job_id='attendance'").get().status,'PENDING');
 }finally{h.close()}}});
for(const status of ['OPEN','RESOLVED'])test(`new pending expense with ${status.toLowerCase()} failure history is held and alerts owner once`,async()=>{const h=fixture();try{
 h.make('exp_new');h.sqlite.prepare("INSERT INTO failed_jobs(id,queue_name,job_key,trace_id,payload_json,error,status,created_at,updated_at) VALUES('failure','malipang-jobs','EXPENSE:exp_new:1','failure-trace','{}','TRANSIENT',?,'now','now')").run(status);
 assert.equal(await holdContinuousExpenseHistory(h.env),1);assert.equal(await holdContinuousExpenseHistory(h.env),0);
 assert.deepEqual({...h.sqlite.prepare("SELECT status,last_error FROM sync_jobs WHERE job_id='exp_new_1'").get()},{status:'REVIEW',last_error:'CONTINUOUS_SYNC_HISTORY_UNRECONCILED'});
 assert.equal(h.sqlite.prepare("SELECT status FROM failed_jobs WHERE id='failure'").get().status,status);assert.equal(h.sqlite.prepare('SELECT count(*) n FROM stable_projection_writes').get().n,0);
 const sent=[];Object.assign(h.env,{LINE_OWNER_USER_ID:'owner',SHADOW_LINE_OUTPUT:'true'});h.env.JOB_QUEUE.send=async job=>sent.push(job);
 assert.equal(await sweepSyncFailureAlerts(h.env),1);assert.match(sent[0].messages[0].text,/CONTINUOUS_SYNC_HISTORY_UNRECONCILED/);assert.equal(await sweepSyncFailureAlerts(h.env),0);
 }finally{h.close()}});
test('history hold does not interrupt an active matching epoch or a leased job',async()=>{for(const mode of ['epoch','lease','processing']){const h=fixture();try{
 h.make('exp_new');h.sqlite.exec("INSERT INTO failed_jobs(id,queue_name,job_key,trace_id,payload_json,error,status,created_at,updated_at) VALUES('failure','malipang-jobs','EXPENSE:exp_new:1','trace','{}','ERROR','OPEN','now','now')");
 if(mode==='epoch')h.sqlite.exec("INSERT INTO stable_recovery_epochs(epoch_id,spreadsheet_id,state,target_type,target_key,target_version,created_at,updated_at) VALUES('epoch-active','book','ARMED','EXPENSE','exp_new',1,'now','now')");
 if(mode==='lease')h.sqlite.exec("UPDATE sync_jobs SET lease_token='worker',lease_until='2099-01-01T00:00:00.000Z' WHERE job_id='exp_new_1'");
 if(mode==='processing')h.sqlite.exec("INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,updated_at,lease_token,lease_until) VALUES('other','EXPENSE','exp_new',2,'trace2','PROCESSING','now','worker','2099-01-01T00:00:00.000Z')");
 assert.equal(await holdContinuousExpenseHistory(h.env),0);assert.equal(h.sqlite.prepare("SELECT status FROM sync_jobs WHERE job_id='exp_new_1'").get().status,'PENDING');
 }finally{h.close()}}});
test('an attempted, previously epoch-targeted, or version-conflicted pending job is held while a fresh job remains eligible',async()=>{for(const mode of ['attempt','prior-epoch','extra-version']){const h=fixture();try{
 h.make('exp_new');h.make('exp_fresh');
 if(mode==='attempt')h.sqlite.exec("UPDATE sync_jobs SET attempt_count=1 WHERE job_id='exp_new_1'");
 if(mode==='prior-epoch')h.sqlite.exec("INSERT INTO stable_recovery_epochs(epoch_id,spreadsheet_id,state,target_type,target_key,target_version,created_at,updated_at) VALUES('epoch-old','book','COMPLETE','EXPENSE','exp_new',1,'now','now')");
 if(mode==='extra-version')h.sqlite.exec("INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,updated_at) VALUES('other','EXPENSE','exp_new',3,'trace2','COMPLETED','now')");
 assert.equal(await holdContinuousExpenseHistory(h.env),1);assert.equal(h.sqlite.prepare("SELECT status FROM sync_jobs WHERE job_id='exp_new_1'").get().status,'REVIEW');assert.equal(h.sqlite.prepare("SELECT status FROM sync_jobs WHERE job_id='exp_fresh_1'").get().status,'PENDING');assert.equal(await armNextContinuousExpense(h.env),true);assert.equal(h.sqlite.prepare("SELECT target_key FROM stable_recovery_epochs WHERE state='ARMED'").get().target_key,'exp_fresh');
 }finally{h.close()}}});
test('history hold preserves a superseded v1 while a safe no-write v2 Undo is eligible',async()=>{for(const mode of ['old-pending','old-completed']){const h=fixture();try{
 h.make('exp_new',2);
 if(mode==='old-completed')h.sqlite.exec("UPDATE sync_jobs SET status='COMPLETED',last_error='SUPERSEDED_BEFORE_DISPATCH' WHERE job_id='exp_new_1'; INSERT INTO stable_recovery_epochs(epoch_id,spreadsheet_id,state,target_type,target_key,target_version,created_at,updated_at) VALUES('epoch-old','book','COMPLETE','EXPENSE','exp_new',1,'now','now'); INSERT INTO stable_recovery_operations(operation_token,epoch_id,state,admitted_at,verified_at) VALUES('old-operation','epoch-old','VERIFIED','now','now')");
 assert.equal(await holdContinuousExpenseHistory(h.env),0);assert.equal(h.sqlite.prepare("SELECT status FROM sync_jobs WHERE job_id='exp_new_1'").get().status,mode==='old-pending'?'PENDING':'COMPLETED');assert.equal(h.sqlite.prepare("SELECT status FROM sync_jobs WHERE job_id='exp_new_2'").get().status,'PENDING');
 assert.equal(await armNextContinuousExpense(h.env),true);assert.equal(h.sqlite.prepare("SELECT target_version FROM stable_recovery_epochs WHERE state='ARMED'").get().target_version,2);
 }finally{h.close()}}});
test('unreconciled post-cutover v2 predecessor is held without changing the older job or provider intent',async()=>{for(const mode of ['missing','review','mapping','unproven-written','prior-cancel']){const h=fixture();try{
 h.make('exp_new',2);
 if(mode==='missing')h.sqlite.exec("DELETE FROM sync_jobs WHERE job_id='exp_new_1'");
 if(mode==='review')h.sqlite.exec("UPDATE sync_jobs SET status='REVIEW',last_error='OTHER' WHERE job_id='exp_new_1'");
 if(mode==='mapping')h.sqlite.exec("INSERT INTO sheet_row_index(sheet_name,entity_key,row_number) VALUES('old','exp_new',4)");
 if(mode==='unproven-written'){h.sqlite.exec("UPDATE sync_jobs SET status='COMPLETED' WHERE job_id='exp_new_1'");h.sqlite.prepare("INSERT INTO stable_projection_writes(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,source_version,source_digest,operation_token,state,updated_at) VALUES('book','EXPENSE','exp_new','DAILY',2,'draft',1,?,'old-op','IN_FLIGHT','now')").run('a'.repeat(64));h.sqlite.exec("UPDATE stable_projection_writes SET state='VERIFIED' WHERE entity_id='exp_new'");}
 if(mode==='prior-cancel'){
  // A prior cancellation intent is enough to require reconciliation even if
  // the source version still looks like an untouched Undo.
  const hash='a'.repeat(64);h.sqlite.prepare("INSERT INTO stable_projection_writes(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,source_version,source_digest,operation_token,state,updated_at) VALUES('book','EXPENSE','exp_new','DAILY',2,'draft',1,?,'old-op','IN_FLIGHT','now')").run(hash);h.sqlite.exec("UPDATE stable_projection_writes SET state='VERIFIED' WHERE entity_id='exp_new'");
  h.sqlite.prepare("INSERT INTO stable_expense_projection_preimages(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,source_version,source_digest,preimage_width,preimage_digest,created_at) VALUES('book','EXPENSE','exp_new','DAILY',2,'draft',1,?,29,?,'now')").run(hash,hash);
  h.sqlite.prepare("INSERT INTO stable_expense_cancellation_writes(spreadsheet_id,entity_type,entity_id,projection,cancellation_version,previous_version,preimage_digest,operation_token,state,created_at,updated_at) VALUES('book','EXPENSE','exp_new','DAILY',2,1,?,'cancel-op','IN_FLIGHT','now','now')").run(hash);
 }
 const old=h.sqlite.prepare("SELECT status FROM sync_jobs WHERE job_id='exp_new_1'").get();assert.equal(await holdContinuousExpenseHistory(h.env),1);assert.equal(h.sqlite.prepare("SELECT status FROM sync_jobs WHERE job_id='exp_new_2'").get().status,'REVIEW');assert.deepEqual(h.sqlite.prepare("SELECT status FROM sync_jobs WHERE job_id='exp_new_1'").get(),old);
 }finally{h.close()}}});
test('post-cutover confirmed v1 with an orphan projection or row mapping is held rather than silently skipped',async()=>{for(const mode of ['projection','mapping']){const h=fixture();try{
 h.make('exp_new');if(mode==='mapping')h.sqlite.exec("INSERT INTO sheet_row_index(sheet_name,entity_key,row_number) VALUES('old','exp_new',4)");else h.sqlite.prepare("INSERT INTO stable_projection_writes(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,source_version,source_digest,operation_token,state,updated_at) VALUES('book','EXPENSE','exp_new','DAILY',2,'draft',1,?,'orphan-op','IN_FLIGHT','now')").run('a'.repeat(64));
 assert.equal(await holdContinuousExpenseHistory(h.env),1);assert.equal(h.sqlite.prepare("SELECT status FROM sync_jobs WHERE job_id='exp_new_1'").get().status,'REVIEW');
 }finally{h.close()}}});
test('history hold preserves a v2 Undo with a verified and authenticated v1 projection',async()=>{const h=fixture();try{
 h.make('exp_new',2);const hash='a'.repeat(64);h.sqlite.exec("UPDATE sync_jobs SET status='COMPLETED' WHERE job_id='exp_new_1'");
 h.sqlite.prepare("INSERT INTO stable_projection_writes(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,source_version,source_digest,operation_token,state,updated_at) VALUES('book','EXPENSE','exp_new','DAILY',2,'draft',1,?,'old-operation','IN_FLIGHT','now')").run(hash);h.sqlite.exec("UPDATE stable_projection_writes SET state='VERIFIED' WHERE entity_id='exp_new'");
 h.sqlite.prepare("INSERT INTO stable_expense_projection_preimages(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,source_version,source_digest,preimage_width,preimage_digest,created_at) VALUES('book','EXPENSE','exp_new','DAILY',2,'draft',1,?,29,?,'now')").run(hash,hash);
 h.sqlite.exec("INSERT INTO atomic_daily_marker_reservations(spreadsheet_id,sheet_id,marker,entity_id,source_version,operation_token,created_at) VALUES('book',2,'old-marker','exp_new',1,'old-operation','now')");
 assert.equal(await holdContinuousExpenseHistory(h.env),0);assert.equal(await armNextContinuousExpense(h.env),true);assert.equal(h.sqlite.prepare("SELECT target_version FROM stable_recovery_epochs WHERE state='ARMED'").get().target_version,2);
 }finally{h.close()}});
test('expired exact normal epoch holds an uncertain provider intent and alerts without permitting late job completion',async()=>{const h=fixture();try{
 h.make('exp_new');assert.equal(await armNextContinuousExpense(h.env),true);const epoch=h.sqlite.prepare("SELECT epoch_id FROM stable_recovery_epochs WHERE state='ARMED'").get().epoch_id;
 h.sqlite.exec("UPDATE sync_jobs SET status='PROCESSING',lease_token='lease-token',lease_until='2001-01-01T00:00:00.000Z' WHERE job_id='exp_new_1'; INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,created_at,updated_at) VALUES('book','claim-operation','HELD','now','now')");
 h.sqlite.prepare("INSERT INTO stable_recovery_operations(operation_token,epoch_id,state,admitted_at) VALUES('claim-operation',?,'ADMITTED','now')").run(epoch);
 h.sqlite.prepare("INSERT INTO stable_projection_writes(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,source_version,source_digest,operation_token,state,updated_at) VALUES('book','EXPENSE','exp_new','DAILY',2,'draft',1,?,'claim-operation','IN_FLIGHT','now')").run('a'.repeat(64));
 assert.equal(await holdContinuousExpiredLease(h.env),1);assert.equal(await holdContinuousExpiredLease(h.env),0);
 assert.deepEqual({...h.sqlite.prepare("SELECT status,last_error,lease_token FROM sync_jobs WHERE job_id='exp_new_1'").get()},{status:'REVIEW',last_error:'CONTINUOUS_SYNC_LEASE_EXPIRED_UNCERTAIN',lease_token:'lease-token'});
 assert.equal(h.sqlite.prepare("SELECT state FROM stable_workbook_claims").get().state,'REVIEW');assert.equal(h.sqlite.prepare("SELECT state FROM stable_recovery_epochs WHERE epoch_id=?").get(epoch).state,'REVIEW');assert.equal(h.sqlite.prepare("SELECT state FROM stable_projection_writes").get().state,'IN_FLIGHT');
 assert.equal(h.sqlite.prepare("UPDATE sync_jobs SET status='COMPLETED' WHERE job_id='exp_new_1' AND status='PROCESSING' AND lease_token='lease-token'").run().changes,0);
 const sent=[];Object.assign(h.env,{LINE_OWNER_USER_ID:'owner',SHADOW_LINE_OUTPUT:'true'});h.env.JOB_QUEUE.send=async job=>sent.push(job);assert.equal(await sweepSyncFailureAlerts(h.env),2);assert.ok(sent.every(x=>x.messages[0].text.includes('CONTINUOUS_SYNC_LEASE_EXPIRED_UNCERTAIN')));
 }finally{h.close()}});
for(const mode of ['positive','financial','dispatch','dispatch_d1','third_state','notice_mismatch','source_drift','cas_source_drift','active_lease','flag_off','wrong_transition','lost_d1_ack'])test(`expired REVOKE phase repair uses actual lease watchdog and fails closed: ${mode}`,async()=>{const h=fixture(),client=require('../dist/sheets/client.js'),pubRoute=require('../dist/sheets/continuous-publication-route.js'),notice=require('../dist/sheets/stable-edit-notice.js'),phase=require('../dist/sheets/continuous-expired-revoke-phase.js'),{ReviewRequestBudget}=require('../dist/sheets/review-request-budget.js'),{createHash}=await import('node:crypto');
 const saved=[[client,'getSheetGridInfo'],[client,'batchGetSheetFormulaValues'],[client,'batchGetSheetEffectiveSerialValues'],[pubRoute,'resolvePublicationTarget'],[notice,'stableNoticePaused']].map(([o,k])=>[o,k,o[k]]);try{
  h.make('exp_new',2);assert.equal(await armNextContinuousExpense(h.env),true);const s=h.sqlite,epoch=s.prepare("SELECT epoch_id FROM stable_recovery_epochs WHERE state='ARMED'").get().epoch_id;
  s.exec("UPDATE sync_jobs SET status='PROCESSING',lease_token='lease-token',lease_until='2001-01-01T00:00:00.000Z' WHERE job_id='exp_new_2'; INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,phase,notice_stamp,notice_identity,created_at,updated_at) VALUES('book','claim-operation','HELD','OPERATION','stamp','identity','now','now')");s.prepare("INSERT INTO stable_recovery_operations(operation_token,epoch_id,state,admitted_at) VALUES('claim-operation',?,'ADMITTED','now')").run(epoch);
  s.exec("INSERT INTO continuous_revoke_review_close_activation(singleton,activated_at) VALUES(1,'now')");
  // Provider result and prior marker are synthetic; watchdog and subsequent
  // source, identity, revision and authorization checks run against real SQL.
  const expense={...s.prepare("SELECT * FROM expense_events WHERE expense_id='exp_new'").get()},rev=s.prepare('SELECT revision FROM stable_source_revision WHERE singleton=1').get().revision,before=`PUB1␟MALIPANG_EXPENSE:exp_new␟1␟${'b'.repeat(32)}␟STAGED␟0`,after=`PUB1␟MALIPANG_EXPENSE:exp_new␟2␟${'c'.repeat(32)}␟REVOKED␟0`;let digest=createHash('sha256').update(JSON.stringify({expense,links:[],documents:[],items:[]})).digest('hex');
  const triggers=s.prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger' AND tbl_name IN ('continuous_publication_intents','continuous_publication_markers')").all();for(const t of triggers)s.exec(`DROP TRIGGER "${t.name}"`);
  s.prepare("INSERT INTO continuous_publication_intents(transition_id,spreadsheet_id,entity_id,sheet_id,sheet_name,row_number,kind,source_version,source_revision,source_digest,claim_token,lease_token,before_state,before_nonce,after_nonce,detail_count,before_value,after_value,state,created_at,updated_at) VALUES('prior-stage','book','exp_new',20,'pub',2,'STAGE',1,?,?,'prior-claim','prior-lease','EMPTY',?,?,0,?,?,'VERIFIED','now','now')").run(rev,'a'.repeat(64),'a'.repeat(32),'b'.repeat(32),`PUB0_2_${'a'.repeat(32)}`,before);
  s.prepare("INSERT INTO continuous_publication_markers(spreadsheet_id,entity_id,sheet_id,sheet_name,row_number,version,state,marker,transition_id,created_at,updated_at) VALUES('book','exp_new',20,'pub',2,1,'STAGED',?,'prior-stage','now','now')").run(before);
  if(mode==='financial'){s.exec("INSERT INTO continuous_undo_serialization_activation(singleton,activated_at) VALUES(1,'now'); INSERT INTO continuous_cancel_financial_activation(singleton,activated_at) VALUES(1,'now')");h.env.CONTINUOUS_CANCEL_FINANCIAL_FINGERPRINT_ENABLED='true';digest=await require('../dist/sheets/cancelled-financial-fingerprint.js').cancelledFinancialFingerprint({kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_new',entityVersion:2},expense,[],{state:'STAGED',detailCount:0,sourceDigest:'a'.repeat(64)});assert.ok(digest);}
  s.prepare("INSERT INTO continuous_publication_intents(transition_id,spreadsheet_id,entity_id,sheet_id,sheet_name,row_number,kind,source_version,source_revision,source_digest,claim_token,lease_token,before_state,before_nonce,after_nonce,detail_count,before_value,after_value,state,created_at,updated_at,financial_journal_revision) VALUES('revoke-op','book','exp_new',20,'pub',2,'REVOKE',2,?,?,'claim-operation','lease-token','STAGED',?,?,0,?,?,'IN_FLIGHT','now','now',?)").run(rev,digest,'b'.repeat(32),'c'.repeat(32),before,after,mode==='financial'?0:null);
  for(const t of triggers)s.exec(t.sql);
  assert.equal(await holdContinuousExpiredLease(h.env),1);assert.deepEqual({...s.prepare("SELECT state,phase FROM stable_workbook_claims WHERE operation_token='claim-operation'").get()},{state:'REVIEW',phase:null});assert.equal(s.prepare('SELECT state FROM stable_recovery_epochs WHERE epoch_id=?').get(epoch).state,'REVIEW');
  Object.assign(h.env,{CONTINUOUS_EXPIRED_REVOKE_PHASE_ENABLED:mode==='flag_off'?'false':'true',CONTINUOUS_REVOKE_REVIEW_CLOSE_ENABLED:'true'});if(mode==='active_lease')s.exec("UPDATE sync_jobs SET lease_until='2999-01-01T00:00:00.000Z' WHERE job_id='exp_new_2'");const target={sheetId:20,sheetName:'pub',rows:3},rows=[['Publication_Marker'],[mode==='third_state'?before:after],[`PUB0_3_${'d'.repeat(32)}`]];
  client.getSheetGridInfo=async()=>({sheetId:20,rowCount:3,columnCount:1});client.batchGetSheetFormulaValues=async()=>[rows];client.batchGetSheetEffectiveSerialValues=async()=>{if(mode==='source_drift')s.exec("UPDATE expense_events SET description='different' WHERE expense_id='exp_new'");return[rows];};pubRoute.resolvePublicationTarget=async()=>target;notice.stableNoticePaused=async()=>mode!=='notice_mismatch';
  const originalBatch=h.DB.batch;let injected=false;if(mode==='lost_d1_ack'||mode==='cas_source_drift')h.DB.batch=async statements=>{const target=statements.some(x=>x.sql.includes('INSERT INTO continuous_expired_revoke_phase_evidence'));if(!injected&&target&&mode==='cas_source_drift'){injected=true;s.exec("UPDATE expense_events SET description='concurrent update' WHERE expense_id='exp_old'");}const result=await originalBatch.call(h.DB,statements);if(!injected&&target&&mode==='lost_d1_ack'){injected=true;throw Error('synthetic lost D1 ACK');}return result;};
  const job={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_new',entityVersion:2,traceId:'trace'};let ok,dispatchQueue;
  if(mode==='dispatch'||mode==='dispatch_d1'){const dispatcher=require('../dist/sheets/continuous-revoke-review-dispatch.js'),queue=[];dispatchQueue=queue;if(mode==='dispatch_d1'){const readBatch=h.DB.batch;let failed=false;h.DB.batch=async statements=>{if(!failed&&statements.some(x=>x.sql.includes('__intent_digest'))){failed=true;throw Error('synthetic D1 read unavailable');}return readBatch.call(h.DB,statements);};}Object.assign(h.env,{CONTINUOUS_REVOKE_REVIEW_RUNNER_ENABLED:'true',CONTINUOUS_REVIEW_CLOSE_ENABLED:'true',CONTINUOUS_NOTICE_DISPATCH_ENABLED:'true',CONTINUOUS_NORMAL_NOTICE_HANDOFF_ENABLED:'true',NOTICE_QUEUE:{send:async x=>queue.push(x)},CONTINUOUS_EXPIRED_REVOKE_PHASE_ENABLED:'false'});await dispatcher.sweepRevokeReviewDispatch(h.env);assert.equal(queue.length,0);h.env.CONTINUOUS_EXPIRED_REVOKE_PHASE_ENABLED='true';await dispatcher.sweepRevokeReviewDispatch(h.env);assert.equal(queue.length,1);ok=await dispatcher.runRevokeReviewDispatch(h.env,queue.shift().revokeReviewDispatchId)==='NEXT';if(mode==='dispatch_d1'){assert.equal(s.prepare("SELECT phase FROM stable_workbook_claims WHERE operation_token='claim-operation'").get().phase,null);assert.equal(queue.length,1);ok=ok&&await dispatcher.runRevokeReviewDispatch(h.env,queue.shift().revokeReviewDispatchId)==='NEXT';}}else ok=await phase.authorizeExpiredRevokeReviewPhase(h.env,job,'claim-operation',mode==='wrong_transition'?'other':'revoke-op',new ReviewRequestBudget(40));
  assert.equal(ok,mode==='positive'||mode==='financial'||mode==='dispatch'||mode==='dispatch_d1'||mode==='lost_d1_ack');assert.equal(s.prepare("SELECT phase FROM stable_workbook_claims WHERE operation_token='claim-operation'").get().phase,ok?'OPERATION':null);assert.equal(s.prepare('SELECT state FROM stable_recovery_epochs WHERE epoch_id=?').get(epoch).state,'REVIEW');assert.equal(s.prepare("SELECT status FROM sync_jobs WHERE job_id='exp_new_2'").get().status,'REVIEW');assert.equal(s.prepare('SELECT count(*) n FROM continuous_expired_revoke_phase_evidence').get().n,ok?1:0);
  h.DB.batch=originalBatch;if(mode==='lost_d1_ack'||mode==='cas_source_drift')assert.equal(injected,true);if(ok)assert.equal(await phase.authorizeExpiredRevokeReviewPhase(h.env,job,'claim-operation','revoke-op',new ReviewRequestBudget(40)),true);
  if(mode==='positive'||mode==='financial'||mode==='dispatch'||mode==='dispatch_d1'){
   const reviewed=require('../dist/sheets/continuous-publication-reviewed-recovery.js'),executor=require('../dist/sheets/continuous-publication-executor.js');
   if(mode==='dispatch'||mode==='dispatch_d1'){const dispatcher=require('../dist/sheets/continuous-revoke-review-dispatch.js');assert.equal(dispatchQueue.length,1);assert.equal(await dispatcher.runRevokeReviewDispatch(h.env,dispatchQueue.shift().revokeReviewDispatchId),'NEXT');}else{const recovery=await reviewed.reviewedPublicationRecovery(h.env,job,'claim-operation','revoke-op',{...target,row:2},new ReviewRequestBudget(40),async()=>true,async()=>false);assert.ok(recovery);await executor.recoverPublicationIntent(recovery.intent,recovery.io);}
   assert.equal(s.prepare("SELECT state FROM continuous_publication_intents WHERE transition_id='revoke-op'").get().state,'VERIFIED');assert.equal(s.prepare("SELECT state FROM continuous_publication_markers WHERE entity_id='exp_new'").get().state,'REVOKED');assert.equal(s.prepare("SELECT count(*) n FROM continuous_publication_review_evidence WHERE transition_id='revoke-op'").get().n,1);
  }
 }finally{for(const [o,k,v] of saved)o[k]=v;h.close();}});
test('expired target fences epoch while preserving an unlinked foreign claim or no claim',async()=>{for(const mode of ['foreign','none']){const h=fixture();try{
 h.make('exp_new');assert.equal(await armNextContinuousExpense(h.env),true);const epoch=h.sqlite.prepare("SELECT epoch_id FROM stable_recovery_epochs WHERE state='ARMED'").get().epoch_id;
 h.sqlite.exec("UPDATE sync_jobs SET status='PROCESSING',lease_token='lease-token',lease_until='2001-01-01T00:00:00.000Z' WHERE job_id='exp_new_1'");if(mode==='foreign')h.sqlite.exec("INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,created_at,updated_at) VALUES('book','foreign-claim','HELD','before','before')");
 assert.equal(await holdContinuousExpiredLease(h.env),1);assert.equal(h.sqlite.prepare("SELECT state FROM stable_recovery_epochs WHERE epoch_id=?").get(epoch).state,'REVIEW');
 const claim=h.sqlite.prepare("SELECT state,operation_token,updated_at FROM stable_workbook_claims").get();if(mode==='foreign')assert.deepEqual({...claim},{state:'HELD',operation_token:'foreign-claim',updated_at:'before'});else assert.equal(claim,undefined);
 }finally{h.close()}}});
test('unexpired lease is not held and expiry of an unrelated historical epoch is untouched',async()=>{const h=fixture();try{
 h.make('exp_new');assert.equal(await armNextContinuousExpense(h.env),true);h.sqlite.exec("UPDATE sync_jobs SET status='PROCESSING',lease_token='lease-token',lease_until='2099-01-01T00:00:00.000Z' WHERE job_id='exp_new_1'");
 assert.equal(await holdContinuousExpiredLease(h.env),0);assert.equal(h.sqlite.prepare("SELECT status FROM sync_jobs WHERE job_id='exp_new_1'").get().status,'PROCESSING');
 }finally{h.close()}});

// Exercise the shared transaction predicates with the slot, date, and source gates.
async function tryPilotStatements(env,jobId){
 const {normalExpenseEpochStatements}=require('../dist/sheets/continuous-normal-recovery.js');
 const {parkedPilotEnabled}=require('../dist/sheets/parked-notice-adoption.js');
 const version='test-version';
 if(!parkedPilotEnabled({...env,CF_VERSION_METADATA:{id:version},UNWRITTEN_EXPENSE_AUTO_CANCEL_ENABLED:'false',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true'},version))return false;
 const epoch='normal_pilot296_'+crypto.randomUUID();
 const [r]=await env.DB.batch(normalExpenseEpochStatements(env,epoch,new Date().toISOString(),jobId));
 return r.meta.changes===1;
}
test('one normal queue pilot arms the selected expense only and preserves the slot after completion',async()=>{
 const h=fixture();
 const first='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',second='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
 try{
  h.make('exp_pilot_a');h.make('exp_pilot_b');
  const job=h.sqlite.prepare('UPDATE sync_jobs SET job_id=? WHERE entity_key=?');
  job.run(first,'exp_pilot_a');job.run(second,'exp_pilot_b');
  h.sqlite.exec("UPDATE expense_events SET transaction_date=date('now','+7 hours') WHERE expense_id IN ('exp_pilot_a','exp_pilot_b')");
  Object.assign(h.env,{CONTINUOUS_DAILY_SHEET:'รายวันต่อเนื่อง_แบบร่าง',CONTINUOUS_NORMAL_QUEUE_PILOT_ENABLED:'true',CONTINUOUS_NORMAL_EXPENSE_RECOVERY_ENABLED:'false'});
  assert.equal(await armNextContinuousExpense(h.env),false);
  assert.equal(await tryPilotStatements(h.env,'invalid'),false);
  assert.equal(await tryPilotStatements(h.env,'cccccccc-cccc-4ccc-8ccc-cccccccccccc'),false);
  assert.equal(await tryPilotStatements(h.env,second),true);
  const r=h.sqlite.prepare('SELECT target_key,state FROM stable_recovery_epochs').get();
  assert.deepEqual({...r},{target_key:'exp_pilot_b',state:'ARMED'});
  assert.equal(await tryPilotStatements(h.env,first),false);
  h.sqlite.exec("UPDATE stable_recovery_epochs SET state='COMPLETE'");
  assert.equal(await tryPilotStatements(h.env,first),false);
  assert.equal(await tryPilotStatements(h.env,second),false);
  assert.equal(h.sqlite.prepare('SELECT count(*) n FROM continuous_normal_recovery_admissions').get().n,1);
  assert.equal(h.sqlite.prepare("SELECT status FROM sync_jobs WHERE job_id=?").get(first).status,'PENDING');
 }finally{h.close();}
});

test('pilot respects unresolved journal, current month and gated configuration',async()=>{
 for(const scenario of ['unknown-projection','prior-month','broad','gate-off','not-opted-in']){
  const h=fixture(),jobId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  try{
   h.make('exp_selected');
   h.sqlite.prepare("UPDATE sync_jobs SET job_id=? WHERE entity_key='exp_selected'").run(jobId);
   h.sqlite.exec("UPDATE expense_events SET transaction_date=date('now','+7 hours') WHERE expense_id='exp_selected'");
   Object.assign(h.env,{CONTINUOUS_DAILY_SHEET:'รายวันต่อเนื่อง_แบบร่าง',CONTINUOUS_NORMAL_QUEUE_PILOT_ENABLED:'true',CONTINUOUS_NORMAL_EXPENSE_RECOVERY_ENABLED:'false'});
   if(scenario==='prior-month')h.sqlite.exec("UPDATE expense_events SET transaction_date='2020-01-03' WHERE expense_id='exp_selected'");
   if(scenario==='gate-off')h.env.STABLE_RECOVERY_GATE_ENABLED='false';
   if(scenario==='not-opted-in')delete h.env.CONTINUOUS_NORMAL_QUEUE_PILOT_ENABLED;
   if(scenario==='broad'){
    h.env.CONTINUOUS_NORMAL_EXPENSE_RECOVERY_ENABLED='true';
    assert.equal(await armNextContinuousExpense(h.env),false);
    assert.equal(await holdContinuousHistoricalExpenses(h.env),0);
   }
   if(scenario==='unknown-projection')h.sqlite.prepare("INSERT INTO stable_projection_writes(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,source_version,source_digest,operation_token,state,updated_at) VALUES('book','EXPENSE','exp_other','DAILY',2,'draft',1,?,'prior','IN_FLIGHT','now')").run('a'.repeat(64));
   assert.equal(await tryPilotStatements(h.env,jobId),false,scenario);
   assert.equal(h.sqlite.prepare('SELECT count(*) n FROM stable_recovery_epochs').get().n,0);
  }finally{h.close();}
 }
});

test('pilot watchdog parks its expired lease, linked claim and epoch, and leaves other jobs alone',async()=>{
 for(const mode of ['expired','unexpired','other-epoch','other-claim']){
  const h=fixture(),s=h.sqlite;
  try{
   h.make('exp_pilot');h.make('exp_other');
   const jobId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
   s.prepare("UPDATE sync_jobs SET job_id=? WHERE entity_key='exp_pilot'").run(jobId);
   s.exec("UPDATE expense_events SET transaction_date=date('now','+7 hours') WHERE expense_id='exp_pilot'");
   const config={CONTINUOUS_DAILY_SHEET:'รายวันต่อเนื่อง_แบบร่าง',CONTINUOUS_NORMAL_QUEUE_PILOT_ENABLED:'true',CONTINUOUS_NORMAL_EXPENSE_RECOVERY_ENABLED:'false'};
   if(mode==='other-epoch')assert.equal(await armNextContinuousExpense(h.env),true);
   Object.assign(h.env,config);
   if(mode!=='other-epoch')assert.equal(await tryPilotStatements(h.env,jobId),true);
   const epoch=s.prepare("SELECT epoch_id,target_key FROM stable_recovery_epochs WHERE state='ARMED'").get();
   s.prepare("UPDATE sync_jobs SET status='PROCESSING',lease_token='old',lease_until=? WHERE entity_type='EXPENSE' AND entity_key IN ('exp_pilot','exp_other')").run(mode==='unexpired'?'2099-01-01T00:00:00Z':'2000-01-01T00:00:00Z');
   s.exec("INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,created_at,updated_at) VALUES('book','pilot-op','HELD','before','before')");
   if(mode!=='other-claim')s.prepare("INSERT INTO stable_recovery_operations(operation_token,epoch_id,state,admitted_at) VALUES('pilot-op',?,'ADMITTED','before')").run(epoch.epoch_id);
   const held=mode==='expired'||mode==='other-claim';
   assert.equal(await holdContinuousExpiredLease(h.env),Number(held));
   assert.equal(s.prepare("SELECT state FROM stable_recovery_epochs WHERE epoch_id=?").get(epoch.epoch_id).state,held?'REVIEW':'ARMED');
   assert.equal(s.prepare("SELECT state FROM stable_workbook_claims WHERE operation_token='pilot-op'").get().state,mode==='expired'?'REVIEW':'HELD');
   const job=s.prepare("SELECT status,last_error FROM sync_jobs WHERE job_id=?").get(jobId);
   assert.equal(job.status,held?'REVIEW':'PROCESSING');
   if(held)assert.equal(job.last_error,'CONTINUOUS_SYNC_LEASE_EXPIRED_UNCERTAIN');
   assert.equal(s.prepare("SELECT status FROM sync_jobs WHERE entity_key='exp_other'").get().status,'PROCESSING');
   assert.equal(await holdContinuousExpiredLease(h.env),0);
  }finally{h.close();}
 }
});

test('expired scoped B bypasses the normal watchdog alongside an eligible ordinary lease',async()=>{
 const h=fixture();
 try{
  h.make('exp_ordinary');
  assert.equal(await armNextContinuousExpense(h.env),true);
  h.make('exp_scoped_b');
  // Model two candidates in the watchdog to verify an ignored scoped lease
  // cannot abort the SQL statement that holds another eligible candidate.
  h.sqlite.exec(`
   DROP INDEX stable_recovery_one_active_epoch;
   INSERT INTO stable_recovery_epochs VALUES('normal_scoped348_fixture','book','ARMED','EXPENSE','exp_scoped_b',1,'now','now');
   INSERT INTO continuous_normal_recovery_admissions VALUES('normal_scoped348_fixture','book','exp_scoped_b',1,'now');
   UPDATE sync_jobs SET status='PROCESSING',lease_token='expired-token',lease_until='2001-01-01T00:00:00.000Z'
     WHERE entity_key IN ('exp_ordinary','exp_scoped_b');
   CREATE TRIGGER test_scoped_lease_fence BEFORE UPDATE ON sync_jobs WHEN OLD.entity_key='exp_scoped_b'
     BEGIN SELECT RAISE(ABORT,'scoped B lease retained'); END;
  `);
  const typed=h.sqlite.prepare("SELECT * FROM sync_jobs WHERE entity_key='exp_scoped_b'").get();
  assert.equal(await holdContinuousExpiredLease(h.env),1);
  assert.equal(h.sqlite.prepare("SELECT status FROM sync_jobs WHERE entity_key='exp_ordinary'").get().status,'REVIEW');
  assert.deepEqual(h.sqlite.prepare("SELECT * FROM sync_jobs WHERE entity_key='exp_scoped_b'").get(),typed);
  assert.equal(h.sqlite.prepare("SELECT state FROM stable_recovery_epochs WHERE epoch_id='normal_scoped348_fixture'").get().state,'ARMED');
 }finally{h.close();}
});
