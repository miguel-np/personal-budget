import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { once } from 'node:events';
import { createConnection, createServer } from 'node:net';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { prepareOwnedApiChild, prepareOwnedFrontendChild, proveOwnedChildrenClosed, assertOwnedChildrenClosed, proveOwnedApiPausedForBackup, assertOwnedApiPausedForBackup, proveOwnedApiReadyForRotation, assertOwnedApiReadyForRotation, pauseOwnedApiForRestore, assertOwnedApiPausedForRestore, type OwnedApiController } from '../../../scripts/maintenance-owned-children.mjs';
import { assertApprovedOwnerMarker, readApprovedOwnerMarkerSnapshot } from '../../../scripts/maintenance-approved-owner-marker.mjs';
import { assertApprovedOwnedApiMarker } from '../../../scripts/maintenance-approved-api-child.mjs';
import { parseBackupCreationAuthority,parseBackupCreationReservation,type BackupCreationReservation } from '../src/backup-creation.js';
import { bindOwnedTransport, connectVerifiedOwner } from '../../../scripts/maintenance-owner-transport.mjs';
import type * as RuntimeLock from '../../../scripts/actual-runtime-lock.mjs';
import { withActualRuntimeLockLease, assertActualRuntimeLockHeld } from '../../../scripts/actual-runtime-lock.mjs';
const restoreOwner=vi.hoisted(()=>({verify:vi.fn()}));
vi.mock('../../../scripts/actual-runtime-lock.mjs',async importOriginal=>{
  const real=await importOriginal<typeof RuntimeLock>();
  return {...real,assertApprovedRuntimeOwnerLease:(root:string,lease:unknown,ownerBootId:string)=>
    restoreOwner.verify.getMockImplementation()?restoreOwner.verify(root,lease,ownerBootId):real.assertApprovedRuntimeOwnerLease(root,lease,ownerBootId)};
});


const token = 'a'.repeat(64), origin = 'http://127.0.0.1:4173';
const bearer = 'Bearer ' + token, basic = 'Basic ' + Buffer.from('budget:' + token).toString('base64');
const uri = (path: string) => pathToFileURL(resolve(path)).href;
const contextFor = (id: string) => createHash('sha256').update('personal-budget:actual:').update(id).digest('hex');
const budgetAKey = contextFor('synthetic-child-a'), budgetBKey = contextFor('synthetic-child-b');

type Message = Record<string, unknown>;
function waitMessage(child: ChildProcess, kind: string): Promise<Message> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(Error('Synthetic child acknowledgement timeout: ' + kind)), 10000);
    const received = (message: Message) => {
      if (message.kind === kind) finish(undefined, message);
      else if (message.kind === 'owned-api-failed') finish(Error('Synthetic child returned failure'));
    };
    const exited = () => finish(Error('Synthetic child exited before ' + kind));
    function finish(error?: Error, message?: Message) {
      clearTimeout(timer); child.off('message', received); child.off('exit', exited);
      if (error) reject(error); else resolve(message!);
    }
    child.on('message', received); child.once('exit', exited);
  });
}
function refused(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port });
    const finish = (result: boolean) => { socket.destroy(); resolve(result); };
    socket.once('connect', () => finish(false));
    socket.once('error', (error: NodeJS.ErrnoException) => finish(error.code === 'ECONNREFUSED'));
    socket.setTimeout(1000, () => finish(false));
  });
}
function childSource(root: string, delayedStart = false, allowedOrigin = origin, listenPort = 0, preselected = false) {
  return `
    import {buildApp} from ${JSON.stringify(uri('services/api/src/app.ts'))};
    import {BudgetContextManager} from ${JSON.stringify(uri('services/api/src/budget-context.ts'))};
    import {StatementDirectory} from ${JSON.stringify(uri('services/api/src/statement-files.ts'))};
    import {createOwnedBackupChildIpc} from ${JSON.stringify(uri('scripts/maintenance-backup-ipc.mjs'))};
    import {parseBackupCreationAuthority,parseBackupCreationReservation} from ${JSON.stringify(uri('services/api/src/backup-creation.ts'))};
    import {readBackupCreationFilesystem} from ${JSON.stringify(uri('services/api/src/backup-creation-filesystem.ts'))};
    import {readBackupInventory} from ${JSON.stringify(uri('services/api/src/backup-inventory.ts'))};
    import {serveOwnedApiChild} from ${JSON.stringify(uri('scripts/maintenance-owned-api-lifecycle.mjs'))};
    const root=${JSON.stringify(root)};
    const {join}=await import('node:path');
    const budgets=[
      {cloudFileId:'synthetic-child-a',syncId:'synthetic-syn-a',name:'Synthetic A'},
      {cloudFileId:'synthetic-child-b',syncId:'synthetic-syn-b',name:'Synthetic B'}
    ];
    let hold=null;
    process.on('message',message=>{
      if(message.kind==='fixture-hold') hold=Promise.withResolvers();
      if(message.kind==='fixture-release') hold?.resolve();
    });
    const originalClose=StatementDirectory.prototype.close;
    StatementDirectory.prototype.close=async function(){await originalClose.call(this);if(process.connected)process.send({kind:'fixture-inbox-closed'});};
    function createAdapter(id){
      return {isConfigured:Boolean(id),
        async listLocalBudgets(){return budgets;},
        async getSetupInfo(){const budget=budgets.find(item=>item.syncId===id);return {activeBudgetName:budget?.name??null,budgetNameAvailable:Boolean(budget),actualDefaultCurrencyCode:'EUR',serverVersion:'26.12.0',lastSuccessfulSyncAt:null};},
        async close(){if(process.connected)process.send({kind:'fixture-sdk-closed',id:id??null});},
        async listAccounts(){if(hold){if(process.connected)process.send({kind:'fixture-held'});await hold.promise;hold=null;}return [{id:'synthetic-account',name:'Synthetic',currencyCode:'EUR',closed:false,offBudget:false,currentBalanceMinor:42}];}
      };
    }
    serveOwnedApiChild(async (trustedRuntime,ownership)=>{
      const backupIpc=createOwnedBackupChildIpc({ownerBootId:ownership.ownerBootId,apiBootId:ownership.bootId,
        parseAuthority:parseBackupCreationAuthority,parseReservation:parseBackupCreationReservation,readFilesystem:()=>readBackupCreationFilesystem(root)});
      const context=new BudgetContextManager({serverURL:'http://127.0.0.1:9',cacheDirectory:join(root,'cache'),stateDirectory:join(root,'state'),legacyStateDirectory:join(root,'cache'),createAdapter});
      await context.initialize();
      if(${preselected}){await context.refreshBudgets();await context.switchBudget(context.listBudgets()[0].key);}
      if(${delayedStart}) { if(process.connected)process.send({kind:'fixture-start-held'}); await new Promise(resolve=>setTimeout(resolve,150)); }
      const paths={environment:'production',host:'127.0.0.1',port:3000,apiMaxInFlightRequests:96,logLevel:'silent',actualServerURL:'http://127.0.0.1:9',
        appStateDir:join(root,'state'),actualCacheDir:join(root,'cache'),actualDataDir:join(root,'state'),localAccessToken:${JSON.stringify(token)},allowedOrigins:[${JSON.stringify(allowedOrigin)}],
        statementInboxFolders:[join(root,'inbox')],budgetCurrency:'EUR',ollamaBaseURL:'http://127.0.0.1:9',aiEnabled:false,aiCategoryClassificationEnabled:false,aiCategoryClassificationIncludePayee:false,
        ollamaTimeoutMs:1000,aiMaxContextChars:4096,openAiMaxRequestsPerMinute:10,webSearchEnabled:false,webSearchBaseURL:'http://127.0.0.1:9',
        webSearchTimeoutMs:1000,webSearchMaxResults:3,webSearchMaxQueryChars:300,webSearchMaxResponseBytes:131072};
      const config=Object.create(paths,{actualDataDir:{enumerable:true,get:()=>context.getStateDirectory()}});
      const app=await buildApp({repository:context.repository,config,budgetContext:context,trustedRuntime:{...trustedRuntime,backupCreation:backupIpc.runtime},backupInventory:()=>readBackupInventory(root),activeBudgetMetadata:async()=>{await context.refreshBudgets();return context.getSetupInfo();}});
      let closing;
      return {app,config,budgetContext:context,close(){backupIpc.close();closing??=app.close().then(()=>context.close());return closing;}};
    },${listenPort});
  `;
}

type Selection = { kind: 'observe-current' } | { kind: 'require-exact'; key: string | null };
async function startFixture(selection: Selection, delayedStart = false, preselected = false) {
  const root = await mkdtemp(join(tmpdir(), 'pb-owned-api-child-'));
  await mkdir(join(root, 'cache'), { mode: 0o700 });
  await mkdir(join(root, 'state'), { mode: 0o700 });
  await mkdir(join(root, 'inbox'), { mode: 0o700 });
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', childSource(root, delayedStart, origin, 0, preselected)], {
    cwd: resolve('.'), stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: { PATH: process.env.PATH },
  });
  const exited = once(child, 'exit');
  const ownerBootId = randomUUID(), bootId = randomUUID(), key = randomBytes(32);
  const transport = await bindOwnedTransport(child);
  let privateClose: Promise<void> | undefined;
  async function cleanup() {
    privateClose ??= transport.close();
    if (child.exitCode === null && child.signalCode === null) {
      if (child.connected) child.disconnect();
      const ended = await Promise.race([exited.then(() => true), new Promise<false>(resolve => setTimeout(() => resolve(false), 1200))]);
      if (!ended) child.kill('SIGTERM'); // fixture cleanup only, never product success proof
    }
    await exited; await privateClose; await rm(root, { recursive: true, force: true });
  }
  const start = () => child.send({ version: 1, kind: 'owned-api-start', ownerBootId, bootId, key: key.toString('hex'), privatePort: transport.port, selection });
  return { root, child, bootId, key, transport, exited, start, cleanup, closePrivate: () => privateClose ??= transport.close() };
}
type Fixture = Awaited<ReturnType<typeof startFixture>>;
interface WireResponse { status: number; body: { data?: unknown; error?: {code: string}; status?: string } }
async function direct(port: number, path: string, method = 'GET', body?: object): Promise<WireResponse> {
  const response = await fetch('http://127.0.0.1:' + port + path, { method, headers: { authorization: bearer,
    ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: response.status, body: await response.json() as WireResponse['body'] };
}
async function privateHttp(f: Fixture, path: string, method = 'GET', body?: object): Promise<WireResponse> {
  const socket = await connectVerifiedOwner({ port: f.transport.port, key: f.key }, () => true);
  try {
    const json = body ? JSON.stringify(body) : '';
    return await new Promise<WireResponse>((resolve, reject) => {
      let bytes = Buffer.alloc(0);
      const timer = setTimeout(() => finish(Error('Private synthetic request timed out')), 8000);
      const onData = (chunk: Buffer) => {
        bytes = Buffer.concat([bytes, chunk]);
        const end = bytes.indexOf('\r\n\r\n');
        if (end < 0) return;
        const header = bytes.subarray(0, end).toString();
        const length = Number(/(?:^|\r\n)content-length: (\d+)/iu.exec(header)?.[1]);
        if (!Number.isSafeInteger(length) || bytes.length < end + 4 + length) return;
        finish(undefined, { status: Number(/^HTTP\/1\.1 (\d+)/u.exec(header)?.[1]), body: JSON.parse(bytes.subarray(end + 4, end + 4 + length).toString()) as WireResponse['body'] });
      };
      function finish(error?: Error, value?: WireResponse) {
        clearTimeout(timer); socket.off('data', onData); socket.off('error', failed);
        if (error) reject(error); else resolve(value!);
      }
      const failed = () => finish(Error('Private synthetic socket failed'));
      socket.on('data', onData); socket.once('error', failed);
      socket.write(method + ' ' + path + ' HTTP/1.1\r\nHost: ' + new URL(origin).host + '\r\nConnection: close\r\nOrigin: ' + origin + '\r\nAuthorization: ' + basic + '\r\n' +
        (body ? 'Content-Type: application/json\r\nContent-Length: ' + Buffer.byteLength(json) + '\r\n' : '') + '\r\n' + json);
    });
  } finally { socket.destroy(); }
}
async function drainAndClose(f: Fixture, port: number, expectedKey: string | null) {
  const operationId = randomUUID();
  await f.transport.pause();
  const context = waitMessage(f.child, 'owned-api-drained-context'), drained = waitMessage(f.child, 'backup-drained');
  f.child.send({ version: 1, kind: 'owned-api-drain', bootId: f.bootId, operationId });
  expect(await context).toMatchObject({ operationId, contextKey: expectedKey, creationPending: false });
  expect(await drained).toEqual({ version: 1, kind: 'backup-drained', operationId });
  const closing = f.closePrivate();
  await expect.poll(() => refused(f.transport.port)).toBe(true);
  const closed = waitMessage(f.child, 'backup-closed');
  f.child.send({ version: 1, kind: 'owned-api-close', bootId: f.bootId, operationId });
  expect(await closed).toEqual({ version: 1, kind: 'backup-closed', operationId });
  expect(await f.exited).toEqual([0, null]);
  await closing;
  expect(await refused(port)).toBe(true);
}

describe.skipIf(process.platform !== 'linux')('actual owned API child and parent-transferred private TLS sockets', () => {
  it('checks exact private owner marker identity and approved image/platform without starting an API', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pb-owned-api-marker-read-'));
    try {
      const directory = join(root, '.local', 'hardened'); await mkdir(directory, { recursive: true, mode: 0o700 });
      const marker = join(directory, '.runtime-owner.json'), ownerBootId = randomUUID();
      const identity = {imageId:'sha256:'+'c'.repeat(64),platform:'linux/amd64'};
      const bytes = JSON.stringify({version:1,bootId:ownerBootId,...identity})+'\n';
      await expect(assertApprovedOwnedApiMarker(root,ownerBootId,identity)).rejects.toThrow(/owner/i);
      await writeFile(marker,bytes,{mode:0o600});
      // A v1 marker (even privately owned) is never an approved v2 marker
      // plus inherited FD4. Positive v2 inherited proof has its own kernel suite.
      await expect(assertApprovedOwnedApiMarker(root,ownerBootId,identity)).rejects.toThrow(/owner/i);
      const v2={version:2,ownerBootId,...identity,guard:{dev:'1',ino:'2'},ports:{api:3000,frontend:4173,private:52001}};
      const v2Bytes=JSON.stringify(v2)+'\n';
      await writeFile(marker,v2Bytes);
      expect((await readApprovedOwnerMarkerSnapshot(root)).record).toEqual(v2);
      await expect(assertApprovedOwnerMarker(root,ownerBootId,identity,52001)).rejects.toThrow(/owner/i);
      await expect(assertApprovedOwnedApiMarker(root,randomUUID(),identity)).rejects.toThrow(/owner/i);
      await expect(assertApprovedOwnedApiMarker(root,ownerBootId,{...identity,platform:'linux/arm64'})).rejects.toThrow(/owner/i);
      await chmod(marker,0o644);
      await expect(readApprovedOwnerMarkerSnapshot(root)).rejects.toThrow();
      await rm(marker); await writeFile(join(directory,'foreign'),v2Bytes,{mode:0o600});
      await symlink(join(directory,'foreign'),marker);
      await expect(readApprovedOwnerMarkerSnapshot(root)).rejects.toThrow();
    } finally { await rm(root,{recursive:true,force:true}); }
  });

  it('binds exact new context, retains direct HTTP and transferred TLS, drains held work, closes real inbox before SDK and verifies both endpoints', async () => {
    const f = await startFixture({kind:'require-exact',key:budgetBKey});
    const events: string[] = [];
    f.child.on('message', (message: Message) => {
      if (message.kind === 'fixture-inbox-closed') events.push('inbox');
      if (message.kind === 'fixture-sdk-closed' && message.id === 'synthetic-syn-b') events.push('sdk');
    });
    try {
      const ready = waitMessage(f.child, 'owned-api-ready'); f.start();
      const state = await ready;
      expect(state).toMatchObject({ bootId: f.bootId, contextKey: budgetBKey });
      const port = state.port as number;
      expect(f.transport.open(f.child)).toBe(true);
      expect((await direct(port, '/ready')).body.status).toBe('configured');
      expect((await privateHttp(f, '/api/v1/accounts')).body).toEqual((await direct(port, '/api/v1/accounts')).body);
      const inbox = await privateHttp(f, '/api/v1/statement-inbox');
      const folders = (inbox.body.data as { folders: { id: string }[] }).folders;
      expect((await privateHttp(f, '/api/v1/statement-inbox/folders/' + folders[0]!.id + '/enable', 'POST', {})).status).toBe(200);
      f.child.send({ kind: 'fixture-hold' });
      const entered = waitMessage(f.child, 'fixture-held');
      const held = direct(port, '/api/v1/accounts'); await entered;
      const operationId = randomUUID();
      await f.transport.pause();
      const context = waitMessage(f.child, 'owned-api-drained-context'), drained = waitMessage(f.child, 'backup-drained');
      let completed = false; void drained.then(() => { completed = true; });
      f.child.send({ version: 1, kind: 'owned-api-drain', bootId: f.bootId, operationId });
      await expect.poll(async () => (await direct(port, '/health')).status).toBe(503);
      expect(completed).toBe(false);
      f.child.send({ kind: 'fixture-release' });
      expect((await held).status).toBe(200);
      expect(await context).toMatchObject({ operationId, contextKey: budgetBKey, creationPending: false });
      expect(await drained).toEqual({ version: 1, kind: 'backup-drained', operationId });
      const privateClosed = f.closePrivate();
      await expect.poll(() => refused(f.transport.port)).toBe(true);
      const closed = waitMessage(f.child, 'backup-closed');
      f.child.send({ version: 1, kind: 'owned-api-close', bootId: f.bootId, operationId });
      expect(await closed).toEqual({ version: 1, kind: 'backup-closed', operationId });
      expect(await f.exited).toEqual([0, null]);
      await privateClosed;
      expect(events.slice(-2)).toEqual(['inbox', 'sdk']);
      expect(await refused(port)).toBe(true);
    } finally { await f.cleanup(); }
  }, 30000);

  it('starts fresh without implicit selection and can gracefully close with no active budget', async () => {
    const f = await startFixture({kind:'observe-current'});
    try {
      const ready = waitMessage(f.child, 'owned-api-ready'); f.start(); const state = await ready;
      const port = state.port as number;
      expect(state.contextKey).toBeNull();
      expect(f.transport.open(f.child)).toBe(true);
      expect((await direct(port, '/ready')).body.status).toBe('budget_selection_required');
      await drainAndClose(f, port, null);
    } finally { await f.cleanup(); }
  }, 30000);

  it('observes an existing trusted initial context without forcing a null selection', async()=>{
    const f=await startFixture({kind:'observe-current'},false,true);
    try{
      const ready=waitMessage(f.child,'owned-api-ready');f.start();
      const state=await ready;expect(state.contextKey).toBe(budgetAKey);
      expect(f.transport.open(f.child)).toBe(true);
      await drainAndClose(f,state.port as number,budgetAKey);
    }finally{await f.cleanup();}
  },30000);

  it('strict restart expecting explicit null rejects an already selected context instead of clearing it',async()=>{
    const f=await startFixture({kind:'require-exact',key:null},false,true);
    try{
      const failed=waitMessage(f.child,'owned-api-failed');f.start();
      expect(await failed).toMatchObject({bootId:f.bootId});
      expect(await f.exited).toEqual([1,null]);
    }finally{await f.cleanup();}
  },30000);

  it('rejects wrong expected original context before claiming readiness', async () => {
    const f = await startFixture({kind:'require-exact',key:'f'.repeat(64)});
    try {
      const failed = waitMessage(f.child, 'owned-api-failed');
      f.start();
      expect(await failed).toMatchObject({ bootId: f.bootId });
      expect(await f.exited).toEqual([1,null]);
    } finally { await f.cleanup(); }
  }, 30000);

  it('parent loss during construction never publishes child readiness or starts a listener', async () => {
    const f = await startFixture({kind:'observe-current'}, true);
    let ready = false;
    f.child.on('message', (message: Message) => { if (message.kind === 'owned-api-ready') ready = true; });
    try {
      const held = waitMessage(f.child, 'fixture-start-held'); f.start(); await held;
      f.child.disconnect();
      expect(await f.exited).toEqual([0,null]);
      expect(ready).toBe(false);
      await f.closePrivate();
      expect(await refused(f.transport.port)).toBe(true);
    } finally { await f.cleanup(); }
  }, 30000);

  it('disconnecting the parent after readiness closes both endpoints without a fabricated backup ack', async () => {
    const f = await startFixture({kind:'require-exact',key:budgetAKey});
    try {
      const ready = waitMessage(f.child, 'owned-api-ready'); f.start(); const state = await ready;
      const port = state.port as number;
      expect(f.transport.open(f.child)).toBe(true);
      const closed = f.closePrivate();
      f.child.disconnect();
      expect(await f.exited).toEqual([0, null]);
      await closed; expect(await refused(port)).toBe(true);
      expect(await refused(f.transport.port)).toBe(true);
    } finally { await f.cleanup(); }
  }, 30000);
});

async function reserveFixturePort(): Promise<number> {
  const listener=createServer();
  listener.listen({host:'127.0.0.1',port:0});await once(listener,'listening');
  const port=(listener.address() as {port:number}).port;
  await new Promise<void>(resolve=>listener.close(()=>resolve()));
  return port;
}

describe.skipIf(process.platform!=='linux')('real parent orchestration of owned API and Vite frontend',()=>{
  it('starts both exact children, keeps authenticated status while API is absent, rebinds stable private port to new boot, and proves both stopped',async()=>{
    const root=await mkdtemp(join(tmpdir(),'pb-parent-owned-children-'));
    const frontendPort=await reserveFixturePort(), apiPort=await reserveFixturePort();
    const browserOrigin='http://127.0.0.1:'+frontendPort, ownerBootId=randomUUID();
    await mkdir(join(root,'cache'),{mode:0o700});await mkdir(join(root,'state'),{mode:0o700});await mkdir(join(root,'inbox'),{mode:0o700});
    for(const dir of ['backups','actual-server-data','app-state','actual-api'])await mkdir(join(root,'.local','hardened',dir),{recursive:true,mode:0o700});
    const webRoot=join(root,'web');await mkdir(join(webRoot,'dist'),{recursive:true,mode:0o700});
    await writeFile(join(webRoot,'dist','index.html'),'<!doctype html><title>Synthetic owned Vite</title>');
    const childRefs:ChildProcess[]=[];
    const controllers:OwnedApiController[]=[];
    function spawnApi(){
      const child=spawn(process.execPath,['--import','tsx','--input-type=module','-e',childSource(root,false,browserOrigin,apiPort)],{
        cwd:resolve('.'),stdio:['ignore','ignore','ignore','ipc'],env:{PATH:process.env.PATH},
      });childRefs.push(child);return child;
    }
    const frontendSource=`
      import {serveOwnedFrontendChild} from ${JSON.stringify(uri('scripts/maintenance-frontend-ipc.mjs'))};
      import {startOwnedFrontend} from ${JSON.stringify(uri('scripts/maintenance-owned-frontend.mjs'))};
      serveOwnedFrontendChild(options=>startOwnedFrontend({...options,webRoot:${JSON.stringify(webRoot)}}),${frontendPort});
    `;
    const fetchBrowser=async(path:string,authorized=true)=>{
      const response=await fetch(browserOrigin+path,{headers:{...(authorized?{authorization:basic}:{}),origin:browserOrigin}});
      return {status:response.status,body:await response.json() as {data:unknown;movementContext?:string;error?:{code:string}}};
    };
    try{
      const api=await prepareOwnedApiChild(spawnApi(),ownerBootId,apiPort);controllers.push(api);
      expect(await api.start()).toBeNull();
      const frontendChild=spawn(process.execPath,['--import','tsx','--input-type=module','-e',frontendSource],{
        cwd:resolve('.'),stdio:['ignore','ignore','ignore','ipc'],env:{PATH:process.env.PATH},
      });childRefs.push(frontendChild);
      const frontend=prepareOwnedFrontendChild(frontendChild,ownerBootId,frontendPort,{frontendPort,magicDnsOrigin:null,localAccessToken:token,allowedOrigins:[browserOrigin]},api.capability);
      await frontend.start();
      const budgets=await fetchBrowser('/api/v1/budgets');
      const available=budgets.body.data as {key:string}[];
      expect(available.some(item=>item.key===budgetBKey)).toBe(true);
      const selected=await fetch(browserOrigin+'/api/v1/budgets/active',{method:'POST',headers:{authorization:basic,origin:browserOrigin,'content-type':'application/json'},body:JSON.stringify({key:budgetBKey})});
      expect(selected.status).toBe(200);
      const before=await fetchBrowser('/api/v1/accounts');
      expect(before.status).toBe(200);
      expect((await fetchBrowser('/api/v1/accounts',false)).status).toBe(401);
      const statusPath='/api/v1/backups/maintenance-status';
      await expect.poll(async()=> (await fetchBrowser(statusPath)).body).toEqual({data:null});
      const expectedMovementContext=(await fetchBrowser('/api/v1/budgets')).body.movementContext;
      expect(expectedMovementContext).toMatch(/^[a-f0-9]{64}$/);
      const reservations:BackupCreationReservation[]=[];
      const backup=api.attachBackupCreation({parseAuthority:parseBackupCreationAuthority,parseReservation:parseBackupCreationReservation,
        readAuthority:async()=>({available:true,reason:'ready',runtimeFingerprint:'c'.repeat(64),maintenanceFingerprint:'d'.repeat(64)}),
        afterReservation:value=>reservations.push(value)});
      await backup.enable();
      const backupRequest=async(path:string,payload:unknown)=>fetch(browserOrigin+path,{method:'POST',
        headers:{authorization:basic,origin:browserOrigin,'content-type':'application/json'},body:JSON.stringify(payload)});
      const preview=await backupRequest('/api/v1/backups/create/preview',{expectedMovementContext});
      expect(preview.status).toBe(200);
      const review=(await preview.json() as {data:{operationId:string;reviewToken:string;key:string}}).data;
      expect(review.key).toBe('will_create');expect(reservations).toHaveLength(0);
      const committed=await backupRequest('/api/v1/backups/create/commit',{expectedMovementContext,reviewToken:review.reviewToken,confirmed:true});
      expect(committed.status).toBe(202);
      await expect.poll(()=>reservations.length).toBe(1);
      expect(reservations[0]).toMatchObject({operationId:review.operationId,apiBootId:api.capability.bootId,ownerBootId,contextKey:budgetBKey,expectedMovementContext,key:'will_create'});
      await expect(lstat(join(root,'.local','hardened','backup-key.bin'))).rejects.toMatchObject({code:'ENOENT'});
      const operationId=review.operationId;
      await frontend.pause(operationId);
      await frontend.status({operationId,phase:'draining',archive:'not-started',runtime:'unknown'});
      const drained=await api.drain(operationId);expect(drained).toEqual({contextKey:budgetBKey,creationPending:false,movementContext:expectedMovementContext});
      await api.close();
      const backupPorts={api:apiPort,frontend:frontendPort,private:api.capability.port};
      const pausedProof=await proveOwnedApiPausedForBackup(api,frontend,ownerBootId,operationId,backupPorts);
      await assertOwnedApiPausedForBackup(pausedProof,ownerBootId,operationId,backupPorts,api.capability.bootId);
      await expect(assertOwnedApiPausedForBackup({...pausedProof},ownerBootId,operationId,backupPorts,api.capability.bootId)).rejects.toThrow();
      await expect(assertOwnedApiPausedForBackup(pausedProof,ownerBootId,randomUUID(),backupPorts,api.capability.bootId)).rejects.toThrow();
      await expect(assertOwnedApiPausedForBackup(pausedProof,ownerBootId,operationId,backupPorts,randomUUID())).rejects.toThrow();
      const foreignDuringBackup=createServer(socket=>socket.destroy());
      foreignDuringBackup.listen({host:'127.0.0.1',port:backupPorts.private,exclusive:true});await once(foreignDuringBackup,'listening');
      try{await expect(assertOwnedApiPausedForBackup(pausedProof,ownerBootId,operationId,backupPorts,api.capability.bootId)).rejects.toThrow();}
      finally{await new Promise<void>(resolve=>foreignDuringBackup.close(()=>resolve()));}
      expect((await fetchBrowser('/api/v1/accounts')).status).toBe(503);
      expect((await fetchBrowser(statusPath)).body).toEqual({data:{operationId,phase:'draining',archive:'not-started',runtime:'unknown'}});
      const fresh=await prepareOwnedApiChild(spawnApi(),ownerBootId,apiPort,api.capability.port);controllers.push(fresh);
      expect(fresh.capability.port).toBe(api.capability.port);
      expect(fresh.capability.bootId).not.toBe(api.capability.bootId);
      expect(fresh.capability.key).not.toBe(api.capability.key);
      expect(await fresh.start({kind:'require-exact-fenced',key:budgetBKey,operationId})).toBe(budgetBKey);
      expect((await direct(apiPort,'/health')).status).toBe(503);
      const directMutation=await fetch('http://127.0.0.1:'+apiPort+'/api/v1/budgets/active',{method:'POST',headers:{authorization:basic,'content-type':'application/json'},body:JSON.stringify({key:budgetAKey})});
      expect(directMutation.status).toBe(503);
      const readyProof=await proveOwnedApiReadyForRotation(fresh,frontend,ownerBootId,operationId,backupPorts,budgetBKey);
      await assertOwnedApiReadyForRotation(readyProof,ownerBootId,operationId,backupPorts,budgetBKey,fresh.capability.bootId);
      await expect(assertOwnedApiReadyForRotation(readyProof,ownerBootId,operationId,backupPorts,budgetAKey,fresh.capability.bootId)).rejects.toThrow();
      await expect(assertOwnedApiReadyForRotation({...readyProof},ownerBootId,operationId,backupPorts,budgetBKey,fresh.capability.bootId)).rejects.toThrow();
      await expect(fresh.admit(randomUUID(),budgetBKey)).rejects.toThrow();
      expect((await direct(apiPort,'/health')).status).toBe(503);
      expect((await fetchBrowser('/api/v1/accounts')).status).toBe(503);
      await expect(connectVerifiedOwner({port:fresh.capability.port,key:Buffer.from(api.capability.key,'hex')},()=>true)).rejects.toThrow();
      await fresh.admit(operationId,budgetBKey);
      await expect(assertOwnedApiReadyForRotation(readyProof,ownerBootId,operationId,backupPorts,budgetBKey,fresh.capability.bootId)).rejects.toThrow();
      expect((await direct(apiPort,'/health')).status).toBe(200);
      await frontend.resume(fresh.capability);
      await expect(assertOwnedApiPausedForBackup(pausedProof,ownerBootId,operationId,backupPorts,api.capability.bootId)).rejects.toThrow();
      expect(await fetchBrowser('/api/v1/accounts')).toEqual(before);
      const finalId=randomUUID();
      await frontend.status(null);
      await frontend.pause(finalId);
      await fresh.drain(finalId);await fresh.close();await frontend.close();
      const ports={api:apiPort,frontend:frontendPort,private:fresh.capability.port};
      const proof=await proveOwnedChildrenClosed(fresh,frontend,ownerBootId,ports);
      await assertOwnedChildrenClosed(proof,ownerBootId,ports);
      await expect(assertOwnedChildrenClosed({...proof},ownerBootId,ports)).rejects.toThrow();
      const foreign=createServer(socket=>socket.destroy());foreign.listen({host:'127.0.0.1',port:ports.private,exclusive:true});await once(foreign,'listening');
      try{await expect(assertOwnedChildrenClosed(proof,ownerBootId,ports)).rejects.toThrow();}
      finally{await new Promise<void>(resolve=>foreign.close(()=>resolve()));}
    }finally{
      const ending=controllers.filter(controller=>controller.state!=='closed').map(controller=>controller.abandon().catch(()=>undefined));
      for(const child of childRefs){
        if(child.exitCode!==null||child.signalCode!==null)continue;
        const exited=once(child,'exit');
        if(child.connected)child.disconnect();
        const done=await Promise.race([exited.then(()=>true),new Promise<false>(resolve=>setTimeout(()=>resolve(false),1500))]);
        if(!done){child.kill('SIGTERM');await exited;} // own disposable fixture cleanup only
      }
      await Promise.all(ending);await rm(root,{recursive:true,force:true});
    }
  },60000);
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
    const spawnApi=()=>{const child=spawn(process.execPath,['--import','tsx','--input-type=module','-e',childSource(root,false,browserOrigin,apiPort,true)],{
      cwd:resolve('.'),stdio:['ignore','ignore','ignore','ipc'],env:{PATH:process.env.PATH}});refs.push(child);return child;};
    const frontendSource=`
      import {serveOwnedFrontendChild} from ${JSON.stringify(uri('scripts/maintenance-frontend-ipc.mjs'))};
      import {startOwnedFrontend} from ${JSON.stringify(uri('scripts/maintenance-owned-frontend.mjs'))};
      serveOwnedFrontendChild(options=>startOwnedFrontend({...options,webRoot:${JSON.stringify(webRoot)}}),${frontendPort});
    `;
    const get=async(path:string)=>fetch(browserOrigin+path,{headers:{authorization:basic,origin:browserOrigin}});
    try{
      const api=await prepareOwnedApiChild(spawnApi(),ownerBootId,apiPort);controllers.push(api);
      expect(await api.start({kind:'require-exact',key:budgetAKey})).toBe(budgetAKey);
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
          await expect(proveOwnedApiPausedForBackup(api,frontend,ownerBootId,operationId,ports)).rejects.toThrow();
          return;
        }
        const proof=await pauseOwnedApiForRestore(root,lease,api,frontend,review);
        expect(JSON.stringify(proof)).toBe('{}');
        expect(api.state).toBe('closed');expect(frontend.state).toBe('paused');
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
