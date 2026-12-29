// These ten C DETAIL stages are deployed together by the protected #348 profile.
// The binding is versioned so adding a stage cannot extend an already-live profile.
const group = 'ISSUE348_ROUND_C_DETAIL_STAGES_V1_ENABLED';
const stages = Object.freeze([
  'ADMISSION', 'CONTINUATION', 'LEDGER', 'PAUSE', 'PROOF', 'READY',
  'RECURRING_CONTINUATION', 'RECURRING_LEDGER', 'RECURRING_PAUSE', 'RECURRING_READY',
].map(stage => 'ISSUE348_ROUND_C_DETAIL_' + stage + '_ENABLED'));

function detailStageEnabled(env, stage) {
  if (!stages.includes(stage)) return false;
  if (env[group] === undefined) return env[stage] === 'true';
  return env[group] === 'true' && env.APP_ENV === 'production' && env.RUNTIME_MODE === 'production' &&
    stages.every(name => env[name] === undefined);
}

// Version metadata can contain duplicate or non-text bindings. Never interpret
// an ambiguous group as a collection of individual approvals.
function stageBindingName(bindings, stage) {
  if (!stages.includes(stage) || !bindings.some(binding => binding.name === group)) return stage;
  if (bindings.some(binding => stages.includes(binding.name))) return null;
  return group;
}

module.exports = {group, stages, detailStageEnabled, stageBindingName};
