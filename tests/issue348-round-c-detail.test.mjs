import test from 'node:test';
import assert from 'node:assert/strict';
import {releaseBFixture,email,successorJobId,round} from './helpers/issue348-release-b-fixture.mjs';
import {
  assertCDetailAdmission,
  assertCDetailContinued,
  assertCDetailLedgerRetained,
  assertCDetailPaused,
  assertCDetailProved,
  assertCDetailReadyRecorded,
  interceptCDetailLedger,
  orderedSuccessorDetailIds,
  protectedCDailyFences,
  require,
  setupCDetailAdmission,
  setupCDetailContinuation,
  setupCDetailLedger,
  setupCDetailPause,
  setupCDetailProof,
  setupCDetailReady,
  successorDetailItems
} from './issue348-round-fixtures.mjs';

test('release C DETAIL admission installs an independently checked release schema',t=>{
  const h=releaseBFixture(t);
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_detail_admission_integrity').get()?.verified,1);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS count FROM serial_pilot_release_c_detail_plans').get().count,0);
});

function interceptCDetailAdmission(db,hook){
  return {
    prepare(sql){
      const statement=db.prepare(sql);
      if(!sql.startsWith('INSERT INTO serial_pilot_release_c_detail_plans'))return statement;
      return {bind(...args){
        const target=statement.bind(...args);
        return {first:(...fields)=>hook(()=>target.first(...fields))};
      }};
    },
    batch:statements=>db.batch(statements),
  };
}

test('release C DETAIL admission records an empty FINAL cursor with the original RAW hold',async t=>{
  const h=await setupCDetailAdmission(t),posts=h.posts();
  const {result,budget}=await h.metered();
  await assertCDetailAdmission(h,result,[]);
  assert.equal(h.posts(),posts);
  t.diagnostic('C empty DETAIL D1='+budget.used.d1);
});

test('release C DETAIL admission seals canonical order and recovers only one winning lease',async t=>{
  const h=await setupCDetailAdmission(t,{items:successorDetailItems}),posts=h.posts();
  await assert.rejects(h.issue('a8'.repeat(32),h.replacement),/C DETAIL grant unverified/);
  await assert.rejects(h.db.prepare(`INSERT INTO serial_pilot_release_c_detail_plans
    (round_id,grant_digest,ready_digest,admission_token,plan_json,plan_digest,receipt_digest,operation_token,lease_token,
      pacing_limit,pacing_total_admissions,admitted_at,lease_until)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+15 minutes'))`)
    .bind(round,h.grant,h.prior.raw_ready_digest,crypto.randomUUID(),JSON.stringify([...orderedSuccessorDetailIds].reverse()),
      '9e'.repeat(32),'9f'.repeat(32),crypto.randomUUID(),crypto.randomUUID(),55,h.previousPacing.total_admissions+1).run(),
  /C DETAIL admission unverified/);
  let applied=0;
  h.env.DB=interceptCDetailAdmission(h.db,async apply=>{
    if(await apply())applied++;
    throw Error('synthetic committed first DETAIL reply lost');
  });
  const [a,b]=await Promise.all([h.metered(),h.metered()]);
  const won=[a,b].filter(entry=>entry.result.outcome==='C_DETAIL_ADMITTED');
  assert.equal(won.length,1);
  assert.equal(applied,1);
  const {result,budget}=won[0];
  await assertCDetailAdmission(h,result,orderedSuccessorDetailIds);
  await h.revokeDetail();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const reads=h.reads();
  const history=await h.history();
  assert.equal(history.receiptDigest,result.receiptDigest);
  assert.equal(history.outcome,'C_DETAIL_ADMISSION_HISTORY');
  assert.equal(history.operationToken,undefined);
  assert.equal((await h.readRawReady()).readyDigest,h.prior.raw_ready_digest);
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts);
  t.diagnostic('C nonempty DETAIL D1='+budget.used.d1);
});

test('release C DETAIL admission keeps the RAW hold on late READY, report, or source changes',async t=>{
  const h=await setupCDetailAdmission(t,{items:successorDetailItems}),posts=h.posts(),report=h.expenseClean.find(row=>row[1]==='exp_c');
  const amount=report[3];
  h.atFinalCNotice(()=>{report[3]=0;});
  assert.deepEqual(await h.run(),{outcome:'UNVERIFIED'});
  assert.equal(report[3],0);
  report[3]=amount;
  h.atFinalCNotice(()=>h.changeNoticeStamp('2025-01-01 01:00:00'));
  assert.deepEqual(await h.run(),{outcome:'UNVERIFIED'});
  h.changeNoticeStamp(h.prior.raw_ready_stamp);
  let reached=false;
  h.env.DB=interceptCDetailAdmission(h.db,async apply=>{
    reached=true;
    await h.db.prepare("UPDATE expense_document_items SET description='updated after read' WHERE item_id='item_c_z'").run();
    return apply();
  });
  assert.deepEqual(await h.run(),{outcome:'UNVERIFIED'});
  assert.equal(reached,true);
  assert.equal(await h.read('SELECT round_id FROM serial_pilot_release_c_detail_plans'),null);
  assert.deepEqual(await h.state(),h.before);
  assert.deepEqual(await h.pacing(),h.previousPacing);
  assert.equal(h.posts(),posts);
});

test('release C DETAIL PAUSE installs an independently checked release schema',t=>{
  const h=releaseBFixture(t);
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_detail_pause_integrity').get()?.verified,1);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS count FROM serial_pilot_release_c_detail_pause_attached').get().count,0);
});

function interceptCDetailPause(db,suffix,hook){
  return {
    prepare(sql){
      const statement=db.prepare(sql);
      if(!sql.startsWith(`INSERT INTO serial_pilot_release_c_detail_pause_${suffix}`))return statement;
      return {bind(...args){
        const target=statement.bind(...args);
        return {first:(...fields)=>hook(()=>target.first(...fields))};
      }};
    },
    batch:statements=>db.batch(statements),
  };
}

test('release C DETAIL PAUSE attaches only the first item after one lost notice reply',async t=>{
  const h=await setupCDetailPause(t),posts=h.posts(),reads=h.reads();
  assert.deepEqual(await h.run('DISPATCH',{itemId:orderedSuccessorDetailIds[1]}),{outcome:'RECONCILE'});
  assert.deepEqual(await h.run('DISPATCH',{stageIndex:2}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  const send=await h.metered('DISPATCH');
  assert.deepEqual(send.result,{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  await h.chooseObserver();
  const carrier=h.raw.formula[h.prior.ledger_target_row-1],marker=carrier[25];
  h.atFinalCNotice(()=>{carrier[25]=null;});
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  assert.equal(carrier[25],null);
  carrier[25]=marker;
  let lost=false;
  h.env.DB=interceptCDetailPause(h.db,'results',async apply=>{
    lost=!!await apply();
    throw Error('synthetic committed C DETAIL PAUSE reply lost');
  });
  const observed=await h.metered('OBSERVE');
  await assertCDetailPaused(h,observed.result);
  assert.equal(lost,true);
  await h.revokePause(h.readerGrant);
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const historyReads=h.reads();
  assert.equal((await h.history()).pauseDigest,observed.result.pauseDigest);
  assert.equal((await h.history(h.readerGrant)).pauseDigest,observed.result.pauseDigest);
  assert.equal((await h.readCDetailAdmission()).receiptDigest,h.p.receipt_digest);
  assert.equal(h.reads(),historyReads);
  assert.equal(h.posts(),posts+1);
  t.diagnostic('C DETAIL PAUSE D1 dispatch='+send.budget.used.d1+' observe='+observed.budget.used.d1);
});

test('release C DETAIL PAUSE leaves claim blank on a partial notice pair',async t=>{
  const h=await setupCDetailPause(t,{partial:true}),posts=h.posts();
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  await h.chooseObserver();
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  assert.deepEqual(await h.state(),h.beforeDetailPause);
  assert.equal(await h.read('SELECT operation_token FROM serial_pilot_release_c_detail_pause_results'),null);
  assert.equal(h.posts(),posts+1);
});

test('release C DETAIL PAUSE leaves the retained spend at zero POST after withdrawal',async t=>{
  const h=await setupCDetailPause(t),posts=h.posts();
  let spent=false;
  h.env.DB=interceptCDetailPause(h.db,'spends',async apply=>{
    const original=await apply();
    spent=!!original;
    await h.revokePause();
    return original;
  });
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(spent,true);
  assert.equal(h.posts(),posts);
  assert.ok(await h.read('SELECT operation_token FROM serial_pilot_release_c_detail_pause_spends'));
  assert.equal(await h.read('SELECT operation_token FROM serial_pilot_release_c_detail_pause_results'),null);
  assert.deepEqual(await h.state(),h.beforeDetailPause);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts);
});

test('release C DETAIL PAUSE denies an empty FINAL cursor without reading Sheets',async t=>{
  const h=await setupCDetailAdmission(t);
  const final=await h.run();
  await assertCDetailAdmission(h,final,[]);
  const p=await h.read('SELECT * FROM serial_pilot_release_c_empty_detail_final_cursors');
  const {transitionReleaseCDetailPause,releaseCDetailPauseReaderDigest}=require('../dist/sheets/release-c-detail-pause.js');
  const version='8bc99c11-2222-4222-8222-222222222222',grant='d1'.repeat(32),fence='f3'.repeat(32);
  h.env.CF_VERSION_METADATA={id:version};
  h.env.ISSUE348_ROUND_C_DETAIL_PAUSE_ENABLED='true';
  await assert.rejects(h.db.prepare(`INSERT INTO serial_pilot_release_c_detail_pause_grants
    (grant_digest,round_id,receipt_digest,plan_digest,operation_token,lease_token,stage_index,item_id,worker_version,reader_digest,
     external_fence_digest,mode,approved_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,'DISPATCH',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'))`)
    .bind(grant,round,p.receipt_digest,p.plan_digest,p.raw_operation_token,p.raw_lease_token,1,'item_synthetic',version,
      await releaseCDetailPauseReaderDigest(email,'DISPATCH'),fence).run(),/DETAIL PAUSE grant unverified/);
  const reads=h.reads(),posts=h.posts();
  assert.deepEqual(await transitionReleaseCDetailPause(h.env,{kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',
    entityVersion:1,traceId:'trace-c'},{roundId:round,cJobId:successorJobId,receiptDigest:p.receipt_digest,planDigest:p.plan_digest,
    operationToken:p.raw_operation_token,leaseToken:p.raw_lease_token,stageIndex:1,itemId:'item_synthetic',grantDigest:grant,
    externalFenceDigest:fence},'DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts);
  assert.deepEqual(await h.state(),h.before);
});

test('release C DETAIL ledger installs an independently checked release schema',t=>{
  const h=releaseBFixture(t);
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_detail_ledger_integrity').get()?.verified,1);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS count FROM serial_pilot_release_c_detail_ledger_spent').get().count,0);
});

test('release C DETAIL ledger sends only the first item and retains the journal after a lost provider reply',async t=>{
  const h=await setupCDetailLedger(t),posts=h.posts(),reads=h.reads();
  await assert.rejects(h.issue('59'.repeat(32),h.replacement),/DETAIL ledger grant unverified/);
  assert.deepEqual(await h.run({itemId:orderedSuccessorDetailIds[1]}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  const {result,budget}=await h.metered();
  assert.deepEqual(result,{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  const d=await assertCDetailLedgerRetained(h,true);
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  await h.revokeLedger();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const after=h.reads();
  assert.deepEqual(await h.history(),{outcome:'C_DETAIL_LEDGER_HISTORY',requestDigest:d.ledger_request_digest,evidence:'DISPATCH_RECORDED'});
  assert.equal((await h.readDetailPause()).pauseDigest,h.attached.detail_pause_digest);
  assert.equal(h.reads(),after);
  t.diagnostic('C DETAIL ledger D1 '+budget.used.d1);
});

test('release C DETAIL ledger keeps the spent intent without POST if the D1 spend reply is lost',async t=>{
  const h=await setupCDetailLedger(t),posts=h.posts();
  let stored=false;
  h.env.DB=interceptCDetailLedger(h.db,'spends',async apply=>{
    assert.ok(await apply());
    stored=true;
    throw Error('synthetic committed C DETAIL spend acknowledgement lost');
  });
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(stored,true);
  await assertCDetailLedgerRetained(h,true);
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts);
});

test('release C DETAIL ledger blocks late installed report drift after durable preparation',async t=>{
  const h=await setupCDetailLedger(t),posts=h.posts();
  let prepared=false;
  h.env.DB=interceptCDetailLedger(h.db,'preparations',async apply=>{
    const result=await apply();
    prepared=!!result;
    h.changeInstalledReportFormula('=SUM(9,9)');
    return result;
  });
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(prepared,true);
  await assertCDetailLedgerRetained(h,false);
  assert.equal(h.posts(),posts);
});

test('release C DETAIL ledger denies an empty FINAL cursor without reading Sheets',async t=>{
  const h=await setupCDetailAdmission(t);
  await assertCDetailAdmission(h,await h.run(),[]);
  const p=await h.read('SELECT * FROM serial_pilot_release_c_empty_detail_final_cursors');
  const {dispatchReleaseCDetailLedger,releaseCDetailLedgerWriterDigest}=require('../dist/sheets/release-c-detail-ledger.js');
  const writer='88883377-2222-4222-8222-222222222222',grant='57'.repeat(32),fence=protectedCDailyFences.get(t)??'f8'.repeat(32);
  h.env.CF_VERSION_METADATA={id:writer};
  h.env.ISSUE348_ROUND_C_DETAIL_LEDGER_ENABLED='true';
  await assert.rejects(h.db.prepare(`INSERT INTO serial_pilot_release_c_detail_ledger_grants
    (grant_digest,round_id,receipt_digest,plan_digest,pause_digest,operation_token,lease_token,stage_index,item_id,worker_version,
     writer_digest,external_fence_digest,approved_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'))`)
    .bind(grant,round,p.receipt_digest,p.plan_digest,p.raw_pause_digest,p.raw_operation_token,p.raw_lease_token,1,'item_synthetic',
      writer,await releaseCDetailLedgerWriterDigest(email),fence).run(),/DETAIL ledger grant unverified/);
  const reads=h.reads(),posts=h.posts();
  assert.deepEqual(await dispatchReleaseCDetailLedger(h.env,{kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',
    entityVersion:1,traceId:'trace-c'},{roundId:round,cJobId:successorJobId,receiptDigest:p.receipt_digest,planDigest:p.plan_digest,
    pauseDigest:p.raw_pause_digest,operationToken:p.raw_operation_token,leaseToken:p.raw_lease_token,stageIndex:1,itemId:'item_synthetic',
    grantDigest:grant,externalFenceDigest:fence}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts);
  assert.deepEqual(await h.state(),h.before);
});

test('release C DETAIL proof installs an independently checked release schema',t=>{
  const h=releaseBFixture(t);
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_detail_proof_integrity').get()?.verified,1);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM serial_pilot_release_c_detail_proof_positive').get().n,0);
});

test('release C DETAIL proof verifies the first applied row, with no POST even if the exact D1 reply is lost',async t=>{
  const h=await setupCDetailProof(t),posts=h.posts();
  await assert.rejects(h.issueProof('5b'.repeat(32),h.replacement),/DETAIL proof grant unverified/);
  await assert.rejects(h.db.prepare("UPDATE stable_projection_writes SET state='VERIFIED' WHERE rowid=?")
    .bind(h.spent.ledger_journal_rowid).run(),/journal (?:fenced|retained)/);
  let stored=false;
  h.env.DB=interceptCDetailLedger(h.db,'proofs',async apply=>{
    assert.ok(await apply());
    stored=true;
    throw Error('synthetic committed C DETAIL proof acknowledgement lost');
  },'serial_pilot_release_c_detail_');
  const {result,budget}=await h.meterProof();
  assert.equal(stored,true);
  await assertCDetailProved(h,result);
  h.env.DB=h.db;
  await h.revokeProof();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const reads=h.reads();
  assert.equal((await h.proofHistory()).proofDigest,result.proofDigest);
  assert.equal((await h.readDetailPause()).pauseDigest,h.attached.detail_pause_digest);
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts);
  t.diagnostic('C DETAIL proof D1 '+budget.used.d1);
});

test('release C DETAIL proof holds the original journal after late carrier or report drift and denied settlement',async t=>{
  const h=await setupCDetailProof(t),posts=h.posts(),target=h.spent.ledger_target_row-1;
  const state=async()=>{
    const j=await h.read('SELECT state FROM stable_projection_writes WHERE rowid=?',h.spent.ledger_journal_rowid);
    assert.equal(j.state,'IN_FLIGHT');
    assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_detail_proofs')).n,0);
    assert.equal(h.posts(),posts);
    assert.deepEqual(await h.state(),h.beforeDetailLedger);
  };
  for(const drift of ['carrier','header','report','next-item']){
    let restore;
    h.atFinalCNotice(()=>{
      if(drift==='carrier'){
        const values=[h.detailGrid.formula[target][25],h.detailGrid.effective[target][25]];
        h.detailGrid.formula[target][25]=h.detailGrid.effective[target][25]='synthetic missing DETAIL carrier';
        restore=()=>{[h.detailGrid.formula[target][25],h.detailGrid.effective[target][25]]=values;};
      }else if(drift==='header'){
        h.changeCombinedDetailHeader('synthetic unrelated key');
        restore=()=>h.changeCombinedDetailHeader('Expense_ID');
      }else if(drift==='report'){
        h.changeInstalledReportFormula('=SUM(9,9)');
        restore=()=>h.changeInstalledReportFormula('=SUM(1,2)');
      }else{
        restore=h.addPrematureCDetail(orderedSuccessorDetailIds[1]);
      }
    });
    assert.deepEqual(await h.runProof(),{outcome:'RECONCILE'},drift);
    assert.equal(typeof restore,'function',drift);
    restore();
    await state();
  }
  let rejected=false;
  h.env.DB=interceptCDetailLedger(h.db,'proofs',async apply=>{
    await h.revokeProof();
    await assert.rejects(apply(),/DETAIL proof unverified/);
    rejected=true;
    throw Error('synthetic denied late DETAIL settlement');
  },'serial_pilot_release_c_detail_');
  assert.deepEqual(await h.runProof(),{outcome:'RECONCILE'});
  assert.equal(rejected,true);
  await state();
});

test('release C DETAIL READY installs an independently checked release schema',t=>{
  const h=releaseBFixture(t);
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_detail_ready_integrity').get()?.verified,1);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM serial_pilot_release_c_detail_ready_positive').get().n,0);
});

test('release C DETAIL READY sends one pair and recovers the independently recorded original receipt',async t=>{
  const h=await setupCDetailReady(t),posts=h.posts(),reads=h.reads();
  assert.deepEqual(await h.runReady('DISPATCH',{itemId:orderedSuccessorDetailIds[1]}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  const sent=await h.meterReady('DISPATCH');
  assert.deepEqual(sent.result,{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  assert.deepEqual(await h.runReady('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  await h.chooseObserver();
  let recorded=false;
  h.env.DB=interceptCDetailLedger(h.db,'results',async apply=>{
    assert.ok(await apply());
    recorded=true;
    throw Error('synthetic committed C DETAIL READY receipt acknowledgement lost');
  },'serial_pilot_release_c_detail_ready_');
  const observed=await h.meterReady('OBSERVE');
  assert.equal(recorded,true);
  await assertCDetailReadyRecorded(h,observed.result);
  h.env.DB=h.db;
  await h.revoke(h.readerGrant);
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const after=h.reads();
  assert.equal((await h.readyHistory()).readyDigest,observed.result.readyDigest);
  assert.equal((await h.readyHistory(h.writerGrant)).readyDigest,observed.result.readyDigest);
  assert.equal((await h.proofHistory()).proofDigest,h.detailProof.proofDigest);
  assert.equal(h.reads(),after);
  assert.equal(h.posts(),posts+1);
  t.diagnostic('C DETAIL READY D1 '+sent.budget.used.d1+'/'+observed.budget.used.d1);
});

async function assertCDetailReadyHeld(h) {
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_detail_ready_results')).n,0);
  assert.equal((await h.read('SELECT state FROM stable_projection_writes WHERE rowid=?',h.spent.ledger_journal_rowid)).state,'VERIFIED');
  assert.deepEqual(await h.state(),h.beforeDetailLedger);
  assert.deepEqual(await h.pacing(),h.paceBeforeDetailLedger);
  assert.equal(h.queue.length,0);
}

test('release C DETAIL READY rejects a partial pair and late grouped DETAIL or report drift',async t=>{
  const h=await setupCDetailReady(t,{partial:true}),posts=h.posts();
  assert.deepEqual(await h.runReady('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  const attempt=await h.read('SELECT ready_stamp FROM serial_pilot_release_c_detail_ready_spent');
  await h.chooseObserver();
  assert.deepEqual(await h.runReady('OBSERVE'),{outcome:'RECONCILE'});
  await assertCDetailReadyHeld(h);
  h.changeNoticeStamp(attempt.ready_stamp);
  for(const kind of ['header','carrier']){
    const target=h.spent.ledger_target_row-1;
    let restore;
    h.atFinalCNotice(()=>{
      if(kind==='header'){
        h.changeCombinedDetailHeader('late incorrect header');
        restore=()=>h.changeCombinedDetailHeader('Expense_ID');
      }else{
        const before=h.detailGrid.formula[target][25];
        h.detailGrid.formula[target][25]='late changed DETAIL marker';
        restore=()=>{h.detailGrid.formula[target][25]=before;};
      }
    });
    assert.deepEqual(await h.runReady('OBSERVE'),{outcome:'RECONCILE'},kind);
    assert.equal(typeof restore,'function');
    restore();
    await assertCDetailReadyHeld(h);
  }
  assert.equal(h.posts(),posts+1);
  assert.deepEqual(await h.runReady('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
});

test('release C DETAIL READY retains a lost D1 spend without granting a POST or replay',async t=>{
  const h=await setupCDetailReady(t),posts=h.posts();
  let committed=false;
  h.env.DB=interceptCDetailLedger(h.db,'spends',async apply=>{
    assert.ok(await apply());
    committed=true;
    throw Error('synthetic committed C DETAIL READY spend acknowledgement lost');
  },'serial_pilot_release_c_detail_ready_');
  assert.deepEqual(await h.runReady('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(committed,true);
  h.env.DB=h.db;
  assert.deepEqual(await h.runReady('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts);
  await h.chooseObserver();
  assert.deepEqual(await h.runReady('OBSERVE'),{outcome:'RECONCILE'});
  await assertCDetailReadyHeld(h);
  assert.equal(h.posts(),posts);
});

test('release C DETAIL continuation installs an independently checked release schema',t=>{
  const h=releaseBFixture(t);
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_detail_continuation_integrity').get()?.verified,1);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM serial_pilot_release_c_detail_final_cursors').get().n,0);
});

test('release C DETAIL continuation atomically admits only the next item and recovers the exact lost D1 reply',async t=>{
  const h=await setupCDetailContinuation(t),posts=h.posts();
  await assert.rejects(h.issueContinuation('5f'.repeat(32),h.replacement),/DETAIL continuation grant unverified/);
  assert.deepEqual(await h.runContinuation({priorItemId:orderedSuccessorDetailIds[1]}),{outcome:'RECONCILE'});
  let stored=false;
  h.env.DB=interceptCDetailLedger(h.db,'continuations',async apply=>{
    assert.ok(await apply());
    stored=true;
    throw Error('synthetic committed C DETAIL continuation acknowledgement lost');
  },'serial_pilot_release_c_detail_');
  const {result,budget}=await h.meterContinuation();
  assert.equal(stored,true);
  await assertCDetailContinued(h,result,false);
  h.env.DB=h.db;
  await assert.rejects(h.db.prepare("UPDATE stable_workbook_claims SET notice_stamp='synthetic stale PAUSE' WHERE operation_token=?")
    .bind(result.operationToken).run(),/next DETAIL claim fenced/);
  assert.deepEqual(await h.runContinuation(),{outcome:'RECONCILE'});
  await h.revokeContinuation();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const reads=h.reads();
  assert.equal((await h.continuationHistory()).continuationDigest,result.continuationDigest);
  assert.equal((await h.readyHistory()).readyDigest,h.ready.readyDigest);
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts);
  t.diagnostic('C DETAIL continuation next D1 '+budget.used.d1);
});

test('release C DETAIL continuation records FINAL only for the completed singleton after a fresh paired read',async t=>{
  const h=await setupCDetailContinuation(t,{single:true,prodProfile:true}),posts=h.posts(),reads=h.reads();
  assert.deepEqual(await h.runContinuation({priorLeaseToken:'88883377-7777-4777-8777-777777777777'}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  let restore;
  h.atFinalCNotice(()=>{restore=h.addPrematureCDetail('item_unplanned');});
  assert.deepEqual(await h.runContinuation(),{outcome:'RECONCILE'});
  assert.equal(typeof restore,'function');
  restore();
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_detail_continuations')).n,0);
  assert.deepEqual(await h.state(),h.beforeContinuation);
  const {result,budget}=await h.meterContinuation();
  await assertCDetailContinued(h,result,true);
  assert.equal(h.posts(),posts);
  t.diagnostic('C DETAIL continuation FINAL D1 '+budget.used.d1);
});
