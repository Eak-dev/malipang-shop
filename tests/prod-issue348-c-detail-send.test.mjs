import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {runCDetailSend} from '../scripts/prod-issue348-c-detail-send.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const round={round_id:'68881234-1111-4111-8111-111111111111',spreadsheet_id:'synthetic-book'};
const env={ROUND_C_DETAIL_PAUSE_SHA256:hash('pause'),ROUND_C_RAW_READY_SHA256:hash('ready'),
  ORIGIN_FINGERPRINT:hash('incident'),ORIGIN_FENCE_SHA256:hash('fence')};

test('protected C DETAIL send requires two sealed predecessors and reserves only the first ordinal',async()=>{
  for(const field of ['ROUND_C_DETAIL_PAUSE_SHA256','ROUND_C_RAW_READY_SHA256']){
    for(const phase of ['C_PREPARE_DETAIL_SEND','C_DETAIL_SEND'])
      await assert.rejects(runCDetailSend({phase,env:{...env,[field]:''}},round),/PIN_REQUIRED/);
  }
  await assert.rejects(runCDetailSend({phase:'C_DETAIL_SEND',env:{...env,ROUND_C_DETAIL_STAGE_INDEX:'2'}},round),/STAGE_REQUIRED/);
  await assert.rejects(runCDetailSend({phase:'C_RETRY_DETAIL_SEND',env},round),/PHASE_INVALID/);
});

test('protected C DETAIL send distinguishes missing evidence from broken lineage without a grant',async()=>{
  const run=(phase,seen)=>runCDetailSend({env,phase,d1:async sql=>{
    if(sql.includes('FROM serial_pilot_release_c_detail_pause_positive'))return [];
    if(sql.includes('FROM serial_pilot_release_c_detail_pause_results'))return seen?[{ok:1}]:[];
    assert.fail('unauthorized D1 statement');
  }},round);
  assert.deepEqual(await run('C_DETAIL_SEND_READ',false),{status:'C_DETAIL_SEND_NOT_OBSERVED'});
  await assert.rejects(run('C_DETAIL_SEND_READ',true),/READBACK_REQUIRED/);
  await assert.rejects(run('C_PREPARE_DETAIL_SEND',false),/NOT_READY/);
});

async function retainedFixture(t){
  const {default:pause}=await import('../dist/sheets/release-c-detail-pause.js');
  const {default:admission}=await import('../dist/sheets/release-c-detail-admission.js');
  const {default:ledger}=await import('../dist/sheets/release-c-detail-ledger.js');
  const uuid=n=>'68881234-1111-4111-8111-11111111111'+n;
  const p={...round,incident_fingerprint:env.ORIGIN_FINGERPRINT,c_job_id:'sync_'+uuid(2),stage_index:1,first_item_id:'item_pending',
    operation_token:uuid(3),lease_token:uuid(4),raw_operation_token:uuid(5),raw_lease_token:uuid(6),
    detail_pause_digest:env.ROUND_C_DETAIL_PAUSE_SHA256,ready_digest:env.ROUND_C_RAW_READY_SHA256,receipt_digest:hash('admit'),
    plan_digest:hash('first'),raw_proof_digest:hash('raw'),detail_pause_observer_grant_digest:hash('observer'),
    detail_fence:env.ORIGIN_FENCE_SHA256,detail_pause_dispatch_fence:env.ORIGIN_FENCE_SHA256,detail_pause_observer_fence:env.ORIGIN_FENCE_SHA256,
    c_source_digest:hash('source'),c_source_revision:1,c_expense_id:'exp_synthetic',detail_sheet_id:31,same_month:0,held:0};
  const d={...p,ledger_prepare_token:uuid(7),ledger_grant_digest:hash('sender'),ledger_fence:p.detail_fence,ledger_state:'IN_FLIGHT',
    request_body:'{"requests":[{"synthetic":true}]}',ledger_entity_id:p.c_expense_id+'|'+p.first_item_id};
  d.ledger_request_digest=await ledger.releaseCDetailLedgerRequestDigest(round.spreadsheet_id,d,d.request_body);
  const rows=[d],spends=[];
  t.mock.method(admission,'loadReleaseCDetailReady',async()=>({}));
  t.mock.method(pause,'verifyReleaseCDetailPauseEvidence',async()=>true);
  t.mock.method(ledger,'cDetailLedgerOrigin',()=>({sql:'check protected origin',args:[]}));
  t.mock.method(ledger,'cDetailLedgerFenced',()=>true);
  const mutations=[],d1=async sql=>{
    if(sql.includes('FROM serial_pilot_release_c_detail_pause_positive'))return [p];
    if(sql==='check protected origin')return [{ok:1}];
    if(sql.includes('FROM serial_pilot_release_c_detail_ledger_retained'))return rows;
    if(sql.includes('FROM serial_pilot_release_c_detail_ledger_preparations'))return [{prepare_token:d.ledger_prepare_token}];
    if(sql.includes('FROM serial_pilot_release_c_detail_ledger_spends'))return spends;
    mutations.push(sql);
    assert.fail('unclear send cannot be replayed');
  };
  return {rows,spends,p,d,mutations,run:phase=>runCDetailSend({env,phase,d1},round)};
}

test('protected C DETAIL send keeps an unacknowledged preparation and the original spent bytes after lease replacement',async t=>{
  const h=await retainedFixture(t);
  assert.equal((await h.run('C_DETAIL_SEND')).status,'C_DETAIL_SEND_PREPARATION_RECORDED');
  h.spends.push({dispatch_token:'63332211-1111-4111-8111-111111111111'});
  const sent=await h.run('C_DETAIL_SEND');
  assert.equal(sent.status,'C_DETAIL_SEND_NEEDS_PROOF');
  assert.equal(sent.cDetailRequestSha256,h.d.ledger_request_digest);
  assert.deepEqual(await h.run('C_DETAIL_SEND_READ'),sent);
  assert.ok(!JSON.stringify(sent).includes(h.p.first_item_id));
  assert.equal(h.mutations.length,0);
});

test('protected C DETAIL send denies stale ordinals, mismatched intent bytes, or an absent journal',async t=>{
  const h=await retainedFixture(t);
  const body=h.d.request_body;
  h.d.request_body+=' ';
  await assert.rejects(h.run('C_DETAIL_SEND_READ'),/READBACK_REQUIRED/);
  h.d.request_body=body;
  h.d.stage_index=2;
  await assert.rejects(h.run('C_DETAIL_SEND'),/READBACK_REQUIRED/);
  h.rows.length=0;
  await assert.rejects(h.run('C_DETAIL_SEND'),/READBACK_REQUIRED/);
  assert.equal(h.mutations.length,0);
});
