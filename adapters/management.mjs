import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {adapterError} from './runtime.mjs';

const TABLE_FOR={knowledge:'memories',matter:'matters',tool:'assets'};

export function exportDocument(_core,store,{id,entity='knowledge'}){
  const table=TABLE_FOR[entity];
  if(!table)throw adapterError('MEMORY_ENTITY_INVALID','entity 必须为 knowledge、matter 或 tool。');
  if(!store.table(table))throw adapterError('MEMORY_NOT_FOUND','记录不存在。');
  const row=store.db.prepare(`SELECT data FROM ${table} WHERE id=?`).get(id);
  if(!row)throw adapterError('MEMORY_NOT_FOUND','记录不存在。');
  const value=JSON.parse(String(row.data));
  const output={entity,id:value.id,title:value.title,introduction:value.introduction,topics:value.topics,body:value.body};
  if(entity==='knowledge')return {...output,kind:value.kind,source_ids:value.source_ids||[]};
  if(entity==='matter')return {...output,status:value.status,refs:value.refs||[]};
  const files=value.files.map(file=>{
    const bytes=readFileSync(join(store.root,value.directory,file.path));
    const decoded=bytes.toString('utf8');
    const binary=bytes.includes(0)||!Buffer.from(decoded,'utf8').equals(bytes);
    return {path:file.path,content:binary?bytes.toString('base64'):decoded,encoding:binary?'base64':'utf8',executable:file.executable===true};
  });
  return {...output,type:value.type,verification:value.verification||'',refs:value.refs||[],files};
}
