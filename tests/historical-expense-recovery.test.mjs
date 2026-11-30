import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {expenseSqlite} from './helpers/expense-sqlite.mjs';
import {cutoverReadySql} from './helpers/cutover-ready.mjs';

const require=createRequire(import.meta.url);
const {handleAdmin}=require('../dist/admin/handler.js');
const {operateHistoricalExpenseRecovery,historicalExpenseScopeDigest,commitHistoricalExpenseAdmission}=require('../dist/admin/historical-expense-recovery.js');
const {readHeldPreCutoverExpenseSource}=require('../dist/sheets/stable-expense-source.js');
const {chooseContinuousDailyCutover}=require('../dist/sheets/continuous-daily-cutover.js');
const evidence=require('../dist/sheets/historical-expense-evidence.js');
const path='/admin/stable-sync/historical-expense-recovery';
const served='7bcb87a2-fe7b-47d0-ad16-f589cf1a377f';
const job={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_candidate',entityVersion:1,traceId:'fixture-trace'};
const body={action:'PROBE',expenseId:job.entityKey,scope:[job.entityKey],externalWritersFenced:true,ownerSupervising:true};

async function fixture(){
 const h=expenseSqlite();
 Object.assign(h.env,{
  APP_ENV:'production',RUNTIME_MODE:'production',CF_VERSION_METADATA:{id:served},
  STABLE_PHASE1_ENABLED:'true',STABLE_SHEETS_PACING_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true',
  STABLE_RECOVERY_GATE_ENABLED:'true',MONTHLY_REPORT_OPERATOR_ENABLED:'false',
  CONTINUOUS_DAILY_ENABLED:'true',GOOGLE_SPREADSHEET_ID:'book',
  HISTORICAL_EXPENSE_RECOVERY_SHA256:await historicalExpenseScopeDigest('book',body.scope)
 });
 h.sqlite.exec(`
  UPDATE stable_sync_cutover SET state='ACTIVE',activated_at='now';
  INSERT INTO expense_events(expense_id,message_id,line_user_id,description,amount_satang,payment_key,source_wallet,category,transaction_date,status,created_at,version)
   VALUES('exp_candidate','fixture-message','fixture-owner','Synthetic expense',100,'transfer','SHOP_BANK','ingredients','2026-11-15','CONFIRMED','now',1);
  INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,created_at,updated_at)
   VALUES('book','cutover','HELD','now','now');
  INSERT INTO continuous_daily_cutovers(spreadsheet_id,legacy_sheet_id,legacy_sheet_name,continuous_sheet_id,continuous_sheet_name,raw_sheet_id,raw_sheet_name,
   detail_sheet_id,detail_sheet_name,claim_token,source_revision,state,prepared_at)
   SELECT 'book',1,'old',2,'new',3,'new_raw',4,'new_detail','cutover',revision,'PREPARED','now' FROM stable_source_revision;
  INSERT INTO continuous_daily_pre_cutover_expenses VALUES('book','exp_candidate');
  ${cutoverReadySql('cutover')}
  UPDATE continuous_daily_cutovers SET state='ACTIVE',activated_at='now';
  DELETE FROM stable_workbook_claims;
  INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,attempt_count,updated_at,last_error)
   VALUES('fixture-job','EXPENSE','exp_candidate',1,'fixture-trace','REVIEW',1,'now','CONTINUOUS_PRE_CUTOVER_UNRECONCILED');
 `);
 return h;
}

const readJob=h=>({...h.sqlite.prepare("SELECT status,last_error,attempt_count,lease_token FROM sync_jobs WHERE job_id='fixture-job'").get()});
const count=(h,table)=>h.sqlite.prepare(`SELECT count(*) n FROM ${table}`).get().n;

test('historical recovery is closed without its exact profile and pins the live Worker',async()=>{
 const env={ADMIN_TOKEN:'fixture'.repeat(8),CF_VERSION_METADATA:{id:served}};
 const request=(version,method='POST')=>new Request(`https://fixture.invalid${path}`,{
  method,headers:{authorization:`Bearer ${env.ADMIN_TOKEN}`,'x-malipang-expected-worker-version':version},
  body:JSON.stringify({action:'PROBE',expenseId:'exp_candidate',scope:['exp_candidate'],externalWritersFenced:true,ownerSupervising:true})
 });
 const wrong=await handleAdmin(request('00000000-0000-4000-8000-000000000000'),env,{});
 assert.equal(wrong.status,409);
 assert.equal((await wrong.json()).error,'WORKER_VERSION_MISMATCH');
 const disabled=await handleAdmin(request(served),env,{});
 assert.equal(disabled.status,409);
 assert.deepEqual(await disabled.json(),{ok:false,outcome:'HELD',servedVersion:served});
});

test('changes between PROBE and ADMIT hold the source and leave the job untouched',async()=>{
 const h=await fixture(), old=evidence.historicalExpenseEvidenceDigest;
 try{
  let provider='1'.repeat(64);
  evidence.historicalExpenseEvidenceDigest=async()=>provider;
  const initial=readJob(h);
  const result=await operateHistoricalExpenseRecovery(h.env,body,served);
  assert.equal(result.outcome,'READY');
  assert.equal(count(h,'continuous_daily_source_admissions'),0);
  assert.deepEqual(readJob(h),initial);
  provider='2'.repeat(64);
  assert.deepEqual(await operateHistoricalExpenseRecovery(h.env,{...body,action:'ADMIT',proofDigest:result.proofDigest},served),{outcome:'HELD'});
  assert.deepEqual(readJob(h),initial);
  assert.equal(count(h,'stable_workbook_claims'),0);
 }finally{evidence.historicalExpenseEvidenceDigest=old;h.close();}
});

test('one authorized admission preserves the attempt and is safe to inspect and repeat',async()=>{
 const h=await fixture(),old=evidence.historicalExpenseEvidenceDigest;
 try{
  let reads=0;
  evidence.historicalExpenseEvidenceDigest=async()=>{reads++;return '1'.repeat(64);};
  const source=await readHeldPreCutoverExpenseSource(h.env,job,'fixture-job');
  assert.ok(source);
  assert.deepEqual(await chooseContinuousDailyCutover(h.env,job,source.digest),{status:'HOLD',reason:'PRE_CUTOVER_UNJOURNALED'});
  const result=await operateHistoricalExpenseRecovery(h.env,body,served);
  assert.equal(result.outcome,'READY');
  h.sqlite.exec(`INSERT INTO expense_events(expense_id,message_id,line_user_id,description,amount_satang,payment_key,source_wallet,category,transaction_date,status,created_at,version)
   VALUES('exp_unrelated','msg-unrelated','fixture-owner','Other expense',100,'transfer','SHOP_BANK','ingredients','2026-11-16','CONFIRMED','now',1)`);
  const request={...body,action:'ADMIT',proofDigest:result.proofDigest};
  assert.deepEqual(await operateHistoricalExpenseRecovery(h.env,request,served),{outcome:'ADMITTED'});
  assert.deepEqual(await operateHistoricalExpenseRecovery(h.env,request,served),{outcome:'ADMITTED'});
  assert.deepEqual(await operateHistoricalExpenseRecovery(h.env,{...request,action:'INSPECT'},served),{outcome:'ADMITTED'});
  assert.deepEqual(await operateHistoricalExpenseRecovery(h.env,{...request,action:'INSPECT',proofDigest:'2'.repeat(64)},served),{outcome:'ADMISSION_UNKNOWN'});
  assert.deepEqual(await operateHistoricalExpenseRecovery(h.env,{...request,proofDigest:'2'.repeat(64)},served),{outcome:'HELD'});
  assert.equal(reads,2);
  assert.deepEqual(readJob(h),{status:'PENDING',last_error:null,attempt_count:1,lease_token:null});
  assert.equal(count(h,'continuous_daily_source_admissions'),1);
  assert.equal(count(h,'admin_audit'),1);
  assert.equal(count(h,'stable_workbook_claims'),0);
  assert.deepEqual(h.queue,[]);
  assert.deepEqual(await chooseContinuousDailyCutover(h.env,job,source.digest),{status:'CONTINUOUS',sheet:'new',sheetId:2,historicalAdmission:true});
  assert.deepEqual(await chooseContinuousDailyCutover(h.env,job,'3'.repeat(64)),{status:'HOLD',reason:'PRE_CUTOVER_UNJOURNALED'});
 }finally{evidence.historicalExpenseEvidenceDigest=old;h.close();}
});

test('D1 transaction failure restores every guard and a lost commit ACK leaves an inspectable receipt',async()=>{
 const h=await fixture();
 try{
  const source=await readHeldPreCutoverExpenseSource(h.env,job,'fixture-job'),initial=readJob(h);
  const held={job_id:'fixture-job',trace_id:job.traceId,updated_at:'now'};
  assert.ok(source);
  const commit=()=>commitHistoricalExpenseAdmission(h.DB,'book',job,held,source,h.env.HISTORICAL_EXPENSE_RECOVERY_SHA256,'a'.repeat(64));
  h.DB.failAt=4;
  await assert.rejects(commit,/fixture batch failure/);
  assert.deepEqual(readJob(h),initial);
  assert.equal(count(h,'continuous_daily_source_admissions'),0);
  assert.equal(count(h,'stable_workbook_claims'),0);
  h.DB.failAt=null;
  h.DB.failAfterCommit=true;
  await assert.rejects(commit,/fixture crash after commit/);
  assert.deepEqual(await operateHistoricalExpenseRecovery(h.env,{...body,action:'INSPECT',proofDigest:'a'.repeat(64)},served),{outcome:'ADMITTED'});
  assert.equal(readJob(h).attempt_count,1);
  assert.equal(count(h,'stable_workbook_claims'),0);
 }finally{h.close();}
});

test('failed receipt read after commit reports uncertainty and can be inspected later',async()=>{
 const h=await fixture(),old=evidence.historicalExpenseEvidenceDigest,prepare=h.DB.prepare;
 try{
  evidence.historicalExpenseEvidenceDigest=async()=> '1'.repeat(64);
  const result=await operateHistoricalExpenseRecovery(h.env,body,served);
  assert.equal(result.outcome,'READY');
  h.DB.prepare=function(sql){
   const stmt=prepare.call(this,sql);
   if(sql.includes('SELECT a.provider_digest')&&count(h,'continuous_daily_source_admissions')===1)
    stmt.all=async()=>{throw Error('fixture receipt unavailable');};
   return stmt;
  };
  const request={...body,action:'ADMIT',proofDigest:result.proofDigest};
  assert.deepEqual(await operateHistoricalExpenseRecovery(h.env,request,served),{outcome:'ADMISSION_UNKNOWN'});
  assert.equal(readJob(h).status,'PENDING');
  assert.deepEqual(await operateHistoricalExpenseRecovery(h.env,{...request,action:'INSPECT'},served),{outcome:'ADMISSION_UNKNOWN'});
  h.DB.prepare=prepare;
  assert.deepEqual(await operateHistoricalExpenseRecovery(h.env,{...request,action:'INSPECT'},served),{outcome:'ADMITTED'});
  assert.equal(count(h,'admin_audit'),1);
 }finally{h.DB.prepare=prepare;evidence.historicalExpenseEvidenceDigest=old;h.close();}
});
