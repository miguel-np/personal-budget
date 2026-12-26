import { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createConnection } from 'node:net';
import { bindOwnedTransport, connectVerifiedOwner } from './maintenance-owner-transport.mjs';
import { isMaintenanceStatus } from './maintenance-request-gate.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const context = /^[0-9a-f]{64}$/u;
const validContext = key => key === null || typeof key === 'string' && context.test(key);
const timeout = 70_000;
const unavailable = () => Error('Owned local processes could not be verified.');
const completed = new WeakMap();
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
function emptyPeerHealth(socket,port) {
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
        if(!/^HTTP\/1\.1 200(?: |$)/u.test(head)||!exact(body,{status:'ok',service:'personal-budget-api'}))throw unavailable();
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
  let state='inert',operationId,directClosed=false;
  const controller=Object.freeze({
    capability,
    get state(){return state;},
    async start(selection={kind:'observe-current'}) {
      const observe=exact(selection,{kind:'observe-current'});
      const requireExact=validContext(selection?.key)&&exact(selection,{kind:'require-exact',key:selection.key});
      if(state!=='inert'||(!observe&&!requireExact))throw unavailable();
      state='starting';
      try{
        const ready=await exchange(child,{version:1,kind:'owned-api-start',ownerBootId,bootId,key:capability.key,privatePort:capability.port,selection},{
          'owned-api-ready':message=>validContext(message.contextKey)&&(observe||message.contextKey===selection.key)&&
            exact(message,{version:1,kind:'owned-api-ready',bootId,port:directPort,contextKey:message.contextKey}),
        });
        if(!transport.open(child))throw unavailable();
        const socket=await connectVerifiedOwner({port:capability.port,key},()=>active(child)&&state==='starting');
        await emptyPeerHealth(socket,capability.port);
        if(!active(child))throw unavailable();
        state='ready';
        return ready['owned-api-ready'].contextKey;
      }catch{state='failed';await transport.pause();throw unavailable();}
    },
    async drain(id) {
      if(state!=='ready'||!idValid(id))throw unavailable();
      state='draining';operationId=id;
      try{
        await transport.pause();
        const reply=await exchange(child,{version:1,kind:'owned-api-drain',bootId,operationId},{
          'owned-api-drained-context':value=>(value.contextKey===null||typeof value.contextKey==='string'&&context.test(value.contextKey))&&
            typeof value.creationPending==='boolean'&&exact(value,{version:1,kind:'owned-api-drained-context',bootId,operationId,contextKey:value.contextKey,creationPending:value.creationPending}),
          'backup-drained':value=>exact(value,{version:1,kind:'backup-drained',operationId}),
        });
        state='drained';
        const confirmed=reply['owned-api-drained-context'];
        return Object.freeze({contextKey:confirmed.contextKey,creationPending:confirmed.creationPending});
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
    async fence() {await transport.pause();}, // never force-exit a child
    async abandon() { await transport.close(); }, // no positive child/owner proof
  });
  children.set(controller,{kind:'api',child,ownerBootId,port:directPort,privatePort:capability.port,closed:()=>state==='closed'&&directClosed});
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
  children.set(controller,{kind:'frontend',child,ownerBootId,port:frontendPort,closed:()=>state==='closed',apiBoot:()=>api.bootId});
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
