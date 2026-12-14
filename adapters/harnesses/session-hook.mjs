import {openStore,observePrompt,hookFailureReason,adapterError} from '../runtime.mjs';

const sources=new Set(['startup','resume','clear','compact']);

export function supportsSessionHook(event){
  return !!event&&typeof event==='object'&&!Array.isArray(event)&&(
    event.hook_event_name==='SubagentStart'||
    event.hook_event_name==='SessionStart'&&sources.has(event.source??'startup')
  );
}

export function formatSessionHookFailure(error){
  const reason=hookFailureReason(error);
  return {continue:false,stopReason:reason,systemMessage:reason};
}

export function createSessionHookPreparer(client){
  return async function prepareHook(event,options={}){
    if(!event||typeof event!=='object'||Array.isArray(event))throw adapterError('MEMORY_INVALID_ARGUMENTS','Hook 输入必须是 JSON 对象。');
    if(!supportsSessionHook(event))return {output:{},close(){}};
    const {core,config,store}=await openStore(options,false);
    try{
      const bundle=core.assemblePrompt({root:config.root,mode:config.readOnly?'read-only':'read-write'});
      return {
        output:{hookSpecificOutput:{hookEventName:event.hook_event_name,additionalContext:bundle.text}},
        emitted:()=>observePrompt(store,bundle,{
          client,
          event:event.hook_event_name+(event.hook_event_name==='SessionStart'?':'+(event.source??'startup'):''),
          session:typeof event.session_id==='string'?event.session_id:undefined
        }),
        close:()=>store.close()
      };
    }catch(error){store.close();throw error;}
  };
}
