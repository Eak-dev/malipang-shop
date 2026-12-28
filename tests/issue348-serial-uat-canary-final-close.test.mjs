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
  ISSUE348_UAT_CANARY_FINAL_PROOF_SHA256:'b'.repeat(64),
};
const base='/workbook-cutover/canary/final/';
const proofSha256=env.ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256;
const finalProofDigest=env.ISSUE348_UAT_CANARY_FINAL_PROOF_SHA256;
const preimageDigest=env.ISSUE348_UAT_CANARY_DAILY_PREIMAGE_DIGEST;
const workerVersion=env.ISSUE348_UAT_WORKER_VERSION;

test('a lost FINAL close response reads the original close without sending READY again',async()=>{
  const seen=[];
  const result=await runSerialUatIdentity('CLOSE_CANARY_FINAL',env,async(url,options)=>{
    const path=new URL(url).pathname;
    assert.equal(new Request(url,options).headers.get('x-uat-canary-final-digest'),finalProofDigest);
    seen.push(path);
    if(path===base+'close')throw Error('close response lost');
    return Response.json({state:'RELEASED',preimageDigest,finalProofDigest,proofSha256,workerVersion});
  });
  assert.deepEqual(seen,[base+'close',base+'read-close']);
  assert.deepEqual(result,{state:'RELEASED',preimageDigest,finalProofDigest,proofSha256});
});

test('a verified FINAL proof is not accepted as a closed job or authorization to replay',async()=>{
  const seen=[];
  const result=await runSerialUatIdentity('RECOVER_CANARY_FINAL_CLOSE',env,async url=>{
    seen.push(new URL(url).pathname);
    return Response.json({state:'IN_FLIGHT',preimageDigest,finalProofDigest,proofSha256,workerVersion});
  });
  assert.equal(result.state,'IN_FLIGHT');
  assert.deepEqual(seen,[base+'recover-close']);
  await assert.rejects(()=>runSerialUatIdentity('READ_CANARY_FINAL_CLOSE',env,async()=>
    Response.json({state:'VERIFIED',preimageDigest,finalProofDigest,proofSha256,workerVersion})),
    {code:'CANARY_FINAL_CLOSE_UNKNOWN'});
});
