import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import proof from '../dist/sheets/release-c-detail-proof.js';
import ready from '../dist/sheets/release-c-detail-ready.js';
import {runCDetailReady,cDetailReadyPhases} from '../scripts/prod-issue348-c-detail-ready.mjs';

test('0112 rejects stage jumps, a missing 0111 proof and unknown mutation phases before D1',async()=>{
  const phase='C_DETAIL_READY_DISPATCH';
  const base={phase,d1:()=>assert.fail('an unpinned cursor reached D1')};
  assert.deepEqual(cDetailReadyPhases,['C_DETAIL_READY_READ','C_PREPARE_DETAIL_READY_DISPATCH','C_DETAIL_READY_DISPATCH',
    'C_PREPARE_DETAIL_READY_OBSERVE','C_DETAIL_READY_OBSERVE']);
  for(const index of ['0','01','2','500']){
    await assert.rejects(runCDetailReady({...base,env:{ROUND_C_DETAIL_STAGE_INDEX:index}},{}),/STAGE_REQUIRED/);
  }
  await assert.rejects(runCDetailReady({...base,env:{}},{}),/PROOF_PIN_REQUIRED/);
  await assert.rejects(runCDetailReady({...base,phase:'C_DETAIL_READY',env:{}},{}),/UNSUPPORTED/);
});

test('0112 READ distinguishes an absent 0111 proof from a broken stored receipt',async()=>{
  const read=d1=>runCDetailReady({phase:'C_DETAIL_READY_READ',env:{},d1},{});
  assert.deepEqual(await read(async()=>[]),{status:'C_DETAIL_READY_NOT_OBSERVED'});
  await assert.rejects(read(async()=>[{proof_digest:'broken'}]),/READBACK_REQUIRED/);
});

const uuid=n=>'67774444-4444-4444-8444-44444444444'+n;
const pin='b'.repeat(64),fence='a'.repeat(64),round={round_id:uuid(1),spreadsheet_id:'synthetic'};
function preview(t,{month=1,lease=1,intent,reader='1'.repeat(64),stage=1}={}){
  const row={operation_token:uuid(3),lease_token:uuid(4),c_job_id:'sync_'+uuid(2),receipt_digest:'3'.repeat(64),
    plan_digest:'4'.repeat(64),first_item_id:'item_test',stage_index:stage,lease_until:'2026-12-27T14:00:00.000Z',
    detail_pause_digest:'5'.repeat(64),current_month:month,lease_live:lease,detail_proof_fence:fence,detail_proof_digest:pin};
  t.mock.method(proof,'loadSealedReleaseCDetailProof',async()=>row);
  t.mock.method(ready,'cDetailReadyOrigin',async()=>({sql:'SELECT 1 AS ok',args:[]}));
  const d1=async sql=>{
    assert.match(sql,/^SELECT /);
    if(sql.includes('FROM serial_pilot_release_c_detail_proofs'))return [{proof_digest:pin,operation_token:row.operation_token}];
    if(sql.includes('AS current_month'))return [row];
    if(sql.includes('AS ok'))return [{ok:1}];
    if(sql.includes('FROM serial_pilot_release_c_detail_ready_attempts'))return intent?[intent]:[];
    if(sql.includes('FROM serial_pilot_release_c_detail_ready_results')||sql.includes('FROM serial_pilot_release_c_detail_ready_grants'))return [];
    assert.fail('unexpected D1 path');
  };
  const workbookSha256=createHash('sha256').update(round.spreadsheet_id).digest('hex');
  const ctx={env:{ROUND_C_DETAIL_PROOF_SHA256:pin,ORIGIN_FENCE_SHA256:fence,ORIGIN_WRITER_SHA256:'7'.repeat(64)},d1,
    verifyProfile:async()=>{},getScope:async()=>({workbookSha256,writerSha256:'7'.repeat(64),
      cDetailReadyDispatchReaderSha256:'1'.repeat(64),cDetailReadyObserveReaderSha256:reader})};
  return phase=>runCDetailReady({...ctx,phase},round);
}
const spent={attempt_token:uuid(5),dispatch_token:uuid(6),request_digest:'4'.repeat(64),grant_digest:'6'.repeat(64),external_fence_digest:fence};
test('0112 rejects an altered proof cursor',async t=>{
  await assert.rejects(preview(t,{stage:2})('C_PREPARE_DETAIL_READY_DISPATCH'),/READBACK_REQUIRED/);
});
test('0112 forbids new dispatch after original lease expiry',async t=>{
  assert.equal((await preview(t,{lease:0})('C_PREPARE_DETAIL_READY_DISPATCH')).status,'C_DETAIL_READY_LEASE_EXPIRED_RECONCILE');
});
test('0112 observes a spent attempt after lease expiry only with an independent attested reader',async t=>{
  await assert.rejects(preview(t,{lease:0,intent:spent})('C_PREPARE_DETAIL_READY_OBSERVE'),/SCOPE_DRIFT/);
});
test('0112 prior month spend is D1-only',async t=>{
  const run=preview(t,{month:0,intent:spent});
  for(const phase of ['C_DETAIL_READY_READ','C_DETAIL_READY_OBSERVE'])
    assert.equal((await run(phase)).status,'C_DETAIL_READY_HISTORICAL_RECONCILE');
});
test('0112 preserves preparation with no committed spend',async t=>{
  const run=preview(t,{intent:{...spent,dispatch_token:null}});
  for(const phase of ['C_DETAIL_READY_READ','C_DETAIL_READY_DISPATCH','C_DETAIL_READY_OBSERVE'])
    assert.equal((await run(phase)).status,'C_DETAIL_READY_ATTEMPT_HELD');
});
test('0112 uses a distinct observer scope after lease expiry',async t=>{
  const run=preview(t,{lease:0,intent:spent,reader:'2'.repeat(64)});
  const prepared=await run('C_PREPARE_DETAIL_READY_OBSERVE');
  assert.equal(prepared.status,'C_DETAIL_READY_PREPARED');
  assert.match(prepared.approvalSha256,/^[a-f0-9]{64}$/);
  assert.equal(prepared.cDetailStageIndex,1);
  for(const privateValue of [round.round_id,spent.attempt_token,spent.dispatch_token,pin,fence])
    assert.equal(JSON.stringify(prepared).includes(privateValue),false);
});
