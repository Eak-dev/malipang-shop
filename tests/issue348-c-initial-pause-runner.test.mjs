import assert from 'node:assert/strict';
import test from 'node:test';
import {runCInitialPause} from '../scripts/prod-issue348-c-initial-pause.mjs';

const id=value=>value.repeat(8)+'-1111-4111-8111-111111111111';
const sha=value=>value.repeat(64);
const round={round_id:id('1'),spreadsheet_id:'synthetic-workbook'};
const row={job_id:'sync_'+id('2'),c_job_id:'sync_'+id('3'),close_token:id('4'),close_digest:sha('5'),
  c_claim_token:id('6'),c_epoch_id:'normal_scoped348_c_'+round.round_id,c_source_revision:1,c_source_digest:sha('7'),
  receipt_digest:sha('8'),successor_grant_digest:sha('a'),successor_fence:sha('b'),close_observer_fence:sha('b'),
  posting_month:'2026-12',reserved_at:'2026-12-18T12:30:00.000Z',current_month:1};

function context(phase,changes={}) {
  return {phase,env:{ORIGIN_FINGERPRINT:sha('f'),ORIGIN_FENCE_SHA256:sha('b'),ROUND_C_RESERVATION_SHA256:sha('8'),...changes.env},
    d1:async sql=>{
      assert.match(sql,/^SELECT /);
      if(sql.includes('AS current_month'))return [{...row,...changes.row}];
      if(sql.includes('serial_pilot_release_c_pause_positive'))return [];
      if(sql.includes('serial_pilot_release_c_pause_attempts'))return changes.attempt?[changes.attempt]:[];
      return [{ok:1}];
    },
    admin:()=>assert.fail('blocked reservation reached the Worker'),
    verifyProfile:()=>assert.fail('blocked reservation reached the release profile')};
}

test('protected C initial PAUSE refuses a digest from another reservation',async()=>{
  await assert.rejects(runCInitialPause(context('C_INITIAL_PAUSE_DISPATCH',{env:{ROUND_C_RESERVATION_SHA256:sha('0')}}),round),
    /ISSUE348_C_INITIAL_PAUSE_RESERVATION_DRIFT/);
});

test('protected C initial PAUSE refuses a different original Sheets writer exclusion',async()=>{
  await assert.rejects(runCInitialPause(context('C_INITIAL_PAUSE_DISPATCH',{env:{ORIGIN_FENCE_SHA256:sha('0')}}),round),
    /ISSUE348_C_INITIAL_PAUSE_FENCE_DRIFT/);
});

test('protected C initial PAUSE preserves a previous Bangkok month as read-only',async()=>{
  assert.equal((await runCInitialPause(context('C_INITIAL_PAUSE_OBSERVE',{row:{current_month:0}}),round)).status,
    'C_INITIAL_PAUSE_HISTORICAL_RECONCILE');
});

test('protected C initial PAUSE never dispatches a second request after a durable spend',async()=>{
  assert.equal((await runCInitialPause(context('C_INITIAL_PAUSE_DISPATCH',{
    attempt:{attempt_token:id('9'),dispatch_token:id('a'),request_digest:sha('e')},
  }),round)).status,'C_INITIAL_PAUSE_SPEND_HELD');
});
