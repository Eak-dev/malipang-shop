import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import detail from '../dist/sheets/release-b-detail-admission.js';
import {runBFinalAdmission} from '../scripts/prod-issue348-b-final-admission.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const round={round_id:'11111111-1111-4111-8111-111111111111',spreadsheet_id:'synthetic'};
const job='sync_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const rawReady='1'.repeat(64);
const row={
  job_id:job,source_stage:'EXPENSE_RAW',stage_index:0,item_count:0,plan_json:'[]',plan_ready_digest:rawReady,
  ready_digest:rawReady,source_revision:1,source_digest:'2'.repeat(64),detail_admission_grant:'3'.repeat(64),
  detail_admission_token:'22222222-2222-4222-8222-222222222222',final_admission_grant_digest:'4'.repeat(64),
  final_admission_token:'33333333-3333-4333-8333-333333333333',final_operation_token:'44444444-4444-4444-8444-444444444444',
  final_lease_token:'55555555-5555-4555-8555-555555555555',final_admission_worker:'66666666-6666-4666-8666-666666666666',
  final_admission_fence:'5'.repeat(64),operation_token:'77777777-7777-4777-8777-777777777777',
  final_lease_until:'2020-01-01T00:15:00.000Z',
};
const context=(sealed,pin)=>({
  phase:'B_FINAL_ADMISSION_READ',
  env:{ORIGIN_FINGERPRINT:'6'.repeat(64),ROUND_B_FINAL_PREDECESSOR_SHA256:pin},
  d1:async sql=>sql.includes('final_admission_lineage')?[sealed]:[{ok:1}],
  admin:()=>assert.fail('historical read must never reach the Worker'),
});

test('FINAL admission checks the zero-item cursor pin and recovers the exact historical digest',async()=>{
  const plan=await detail.releaseBDetailPlanDigest(round.spreadsheet_id,round.round_id,rawReady,row.source_revision,row.source_digest,[]);
  const pin=hash(JSON.stringify(['malipang-348-b-detail-admission-receipt-v1',round.round_id,job,rawReady,
    row.detail_admission_grant,row.detail_admission_token,plan,null,null]));
  const expected=hash(JSON.stringify(['malipang-348-b-final-admission-receipt-v1',round.round_id,job,'EXPENSE_RAW',
    rawReady,row.final_admission_grant_digest,row.final_admission_token,plan,0,row.final_operation_token,row.final_lease_token]));
  assert.deepEqual(await runBFinalAdmission(context({...row,plan_digest:plan},pin),round),{
    status:'B_FINAL_ADMISSION_RECORDED',jobSha256:hash(job),itemCount:0,bFinalAdmissionSha256:expected,
  });
  await assert.rejects(runBFinalAdmission(context({...row,plan_digest:plan},rawReady),round),
    /ISSUE348_B_FINAL_ADMISSION_PREDECESSOR_DRIFT/);
});

test('FINAL admission accepts the last DETAIL READY digest as the nonempty predecessor',async()=>{
  const ready='7'.repeat(64),ordered=['item_x'];
  const plan=await detail.releaseBDetailPlanDigest(round.spreadsheet_id,round.round_id,rawReady,row.source_revision,row.source_digest,ordered);
  const stored={...row,ready_digest:ready,item_count:1,plan_json:JSON.stringify(ordered),stage_index:1,source_stage:'DETAIL',plan_digest:plan};
  const result=await runBFinalAdmission(context(stored,ready),round);
  assert.equal(result.status,'B_FINAL_ADMISSION_RECORDED');
  assert.equal(result.itemCount,1);
  await assert.rejects(runBFinalAdmission(context(stored,'1'.repeat(64)),round),/ISSUE348_B_FINAL_ADMISSION_PREDECESSOR_DRIFT/);
});
