import {openStore,connectionOptions,observePrompt,posixQuote,cliEntryPath,hookFailureReason,writeOutputDirectory,adapterError} from '../runtime.mjs';

const supportedEvents=new Set(['SessionStart','PreInvocation']);

export function supportsAntigravityHook(event){
  return !!event&&typeof event==='object'&&!Array.isArray(event)&&supportedEvents.has(event.hookEventName);
}

export function formatAntigravityHookFailure(error){
  const reason=hookFailureReason(error);
  return {injectSteps:[{errorMessage:{userMessage:reason}}],terminationBehavior:'terminate'};
}

/**
 * Build Antigravity hook output (pure hook mode) without reading transcript paths, credentials, cwd or root from stdin.
 * - SessionStart: dynamically assembles prompt and injects it via systemMessage, recording prompt_emitted.
 * - PreInvocation: lightweight health gate returning {} when healthy, failing closed via terminate on error.
 */
export async function prepareAntigravityHook(event,options={}){
  if(!event||typeof event!=='object'||Array.isArray(event))throw adapterError('MEMORY_INVALID_ARGUMENTS','Hook 输入必须是 JSON 对象。');
  if(!supportsAntigravityHook(event))return {output:{},close(){}};
  const {core,config,store}=await openStore(options,false);
  try{
    const bundle=core.assemblePrompt({root:config.root});
    const session=typeof event.conversationId==='string'?event.conversationId:undefined;
    if(event.hookEventName==='SessionStart'){
      return {
        output:{injectSteps:[{systemMessage:{systemMessage:bundle.text}}]},
        // Called only after the output stream acknowledges the complete JSON line.
        emitted:()=>observePrompt(store,bundle,{client:'antigravity',event:'SessionStart',session}),
        close:()=>store.close()
      };
    }
    return {output:{},close:()=>store.close()};
  }catch(error){store.close();throw error;}
}

/** Build native Antigravity plugin files (plugin.json + mcp_config.json + hooks.json). Never touches ~/.gemini/config. */
export function buildAntigravityPlugin(options={}){
  const {root,readOnly}=connectionOptions(options);
  const section=options.section||'plugin';
  if(section!=='plugin')throw adapterError('MEMORY_CONFIG_SECTION_INVALID','antigravity 仅支持原生插件目录导出（省略 --section 或使用 --section plugin）；目录内已直接包含 plugin.json、mcp_config.json 与 hooks.json。');
  const cli=cliEntryPath();
  const base=['--root',root,...(readOnly?['--read-only']:[])];
  const hookCommand=[process.execPath,cli,'hook',...base,'--client','antigravity'].map(posixQuote).join(' ');
  const handler={type:'command',command:hookCommand,timeout:10};
  const manifest={
    name:'bernard-mem',
    displayName:'Bernard-mem',
    version:'0.1.0',
    description:'Shared explicit-root memory MCP server and fail-closed lifecycle hooks for Bernard-mem.'
  };
  const mcpConfig={
    mcpServers:{
      'bernard-mem':{
        command:process.execPath,
        args:[cli,'mcp',...base,'--client','antigravity'],
        env:{BERNARD_MEM_MEMORY_ROOT:root,BERNARD_MEM_READ_ONLY:String(readOnly)}
      }
    }
  };
  const hooksConfig={
    'bernard-mem':{
      SessionStart:[handler],
      PreInvocation:[handler]
    }
  };
  return {
    root,
    readOnly,
    format:'antigravity-plugin',
    files:{
      'plugin.json':JSON.stringify(manifest,null,2)+'\n',
      'mcp_config.json':JSON.stringify(mcpConfig,null,2)+'\n',
      'hooks.json':JSON.stringify(hooksConfig,null,2)+'\n'
    }
  };
}

export async function writeAntigravityPlugin(outputDir,options={}){
  const plugin=buildAntigravityPlugin(options);
  const written=await writeOutputDirectory(outputDir,plugin.files,{root:plugin.root,force:options.force===true});
  return {
    saved:true,
    output:written.output,
    format:plugin.format,
    files:written.files,
    memory_root:plugin.root,
    installed:false,
    hook_trust_changed:false
  };
}

export const antigravityHarness={
  id:'antigravity',
  hook:{
    supports:supportsAntigravityHook,
    prepare:prepareAntigravityHook,
    formatFailure:formatAntigravityHookFailure
  },
  config:{
    sections:['plugin'],
    write:writeAntigravityPlugin
  }
};

export default antigravityHarness;
