import assert from 'node:assert/strict';
import test from 'node:test';
import {runCFinalNotice} from '../scripts/prod-issue348-c-final-notice.mjs';

test('0117 signs each notice grant against exactly one FINAL admission and the prior observation',async()=>{
  const run=(phase,env={})=>runCFinalNotice({phase,env,d1:()=>assert.fail('unvalidated read')},{});
  await assert.rejects(run('C_FINAL_NOTICE'),/UNSUPPORTED/);
  for(const step of ['PAUSE','READY']){
    for(const mode of ['DISPATCH','OBSERVE']){
      const phase='C_FINAL_'+step+'_'+mode;
      await assert.rejects(run(phase),/PIN_REQUIRED/);
      if(step==='READY')await assert.rejects(run(phase,{ROUND_C_FINAL_ADMISSION_SHA256:'f'.repeat(64)}),/PIN_REQUIRED/);
    }
    assert.deepEqual(await runCFinalNotice({phase:'C_FINAL_'+step+'_READ',env:{},d1:async()=>[]},{}),
      {status:'C_FINAL_'+step+'_NOT_OBSERVED'});
  }
});
