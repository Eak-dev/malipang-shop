import assert from 'node:assert/strict';
import test from 'node:test';
import ledger from '../dist/sheets/release-c-detail-recurring-ledger.js';
import {runCDetailRecurringReady,cDetailRecurringReadyPhases} from '../scripts/prod-issue348-c-detail-recurring-ready.mjs';

const phase='C_DETAIL_RECURRING_READY_DISPATCH';
const cursor={ROUND_C_DETAIL_STAGE_INDEX:'2',ROUND_C_DETAIL_RECURRING_PROOF_SHA256:'7'.repeat(64)};
const d1=()=>assert.fail('unsealed stage reached D1');
test('0119 READY requires the exact recurring ordinal 2 through 500',async()=>{
  assert.ok(cDetailRecurringReadyPhases.includes(phase));
  for(const value of [undefined,'',' 2','2 ','02','+2','2e0','1','2.0','501','-2']){
    const env={...cursor,ROUND_C_DETAIL_STAGE_INDEX:value};
    await assert.rejects(runCDetailRecurringReady({phase,d1,env},{}),/STAGE_REQUIRED/);
  }
});
test('0119 READY rejects missing or malformed predecessor pins before approval',async()=>{
  for(const value of [undefined,'','x'.repeat(64),'A'.repeat(64)] ){
    const env={...cursor,ROUND_C_DETAIL_RECURRING_PROOF_SHA256:value};
    await assert.rejects(runCDetailRecurringReady({phase,d1,env},{}),/PROOF_REQUIRED/);
  }
  await assert.rejects(runCDetailRecurringReady({phase:'C_DETAIL_READY_READ',d1,env:cursor},{}),/PHASE_INVALID/);
});
test('0119 READY refuses an unverified migration catalogue',async()=>{
  const run=rows=>runCDetailRecurringReady({phase,env:cursor,d1:async sql=>{
    assert.match(sql,/^SELECT verified FROM serial_pilot_release_c_detail_recurring_/);
    return rows;
  }},{});
  for(const value of [[],[{verified:0}],[{verified:1},{verified:1}]])await assert.rejects(run(value),/READBACK_REQUIRED/);
});

const pin='7'.repeat(64),uuid=n=>'67774444-4444-4444-8444-44444444444'+n;
const round={round_id:uuid(1),spreadsheet_id:'synthetic'};
function inspect(t,change={},overrides={}){
  const p={c_job_id:'sync_'+uuid(2),operation_token:uuid(3),lease_token:uuid(4),stage_index:2,prior_stage_index:1,
    item_id:'item_b',item_count:2,prior_item_id:'item_a',plan_json:'["item_a","item_b"]',detail_proof_digest:pin,
    detail_proof_fence:pin,ledger_fence:pin,current_month:1,lease_live:1,lease_until:'2099-12-27T10:00:00.000Z',...change};
  t.mock.method(ledger,'verifyReleaseCRecurringDetailLedgerProof',async()=>true);
  t.mock.method(ledger,'loadCRecurringDetailReadyProofOrigin',async()=>({fence:pin,sql:'SELECT 1 AS ok',args:[]}));
  const d1=async sql=>{
    if(sql.includes('_ready_integrity'))return [{verified:1}];
    if(sql.includes('_ledger_proofs'))return [{operation_token:p.operation_token,proof_digest:p.detail_proof_digest}];
    if(sql.includes('_ledger_positive'))return [p];
    if(sql==='SELECT 1 AS ok')return [{ok:1}];
    if(sql.includes('_ready_results')||sql.includes('_ready_attempts'))return [];
    assert.fail('unexpected D1 path before scope verification');
  };
  return runCDetailRecurringReady({phase,d1,env:{...cursor,...overrides}},round);
}
for(const [label,change] of [['skipped predecessor',{prior_stage_index:0}],['reordered cursor',{plan_json:'["item_b","item_a"]'}],
  ['truncated plan',{item_count:3}],['altered writer fence',{ledger_fence:'1'.repeat(64)}]]){
  test('0119 blocks '+label,async t=>assert.rejects(inspect(t,change),/PLAN_DRIFT|READBACK_REQUIRED/));
}
test('0119 an expired ordinal cannot issue a live grant',async t=>{
  assert.equal((await inspect(t,{lease_live:0})).status,'C_DETAIL_RECURRING_READY_LEASE_EXPIRED_RECONCILE');
});
test('0119 monthly rollover returns a D1-only hold',async t=>{
  assert.equal((await inspect(t,{current_month:0})).status,'C_DETAIL_RECURRING_READY_HISTORICAL_RECONCILE');
});
test('0119 a substituted 0115 proof cannot reach grants',async t=>{
  await assert.rejects(inspect(t,{},{ROUND_C_DETAIL_RECURRING_PROOF_SHA256:'1'.repeat(64)}),/PROOF_DRIFT/);
});

test('0119 a valid approval with the wrong external fence cannot reach either authority',async t=>{
  await assert.rejects(inspect(t,{},{ORIGIN_FENCE_SHA256:'b'.repeat(64)}),/FENCE_DRIFT/);
});
test('0119 a canonical stage cannot be reclaimed from a non-canonical plan',async t=>{
  await assert.rejects(inspect(t,{plan_json:'[ "item_a", "item_b" ]'}),/PLAN_DRIFT/);
});
