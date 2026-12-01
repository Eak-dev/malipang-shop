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
  ISSUE348_UAT_CANARY_PROJECTION:'EXPENSE_RAW',
};
const projection=env.ISSUE348_UAT_CANARY_PROJECTION;
const preimageDigest=env.ISSUE348_UAT_CANARY_DAILY_PREIMAGE_DIGEST;
const proofSha256=env.ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256;
const workerVersion=env.ISSUE348_UAT_WORKER_VERSION;
const projectionPreimageDigest='1'.repeat(64);
const urlPrefix='/workbook-cutover/canary/projection/';

test('a lost dispatch reply recovers the same proved ledger record without resending',async()=>{
  const calls=[];
  const result=await runSerialUatIdentity('DISPATCH_CANARY_PROJECTION',env,async(url,options)=>{
    const path=new URL(url).pathname;
    calls.push(path);
    const headers=new Request(url,options).headers;
    assert.equal(headers.get('x-uat-canary-projection'),projection);
    assert.equal(headers.get('x-uat-canary-daily-preimage'),preimageDigest);
    if(path===urlPrefix+'send')throw Error('dispatch response lost');
    return Response.json({state:'VERIFIED',projection,preimageDigest,projectionPreimageDigest,proofSha256,workerVersion});
  });
  assert.deepEqual(calls,[urlPrefix+'send',urlPrefix+'read-send']);
  assert.deepEqual(result,{state:'VERIFIED',projection,preimageDigest,projectionPreimageDigest,proofSha256});
});

test('an uncertain ledger dispatch preserves the read receipt and never reports proof',async()=>{
  const result=await runSerialUatIdentity('READ_CANARY_PROJECTION_SEND',env,async url=>{
    assert.equal(new URL(url).pathname,urlPrefix+'read-send');
    return Response.json({state:'IN_FLIGHT',projection,preimageDigest,proofSha256,workerVersion});
  });
  assert.deepEqual(result,{state:'IN_FLIGHT',projection,preimageDigest,proofSha256});
  await assert.rejects(()=>runSerialUatIdentity('READ_CANARY_PROJECTION_SEND',env,async()=>
    Response.json({state:'VERIFIED',projection,preimageDigest,proofSha256,workerVersion})),
    {code:'CANARY_PROJECTION_SEND_UNKNOWN'});
});

test('the ledger dispatch refuses FINAL before contacting the Worker',async()=>{
  await assert.rejects(()=>runSerialUatIdentity('DISPATCH_CANARY_PROJECTION',{...env,ISSUE348_UAT_CANARY_PROJECTION:'FINAL'},
    async()=>assert.fail('unexpected fetch')),{code:'INPUT_INVALID'});
});
