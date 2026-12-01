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
  ISSUE348_UAT_CANARY_PROJECTION_PREIMAGE_DIGEST:'b'.repeat(64),
  ISSUE348_UAT_CANARY_PROJECTION:'DETAIL',
};
const base='/workbook-cutover/canary/projection/';
const preimageDigest=env.ISSUE348_UAT_CANARY_DAILY_PREIMAGE_DIGEST;
const projectionPreimageDigest=env.ISSUE348_UAT_CANARY_PROJECTION_PREIMAGE_DIGEST;
const proofSha256=env.ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256;
const workerVersion=env.ISSUE348_UAT_WORKER_VERSION;
const projection=env.ISSUE348_UAT_CANARY_PROJECTION;

test('ledger release recovers the same claim and both exact digests without resending a lost response',async()=>{
  const seen=[];
  const result=await runSerialUatIdentity('RELEASE_CANARY_PROJECTION',env,async(url,options)=>{
    const path=new URL(url).pathname,headers=new Request(url,options).headers;
    seen.push(path);
    assert.equal(headers.get('x-uat-canary-projection'),projection);
    assert.equal(headers.get('x-uat-canary-projection-preimage'),projectionPreimageDigest);
    assert.equal(headers.get('x-uat-canary-daily-preimage'),preimageDigest);
    if(path===base+'release')throw Error('simulated lost Worker return');
    return Response.json({state:'RELEASED',projection,preimageDigest,projectionPreimageDigest,proofSha256,workerVersion});
  });
  assert.deepEqual(seen,[base+'release',base+'read-release']);
  assert.deepEqual(result,{state:'RELEASED',projection,preimageDigest,projectionPreimageDigest,proofSha256});
});

test('read recovery cannot accept a predecessor digest or replay an uncertain release',async()=>{
  const seen=[];
  const receipt=await runSerialUatIdentity('RECOVER_CANARY_PROJECTION_RELEASE',env,async url=>{
    seen.push(new URL(url).pathname);
    return Response.json({state:'IN_FLIGHT',projection,preimageDigest,projectionPreimageDigest,proofSha256,workerVersion});
  });
  assert.equal(receipt.state,'IN_FLIGHT');
  assert.deepEqual(seen,[base+'recover-release']);
  await assert.rejects(()=>runSerialUatIdentity('READ_CANARY_PROJECTION_RELEASE',env,async()=>
    Response.json({state:'RELEASED',projection,preimageDigest,projectionPreimageDigest:preimageDigest,proofSha256,workerVersion})),
    {code:'CANARY_PROJECTION_RELEASE_UNKNOWN'});
});
