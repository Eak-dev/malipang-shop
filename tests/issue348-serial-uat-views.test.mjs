import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {combinedLedgerSpillFormulas} from '../scripts/combined-ledger-report-formulas.mjs';
import {runSerialUatIdentity} from '../scripts/issue348-serial-uat-runner.mjs';
import {buildSerialUatFixture} from '../scripts/issue348-serial-uat-plan.mjs';
import {expenseSqlite} from './helpers/expense-sqlite.mjs';
import {DRAFT_DIR,migrationFiles,releaseSchemaOnly} from './helpers/migration-files.mjs';
import {preparedReportSnapshots} from './helpers/report-cutover-preimages.mjs';

const require=createRequire(import.meta.url);
const bootstrap=require('../dist/sheets/report-view-bootstrap.js');
const client=require('../dist/sheets/client.js');
const exactRead=require('../dist/sheets/exact-range-read.js');
const googleAuth=require('../dist/sheets/google-auth.js');
const {ReviewRequestBudget}=require('../dist/sheets/review-request-budget.js');
const notice=require('../dist/sheets/stable-edit-notice.js');
const worker=require('../dist/uat/issue348-serial-uat.js').default;
const cutoverController=require('../dist/sheets/report-cutover-controller.js');
const insertDaily=require('../dist/sheets/insert-daily-writer.js');
const {planReportCutover}=require('../dist/sheets/report-cutover-executor.js');
const {continuousDailyHelperFormulas}=require('../dist/sheets/continuous-daily-plan.js');
const {ledgerCarrierBootstrapRequests,ledgerCarrierFormulas,rawCarrierHeaders,detailCarrierHeaders}=
  require('../dist/sheets/atomic-expense-ledger-template.js');
const sha=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const marker=(row,n)=>`MPL1_EMPTY_${row}_${n.toString(16).padStart(32,'0')}`;

function preparedWorkbook(){
  const targets=[
    {sheetId:10,title:'RAW',rowCount:1000,columnCount:26},
    {sheetId:11,title:'DETAIL',rowCount:1000,columnCount:26},
    {sheetId:12,title:'V52_EXPENSE_RAW_ALL',rowCount:9999,columnCount:18},
    {sheetId:13,title:'V52_PURCHASE_DETAIL_ALL',rowCount:9999,columnCount:20},
  ];
  const rawHeaders=[...rawCarrierHeaders,'Sales_Addback_Basis'];
  const ledger=(projection,headers,offset)=>{
    const formula=[headers.slice()],effective=[headers.slice()],markers=[];
    for(let row=2;row<=1000;row++){
      const f=Array(26).fill(''),e=Array(26).fill(''),empty=marker(row,offset+row);
      for(const [column,value] of Object.entries(ledgerCarrierFormulas(projection,row)))f[column]=value;
      f[25]=empty;e[25]=empty;markers.push(empty);formula.push(f);effective.push(e);
    }
    return{formula,effective,markers};
  };
  const raw=ledger('EXPENSE_RAW',rawHeaders,0),detail=ledger('DETAIL',detailCarrierHeaders,1000);
  const views=combinedLedgerSpillFormulas({rawNew:'RAW',detailNew:'DETAIL',rawCombined:targets[2].title,
    detailCombined:targets[3].title,rawOldRows:1000,detailOldRows:1000,rawNewRows:1000,detailNewRows:1000});
  return {
    readback:{targets,legacyRawRows:1000,legacyDetailRows:1000,
      formula:[raw.formula,detail.formula,[[views.raw.replaceAll("'RAW'",'RAW')]],[[views.detail.replaceAll("'DETAIL'",'DETAIL')]]],
      effective:[raw.effective,detail.effective,[rawHeaders.slice()],[detailCarrierHeaders.slice()]]},
    expectedDigests:[sha(ledgerCarrierBootstrapRequests('EXPENSE_RAW',10,'RAW',1000,raw.markers)),
      sha(ledgerCarrierBootstrapRequests('DETAIL',11,'DETAIL',1000,detail.markers)),sha(views.raw),sha(views.detail)],
  };
}

test('prepared UAT VIEWS evidence binds the observed complete ledgers and views to their canonical manifest',async()=>{
  const {readback,expectedDigests}=preparedWorkbook();
  const inputs=await bootstrap.preparedReportViewManifest?.(readback);
  assert.deepEqual(inputs,readback.targets.map(({sheetId,title},index)=>({sheetId,title,
    kind:index<2?'LEDGER':'VIEW',requestDigest:expectedDigests[index]})));
});

test('prepared UAT VIEWS rejects hidden inputs, invalid markers, altered headers and view spill drift',async()=>{
  const changes=[
    p=>{p.formula[0][650][6]='=1';},
    p=>{p.effective[1][989][13]=1;},
    p=>{p.formula[0][0][24]='extra header';},
    p=>{p.formula[1][10][25]=marker(11,2);p.effective[1][10][25]=marker(11,2);},
    p=>{p.formula[0][50][25]=marker(49,51);p.effective[0][50][25]=marker(49,51);},
    p=>{p.formula[2][0].push('=0');},
    p=>{p.effective[2][0][5]='wrong wallet';},
    p=>{p.effective[3].push(['unexpected row']);},
    p=>{p.targets[3].rowCount=1000;},
    p=>{p.targets[1].sheetId=p.targets[0].sheetId;},
  ];
  for(const [index,change] of changes.entries()){
    const {readback}=preparedWorkbook();
    change(readback);
    assert.equal(await bootstrap.preparedReportViewManifest?.(readback),null,`drift ${index+1}`);
  }
});

test('UAT VIEWS reads exact whole-tab ranges under authority and checks metadata again',async t=>{
  const {readback,expectedDigests}=preparedWorkbook(),meta=[...readback.targets,
    {sheetId:5,title:'V52_EXPENSE_RAW',rowCount:1000,columnCount:26},
    {sheetId:6,title:'รายละเอียดการซื้อ',rowCount:1000,columnCount:26},
    {sheetId:7,title:'รายวันต่อเนื่อง_แบบร่าง',rowCount:1000,columnCount:29}];
  const expected={rawId:10,detailId:11,rawViewId:12,detailViewId:13,legacyRawId:5,legacyDetailId:6,dailyId:7};
  const book='isolated-synthetic-book',env={DB:{},GOOGLE_SPREADSHEET_ID:book,STABLE_SHEETS_PACING_ENABLED:'true'};
  const requests=[],lease={tokenFor:()=> 'local-proof'};
  let approved=true,drift=false,reads=0;
  t.mock.method(googleAuth,'createGoogleOAuthLease',async()=>lease);
  t.mock.method(client,'getSpreadsheetSheetProperties',async(bound,policy)=>{
    assert.equal(bound.GOOGLE_SPREADSHEET_ID,book);assert.equal(policy.oauthLease,lease);
    const result=structuredClone(meta);
    if(drift&&++reads===2)result[1].rowCount++;
    return result;
  });
  t.mock.method(exactRead,'batchGetExactSheetValues',async(bound,ranges,mode,policy)=>{
    assert.equal(bound.GOOGLE_SPREADSHEET_ID,book);assert.equal(policy.oauthLease,lease);
    requests.push({ranges,mode});
    return mode==='FORMULA'?readback.formula:readback.effective;
  });
  const policy={kind:'continuous-expense',authorizeRead:async()=>approved,
    budget:new ReviewRequestBudget(12,'invocation')};
  const proof=await bootstrap.readPreparedReportViewManifest?.(env,expected,policy);
  assert.deepEqual(proof?.map(row=>row.requestDigest),expectedDigests);
  const ranges=["'RAW'!A1:Z1000","'DETAIL'!A1:Z1000","'V52_EXPENSE_RAW_ALL'!A1:R9999","'V52_PURCHASE_DETAIL_ALL'!A1:T9999"];
  assert.deepEqual(requests,[{ranges,mode:'FORMULA'},{ranges,mode:'EFFECTIVE'}]);
  assert.equal(await bootstrap.readPreparedReportViewManifest(env,{...expected,dailyId:8},policy),null);
  assert.equal(requests.length,2);
  drift=true;assert.equal(await bootstrap.readPreparedReportViewManifest(env,expected,policy),null);
  approved=false;
  await assert.rejects(bootstrap.readPreparedReportViewManifest(env,expected,policy),/SHEETS_READ_AUTHORITY_EXPIRED/);
  assert.equal(requests.length,4);
  drift=false;
  let finalApprovalCheck=0;
  const driftingPolicy={...policy,authorizeRead:async()=>{
    if(++finalApprovalCheck===9)env.DB={};
    return true;
  }};
  assert.equal(await bootstrap.readPreparedReportViewManifest(env,expected,driftingPolicy),null);
  assert.equal(finalApprovalCheck,9);
});

function adoption(t,{provenance=false}={}){
  const h=expenseSqlite();t.after(()=>h.close());
  if(provenance&&releaseSchemaOnly){
    for(const {url} of migrationFiles({draft:true}).filter(file=>file.url.href.startsWith(DRAFT_DIR.href))){
      h.sqlite.exec(readFileSync(url,'utf8'));
    }
  }
  for(const name of ['0001_issue348_serial_uat_round_identity.sql','0002_issue348_serial_uat_binding_guard.sql','0004_issue348_uat_view_approval.sql',
    '0005_issue348_uat_cutover_start.sql','0006_issue348_uat_report_stages.sql','0007_issue348_uat_cutover_finalize.sql',
    '0008_issue348_uat_provenance_approval.sql','0009_issue348_uat_origin_dispatch.sql']){
    const migration=new URL(`../migrations-uat/${name}`,import.meta.url);
    h.sqlite.exec(readFileSync(migration,'utf8'));
  }
  const namespace='malipang-issue348-serial-uat-v1';
  const book='isolated-348-view-proof-book',database='dad87ec5-b7a0-4810-96c2-5bb1a39a5277';
  const claim='2e3c401e-f6bb-4bb4-8034-a4bd30779f70',version='8df5107d-972d-4cbf-b7a4-90a666305c8e';
  const writer='uat@isolated-fixture.iam.gserviceaccount.com',token='s'.repeat(43);
  const binding=sha([namespace,database,book]);
  const stamp='2026-11-30 06:03:01',identity='test-notice-id';
  const {readback,expectedDigests}=preparedWorkbook();
  const manifest=readback.targets.map(({sheetId,title},i)=>({sheetId,title,kind:i<2?'LEDGER':'VIEW',requestDigest:expectedDigests[i]}));
  const manifestSha256=sha(manifest);
  h.sqlite.prepare('INSERT INTO issue348_uat_binding_guard VALUES(1,?)').run(binding);
  h.sqlite.prepare(`INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,created_at,updated_at)
    VALUES(?,?,'HELD','now','now')`).run(book,claim);
  h.sqlite.prepare(`INSERT INTO continuous_cutover_operator(spreadsheet_id,operation_token,origin,state,created_at,updated_at)
    VALUES(?,?,'NEW','STARTING','now','now')`).run(book,claim);
  const startDigest='e'.repeat(64),now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  h.sqlite.prepare(`INSERT INTO issue348_uat_cutover_start_approvals(worker_version,operation_token,binding_sha256,writer_sha256,
    isolation_evidence_sha256,notice_sheet_id,expires_at) VALUES(?,?,?,?,?,8,?)`)
    .run(version,claim,binding,sha([namespace,'cutover-start-writer',writer]),startDigest,new Date(Date.now()+300_000).toISOString());
  h.sqlite.prepare(`INSERT INTO issue348_uat_cutover_starts(operation_token,worker_version,isolation_evidence_sha256,created_at)
    VALUES(?,?,?,${now})`).run(claim,version,startDigest);
  h.sqlite.prepare('UPDATE stable_workbook_claims SET notice_stamp=?,notice_identity=? WHERE operation_token=?').run(stamp,identity,claim);
  h.sqlite.prepare(`UPDATE issue348_uat_cutover_starts SET notice_stamp=?,notice_identity=?,held_at=${now} WHERE operation_token=?`).run(stamp,identity,claim);
  h.sqlite.prepare("UPDATE continuous_cutover_operator SET state='HELD' WHERE operation_token=?").run(claim);
  const workerEnv={UAT_DB:h.DB,ISSUE348_UAT_IDENTITY_ENABLED:'true',ISSUE348_UAT_IDENTITY_TOKEN:token,
    ISSUE348_UAT_D1_ID:database,ISSUE348_UAT_SPREADSHEET_ID:book,CF_VERSION_METADATA:{id:version},
    ISSUE348_UAT_VIEWS_ENABLED:'true',ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL:writer,
    ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64:'local-synthetic-only',
    ISSUE348_UAT_CUTOVER_TABS:JSON.stringify({rawId:10,detailId:11,rawViewId:12,detailViewId:13,
      legacyRawId:5,legacyDetailId:6,dailyId:7,legacyDailyId:8})};
  function grant(expected=manifestSha256){
    h.sqlite.prepare(`INSERT INTO issue348_uat_view_approvals(worker_version,claim_token,binding_sha256,writer_sha256,
      isolation_evidence_sha256,expected_manifest_sha256,expires_at) VALUES(?,?,?,?,?,?,?)`)
      .run(version,claim,binding,sha([namespace,'views-writer',writer]),'d'.repeat(64),expected,new Date(Date.now()+300_000).toISOString());
  }
  function request(action,digest,headers={}){
    return worker.fetch(new Request('http://127.0.0.1/workbook-cutover/views/'+action,{method:'POST',headers:{
      authorization:`Bearer ${token}`,'x-uat-binding-sha256':binding,'x-uat-worker-version':version,'x-uat-cutover-operation':claim,
      ...(digest?{'x-uat-manifest-sha256':digest}:{}),...headers}}),workerEnv);
  }
  return {...h,request,grant,manifest,manifestSha256,workerEnv,claim,book,version,stamp,identity};
}

function mockSheetProof(t,h){
  const read=t.mock.method(bootstrap,'readPreparedReportViewManifest',async(env,ids,policy)=>{
    assert.equal(env.DB,h.DB);assert.equal(env.GOOGLE_SPREADSHEET_ID,h.book);assert.equal(ids.rawId,10);
    assert.equal(await policy.authorizeRead(),true);
    return h.manifest;
  });
  t.mock.method(notice,'stableNoticeStyleFingerprint',async(_env,identity,state,stamp,_budget,_strict,noticeId,check)=>{
    assert.equal(identity,h.identity);assert.equal(state,'พักแก้ไฟล์');assert.equal(stamp,h.stamp);assert.equal(noticeId,8);
    return await check()?'a'.repeat(64):null;
  });
  return read;
}

function reportRequest(h,stage,action,manifest='a'.repeat(64)){
  const env=h.workerEnv;
  const binding=sha(['malipang-issue348-serial-uat-v1',env.ISSUE348_UAT_D1_ID,env.ISSUE348_UAT_SPREADSHEET_ID]);
  return worker.fetch(new Request(`http://localhost/workbook-cutover/report/${stage}/${action}`,{method:'POST',headers:{
    authorization:`Bearer ${env.ISSUE348_UAT_IDENTITY_TOKEN}`,'x-uat-binding-sha256':binding,'x-uat-worker-version':h.version,
    'x-uat-cutover-operation':h.claim,'x-uat-manifest-sha256':manifest,
  }}),env);
}

function finalizeRequest(h,stage,action,proof='b'.repeat(64)){
  const env=h.workerEnv;
  const binding=sha(['malipang-issue348-serial-uat-v1',env.ISSUE348_UAT_D1_ID,env.ISSUE348_UAT_SPREADSHEET_ID]);
  return worker.fetch(new Request(`http://localhost/workbook-cutover/finalize/${stage}/${action}`,{method:'POST',headers:{
    authorization:`Bearer ${env.ISSUE348_UAT_IDENTITY_TOKEN}`,'x-uat-binding-sha256':binding,'x-uat-worker-version':h.version,
    'x-uat-cutover-operation':h.claim,'x-uat-cutover-proof-sha256':proof,
  }}),env);
}

test('UAT ACTIVATE and RELEASE default closed and require the exact retained reports',async t=>{
  const h=adoption(t),view=mockSheetProof(t,h);h.grant();
  assert.equal((await finalizeRequest(h,'ACTIVATE','apply')).status,409);
  h.workerEnv.ISSUE348_UAT_FINALIZE_ENABLED='true';
  assert.equal((await finalizeRequest(h,'RELEASE','apply')).status,409);
  assert.equal(view.mock.callCount(),0);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM continuous_daily_cutovers').get().n,0);
});

test('UAT report stages are closed by default and require the verified preceding stage',async t=>{
  const h=adoption(t),view=mockSheetProof(t,h);h.grant();
  assert.equal((await reportRequest(h,'DAILY_J','apply')).status,409);
  h.workerEnv.ISSUE348_UAT_REPORT_STAGES_ENABLED='true';
  assert.equal((await reportRequest(h,'REPORTS','apply')).status,409);
  assert.equal(view.mock.callCount(),0);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM continuous_report_cutover_attempts').get().n,0);
});

async function mockReportStages(t,h){
  h.workerEnv.ISSUE348_UAT_REPORT_STAGES_ENABLED='true';
  const {ISSUE348_UAT_D1_ID:database,ISSUE348_UAT_SPREADSHEET_ID:book,ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL:writer}=h.workerEnv;
  const namespace='malipang-issue348-serial-uat-v1',binding=sha([namespace,database,book]);
  const daily={sheetId:7,sheetName:'รายวันต่อเนื่อง_แบบร่าง',rowCount:10,columnCount:29,
    formula:Array.from({length:10},(_,i)=>i<3?[]:Array.from({length:10},(_,column)=>column===9?continuousDailyHelperFormulas(i+1)[9]:null))};
  const snapshots=preparedReportSnapshots();
  for(const entry of Object.values(snapshots))entry.sheetId+=100;
  const inputs={DAILY_J:{stage:'DAILY_J',snapshot:daily},REPORTS:{stage:'REPORTS',snapshots,
    titles:{rawNew:'RAW',detailNew:'DETAIL',rawCombined:'V52_EXPENSE_RAW_ALL',detailCombined:'V52_PURCHASE_DETAIL_ALL'}}};
  const {digest:dailyDigest}=await planReportCutover(inputs.DAILY_J),{digest:reportsDigest}=await planReportCutover(inputs.REPORTS);
  for(const [stage,manifest] of [['DAILY_J',dailyDigest],['REPORTS',reportsDigest]]){
    h.sqlite.prepare(`INSERT INTO issue348_uat_report_stage_approvals(worker_version,claim_token,stage,binding_sha256,writer_sha256,
      isolation_evidence_sha256,expected_manifest_sha256,expires_at) VALUES(?,?,?,?,?,?,?,?)`)
      .run(h.version,h.claim,stage,binding,sha([namespace,'report-stage-writer',writer]),'d'.repeat(64),manifest,new Date(Date.now()+300_000).toISOString());
  }
  const sheets=[daily,...Object.values(snapshots)],working=structuredClone(sheets);
  const metadata=working.map(({sheetName,...sheet})=>({title:sheetName,sheetId:sheet.sheetId,rowCount:sheet.rowCount,columnCount:sheet.columnCount}));
  metadata.push({title:'RAW',sheetId:10,rowCount:1000,columnCount:26},
    {title:'DETAIL',sheetId:11,rowCount:1000,columnCount:26},{title:'รายวัน',sheetId:8,rowCount:1000,columnCount:29});
  const capture=t.mock.method(cutoverController,'captureContinuousReportInputs',async(env,stage,policy)=>{
    assert.equal(env.GOOGLE_SPREADSHEET_ID,book);assert.equal(env.CONTINUOUS_RAW_SHEET,'RAW');assert.equal(await policy.authorizeRead(),true);
    return structuredClone(inputs[stage]);
  });
  t.mock.method(googleAuth,'createGoogleOAuthLease',async()=>({tokenFor:()=> 'synthetic'}));
  t.mock.method(client,'getSpreadsheetSheetProperties',async()=>metadata);
  const column=s=>[...s].reduce((n,c)=>n*26+c.charCodeAt(0)-64,0);
  t.mock.method(exactRead,'batchGetExactSheetValues',async(_env,ranges,mode)=>{
    assert.equal(mode,'FORMULA');
    return ranges.map(range=>{
      const parsed=/^'(.+)'!([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(range);assert.ok(parsed);
      const data=working.find(s=>s.sheetName===parsed[1]);assert.ok(data);
      return Array.from({length:Number(parsed[5])-Number(parsed[3])+1},(_,week)=>data.formula[Number(parsed[3])+week-1].slice(column(parsed[2])-1,column(parsed[4])));
    });
  });
  let mode='ok',readyNotice;
  const dispatch=t.mock.method(client,'batchUpdateSpreadsheetWithReply',async(_env,requests,guard)=>{
    await guard();
    const replies=requests.map(({findReplace})=>{
      const {sheetId,startRowIndex,endRowIndex,startColumnIndex,endColumnIndex}=findReplace.range;
      assert.equal(endRowIndex-startRowIndex,1);assert.equal(endColumnIndex-startColumnIndex,1);
      if(sheetId===8){
        assert.equal(startRowIndex,0);
        if(startColumnIndex===1){
          assert.equal(findReplace.find,'พักแก้ไฟล์');
          readyNotice={status:findReplace.replacement};
        }else{
          assert.equal(startColumnIndex,2);assert.equal(findReplace.find,h.stamp);
          readyNotice.stamp=findReplace.replacement;
        }
        return {findReplace:{valuesChanged:1,occurrencesChanged:1}};
      }
      const data=working.find(sheet=>sheet.sheetId===sheetId).formula;
      assert.equal(data[startRowIndex][startColumnIndex],findReplace.find);
      data[startRowIndex][startColumnIndex]=findReplace.replacement;
      return {findReplace:{formulasChanged:1,occurrencesChanged:1}};
    });
    if(mode==='lost')throw Error('provider acknowledgement lost');
    return {replies};
  });
  return {dailyDigest,reportsDigest,dispatch,capture,notice:()=>readyNotice,setMode(value){mode=value;},
    adjustDailyFormula(value){working[0].formula[3][9]=value;}};
}

async function finalizeFixture(t,options){
  const h=adoption(t,options),view=mockSheetProof(t,h);h.grant();
  assert.equal((await h.request('adopt',h.manifestSha256)).status,200);
  const model=await mockReportStages(t,h);
  for(const [stage,digest] of [['DAILY_J',model.dailyDigest],['REPORTS',model.reportsDigest]]){
    assert.equal((await reportRequest(h,stage,'apply',digest)).status,200);
  }
  const namespace='malipang-issue348-serial-uat-v1',env=h.workerEnv;
  const binding=sha([namespace,env.ISSUE348_UAT_D1_ID,env.ISSUE348_UAT_SPREADSHEET_ID]);
  const proof=sha([namespace,'cutover-final-report-proof',h.manifestSha256,model.dailyDigest,model.reportsDigest]);
  env.ISSUE348_UAT_FINALIZE_ENABLED='true';
  for(const stage of ['ACTIVATE','RELEASE']){
    h.sqlite.prepare(`INSERT INTO issue348_uat_cutover_final_approvals(worker_version,claim_token,action,binding_sha256,writer_sha256,
      isolation_evidence_sha256,report_proof_sha256,expires_at) VALUES(?,?,?,?,?,?,?,?)`)
      .run(h.version,h.claim,stage,binding,sha([namespace,'cutover-final-writer',env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL]),
        'd'.repeat(64),proof,new Date(Date.now()+300_000).toISOString());
  }
  t.mock.method(notice,'stableNoticeStyleFingerprint',async(_env,identity,status,stamp,_budget,_strict,id,authorize)=>{
    assert.equal(identity,h.identity);assert.equal(id,8);
    const actual=model.notice()??{status:'พักแก้ไฟล์',stamp:h.stamp};
    return actual.status===status&&actual.stamp===stamp&&await authorize()?'a'.repeat(64):null;
  });
  return {h,model,proof,view};
}

test('UAT finalization activates without a Google write, then releases one exact notice and recovers from D1',async t=>{
  const {h,model,proof}=await finalizeFixture(t);
  assert.equal((await finalizeRequest(h,'ACTIVATE','apply','f'.repeat(64))).status,409);
  assert.equal((await finalizeRequest(h,'RELEASE','apply',proof)).status,409);
  assert.equal((await finalizeRequest(h,'ACTIVATE','apply',proof)).status,200);
  assert.equal(model.dispatch.mock.callCount(),2);
  assert.equal(h.sqlite.prepare('SELECT state FROM continuous_daily_cutovers').get().state,'ACTIVE');
  assert.equal(h.sqlite.prepare('SELECT state FROM stable_workbook_claims').get().state,'HELD');
  assert.equal((await finalizeRequest(h,'ACTIVATE','apply',proof)).status,409);
  assert.equal((await finalizeRequest(h,'RELEASE','apply',proof)).status,200);
  assert.equal(model.dispatch.mock.callCount(),3);
  assert.equal(h.sqlite.prepare('SELECT state FROM continuous_cutover_operator').get().state,'COMPLETE');
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM stable_workbook_claims').get().n,0);
  assert.equal(h.sqlite.prepare('SELECT sheet_id AS sheet,state FROM continuous_cutover_notice_release').get().sheet,8);
  h.workerEnv.ISSUE348_UAT_FINALIZE_ENABLED='false';
  h.workerEnv.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64=undefined;
  for(const [stage,state] of [['ACTIVATE','ACTIVE'],['RELEASE','RELEASED']]){
    assert.deepEqual(await (await finalizeRequest(h,stage,'read',proof)).json(),{stage,state,proofSha256:proof,workerVersion:h.version});
  }
  assert.equal(model.dispatch.mock.callCount(),3);
});

test('UAT release with a lost Google acknowledgement retains the exact held claim and never repeats the write',async t=>{
  const {h,model,proof}=await finalizeFixture(t);
  assert.equal((await finalizeRequest(h,'ACTIVATE','apply',proof)).status,200);
  model.setMode('lost');
  assert.equal((await finalizeRequest(h,'RELEASE','apply',proof)).status,503);
  assert.equal((await (await finalizeRequest(h,'RELEASE','read',proof)).json()).state,'IN_FLIGHT');
  assert.equal((await finalizeRequest(h,'RELEASE','apply',proof)).status,409);
  assert.equal(model.dispatch.mock.callCount(),3);
  assert.equal(h.sqlite.prepare('SELECT state FROM stable_workbook_claims').get().state,'HELD');
  assert.equal(h.sqlite.prepare('SELECT state FROM continuous_cutover_operator').get().state,'RELEASING');
});

test('UAT activation requires the verified formula postimages and leaves the paused cutover held on drift',async t=>{
  const {h,model,proof}=await finalizeFixture(t);
  model.adjustDailyFormula('=0');
  assert.equal((await finalizeRequest(h,'ACTIVATE','apply',proof)).status,503);
  assert.equal((await finalizeRequest(h,'ACTIVATE','read',proof)).status,409);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM issue348_uat_cutover_finalizations').get().n,0);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM continuous_daily_cutovers').get().n,0);
  assert.equal(h.sqlite.prepare('SELECT state FROM stable_workbook_claims').get().state,'HELD');
  assert.equal(model.dispatch.mock.callCount(),2);
});

test('UAT runner observes ACTIVATE and RELEASE once when their D1 commit responses are lost',async t=>{
  const {h,model,proof}=await finalizeFixture(t);
  const env={...h.workerEnv,ISSUE348_UAT_WORKER_ORIGIN:'http://localhost',ISSUE348_UAT_WORKER_VERSION:h.version,
    ISSUE348_UAT_CUTOVER_OPERATION:h.claim,ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256:proof};
  let loseBatch;
  const realBatch=h.DB.batch.bind(h.DB);
  h.DB.batch=async statements=>{
    const result=await realBatch(statements);
    if(!--loseBatch)throw Error('D1 commit acknowledgement lost');
    return result;
  };
  const calls=[];
  const transport=(url,options)=>{
    calls.push(new URL(url).pathname);
    const req=new Request(url,options);
    assert.equal(req.headers.get('x-uat-cutover-proof-sha256'),proof);
    assert.equal(req.headers.get('x-uat-cutover-operation'),h.claim);
    return worker.fetch(req,h.workerEnv);
  };
  for(const [stage,state,batch] of [['ACTIVATE','ACTIVE',1],['RELEASE','RELEASED',2]]){
    loseBatch=batch;
    assert.deepEqual(await runSerialUatIdentity(stage+'_CUTOVER',env,transport),{stage,state,proofSha256:proof});
  }
  assert.deepEqual(calls,['/workbook-cutover/finalize/ACTIVATE/apply','/workbook-cutover/finalize/ACTIVATE/read',
    '/workbook-cutover/finalize/RELEASE/apply','/workbook-cutover/finalize/RELEASE/read']);
  assert.equal(model.dispatch.mock.callCount(),3);
});

function provenanceRequest(h,action,proof){
  const env=h.workerEnv,namespace='malipang-issue348-serial-uat-v1';
  const binding=sha([namespace,env.ISSUE348_UAT_D1_ID,env.ISSUE348_UAT_SPREADSHEET_ID]);
  return worker.fetch(new Request('http://localhost/workbook-cutover/provenance/'+action,{method:'POST',headers:{
    authorization:`Bearer ${env.ISSUE348_UAT_IDENTITY_TOKEN}`,'x-uat-binding-sha256':binding,'x-uat-worker-version':h.version,
    'x-uat-cutover-operation':h.claim,'x-uat-cutover-proof-sha256':proof,
  }}),env);
}

test('UAT source and job provenance are closed by default and remain closed before RELEASE',async t=>{
  const {h,model,proof}=await finalizeFixture(t,{provenance:true});
  assert.equal((await provenanceRequest(h,'apply',proof)).status,409);
  h.workerEnv.ISSUE348_UAT_PROVENANCE_ENABLED='true';
  assert.equal((await finalizeRequest(h,'ACTIVATE','apply',proof)).status,200);
  assert.equal((await provenanceRequest(h,'apply',proof)).status,409);
  assert.equal(model.dispatch.mock.callCount(),2);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='trigger' AND name IN ('serial_source_provenance_not_ready','serial_job_provenance_not_ready')").get().n,2);
});

test('UAT provenance uses the retained release, commits source and job together, and recovers the original receipt',async t=>{
  const {h,model,proof}=await finalizeFixture(t,{provenance:true});
  h.workerEnv.ISSUE348_UAT_PROVENANCE_ENABLED='true';
  assert.equal((await finalizeRequest(h,'ACTIVATE','apply',proof)).status,200);
  assert.equal((await finalizeRequest(h,'RELEASE','apply',proof)).status,200);
  assert.equal((await provenanceRequest(h,'apply',proof)).status,409);
  const ns='malipang-issue348-serial-uat-v1';
  const binding=sha([ns,h.workerEnv.ISSUE348_UAT_D1_ID,h.book]);
  const sourceNamespace=sha([ns,'source-provenance',binding,h.claim]).slice(0,32);
  h.sqlite.prepare(`INSERT INTO issue348_uat_provenance_approvals VALUES(?,?,?,?,?,?,NULL)`)
    .run(h.version,h.claim,binding,proof,'e'.repeat(64),new Date(Date.now()+300_000).toISOString());
  assert.equal((await provenanceRequest(h,'apply','f'.repeat(64))).status,409);
  h.DB.failAt=4;
  assert.equal((await provenanceRequest(h,'apply',proof)).status,503);
  h.DB.failAt=null;
  assert.equal(h.sqlite.prepare("SELECT count(*) AS n FROM serial_source_provenance_activation").get().n,0);
  assert.equal(h.sqlite.prepare('SELECT state FROM stable_sync_cutover WHERE singleton=1').get().state,'PREPARED');
  assert.equal(h.sqlite.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='trigger' AND name IN ('serial_source_provenance_not_ready','serial_job_provenance_not_ready')").get().n,2);
  const env={...h.workerEnv,ISSUE348_UAT_WORKER_ORIGIN:'http://localhost',ISSUE348_UAT_WORKER_VERSION:h.version,
    ISSUE348_UAT_CUTOVER_OPERATION:h.claim,ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256:proof};
  const paths=[];
  const request=(url,options)=>{
    paths.push(new URL(url).pathname);
    return worker.fetch(new Request(url,options),h.workerEnv);
  };
  h.DB.failAfterCommit=true;
  assert.deepEqual(await runSerialUatIdentity('ACTIVATE_PROVENANCE',env,request),{stage:'PROVENANCE',state:'ACTIVE',proofSha256:proof,sourceNamespace});
  h.DB.failAfterCommit=false;
  assert.deepEqual(paths,['/workbook-cutover/provenance/apply','/workbook-cutover/provenance/read']);
  assert.equal(h.sqlite.prepare("SELECT namespace FROM serial_source_provenance_activation").get().namespace,sourceNamespace);
  assert.equal(h.sqlite.prepare("SELECT spreadsheet_id AS book FROM serial_job_provenance_activation").get().book,h.book);
  assert.equal(h.sqlite.prepare('SELECT state FROM stable_sync_cutover WHERE singleton=1').get().state,'ACTIVE');
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM stable_pre_cutover_sources').get().n,0);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='serial_pilot_fence_not_ready'").get().n,1);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name IN ('serial_source_provenance_not_ready','serial_job_provenance_not_ready')").get().n,0);
  assert.equal((await provenanceRequest(h,'apply',proof)).status,409);
  h.workerEnv.ISSUE348_UAT_PROVENANCE_ENABLED='false';
  assert.deepEqual(await (await provenanceRequest(h,'read',proof)).json(),
    {stage:'PROVENANCE',state:'ACTIVE',proofSha256:proof,sourceNamespace,workerVersion:h.version});
  assert.equal(model.dispatch.mock.callCount(),3);
});

test('UAT dispatch creates one held A incident and the runner recovers the exact fingerprint after losing its response',async t=>{
  const {h,proof}=await finalizeFixture(t,{provenance:true});
  h.workerEnv.ISSUE348_UAT_PROVENANCE_ENABLED='true';
  h.workerEnv.ISSUE348_UAT_ORIGIN_DISPATCH_ENABLED='true';
  h.workerEnv.ISSUE348_UAT_SEED_ENABLED='true';
  assert.equal((await finalizeRequest(h,'ACTIVATE','apply',proof)).status,200);
  assert.equal((await finalizeRequest(h,'RELEASE','apply',proof)).status,200);
  const ns='malipang-issue348-serial-uat-v1',writer=h.workerEnv.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const binding=sha([ns,h.workerEnv.ISSUE348_UAT_D1_ID,h.book]),expiry=new Date(Date.now()+300_000).toISOString();
  h.sqlite.prepare('INSERT INTO issue348_uat_provenance_approvals VALUES(?,?,?,?,?,?,NULL)')
    .run(h.version,h.claim,binding,proof,'e'.repeat(64),expiry);
  assert.equal((await provenanceRequest(h,'apply',proof)).status,200);
  const runId='f71a8903-b0db-4517-8807-9edac0634616',caseId='success',month='2026-11';
  const {planSha256}=await buildSerialUatFixture({runId,caseId,month});
  const env={...h.workerEnv,ISSUE348_UAT_WORKER_ORIGIN:'http://localhost',ISSUE348_UAT_WORKER_VERSION:h.version,
    ISSUE348_UAT_RUN_ID:runId,ISSUE348_UAT_CASE:caseId,ISSUE348_UAT_MONTH:month,ISSUE348_UAT_PLAN_SHA256:planSha256};
  const local=(url,options)=>worker.fetch(new Request(url,options),h.workerEnv);
  const {roundId}=await runSerialUatIdentity('CLAIM_IDENTITY',env,local);
  const {members}=await runSerialUatIdentity('SEED_FIXTURE',env,local);
  const [a,b]=members;
  const approve=h.sqlite.prepare('INSERT INTO issue348_uat_origin_dispatch_grants VALUES(?,?,?,?,?,?,?,NULL)');
  approve.run(roundId,b.jobId,h.version,binding,sha([ns,'origin-dispatch-writer',writer]),'e'.repeat(64),expiry);
  await assert.rejects(runSerialUatIdentity('DISPATCH_ORIGIN',env,local),/ORIGIN_DISPATCH_NOT_READY/);
  approve.run(roundId,a.jobId,h.version,binding,sha([ns,'origin-dispatch-writer',writer]),'e'.repeat(64),expiry);
  const pause=t.mock.method(notice,'beginStableNotice',async(_env,claim,_wait,before,_bounded,_budget,scope)=>{
    assert.equal(scope.sheetId,8);assert.equal(await scope.authorize(),true);
    await before();
    h.sqlite.prepare('UPDATE stable_workbook_claims SET notice_stamp=?,notice_identity=? WHERE operation_token=?').run(h.stamp,h.identity,claim);
  });
  const submit=t.mock.method(insertDaily,'insertDailyExpenseUnderClaim',async(_env,job,_lease,claim,source,sheet,sheetId,_publication,_budget,scope)=>{
    assert.equal(job.entityKey,a.expenseId);assert.equal(sheetId,7);assert.equal(await scope.authorize(),true);
    const args=[h.book,a.expenseId,sheetId,sheet,source.digest,claim];
    const created=new Date().toISOString(),marker='INSERT_'+'1'.repeat(32);
    h.sqlite.prepare("INSERT INTO stable_projection_writes VALUES(?,'EXPENSE',?,'DAILY',?,?,1,?,?,'IN_FLIGHT',?)").run(...args,created);
    h.sqlite.prepare("INSERT INTO atomic_daily_marker_reservations VALUES(?,?,?,?,1,?,?)").run(h.book,sheetId,marker,a.expenseId,claim,created);
    h.sqlite.prepare("INSERT INTO continuous_daily_write_evidence VALUES(?,?,?,?,1,?,?,?,5,10,29,?,?,?)")
      .run(...args,marker,'c'.repeat(64),'d'.repeat(64),created);
    await scope.accepted();
    throw Error('INSERT_DAILY_SNAPSHOT_UNVERIFIED');
  });
  const routes=[];
  const transport=async(url,options)=>{
    const path=new URL(url).pathname;
    routes.push(path);
    const response=await local(url,options);
    if((path.endsWith('/prepare')||path.endsWith('/dispatch'))&&response.ok)throw Error('synthetic runner response lost');
    return response;
  };
  const recovered=await runSerialUatIdentity('DISPATCH_ORIGIN',env,transport);
  assert.equal(recovered.state,'IN_FLIGHT');
  assert.equal(recovered.roundId,roundId);
  assert.match(recovered.fingerprint,/^[a-f0-9]{64}$/);
  assert.deepEqual(routes,['/round-identity/read','/round-origin/prepare','/round-origin/prepared','/round-origin/dispatch','/round-origin/inspect']);
  assert.equal(pause.mock.callCount(),1);assert.equal(submit.mock.callCount(),1);
  await assert.rejects(runSerialUatIdentity('DISPATCH_ORIGIN',env,local),/ORIGIN_DISPATCH_NOT_READY/);
  await assert.rejects(runSerialUatIdentity('RESUME_ORIGIN_DISPATCH',env,local),/ORIGIN_DISPATCH_NOT_READY/);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS n FROM issue348_uat_origin_dispatches WHERE accepted_at IS NOT NULL").get().n,1);
  assert.equal(h.sqlite.prepare("SELECT status FROM sync_jobs WHERE job_id=?").get(a.jobId).status,'REVIEW');
  assert.equal(h.sqlite.prepare("SELECT status FROM sync_jobs WHERE job_id=?").get(b.jobId).status,'PENDING');
});

test('UAT applies DAILY_J and REPORTS under one held claim and records distinct signed stage receipts',async t=>{
  const h=adoption(t);mockSheetProof(t,h);h.grant();
  assert.equal((await h.request('adopt',h.manifestSha256)).status,200);
  const {dailyDigest,reportsDigest,dispatch,capture}=await mockReportStages(t,h);
  assert.equal((await reportRequest(h,'REPORTS','probe',reportsDigest)).status,409);
  assert.equal((await reportRequest(h,'DAILY_J','apply')).status,409);
  assert.equal(capture.mock.callCount(),0);
  for(const [stage,digest,count] of [['DAILY_J',dailyDigest,7],['REPORTS',reportsDigest,252]]){
    const probe=await reportRequest(h,stage,'probe',digest);
    assert.deepEqual(await probe.json(),{stage,state:'MATCHED',manifestSha256:digest,cellCount:count,workerVersion:h.version});
    if(stage==='REPORTS'){
      const env={...h.workerEnv,ISSUE348_UAT_WORKER_ORIGIN:'http://localhost',ISSUE348_UAT_WORKER_VERSION:h.version,
        ISSUE348_UAT_CUTOVER_OPERATION:h.claim,ISSUE348_UAT_REPORT_STAGE:stage,ISSUE348_UAT_REPORT_MANIFEST_SHA256:digest};
      const calls=[];
      const transport=async(url,options)=>{
        const path=new URL(url).pathname;
        calls.push(path);
        const request=new Request(url,options);
        assert.equal(request.headers.get('x-uat-cutover-operation'),h.claim);
        assert.equal(request.headers.get('x-uat-manifest-sha256'),digest);
        const response=await worker.fetch(request,h.workerEnv);
        if(path.endsWith('/apply')&&response.ok)throw Error('lost response after verified write');
        return response;
      };
      assert.deepEqual(await runSerialUatIdentity('APPLY_REPORT_STAGE',env,transport),{stage,state:'VERIFIED',manifestSha256:digest,cellCount:count});
      assert.deepEqual(calls,['/workbook-cutover/report/REPORTS/apply','/workbook-cutover/report/REPORTS/read']);
    }else{
      const applied=await reportRequest(h,stage,'apply',digest);
      assert.deepEqual(await applied.json(),{stage,state:'VERIFIED',manifestSha256:digest,cellCount:count,workerVersion:h.version});
    }
    assert.equal(h.sqlite.prepare('SELECT state FROM continuous_cutover_operator').get().state,'HELD');
    assert.equal((await reportRequest(h,stage,'apply',digest)).status,409);
  }
  h.workerEnv.ISSUE348_UAT_REPORT_STAGES_ENABLED='false';
  assert.equal((await (await reportRequest(h,'REPORTS','read',reportsDigest)).json()).state,'VERIFIED');
  assert.equal(dispatch.mock.callCount(),2);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM issue348_uat_report_stages').get().n,2);
});

test('UAT formula provider acknowledgement loss retains one IN_FLIGHT intent and blocks the next write',async t=>{
  const h=adoption(t);mockSheetProof(t,h);h.grant();await h.request('adopt',h.manifestSha256);
  const model=await mockReportStages(t,h);model.setMode('lost');
  assert.equal((await reportRequest(h,'DAILY_J','apply',model.dailyDigest)).status,503);
  assert.equal((await (await reportRequest(h,'DAILY_J','read',model.dailyDigest)).json()).state,'IN_FLIGHT');
  assert.equal((await reportRequest(h,'DAILY_J','apply',model.dailyDigest)).status,409);
  assert.equal((await reportRequest(h,'REPORTS','apply',model.reportsDigest)).status,409);
  assert.equal(model.dispatch.mock.callCount(),1);
});

test('prepared UAT VIEWS requires a version-bound owner digest and leaves no attempt when it differs',async t=>{
  const h=adoption(t),read=mockSheetProof(t,h);
  assert.equal((await h.request('probe')).status,409);
  assert.equal(read.mock.callCount(),0);
  h.grant('f'.repeat(64));
  const rejected=await h.request('probe');
  assert.equal(rejected.status,409);
  assert.equal(read.mock.callCount(),1);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM continuous_report_cutover_attempts').get().n,0);
});

test('prepared UAT VIEWS requires the retained START pause to match the same held claim',async t=>{
  const h=adoption(t),read=mockSheetProof(t,h);h.grant();
  h.sqlite.prepare("UPDATE stable_workbook_claims SET notice_stamp='changed' WHERE operation_token=?").run(h.claim);
  assert.equal((await h.request('probe')).status,409);
  assert.equal(read.mock.callCount(),0);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM continuous_report_cutover_attempts').get().n,0);
});

test('prepared UAT VIEWS rejects missing START receipt protection before any provider read',async t=>{
  const h=adoption(t),read=mockSheetProof(t,h);h.grant();
  h.sqlite.exec('DROP TRIGGER issue348_uat_cutover_start_record_pause');
  assert.equal((await h.request('probe')).status,409);
  assert.equal(read.mock.callCount(),0);
});

test('prepared UAT VIEWS records one receipt and recovers the exact digest after a lost D1 acknowledgement',async t=>{
  const h=adoption(t),read=mockSheetProof(t,h);
  const missing=await h.request('read',h.manifestSha256);
  assert.equal(missing.status,409);
  h.grant();
  const result=await h.request('probe');assert.equal(result.status,200);
  assert.deepEqual(await result.json(),{state:'MATCHED',manifestSha256:h.manifestSha256,workerVersion:h.version});
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM continuous_report_cutover_attempts').get().n,0);
  h.DB.failAfterCommit=true;
  const lost=await h.request('adopt',h.manifestSha256);assert.equal(lost.status,503);
  h.DB.failAfterCommit=false;
  assert.equal(h.sqlite.prepare("SELECT state,manifest_digest FROM continuous_report_cutover_attempts WHERE stage='VIEWS'").get().state,'VERIFIED');
  assert.equal(h.sqlite.prepare("SELECT count(*) AS n FROM admin_audit WHERE action='ISSUE348_UAT_ADOPT_VIEWS'").get().n,1);
  h.workerEnv.ISSUE348_UAT_VIEWS_ENABLED='false';
  assert.equal((await h.request('read','f'.repeat(64))).status,409);
  const recovered=await h.request('read',h.manifestSha256);assert.equal(recovered.status,200);
  assert.deepEqual(await recovered.json(),{state:'VERIFIED',manifestSha256:h.manifestSha256,workerVersion:h.version});
  assert.equal(read.mock.callCount(),2);
});

test('UAT VIEWS runner recovers a lost response with one read under the original claim and digest',async t=>{
  const h=adoption(t),provider=mockSheetProof(t,h);h.grant();
  const env={...h.workerEnv,ISSUE348_UAT_WORKER_ORIGIN:'http://localhost',ISSUE348_UAT_WORKER_VERSION:h.version,
    ISSUE348_UAT_CUTOVER_OPERATION:h.claim,ISSUE348_UAT_VIEWS_MANIFEST_SHA256:h.manifestSha256};
  const calls=[];
  const transport=async(url,options)=>{
    const route=new URL(url).pathname;
    calls.push(route);
    const req=new Request(url,options);
    assert.equal(req.headers.get('x-uat-cutover-operation'),h.claim);
    assert.equal(req.headers.get('x-uat-manifest-sha256'),h.manifestSha256);
    assert.equal(req.headers.get('x-uat-run-key'),null);
    const result=await worker.fetch(req,h.workerEnv);
    if(route.endsWith('/adopt'))throw Error('response lost');
    return result;
  };
  assert.deepEqual(await runSerialUatIdentity('PROBE_VIEWS',env,transport),{state:'MATCHED',manifestSha256:h.manifestSha256});
  assert.deepEqual(await runSerialUatIdentity('ADOPT_VIEWS',env,transport),{state:'VERIFIED',manifestSha256:h.manifestSha256});
  assert.deepEqual(calls,['/workbook-cutover/views/probe','/workbook-cutover/views/adopt','/workbook-cutover/views/read']);
  h.workerEnv.ISSUE348_UAT_VIEWS_ENABLED='false';
  assert.deepEqual(await runSerialUatIdentity('RECOVER_VIEWS',env,transport),{state:'VERIFIED',manifestSha256:h.manifestSha256});
  assert.equal(provider.mock.callCount(),2);
});

test('prepared VIEWS revocation and batch rollback preserve the held claim without recording a receipt',async t=>{
  const h=adoption(t),provider=mockSheetProof(t,h);h.grant();
  const count=()=>h.sqlite.prepare('SELECT count(*) AS n FROM continuous_report_cutover_attempts').get().n;
  assert.equal((await h.request('probe',null,{'x-uat-worker-version':'9f5ae518-623b-4f6a-8c6a-be47e67f81bd'})).status,409);
  assert.equal(provider.mock.callCount(),0);
  h.DB.failAt=7;
  assert.equal((await h.request('adopt',h.manifestSha256)).status,503);
  h.DB.failAt=null;
  assert.equal(count(),0);
  assert.equal(h.sqlite.prepare('SELECT state FROM continuous_cutover_operator').get().state,'HELD');
  provider.mock.mockImplementationOnce(async(_env,_ids,policy)=>{
    assert.equal(await policy.authorizeRead(),true);
    h.sqlite.exec("UPDATE issue348_uat_view_approvals SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
    return h.manifest;
  });
  const outcome=await h.request('adopt',h.manifestSha256);
  assert.notEqual(outcome.status,200);
  assert.equal(count(),0);
});

test('prepared VIEWS checks the independent grant inside its transaction',async t=>{
  const h=adoption(t);mockSheetProof(t,h);h.grant();
  const batch=h.DB.batch;
  h.DB.batch=async function(statements){
    h.sqlite.exec("UPDATE issue348_uat_view_approvals SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
    return batch.call(this,statements);
  };
  assert.equal((await h.request('adopt',h.manifestSha256)).status,503);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM continuous_report_cutover_attempts').get().n,0);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS n FROM admin_audit WHERE action='ISSUE348_UAT_ADOPT_VIEWS'").get().n,0);
  assert.equal(h.sqlite.prepare('SELECT state FROM continuous_cutover_operator').get().state,'HELD');
});

test('competing prepared VIEWS adoptions produce one durable canonical receipt',async t=>{
  const h=adoption(t);mockSheetProof(t,h);h.grant();
  const result=await Promise.all([h.request('adopt',h.manifestSha256),h.request('adopt',h.manifestSha256)]);
  assert.equal(result.filter(response=>response.status===200).length,1);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM continuous_report_cutover_attempts').get().n,1);
  assert.equal(h.sqlite.prepare("SELECT count(*) AS n FROM admin_audit WHERE action='ISSUE348_UAT_ADOPT_VIEWS'").get().n,1);
  const replacement='f4cde5a1-55a2-4c46-8b9e-99861fc6e000';
  Object.assign(h.workerEnv,{CF_VERSION_METADATA:{id:replacement},ISSUE348_UAT_VIEWS_ENABLED:'false'});
  const recovered=await h.request('read',h.manifestSha256,{'x-uat-worker-version':replacement});
  assert.equal(recovered.status,200);
  assert.equal((await recovered.json()).workerVersion,replacement);
});

test('prepared VIEWS audit retains its original approval and cannot be remapped or removed',async t=>{
  const h=adoption(t);mockSheetProof(t,h);h.grant();
  assert.equal((await h.request('adopt',h.manifestSha256)).status,200);
  const audit="WHERE action='ISSUE348_UAT_ADOPT_VIEWS'";
  assert.throws(()=>h.sqlite.exec(`UPDATE admin_audit SET after_json=json_set(after_json,'$.workerVersion','another') ${audit}`),/UAT VIEWS audit/);
  assert.throws(()=>h.sqlite.exec(`DELETE FROM admin_audit ${audit}`),/UAT VIEWS audit/);
  assert.throws(()=>h.sqlite.exec(`INSERT OR REPLACE INTO admin_audit
    SELECT id,'OTHER_ACTION',entity_key,reason,before_json,after_json,created_at FROM admin_audit ${audit}`),/UAT VIEWS audit/);
  assert.throws(()=>h.sqlite.exec(`INSERT OR REPLACE INTO admin_audit
    SELECT 'duplicate',action,entity_key,reason,before_json,after_json,created_at FROM admin_audit ${audit}`),/UAT VIEWS audit/);
  h.sqlite.exec(`INSERT INTO admin_audit(id,action,entity_key,reason,created_at) VALUES('unrelated','OTHER','test','test','now')`);
  for(const field of ['id','rowid']){
    assert.throws(()=>h.sqlite.exec(`UPDATE OR REPLACE admin_audit SET ${field}=(SELECT ${field} FROM admin_audit ${audit})
      WHERE id='unrelated'`),/UAT VIEWS audit/);
  }
  h.sqlite.exec("UPDATE issue348_uat_view_approvals SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  assert.equal((await h.request('read',h.manifestSha256)).status,200);
});
