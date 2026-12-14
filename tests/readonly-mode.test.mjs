import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {PassThrough} from 'node:stream';
import {
  MemoryStore,
  dispatch,
  loadPromptBundle,
  assemblePrompt,
  readonlyToolCatalog,
  toolCatalog,
  toolCatalogForMode,
  READ_ONLY_MEMORY_OPS,
} from '../dist/index.js';
import {startMcp} from '../adapters/mcp.mjs';

function withStore(fn){
  const root=mkdtempSync(join(tmpdir(),'bernard-mem-ro-'));
  const store=MemoryStore.open(root,{mode:'read-write',create:true});
  try{return fn(store,root);}
  finally{store.close();rmSync(root,{recursive:true,force:true});}
}

test('readonlyToolCatalog exposes only read-only memory ops and omits context/write ops',()=>{
  assert.deepEqual(READ_ONLY_MEMORY_OPS,['topics','search','read','revisions']);
  assert.equal(readonlyToolCatalog.length,1);
  assert.equal(readonlyToolCatalog[0].name,'bernard_mem_memory');
  assert.deepEqual(readonlyToolCatalog[0].inputSchema.properties.op.enum,['topics','search','read','revisions']);
  assert.equal(readonlyToolCatalog[0].annotations.readOnlyHint,true);
  assert.equal(readonlyToolCatalog[0].annotations.destructiveHint,false);
  assert.equal('body' in readonlyToolCatalog[0].inputSchema.properties,false);
  assert.equal('files' in readonlyToolCatalog[0].inputSchema.properties,false);
  assert.equal(toolCatalogForMode('read-only'),readonlyToolCatalog);
  assert.equal(toolCatalogForMode('read-write'),toolCatalog);
});

test('dispatch enforces read-only mode, allows knowledge/matter/tool reads, and strips host directory in remote mode',()=>{
  withStore((rw,root)=>{
    dispatch(rw,'bernard_mem_memory',{op:'save_topic',topic:'work#test',introduction:'Test topic'});
    dispatch(rw,'bernard_mem_memory',{op:'remember',entity:'knowledge',kind:'knowledge',id:'k1',title:'K1',introduction:'Intro',body:'Body K1',topics:['work#test']});
    dispatch(rw,'bernard_mem_memory',{op:'remember',entity:'matter',id:'m1',title:'M1',introduction:'Matter intro',body:'Matter body',status:'processing',topics:['work#test']});
    dispatch(rw,'bernard_mem_memory',{op:'remember',entity:'tool',id:'t1',type:'script',title:'T1',introduction:'Tool intro',body:'Tool body',topics:['work#test'],verification:'verified',files:[{path:'run.sh',content:'echo hi\n',executable:true}]});

    const ro=MemoryStore.open(root,{mode:'read-only'});
    try{
      // Allowed read-only operations across knowledge/matter/tool
      assert.equal(dispatch(ro,'bernard_mem_memory',{op:'topics'},{mode:'read-only'}).topics.length,1);
      assert.equal(dispatch(ro,'bernard_mem_memory',{op:'search',entity:'knowledge',topics:['work#test']},{mode:'read-only'}).total,1);
      assert.equal(dispatch(ro,'bernard_mem_memory',{op:'read',entity:'knowledge',id:'k1'},{mode:'read-only'}).body,'Body K1');
      assert.equal(dispatch(ro,'bernard_mem_memory',{op:'revisions',entity:'knowledge',id:'k1'},{mode:'read-only'}).revisions.length,1);
      assert.equal(dispatch(ro,'bernard_mem_memory',{op:'search',entity:'matter',topics:['work#test']},{mode:'read-only'}).total,1);
      assert.equal(dispatch(ro,'bernard_mem_memory',{op:'read',entity:'matter',id:'m1'},{mode:'read-only'}).body,'Matter body');
      assert.equal(dispatch(ro,'bernard_mem_memory',{op:'search',entity:'tool',topics:['work#test']},{mode:'read-only'}).total,1);

      // Local tool read keeps directory; remote tool read omits host directory
      const localTool=dispatch(ro,'bernard_mem_memory',{op:'read',entity:'tool',id:'t1'},{mode:'read-only'});
      assert.ok(typeof localTool.directory==='string'&&localTool.directory.startsWith(realpathSync(root)));
      const remoteTool=dispatch(ro,'bernard_mem_memory',{op:'read',entity:'tool',id:'t1'},{mode:'read-only',remote:true});
      assert.equal('directory' in remoteTool,false);
      assert.equal(remoteTool.revision,1);
      assert.equal(remoteTool.files.length,1);
      const remoteFile=dispatch(ro,'bernard_mem_memory',{op:'read',entity:'tool',id:'t1',file:'run.sh'},{mode:'read-only',remote:true});
      assert.equal(remoteFile.body,'echo hi\n');
      assert.equal(remoteFile.revision,1);

      // Write, maintenance, receipt, and context ops blocked in read-only mode
      assert.throws(()=>dispatch(ro,'bernard_mem_memory',{op:'save_topic',topic:'work#x',introduction:'X'},{mode:'read-only'}),err=>err.code==='MEMORY_READ_ONLY');
      assert.throws(()=>dispatch(ro,'bernard_mem_memory',{op:'remember',entity:'knowledge',kind:'knowledge',id:'k2',title:'K2',introduction:'I',body:'B',topics:['work#test']},{mode:'read-only'}),err=>err.code==='MEMORY_READ_ONLY');
      assert.throws(()=>dispatch(ro,'bernard_mem_memory',{op:'delete',entity:'knowledge',id:'k1'},{mode:'read-only'}),err=>err.code==='MEMORY_READ_ONLY');
      assert.throws(()=>dispatch(ro,'bernard_mem_memory',{op:'restore',entity:'knowledge',id:'k1',revision:1},{mode:'read-only'}),err=>err.code==='MEMORY_READ_ONLY');
      assert.throws(()=>dispatch(ro,'bernard_mem_memory',{op:'receipt',request_id:'r1'},{mode:'read-only'}),err=>err.code==='MEMORY_READ_ONLY');
      assert.throws(()=>dispatch(ro,'bernard_mem_context',{op:'status'},{mode:'read-only'}),err=>err.code==='MEMORY_READ_ONLY');
    }finally{ro.close();}

    // Even on a read-write store handle, explicit context.mode='read-only' blocks writes & context
    assert.throws(()=>dispatch(rw,'bernard_mem_memory',{op:'save_topic',topic:'work#y',introduction:'Y'},{mode:'read-only'}),err=>err.code==='MEMORY_READ_ONLY');
    assert.throws(()=>dispatch(rw,'bernard_mem_context',{op:'stats'},{mode:'read-only'}),err=>err.code==='MEMORY_READ_ONLY');
  });
});

test('loadPromptBundle supports read-only local and remote modes without leaking host root',()=>{
  const localRo=loadPromptBundle({root:'/tmp/example-mem',mode:'read-only'});
  assert.equal(localRo.mode,'read-only');
  assert.equal(localRo.version,'8');
  assert.ok(localRo.text.includes('只读'));
  assert.ok(localRo.text.includes('/tmp/example-mem'));
  assert.equal(localRo.text.includes('op:"remember"'),false);
  assert.equal(localRo.text.includes('op:"delete"'),false);

  const remoteRo=assemblePrompt({mode:'read-only',remote:true});
  assert.equal(remoteRo.mode,'read-only');
  assert.ok(remoteRo.text.includes('远程只读代理'));
  assert.equal(remoteRo.text.includes('/tmp/'),false);

  assert.throws(()=>loadPromptBundle({mode:'read-write',remote:true}),err=>err.code==='MEMORY_MODE_INVALID');
  assert.throws(()=>loadPromptBundle({mode:'read-only'}),err=>err.code==='MEMORY_ROOT_INVALID');
});

test('MCP adapter in readOnly mode advertises only readonlyToolCatalog and readonly prompt',async()=>{
  const root=mkdtempSync(join(tmpdir(),'bernard-mem-mcp-ro-'));
  const store=MemoryStore.open(root,{mode:'read-write',create:true});
  dispatch(store,'bernard_mem_memory',{op:'save_topic',topic:'work#demo',introduction:'Demo'});
  store.close();

  const input=new PassThrough(),output=new PassThrough();
  const responses=[];
  let resolveInit;
  const initReady=new Promise(resolve=>{resolveInit=resolve;});
  output.on('data',chunk=>{
    for(const line of chunk.toString('utf8').split('\n'))if(line.trim()){
      const msg=JSON.parse(line);responses.push(msg);
      if(msg.id===1)resolveInit();
    }
  });
  const server=startMcp({root,readOnly:true,input,output,client:'test-ro'});
  input.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'t',version:'1'}}})+'\n');
  await initReady;
  input.write(JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/list'})+'\n');
  input.write(JSON.stringify({jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'bernard_mem_memory',arguments:{op:'topics'}}})+'\n');
  input.write(JSON.stringify({jsonrpc:'2.0',id:4,method:'tools/call',params:{name:'bernard_mem_context',arguments:{op:'status'}}})+'\n');
  input.end();
  await server;
  rmSync(root,{recursive:true,force:true});

  const init=responses.find(r=>r.id===1);
  assert.ok(init.result.instructions.includes('只读'));
  const list=responses.find(r=>r.id===2);
  assert.equal(list.result.tools.length,1);
  assert.equal(list.result.tools[0].name,'bernard_mem_memory');
  assert.deepEqual(list.result.tools[0].inputSchema.properties.op.enum,['topics','search','read','revisions']);
  const topics=responses.find(r=>r.id===3);
  assert.equal(topics.result.isError,false);
  assert.equal(topics.result.structuredContent.topics.length,1);
  const ctxCall=responses.find(r=>r.id===4);
  assert.equal(ctxCall.error.code,-32602);
});
