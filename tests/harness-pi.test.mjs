import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createPiAdapter} from '../adapters/pi.mjs';

const cli=fileURLToPath(new URL('../bin/bernard-mem.mjs',import.meta.url));
const run=args=>spawnSync(process.execPath,[cli,...args],{encoding:'utf8'});

test('pi harness: in-process lifecycle, prompt injection, tool call and fail-closed',async()=>{
  const work=realpathSync(mkdtempSync(join(tmpdir(),'bernard-pi-')));
  const root=join(work,'mem');
  try{
    const init=run(['init','--root',root]);
    assert.equal(init.status,0,init.stderr);

    const handlers=new Map(),tools=[];
    const fakePi={on:(name,fn)=>handlers.set(name,fn),registerTool:tool=>tools.push(tool)};
    await createPiAdapter({root})(fakePi);
    assert.equal(tools.length,2);

    const ctx={sessionManager:{getSessionId:()=>'pi-s1'},ui:{setStatus:()=>{},notify:()=>{}}};
    await handlers.get('session_start')({},ctx);
    assert.deepEqual(handlers.get('input')({},ctx),{action:'continue'});

    const sections={};
    handlers.get('before_agent_start')({systemPromptOptions:{sections}},ctx);
    assert.ok(sections.bernard_mem.includes(JSON.stringify(root)));

    const contextTool=tools.find(t=>t.name==='bernard_mem_context');
    const status=await contextTool.execute('call-1',{op:'status'},undefined,undefined,ctx);
    assert.equal(status.structuredContent.memory_root,root);

    handlers.get('session_shutdown')();
    assert.deepEqual(handlers.get('input')({},ctx),{action:'handled'});
    assert.equal(handlers.get('tool_call')().block,true);
  }finally{
    rmSync(work,{recursive:true,force:true});
  }
});
