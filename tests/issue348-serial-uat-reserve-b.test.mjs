import assert from 'node:assert/strict';
import test from 'node:test';
import {buildSerialUatFixture} from '../scripts/issue348-serial-uat-plan.mjs';
import {runSerialUatIdentity} from '../scripts/issue348-serial-uat-runner.mjs';

const roundId='4ceb485d-b75a-4e34-bb6d-66cefb6ec403';
const originalVersion='f5324d8e-78d4-4938-abf0-de236028e1a0';
const replacementVersion='ff65bb47-87b1-4010-b8fb-879af328b6ca';
const members=[
  {role:'B',jobId:'b3b6e204-1a0a-4aa8-91a0-1062c49d056f',expenseId:'exp_'+'a'.repeat(32)+'_b5324d8e-78d4-4938-abf0-de236028e1a0'},
  {role:'C',jobId:'c3b6e204-1a0a-4aa8-91a0-1062c49d056f',expenseId:'exp_'+'a'.repeat(32)+'_c5324d8e-78d4-4938-abf0-de236028e1a0'},
];
const receipt={state:'RESERVED',roundId,jobId:members[0].jobId,reservationWorkerVersion:originalVersion};

async function scope(version=originalVersion){
  const runId='cc332dc7-7d00-4bb4-8678-8fb0c837f084',caseId='success',month='2026-11';
  const {planSha256}=await buildSerialUatFixture({runId,caseId,month});
  return {
    ISSUE348_UAT_WORKER_ORIGIN:'http://localhost',ISSUE348_UAT_WORKER_VERSION:version,
    ISSUE348_UAT_IDENTITY_TOKEN:'s'.repeat(43),ISSUE348_UAT_D1_ID:'6003b470-8985-404a-9c3f-e4d1f4bbe307',
    ISSUE348_UAT_SPREADSHEET_ID:'issue348-synthetic-reservation-book',ISSUE348_UAT_RUN_ID:runId,
    ISSUE348_UAT_CASE:caseId,ISSUE348_UAT_MONTH:month,ISSUE348_UAT_PLAN_SHA256:planSha256,
    ISSUE348_UAT_ORIGIN_FINGERPRINT:'b'.repeat(64),ISSUE348_UAT_ORIGIN_PREIMAGE_DIGEST:'c'.repeat(64),
  };
}

test('a lost B reservation response only reads the same persisted round and selected B',async()=>{
  const env=await scope(),paths=[];
  const fake=async(url,options)=>{
    const path=new URL(url).pathname;paths.push(path);
    if(path==='/round-identity/read')return Response.json({state:'EXISTING',roundId});
    const request=new Request(url,options);
    assert.equal(request.headers.get('x-uat-round-id'),roundId);
    assert.equal(request.headers.get('x-uat-origin-fingerprint'),env.ISSUE348_UAT_ORIGIN_FINGERPRINT);
    if(path==='/round-control/read')return Response.json({state:'OPEN',roundId,members,workerVersion:originalVersion});
    if(path==='/round-control/reserve-b'){
      assert.equal(request.headers.get('x-uat-origin-preimage'),env.ISSUE348_UAT_ORIGIN_PREIMAGE_DIGEST);
      throw Error('lost B reservation response');
    }
    assert.equal(path,'/round-control/read-b-reservation');
    return Response.json({...receipt,workerVersion:originalVersion});
  };
  assert.deepEqual(await runSerialUatIdentity('RESERVE_B',env,fake),receipt);
  assert.deepEqual(paths,['/round-identity/read','/round-control/read','/round-control/reserve-b','/round-control/read-b-reservation']);
});

test('B reservation recovery on a replacement Worker retains the original reservation version',async()=>{
  const env=await scope(replacementVersion),paths=[];
  const fake=async url=>{
    const path=new URL(url).pathname;paths.push(path);
    if(path==='/round-identity/read')return Response.json({state:'EXISTING',roundId});
    if(path==='/round-control/read')return Response.json({state:'OPEN',roundId,members,workerVersion:replacementVersion});
    assert.equal(path,'/round-control/read-b-reservation');
    return Response.json({...receipt,workerVersion:replacementVersion});
  };
  assert.deepEqual(await runSerialUatIdentity('RECOVER_B_RESERVATION',env,fake),receipt);
  assert.deepEqual(paths,['/round-identity/read','/round-control/read','/round-control/read-b-reservation']);
});
