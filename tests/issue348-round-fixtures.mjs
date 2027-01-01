import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {releaseBFixture,claim,email,epoch,job,jobId,successorJobId,round,stamp,worker,workerdFixture} from './helpers/issue348-release-b-fixture.mjs';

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

export {
  assertCDailyReady,
  assertCDailyRetained,
  assertCDailyVerified,
  assertCDetailAdmission,
  assertCDetailContinued,
  assertCDetailLedgerRetained,
  assertCDetailPaused,
  assertCDetailProved,
  assertCDetailReadyRecorded,
  assertCPauseObserved,
  assertCRawAdmitted,
  assertCRawLedgerRetained,
  assertCRawPauseAttached,
  assertCRawReady,
  assertCRawVerified,
  assertCRecurringDetailHandoff,
  assertCRecurringDetailPaused,
  assertCRecurringDetailReady,
  assertFinalClosed,
  fenceDigest,
  fullDailyCarrierFixtures,
  intercept,
  interceptCDetailLedger,
  mockFinalAdmission,
  noticeClock,
  orderedSuccessorDetailIds,
  owner,
  paused,
  protectedCAdoptionFixtures,
  protectedCDailyFences,
  rawGrant,
  rawWorker,
  readyGrant,
  readyWorker,
  require,
  setup,
  setupCAfterB,
  setupCCompletedAdoption,
  setupCDaily,
  setupCDailyProof,
  setupCDailyReady,
  setupCDetailAdmission,
  setupCDetailContinuation,
  setupCDetailLedger,
  setupCDetailPause,
  setupCDetailProof,
  setupCDetailReady,
  setupCFinalAdmission,
  setupCPause,
  setupCRawAdmission,
  setupCRawLedger,
  setupCRawPause,
  setupCRawProof,
  setupCRawReady,
  setupCRecurringDetailHandoff,
  setupCRecurringDetailLedger,
  setupCRecurringDetailPause,
  setupCRecurringDetailReady,
  setupDetailAdmission,
  setupFinalClose,
  setupFinalPause,
  setupFinalProof,
  setupRawAdmission,
  setupRawLedger,
  setupRawPause,
  setupRawProof,
  setupRawReady,
  successorDetailItems,
  verifyMixedRoundReplay
};
