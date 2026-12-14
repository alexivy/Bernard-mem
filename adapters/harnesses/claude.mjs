import {connectionOptions,posixQuote,cliEntryPath,adapterError} from '../runtime.mjs';
import {supportsSessionHook,formatSessionHookFailure,createSessionHookPreparer} from './session-hook.mjs';

export const supportsClaudeHook=supportsSessionHook;
export const formatClaudeHookFailure=formatSessionHookFailure;
export const prepareClaudeHook=createSessionHookPreparer('claude');

/** Return Claude Code JSON artifacts only. Never discover or edit HOME/config/trust files. */
export function generateClaudeConfig(options={}){
  const {root,readOnly}=connectionOptions(options);
  const section=options.section||'all';
  if(!['mcp','hooks','all'].includes(section))throw adapterError('MEMORY_CONFIG_SECTION_INVALID','config --section 必须为 mcp、hooks 或 all。');
  const cli=cliEntryPath();
  const base=['--root',root,...(readOnly?['--read-only']:[])];
  const hookCommand=[process.execPath,cli,'hook',...base,'--client','claude'].map(posixQuote).join(' ');
  const hookEntry={hooks:[{type:'command',command:hookCommand,timeout:10}]};
  const mcpServers={'bernard-mem':{type:'stdio',command:process.execPath,args:[cli,'mcp',...base,'--client','claude'],
    env:{BERNARD_MEM_MEMORY_ROOT:root,BERNARD_MEM_READ_ONLY:String(readOnly)}}};
  const hooks={SessionStart:[hookEntry],SubagentStart:[hookEntry]};
  const data={...(section!=='hooks'?{mcpServers}:{}),...(section!=='mcp'?{hooks}:{})};
  return {format:section==='all'?'json-sections':'json',content:JSON.stringify(data,null,2)+'\n',data};
}

export const claudeHarness={
  id:'claude',
  hook:{supports:supportsClaudeHook,prepare:prepareClaudeHook,formatFailure:formatClaudeHookFailure},
  config:{sections:['mcp','hooks','all'],generate:generateClaudeConfig}
};

export default claudeHarness;
