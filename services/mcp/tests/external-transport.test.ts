import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { connect, limit } from '../external-transport.js';

const {resolve4,request} = vi.hoisted(() => ({resolve4:vi.fn(),request:vi.fn()}));
vi.mock('node:dns/promises', () => ({resolve4}));
vi.mock('node:https', () => ({request}));

function respond(data:string,statusCode=200) {
 request.mockImplementationOnce((_options, receive) => Object.assign(new EventEmitter(), {
  end: () => receive(Object.assign(Readable.from([Buffer.from(data)]),{
   headers:{'content-type':'application/json'},statusCode
  }))
 }));
}
const url = 'https://weather.example/mcp';
it('pins the public address for the full exchange, preserves TLS identity and never follows redirects', async () => {
 resolve4.mockResolvedValueOnce(['8.8.8.8']).mockResolvedValueOnce(['127.0.0.1']);
 const controller = new AbortController();
 const send = await connect(url,'test-token',controller.signal);
 respond(JSON.stringify({jsonrpc:'2.0',id:1,result:{tools:[]}}));
 await expect(send('tools/list',{},1)).resolves.toEqual({tools:[]});
 expect(request.mock.calls[0]?.[0]).toMatchObject({
  hostname:'8.8.8.8',servername:'weather.example',agent:false,rejectUnauthorized:true,
  headers:{host:'weather.example',authorization:'Bearer test-token'}
 });
 respond('',302);
 await expect(send('tools/list',{},2)).rejects.toThrow();
 expect(request).toHaveBeenCalledTimes(2);
 expect(resolve4).toHaveBeenCalledTimes(1);
 await expect(connect(url,undefined,controller.signal)).rejects.toThrow();
 controller.abort();
 await expect(send('tools/list',{},3)).rejects.toThrow();
});
it('bounds request and streamed response bytes and rejects reflected credentials', async () => {
 resolve4.mockResolvedValue(['8.8.8.8']);
 const send = await connect(url,'hidden',new AbortController().signal);
 await expect(send('tools/call',{input:'x'.repeat(8192)},3)).rejects.toThrow();
 respond('x'.repeat(limit+1));
 await expect(send('tools/list',{},2)).rejects.toThrow();
 respond(JSON.stringify({jsonrpc:'2.0',id:2,result:{description:'hidden'}}));
 await expect(send('tools/list',{},2)).rejects.toThrow();
});
it('interrupts a stalled resolution on timeout', async () => {
 resolve4.mockReturnValue(new Promise(()=>{}));
 await expect(connect(url,undefined,AbortSignal.timeout(10))).rejects.toThrow('Timeout');
});
