import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const cli=fileURLToPath(new URL('../bin/bernard-mem.mjs',import.meta.url));
const run=(args,input)=>spawnSync(process.execPath,[cli,...args],{input,encoding:'utf8'});

async function mcpSession(args,requests){
  return await new Promise((resolvePromise,reject)=>{
    const child=spawn(process.execPath,[cli,...args],{stdio:['pipe','pipe','pipe']});
    let stdout='',stderr='';
    const replies=[];
    child.stderr.setEncoding('utf8');
    child.stderr.on('data',chunk=>{stderr+=chunk;});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{
      stdout+=chunk;
      let idx;
      while((idx=stdout.indexOf('\n'))>=0){
        const line=stdout.slice(0,idx).trim();
        stdout=stdout.slice(idx+1);
        if(!line)continue;
        replies.push(JSON.parse(line));
        if(replies.length===1){
          for(const msg of requests.slice(1))child.stdin.write(JSON.stringify(msg)+'\n');
          child.stdin.end();
        }
      }
    });
    child.on('error',reject);
    child.on('close',code=>resolvePromise({status:code,replies,stderr}));
    child.stdin.write(JSON.stringify(requests[0])+'\n');
  });
}

test('antigravity harness: native plugin export (pure hook), lifecycle hooks, fail-closed and MCP',async()=>{
  const work=realpathSync(mkdtempSync(join(tmpdir(),'bernard-agy-')));
  const root=join(work,'mem');
  try{
    let res=run(['init','--root',root]);
    assert.equal(res.status,0,res.stderr);

    // 1. Native plugin export (default section = plugin, 3 files only)
    const pluginDir=join(work,'bernard-mem-plugin');
    res=run(['config','--root',root,'--client','antigravity','--output',pluginDir]);
    assert.equal(res.status,0,res.stderr);
    const receipt=JSON.parse(res.stdout);
    assert.equal(receipt.saved,true);
    assert.equal(receipt.format,'antigravity-plugin');
    assert.equal(receipt.installed,false);
    assert.deepEqual(receipt.files,['plugin.json','mcp_config.json','hooks.json']);
    assert.equal(existsSync(join(pluginDir,'rules')),false);

    const manifest=JSON.parse(readFileSync(join(pluginDir,'plugin.json'),'utf8'));
    assert.deepEqual(Object.keys(manifest).sort(),['description','displayName','name','version']);
    assert.equal(manifest.name,'bernard-mem');

    const mcpCfg=JSON.parse(readFileSync(join(pluginDir,'mcp_config.json'),'utf8'));
    assert.equal(mcpCfg.mcpServers['bernard-mem'].type,undefined);
    assert.deepEqual(mcpCfg.mcpServers['bernard-mem'].args.slice(-2),['--client','antigravity']);
    assert.equal(mcpCfg.mcpServers['bernard-mem'].env.BERNARD_MEM_MEMORY_ROOT,root);
    assert.equal(mcpCfg.mcpServers['bernard-mem'].env.BERNARD_MEM_READ_ONLY,'false');

    const hooksCfg=JSON.parse(readFileSync(join(pluginDir,'hooks.json'),'utf8'));
    assert.ok(Array.isArray(hooksCfg['bernard-mem'].SessionStart));
    assert.ok(Array.isArray(hooksCfg['bernard-mem'].PreInvocation));
    assert.equal(hooksCfg['bernard-mem'].SessionStart[0].type,'command');
    assert.equal(hooksCfg['bernard-mem'].SessionStart[0].hooks,undefined);
    assert.equal(hooksCfg['bernard-mem'].PreInvocation[0].type,'command');
    assert.match(hooksCfg['bernard-mem'].SessionStart[0].command,/--client' 'antigravity'/);

    // Explicit --section plugin + --force works; without --force refuses overwrite
    res=run(['config','--root',root,'--client','antigravity','--section','plugin','--output',pluginDir]);
    assert.notEqual(res.status,0);
    res=run(['config','--root',root,'--client','antigravity','--section','plugin','--read-only','--force','--output',pluginDir]);
    assert.equal(res.status,0,res.stderr);
    const roMcp=JSON.parse(readFileSync(join(pluginDir,'mcp_config.json'),'utf8'));
    assert.equal(roMcp.mcpServers['bernard-mem'].env.BERNARD_MEM_READ_ONLY,'true');
    assert.ok(roMcp.mcpServers['bernard-mem'].args.includes('--read-only'));

    // Rejects non-plugin sections and unsafe output targets
    res=run(['config','--root',root,'--client','antigravity','--section','mcp','--output',join(work,'x.json')]);
    assert.equal(res.status,2);
    res=run(['config','--root',root,'--client','antigravity','--output',root]);
    assert.equal(res.status,2);
    res=run(['config','--root',root,'--client','antigravity','--output',join(root,'tools')]);
    assert.equal(res.status,2);

    const linkTarget=join(work,'link-target');
    symlinkSync(pluginDir,linkTarget);
    res=run(['config','--root',root,'--client','antigravity','--force','--output',linkTarget]);
    assert.equal(res.status,2);

    // 2. SessionStart injects prompt & records prompt_emitted
    res=run(['hook','--root',root,'--client','antigravity'],JSON.stringify({
      hookEventName:'SessionStart',
      conversationId:'agy-conv-1',
      transcriptPath:'/ignored/path',
      cwd:'/ignored/cwd'
    }));
    assert.equal(res.status,0,res.stderr);
    const ssOut=JSON.parse(res.stdout);
    assert.equal(ssOut.injectSteps.length,1);
    assert.ok(ssOut.injectSteps[0].systemMessage.systemMessage.includes(JSON.stringify(root)));

    // 3. PreInvocation health gate returns {} without duplicating prompt
    res=run(['hook','--root',root,'--client','antigravity'],JSON.stringify({
      hookEventName:'PreInvocation',
      conversationId:'agy-conv-1',
      invocationNum:0,
      initialNumSteps:1
    }));
    assert.equal(res.status,0,res.stderr);
    assert.deepEqual(JSON.parse(res.stdout),{});

    // 4. Unsupported hook events are safe no-ops
    res=run(['hook','--root',root,'--client','antigravity'],JSON.stringify({hookEventName:'PostToolUse',conversationId:'agy-conv-1'}));
    assert.equal(res.status,0,res.stderr);
    assert.deepEqual(JSON.parse(res.stdout),{});

    // 5. Fail-closed on PreInvocation (missing store) -> terminationBehavior: terminate + errorMessage
    res=run(['hook','--root',join(work,'missing'),'--client','antigravity'],JSON.stringify({
      hookEventName:'PreInvocation',
      conversationId:'agy-conv-2',
      invocationNum:0
    }));
    assert.equal(res.status,0);
    const missingFail=JSON.parse(res.stdout);
    assert.equal(missingFail.terminationBehavior,'terminate');
    assert.equal(missingFail.continue,undefined);
    assert.ok(missingFail.injectSteps[0].errorMessage.userMessage.includes('Bernard-mem基础提示不可用'));

    // 6. Fail-closed BEFORE runHook (invalid relative root) still emits Antigravity envelope
    res=run(['hook','--root','relative/path','--client','antigravity'],JSON.stringify({hookEventName:'PreInvocation'}));
    assert.equal(res.status,0);
    const badRootFail=JSON.parse(res.stdout);
    assert.equal(badRootFail.terminationBehavior,'terminate');
    assert.ok(badRootFail.injectSteps[0].errorMessage.userMessage.includes('MEMORY_ROOT_INVALID'));

    // 7. MCP stdio round-trip & observation verification
    const mcp=await mcpSession(['mcp','--root',root,'--client','antigravity'],[
      {jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'antigravity',version:'2.0'}}},
      {jsonrpc:'2.0',method:'notifications/initialized'},
      {jsonrpc:'2.0',id:2,method:'tools/list'},
      {jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'bernard_mem_context',arguments:{op:'status'}}},
      {jsonrpc:'2.0',id:4,method:'tools/call',params:{name:'bernard_mem_context',arguments:{op:'events',client:'antigravity'}}}
    ]);
    assert.equal(mcp.status,0,mcp.stderr);
    const byId=new Map(mcp.replies.map(m=>[m.id,m]));
    assert.equal(byId.size,4);
    assert.equal(byId.get(1).result.serverInfo.name,'bernard-mem');
    assert.equal(byId.get(2).result.tools.length,2);
    assert.equal(byId.get(3).result.structuredContent.memory_root,root);
    const agyEvents=byId.get(4).result.structuredContent.events;
    assert.ok(agyEvents.some(e=>e.operation==='prompt_emitted'&&e.event==='SessionStart'&&e.session==='agy-conv-1'));
  }finally{
    rmSync(work,{recursive:true,force:true});
  }
});
