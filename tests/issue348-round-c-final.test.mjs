import test from 'node:test';
import assert from 'node:assert/strict';
import {email,successorJobId,round} from './helpers/issue348-release-b-fixture.mjs';
import {
  assertCDetailAdmission,
  assertCDetailProved,
  noticeClock,
  orderedSuccessorDetailIds,
  paused,
  require,
  setupCDetailAdmission,
  setupCDetailProof,
  setupCFinalAdmission,
  successorDetailItems,
  verifyMixedRoundReplay
} from './issue348-round-fixtures.mjs';

for(const withDetail of [false,true]) test(`release C FINAL manifest reads all sealed journals (${withDetail?'one DETAIL':'empty DETAIL'})`,async t=>{
  const {readReleaseCFinalManifest}=require('../dist/sheets/release-c-final-manifest.js');
  const h=withDetail?await setupCDetailProof(t,{items:[successorDetailItems[1]]}):await setupCDetailAdmission(t);
  if(!withDetail) await assertCDetailAdmission(h,await h.run(),[]);
  const scope=await h.read(`SELECT p.round_id,p.spreadsheet_id,p.c_job_id,p.c_expense_id,p.c_source_revision,p.c_source_digest,
    p.receipt_digest,p.plan_digest,p.plan_json,c.continuous_sheet_id AS daily_sheet_id,c.continuous_sheet_name AS daily_sheet_name,
    c.raw_sheet_id,c.raw_sheet_name,c.detail_sheet_id,c.detail_sheet_name
    FROM serial_pilot_release_c_detail_transition p JOIN continuous_daily_cutovers c ON c.spreadsheet_id=p.spreadsheet_id
    WHERE p.round_id=?`,round);
  const before=h.posts();
  if(withDetail){
    assert.equal(await readReleaseCFinalManifest(h.db,scope),null);
    await assertCDetailProved(h,await h.runProof());
  }
  const result=await readReleaseCFinalManifest(h.db,scope);
  const entities=['exp_c','exp_c'];
  if(withDetail) entities.push('exp_c|item_c_z');
  assert.deepEqual(result?.projections.map(row=>row.entity_id),entities);
  assert.deepEqual(result.projections.map(row=>row.ordinal),withDetail?[0,1,2]:[0,1]);
  assert.equal(result.detailRows===null,!withDetail);
  assert.equal(await readReleaseCFinalManifest(h.db,{...scope,receipt_digest:'0'.repeat(64)}),null);
  assert.equal(h.posts(),before);
});

for(const workerd of [false,true])test(`release C FINAL independently proves two ordered DETAIL rows (${workerd?'Workerd':'SQLite'})`,async t=>{
  const h=await setupCFinalAdmission(t,{withRecurring:true,workerd});
  const before={state:await h.state(),pace:await h.pacing(),reads:h.reads(),posts:h.posts()};
  const prior=await h.read('SELECT detail_proof_digest FROM serial_pilot_release_c_detail_recurring_ready_projection_receipts');
  const row=h.detailGrid.formula.find(row=>String(row[25]).includes(orderedSuccessorDetailIds[1]));
  assert.ok(row);
  const retained=row[25];
  row[25]='synthetic drift in final ordered DETAIL';
  assert.deepEqual(await h.runFinal(),{outcome:'RECONCILE'});
  row[25]=retained;
  const {result,budget}=await h.metered();
  assert.equal(result.outcome,'C_FINAL_ADMITTED');
  assert.equal(result.itemCount,2);
  const record=await h.read('SELECT projection_manifest FROM serial_pilot_release_c_final_admissions WHERE round_id=?',round);
  const manifest=JSON.parse(record.projection_manifest);
  assert.deepEqual(manifest.map(entry=>[entry[0],entry[1],entry[2]]),[
    [0,'exp_c','DAILY'],[1,'exp_c','EXPENSE_RAW'],
    [2,'exp_c|'+orderedSuccessorDetailIds[0],'DETAIL'],[3,'exp_c|'+orderedSuccessorDetailIds[1],'DETAIL'],
  ]);
  assert.equal(manifest[3][18],prior.detail_proof_digest);
  assert.deepEqual(await h.state(),before.state);
  assert.deepEqual(await h.pacing(),before.pace);
  await h.revokeFinal();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  assert.deepEqual(await h.history(),result);
  assert.ok(h.reads()>before.reads);
  assert.equal(h.posts(),before.posts);
  t.diagnostic(`C FINAL two DETAIL D1 ${budget.used.d1} business POST 0`);
});

function loseCFinalAdmissionReply(db,observe){
  return {
    prepare(sql){
      const statement=db.prepare(sql);
      if(!sql.startsWith('INSERT INTO serial_pilot_release_c_final_admissions'))return statement;
      return {bind(...args){
        const target=statement.bind(...args);
        return {run:async()=>{
          const result=await target.run();
          assert.equal(result.meta.changes,1);
          observe();
          throw Error('synthetic C FINAL admission D1 reply lost');
        }};
      }};
    },
    batch:statements=>db.batch(statements),
  };
}

for(const withDetail of [false,true]){
  const caseName=withDetail?'singleton DETAIL':'empty DETAIL';
  for(const workerd of [false,true]) test(`release C FINAL admission independently verifies ${caseName} (${workerd?'Workerd':'SQLite'})`,async t=>{
    const h=await setupCFinalAdmission(t,{workerd,withDetail});
    const before={posts:h.posts(),reads:h.reads(),state:await h.state(),pace:await h.pacing()};
    assert.deepEqual(await h.runFinal({cursorDigest:'1'.repeat(64)}),{outcome:'RECONCILE'});
    assert.equal(h.reads(),before.reads);
    let lost=false;
    if(!workerd) h.env.DB=loseCFinalAdmissionReply(h.db,()=>{lost=true;});
    const {result,budget}=await h.metered();
    assert.equal(result.outcome,'C_FINAL_ADMITTED');
    if(!workerd)assert.equal(lost,true);
    h.env.DB=h.db;
    const row=await h.read('SELECT * FROM serial_pilot_release_c_final_admissions WHERE round_id=?',round);
    assert.equal(row.admission_digest,result.admissionDigest);
    assert.equal(row.admission_token,result.admissionToken);
    assert.equal(result.itemCount,withDetail?1:0);
    assert.equal(JSON.parse(row.projection_manifest).length,result.itemCount+2);
    const after=h.reads();
    assert.ok(after>before.reads);
    assert.deepEqual(await h.runFinal(),result);
    await h.revokeFinal();
    h.env.CF_VERSION_METADATA={id:h.replacement};
    assert.deepEqual(await h.history(),result);
    assert.deepEqual(await h.history({leaseToken:h.replacement}),{outcome:'RECONCILE'});
    assert.deepEqual(await h.state(),before.state);
    assert.deepEqual(await h.pacing(),before.pace);
    assert.equal(h.reads(),after);
    assert.equal(h.posts(),before.posts);
    assert.equal((await h.read('SELECT count(*) AS total FROM serial_pilot_release_c_final_admissions')).total,1);
    t.diagnostic('C FINAL admission D1 '+budget.used.d1+' GET '+(after-before.reads)+' POST 0');
  });
}

for(const [workerd,parked,withRecurring] of [[false,false,false],[true,false,false],[true,true,false],[true,false,3]])test(
  `release C FINAL notice independently closes after paired PAUSE and READY (${parked?'parked B / ':withRecurring?'three DETAIL / ':''}${workerd?'Workerd':'SQLite'})`,async t=>{
  const {transitionReleaseCFinalNotice,readReleaseCFinalNotice,releaseCFinalNoticeReaderDigest}=
    require('../dist/sheets/release-c-final-notice.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const {stableNoticeTimestamp}=require('../dist/sheets/stable-edit-notice.js');
  const h=await setupCFinalAdmission(t,{workerd,parked,withRecurring});
  const admission=await h.runFinal();
  assert.equal(admission.outcome,'C_FINAL_ADMITTED');
  if(withRecurring===3){
    assert.equal(admission.itemCount,3);
    const record=await h.read('SELECT projection_manifest FROM serial_pilot_release_c_final_admissions WHERE round_id=?',round);
    assert.deepEqual(JSON.parse(record.projection_manifest).slice(2).map(row=>row[1]),
      orderedSuccessorDetailIds.map(item=>'exp_c|'+item));
  }
  await h.revokeFinal();
  const writer='3388bcda-9999-4999-8999-999999999999',observer='3388bcda-7777-4777-8777-777777777777';
  const writerGrant='87'.repeat(32),readerGrant='88'.repeat(32),externalFenceDigest='89'.repeat(32);
  const stable={...h.selection,admissionToken:admission.admissionToken,admissionDigest:admission.admissionDigest};
  const exact={roundId:round,cJobId:successorJobId,admissionToken:stable.admissionToken,admissionDigest:stable.admissionDigest,
    operationToken:stable.operationToken,leaseToken:stable.leaseToken,phase:'PAUSE',externalFenceDigest};
  const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  const nextNoticeSecond=noticeClock(t,h,workerd);
  await nextNoticeSecond(h.scope.ready_stamp);
  h.env.CF_VERSION_METADATA={id:writer};
  h.env.ISSUE348_ROUND_C_FINAL_NOTICE_ENABLED='true';
  h.configureClose({stage:'C_FINAL_NOTICE'});
  const issue=async(mode,grant,version,attempt=null,phase='PAUSE')=>h.db.prepare(`INSERT INTO serial_pilot_release_c_final_notice_grants
    (grant_digest,round_id,admission_token,admission_digest,phase,mode,observer_attempt_token,worker_version,reader_digest,
      external_fence_digest,approved_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+40 seconds'))`)
    .bind(grant,round,exact.admissionToken,exact.admissionDigest,phase,mode,attempt,version,
      await releaseCFinalNoticeReaderDigest(email,phase,mode),externalFenceDigest).run();
  const revoke=grant=>h.db.prepare(`UPDATE serial_pilot_release_c_final_notice_grants SET revoked_at=${now} WHERE grant_digest=?`).bind(grant).run();
  const run=async(mode,phase='PAUSE',grantDigest=mode==='OBSERVE'?readerGrant:writerGrant)=>{
    const budget=new InvocationBindingBudget({d1:50,queue:1});
    const result=await transitionReleaseCFinalNotice({...h.env,DB:budget.wrapD1(h.env.DB)},h.cJob,{...exact,phase,grantDigest},mode);
    return {result,d1:budget.snapshot().used.d1};
  };
  await assert.rejects(issue('DISPATCH',writerGrant,writer,null,'READY'),/FINAL notice grant unverified/);
  await issue('DISPATCH',writerGrant,writer);
  const before={state:await h.state(),pace:await h.pacing(),posts:h.posts(),reads:h.reads()};
  const sent=await run('DISPATCH');
  assert.deepEqual(sent.result,{outcome:'RECONCILE'});
  assert.equal(h.posts(),before.posts+1);
  const original=await h.read('SELECT a.*,s.dispatch_token FROM serial_pilot_release_c_final_notice_attempts a JOIN serial_pilot_release_c_final_notice_spends s USING(attempt_token)');
  assert.ok(original?.dispatch_token);
  assert.equal(original.next_status,paused);
  assert.deepEqual((await run('DISPATCH')).result,{outcome:'RECONCILE'});
  assert.equal(h.posts(),before.posts+1);
  await assert.rejects(issue('OBSERVE',readerGrant,observer,original.attempt_token),/FINAL notice grant unverified/);
  await revoke(writerGrant);
  h.env.CF_VERSION_METADATA={id:observer};
  await issue('OBSERVE',readerGrant,observer,original.attempt_token);
  const read=await run('OBSERVE');
  assert.equal(read.result.outcome,'C_FINAL_NOTICE_OBSERVED');
  assert.equal(read.result.phase,'PAUSE');
  const result=await h.read('SELECT * FROM serial_pilot_release_c_final_notice_receipts WHERE round_id=?',round);
  assert.equal(result.observation_digest,read.result.observationDigest);
  assert.equal(result.attempt_token,original.attempt_token);
  assert.equal(result.dispatch_token,original.dispatch_token);
  assert.deepEqual(await h.state(),before.state);
  assert.deepEqual(await h.pacing(),before.pace);
  await revoke(readerGrant);
  h.env.CF_VERSION_METADATA={id:h.replacement};
  const after=h.reads();
  assert.deepEqual(await readReleaseCFinalNotice(h.env,{...exact,grantDigest:readerGrant},h.replacement),read.result);
  assert.equal(h.posts(),before.posts+1);
  assert.equal(h.reads(),after);
  t.diagnostic(`C FINAL PAUSE D1 ${sent.d1}/${read.d1} GET ${after-before.reads} POST 1/0`);

  const readyWriter='3388bcda-6666-4666-8666-666666666666',readyObserver='3388bcda-5555-4555-8555-555555555555';
  const readyWriterGrant='86'.repeat(32),readyReaderGrant='83'.repeat(32);
  await nextNoticeSecond(original.next_stamp);
  h.env.CF_VERSION_METADATA={id:readyWriter};
  h.configureClose({stage:'C_FINAL_NOTICE',phase:'READY'});
  await issue('DISPATCH',readyWriterGrant,readyWriter,null,'READY');
  const sentReady=await run('DISPATCH','READY',readyWriterGrant);
  assert.deepEqual(sentReady.result,{outcome:'RECONCILE'});
  assert.equal(h.posts(),before.posts+2);
  assert.deepEqual(await h.state(),before.state);
  const {default:workerEntry}=require('../dist/index.js');
  const deliver=async (queue,body=h.cJob)=>{
    let ack=0,retry=0;
    await workerEntry.queue({queue,messages:[{body,attempts:3,ack(){ack++;},retry(){retry++;}}]},h.env,{});
    return {ack,retry};
  };
  assert.deepEqual(await deliver('malipang-jobs'),{ack:0,retry:1});
  const ready=await h.read(`SELECT a.attempt_token,s.dispatch_token FROM serial_pilot_release_c_final_notice_attempts a
    JOIN serial_pilot_release_c_final_notice_spends s USING(attempt_token) WHERE a.phase='READY'`);
  assert.ok(ready?.dispatch_token);
  await revoke(readyWriterGrant);
  h.env.CF_VERSION_METADATA={id:readyObserver};
  await issue('OBSERVE',readyReaderGrant,readyObserver,ready.attempt_token,'READY');
  let lost=false;
  if(!workerd){
    h.env.DB={
      prepare(sql){
        const statement=h.db.prepare(sql);
        if(!sql.startsWith('INSERT INTO serial_pilot_release_c_final_notice_observations'))return statement;
        return {bind(...args){
          const target=statement.bind(...args);
          return {run:async()=>{
            const applied=await target.run();
            assert.equal(applied.meta.changes,1);
            lost=true;
            throw Error('synthetic C FINAL READY D1 reply lost');
          }};
        }};
      },
      batch:statements=>h.db.batch(statements),
    };
  }
  const confirmed=await run('OBSERVE','READY',readyReaderGrant);
  assert.equal(confirmed.result.outcome,'C_FINAL_NOTICE_OBSERVED');
  if(!workerd)assert.ok(lost);
  h.env.DB=h.db;
  const closed=await h.read('SELECT * FROM serial_pilot_release_c_final_closed WHERE round_id=?',round);
  assert.equal(closed.observation_digest,confirmed.result.observationDigest);
  assert.equal(closed.operation_token,exact.operationToken);
  assert.equal(closed.lease_token,exact.leaseToken);
  assert.equal(await h.read("SELECT * FROM stable_workbook_claims WHERE spreadsheet_id='book'"),null);
  assert.deepEqual(await h.pacing(),before.pace);
  const observedReads=h.reads();
  assert.deepEqual((await run('OBSERVE','READY',readyReaderGrant)).result,confirmed.result);
  await revoke(readyReaderGrant);
  h.env.CF_VERSION_METADATA={id:h.replacement};
  assert.deepEqual(await readReleaseCFinalNotice(h.env,{...exact,phase:'READY',grantDigest:readyReaderGrant},h.replacement),confirmed.result);
  assert.deepEqual(await deliver('malipang-jobs'),{ack:1,retry:0});
  assert.deepEqual(await deliver('malipang-jobs-dlq'),{ack:1,retry:0});
  assert.deepEqual(await deliver('malipang-jobs',{...h.cJob,traceId:'stale-c-delivery'}),{ack:0,retry:1});
  assert.deepEqual(await deliver('malipang-jobs',{...h.cJob,traceId:undefined}),{ack:0,retry:1});
  assert.equal(h.reads(),observedReads);
  assert.equal(h.posts(),before.posts+2);
  t.diagnostic(`C FINAL READY D1 ${sentReady.d1}/${confirmed.d1} GET ${observedReads-after} POST 1/0`);

  await verifyMixedRoundReplay(h,parked,readyObserver);
  if(parked){
    const {decodeAtomicDailyPayload}=require('../dist/sheets/atomic-daily-template.js');
    const {decodeLedgerCarrier}=require('../dist/sheets/atomic-expense-ledger-template.js');
    const watched=['exp_b','exp_c','exp_reconcile','exp_not_started'];
    const counts=expense=>[
      h.daily.formula.filter(row=>decodeAtomicDailyPayload(row[24])?.expenseId===expense).length,
      h.rawGrid.formula.filter(row=>decodeLedgerCarrier(row[25])?.expenseId===expense).length,
      h.detailGrid.formula.filter(row=>decodeLedgerCarrier(row[25])?.expenseId===expense).length,
    ];
    const journals=await h.db.prepare(`SELECT entity_id,projection,state FROM stable_projection_writes
      WHERE entity_type='EXPENSE' AND entity_id IN (?,?,?,?) ORDER BY entity_id,projection`).bind(...watched).all();
    assert.deepEqual(watched.map(counts),[[0,0,0],[1,1,0],[0,0,0],[0,0,0]]);
    assert.deepEqual(journals.results,[
      {entity_id:'exp_c',projection:'DAILY',state:'VERIFIED'},
      {entity_id:'exp_c',projection:'EXPENSE_RAW',state:'VERIFIED'},
    ]);
  }
  assert.equal(h.posts(),before.posts+2);
});
