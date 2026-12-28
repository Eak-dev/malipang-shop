import assert from 'node:assert/strict';
import test from 'node:test';
import ready from '../dist/sheets/release-c-detail-ready.js';
import admission from '../dist/sheets/release-c-detail-admission.js';
import {runCDetailContinuation} from '../scripts/prod-issue348-c-detail-continuation.mjs';

test('0113 rejects other ordinals and unpinned READY before D1',async()=>{
  const run=(env,phase='C_DETAIL_CONTINUATION')=>runCDetailContinuation({
    phase,env,d1:()=>assert.fail('unverified stage reached D1'),
  },{});
  await assert.rejects(run({}),/READY_PIN_REQUIRED/);
  for(const stage of ['0','01','2','500','1.0',' 1']){
    await assert.rejects(run({ROUND_C_DETAIL_READY_SHA256:'c'.repeat(64),ROUND_C_DETAIL_STAGE_INDEX:stage}),/STAGE_REQUIRED/);
  }
  await assert.rejects(run({},'C_DETAIL_CONTINUE'),/UNSUPPORTED/);
});

test('0113 READ without a prior receipt is inert and an ambiguous predecessor is held',async()=>{
  const read=rows=>runCDetailContinuation({phase:'C_DETAIL_CONTINUATION_READ',env:{},d1:async()=>rows},{});
  assert.deepEqual(await read([]),{status:'C_DETAIL_CONTINUATION_NOT_OBSERVED'});
  await assert.rejects(read([{},{}]),/READBACK_REQUIRED/);
});

test('0113 refuses a fork, a shifted READY fence or an invalid plan before any administrative call',async t=>{
  const id='68881122-6666-4666-8666-666666666666',round={round_id:id,spreadsheet_id:'synthetic'};
  const pin='8'.repeat(64),fence='9'.repeat(64),plan='a'.repeat(64),op='78881122-6666-4666-8666-666666666666';
  const row={...round,c_job_id:'sync_'+op,operation_token:op,lease_token:id,first_item_id:'item_a',stage_index:1,
    detail_ready_observer_fence:fence,detail_ready_digest:pin,plan_digest:plan,receipt_digest:'e'.repeat(64)};
  const sealed={first_item_id:'item_a',operation_token:op,lease_token:id,plan_json:'["item_a","item_b"]',item_count:2};
  t.mock.method(ready,'loadCDetailReadyOrigin',async()=>({sql:'prior authorization',args:[]}));
  t.mock.method(admission,'releaseCDetailPlanDigest',async()=>plan);
  const run=(overrides={},patch={})=>runCDetailContinuation({phase:'C_PREPARE_DETAIL_CONTINUATION',
    env:{ROUND_C_DETAIL_READY_SHA256:pin,ORIGIN_FENCE_SHA256:fence,...overrides},d1:async sql=>{
      if(sql.includes('FROM serial_pilot_release_c_detail_ready_positive'))return [row];
      if(sql==='prior authorization')return [{ok:1}];
      if(sql.includes('FROM serial_pilot_release_c_detail_plans'))return [{...sealed,...patch}];
      if(sql.includes('FROM serial_pilot_release_c_detail_continuation_receipts'))return [];
      if(sql.includes('FROM serial_pilot_release_c_detail_continuations'))return [{ok:1}];
      assert.fail('unexpected D1 statement');
    }},round);
  await assert.rejects(run({ROUND_C_DETAIL_READY_SHA256:'c'.repeat(64)}),/READY_DRIFT/);
  await assert.rejects(run({ORIGIN_FENCE_SHA256:'d'.repeat(64)}),/FENCE_DRIFT/);
  for(const plan_json of ['["item_z","item_b"]','["item_a","item_a"]','{}','[]','bad'])
    await assert.rejects(run({},{plan_json}),/PLAN_DRIFT/);
  await assert.rejects(run(),/READBACK_REQUIRED/);
});
