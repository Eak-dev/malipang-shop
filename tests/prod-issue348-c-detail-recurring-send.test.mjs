import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {runCDetailRecurringSend} from '../scripts/prod-issue348-c-detail-recurring-send.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const round={round_id:'68881234-1111-4111-8111-111111111111',spreadsheet_id:'synthetic-book'};
const env={ROUND_C_DETAIL_STAGE_INDEX:'2',ROUND_C_DETAIL_PAUSE_SHA256:hash('pause'),ROUND_C_DETAIL_CONTINUATION_SHA256:hash('ready'),
  ORIGIN_FINGERPRINT:hash('incident'),ORIGIN_FENCE_SHA256:hash('fence')};

test('protected recurring C DETAIL send requires two sealed predecessors and accepts a canonical later stage',async()=>{
  for(const field of ['ROUND_C_DETAIL_PAUSE_SHA256','ROUND_C_DETAIL_CONTINUATION_SHA256']){
    for(const phase of ['C_PREPARE_DETAIL_RECURRING_SEND','C_DETAIL_RECURRING_SEND'])
      await assert.rejects(runCDetailRecurringSend({phase,env:{...env,[field]:''}},round),/PIN_REQUIRED/);
  }
  for(const stage of ['','1','02','2.0','2e0','501']){
    await assert.rejects(runCDetailRecurringSend({phase:'C_DETAIL_RECURRING_SEND',env:{...env,ROUND_C_DETAIL_STAGE_INDEX:stage}},round),/STAGE_REQUIRED/);
  }
  await assert.rejects(runCDetailRecurringSend({phase:'C_RETRY_DETAIL_RECURRING_SEND',env},round),/PHASE_INVALID/);
});

test('protected recurring C DETAIL send distinguishes missing evidence from broken lineage without a grant',async()=>{
  const run=(phase,seen)=>runCDetailRecurringSend({env,phase,d1:async sql=>{
    if(sql.includes('FROM serial_pilot_release_c_detail_recurring_ledger_integrity'))return [{verified:1}];
    if(sql.includes('FROM serial_pilot_release_c_detail_recurring_pause_positive'))return [];
    if(sql.includes('FROM serial_pilot_release_c_detail_recurring_pause_results'))return seen?[{ok:1}]:[];
    assert.fail('unauthorized D1 statement');
  }},round);
  assert.deepEqual(await run('C_DETAIL_RECURRING_SEND_READ',false),{status:'C_DETAIL_RECURRING_SEND_NOT_OBSERVED'});
  await assert.rejects(run('C_DETAIL_RECURRING_SEND_READ',true),/READBACK_REQUIRED/);
  await assert.rejects(run('C_PREPARE_DETAIL_RECURRING_SEND',false),/NOT_READY/);
});

async function retainedFixture(t){
  const {default:ledger}=await import('../dist/sheets/release-c-detail-recurring-ledger.js');
  const uuid=n=>'68881234-1111-4111-8111-11111111111'+n;
  const p={...round,incident_fingerprint:env.ORIGIN_FINGERPRINT,c_job_id:'sync_'+uuid(2),stage_index:2,item_id:'item_pending',prior_stage_index:1,prior_item_id:'item_previous',plan_json:'["item_previous","item_pending"]',
    operation_token:uuid(3),lease_token:uuid(4),raw_operation_token:uuid(5),raw_lease_token:uuid(6),
    detail_pause_digest:env.ROUND_C_DETAIL_PAUSE_SHA256,continuation_digest:env.ROUND_C_DETAIL_CONTINUATION_SHA256,ready_digest:hash('ready'),prior_proof_digest:hash('proof'),prior_ready_digest:hash('prev'),prior_operation_token:uuid(8),prior_lease_token:uuid(9),receipt_digest:hash('admit'),
    plan_digest:hash('first'),raw_proof_digest:hash('raw'),detail_pause_observer_grant_digest:hash('observer'),
    detail_fence:env.ORIGIN_FENCE_SHA256,detail_pause_dispatch_fence:env.ORIGIN_FENCE_SHA256,detail_pause_observer_fence:env.ORIGIN_FENCE_SHA256,
    c_source_digest:hash('source'),c_source_revision:1,c_expense_id:'exp_synthetic',detail_sheet_id:31,same_month:0,held:0};
  const d={...p,ledger_prepare_token:uuid(7),ledger_grant_digest:hash('sender'),ledger_fence:p.detail_fence,ledger_state:'IN_FLIGHT',
    request_body:'{"requests":[{"synthetic":true}]}',ledger_entity_id:p.c_expense_id+'|'+p.item_id};
  d.ledger_request_digest=await ledger.releaseCRecurringDetailLedgerRequestDigest(round.spreadsheet_id,d,d.request_body);
  const rows=[d],spends=[];
  t.mock.method(ledger,'loadCRecurringDetailLedgerOrigin',async()=>({sql:'check protected origin',args:[],fence:p.detail_fence}));
  const mutations=[],d1=async sql=>{
    if(sql.includes('FROM serial_pilot_release_c_detail_recurring_ledger_integrity'))return [{verified:1}];
    if(sql.includes('FROM serial_pilot_release_c_detail_recurring_pause_positive'))return [p];
    if(sql==='check protected origin')return [{ok:1}];
    if(sql.includes('FROM serial_pilot_release_c_detail_recurring_ledger_retained')){
      const columns=sql.slice('SELECT '.length,sql.indexOf(' FROM serial_pilot_release_c_detail_recurring_ledger_retained')).split(',').map(key=>key.trim());
      return rows.map(row=>Object.fromEntries(columns.map(key=>[key,row[key]])));
    }
    if(sql.includes('FROM serial_pilot_release_c_detail_recurring_ledger_preparations'))return [{prepare_token:d.ledger_prepare_token}];
    if(sql.includes('FROM serial_pilot_release_c_detail_recurring_ledger_spends'))return spends;
    mutations.push(sql);
    assert.fail('unclear send cannot be replayed');
  };
  return {rows,spends,p,d,mutations,run:phase=>runCDetailRecurringSend({env,phase,d1},round)};
}

test('protected recurring C DETAIL send keeps an unacknowledged preparation and the original spent bytes after lease replacement',async t=>{
  const h=await retainedFixture(t);
  assert.equal((await h.run('C_DETAIL_RECURRING_SEND')).status,'C_DETAIL_RECURRING_SEND_PREPARATION_RECORDED');
  h.spends.push({dispatch_token:'63332211-1111-4111-8111-111111111111'});
  const sent=await h.run('C_DETAIL_RECURRING_SEND');
  assert.equal(sent.status,'C_DETAIL_RECURRING_SEND_NEEDS_PROOF');
  assert.equal(sent.cDetailRecurringRequestSha256,h.d.ledger_request_digest);
  assert.deepEqual(await h.run('C_DETAIL_RECURRING_SEND_READ'),sent);
  assert.ok(!JSON.stringify(sent).includes(h.p.item_id));
  assert.equal(h.mutations.length,0);
});

test('protected recurring C DETAIL send denies stale ordinals, mismatched intent bytes, or an absent journal',async t=>{
  const h=await retainedFixture(t);
  const body=h.d.request_body;
  delete h.d.round_id;
  await assert.rejects(h.run('C_DETAIL_RECURRING_SEND_READ'),/READBACK_REQUIRED/);
  h.d.round_id=round.round_id;
  h.d.request_body+=' ';
  await assert.rejects(h.run('C_DETAIL_RECURRING_SEND_READ'),/READBACK_REQUIRED/);
  h.d.request_body=body;
  h.d.stage_index=3;
  await assert.rejects(h.run('C_DETAIL_RECURRING_SEND'),/READBACK_REQUIRED/);
  h.rows.length=0;
  await assert.rejects(h.run('C_DETAIL_RECURRING_SEND'),/READBACK_REQUIRED/);
  assert.equal(h.mutations.length,0);
});

test('0115 rejects a changed order, stale notice, alternate continuation and mixed fence without mutation',async t=>{
  const h=await retainedFixture(t);
  const original={...h.p};
  for(const [field,value,code] of [
    ['plan_json',JSON.stringify([original.item_id,original.prior_item_id]),/PLAN_DRIFT/],
    ['plan_json',JSON.stringify([original.item_id,original.item_id]),/PLAN_DRIFT/],
    ['continuation_digest',hash('alternate cursor'),/PIN_DRIFT/],
    ['detail_pause_digest',hash('unrelated notice'),/PIN_DRIFT/],
    ['detail_pause_observer_fence',hash('observer drift'),/FENCE_DRIFT/],
    ['operation_token',original.prior_operation_token,/READBACK_REQUIRED/],
  ]){
    h.p[field]=value;
    await assert.rejects(h.run('C_DETAIL_RECURRING_SEND'),code);
    Object.assign(h.p,original);
  }
  assert.deepEqual(h.mutations,[]);
});
