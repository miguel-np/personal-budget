import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { describe, expect, it,vi } from 'vitest';
import { observeLocalChildExit,selectApprovedLauncher,runOwnedLauncherSession } from '../../../scripts/start-local-approved.js';

describe('local launcher child completion', () => {
  it('resolves after disconnecting the readiness IPC channel and a normal process exit', async () => {
    const child = spawn(process.execPath, ['-e',
      "process.on('disconnect', () => process.exit(0)); process.send({ status: 'ready' });",
    ], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    try {
      const completed = observeLocalChildExit(child);
      await once(child, 'message');
      child.disconnect();
      await expect(completed).resolves.toBe(0);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }
  });

  it('preserves a nonzero exit code instead of declaring shutdown successful', async () => {
    const child = spawn(process.execPath, ['-e', 'process.exit(7)'], { stdio: 'ignore' });
    await expect(observeLocalChildExit(child)).resolves.toBe(7);
  });
});

describe.skipIf(process.platform!=='linux')('owned launcher real parent signal lifecycle', () => {
  async function fixture(mode:'ready'|'starting'|'unexpected'){
    const entry=new URL('../../../scripts/start-local-approved.js',import.meta.url).href.replace(/\.js$/u,'.ts');
    const source=`
      import { runOwnedLauncherSession } from ${JSON.stringify(entry)};
      import { spawn } from 'node:child_process';
      import { once } from 'node:events';
      const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
      const mode=${JSON.stringify(mode)};
      let shutdownCalls=0;
      const result=await runOwnedLauncherSession(async()=>{
        const worker=spawn(process.execPath,['-e',
          "process.on('message',m=>{if(m==='close')setTimeout(()=>process.exit(0),100);});process.on('disconnect',()=>process.exit(0));process.send('ready');"
        ],{detached:true,stdio:['ignore','ignore','ignore','ipc']});
        const exited=once(worker,'exit');await once(worker,'message');
        process.send({kind:'starting',worker:worker.pid});
        if(mode==='starting')await wait(250);
        if(mode==='unexpected')setTimeout(()=>worker.send('close'),50);
        return {childExit:exited.then(()=>undefined),shutdown:async()=>{
          shutdownCalls++;process.send({kind:'shutdown',count:shutdownCalls});
          if(worker.exitCode===null&&worker.signalCode===null)worker.send('close');
          const [code,signal]=await exited;
          if(code!==0||signal!==null)throw Error('fixture owned worker did not close normally');
        }};
      },()=>process.send({kind:'ready'}));
      process.send({kind:'done',result,shutdownCalls},()=>process.disconnect());
    `;
    const child=spawn(process.execPath,['--import','tsx','--input-type=module','-e',source],{detached:true,stdio:['ignore','ignore','pipe','ipc']});
    const messages:{kind:string;result?:number;shutdownCalls?:number;count?:number}[]=[];
    const exited=once(child,'exit');
    child.on('message',message=>messages.push(message as (typeof messages)[number]));
    async function until(kind:string){await expect.poll(()=>messages.some(message=>message.kind===kind),{timeout:4000}).toBe(true);}
    async function cleanup(){if(child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');await exited;}}
    return {child,messages,until,exited,cleanup};
  }
  it.each(['ready','starting'] as const)('handles repeated signals during %s without force, closes exactly once',async mode=>{
    const f=await fixture(mode);
    try{
      await f.until(mode==='ready'?'ready':'starting');
      // Model terminal Ctrl+C to the foreground process group, not just its leader.
      process.kill(-f.child.pid!,'SIGTERM');await f.until('shutdown');process.kill(-f.child.pid!,'SIGINT');
      await expect(f.exited).resolves.toEqual([0,null]);
      expect(f.messages.filter(message=>message.kind==='shutdown')).toEqual([{kind:'shutdown',count:1}]);
      expect(f.messages.at(-1)).toEqual({kind:'done',result:0,shutdownCalls:1});
      if(mode==='starting')expect(f.messages.some(message=>message.kind==='ready')).toBe(false);
    }finally{await f.cleanup();}
  });
  it('does not present unexpected owned child exit as successful shutdown',async()=>{
    const f=await fixture('unexpected');
    try{
      await expect(f.exited).resolves.toEqual([0,null]);
      expect(f.messages.at(-1)).toEqual({kind:'done',result:1,shutdownCalls:1});
    }finally{await f.cleanup();}
  });
});

describe('approved launcher mode selection',()=>{
  it('still closes the exact owned session if displaying readiness fails',async()=>{
    const shutdown=vi.fn(async()=>undefined);
    await expect(runOwnedLauncherSession(async()=>({childExit:new Promise<void>(()=>undefined),shutdown}),()=>{throw Error('fixture output failed');})).rejects.toThrow('fixture output failed');
    expect(shutdown).toHaveBeenCalledOnce();
  });

  it('uses the owned entry only after a positively verified prerequisite',async()=>{
    const prerequisite=vi.fn(async()=>undefined),owned=vi.fn(async()=>0),standalone=vi.fn(async()=>1);
    await expect(selectApprovedLauncher(prerequisite,owned,standalone)).resolves.toBe(0);
    expect(owned).toHaveBeenCalledOnce();expect(standalone).not.toHaveBeenCalled();
  });
  it('permits standalone only when the optional prerequisite fails before owner creation',async()=>{
    const prerequisite=vi.fn(async()=>{throw Error('fixture prerequisite unavailable');}),owned=vi.fn(async()=>0),standalone=vi.fn(async()=>1);
    await expect(selectApprovedLauncher(prerequisite,owned,standalone)).resolves.toBe(1);
    expect(owned).not.toHaveBeenCalled();expect(standalone).toHaveBeenCalledOnce();
  });
  it('never falls back after owned startup uncertainty, even when standalone would succeed',async()=>{
    const prerequisite=vi.fn(async()=>undefined),owned=vi.fn(async()=>{throw Error('fixture owner marker uncertain');}),standalone=vi.fn(async()=>0);
    await expect(selectApprovedLauncher(prerequisite,owned,standalone)).rejects.toThrow('fixture owner marker uncertain');
    expect(standalone).not.toHaveBeenCalled();
  });
});
