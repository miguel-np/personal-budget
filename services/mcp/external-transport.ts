import { resolve4 } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIPv4 } from 'node:net';

const reserved = new BlockList();
for (const range of [
 '0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16',
 '168.63.129.16/32','172.16.0.0/12','192.0.0.0/24','192.0.2.0/24','192.31.196.0/24','192.52.193.0/24',
 '192.88.99.0/24','192.168.0.0/16','192.175.48.0/24','198.18.0.0/15',
 '198.51.100.0/24','203.0.113.0/24','224.0.0.0/4','240.0.0.0/4'
]) {
 const [address, prefix] = range.split('/');
 reserved.addSubnet(address!, Number(prefix));
}

export function endpoint(raw: string) {
 const url = new URL(raw);
 if (url.protocol !== 'https:' || url.port || url.username || url.password ||
     url.search || url.hash || raw !== url.href || raw.length > 512 ||
     !/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(url.hostname) ||
     !/^\/[a-zA-Z0-9_./-]*$/.test(url.pathname)) throw Error('Endpoint');
 return url;
}
export function pin(addresses: string[]) {
 if (!addresses.length || addresses.some(ip => !isIPv4(ip) || reserved.check(ip))) throw Error('DNS');
 return addresses[0]!;
}

export const limit = 65536;
export function decode(status: number, type: string, data: Buffer, id?: number) {
 if (data.length > limit) throw Error('Size');
 if (id === undefined && status === 202 && !data.length) return;
 if (id === undefined || status !== 200 || type.split(';')[0]?.trim() !== 'application/json') throw Error('HTTP');
 const message = JSON.parse(data.toString('utf8'));
 if (message?.jsonrpc !== '2.0' || message.id !== id || message.error !== undefined ||
     !message.result || typeof message.result !== 'object' || Array.isArray(message.result)) throw Error('RPC');
 return message.result;
}

export type Send = (method: string, params: object, id?: number) => Promise<unknown>;
export async function connect(raw: string, token: string | undefined, signal: AbortSignal): Promise<Send> {
 signal.throwIfAborted();
 const url = endpoint(raw);
 const address = pin(await Promise.race([
  resolve4(url.hostname),
  new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(Error('Timeout')), { once:true }))
 ]));
 return async (method, params, id) => {
  signal.throwIfAborted();
  const body = JSON.stringify({ jsonrpc:'2.0', method, params, id });
  if (Buffer.byteLength(body) > 8192) throw Error('Size');
  return new Promise((resolve, reject) => {
   // Connect directly to the vetted address, retaining TLS identity and Host.
   const req = request({
    hostname:address, servername:url.hostname, path:url.pathname, method:'POST',
    agent:false, signal, rejectUnauthorized:true, maxHeaderSize:8192,
    headers:{
     host:url.hostname, 'content-type':'application/json', accept:'application/json, text/event-stream',
     'MCP-Protocol-Version':'2025-06-18', 'content-length':Buffer.byteLength(body),
     ...(token ? { authorization:'Bearer ' + token } : {})
    }
   }, response => {
    response.on('error', reject);
    if (response.headers['mcp-session-id'] || response.headers['content-encoding'] ||
        ![200,202].includes(response.statusCode ?? 0) || Number(response.headers['content-length']) > limit) {
     response.destroy();
     reject(Error('HTTP'));
     return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    response.on('data', (chunk: Buffer) => {
     size += chunk.length;
     if (size > limit) response.destroy(Error('Size'));
     else chunks.push(chunk);
    });
    response.on('end', () => {
     try {
      const result = decode(response.statusCode!, response.headers['content-type'] ?? '', Buffer.concat(chunks), id);
      if (token && result && JSON.stringify(result).includes(token)) throw Error('Reflected credential');
      resolve(result);
     }
     catch (error) { reject(error); }
    });
   });
   req.on('error', reject);
   req.end(body);
  });
 };
}
