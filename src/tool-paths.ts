import {lstatSync,realpathSync} from 'node:fs';
import {basename,dirname,isAbsolute,join,relative,resolve} from 'node:path';
function realPathOrNew(target:string):string|undefined {
  try{return realpathSync(target);}
  catch(error){
    if((error as NodeJS.ErrnoException).code!=='ENOENT')return;
    try{if(lstatSync(target).isSymbolicLink())return;}catch{}
    const parent=dirname(target);
    if(parent===target)return;
    const resolved=realPathOrNew(parent);
    return resolved?join(resolved,basename(target)):undefined;
  }
}
export function ownedPath(directory:string,cwd:string,value:unknown):string|undefined {
  if(typeof value!=='string'||!isAbsolute(value)||value.includes('\0'))return;
  if(lstatSync(directory).isSymbolicLink())return;
  const base=realpathSync(directory);
  const resolved=realPathOrNew(resolve(cwd,value));
  if(!resolved)return;
  const rel=relative(base,resolved);
  if(!rel||rel==='..'||rel.startsWith('../')||isAbsolute(rel))return;
  return resolved;
}
export function reviewToolWrite(directory:string,cwd:string,value:unknown){return ownedPath(directory,cwd,value)!==undefined;}
