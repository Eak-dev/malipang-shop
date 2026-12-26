import assert from 'node:assert/strict';
import test from 'node:test';
import {runCRawPause,cRawPausePhases} from '../scripts/prod-issue348-c-raw-pause.mjs';
import admission from '../dist/sheets/release-c-raw-admission.js';
import pause from '../dist/sheets/release-c-raw-pause.js';

test('C RAW PAUSE accepts only its five typed phases and pins admission before any write',async()=>{
  assert.deepEqual(cRawPausePhases,['C_RAW_PAUSE_READ','C_PREPARE_RAW_PAUSE_DISPATCH','C_RAW_PAUSE_DISPATCH',
    'C_PREPARE_RAW_PAUSE_OBSERVE','C_RAW_PAUSE_OBSERVE']);
  for(const phase of [...cRawPausePhases.slice(1),'C_RAW_PAUSE']){
    const ctx={phase,env:{},d1:()=>assert.fail('invalid pin reached D1'),admin:()=>assert.fail('invalid pin reached admin')};
    await assert.rejects(runCRawPause(ctx,{}),/ISSUE348_C_RAW_PAUSE_(ADMISSION_PIN_REQUIRED|UNSUPPORTED)/);
  }
});

const uuid=n=>'68444444-4444-4444-8444-44444444444'+n;
const fence='d'.repeat(64),pin='e'.repeat(64);
const scope={round_id:uuid(1),spreadsheet_id:'synthetic'};
function fixture(t,overrides={},intent=[]){
  t.mock.method(admission,'verifyReleaseCRawAdmissionEvidence',async()=>true);
  const p={c_job_id:'sync_'+uuid(2),raw_receipt_digest:pin,raw_lease_until:'2026-12-21T23:00:00.000Z',
    c_ready_dispatch_fence:fence,c_ready_observer_fence:fence,raw_fence:fence,current_month:1,lease_live:1,...overrides};
  const ctx={phase:'C_RAW_PAUSE_DISPATCH',env:{ROUND_C_RAW_ADMISSION_SHA256:pin,ORIGIN_FENCE_SHA256:fence},
    d1:async sql=>{
      assert.match(sql,/^SELECT /);
      if(sql===pause.protectedCRawPauseOrigin)return [{ok:1}];
      if(sql.includes('FROM serial_pilot_release_c_raw_admissions'))return [{receipt_digest:pin}];
      if(sql.includes('AS current_month'))return [p];
      if(sql.includes('FROM serial_pilot_release_c_raw_pause_results'))return [];
      if(sql.includes('FROM serial_pilot_release_c_raw_pause_attempts'))return intent;
      assert.fail('held evidence reached grant preparation');
    },
    admin:()=>assert.fail('blocked cursor reached admin')};
  return ctx;
}
test('C RAW PAUSE holds an expired RAW lease after an uncertain dispatch',async t=>{
  const prior=[{grant_digest:'c'.repeat(64),external_fence_digest:fence,attempt_token:uuid(6),dispatch_token:uuid(7),request_digest:pin}];
  const ctx=fixture(t,{lease_live:0},prior);
  assert.equal((await runCRawPause({...ctx,phase:'C_RAW_PAUSE_OBSERVE'},scope)).status,'C_RAW_PAUSE_LEASE_EXPIRED_RECONCILE');
  assert.equal((await runCRawPause({...ctx,phase:'C_RAW_PAUSE_READ'},scope)).status,'C_RAW_PAUSE_NEEDS_OBSERVATION');
});
test('C RAW PAUSE will not write after a Bangkok month boundary',async t=>{
  assert.equal((await runCRawPause(fixture(t,{current_month:0}),scope)).status,'C_RAW_PAUSE_HISTORICAL_RECONCILE');
});
test('C RAW PAUSE cannot send again or observe a prepared but unspent intent',async t=>{
  const ctx=fixture(t,{},[{grant_digest:'c'.repeat(64),external_fence_digest:fence,attempt_token:uuid(6),dispatch_token:null,request_digest:pin}]);
  for(const phase of cRawPausePhases)assert.equal((await runCRawPause({...ctx,phase},scope)).status,'C_RAW_PAUSE_ATTEMPT_HELD');
});

test('C RAW PAUSE holds a recorded spend when the protected B origin is missing',async t=>{
  const ctx=fixture(t);
  const first=ctx.d1;
  ctx.d1=async sql=>sql===pause.protectedCRawPauseOrigin?[]:first(sql);
  await assert.rejects(runCRawPause(ctx,scope),/ORIGIN_REQUIRED/);
});

test('C RAW PAUSE refuses crossed READY writer exclusions even for D1 readback',async t=>{
  const ctx=fixture(t,{c_ready_dispatch_fence:'9'.repeat(64)});
  await assert.rejects(runCRawPause({...ctx,phase:'C_RAW_PAUSE_READ'},scope),/FENCE_DRIFT/);
});
