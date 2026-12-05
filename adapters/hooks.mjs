import {jsonObject,readInput,emitJson,normalizeError,exitCode} from './runtime.mjs';
import {getHookHarness,formatHarnessHookFailure} from './harnesses/registry.mjs';
import {supportsClaudeHook} from './harnesses/claude.mjs';

export function supportsHook(event,client='claude'){
  const harness=getHookHarness(client);
  return harness.hook.supports(event);
}

export function formatHookFailure(client,error){
  return formatHarnessHookFailure(client,error);
}

/** Dispatch hook payload preparation to the target harness module. */
export async function prepareHook(event,options={}){
  const client=options.client||'claude';
  const harness=getHookHarness(client);
  return harness.hook.prepare(event,{...options,client});
}

export async function runHook(options={}){
  const client=options.client||'claude';
  let prepared;
  try{
    const event=jsonObject(await readInput(options.input||process.stdin),'hook stdin');
    prepared=await prepareHook(event,{...options,client});
    await emitJson(options.output||process.stdout,prepared.output);
    prepared.emitted?.();
    return {emitted:!!prepared.emitted};
  }catch(error){
    // Never output a success/"loaded" marker on assembly, database or stdout failure.
    throw Object.assign(error,{hookFailure:true,hookClient:client});
  }finally{prepared?.close();}
}

export async function hookMain(options={}){
  const client=options.client||'claude';
  try{await runHook({...options,client});return 0;}
  catch(error){
    try{await emitJson(options.output||process.stdout,formatHarnessHookFailure(client,error));}
    catch{return exitCode(error);}
    await emitJson(process.stderr,{error:normalizeError(error)}).catch(()=>{});return 0;
  }
}

export {supportsClaudeHook};
export default runHook;
