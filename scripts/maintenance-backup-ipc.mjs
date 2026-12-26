import { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const id=x=>typeof x==='string'&&uuid.test(x);
const unavailable=()=>Error('Owned backup IPC unavailable.');
const ownerUnavailable=()=>({available:false,reason:'owner_unverified'});
const maintenancePending=()=>({available:false,reason:'maintenance_pending'});
function exact(value,fields) {
  return value&&Object.getPrototypeOf(value)===Object.prototype&&Reflect.ownKeys(value).length===fields.length&&
    fields.every(key=>Object.hasOwn(Object.getOwnPropertyDescriptor(value,key)??{},'value'));
}
function sameBoot(value,apiBootId,kind,fields) {
  return exact(value,['version','kind','apiBootId',...fields])&&value.version===1&&value.kind===kind&&value.apiBootId===apiBootId;
}
function active(child) {return child instanceof ChildProcess&&child.connected&&child.exitCode===null&&child.signalCode===null;}
function send(endpoint,message) {
  return new Promise((resolve,reject)=>{
    if(!endpoint.connected||typeof endpoint.send!=='function'){reject(unavailable());return;}
    try{endpoint.send(message,error=>error?reject(unavailable()):resolve());}catch{reject(unavailable());}
  });
}
function boundIds(options) {
  if(!id(options.ownerBootId)||!id(options.apiBootId)||options.ownerBootId===options.apiBootId)throw unavailable();
}
const waitMs=5_000;

/** Runs only inside the exact inherited API child. An absent parent or an
 * uncertain dispatch never grants local authority or retries a reservation. */
export function createOwnedBackupChildIpc(options) {
  boundIds(options);
  if(!process.connected||typeof process.send!=='function')throw unavailable();
  const {ownerBootId,apiBootId,parseAuthority,parseReservation,readFilesystem}=options;
  let enabled=false,closed=false,accepted=false,pending;
  const envelope=(kind,fields={})=>({version:1,kind,apiBootId,...fields});
  function settle(value,requestId) {
    if(!pending||(requestId!==undefined&&pending.requestId!==requestId))return;
    const current=pending;pending=undefined;clearTimeout(current.timer);current.resolve(value);
  }
  function close() {
    closed=true;enabled=false;settle(ownerUnavailable());
    process.off('message',onMessage);process.off('disconnect',close);
  }
  function onMessage(value,socket) {
    if(socket||closed)return;
    if(sameBoot(value,apiBootId,'owned-api-backup-enable',['ownerBootId'])&&value.ownerBootId===ownerBootId&&!enabled&&!accepted) {
      enabled=true;
      void send(process,envelope('owned-api-backup-enabled',{ownerBootId})).catch(close);
      return;
    }
    if(!pending||!sameBoot(value,apiBootId,'owned-api-backup-authority',['requestId','authority'])||value.requestId!==pending.requestId)return;
    try{settle(parseAuthority(value.authority));}catch{settle(ownerUnavailable());}
  }
  function readAuthority() {
    if(accepted)return Promise.resolve(maintenancePending());
    if(!enabled||closed||!process.connected)return Promise.resolve(ownerUnavailable());
    if(pending)return pending.promise;
    const requestId=randomUUID();
    let resolve;
    const promise=new Promise(done=>{resolve=done;});
    const timer=setTimeout(()=>settle(ownerUnavailable(),requestId),waitMs);
    pending={requestId,promise,resolve,timer};
    void send(process,envelope('owned-api-backup-authority-request',{requestId})).catch(()=>settle(ownerUnavailable(),requestId));
    return promise;
  }
  function afterResponse(value) {
    if(accepted||!enabled||closed)return;
    accepted=true;settle(maintenancePending());
    try {
      const reservation=parseReservation(value);
      if(reservation.ownerBootId!==ownerBootId||reservation.apiBootId!==apiBootId||!id(reservation.operationId))throw unavailable();
      void send(process,envelope('owned-api-backup-reservation',{reservation})).catch(close);
    }catch{close();}
  }
  process.on('message',onMessage);process.once('disconnect',close);
  return Object.freeze({runtime:Object.freeze({ownerBootId,apiBootId,readAuthority,readFilesystem,afterResponse}),close});
}

/** Parent receiver bound to a single actual ChildProcess. Capability only after
 * an explicit ready handshake from this child; never exposed as a network route. */
export function attachOwnedBackupParentIpc(child,options) {
  boundIds(options);
  if(!active(child))throw unavailable();
  const {ownerBootId,apiBootId,parseAuthority,parseReservation,readAuthority,afterReservation}=options;
  let state='inert',enabling,reading=false;
  const envelope=(kind,fields={})=>({version:1,kind,apiBootId,...fields});
  function close() {
    state='closed';enabling?.reject(unavailable());enabling=undefined;
    child.off('message',onMessage);child.off('disconnect',close);child.off('exit',close);
  }
  async function answer(requestId) {
    if(reading||state!=='enabled')return;
    reading=true;
    try{
      const authority=parseAuthority(await readAuthority());
      if(state==='enabled'&&active(child))await send(child,envelope('owned-api-backup-authority',{requestId,authority}));
    }catch{
      if(state==='enabled'&&active(child))await send(child,envelope('owned-api-backup-authority',{requestId,authority:ownerUnavailable()})).catch(close);
    }finally{reading=false;}
  }
  function onMessage(value,socket) {
    if(socket||state==='closed'||!active(child))return;
    if(state==='enabling'&&sameBoot(value,apiBootId,'owned-api-backup-enabled',['ownerBootId'])&&value.ownerBootId===ownerBootId) {
      state='enabled';enabling?.resolve();enabling=undefined;return;
    }
    if(state!=='enabled')return;
    if(sameBoot(value,apiBootId,'owned-api-backup-authority-request',['requestId'])&&id(value.requestId)){void answer(value.requestId);return;}
    if(!sameBoot(value,apiBootId,'owned-api-backup-reservation',['reservation']))return;
    // Disarm authority before dispatch. Invalid or uncertain delivery stays
    // disarmed for this child boot and cannot cause an automatic retry.
    state='accepted';
    try{
      const reservation=parseReservation(value.reservation);
      if(reservation.ownerBootId!==ownerBootId||reservation.apiBootId!==apiBootId||!id(reservation.operationId))throw unavailable();
      afterReservation(reservation);
    }catch{close();}
  }
  async function enable() {
    if(state!=='inert'||!active(child))throw unavailable();
    state='enabling';
    let timer;
    try{
      const verified=new Promise((resolve,reject)=>{enabling={resolve,reject};timer=setTimeout(()=>reject(unavailable()),waitMs);});
      await Promise.all([verified,send(child,envelope('owned-api-backup-enable',{ownerBootId}))]);
      if(state!=='enabled'||!active(child))throw unavailable();
    }catch{close();throw unavailable();}
    finally{clearTimeout(timer);}
  }
  child.on('message',onMessage);child.once('disconnect',close);child.once('exit',close);
  return Object.freeze({enable,close,get state(){return state;}});
}
