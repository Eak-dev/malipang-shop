import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import send from '../dist/sheets/release-c-daily-provider.js';
import {runCDailyProof} from '../scripts/prod-issue348-c-daily-proof.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const uuid=suffix=>'71998765-abcd-4abc-8abc-00000000000'+suffix;
const round={round_id:uuid('1'),spreadsheet_id:'synthetic-book'};
const version=uuid('2'),job='sync_'+uuid('3'),writer=hash('writer'),reader=hash('proof reader');
const fence=hash('fence'),fingerprint=hash('fingerprint'),adoption=hash('adoption'),writerGrant=hash('send grant');

async function fixture({parked=false,protectedB=true,observe='lost',backupCreatedAt=Date.now()}={}){
  const events=[];
  let positive,grant;
  const p={spreadsheet_id:round.spreadsheet_id,round_id:round.round_id,c_job_id:job,adoption_digest:adoption,lease_token:uuid('4'),
    c_claim_token:uuid('5'),c_epoch_id:'normal_scoped348_c_'+round.round_id,c_source_revision:1,c_source_digest:hash('source'),
    park_bridge_digest:parked?hash('bridge'):null,close_token:parked?null:uuid('6'),prepare_token:uuid('7'),dispatch_token:uuid('8'),
    started_at:'2026-12-20T06:01:00.000Z',daily_grant_digest:writerGrant,daily_fence:fence,
    pause_digest:hash('pause'),pacing_admitted_ms:30,pacing_total_admissions:3,writer_inactive:1,current_month:1,
    request_body:'{"requests":[{"test":true}]}',
  };
  const originalSend={roundId:round.round_id,cJobId:job,adoptionDigest:adoption,leaseToken:p.lease_token,
    grantDigest:writerGrant,externalFenceDigest:fence};
  p.request_digest=await send.releaseCDailyRequestDigest(round.spreadsheet_id,originalSend,p,p.request_body);
  const env={ROUND_C_DAILY_REQUEST_SHA256:p.request_digest,ORIGIN_FINGERPRINT:fingerprint,ORIGIN_FENCE_SHA256:fence,
    ORIGIN_WRITER_SHA256:writer,EXPECTED_WORKER_VERSION_SHA256:hash(version),PRODUCTION_CHANGE:'1',
    DEPLOY_RUN_ID:'1',BACKUP_RUN_ID:'2',ROUND_ID_SHA256:hash(round.round_id)};
  const d1=async(sql,args)=>{
    if(sql.startsWith('SELECT a.c_job_id'))return [p];
    if(sql.startsWith('SELECT 1 AS ok FROM serial_pilot_release_b_daily_dispatches')){
      assert.match(sql,/issue348_b_daily_dispatch_approval_uses/);
      events.push('check B spend');
      return protectedB?[{ok:1}]:[];
    }
    if(sql.startsWith('SELECT grant_digest,proof_digest'))return positive?[{grant_digest:grant,proof_digest:positive.proof_digest}]:[];
    if(sql.startsWith('SELECT a.*'))return positive?[positive]:[];
    if(sql.startsWith('SELECT 1 AS ok FROM serial_pilot_release_c_daily_proof_scope'))return [{ok:1}];
    if(sql.startsWith('SELECT grant_digest,'))return grant?[{grant_digest:grant,state:'PENDING'}]:[];
    if(sql.startsWith('INSERT INTO serial_pilot_release_c_daily_proof_grants')){
      assert.match(sql,/writer\.revoked_at<=/);
      assert.match(sql,/adoption\.park_bridge_digest IS NOT NULL OR EXISTS/);
      assert.equal(args[17],p.request_digest);
      grant=args[0];
      events.push('issue');
      return [{grant_digest:grant}];
    }
    assert.fail('unexpected D1 statement');
  };
  const admin=async call=>{
    const {grantDigest:_writerGrant,...common}=originalSend;
    assert.deepEqual(call,{action:'RUN_SCOPED_STAGE',stage:'C_DAILY_PROOF',mode:'OBSERVE',jobId:job,selection:{
      ...common,dispatchToken:p.dispatch_token,requestDigest:p.request_digest,grantDigest:grant,
    }});
    events.push('observe');
    if(observe==='nothing')throw Error('observation unavailable');
    positive={...p,proof_grant_digest:grant,proof_worker:version,proof_reader:reader,proof_fence:fence,journal_state:'VERIFIED',
      c_pause_stamp:'2026-12-20 13:00:00',origin_notice_identity:hash('notice'),notice_style_digest:hash('style'),
      daily_sheet_id:2,marker:'test marker',target_row:8,before_rows:10,before_columns:29,blank_tail:0,
      before_digest:hash('before'),payload_digest:hash('payload'),preimage_digest:hash('preimage')};
    const q=positive;
    q.proof_digest=hash(JSON.stringify(['MP348_RELEASE_C_DAILY_PROOF_V1',round.spreadsheet_id,round.round_id,job,adoption,
      p.lease_token,p.dispatch_token,p.request_digest,grant,fence,version,reader,p.c_claim_token,p.c_epoch_id,p.c_source_revision,
      p.c_source_digest,p.pause_digest,q.c_pause_stamp,q.origin_notice_identity,q.notice_style_digest,p.pacing_admitted_ms,
      p.pacing_total_admissions,q.daily_sheet_id,q.marker,q.target_row,q.before_rows,q.before_columns,q.blank_tail,q.before_digest,
      q.payload_digest,p.prepare_token,q.preimage_digest]));
    if(observe==='lost')throw Error('observation committed and reply lost');
    return {ok:true,body:{servedVersion:version,outcome:'C_DAILY_VERIFIED',successorJobId:job,
      proofDigest:observe==='wrong digest'?hash('different proof'):q.proof_digest}};
  };
  const ctx={env,version,sha:hash('main'),databaseId:'synthetic-db',backupCreatedAt,d1,admin,
    verifyProfile:async(_version,flags)=>assert.equal(flags.ISSUE348_ROUND_C_DAILY_PROOF_ENABLED,'true'),
    getScope:async()=>({workbookSha256:hash(round.spreadsheet_id),writerSha256:writer,cDailyProofReaderSha256:reader}),
    requireOwnerApproval:async confirmation=>assert.match(confirmation,/^Approved #348 C DAILY proof SHA-256: [a-f0-9]{64}$/),
    preflightWrite:async()=>{},
  };
  return {events,p,env,receipt:()=>positive,run:phase=>runCDailyProof({...ctx,phase},round)};
}

test('protected C DAILY PROOF recovers exact parked receipt after lost observation ACK',async()=>{
  const h=await fixture({parked:true,protectedB:false});
  h.p.writer_inactive=0;
  assert.equal((await h.run('C_OBSERVE_DAILY_PROOF')).status,'C_DAILY_PROOF_WRITER_PENDING');
  assert.deepEqual(h.events,[]);
  h.p.writer_inactive=1;
  assert.match((await h.run('C_PREPARE_DAILY_PROOF')).approvalSha256,/^[a-f0-9]{64}$/);
  const verified=await h.run('C_OBSERVE_DAILY_PROOF');
  assert.deepEqual(verified,{status:'C_DAILY_VERIFIED',cJobSha256:hash(job),cDailyProofSha256:h.receipt().proof_digest});
  h.p.current_month=0;
  assert.deepEqual(await h.run('C_OBSERVE_DAILY_PROOF'),verified);
  assert.deepEqual(await h.run('C_DAILY_PROOF_READ'),verified);
  assert.deepEqual(h.events,['issue','observe']);
  h.receipt().preimage_digest=hash('drift');
  await assert.rejects(h.run('C_DAILY_PROOF_READ'),/READBACK_REQUIRED/);
});

test('protected C DAILY PROOF needs 0129 for completed B, open month and fresh backup',async()=>{
  let h=await fixture({protectedB:false});
  await assert.rejects(h.run('C_OBSERVE_DAILY_PROOF'),/LINEAGE_REQUIRED/);
  assert.deepEqual(h.events,['check B spend']);
  h=await fixture();
  h.p.current_month=0;
  assert.equal((await h.run('C_OBSERVE_DAILY_PROOF')).status,'C_DAILY_PROOF_HISTORICAL_RECONCILE');
  h.env.ROUND_C_DAILY_REQUEST_SHA256=hash('wrong request');
  await assert.rejects(h.run('C_DAILY_PROOF_READ'),/REQUEST_DRIFT/);
  h=await fixture({backupCreatedAt:Date.now()-3_600_001});
  await assert.rejects(h.run('C_OBSERVE_DAILY_PROOF'),/BACKUP_EXPIRED/);
  assert.equal(h.events.includes('issue'),false);
});

test('protected C DAILY PROOF checks a positive acknowledgement and avoids replay on ambiguity',async()=>{
  let h=await fixture({observe:'wrong digest'});
  await assert.rejects(h.run('C_OBSERVE_DAILY_PROOF'),/READBACK_REQUIRED/);
  assert.equal((await h.run('C_DAILY_PROOF_READ')).status,'C_DAILY_VERIFIED');
  h=await fixture({observe:'nothing'});
  await assert.rejects(h.run('C_OBSERVE_DAILY_PROOF'),/READBACK_REQUIRED/);
  assert.equal((await h.run('C_OBSERVE_DAILY_PROOF')).status,'C_DAILY_PROOF_APPROVAL_PENDING');
  assert.equal(h.events.filter(event=>event==='observe').length,1);
});
