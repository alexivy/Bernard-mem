import {openStore,connectionOptions,observePrompt,posixQuote,cliEntryPath,hookFailureReason,adapterError} from '../runtime.mjs';

const sources=new Set(['startup','resume','clear','compact']);
const toml=value=>JSON.stringify(value);

export function supportsCodexHook(event){
  return !!event&&typeof event==='object'&&!Array.isArray(event)&&(
    event.hook_event_name==='SubagentStart'||
    event.hook_event_name==='SessionStart'&&sources.has(event.source??'startup')
  );
}

export function formatCodexHookFailure(error){
  const reason=hookFailureReason(error);
  return {continue:false,stopReason:reason,systemMessage:reason};
}

/** Build Codex hook output without reading transcript paths, credentials, cwd or root from stdin. */
export async function prepareCodexHook(event,options={}){
  if(!event||typeof event!=='object'||Array.isArray(event))throw adapterError('MEMORY_INVALID_ARGUMENTS','Hook 输入必须是 JSON 对象。');
  if(!supportsCodexHook(event))return {output:{},close(){}};
  const {core,config,store}=await openStore(options,false);
  try{
    const bundle=core.assemblePrompt({root:config.root});
    return {
      output:{hookSpecificOutput:{hookEventName:event.hook_event_name,additionalContext:bundle.text}},
      // Called only after the output stream acknowledges the complete JSON line.
      emitted:()=>observePrompt(store,bundle,{
        client:'codex',
        event:event.hook_event_name+(event.hook_event_name==='SessionStart'?':'+(event.source??'startup'):''),
        session:typeof event.session_id==='string'?event.session_id:undefined
      }),
      close:()=>store.close()
    };
  }catch(error){store.close();throw error;}
}

/** Return Codex TOML artifacts only. Never discover or edit HOME/config/trust files. */
export function generateCodexConfig(options={}){
  const {root,readOnly}=connectionOptions(options);
  const section=options.section||'all';
  if(!['mcp','hooks','all'].includes(section))throw adapterError('MEMORY_CONFIG_SECTION_INVALID','config --section 必须为 mcp、hooks 或 all。');
  const cli=cliEntryPath();
  const base=['--root',root,...(readOnly?['--read-only']:[])];
  const hookCommand=[process.execPath,cli,'hook',...base,'--client','codex'].map(posixQuote).join(' ');
  const content=[
    '# Bernard-mem generated artifact: merge only the desired sections into your selected native config.',
    '# No hook trust hashes are enrolled. The client/user must approve hooks through its native flow.',
    '# Hook commands below use POSIX shell quoting; regenerate/adapt explicitly for other shells.',
    ...(section!=='mcp'?['[features]','hooks = true','']:[]),
    ...(section!=='hooks'?['[mcp_servers.bernard-mem]',`command = ${toml(process.execPath)}`,`args = ${toml([cli,'mcp',...base,'--client','codex'])}`,'',
      '[mcp_servers.bernard-mem.env]',`BERNARD_MEM_MEMORY_ROOT = ${toml(root)}`,`BERNARD_MEM_READ_ONLY = ${toml(String(readOnly))}`,'']:[]),
    ...(section!=='mcp'?['SessionStart','SubagentStart'].flatMap(event=>[`[[hooks.${event}]]`,`[[hooks.${event}.hooks]]`,'type = "command"',`command = ${toml(hookCommand)}`,'timeout = 10','']):[])
  ].join('\n');
  return {format:'toml',content};
}

export const codexHarness={
  id:'codex',
  hook:{
    supports:supportsCodexHook,
    prepare:prepareCodexHook,
    formatFailure:formatCodexHookFailure
  },
  config:{
    sections:['mcp','hooks','all'],
    generate:generateCodexConfig
  }
};

export default codexHarness;
