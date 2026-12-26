import { strict as assert } from 'node:assert';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { preview, type Plugin, type PreviewServer } from 'vite';
import { localPreviewParts } from '../../../apps/web/local-preview.mjs';
import { acceptsLocalCredential, localAccessChallenge } from '@personal-budget/app-config/local-access';
import type { ActualBudgetAdapter } from '@personal-budget/actual-adapter';
import type { buildApp as BuildApp } from '../../../services/api/src/app.js';
import type { loadConfig as LoadConfig } from '../../../services/api/src/config.js';
import type { BudgetContextManager as Manager } from '../../../services/api/src/budget-context.js';
import type { readBackupInventory as ReadInventory } from '../../../services/api/src/backup-inventory.js';
import type { readBackupCreationFilesystem as ReadFilesystem } from '../../../services/api/src/backup-creation-filesystem.js';
import type { BackupCreationReservation, BackupCreationRuntime } from '../../../services/api/src/backup-creation.js';
import type { validateRequestBoundary as ValidateBoundary } from '../../../services/api/src/request-boundary.js';

type Reservation=BackupCreationReservation;
const statusPath='/api/v1/backups/maintenance-status';
const createCommit='/api/v1/backups/create/commit';
const encryptedFixture='synthetic encrypted fixture only';
const syntheticBudgets=[
  {cloudFileId:'synthetic-a',syncId:'synthetic-sync-a',name:'Presupuesto sintético A'},
  {cloudFileId:'synthetic-b',syncId:'synthetic-sync-b',name:'Presupuesto sintético B'},
];
async function modules(){
  const [app,config,context,inventory,filesystem,boundary]=await Promise.all([
    import(new URL('../../../services/api/dist/app.js',import.meta.url).href) as Promise<{buildApp:typeof BuildApp}>,
    import(new URL('../../../services/api/dist/config.js',import.meta.url).href) as Promise<{loadConfig:typeof LoadConfig}>,
    import(new URL('../../../services/api/dist/budget-context.js',import.meta.url).href) as Promise<{BudgetContextManager:typeof Manager}>,
    import(new URL('../../../services/api/dist/backup-inventory.js',import.meta.url).href) as Promise<{readBackupInventory:typeof ReadInventory}>,
    import(new URL('../../../services/api/dist/backup-creation-filesystem.js',import.meta.url).href) as Promise<{readBackupCreationFilesystem:typeof ReadFilesystem}>,
    import(new URL('../../../services/api/dist/request-boundary.js',import.meta.url).href) as Promise<{validateRequestBoundary:typeof ValidateBoundary}>,
  ]);
  return {...app,...config,...context,...inventory,...filesystem,...boundary};
}
async function ephemeralPort(){
  const server=createServer();server.listen(0,'127.0.0.1');await once(server,'listening');
  const address=server.address();if(!address||typeof address==='string')throw new Error('Synthetic port unavailable.');
  await new Promise<void>(resolve=>server.close(()=>resolve()));return address.port;
}
async function fixtureDirectories(withArchive:boolean) {
  const root=await mkdtemp(join(tmpdir(),'pb-browser-maintenance-contract-'));
  const hardened=join(root,'.local','hardened'),backups=join(hardened,'backups'),actual=join(hardened,'actual-server-data'),appState=join(hardened,'app-state'),legacy=join(hardened,'actual-api');
  const label='personal-budget-20261226T120000Z-'+randomUUID()+'.tar.gz.enc';
  await mkdir(backups,{recursive:true,mode:0o700});
  for(const path of [actual,appState,legacy])await mkdir(path,{mode:0o700});
  await writeFile(join(actual,'fixture'),'synthetic',{mode:0o600});
  if(withArchive){
    await writeFile(join(backups,label),encryptedFixture,{mode:0o600});
    await writeFile(join(backups,label+'.sha256'),'synthetic checksum fixture',{mode:0o600});
    await writeFile(join(hardened,'backup-key.bin'),Buffer.alloc(32),{mode:0o600});
  }
  return {root,hardened,backups,actual,appState,legacy,label};
}
function json(reply:ServerResponse,status:number,body:unknown,headers:Record<string,string>={}){
  reply.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'",...headers});
  reply.end(JSON.stringify(body));
}
/** Synthetic parent status only. The actual inventory/preview/commit HTTP
 * routes are always handled by the real compiled Fastify app. No owner,
 * encrypted archive engine or TLS transition is simulated as proof. */
function statusFrontend(origin:string,token:string,port:number,validate:typeof ValidateBoundary){
  let current:unknown=null,paused=false;
  const statusReads:string[]=[];
  const gate=(request:IncomingMessage,response:ServerResponse,next:()=>void)=>{
    const exact=request.url===statusPath;
    const dynamic=request.url?.startsWith('/api/')||request.url==='/ready'||request.url==='/health';
    if(!exact&&!(paused&&dynamic)){next();return;}
    const boundary=validate({method:request.method??'GET',headers:request.headers,rawHeaders:request.rawHeaders,
      allowedOrigins:[origin],apiPort:port,environment:'production'});
    if(!boundary.allowed){json(response,boundary.statusCode,{error:{code:boundary.code,message:boundary.message}});return;}
    if(!acceptsLocalCredential(token)(request.headers.authorization)){
      json(response,401,{error:{code:'AUTH_REQUIRED'}},{'WWW-Authenticate':localAccessChallenge});return;
    }
    if(exact&&request.method==='GET'){
      statusReads.push(statusPath);json(response,200,{data:current});return;
    }
    json(response,503,{error:{code:'MAINTENANCE_PENDING',message:'Mantenimiento sintético'}});
  };
  const plugin:Plugin={name:'synthetic-parent-maintenance-status',enforce:'pre',configurePreviewServer(server){server.middlewares.use(gate);}};
  return {plugin,statusReads,setStatus:(value:unknown)=>{current=value;},setPaused:(value:boolean)=>{paused=value;}};
}
async function startFrontend(apiUrl:string,port:number,token:string,plugin:Plugin):Promise<PreviewServer>{
  const parts=localPreviewParts(undefined,token,port);
  return preview({configFile:false,envFile:false,root:fileURLToPath(new URL('../../../apps/web/',import.meta.url)),
    plugins:[plugin,...parts.plugins],preview:{...parts.preview,proxy:{'/api':apiUrl,'/ready':apiUrl,'/health':apiUrl}},logLevel:'silent'});
}
function trustedFixture(dirs:Awaited<ReturnType<typeof fixtureDirectories>>,readFilesystem:typeof ReadFilesystem,parent:ReturnType<typeof statusFrontend>){
  const reservations:Reservation[]=[];
  let settled=false;
  const authority={available:true,reason:'ready',runtimeFingerprint:'a'.repeat(64),maintenanceFingerprint:'b'.repeat(64)} as const;
  const deliver=(reservation:Reservation)=>{
    assert.equal(settled,true);reservations.push(reservation);
    parent.setStatus({operationId:reservation.operationId,phase:'archiving',archive:'unknown',runtime:'unknown'});
  };
  const creation:BackupCreationRuntime={ownerBootId:randomUUID(),apiBootId:randomUUID(),readAuthority:async()=>authority,
    readFilesystem:()=>readFilesystem(dirs.root),afterResponse:deliver};
  return {reservations,creation,settle:()=>{settled=true;}};
}
async function closeFixture(web:PreviewServer|undefined,app:Awaited<ReturnType<typeof BuildApp>>|undefined,manager:Manager,root:string){
  const failures:unknown[]=[];
  for(const close of [()=>web?.close(),()=>app?.close(),()=>manager.close(),()=>rm(root,{recursive:true,force:true})]){
    try{await close();}catch(error){failures.push(error);}
  }
  if(failures.length)throw new AggregateError(failures,'Synthetic browser fixture cleanup failed.');
}
export async function startBackupCreationFixture(options:{withArchive:boolean;enabled:boolean}){
  const runtime=await modules(),dirs=await fixtureDirectories(options.withArchive),token=randomBytes(32).toString('hex');
  const port=await ephemeralPort(),origin='http://127.0.0.1:'+port,allowedOrigins=[origin],parent=statusFrontend(origin,token,port,runtime.validateRequestBoundary);
  const budgets=[...syntheticBudgets];
  let budgetBarrier:{remaining:number;entered:()=>void;release:()=>void;wait:Promise<void>}|null=null;
  async function listLocalBudgets(){
    const barrier=budgetBarrier;
    if(barrier && barrier.remaining--===0){barrier.entered();await barrier.wait;}
    return budgets;
  }
  function holdBudgetReadAfter(priorReads:number){
    let entered!:()=>void,release!:()=>void;
    const pending=new Promise<void>(resolve=>{entered=resolve;});
    const wait=new Promise<void>(resolve=>{release=resolve;});
    budgetBarrier={remaining:priorReads,entered,release,wait};
    return {entered:pending,release};
  }
  const manager=new runtime.BudgetContextManager({serverURL:'http://127.0.0.1:9',cacheDirectory:dirs.legacy,stateDirectory:dirs.appState,legacyStateDirectory:dirs.legacy,
    createAdapter:id=>({isConfigured:!!id,listLocalBudgets,getSetupInfo:async()=>({activeBudgetName:budgets.find(item=>item.syncId===id)?.name??null,budgetNameAvailable:!!id}),
      listAccounts:async()=>[],listCategories:async()=>[],listTransactions:async()=>[],close:async()=>undefined}) as unknown as ActualBudgetAdapter});
  const fixture=trustedFixture(dirs,runtime.readBackupCreationFilesystem,parent);
  const responses:{path:string;status:number}[]=[];
  const config=runtime.loadConfig({NODE_ENV:'test',APP_ACCESS_TOKEN:token,ACTUAL_SERVER_URL:'http://127.0.0.1:9',ACTUAL_DATA_DIR:dirs.legacy,APP_STATE_DIR:dirs.appState,OLLAMA_BASE_URL:'http://127.0.0.1:9',WEB_SEARCH_BASE_URL:'http://127.0.0.1:9',AI_ENABLED:'false',WEB_SEARCH_ENABLED:'false'});
  const previous=process.env.NODE_ENV;process.env.NODE_ENV='test';
  let app:Awaited<ReturnType<typeof BuildApp>>|undefined,web:PreviewServer|undefined;
  try{
    app=await runtime.buildApp({repository:manager.repository,budgetContext:manager,backupInventory:()=>runtime.readBackupInventory(dirs.root),
      config:{...config,allowedOrigins,get actualDataDir(){return manager.getStateDirectory();}},logger:false,
      ...(options.enabled?{trustedRuntime:{
        installOuterAdmission:server=>{server.addHook('onResponse',async(request,reply)=>{
          responses.push({path:request.url,status:reply.statusCode});
          if(request.url===createCommit&&reply.statusCode===202&&reply.raw.writableFinished)fixture.settle();
        });},backupCreation:fixture.creation,
      }}:{})});
  }catch(error){await closeFixture(web,app,manager,dirs.root);throw error;}finally{if(previous===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=previous;}
  try{
    const apiUrl=await app.listen({host:'127.0.0.1',port:0});allowedOrigins.push(apiUrl);
    const auth='Basic '+Buffer.from('budget:'+token).toString('base64');
    const api=async(path:string,payload?:unknown,method='POST')=>{
      const response=await fetch(apiUrl+path,{signal:AbortSignal.timeout(8_000),headers:{Authorization:auth,...(payload===undefined?{}:{'Content-Type':'application/json'})},
        ...(payload===undefined?{}:{method,body:JSON.stringify(payload)})});
      return {status:response.status,body:await response.json() as {data?:unknown;movementContext?:string;error?:{code:string}}};
    };
    const discovered=await api('/api/v1/budgets');
    const choices=discovered.body.data as {key:string;active:boolean}[];
    assert.equal(discovered.status,200);assert.equal(choices.length,2);
    const choose=async(key:string)=>{assert.equal((await api('/api/v1/budgets/active',{key})).status,200);return (await api('/api/v1/budgets')).body.movementContext;};
    const context=await choose(choices[0]!.key);
    assert.equal((await api('/api/v1/preferences/app',{theme:'system',locale:'es-ES',setupCompleted:true,analysisHistoryMonths:12},'PUT')).status,200);
    web=await startFrontend(apiUrl,port,token,parent.plugin);
    return {dirs,origin,token,context,choices,api,choose,responses,holdBudgetReadAfter,...fixture,...parent,
      async close(){budgetBarrier?.release();await closeFixture(web,app,manager,dirs.root);}};
  }catch(error){await closeFixture(web,app,manager,dirs.root);throw error;}
}
