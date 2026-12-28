import assert from 'node:assert/strict';
import test from 'node:test';
import {runSerialUatIdentity} from '../scripts/issue348-serial-uat-runner.mjs';

const env={
  ISSUE348_UAT_WORKER_ORIGIN:'http://localhost',
  ISSUE348_UAT_WORKER_VERSION:'f5324d8e-78d4-4938-abf0-de236028e1a0',
  ISSUE348_UAT_IDENTITY_TOKEN:'s'.repeat(43),
  ISSUE348_UAT_D1_ID:'6003b470-8985-404a-9c3f-e4d1f4bbe307',
  ISSUE348_UAT_SPREADSHEET_ID:'issue348-synthetic-canary-book',
  ISSUE348_UAT_CUTOVER_OPERATION:'4ceb485d-b75a-4e34-bb6d-66cefb6ec403',
  ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256:'e'.repeat(64),
  ISSUE348_UAT_CANARY_DAILY_PREIMAGE_DIGEST:'a'.repeat(64),
};
const proofSha256=env.ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256;
const preimageDigest=env.ISSUE348_UAT_CANARY_DAILY_PREIMAGE_DIGEST;
const workerVersion=env.ISSUE348_UAT_WORKER_VERSION;
const lastAdmissionMs=1796027382100;

test('reads the exact next canary operation without issuing a mutating request',async()=>{
  for(const projection of ['EXPENSE_RAW','DETAIL','FINAL']){
    const calls=[];
    const result=await runSerialUatIdentity('READ_CANARY_NEXT',env,async(url,options)=>{
      calls.push(new URL(url).pathname);
      assert.equal(new Request(url,options).headers.get('x-uat-canary-daily-preimage'),preimageDigest);
      return Response.json({state:'PENDING_PROJECTION',projection,lastAdmissionMs,preimageDigest,proofSha256,workerVersion});
    });
    assert.deepEqual(calls,['/workbook-cutover/canary/projection/next']);
    assert.deepEqual(result,{state:'PENDING_PROJECTION',projection,lastAdmissionMs,preimageDigest,proofSha256});
  }
});

test('rejects a next projection with unrecognized stage, missing pacing, or changed binding evidence',async()=>{
  const base={state:'PENDING_PROJECTION',projection:'DETAIL',lastAdmissionMs,preimageDigest,proofSha256,workerVersion};
  for(const drift of [{projection:'DAILY'},{lastAdmissionMs:0},{preimageDigest:'b'.repeat(64)},{workerVersion:'bad'}]){
    await assert.rejects(()=>runSerialUatIdentity('READ_CANARY_NEXT',env,async()=>Response.json({...base,...drift})),
      {code:'CANARY_NEXT_UNVERIFIED'});
  }
  await assert.rejects(()=>runSerialUatIdentity('READ_CANARY_NEXT',env,async()=>Response.json({error:'CANARY_NEXT_NOT_READY'},{status:409})),
    {code:'CANARY_NEXT_NOT_READY'});
});
