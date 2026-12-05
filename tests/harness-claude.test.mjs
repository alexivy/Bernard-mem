import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const cli=fileURLToPath(new URL('../bin/bernard-mem.mjs',import.meta.url));
const run=(args,input)=>spawnSync(process.execPath,[cli,...args],{input,encoding:'utf8'});

test('claude harness: config export, hooks, fail-closed and observation',()=>{
  const work=mkdtempSync(join(tmpdir(),'bernard-claude-'));
  const root=join(work,'mem');
  try{
    let res=run(['init','--root',root]);
    assert.equal(res.status,0,res.stderr);

    const mcpPath=join(work,'claude-mcp.json');
    res=run(['config','--root',root,'--client','claude','--section','mcp','--output',mcpPath]);
    assert.equal(res.status,0,res.stderr);
    const mcp=JSON.parse(readFileSync(mcpPath,'utf8'));
    assert.equal(mcp.mcpServers['bernard-mem'].type,'stdio');
    assert.deepEqual(mcp.mcpServers['bernard-mem'].args.slice(-2),['--client','claude']);
    assert.equal(mcp.hooks,undefined);

    const hooksPath=join(work,'claude-hooks.json');
    res=run(['config','--root',root,'--client','claude','--section','hooks','--output',hooksPath]);
    assert.equal(res.status,0,res.stderr);
    const hooks=JSON.parse(readFileSync(hooksPath,'utf8'));
    assert.equal(hooks.mcpServers,undefined);
    assert.equal(hooks.hooks.SessionStart[0].hooks[0].type,'command');
    assert.equal(hooks.hooks.SubagentStart[0].hooks[0].type,'command');

    const bothPath=join(work,'both.json');
    res=run(['config','--root',root,'--client','both','--output',bothPath]);
    assert.equal(res.status,0,res.stderr);
    const both=JSON.parse(readFileSync(bothPath,'utf8'));
    assert.equal(both.claude.format,'json-sections');
    assert.equal(both.codex.format,'toml');

    res=run(['hook','--root',root,'--client','claude'],JSON.stringify({hook_event_name:'SessionStart',source:'compact',session_id:'claude-s1'}));
    assert.equal(res.status,0,res.stderr);
    const out=JSON.parse(res.stdout);
    assert.equal(out.hookSpecificOutput.hookEventName,'SessionStart');
    assert.ok(out.hookSpecificOutput.additionalContext.includes(JSON.stringify(root)));

    res=run(['hook','--root',root,'--client','claude'],JSON.stringify({hook_event_name:'SubagentStart',session_id:'claude-s2'}));
    assert.equal(res.status,0,res.stderr);
    assert.equal(JSON.parse(res.stdout).hookSpecificOutput.hookEventName,'SubagentStart');

    res=run(['hook','--root',root,'--client','claude'],JSON.stringify({hook_event_name:'PostToolUse'}));
    assert.equal(res.status,0,res.stderr);
    assert.deepEqual(JSON.parse(res.stdout),{});

    // Fail-closed uses Claude continue:false envelope
    res=run(['hook','--root',join(work,'missing'),'--client','claude'],JSON.stringify({hook_event_name:'SessionStart'}));
    assert.equal(res.status,0);
    const fail=JSON.parse(res.stdout);
    assert.equal(fail.continue,false);
    assert.equal(fail.terminationBehavior,undefined);
    assert.ok(fail.stopReason.includes('Bernard-mem基础提示不可用'));

    res=run(['events','--root',root,'--client','claude']);
    assert.equal(res.status,0,res.stderr);
    const events=JSON.parse(res.stdout).events;
    assert.ok(events.some(e=>e.operation==='prompt_emitted'&&e.event==='SessionStart:compact'&&e.session==='claude-s1'));
    assert.ok(events.some(e=>e.operation==='prompt_emitted'&&e.event==='SubagentStart'&&e.session==='claude-s2'));
  }finally{
    rmSync(work,{recursive:true,force:true});
  }
});
