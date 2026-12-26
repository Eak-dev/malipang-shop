import test from 'node:test';
import assert from 'node:assert/strict';
import {runCDetailRecurringContinuation} from '../scripts/prod-issue348-c-detail-recurring-continuation.mjs';

const round={round_id:'71111338-1111-4111-8111-111111111111',spreadsheet_id:'synthetic-book'};
const env={ROUND_C_DETAIL_STAGE_INDEX:'2',ROUND_C_DETAIL_READY_SHA256:'6f'.repeat(32),ORIGIN_FINGERPRINT:'3f'.repeat(32)};
const read='C_DETAIL_RECURRING_CONTINUATION_READ',prepare='C_PREPARE_DETAIL_RECURRING_CONTINUATION';
const run=(phase,change={},d1=async()=>[])=>runCDetailRecurringContinuation({phase,env:{...env,...change},d1},round);

test('recurring C DETAIL continuation binds one current READY between ordinals 2 and 499',async()=>{
  for(const value of ['', '02','0','1','2.0',' 2','500','501'])
    await assert.rejects(run(read,{ROUND_C_DETAIL_STAGE_INDEX:value}),/STAGE_REQUIRED/);
  for(const phase of [prepare,'C_DETAIL_RECURRING_CONTINUATION'])
    await assert.rejects(run(phase,{ROUND_C_DETAIL_READY_SHA256:''}),/READY_PIN_REQUIRED/);
  await assert.rejects(run('C_DETAIL_CONTINUATION'),/UNSUPPORTED/);
});

test('recurring C DETAIL continuation distinguishes absent evidence from a missing existing receipt',async()=>{
  assert.deepEqual(await run(read),{status:'C_DETAIL_RECURRING_CONTINUATION_NOT_OBSERVED',cDetailStageIndex:2});
  await assert.rejects(run(prepare),/NOT_READY/);
  await assert.rejects(run(read,{},async sql=>sql.includes('serial_pilot_release_c_detail_recurring_continuations WHERE')?[{ok:1}]:[]),
    /READBACK_REQUIRED/);
});

test('recurring C DETAIL continuation checks the exact current item and rejects FINAL before approval',async()=>{
  const row={round_id:round.round_id,spreadsheet_id:round.spreadsheet_id,c_job_id:'sync_'+round.round_id,stage_index:2,
    detail_ready_digest:env.ROUND_C_DETAIL_READY_SHA256,next_stage:'FINAL',next_stage_index:null,next_item_id:null};
  await assert.rejects(run(prepare,{},async()=>[row]),/DETAIL_REQUIRED/);
  await assert.rejects(run(prepare,{ROUND_C_DETAIL_STAGE_INDEX:'3'},async()=>[row]),/READBACK_REQUIRED/);
  await assert.rejects(run(prepare,{ROUND_C_DETAIL_READY_SHA256:'4c'.repeat(32)},async()=>[row]),/READY_DRIFT/);
});
