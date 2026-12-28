import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import admission from '../dist/sheets/release-c-raw-admission.js';
import ready from '../dist/sheets/release-c-daily-ready.js';
import {runCRawAdmission} from '../scripts/prod-issue348-c-raw-admission.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const uuid=n=>'69555555-5555-4555-8555-55555555555'+n;
const round={round_id:uuid(1),spreadsheet_id:'synthetic-book'},version=uuid(2),cJob='sync_'+uuid(3);
const pin=hash('READY'),fence=hash('fence'),reader=hash('scope reader'),fingerprint=hash('incident');

function fixture(t,{parked=false,protectedB=true,loseAck=false}={}){
  const events=[];
  const cursor={round_id:round.round_id,spreadsheet_id:round.spreadsheet_id,incident_fingerprint:fingerprint,c_job_id:cJob,
    close_token:parked?null:uuid(4),park_bridge_digest:parked?hash('bridge'):null,posting_month:new Date(Date.now()+7*60*60*1000).toISOString().slice(0,7),current_month:1,
    c_claim_token:uuid(5),c_epoch_id:'normal_scoped348_c_'+round.round_id,c_source_revision:12,c_source_digest:hash('source'),
    lease_token:uuid(6),adoption_digest:hash('adoption'),proof_digest:hash('proof'),preimage_digest:hash('preimage'),
    c_ready_digest:pin,c_ready_dispatch_fence:fence,c_ready_observer_fence:fence,c_ready_observer_grant_digest:hash('observer'),
    c_ready_verified_at:'2026-12-20T00:01:04.000Z',c_ready_next_stage:'EXPENSE_RAW',pacing_admitted_ms:123,pacing_total_admissions:4};
  const env={ORIGIN_FINGERPRINT:fingerprint,ORIGIN_FENCE_SHA256:fence,ORIGIN_WRITER_SHA256:hash('writer'),
    ROUND_C_DAILY_READY_SHA256:pin,ROUND_ID_SHA256:hash(round.round_id),EXPECTED_WORKER_VERSION_SHA256:hash(version)};
  const grantLog=[];
  let stored=null;
  t.mock.method(ready,'verifyReleaseCDailyReadyEvidence',async (book,selection,witness)=>
    book===round.spreadsheet_id&&selection.proofDigest===cursor.proof_digest&&witness.c_ready_digest===pin);
  t.mock.method(admission,'verifyReleaseCRawAdmissionEvidence',async (book,selection,witness)=>
    book===round.spreadsheet_id&&selection.readyDigest===pin&&witness.raw_receipt_digest===hash('receipt')&&
    witness.raw_grant_digest===selection.grantDigest);
  const d1=async(sql,args)=>{
    if(sql.includes('FROM serial_pilot_release_c_raw_admissions a')&&sql.startsWith('SELECT a.grant_digest'))
      return stored?[{grant_digest:stored.raw_grant_digest,receipt_digest:stored.raw_receipt_digest}]:[];
    if(sql.includes('FROM serial_pilot_release_c_raw_lineage p'))return stored?[stored]:[];
    if(sql.includes('FROM serial_pilot_release_c_daily_ready_positive p'))return [cursor];
    if(sql.includes('FROM serial_pilot_release_b_daily_dispatches b')&&sql.startsWith('SELECT 1 AS ok')){
      events.push('lineage');
      assert.match(sql,/issue348_b_daily_dispatch_approval_uses/);
      return protectedB?[{ok:1}]:[];
    }
    if(sql.includes('FROM serial_pilot_release_c_raw_pending p'))return [{ok:1}];
    if(sql.startsWith('SELECT grant_digest,'))return grantLog.slice(-1);
    if(sql.startsWith('INSERT INTO serial_pilot_release_c_raw_grants')){
      assert.match(sql,/park_bridge_digest IS NOT NULL/);
      assert.match(sql,/ORDER BY rowid DESC LIMIT 1/);
      assert.ok(args.includes(pin));
      if(grantLog.length)throw Error('duplicate');
      grantLog.push({grant_digest:args[0],state:'PENDING'});
      events.push('issue');
      assert.match(sql,/pacing_admitted_ms>=75000/);
      return [{grant_digest:args[0],expires_at:new Date(Date.now()+60_000).toISOString()}];
    }
    assert.fail('unexpected D1 statement');
  };
  const admin=async call=>{
    assert.deepEqual(call,{action:'RUN_SCOPED_STAGE',stage:'C_RAW_ADMIT',mode:'RUN',jobId:cJob,selection:{
      roundId:round.round_id,cJobId:cJob,readyDigest:pin,grantDigest:grantLog[0].grant_digest,externalFenceDigest:fence}});
    events.push('admin');
    if(loseAck==='before')throw Error('lost before admission');
    stored={...cursor,raw_fence:fence,raw_grant_digest:grantLog[0].grant_digest,
      raw_receipt_digest:hash('receipt'),raw_operation_token:uuid(7),raw_lease_token:uuid(8),
      raw_worker:version,raw_reader:reader,raw_admitted_at:'2026-12-20T00:02:00.000Z',raw_lease_until:'2026-12-20T00:17:00.000Z'};
    if(loseAck)throw Error('lost applied acknowledgement');
    return {ok:true,body:{servedVersion:version,outcome:'C_RAW_ADMITTED',receiptDigest:stored.raw_receipt_digest,
      successorJobId:cJob,operationToken:uuid(7),leaseToken:uuid(8)}};
  };
  const ctx={env,version,sha:hash('main'),databaseId:'local-d1',backupCreatedAt:Date.now(),d1,admin,
    verifyProfile:async(_version,flags)=>assert.equal(flags.ISSUE348_ROUND_C_RAW_ADMISSION_ENABLED,'true'),
    getScope:async()=>({workbookSha256:hash(round.spreadsheet_id),writerSha256:env.ORIGIN_WRITER_SHA256,cRawReaderSha256:reader}),
    preflightWrite:async()=>{},
    requireOwnerApproval:async approval=>assert.match(approval,/^Approved #348 C RAW admission SHA-256: [a-f0-9]{64}$/)};
  return {events,cursor,ctx,receipt:()=>stored,run:phase=>runCRawAdmission({...ctx,phase},round)};
}

test('protected C RAW admission returns one immutable 0103 receipt after lost ACK on the parked branch',async t=>{
  const h=fixture(t,{parked:true,protectedB:false,loseAck:true});
  const plan=await h.run('C_PREPARE_RAW_ADMISSION');
  assert.equal(plan.status,'C_RAW_ADMISSION_PREPARED');
  assert.match(plan.approvalSha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(h.events,[]);
  const receipt=await h.run('C_RAW_ADMISSION');
  assert.deepEqual(receipt,{status:'C_RAW_ADMISSION_RECORDED',cJobSha256:hash(cJob),cRawAdmissionSha256:hash('receipt')});
  h.receipt().current_month=0;
  assert.deepEqual(await h.run('C_RAW_ADMISSION_READ'),receipt);
  assert.deepEqual(await h.run('C_RAW_ADMISSION'),receipt);
  assert.deepEqual(h.events,['issue','admin']);
  h.receipt().raw_receipt_digest=hash('drift');
  await assert.rejects(h.run('C_RAW_ADMISSION_READ'),/READBACK_REQUIRED/);
});

test('protected C RAW admission fails closed on missing completed B spend and READY drift',async t=>{
  const h=fixture(t,{protectedB:false});
  await assert.rejects(h.run('C_RAW_ADMISSION'),/LINEAGE_REQUIRED/);
  assert.deepEqual(h.events,['lineage']);
  h.ctx.env.ROUND_C_DAILY_READY_SHA256=hash('stale intent');
  await assert.rejects(h.run('C_RAW_ADMISSION'),/READY_DRIFT/);
  assert.equal(h.events.includes('issue'),false);
});

test('protected C RAW admission denies replay after lost transport or two concurrent approvals',async t=>{
  const h=fixture(t,{loseAck:'before'});
  await assert.rejects(h.run('C_RAW_ADMISSION'),/READBACK_REQUIRED/);
  assert.equal((await h.run('C_RAW_ADMISSION')).status,'C_RAW_ADMISSION_APPROVAL_PENDING');
  assert.equal(h.events.filter(event=>event==='admin').length,1);
  const raced=fixture(t);
  const attempts=await Promise.allSettled([raced.run('C_RAW_ADMISSION'),raced.run('C_RAW_ADMISSION')]);
  assert.ok(attempts.some(entry=>entry.value?.status==='C_RAW_ADMISSION_RECORDED'));
  assert.equal(raced.events.filter(event=>event==='admin').length,1);
  assert.equal(raced.events.filter(event=>event==='issue').length,1);
});

test('protected C RAW admission confines expired month to history and checks backup and exact 0102 input',async t=>{
  const h=fixture(t);
  h.cursor.current_month=0;
  assert.equal((await h.run('C_RAW_ADMISSION')).status,'C_RAW_ADMISSION_HISTORICAL_RECONCILE');
  h.cursor.current_month=1;
  h.ctx.backupCreatedAt=Date.now()-3_600_001;
  await assert.rejects(h.run('C_RAW_ADMISSION'),/BACKUP_EXPIRED/);
  h.ctx.env.ROUND_C_DAILY_READY_SHA256='';
  await assert.rejects(h.run('C_RAW_ADMISSION'),/READY_REQUIRED/);
  assert.equal(h.events.includes('issue'),false);
});
