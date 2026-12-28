import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {expenseSqlite} from './helpers/expense-sqlite.mjs';
import {runSerialUatIdentity} from '../scripts/issue348-serial-uat-runner.mjs';

const require=createRequire(import.meta.url);
const worker=require('../dist/uat/issue348-serial-uat.js').default;
const notice=require('../dist/sheets/stable-edit-notice.js');
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const namespace='malipang-issue348-serial-uat-v1';
const database='dad87ec5-b7a0-4810-96c2-5bb1a39a5277',version='8df5107d-972d-4cbf-b7a4-90a666305c8e';
const workbook='isolated-348-start-cutover-book',token='t'.repeat(43),writer='uat@isolated-fixture.iam.gserviceaccount.com';
const operation='2e3c401e-f6bb-4bb4-8034-a4bd30779f70',binding=hash([namespace,database,workbook]);

function fixture(t){
  const h=expenseSqlite();t.after(()=>h.close());
  for(const name of ['0002_issue348_serial_uat_binding_guard.sql','0005_issue348_uat_cutover_start.sql']){
    const file=new URL(`../migrations-uat/${name}`,import.meta.url);
    h.sqlite.exec(readFileSync(file,'utf8'));
  }
  h.sqlite.prepare('INSERT INTO issue348_uat_binding_guard VALUES(1,?)').run(binding);
  const env={UAT_DB:h.DB,ISSUE348_UAT_IDENTITY_ENABLED:'true',ISSUE348_UAT_IDENTITY_TOKEN:token,
    ISSUE348_UAT_D1_ID:database,ISSUE348_UAT_SPREADSHEET_ID:workbook,CF_VERSION_METADATA:{id:version},
    ISSUE348_UAT_CUTOVER_START_ENABLED:'true',ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL:writer,
    ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64:'test-fixture-only',
    ISSUE348_UAT_CUTOVER_TABS:JSON.stringify({rawId:10,detailId:11,rawViewId:12,detailViewId:13,
      legacyRawId:5,legacyDetailId:6,dailyId:7,legacyDailyId:8})};
  const invoke=(path,headers={})=>worker.fetch(new Request('http://localhost/workbook-cutover/start'+path,
    {method:'POST',headers:{authorization:`Bearer ${token}`,'x-uat-binding-sha256':binding,
      'x-uat-worker-version':version,'x-uat-cutover-operation':operation,...headers}}),env);
  const grant=({expires=new Date(Date.now()+300_000).toISOString(),noticeSheetId=8}={})=>
    h.sqlite.prepare(`INSERT INTO issue348_uat_cutover_start_approvals(worker_version,operation_token,binding_sha256,writer_sha256,
      isolation_evidence_sha256,notice_sheet_id,expires_at) VALUES(?,?,?,?,?,?,?)`)
      .run(version,operation,binding,hash([namespace,'cutover-start-writer',writer]),'f'.repeat(64),noticeSheetId,expires);
  return {...h,env,invoke,grant};
}

function simulatePause(t,h,{lost=false}={}){
  return t.mock.method(notice,'beginStableNotice',async(env,claim,_wait,_ready,bounded,budget,authority)=>{
    assert.equal(env.DB,h.DB);assert.equal(env.GOOGLE_SPREADSHEET_ID,workbook);assert.equal(claim,operation);
    assert.ok(bounded&&budget);assert.equal(authority.sheetId,8);assert.equal(await authority.authorize(),true);
    if(lost)throw Error('synthetic provider acknowledgement loss');
    h.sqlite.prepare("UPDATE stable_workbook_claims SET notice_stamp='stamp',notice_identity='identity' WHERE operation_token=?").run(operation);
    return {stamp:'stamp',identity:'identity'};
  });
}

test('UAT cutover START defaults closed and rejects a grant for another notice tab before any claim',async t=>{
  const h=fixture(t),pause=simulatePause(t,h);
  h.env.ISSUE348_UAT_CUTOVER_START_ENABLED='false';
  assert.equal((await h.invoke('')).status,409);
  h.env.ISSUE348_UAT_CUTOVER_START_ENABLED='true';h.grant({noticeSheetId:9});
  assert.equal((await h.invoke('')).status,409);
  assert.equal(pause.mock.callCount(),0);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM stable_workbook_claims').get().n,0);
});

test('UAT cutover START and lost provider acknowledgement retain the same canonical cutover claim',async t=>{
  for(const lost of [false,true]){
    const h=fixture(t),pause=simulatePause(t,h,{lost});h.grant();
    const result=await h.invoke('');assert.equal(result.status,lost?503:200);
    assert.equal(h.sqlite.prepare('SELECT operation_token FROM continuous_cutover_operator').get().operation_token,operation);
    assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM issue348_uat_cutover_starts').get().n,1);
    assert.notEqual((await h.invoke('')).status,200);
    h.env.ISSUE348_UAT_CUTOVER_START_ENABLED='false';
    const replacement='50189fdc-d32c-4870-a71b-17ca2ae0adc0';
    h.env.CF_VERSION_METADATA={id:replacement};
    const recovered=await h.invoke('/read',{'x-uat-worker-version':replacement});
    assert.equal(recovered.status,200);
    assert.deepEqual(await recovered.json(),{state:lost?'REVIEW':'HELD',workerVersion:replacement});
    assert.equal(pause.mock.callCount(),1);
    t.mock.restoreAll();
  }
});

test('UAT cutover runner follows a lost acknowledgement with one read of the original operation',async t=>{
  const h=fixture(t),pause=simulatePause(t,h);h.grant();
  const env={...h.env,ISSUE348_UAT_WORKER_ORIGIN:'http://localhost',ISSUE348_UAT_WORKER_VERSION:version,
    ISSUE348_UAT_CUTOVER_OPERATION:operation};
  const calls=[];
  const dispatch=async(url,options)=>{
    const path=new URL(url).pathname;
    calls.push(path);
    const request=new Request(url,options);
    assert.equal(request.headers.get('x-uat-cutover-operation'),operation);
    assert.equal(request.headers.get('x-uat-run-key'),null);
    const response=await worker.fetch(request,h.env);
    if(path==='/workbook-cutover/start'&&response.ok)throw Error('lost response');
    return response;
  };
  assert.deepEqual(await runSerialUatIdentity('START_CUTOVER',env,dispatch),{state:'HELD'});
  assert.deepEqual(calls,['/workbook-cutover/start','/workbook-cutover/start/read']);
  h.env.ISSUE348_UAT_CUTOVER_START_ENABLED='false';
  assert.deepEqual(await runSerialUatIdentity('RECOVER_CUTOVER_START',env,dispatch),{state:'HELD'});
  assert.equal(pause.mock.callCount(),1);
});

test('UAT cutover START keeps the committed D1 stage when either batch acknowledgement is lost',async t=>{
  for(const lostAt of [1,2]){
    const h=fixture(t),pause=simulatePause(t,h);h.grant();
    const batch=h.DB.batch;
    let batchCount=0;
    h.DB.batch=async function(statements){
      const rows=await batch.call(this,statements);
      if(++batchCount===lostAt)throw Error('acknowledgement lost after commit');
      return rows;
    };
    assert.equal((await h.invoke('')).status,503);
    assert.equal((await (await h.invoke('/read')).json()).state,lostAt===1?'STARTING':'HELD');
    assert.equal(pause.mock.callCount(),lostAt===1?0:1);
    assert.notEqual((await h.invoke('')).status,200);
    assert.equal(pause.mock.callCount(),lostAt===1?0:1);
    t.mock.restoreAll();
  }
});

test('UAT cutover START uses D1 UTC and records one immutable admission under a concurrent request',async t=>{
  const h=fixture(t),pause=simulatePause(t,h);
  h.grant({expires:'2000-01-01T00:00:00.000Z'});
  assert.equal((await h.invoke('')).status,409);
  assert.equal(pause.mock.callCount(),0);
  const freshEvidence='a'.repeat(64);
  h.sqlite.prepare(`INSERT INTO issue348_uat_cutover_start_approvals(worker_version,operation_token,binding_sha256,writer_sha256,
    isolation_evidence_sha256,notice_sheet_id,expires_at) VALUES(?,?,?,?,?,8,?)`)
    .run(version,operation,binding,hash([namespace,'cutover-start-writer',writer]),freshEvidence,new Date(Date.now()+300_000).toISOString());
  const responses=await Promise.all([h.invoke(''),h.invoke('')]);
  assert.equal(responses.filter(response=>response.status===200).length,1);
  assert.equal(pause.mock.callCount(),1);
  assert.equal(h.sqlite.prepare('SELECT isolation_evidence_sha256 FROM issue348_uat_cutover_starts').get().isolation_evidence_sha256,freshEvidence);
  assert.throws(()=>h.sqlite.exec("UPDATE issue348_uat_cutover_starts SET operation_token='different'"),/START retained/);
  assert.throws(()=>h.sqlite.exec('DELETE FROM issue348_uat_cutover_starts'),/START retained/);
  assert.throws(()=>h.sqlite.exec('INSERT OR REPLACE INTO issue348_uat_cutover_starts SELECT * FROM issue348_uat_cutover_starts'),/START admission invalid/);
  h.sqlite.exec("UPDATE issue348_uat_cutover_start_approvals SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  assert.equal((await (await h.invoke('/read')).json()).state,'HELD');
});

test('UAT cutover START rejects a changed D1 pause stamp or identity at the HELD commit',async t=>{
  for(const field of ['notice_stamp','notice_identity']){
    const h=fixture(t),pause=simulatePause(t,h);h.grant();
    const batch=h.DB.batch;
    let calls=0;
    h.DB.batch=async function(statements){
      if(++calls===2)h.sqlite.prepare(`UPDATE stable_workbook_claims SET ${field}='drift' WHERE operation_token=?`).run(operation);
      return batch.call(this,statements);
    };
    assert.equal((await h.invoke('')).status,503);
    assert.equal((await (await h.invoke('/read')).json()).state,'REVIEW');
    assert.equal(pause.mock.callCount(),1);
    t.mock.restoreAll();
  }
});

test('UAT cutover recovery checks the original committed pause pair against the live D1 claim',async t=>{
  const h=fixture(t),pause=simulatePause(t,h);h.grant();
  assert.equal((await h.invoke('')).status,200);
  h.sqlite.exec("UPDATE stable_workbook_claims SET notice_stamp='drift'");
  assert.equal((await h.invoke('/read')).status,409);
  assert.equal(pause.mock.callCount(),1);
});
