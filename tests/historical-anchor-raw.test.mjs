import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {expenseSqlite} from './helpers/expense-sqlite.mjs';
import {combinedLedgerSpillFormulas} from '../scripts/combined-ledger-report-formulas.mjs';

const require=createRequire(import.meta.url);
const {handleAdmin}=require('../dist/admin/handler.js');
const {failedDailyIncidentFingerprint}=require('../dist/admin/exact-daily-proof-evidence.js');
const {historicalDailySettlementDigest}=require('../dist/admin/exact-daily-settlement.js');
const {encodeAtomicDailyPayload}=require('../dist/sheets/atomic-daily-template.js');
const {dailyPayloadDigest}=require('../dist/sheets/continuous-daily-write-evidence.js');
const {ledgerCarrierFormulas,decodeLedgerCarrier,ledgerCarrierDisplay,rawCarrierHeaders}=require('../dist/sheets/atomic-expense-ledger-template.js');
const client=require('../dist/sheets/client.js'),exact=require('../dist/sheets/exact-range-read.js'),notice=require('../dist/sheets/stable-edit-notice.js');
const path='/admin/stable-sync/historical-anchor-raw',served='1e42751b-2005-4f4d-8d5d-06af2f6d942e';
const anchor='exp_fixture_anchor',job='fixture-job',trace='fixture-trace',failed='fixture-failed',book='book';
const transactionDate='2026-11-21',stamp='2026-11-21T00:00:00.000Z',failedAt='2026-11-21T00:00:00.080Z';
const token='fixture-daily-claim',marker='INSERT_'+'1'.repeat(32),beforeDigest='2'.repeat(64);
const daily='daily_copy',legacy='รายวัน',raw='raw_copy',detail='detail_copy',rawOld='V52_EXPENSE_RAW',detailOld='รายละเอียดการซื้อ';
const rawView='V52_EXPENSE_RAW_ALL',detailView='V52_PURCHASE_DETAIL_ALL',clean='97_EXPENSE_CLEAN';
const auditId='issue296:historical-daily:'+JSON.stringify([book,token]);
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const copy=v=>structuredClone(v);

async function fixture(){
  const h=expenseSqlite();
  Object.assign(h.env,{
    ADMIN_TOKEN:'fixture_admin_token_1234567890abcdef',APP_ENV:'production',RUNTIME_MODE:'production',CF_VERSION_METADATA:{id:served},
    GOOGLE_SPREADSHEET_ID:book,SHEET_EXPENSE_DAILY:legacy,SHEET_EXPENSE_RAW:rawOld,SHEET_PURCHASE_DETAILS:detailOld,
    CONTINUOUS_DAILY_SHEET:daily,CONTINUOUS_DAILY_SHEET_ID:'2',CONTINUOUS_RAW_SHEET:raw,CONTINUOUS_RAW_SHEET_ID:'3',
    CONTINUOUS_DETAIL_SHEET:detail,CONTINUOUS_DETAIL_SHEET_ID:'4',CONTINUOUS_DAILY_ENABLED:'true',
    STABLE_PHASE1_ENABLED:'true',STABLE_SHEETS_PACING_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',
    STABLE_RECOVERY_GATE_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true',MONTHLY_REPORT_OPERATOR_ENABLED:'false',
  });
  h.sqlite.exec(`
    UPDATE stable_sync_cutover SET state='ACTIVE',activated_at='now';
    INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,created_at,updated_at)
      VALUES('book','cutover','HELD','now','now');
    INSERT INTO continuous_daily_cutovers(spreadsheet_id,legacy_sheet_id,legacy_sheet_name,continuous_sheet_id,continuous_sheet_name,raw_sheet_id,raw_sheet_name,detail_sheet_id,detail_sheet_name,claim_token,source_revision,state,prepared_at)
      SELECT 'book',1,'รายวัน',2,'daily_copy',3,'raw_copy',4,'detail_copy','cutover',revision,'PREPARED','now' FROM stable_source_revision;
  `);
  const views=[
    {sheetId:3,title:raw,kind:'LEDGER'},{sheetId:4,title:detail,kind:'LEDGER'},
    {sheetId:7,title:rawView,kind:'VIEW'},{sheetId:8,title:detailView,kind:'VIEW'},
  ];
  const reportFormula='=SUM(1)';
  const reports=[{sheetId:9,sheetName:clean,row:2,column:1,after:createHash('sha256').update(reportFormula).digest('hex')}];
  const manifest=h.sqlite.prepare("INSERT INTO continuous_report_cutover_attempts(spreadsheet_id,stage,operation_token,manifest_digest,manifest_json,cell_count,state,created_at,updated_at) VALUES('book',?,'cutover',?,?,?,'IN_FLIGHT','now','now')");
  for(const [stage,entries] of [['VIEWS',views],['DAILY_J',[{}]],['REPORTS',reports]]){
    manifest.run(stage,hash(entries),JSON.stringify(entries),entries.length);
    h.sqlite.prepare("UPDATE continuous_report_cutover_attempts SET state='VERIFIED' WHERE stage=?").run(stage);
  }
  h.sqlite.exec("UPDATE continuous_daily_cutovers SET state='ACTIVE',activated_at='now'; DELETE FROM stable_workbook_claims");
  const expense=h.sqlite.prepare("INSERT INTO expense_events(expense_id,message_id,line_user_id,description,amount_satang,payment_key,source_wallet,category,transaction_date,status,created_at,version) VALUES(?,?,'fixture-user','Fixture expense',123,'transfer','SHOP_BANK','ingredients',?,'CONFIRMED',?,1)");
  expense.run(anchor,'fixture-msg',transactionDate,stamp);
  expense.run('exp_fixture_pilot','fixture-pilot-msg','2026-11-22',stamp);
  const {serial_source_namespace:_draftOnly,...source}=h.sqlite.prepare("SELECT * FROM expense_events WHERE expense_id=?").get(anchor);
  const sourceDigest=hash({expense:source,links:[],documents:[],items:[]});
  const failedPayload=JSON.stringify({kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:anchor,entityVersion:1,traceId:trace});
  h.sqlite.prepare("INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,attempt_count,last_error,updated_at) VALUES(?,'EXPENSE',?,1,?,'REVIEW',1,'STABLE_SYNC_REVIEW',?)").run(job,anchor,trace,stamp);
  h.sqlite.prepare("INSERT INTO failed_jobs(id,queue_name,trace_id,job_key,payload_json,error,attempt_count,status,created_at,updated_at) VALUES(?,'malipang-jobs',?,?,?,'Error: STABLE_JOB_HOLD_UNCERTAIN',1,'OPEN',?,?)").run(failed,trace,'EXPENSE:'+anchor+':1',failedPayload,failedAt,failedAt);
  const payload=encodeAtomicDailyPayload({expenseId:anchor,postingYear:2026,postingMonth:11,postingDay:21,
    description:'Fixture expense',amountColumn:'F',amountSatang:123,category:'ingredients',wallet:'บัญชีร้าน',operationMarker:marker});
  const dailyRow=Array(29).fill(null),dailyEffective=Array(29).fill(null),key='MALIPANG_EXPENSE:'+anchor;
  dailyRow[23]='=fixtureDailyId()';dailyRow[24]=payload;
  Object.assign(dailyEffective,{0:2026,1:11,2:21,3:'Fixture expense',5:1.23,21:'ingredients',22:'บัญชีร้าน',23:key,24:payload});
  const preimage=hash(dailyRow),payloadDigest=await dailyPayloadDigest(payload);
  h.sqlite.prepare("INSERT INTO stable_projection_writes VALUES(?,'EXPENSE',?,'DAILY',2,?,1,?,?,'IN_FLIGHT',?)").run(book,anchor,daily,sourceDigest,token,stamp);
  h.sqlite.prepare("INSERT INTO atomic_daily_marker_reservations VALUES(?,2,?,?,1,?,?)").run(book,marker,anchor,token,stamp);
  h.sqlite.prepare("INSERT INTO continuous_daily_write_evidence VALUES(?,?,2,?,1,?,?,?,5,6,29,?,?,?)").run(book,anchor,daily,sourceDigest,token,marker,beforeDigest,payloadDigest,stamp);
  h.sqlite.exec("UPDATE stable_projection_writes SET state='VERIFIED' WHERE projection='DAILY'");
  h.sqlite.prepare("INSERT INTO stable_expense_projection_preimages VALUES(?,'EXPENSE',?,'DAILY',2,?,1,?,29,?,?)").run(book,anchor,daily,sourceDigest,preimage,stamp);
  const historicalRevision=1,oldNotice='2026-11-21 07:00:00',oldIdentity='fixture-notice';
  const incident=await failedDailyIncidentFingerprint({
    spreadsheet_id:book,claim_token:token,job_id:job,entity_id:anchor,source_version:1,source_revision:historicalRevision,
    source_digest:sourceDigest,sheet_id:2,sheet_name:daily,marker,target_row:5,before_rows:6,before_columns:29,
    before_digest:beforeDigest,payload_digest:payloadDigest,notice_stamp:oldNotice,notice_identity:oldIdentity,trace_id:trace,
    projection_state:'VERIFIED',failed_id:failed,failed_queue:'malipang-jobs',failed_trace:trace,failed_key:'EXPENSE:'+anchor+':1',
    failed_payload:failedPayload,failed_error:'Error: STABLE_JOB_HOLD_UNCERTAIN',failed_attempts:1,failed_created:failedAt,
    failed_updated:failedAt,failed_resolved:null
  });
  const oldReceipt='3'.repeat(64),settlement=await historicalDailySettlementDigest(incident,oldReceipt,preimage);
  const audit=h.sqlite.prepare("INSERT INTO admin_audit(id,action,entity_key,reason,before_json,after_json,created_at) VALUES(?,?,?,?,?,?,?)");
  const auditAfter=JSON.stringify([oldReceipt,settlement,preimage]);
  audit.run(auditId,'ISSUE296_HISTORICAL_DAILY_SETTLED',anchor,'APPROVED_HISTORICAL_DAILY_RECEIPT',null,auditAfter,stamp);
  const parkedBefore=JSON.stringify({book,oldToken:token,job,failed,failedUpdated:failedAt,
    stamp:oldNotice,identity:oldIdentity,style:'4'.repeat(64),revision:historicalRevision,preimage,historicalSettlementDigest:settlement});
  const epoch='normal_pilot296_fixture',pilotJob='fixture-pilot-job',parkedAfter=JSON.stringify({version:served,epoch,token:'fixture-pilot-token'});
  audit.run('issue296:parked:'+token,'ISSUE296_PAUSED_NOTICE_HANDOVER',pilotJob,incident,parkedBefore,parkedAfter,stamp);
  const admissionTrigger=h.sqlite.prepare("SELECT sql FROM sqlite_master WHERE name='continuous_normal_recovery_insert'").get().sql;
  // Seed a completed historical pilot without replaying the unrelated cutover canary.
  h.sqlite.exec('DROP TRIGGER continuous_normal_recovery_insert');
  h.sqlite.prepare("INSERT INTO stable_recovery_epochs VALUES(?,?,'COMPLETE','EXPENSE','exp_fixture_pilot',1,?,?)").run(epoch,book,stamp,stamp);
  h.sqlite.prepare('INSERT INTO continuous_normal_recovery_admissions VALUES(?,?,?,1,?)').run(epoch,book,'exp_fixture_pilot',stamp);
  h.sqlite.exec(admissionTrigger);
  h.sqlite.prepare("INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,attempt_count,updated_at) VALUES(?,'EXPENSE','exp_fixture_pilot',1,'fixture-pilot-trace','COMPLETED',1,?)").run(pilotJob,stamp);
  const fingerprint=hash(['issue296-historical-anchor-raw-v1',book,auditId,anchor,incident,oldReceipt,settlement,preimage]);
  h.env.ISSUE296_HISTORICAL_ANCHOR_RAW_SHA256=fingerprint;

  const props=[
    [1,legacy,6,29],[2,daily,7,29],[3,raw,4,26],[4,detail,4,26],[5,rawOld,4,18],[6,detailOld,4,20],
    [7,rawView,12,18],[8,detailView,12,20],[9,clean,4500,8]
  ].map(([sheetId,title,rowCount,columnCount])=>({sheetId,title,rowCount,columnCount}));
  const combined=combinedLedgerSpillFormulas({rawNew:raw,detailNew:detail,rawCombined:rawView,detailCombined:detailView,rawOldRows:4,rawNewRows:4,detailOldRows:4,detailNewRows:4});
  const reportHeader=['Date','Expense_ID / Legacy row','Description','Amount','Wallet','Category','Source','Sales_Addback_Basis'];
  const f={ [daily]:[[],[],[],[],dailyRow], [legacy]:[], [raw]:[[...rawCarrierHeaders,'Sales_Addback_Basis']],
    [detail]:[['Purchase_Item_ID','Expense_ID']], [rawOld]:[['Expense_ID']], [detailOld]:[['Purchase_Item_ID','Expense_ID']],
    [rawView]:[[combined.raw]], [detailView]:[[combined.detail]], [clean]:[reportHeader,[reportFormula]] };
  const e={ ...copy(f),[daily]:[[],[],[],[],dailyEffective], [rawView]:[['Expense_ID']], [detailView]:[['Purchase_Item_ID','Expense_ID']], [clean]:[reportHeader] };
  for(let row=2;row<=4;row++){
    const empty='MPL1_EMPTY_'+row+'_'+String(row).repeat(32);
    f[raw].push(Array(26).fill(null));e[raw].push(Array(26).fill(null));
    Object.assign(f[raw][row-1],ledgerCarrierFormulas('EXPENSE_RAW',row));
    f[raw][row-1][25]=e[raw][row-1][25]=empty;
  }
  const column=a=>[...a].reduce((v,c)=>v*26+c.charCodeAt(0)-64,0);
  const getRows=(map,ranges)=>ranges.map(range=>{
    const [name,cells]=range.split('!');
    const match=/^([A-Z]+)([0-9]+)(?::([A-Z]+)([0-9]+))?$/.exec(cells);
    const table=map[name.replace(/^'|'$/g,'')];
    assert.ok(table,range);assert.ok(match,range);
    return copy(table.slice(Number(match[2])-1,Number(match[4]??match[2])).map(row=>row.slice(column(match[1])-1,column(match[3]??match[1]))));
  });
  let rawPosts=0,pausePosts=0,readyPosts=0,mode='ok',pausing=false,beforePost=()=>{};
  const queries=[],prepare=h.DB.prepare;
  h.DB.prepare=function(sql){
    const statement=prepare.call(this,sql),bind=statement.bind,query={sql,bindings:0};
    queries.push(query);
    statement.bind=function(...args){query.bindings=args.length;return bind.apply(this,args);};
    return statement;
  };
  const old={
    getSpreadsheetSheetProperties:client.getSpreadsheetSheetProperties,getSheetGridInfo:client.getSheetGridInfo,
    batchGetSheetFormulaValues:client.batchGetSheetFormulaValues,batchGetSheetEffectiveSerialValues:client.batchGetSheetEffectiveSerialValues,
    batchUpdateSpreadsheetWithReply:client.batchUpdateSpreadsheetWithReply,exact:exact.batchGetExactSheetValues,
    begin:notice.beginStableNotice,end:notice.endStableNotice,paused:notice.readStablePausedNotice,ready:notice.stableNoticeReady,readyPostimage:notice.readStableNoticePostimage
  };
  client.getSpreadsheetSheetProperties=async()=>copy(props);
  client.getSheetGridInfo=async(_env,name)=>{const {title,...meta}=props.find(p=>p.title===name);return meta;};
  client.batchGetSheetFormulaValues=async(_env,ranges)=>getRows(f,ranges);
  client.batchGetSheetEffectiveSerialValues=async(_env,ranges)=>getRows(e,ranges);
  exact.batchGetExactSheetValues=async(_env,ranges,which)=>getRows(which==='FORMULA'?f:e,ranges);
  notice.stableNoticeReady=async()=>!pausing;
  const pauseStamp='2026-11-30 23:41:00';
  notice.beginStableNotice=async(_env,claim,_wait,fence,_bounded,_budget,_retry,authorize)=>{
    if(mode==='pause-read-failed')throw Error('fixture ready preimage read failed');
    await fence?.();
    await authorize({beforeDigest:'6'.repeat(64),postimageDigest:'7'.repeat(64),stamp:pauseStamp,identity:'paused-identity'});
    pausePosts++;
    if(mode==='pause-ack-lost-absent')throw Error('fixture pause ACK lost before apply');
    pausing=true;
    if(mode==='pause-ack-lost')throw Error('fixture pause ACK lost after apply');
    h.sqlite.prepare("UPDATE stable_workbook_claims SET notice_stamp=?,notice_identity='paused-identity' WHERE operation_token=?").run(pauseStamp,claim);
  };
  notice.readStablePausedNotice=async()=>pausing?{stamp:pauseStamp,identity:'paused-identity'}:null;
  notice.endStableNotice=async(_env,_claim,_bounded,fence,_style,_capture,authorize)=>{
    await fence?.();
    if(mode==='ready-read-failed')throw Error('fixture paused preimage read failed');
    await authorize('5'.repeat(64));
    readyPosts++;pausing=false;
    if(mode==='ready-ack-lost')throw Error('fixture ready ACK lost');
    return {postimageDigest:'5'.repeat(64),observedAt:stamp};
  };
  notice.readStableNoticePostimage=async()=>pausing?'7'.repeat(64):readyPosts?'5'.repeat(64):'6'.repeat(64);
  const showRaw=change=>{
    const row=change.range.startRowIndex;
    f[raw][row][25]=e[raw][row][25]=change.replacement;
    ledgerCarrierDisplay(decodeLedgerCarrier(change.replacement)).forEach((value,c)=>e[raw][row][c]=value);
    e[rawView][1]=[anchor];
    const day=(Date.UTC(2026,10,21)-Date.UTC(1899,11,30))/86400000;
    e[clean][1]=[day,anchor,'Fixture expense',1.23,'SHOP_BANK','ingredients','V52_CONFIRMED',''];
  };
  const sendRaw=requests=>{
    assert.equal(requests.length,1);
    const change=requests[0].findReplace;
    assert.deepEqual(change.range,{sheetId:3,startRowIndex:1,endRowIndex:2,startColumnIndex:25,endColumnIndex:26});
    assert.equal(change.matchEntireCell,true);
    assert.equal(change.includeFormulas,false);
    assert.equal(f[raw][1][25],change.find);
    rawPosts++;
    if(mode!=='ack-lost-absent')showRaw(change);
    if(mode!=='ok')throw TypeError('fixture lost Google response');
    return {replies:[{findReplace:{valuesChanged:1,occurrencesChanged:1}}]};
  };
  client.batchUpdateSpreadsheetWithReply=async(_env,requests,fence)=>{
    await beforePost();
    await fence();
    return sendRaw(requests);
  };
  const originalFetch=globalThis.fetch;
  async function useGoogleHttpBindings(){
    const {exact:exactOld,begin,end,paused,ready,readyPostimage,...clientOld}=old;
    Object.assign(client,clientOld);exact.batchGetExactSheetValues=exactOld;
    Object.assign(notice,{beginStableNotice:(env,claim,_wait,...args)=>begin(env,claim,async()=>{},...args),
      endStableNotice:end,readStablePausedNotice:paused,stableNoticeReady:ready,readStableNoticePostimage:readyPostimage});
    const keys=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:1024,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
    const der=Buffer.from(await crypto.subtle.exportKey('pkcs8',keys.privateKey)).toString('base64');
    h.env.GOOGLE_SERVICE_ACCOUNT_EMAIL='anchor-fixture@example.invalid';
    h.env.GOOGLE_PRIVATE_KEY_BASE64=Buffer.from('-----BEGIN PRIVATE KEY-----\n'+der+'\n-----END PRIVATE KEY-----').toString('base64');
    const requests=[],sheets=props.map(({sheetId,title,rowCount,columnCount})=>({properties:{sheetId,title,gridProperties:{rowCount,columnCount,frozenRowCount:1}}}));
    const names=['MLP_DAILY_STATUS','MLP_DAILY_STATUS_TIME'];
    const namedRanges=names.map((name,i)=>({name,namedRangeId:'fixture-range-'+i,
      range:{sheetId:1,startRowIndex:0,endRowIndex:1,startColumnIndex:i+1,endColumnIndex:i+2}}));
    let noticeValues=['พร้อมแก้ไข','previous-stamp'];
    globalThis.fetch=async(input,init={})=>{
      const url=new URL(String(input)),method=init.method??'GET';
      requests.push({host:url.hostname,method});
      if(url.hostname==='oauth2.googleapis.com')return Response.json({access_token:'fixture-token',expires_in:3600});
      assert.equal(url.hostname,'sheets.googleapis.com');
      if(method==='POST'){
        const body=JSON.parse(init.body);
        if(url.pathname.endsWith('/values:batchUpdate')){
          assert.deepEqual(body.data.map(x=>x.range),names);
          noticeValues=body.data.map(x=>x.values[0][0]);
          if(noticeValues[0]==='พักแก้ไฟล์')pausePosts++;
          else readyPosts++;
          return Response.json({});
        }
        return Response.json(sendRaw(body.requests));
      }
      if(url.pathname.endsWith('/values:batchGet')){
        const ranges=url.searchParams.getAll('ranges');
        const values=getRows(url.searchParams.get('valueRenderOption')==='FORMULA'?f:e,ranges);
        return Response.json({spreadsheetId:book,valueRanges:ranges.map((range,i)=>({range,majorDimension:'ROWS',values:values[i]}))});
      }
      const selected=sheets.map(sheet=>({...sheet}));
      if(url.searchParams.getAll('ranges').some(name=>names.includes(name))){
        selected[0].data=noticeValues.map((value,i)=>({startRow:0,startColumn:i+1,rowData:[{values:[{userEnteredValue:{stringValue:value}}]}]}));
      }
      return Response.json({spreadsheetId:book,sheets:selected,namedRanges});
    };
    return requests;
  }
  const request=async(action,proofDigest,override={},version=served,authorize=true)=>{
    const body={action,fingerprint,externalWritersFenced:true,ownerSupervising:true,...proofDigest?{proofDigest}:{},...override};
    const res=await handleAdmin(new Request('https://fixture.invalid'+path,{method:'POST',
      headers:{authorization:authorize?'Bearer '+h.env.ADMIN_TOKEN:'Bearer invalid','x-malipang-expected-worker-version':version},body:JSON.stringify(body)}),h.env,{});
    if(!res.headers.get('content-type')?.includes('application/json'))return {status:res.status};
    return {status:res.status,...await res.json()};
  };
  return {...h,request,f,e,props,fingerprint,sourceDigest,queries,useGoogleHttpBindings,mode:value=>{mode=value;},beforePost:fn=>{beforePost=fn;},
    counts:()=>[pausePosts,rawPosts,readyPosts],
    close(){
      globalThis.fetch=originalFetch;
      const {exact:exactOld,begin,end,paused,ready,readyPostimage,...clientOld}=old;
      Object.assign(client,clientOld);exact.batchGetExactSheetValues=exactOld;
      Object.assign(notice,{beginStableNotice:begin,endStableNotice:end,readStablePausedNotice:paused,stableNoticeReady:ready,readStableNoticePostimage:readyPostimage});
      h.close();
    }
  };
}

function original(h){
  return [
    h.sqlite.prepare('SELECT * FROM sync_jobs WHERE job_id=?').get(job),
    h.sqlite.prepare('SELECT * FROM failed_jobs WHERE id=?').get(failed),
    h.sqlite.prepare('SELECT * FROM expense_events WHERE expense_id=?').get(anchor),
    h.sqlite.prepare("SELECT * FROM stable_projection_writes WHERE projection='DAILY'").get(),
    h.sqlite.prepare('SELECT * FROM admin_audit WHERE id=?').get(auditId),
    h.sqlite.prepare('SELECT * FROM stable_recovery_epochs').all(),
  ];
}
const count=(h,table)=>h.sqlite.prepare('SELECT count(*) n FROM '+table).get().n;

test('historical anchor RAW requires its own pin, admin, exact Worker and the preserved failure timestamp',async()=>{
  const h=await fixture();
  try{
    assert.equal((await h.request('PROBE',undefined,{},served,false)).status,401);
    assert.equal((await h.request('PROBE',undefined,{},'2281ae59-8cbf-4a70-976e-82c3836f895e')).error,'WORKER_VERSION_MISMATCH');
    assert.equal((await h.request('PROBE',undefined,{fingerprint:'c'.repeat(64)})).outcome,'HELD');
    assert.equal((await h.request('PROBE',undefined,{externalWritersFenced:false})).outcome,'HELD');
    const ready=await h.request('PROBE');
    assert.equal(ready.outcome,'READY');
    assert.match(ready.proofDigest,/^[0-9a-f]{64}$/);
    assert.equal(count(h,'stable_workbook_claims'),0);
    assert.equal(count(h,'admin_audit'),2);
    assert.deepEqual(h.counts(),[0,0,0]);
    h.sqlite.prepare("UPDATE failed_jobs SET updated_at='changed' WHERE id=?").run(failed);
    assert.equal((await h.request('PROBE')).outcome,'HELD');
    assert.equal((await h.request('MIRROR',ready.proofDigest)).outcome,'HELD');
    assert.deepEqual(h.counts(),[0,0,0]);
  }finally{h.close();}
});

test('observed RAW or DETAIL and competing operations veto the one-shot report write',async()=>{
  const h=await fixture();
  try{
    const preflight=await h.request('PROBE');
    assert.equal(preflight.outcome,'READY');
    h.e[rawOld][1]=[anchor];
    assert.equal((await h.request('MIRROR',preflight.proofDigest)).outcome,'HELD');
    h.e[rawOld].pop();
    h.f[detail][1]=['item_extra',anchor];
    assert.equal((await h.request('MIRROR',preflight.proofDigest)).outcome,'HELD');
    h.f[detail].pop();
    h.sqlite.exec("INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,created_at,updated_at) VALUES('book','someone-else','HELD','now','now')");
    assert.equal((await h.request('MIRROR',preflight.proofDigest)).outcome,'HELD');
    assert.deepEqual(h.counts(),[0,0,0]);
  }finally{h.close();}
});

test('one conditional RAW replaces only its empty carrier, verifies the clean report, and preserves the original chain',async()=>{
  const h=await fixture();
  try{
    const before=original(h);
    h.env.HISTORICAL_EXPENSE_RECOVERY_SHA256='c'.repeat(64);
    h.env.PRE_DISPATCH_DAILY_INCIDENT_SHA256='d'.repeat(64);
    const {outcome,proofDigest}=await h.request('PROBE');
    assert.equal(outcome,'READY');
    assert.equal((await h.request('MIRROR',proofDigest)).outcome,'RAW_SENT');
    assert.equal((await h.request('INSPECT',proofDigest)).outcome,'DISPATCHED');
    assert.equal((await h.request('VERIFY',proofDigest)).outcome,'VERIFIED');
    assert.equal((await h.request('INSPECT',proofDigest)).outcome,'VERIFIED');
    assert.equal((await h.request('MIRROR',proofDigest)).outcome,'VERIFIED');
    assert.deepEqual(h.counts(),[1,1,1]);
    assert.ok(Math.max(...h.queries.map(q=>q.bindings))<=100,'all statements fit the D1 bound-parameter limit');
    const anchorStatements=[...new Set(h.queries.map(q=>q.sql).filter(sql=>sql.includes('issue296:parked:')))];
    const checked=spawnSync('python3',[fileURLToPath(new URL('./helpers/sqlite-expression-limit.py',import.meta.url))],
      {input:JSON.stringify(anchorStatements),encoding:'utf8'});
    assert.equal(checked.status,0,checked.stderr);
    assert.equal(count(h,'stable_workbook_claims'),0);
    assert.equal(h.sqlite.prepare("SELECT state FROM stable_projection_writes WHERE projection='EXPENSE_RAW'").get().state,'VERIFIED');
    assert.equal(h.sqlite.prepare("SELECT count(*) n FROM stable_expense_projection_preimages WHERE projection='EXPENSE_RAW'").get().n,1);
    assert.equal(h.sqlite.prepare("SELECT count(*) n FROM stable_projection_writes WHERE projection='DETAIL'").get().n,0);
    assert.deepEqual(original(h),before);
    assert.deepEqual(h.queue,[]);
    const receipt=h.sqlite.prepare("SELECT id FROM admin_audit WHERE action='ISSUE296_HISTORICAL_ANCHOR_RAW_VERIFIED'").get();
    assert.throws(()=>h.sqlite.prepare('DELETE FROM admin_audit WHERE id=?').run(receipt.id),/immutable/);
  }finally{h.close();}
});

test('the final RAW dispatch rechecks the independent daily and report evidence before sending',async()=>{
  const h=await fixture();
  try{
    const {proofDigest}=await h.request('PROBE');
    h.beforePost(()=>{h.e[daily][4][23]='changed';});
    await h.request('MIRROR',proofDigest);
    assert.equal((await h.request('INSPECT',proofDigest)).outcome,'PAUSE_DISPATCHED');
    assert.equal(count(h,'continuous_ledger_write_evidence'),0);
    assert.equal((await h.request('VERIFY',proofDigest)).outcome,'ABORTED');
    assert.equal((await h.request('INSPECT',proofDigest)).outcome,'ABORTED');
    assert.equal(count(h,'stable_workbook_claims'),0);
    assert.deepEqual(h.counts(),[1,0,1]);
  }finally{h.close();}
});

for(const mode of ['ack-lost-present','ack-lost-absent'])test('a lost RAW ACK preserves the dispatch receipt and cannot cause another POST ('+mode+')',async()=>{
  const h=await fixture();
  try{
    const before=original(h),{proofDigest}=await h.request('PROBE');
    h.mode(mode);
    assert.equal((await h.request('MIRROR',proofDigest)).outcome,'DISPATCH_UNKNOWN');
    assert.equal((await h.request('INSPECT',proofDigest)).outcome,'DISPATCHED');
    assert.equal((await h.request('MIRROR',proofDigest)).outcome,'DISPATCHED');
    if(mode==='ack-lost-present'){
      h.e[clean][1][6]='legacy';
      assert.equal((await h.request('VERIFY',proofDigest)).outcome,'HELD');
      h.e[clean][1][6]='V52_CONFIRMED';
      assert.equal((await h.request('VERIFY',proofDigest)).outcome,'VERIFIED');
    }else assert.equal((await h.request('VERIFY',proofDigest)).outcome,'HELD');
    assert.equal(h.counts()[1],1);
    assert.deepEqual(original(h),before);
  }finally{h.close();}
});

test('the atomic dispatch guard detects a historic failed-row edit immediately before the RAW POST',async()=>{
  const h=await fixture();
  try{
    const {proofDigest}=await h.request('PROBE');
    h.beforePost(()=>h.sqlite.prepare("UPDATE failed_jobs SET updated_at='changed' WHERE id=?").run(failed));
    assert.equal((await h.request('MIRROR',proofDigest)).outcome,'HELD');
    assert.equal((await h.request('VERIFY',proofDigest)).outcome,'ABORTED');
    assert.equal(count(h,'stable_workbook_claims'),0);
    assert.deepEqual(h.counts(),[1,0,1]);
  }finally{h.close();}
});

test('concurrent requests cannot acquire two report-only reservations',async()=>{
  const h=await fixture();
  try{
    const {proofDigest}=await h.request('PROBE');
    const result=await Promise.all([h.request('MIRROR',proofDigest),h.request('MIRROR',proofDigest)]);
    assert.equal(result.filter(x=>x.outcome==='RAW_SENT').length,1);
    assert.deepEqual(h.counts(),[1,1,0]);
    assert.equal(count(h,'stable_workbook_claims'),1);
  }finally{h.close();}
});

test('a lost READY notice ACK releases only from its positive postimage without resending',async()=>{
  const h=await fixture();
  try{
    const {proofDigest}=await h.request('PROBE');
    assert.equal((await h.request('MIRROR',proofDigest)).outcome,'RAW_SENT');
    h.mode('ready-ack-lost');
    assert.equal((await h.request('VERIFY',proofDigest)).outcome,'HELD');
    assert.equal((await h.request('INSPECT',proofDigest)).outcome,'NOTICE_DISPATCHED');
    assert.equal(count(h,'stable_workbook_claims'),1);
    assert.equal((await h.request('VERIFY',proofDigest)).outcome,'VERIFIED');
    assert.equal(count(h,'stable_workbook_claims'),0);
    assert.deepEqual(h.counts(),[1,1,1]);
  }finally{h.close();}
});

for(const [mode,stage,posts] of [
  ['pause-read-failed','RESERVED',[0,0,0]],
  ['pause-ack-lost-absent','PAUSE_DISPATCHED',[1,0,0]],
  ['pause-ack-lost','PAUSE_DISPATCHED',[1,0,1]],
])test('no-RAW release proves the PAUSE outcome without sending RAW ('+mode+')',async()=>{
  const h=await fixture(),realTime=Date.now;
  try{
    const {proofDigest}=await h.request('PROBE');
    h.mode(mode);
    assert.equal((await h.request('MIRROR',proofDigest)).outcome,'HELD');
    assert.equal((await h.request('INSPECT',proofDigest)).outcome,stage);
    if(mode==='pause-ack-lost-absent'){
      assert.equal((await h.request('VERIFY',proofDigest)).outcome,'HELD');
      assert.equal(count(h,'stable_workbook_claims'),1);
      Date.now=()=>realTime()+245_000;
    }
    assert.equal((await h.request('VERIFY',proofDigest)).outcome,'ABORTED');
    assert.equal((await h.request('MIRROR',proofDigest)).outcome,'ABORTED');
    assert.equal(count(h,'stable_workbook_claims'),0);
    assert.equal(count(h,'continuous_ledger_write_evidence'),0);
    assert.deepEqual(h.counts(),posts);
  }finally{Date.now=realTime;h.close();}
});

test('retrying a pre-READY read failure uses only the unspent notice permit',async()=>{
  const h=await fixture();
  try{
    const {proofDigest}=await h.request('PROBE');
    assert.equal((await h.request('MIRROR',proofDigest)).outcome,'RAW_SENT');
    h.mode('ready-read-failed');
    assert.equal((await h.request('VERIFY',proofDigest)).outcome,'HELD');
    assert.equal((await h.request('INSPECT',proofDigest)).outcome,'RAW_VERIFIED');
    h.mode('ok');
    assert.equal((await h.request('VERIFY',proofDigest)).outcome,'VERIFIED');
    assert.deepEqual(h.counts(),[1,1,1]);
  }finally{h.close();}
});


test('real client calls stay below both Google request and D1 statement limits',async()=>{
  const h=await fixture();
  try{
    const {proofDigest}=await h.request('PROBE');
    const calls=await h.useGoogleHttpBindings();
    let beforeQueries=h.queries.length;
    assert.equal((await h.request('MIRROR',proofDigest)).outcome,'RAW_SENT');
    assert.equal(calls.length,35,'cold OAuth and every Sheets request for MIRROR');
    assert.equal(calls.filter(r=>r.host==='oauth2.googleapis.com').length,1);
    assert.ok(h.queries.length-beforeQueries<=43,'D1 statements in MIRROR');
    const mirrorCalls=calls.length;
    beforeQueries=h.queries.length;
    assert.equal((await h.request('VERIFY',proofDigest)).outcome,'VERIFIED');
    assert.equal(calls.length-mirrorCalls,16,'warm OAuth and every Sheets request for VERIFY');
    assert.ok(h.queries.length-beforeQueries<=34,'D1 statements in VERIFY');
  }finally{h.close();}
});
