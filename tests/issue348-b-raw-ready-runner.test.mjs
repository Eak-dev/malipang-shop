import assert from 'node:assert/strict';
import test from 'node:test';
import {runBRawReady} from '../scripts/prod-issue348-b-raw-ready.mjs';

const round={round_id:'11111111-1111-4111-8111-111111111111',spreadsheet_id:'synthetic'};
const row={job_id:'sync_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',raw_proof_digest:'1'.repeat(64),
  raw_operation_token:'22222222-2222-4222-8222-222222222222',raw_lease_token:'33333333-3333-4333-8333-333333333333',
  raw_lease_until:'2020-01-01T00:15:00.000Z',current_month:1,lease_live:0,attempt_token:null,dispatch_token:null,
  observation_digest:null};
const context=(receipt,proof=row.raw_proof_digest)=>({
  phase:'B_RAW_READY_DISPATCH',
  env:{ORIGIN_FINGERPRINT:'3'.repeat(64),ROUND_B_RAW_PROOF_SHA256:proof},
  d1:async sql=>{
    assert.match(sql,/^SELECT /);
    return sql.includes('p.raw_lease_until')?[receipt]:[{ok:1}];
  },
  admin:()=>assert.fail('blocked proof must never reach the Worker'),
});

test('protected RAW READY holds the verified RAW job after its original lease expires',async()=>{
  assert.equal((await runBRawReady(context(row),round)).status,'B_RAW_READY_LEASE_EXPIRED_RECONCILE');
});

test('protected RAW READY holds a verified RAW job from the previous posting month',async()=>{
  const prior={...row,current_month:0,lease_live:1};
  assert.equal((await runBRawReady(context(prior),round)).status,'B_RAW_READY_HISTORICAL_RECONCILE');
});

test('protected RAW READY refuses a different immutable RAW proof',async()=>{
  await assert.rejects(runBRawReady(context(row,'f'.repeat(64)),round),/ISSUE348_B_RAW_READY_PROOF_DRIFT/);
});
