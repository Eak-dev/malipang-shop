import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runCParkAdoption} from '../scripts/prod-issue348-c-park-adoption.mjs';

test('park adoption requires both predecessor pins before preparing a grant',async()=>{
  const forbidden=()=>assert.fail('missing pins must fail before D1, provider reads or approval');
  const ctx={phase:'C_PREPARE_PARK_ADOPTION',env:{},admin:forbidden,d1:forbidden,verifyProfile:forbidden};
  await assert.rejects(runCParkAdoption(ctx,{}),/B_PROOF_PIN_REQUIRED/);
  await assert.rejects(runCParkAdoption({...ctx,env:{ROUND_B_PROOF_SHA256:'a'.repeat(64)}},{}),/PARK_RECEIPT_PIN_REQUIRED/);
});
