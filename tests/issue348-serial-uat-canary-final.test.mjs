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

test('FINAL settlement recovers only the original proof from D1 after the Worker reply is lost',async()=>{
  const seen=[];
  const result=await runSerialUatIdentity('SETTLE_CANARY_FINAL',env,async(url,options)=>{
    const path=new URL(url).pathname,headers=new Request(url,options).headers;
    seen.push(path);
    assert.equal(headers.get('x-uat-canary-daily-preimage'),preimageDigest);
    assert.equal(headers.get('x-uat-canary-final-digest'),finalProofDigest);
    if(path===base+'settle')throw Error('simulated lost acknowledgement');
    return Response.json({state:'VERIFIED',preimageDigest,finalProofDigest,proofSha256,workerVersion});
  });
  assert.deepEqual(seen,[base+'settle',base+'read-proof']);
  assert.deepEqual(result,{state:'VERIFIED',preimageDigest,finalProofDigest,proofSha256});
});

test('FINAL readback must match the bound canary and does not elevate a mismatched proof',async()=>{
  const probe=await runSerialUatIdentity('PROBE_CANARY_FINAL',env,async url=>{
    assert.equal(new URL(url).pathname,base+'probe');
    return Response.json({state:'MATCHED',preimageDigest,finalProofDigest,proofSha256,workerVersion});
  });
  assert.equal(probe.state,'MATCHED');
  await assert.rejects(()=>runSerialUatIdentity('READ_CANARY_FINAL_PROOF',env,async()=>
    Response.json({state:'VERIFIED',preimageDigest,finalProofDigest:'1'.repeat(64),proofSha256,workerVersion})),
    {code:'CANARY_FINAL_UNKNOWN'});
});

test('a live FINAL probe must not return a retained D1 receipt',async()=>{
  await assert.rejects(()=>runSerialUatIdentity('PROBE_CANARY_FINAL',env,async()=>
    Response.json({state:'VERIFIED',preimageDigest,finalProofDigest,proofSha256,workerVersion})),
    {code:'CANARY_FINAL_UNVERIFIED'});
});
