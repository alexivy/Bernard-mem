import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,realpathSync,existsSync} from 'node:fs';
import {join,relative,isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';
import {failure} from './errors.js';
import {ownedPath} from './tool-paths.js';
import {topicPattern,compileTopicExpression} from './query.js';
import {saveMatter,searchMatters,readMatter,type MatterWrite} from './matters.js';
import {saveAsset,searchAssets,readAsset,deleteAsset,type AssetWrite} from './assets.js';
import {recordEvent,listEvents,usageStats,auditKnowledge,consolidationCheck,consolidationPlan,markConsolidation,type Observation,type AuditOptions,type ConsolidationOptions,type ConsolidationPhase} from './observation.js';
export type DocumentKind='knowledge'|'notebook';
export type MemoryTopic={name:string;introduction:string|null};
export type MemoryWrite={id:string;kind:DocumentKind;title:string;topics:string[];introduction:string;body:string;source_ids?:string[]};
export type Revision=Omit<MemoryWrite,'source_ids'>&{source_ids:string[];revision:number;updated:number};
export type SourceReference={session_file?:string;entry_id?:string;tool_name?:string;tool_call_id?:string};
export type OpenOptions={mode?:'read-only'|'read-write';create?:boolean};
export type SearchOptions={kind?:DocumentKind;expression?:string;limit?:number};
export const KNOWLEDGE_BODY_MAX_CHARS=8000;
export const KNOWLEDGE_BODY_SOFT_CHARS=4500;
export const NOTEBOOK_BODY_SOFT_CHARS=6000;
export const NOTEBOOK_APPEND_MIN_OLD_CHARS=1500;
export const NOTEBOOK_APPEND_MIN_GROWTH_CHARS=100;
export const DOCUMENT_TOPICS_SOFT_MAX=5;
export const MATTER_BODY_MAX_CHARS=80000;
export function topicCountWarning(topicCount:number){
  if(topicCount<DOCUMENT_TOPICS_SOFT_MAX)return undefined;
  return `当前挂载了${topicCount}个Topic（建议≤${DOCUMENT_TOPICS_SOFT_MAX-1}个粗路由核心标签）；请核对是否职责过杂需要按职责拆条，或收紧为粗路由Topic并用introduction承接细路由（极少数全局横切红线除外）。`;
}
export function isSuspectedAppend(oldBody:string,newBody:string):boolean {
  const oldTrim=oldBody.trim(),newTrim=newBody.trim();
  const growth=newTrim.length-oldTrim.length;
  if(oldTrim.length<NOTEBOOK_APPEND_MIN_OLD_CHARS||growth<NOTEBOOK_APPEND_MIN_GROWTH_CHARS)return false;
  if(newTrim.startsWith(oldTrim))return true;
  const oldLines=oldTrim.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  if(oldLines.length<5)return false;
  const counts=new Map<string,number>();
  for(const line of newTrim.split(/\r?\n/)){const t=line.trim();if(t)counts.set(t,(counts.get(t)||0)+1);}
  let kept=0;
  for(const line of oldLines){const n=counts.get(line)||0;if(n>0){kept++;counts.set(line,n-1);}}
  return kept/oldLines.length>=0.9&&growth>=Math.max(NOTEBOOK_APPEND_MIN_GROWTH_CHARS,Math.floor(oldTrim.length*0.08));
}
export function bodySizeWarning(kind:DocumentKind,chars:number,oldBody?:string,newBody?:string){
  if(kind==='knowledge'){
    if(chars<=KNOWLEDGE_BODY_SOFT_CHARS)return undefined;
    return `knowledge正文已达${chars}字符（建议≤${KNOWLEDGE_BODY_SOFT_CHARS}，硬上限${KNOWLEDGE_BODY_MAX_CHARS}）；请优先删除已被覆盖的旧段（历史已由revisions保留）、移出一次性验收流水，或按职责拆分为独立短条目并互引ID，禁止继续在末尾追加。`;
  }
  const appended=typeof oldBody==='string'&&typeof newBody==='string'&&isSuspectedAppend(oldBody,newBody);
  const large=chars>NOTEBOOK_BODY_SOFT_CHARS;
  if(!appended&&!large)return undefined;
  const growth=appended?newBody!.trim().length-oldBody!.trim().length:0;
  if(appended&&large)return `notebook正文已达${chars}字符（建议≤${NOTEBOOK_BODY_SOFT_CHARS}），且本次更新疑似仅在末尾追加（较旧版净增${growth}字符、原内容几乎未修订）；请优先直接替换/删除已被覆盖的旧段（历史已由revisions保留）或按职责拆分，禁止只追加不更新。`;
  if(appended)return `检测到对已有notebook（当前${chars}字符）的更新疑似仅在末尾追加（较旧版净增${growth}字符、原内容几乎未修订）；请核对旧内容并直接替换/删除已过时段落（历史已由revisions保留），避免无底线追加。`;
  return `notebook正文已达${chars}字符（建议≤${NOTEBOOK_BODY_SOFT_CHARS}，无字符硬上限，仅受1MiB序列化上限约束）；请确认仅保留当前有效信息、勿混入一次性验收流水或大段静态数据，更新已有内容时请直接修订旧段而非末尾追加。`;
}
export function paginationMeta(totalChars:number,offset:number,sliceLength:number){
  const next=offset+sliceLength<totalChars?offset+sliceLength:null;
  if(next===null)return {next_offset:null as number|null};
  const remaining=totalChars-next;
  return {next_offset:next,truncated:true as const,remaining_chars:remaining,warning:`正文已截断（剩余${remaining}字符未返回），必须传offset=${next}续读完整后再决策或更新。`};
}
export const sha=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function within(root:string,target:string){const path=relative(root,target);return path!=='..'&&!path.startsWith('../')&&!isAbsolute(path);}
export function text(value:unknown,field:string,limit:number){
  if(typeof value!=='string'||!value.trim())failure('MEMORY_MISSING_FIELDS',`${field}不得为空。`,{field});
  if(value.length>limit)failure('MEMORY_FIELD_TOO_LONG',`${field}长度${value.length}超过上限${limit}字符。`,{field,actual:value.length,expected:limit});
  return value;
}
export function documentId(id:unknown):asserts id is string {if(typeof id!=='string'||!/^[a-z0-9][a-z0-9_-]{0,79}$/.test(id))failure('MEMORY_ID_INVALID','知识ID只能含小写字母、数字、连字符和下划线。');}
export function page(value:unknown=0,max=Number.MAX_SAFE_INTEGER){if(!Number.isSafeInteger(value)||Number(value)<0||Number(value)>max)failure('MEMORY_PAGINATION_INVALID','分页参数无效。');return Number(value);}
export function checkedPath(root:string,filename:string){
  const target=ownedPath(root,root,filename);
  if(!target)failure('MEMORY_PATH_INVALID','目标路径越界或经过符号链接。');
  return target;
}
export class MemoryStore {
  readonly db:DatabaseSync;
  readonly root:string;
  readonly readOnly:boolean;
  static open(root:string,options:OpenOptions={}){return new MemoryStore(root,options);}
  constructor(root:string,options:OpenOptions={}){
    if(!isAbsolute(root))failure('MEMORY_ROOT_INVALID','记忆根必须是显式绝对路径。');
    this.readOnly=options.mode==='read-only';
    if(!existsSync(root)){if(this.readOnly||options.create===false)failure('MEMORY_NOT_INITIALIZED','记忆根尚未初始化。');mkdirSync(root,{recursive:true,mode:0o700});}
    this.root=realpathSync(root);
    const filename=join(this.root,'memory.sqlite');
    if(!existsSync(filename)&&(this.readOnly||options.create===false))failure('MEMORY_NOT_INITIALIZED','记忆库尚未初始化。');
    this.db=new DatabaseSync(filename,{readOnly:this.readOnly});
    this.db.exec('PRAGMA busy_timeout=5000');
    this.db.function('bernard_lower',{deterministic:true},value=>String(value??'').toLowerCase());
    if(this.readOnly)return;
    this.db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY,session TEXT,role TEXT,text TEXT,created INTEGER,valid INTEGER);
      CREATE TABLE IF NOT EXISTS source_refs(id TEXT PRIMARY KEY,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS memories(id TEXT PRIMARY KEY,revision INTEGER NOT NULL,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS memory_topics(name TEXT PRIMARY KEY,introduction TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS revisions(id TEXT,revision INTEGER,data TEXT NOT NULL,PRIMARY KEY(id,revision));
      CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY,response TEXT);
      CREATE TABLE IF NOT EXISTS request_payloads(id TEXT PRIMARY KEY,hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS metrics(id INTEGER PRIMARY KEY,data TEXT);
      CREATE TABLE IF NOT EXISTS matters(id TEXT PRIMARY KEY,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS memory_events(id TEXT PRIMARY KEY,at INTEGER NOT NULL,operation TEXT NOT NULL,actor TEXT NOT NULL,data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS memory_events_at ON memory_events(at);
    `);
  }
  writable(){if(this.readOnly)failure('MEMORY_READ_ONLY','当前记忆接入只读。');}
  table(name:string){return !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);}
  transact<T>(receipt:string|undefined,payload:unknown,write:()=>T):T {
    this.writable();
    if(receipt!==undefined)text(receipt,'request_id',512);
    const hash=receipt!==undefined?sha(payload):undefined;
    this.db.exec('BEGIN IMMEDIATE');
    try{
      if(receipt!==undefined){
        const prior=this.db.prepare('SELECT response FROM receipts WHERE id=?').get(receipt);
        if(prior){const known=this.db.prepare('SELECT hash FROM request_payloads WHERE id=?').get(receipt);if(!known||known.hash!==hash)failure('IDEMPOTENCY_CONFLICT','同一请求ID不能用于不同内容。');this.db.exec('COMMIT');return JSON.parse(String(prior.response)) as T;}
      }
      const response=write();
      if(receipt!==undefined){
        this.db.prepare('INSERT INTO receipts VALUES(?,?)').run(receipt,JSON.stringify(response));
        this.db.prepare('INSERT INTO request_payloads VALUES(?,?)').run(receipt,hash!);
      }
      this.db.exec('COMMIT');return response;
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  receipt(id:string){const row=this.db.prepare('SELECT response FROM receipts WHERE id=?').get(id);return row?{found:true,response:JSON.parse(String(row.response))}:{found:false};}
  source(session:string,role:string,content:string,timestamp:number,valid=true,reference:SourceReference={}){
    this.writable();const id=sha([session,role,content,timestamp]);
    this.db.prepare('INSERT OR IGNORE INTO sources VALUES(?,?,?,?,?,?)').run(id,session,role,'',timestamp,Number(valid));
    const metadata={id,session,role,created:timestamp,valid:Number(valid),fingerprint:sha(content),...reference};
    this.db.prepare('INSERT INTO source_refs VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(id,JSON.stringify(metadata));return id;
  }
  sourceMetadata(id:string){const source=this.db.prepare('SELECT id,session,role,created,valid FROM sources WHERE id=?').get(id);if(!source)failure('MEMORY_SOURCE_NOT_FOUND','来源不存在。');
    const row=this.table('source_refs')?this.db.prepare('SELECT data FROM source_refs WHERE id=?').get(id):undefined;return row?JSON.parse(String(row.data)):source;}
  topics():MemoryTopic[]{
    const definitions=new Map<string,string>();if(this.table('memory_topics'))for(const row of this.db.prepare('SELECT name,introduction FROM memory_topics ORDER BY name').all())definitions.set(String(row.name),String(row.introduction));
    const names=new Set(definitions.keys());for(const table of ['memories','matters','assets'])if(this.table(table))for(const row of this.db.prepare(`SELECT DISTINCT topic.value AS name FROM ${table} AS m,json_each(m.data,'$.topics') AS topic WHERE topic.type='text'`).all())names.add(String(row.name));
    return [...names].sort().map(name=>({name,introduction:definitions.get(name)??null}));
  }
  saveTopic(name:string,introduction:string,receipt?:string){this.writable();if(typeof name!=='string'||name.length>200||!topicPattern.test(name))failure('MEMORY_TOPIC_INVALID','Topic名称必须形如system#bernard且最多200字符。',{field:'topic'});
    if(typeof introduction!=='string'||!introduction.trim()||/[\r\n]/.test(introduction)||introduction.trim().length>600)failure('MEMORY_TOPIC_INTRODUCTION_REQUIRED','Topic介绍必须是非空单行，最多600字符。',{field:'introduction'});
    const value=introduction.trim();
    return this.transact(receipt,{op:'save_topic',name,introduction:value},()=>{this.db.prepare('INSERT INTO memory_topics VALUES(?,?) ON CONFLICT(name) DO UPDATE SET introduction=excluded.introduction').run(name,value);return {name,introduction:value,saved:true};});}
  topicReferences(name:string){
    const count=(table:string)=>this.table(table)?Number(this.db.prepare(`SELECT count(*) AS n FROM ${table} m WHERE EXISTS (SELECT 1 FROM json_each(m.data,'$.topics') AS topic_match WHERE topic_match.type='text' AND topic_match.value=?)`).get(name)!.n):0;
    const knowledge=count('memories'),matter=count('matters'),tool=count('assets');
    return {knowledge,matter,tool,total:knowledge+matter+tool};
  }
  topicsMentioning(name:string){
    if(!this.table('memory_topics'))return [];
    const escaped=name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const matcher=new RegExp('(^|[^a-z0-9_#-])'+escaped+'(?=$|[^a-z0-9_-])');
    return this.db.prepare('SELECT name,introduction FROM memory_topics WHERE name<>? ORDER BY name').all(name).filter(row=>matcher.test(String(row.introduction||''))).map(row=>String(row.name));
  }
  deleteTopic(name:string,receipt?:string){
    this.writable();if(typeof name!=='string'||name.length>200||!topicPattern.test(name))failure('MEMORY_TOPIC_INVALID','Topic名称必须形如system#bernard且最多200字符。',{field:'topic'});
    return this.transact(receipt,{op:'delete_topic',name},()=>{
      const refs=this.topicReferences(name);
      if(refs.total>0)failure('MEMORY_TOPIC_IN_USE',`Topic ${name} 仍被引用（知识 ${refs.knowledge}、事项 ${refs.matter}、工具 ${refs.tool}），不能直接删除；请先用 replace_topic 迁移或修改相关记录。`,{field:'topic',actual:refs.total,expected:0,recovery:'先调用 replace_topic 迁移引用，或修改相关记录移除该 Topic 后再删除。'});
      const existing=this.table('memory_topics')?this.db.prepare('SELECT 1 FROM memory_topics WHERE name=?').get(name):undefined;
      if(!existing)failure('MEMORY_NOT_FOUND','Topic 不存在。',{field:'topic'});
      this.db.prepare('DELETE FROM memory_topics WHERE name=?').run(name);
      const mentioned=this.topicsMentioning(name);
      return {name,deleted:true,...(mentioned.length?{mentioned_in_topics:mentioned}:{})};
    });
  }
  replaceTopic(oldName:string,targets:string[],receipt?:string){
    this.writable();
    if(typeof oldName!=='string'||oldName.length>200||!topicPattern.test(oldName))failure('MEMORY_TOPIC_INVALID','旧 Topic 名称必须形如system#bernard且最多200字符。',{field:'topic'});
    if(!Array.isArray(targets)||!targets.length||targets.length>20||targets.some(topic=>typeof topic!=='string'||topic.length>200||!topicPattern.test(topic)))failure('MEMORY_TOPIC_INVALID','目标 topics 必须为 1-20 个有效标签。',{field:'topics'});
    const replacements=[...new Set(targets)].sort();
    if(replacements.includes(oldName))failure('MEMORY_TOPIC_INVALID','目标 topics 不能包含待替换的旧 Topic 本身。',{field:'topics'});
    return this.transact(receipt,{op:'replace_topic',name:oldName,topics:replacements},()=>{
      const lookup=this.db.prepare("SELECT introduction FROM memory_topics WHERE name=? AND length(trim(introduction))>0");
      const missing=replacements.filter(topic=>!lookup.get(topic));
      if(missing.length)failure('MEMORY_TOPIC_INTRODUCTION_REQUIRED','目标 Topic 缺少介绍：'+missing.join('、')+'。先用save_topic填写介绍，再执行replace_topic。',{field:'topics',recovery:'先调用 save_topic 登记目标 Topic 介绍，再执行 replace_topic。'});
      const defined=this.table('memory_topics')&&!!this.db.prepare('SELECT 1 FROM memory_topics WHERE name=?').get(oldName);
      const fetch=(table:string)=>this.table(table)?this.db.prepare(`SELECT id,data FROM ${table} m WHERE EXISTS (SELECT 1 FROM json_each(m.data,'$.topics') AS topic_match WHERE topic_match.type='text' AND topic_match.value=?) ORDER BY id`).all(oldName):[];
      const memRows=fetch('memories'),matterRows=fetch('matters'),assetRows=fetch('assets');
      if(!defined&&!memRows.length&&!matterRows.length&&!assetRows.length)failure('MEMORY_NOT_FOUND','旧 Topic 不存在且无任何引用。',{field:'topic'});
      const rewrite=(topics:unknown,id:string)=>{
        const list=Array.isArray(topics)?topics.filter((t):t is string=>typeof t==='string'):[];
        const next=[...new Set(list.flatMap(topic=>topic===oldName?replacements:[topic]))].sort();
        if(next.length>20)failure('MEMORY_TOPIC_INVALID',`记录 ${id} 替换后 Topic 数量（${next.length}）超过上限 20。`,{field:'topics',actual:next.length,expected:20});
        return next;
      };
      const now=Date.now();
      for(const row of memRows){
        const doc=JSON.parse(String(row.data)) as Revision;
        const next=this.nextRevision(doc.id);
        const value:Revision={...doc,topics:rewrite(doc.topics,doc.id),revision:next,updated:now};
        const data=JSON.stringify(value);
        if(Buffer.byteLength(data)>1024*1024)failure('MEMORY_RECORD_TOO_LARGE','单条记忆序列化总大小超过1MiB读取上限。');
        this.db.prepare('UPDATE memories SET revision=?,data=? WHERE id=?').run(next,data,doc.id);
        this.db.prepare('INSERT INTO revisions VALUES(?,?,?)').run(doc.id,next,data);
      }
      for(const row of matterRows){
        const doc=JSON.parse(String(row.data));
        const value={...doc,topics:rewrite(doc.topics,String(row.id)),revision:Number(doc.revision||0)+1,updated:now};
        this.db.prepare('UPDATE matters SET data=? WHERE id=?').run(JSON.stringify(value),String(row.id));
      }
      for(const row of assetRows){
        const doc=JSON.parse(String(row.data));
        const value={...doc,topics:rewrite(doc.topics,String(row.id)),revision:Number(doc.revision||0)+1,updated:now};
        this.db.prepare('UPDATE assets SET data=? WHERE id=?').run(JSON.stringify(value),String(row.id));
      }
      if(defined)this.db.prepare('DELETE FROM memory_topics WHERE name=?').run(oldName);
      const mentioned=this.topicsMentioning(oldName);
      return {from:oldName,to:replacements,replaced:true,removed_definition:defined,updated:{knowledge:memRows.length,matter:matterRows.length,tool:assetRows.length},...(mentioned.length?{mentioned_in_topics:mentioned}:{})};
    });
  }
  nextRevision(id:string){
    const current=Number(this.db.prepare('SELECT revision FROM memories WHERE id=?').get(id)?.revision||0);
    const maxRev=this.table('revisions')?Number(this.db.prepare('SELECT coalesce(max(revision),0) AS n FROM revisions WHERE id=?').get(id)?.n||0):0;
    return Math.max(current,maxRev)+1;
  }
  checkDocument(input:{id:string;title:string;introduction:string;body:string;topics:string[]},bodyLimit:number|null=MATTER_BODY_MAX_CHARS,bodyRecovery?:string){
    documentId(input.id);text(input.title,'title',200);text(input.introduction,'introduction',600);
    if(typeof input.body!=='string'||!input.body.trim())failure('MEMORY_MISSING_FIELDS','body不得为空。',{field:'body'});
    if(bodyLimit!==null&&input.body.length>bodyLimit)failure('MEMORY_FIELD_TOO_LONG',`body长度${input.body.length}超过上限${bodyLimit}字符。`,{field:'body',actual:input.body.length,expected:bodyLimit,...(bodyRecovery?{recovery:bodyRecovery}:{})});
    if(/[\r\n]/.test(input.introduction))failure('MEMORY_METADATA_FORMAT','introduction必须为单行，不能包含换行。',{field:'introduction'});
    if(!Array.isArray(input.topics)||!input.topics.length||input.topics.length>20||input.topics.some(topic=>typeof topic!=='string'||topic.length>200||!topicPattern.test(topic)))failure('MEMORY_TOPIC_INVALID','Topic必须形如system#bernard。');
    const lookup=this.db.prepare("SELECT introduction FROM memory_topics WHERE name=? AND length(trim(introduction))>0");
    const missing=input.topics.filter(topic=>!lookup.get(topic));
    if(missing.length)failure('MEMORY_TOPIC_INTRODUCTION_REQUIRED','Topic缺少介绍：'+missing.join('、')+'。先用save_topic填写介绍，再写知识。',{field:'topics',recovery:'先调用topics阅读已有标签介绍，再用save_topic填写缺失介绍。'});
  }
  search(query='',topics:string[]=[],offset=0,options:SearchOptions={}){
    const expression=options.expression||topics.map(topic=>{if(!topicPattern.test(topic))failure('MEMORY_TOPIC_INVALID','查询Topic格式无效。');return topic;}).join(' & ');
    const compiled=compileTopicExpression(expression),words=textQuery(query),where=[compiled.sql,...words.map(()=>"instr(bernard_lower(m.id || ' ' || json_extract(m.data,'$.title') || ' ' || json_extract(m.data,'$.introduction') || ' ' || json_extract(m.data,'$.topics')),?)>0")];
    const params:(string|number)[]=[...compiled.params,...words];
    if(options.kind){if(!['knowledge','notebook'].includes(options.kind))failure('MEMORY_KIND_INVALID','知识分层无效。');where.push("json_extract(m.data,'$.kind')=?");params.push(options.kind);}
    const clause=where.join(' AND '),total=Number(this.db.prepare(`SELECT count(*) AS n FROM memories m WHERE ${clause}`).get(...params)!.n),start=page(offset),limit=page(options.limit??20,100);
    if(!limit)failure('MEMORY_PAGINATION_INVALID','limit必须大于零。');
    const rows=this.db.prepare(`SELECT data FROM memories m WHERE ${clause} ORDER BY CASE json_extract(data,'$.kind') WHEN 'knowledge' THEN 0 ELSE 1 END,id LIMIT ? OFFSET ?`).all(...params,limit,start);
    return {total,documents:rows.map(row=>{const value=JSON.parse(String(row.data));return {id:value.id,kind:value.kind,title:value.title,topics:value.topics,introduction:value.introduction,revision:value.revision,read_only:this.readOnly};}),next_offset:start+limit<total?start+limit:null};
  }
  read(id:string,offset=0,limit=10000){documentId(id);page(offset);if(!page(limit,20000))failure('MEMORY_PAGINATION_INVALID','limit必须大于零。');
    const row=this.db.prepare('SELECT data FROM memories WHERE id=?').get(id);if(!row)failure('MEMORY_NOT_FOUND','知识不存在，请先检索。');const value:Revision=JSON.parse(String(row.data)),body=unicodeSlice(value.body,offset,limit);return {...value,body,...paginationMeta(value.body.length,offset,body.length)};}
  remember(input:MemoryWrite,receipt?:string){
    this.writable();if(!['knowledge','notebook'].includes(input.kind))failure('MEMORY_KIND_INVALID','知识分层无效。');
    this.checkDocument(
      input,
      input.kind==='knowledge'?KNOWLEDGE_BODY_MAX_CHARS:null,
      input.kind==='knowledge'?`请先删除已过时/重复段落（历史已由revisions保留）、移出一次性验证流水或大段静态数据，或按职责拆分为多个≤${KNOWLEDGE_BODY_SOFT_CHARS}字的短条目后互引ID。`:undefined
    );
    return this.transact(receipt,{op:'remember',input},()=>{
      const previous=this.db.prepare('SELECT revision,data FROM memories WHERE id=?').get(input.id),old:Revision|undefined=previous?JSON.parse(String(previous.data)):undefined;
      if(old&&old.kind!==input.kind)failure('MEMORY_KIND_MISMATCH','已有记忆的id不可隐式切换分层（knowledge/notebook）；如需沉淀到另一分层，请结合目标分层已有条目独立写入或修订，原条目按需修订或删除。');
      const value:Revision={...input,topics:[...new Set(input.topics)].sort(),source_ids:[...new Set(input.source_ids??old?.source_ids??[])],revision:this.nextRevision(input.id),updated:Date.now()};
      const data=JSON.stringify(value);if(Buffer.byteLength(data)>1024*1024)failure('MEMORY_RECORD_TOO_LARGE','单条记忆序列化总大小超过1MiB读取上限。');this.db.prepare('INSERT INTO memories VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,data=excluded.data').run(input.id,value.revision,data);
      this.db.prepare('INSERT INTO revisions VALUES(?,?,?)').run(input.id,value.revision,data);
      const bodyWarning=bodySizeWarning(value.kind,value.body.length,old?.body,value.body);
      const topicWarning=topicCountWarning(value.topics.length);
      const warning=[bodyWarning,topicWarning].filter(Boolean).join('\n');
      return {id:value.id,revision:value.revision,saved:true,...(bodyWarning?{body_chars:value.body.length}:{}),...(topicWarning?{topic_count:value.topics.length}:{}),...(warning?{warning}:{})};
    });
  }
  delete(id:string,receipt?:string){
    this.writable();documentId(id);
    return this.transact(receipt,{op:'delete',entity:'knowledge',id},()=>{
      const row=this.db.prepare('SELECT revision,data FROM memories WHERE id=?').get(id);
      if(!row)failure('MEMORY_NOT_FOUND','知识不存在，请先检索。');
      const old:Revision=JSON.parse(String(row.data));
      this.db.prepare('DELETE FROM memories WHERE id=?').run(id);
      return {id,kind:old.kind,revision:old.revision,deleted:true,revisions_preserved:true};
    });
  }
  revisions(id:string):Revision[]{documentId(id);return this.db.prepare('SELECT data FROM revisions WHERE id=? ORDER BY revision').all(id).map(row=>JSON.parse(String(row.data)));}
  restore(id:string,revision:number,receipt?:string){
    this.writable();documentId(id);const row=this.db.prepare('SELECT data FROM revisions WHERE id=? AND revision=?').get(id,revision);if(!row)failure('MEMORY_REVISION_NOT_FOUND','历史版本不存在。');
    const old=JSON.parse(String(row.data)) as Revision;
    return this.transact(receipt,{op:'restore',id,revision},()=>{
      const next=this.nextRevision(id),value={...old,revision:next,updated:Date.now()},data=JSON.stringify(value);
      this.db.prepare('INSERT INTO memories VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,data=excluded.data').run(id,next,data);this.db.prepare('INSERT INTO revisions VALUES(?,?,?)').run(id,next,data);return {id,revision:next,saved:true};
    });
  }
  exportMarkdown(id:string){documentId(id);const row=this.db.prepare('SELECT data FROM memories WHERE id=?').get(id);if(!row)failure('MEMORY_NOT_FOUND','知识不存在，请先检索。');const full:Revision=JSON.parse(String(row.data));
    const content=`---\ntopics: ${full.topics.join('|')}\nintroduction: ${full.introduction}\nrevision: ${full.revision}\nsource_ids: ${JSON.stringify(full.source_ids)}\n---\n\n# ${full.title}\n\n${full.body}\n`;
    return {id:full.id,content};}
  saveMatter(input:MatterWrite,receipt?:string){return saveMatter(this,input,receipt);}
  searchMatters(query='',topics:string[]=[],offset=0,options:{expression?:string;status?:string}={}){return searchMatters(this,query,topics,offset,options);}
  readMatter(id:string,offset=0){return readMatter(this,id,offset);}
  saveAsset(input:AssetWrite,receipt?:string){return saveAsset(this,input,receipt);}
  searchAssets(query='',topics:string[]=[],offset=0,expression=''){return searchAssets(this,query,topics,offset,expression);}
  readAsset(id:string,file?:string,offset=0){return readAsset(this,id,file,offset);}
  deleteAsset(id:string,receipt?:string){return deleteAsset(this,id,receipt);}
  recordEvent(event:Observation){return recordEvent(this,event);}
  listEvents(offset=0,filter:Record<string,string>={}){return listEvents(this,offset,filter);}
  usageStats(){return usageStats(this);}
  auditKnowledge(options:AuditOptions={}){return auditKnowledge(this,options);}
  consolidationCheck(options:ConsolidationOptions={}){return consolidationCheck(this,options);}
  consolidationPlan(options:ConsolidationOptions={}){return consolidationPlan(this,options);}
  markConsolidation(phase:ConsolidationPhase,summary?:string,meta:{actor?:'ai'|'human'|'system';client?:string;session?:string;turn?:string}={},receipt?:string){return markConsolidation(this,phase,summary,meta,receipt);}
  metric(value:unknown){this.writable();this.db.prepare('INSERT INTO metrics(data) VALUES(?)').run(JSON.stringify(value));}
  close(){this.db.close();}
}
export function textQuery(query:string){if(typeof query!=='string'||query.length>1024)failure('MEMORY_QUERY_INVALID','检索关键词过长或无效。');return query.trim().toLowerCase().split(/\s+/).filter(Boolean);}
export function unicodeSlice(content:string,offset:number,limit:number){
  if(offset>0&&/[\uDC00-\uDFFF]/.test(content[offset]||''))failure('MEMORY_PAGINATION_INVALID','offset不能位于字符代理对中间。');
  let end=Math.min(content.length,offset+limit);if(end<content.length&&/[\uDC00-\uDFFF]/.test(content[end]||''))end--;
  if(end<=offset&&offset<content.length)failure('MEMORY_PAGINATION_INVALID','页长度无法容纳一个完整字符，请增加limit。');
  return content.slice(offset,end);
}
