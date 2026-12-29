import assert from 'node:assert/strict';
import test from 'node:test';
import profile from '../scripts/issue348-detail-profile.cjs';

test('the versioned C DETAIL group enables exactly the ten reviewed production gates',()=>{
  const {group, stages, detailStageEnabled, stageBindingName}=profile;
  const expected=['ADMISSION','CONTINUATION','LEDGER','PAUSE','PROOF','READY',
    'RECURRING_CONTINUATION','RECURRING_LEDGER','RECURRING_PAUSE','RECURRING_READY'];
  assert.deepEqual(stages,expected.map(stage=>'ISSUE348_ROUND_C_DETAIL_'+stage+'_ENABLED'));
  const grouped={APP_ENV:'production',RUNTIME_MODE:'production',[group]:'true'};
  const bindings=[{name:group,type:'plain_text',text:'true'}];
  for(const stage of stages){
    assert.equal(detailStageEnabled(grouped,stage),true);
    assert.equal(stageBindingName(bindings,stage),group);
    assert.equal(stageBindingName([],stage),stage);
    assert.equal(detailStageEnabled({[stage]:'true'},stage),true);
    assert.equal(detailStageEnabled({},stage),false);
    for(const drift of [{APP_ENV:'uat'},{RUNTIME_MODE:'test'},{[group]:'TRUE'},{[stage]:'false'}]){
      assert.equal(detailStageEnabled({...grouped,...drift},stage),false);
    }
    assert.equal(stageBindingName([...bindings,{name:stages[0]}],stage),null);
  }
  const unrelated='ISSUE348_ROUND_ORIGIN_ENABLED';
  assert.equal(detailStageEnabled(grouped,unrelated),false);
  assert.equal(stageBindingName(bindings,unrelated),unrelated);
});
