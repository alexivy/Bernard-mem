import {connectionOptions,posixQuote,cliEntryPath,adapterError} from '../runtime.mjs';
import {supportsSessionHook,formatSessionHookFailure,createSessionHookPreparer} from './session-hook.mjs';

const toml=value=>JSON.stringify(value);

export const supportsCodexHook=supportsSessionHook;
export const formatCodexHookFailure=formatSessionHookFailure;
export const prepareCodexHook=createSessionHookPreparer('codex');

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
  hook:{supports:supportsCodexHook,prepare:prepareCodexHook,formatFailure:formatCodexHookFailure},
  config:{sections:['mcp','hooks','all'],generate:generateCodexConfig}
};

export default codexHarness;
