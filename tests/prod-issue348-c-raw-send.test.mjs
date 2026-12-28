import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import pause from '../dist/sheets/release-c-raw-pause.js';
import ledger from '../dist/sheets/release-c-raw-ledger.js';
import {runCRawSend} from '../scripts/prod-issue348-c-raw-send.mjs';

const hash=v=>createHash('sha256').update(v).digest('hex');
const id=v=>'76900321-8888-4888-8888-00000000000'+v;
const round={round_id:id(1),spreadsheet_id:'mock-book'},version=id(2),job='sync_'+id(3);
const fence=hash('fence'),pin=hash('pin'),writer=hash('writer'),reader=hash('ledger writer');

function fixture(t,{parked=false,protectedSpend=true,transport='settled'}={}){
  const events=[];
  const p={round_id:round.round_id,c_job_id:job,spreadsheet_id:round.spreadsheet_id,incident_fingerprint:hash('incident'),
    raw_pause_digest:pin,raw_receipt_digest:hash('0103'),raw_operation_token:id(4),raw_lease_token:id(5),
    raw_pause_dispatch_fence:fence,raw_pause_observer_fence:fence,raw_pause_dispatch_grant_digest:hash('dispatch'),
    raw_pause_observer_grant_digest:hash('observation'),raw_pause_verified_at:'2026-12-01T00:00:00.000Z',
    raw_lease_until:new Date(Date.now()+10*60_000).toISOString(),c_source_revision:3,c_source_digest:hash('source'),raw_sheet_id:3,
    posting_month:new Date(Date.now()+7*3600_000).toISOString().slice(0,7),current_month:1,lease_active:1,
    park_bridge_digest:parked?hash('bridge'):null,close_token:parked?null:id(6),c_ready_digest:hash('ready'),
    proof_digest:hash('daily'),preimage_digest:hash('image'),raw_pause_attempt_token:id(7),raw_pause_dispatch_token:id(8),
    raw_pause_request_digest:hash('0104 request')};
  const env={ROUND_C_RAW_PAUSE_SHA256:pin,ORIGIN_FENCE_SHA256:fence,ORIGIN_FINGERPRINT:p.incident_fingerprint,
    ORIGIN_WRITER_SHA256:writer,EXPECTED_WORKER_VERSION_SHA256:hash(version),ROUND_ID_SHA256:hash(round.round_id)};
  let retained,grant;
  t.mock.method(pause,'verifyReleaseCRawPauseEvidence',async (book,selection,witness)=>
    book===round.spreadsheet_id&&selection.grantDigest===p.raw_pause_observer_grant_digest&&witness.raw_pause_digest===pin);
  const d1=async(sql,args=[])=>{
    if(sql.startsWith('SELECT d.grant_digest'))return retained?[{grant_digest:grant,request_digest:retained.ledger_request_digest,
      prepare_token:retained.ledger_prepare_token,dispatch_token:retained.ledger_dispatch_token}]:[];
    if(sql.includes('FROM serial_pilot_release_c_raw_pause_positive p'))return [p];
    if(sql.includes('FROM serial_pilot_release_b_daily_dispatches b')&&sql.startsWith('SELECT 1 AS ok')){
      events.push('lineage');
      assert.match(sql,/issue348_b_daily_dispatch_approval_uses/);
      return protectedSpend?[{ok:1}]:[];
    }
    if(sql.includes('FROM serial_pilot_release_c_raw_ledger_retained d'))return retained?[{...retained,current_month:p.current_month}]:[];
    if(sql.startsWith('SELECT grant_digest,'))return grant?[{grant_digest:grant,state:'PENDING'}]:[];
    if(sql.startsWith('SELECT 1 AS ok FROM serial_pilot_release_c_raw_ledger_scope'))return [{ok:1}];
    if(sql.startsWith('INSERT INTO serial_pilot_release_c_raw_ledger_grants')){
      assert.match(sql,/park_bridge_digest IS NOT NULL/);
      assert.match(sql,/ORDER BY rowid DESC LIMIT 1/);
      assert.match(sql,/NOT EXISTS\(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations/);
      assert.ok(args.includes(pin)&&args.includes(p.raw_receipt_digest)&&args.includes(p.raw_lease_token));
      if(grant)throw Error('same signed approval already exists');
      grant=args[0];
      events.push('issue');
      return [{grant_digest:grant,expires_at:new Date(Date.now()+60000).toISOString()}];
    }
    if(sql.startsWith('UPDATE serial_pilot_release_c_raw_ledger_grants')){
      assert.equal(args[0],grant);
      assert.ok(args.includes(retained.ledger_request_digest));
      assert.match(sql,/s\.prepare_token=d\.prepare_token/);
      events.push('retire');
      return [{grant_digest:grant}];
    }
    assert.fail('unexpected statement');
  };
  const admin=async call=>{
    assert.deepEqual(call,{action:'RUN_SCOPED_STAGE',stage:'C_RAW_SEND',mode:'RUN',jobId:job,selection:{
      roundId:round.round_id,cJobId:job,pauseDigest:pin,operationToken:p.raw_operation_token,leaseToken:p.raw_lease_token,
      grantDigest:grant,externalFenceDigest:fence}});
    events.push('admin');
    if(transport==='before')throw Error('transport failed before persistence');
    const body='{"requests":[{"synthetic":true}]}';
    retained={...p,ledger_grant_digest:grant,ledger_fence:fence,ledger_prepare_token:id(9),ledger_worker:version,ledger_writer:reader,
      request_body:body,ledger_request_digest:await ledger.releaseCRawLedgerRequestDigest(round.spreadsheet_id,p,body),
      ledger_dispatch_token:transport==='prepared'?null:id(0),ledger_state:'IN_FLIGHT'};
    if(transport!=='settled')throw Error('lost acknowledgement');
    return {ok:true,body:{servedVersion:version,outcome:'RECONCILE'}};
  };
  const ctx={sha:hash('main'),version,databaseId:'synthetic',backupCreatedAt:Date.now(),env,d1,admin,
    verifyProfile:async(_version,flags)=>assert.equal(flags.ISSUE348_ROUND_C_RAW_LEDGER_ENABLED,'true'),
    getScope:async()=>({workbookSha256:hash(round.spreadsheet_id),writerSha256:writer,cRawLedgerWriterSha256:reader}),
    requireOwnerApproval:async text=>assert.match(text,/^Approved #348 C RAW send SHA-256: [a-f0-9]{64}$/),
    preflightWrite:async()=>{}};
  return {p,ctx,events,receipt:()=>retained,run:phase=>runCRawSend({...ctx,phase},round)};
}

test('protected C RAW send pins its lease, exact PAUSE and primary writer, settling only the original successful reply',async t=>{
  const h=fixture(t);
  const plan=await h.run('C_PREPARE_RAW_SEND');
  assert.equal(plan.status,'C_RAW_SEND_PREPARED');
  assert.match(plan.approvalSha256,/^[0-9a-f]{64}$/);
  const sent=await h.run('C_RAW_SEND');
  assert.deepEqual(sent,{status:'C_RAW_SEND_NEEDS_PROOF',cJobSha256:hash(job),cRawRequestSha256:h.receipt().ledger_request_digest});
  assert.deepEqual(await h.run('C_RAW_SEND'),sent);
  assert.deepEqual(h.events.filter(x=>x!=='lineage'),['issue','admin','retire']);
});

test('protected C RAW send cannot replay a prepared or spent request after ambiguous transport',async t=>{
  for(const transport of ['prepared','lost']){
    const h=fixture(t,{parked:true,protectedSpend:false,transport});
    const sent=await h.run('C_RAW_SEND');
    assert.equal(sent.status,transport==='prepared'?'C_RAW_SEND_PREPARATION_RECORDED':'C_RAW_SEND_NEEDS_PROOF');
    h.p.lease_active=0;
    assert.deepEqual(await h.run('C_RAW_SEND'),sent);
    h.p.current_month=0;
    assert.deepEqual(await h.run('C_RAW_SEND_READ'),{...sent,status:'C_RAW_SEND_HISTORICAL_RECONCILE'});
    assert.deepEqual(h.events,['issue','admin']);
    h.receipt().request_body='{"requests":[]}';
    await assert.rejects(h.run('C_RAW_SEND_READ'),/READBACK_REQUIRED/);
  }
});

test('protected C RAW send refuses completed B without 0129, changed fence, stale PAUSE or lease timeout',async t=>{
  let h=fixture(t,{protectedSpend:false});
  await assert.rejects(h.run('C_RAW_SEND'),/LINEAGE_REQUIRED/);
  assert.deepEqual(h.events,['lineage']);
  h=fixture(t,{parked:true});
  h.ctx.env.ROUND_C_RAW_PAUSE_SHA256=hash('drift');
  await assert.rejects(h.run('C_RAW_SEND'),/PAUSE_DRIFT/);
  h.ctx.env.ROUND_C_RAW_PAUSE_SHA256=pin;
  h.p.raw_pause_dispatch_fence=hash('drift');
  await assert.rejects(h.run('C_RAW_SEND'),/FENCE_DRIFT/);
  h.p.raw_pause_dispatch_fence=fence;
  h.p.lease_active=0;
  assert.equal((await h.run('C_RAW_SEND')).status,'C_RAW_SEND_LEASE_EXPIRED_RECONCILE');
  assert.deepEqual(h.events,[]);
});

test('protected C RAW send blocks stale backup, an active approval, and concurrent duplicate owners',async t=>{
  let h=fixture(t,{transport:'before'});
  h.ctx.backupCreatedAt=Date.now()-3600001;
  await assert.rejects(h.run('C_RAW_SEND'),/BACKUP_EXPIRED/);
  h.ctx.backupCreatedAt=Date.now();
  await assert.rejects(h.run('C_RAW_SEND'),/READBACK_REQUIRED/);
  assert.equal((await h.run('C_RAW_SEND')).status,'C_RAW_SEND_APPROVAL_PENDING');
  h=fixture(t,{parked:true});
  await Promise.allSettled([h.run('C_RAW_SEND'),h.run('C_RAW_SEND')]);
  assert.deepEqual(h.events,['issue','admin','retire']);
});
