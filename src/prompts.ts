import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import {failure} from './errors.js';

export type PromptMode='read-write'|'read-only';
export type PromptOptions={root?:string;mode?:PromptMode;remote?:boolean};
export type PromptBundle={text:string;hash:string;version:string;mode:PromptMode;files:{path:string;sha256:string}[]};
const version='8';
const readWritePaths=['charter/principles.md','charter/evolution-policy.md','bindings.md'] as const;
const readOnlyPaths=['readonly.md'] as const;
const digest=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex');

/** Load only the charter and bindings shipped with this package, never instance files. */
export function loadPromptBundle({root,mode='read-write',remote=false}:PromptOptions):PromptBundle {
  if(mode!=='read-write'&&mode!=='read-only')failure('MEMORY_MODE_INVALID','提示模式必须是 read-write 或 read-only。',{field:'mode'});
  if(remote&&mode!=='read-only')failure('MEMORY_MODE_INVALID','远程记忆提示仅支持 read-only 模式。',{field:'remote'});
  if(!remote){
    if(typeof root!=='string'||!isAbsolute(root)||root.includes('\0')||/[\r\n]/.test(root))failure('MEMORY_ROOT_INVALID','记忆根必须是显式绝对路径，且不得包含换行或空字符。');
  }else if(root!==undefined&&(typeof root!=='string'||root.includes('\0')||/[\r\n]/.test(root))){
    failure('MEMORY_ROOT_INVALID','记忆根不得包含换行或空字符。');
  }
  const paths=mode==='read-only'?readOnlyPaths:readWritePaths;
  const sources=paths.map(path=>{
    try{
      const bytes=readFileSync(new URL('../prompts/'+path,import.meta.url));
      if(!bytes.length||!bytes.toString('utf8').trim())failure('MEMORY_PROMPT_INVALID','随包提示文件为空。',{field:'prompts/'+path});
      return {path:'prompts/'+path,sha256:digest(bytes),text:bytes.toString('utf8')};
    }catch(error){
      if((error as {code?:string}).code==='MEMORY_PROMPT_INVALID')throw error;
      failure('MEMORY_PROMPT_UNAVAILABLE','无法读取随包提示文件。',{field:'prompts/'+path,recovery:'检查 Bernard-mem 安装包是否完整包含 prompts/charter、prompts/bindings.md 与 prompts/readonly.md。'});
    }
  });
  const header=mode==='read-only'
    ?remote
      ?`[Bernard-mem 只读共享记忆协议]\n提示版本：${version}\n访问模式：read-only（远程只读代理，上级 main 持有共享记忆库）\n\n`
      :`[Bernard-mem 只读共享记忆协议]\n提示版本：${version}\n访问模式：read-only\n共享记忆根（JSON 字符串）：${JSON.stringify(root)}\n此路径由接入配置确定，不随客户端、AI、HOME 或任务目录变化。\n\n`
    :`[Bernard-mem 核心方法论与工具协议]\n提示版本：${version}\n共享记忆根（JSON 字符串）：${JSON.stringify(root)}\n此路径由接入配置确定，不随客户端、AI、HOME 或任务目录变化。\n\n`;
  const text=header+sources.map(source=>`[随包文件：${source.path}]\n${source.text}`).join('\n\n');
  return {text,hash:digest(text),version,mode,files:sources.map(({path,sha256})=>({path,sha256}))};
}

export function assemblePrompt(options:PromptOptions):PromptBundle {return loadPromptBundle(options);}
