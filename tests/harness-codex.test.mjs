import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const cli=fileURLToPath(new URL('../bin/bernard-mem.mjs',import.meta.url));
const run=(args,input)=>spawnSync(process.execPath,[cli,...args],{input,encoding:'utf8'});

test('codex harness: TOML config export, hooks, fail-closed and observation',()=>{
  const work=mkdtempSync(join(tmpdir(),'bernard-codex-'));
  const root=join(work,'mem');
  try{
    let res=run(['init','--root',root]);
    assert.equal(res.status,0,res.stderr);

    const tomlPath=join(work,'codex.toml');
    res=run(['config','--root',root,'--client','codex','--output',tomlPath]);
    assert.equal(res.status,0,res.stderr);
    const toml=readFileSync(tomlPath,'utf8');
    assert.ok(toml.includes('[features]\nhooks = true'));
    assert.ok(toml.includes('[mcp_servers.bernard-mem]'));
    assert.ok(toml.includes('[[hooks.SessionStart]]'));
    assert.ok(toml.includes('[[hooks.SubagentStart]]'));

    res=run(['hook','--root',root,'--client','codex'],JSON.stringify({hook_event_name:'SessionStart',source:'startup',session_id:'codex-s1'}));
    assert.equal(res.status,0,res.stderr);
    const out=JSON.parse(res.stdout);
    assert.equal(out.hookSpecificOutput.hookEventName,'SessionStart');
    assert.ok(out.hookSpecificOutput.additionalContext.includes(JSON.stringify(root)));

    res=run(['hook','--root',join(work,'missing'),'--client','codex'],JSON.stringify({hook_event_name:'SessionStart'}));
    assert.equal(res.status,0);
    const fail=JSON.parse(res.stdout);
    assert.equal(fail.continue,false);
    assert.equal(fail.terminationBehavior,undefined);

    res=run(['events','--root',root,'--client','codex']);
    assert.equal(res.status,0,res.stderr);
    const events=JSON.parse(res.stdout).events;
    assert.ok(events.some(e=>e.operation==='prompt_emitted'&&e.event==='SessionStart:startup'&&e.session==='codex-s1'));
  }finally{
    rmSync(work,{recursive:true,force:true});
  }
});
