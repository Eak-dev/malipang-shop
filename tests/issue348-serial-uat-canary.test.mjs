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

function afterLostAck(state,paths){
  return async(url,options)=>{
    const path=new URL(url).pathname;paths.push(path);
    const request=new Request(url,options);
    assert.equal(request.headers.get('x-uat-cutover-operation'),env.ISSUE348_UAT_CUTOVER_OPERATION);
    assert.equal(request.headers.get('x-uat-cutover-proof-sha256'),env.ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256);
    if(path.endsWith('/CONFIRM'))throw Error('confirmation acknowledgement dropped');
    assert.equal(path,'/workbook-cutover/canary/read');
    return Response.json({state,proofSha256:env.ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256,
      workerVersion:env.ISSUE348_UAT_WORKER_VERSION});
  };
}

test('canary confirmation reads the original cutover after a lost response without resending',async()=>{
  const paths=[];
  const receipt=await runSerialUatIdentity('CONFIRM_CANARY',env,afterLostAck('CONFIRMED',paths));
  assert.deepEqual(receipt,{state:'CONFIRMED',proofSha256:env.ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256});
  assert.deepEqual(paths,['/workbook-cutover/canary/CONFIRM','/workbook-cutover/canary/read']);
});

test('canary recovery can observe the unresolved confirming state on D1 only',async()=>{
  const paths=[];
  const receipt=await runSerialUatIdentity('READ_CANARY',env,afterLostAck('CONFIRMING',paths));
  assert.equal(receipt.state,'CONFIRMING');
  assert.deepEqual(paths,['/workbook-cutover/canary/read']);
});

test('a lost canary confirmation response with no new state stops before replay',async()=>{
  const paths=[];
  await assert.rejects(runSerialUatIdentity('CONFIRM_CANARY',env,afterLostAck('DRAFT',paths)),/CANARY_SETUP_UNKNOWN/);
  assert.deepEqual(paths,['/workbook-cutover/canary/CONFIRM','/workbook-cutover/canary/read']);
});

test('a draft without a retained invalidated attempt cannot recover reconciliation',async()=>{
  const paths=[];
  const fake=async url=>{
    const path=new URL(url).pathname;paths.push(path);
    if(path.endsWith('/RECONCILE_CONFIRM'))throw Error('reconciliation acknowledgement dropped');
    return Response.json({state:'DRAFT',proofSha256:env.ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256,
      workerVersion:env.ISSUE348_UAT_WORKER_VERSION});
  };
  await assert.rejects(runSerialUatIdentity('RECONCILE_CANARY_CONFIRM',env,fake),/CANARY_SETUP_UNKNOWN/);
  assert.deepEqual(paths,['/workbook-cutover/canary/RECONCILE_CONFIRM','/workbook-cutover/canary/read']);
});

test('canary DAILY pause recovery uses the same cutover and sends no second pause request',async()=>{
  const paths=[];
  const fake=async(url,options)=>{
    const path=new URL(url).pathname;paths.push(path);
    const headers=new Request(url,options).headers;
    assert.equal(headers.get('x-uat-cutover-operation'),env.ISSUE348_UAT_CUTOVER_OPERATION);
    assert.equal(headers.get('x-uat-cutover-proof-sha256'),env.ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256);
    if(path==='/workbook-cutover/canary/daily/prepare')throw Error('pause acknowledgement dropped');
    assert.equal(path,'/workbook-cutover/canary/daily/read');
    return Response.json({state:'PAUSED',proofSha256:env.ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256,
      workerVersion:env.ISSUE348_UAT_WORKER_VERSION});
  };
  const expected={state:'PAUSED',proofSha256:env.ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256};
  assert.deepEqual(await runSerialUatIdentity('PREPARE_CANARY_DAILY',env,fake),expected);
  assert.deepEqual(await runSerialUatIdentity('READ_CANARY_DAILY_PAUSE',env,fake),expected);
  assert.deepEqual(paths,['/workbook-cutover/canary/daily/prepare','/workbook-cutover/canary/daily/read','/workbook-cutover/canary/daily/read']);
});
