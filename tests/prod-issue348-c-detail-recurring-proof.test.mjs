import assert from 'node:assert/strict';
import test from 'node:test';
import ledger from '../dist/sheets/release-c-detail-recurring-ledger.js';
import {runCDetailRecurringProof,cDetailRecurringProofPhases} from '../scripts/prod-issue348-c-detail-recurring-proof.mjs';

const phase='C_OBSERVE_DETAIL_RECURRING_PROOF';
const cursor={ROUND_C_DETAIL_STAGE_INDEX:'2',ROUND_C_DETAIL_RECURRING_REQUEST_SHA256:'7'.repeat(64)};
const d1=()=>assert.fail('unsealed stage reached D1');
test('0115 observation requires the exact recurring ordinal 2 through 500',async()=>{
  assert.ok(cDetailRecurringProofPhases.includes(phase));
  for(const value of [undefined,'',' 2','2 ','02','+2','2e0','1','2.0','501','-2']){
    const env={...cursor,ROUND_C_DETAIL_STAGE_INDEX:value};
    await assert.rejects(runCDetailRecurringProof({phase,d1,env},{}),/STAGE_REQUIRED/);
  }
});
test('0115 observation rejects missing or malformed predecessor pins before approval',async()=>{
  for(const value of [undefined,'','x'.repeat(64),'A'.repeat(64)]){
    const env={...cursor,ROUND_C_DETAIL_RECURRING_REQUEST_SHA256:value};
    await assert.rejects(runCDetailRecurringProof({phase,d1,env},{}),/REQUEST_REQUIRED/);
  }
  await assert.rejects(runCDetailRecurringProof({phase:'C_DETAIL_READY_READ',d1,env:cursor},{}),/PHASE_INVALID/);
});
test('0115 observation refuses an unverified migration catalogue',async()=>{
  const run=rows=>runCDetailRecurringProof({phase,env:cursor,d1:async sql=>{
    assert.match(sql,/^SELECT verified FROM serial_pilot_release_c_detail_recurring_/);
    return rows;
  }},{});
  for(const value of [[],[{verified:0}],[{verified:1},{verified:1}]])await assert.rejects(run(value),/READBACK_REQUIRED/);
});

const pin='7'.repeat(64),uuid=n=>'67774444-4444-4444-8444-44444444444'+n;
const round={round_id:uuid(1),spreadsheet_id:'synthetic'};
function inspect(t,overrides={},env={}){
  const p={stage_index:2,item_count:2,prior_stage_index:1,c_job_id:'sync_'+uuid(2),round_id:round.round_id,spreadsheet_id:round.spreadsheet_id,
    operation_token:uuid(3),lease_token:uuid(4),ledger_prepare_token:uuid(5),ledger_dispatch_token:uuid(6),plan_json:'["item_a","item_b"]',
    item_id:'item_b',prior_item_id:'item_a',ledger_state:'IN_FLIGHT',same_month:1,retired:1,ledger_request_digest:pin,
    c_source_revision:1,ledger_journal_rowid:1,request_body:'{}',lease_until:'2099-12-27T10:00:00.000Z',...overrides};
  for(const key of ['receipt_digest','plan_digest','detail_pause_digest','ready_digest','raw_proof_digest','c_source_digest',
    'ledger_fence','ledger_grant_digest','grid_digest','ledger_before_digest','ledger_payload_digest','continuation_digest',
    'prior_ready_digest','prior_proof_digest','prior_pause_digest'])p[key]??='a'.repeat(64);
  t.mock.method(ledger,'releaseCRecurringDetailLedgerRequestDigest',async()=>pin);
  const d1=async sql=>{
    if(sql.includes('_ledger_integrity'))return [{verified:1}];
    if(sql.includes('_ledger_spent s'))return [p];
    if(sql==='SELECT 1 AS ok')return [{ok:1}];
    if(sql.includes('_ledger_proofs'))return [];
    assert.fail('unexpected D1 path');
  };
  t.mock.method(ledger,'loadCRecurringDetailProofOrigin',async()=>({fence:p.ledger_fence,sql:'SELECT 1 AS ok',args:[]}));
  return runCDetailRecurringProof({phase,d1,env:{...cursor,...env}},round);
}
for(const [label,changes] of [['wrong ordinal',{stage_index:3}],['predecessor skip',{prior_stage_index:0}],
  ['reordered plan',{plan_json:'["item_b","item_a"]'}],['duplicate key',{plan_json:'["item_a","item_b","item_a"]'}]]){
  test('0115 blocks '+label,async t=>assert.rejects(inspect(t,changes),/PLAN_DRIFT|READBACK_REQUIRED/));
}
test('0115 a changed request digest cannot reach grants',async t=>{
  await assert.rejects(inspect(t,{},{ROUND_C_DETAIL_RECURRING_REQUEST_SHA256:'a'.repeat(64)}),/REQUEST_DRIFT/);
});
test('0115 a retained spend from a prior month stays D1-only',async t=>{
  assert.equal((await inspect(t,{same_month:0})).status,'C_DETAIL_RECURRING_PROOF_HISTORICAL_RECONCILE');
});

test('0115 an overlapping dispatch grant keeps observation in D1',async t=>{
  assert.equal((await inspect(t,{retired:0})).status,'C_DETAIL_RECURRING_PROOF_WRITER_PENDING');
});
test('0115 a valid grant from a different external fence cannot reach the provider',async t=>{
  await assert.rejects(inspect(t,{},{ORIGIN_FENCE_SHA256:'b'.repeat(64)}),/FENCE_DRIFT/);
});
test('0115 an unmatched VERIFIED journal cannot authorize a new reader',async t=>{
  await assert.rejects(inspect(t,{ledger_state:'VERIFIED'}),/READBACK_REQUIRED/);
});
