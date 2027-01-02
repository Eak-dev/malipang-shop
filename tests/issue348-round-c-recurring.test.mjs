import test from 'node:test';
import assert from 'node:assert/strict';
import {releaseBFixture,successorJobId,round,workerdFixture} from './helpers/issue348-release-b-fixture.mjs';
import {
  assertCRecurringDetailHandoff,
  assertCRecurringDetailPaused,
  assertCRecurringDetailReady,
  interceptCDetailLedger,
  orderedSuccessorDetailIds,
  setupCRecurringDetailHandoff,
  setupCRecurringDetailLedger,
  setupCRecurringDetailPause,
  setupCRecurringDetailReady
} from './issue348-round-fixtures.mjs';

test('release C recurring DETAIL PAUSE installs an independently checked release schema',t=>{
  const h=releaseBFixture(t);
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_detail_recurring_pause_integrity').get()?.verified,1);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM serial_pilot_release_c_detail_recurring_pause_attached').get().n,0);
});

test('release C recurring DETAIL PAUSE attaches the exact second ordinal once after independent observation',async t=>{
  const h=await setupCRecurringDetailPause(t,{prodProfile:true}),posts=h.posts(),reads=h.reads();
  assert.deepEqual(await h.runRecurringPause('DISPATCH',{itemId:orderedSuccessorDetailIds[2]}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  const sent=await h.meterRecurringPause('DISPATCH');
  assert.deepEqual(sent.result,{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  assert.deepEqual(await h.runRecurringPause('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  await h.chooseObserver();
  let stored=false;
  h.env.DB=interceptCDetailLedger(h.db,'results',async apply=>{
    assert.ok(await apply());
    stored=true;
    throw Error('synthetic committed recurring C DETAIL PAUSE acknowledgment lost');
  },'serial_pilot_release_c_detail_recurring_pause_');
  const observed=await h.meterRecurringPause('OBSERVE');
  assert.equal(stored,true);
  await assertCRecurringDetailPaused(h,observed.result);
  h.env.DB=h.db;
  await h.revoke(h.readerGrant);
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const readback=h.reads();
  assert.equal((await h.recurringPauseHistory()).pauseDigest,observed.result.pauseDigest);
  assert.equal((await h.recurringPauseHistory(h.writerGrant)).pauseDigest,observed.result.pauseDigest);
  assert.equal((await h.readyHistory()).readyDigest,h.ready.readyDigest);
  assert.equal(h.reads(),readback);
  assert.equal(h.posts(),posts+1);
  t.diagnostic('C recurring DETAIL PAUSE D1 '+sent.budget.used.d1+'/'+observed.budget.used.d1);
});

async function assertCRecurringDetailPauseHeld(h) {
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_detail_recurring_pause_results')).n,0);
  assert.deepEqual(await h.state(),h.beforeRecurringPause);
  assert.deepEqual(await h.pacing(),h.paceBeforeRecurringPause);
  assert.equal(h.queue.length,0);
}

test('release C recurring DETAIL PAUSE rejects a partial pair and late completed-prefix drift',async t=>{
  const h=await setupCRecurringDetailPause(t,{partial:true}),posts=h.posts();
  assert.deepEqual(await h.runRecurringPause('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  const attempt=await h.read('SELECT pause_stamp FROM serial_pilot_release_c_detail_recurring_pause_spent');
  await h.chooseObserver();
  assert.deepEqual(await h.runRecurringPause('OBSERVE'),{outcome:'RECONCILE'});
  await assertCRecurringDetailPauseHeld(h);
  h.changeNoticeStamp(attempt.pause_stamp);
  let changed=false;
  h.atFinalCNotice(()=>{
    changed=true;
    h.detailGrid.formula[h.spent.ledger_target_row-1][25]='late damaged first DETAIL';
  });
  assert.deepEqual(await h.runRecurringPause('OBSERVE'),{outcome:'RECONCILE'});
  assert.equal(changed,true);
  await assertCRecurringDetailPauseHeld(h);
  assert.equal(h.posts(),posts+1);
});

test('release C recurring DETAIL PAUSE preserves a lost spend receipt with zero POST and no replay',async t=>{
  const h=await setupCRecurringDetailPause(t),posts=h.posts();
  let spent=false;
  h.env.DB=interceptCDetailLedger(h.db,'spends',async apply=>{
    assert.ok(await apply());
    spent=true;
    throw Error('synthetic committed recurring C NOTICE spend acknowledgment lost');
  },'serial_pilot_release_c_detail_recurring_pause_');
  assert.deepEqual(await h.runRecurringPause('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(spent,true);
  h.env.DB=h.db;
  assert.deepEqual(await h.runRecurringPause('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts);
  await h.chooseObserver();
  assert.deepEqual(await h.runRecurringPause('OBSERVE'),{outcome:'RECONCILE'});
  await assertCRecurringDetailPauseHeld(h);
  assert.equal(h.posts(),posts);
});

test('release C recurring DETAIL ledger sends and proves the next ordered business row exactly once',async t=>{
  const h=await setupCRecurringDetailLedger(t),posts=h.posts();
  const sent=await h.metered(h.send);
  assert.deepEqual(sent.result,{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  assert.equal((await h.spent()).ledger_state,'IN_FLIGHT');
  assert.deepEqual(await h.send(),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  const selection=await h.choose();
  let late=false;
  h.atFinalCNotice(()=>{
    late=true;
    h.changeCombinedDetailHeader('changed header');
  });
  assert.deepEqual(await h.observe(selection),{outcome:'RECONCILE'});
  assert.equal(late,true);
  assert.equal((await h.spent()).ledger_state,'IN_FLIGHT');
  h.changeCombinedDetailHeader('Expense_ID');
  h.env.DB=interceptCDetailLedger(h.db,'proofs',async apply=>{
    assert.ok(await apply());
    throw Error('synthetic committed recurring C DETAIL proof acknowledgment lost');
  },'serial_pilot_release_c_detail_recurring_ledger_');
  const observed=await h.metered(env=>h.observe(selection,env));
  assert.equal(observed.result.outcome,'C_RECURRING_DETAIL_LEDGER_VERIFIED');
  assert.equal(observed.result.itemId,orderedSuccessorDetailIds[1]);
  assert.equal(observed.result.stageIndex,2);
  assert.equal((await h.spent()).ledger_state,'VERIFIED');
  assert.deepEqual(await h.state(),h.chosen);
  h.env.DB=h.db;
  await h.revokeBusiness(h.readerGrant);
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const reads=h.reads();
  assert.equal((await h.readLedgerProof(selection)).proofDigest,observed.result.proofDigest);
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts+1);
  t.diagnostic('C recurring DETAIL ledger D1 '+sent.budget.used.d1+'/'+observed.budget.used.d1);
});

test('release C recurring DETAIL ledger keeps one spend after lost D1 reply with zero outbound write',async t=>{
  const h=await setupCRecurringDetailLedger(t),posts=h.posts();
  let committed=false;
  h.env.DB=interceptCDetailLedger(h.db,'spends',async apply=>{
    assert.ok(await apply());
    committed=true;
    throw Error('synthetic committed recurring C DETAIL spend acknowledgment lost');
  },'serial_pilot_release_c_detail_recurring_ledger_');
  assert.deepEqual(await h.send(),{outcome:'RECONCILE'});
  assert.equal(committed,true);
  h.env.DB=h.db;
  const original=await h.spent();
  assert.deepEqual(await h.send(),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts);
  const selection=await h.choose();
  assert.deepEqual(await h.observe(selection),{outcome:'RECONCILE'});
  assert.deepEqual(await h.spent(),original);
  assert.equal(original.ledger_state,'IN_FLIGHT');
  assert.deepEqual(await h.state(),h.chosen);
  assert.equal(h.posts(),posts);
});

test('release C recurring DETAIL ledger requires the installed canonical schema and an original spend',t=>{
  const h=releaseBFixture(t),ddl=h.sqlite.prepare(`SELECT sql FROM sqlite_schema WHERE name='serial_pilot_release_c_detail_recurring_ledger_proof_apply'`).get();
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_detail_recurring_ledger_integrity').get()?.verified,1);
  h.sqlite.exec('DROP TRIGGER serial_pilot_release_c_detail_recurring_ledger_proof_apply');
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_detail_recurring_ledger_integrity').get(),undefined);
  h.sqlite.exec(ddl.sql);
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_detail_recurring_ledger_integrity').get()?.verified,1);
  assert.equal(h.sqlite.prepare('SELECT operation_token FROM serial_pilot_release_c_detail_recurring_ledger_positive').get(),undefined);
});

test('release C recurring DETAIL ledger compiles live authority and catalogue separately on local Workerd',async t=>{
  const h=releaseBFixture(t),prefix='serial_pilot_release_c_detail_recurring_ledger_';
  const keys=h.sqlite.prepare(`SELECT name FROM pragma_table_info('${prefix}positive')`).all().map(row=>row.name);
  assert.ok(keys.length<100);
  assert.ok(!keys.some(name=>name.includes(':')));
  const db=await workerdFixture(t,h.sqlite);
  const [authority,catalogue,receipt]=await db.batch([
    db.prepare(`SELECT a.* FROM ${prefix}authority a WHERE a.spreadsheet_id=? AND a.ledger_worker=? AND a.ledger_actor=?
      AND a.c_expense_id=? AND a.c_trace_id=? AND a.notice_sheet_name=? AND a.daily_sheet_id=? AND a.daily_sheet_name=?
      AND a.raw_sheet_id=? AND a.raw_sheet_name=? AND a.detail_sheet_id=? AND a.detail_sheet_name=? AND a.round_id=? AND a.c_job_id=?
      AND a.receipt_digest=? AND a.plan_digest=? AND a.continuation_digest=? AND a.detail_pause_digest=? AND a.operation_token=?
      AND a.lease_token=? AND a.stage_index=? AND a.item_id=? AND a.ledger_grant_digest=? AND a.ledger_fence=? AND a.mode=?
      AND a.current_prepare_token IS NULL`).bind('book','none','none','exp_c','trace-c','none',0,'none',0,'none',0,'none',
        round,successorJobId,'none','none','none','none','none','none',2,'item_none','none','none','DISPATCH'),
    db.prepare(`SELECT verified FROM ${prefix}integrity`),
    db.prepare(`SELECT a.* FROM ${prefix}positive a WHERE a.operation_token=?`).bind('none'),
  ]);
  assert.deepEqual(authority.results,[]);
  assert.deepEqual(catalogue.results,[{verified:1}]);
  assert.deepEqual(receipt.results,[]);
});

test('release C recurring DETAIL READY installs immutable cursor and projection receipt schema',t=>{
  const h=releaseBFixture(t),p='serial_pilot_release_c_detail_recurring_ready_';
  assert.equal(h.sqlite.prepare(`SELECT verified FROM ${p}integrity`).get()?.verified,1);
  assert.equal(h.sqlite.prepare(`SELECT operation_token FROM ${p}projection_receipts`).get(),undefined);
  assert.equal(h.sqlite.prepare(`SELECT operation_token FROM ${p}current`).get(),undefined);
});

test('release C recurring DETAIL READY confirms the same pair and orders the next exact item after lost OK',async t=>{
  const h=await setupCRecurringDetailReady(t),posts=h.posts();
  const sent=await h.meterRecurringReady('DISPATCH');
  assert.deepEqual(sent.result,{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  await h.chooseReadyObserver();
  let late=false,restore;
  h.atFinalCNotice(()=>{
    late=true;
    const carrier=h.detailGrid.formula.find(row=>String(row[25]).includes('item_c_z'));
    const old=carrier[25];
    carrier[25]='synthetic missing earlier DETAIL';
    restore=()=>{carrier[25]=old;};
  });
  assert.deepEqual(await h.runRecurringReady('OBSERVE'),{outcome:'RECONCILE'});
  assert.ok(late);
  restore();
  assert.equal(await h.read('SELECT operation_token FROM serial_pilot_release_c_detail_recurring_ready_results'),null);
  h.env.DB=interceptCDetailLedger(h.db,'results',async apply=>{
    assert.ok(await apply());
    throw Error('synthetic committed recurring C DETAIL READY proof acknowledgment lost');
  },'serial_pilot_release_c_detail_recurring_ready_');
  const observed=await h.meterRecurringReady('OBSERVE');
  await assertCRecurringDetailReady(h,observed.result,false);
  h.env.DB=h.db;
  await h.revokeReady(h.readyReaderGrant);
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const reads=h.reads();
  assert.equal((await h.recurringReadyHistory(h.readyReaderGrant)).readyDigest,observed.result.readyDigest);
  assert.equal((await h.recurringReadyHistory(h.readyWriterGrant)).readyDigest,observed.result.readyDigest);
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts+1);
  t.diagnostic('C recurring DETAIL READY D1 '+sent.budget.used.d1+'/'+observed.budget.used.d1);
});

test('release C recurring DETAIL READY records FINAL for the exact exhausted two-item plan after a full observed pair',async t=>{
  const h=await setupCRecurringDetailReady(t,{last:true,partial:true}),posts=h.posts();
  assert.deepEqual(await h.runRecurringReady('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  const sent=await h.chooseReadyObserver();
  assert.deepEqual(await h.runRecurringReady('OBSERVE'),{outcome:'RECONCILE'});
  assert.equal(await h.read('SELECT operation_token FROM serial_pilot_release_c_detail_recurring_ready_projection_receipts'),null);
  assert.deepEqual(await h.state(),h.beforeRecurringReady);
  h.changeNoticeStamp(sent.ready_stamp);
  await assertCRecurringDetailReady(h,await h.runRecurringReady('OBSERVE'),true);
  assert.equal(h.posts(),posts+1);
});

test('release C recurring DETAIL READY does not send after a committed but unacknowledged D1 spend',async t=>{
  const h=await setupCRecurringDetailReady(t),posts=h.posts();
  let committed=false;
  h.env.DB=interceptCDetailLedger(h.db,'spends',async apply=>{
    assert.ok(await apply());
    committed=true;
    throw Error('synthetic committed recurring C DETAIL READY spend acknowledgment lost');
  },'serial_pilot_release_c_detail_recurring_ready_');
  assert.deepEqual(await h.runRecurringReady('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(committed,true);
  h.env.DB=h.db;
  assert.deepEqual(await h.runRecurringReady('DISPATCH'),{outcome:'RECONCILE'});
  await h.chooseReadyObserver();
  assert.deepEqual(await h.runRecurringReady('OBSERVE'),{outcome:'RECONCILE'});
  assert.equal(await h.read('SELECT operation_token FROM serial_pilot_release_c_detail_recurring_ready_results'),null);
  assert.deepEqual(await h.state(),h.beforeRecurringReady);
  assert.equal(h.posts(),posts);
});

test('release C recurring DETAIL handoff installs a bounded prefix and immutable next receipt',t=>{
  const {sqlite}=releaseBFixture(t);
  const prefix='serial_pilot_release_c_detail_recurring_continuation_';
  assert.equal(sqlite.prepare(`SELECT verified FROM ${prefix}integrity`).get()?.verified,1);
  assert.equal(sqlite.prepare(`SELECT operation_token FROM ${prefix}prefix`).get(),undefined);
  assert.equal(sqlite.prepare(`SELECT next_operation_token FROM ${prefix}receipts`).get(),undefined);
});

test('release C recurring DETAIL handoff recovers one admitted third lease and keeps the earlier checkpoints readable',async t=>{
  const h=await setupCRecurringDetailHandoff(t),posts=h.posts();
  assert.deepEqual(await h.runHandoff({priorItemId:orderedSuccessorDetailIds[0]}),{outcome:'RECONCILE'});
  const beforeRead=h.reads();
  await h.revokeHandoff();
  assert.deepEqual(await h.runHandoff(),{outcome:'RECONCILE'});
  assert.deepEqual(await h.runHandoff({priorStageIndex:500}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),beforeRead);
  await h.replaceHandoffGrant();
  let committed=false;
  const src=h.db;
  h.env.DB={prepare(sql){
    const statement=src.prepare(sql);
    if(!sql.startsWith('INSERT INTO serial_pilot_release_c_detail_recurring_continuations'))return statement;
    return {bind(...args){return {first:async()=>{
      assert.ok(await statement.bind(...args).first());
      committed=true;
      throw Error('synthetic committed C recurring DETAIL handoff reply lost');
    }};}};
  },batch:statements=>src.batch(statements)};
  const advanced=await h.meterHandoff();
  assert.equal(committed,true);
  await assertCRecurringDetailHandoff(h,advanced.result);
  h.env.DB=h.db;
  assert.deepEqual(await h.runHandoff(),{outcome:'RECONCILE'});
  await h.revokeHandoff();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const reads=h.reads();
  assert.equal((await h.handoffHistory()).handoffDigest,advanced.result.handoffDigest);
  assert.equal((await h.recurringReadyHistory(h.readyReaderGrant)).readyDigest,h.ready.readyDigest);
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts);
  t.diagnostic('C recurring DETAIL handoff D1 '+advanced.budget.used.d1);
});

test('release C recurring DETAIL handoff keeps the expanded PAUSE authority compilable in Workerd',async t=>{
  const h=releaseBFixture(t),db=await workerdFixture(t,h.sqlite);
  const [scope,catalogue]=await db.batch([
    db.prepare("SELECT a.* FROM serial_pilot_release_c_detail_recurring_pause_authority a WHERE a.operation_token=? AND a.mode='DISPATCH'").bind('none'),
    db.prepare("SELECT verified FROM serial_pilot_release_c_detail_recurring_pause_integrity"),
  ]);
  assert.deepEqual(scope.results,[]);
  assert.deepEqual(catalogue.results,[{verified:1}]);
});
