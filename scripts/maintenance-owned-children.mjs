import { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createConnection } from 'node:net';
import { bindOwnedTransport, connectVerifiedOwner } from './maintenance-owner-transport.mjs';
import { attachOwnedBackupParentIpc } from './maintenance-backup-ipc.mjs';
import { assertApprovedRuntimeOwnerLease } from './actual-runtime-lock.mjs';
import { isMaintenanceStatus } from './maintenance-request-gate.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const context = /^[0-9a-f]{64}$/u;
const validContext = key => key === null || typeof key === 'string' && context.test(key);
const timeout = 70_000;
const unavailable = () => Error('Owned local processes could not be verified.');
const completed = new WeakMap();
const pausedForBackup = new WeakMap();
const pausedForRestore = new WeakMap();
const restoreEnrollment = new WeakMap();
const readyForRotation = new WeakMap();
const children = new WeakMap();
const portValid = port => Number.isSafeInteger(port) && port > 0 && port <= 65535;
const idValid = value => typeof value === 'string' && uuid.test(value);

function active(child) {
  return child instanceof ChildProcess && child.connected && child.exitCode === null && child.signalCode === null;
}
function exact(message, expected) {
  if (!message || Object.getPrototypeOf(message) !== Object.prototype || Reflect.ownKeys(message).length !== Object.keys(expected).length) return false;
  const fields = Object.getOwnPropertyDescriptors(message);
  return Object.entries(expected).every(([key, value]) => Object.hasOwn(fields[key] ?? {}, 'value') && fields[key].value === value);
}
function deadline(promise, milliseconds = timeout) {
  let timer;
  return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(unavailable()),milliseconds);})])
    .finally(()=>clearTimeout(timer));
}
function observeExit(child) {
  if (!(child instanceof ChildProcess)) throw unavailable();
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve([child.exitCode,child.signalCode]);
  return new Promise(resolve=>{
    child.once('exit',(code,signal)=>resolve([code,signal]));
    child.once('error',()=>resolve([null,'error']));
  });
}
function send(child,message) {
  if (!active(child)) return Promise.reject(unavailable());
  return new Promise((resolve,reject)=>{
    try { child.send(message,error=>error?reject(unavailable()):resolve()); }
    catch { reject(unavailable()); }
  });
}

/** Subscribe before sending; exact acknowledgement fields and exact child
 * reference, never a message supplied by another process or stale boot.
 */
function exchange(child,message,expectations) {
  if (!active(child)) return Promise.reject(unavailable());
  return new Promise((resolve,reject)=>{
    const remaining = new Map(Object.entries(expectations));
    const received = Object.create(null);
    const timer=setTimeout(()=>finish(unavailable()),timeout);
    const onMessage=value=>{
      if (value?.kind==='owned-api-failed'||value?.kind==='owned-frontend-failed') {finish(unavailable());return;}
      const validate=remaining.get(value?.kind);
      if (!validate) return;
      if (!validate(value)) {finish(unavailable());return;}
      received[value.kind]=value;remaining.delete(value.kind);
      if (!remaining.size) finish(undefined,received);
    };
    const failed=()=>finish(unavailable());
    function finish(error,result) {
      clearTimeout(timer);
      child.off('message',onMessage);child.off('exit',failed);child.off('error',failed);child.off('disconnect',failed);
      if(error)reject(error);else resolve(result);
    }
    child.on('message',onMessage);child.once('exit',failed);child.once('error',failed);child.once('disconnect',failed);
    void send(child,message).catch(failed);
  });
}

async function refused(port) {
  if (!portValid(port)) throw unavailable();
  return new Promise(resolve=>{
    const socket=createConnection({host:'127.0.0.1',port});
    const finish=value=>{socket.destroy();resolve(value);};
    socket.once('connect',()=>finish(false));
    socket.once('error',error=>finish(error.code==='ECONNREFUSED'));
    socket.setTimeout(1000,()=>finish(false));
  });
}
async function requireRefused(port) {
  for(let tries=0;tries<20;tries++){
    if(await refused(port))return;
    await new Promise(resolve=>setTimeout(resolve,25));
  }
  throw unavailable();
}
function emptyPeerHealth(socket,port,fenced=false) {
  return new Promise((resolve,reject)=>{
    let bytes=Buffer.alloc(0);
    const timer=setTimeout(()=>finish(unavailable()),5000);
    const onData=chunk=>{
      bytes=Buffer.concat([bytes,chunk]);
      if(bytes.length>4096){finish(unavailable());return;}
      const end=bytes.indexOf('\r\n\r\n');
      if(end<0)return;
      const head=bytes.subarray(0,end).toString();
      const length=Number(/(?:^|\r\n)content-length: (\d+)/iu.exec(head)?.[1]);
      if(!Number.isSafeInteger(length)||length<1||length>1024){finish(unavailable());return;}
      if(bytes.length<end+4+length)return;
      try{
        const body=JSON.parse(bytes.subarray(end+4,end+4+length).toString());
        if(fenced){
          if(!/^HTTP\/1\.1 503(?: |$)/u.test(head)||!exact(body,{error:body?.error})||
             !exact(body.error,{code:'MAINTENANCE_PENDING',message:'La aplicación está en mantenimiento.'}))throw unavailable();
        }else if(!/^HTTP\/1\.1 200(?: |$)/u.test(head)||!exact(body,{status:'ok',service:'personal-budget-api'}))throw unavailable();
        finish();
      }catch{finish(unavailable());}
    };
    const failed=()=>finish(unavailable());
    function finish(error){clearTimeout(timer);socket.off('data',onData);socket.off('error',failed);socket.off('close',failed);socket.destroy();if(error)reject(error);else resolve();}
    socket.on('data',onData);socket.once('error',failed);socket.once('close',failed);
    // Verified encrypted peer only; no auth token or budget data.
    socket.write('GET /health HTTP/1.1\r\nHost: 127.0.0.1:'+port+'\r\nConnection: close\r\n\r\n');
  });
}

/** Parent owns exact inert child and private listener, before marker is made
 * durable. A restart may rebind the same trusted recorded port, no fallback.
 */
export async function prepareOwnedApiChild(child,ownerBootId,directPort,recordedPrivatePort=0) {
  if(!active(child)||!idValid(ownerBootId)||!portValid(directPort))throw unavailable();
  const exit=observeExit(child),bootId=randomUUID(),key=randomBytes(32);
  const transport=await bindOwnedTransport(child,recordedPrivatePort);
  const capability=Object.freeze({bootId,port:transport.port,key:key.toString('hex')});
  let state='inert',operationId,directClosed=false,fencedSelection,verifying=false,backupIpc;
  const controller=Object.freeze({
    capability,
    get state(){return state;},
    async start(selection={kind:'observe-current'}) {
      const observe=exact(selection,{kind:'observe-current'});
      const requireExact=validContext(selection?.key)&&exact(selection,{kind:'require-exact',key:selection.key});
      const fenced=typeof selection?.key==='string'&&context.test(selection.key)&&idValid(selection?.operationId)&&
        exact(selection,{kind:'require-exact-fenced',key:selection.key,operationId:selection.operationId});
      if(state!=='inert'||(!observe&&!requireExact&&!fenced))throw unavailable();
      fencedSelection=fenced?Object.freeze({...selection}):undefined;
      state='starting';
      try{
        const ready=await exchange(child,{version:1,kind:'owned-api-start',ownerBootId,bootId,key:capability.key,privatePort:capability.port,selection},{
          'owned-api-ready':message=>validContext(message.contextKey)&&(observe||message.contextKey===selection.key)&&
            exact(message,{version:1,kind:'owned-api-ready',bootId,port:directPort,contextKey:message.contextKey}),
        });
        if(!transport.open(child))throw unavailable();
        const socket=await connectVerifiedOwner({port:capability.port,key},()=>active(child)&&state==='starting');
        await emptyPeerHealth(socket,capability.port,fenced);
        if(!active(child))throw unavailable();
        state=fenced?'fenced-ready':'ready';
        return ready['owned-api-ready'].contextKey;
      }catch{state='failed';await transport.pause();throw unavailable();}
    },
    async verifyFenced(id,key) {
      if(state!=='fenced-ready'||verifying||fencedSelection?.operationId!==id||fencedSelection.key!==key||!active(child))throw unavailable();
      verifying=true;
      try{
      const socket=await connectVerifiedOwner({port:capability.port,key:Buffer.from(capability.key,'hex')},()=>active(child)&&state==='fenced-ready');
      await emptyPeerHealth(socket,capability.port,true);
      await exchange(child,{version:1,kind:'owned-api-check-fenced',bootId,operationId:id},{
        'owned-api-fenced-ready':reply=>exact(reply,{version:1,kind:'owned-api-fenced-ready',bootId,operationId:id,contextKey:key}),
      });
      if(state!=='fenced-ready'||!active(child))throw unavailable();
      }finally{verifying=false;}
    },
    async admit(id,key) {
      if(state!=='fenced-ready'||verifying||fencedSelection?.operationId!==id||fencedSelection.key!==key)throw unavailable();
      state='admitting';
      try{
        await exchange(child,{version:1,kind:'owned-api-admit',bootId,operationId:id},{
          'owned-api-admitted':reply=>exact(reply,{version:1,kind:'owned-api-admitted',bootId,operationId:id,contextKey:key}),
        });
        const socket=await connectVerifiedOwner({port:capability.port,key:Buffer.from(capability.key,'hex')},()=>active(child)&&state==='admitting');
        await emptyPeerHealth(socket,capability.port);
        if(!active(child))throw unavailable();state='ready';
      }catch{state='failed';await transport.pause();throw unavailable();}
    },
    attachBackupCreation(callbacks) {
      if(state!=='ready'||backupIpc||!active(child))throw unavailable();
      backupIpc=attachOwnedBackupParentIpc(child,{...callbacks,ownerBootId,apiBootId:bootId});
      return backupIpc;
    },
    async drain(id) {
      if(state!=='ready'||!idValid(id))throw unavailable();
      state='draining';operationId=id;backupIpc?.close();
      try{
        await transport.pause();
        const reply=await exchange(child,{version:1,kind:'owned-api-drain',bootId,operationId},{
          'owned-api-drained-context':value=>(value.contextKey===null||typeof value.contextKey==='string'&&context.test(value.contextKey))&&
            typeof value.creationPending==='boolean'&&validContext(value.movementContext)&&exact(value,{version:1,kind:'owned-api-drained-context',bootId,operationId,contextKey:value.contextKey,creationPending:value.creationPending,movementContext:value.movementContext}),
          'backup-drained':value=>exact(value,{version:1,kind:'backup-drained',operationId}),
        });
        state='drained';
        const confirmed=reply['owned-api-drained-context'];
        return Object.freeze({contextKey:confirmed.contextKey,creationPending:confirmed.creationPending,movementContext:confirmed.movementContext});
      }catch{state='failed';throw unavailable();}
    },
    async close() {
      if(state!=='drained')throw unavailable();
      state='closing';
      const privateClosed=transport.close();
      void privateClosed.catch(()=>undefined);
      try{
        await requireRefused(capability.port);
        await exchange(child,{version:1,kind:'owned-api-close',bootId,operationId},{
          'backup-closed':value=>exact(value,{version:1,kind:'backup-closed',operationId}),
        });
        const [code,signal]=await deadline(exit);
        if(code!==0||signal!==null)throw unavailable();
        await deadline(privateClosed);await requireRefused(directPort);
        directClosed=true;state='closed';
      }catch{state='failed';throw unavailable();}
    },
    async fence() {backupIpc?.close();await transport.pause();}, // never force-exit a child
    async abandon() { backupIpc?.close();await transport.close(); }, // no positive child/owner proof
  });
  children.set(controller,{kind:'api',child,ownerBootId,port:directPort,privatePort:capability.port,closed:()=>state==='closed'&&directClosed,operation:()=>operationId});
  return controller;
}

export function prepareOwnedFrontendChild(child,ownerBootId,frontendPort,configuration,initialApi) {
  if(!active(child)||!idValid(ownerBootId)||!portValid(frontendPort)||configuration.frontendPort!==frontendPort)throw unavailable();
  const frontendBootId=randomUUID(),exit=observeExit(child);
  let api=initialApi,state='inert',operationId;
  const identity=kind=>({version:1,kind,frontendBootId,apiBootId:api.bootId});
  const controller=Object.freeze({
    get state(){return state;},
    async start() {
      if(state!=='inert')throw unavailable();
      state='starting';
      try{
        await exchange(child,{version:1,kind:'owned-frontend-start',frontendBootId,ownerBootId,api,config:configuration},{
          'owned-frontend-ready':value=>exact(value,{...identity('owned-frontend-ready'),port:frontendPort}),
        });
        state='open';
        await send(child,{...identity('owned-frontend-status'),status:null});
      }catch{state='failed';throw unavailable();}
    },
    async pause(id) {
      if(state!=='open'||!idValid(id))throw unavailable();
      state='pausing';operationId=id;
      try{
        await exchange(child,{...identity('owned-frontend-pause'),operationId},{
          'owned-frontend-paused':value=>exact(value,{...identity('owned-frontend-paused'),operationId}),
        });
        state='paused';
      }catch{state='failed';throw unavailable();}
    },
    async status(status) {
      if(!['open','pausing','paused','resuming'].includes(state)||!isMaintenanceStatus(status))throw unavailable();
      await send(child,{...identity('owned-frontend-status'),status});
    },
    async resume(candidate) {
      if(state!=='paused'||!idValid(candidate.bootId)||candidate.bootId===api.bootId||candidate.port!==api.port||
          typeof candidate.key!=='string'||!context.test(candidate.key)||candidate.key===api.key)throw unavailable();
      state='resuming';
      try{
        await exchange(child,{version:1,kind:'owned-frontend-resume',frontendBootId,previousApiBootId:api.bootId,operationId,api:candidate},{
          'owned-frontend-resumed':value=>exact(value,{version:1,kind:'owned-frontend-resumed',frontendBootId,apiBootId:candidate.bootId,operationId}),
        });
        api=candidate;state='open';
      }catch{state='failed';throw unavailable();}
    },
    async close() {
      if(state!=='paused')throw unavailable();
      state='closing';
      try{
        await exchange(child,identity('owned-frontend-close'),{
          'owned-frontend-closed':value=>exact(value,identity('owned-frontend-closed')),
        });
        const [code,signal]=await deadline(exit);
        if(code!==0||signal!==null)throw unavailable();
        await requireRefused(frontendPort);state='closed';
      }catch{state='failed';throw unavailable();}
    },
  });
  children.set(controller,{kind:'frontend',child,ownerBootId,port:frontendPort,closed:()=>state==='closed',apiBoot:()=>api.bootId,paused:()=>state==='paused',operation:()=>operationId});
  return controller;
}

function allPorts(ports) {return [ports.api,ports.frontend,ports.private];}
function checkClosed(api,frontend,ownerBootId,ports) {
  const a=children.get(api),f=children.get(frontend);
  if(!a||!f||a.kind!=='api'||f.kind!=='frontend'||a.ownerBootId!==ownerBootId||f.ownerBootId!==ownerBootId||
      a.port!==ports.api||f.port!==ports.frontend||a.privatePort!==ports.private||
      f.apiBoot()!==api.capability.bootId||!a.closed()||!f.closed()||
      a.child.exitCode!==0||a.child.signalCode!==null||f.child.exitCode!==0||f.child.signalCode!==null)throw unavailable();
}
export async function proveOwnedChildrenClosed(api,frontend,ownerBootId,ports) {
  checkClosed(api,frontend,ownerBootId,ports);
  if(!(await Promise.all(allPorts(ports).map(refused))).every(Boolean))throw unavailable();
  const proof=Object.freeze(Object.create(null));
  completed.set(proof,{api,frontend,ownerBootId,ports:Object.freeze({...ports})});
  return proof;
}
export async function assertOwnedChildrenClosed(proof,ownerBootId,ports) {
  const result=proof&&typeof proof==='object'?completed.get(proof):undefined;
  if(!result||result.ownerBootId!==ownerBootId||!exact(ports,result.ports))throw unavailable();
  checkClosed(result.api,result.frontend,ownerBootId,ports);
  if(!(await Promise.all(allPorts(ports).map(refused))).every(Boolean))throw unavailable();
}

/** The original API has fully retired; the exact frontend remains alive but
 * fenced for the same operation. This proof never permits a restore. */
function checkRetiredApiPause(api,frontend,ownerBootId,operationId,ports) {
  const a=children.get(api),f=children.get(frontend);
  if(!a||!f||a.kind!=='api'||f.kind!=='frontend'||!idValid(operationId)||
      a.ownerBootId!==ownerBootId||f.ownerBootId!==ownerBootId||
      a.port!==ports.api||f.port!==ports.frontend||a.privatePort!==ports.private||
      f.apiBoot()!==api.capability.bootId||a.operation()!==operationId||f.operation()!==operationId||
      !a.closed()||!f.paused()||!active(f.child)||a.child.exitCode!==0||a.child.signalCode!==null)throw unavailable();
}

async function verifyRetiredApiPause(api,frontend,ownerBootId,operationId,ports) {
  checkRetiredApiPause(api,frontend,ownerBootId,operationId,ports);
  if(!(await Promise.all([ports.api,ports.private].map(refused))).every(Boolean))throw unavailable();
  checkRetiredApiPause(api,frontend,ownerBootId,operationId,ports);
}
function rejectRestorePurpose(api,frontend,operationId) {
  if(restoreEnrollment.has(api)||restoreEnrollment.get(frontend)?.review.operationId===operationId)throw unavailable();
}
async function verifyBackupPause(api,frontend,ownerBootId,operationId,ports) {
  rejectRestorePurpose(api,frontend,operationId);
  await verifyRetiredApiPause(api,frontend,ownerBootId,operationId,ports);
  rejectRestorePurpose(api,frontend,operationId);
}
export async function proveOwnedApiPausedForBackup(api,frontend,ownerBootId,operationId,ports) {
  await verifyBackupPause(api,frontend,ownerBootId,operationId,ports);
  const proof=Object.freeze(Object.create(null));
  pausedForBackup.set(proof,{api,frontend,ownerBootId,operationId,ports:Object.freeze({...ports})});
  return proof;
}
export async function assertOwnedApiPausedForBackup(proof,ownerBootId,operationId,ports,apiBootId) {
  const binding=proof&&typeof proof==='object'?pausedForBackup.get(proof):undefined;
  if(!binding||binding.ownerBootId!==ownerBootId||binding.operationId!==operationId||binding.api.capability.bootId!==apiBootId||!exact(ports,binding.ports))throw unavailable();
  await verifyBackupPause(binding.api,binding.frontend,ownerBootId,operationId,ports);
}

const restoreReviewFields=['ownerBootId','apiBootId','operationId','contextKey','expectedMovementContext'];
function restorePauseReview(input) {
  if(!input||Object.getPrototypeOf(input)!==Object.prototype||Reflect.ownKeys(input).length!==restoreReviewFields.length)throw unavailable();
  const fields=Object.getOwnPropertyDescriptors(input);
  if(!restoreReviewFields.every(key=>Object.hasOwn(fields[key]??{},'value')))throw unavailable();
  const review=Object.freeze(Object.fromEntries(restoreReviewFields.map(key=>[key,fields[key].value])));
  if(![review.ownerBootId,review.apiBootId,review.operationId].every(idValid)||
    new Set([review.ownerBootId,review.apiBootId,review.operationId]).size!==3||
    ![review.contextKey,review.expectedMovementContext].every(key=>typeof key==='string'&&context.test(key))||
    review.contextKey===review.expectedMovementContext)throw unavailable();
  return review;
}
async function approvedRestoreOwner(root,lease,review,previous) {
  const marker=await assertApprovedRuntimeOwnerLease(root,lease,review.ownerBootId);
  if(marker.ownerBootId!==review.ownerBootId||
    (previous&&(marker!==previous.marker||!exact(marker.ports,previous.ports))))throw unavailable();
  return marker;
}
function restoreChildren(api,frontend,review,ports) {
  const a=children.get(api),f=children.get(frontend);
  if(!a||!f||a.kind!=='api'||f.kind!=='frontend'||a.ownerBootId!==review.ownerBootId||f.ownerBootId!==review.ownerBootId||
    a.port!==ports.api||f.port!==ports.frontend||a.privatePort!==ports.private||
    api.capability.bootId!==review.apiBootId||f.apiBoot()!==review.apiBootId)throw unavailable();
  return {a,f};
}
function readyForRestorePause(api,frontend,review,ports) {
  const {a,f}=restoreChildren(api,frontend,review,ports);
  if(restoreEnrollment.has(api)||api.state!=='ready'||frontend.state!=='open'||!active(a.child)||!active(f.child))throw unavailable();
}
function verifyRestoreEnrollment(binding) {
  const {api,frontend,review,ports}=binding;
  const {f}=restoreChildren(api,frontend,review,ports);
  if(restoreEnrollment.get(api)!==binding||restoreEnrollment.get(frontend)!==binding||
    !f.paused()||f.operation()!==review.operationId||!active(f.child))throw unavailable();
}
function checkDrainedRestoreContext(binding) {
  if(!exact(binding.drained,{contextKey:binding.review.contextKey,creationPending:false,movementContext:binding.review.expectedMovementContext}))throw unavailable();
}
async function verifyRestorePause(binding) {
  const {root,lease,api,frontend,review,ports}=binding;
  await approvedRestoreOwner(root,lease,review,binding);
  verifyRestoreEnrollment(binding);checkDrainedRestoreContext(binding);
  await verifyRetiredApiPause(api,frontend,review.ownerBootId,review.operationId,ports);
  await approvedRestoreOwner(root,lease,review,binding);
  await verifyRetiredApiPause(api,frontend,review.ownerBootId,review.operationId,ports);
  verifyRestoreEnrollment(binding);checkDrainedRestoreContext(binding);
}

/** Dedicated parent-only pause evidence. The common child closure protocol
 * conveys lifecycle acknowledgements, not authority to replace any data.
 * Enrollment precedes the first fenced action and cannot convert an already
 * backup-paused API. This is intentionally not a restore admission, selected
 * archive proof, safety-copy authorization or HTTP action. */
export async function pauseOwnedApiForRestore(root,lease,api,frontend,input) {
  const review=restorePauseReview(input);
  const marker=await approvedRestoreOwner(root,lease,review);
  const ports=Object.freeze({...marker.ports});
  readyForRestorePause(api,frontend,review,ports);
  const binding={root,lease,api,frontend,review,marker,ports,drained:undefined};
  // Keep the purpose fence on failure; never resume, replay or convert to a
  // backup proof after an uncertain pause.
  restoreEnrollment.set(api,binding);restoreEnrollment.set(frontend,binding);
  await frontend.pause(review.operationId);
  await approvedRestoreOwner(root,lease,review,binding);
  verifyRestoreEnrollment(binding);
  binding.drained=await api.drain(review.operationId);
  checkDrainedRestoreContext(binding);
  await approvedRestoreOwner(root,lease,review,binding);
  verifyRestoreEnrollment(binding);
  await api.close();
  await verifyRestorePause(binding);
  const proof=Object.freeze(Object.create(null));
  pausedForRestore.set(proof,binding);
  return proof;
}
export async function assertOwnedApiPausedForRestore(root,lease,proof,input) {
  const review=restorePauseReview(input);
  const binding=proof&&typeof proof==='object'?pausedForRestore.get(proof):undefined;
  if(!binding||binding.root!==root||binding.lease!==lease||!exact(review,binding.review))throw unavailable();
  await verifyRestorePause(binding);
}

function rotationChildren(api,frontend,ownerBootId,operationId,ports,key) {
  const a=children.get(api),f=children.get(frontend);
  if(!a||!f||a.kind!=='api'||f.kind!=='frontend'||a.ownerBootId!==ownerBootId||f.ownerBootId!==ownerBootId||
    a.port!==ports.api||f.port!==ports.frontend||a.privatePort!==ports.private||!f.paused()||f.operation()!==operationId||
    f.apiBoot()===api.capability.bootId||!active(f.child)||!active(a.child)||typeof key!=='string'||!context.test(key))throw unavailable();
  return {a,f};
}
async function checkReadyForRotation(api,frontend,ownerBootId,operationId,ports,key) {
  rejectRestorePurpose(api,frontend,operationId);
  const {a,f}=rotationChildren(api,frontend,ownerBootId,operationId,ports,key);
  await api.verifyFenced(operationId,key);
  rejectRestorePurpose(api,frontend,operationId);
  if(!f.paused()||!active(f.child)||!active(a.child)||api.state!=='fenced-ready')throw unavailable();
}
export async function proveOwnedApiReadyForRotation(api,frontend,ownerBootId,operationId,ports,key) {
  await checkReadyForRotation(api,frontend,ownerBootId,operationId,ports,key);
  const proof=Object.freeze(Object.create(null));
  readyForRotation.set(proof,{api,frontend,ownerBootId,operationId,ports:Object.freeze({...ports}),key});
  return proof;
}
export async function assertOwnedApiReadyForRotation(proof,ownerBootId,operationId,ports,key,apiBootId) {
  const binding=proof&&typeof proof==='object'?readyForRotation.get(proof):undefined;
  if(!binding||binding.ownerBootId!==ownerBootId||binding.operationId!==operationId||binding.key!==key||
    binding.api.capability.bootId!==apiBootId||!exact(ports,binding.ports))throw unavailable();
  await checkReadyForRotation(binding.api,binding.frontend,ownerBootId,operationId,ports,key);
}

/** Dormant proof adapter: resolve the exact private child reference from an
 * owned API controller, not an object supplied by a browser or callback. */
function ownedRestoreReviewChild(api,ownerBootId) {
  const binding=children.get(api);
  if(!binding||binding.kind!=='api'||binding.ownerBootId!==ownerBootId||
    api.state!=='ready'||!active(binding.child)||!idValid(api.capability.bootId))throw unavailable();
  return binding.child;
}
export function assertOwnedApiRestoreReviewIdentity(api,ownerBootId) {
  ownedRestoreReviewChild(api,ownerBootId);
  return api.capability.bootId;
}
export async function consumeOwnedApiRestoreReviewRequest(api,ownerBootId,review,proof) {
  const child=ownedRestoreReviewChild(api,ownerBootId);
  const {consumeOwnedRestoreReviewRequest}=await import('./maintenance-restore-ipc.ts');
  if(ownedRestoreReviewChild(api,ownerBootId)!==child)throw unavailable();
  consumeOwnedRestoreReviewRequest(child,{ownerBootId,apiBootId:api.capability.bootId},review,proof);
}
export async function consumeOwnedApiRestoreReservationDelivery(api,ownerBootId,reservation,review,proof) {
  const child=ownedRestoreReviewChild(api,ownerBootId);
  const {consumeOwnedRestoreReservationDelivery}=await import('./maintenance-restore-ipc.ts');
  if(ownedRestoreReviewChild(api,ownerBootId)!==child)throw unavailable();
  consumeOwnedRestoreReservationDelivery(child,{ownerBootId,apiBootId:api.capability.bootId},reservation,review,proof);
}
