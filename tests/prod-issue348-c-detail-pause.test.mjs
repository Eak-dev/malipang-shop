import assert from 'node:assert/strict';
import test from 'node:test';
import detail from '../dist/sheets/release-c-detail-admission.js';
import {runCDetailPause,cDetailPausePhases} from '../scripts/prod-issue348-c-detail-pause.mjs';

test('0109 rejects stage jumps, a missing 0108 receipt and unknown mutation phases before D1',async()=>{
  const phase='C_DETAIL_PAUSE_DISPATCH';
  const base={phase,d1:()=>assert.fail('an unpinned cursor reached D1')};
  assert.deepEqual(cDetailPausePhases,['C_DETAIL_PAUSE_READ','C_PREPARE_DETAIL_PAUSE_DISPATCH','C_DETAIL_PAUSE_DISPATCH',
    'C_PREPARE_DETAIL_PAUSE_OBSERVE','C_DETAIL_PAUSE_OBSERVE']);
  for(const index of ['0','01','2','500']){
    await assert.rejects(runCDetailPause({...base,env:{ROUND_C_DETAIL_STAGE_INDEX:index}},{}),/STAGE_REQUIRED/);
  }
  await assert.rejects(runCDetailPause({...base,env:{}},{}),/ADMISSION_PIN_REQUIRED/);
  await assert.rejects(runCDetailPause({...base,phase:'C_DETAIL_PAUSE',env:{}},{}),/UNSUPPORTED/);
});

const uuid=n=>'67774444-4444-4444-8444-44444444444'+n;
const pin='b'.repeat(64),fence='a'.repeat(64),scope={round_id:uuid(1),spreadsheet_id:'synthetic'};
function cursor(t,{items=['item_b','item_z'],stage=1,first=items[0]??null,live=1,current=1,receipt=pin}={}){
  const d1=async(sql,args=[])=>{
    assert.match(sql,/^SELECT /);
    if(sql.includes('AS ok'))return [{ok:1}];
    if(sql.includes('FROM serial_pilot_release_c_detail_plans'))return [{receipt_digest:receipt}];
    if(sql.includes('AS current_month'))return [{round_id:scope.round_id,c_job_id:'sync_'+uuid(2),spreadsheet_id:'synthetic',
      receipt_digest:receipt,detail_fence:fence,lease_until:'2026-12-27T14:00:00.000Z',current_month:current,lease_live:live,
      first_item_id:first,stage_index:items.length?stage:null,item_count:items.length,next_stage:items.length?'DETAIL':'FINAL',
      lease_token:items.length?uuid(3):null,operation_token:items.length?uuid(4):null,plan_digest:'a'.repeat(64)}];
    if(sql.includes('serial_pilot_release_c_raw_ready_positive'))return [{raw_proof_fence:fence,
      raw_ready_dispatch_fence:fence,raw_ready_observer_fence:fence}];
    if(sql.includes('serial_pilot_release_c_detail_pause_results')||sql.includes('serial_pilot_release_c_detail_pause_attempts'))return [];
    assert.fail('unexpected write authority');
  };
  t.mock.method(detail,'verifyReleaseCDetailPlan',async()=>items);
  t.mock.method(detail,'cDetailAdmissionOrigin',()=>({sql:'SELECT 1 AS ok',args:[]}));
  const ctx={phase:'C_DETAIL_PAUSE_DISPATCH',env:{ROUND_C_DETAIL_ADMISSION_SHA256:pin,ORIGIN_FENCE_SHA256:fence},d1};
  return ()=>runCDetailPause(ctx,scope);
}
test('0109 preserves a sealed zero-item FINAL without a new grant',async t=>{
  const result=await cursor(t,{items:[]})();
  assert.equal(result.status,'C_DETAIL_PAUSE_FINAL_REQUIRED');
  assert.equal(result.itemCount,0);
});
for(const change of [{stage:2},{first:'item_z'}]){
  test('0109 rejects a displaced ordinal or key '+JSON.stringify(change),async t=>{
    await assert.rejects(cursor(t,change)(),/ORDER_DRIFT/);
  });
}
test('0109 distinguishes same-month lease expiry from historical reads',async t=>{
  const result=await cursor(t,{live:0})();
  assert.equal(result.status,'C_DETAIL_PAUSE_LEASE_EXPIRED_RECONCILE');
});
test('0109 will not mutate a prior posting month',async t=>{
  const result=await cursor(t,{current:0})();
  assert.equal(result.status,'C_DETAIL_PAUSE_HISTORICAL_RECONCILE');
});
