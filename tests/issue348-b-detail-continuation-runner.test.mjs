import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import detail from '../dist/sheets/release-b-detail-admission.js';
import {runBDetailContinuation} from '../scripts/prod-issue348-b-detail-continuation.mjs';

const round={round_id:'11111111-1111-4111-8111-111111111111',spreadsheet_id:'synthetic'};
const job='sync_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ready='1'.repeat(64);
const scope={ORIGIN_FINGERPRINT:'2'.repeat(64),ROUND_B_DETAIL_READY_SHA256:ready,ROUND_B_DETAIL_STAGE_INDEX:'2'};
const hash=value=>createHash('sha256').update(value).digest('hex');
const row={
  job_id:job,stage_index:2,prior_ready_digest:ready,item_id:'item_b',item_count:2,
  plan_ready_digest:'3'.repeat(64),source_digest:'4'.repeat(64),source_revision:1,plan_json:'["item_a","item_b"]',
  grant_digest:'5'.repeat(64),worker_version:'22222222-2222-4222-8222-222222222222',
  prior_operation_token:'33333333-3333-4333-8333-333333333333',admission_token:'44444444-4444-4444-8444-444444444444',
  operation_token:'55555555-5555-4555-8555-555555555555',lease_token:'66666666-6666-4666-8666-666666666666',
  lease_until:'2020-01-01T00:15:00.000Z',external_fence_digest:'6'.repeat(64),
};
const context=env=>({
  phase:'B_DETAIL_CONTINUATION_READ',env,
  d1:async sql=>{
    assert.match(sql,/^SELECT /);
    if(!sql.includes('continuation_lineage'))return [{ok:1}];
    const plan_digest=await detail.releaseBDetailPlanDigest(round.spreadsheet_id,round.round_id,row.plan_ready_digest,
      row.source_revision,row.source_digest,JSON.parse(row.plan_json));
    return [{...row,plan_digest}];
  },
  admin:()=>assert.fail('historical read must never reach the Worker'),
});

test('protected DETAIL continuation returns the original expired stage-2 receipt digest',async()=>{
  const expectedPlan=await detail.releaseBDetailPlanDigest(round.spreadsheet_id,round.round_id,row.plan_ready_digest,
    row.source_revision,row.source_digest,JSON.parse(row.plan_json));
  const proof=hash(JSON.stringify(['malipang-348-b-detail-continuation-receipt-v1',round.round_id,job,ready,
    row.grant_digest,row.admission_token,expectedPlan,2,row.operation_token,row.lease_token]));
  assert.deepEqual(await runBDetailContinuation(context(scope),round),{
    status:'B_DETAIL_CONTINUATION_RECORDED',jobSha256:hash(job),bDetailStageIndex:2,bDetailContinuationSha256:proof,
  });
});

test('protected DETAIL continuation rejects stage 1 rather than advancing the first admission',async()=>{
  await assert.rejects(runBDetailContinuation(context({...scope,ROUND_B_DETAIL_STAGE_INDEX:'1'}),round),
    /ISSUE348_B_DETAIL_CONTINUATION_STAGE_REQUIRED/);
});
