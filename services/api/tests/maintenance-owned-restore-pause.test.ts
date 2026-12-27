import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { prepareOwnedApiChild, prepareOwnedFrontendChild, proveOwnedChildrenClosed, assertOwnedChildrenClosed, proveOwnedApiPausedForBackup, assertOwnedApiPausedForBackup, proveOwnedApiReadyForRotation, pauseOwnedApiForRestore, assertOwnedApiPausedForRestore, attachOwnedApiRestoreIpc, isOwnedApiExpectedRestoreExit, type OwnedApiController } from '../../../scripts/maintenance-owned-children.mjs';
import { token, basic, uri, budgetAKey, childSource, reserveFixturePort } from './maintenance-owned-api-fixture.js';
import type * as RuntimeLock from '../../../scripts/actual-runtime-lock.mjs';
import { withActualRuntimeLockLease, assertActualRuntimeLockHeld } from '../../../scripts/actual-runtime-lock.mjs';
const restoreOwner=vi.hoisted(()=>({verify:vi.fn()}));
vi.mock('../../../scripts/actual-runtime-lock.mjs',async importOriginal=>{
  const real=await importOriginal<typeof RuntimeLock>();
  return {...real,assertApprovedRuntimeOwnerLease:(root:string,lease:unknown,ownerBootId:string)=>
    restoreOwner.verify.getMockImplementation()?restoreOwner.verify(root,lease,ownerBootId):real.assertApprovedRuntimeOwnerLease(root,lease,ownerBootId)};
});

describe.skipIf(process.platform!=='linux')('distinct restore-purpose owned pause (real disposable children, owner authority mocked only after actual lease rejection)',()=>{
  it.each(['valid','stale'] as const)('checks the actual drained context and rejects wrong-purpose reuse: %s',async mode=>{
    const root=await mkdtemp(join(tmpdir(),'pb-parent-owned-restore-pause-'));
    const frontendPort=await reserveFixturePort(),apiPort=await reserveFixturePort();
    const browserOrigin='http://127.0.0.1:'+frontendPort,ownerBootId=randomUUID(),operationId=randomUUID();
    for(const dir of ['cache','state','inbox','.local/hardened/backups','.local/hardened/actual-server-data','.local/hardened/app-state','.local/hardened/actual-api'])
      await mkdir(join(root,dir),{recursive:true,mode:0o700});
    const webRoot=join(root,'web');await mkdir(join(webRoot,'dist'),{recursive:true,mode:0o700});
    await writeFile(join(webRoot,'dist','index.html'),'<!doctype html><title>Synthetic restore pause</title>');
    const refs:ChildProcess[]=[],controllers:OwnedApiController[]=[];
    const spawnApi=()=>{const child=spawn(process.execPath,['--import','tsx','--input-type=module','-e',childSource(root,false,browserOrigin,apiPort,true,true)],{
      cwd:resolve('.'),stdio:['ignore','ignore','ignore','ipc'],env:{PATH:process.env.PATH}});refs.push(child);return child;};
    const frontendSource=`
      import {serveOwnedFrontendChild} from ${JSON.stringify(uri('scripts/maintenance-frontend-ipc.mjs'))};
      import {startOwnedFrontend} from ${JSON.stringify(uri('scripts/maintenance-owned-frontend.mjs'))};
      serveOwnedFrontendChild(options=>startOwnedFrontend({...options,webRoot:${JSON.stringify(webRoot)}}),${frontendPort});
    `;
    const get=async(path:string)=>fetch(browserOrigin+path,{headers:{authorization:basic,origin:browserOrigin}});
    try{
      const originalApiChild=spawnApi();
      const api=await prepareOwnedApiChild(originalApiChild,ownerBootId,apiPort);controllers.push(api);
      expect(await api.start({kind:'require-exact',key:budgetAKey})).toBe(budgetAKey);
      const callbacks={listSelections:async()=>[],prepareReview:async()=>{throw Error('not a restore review');},afterReservation:()=>{throw Error('unexpected delivery');}};
      await expect(attachOwnedApiRestoreIpc({...api},ownerBootId,callbacks)).rejects.toThrow();
      await expect(attachOwnedApiRestoreIpc(api,randomUUID(),callbacks)).rejects.toThrow();
      const restoreBridge=await attachOwnedApiRestoreIpc(api,ownerBootId,callbacks);
      expect(restoreBridge.state).toBe('inert');
      await expect(attachOwnedApiRestoreIpc(api,ownerBootId,callbacks)).rejects.toThrow();
      await restoreBridge.enable();expect(restoreBridge.state).toBe('enabled');
      const child=spawn(process.execPath,['--import','tsx','--input-type=module','-e',frontendSource],{
        cwd:resolve('.'),stdio:['ignore','ignore','ignore','ipc'],env:{PATH:process.env.PATH}});
      refs.push(child);
      const frontend=prepareOwnedFrontendChild(child,ownerBootId,frontendPort,{frontendPort,magicDnsOrigin:null,localAccessToken:token,allowedOrigins:[browserOrigin]},api.capability);
      await frontend.start();
      const response=await get('/api/v1/budgets');expect(response.status).toBe(200);
      const {movementContext}=await response.json() as {movementContext:string};
      expect(movementContext).toMatch(/^[a-f0-9]{64}$/u);
      const review={ownerBootId,apiBootId:api.capability.bootId,operationId,contextKey:budgetAKey,expectedMovementContext:mode==='stale'?'e'.repeat(64):movementContext};
      const ports={api:apiPort,frontend:frontendPort,private:api.capability.port};
      await withActualRuntimeLockLease(root,async lease=>{
        // Ordinary lease is never a production owner authorization.
        await expect(pauseOwnedApiForRestore(root,lease,api,frontend,review)).rejects.toThrow();
        expect(api.state).toBe('ready');expect(frontend.state).toBe('open');
        expect(isOwnedApiExpectedRestoreExit(api,ownerBootId,originalApiChild)).toBe(false);
        // Fixture authority only: actual lease still verified, real children,
        // context and network fencing below are not mocked.
        let marker=Object.freeze({version:2,ownerBootId,imageId:'sha256:'+'1'.repeat(64),platform:'linux/amd64',guard:{dev:'1',ino:'2'},ports});
        restoreOwner.verify.mockImplementation(async(r:string,l:unknown,b:string)=>{
          expect(r).toBe(root);expect(l).toBe(lease);expect(b).toBe(ownerBootId);
          await assertActualRuntimeLockHeld(r,l);
          return marker;
        });
        if(mode==='stale'){
          await expect(pauseOwnedApiForRestore(root,lease,api,frontend,review)).rejects.toThrow();
          expect(api.state).toBe('drained');expect(frontend.state).toBe('paused');
          expect(restoreBridge.state).toBe('closed');
          expect(isOwnedApiExpectedRestoreExit(api,ownerBootId,originalApiChild)).toBe(false);
          await expect(proveOwnedApiPausedForBackup(api,frontend,ownerBootId,operationId,ports)).rejects.toThrow();
          return;
        }
        let observerResult:boolean|undefined;
        originalApiChild.once('exit',()=>{observerResult=isOwnedApiExpectedRestoreExit(api,ownerBootId,originalApiChild);});
        const proof=await pauseOwnedApiForRestore(root,lease,api,frontend,review);
        expect(observerResult).toBe(true);
        expect(isOwnedApiExpectedRestoreExit(api,ownerBootId,originalApiChild)).toBe(true);
        expect(isOwnedApiExpectedRestoreExit(api,randomUUID(),originalApiChild)).toBe(false);
        expect(isOwnedApiExpectedRestoreExit(api,ownerBootId,child)).toBe(false);
        expect(isOwnedApiExpectedRestoreExit({...api},ownerBootId,originalApiChild)).toBe(false);
        expect(JSON.stringify(proof)).toBe('{}');
        expect(api.state).toBe('closed');expect(frontend.state).toBe('paused');
        expect(restoreBridge.state).toBe('closed');
        await assertOwnedApiPausedForRestore(root,lease,proof,review);
        await expect(assertOwnedApiPausedForRestore(root,lease,{...proof},review)).rejects.toThrow();
        await expect(assertOwnedApiPausedForRestore(root,lease,proof,{...review,operationId:randomUUID()})).rejects.toThrow();
        await expect(assertOwnedApiPausedForRestore(root,lease,proof,{...review,expectedMovementContext:'f'.repeat(64)})).rejects.toThrow();
        await expect(assertOwnedApiPausedForRestore(root,lease,proof,{...review,apiBootId:randomUUID()})).rejects.toThrow();
        await expect(assertOwnedApiPausedForRestore(root,lease,proof,{...review,ownerBootId:randomUUID()})).rejects.toThrow();
        await expect(assertOwnedApiPausedForRestore(root,{} as RuntimeLock.ActualRuntimeLockLease,proof,review)).rejects.toThrow();
        await expect(pauseOwnedApiForRestore(root,lease,api,frontend,review)).rejects.toThrow();
        await expect(proveOwnedApiPausedForBackup(api,frontend,ownerBootId,operationId,ports)).rejects.toThrow();
        await expect(assertOwnedApiPausedForBackup(proof,ownerBootId,operationId,ports,api.capability.bootId)).rejects.toThrow();
        const original=marker;marker=Object.freeze({...marker});
        await expect(assertOwnedApiPausedForRestore(root,lease,proof,review)).rejects.toThrow();
        marker=original;
        let foreignBytes=0;
        const foreign=createServer(socket=>{socket.on('data',data=>{foreignBytes+=data.length;});socket.destroy();});
        foreign.listen({host:'127.0.0.1',port:ports.private,exclusive:true});await once(foreign,'listening');
        try{await expect(assertOwnedApiPausedForRestore(root,lease,proof,review)).rejects.toThrow();expect(foreignBytes).toBe(0);}
        finally{await new Promise<void>(resolve=>foreign.close(()=>resolve()));}
        expect((await get('/api/v1/accounts')).status).toBe(503);
        const fresh=await prepareOwnedApiChild(spawnApi(),ownerBootId,apiPort,ports.private);controllers.push(fresh);
        expect(await fresh.start({kind:'require-exact-fenced',key:budgetAKey,operationId})).toBe(budgetAKey);
        // A restored operation cannot masquerade as a verified C1 rotation.
        await expect(proveOwnedApiReadyForRotation(fresh,frontend,ownerBootId,operationId,ports,budgetAKey)).rejects.toThrow();
        await fresh.admit(operationId,budgetAKey); // fixture cleanup only
        await frontend.resume(fresh.capability);
        expect(isOwnedApiExpectedRestoreExit(api,ownerBootId,originalApiChild)).toBe(false);
        await expect(assertOwnedApiPausedForRestore(root,lease,proof,review)).rejects.toThrow();
        expect((await get('/api/v1/accounts')).status).toBe(200);
        // A later independent backup retains its ordinary proof path.
        const later=randomUUID();
        await frontend.pause(later);await fresh.drain(later);await fresh.close();
        const laterProof=await proveOwnedApiPausedForBackup(fresh,frontend,ownerBootId,later,ports);
        await assertOwnedApiPausedForBackup(laterProof,ownerBootId,later,ports,fresh.capability.bootId);
        await expect(assertOwnedApiPausedForRestore(root,lease,laterProof,{...review,operationId:later,apiBootId:fresh.capability.bootId})).rejects.toThrow();
        await frontend.close();
        await assertOwnedChildrenClosed(await proveOwnedChildrenClosed(fresh,frontend,ownerBootId,ports),ownerBootId,ports);
      });
    }finally{
      restoreOwner.verify.mockReset();
      const closing=controllers.filter(controller=>controller.state!=='closed').map(controller=>controller.abandon().catch(()=>undefined));
      for(const child of refs){
        if(child.exitCode!==null||child.signalCode!==null)continue;
        const exited=once(child,'exit');if(child.connected)child.disconnect();
        const done=await Promise.race([exited.then(()=>true),new Promise<false>(resolve=>setTimeout(()=>resolve(false),1500))]);
        if(!done){child.kill('SIGTERM');await exited;}
      }
      await Promise.all(closing);await rm(root,{recursive:true,force:true});
    }
  },60000);
});
