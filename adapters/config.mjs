import {resolve} from 'node:path';
import {adapterError,connectionOptions,protectOutput,writeOutput} from './runtime.mjs';
import {getConfigHarness} from './harnesses/registry.mjs';
import claudeHarness from './harnesses/claude.mjs';
import codexHarness from './harnesses/codex.mjs';

/** Return single-file artifacts only. Never discover or edit a client's HOME/config/trust files. */
export function generateConfig(options={}){
  const {root,readOnly}=connectionOptions(options),client=options.client||'both',section=options.section||'all';
  if(client==='both'){
    if(!['mcp','hooks','all'].includes(section))throw adapterError('MEMORY_CONFIG_SECTION_INVALID','config --section 必须为 mcp、hooks 或 all。');
    const codex=codexHarness.config.generate({root,readOnly,section});
    const claude=claudeHarness.config.generate({root,readOnly,section});
    return {format:'json-bundle',content:JSON.stringify({memory_root:root,read_only:readOnly,section,
      note:'This is an export bundle, not a native config file. Export --client codex for TOML sections. For Claude use --section mcp for MCP JSON and --section hooks for settings JSON. Both use this exact root; hook trust is unchanged.',
      codex:{format:codex.format,content:codex.content},claude:{format:claude.format,content:claude.data}},null,2)+'\n'};
  }
  const harness=getConfigHarness(client);
  if(!harness.config.generate)throw adapterError('MEMORY_CONFIG_DIRECTORY_REQUIRED',`${client} 导出原生插件目录，请使用 exportConfig 或 CLI config --client ${client} --output <dir>。`);
  const artifact=harness.config.generate({root,readOnly,section:options.section});
  return {format:artifact.format,content:artifact.content};
}

/** Export either a single-file config artifact or a harness-native directory bundle to an explicit path. */
export async function exportConfig(outputPath,options={}){
  const client=options.client||'both';
  if(client!=='both'){
    const harness=getConfigHarness(client);
    if(harness.config.write)return harness.config.write(outputPath,options);
  }
  const config=connectionOptions(options);
  const artifact=generateConfig(options);
  await protectOutput(outputPath,config.root);
  await writeOutput(outputPath,artifact.content,{force:options.force===true});
  return {saved:true,output:resolve(outputPath),format:artifact.format,memory_root:config.root,installed:false,hook_trust_changed:false};
}
