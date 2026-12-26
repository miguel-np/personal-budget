import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { once } from 'node:events';
import test from 'node:test';
import Fastify from 'fastify';
import { setImmediate as tick } from 'node:timers/promises';

const deferred = () => Promise.withResolvers();
const routes = [
  ['GET','/health'], ['GET','/ready'], ['GET','/api/v1/setup'], ['GET','/api/v1/budgets'],
  ['POST','/api/v1/budgets/active'], ['POST','/api/v1/budgets/preview'],
  ['POST','/api/v1/transactions/delete/commit'], ['POST','/api/v1/documents'], ['POST','/api/v1/import/commit'],
];

async function fixture() {
  const { createMaintenanceAdmission, registerMaintenanceAdmissionHooks } = await import('./maintenance-admission.mjs');
  const app = Fastify({ logger: false });
  const admission = createMaintenanceAdmission();
  // In production the existing browser boundary and credential checks must be
  // upstream of this outer gate. This fixture uses no real credentials/data.
  registerMaintenanceAdmissionHooks(app, admission);
  return { app, admission };
}

test('outer gate drains ordinary and formerly exempt handlers, disconnected writes and background work', { timeout: 15_000 }, async () => {
  const { app, admission } = await fixture();
  const held = routes.map(() => deferred());
  const entered = routes.map(() => deferred());
  const calls = Array(routes.length).fill(0);
  for (const [index, [method,url]] of routes.entries()) {
    app.route({ method, url, handler: async () => {
      calls[index]++;
      entered[index].resolve();
      await held[index].promise;
      return { ok: true };
    } });
  }
  const watcherRelease = admission.tryAcquire();
  assert.equal(typeof watcherRelease, 'function');
  const abort = new AbortController();
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  const requests = routes.map(([method,path],index) => fetch(base+path,{
    method,...(method==='POST'?{headers:{'content-type':'application/json'},body:'{}'}:{}),
    ...(index===6?{signal:abort.signal}:{}),
  }).catch(error => error));
  try {
    await Promise.all(entered.map(item => item.promise));
    assert.equal(admission.inFlightCount, routes.length+1);
    abort.abort();
    await requests[6];
    await tick();
    assert.equal(admission.inFlightCount, routes.length+1, 'socket close cannot release a still-running write');
    let drained = false;
    const completion = admission.drain(5_000).then(result => { drained = result; return result; });
    assert.equal(admission.state, 'draining');
    assert.equal(admission.tryAcquire(), null, 'new watcher denied');
    for (const [method,path] of routes) {
      const response = await fetch(base+path,{method,...(method==='POST'?{headers:{'content-type':'application/json'},body:'{}'}:{})});
      assert.equal(response.status,503);
      assert.equal(response.headers.get('cache-control'),'no-store');
      assert.equal(response.headers.has('retry-after'),false);
      assert.equal((await response.json()).error.code,'MAINTENANCE_PENDING');
    }
    assert.deepEqual(calls, Array(routes.length).fill(1));
    for (const [index,item] of held.entries()) if(index!==6) item.resolve();
    await Promise.all(requests.filter((_,index)=>index!==6));
    assert.equal(drained,false);
    held[6].resolve();
    await tick();
    assert.equal(drained,false,'background work remains held');
    watcherRelease();
    assert.equal(await completion,true);
    assert.equal(admission.state,'drained');
    assert.equal(admission.inFlightCount,0);
    assert.equal(admission.tryAcquire(),null);
  } finally { held.forEach(item=>item.resolve()); watcherRelease(); await Promise.allSettled(requests); await app.close(); }
});

test('the initiating response settles its own lease before maintenance drain begins', async () => {
  const { app, admission } = await fixture();
  const started = deferred();
  app.post('/api/v1/backups/fixture-intent',async (_request,reply)=>{
    assert.equal(admission.inFlightCount,1);
    return reply.code(202).send({ accepted: true });
  });
  app.addHook('onResponse',async request=>{
    if(request.url==='/api/v1/backups/fixture-intent') {
      assert.equal(admission.inFlightCount,0);
      started.resolve(await admission.drain(1000));
    }
  });
  try {
    const response=await app.inject({method:'POST',url:'/api/v1/backups/fixture-intent',payload:{}});
    assert.equal(response.statusCode,202);
    assert.equal(await started.promise,true);
    assert.equal(admission.state,'drained');
    assert.equal((await app.inject({method:'POST',url:'/api/v1/backups/fixture-intent',payload:{}})).statusCode,503);
  } finally { await app.close(); }
});

test('incomplete request body releases only pre-handler admission without invoking mutation', { timeout: 10_000 }, async () => {
  const { app, admission } = await fixture();
  const entered=deferred();
  let writes=0;
  app.addHook('onRequest',async()=>{entered.resolve();});
  app.post('/api/v1/import/commit',async()=>{writes++;return {ok:true};});
  const base=await app.listen({host:'127.0.0.1',port:0});
  const socket=connect({host:'127.0.0.1',port:Number(new URL(base).port)});
  try {
    await once(socket,'connect');
    socket.write('POST /api/v1/import/commit HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{');
    await entered.promise;
    assert.equal(admission.inFlightCount,1);
    const drain=admission.drain(2_000);
    socket.destroy();
    assert.equal(await drain,true);
    assert.equal(writes,0);
    assert.equal(admission.inFlightCount,0);
  } finally { socket.destroy(); await app.close(); }
});

test('drain timeout is terminal and does not reopen or falsely certify late work', async () => {
  const { app, admission } = await fixture();
  const lease=admission.tryAcquire();
  try {
    assert.equal(await admission.drain(10),false);
    assert.equal(admission.state,'failed');
    assert.equal(admission.inFlightCount,1);
    assert.equal(admission.tryAcquire(),null);
    lease();lease();
    assert.equal(admission.inFlightCount,0);
    assert.equal(admission.state,'failed');
    assert.equal(await admission.drain(10),false);
    assert.equal(admission.tryAcquire(),null);
  } finally { lease(); await app.close(); }
});
