import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import notice from '../dist/sheets/stable-edit-notice.js';
import {runBFinalClose} from '../scripts/prod-issue348-b-final-close.mjs';

test('protected FINAL close pins the 0095 proof and stays read-only when evidence is absent',async()=>{
  const round={round_id:'11111111-1111-4111-8111-111111111111',spreadsheet_id:'synthetic-book'};
  const fingerprint='1'.repeat(64),proof='2'.repeat(64);
  const forbidden=()=>assert.fail('unexpected provider, approval or mutation');
  let queries=0;
  const ctx={phase:'B_FINAL_CLOSE_READ',env:{ORIGIN_FINGERPRINT:fingerprint,ROUND_B_FINAL_PROOF_SHA256:proof},
    admin:forbidden,verifyProfile:forbidden,requireOwnerApproval:forbidden,preflightWrite:forbidden,
    d1:async(sql,args)=>{
      queries++;
      assert.match(sql,/^SELECT/);
      if(sql.includes('SELECT 1 AS ok'))return [{ok:1}];
      assert.match(sql,/FROM serial_pilot_release_b_final_proof_lineage/);
      assert.match(sql,/issue348_b_daily_dispatch_approval_uses/);
      assert.deepEqual(args,[round.round_id,round.spreadsheet_id,fingerprint]);
      return [];
    }};
  assert.deepEqual(await runBFinalClose(ctx,round),{status:'B_FINAL_CLOSE_NOT_OBSERVED'});
  assert.equal(queries,2);
  await assert.rejects(runBFinalClose({...ctx,phase:'B_FINAL_CLOSE_DISPATCH',env:{ORIGIN_FINGERPRINT:fingerprint}},round),/PROOF_PIN_REQUIRED/);
  assert.equal(queries,2);
});

test('approved observer recovers the exact close after a lost reply and an expired same-month lease',async()=>{
  const digest=byte=>byte.repeat(64);
  const uuid=n=>`${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`;
  const hash=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
  const book='synthetic-book',round=uuid('1'),job=uuid('2'),operation=uuid('3'),lease=uuid('4'),admission=uuid('5'),seal=uuid('6'),version=uuid('7');
  const fence=digest('e'),fingerprint=digest('f'),owner=digest('d'),source=digest('a'),proofGrant=digest('b'),provider=digest('c');
  const epoch=uuid('8'),expense='exp_fixture',priorReady=digest('1'),priorProof=digest('2'),planReady=digest('3');
  const pauseGrant=digest('4'),noticeStyle=digest('5'),noticeId='synthetic-notice';
  const time=Date.now(),month=new Date(time+7*60*60*1000).toISOString().slice(0,7);
  const iso=offset=>new Date(time+offset).toISOString();
  const stamp=offset=>new Date(time+offset+7*60*60*1000).toISOString().slice(0,19).replace('T',' ');
  const readyStatus='พร้อมแก้ไข',paused='พักแก้ไฟล์';
  const startStamp=stamp(-80_000),pauseStamp=stamp(-70_000),endStamp=stamp(-40_000);
  const body=(from,to)=>JSON.stringify({requests:notice.stableNoticeCompareAndSwapRequests(1,from,to)});
  const plan=hash(['MP348_RELEASE_B_DETAIL_PLAN_V1',book,round,planReady,1,source,[]]);
  const pauseBody=body([readyStatus,startStamp],[paused,pauseStamp]);
  const pauseRequest=hash(['MP348_RELEASE_B_FINAL_PAUSE_POST_V1',book,round,operation,lease,admission,plan,priorReady,priorProof,1,0,':batchUpdate',pauseBody]);
  const pause=hash(['MP348_RELEASE_B_FINAL_PAUSE_OBSERVATION_V1',book,round,operation,lease,admission,plan,priorReady,priorProof,1,0,
    pauseGrant,fence,uuid('9'),uuid('a'),pauseRequest,noticeId,noticeStyle,paused,pauseStamp]);
  const manifest=JSON.stringify(['DAILY','EXPENSE_RAW'].map((projection,index)=>[index,expense,projection,index+2,projection,
    1,1,source,uuid(index?'c':'b'),2,4,index?26:29,'synthetic-marker',digest('6'),uuid('d'),uuid('e'),digest('7'),digest('8'),digest('9')]));
  const proof=hash(['MP348_RELEASE_B_FINAL_PROOF_V1',book,round,fingerprint,job,epoch,operation,lease,admission,plan,pause,
    priorReady,priorProof,proofGrant,fence,1,source,1,0,seal,hash(manifest),provider]);
  const p={job_id:job,operation_token:operation,lease_token:lease,admission_token:admission,seal_token:seal,stage_index:1,item_count:0,
    owner_grant_digest:owner,proof_digest:proof,plan_digest:plan,pause_digest:pause,source_digest:source,manifest_digest:hash(manifest),
    provider_digest:provider,final_proof_grant_digest:proofGrant,final_proof_fence:fence,lease_until:iso(-10_000),final_verified_at:iso(-60_000),
    current_month:1,lease_live:0,source_revision:1,posting_month:month,predecessor_ready_digest:priorReady,predecessor_proof_digest:priorProof,
    epoch_id:epoch,plan_ready_digest:planReady,plan_json:'[]',projection_manifest:manifest,ready_status:readyStatus,ready_stamp:startStamp,
    pause_stamp:pauseStamp,notice_sheet_id:1,daily_sheet_id:2,raw_sheet_id:3,daily_sheet_name:'DAILY',raw_sheet_name:'EXPENSE_RAW',
    expense_id:expense,observation_grant_digest:pauseGrant,observer_fence:fence,origin_notice_identity:noticeId,notice_style_digest:noticeStyle,
    attempt_token:uuid('9'),dispatch_token:uuid('a'),request_body:pauseBody,request_digest:pauseRequest};
  const readyBody=body([paused,pauseStamp],[readyStatus,endStamp]);
  const readyRequest=hash(['MP348_RELEASE_B_FINAL_READY_POST_V1',book,round,operation,lease,admission,plan,pause,seal,proof,1,provider,':batchUpdate',readyBody]);
  const readyAttempt=uuid('b'),readyDispatch=uuid('c'),closeToken=uuid('d');
  const attempted={attempt_token:readyAttempt,dispatch_token:readyDispatch,ready_status:readyStatus,ready_stamp:endStamp,request_body:readyBody,
    request_digest:readyRequest,prepared_at:iso(-40_000),started_at:iso(-39_000),writer_approved:iso(-50_000),writer_expires:iso(-20_000),
    writer_revoked:iso(-30_000),unapplied_close:null};
  const writer=hash('synthetic-writer'),reader=digest('7');
  const scope={round_id:round,spreadsheet_id:book};
  let expected,recorded,dispatches=0;
  const ctx={sha:'a'.repeat(40),version,databaseId:'fixture-db',backupCreatedAt:time,
    env:{ORIGIN_FINGERPRINT:fingerprint,ORIGIN_FENCE_SHA256:fence,ORIGIN_WRITER_SHA256:writer,ROUND_B_FINAL_PROOF_SHA256:proof},
    d1:async(sql,args)=>{
      if(sql.includes('SELECT 1 AS ok'))return [{ok:1}];
      if(sql.includes('FROM serial_pilot_release_b_final_proof_lineage'))return [p];
      if(sql.includes('FROM serial_pilot_release_b_final_close_lineage'))return recorded?[recorded]:[];
      if(sql.includes('FROM serial_pilot_release_b_final_close_attempts a'))return [attempted];
      if(sql.includes('FROM serial_pilot_release_b_final_close_scope'))return [{next_ready_status:readyStatus}];
      if(sql.startsWith('INSERT')){
        assert.match(sql,/serial_pilot_release_b_final_close_grants/);
        assert.match(sql,/JOIN serial_pilot_release_b_final_admissions a/);
        assert.match(sql,/a\.stage_index=CAST\(\? AS INTEGER\)/);
        assert.doesNotMatch(sql,/p\.stage_index/);
        assert.equal([...sql.matchAll(/\?/g)].length,args.length);
        assert.ok(args.includes(reader));
        assert.ok(args.includes(readyAttempt));
        return [{grant_digest:args[0],expires_at:iso(60_000)}];
      }
      assert.match(sql,/FROM serial_pilot_release_b_final_close_grants WHERE operation_token/);
      return [{grant_digest:digest('0'),state:'REVOKED'}];
    },verifyProfile:async()=>{},getScope:async()=>({workbookSha256:hash(book),writerSha256:writer,bFinalCloseObserveReaderSha256:reader}),
    requireOwnerApproval:async line=>assert.equal(line,'Approved #348 B FINAL CLOSE OBSERVE SHA-256: '+expected),preflightWrite:async()=>{},
    admin:async request=>{
      dispatches++;
      assert.equal(request.mode,'OBSERVE');
      assert.equal(request.selection.proofSealToken,seal);
      assert.equal(request.selection.proofDigest,proof);
      const grant=request.selection.grantDigest;
      const close=hash(['MP348_RELEASE_B_FINAL_CLOSE_V1',book,round,fingerprint,job,operation,lease,admission,plan,pause,seal,proof,
        1,source,1,0,hash(manifest),provider,grant,fence,readyAttempt,readyDispatch,readyRequest,readyStatus,endStamp,closeToken]);
      recorded={...p,close_token:closeToken,close_digest:close,close_observer_grant_digest:grant,close_observer_fence:fence,
        close_dispatch_fence:fence,close_observer_worker:version,ready_attempt_token:readyAttempt,ready_dispatch_token:readyDispatch,
        ready_request_digest:readyRequest,ready_request_body:readyBody,recorded_ready_status:readyStatus,recorded_ready_stamp:endStamp};
      throw Error('synthetic lost Worker reply');
    }};
  const prepare=await runBFinalClose({...ctx,phase:'B_PREPARE_FINAL_CLOSE_OBSERVE'},scope);
  assert.equal(prepare.status,'B_FINAL_CLOSE_PREPARED');
  expected=prepare.approvalSha256;
  const result=await runBFinalClose({...ctx,phase:'B_FINAL_CLOSE_OBSERVE'},scope);
  assert.deepEqual(result,{status:'B_FINAL_CLOSE_RECORDED',jobSha256:hash(job),itemCount:0,bFinalCloseSha256:recorded.close_digest});
  p.current_month=0;
  assert.deepEqual(await runBFinalClose({...ctx,phase:'B_FINAL_CLOSE_READ',version:uuid('f')},scope),result);
  await assert.rejects(runBFinalClose({...ctx,phase:'B_FINAL_CLOSE_READ',env:{...ctx.env,ROUND_B_FINAL_PROOF_SHA256:digest('3')}},scope),/PROOF_DRIFT/);
  const saved=recorded;
  recorded={...saved,close_digest:digest('0')};
  await assert.rejects(runBFinalClose({...ctx,phase:'B_FINAL_CLOSE_READ'},scope),/READBACK_REQUIRED/);
  recorded=null;
  assert.deepEqual(await runBFinalClose({...ctx,phase:'B_FINAL_CLOSE_OBSERVE'},scope),
    {status:'B_FINAL_CLOSE_HISTORICAL_RECONCILE',jobSha256:hash(job),itemCount:0});
  assert.equal(dispatches,1);
});
