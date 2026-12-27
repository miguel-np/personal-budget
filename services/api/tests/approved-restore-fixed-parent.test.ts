import {spawn,type ChildProcess} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {describe,expect,it,vi} from 'vitest';
import {prepareOwnedApiChild,prepareOwnedFrontendChild,pauseOwnedApiForRestore,assertOwnedApiPausedForRestore,launchApprovedRestoredApiChild,assertApprovedRestoredApiFenced,readApprovedRestoredApiTopologyProof,assertApprovedRestoredApiFencedAfterRetirement,admitApprovedRestoredApi,prepareOwnedRestoredPolicyStartup,readAdmittedRestoredApiChild,fenceAdmittedRestoredApi,assertOwnedChildrenClosed,proveOwnedChildrenClosed,type OwnedRestoredApiController,type OwnedApiController} from '../../../scripts/maintenance-owned-children.mjs';
import type * as ChildProcessModule from 'node:child_process';
import type * as KernelModule from '../../../scripts/maintenance-owner-kernel-lease.mjs';
import type * as PreflightModule from '../../../scripts/actual-runtime-preflight.js';
import type {RestoreApiPrebindScope,ApprovedRestoreApiPrebind} from '../../../scripts/approved-restore-api-prebind.js';
import type {OwnerKernelGuard} from '../../../scripts/maintenance-owner-kernel-lease.mjs';
import {restoredJournalNames} from '../../../scripts/maintenance-restored-api-provenance.mjs';
import type * as RuntimeLock from '../../../scripts/actual-runtime-lock.mjs';
import {withActualRuntimeLockLease,assertActualRuntimeLockHeld} from '../../../scripts/actual-runtime-lock.mjs';
const restoredParent=vi.hoisted(()=>({spawn:vi.fn(),prebind:vi.fn(),consume:vi.fn(),operation:vi.fn(),prepare:vi.fn(),activate:vi.fn(),complete:vi.fn(),config:vi.fn(),guard:vi.fn(),descriptor:vi.fn(),topology:vi.fn(),retired:vi.fn(),policy:vi.fn()}));
vi.mock('node:child_process',async original=>{const real=await original<typeof ChildProcessModule>();return {...real,spawn:((command:string,args:readonly string[],options:unknown)=>Array.isArray(args)&&args.some(arg=>arg.endsWith('/scripts/maintenance-approved-api-entry.mjs'))&&restoredParent.spawn.getMockImplementation()?restoredParent.spawn(command,args,options):Reflect.apply(real.spawn,undefined,[command,args,options])) as typeof real.spawn};});
vi.mock('../../../scripts/approved-restore-active-policy.ts',()=>({readVerifiedRetiredRestorePolicy:restoredParent.policy}));
vi.mock('../../../scripts/approved-restore-history-retirement.ts',()=>({assertApprovedRestoreRetiredAdmission:restoredParent.retired}));
vi.mock('../../../scripts/approved-restore-postbind-topology.ts',()=>({prepareApprovedRestorePostbindTopology:restoredParent.topology}));
vi.mock('../../../scripts/approved-restore-api-prebind.ts',()=>({assertApprovedRestoreApiPrebind:restoredParent.prebind,consumeApprovedRestoreApiPrebind:restoredParent.consume}));
vi.mock('../../../scripts/approved-restore-review.ts',()=>({assertApprovedRestoreOperationAuthority:restoredParent.operation,prepareApprovedRestoreOperationPostbind:restoredParent.prepare,activateApprovedRestoreOperationPostbind:restoredParent.activate,completeApprovedRestoreOperationPostbind:restoredParent.complete}));
vi.mock('../../../scripts/actual-runtime-preflight.ts',async original=>{const real=await original<typeof PreflightModule>();return {...real,readApprovedLocalConfig:(root:string)=>restoredParent.config.getMockImplementation()?restoredParent.config(root):real.readApprovedLocalConfig(root)};});
vi.mock('../../../scripts/maintenance-owner-kernel-lease.mjs',async original=>{const real=await original<typeof KernelModule>();return {...real,assertOwnerKernelGuard:(...args:Parameters<typeof real.assertOwnerKernelGuard>)=>restoredParent.guard.getMockImplementation()?restoredParent.guard(...args):real.assertOwnerKernelGuard(...args),ownerKernelDescriptor:(...args:Parameters<typeof real.ownerKernelDescriptor>)=>restoredParent.descriptor.getMockImplementation()?restoredParent.descriptor(...args):real.ownerKernelDescriptor(...args)};});
const restoreOwner=vi.hoisted(()=>({verify:vi.fn()}));
vi.mock('../../../scripts/actual-runtime-lock.mjs',async importOriginal=>{
  const real=await importOriginal<typeof RuntimeLock>();
  return {...real,assertApprovedRuntimeOwnerLease:(root:string,lease:unknown,ownerBootId:string)=>
    restoreOwner.verify.getMockImplementation()?restoreOwner.verify(root,lease,ownerBootId):real.assertApprovedRuntimeOwnerLease(root,lease,ownerBootId)};
});


const token='a'.repeat(64),basic='Basic '+Buffer.from('budget:'+token).toString('base64');
const uri=(path:string)=>pathToFileURL(resolve(path)).href;
const contextFor=(id:string)=>createHash('sha256').update('personal-budget:actual:').update(id).digest('hex');
const budgetAKey=contextFor('synthetic-child-a'),movementContext='e'.repeat(64);
async function reserveFixturePort(){const server=createServer();server.listen({host:'127.0.0.1',port:0});await once(server,'listening');const address=server.address();if(!address||typeof address==='string')throw Error('Missing fixture port');const port=address.port;await new Promise<void>(resolve=>server.close(()=>resolve()));return port;}
function ordinarySource(port:number){return `import Fastify from ${JSON.stringify(uri('node_modules/fastify/fastify.js'))};import {serveOwnedApiChild} from ${JSON.stringify(uri('scripts/maintenance-owned-api-lifecycle.mjs'))};
  serveOwnedApiChild(async(trusted)=>{const app=Fastify({serverFactory:trusted.serverFactory});trusted.installOuterAdmission(app);trusted.onMovementContext(()=>${JSON.stringify(movementContext)});app.get('/health',async()=>({status:'ok',service:'personal-budget-api'}));app.get('/api/v1/budgets',async()=>({movementContext:${JSON.stringify(movementContext)}}));return {app,budgetContext:{getActiveBudgetKey:()=>${JSON.stringify(budgetAKey)},refreshBudgets:async()=>[{key:${JSON.stringify(budgetAKey)}}],firstBudgetCreationPending:async()=>false},close:()=>app.close()};},${port});`;}
describe.skipIf(process.platform!=='linux')('fixed restored parent launch: actual disposable IPC and frontend, synthetic owner/prebind/SDK only',()=>{
 it.each(['normal','abort'] as const)('consumes before bind, admits only distinct retired child under fresh lease, exact adoption or abort: %s',async mode=>{
  const root=await mkdtemp(join(tmpdir(),'pb-parent-restored-test-')),parentRoot=resolve('.');
  const frontendPort=await reserveFixturePort(),apiPort=await reserveFixturePort(),browserOrigin='http://127.0.0.1:'+frontendPort,ownerBootId=randomUUID(),operationId=randomUUID();
  await mkdir(join(root,'.local','hardened'),{recursive:true,mode:0o700});const webRoot=join(root,'web');await mkdir(join(webRoot,'dist'),{recursive:true,mode:0o700});await writeFile(join(webRoot,'dist','index.html'),'<!doctype html><title>Synthetic restored pause</title>');
  const refs:ChildProcess[]=[],controllers:OwnedApiController[]=[];function startChild(source:string){const child=spawn(process.execPath,['--import','tsx','--input-type=module','-e',source],{cwd:resolve('.'),stdio:['ignore','ignore','inherit','ipc'],env:{PATH:process.env.PATH}});refs.push(child);return child;}
  const frontendSource=`import {serveOwnedFrontendChild} from ${JSON.stringify(uri('scripts/maintenance-frontend-ipc.mjs'))};import {startOwnedFrontend} from ${JSON.stringify(uri('scripts/maintenance-owned-frontend.mjs'))};serveOwnedFrontendChild(options=>startOwnedFrontend({...options,webRoot:${JSON.stringify(webRoot)}}),${frontendPort});`;
  const get=(path:string)=>fetch(browserOrigin+path,{headers:{authorization:basic,origin:browserOrigin}});
  try{const api=await prepareOwnedApiChild(startChild(ordinarySource(apiPort)),ownerBootId,apiPort);controllers.push(api);expect(await api.start({kind:'require-exact',key:budgetAKey})).toBe(budgetAKey);const frontend=prepareOwnedFrontendChild(startChild(frontendSource),ownerBootId,frontendPort,{frontendPort,magicDnsOrigin:null,localAccessToken:token,allowedOrigins:[browserOrigin]},api.capability);await frontend.start();expect((await get('/api/v1/budgets')).status).toBe(200);
    let retiredController:OwnedRestoredApiController|undefined,retiredInventoryHash:string|undefined,currentLease:unknown;
    const review={ownerBootId,apiBootId:api.capability.bootId,operationId,contextKey:budgetAKey,expectedMovementContext:movementContext},ports={api:apiPort,frontend:frontendPort,private:api.capability.port};
    const marker=Object.freeze({version:2,ownerBootId,imageId:'sha256:'+'1'.repeat(64),platform:'linux/amd64',guard:{dev:'1',ino:'2'},ports});await withActualRuntimeLockLease(root,async lease=>{currentLease=lease;restoreOwner.verify.mockImplementation(async(r:string,l:unknown,b:string)=>{expect(r).toBe(parentRoot);expect(l).toBe(currentLease);expect(b).toBe(ownerBootId);await assertActualRuntimeLockHeld(root,l);return marker;});
      const proof=await pauseOwnedApiForRestore(parentRoot,lease,api,frontend,review);expect(api.state).toBe('closed');expect(frontend.state).toBe('paused');await assertOwnedApiPausedForRestore(parentRoot,lease,proof,review);expect((await get('/api/v1/accounts')).status).toBe(503);
          vi.stubEnv('DOCKER_HTTP_PROXY',undefined);vi.stubEnv('DOCKER_HTTPS_PROXY',undefined);
          const scope=[parentRoot,lease,...Array.from({length:13},()=>Object.freeze({}))] as RestoreApiPrebindScope,prebind=Object.freeze({}) as ApprovedRestoreApiPrebind,guard=Object.freeze({}) as OwnerKernelGuard;
          const inventory=[{fileId:randomUUID(),groupId:randomUUID(),name:'Synthetic restored',deleted:false,encryptKeyId:null}],inventoryDigest=createHash('sha256').update(JSON.stringify(inventory)).digest('hex'),freshApiBootId=randomUUID();
          const view=Object.freeze({ownerBootId,operationId,previousApiBootId:review.apiBootId,freshApiBootId,previousContextKey:review.contextKey,previousMovementContext:review.expectedMovementContext,inventoryDigest,selection:{kind:'selection-required'},ports});
          const topology=Object.freeze({});restoredParent.topology.mockResolvedValue(topology);restoredParent.prebind.mockResolvedValue(view);restoredParent.operation.mockResolvedValue({pausedProof:proof});restoredParent.prepare.mockResolvedValue({});restoredParent.activate.mockResolvedValue(undefined);restoredParent.complete.mockResolvedValue(undefined);
          restoredParent.config.mockImplementation(async()=>({runtime:{identity:{imageId:marker.imageId,platform:marker.platform}},values:{}}));restoredParent.guard.mockImplementation(async()=>marker.guard);restoredParent.descriptor.mockImplementation(async()=>({identity:marker.guard,fd:0}));
          const syntheticSource=`import Fastify from ${JSON.stringify(uri('node_modules/fastify/fastify.js'))};import {serveOwnedApiChild} from ${JSON.stringify(uri('scripts/maintenance-owned-api-lifecycle.mjs'))};
            serveOwnedApiChild(async()=>{throw Error('ordinary forbidden');},${apiPort},async(trusted,_owner,grant)=>{const app=Fastify({serverFactory:trusted.serverFactory});trusted.installOuterAdmission(app);trusted.onMovementContext(()=>null);app.get('/health',async()=>({status:'ok',service:'personal-budget-api'}));app.get('/api/v1/accounts',async()=>({data:[]}));return {app,admitRestored:async()=>{},budgetContext:{getActiveBudgetKey:()=>null,firstBudgetCreationPending:async()=>false},close:()=>app.close(),restoredReadiness:{contextKey:null,status:'budget_selection_required',cacheLocalId:null,assertCacheState:async()=>{},inventoryDigest:grant.inventoryDigest,inventoryKeys:${JSON.stringify(inventory.map(r=>contextFor(r.fileId)))}}};});`;
          restoredParent.spawn.mockImplementation(()=>{const next=spawn(process.execPath,['--import','tsx','--input-type=module','-e',syntheticSource],{cwd:resolve('.'),stdio:['ignore','ignore','inherit','ipc'],env:{PATH:process.env.PATH}});refs.push(next);return next;});
          const evidence=(name:string,n:number)=>({name,identity:{dev:'1',ino:String(n),uid:'1000',gid:'1000',mode:String(0o100600),nlink:'1',size:'48',mtimeNs:'1',ctimeNs:'1'},digest:n.toString(16).padStart(64,'0')});
          restoredParent.consume.mockImplementation(async(...args)=>{const child=args.at(-1) as ChildProcess;expect(args.at(-2)).toBe(prebind);expect(refs.includes(child)).toBe(true);return {view,grant:{version:1,kind:'restored-sdk-startup',ownerBootId,operationId,previousApiBootId:review.apiBootId,freshApiBootId,previousContextKey:review.contextKey,previousMovementContext:review.expectedMovementContext,childPid:child.pid,parentPid:process.pid,installedRecordHash:'3'.repeat(64),enrollmentRecordHash:'4'.repeat(64),imageId:marker.imageId,platform:marker.platform,cacheIdentity:{dev:'1',ino:'7',uid:'1000',gid:'1000',mode:String(0o40700)},inventoryDigest,inventory,probeDirectory:'/tmp/pb-restored-inventory-probe-test01',markers:['intent','actual-started','inventory-observed'].map(p=>'.full-restore-preserved-startup-'+operationId+'.'+p+'.json').concat(['intent','created'].map(p=>'.full-restore-preserved-cache-'+operationId+'.'+p+'.json')).map((n,i)=>evidence(n,i+2)),journalRecords:restoredJournalNames.map((name,i)=>evidence(name,100+i)),lock:evidence('.runtime-operation.lock',50)}};});
          const restored=await launchApprovedRestoredApiChild(scope,prebind,guard);retiredController=restored;retiredInventoryHash=inventoryDigest;
          {expect(restored.state).toBe('fenced-ready');expect(restored.bootId).toBe(freshApiBootId);expect(await assertApprovedRestoredApiFenced(scope,prebind,restored)).toEqual({status:'budget_selection_required',contextKey:null,movementContext:null,inventoryDigest,cacheLocalId:null});
            expect(readApprovedRestoredApiTopologyProof(scope,prebind,restored)).toBe(topology);expect(restoredParent.topology).toHaveBeenCalledOnce();expect(restoredParent.consume).toHaveBeenCalledOnce();expect(restoredParent.activate).toHaveBeenCalledOnce();expect(restoredParent.complete).toHaveBeenCalledOnce();expect((await get('/api/v1/accounts')).status).toBe(503);await expect(launchApprovedRestoredApiChild(scope,prebind,guard)).rejects.toThrow();await expect(assertApprovedRestoredApiFenced(scope,prebind,{})).rejects.toThrow();expect('capability' in restored).toBe(false);}

    });
    if(!retiredController||!retiredInventoryHash)throw Error('Missing fixture restored controller');
    const restored=retiredController,inventoryDigest=retiredInventoryHash,retiredProof=Object.freeze({});
    await withActualRuntimeLockLease(root,async freshLease=>{currentLease=freshLease;restoredParent.retired.mockImplementation(async(r,l,p,c)=>{expect(r).toBe(parentRoot);expect(l).toBe(freshLease);expect(p).toBe(retiredProof);expect(c).toBe(restored);const ready=await assertApprovedRestoredApiFencedAfterRetirement(parentRoot,freshLease,restored,ownerBootId,operationId,restored.bootId);return {version:1,kind:'retired-restore-admission',ownerBootId,operationId,freshApiBootId:restored.bootId,retiredHistoryHash:'9'.repeat(64),policyHash:'8'.repeat(64),inventoryDigest,contextKey:ready.contextKey,movementContext:ready.movementContext,cacheLocalId:ready.cacheLocalId};});
      const operational=await admitApprovedRestoredApi(parentRoot,freshLease,retiredProof,restored);controllers.push(operational);expect(operational.state).toBe('ready');expect(operational.capability.bootId).toBe(restored.bootId);expect(operational.capability.port).toBe(ports.private);expect(restored.state).toBe('admitted');expect(readAdmittedRestoredApiChild(restored,operational,ownerBootId)).toBe(refs.at(-1));expect(()=>readAdmittedRestoredApiChild(restored,api,ownerBootId)).toThrow();await expect(admitApprovedRestoredApi(parentRoot,freshLease,retiredProof,restored)).rejects.toThrow();await expect(restored.fence()).rejects.toThrow();
      if(mode==='abort'){
        const exactChild=readAdmittedRestoredApiChild(restored,operational,ownerBootId),direct='http://127.0.0.1:'+apiPort+'/api/v1/accounts';
        await expect(fenceAdmittedRestoredApi(restored,api)).rejects.toThrow();
        expect((await fetch(direct)).status).toBe(200);
        // Closing the parent relay alone leaves the direct child reachable.
        await operational.abandon();expect((await fetch(direct)).status).toBe(200);
        const exited=once(exactChild,'exit');await fenceAdmittedRestoredApi(restored,operational);expect(exactChild.connected).toBe(false);await exited;
        await expect(fetch(direct)).rejects.toThrow();expect(()=>readAdmittedRestoredApiChild(restored,operational,ownerBootId)).toThrow();
        await expect(admitApprovedRestoredApi(parentRoot,freshLease,retiredProof,restored)).rejects.toThrow();
        expect((await get('/api/v1/accounts')).status).toBe(503);await frontend.close();return;
      }
      await frontend.resume(operational.capability);expect((await get('/api/v1/accounts')).status).toBe(200);const later=randomUUID();await frontend.pause(later);await operational.drain(later);await operational.close();await frontend.close();await assertOwnedChildrenClosed(await proveOwnedChildrenClosed(operational,frontend,ownerBootId,ports),ownerBootId,ports);
    });
  }finally{restoreOwner.verify.mockReset();for(const mock of Object.values(restoredParent))mock.mockReset();vi.unstubAllEnvs();const closing=controllers.filter(c=>c.state!=='closed').map(c=>c.abandon().catch(()=>undefined));for(const child of refs){if(child.exitCode!==null||child.signalCode!==null)continue;const exited=once(child,'exit');if(child.connected)child.disconnect();const done=await Promise.race([exited.then(()=>true),new Promise<false>(resolve=>setTimeout(()=>resolve(false),1500))]);if(!done){child.kill('SIGTERM');await exited;}}await Promise.all(closing);await rm(root,{recursive:true,force:true});}
 },60000);
 it('ordinary restarted child receives distinct verified policy receipt and no automatic selection',async()=>{
   const root=await mkdtemp(join(tmpdir(),'pb-parent-restored-policy-test-')),parentRoot=resolve('.'),port=await reserveFixturePort(),ownerBootId=randomUUID();await mkdir(join(root,'.local','hardened'),{recursive:true,mode:0o700});
   const source=`import Fastify from ${JSON.stringify(uri('node_modules/fastify/fastify.js'))};import {serveOwnedApiChild} from ${JSON.stringify(uri('scripts/maintenance-owned-api-lifecycle.mjs'))};serveOwnedApiChild(async()=>{throw Error('ordinary forbidden');},${port},undefined,async(trusted,_owner,policy)=>{if(policy.kind!=='restored-cache-policy')throw Error('wrong receipt');const app=Fastify({serverFactory:trusted.serverFactory});trusted.installOuterAdmission(app);trusted.onMovementContext(()=>null);app.get('/health',async()=>({status:'ok',service:'personal-budget-api'}));return {app,budgetContext:{getActiveBudgetKey:()=>null,firstBudgetCreationPending:async()=>false},close:()=>app.close()};});`;
   const child=spawn(process.execPath,['--import','tsx','--input-type=module','-e',source],{cwd:resolve('.'),stdio:['ignore','ignore','inherit','ipc'],env:{PATH:process.env.PATH}}),exited=once(child,'exit');let api:OwnedApiController|undefined;
   try{api=await prepareOwnedApiChild(child,ownerBootId,port);const identity={imageId:'sha256:'+'1'.repeat(64),platform:'linux/amd64'},marker={ownerBootId,...identity};
     await withActualRuntimeLockLease(root,async lease=>{restoreOwner.verify.mockImplementation(async(r:string,l:unknown,b:string)=>{expect(r).toBe(parentRoot);expect(l).toBe(lease);expect(b).toBe(ownerBootId);await assertActualRuntimeLockHeld(root,l);return marker;});
       restoredParent.policy.mockResolvedValue({policy:{kind:'ordinary-existing'},history:null,policyHash:null});expect(await prepareOwnedRestoredPolicyStartup(parentRoot,lease,api!,ownerBootId)).toBeUndefined();
       const operationId=randomUUID(),retiredHistoryHash='8'.repeat(64),policyHash='9'.repeat(64);restoredParent.policy.mockResolvedValue({policy:{kind:'restored-split'},history:{record:{operationId,...identity},retiredHistoryHash},policyHash});
       const receipt=await prepareOwnedRestoredPolicyStartup(parentRoot,lease,api!,ownerBootId);expect(receipt).toMatchObject({operationId,ownerBootId,apiBootId:api!.capability.bootId,childPid:child.pid,parentPid:process.pid,retiredHistoryHash,policyHash});
       expect(await api!.start({kind:'observe-current'},receipt)).toBeNull();await expect(prepareOwnedRestoredPolicyStartup(parentRoot,lease,api!,ownerBootId)).rejects.toThrow();const id=randomUUID();await api!.drain(id);await api!.close();
     });
   }finally{restoreOwner.verify.mockReset();for(const mock of Object.values(restoredParent))mock.mockReset();if(api&&api.state!=='closed')await api.abandon().catch(()=>undefined);if(child.connected)child.disconnect();await exited;await rm(root,{recursive:true,force:true});}
 });

});
