import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runCFromPark} from '../scripts/prod-issue348-c-from-park.mjs';

test('protected parking needs an exact B proof and its own proof before execution',async()=>{
  const forbidden=()=>assert.fail('scope failure must precede D1, approval and provider operations');
  const controls={phase:'C_FROM_PARK',env:{},d1:forbidden,verifyProfile:forbidden,admin:forbidden,preflightWrite:forbidden};
  await assert.rejects(runCFromPark(controls,{}),/B_PROOF_PIN_REQUIRED/);
  const env={ROUND_B_PROOF_SHA256:'a'.repeat(64)};
  await assert.rejects(runCFromPark({...controls,env},{}),/PARK_PROOF_PIN_REQUIRED/);
});
