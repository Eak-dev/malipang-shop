import test from 'node:test';import assert from 'node:assert/strict';import {createRequire} from 'node:module';import {createHash} from 'node:crypto';import {expenseSqlite} from './helpers/expense-sqlite.mjs';
import {cutoverReadySql} from './helpers/cutover-ready.mjs';
const require=createRequire(import.meta.url),client=require('../dist/sheets/client.js'),notice=require('../dist/sheets/stable-edit-notice.js'),route=require('../dist/sheets/continuous-daily-route.js'),legacy=require('../dist/sheets/legacy-daily-coverage.js'),health=require('../dist/sheets/continuous-report-health.js'),{cancelAtomicDailyCandidateUnderClaim}=require('../dist/sheets/atomic-daily-cancellation-candidate.js'),{verifyStableCancellationFinal}=require('../dist/sheets/stable-cancellation-final-check.js'),{atomicDailyRowFormulas,atomicDailyMarker,encodeAtomicDailyPayload}=require('../dist/sheets/atomic-daily-template.js'),{appendDailyRowFormulas}=require('../dist/sheets/append-daily-template.js'),{continuousDailyHelperFormulas}=require('../dist/sheets/continuous-daily-plan.js');
const {ReviewRequestBudget}=require('../dist/sheets/review-request-budget.js');
const {GoogleOAuthLease}=require('../dist/sheets/google-auth.js');
const {verifyReviewedDailyCancellation}=require('../dist/sheets/continuous-daily-cancel-positive-recovery.js');
// Test-only stub: lifecycle tests simulate an already admitted readiness gate.
// The real, currently fail-closed gate is covered in continuous-notice-readiness.test.mjs.
const simulatedReadiness=require('../dist/sheets/continuous-notice-readiness.js');
simulatedReadiness.noticeReadinessFingerprint=async()=> 'f'.repeat(64);
simulatedReadiness.noticeReadinessReady=async()=>true;
simulatedReadiness.noticeReadinessSql='(? IS NOT NULL AND ? IS NOT NULL AND ? IS NOT NULL AND ? IS NOT NULL)';
function fixture(mixed=false){
 const h=expenseSqlite(),old={getSheetGridInfo:client.getSheetGridInfo,batchGetSheetFormulaValues:client.batchGetSheetFormulaValues,batchGetSheetEffectiveSerialValues:client.batchGetSheetEffectiveSerialValues,batchUpdateSpreadsheetWithReply:client.batchUpdateSpreadsheetWithReply,notice:notice.stableNoticePaused,readPaused:notice.readStablePausedNotice,activated:route.assertContinuousDailyActivated,target:route.continuousDailyTarget,legacy:legacy.readLegacyDailyCoverage,health:health.readContinuousReportHealth},prepare=h.DB.prepare,batch=h.DB.batch;
 health.readContinuousReportHealth=async()=> 'OK';
 h.DB.prepare=function(sql){const s=prepare.call(this,sql),run=s.run,all=s.all;s.run=async function(){return{...await run.call(this),success:true}};s.all=async function(){return{...await all.call(this),success:true}};return s};
 h.DB.batch=async function(stmts){return(await batch.call(this,stmts)).map(result=>({...result,success:true}))};
 let legacyReads=0;Object.assign(h.env,{APP_ENV:'test',RUNTIME_MODE:'shadow',STABLE_PHASE1_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',CONTINUOUS_DAILY_SHEET:'carrier',CONTINUOUS_DAILY_SHEET_ID:'9',CONTINUOUS_RAW_SHEET:'raw_helper',CONTINUOUS_RAW_SHEET_ID:'10',CONTINUOUS_DETAIL_SHEET:'detail_helper',CONTINUOUS_DETAIL_SHEET_ID:'11',GOOGLE_SPREADSHEET_ID:'book',SHEET_EXPENSE_DAILY:'daily',SHEET_EXPENSE_RAW:'raw_old',SHEET_PURCHASE_DETAILS:'detail_old'});notice.stableNoticePaused=async()=>true;notice.readStablePausedNotice=async(env,budget,lease)=>await notice.stableNoticePaused(env,'stamp','notice',budget,lease)?{stamp:'stamp',identity:'notice'}:null;route.continuousDailyTarget=()=>({sheet:'carrier',sheetId:9});route.assertContinuousDailyActivated=async()=>({sheet:'carrier',sheetId:9});legacy.readLegacyDailyCoverage=async()=>({grid:{sheetId:8,rowCount:10,columnCount:25},formula:[],effective:[],coverage:{status:'VERIFIED',year:2026,month:10,legacyDebitSatang:0,openingSatang:100000,checkedRows:mode==='legacy-race'&&++legacyReads>1?1:0}});
 const len=10,blank=()=>Array(29).fill(null),f=Array.from({length:len},blank),e=Array.from({length:len},blank),payload=encodeAtomicDailyPayload({expenseId:'exp_test',postingYear:2026,postingMonth:10,postingDay:9,description:'supplier',amountColumn:'H',amountSatang:10000,category:'ingredients',wallet:'บัญชีร้าน'});
 for(const g of [f,e]){g[3][26]=2026;g[3][27]=10;g[3][28]=1000;}
 for(let r=4;r<=len;r++){Object.assign(f[r-1],mixed?(r===4?appendDailyRowFormulas():continuousDailyHelperFormulas(r)):atomicDailyRowFormulas(r));if(!mixed)f[r-1][24]=e[r-1][24]=atomicDailyMarker(r)}
 f[3][24]=e[3][24]=payload;Object.assign(e[3],{0:2026,1:10,2:9,3:'supplier',7:100,8:100,9:900,17:'',18:900,20:(Date.UTC(2026,9,9)-Date.UTC(1899,11,30))/86400000,21:'ingredients',22:'บัญชีร้าน',23:'MALIPANG_EXPENSE:exp_test'});
 const digest=createHash('sha256').update(JSON.stringify(f[3].map(v=>v===undefined||v===''?null:v))).digest('hex'),sourceDigest='a'.repeat(64);
 h.sqlite.exec(`UPDATE stable_sync_cutover SET state='ACTIVE',activated_at='now'; INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,created_at,updated_at,notice_stamp,notice_identity) VALUES('book','claim-token-123','HELD','now','now','stamp','notice'); INSERT INTO continuous_daily_cutovers(spreadsheet_id,legacy_sheet_id,legacy_sheet_name,continuous_sheet_id,continuous_sheet_name,raw_sheet_id,raw_sheet_name,detail_sheet_id,detail_sheet_name,claim_token,source_revision,state,prepared_at) SELECT 'book',8,'daily',9,'carrier',10,'raw_helper',11,'detail_helper','claim-token-123',revision,'PREPARED','now' FROM stable_source_revision; ${cutoverReadySql('claim-token-123')} UPDATE continuous_daily_cutovers SET state='ACTIVE',activated_at='now'; INSERT INTO expense_events(expense_id,message_id,line_user_id,description,amount_satang,payment_key,source_wallet,category,transaction_date,status,created_at,version) VALUES('exp_test','message','owner','supplier',10000,'transfer','SHOP_BANK','ingredients','2026-10-09','CANCELLED','now',2);
 INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,updated_at,lease_until,lease_token) VALUES('job','EXPENSE','exp_test',2,'trace','PROCESSING','now','2099-01-01T00:00:00.000Z','lease');
 INSERT INTO stable_projection_writes(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,source_version,source_digest,operation_token,state,updated_at) VALUES('book','EXPENSE','exp_test','DAILY',9,'carrier',1,'${sourceDigest}','original-token','IN_FLIGHT','now');
 UPDATE stable_projection_writes SET state='VERIFIED' WHERE entity_id='exp_test';
 INSERT INTO stable_expense_projection_preimages(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,source_version,source_digest,preimage_width,preimage_digest,created_at) VALUES('book','EXPENSE','exp_test','DAILY',9,'carrier',1,'${sourceDigest}',29,'${digest}','now');
 INSERT INTO atomic_daily_marker_reservations(spreadsheet_id,sheet_id,marker,entity_id,source_version,operation_token,created_at) VALUES('book',9,'original-marker','exp_test',1,'original-token','now');`);
 let writes=0,mode='ok';client.getSheetGridInfo=async()=>({sheetId:9,rowCount:len,columnCount:29});client.batchGetSheetFormulaValues=async()=>[f.map(r=>r.slice())];client.batchGetSheetEffectiveSerialValues=async()=>[e.map(r=>r.slice())];
 client.batchUpdateSpreadsheetWithReply=async(_env,requests,before)=>{if(mode==='pre-dispatch')f[4][3]='changed';if(mode==='review-intent')h.sqlite.exec("UPDATE stable_expense_cancellation_writes SET state='REVIEW'");await before();const x=requests[0].findReplace;assert.equal(x.find,payload);assert.equal(x.matchEntireCell,true);assert.equal(x.includeFormulas,false);if(f[3][24]!==x.find)return{replies:[{findReplace:{}}]};writes++;f[3][24]=e[3][24]=x.replacement;for(const c of [0,1,2,3,5,6,7,8,9,10,11,12,13,14,15,16,17,18,20,21,22,23])e[3][c]='';if(mode==='stale-helper')e[3][9]=900;if(mode==='timeout')throw Error('lost response');return{replies:[{findReplace:{valuesChanged:1,occurrencesChanged:1}}]};};
 const job={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_test',entityVersion:2,traceId:'trace'};
 return {...h,f,e,unmockGate(){route.continuousDailyTarget=old.target;route.assertContinuousDailyActivated=old.activated;h.env.CONTINUOUS_RAW_SHEET_ID='999'},run:(scoped,budget)=>cancelAtomicDailyCandidateUnderClaim(h.env,job,'lease','claim-token-123','carrier',9,undefined,budget,scoped),finalCheck:(policy)=>verifyStableCancellationFinal(h.env,job,h.sqlite.prepare('SELECT entity_id,projection,sheet_id,sheet_name,source_version,source_digest,state FROM stable_projection_writes').all(),h.sqlite.prepare('SELECT entity_id,projection,cancellation_version,previous_version,preimage_digest,operation_token,state FROM stable_expense_cancellation_writes').all(),'2026-11-15T00:00:00.000Z','claim-token-123',undefined,policy),writes:()=>writes,setMode:x=>{mode=x},close(){Object.assign(client,{getSheetGridInfo:old.getSheetGridInfo,batchGetSheetFormulaValues:old.batchGetSheetFormulaValues,batchGetSheetEffectiveSerialValues:old.batchGetSheetEffectiveSerialValues,batchUpdateSpreadsheetWithReply:old.batchUpdateSpreadsheetWithReply});notice.stableNoticePaused=old.notice;notice.readStablePausedNotice=old.readPaused;route.continuousDailyTarget=old.target;route.assertContinuousDailyActivated=old.activated;legacy.readLegacyDailyCoverage=old.legacy;health.readContinuousReportHealth=old.health;h.close()}};
}
test('exact carrier cancellation writes one cell, preserves formulas and verifies version journal',async()=>{const h=fixture();try{
 await h.run();assert.equal(h.writes(),1);assert.match(h.f[3][24],/^MPD1_CANCELLED_[0-9a-f]{64}$/);assert.doesNotMatch(h.f[3][24],/claim-token/);assert.equal(h.e[3][7],'');assert.equal(h.e[3][23],'');assert.equal(h.f[3][9],atomicDailyRowFormulas(4)[9]);
 assert.equal(h.sqlite.prepare('SELECT state FROM stable_expense_cancellation_writes').get().state,'VERIFIED');assert.deepEqual({...h.sqlite.prepare('SELECT posting_year,posting_month FROM stable_daily_cancellation_metadata').get()},{posting_year:2026,posting_month:10});await assert.rejects(h.run(),/ATOMIC_CANCEL_PRIOR_INTENT_REVIEW/);assert.equal(h.writes(),1);
}finally{h.close()}});
test('mixed draft inserted carrier cancels using ROW()-relative formulas and trusted journal',async()=>{const h=fixture(true);try{
 await h.run();assert.equal(h.writes(),1);assert.match(h.f[3][9],/ROW\(\)/);assert.equal(h.e[3][7],'');assert.equal(h.sqlite.prepare('SELECT state FROM stable_expense_cancellation_writes').get().state,'VERIFIED');
}finally{h.close()}});
test('mixed draft rejects unjournaled cancellation tombstone',async()=>{const h=fixture(true);try{
 Object.assign(h.f[4],appendDailyRowFormulas());h.f[4][24]=h.e[4][24]='MPD1_CANCELLED_'+'b'.repeat(64);await assert.rejects(h.run(),/ATOMIC_CANCEL_BEFORE_UNVERIFIED/);assert.equal(h.writes(),0);assert.equal(h.sqlite.prepare('SELECT count(*) n FROM stable_expense_cancellation_writes').get().n,0);
}finally{h.close()}});
test('final cancellation verification rejects an unrelated forged active carrier',async()=>{const h=fixture(true);try{
 await h.run();await h.finalCheck();const x={expenseId:'exp_forged',postingYear:2026,postingMonth:10,postingDay:9,description:'forged',amountColumn:'H',amountSatang:1000,category:'ingredients',wallet:'Shop bank account'},payload=encodeAtomicDailyPayload(x);Object.assign(h.f[4],appendDailyRowFormulas());h.f[4][24]=h.e[4][24]=payload;Object.assign(h.e[4],{0:2026,1:10,2:9,3:'forged',7:10,8:10,9:990,17:'',18:990,20:(Date.UTC(2026,9,9)-Date.UTC(1899,11,30))/86400000,21:'ingredients',22:'Shop bank account',23:'MALIPANG_EXPENSE:exp_forged'});await assert.rejects(h.finalCheck(),/CANCEL_FINAL_DAILY_ACCOUNTING/);
}finally{h.close()}});
test('unknown provider result leaves IN_FLIGHT and never resends',async()=>{const h=fixture();try{
 h.setMode('timeout');await assert.rejects(h.run(),/lost response/);assert.equal(h.sqlite.prepare('SELECT state FROM stable_expense_cancellation_writes').get().state,'IN_FLIGHT');await assert.rejects(h.run(),/ATOMIC_CANCEL_PRIOR_INTENT_REVIEW/);assert.equal(h.writes(),1);
}finally{h.close()}});
async function reviewedLostUndo(setup){
 const h=fixture(true),original=h.f[3][24];if(setup)setup(h);h.setMode('timeout');await assert.rejects(h.run(),/lost response/);
 h.env.STABLE_RECOVERY_GATE_ENABLED='true';h.env.STABLE_SHEETS_PACING_ENABLED='true';
 h.sqlite.exec("INSERT INTO stable_recovery_epochs(epoch_id,spreadsheet_id,state,target_type,target_key,target_version,created_at,updated_at) VALUES('epoch-undo','book','ARMED','EXPENSE','exp_test',2,'now','now'); INSERT INTO stable_recovery_operations(operation_token,epoch_id,state,admitted_at) VALUES('claim-token-123','epoch-undo','ADMITTED','now'); UPDATE stable_workbook_claims SET state='REVIEW',phase='OPERATION' WHERE spreadsheet_id='book'; UPDATE sync_jobs SET status='REVIEW',lease_token=NULL,lease_until=NULL,last_error='STABLE_SYNC_REVIEW' WHERE job_id='job'");
 return {...h,original,job:{kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_test',entityVersion:2,traceId:'trace'}};
}
function addLinkedCancelEvidence(h){h.sqlite.exec("INSERT INTO expense_documents(document_id,message_id,line_user_id,document_type,status,created_at) VALUES('doc_linked','doc_message','owner','RECEIPT','CANCELLED','now'); INSERT INTO expense_document_links(link_id,expense_id,document_id,relation_type,match_method,created_at) VALUES('link_1','exp_test','doc_linked','SUPPORTING_DOCUMENT','MANUAL','now'); INSERT INTO expense_document_items(item_id,document_id,description,created_at,updated_at) VALUES('item_linked','doc_linked','before','now','now')");}
function addOtherExpense(h){h.sqlite.exec("INSERT INTO expense_events(expense_id,message_id,line_user_id,description,amount_satang,payment_key,source_wallet,category,transaction_date,status,created_at,version) VALUES('exp_other','other_message','owner','other',100,'transfer','SHOP_BANK','ingredients','2026-10-09','CONFIRMED','now',1)");}
test('Undo FINAL stops further provider GETs after its pinned grant is revoked',async()=>{
 const env={GOOGLE_SPREADSHEET_ID:'book',GOOGLE_SERVICE_ACCOUNT_EMAIL:'synthetic-writer',
  GOOGLE_PRIVATE_KEY_BASE64:'fixture-key',STABLE_SHEETS_PACING_ENABLED:'true'};
 const job={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_test',entityVersion:2,traceId:'trace'};
 const projections=[['DAILY',9,'carrier'],['EXPENSE_RAW',10,'raw_helper']].map(([projection,sheet_id,sheet_name])=>({
  entity_id:job.entityKey,projection,sheet_id,sheet_name,source_version:1,source_digest:'a'.repeat(64),state:'VERIFIED',
 }));
 const writes=projections.map(({entity_id,projection})=>({entity_id,projection,cancellation_version:2,
  previous_version:1,preimage_digest:'b'.repeat(64),operation_token:'operation',state:'VERIFIED'}));
 const now=Date.now(),token='synthetic-pinned-token';
 const oauthLease=new GoogleOAuthLease(token,env.GOOGLE_SERVICE_ACCOUNT_EMAIL,env.GOOGLE_PRIVATE_KEY_BASE64,
  env.GOOGLE_SPREADSHEET_ID,now+3600000,now+60000);
 let grantLive=true,providerGets=0;
 const policy={kind:'continuous-expense',budget:new ReviewRequestBudget(40,'invocation'),oauthLease,
  authorizeOnceWithOAuthLease:true,authorizeRead:async()=>grantLive};
 const originalFetch=globalThis.fetch;
 globalThis.fetch=async(url,options)=>{
  assert.equal(options.method,'GET');
  assert.equal(new Headers(options.headers).get('Authorization'),`Bearer ${token}`);
  assert.match(String(url),/^https:\/\/sheets\.googleapis\.com\//);
  providerGets++;
  grantLive=false;
  return Response.json({spreadsheetId:'book',sheets:projections.map(({sheet_id,sheet_name})=>({properties:{
   sheetId:sheet_id,title:sheet_name,gridProperties:{rowCount:10,columnCount:29},
  }}))});
 };
 try{
  await assert.rejects(verifyStableCancellationFinal(env,job,projections,writes,'now','claim',undefined,policy),
   /SHEETS_READ_AUTHORITY_EXPIRED/);
  assert.equal(providerGets,1);
 }finally{globalThis.fetch=originalFetch;}
});
test('Undo positive recovery forwards its request policy to every nested reader',async()=>{const h=await reviewedLostUndo();try{
 const budget={},policy={kind:'continuous-expense',budget},seen=new Set();
 for(const name of ['getSheetGridInfo','batchGetSheetFormulaValues','batchGetSheetEffectiveSerialValues']){const next=client[name];client[name]=async(...args)=>{assert.equal(args[2],policy,name);seen.add(name);return next(...args);};}
 const nextLegacy=legacy.readLegacyDailyCoverage;legacy.readLegacyDailyCoverage=async(...args)=>{assert.equal(args[4],policy);seen.add('legacy');return nextLegacy(...args);};
 const nextHealth=health.readContinuousReportHealth;health.readContinuousReportHealth=async(...args)=>{assert.equal(args[3],policy);seen.add('health');return nextHealth(...args);};
 const nextNotice=notice.stableNoticePaused;notice.stableNoticePaused=async(...args)=>{assert.equal(args[3],budget);seen.add('notice');return nextNotice(...args);};
 assert.equal(await verifyReviewedDailyCancellation(h.env,h.job,'claim-token-123','PAUSED',policy),true);
 assert.deepEqual([...seen].sort(),['getSheetGridInfo','batchGetSheetFormulaValues','batchGetSheetEffectiveSerialValues','legacy','health','notice'].sort());
 }finally{h.close();}});
test('positive Undo recovery tolerates unrelated earlier source changes but retains REVIEW',async()=>{const h=await reviewedLostUndo(addLinkedCancelEvidence);try{
 addOtherExpense(h);assert.equal(await verifyReviewedDailyCancellation(h.env,h.job,'claim-token-123'),true);
 assert.equal(h.sqlite.prepare("SELECT state FROM stable_expense_cancellation_writes").get().state,'VERIFIED');assert.equal(h.sqlite.prepare("SELECT state FROM stable_workbook_claims").get().state,'REVIEW');assert.equal(h.writes(),1);
 }finally{h.close();}});
test('positive Undo recovery refuses changed target and linked document or item',async()=>{for(const mutation of ["UPDATE expense_events SET description='changed' WHERE expense_id='exp_test'","UPDATE expense_documents SET status='CHANGED' WHERE document_id='doc_linked'","UPDATE expense_document_items SET description='changed' WHERE item_id='item_linked'","DELETE FROM expense_document_links WHERE link_id='link_1'"]){const h=await reviewedLostUndo(addLinkedCancelEvidence);try{
 h.sqlite.exec(mutation);assert.equal(await verifyReviewedDailyCancellation(h.env,h.job,'claim-token-123'),false);assert.equal(h.sqlite.prepare('SELECT state FROM stable_expense_cancellation_writes').get().state,'IN_FLIGHT');assert.equal(h.writes(),1);
 }finally{h.close();}}});
test('positive Undo recovery refuses a source mutation between read and CAS',async()=>{const h=await reviewedLostUndo(addLinkedCancelEvidence);try{
 let reads=0;notice.stableNoticePaused=async()=>{if(++reads===2)h.sqlite.exec("UPDATE expense_document_items SET description='racing' WHERE item_id='item_linked'");return true;};
 assert.equal(await verifyReviewedDailyCancellation(h.env,h.job,'claim-token-123'),false);assert.equal(h.sqlite.prepare('SELECT state FROM stable_expense_cancellation_writes').get().state,'IN_FLIGHT');assert.equal(h.writes(),1);
 }finally{h.close();}});
test('positive Undo recovery safely retries read-only after an unrelated source races the CAS',async()=>{const h=await reviewedLostUndo();try{
 let checks=0;notice.stableNoticePaused=async()=>{if(++checks===2)addOtherExpense(h);return true;};
 assert.equal(await verifyReviewedDailyCancellation(h.env,h.job,'claim-token-123'),false);assert.equal(h.sqlite.prepare('SELECT state FROM stable_expense_cancellation_writes').get().state,'IN_FLIGHT');
 assert.equal(await verifyReviewedDailyCancellation(h.env,h.job,'claim-token-123'),true);assert.equal(h.writes(),1);
 }finally{h.close();}});
test('positive Undo recovery verifies captured tombstone without releasing claim or job',async()=>{const h=await reviewedLostUndo();try{
 const evidence=h.sqlite.prepare('SELECT * FROM continuous_daily_cancel_evidence').get();assert.equal(evidence.tombstone,h.f[3][24]);
 assert.equal(await verifyReviewedDailyCancellation(h.env,h.job,'claim-token-123'),true);
 assert.equal(h.sqlite.prepare('SELECT state FROM stable_expense_cancellation_writes').get().state,'VERIFIED');
 assert.equal(h.sqlite.prepare("SELECT state FROM stable_workbook_claims WHERE spreadsheet_id='book'").get().state,'REVIEW');
 assert.equal(h.sqlite.prepare("SELECT state FROM stable_recovery_epochs WHERE epoch_id='epoch-undo'").get().state,'ARMED');
 assert.equal(h.sqlite.prepare("SELECT state FROM stable_recovery_operations WHERE operation_token='claim-token-123'").get().state,'ADMITTED');
 assert.equal(h.sqlite.prepare("SELECT status FROM sync_jobs WHERE job_id='job'").get().status,'REVIEW');assert.equal(h.writes(),1);
 assert.equal(await verifyReviewedDailyCancellation(h.env,h.job,'claim-token-123'),true);assert.equal(h.writes(),1);
 h.f[3][24]=h.original;assert.equal(await verifyReviewedDailyCancellation(h.env,h.job,'claim-token-123'),false);
 assert.throws(()=>h.sqlite.exec("UPDATE continuous_daily_cancel_evidence SET masked_before_digest='"+'a'.repeat(64)+"'"),/immutable/);
 assert.throws(()=>h.sqlite.exec('DELETE FROM continuous_daily_cancel_evidence'),/retained/);
 }finally{h.close();}});
test('Undo reverify after a crash rejects a changed target source',async()=>{const h=await reviewedLostUndo(addLinkedCancelEvidence);try{
 assert.equal(await verifyReviewedDailyCancellation(h.env,h.job,'claim-token-123'),true);
 h.sqlite.exec("UPDATE expense_document_items SET description='changed' WHERE item_id='item_linked'");
 assert.equal(await verifyReviewedDailyCancellation(h.env,h.job,'claim-token-123'),false);assert.equal(h.writes(),1);
 }finally{h.close();}});
test('positive Undo recovery never retries or verifies absent tombstones, changed data, source or notice',async()=>{for(const mode of ['uncommitted','formula','balance','source','notice','racing-sheet','grid']){const h=await reviewedLostUndo();try{
 if(mode==='uncommitted')h.f[3][24]=h.original;
 if(mode==='formula')h.f[4][3]='changed';
 if(mode==='balance')h.e[3][9]=900;
 if(mode==='source')h.sqlite.exec("UPDATE expense_events SET description='changed' WHERE expense_id='exp_test'");
 if(mode==='notice')notice.stableNoticePaused=async()=>false;
 if(mode==='grid')client.getSheetGridInfo=async()=>({sheetId:9,rowCount:11,columnCount:29});
 if(mode==='racing-sheet'){const original=client.batchGetSheetFormulaValues;let reads=0;client.batchGetSheetFormulaValues=async(...args)=>{if(++reads===2)h.f[4][3]='changed';return original(...args);};}
 assert.equal(await verifyReviewedDailyCancellation(h.env,h.job,'claim-token-123'),false,mode);
 assert.equal(h.sqlite.prepare('SELECT state FROM stable_expense_cancellation_writes').get().state,'IN_FLIGHT');
 assert.equal(h.sqlite.prepare("SELECT state FROM stable_workbook_claims WHERE spreadsheet_id='book'").get().state,'REVIEW');
 assert.equal(h.sqlite.prepare("SELECT status FROM sync_jobs WHERE job_id='job'").get().status,'REVIEW');assert.equal(h.writes(),1);
 }finally{h.close();}}});
test('daily Undo evidence requires an exact cancellation journal and cannot be inserted alone',()=>{const h=fixture(true);try{
 assert.throws(()=>h.sqlite.prepare("INSERT INTO continuous_daily_cancel_evidence(spreadsheet_id,entity_id,cancellation_version,previous_version,operation_token,sheet_id,sheet_name,target_row,row_count,column_count,posting_year,posting_month,source_revision,source_fingerprint,original_digest,masked_before_digest,tombstone,created_at) VALUES('book','exp_fake',2,1,'claim-token-123',9,'carrier',4,10,29,2026,10,0,?,?,?,?,'now')").run('d'.repeat(64),'a'.repeat(64),'b'.repeat(64),'MPD1_CANCELLED_'+'c'.repeat(64)),/requires exact intent/);
 assert.equal(h.sqlite.prepare('SELECT count(*) n FROM continuous_daily_cancel_evidence').get().n,0);
 }finally{h.close();}});
test('changed original row and mismatched real cutover fail before provider write',async()=>{const h=fixture();try{
 h.f[3][3]='=changed';await assert.rejects(h.run(),/ATOMIC_CANCEL_BEFORE_UNVERIFIED/);assert.equal(h.writes(),0);assert.equal(h.sqlite.prepare('SELECT count(*) n FROM stable_expense_cancellation_writes').get().n,0);
 h.env.RUNTIME_MODE='production';h.unmockGate();await assert.rejects(h.run(),/CONTINUOUS_DAILY_NOT_READY/);assert.equal(h.writes(),0);
}finally{h.close()}});
test('a stale effective balance after provider write retains an uncertain journal',async()=>{const h=fixture();try{
 h.setMode('stale-helper');await assert.rejects(h.run(),/ATOMIC_CANCEL_READBACK_UNCERTAIN/);assert.equal(h.writes(),1);assert.equal(h.sqlite.prepare('SELECT state FROM stable_expense_cancellation_writes').get().state,'IN_FLIGHT');
}finally{h.close()}});
test('pre-dispatch workbook change never sends cancellation and retains intent',async()=>{const h=fixture();try{
 h.setMode('pre-dispatch');await assert.rejects(h.run(),/ATOMIC_CANCEL_PRE_DISPATCH_CHANGED/);assert.equal(h.writes(),0);assert.equal(h.sqlite.prepare('SELECT state FROM stable_expense_cancellation_writes').get().state,'IN_FLIGHT');
}finally{h.close()}});
test('legacy month changes before dispatch retain intent without sending',async()=>{const h=fixture();try{
 h.setMode('legacy-race');await assert.rejects(h.run(),/ATOMIC_CANCEL_PRE_DISPATCH_CHANGED/);assert.equal(h.writes(),0);assert.equal(h.sqlite.prepare('SELECT state FROM stable_expense_cancellation_writes').get().state,'IN_FLIGHT');
}finally{h.close()}});
test('missing immutable preimage or marker triggers block cancellation before provider write',async()=>{for(const trigger of ['stable_expense_preimage_no_update','atomic_daily_marker_no_delete']){const h=fixture();try{
 h.sqlite.exec(`DROP TRIGGER ${trigger}`);await assert.rejects(h.run(),/ATOMIC_CANCEL_SOURCE_UNVERIFIED/);assert.equal(h.writes(),0);assert.equal(h.sqlite.prepare('SELECT count(*) n FROM stable_expense_cancellation_writes').get().n,0);
}finally{h.close()}}});
test('real isolation gate blocks direct candidate before any provider writes',async()=>{const h=fixture();try{
 h.unmockGate();await assert.rejects(h.run(),/CONTINUOUS_DAILY_NOT_READY/);assert.equal(h.writes(),0);assert.equal(h.sqlite.prepare('SELECT count(*) n FROM stable_expense_cancellation_writes').get().n,0);
}finally{h.close()}});

test('stalled cancellation reads after intent or write retain the uncertain journal',{timeout:5000},async()=>{
 const auth=require('../dist/sheets/google-auth.js'),token=auth.getGoogleAccessToken,fetcher=globalThis.fetch,realGrid=client.getSheetGridInfo;
 for(const phase of ['reserved','written']){const h=fixture(true),mockGrid=client.getSheetGridInfo;try{
  Object.assign(h.env,{STABLE_SHEETS_PACING_ENABLED:'true',EXTERNAL_API_TIMEOUT_MS:'20'});auth.getGoogleAccessToken=async()=> 'synthetic';globalThis.fetch=async()=>new Response(new ReadableStream({start(){},cancel(){return new Promise(()=>{});}}));
  client.getSheetGridInfo=async(...args)=>{const journal=h.sqlite.prepare('SELECT state FROM stable_expense_cancellation_writes').get(),hit=phase==='reserved'?journal?.state==='IN_FLIGHT'&&h.writes()===0:h.writes()>0;return hit?realGrid(...args):mockGrid(...args)};
  await assert.rejects(h.run(),error=>error.name==='OperationTimeoutError');assert.equal(h.writes(),phase==='written'?1:0);assert.equal(h.sqlite.prepare('SELECT state FROM stable_expense_cancellation_writes').get().state,'IN_FLIGHT');
 }finally{h.close();auth.getGoogleAccessToken=token;globalThis.fetch=fetcher;}}
});
test('opt-in actual daily Undo atomically commits verified handoff',async()=>{const h=fixture();try{Object.assign(h.env,{STABLE_RECOVERY_GATE_ENABLED:'true',STABLE_SHEETS_PACING_ENABLED:'true',CONTINUOUS_REVIEW_CLOSE_ENABLED:'true',CONTINUOUS_NORMAL_NOTICE_HANDOFF_ENABLED:'true',CONTINUOUS_NOTICE_DISPATCH_ENABLED:'true'});h.sqlite.exec("INSERT INTO stable_recovery_epochs(epoch_id,spreadsheet_id,state,target_type,target_key,target_version,created_at,updated_at) VALUES('epoch-fixture','book','ARMED','EXPENSE','exp_test',2,'now','now'); INSERT INTO stable_recovery_operations(operation_token,epoch_id,state,admitted_at) VALUES('claim-token-123','epoch-fixture','ADMITTED','now')");await h.run();assert.equal(h.writes(),1);assert.equal(h.sqlite.prepare('SELECT state FROM stable_expense_cancellation_writes').get().state,'VERIFIED');assert.equal(h.sqlite.prepare('SELECT status FROM sync_jobs').get().status,'PENDING');assert.equal(h.sqlite.prepare('SELECT phase FROM stable_workbook_claims').get().phase,'END_NOTICE_PENDING');assert.equal(h.sqlite.prepare('SELECT operation_kind FROM continuous_normal_notice_handoffs').get().operation_kind,'CANCEL');const job={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_test',entityVersion:2,traceId:'trace'};assert.equal(await verifyReviewedDailyCancellation(h.env,job,'claim-token-123','PAUSED',undefined,'HANDOFF'),true);}finally{h.close();}});

test('Undo FINAL reverify passes one explicit budget policy to provider and report reads',async()=>{const h=fixture(true);try{await h.run();const budget={},policy={kind:'continuous-expense',budget},seen=new Set();for(const name of ['getSheetGridInfo','batchGetSheetFormulaValues','batchGetSheetEffectiveSerialValues']){const old=client[name];client[name]=async(...args)=>{assert.equal(args.at(-1),policy);seen.add(name);return old(...args);};}const oldLegacy=legacy.readLegacyDailyCoverage;legacy.readLegacyDailyCoverage=async(...args)=>{assert.equal(args[4],policy);seen.add('legacy');return oldLegacy(...args);};const oldHealth=health.readContinuousReportHealth;health.readContinuousReportHealth=async(...args)=>{assert.equal(args[3],policy);seen.add('report');return oldHealth(...args);};await h.finalCheck(policy);assert.deepEqual([...seen].sort(),['getSheetGridInfo','batchGetSheetFormulaValues','batchGetSheetEffectiveSerialValues','legacy','report'].sort());}finally{h.close();}});
test('opt-in Undo FINAL saves exact provider-verified manifest and pending handoff',async()=>{const h=fixture(true),claimApi=require('../dist/sheets/stable-workbook-claim.js'),oldWithClaim=claimApi.withStableWorkbookClaim,oldStyle=notice.stableNoticeStyleFingerprint;try{h.sqlite.exec("UPDATE expense_events SET updated_at='2026-11-15T00:00:00.000Z' WHERE expense_id='exp_test'");await h.run();h.sqlite.exec("UPDATE stable_workbook_claims SET operation_token='claim-token-final' WHERE operation_token='claim-token-123'; INSERT INTO stable_recovery_epochs(epoch_id,spreadsheet_id,state,target_type,target_key,target_version,created_at,updated_at) VALUES('epoch-final','book','ARMED','EXPENSE','exp_test',2,'now','now'); INSERT INTO stable_recovery_operations(operation_token,epoch_id,state,admitted_at) VALUES('claim-token-final','epoch-final','ADMITTED','now')");Object.assign(h.env,{STABLE_RECOVERY_GATE_ENABLED:'true',STABLE_SHEETS_PACING_ENABLED:'true',CONTINUOUS_REVIEW_CLOSE_ENABLED:'true',CONTINUOUS_NORMAL_NOTICE_HANDOFF_ENABLED:'true',CONTINUOUS_NOTICE_DISPATCH_ENABLED:'true'});claimApi.withStableWorkbookClaim=async(_env,fn)=>fn('claim-token-final');const {runStableExpenseCancellationJob}=require('../dist/sheets/stable-expense-cancellation-job.js'),job={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_test',entityVersion:2,traceId:'trace'};assert.equal(await runStableExpenseCancellationJob(h.env,job,'lease'),'CONTINUE');const proof=h.sqlite.prepare('SELECT operation_kind,journal_manifest FROM continuous_final_notice_evidence').get();assert.equal(proof.operation_kind,'CANCEL');assert.equal(JSON.parse(proof.journal_manifest).length,1);assert.equal(h.sqlite.prepare('SELECT projection FROM continuous_normal_notice_handoffs').get().projection,'FINAL');assert.equal(h.sqlite.prepare('SELECT status FROM sync_jobs').get().status,'PENDING');const {verifyFinalHandoff}=require('../dist/sheets/continuous-final-positive-recovery.js');assert.equal(await verifyFinalHandoff(h.env,job,'claim-token-final','PAUSED',{kind:'continuous-expense'}),true);const priorFormula=h.f[3][9];h.f[3][9]='=0';await assert.rejects(verifyFinalHandoff(h.env,job,'claim-token-final','PAUSED',{kind:'continuous-expense'}),/CANCEL_FINAL_DAILY_ACCOUNTING/);h.f[3][9]=priorFormula;h.sqlite.exec("UPDATE expense_events SET description='changed' WHERE expense_id='exp_test'");assert.equal(await verifyFinalHandoff(h.env,job,'claim-token-final','PAUSED',{kind:'continuous-expense'}),false);h.sqlite.exec("UPDATE expense_events SET description='supplier' WHERE expense_id='exp_test'");assert.equal(await verifyFinalHandoff(h.env,job,'claim-token-final','PAUSED',{kind:'continuous-expense'}),true);h.env.SHEET_EXPENSE_DAILY='รายวัน';let status='พักแก้ไฟล์',time='stamp',noticeWrites=0;notice.stableNoticePaused=async(_env,t,i)=>status==='พักแก้ไฟล์'&&time===t&&i==='notice';notice.stableNoticeStyleFingerprint=async(_env,i,s,t)=>i==='notice'&&status===s&&time===t?'b'.repeat(64):null;client.batchUpdateSpreadsheetWithReply=async(_env,req,before)=>{await before();noticeWrites++;const f=req[0].findReplace;if(f.range.startColumnIndex===2){assert.equal(time,f.find);time=f.replacement;}else{assert.equal(status,f.find);status=f.replacement;}return {replies:[{findReplace:{valuesChanged:1,occurrencesChanged:1}}]};};let d1Calls=0;const originalPrepare=h.DB.prepare,originalBatch=h.DB.batch;h.DB.prepare=function(sql){const stmt=originalPrepare.call(this,sql);for(const key of ['first','run','all']){const fn=stmt[key];stmt[key]=async function(...args){d1Calls++;return fn.apply(this,args);};}return stmt;};let lostFinalAck=false;h.DB.batch=async function(stmts){d1Calls++;const result=await originalBatch.call(this,stmts);if(!lostFinalAck&&stmts.some(x=>x.sql.includes("SET state='FINAL_COMMITTED'"))){lostFinalAck=true;throw Error('synthetic final commit ACK lost');}return result;};const counts=[],worker=require('../dist/continuous-notice-worker.js').default;let acks=0;for(let i=0;i<6;i++){const pending=h.sqlite.prepare("SELECT dispatch_id FROM continuous_notice_dispatches WHERE state='PENDING'").get();assert.ok(pending);d1Calls=0;await worker.queue({queue:'malipang-continuous-notice-phases',messages:[{body:{dispatchId:pending.dispatch_id},ack(){acks++;},retry(){assert.fail('unexpected retry');}}]},h.env);counts.push(d1Calls);}assert.equal(acks,6);assert.equal(lostFinalAck,true);assert.ok(counts.every(n=>n<=30),`D1 calls by Undo FINAL phase including dispatch: ${counts}`);assert.equal(status,'พร้อมแก้ไข');assert.equal(noticeWrites,3);assert.equal(h.sqlite.prepare('SELECT count(*) n FROM stable_workbook_claims').get().n,0);assert.equal(h.sqlite.prepare('SELECT status FROM sync_jobs').get().status,'COMPLETED');}finally{claimApi.withStableWorkbookClaim=oldWithClaim;notice.stableNoticeStyleFingerprint=oldStyle;h.close();}});

test('isolated DAILY cancellation separates the one accepted provider write from positive proof',async()=>{
 const h=fixture(true);
 try{
  Object.assign(h.env,{APP_ENV:'uat',RUNTIME_MODE:'shadow',STABLE_SHEETS_PACING_ENABLED:'true'});
  const budget=new ReviewRequestBudget(48,'invocation');
  let live=false,accepted=0,readApprovals=0;
  const scoped={
    authorize:async (...statements)=>{
      if(!live)return false;
      for(const statement of statements){if((await statement.first())?.ok!==1)return false;}
      return true;
    },
    paused:async()=>live,
    policy:{kind:'continuous-expense',budget,oauthLease:{},authorizeOnceWithOAuthLease:true,authorizeRead:async()=>{readApprovals++;return live;}},
    guards:()=>[h.DB.prepare('SELECT 1')],
    accepted:async()=>{accepted++;},
  };
  await assert.rejects(h.run(scoped,budget),/ATOMIC_CANCEL_SOURCE_UNVERIFIED/);
  assert.equal(h.writes(),0);
  assert.equal(h.sqlite.prepare("SELECT COUNT(*) AS n FROM stable_expense_cancellation_writes").get().n,0);
  live=true;
  await h.run(scoped,budget);
  assert.equal(h.writes(),1);
  assert.equal(accepted,1);
  assert.ok(readApprovals>=5);
  assert.equal(h.sqlite.prepare("SELECT state FROM stable_expense_cancellation_writes").get().state,'IN_FLIGHT');
  await assert.rejects(h.run(scoped,budget),/ATOMIC_CANCEL_PRIOR_INTENT_REVIEW/);
  assert.equal(h.writes(),1);
 }finally{h.close();}
});

test('isolated DAILY cancellation refuses dispatch when its canonical intent has moved to REVIEW',async()=>{
 const h=fixture(true);
 try{
  Object.assign(h.env,{APP_ENV:'uat',RUNTIME_MODE:'shadow',STABLE_SHEETS_PACING_ENABLED:'true'});
  const budget=new ReviewRequestBudget(48,'invocation');
  const scoped={
    authorize:async (...statements)=>{
      for(const statement of statements){if((await statement.first())?.ok!==1)return false;}
      return true;
    },
    paused:async()=>true,
    policy:{kind:'continuous-expense',budget,oauthLease:{},authorizeOnceWithOAuthLease:true,authorizeRead:async()=>true},
    guards:()=>[h.DB.prepare('SELECT 1')],
    accepted:async()=>assert.fail('a reviewed intent must not be accepted'),
  };
  h.setMode('review-intent');
  await assert.rejects(h.run(scoped,budget),/ATOMIC_CANCEL_PRE_DISPATCH_CHANGED/);
  assert.equal(h.writes(),0);
  assert.equal(h.sqlite.prepare('SELECT state FROM stable_expense_cancellation_writes').get().state,'REVIEW');
 }finally{h.close();}
});

test('isolated cancellation proof refuses a different source revision from the recorded Undo',async()=>{
 const h=await reviewedLostUndo();
 try{
  h.env.APP_ENV='uat';
  const revision=h.sqlite.prepare('SELECT revision FROM stable_source_revision').get().revision;
  addOtherExpense(h);
  const budget=new ReviewRequestBudget(48,'invocation');
  const policy={kind:'continuous-expense',budget,oauthLease:{},authorizeRead:async()=>true,authorizeOnceWithOAuthLease:true};
  const scoped={sourceRevision:revision,authorize:async()=>true,paused:async()=>true,guards:()=>[h.DB.prepare('SELECT 1')]};
  assert.equal(await verifyReviewedDailyCancellation(h.env,h.job,'claim-token-123','PAUSED',policy,'REVIEW',scoped),false);
  assert.equal(h.sqlite.prepare('SELECT state FROM stable_expense_cancellation_writes').get().state,'IN_FLIGHT');
  assert.equal(h.writes(),1);
 }finally{h.close();}
});

test('isolated cancellation proof applies the scoped transaction guard with its final journal mutation',async()=>{
 const h=await reviewedLostUndo();
 try{
  h.env.APP_ENV='uat';
  const revision=h.sqlite.prepare('SELECT revision FROM stable_source_revision').get().revision;
  const budget=new ReviewRequestBudget(48,'invocation');
  let readApprovals=0;
  const policy={kind:'continuous-expense',budget,oauthLease:{},authorizeRead:async()=>{readApprovals++;return true;},authorizeOnceWithOAuthLease:true};
  const scoped={sourceRevision:revision,authorize:async()=>true,paused:async()=>true,
    guards:()=>[h.DB.prepare("SELECT json_extract('invalid','$')")]};
  await assert.rejects(verifyReviewedDailyCancellation(h.env,h.job,'claim-token-123','PAUSED',policy,'REVIEW',scoped),/malformed JSON/);
  assert.ok(readApprovals>=8);
  assert.equal(h.sqlite.prepare('SELECT state FROM stable_expense_cancellation_writes').get().state,'IN_FLIGHT');
  scoped.guards=()=>[h.DB.prepare('SELECT 1')];
  assert.equal(await verifyReviewedDailyCancellation(h.env,h.job,'claim-token-123','PAUSED',policy,'REVIEW',scoped),true);
  assert.equal(h.sqlite.prepare('SELECT state FROM stable_expense_cancellation_writes').get().state,'VERIFIED');
  assert.equal(h.writes(),1);
 }finally{h.close();}
});

test('isolated cancellation proof rolls the verified journal back if its receipt fails',async()=>{
 const h=await reviewedLostUndo();
 try{
  h.env.APP_ENV='uat';
  const revision=h.sqlite.prepare('SELECT revision FROM stable_source_revision').get().revision;
  const budget=new ReviewRequestBudget(48,'invocation');
  const policy={kind:'continuous-expense',budget,oauthLease:{},authorizeRead:async()=>true,authorizeOnceWithOAuthLease:true};
  const scoped={sourceRevision:revision,authorize:async()=>true,paused:async()=>true,
    guards:()=>[h.DB.prepare('SELECT 1')],
    receipt:()=>[h.DB.prepare("SELECT json_extract('invalid','$')")]};
  await assert.rejects(verifyReviewedDailyCancellation(h.env,h.job,'claim-token-123','PAUSED',policy,'REVIEW',scoped),/malformed JSON/);
  assert.equal(h.sqlite.prepare('SELECT state FROM stable_expense_cancellation_writes').get().state,'IN_FLIGHT');
  h.sqlite.exec('CREATE TABLE fixture_undo_proof (operation_token TEXT PRIMARY KEY)');
  scoped.receipt=()=>[h.DB.prepare(`INSERT INTO fixture_undo_proof
    SELECT operation_token FROM stable_expense_cancellation_writes WHERE state='VERIFIED' AND entity_id='exp_test'`)];
  assert.equal(await verifyReviewedDailyCancellation(h.env,h.job,'claim-token-123','PAUSED',policy,'REVIEW',scoped),true);
  assert.equal(h.sqlite.prepare('SELECT operation_token FROM fixture_undo_proof').get().operation_token,'claim-token-123');
  assert.equal(h.writes(),1);
 }finally{h.close();}
});
