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
};
const paths={send:'/workbook-cutover/canary/daily/send',read:'/workbook-cutover/canary/daily/read-send'};

function dropResponse(state,seen){
  return async(url,options)=>{
    const path=new URL(url).pathname;seen.push(path);
    const request=new Request(url,options);
    assert.equal(request.headers.get('x-uat-cutover-operation'),env.ISSUE348_UAT_CUTOVER_OPERATION);
    assert.equal(request.headers.get('x-uat-cutover-proof-sha256'),env.ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256);
    if(path===paths.send)throw Error('Worker response removed');
    assert.equal(path,paths.read);
    return Response.json({state,proofSha256:env.ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256,
      workerVersion:env.ISSUE348_UAT_WORKER_VERSION});
  };
}

test('a lost DAILY application response finds the persisted acceptance without resending',async()=>{
  const seen=[];
  assert.deepEqual(await runSerialUatIdentity('DISPATCH_CANARY_DAILY',env,dropResponse('ACCEPTED',seen)),
    {state:'ACCEPTED',proofSha256:env.ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256});
  assert.deepEqual(seen,[paths.send,paths.read]);
});

test('an ambiguous provider outcome stays IN_FLIGHT and the reader sends no mutation',async()=>{
  const seen=[];
  const fake=dropResponse('IN_FLIGHT',seen);
  assert.equal((await runSerialUatIdentity('DISPATCH_CANARY_DAILY',env,fake)).state,'IN_FLIGHT');
  assert.equal((await runSerialUatIdentity('READ_CANARY_DAILY_SEND',env,fake)).state,'IN_FLIGHT');
  assert.deepEqual(seen,[paths.send,paths.read,paths.read]);
});
