import assert from 'node:assert/strict';
import test from 'node:test';
import {runSerialUatIdentity} from '../scripts/issue348-serial-uat-runner.mjs';

const duplicateEpoch='canary_duplicate_'+'1'.repeat(32);
const undoEpoch='canary_epoch_'+'2'.repeat(32);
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
  ISSUE348_UAT_CANARY_DUPLICATE_EPOCH:duplicateEpoch,
  ISSUE348_UAT_CANARY_UNDO_EPOCH:undoEpoch,
  ISSUE348_UAT_CANARY_PROJECTION:'DAILY',
};
const path='/workbook-cutover/canary/undo-projection/';
const response={state:'PAUSED',projection:'DAILY',duplicateEpoch,undoEpoch,
  finalProofDigest:env.ISSUE348_UAT_CANARY_FINAL_PROOF_SHA256,proofSha256:env.ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256};

test('a lost Undo DAILY pause reply reads the same v2 stage and epoch without repeating the pause',async()=>{
  const seen=[];
  const result=await runSerialUatIdentity('PREPARE_CANARY_UNDO_PROJECTION',env,async(url,options)=>{
    const route=new URL(url).pathname,headers=new Request(url,options).headers;
    seen.push(route);
    assert.equal(headers.get('x-uat-canary-undo-epoch'),undoEpoch);
    assert.equal(headers.get('x-uat-canary-duplicate-epoch'),duplicateEpoch);
    assert.equal(headers.get('x-uat-canary-projection'),'DAILY');
    if(route===path+'prepare')throw Error('lost pause acknowledgement');
    return Response.json({...response,workerVersion:env.ISSUE348_UAT_WORKER_VERSION});
  });
  assert.deepEqual(seen,[path+'prepare',path+'read']);
  assert.deepEqual(result,response);
});

test('Undo pause requires the sealed epoch before contacting the Worker',async()=>{
  const incomplete={...env};delete incomplete.ISSUE348_UAT_CANARY_UNDO_EPOCH;
  await assert.rejects(runSerialUatIdentity('PREPARE_CANARY_UNDO_PROJECTION',incomplete,()=>assert.fail('unexpected request')),
    {code:'INPUT_INVALID'});
  await assert.rejects(runSerialUatIdentity('READ_CANARY_UNDO_PROJECTION_PAUSE',env,async()=>Response.json({
    ...response,projection:'DETAIL',workerVersion:env.ISSUE348_UAT_WORKER_VERSION,
  })),{code:'CANARY_UNDO_PAUSE_UNKNOWN'});
});

test('the Undo DAILY send reads its own receipt after a missing response',async()=>{
  const seen=[];
  const result=await runSerialUatIdentity('DISPATCH_CANARY_UNDO_PROJECTION',env,async(url,options)=>{
    const route=new URL(url).pathname,headers=new Request(url,options).headers;
    seen.push(route);
    assert.equal(headers.get('x-uat-canary-undo-epoch'),undoEpoch);
    assert.equal(headers.get('x-uat-canary-projection'),'DAILY');
    if(route===path+'send')throw Error('lost cancellation acknowledgement');
    return Response.json({...response,state:'IN_FLIGHT',workerVersion:env.ISSUE348_UAT_WORKER_VERSION});
  });
  assert.deepEqual(seen,[path+'send',path+'read-send']);
  assert.deepEqual(result,{...response,state:'IN_FLIGHT'});
});

test('Undo DAILY proof resolves a missing settlement reply from the same durable digest',async()=>{
  const calls=[];
  const cancellationProofDigest='a'.repeat(64);
  const reached={...response,state:'VERIFIED',cancellationProofDigest};
  const result=await runSerialUatIdentity('SETTLE_CANARY_UNDO_DAILY',env,async(url,options)=>{
    const route=new URL(url).pathname;
    calls.push(route);
    assert.equal(new Request(url,options).headers.get('x-uat-canary-undo-epoch'),undoEpoch);
    if(route===path+'settle')throw Error('lost proof response');
    return Response.json({...reached,workerVersion:env.ISSUE348_UAT_WORKER_VERSION});
  });
  assert.deepEqual(calls,[path+'settle',path+'read-proof']);
  assert.deepEqual(result,reached);
});

test('Undo DAILY Ready release sends the verified digest and recovers only by its own receipt',async()=>{
  const cancellationProofDigest='c'.repeat(64),calls=[];
  const releaseScope={...env,ISSUE348_UAT_CANARY_UNDO_DAILY_PROOF_SHA256:cancellationProofDigest};
  const released={...response,state:'RELEASED',cancellationProofDigest};
  const result=await runSerialUatIdentity('RELEASE_CANARY_UNDO_DAILY',releaseScope,async(url,options)=>{
    const route=new URL(url).pathname;
    calls.push(route);
    assert.equal(new Request(url,options).headers.get('x-uat-canary-undo-daily-proof'),cancellationProofDigest);
    if(route===path+'release')throw Error('lost Ready response');
    return Response.json({...released,workerVersion:env.ISSUE348_UAT_WORKER_VERSION});
  });
  assert.deepEqual(calls,[path+'release',path+'read-release']);
  assert.deepEqual(result,released);
  await assert.rejects(runSerialUatIdentity('RECOVER_CANARY_UNDO_DAILY_RELEASE',env,()=>assert.fail('unexpected request')),
    {code:'INPUT_INVALID'});
});
