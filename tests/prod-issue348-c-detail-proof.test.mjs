import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import ledger from '../dist/sheets/release-c-detail-ledger.js';
import proof from '../dist/sheets/release-c-detail-proof.js';
import {runCDetailProof} from '../scripts/prod-issue348-c-detail-proof.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const uuid=n=>'99999999-2222-4222-8222-00000000000'+n;
const round={round_id:uuid(1),spreadsheet_id:'synthetic-book'},job='sync_'+uuid(2);
const fence=hash('fence'),version=uuid(3),reader=hash('reader'),proofPin=hash('first proof');

async function fixture(t){
  const p={...round,incident_fingerprint:hash('source'),c_job_id:job,c_source_revision:9,c_source_digest:hash('document'),
    operation_token:uuid(4),lease_token:uuid(5),ledger_prepare_token:uuid(6),ledger_dispatch_token:uuid(7),
    stage_index:1,first_item_id:'item_first',plan_json:'["item_first","item_second"]',receipt_digest:hash('receipt'),
    plan_digest:hash('plan'),detail_pause_digest:hash('pause'),ready_digest:hash('ready'),raw_proof_digest:hash('RAW'),
    ledger_grant_digest:hash('writer grant'),ledger_fence:fence,ledger_journal_rowid:31,ledger_state:'IN_FLIGHT',
    ledger_before_digest:hash('before'),grid_digest:hash('grid'),ledger_payload_digest:hash('rows'),request_body:'{"requests":[{}]}',
    ledger_prepared_at:'2026-01-12T10:10:00.000Z',ledger_started_at:'2026-01-12T10:10:01.000Z',
    detail_sheet_id:4,posting_month:'2026-01',same_month:1,retired:1};
  const pin=await ledger.releaseCDetailLedgerRequestDigest(round.spreadsheet_id,p,p.request_body);
  p.ledger_request_digest=pin;
  const env={ROUND_C_DETAIL_REQUEST_SHA256:pin,ROUND_C_DETAIL_STAGE_INDEX:'1',ORIGIN_FINGERPRINT:p.incident_fingerprint,
    ORIGIN_WRITER_SHA256:hash('owner'),ORIGIN_FENCE_SHA256:fence};
  const events=[];
  let granted,stored,expected,ack=true;
  t.mock.method(proof,'loadCDetailProofOrigin',async(_db,_book,request,_p,live)=>
    request.externalFenceDigest===fence?{sql:'SELECT 1 AS ok',args:[],live}:null);
  t.mock.method(proof,'verifyReleaseCDetailProofEvidence',async(_book,request,r)=>request.grantDigest===granted&&
    request.requestDigest===pin&&r.detail_proof_digest===proofPin&&r.detail_proof_fence===fence);
  const d1=async(sql,args)=>{
    if(sql==='SELECT 1 AS ok')return [{ok:1}];
    if(sql.includes('FROM serial_pilot_release_c_detail_ledger_spent s'))return [p];
    if(sql.includes('FROM serial_pilot_release_c_detail_proof_positive'))return stored?[stored]:[];
    if(sql.includes('FROM serial_pilot_release_c_detail_proofs'))return stored?[{grant_digest:granted,proof_digest:proofPin}]:[];
    if(sql.includes('FROM serial_pilot_release_c_detail_proof_scope'))return [{ok:1}];
    if(sql.startsWith('SELECT grant_digest,'))return granted?[{grant_digest:granted,state:'PENDING'}]:[];
    if(sql.includes('INSERT INTO serial_pilot_release_c_detail_proof_grants')){
      assert.ok(args.includes(pin)&&args.includes(p.operation_token)&&args.includes(p.lease_token)&&args.includes(p.plan_digest));
      assert.equal(granted,undefined);
      granted=args[0];
      assert.equal(granted,expected);
      events.push('grant');
      return [{grant_digest:granted,expires_at:new Date(Date.now()+90000).toISOString()}];
    }
    assert.fail('unexpected D1 statement');
  };
  const ctx={sha:hash('main'),version,env,databaseId:'mock',backupCreatedAt:Date.now(),d1,
    verifyProfile:async(v,flags)=>assert.equal(flags.ISSUE348_ROUND_C_DETAIL_PROOF_ENABLED,'true'),
    preflightWrite:async()=>{},requireOwnerApproval:async phrase=>assert.equal(phrase,'Approved #348 C DETAIL proof SHA-256: '+expected),
    getScope:async()=>({workbookSha256:hash(round.spreadsheet_id),writerSha256:env.ORIGIN_WRITER_SHA256,cDetailProofReaderSha256:reader}),
    admin:async request=>{
      events.push('observe');
      assert.deepEqual(request,{action:'RUN_SCOPED_STAGE',mode:'OBSERVE',stage:'C_DETAIL_PROOF',jobId:job,selection:{
        roundId:round.round_id,cJobId:job,operationToken:p.operation_token,leaseToken:p.lease_token,stageIndex:1,itemId:p.first_item_id,
        receiptDigest:p.receipt_digest,planDigest:p.plan_digest,pauseDigest:p.detail_pause_digest,prepareToken:p.ledger_prepare_token,
        dispatchToken:p.ledger_dispatch_token,requestDigest:pin,grantDigest:granted,externalFenceDigest:fence}});
      if(ack)stored={...p,detail_proof_worker:version,detail_proof_reader:reader,detail_proof_grant_digest:granted,
        detail_proof_digest:proofPin,detail_proof_fence:fence,ledger_state:'VERIFIED'};
      throw Error('synthetic transport loss');
    }};
  return {ctx,events,p,run:phase=>runCDetailProof({...ctx,phase},round),approve:plan=>{expected=plan.approvalSha256;},
    deny:()=>{ack=false;},stored:()=>stored};
}

test('0111 observes an immutable spend once, then verifies D1 across replacement and ACK loss',async t=>{
  const h=await fixture(t);
  const prepared=await h.run('C_PREPARE_DETAIL_PROOF');
  h.approve(prepared);
  assert.equal(prepared.status,'C_DETAIL_PROOF_PREPARED');
  assert.deepEqual(h.events,[]);
  const result=await h.run('C_OBSERVE_DETAIL_PROOF');
  assert.equal(result.status,'C_DETAIL_VERIFIED');
  assert.equal(result.cDetailProofSha256,proofPin);
  assert.ok(!JSON.stringify(result).includes('item_first'));
  h.ctx.version=uuid(9);
  h.p.same_month=0;
  assert.deepEqual(await h.run('C_DETAIL_PROOF_READ'),result);
  assert.deepEqual(await h.run('C_OBSERVE_DETAIL_PROOF'),result);
  assert.deepEqual(h.events,['grant','observe']);
  h.stored().detail_proof_digest=hash('wrong');
  await assert.rejects(h.run('C_DETAIL_PROOF_READ'),/READBACK_REQUIRED/);
});

test('0111 blocks writer overlap, drift and cross-month settlement',async t=>{
  const h=await fixture(t);
  h.p.retired=0;
  assert.equal((await h.run('C_PREPARE_DETAIL_PROOF')).status,'C_DETAIL_PROOF_WRITER_PENDING');
  h.p.retired=1;
  h.p.same_month=0;
  assert.equal((await h.run('C_OBSERVE_DETAIL_PROOF')).status,'C_DETAIL_PROOF_HISTORICAL_RECONCILE');
  h.ctx.env.ROUND_C_DETAIL_STAGE_INDEX='2';
  await assert.rejects(h.run('C_OBSERVE_DETAIL_PROOF'),/STAGE/);
  h.ctx.env.ROUND_C_DETAIL_STAGE_INDEX='1';
  h.ctx.env.ROUND_C_DETAIL_REQUEST_SHA256=hash('different');
  await assert.rejects(h.run('C_OBSERVE_DETAIL_PROOF'),/REQUEST_DRIFT/);
  h.ctx.env.ROUND_C_DETAIL_REQUEST_SHA256=h.p.ledger_request_digest;
  h.p.request_body='{}';
  await assert.rejects(h.run('C_OBSERVE_DETAIL_PROOF'),/REQUEST_DRIFT/);
  assert.deepEqual(h.events,[]);
});

test('0111 requires the signed journal receipt after an ambiguous read',async t=>{
  const h=await fixture(t);
  h.deny();
  h.approve(await h.run('C_PREPARE_DETAIL_PROOF'));
  await assert.rejects(h.run('C_OBSERVE_DETAIL_PROOF'),/READBACK_REQUIRED/);
  assert.equal((await h.run('C_OBSERVE_DETAIL_PROOF')).status,'C_DETAIL_PROOF_APPROVAL_PENDING');
  assert.deepEqual(h.events,['grant','observe']);
});

test('0111 refuses a missing pin, changed fence, changed physical scope or stale backup before grant',async t=>{
  const h=await fixture(t);
  const signed=await h.run('C_PREPARE_DETAIL_PROOF');
  h.approve(signed);
  delete h.ctx.env.ROUND_C_DETAIL_REQUEST_SHA256;
  await assert.rejects(h.run('C_OBSERVE_DETAIL_PROOF'),/REQUEST_REQUIRED/);
  h.ctx.env.ROUND_C_DETAIL_REQUEST_SHA256=h.p.ledger_request_digest;
  h.ctx.env.ORIGIN_FENCE_SHA256=hash('unrelated');
  await assert.rejects(h.run('C_OBSERVE_DETAIL_PROOF'),/FENCE_DRIFT/);
  h.ctx.env.ORIGIN_FENCE_SHA256=fence;
  const scope=h.ctx.getScope;
  h.ctx.getScope=async()=>({...await scope(),cDetailProofReaderSha256:undefined});
  await assert.rejects(h.run('C_PREPARE_DETAIL_PROOF'),/SCOPE_DRIFT/);
  h.ctx.getScope=scope;
  h.ctx.backupCreatedAt=0;
  await assert.rejects(h.run('C_OBSERVE_DETAIL_PROOF'),/BACKUP_EXPIRED/);
  assert.deepEqual(h.events,[]);
});
