import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {runBFinalProof} from '../scripts/prod-issue348-b-final-proof.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const round={round_id:'11111111-1111-4111-8111-111111111111',spreadsheet_id:'synthetic'};
const fingerprint='1'.repeat(64),job='sync_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const row={
  job_id:job,epoch_id:'22222222-2222-4222-8222-222222222222',operation_token:'33333333-3333-4333-8333-333333333333',
  lease_token:'44444444-4444-4444-8444-444444444444',admission_token:'55555555-5555-4555-8555-555555555555',
  plan_digest:'2'.repeat(64),pause_digest:'3'.repeat(64),predecessor_ready_digest:'4'.repeat(64),predecessor_proof_digest:'5'.repeat(64),
  final_proof_grant_digest:'6'.repeat(64),final_proof_fence:'7'.repeat(64),source_revision:1,source_digest:'8'.repeat(64),
  stage_index:1,item_count:0,seal_token:'66666666-6666-4666-8666-666666666666',manifest_digest:'9'.repeat(64),
  provider_digest:'a'.repeat(64),manifest_count:2,manifest_length:200,final_proof_worker:'77777777-7777-4777-8777-777777777777',
  final_verified_at:'2020-01-01T00:15:00.000Z',
};
const sealed=hash(JSON.stringify(['MP348_RELEASE_B_FINAL_PROOF_V1',round.spreadsheet_id,round.round_id,fingerprint,job,row.epoch_id,
  row.operation_token,row.lease_token,row.admission_token,row.plan_digest,row.pause_digest,row.predecessor_ready_digest,
  row.predecessor_proof_digest,row.final_proof_grant_digest,row.final_proof_fence,row.source_revision,row.source_digest,
  row.stage_index,row.item_count,row.seal_token,row.manifest_digest,row.provider_digest]));
const context=(proof,pin=row.pause_digest)=>({
  phase:'B_FINAL_PROOF_READ',env:{ORIGIN_FINGERPRINT:fingerprint,ROUND_B_FINAL_PAUSE_SHA256:pin},
  d1:async sql=>sql.includes('final_proof_lineage')?[{...row,proof_digest:proof}]:[{ok:1}],
  admin:()=>assert.fail('historical read must never reach the Worker'),
});

test('FINAL proof recovers its exact historical seal from the pause pin',async()=>{
  assert.deepEqual(await runBFinalProof(context(sealed),round),{
    status:'B_FINAL_PROOF_RECORDED',jobSha256:hash(job),itemCount:0,bFinalProofSha256:sealed,
  });
});

test('FINAL proof refuses a different pause receipt or altered seal',async()=>{
  await assert.rejects(runBFinalProof(context(sealed,'f'.repeat(64)),round),/ISSUE348_B_FINAL_PROOF_PAUSE_DRIFT/);
  await assert.rejects(runBFinalProof(context('f'.repeat(64)),round),/ISSUE348_B_FINAL_PROOF_READBACK_REQUIRED/);
});
