import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {runBFinalPause} from '../scripts/prod-issue348-b-final-pause.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const sha=byte=>byte.repeat(64);
const id=value=>value.repeat(8)+'-1111-4111-8111-111111111111';
const round={round_id:id('1'),spreadsheet_id:'synthetic-workbook'};
const admission={job_id:'sync_'+id('2'),source_stage:'DETAIL',predecessor_ready_digest:sha('3'),
  admission_grant_digest:sha('4'),admission_token:id('5'),plan_digest:sha('6'),item_count:3,stage_index:4,
  operation_token:id('7'),lease_token:id('8'),lease_until:'2020-01-01T00:30:00.000Z',
  posting_month:'2020-01',owner_grant_digest:sha('9'),source_revision:1,current_month:1,lease_live:0};
const pin=hash(JSON.stringify(['malipang-348-b-final-admission-receipt-v1',round.round_id,admission.job_id,
  admission.source_stage,admission.predecessor_ready_digest,admission.admission_grant_digest,admission.admission_token,
  admission.plan_digest,admission.item_count,admission.operation_token,admission.lease_token]));

function context(phase,changes={}) {
  return {phase, env:{ORIGIN_FINGERPRINT:sha('a'),ROUND_B_FINAL_ADMISSION_SHA256:pin,...changes.env},
    d1:async sql=>{
      assert.match(sql,/^SELECT /);
      if(sql.includes('AS current_month'))return [{...admission,...changes.admission}];
      if(sql.includes('FROM serial_pilot_release_b_final_pause_positive'))return [];
      if(sql.includes('FROM serial_pilot_release_b_final_pause_attempts'))return changes.attempt?[changes.attempt]:[];
      return [{ok:1}];
    },
    admin:()=>assert.fail('blocked admission reached the Worker'),
    verifyProfile:()=>assert.fail('blocked admission reached the release profile')};
}

test('protected B FINAL PAUSE cannot dispatch after the bound lease expires',async()=>{
  const result=await runBFinalPause(context('B_FINAL_PAUSE_DISPATCH'),round);
  assert.equal(result.status,'B_FINAL_PAUSE_LEASE_EXPIRED_RECONCILE');
  assert.equal(result.itemCount,3);
});

test('protected B FINAL PAUSE refuses a pin from another admission',async()=>{
  await assert.rejects(runBFinalPause(context('B_FINAL_PAUSE_DISPATCH',
    {env:{ROUND_B_FINAL_ADMISSION_SHA256:sha('0')}}),round),/ISSUE348_B_FINAL_PAUSE_ADMISSION_DRIFT/);
});

test('protected B FINAL PAUSE cannot observe a spent request across Bangkok months',async()=>{
  const result=await runBFinalPause(context('B_FINAL_PAUSE_OBSERVE',{admission:{current_month:0},attempt:{
    attempt_token:id('0'),dispatch_token:id('a'),request_digest:sha('b'),
  }}),round);
  assert.equal(result.status,'B_FINAL_PAUSE_HISTORICAL_RECONCILE');
});

test('protected B FINAL PAUSE cannot observe an unspent request',async()=>{
  const result=await runBFinalPause(context('B_FINAL_PAUSE_OBSERVE',
    {attempt:{attempt_token:id('0'),request_digest:sha('b'),dispatch_token:null}}),round);
  assert.equal(result.status,'B_FINAL_PAUSE_ATTEMPT_HELD');
});
