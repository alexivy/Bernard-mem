import {randomUUID} from 'node:crypto';
import type {DocumentKind,MemoryStore,Revision} from './memory.js';
import {page} from './memory.js';
import {failure} from './errors.js';

export type Observation={id?:string;operation:string;actor?:'ai'|'human'|'system';client?:string;session?:string;turn?:string;object_id?:string;entity?:string;revision?:number;offset?:number;length?:number;duration_ms?:number;status?:string;error_code?:string;prompt_hash?:string;prompt_version?:string;event?:string;count?:number};
export type AuditSignal='large_body'|'wide_topics'|'hot_notebook'|'high_churn_growth'|'stale_hot_doc';
export type AuditOptions={kind?:DocumentKind;min_body_chars?:number;min_topics?:number;limit?:number};
export type AuditCandidate={id:string;kind:DocumentKind;title:string;revision:number;updated:number;body_chars:number;topic_count:number;topics:string[];ai_reads:number;recent_reads_30d:number;read_days_30d:number;last_read:number|null;signals:AuditSignal[]};
export type AuditReport={total_documents:number;flagged_count:number;hot_flagged_count:number;thresholds:{min_body_chars:number;min_topics:number};kind?:DocumentKind;documents:AuditCandidate[];truncated:boolean;guidance?:string};
export type ConsolidationOptions=AuditOptions&{min_days?:number;min_writes?:number;min_reads?:number;min_hot_candidates?:number;lock_ttl_minutes?:number};
export type ConsolidationPhase='start'|'complete'|'abort';
export type ConsolidationCheckReport={
  needed:boolean;
  reason:string;
  last_consolidated_at:number|null;
  locked:boolean;
  lock_started_at:number|null;
  gates:{
    time:{passed:boolean;days_since:number|null;min_days:number};
    activity:{passed:boolean;knowledge_writes:number;min_writes:number;knowledge_reads:number;min_reads:number};
    dirty:{passed:boolean;hot_candidates:number;min_hot_candidates:number;total_flagged:number};
  };
  top_candidates:AuditCandidate[];
};
export type ConsolidationPlanCandidate=AuditCandidate&{recommended_actions:string[]};
export type ConsolidationPlanReport={
  check:Omit<ConsolidationCheckReport,'top_candidates'>;
  candidates:ConsolidationPlanCandidate[];
  playbook:string[];
};

const DAY_MS=86400*1000;
const HOT_NOTEBOOK_MIN_READS=4;
const HOT_NOTEBOOK_MIN_DAYS=3;
const HOT_NOTEBOOK_BURST_READS=8;
const STALE_HOT_MIN_READS=5;
const STALE_HOT_MIN_CHARS=4500;
const STALE_HOT_MIN_DAYS=14;
const CHURN_MIN_REVISIONS=3;
const CHURN_MIN_GROWTH=500;
const CHURN_MIN_CHARS=3000;
const AUDIT_SPLIT_GUIDANCE='知识整理建议：优先处理常被读取的文档。单篇偏长或混入其他主题时，保留原 id 聚焦单一主题并把多出的内容拆为新文档互引 ID，同时收紧 topics（建议≤4个）并用 introduction 写清适用范围；常读的 notebook 可按 knowledge 口径提炼写入新文档或并入已有文档，原文档按需精简或经用户同意后删除。执行 delete / delete_topic / replace_topic 前须先说明具体改动并征得用户同意。';
const CONSOLIDATION_PLAYBOOK=[
  '1. 若为定时或独立整理会话，开始前调用 bernard_mem_memory(op:"mark_consolidation", phase:"start") 防并发；取消或中断时标记 phase:"abort"。',
  '2. 每次只处理排在最前的 3-5 篇常读文档；很少被读且不影响检索的旧文档不必折腾。',
  '3. 逐篇读完完整正文（遇 truncated:true 须续读完整），对照标题和简介找出具体问题：混入了其他主题、有过期内容、标签挂太多，或常读 notebook 值得提炼进 knowledge。',
  '4. 用直白具体的语言直接向用户说明准备做什么：准备拆哪篇文档、拆成什么、准备删掉或更新哪段过期内容、怎么精简标签，以及哪些涉及 delete/delete_topic/replace_topic，征得用户同意或建议后再执行下一步（不要使用“体检”“三道门”“病灶”“水位线”等抽象术语）。',
  '5. 按用户同意的范围改完后记录维护 matter，并调用 bernard_mem_memory(op:"mark_consolidation", phase:"complete", introduction:"简述实际改动") 记录本次整理完成时间。'
];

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

export function isHotCandidate(candidate:Pick<AuditCandidate,'ai_reads'|'signals'>):boolean {
  return candidate.ai_reads>=3||candidate.signals.includes('hot_notebook')||candidate.signals.includes('high_churn_growth')||candidate.signals.includes('stale_hot_doc');
}

function hasHighChurnGrowth(lengths:number[]):boolean {
  if(lengths.length<CHURN_MIN_REVISIONS)return false;
  const recent=lengths.slice(-3);
  return recent[2]>recent[1]&&recent[1]>recent[0]&&(recent[2]-recent[0])>=CHURN_MIN_GROWTH&&recent[2]>=CHURN_MIN_CHARS;
}

function recommendedActionsFor(candidate:AuditCandidate):string[] {
  const actions:string[]=[];
  if(candidate.signals.includes('high_churn_growth'))actions.push('近期多次修改且篇幅持续增长：检查是否把无关主题塞进了同一篇，把多出来的主题拆成独立文档并互引 ID。');
  if(candidate.signals.includes('hot_notebook'))actions.push('这篇 notebook 经常被读取：评估是否提炼成简洁的 knowledge（新建或并入已有文档），原文档按需精简保留背景，或征得用户同意后删除。');
  if(candidate.signals.includes('stale_hot_doc'))actions.push('常读且较久未更新的长文档：通读检查并直接删除或替换过期内容（旧版本会留在 revisions 中）。');
  else if(candidate.signals.includes('large_body'))actions.push('篇幅偏长：删掉一次性排查过程、过期状态或大段静态配置，或按主题拆短。');
  if(candidate.signals.includes('wide_topics'))actions.push(`挂了 ${candidate.topic_count} 个 Topic：只保留 2-4 个核心标签，细节写进 introduction（少数全局边界文档除外）。`);
  return actions;
}

export function auditKnowledge(store:MemoryStore,options:AuditOptions={}):AuditReport {
  if(options.kind!==undefined&&!['knowledge','notebook'].includes(options.kind))failure('MEMORY_KIND_INVALID','知识分层无效。');
  const minBodyChars=page(options.min_body_chars??4000,1000000),minTopics=page(options.min_topics??6,100),limit=page(options.limit??20,100);
  if(!limit)failure('MEMORY_PAGINATION_INVALID','limit必须大于零。');
  const now=Date.now(),cutoff30d=now-30*DAY_MS;
  const readStats=new Map<string,{reads:number;last_read:number;recent_reads:number;recent_days:Set<string>}>();
  if(store.table('memory_events')){
    for(const row of store.db.prepare(`SELECT at,json_extract(data,'$.object_id') AS id FROM memory_events WHERE operation='body_returned' AND actor='ai' AND json_extract(data,'$.entity')='knowledge' AND json_extract(data,'$.status')='success'`).all()){
      if(typeof row.id!=='string')continue;
      const at=Number(row.at)||0;
      let stat=readStats.get(row.id);
      if(!stat){stat={reads:0,last_read:0,recent_reads:0,recent_days:new Set<string>()};readStats.set(row.id,stat);}
      stat.reads++;
      if(at>stat.last_read)stat.last_read=at;
      if(at>=cutoff30d){stat.recent_reads++;stat.recent_days.add(new Date(at).toISOString().slice(0,10));}
    }
  }
  const revLengths=new Map<string,number[]>();
  if(store.table('revisions')){
    for(const row of store.db.prepare(`SELECT id,length(coalesce(json_extract(data,'$.body'),'')) AS body_len FROM revisions ORDER BY id,revision`).all()){
      if(typeof row.id!=='string')continue;
      let list=revLengths.get(row.id);
      if(!list){list=[];revLengths.set(row.id,list);}
      list.push(Number(row.body_len)||0);
    }
  }
  const rows=store.table('memories')?(options.kind?store.db.prepare("SELECT data FROM memories WHERE json_extract(data,'$.kind')=?").all(options.kind):store.db.prepare('SELECT data FROM memories').all()):[];
  const flagged:AuditCandidate[]=[];
  for(const row of rows){
    const doc=JSON.parse(String(row.data)) as Revision;
    const bodyChars=typeof doc.body==='string'?doc.body.length:0,topics=Array.isArray(doc.topics)?doc.topics:[];
    const stat=readStats.get(doc.id);
    const totalReads=stat?.reads??0,recentReads=stat?.recent_reads??0,readDays=stat?.recent_days.size??0;
    const updated=Number(doc.updated)||0;
    const signals:AuditSignal[]=[];
    if(minBodyChars>0&&bodyChars>=minBodyChars)signals.push('large_body');
    if(minTopics>0&&topics.length>=minTopics)signals.push('wide_topics');
    if(doc.kind==='notebook'&&recentReads>=HOT_NOTEBOOK_MIN_READS&&(readDays>=HOT_NOTEBOOK_MIN_DAYS||recentReads>=HOT_NOTEBOOK_BURST_READS))signals.push('hot_notebook');
    if(hasHighChurnGrowth(revLengths.get(doc.id)||[]))signals.push('high_churn_growth');
    if(totalReads>=STALE_HOT_MIN_READS&&bodyChars>=STALE_HOT_MIN_CHARS&&updated>0&&(now-updated)>=STALE_HOT_MIN_DAYS*DAY_MS)signals.push('stale_hot_doc');
    if((minBodyChars===0&&minTopics===0)||signals.length>0){
      flagged.push({id:doc.id,kind:doc.kind,title:doc.title,revision:doc.revision,updated,body_chars:bodyChars,topic_count:topics.length,topics,ai_reads:totalReads,recent_reads_30d:recentReads,read_days_30d:readDays,last_read:stat?.last_read??null,signals});
    }
  }
  flagged.sort((a,b)=>{
    const hotDiff=Number(isHotCandidate(b))-Number(isHotCandidate(a));
    if(hotDiff)return hotDiff;
    if(isHotCandidate(a)){
      return (b.ai_reads-a.ai_reads)||(b.signals.length-a.signals.length)||(b.body_chars-a.body_chars)||(b.topic_count-a.topic_count)||a.id.localeCompare(b.id);
    }
    return (b.signals.length-a.signals.length)||(b.body_chars-a.body_chars)||(b.topic_count-a.topic_count)||(b.ai_reads-a.ai_reads)||a.id.localeCompare(b.id);
  });
  const hotFlaggedCount=flagged.filter(isHotCandidate).length;
  return {total_documents:rows.length,flagged_count:flagged.length,hot_flagged_count:hotFlaggedCount,thresholds:{min_body_chars:minBodyChars,min_topics:minTopics},...(options.kind?{kind:options.kind}:{}),documents:flagged.slice(0,limit),truncated:flagged.length>limit,...(flagged.length?{guidance:AUDIT_SPLIT_GUIDANCE}:{})};
}

export function consolidationCheck(store:MemoryStore,options:ConsolidationOptions={}):ConsolidationCheckReport {
  const minDays=page(options.min_days??7,3650);
  const minWrites=page(options.min_writes??8,100000);
  const minReads=page(options.min_reads??50,1000000);
  const minHot=page(options.min_hot_candidates??1,100);
  const lockTtlMinutes=page(options.lock_ttl_minutes??60,1440);
  const limit=page(options.limit??5,100);
  if(!limit)failure('MEMORY_PAGINATION_INVALID','limit必须大于零。');
  const now=Date.now();
  const latestOp=(op:string):number|null=>{
    if(!store.table('memory_events'))return null;
    const row=store.db.prepare(`SELECT max(at) AS at FROM memory_events WHERE operation=? AND json_extract(data,'$.status')='success'`).get(op);
    return row&&row.at!==null&&row.at!==undefined?Number(row.at):null;
  };
  const lastCompleted=latestOp('consolidation_completed');
  const lastStarted=latestOp('consolidation_started');
  const lastAborted=latestOp('consolidation_aborted');
  const lockTtlMs=lockTtlMinutes*60*1000;
  const locked=lastStarted!==null&&(lastCompleted===null||lastStarted>lastCompleted)&&(lastAborted===null||lastStarted>lastAborted)&&(now-lastStarted)<lockTtlMs;
  const since=lastCompleted??0;
  let knowledgeWrites=0,knowledgeReads=0;
  if(store.table('memory_events')){
    const w=store.db.prepare(`SELECT count(*) AS n FROM memory_events WHERE at>? AND operation='remember' AND json_extract(data,'$.entity')='knowledge' AND json_extract(data,'$.status')='success'`).get(since);
    const r=store.db.prepare(`SELECT count(*) AS n FROM memory_events WHERE at>? AND operation='body_returned' AND actor='ai' AND json_extract(data,'$.entity')='knowledge' AND json_extract(data,'$.status')='success'`).get(since);
    knowledgeWrites=Number(w?.n||0);
    knowledgeReads=Number(r?.n||0);
  }
  const audit=auditKnowledge(store,{kind:options.kind,min_body_chars:options.min_body_chars,min_topics:options.min_topics,limit:100});
  const daysSince=lastCompleted===null?null:Number(((now-lastCompleted)/DAY_MS).toFixed(2));
  const timePassed=lastCompleted===null||(now-lastCompleted)>=minDays*DAY_MS;
  const activityPassed=knowledgeWrites>=minWrites||knowledgeReads>=minReads;
  const dirtyPassed=audit.hot_flagged_count>=minHot;
  const needed=!locked&&timePassed&&activityPassed&&dirtyPassed;
  let reason:string;
  if(locked)reason=`当前已有正在进行的整理任务（${lockTtlMinutes} 分钟内），跳过本次检查。`;
  else if(!timePassed)reason=`距离上次整理才过 ${daysSince} 天（间隔要求 ${minDays} 天），暂不需要整理。`;
  else if(!activityPassed)reason=`上次整理后仅写入知识 ${knowledgeWrites} 次（要求 ≥${minWrites}）、读取 ${knowledgeReads} 次（要求 ≥${minReads}），变动不多，暂不需要整理。`;
  else if(!dirtyPassed)reason=`没有发现需要优先整理的常读文档（当前 ${audit.hot_flagged_count} 篇，要求 ≥${minHot} 篇），暂不需要整理。`;
  else reason=`需要整理：发现 ${audit.hot_flagged_count} 篇常读文档待检查（共筛出 ${audit.flagged_count} 篇），建议先查看前 ${Math.min(limit,audit.documents.length)} 篇，直接向用户说明准备拆哪篇、删或改什么过期内容，征得同意后再动手。`;
  return {
    needed,
    reason,
    last_consolidated_at:lastCompleted,
    locked,
    lock_started_at:locked?lastStarted:null,
    gates:{
      time:{passed:timePassed,days_since:daysSince,min_days:minDays},
      activity:{passed:activityPassed,knowledge_writes:knowledgeWrites,min_writes:minWrites,knowledge_reads:knowledgeReads,min_reads:minReads},
      dirty:{passed:dirtyPassed,hot_candidates:audit.hot_flagged_count,min_hot_candidates:minHot,total_flagged:audit.flagged_count}
    },
    top_candidates:audit.documents.slice(0,limit)
  };
}

export function consolidationPlan(store:MemoryStore,options:ConsolidationOptions={}):ConsolidationPlanReport {
  const {top_candidates,...check}=consolidationCheck(store,options);
  return {
    check,
    candidates:top_candidates.map(candidate=>({...candidate,recommended_actions:recommendedActionsFor(candidate)})),
    playbook:CONSOLIDATION_PLAYBOOK
  };
}

export function markConsolidation(
  store:MemoryStore,
  phase:ConsolidationPhase,
  summary:string|undefined,
  meta:{actor?:'ai'|'human'|'system';client?:string;session?:string;turn?:string},
  receipt?:string
){
  store.writable();
  if(!['start','complete','abort'].includes(phase))failure('MEMORY_INVALID_ARGUMENTS','phase 必须为 start、complete 或 abort。',{field:'phase'});
  const cleanSummary=typeof summary==='string'&&summary.trim()?summary.trim().slice(0,500):undefined;
  const operation=phase==='start'?'consolidation_started':phase==='complete'?'consolidation_completed':'consolidation_aborted';
  return store.transact(receipt,{op:'mark_consolidation',phase,summary:cleanSummary??null},()=>{
    const recordedAt=Date.now();
    const eventId=randomUUID();
    const data:Record<string,string|number>={
      operation,
      actor:meta.actor&&['ai','human','system'].includes(meta.actor)?meta.actor:'system',
      entity:'knowledge',
      status:'success'
    };
    if(meta.client)data.client=meta.client.slice(0,512);
    if(meta.session)data.session=meta.session.slice(0,512);
    if(meta.turn)data.turn=meta.turn.slice(0,512);
    if(cleanSummary)data.object_id=cleanSummary;
    store.db.prepare('INSERT OR IGNORE INTO memory_events VALUES(?,?,?,?,?)').run(eventId,recordedAt,operation,String(data.actor),JSON.stringify(data));
    return {phase,operation,recorded_at:recordedAt,...(cleanSummary?{summary:cleanSummary}:{}),event_id:eventId,saved:true};
  });
}
