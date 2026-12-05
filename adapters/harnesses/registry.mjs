import {adapterError,hookFailureReason} from '../runtime.mjs';
import claudeHarness from './claude.mjs';
import codexHarness from './codex.mjs';
import antigravityHarness from './antigravity.mjs';

const harnesses=new Map([
  [claudeHarness.id,claudeHarness],
  [codexHarness.id,codexHarness],
  [antigravityHarness.id,antigravityHarness]
]);

export const listHarnesses=()=>[...harnesses.values()];
export const harnessIds=()=>[...harnesses.keys()];
export const getHarness=client=>harnesses.get(client);

export function getHookHarness(client='claude'){
  const harness=harnesses.get(client);
  if(!harness?.hook)throw adapterError('MEMORY_CLIENT_INVALID','Hook 客户端只支持 '+harnessIds().join('、')+'。');
  return harness;
}

export function getConfigHarness(client){
  const harness=harnesses.get(client);
  if(!harness?.config)throw adapterError('MEMORY_CLIENT_INVALID','config --client 必须为 '+harnessIds().concat('both').join('、')+'。');
  return harness;
}

export function formatHarnessHookFailure(client,error){
  const harness=harnesses.get(client||'claude');
  if(harness?.hook?.formatFailure)return harness.hook.formatFailure(error);
  const reason=hookFailureReason(error);
  return {continue:false,stopReason:reason,systemMessage:reason};
}
