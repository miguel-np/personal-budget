import { isMaintenanceStatus } from './maintenance-request-gate.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const id = value => typeof value === 'string' && uuid.test(value);
const portValid = value => Number.isSafeInteger(value) && value > 0 && value <= 65535;
const unavailable = () => new Error('Owned frontend lifecycle unavailable.');
function exact(value, fields) {
  return value && Object.getPrototypeOf(value) === Object.prototype && Reflect.ownKeys(value).length === fields.length &&
    fields.every(key => Object.hasOwn(Object.getOwnPropertyDescriptor(value,key) ?? {},'value'));
}
function apiValid(api) {
  return exact(api,['bootId','port','key']) && id(api.bootId) && portValid(api.port) &&
    typeof api.key === 'string' && /^[a-f0-9]{64}$/u.test(api.key);
}
function configValid(config, port) {
  return exact(config,['frontendPort','magicDnsOrigin','localAccessToken','allowedOrigins']) && config.frontendPort === port &&
    [config.magicDnsOrigin, config.localAccessToken].every(value=>value === null || typeof value === 'string') &&
    Array.isArray(config.allowedOrigins) && config.allowedOrigins.every(value=>typeof value === 'string');
}
function validStart(message, port) {
  return exact(message,['version','kind','frontendBootId','ownerBootId','api','config']) && message.version === 1 &&
    message.kind === 'owned-frontend-start' && id(message.frontendBootId) && id(message.ownerBootId) &&
    apiValid(message.api) && configValid(message.config,port);
}
function capability(api) { return {bootId:api.bootId,port:api.port,key:Buffer.from(api.key,'hex')}; }
function send(message) {
  return new Promise((resolve,reject)=>{
    if (!process.connected || typeof process.send !== 'function') { reject(unavailable()); return; }
    process.send(message,error=>error?reject(unavailable()):resolve());
  });
}

/** Inherited parent IPC only. The trusted factory independently proves configuration
 * and ownership; the messages cannot supply paths or arbitrary launch arguments. */
export function serveOwnedFrontendChild(factory, port) {
  if (!process.connected || typeof process.send !== 'function' || typeof factory !== 'function' || !portValid(port)) throw unavailable();
  let phase='waiting', frontendBootId, apiBootId, operationId, frontend, status, busy;
  const usedOperations = new Set();
  const identity = kind => ({version:1,kind,frontendBootId,apiBootId});
  const terminal = () => phase==='closed' || phase==='failed';
  const cleanup = () => {process.off('message',onMessage);process.off('disconnect',disconnect);};
  async function stop(failed, acknowledge = false) {
    if (terminal()) return;
    phase=failed?'failed':'closed';
    frontend?.retire();
    process.exitCode=failed?1:0;
    try {
      await busy?.catch(()=>undefined);
      await frontend?.close();
      if (process.connected && frontendBootId && (failed || acknowledge)) {
        await send(identity(failed?'owned-frontend-failed':'owned-frontend-closed'));
      }
    } catch { process.exitCode=1; }
    finally { cleanup(); if (process.connected) process.disconnect(); }
  }
  async function start(message) {
    phase='starting'; frontendBootId=message.frontendBootId; apiBootId=message.api.bootId;
    const {frontendPort,magicDnsOrigin,localAccessToken,allowedOrigins}=message.config;
    frontend=await factory({frontendPort,magicDnsOrigin:magicDnsOrigin??undefined,localAccessToken:localAccessToken??undefined,
      allowedOrigins,owner:capability(message.api),readStatus:()=>status},
    Object.freeze({ownerBootId:message.ownerBootId,frontendBootId}));
    if (terminal()) {await frontend.close();return;}
    phase='open';
    await send({...identity('owned-frontend-ready'),port});
  }
  function same(message, fields) {
    return exact(message,['version','kind','frontendBootId','apiBootId',...fields]) && message.version===1 &&
      message.frontendBootId===frontendBootId && message.apiBootId===apiBootId;
  }
  async function pause(message) {
    if (phase!=='open'||!same(message,['operationId'])||!id(message.operationId)||
      usedOperations.has(message.operationId)||usedOperations.size>=128||
      (status && status.operationId!==message.operationId && !['complete','failed'].includes(status.phase))) throw unavailable();
    operationId=message.operationId; usedOperations.add(operationId); phase='pausing';
    if (!await frontend.pause()) throw unavailable();
    if (terminal()) return;
    phase='paused'; await send({...identity('owned-frontend-paused'),operationId});
  }
  async function resume(message) {
    if (phase!=='paused'||!exact(message,['version','kind','frontendBootId','previousApiBootId','operationId','api'])||
      message.version!==1||message.frontendBootId!==frontendBootId||message.previousApiBootId!==apiBootId||
      message.operationId!==operationId||!apiValid(message.api)) throw unavailable();
    phase='resuming';
    if (!await frontend.resume(apiBootId,capability(message.api))) throw unavailable();
    if (terminal()) return;
    apiBootId=message.api.bootId;phase='open';
    await send({...identity('owned-frontend-resumed'),operationId});
  }
  function updateStatus(message) {
    if (!same(message,['status'])||!isMaintenanceStatus(message.status)||phase==='waiting'||phase==='starting'||
      (phase!=='open'&&message.status?.operationId!==operationId)) throw unavailable();
    status=message.status;
  }
  function dispatch(message) {
    if (phase==='waiting'&&validStart(message,port)) return start(message);
    if (message?.kind==='owned-frontend-status') {updateStatus(message);return;}
    if (message?.kind==='owned-frontend-close'&&same(message,[])) {void stop(false,true);return;}
    if (busy) throw unavailable();
    if (message?.kind==='owned-frontend-pause') return pause(message);
    if (message?.kind==='owned-frontend-resume') return resume(message);
    throw unavailable();
  }
  function onMessage(message) {
    if (terminal()) return;
    try {
      const task=dispatch(message);
      if (task) {
        busy=task;
        void task.then(()=>{if(busy===task)busy=undefined;},()=>{if(busy===task)busy=undefined;void stop(true);});
      }
    } catch { void stop(true); }
  }
  function disconnect() {void stop(false);}
  process.on('message',onMessage);process.once('disconnect',disconnect);
}
