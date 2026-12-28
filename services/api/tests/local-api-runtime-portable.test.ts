import { mkdir, mkdtemp, realpath, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createLocalApiRuntime, createRestoredLocalApiRuntime, createRestoredPolicyLocalApiRuntime } from '../src/local-api-runtime.js';
import type { TrustedApiRuntime } from '../src/app.js';

async function fixture(){
  const root=await realpath(await mkdtemp(join(tmpdir(),'personal-budget-runtime-lifecycle-')));
  const cache=join(root,'cache'),state=join(root,'state');
  await mkdir(cache,{mode:0o700});await mkdir(state,{mode:0o700});
  const env={PERSONAL_BUDGET_RUNTIME_MODE:'isolated',PERSONAL_BUDGET_ISOLATED_ROOT:root,NODE_ENV:'test',
    ACTUAL_DATA_DIR:cache,APP_STATE_DIR:state,ACTUAL_SERVER_URL:'http://127.0.0.1:9',APP_HOST:'127.0.0.1',APP_PORT:'3000'};
  return {root,cache,state,env};
}
it('disconnected local API construction keeps state/cache disjoint, unselected, and closes once without listening',async()=>{
  const f=await fixture();let runtime:Awaited<ReturnType<typeof createLocalApiRuntime>>|undefined;
  try{
    runtime=await createLocalApiRuntime(f.root,f.env);
    expect(runtime.app.server.listening).toBe(false);expect(runtime.budgetContext.getActiveBudgetKey()).toBeNull();
    expect(runtime.config.actualDataDir).toBe(join(f.state,'.unselected'));expect(runtime.config.appStateDir).toBe(f.state);expect(runtime.config.actualCacheDir).toBe(f.cache);
    expect(runtime.config.actualServerURL).toBe('http://127.0.0.1:9');
    expect((await runtime.app.inject({url:'/health'})).statusCode).toBe(200);
    const closing=runtime.close();expect(runtime.close()).toBe(closing);await closing;
    expect(await readdir(f.cache)).toEqual([]);
  }finally{await runtime?.close();await rm(f.root,{recursive:true,force:true});}
});
it('isolated launcher cannot accept trusted owner transport or manufacture restored admission',async()=>{
  const f=await fixture();
  try{
    const forged={} as TrustedApiRuntime;
    await expect(createLocalApiRuntime(f.root,f.env,forged)).rejects.toThrow('Owned API transport requires a verified approved launcher.');
    await expect(createRestoredLocalApiRuntime(f.root,f.env,forged,{})).rejects.toThrow('Restored runtime unavailable.');
    await expect(createRestoredPolicyLocalApiRuntime(f.root,f.env,forged,{})).rejects.toThrow('Restored policy startup unavailable.');
    const approved={...f.env,PERSONAL_BUDGET_RUNTIME_MODE:'approved'};
    await expect(createRestoredLocalApiRuntime(f.root,approved,forged,{})).rejects.toThrow('Restored SDK startup authority unavailable.');
    await expect(createRestoredPolicyLocalApiRuntime(f.root,approved,forged,{})).rejects.toThrow('Restored history and child admission could not be verified.');
    expect(await readdir(f.cache)).toEqual([]);expect(await readdir(f.state)).toEqual([]);
  }finally{await rm(f.root,{recursive:true,force:true});}
});
