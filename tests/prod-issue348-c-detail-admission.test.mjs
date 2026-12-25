import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import detail from '../dist/sheets/release-c-detail-admission.js';
import ready from '../dist/sheets/release-c-raw-ready.js';
import {runCDetailAdmission} from '../scripts/prod-issue348-c-detail-admission.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const uuid=i=>'77003111-1111-4111-8111-00000000000'+i;
const round={round_id:uuid(1),spreadsheet_id:'mock-book'},version=uuid(2),job='sync_'+uuid(3);
const pin=hash('original ready'),fence=hash('fence'),fingerprint=hash('incident'),reader=hash('detail reader');
const cJobSha256=hash(job);
const approvalPlan=['item_z','item_a','item_b'];

function fixture(t,{items=[],active=false,protectedB=true,precommitted=false}={}){
  const events=[],worker=[];
  const p={round_id:round.round_id,spreadsheet_id:round.spreadsheet_id,c_job_id:job,incident_fingerprint:fingerprint,
    raw_operation_token:uuid(4),raw_lease_token:uuid(5),raw_preimage_digest:hash('preimage'),raw_ready_status:'ready',raw_ready_stamp:'2026-12-24 07:10:34',
    raw_ready_digest:pin,raw_ready_attempt_token:uuid(6),raw_ready_dispatch_token:uuid(7),raw_proof_digest:hash('proof'),
    raw_ready_dispatch_grant_digest:hash('dispatch'),raw_ready_observer_grant_digest:hash('observe'),c_expense_id:'exp_c',
    raw_ready_request_digest:hash('request'),raw_proof_fence:fence,raw_ready_dispatch_fence:fence,raw_ready_observer_fence:fence,
    c_source_revision:5,c_source_digest:hash('source'),raw_ready_verified_at:'2026-12-24T00:10:35.000Z',
    raw_lease_until:'2026-12-24T01:00:00.000Z',raw_pacing_admitted_ms:123000,raw_pacing_total_admissions:3,c_epoch_id:'epoch-c'};
  const cursor={...p,posting_month:new Date(Date.now()+7*3600000).toISOString().slice(0,7),pacing_ready:1};
  const env={ORIGIN_FINGERPRINT:fingerprint,ORIGIN_FENCE_SHA256:fence,ROUND_C_RAW_READY_SHA256:pin,ROUND_ID_SHA256:hash(round.round_id),
    EXPECTED_WORKER_VERSION_SHA256:hash(version),ORIGIN_WRITER_SHA256:hash('writer')};
  t.mock.method(ready,'verifyReleaseCRawReadyEvidence',async(_book,request,pred)=>
    request.rawProofDigest===hash('proof')&&pred.raw_ready_digest===pin);
  let stored,grant;
  const d1=async(sql,args)=>{
    if(sql.startsWith('SELECT p.* FROM serial_pilot_release_c_raw_ready_positive'))return [p];
    if(sql.includes('FROM serial_pilot_release_c_detail_transition p'))return stored?[stored]:[];
    if(sql.startsWith('SELECT receipt_digest'))return stored?[{receipt_digest:stored.receipt_digest}]:[];
    if(sql.startsWith('SELECT 1 AS ok FROM serial_pilot_release_c_after_b_adoptions')){
      assert.match(sql,/issue348_b_daily_dispatch_approval_uses/);
      assert.match(sql,/park_bridge_digest IS NOT NULL/);
      assert.ok(args.includes(pin)&&args.includes(fence));
      return protectedB&&(!active||!sql.includes('outstanding.revoked_at'))?[{ok:1}]:[];
    }
    if(sql.startsWith('SELECT p.posting_month'))return [cursor];
    if(sql.startsWith('SELECT grant_digest,'))return grant?[{grant_digest:grant,state:'PENDING'}]:[];
    if(sql.startsWith('SELECT item_id FROM expense_document_items')){
      assert.match(sql,/ORDER BY created_at,item_id LIMIT 501/);
      return items.map(item_id=>({item_id}));
    }
    if(sql.startsWith('INSERT INTO serial_pilot_release_c_detail_admission_grants')){
      assert.match(sql,/json_group_array/);
      assert.ok(args.includes(JSON.stringify(items))&&args.includes(pin));
      assert.match(sql,/ORDER BY rowid DESC LIMIT 1/);
      if(grant)throw Error('synthetic grant contention');
      grant=args[0];
      events.push('grant');
      return [{grant_digest:grant,expires_at:new Date(Date.now()+60000).toISOString()}];
    }
    if(sql.startsWith('SELECT 1 AS ok FROM stable_recovery_operations'))return [{ok:1}];
    assert.fail('unexpected D1 command');
  };
  const admin=async call=>{
    events.push('run');
    assert.deepEqual(call,{action:'RUN_SCOPED_STAGE',stage:'C_DETAIL_ADMIT',mode:'RUN',jobId:job,
      selection:{roundId:round.round_id,cJobId:job,readyDigest:pin,rawOperationToken:p.raw_operation_token,
        rawLeaseToken:p.raw_lease_token,grantDigest:grant,externalFenceDigest:fence}});
    if(precommitted)throw Error('no durable admission');
    const token=uuid(8),operation=items.length?uuid(9):null,lease=items.length?uuid(0):null;
    const plan=await detail.releaseCDetailPlanDigest(round.spreadsheet_id,round.round_id,pin,p.c_source_revision,p.c_source_digest,items);
    const receipt=hash(JSON.stringify(['MP348_RELEASE_C_DETAIL_ADMISSION_V1',round.spreadsheet_id,round.round_id,
      job,pin,p.raw_operation_token,p.raw_lease_token,grant,fence,fingerprint,p.c_epoch_id,p.c_source_revision,p.c_source_digest,
      p.raw_proof_digest,p.raw_preimage_digest,p.raw_ready_status,p.raw_ready_stamp,p.raw_pacing_total_admissions,token,plan,operation,lease]));
    stored={...p,ready_digest:pin,grant_digest:grant,detail_fence:fence,detail_worker:version,reader_digest:reader,detail_reader:reader,
      admission_token:token,plan_digest:plan,plan_json:JSON.stringify(items),receipt_digest:receipt,item_count:items.length,
      first_item_id:items[0]??null,next_stage:items.length?'DETAIL':'FINAL',operation_token:operation,lease_token:lease,
      pacing_total_admissions:items.length?4:null,stage_index:items.length?1:null,pacing_limit:items.length?55:null,
      lease_until:items.length?'2026-12-24T01:15:00.000Z':null,admitted_at:'2026-12-24T01:00:00.000Z'};
    throw Error('immutable plan committed, external reply lost');
  };
  const ctx={sha:hash('main'),version,databaseId:'fixture',backupCreatedAt:Date.now(),env,d1,admin,
    getScope:async()=>({workbookSha256:hash(round.spreadsheet_id),writerSha256:env.ORIGIN_WRITER_SHA256,cDetailAdmissionReaderSha256:reader}),
    verifyProfile:async(_v,flags)=>assert.equal(flags.ISSUE348_ROUND_C_DETAIL_ADMISSION_ENABLED,'true'),preflightWrite:async()=>{},
    requireOwnerApproval:async phrase=>assert.match(phrase,/^Approved #348 C DETAIL admission SHA-256: [a-f0-9]{64}$/)};
  return {events,ctx,worker,p,cursor,stored:()=>stored,run:phase=>runCDetailAdmission({...ctx,phase},round)};
}

for(const items of [[],approvalPlan])test('protected 0108 operator authenticates immutable '+(items.length?'ordered DETAIL':'empty FINAL')+' after lost reply',async t=>{
  const h=fixture(t,{items});
  const preview=await h.run('C_PREPARE_DETAIL_ADMISSION');
  assert.deepEqual(h.events,[]);
  assert.equal(preview.status,'C_DETAIL_ADMISSION_PREPARED');
  assert.match(preview.approvalSha256,/^[a-f0-9]{64}$/);
  const sealed=await h.run('C_DETAIL_ADMISSION'),stored=h.stored();
  assert.deepEqual(sealed,{status:'C_DETAIL_ADMISSION_RECORDED',cJobSha256,cDetailAdmissionSha256:stored.receipt_digest,
    cDetailPlanSha256:stored.plan_digest,nextStage:items.length?'DETAIL':'FINAL',itemCount:items.length});
  h.ctx.version=uuid(1);
  assert.deepEqual(await h.run('C_DETAIL_ADMISSION_READ'),sealed);
  assert.deepEqual(await h.run('C_DETAIL_ADMISSION'),sealed);
  assert.deepEqual(h.events,['grant','run']);
  stored.plan_json=JSON.stringify(items.length?[...items].reverse():['item_forged']);
  await assert.rejects(h.run('C_DETAIL_ADMISSION_READ'),/READBACK_REQUIRED/);
});

test('protected 0108 operator blocks live predecessors, missing B spend, drift and pacing before approval',async t=>{
  for(const opts of [{active:true},{protectedB:false}]){
    const h=fixture(t,opts);
    await assert.rejects(h.run('C_DETAIL_ADMISSION'),/LINEAGE_REQUIRED/);
    assert.deepEqual(h.events,[]);
  }
  const h=fixture(t,{items:approvalPlan});
  h.ctx.env.ROUND_C_RAW_READY_SHA256=hash('other');
  await assert.rejects(h.run('C_DETAIL_ADMISSION'),/READY_DRIFT/);
  h.ctx.env.ROUND_C_RAW_READY_SHA256=pin;
  h.cursor.pacing_ready=0;
  await assert.rejects(h.run('C_DETAIL_ADMISSION'),/PACE_REQUIRED/);
  h.p.raw_ready_dispatch_fence=hash('other');
  await assert.rejects(h.run('C_DETAIL_ADMISSION'),/READY_DRIFT/);
  assert.deepEqual(h.events,[]);
});

test('protected 0108 operator denies duplicate items and never replays a pending approval',async t=>{
  const h=fixture(t,{items:['item_a','item_a']});
  await assert.rejects(h.run('C_DETAIL_ADMISSION'),/PLAN_DRIFT/);
  const denied=fixture(t,{precommitted:true});
  await assert.rejects(denied.run('C_DETAIL_ADMISSION'),/READBACK_REQUIRED/);
  assert.equal((await denied.run('C_DETAIL_ADMISSION')).status,'C_DETAIL_ADMISSION_APPROVAL_PENDING');
  assert.deepEqual(denied.events,['grant','run']);
  const race=fixture(t,{items:approvalPlan});
  const replies=await Promise.allSettled([race.run('C_DETAIL_ADMISSION'),race.run('C_DETAIL_ADMISSION')]);
  assert.ok(replies.some(row=>row.value?.status==='C_DETAIL_ADMISSION_RECORDED'));
  assert.deepEqual(race.events,['grant','run']);
});
