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
const base='/workbook-cutover/canary/daily/';

test('canary notice release recovers the same preimage and does not send READY again on lost ACK',async()=>{
  const seen=[];
  const decision=await runSerialUatIdentity('RELEASE_CANARY_DAILY',env,async(url,options)=>{
    const path=new URL(url).pathname;seen.push(path);
    assert.equal(new Request(url,options).headers.get('x-uat-canary-daily-preimage'),preimageDigest);
    if(path===base+'release')throw Error('notice release acknowledgement lost');
    return Response.json({state:'RELEASED',preimageDigest,proofSha256,workerVersion:env.ISSUE348_UAT_WORKER_VERSION});
  });
  assert.deepEqual(decision,{state:'RELEASED',preimageDigest,proofSha256});
  assert.deepEqual(seen,[base+'release',base+'read-release']);
});

test('canary notice recovery can keep an uncertain result without resending the release',async()=>{
  const seen=[];
  const decision=await runSerialUatIdentity('RECOVER_CANARY_DAILY_RELEASE',env,async url=>{
    seen.push(new URL(url).pathname);
    return Response.json({state:'IN_FLIGHT',preimageDigest,proofSha256,workerVersion:env.ISSUE348_UAT_WORKER_VERSION});
  });
  assert.equal(decision.state,'IN_FLIGHT');
  assert.deepEqual(seen,[base+'recover-release']);
});
