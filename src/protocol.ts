import {MemoryStore,type MemoryWrite} from './memory.js';
import {failure} from './errors.js';
import type {MatterWrite} from './matters.js';
import type {AssetWrite} from './assets.js';
export const API_VERSION=1;
export type AccessMode='read-write'|'read-only';
export const READ_ONLY_MEMORY_OPS=['topics','search','read','revisions'] as const;
export type AccessContext={actor?:'ai'|'human'|'system';client?:string;session?:string;turn?:string;requestId?:string;signal?:AbortSignal;mode?:AccessMode;remote?:boolean};
type Schema={type?:string;enum?:unknown[];properties?:Record<string,Schema>;required?:string[];additionalProperties?:boolean;items?:Schema;minimum?:number;maximum?:number;maxItems?:number;description?:string};
const str:Schema={type:'string'},integer:Schema={type:'integer',minimum:0},array:Schema={type:'array',items:str};
const object=(properties:Record<string,Schema>,required:string[]):Schema=>({type:'object',properties,required,additionalProperties:false});
export const toolCatalog=[
  {name:'bernard_mem_memory',description:'个人共享记忆。先topics阅读标签介绍，search元数据，再read正文；entity可选knowledge、matter、tool。remember保存完整内容；delete/delete_topic/replace_topic用于维护清理（事项不支持删除）；mark_consolidation记录整理开始或完成时间。source_ids可选，不要求预期版本。',inputSchema:object({
    op:{enum:['topics','save_topic','delete_topic','replace_topic','search','read','remember','delete','revisions','restore','receipt','mark_consolidation']},entity:{enum:['knowledge','matter','tool']},id:str,topic:str,query:str,topics:{...array,maxItems:20},expression:str,offset:integer,kind:{enum:['knowledge','notebook']},title:str,introduction:str,body:str,source_ids:array,revision:{type:'integer',minimum:1},status:{enum:['pending','processing','paused','blocked','completed','cancelled','failed']},phase:{enum:['start','complete','abort']},refs:array,type:{enum:['script','template','skill']},verification:str,file:str,
    files:{type:'array',maxItems:128,items:object({path:str,content:str,encoding:{enum:['utf8','base64']},executable:{type:'boolean'}},['path','content'])},request_id:str
  },['op']),annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:false}},
  {name:'bernard_mem_context',description:'共享记忆状态与观测。status不依赖Bernard；stats查看AI正文读取频率，events分页看操作，audit按读取频率列出待整理知识，consolidation_check检查现在是否需要整理，consolidation_plan列出优先要整理的文档与操作步骤（均不返回正文、不计入读取）。正文返回不等于模型采纳。',inputSchema:object({op:{enum:['status','stats','events','audit','consolidation_check','consolidation_plan']},offset:integer,operation:str,actor:{enum:['ai','human','system']},client:str,id:str,kind:{enum:['knowledge','notebook']},min_body_chars:{type:'integer',minimum:0,maximum:1000000},min_topics:{type:'integer',minimum:0,maximum:100},min_days:{type:'integer',minimum:0,maximum:3650},min_writes:{type:'integer',minimum:0,maximum:100000},min_reads:{type:'integer',minimum:0,maximum:1000000},min_hot_candidates:{type:'integer',minimum:0,maximum:100},lock_ttl_minutes:{type:'integer',minimum:0,maximum:1440},limit:{type:'integer',minimum:1,maximum:100}},['op']),annotations:{readOnlyHint:true,openWorldHint:false}}
];
export const readonlyToolCatalog=[
  {name:'bernard_mem_memory',description:'个人共享记忆（只读）。先topics阅读标签介绍，search元数据，再read正文；entity可选knowledge、matter、tool；revisions查询知识修订历史。本接入只读，不支持写入、删除或整理。',inputSchema:object({
    op:{enum:[...READ_ONLY_MEMORY_OPS]},entity:{enum:['knowledge','matter','tool']},id:str,query:str,topics:{...array,maxItems:20},expression:str,offset:integer,kind:{enum:['knowledge','notebook']},status:{enum:['pending','processing','paused','blocked','completed','cancelled','failed']},file:str
  },['op']),annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}}
];
export function toolCatalogForMode(mode:AccessMode='read-write'){return mode==='read-only'?readonlyToolCatalog:toolCatalog;}
export function validate(schema:Schema,value:unknown,label='arguments'):void {
  if(value===null||value===undefined)failure('MEMORY_INVALID_ARGUMENTS',label+'不能为空。',{field:label});
  if(schema.enum&&!schema.enum.includes(value))failure('MEMORY_INVALID_ARGUMENTS',label+'取值无效。',{field:label});
  if(schema.type==='object'){
    if(typeof value!=='object'||Array.isArray(value))failure('MEMORY_INVALID_ARGUMENTS',label+'必须是对象。');
    const input=value as Record<string,unknown>,properties=schema.properties||{};
    if(schema.required?.some(key=>input[key]===undefined)||schema.additionalProperties===false&&Object.keys(input).some(key=>!Object.hasOwn(properties,key)))failure('MEMORY_INVALID_ARGUMENTS',label+'字段不符合工具契约。');
    for(const [key,item] of Object.entries(input))if(properties[key])validate(properties[key],item,label+'.'+key);
  }else if(schema.type==='array'){
    if(!Array.isArray(value)||value.length>(schema.maxItems??Infinity))failure('MEMORY_INVALID_ARGUMENTS',label+'必须是有效数组。');
    for(const item of value)validate(schema.items||{},item,label+'[]');
  }else if(schema.type==='string'&&(typeof value!=='string'||value.length>3*1024*1024)||schema.type==='boolean'&&typeof value!=='boolean'||schema.type==='integer'&&(!Number.isSafeInteger(value)||Number(value)<(schema.minimum??0)||Number(value)>(schema.maximum??Number.MAX_SAFE_INTEGER)))failure('MEMORY_INVALID_ARGUMENTS',label+'类型或范围无效。');
}
export function dispatch(store:MemoryStore,toolName:string,input:Record<string,unknown>,context:AccessContext={}):unknown {
  const readOnly=store.readOnly||context.mode==='read-only';
  const definition=toolCatalog.find(tool=>tool.name===toolName);if(!definition)failure('MEMORY_UNKNOWN_TOOL','未知记忆工具。');
  const args=Object.fromEntries(Object.entries(input).filter(([,value])=>value!==null));validate(definition.inputSchema,args);
  const p=args as Record<string,any>,entity=p.entity||'knowledge',started=performance.now();let response:any;
  const event={actor:context.actor||'system' as const,client:context.client,session:context.session,turn:context.turn,object_id:p.id||p.topic,entity};
  const observe=(value:Record<string,unknown>)=>{try{return store.recordEvent({...event,...value,operation:String(value.operation),duration_ms:performance.now()-started});}catch(error){return {recorded:false,reason:(error as {code?:string}).code||'observation_write_failed'};}};
  try{
    context.signal?.throwIfAborted();
    if(toolName==='bernard_mem_context'){
      if(context.mode==='read-only')failure('MEMORY_READ_ONLY','当前只读模式不开放上下文观测工具。');
      if(p.op==='status')return {api_version:API_VERSION,memory_root:store.root,read_only:readOnly,context_manager:'host-native'};
      if(p.op==='stats')return store.usageStats();
      if(p.op==='audit')return store.auditKnowledge({kind:p.kind,min_body_chars:p.min_body_chars,min_topics:p.min_topics,limit:p.limit});
      if(p.op==='consolidation_check')return store.consolidationCheck({kind:p.kind,min_body_chars:p.min_body_chars,min_topics:p.min_topics,min_days:p.min_days,min_writes:p.min_writes,min_reads:p.min_reads,min_hot_candidates:p.min_hot_candidates,lock_ttl_minutes:p.lock_ttl_minutes,limit:p.limit});
      if(p.op==='consolidation_plan')return store.consolidationPlan({kind:p.kind,min_body_chars:p.min_body_chars,min_topics:p.min_topics,min_days:p.min_days,min_writes:p.min_writes,min_reads:p.min_reads,min_hot_candidates:p.min_hot_candidates,lock_ttl_minutes:p.lock_ttl_minutes,limit:p.limit});
      return store.listEvents(p.offset,{operation:p.operation,actor:p.actor,client:p.client,object_id:p.id});
    }
    if(readOnly&&!(READ_ONLY_MEMORY_OPS as readonly string[]).includes(String(p.op)))failure('MEMORY_READ_ONLY','当前记忆接入只读。');
    const receipt=p.request_id||context.requestId;
    if(p.op==='topics')response={topics:store.topics()};
    else if(p.op==='save_topic')response=store.saveTopic(p.topic,p.introduction,receipt);
    else if(p.op==='delete_topic'){if(!p.topic)failure('MEMORY_MISSING_FIELDS','delete_topic需要topic。',{field:'topic'});response=store.deleteTopic(p.topic,receipt);}
    else if(p.op==='replace_topic'){if(!p.topic||!Array.isArray(p.topics)||!p.topics.length)failure('MEMORY_MISSING_FIELDS','replace_topic需要topic和非空topics。',{field:!p.topic?'topic':'topics'});response=store.replaceTopic(p.topic,p.topics,receipt);}
    else if(p.op==='receipt'){if(!p.request_id)failure('MEMORY_MISSING_FIELDS','receipt需要request_id。');response=store.receipt(p.request_id);}
    else if(p.op==='mark_consolidation'){
      if(!p.phase)failure('MEMORY_MISSING_FIELDS','mark_consolidation需要phase（start、complete或abort）。',{field:'phase'});
      const marked=store.markConsolidation(p.phase,p.introduction,{actor:context.actor||'system',client:context.client,session:context.session,turn:context.turn},receipt);
      return {...marked,observation:{recorded:true,id:marked.event_id}};
    }
    else if(p.op==='search')response=entity==='matter'?store.searchMatters(p.query,p.topics,p.offset,{expression:p.expression,status:p.status}):entity==='tool'?store.searchAssets(p.query,p.topics,p.offset,p.expression):store.search(p.query,p.topics,p.offset,{expression:p.expression,kind:p.kind});
    else{
      if(!p.id)failure('MEMORY_MISSING_ID',`${p.op}需要id。`,{field:'id'});
      if(p.op==='read'){
        response=entity==='matter'?store.readMatter(p.id,p.offset):entity==='tool'?store.readAsset(p.id,p.file,p.offset):store.read(p.id,p.offset);
        if(context.remote&&entity==='tool'&&!p.file&&response&&typeof response==='object'){const {directory:_dir,...sanitized}=response;response=sanitized;}
      }
      else if(p.op==='revisions'){if(entity!=='knowledge')failure('MEMORY_UNSUPPORTED_OPERATION','仅知识支持修订查询。');response={revisions:store.revisions(p.id).map(row=>({id:row.id,revision:row.revision,updated:row.updated,source_ids:row.source_ids}))};}
      else if(p.op==='restore'){if(entity!=='knowledge'||!p.revision)failure('MEMORY_MISSING_FIELDS','恢复知识需要revision。');response=store.restore(p.id,p.revision,receipt);}
      else if(p.op==='delete'){if(entity==='matter')failure('MEMORY_UNSUPPORTED_OPERATION','事项不支持删除；请通过 remember 将 status 更新为 cancelled。');response=entity==='tool'?store.deleteAsset(p.id,receipt):store.delete(p.id,receipt);}
      else{const missing=['title','introduction','body','topics',...(entity==='matter'?['status']:entity==='tool'?['type','files']:['kind'])].filter(key=>p[key]===undefined||p[key]===''||Array.isArray(p[key])&&!p[key].length);
        if(missing.length)failure('MEMORY_MISSING_FIELDS','remember缺少字段：'+missing.join('、'),{field:missing.join(',')});
        response=entity==='matter'?store.saveMatter({id:p.id,title:p.title,introduction:p.introduction,body:p.body,topics:p.topics,status:p.status,refs:p.refs} as MatterWrite,receipt):entity==='tool'?store.saveAsset({id:p.id,title:p.title,introduction:p.introduction,body:p.body,topics:p.topics,type:p.type,files:p.files,verification:p.verification,refs:p.refs} as AssetWrite,receipt):store.remember({id:p.id,kind:p.kind,title:p.title,introduction:p.introduction,body:p.body,topics:p.topics,source_ids:p.source_ids} as MemoryWrite,receipt);
      }
    }
    const operation=p.op==='read'?'body_returned':p.op==='search'?'metadata_hit':p.op;
    const observation=observe({operation,status:'success',revision:response?.revision,offset:p.offset||0,length:typeof response?.body==='string'?response.body.length:undefined,count:response?.documents?.length});
    return {...response,observation};
  }catch(error){observe({operation:p.op,status:context.signal?.aborted?'cancelled':'error',error_code:(error as {code?:string}).code||'MEMORY_OPERATION_FAILED'});throw error;}
}
