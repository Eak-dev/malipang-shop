import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import ledger from '../dist/sheets/release-c-raw-ledger.js';
import proof from '../dist/sheets/release-c-raw-proof.js';
import {runCRawProof} from '../scripts/prod-issue348-c-raw-proof.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const uuid=n=>'69455555-5555-4555-8555-55555555555'+n;
const round={round_id:uuid(1),spreadsheet_id:'synthetic-book'};
const fence=hash('fence'),source=hash('incident');

async function fixture(t){
  const spend={...round,incident_fingerprint:source,c_job_id:'sync_'+uuid(2),raw_operation_token:uuid(3),raw_lease_token:uuid(4),
    ledger_prepare_token:uuid(5),ledger_dispatch_token:uuid(6),ledger_fence:fence,ledger_grant_digest:hash('writer grant'),
    raw_pause_digest:hash('pause'),raw_receipt_digest:hash('admitted'),c_ready_digest:hash('ready'),c_source_digest:hash('source'),
    grid_digest:hash('grid'),ledger_before_digest:hash('before'),ledger_payload_digest:hash('payload'),raw_sheet_id:9,
    ledger_journal_rowid:1,c_source_revision:1,raw_pacing_admitted_ms:123,raw_pacing_total_admissions:4,
    same_month:1,retired:1,ledger_state:'IN_FLIGHT',request_body:'{"requests":[]}'};
  const pin=await ledger.releaseCRawLedgerRequestDigest(round.spreadsheet_id,spend,spend.request_body);
  spend.ledger_request_digest=pin;
  const env={ORIGIN_FINGERPRINT:source,ORIGIN_FENCE_SHA256:fence,ROUND_C_RAW_REQUEST_SHA256:pin};
  const pause={raw_fence:fence,raw_pause_dispatch_fence:fence,raw_pause_observer_fence:fence,
    c_ready_dispatch_fence:fence,c_ready_observer_fence:fence};
  t.mock.method(proof,'loadReleaseCRawProofPause',async(_db,book,row,historical)=>{
    assert.equal(book,round.spreadsheet_id);
    assert.equal(row,spend);
    assert.equal(historical,true);
    return pause;
  });
  const rows=[spend],lineage=[{ok:1}],prior=[],sealed=[];
  const d1=async(sql,args)=>{
    if(sql.includes('FROM serial_pilot_release_c_raw_ledger_spent s'))return rows;
    if(sql.includes('SELECT 1 FROM serial_pilot_release_c_raw_ledger_spends WHERE'))return [];
    if(sql===proof.protectedCRawProofLineage){
      assert.deepEqual(args,[round.round_id,spend.c_job_id,spend.raw_pause_digest,spend.raw_operation_token,spend.raw_lease_token,
        spend.ledger_prepare_token,spend.ledger_dispatch_token,pin,fence]);
      return lineage;
    }
    if(sql.includes('FROM serial_pilot_release_c_raw_proofs'))return sealed;
    if(sql.includes('FROM serial_pilot_release_c_raw_proof_grants'))return prior;
    if(sql.includes('FROM serial_pilot_release_c_raw_proof_scope'))return [{ok:1}];
    assert.fail('unexpected D1 command');
  };
  const run=(phase,extra={})=>runCRawProof({env,phase,d1,version:uuid(7),...extra},round);
  return {run,env,rows,lineage,prior,sealed,spend,pause};
}

test('protected C RAW proof rejects unpinned observations and distinguishes no dispatch from an unverified spend',async t=>{
  const h=await fixture(t);
  delete h.env.ROUND_C_RAW_REQUEST_SHA256;
  await assert.rejects(h.run('C_OBSERVE_RAW_PROOF'),/REQUEST_REQUIRED/);
  await assert.rejects(h.run('C_PREPARE_RAW_PROOF'),/REQUEST_REQUIRED/);
  await assert.rejects(h.run('C_RETRY_RAW_LEDGER'),/PHASE_INVALID/);
  h.rows.length=0;
  assert.deepEqual(await h.run('C_RAW_PROOF_READ'),{status:'C_RAW_PROOF_NOT_OBSERVED'});
  await assert.rejects(h.run('C_RAW_PROOF_READ',{d1:async sql=>sql.includes('ledger_spent s')?[]:[{ok:1}]}),/NOT_READY/);
});

test('protected C RAW proof denies scope, dispatch bytes and protected ancestry drift before authority',async t=>{
  const h=await fixture(t);
  h.rows.push(h.spend);
  await assert.rejects(h.run('C_PREPARE_RAW_PROOF'),/READBACK_REQUIRED/);
  h.rows.pop();
  h.lineage.length=0;
  await assert.rejects(h.run('C_PREPARE_RAW_PROOF'),/LINEAGE_REQUIRED/);
  h.lineage.push({ok:1});
  h.pause.raw_pause_observer_fence=hash('replacement');
  await assert.rejects(h.run('C_PREPARE_RAW_PROOF'),/FENCE_DRIFT/);
  h.pause.raw_pause_observer_fence=fence;
  h.spend.request_body+=' ';
  await assert.rejects(h.run('C_RAW_PROOF_READ'),/REQUEST_DRIFT/);
});

test('protected C RAW proof fails closed on duplicate grant, scope drift and a broken seal',async t=>{
  const h=await fixture(t);
  h.prior.push({state:'PENDING',grant_digest:hash('pending')});
  const pending=await h.run('C_OBSERVE_RAW_PROOF');
  assert.deepEqual(pending,{status:'C_RAW_PROOF_APPROVAL_PENDING',cJobSha256:hash(h.spend.c_job_id)});
  h.prior.length=0;
  await assert.rejects(h.run('C_PREPARE_RAW_PROOF',{verifyProfile:async()=>{},getScope:async()=>({})}),/SCOPE_DRIFT/);
  h.sealed.push({grant_digest:hash('grant'),proof_digest:'invalid'});
  await assert.rejects(h.run('C_RAW_PROOF_READ'),/READBACK_REQUIRED/);
});
