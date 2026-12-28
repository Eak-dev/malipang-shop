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
  ISSUE348_UAT_CANARY_DUPLICATE_EPOCH:'canary_duplicate_'+'1'.repeat(32),
};
const base='/workbook-cutover/canary/duplicate/';
const epoch=env.ISSUE348_UAT_CANARY_DUPLICATE_EPOCH;
const proofSha256=env.ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256;
const finalProofDigest=env.ISSUE348_UAT_CANARY_FINAL_PROOF_SHA256;
const workerVersion=env.ISSUE348_UAT_WORKER_VERSION;
const body=(state,duplicateEpoch=epoch)=>({state,duplicateEpoch,proofSha256,finalProofDigest,workerVersion});

test('a lost canary duplicate arm acknowledgement only reads the same durable epoch',async()=>{
  const calls=[];
  const initialScope={...env};delete initialScope.ISSUE348_UAT_CANARY_DUPLICATE_EPOCH;
  const result=await runSerialUatIdentity('ARM_CANARY_DUPLICATE',initialScope,async(url,options)=>{
    const path=new URL(url).pathname,headers=new Request(url,options).headers;
    calls.push(path);
    assert.equal(headers.get('x-uat-canary-final-digest'),finalProofDigest);
    assert.equal(headers.get('x-uat-canary-duplicate-epoch'),null);
    if(path===base+'arm')throw Error('lost arm acknowledgement');
    return Response.json(body('DUPLICATE_ARMED'));
  });
  assert.deepEqual(calls,[base+'arm',base+'read']);
  assert.deepEqual(result,{state:'DUPLICATE_ARMED',duplicateEpoch:epoch,proofSha256,finalProofDigest});
});

test('duplicate delivery sends the exact retained epoch and never retries a different epoch',async()=>{
  const calls=[];
  await assert.rejects(()=>runSerialUatIdentity('DELIVER_CANARY_DUPLICATE',env,async(url,options)=>{
    const path=new URL(url).pathname,headers=new Request(url,options).headers;
    calls.push(path);
    assert.equal(headers.get('x-uat-canary-duplicate-epoch'),epoch);
    return Response.json(body('DUPLICATE_SEEN','canary_duplicate_'+'2'.repeat(32)));
  }),{code:'CANARY_DUPLICATE_UNKNOWN'});
  assert.deepEqual(calls,[base+'deliver',base+'read']);
});

test('a lost Undo acknowledgement is recovered by reading the exact cancellation scope',async()=>{
  const calls=[];
  const undoPath='/workbook-cutover/canary/undo/';
  const result=await runSerialUatIdentity('EXECUTE_CANARY_UNDO',env,async(url,options)=>{
    const path=new URL(url).pathname,headers=new Request(url,options).headers;
    calls.push(path);
    assert.equal(headers.get('x-uat-canary-duplicate-epoch'),epoch);
    assert.equal(headers.get('x-uat-canary-final-digest'),finalProofDigest);
    if(path===undoPath+'execute')throw Error('lost Undo acknowledgement');
    return Response.json(body('UNDONE'));
  });
  assert.deepEqual(calls,[undoPath+'execute',undoPath+'read']);
  assert.deepEqual(result,{state:'UNDONE',duplicateEpoch:epoch,proofSha256,finalProofDigest});
});

test('Undo requires the exact duplicate epoch and retrieves only a pinned v2 arm result',async()=>{
  const missing={...env};delete missing.ISSUE348_UAT_CANARY_DUPLICATE_EPOCH;
  await assert.rejects(runSerialUatIdentity('ARM_CANARY_UNDO',missing,()=>assert.fail('unexpected request')),{code:'INPUT_INVALID'});
  const undoEpoch='canary_epoch_'+'2'.repeat(32),paths=[];
  const armed=await runSerialUatIdentity('ARM_CANARY_UNDO',env,async(url)=>{
    const path=new URL(url).pathname;
    paths.push(path);
    return Response.json({...body('ARMED_UNDO'),undoEpoch:path.endsWith('/read')?undoEpoch:'wrong'});
  });
  assert.deepEqual(paths,['/workbook-cutover/canary/undo/arm','/workbook-cutover/canary/undo/read']);
  assert.deepEqual(armed,{state:'ARMED_UNDO',duplicateEpoch:epoch,undoEpoch,proofSha256,finalProofDigest});
});
