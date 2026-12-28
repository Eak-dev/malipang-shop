import assert from 'node:assert/strict';
import test from 'node:test';
import {runSerialUatIdentity} from '../scripts/issue348-serial-uat-runner.mjs';

const scope={
  ISSUE348_UAT_WORKER_ORIGIN:'http://localhost',
  ISSUE348_UAT_WORKER_VERSION:'f5324d8e-78d4-4938-abf0-de236028e1a0',
  ISSUE348_UAT_IDENTITY_TOKEN:'s'.repeat(43),
  ISSUE348_UAT_D1_ID:'6003b470-8985-404a-9c3f-e4d1f4bbe307',
  ISSUE348_UAT_SPREADSHEET_ID:'issue348-synthetic-canary-book',
  ISSUE348_UAT_CUTOVER_OPERATION:'4ceb485d-b75a-4e34-bb6d-66cefb6ec403',
  ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256:'e'.repeat(64),
};
const preimageDigest='a'.repeat(64),proofSha256=scope.ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256;
const base='/workbook-cutover/canary/daily/';

test('canary DAILY probe returns the exact readback digest without changing D1',async()=>{
  const calls=[];
  const result=await runSerialUatIdentity('PROBE_CANARY_DAILY',scope,async (url,options)=>{
    calls.push(new URL(url).pathname);
    assert.equal(new Request(url,options).headers.get('x-uat-canary-daily-preimage'),null);
    return Response.json({state:'MATCHED',preimageDigest,proofSha256,workerVersion:scope.ISSUE348_UAT_WORKER_VERSION});
  });
  assert.deepEqual(result,{state:'MATCHED',preimageDigest,proofSha256});
  assert.deepEqual(calls,[base+'probe']);
});

test('canary DAILY settlement recovers the same stored digest from D1 after a lost response',async()=>{
  const calls=[],env={...scope,ISSUE348_UAT_CANARY_DAILY_PREIMAGE_DIGEST:preimageDigest};
  const result=await runSerialUatIdentity('SETTLE_CANARY_DAILY',env,async(url,options)=>{
    const path=new URL(url).pathname;calls.push(path);
    assert.equal(new Request(url,options).headers.get('x-uat-canary-daily-preimage'),preimageDigest);
    if(path===base+'settle')throw Error('acknowledgement lost');
    return Response.json({state:'VERIFIED',preimageDigest,proofSha256,workerVersion:env.ISSUE348_UAT_WORKER_VERSION});
  });
  assert.deepEqual(result,{state:'VERIFIED',preimageDigest,proofSha256});
  assert.deepEqual(calls,[base+'settle',base+'read-proof']);
});

test('canary settlement refuses a returned preimage from a different observation',async()=>{
  const env={...scope,ISSUE348_UAT_CANARY_DAILY_PREIMAGE_DIGEST:preimageDigest};
  await assert.rejects(runSerialUatIdentity('SETTLE_CANARY_DAILY',env,async()=>Response.json({
    state:'VERIFIED',preimageDigest:'b'.repeat(64),proofSha256,workerVersion:env.ISSUE348_UAT_WORKER_VERSION,
  })),/CANARY_DAILY_PROOF_UNKNOWN/);
});
