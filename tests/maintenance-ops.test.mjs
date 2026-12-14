import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {MemoryStore,dispatch,loadPromptBundle} from '../dist/index.js';

function withStore(fn){
  const work=realpathSync(mkdtempSync(join(tmpdir(),'bernard-maint-')));
  const root=join(work,'mem');
  const store=MemoryStore.open(root,{mode:'read-write',create:true});
  try{return fn(store,root);}
  finally{store.close();rmSync(work,{recursive:true,force:true});}
}

const call=(store,args,ctx={actor:'ai',client:'test'})=>dispatch(store,'bernard_mem_memory',args,ctx);

test('delete knowledge/notebook preserves revisions and supports restore or recreate without pk conflict',()=>{
  withStore(store=>{
    call(store,{op:'save_topic',topic:'work#alpha',introduction:'Alpha 测试主题。'});
    call(store,{op:'remember',entity:'knowledge',kind:'knowledge',id:'doc-1',title:'Doc 1',introduction:'First doc',body:'v1 body',topics:['work#alpha']});
    call(store,{op:'remember',entity:'knowledge',kind:'knowledge',id:'doc-1',title:'Doc 1',introduction:'First doc',body:'v2 body',topics:['work#alpha']});

    const del1=call(store,{op:'delete',entity:'knowledge',id:'doc-1',request_id:'del-doc-1'});
    assert.equal(del1.deleted,true);
    assert.equal(del1.kind,'knowledge');
    assert.equal(del1.revision,2);
    assert.equal(del1.revisions_preserved,true);

    // Idempotent replay with same request_id
    const delReplay=call(store,{op:'delete',entity:'knowledge',id:'doc-1',request_id:'del-doc-1'});
    assert.equal(delReplay.deleted,true);
    assert.equal(delReplay.revision,2);

    // Gone from search/read, but revisions remain
    assert.equal(call(store,{op:'search',entity:'knowledge'}).total,0);
    assert.throws(()=>call(store,{op:'read',entity:'knowledge',id:'doc-1'}),err=>err.code==='MEMORY_NOT_FOUND');
    const revs=call(store,{op:'revisions',entity:'knowledge',id:'doc-1'});
    assert.equal(revs.revisions.length,2);

    // Restore from revision 1 advances to revision 3 (no PK collision)
    const restored=call(store,{op:'restore',entity:'knowledge',id:'doc-1',revision:1});
    assert.equal(restored.revision,3);
    assert.equal(call(store,{op:'read',entity:'knowledge',id:'doc-1'}).body,'v1 body');

    // Delete again and recreate with same id in notebook layer -> revision 4
    call(store,{op:'delete',entity:'knowledge',id:'doc-1'});
    const recreated=call(store,{op:'remember',entity:'knowledge',kind:'notebook',id:'doc-1',title:'Doc 1 Reborn',introduction:'Now notebook',body:'v4 body',topics:['work#alpha']});
    assert.equal(recreated.revision,4);
    assert.equal(call(store,{op:'read',entity:'knowledge',id:'doc-1'}).kind,'notebook');
  });
});

test('delete tool removes index and disk directory safely; matter delete is rejected',()=>{
  withStore((store,root)=>{
    call(store,{op:'save_topic',topic:'work#alpha',introduction:'Alpha 测试主题。'});
    const saved=call(store,{op:'remember',entity:'tool',id:'tool-1',type:'script',title:'Tool 1',introduction:'Script tool',body:'usage',topics:['work#alpha'],files:[{path:'run.sh',content:'#!/bin/sh\necho hi\n',executable:true}]});
    const toolRoot=join(root,'tools','tool-1');
    assert.equal(existsSync(saved.directory),true);
    assert.equal(existsSync(toolRoot),true);

    const del=call(store,{op:'delete',entity:'tool',id:'tool-1',request_id:'del-tool-1'});
    assert.equal(del.deleted,true);
    assert.equal(del.type,'script');
    assert.equal(existsSync(toolRoot),false);
    assert.throws(()=>call(store,{op:'read',entity:'tool',id:'tool-1'}),err=>err.code==='MEMORY_NOT_FOUND');

    // Recreate tool-1 then replay old delete receipt -> must NOT wipe new tool directory
    const recreated=call(store,{op:'remember',entity:'tool',id:'tool-1',type:'script',title:'Tool 1 v2',introduction:'Recreated',body:'usage2',topics:['work#alpha'],files:[{path:'run.sh',content:'#!/bin/sh\necho v2\n',executable:true}]});
    assert.equal(existsSync(recreated.directory),true);
    const replay=call(store,{op:'delete',entity:'tool',id:'tool-1',request_id:'del-tool-1'});
    assert.equal(replay.deleted,true);
    assert.equal(existsSync(recreated.directory),true);
    assert.equal(call(store,{op:'read',entity:'tool',id:'tool-1'}).title,'Tool 1 v2');

    // Matter delete must be refused
    call(store,{op:'remember',entity:'matter',id:'matter-1',title:'M1',introduction:'Matter 1',body:'detail',topics:['work#alpha'],status:'processing'});
    assert.throws(()=>call(store,{op:'delete',entity:'matter',id:'matter-1'}),err=>err.code==='MEMORY_UNSUPPORTED_OPERATION');
  });
});

test('op:move is removed while remember still blocks implicit kind flip',()=>{
  withStore(store=>{
    call(store,{op:'save_topic',topic:'work#alpha',introduction:'Alpha 测试主题。'});
    call(store,{op:'remember',entity:'knowledge',kind:'knowledge',id:'note-1',title:'Note 1',introduction:'Intro 1',body:'exact body content',topics:['work#alpha'],source_ids:['src-1']});

    // Implicit flip via remember still rejected
    assert.throws(()=>call(store,{op:'remember',entity:'knowledge',kind:'notebook',id:'note-1',title:'Note 1',introduction:'Intro 1',body:'exact body content',topics:['work#alpha']}),err=>err.code==='MEMORY_KIND_MISMATCH');

    // op:move is rejected by tool schema
    assert.throws(()=>call(store,{op:'move',entity:'knowledge',id:'note-1',kind:'notebook'}),err=>err.code==='MEMORY_INVALID_ARGUMENTS');
  });
});

test('delete_topic blocks in-use topics and removes 0-ref orphan topics with mention detection',()=>{
  withStore(store=>{
    call(store,{op:'save_topic',topic:'work#old',introduction:'旧主题。'});
    call(store,{op:'save_topic',topic:'work#old-v2',introduction:'新主题。'});
    call(store,{op:'save_topic',topic:'work#caller',introduction:'调用方。关联：转旧→work#old'});
    call(store,{op:'save_topic',topic:'work#other',introduction:'无关主题。关联：转新→work#old-v2'});
    call(store,{op:'remember',entity:'knowledge',kind:'knowledge',id:'k1',title:'K1',introduction:'K1 intro',body:'body',topics:['work#old']});

    // Referenced -> refused
    assert.throws(()=>call(store,{op:'delete_topic',topic:'work#old'}),err=>err.code==='MEMORY_TOPIC_IN_USE'&&err.message.includes('知识 1'));

    // Remove reference by deleting doc, then delete_topic succeeds
    call(store,{op:'delete',entity:'knowledge',id:'k1'});
    const deleted=call(store,{op:'delete_topic',topic:'work#old'});
    assert.equal(deleted.deleted,true);
    assert.deepEqual(deleted.mentioned_in_topics,['work#caller']);
    assert.equal(call(store,{op:'topics'}).topics.some(t=>t.name==='work#old'),false);

    // Deleting non-existent topic fails
    assert.throws(()=>call(store,{op:'delete_topic',topic:'work#old'}),err=>err.code==='MEMORY_NOT_FOUND');
  });
});

test('replace_topic atomically migrates knowledge/matter/tool, appends revisions, removes old topic, and guards limits',()=>{
  withStore(store=>{
    call(store,{op:'save_topic',topic:'work#legacy',introduction:'早期杂物筐。'});
    call(store,{op:'save_topic',topic:'work#clean-a',introduction:'清晰主题 A。'});
    call(store,{op:'save_topic',topic:'work#clean-b',introduction:'清晰主题 B。'});
    call(store,{op:'save_topic',topic:'work#hub',introduction:'枢纽。关联：老流程→work#legacy'});

    call(store,{op:'remember',entity:'knowledge',kind:'knowledge',id:'k1',title:'K1',introduction:'K1 intro',body:'k1 body',topics:['work#legacy','work#clean-a']});
    call(store,{op:'remember',entity:'matter',id:'m1',title:'M1',introduction:'M1 intro',body:'m1 body',topics:['work#legacy'],status:'completed'});
    call(store,{op:'remember',entity:'tool',id:'t1',type:'template',title:'T1',introduction:'T1 intro',body:'t1 body',topics:['work#legacy'],files:[{path:'a.txt',content:'hello'}]});

    // Unregistered target fails
    assert.throws(()=>call(store,{op:'replace_topic',topic:'work#legacy',topics:['work#unregistered']}),err=>err.code==='MEMORY_TOPIC_INTRODUCTION_REQUIRED');
    // Self replacement fails
    assert.throws(()=>call(store,{op:'replace_topic',topic:'work#legacy',topics:['work#legacy']}),err=>err.code==='MEMORY_TOPIC_INVALID');

    // Atomic 1 -> 2 replacement (with deduplication on k1 which already has work#clean-a)
    const replaced=call(store,{op:'replace_topic',topic:'work#legacy',topics:['work#clean-a','work#clean-b'],request_id:'rep-1'});
    assert.equal(replaced.replaced,true);
    assert.equal(replaced.removed_definition,true);
    assert.deepEqual(replaced.updated,{knowledge:1,matter:1,tool:1});
    assert.deepEqual(replaced.mentioned_in_topics,['work#hub']);

    // Idempotent replay
    const replay=call(store,{op:'replace_topic',topic:'work#legacy',topics:['work#clean-a','work#clean-b'],request_id:'rep-1'});
    assert.deepEqual(replay.updated,{knowledge:1,matter:1,tool:1});

    // Verify migrated topics and revision history
    assert.equal(call(store,{op:'topics'}).topics.some(t=>t.name==='work#legacy'),false);
    const k1=call(store,{op:'read',entity:'knowledge',id:'k1'});
    assert.deepEqual(k1.topics,['work#clean-a','work#clean-b']);
    assert.equal(k1.revision,2);
    assert.equal(call(store,{op:'revisions',entity:'knowledge',id:'k1'}).revisions.length,2);
    assert.deepEqual(call(store,{op:'read',entity:'matter',id:'m1'}).topics,['work#clean-a','work#clean-b']);
    assert.deepEqual(call(store,{op:'read',entity:'tool',id:'t1'}).topics,['work#clean-a','work#clean-b']);

    // Exceeding 20 topics limit rolls back atomically
    const extraTopics=[];
    for(let i=1;i<=19;i++){
      const name=`work#t${i}`;
      call(store,{op:'save_topic',topic:name,introduction:`Topic ${i}`});
      extraTopics.push(name);
    }
    call(store,{op:'save_topic',topic:'work#overflow',introduction:'待替换'});
    call(store,{op:'remember',entity:'knowledge',kind:'knowledge',id:'k-max',title:'Max',introduction:'Max',body:'body',topics:['work#overflow',...extraTopics]});
    assert.throws(()=>call(store,{op:'replace_topic',topic:'work#overflow',topics:['work#clean-a','work#clean-b']}),err=>err.code==='MEMORY_TOPIC_INVALID');
    // Old topic definition and doc remain untouched after rollback
    assert.equal(call(store,{op:'topics'}).topics.some(t=>t.name==='work#overflow'),true);
    assert.equal(call(store,{op:'read',entity:'knowledge',id:'k-max'}).topics.includes('work#overflow'),true);
  });
});

test('read-only mode blocks maintenance ops and prompt v8 documents confirmation boundary, topic guards, and consolidation',()=>{
  withStore((store,root)=>{
    call(store,{op:'save_topic',topic:'work#alpha',introduction:'Alpha'});
    call(store,{op:'save_topic',topic:'work#beta',introduction:'Beta'});
    call(store,{op:'remember',entity:'knowledge',kind:'knowledge',id:'k1',title:'K1',introduction:'Intro',body:'Body',topics:['work#alpha']});

    const ro=MemoryStore.open(root,{mode:'read-only'});
    try{
      assert.throws(()=>call(ro,{op:'delete',entity:'knowledge',id:'k1'}),err=>err.code==='MEMORY_READ_ONLY');
      assert.throws(()=>call(ro,{op:'delete_topic',topic:'work#beta'}),err=>err.code==='MEMORY_READ_ONLY');
      assert.throws(()=>call(ro,{op:'replace_topic',topic:'work#alpha',topics:['work#beta']}),err=>err.code==='MEMORY_READ_ONLY');
      assert.throws(()=>call(ro,{op:'mark_consolidation',phase:'start'}),err=>err.code==='MEMORY_READ_ONLY');
    }finally{ro.close();}

    const bundle=loadPromptBundle({root});
    assert.equal(bundle.version,'8');
    assert.equal(bundle.text.includes('op:"move"'),false);
    assert.ok(bundle.text.includes('op:"delete"'));
    assert.ok(bundle.text.includes('op:"delete_topic"'));
    assert.ok(bundle.text.includes('op:"replace_topic"'));
    assert.ok(bundle.text.includes('consolidation_check'));
    assert.ok(bundle.text.includes('consolidation_plan'));
    assert.ok(bundle.text.includes('mark_consolidation'));
    assert.ok(bundle.text.includes('≥5 个 Topic'));
    assert.ok(bundle.text.includes('获得当次明确确认'));
    assert.ok(bundle.text.includes('8,000'));
    assert.ok(bundle.text.includes('1MiB'));
    assert.ok(bundle.text.includes('truncated:true'));

    // Verify observation events record object_id for topic & maintenance ops
    call(store,{op:'replace_topic',topic:'work#alpha',topics:['work#beta']});
    call(store,{op:'delete',entity:'knowledge',id:'k1'});
    const events=dispatch(store,'bernard_mem_context',{op:'events'}).events;
    assert.ok(events.some(e=>e.operation==='replace_topic'&&e.object_id==='work#alpha'&&e.status==='success'));
    assert.ok(events.some(e=>e.operation==='delete'&&e.object_id==='k1'&&e.status==='success'));
  });
});

test('knowledge body hard limits, notebook soft/anti-append warnings without char cap, and read truncation warnings',()=>{
  withStore((store)=>{
    call(store,{op:'save_topic',topic:'work#size',introduction:'体积守门测试'});

    // Short knowledge has no warning and preserves exact shape
    const shortRes=call(store,{op:'remember',entity:'knowledge',kind:'knowledge',id:'k-short',title:'Short',introduction:'Short',body:'a'.repeat(4500),topics:['work#size']});
    assert.equal(shortRes.warning,undefined);
    assert.equal(shortRes.body_chars,undefined);

    // Soft warning for knowledge > 4500 and <= 8000
    const warnRes=call(store,{op:'remember',entity:'knowledge',kind:'knowledge',id:'k-warn',title:'Warn',introduction:'Warn',body:'a'.repeat(4501),topics:['work#size']});
    assert.equal(warnRes.saved,true);
    assert.equal(warnRes.body_chars,4501);
    assert.match(warnRes.warning,/4500.*8000/);

    // Hard reject for knowledge > 8000
    assert.throws(()=>call(store,{op:'remember',entity:'knowledge',kind:'knowledge',id:'k-too-big',title:'Big',introduction:'Big',body:'a'.repeat(8001),topics:['work#size']}),
      err=>err.code==='MEMORY_FIELD_TOO_LONG'&&err.context.field==='body'&&err.context.actual===8001&&err.context.expected===8000&&typeof err.context.recovery==='string');

    // Notebook has no character hard limit (allowed > 10000), soft warning > 6000, still guarded by 1MiB record cap
    const nbShort=call(store,{op:'remember',entity:'knowledge',kind:'notebook',id:'nb-ok',title:'NB',introduction:'NB',body:'b'.repeat(6000),topics:['work#size']});
    assert.equal(nbShort.warning,undefined);
    const nbLong=call(store,{op:'remember',entity:'knowledge',kind:'notebook',id:'nb-15k',title:'NB15k',introduction:'NB15k',body:'b'.repeat(15000),topics:['work#size']});
    assert.equal(nbLong.saved,true);
    assert.equal(nbLong.body_chars,15000);
    assert.match(nbLong.warning,/6000.*1MiB/);
    const nbPage1=call(store,{op:'read',entity:'knowledge',id:'nb-15k'});
    assert.equal(nbPage1.next_offset,10000);
    assert.equal(nbPage1.truncated,true);
    assert.equal(nbPage1.remaining_chars,5000);
    assert.match(nbPage1.warning,/offset=10000/);
    const nbPage2=call(store,{op:'read',entity:'knowledge',id:'nb-15k',offset:10000});
    assert.equal(nbPage2.next_offset,null);
    assert.equal(nbPage2.truncated,undefined);

    assert.throws(()=>call(store,{op:'remember',entity:'knowledge',kind:'notebook',id:'nb-1mib',title:'TooLarge',introduction:'TooLarge',body:'x'.repeat(1024*1024),topics:['work#size']}),
      err=>err.code==='MEMORY_RECORD_TOO_LARGE');

    // Anti-append detection on existing notebook updates
    const baseLines=Array.from({length:20},(_,i)=>`## Section ${i+1}\n${'detail '.repeat(12)}item-${i+1}`).join('\n');
    const nbBase=call(store,{op:'remember',entity:'knowledge',kind:'notebook',id:'nb-append',title:'AppendTest',introduction:'Append',body:baseLines,topics:['work#size']});
    assert.equal(nbBase.warning,undefined);

    // 1. Pure tail append on >=1500-char notebook triggers append warning even when total <= 6000
    const pureAppend=call(store,{op:'remember',entity:'knowledge',kind:'notebook',id:'nb-append',title:'AppendTest',introduction:'Append',body:baseLines+'\n## 2026-12-08 补充\n'+'new note '.repeat(25),topics:['work#size']});
    assert.equal(pureAppend.saved,true);
    assert.match(pureAppend.warning,/疑似仅在末尾追加/);

    // 2. High-retention append (tweaking 1 line + appending a new section) also triggers append warning
    const tweaked=baseLines.replace('item-1','item-1-updated')+'\n## 2026-12-09 补充\n'+'more details '.repeat(35);
    call(store,{op:'remember',entity:'knowledge',kind:'notebook',id:'nb-append-2',title:'AppendTest2',introduction:'Append2',body:baseLines,topics:['work#size']});
    const highRetain=call(store,{op:'remember',entity:'knowledge',kind:'notebook',id:'nb-append-2',title:'AppendTest2',introduction:'Append2',body:tweaked,topics:['work#size']});
    assert.match(highRetain.warning,/疑似仅在末尾追加/);

    // 3. Genuine revision replacing substantial old sections does NOT trigger append warning
    const revisedLines=Array.from({length:20},(_,i)=>`## Revised ${i+1}\n${'rewritten '.repeat(12)}v2-${i+1}`).join('\n');
    const genuineEdit=call(store,{op:'remember',entity:'knowledge',kind:'notebook',id:'nb-append-2',title:'AppendTest2',introduction:'Append2',body:revisedLines,topics:['work#size']});
    assert.equal(genuineEdit.warning,undefined);

    // 4. Appending onto an already-large (>6000) notebook triggers combined size + append warning
    const largeAppend=call(store,{op:'remember',entity:'knowledge',kind:'notebook',id:'nb-15k',title:'NB15k',introduction:'NB15k',body:'b'.repeat(15000)+'\n'+('tail '.repeat(60)),topics:['work#size']});
    assert.match(largeAppend.warning,/6000.*疑似仅在末尾追加/);

    // 5. Small (<1500) notebook growing early is NOT nagged
    call(store,{op:'remember',entity:'knowledge',kind:'notebook',id:'nb-small',title:'Small',introduction:'Small',body:'s'.repeat(500),topics:['work#size']});
    const smallGrow=call(store,{op:'remember',entity:'knowledge',kind:'notebook',id:'nb-small',title:'Small',introduction:'Small',body:'s'.repeat(500)+'t'.repeat(400),topics:['work#size']});
    assert.equal(smallGrow.warning,undefined);

    // Matter > 10000 still allowed (80k limit) and triggers explicit read truncation warning
    call(store,{op:'remember',entity:'matter',id:'m-long',title:'LongMatter',introduction:'Long',body:'m'.repeat(12500),status:'processing',topics:['work#size']});
    const page1=call(store,{op:'read',entity:'matter',id:'m-long'});
    assert.equal(page1.next_offset,10000);
    assert.equal(page1.truncated,true);
    assert.equal(page1.remaining_chars,2500);
    assert.match(page1.warning,/offset=10000/);
    const page2=call(store,{op:'read',entity:'matter',id:'m-long',offset:10000});
    assert.equal(page2.next_offset,null);
    assert.equal(page2.truncated,undefined);
    assert.equal(page2.warning,undefined);
  });
});

test('remember warns on >=5 topics and audit/consolidation_check/consolidation_plan/mark_consolidation work end-to-end',()=>{
  withStore(store=>{
    const topics=['work#t1','work#t2','work#t3','work#t4','work#t5','work#t6'];
    for(const t of topics)call(store,{op:'save_topic',topic:t,introduction:`Topic ${t}`});

    // 4 topics -> no warning; 5 topics -> soft warning without breaking save
    const ok4=call(store,{op:'remember',entity:'knowledge',kind:'knowledge',id:'k-4t',title:'K4',introduction:'K4',body:'short body',topics:topics.slice(0,4)});
    assert.equal(ok4.warning,undefined);
    assert.equal(ok4.topic_count,undefined);
    const warn5=call(store,{op:'remember',entity:'knowledge',kind:'knowledge',id:'k-5t',title:'K5',introduction:'K5',body:'short body',topics:topics.slice(0,5)});
    assert.equal(warn5.saved,true);
    assert.equal(warn5.topic_count,5);
    assert.match(warn5.warning,/5个Topic/);

    // Create a cold giant notebook (0 reads) vs a hot drifting notebook (8 reads + 3 monotonically growing revs)
    call(store,{op:'remember',entity:'knowledge',kind:'notebook',id:'nb-cold-huge',title:'Cold Huge',introduction:'Cold',body:'c'.repeat(12000),topics:['work#t1']});
    call(store,{op:'remember',entity:'knowledge',kind:'notebook',id:'nb-hot-drift',title:'Hot Drift',introduction:'Hot',body:'h'.repeat(2400),topics:['work#t1']});
    call(store,{op:'remember',entity:'knowledge',kind:'notebook',id:'nb-hot-drift',title:'Hot Drift',introduction:'Hot',body:'h'.repeat(2400)+'x'.repeat(400),topics:['work#t1']});
    call(store,{op:'remember',entity:'knowledge',kind:'notebook',id:'nb-hot-drift',title:'Hot Drift',introduction:'Hot',body:'h'.repeat(2400)+'x'.repeat(400)+'y'.repeat(400),topics:['work#t1']});
    for(let i=0;i<8;i++)call(store,{op:'read',entity:'knowledge',id:'nb-hot-drift'});

    // Audit ranks hot drifting doc ahead of 0-read giant doc and attaches hot_notebook + high_churn_growth
    const audit=dispatch(store,'bernard_mem_context',{op:'audit',limit:5});
    assert.equal(audit.hot_flagged_count,1);
    assert.equal(audit.documents[0].id,'nb-hot-drift');
    assert.ok(audit.documents[0].signals.includes('hot_notebook'));
    assert.ok(audit.documents[0].signals.includes('high_churn_growth'));
    assert.equal(audit.documents[1].id,'nb-cold-huge');

    // consolidation_check: activity threshold defaults (min_writes=8, min_reads=50) not yet met -> needed=false
    const checkLow=dispatch(store,'bernard_mem_context',{op:'consolidation_check'});
    assert.equal(checkLow.needed,false);
    assert.equal(checkLow.gates.activity.passed,false);

    // Lower thresholds -> needed=true; consolidation_plan returns recommended_actions + playbook
    const checkReady=dispatch(store,'bernard_mem_context',{op:'consolidation_check',min_writes:3,min_reads:5});
    assert.equal(checkReady.needed,true);
    assert.equal(checkReady.gates.dirty.hot_candidates,1);
    const plan=dispatch(store,'bernard_mem_context',{op:'consolidation_plan',min_writes:3,min_reads:5,limit:3});
    assert.equal(plan.candidates[0].id,'nb-hot-drift');
    assert.ok(plan.candidates[0].recommended_actions.length>=2);
    assert.ok(plan.playbook.length>=4);

    // Lock gate: mark start blocks concurrent consolidation_check
    const started=call(store,{op:'mark_consolidation',phase:'start',introduction:'begin',request_id:'cons-start-1'});
    assert.equal(started.saved,true);
    assert.equal(started.operation,'consolidation_started');
    const startedReplay=call(store,{op:'mark_consolidation',phase:'start',introduction:'begin',request_id:'cons-start-1'});
    assert.equal(startedReplay.event_id,started.event_id);
    const checkLocked=dispatch(store,'bernard_mem_context',{op:'consolidation_check',min_writes:3,min_reads:5});
    assert.equal(checkLocked.needed,false);
    assert.equal(checkLocked.locked,true);

    // Complete clears lock and resets watermark -> time gate blocks re-trigger when min_days=7
    const completed=call(store,{op:'mark_consolidation',phase:'complete',introduction:'cleaned nb-hot-drift'});
    assert.equal(completed.operation,'consolidation_completed');
    const checkAfter=dispatch(store,'bernard_mem_context',{op:'consolidation_check',min_writes:1,min_reads:1,min_days:7});
    assert.equal(checkAfter.needed,false);
    assert.equal(checkAfter.locked,false);
    assert.equal(checkAfter.gates.time.passed,false);
    assert.equal(checkAfter.gates.activity.knowledge_writes,0);
    assert.equal(checkAfter.gates.activity.knowledge_reads,0);
  });
});
