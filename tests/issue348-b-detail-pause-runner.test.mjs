import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {runBDetailPause} from '../scripts/prod-issue348-b-detail-pause.mjs';

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const round={round_id:'11111111-1111-4111-8111-111111111111',spreadsheet_id:'synthetic'};
const row={job_id:'sync_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',predecessor_ready_digest:'1'.repeat(64),plan_digest:'2'.repeat(64),
  operation_token:'22222222-2222-4222-8222-222222222222',lease_token:'33333333-3333-4333-8333-333333333333',
  admission_token:'44444444-4444-4444-8444-444444444444',admission_grant_digest:'3'.repeat(64),stage_index:2,
  lease_until:'2020-01-01T00:15:00.000Z',current_month:1,lease_live:0};
const receipt=hash(['malipang-348-b-detail-continuation-receipt-v1',round.round_id,row.job_id,row.predecessor_ready_digest,
  row.admission_grant_digest,row.admission_token,row.plan_digest,row.stage_index,row.operation_token,row.lease_token]);
const context=(options={})=>({
  phase:'B_DETAIL_PAUSE_DISPATCH',
  env:{ORIGIN_FINGERPRINT:'4'.repeat(64),ROUND_B_DETAIL_STAGE_INDEX:'2',ROUND_B_DETAIL_ADMISSION_SHA256:receipt,...options.env},
  d1:async sql=>{
    assert.match(sql,/^SELECT /);
    if(sql.includes('p.lease_until'))return [{...row,...options.row}];
    if(sql.includes('a.attempt_token'))return [];
    return [{ok:1}];
  },
  admin:()=>assert.fail('blocked admission must never reach the Worker'),
});

test('protected recurring DETAIL PAUSE does not dispatch after the exact lease expires',async()=>{
  const result=await runBDetailPause(context(),round);
  assert.equal(result.status,'B_DETAIL_PAUSE_LEASE_EXPIRED_RECONCILE');
  assert.equal(result.bDetailStageIndex,2);
});

test('protected recurring DETAIL PAUSE refuses a pin from another ordinal',async()=>{
  await assert.rejects(runBDetailPause(context({env:{ROUND_B_DETAIL_STAGE_INDEX:'3'}}),round),/ISSUE348_B_DETAIL_PAUSE_READBACK_REQUIRED/);
});

test('protected recurring DETAIL PAUSE cannot cross Bangkok posting months',async()=>{
  const result=await runBDetailPause(context({row:{current_month:0,lease_live:1}}),round);
  assert.equal(result.status,'B_DETAIL_PAUSE_HISTORICAL_RECONCILE');
});
