import {randomUUID} from 'node:crypto';
import type {DocumentKind,MemoryStore,Revision} from './memory.js';
import {page} from './memory.js';
import {failure} from './errors.js';
export type Observation={id?:string;operation:string;actor?:'ai'|'human'|'system';client?:string;session?:string;turn?:string;object_id?:string;entity?:string;revision?:number;offset?:number;length?:number;duration_ms?:number;status?:string;error_code?:string;prompt_hash?:string;prompt_version?:string;event?:string;count?:number};
export type AuditOptions={kind?:DocumentKind;min_body_chars?:number;min_topics?:number;limit?:number};
export type AuditCandidate={id:string;kind:DocumentKind;title:string;revision:number;body_chars:number;topic_count:number;topics:string[];ai_reads:number;last_read:number|null;signals:('large_body'|'wide_topics')[]};
export type AuditReport={total_documents:number;flagged_count:number;thresholds:{min_body_chars:number;min_topics:number};kind?:DocumentKind;documents:AuditCandidate[];truncated:boolean;guidance?:string};
const AUDIT_SPLIT_GUIDANCE='膨胀知识拆分：采用「原 id 瘦身保留单一主干 + 溢出主题拆为新 id」，同步收紧各自 topics（粗路由）与 introduction（细路由），不留重复副本；如需删除实体或通过 delete_topic/replace_topic 清理、合并 Topic，先向用户说明影响范围并获得确认。';
export function recordEvent(store:MemoryStore,event:Observation){
  if(store.readOnly)return {recorded:false,reason:'read_only'};
  const id=event.id||randomUUID(),data:Record<string,string|number>={};
  for(const key of ['operation','actor','client','session','turn','object_id','entity','status','error_code','prompt_hash','prompt_version','event'] as const){const value=event[key];if(typeof value==='string')data[key]=value.slice(0,512);}
  for(const key of ['revision','offset','length','duration_ms','count'] as const){const value=event[key];if(typeof value==='number'&&Number.isFinite(value))data[key]=value;}
  data.operation=String(data.operation||'unknown');data.actor=['ai','human','system'].includes(String(data.actor))?String(data.actor):'system';
  const at=Date.now();store.db.prepare('INSERT OR IGNORE INTO memory_events VALUES(?,?,?,?,?)').run(id,at,data.operation,data.actor,JSON.stringify(data));return {recorded:true,id};
}
export function listEvents(store:MemoryStore,offset=0,filter:Record<string,string>={}){
  const start=page(offset);if(!store.table('memory_events'))return {events:[],next_offset:null};const where:string[]=[],params:string[]=[];
  for(const key of ['operation','actor','client','object_id','entity'])if(filter[key]){where.push(['operation','actor'].includes(key)?`${key}=?`:`json_extract(data,'$.${key}')=?`);params.push(filter[key]);}
  const rows=store.db.prepare(`SELECT id,at,data FROM memory_events ${where.length?'WHERE '+where.join(' AND '):''} ORDER BY at DESC,id DESC LIMIT 51 OFFSET ?`).all(...params,start);
  return {events:rows.slice(0,50).map(row=>({id:row.id,at:row.at,...JSON.parse(String(row.data))})),next_offset:rows.length>50?start+50:null};
}
export function usageStats(store:MemoryStore){if(!store.table('memory_events'))return {ai_body_reads:[],operations:[]};
  return {ai_body_reads:store.db.prepare(`SELECT json_extract(data,'$.entity') AS entity,json_extract(data,'$.object_id') AS id,count(*) AS reads,max(at) AS last_read FROM memory_events WHERE operation='body_returned' AND actor='ai' AND json_extract(data,'$.status')='success' GROUP BY json_extract(data,'$.entity'),json_extract(data,'$.object_id') ORDER BY reads DESC,json_extract(data,'$.object_id') LIMIT 100`).all(),operations:store.db.prepare('SELECT operation,actor,count(*) AS count FROM memory_events GROUP BY operation,actor ORDER BY operation,actor').all()};}
export function auditKnowledge(store:MemoryStore,options:AuditOptions={}):AuditReport {
  if(options.kind!==undefined&&!['knowledge','notebook'].includes(options.kind))failure('MEMORY_KIND_INVALID','知识分层无效。');
  const minBodyChars=page(options.min_body_chars??4000,1000000),minTopics=page(options.min_topics??6,100),limit=page(options.limit??20,100);
  if(!limit)failure('MEMORY_PAGINATION_INVALID','limit必须大于零。');
  const reads=new Map<string,{reads:number;last_read:number}>();
  if(store.table('memory_events'))for(const row of store.db.prepare(`SELECT json_extract(data,'$.object_id') AS id,count(*) AS reads,max(at) AS last_read FROM memory_events WHERE operation='body_returned' AND actor='ai' AND json_extract(data,'$.entity')='knowledge' AND json_extract(data,'$.status')='success' GROUP BY json_extract(data,'$.object_id')`).all()){
    if(typeof row.id==='string')reads.set(row.id,{reads:Number(row.reads)||0,last_read:Number(row.last_read)||0});
  }
  const rows=store.table('memories')?(options.kind?store.db.prepare("SELECT data FROM memories WHERE json_extract(data,'$.kind')=?").all(options.kind):store.db.prepare('SELECT data FROM memories').all()):[];
  const flagged:AuditCandidate[]=[];
  for(const row of rows){
    const doc=JSON.parse(String(row.data)) as Revision;
    const bodyChars=typeof doc.body==='string'?doc.body.length:0,topics=Array.isArray(doc.topics)?doc.topics:[];
    const signals:('large_body'|'wide_topics')[]=[];
    if(minBodyChars>0&&bodyChars>=minBodyChars)signals.push('large_body');
    if(minTopics>0&&topics.length>=minTopics)signals.push('wide_topics');
    if((minBodyChars===0&&minTopics===0)||signals.length>0){
      const stat=reads.get(doc.id);
      flagged.push({id:doc.id,kind:doc.kind,title:doc.title,revision:doc.revision,body_chars:bodyChars,topic_count:topics.length,topics,ai_reads:stat?.reads??0,last_read:stat?.last_read??null,signals});
    }
  }
  flagged.sort((a,b)=>(b.signals.length-a.signals.length)||(b.body_chars-a.body_chars)||(b.topic_count-a.topic_count)||(b.ai_reads-a.ai_reads)||a.id.localeCompare(b.id));
  return {total_documents:rows.length,flagged_count:flagged.length,thresholds:{min_body_chars:minBodyChars,min_topics:minTopics},...(options.kind?{kind:options.kind}:{}),documents:flagged.slice(0,limit),truncated:flagged.length>limit,...(flagged.length?{guidance:AUDIT_SPLIT_GUIDANCE}:{})};
}
