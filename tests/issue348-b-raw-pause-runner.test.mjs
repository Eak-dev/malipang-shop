import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {runBRawPause} from '../scripts/prod-issue348-b-raw-pause.mjs';

const round={round_id:'11111111-1111-4111-8111-111111111111',spreadsheet_id:'synthetic'};
const hash=value=>createHash('sha256').update(value).digest('hex');

const row={job_id:'sync_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',ready_digest:'1'.repeat(64),admission_grant_digest:'2'.repeat(64),
  operation_token:'22222222-2222-4222-8222-222222222222',lease_token:'33333333-3333-4333-8333-333333333333',
  lease_until:'2020-01-01T00:15:00.000Z',current_month:1,lease_live:0,attempt_token:null,dispatch_token:null,
  observation_digest:null};
const bRawAdmissionSha256=hash(JSON.stringify(['malipang-348-b-raw-admission-receipt-v1',round.round_id,
  row.job_id,row.ready_digest,row.admission_grant_digest,row.operation_token,row.lease_token]));
const context=(receipt,admissionPin=bRawAdmissionSha256)=>({
  phase:'B_RAW_PAUSE_DISPATCH',
  env:{ORIGIN_FINGERPRINT:'3'.repeat(64),ROUND_B_RAW_ADMISSION_SHA256:admissionPin},
  d1:async sql=>{
    assert.match(sql,/^SELECT /);
    return sql.includes('a.lease_until')?[receipt]:[{ok:1}];
  },
  admin:()=>assert.fail('blocked admission must never reach the Worker'),
});

test('protected RAW PAUSE holds an admitted job when its original lease expired',async()=>{
  assert.deepEqual(await runBRawPause(context(row),round),{
    status:'B_RAW_PAUSE_LEASE_EXPIRED_RECONCILE',jobSha256:hash(row.job_id),
  });
});

test('protected RAW PAUSE holds an admission from a previous posting month',async()=>{
  assert.deepEqual(await runBRawPause(context({...row,current_month:0,lease_live:1}),round),{
    status:'B_RAW_PAUSE_HISTORICAL_RECONCILE',jobSha256:hash(row.job_id),
  });
});

test('protected RAW PAUSE refuses the receipt from a different admission',async()=>{
  await assert.rejects(runBRawPause(context(row,'f'.repeat(64)),round),/ISSUE348_B_RAW_PAUSE_ADMISSION_DRIFT/);
});
