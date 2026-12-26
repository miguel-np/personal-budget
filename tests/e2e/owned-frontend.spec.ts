import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { bindOwnedTransport } from '../../scripts/maintenance-owner-transport.mjs';
import { startOwnedFrontend } from '../../scripts/maintenance-owned-frontend.mjs';

async function reservePort() {
  const server=createServer();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const address=server.address();
  if (!address||typeof address==='string') throw new Error('Synthetic port unavailable');
  await new Promise<void>(resolve=>server.close(()=>resolve()));
  return address.port;
}

test('protected Chromium uses only authenticated owner forwarding and parent status during maintenance', async ({browser})=>{
  test.skip(process.platform!=='linux','Owned transport uses approved Linux runtime.');
  const port=await reservePort();
  const origin='http://127.0.0.1:'+port;
  const root=await mkdtemp(join(tmpdir(),'pb-owned-browser-'));
  const key=randomBytes(32);
  const token=randomBytes(32).toString('hex');
  const moduleUrl=new URL('../../scripts/maintenance-owner-transport.mjs',import.meta.url).href;
  const source=`import {createServer} from 'node:https';
    import {ownerServerTlsOptions,acceptOwnedSocket} from ${JSON.stringify(moduleUrl)};
    let server;
    process.on('disconnect',()=>process.exit(0));
    process.on('message',(message,socket)=>{
      if(message.kind==='init'){
        server=createServer(ownerServerTlsOptions(Buffer.from(message.key,'hex')),(req,res)=>{
          let body='';req.on('data',chunk=>{body+=chunk;});
          req.on('end',()=>{process.send({kind:'observed',path:req.url});
            res.writeHead(200,{'Content-Type':'application/json'});
            res.end(JSON.stringify({body,authorized:req.headers.authorization===message.auth,host:req.headers.host}));
          });
        });
        process.send({kind:'ready'});
      }else if(server)acceptOwnedSocket(server,message,socket);
    });`;
  const child=spawn(process.execPath,['--input-type=module','-e',source],{stdio:['ignore','ignore','ignore','ipc'],env:{}});
  const exit=once(child,'exit');
  let transport: Awaited<ReturnType<typeof bindOwnedTransport>>|undefined;
  let web: Awaited<ReturnType<typeof startOwnedFrontend>>|undefined;
  const observed: string[]=[];
  try {
    await mkdir(join(root,'dist'));
    await writeFile(join(root,'dist','index.html'),'<!doctype html><h1>Local synthetic frontend</h1>');
    const ready=once(child,'message');
    child.send({kind:'init',key:key.toString('hex'),auth:'Basic '+Buffer.from('budget:'+token).toString('base64')});
    await ready;
    child.on('message',(message: {kind?:string;path?:string})=>{
      if(message.kind==='observed'&&message.path)observed.push(message.path);
    });
    transport=await bindOwnedTransport(child);
    expect(transport.open(child)).toBe(true);
    const status={operationId:randomUUID(),phase:'archiving',archive:'unknown',runtime:'unknown'};
    web=await startOwnedFrontend({owner:{bootId:randomUUID(),port:transport.port,key},frontendPort:port,
      localAccessToken:token,allowedOrigins:[origin],readStatus:()=>status,webRoot:root});
    const context=await browser.newContext({httpCredentials:{origin,username:'budget',password:token}});
    try {
      const page=await context.newPage();
      const response=await page.goto(origin);
      expect(response?.status()).toBe(200);
      expect(response?.headers()['content-security-policy']).toContain("connect-src 'self'");
      await expect(page.getByRole('heading',{name:'Local synthetic frontend'})).toBeVisible();
      const result=await page.evaluate(async()=>{
        const response=await fetch('/api/v1/synthetic',{method:'POST',body:'synthetic only'});
        return {status:response.status,data:await response.json() as unknown};
      });
      expect(result).toEqual({status:200,data:{body:'synthetic only',authorized:true,host:'127.0.0.1:'+port}});
      expect(await web.pause()).toBe(true);
      const paused=await page.evaluate(async()=>{
        const [dynamic,status]=await Promise.all([fetch('/api/v1/synthetic'),fetch('/api/v1/backups/maintenance-status')]);
        return {dynamic:dynamic.status,status:status.status,data:await status.json() as unknown};
      });
      expect(paused).toEqual({dynamic:503,status:200,data:{data:status}});
      await page.reload();
      await expect(page.getByRole('heading',{name:'Local synthetic frontend'})).toBeVisible();
      expect(observed).toEqual(['/api/v1/synthetic']);
    }finally{await context.close();}
  }finally{
    await web?.close();
    await transport?.close();
    if(child.connected)child.disconnect();
    await exit;
    await rm(root,{recursive:true,force:true});
  }
});
