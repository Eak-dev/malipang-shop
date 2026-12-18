import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {runBDetailReady} from '../scripts/prod-issue348-b-detail-ready.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const uuid=n=>`${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`;
const book='synthetic-book', round=uuid('1'), job=uuid('2');
const scope={round_id:round,spreadsheet_id:book};

test('DETAIL READY read returns only the exact historical next cursor on a replacement Worker',async()=>{
  const proof='1'.repeat(64), preimage='2'.repeat(64), plan='3'.repeat(64), pause='4'.repeat(64);
  const fence='5'.repeat(64), grant='6'.repeat(64), noticeStyle='7'.repeat(64), owner='8'.repeat(64);
  const operation=uuid('3'),lease=uuid('4'),attempt=uuid('5'),dispatch=uuid('6');
  const noticeIdentity='synthetic-notice',item='item_b',nextItem='item_c';
  const status='พร้อมแก้ไข',stamp='2026-12-01 08:00:15',pauseStamp='2026-12-01 08:00:00';
  const stampAt='2026-12-01T01:00:15.000Z',started='2026-12-01T01:00:16.000Z';
  const writerApproved='2026-12-01T01:00:01.000Z',writerRevoked='2026-12-01T01:00:20.000Z';
  const verified='2026-12-01T01:00:22.000Z',expires='2026-12-01T01:02:00.000Z';
  const requestBody=JSON.stringify({requests:[['พักแก้ไฟล์',status],[pauseStamp,stamp]].map(([find,replacement],index)=>({findReplace:{
    range:{sheetId:1,startRowIndex:0,endRowIndex:1,startColumnIndex:index+1,endColumnIndex:index+2},find,replacement,
    matchCase:true,matchEntireCell:true,searchByRegex:false,includeFormulas:false,
  }}))});
  const request=hash(JSON.stringify(['MP348_RELEASE_B_DETAIL_READY_POST_V1',book,round,operation,lease,plan,pause,proof,2,item,':batchUpdate',requestBody]));
  const receipt=hash(JSON.stringify(['MP348_RELEASE_B_DETAIL_READY_OBSERVATION_V1',book,round,operation,lease,plan,pause,proof,
    2,item,preimage,grant,fence,attempt,dispatch,request,1,noticeIdentity,noticeStyle,status,stamp,'DETAIL',3,nextItem]));
  const expected={status:'B_DETAIL_READY_RECORDED',jobSha256:hash(job),bDetailStageIndex:2,bDetailReadySha256:receipt,nextStage:'DETAIL',nextStageIndex:3};
  const row={job_id:job,detail_proof_digest:proof,detail_preimage_digest:preimage,detail_proof_grant_digest:'9'.repeat(64),
    detail_proof_fence:fence,detail_proof_verified_at:writerApproved,source_revision:1,source_digest:'a'.repeat(64),
    plan_digest:plan,pause_digest:pause,pause_stamp:pauseStamp,operation_token:operation,lease_token:lease,lease_until:expires,
    posting_month:'2026-12',owner_grant_digest:owner,stage_index:2,item_id:item,next_stage:'DETAIL',next_stage_index:3,next_item_id:nextItem,
    notice_sheet_id:1,origin_notice_identity:noticeIdentity,notice_style_digest:noticeStyle,current_month:0,lease_live:0};
  const evidence={attempt_token:attempt,dispatch_token:dispatch,request_digest:request,request_body:requestBody,
    ready_status:status,ready_stamp:stamp,prepared_at:stampAt,started_at:started,writer_approved:writerApproved,
    writer_expires:expires,writer_revoked:writerRevoked,result_digest:receipt};
  const cursor={...row,...evidence,observation_digest:receipt,observation_grant_digest:grant,observer_fence:fence,
    observation_worker:uuid('8'),recorded_ready_status:status,recorded_ready_stamp:stamp,ready_request_digest:request,verified_at:verified};
  const ctx={phase:'B_DETAIL_READY_READ',version:uuid('9'),env:{ORIGIN_FINGERPRINT:'f'.repeat(64),
    ROUND_B_DETAIL_PROOF_SHA256:proof,ROUND_B_DETAIL_STAGE_INDEX:'2'},
    d1:async(sql,args)=>{
      if(sql.includes(' SELECT 1 FROM serial_pilot_release_b_detail_ready_integrity')||sql.includes('SELECT 1 AS ok'))return [{ok:1}];
      if(sql.includes('serial_pilot_release_b_detail_ready_cursors'))return [cursor];
      if(sql.includes('serial_pilot_release_b_detail_ready_attempts a'))return [evidence];
      assert.match(sql,/FROM serial_pilot_release_b_detail_ready_verified_lineage/);
      assert.deepEqual(args,[round,book,'f'.repeat(64),2]);
      return [row];
    },admin:async()=>assert.fail('historical read called Worker'),preflightWrite:async()=>assert.fail('historical read tried to write')};
  assert.deepEqual(await runBDetailReady(ctx,scope),expected);
  await assert.rejects(runBDetailReady({...ctx,env:{...ctx.env,ROUND_B_DETAIL_PROOF_SHA256:'e'.repeat(64)}},scope),/PROOF_DRIFT/);
  await assert.rejects(runBDetailReady({...ctx,env:{...ctx.env,ROUND_B_DETAIL_STAGE_INDEX:'0'}},scope),/STAGE_REQUIRED/);
});
