import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runCParkBridge} from '../scripts/prod-issue348-c-park-bridge.mjs';

test('park bridge requires the exact B proof and applied 0078 edge before grant preparation',async()=>{
  const forbidden=()=>assert.fail('missing scope pins must fail before touching D1 or Sheets');
  const ctx={phase:'C_PREPARE_PARK_BRIDGE',env:{},admin:forbidden,d1:forbidden,verifyProfile:forbidden,preflightWrite:forbidden};
  await assert.rejects(runCParkBridge(ctx,{}),/B_PROOF_PIN_REQUIRED/);
  await assert.rejects(runCParkBridge({...ctx,env:{ROUND_B_PROOF_SHA256:'a'.repeat(64)}},{}),/PARK_RECEIPT_PIN_REQUIRED/);
});
