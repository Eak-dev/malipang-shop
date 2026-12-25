import assert from 'node:assert/strict';
import test from 'node:test';
import {runCFinalAdmission} from '../scripts/prod-issue348-c-final-admission.mjs';

test('0116 rejects unpinned FINAL and malformed ordinals before D1',async()=>{
  const run=(env,phase='C_FINAL_ADMISSION')=>runCFinalAdmission({phase,env,d1:()=>assert.fail('unexpected query')},{});
  await assert.rejects(run({}),/CURSOR_PIN_REQUIRED/);
  await assert.rejects(run({},'C_FINAL_ADMIT'),/UNSUPPORTED/);
  for(const index of ['0','01','501','-1',' 2','1.0','']){
    await assert.rejects(run({ROUND_C_FINAL_CURSOR_SHA256:'f'.repeat(64),ROUND_C_DETAIL_STAGE_INDEX:index}),/STAGE_REQUIRED/);
  }
});

test('0116 historical read refuses ambiguous and orphaned FINAL evidence',async()=>{
  const read=d1=>runCFinalAdmission({phase:'C_FINAL_ADMISSION_READ',env:{},d1},{});
  assert.deepEqual(await read(async()=>[]),{status:'C_FINAL_ADMISSION_NOT_OBSERVED'});
  await assert.rejects(read(async()=>[{},{}]),/READBACK_REQUIRED/);
  await assert.rejects(read(async sql=>sql.includes('detail_transition')?[]:[{ok:1}]),/READBACK_REQUIRED/);
});

test('0117 rejects missing, substituted or still-active FINAL authority without fresh provider reads',async()=>{
  const notice=await import('../dist/sheets/release-c-final-notice.js');
  const {loadCFinalNoticeOrigin}=notice.default;
  const request={roundId:'aa119988-2222-4222-8222-222222222222',cJobId:'job_c',admissionToken:'bcaa9988-4444-4444-8444-444444444444',
    admissionDigest:'c'.repeat(64),operationToken:'ae119988-2222-4222-8222-222222222222',
    leaseToken:'cc119988-2222-4222-8222-222222222222',externalFenceDigest:'b'.repeat(64),phase:'PAUSE'};
  const db=row=>({prepare:()=>({bind:()=>({first:async()=>row})})});
  for(const row of [null,{grant_digest:'6'.repeat(64),external_fence_digest:'c'.repeat(64)}]){
    assert.equal(await loadCFinalNoticeOrigin(db(row),'synthetic',request,true),null);
  }
});

test('remote evidence reads support D1 batches with and without bindings and reject duplicate roots',async()=>{
  const {roundEvidenceDb}=await import('../scripts/prod-issue348-round-db.mjs');
  const db=roundEvidenceDb({d1:async(sql,args)=>sql==='schema'?[{verified:1}]:args.map(key=>({key}))});
  const row=db.prepare('witness');
  assert.deepEqual(await db.batch([row.bind('first'),db.prepare('schema')]),[
    {success:true,results:[{key:'first'}]},{success:true,results:[{verified:1}]},
  ]);
  assert.equal(await row.first(),null);
  await assert.rejects(row.bind('a','b').first(),/AMBIGUOUS/);
});
