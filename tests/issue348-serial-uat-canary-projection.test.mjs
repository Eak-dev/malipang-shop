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
const preimageDigest=env.ISSUE348_UAT_CANARY_DAILY_PREIMAGE_DIGEST;
const proofSha256=env.ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256;
const projection=env.ISSUE348_UAT_CANARY_PROJECTION;
const workerVersion=env.ISSUE348_UAT_WORKER_VERSION;
const base='/workbook-cutover/canary/projection/';

test('a lost canary projection pause response can only read the same projection',async()=>{
  const calls=[];
  const result=await runSerialUatIdentity('PREPARE_CANARY_PROJECTION',env,async(url,options)=>{
    const path=new URL(url).pathname;
    calls.push(path);
    const headers=new Request(url,options).headers;
    assert.equal(headers.get('x-uat-canary-projection'),projection);
    assert.equal(headers.get('x-uat-canary-daily-preimage'),preimageDigest);
    if(path===base+'prepare')throw Error('pause acknowledgement lost');
    return Response.json({state:'PAUSED',projection,preimageDigest,proofSha256,workerVersion});
  });
  assert.deepEqual(calls,[base+'prepare',base+'read-pause']);
  assert.deepEqual(result,{state:'PAUSED',projection,preimageDigest,proofSha256});
});

test('an in-flight projection pause is never replayed or reported as verified',async()=>{
  const calls=[];
  const result=await runSerialUatIdentity('READ_CANARY_PROJECTION_PAUSE',env,async url=>{
    calls.push(new URL(url).pathname);
    return Response.json({state:'IN_FLIGHT',projection,preimageDigest,proofSha256,workerVersion});
  });
  assert.equal(result.state,'IN_FLIGHT');
  assert.deepEqual(calls,[base+'read-pause']);
  await assert.rejects(()=>runSerialUatIdentity('READ_CANARY_PROJECTION_PAUSE',env,async()=>
    Response.json({state:'PAUSED',projection:'DETAIL',preimageDigest,proofSha256,workerVersion})),
    {code:'CANARY_PROJECTION_PAUSE_UNKNOWN'});
});
