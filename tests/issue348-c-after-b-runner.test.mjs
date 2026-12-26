import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {runCAfterB} from '../scripts/prod-issue348-c-after-b.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const round={round_id:'11111111-1111-4111-8111-111111111111',spreadsheet_id:'synthetic'};
const fingerprint='a'.repeat(64),bJob='sync_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',cJob='sync_bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const row={job_id:bJob,c_job_id:cJob,operation_token:'22222222-2222-4222-8222-222222222222',
  close_token:'33333333-3333-4333-8333-333333333333',close_digest:'1'.repeat(64),provider_digest:'2'.repeat(64),
  recorded_ready_status:'synthetic ready',recorded_ready_stamp:'2020-01-01 00:00:00',origin_notice_identity:'synthetic',
  notice_style_digest:'3'.repeat(64),c_source_revision:1,c_source_digest:'4'.repeat(64),source_revision:1,
  c_expense_id:'synthetic-c',c_trace_id:'synthetic-c-trace',c_updated_at:'synthetic-time',successor_grant_digest:'5'.repeat(64),
  successor_fence:'6'.repeat(64),close_observer_fence:'6'.repeat(64),successor_worker:'44444444-4444-4444-8444-444444444444',
  c_claim_token:'55555555-5555-4555-8555-555555555555',c_epoch_id:'normal_scoped348_c_'+round.round_id,
  reserved_at:'2020-01-01T00:30:00.000Z'};
const receipt=hash(JSON.stringify(['MP348_RELEASE_C_AFTER_B_RECEIPT_V1',round.spreadsheet_id,round.round_id,fingerprint,bJob,
  row.operation_token,row.close_token,row.close_digest,row.recorded_ready_status,row.recorded_ready_stamp,row.origin_notice_identity,
  row.notice_style_digest,row.provider_digest,row.source_revision,cJob,row.c_expense_id,row.c_trace_id,row.c_updated_at,row.c_source_digest,
  row.successor_grant_digest,row.successor_fence,row.successor_worker,row.c_claim_token,row.c_epoch_id]));
const context=(stored,pin=row.close_digest)=>({
  phase:'C_FROM_COMPLETED_B_READ',env:{ORIGIN_FINGERPRINT:fingerprint,ROUND_C_COMPLETED_B_SHA256:pin},
  d1:async sql=>sql.includes('serial_pilot_release_c_after_b_lineage')?[stored]:[{ok:1}],
  admin:()=>assert.fail('historical reservation must not invoke the Worker'),
});

test('completed-B C reservation reads the original immutable receipt',async()=>{
  assert.deepEqual(await runCAfterB(context({...row,receipt_digest:receipt}),round),{
    status:'C_RESERVED',bJobSha256:hash(bJob),cJobSha256:hash(cJob),cReservationSha256:receipt,
  });
});

test('completed-B C reservation rejects a different close pin or a reused job identity',async()=>{
  await assert.rejects(runCAfterB(context({...row,receipt_digest:receipt},'f'.repeat(64)),round),/ISSUE348_C_AFTER_B_CLOSE_DRIFT/);
  await assert.rejects(runCAfterB(context({...row,c_job_id:bJob,receipt_digest:receipt}),round),/ISSUE348_C_AFTER_B_READBACK_REQUIRED/);
});
