import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {runCDetailRecurringPause} from '../scripts/prod-issue348-c-detail-recurring-pause.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const round={round_id:'69991133-1111-4111-8111-111111111111',spreadsheet_id:'synthetic-book'};
const env={ROUND_C_DETAIL_CONTINUATION_SHA256:hash('next'),ROUND_C_DETAIL_STAGE_INDEX:'2',ORIGIN_FINGERPRINT:hash('incident')};
const run=(phase,overrides={})=>runCDetailRecurringPause({phase,env:{...env,...overrides},d1:async sql=>sql.endsWith('pause_integrity')?[{verified:1}]:[]},round);

test('protected recurring C DETAIL PAUSE binds one exact NEXT and rejects ambiguous ordinals',async()=>{
  for(const index of ['', '0','1','02','2.0',' 2','501'])
    await assert.rejects(run('C_DETAIL_RECURRING_PAUSE_READ',{ROUND_C_DETAIL_STAGE_INDEX:index}),/STAGE_REQUIRED/);
  for(const phase of ['C_DETAIL_RECURRING_PAUSE_DISPATCH','C_PREPARE_DETAIL_RECURRING_PAUSE_OBSERVE'])
    await assert.rejects(run(phase,{ROUND_C_DETAIL_CONTINUATION_SHA256:''}),/PIN_REQUIRED/);
  await assert.rejects(run('C_REPLAY_DETAIL_RECURRING_PAUSE'),/PHASE_INVALID/);
});

test('protected recurring C DETAIL PAUSE never uses a missing cursor to seed a notice',async()=>{
  await assert.rejects(run('C_PREPARE_DETAIL_RECURRING_PAUSE_DISPATCH'),/NOT_READY/);
  assert.deepEqual(await run('C_DETAIL_RECURRING_PAUSE_READ'),{status:'C_DETAIL_RECURRING_PAUSE_NOT_OBSERVED',cDetailStageIndex:2});
});

test('protected recurring C DETAIL PAUSE rejects a reordered plan even if both cursor items still match',async()=>{
  const id=n=>String(n).repeat(8)+'-1111-4111-8111-111111111111';
  const sealed=hash(JSON.stringify(['MP348_RELEASE_C_DETAIL_PLAN_V1',round.spreadsheet_id,round.round_id,
    hash('raw ready'),1,hash('source'),['item_a','item_b','item_c','item_d']]));
  const row={...round,incident_fingerprint:env.ORIGIN_FINGERPRINT,c_job_id:'sync_'+id(3),stage_index:2,prior_stage_index:1,
    receipt_digest:hash('receipt'),plan_digest:sealed,continuation_digest:env.ROUND_C_DETAIL_CONTINUATION_SHA256,
    prior_ready_digest:hash('ready'),prior_proof_digest:hash('proof'),c_source_digest:hash('source'),notice_style_digest:hash('style'),
    ready_digest:hash('raw ready'),origin_notice_identity:'synthetic',operation_token:id(4),lease_token:id(5),prior_operation_token:id(6),
    prior_lease_token:id(7),c_source_revision:1,same_month:1,lease_live:1,item_count:4,first_item_id:'item_a',prior_item_id:'item_a',
    item_id:'item_b',plan_json:JSON.stringify(['item_a','item_b','item_d','item_c'])};
  const d1=async sql=>{
    if(sql.endsWith('pause_integrity'))return [{verified:1}];
    assert.match(sql,/FROM serial_pilot_release_c_detail_recurring_lineage/);
    return [row];
  };
  await assert.rejects(runCDetailRecurringPause({phase:'C_PREPARE_DETAIL_RECURRING_PAUSE_DISPATCH',env,d1},round),/PLAN_DRIFT/);
});
