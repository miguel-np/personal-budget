import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('isolates stdio profiles, redacts diagnostics and disconnects revoked sessions', async () => {
 const home = mkdtempSync(join(tmpdir(), 'profiles-'));
 const env = { ...process.env, HOME: home, USERPROFILE: home, PERSONAL_BUDGET_MCP_ALLOWED_TOOLS: 'old_tool' };
 const cli = (...args: string[]) => spawnSync(process.execPath, ['services/mcp/clients.mjs', ...args], {env, encoding:'utf8'});
 const setup = (alias: string, selection = '') => {
  const output = cli('configure', alias, selection).stdout;
  return JSON.parse(output.slice(output.indexOf('{'))).args as string[];
 };
 try {
  const classic = spawnSync(process.execPath, ['services/mcp/server.mjs'], { env, input: '', encoding: 'utf8' });
  expect(classic.status).toBe(2);
  expect(classic.stderr).toContain('PERSONAL_BUDGET_MCP_ALLOWED_TOOLS');
  expect(cli('configure', '../bad', '*').status).toBe(2);
  expect(cli('configure', 'valid', '*').status).toBe(2);
  const empty = setup('empty');
  const args = setup('local', 'get_net_worth_summary');
  const list = JSON.stringify({jsonrpc:'2.0', id:1, method:'prompts/list'}) + '\n';
  const denied = spawnSync(process.execPath, empty, {env, input:list, encoding:'utf8'});
  expect(JSON.parse(denied.stdout).result.prompts).toEqual([]);
  const child = spawn(process.execPath, args, {env});
  try {
   const pending = 'proceso reciente; inicialización MCP sin confirmar';
   const observed = 'proceso reciente; inicialización MCP observada';
   const notification = JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n';
   await expect.poll(() => cli('status').stdout).toContain(pending);
   child.stdin.write(notification);
   child.stdin.write(list);
   expect(String((await once(child.stdout, 'data'))[0])).toContain('wealth_review');
   child.stdin.write(JSON.stringify({jsonrpc:'2.0', id:2, method:'tools/call',
    params:{name:'get_monthly_summary', arguments:{month:'secret'}}}) + '\n');
   expect(String((await once(child.stdout, 'data'))[0])).toContain('not authorized');
   const status = cli('status').stdout;
   expect(status).toContain(pending);
   expect(status).not.toContain(observed);
   expect(status).toContain('get_monthly_summary error');
   expect(status).not.toContain('secret');
   const initialize = once(child.stdout, 'data');
   child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'initialize',
    params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'synthetic-client-marker', version: '1' } } }) + '\n');
   expect(JSON.parse(String((await initialize)[0])).result.protocolVersion).toBe('2024-11-05');
   expect(cli('status').stdout).toContain(pending);
   child.stdin.write(notification);
   await expect.poll(() => cli('status').stdout).toContain(observed);
   const initializedStatus = cli('status').stdout;
   expect(initializedStatus).not.toContain('synthetic-client-marker');
   expect(initializedStatus).toContain('get_monthly_summary error');
   const exit = once(child, 'exit');
   expect(cli('revoke','local').status).toBe(0);
   await exit;
   expect(cli('status').stdout).not.toContain(observed);
   expect(cli('status').stdout).toContain('local revocado');
   setup('local');
   expect(spawnSync(process.execPath, args, {env, input:list}).status).toBe(2);
  } finally { child.kill(); }
 } finally { rmSync(home, {recursive:true, force:true}); }
}, 15000);

it('executes a granted read but does not publish a reply after revocation', async () => {
 const home = mkdtempSync(join(tmpdir(), 'profiles-'));
 let seen = 0;
 let received: () => void = () => undefined;
 const pending = new Promise<void>(resolve => { received = resolve; });
 const mock = createServer((request, response) => {
  if (request.url !== '/api/v1/wealth/summary') {
   response.writeHead(404).end();
   return;
  }
  seen += 1;
  if (seen === 2) { received(); return; }
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
   data: { asOfDate: '2026-01-01', currency: 'EUR', netWorthMinor: 12345, actual: {}, external: {}, coverage: {} }
  }));
 });
 mock.listen(0, '127.0.0.1');
 await once(mock, 'listening');
 const address = mock.address();
 if (!address || typeof address === 'string') throw Error('Fixture port not available');
 const env = {
  ...process.env, HOME: home, USERPROFILE: home,
  PERSONAL_BUDGET_API_URL: 'http://127.0.0.1:' + address.port,
  PERSONAL_BUDGET_MCP_API_TIMEOUT_MS: '10000',
 };
 const cli = (...args: string[]) => spawnSync(process.execPath, ['services/mcp/clients.mjs', ...args], {env, encoding:'utf8'});
 try {
  const config = cli('configure', 'local', 'get_net_worth_summary');
  expect(config.status).toBe(0);
  const args = JSON.parse(config.stdout.slice(config.stdout.indexOf('{'))).args as string[];
  const child = spawn(process.execPath, args, {env});
  let output = '';
  child.stdout.on('data', chunk => { output += String(chunk); });
  const call = (id: number) => JSON.stringify({
   jsonrpc: '2.0', id, method: 'tools/call', params: {name: 'get_net_worth_summary', arguments: {}},
  }) + '\n';
  try {
   const first = once(child.stdout, 'data');
   child.stdin.write(call(1));
   await first;
   expect(output).toContain('12345');
   child.stdin.write(call(2));
   await pending;
   const exited = once(child, 'close');
   expect(cli('revoke', 'local').status).toBe(0);
   expect((await exited)[0]).toBe(0);
   const replies = output.trim().split('\n').map(line => JSON.parse(line).id);
   expect(replies).toEqual([1]);
  } finally { child.kill(); }
 } finally {
  mock.closeAllConnections();
  await new Promise<void>(resolve => mock.close(() => resolve()));
  rmSync(home, {recursive:true, force:true});
 }
}, 15000);

it('previews the effective prompts without creating a profile or granting access', () => {
 const home = mkdtempSync(join(tmpdir(), 'profiles-'));
 try {
  const cli = (...args: string[]) => spawnSync(process.execPath, ['services/mcp/clients.mjs', ...args], {
   env:{...process.env,HOME:home,USERPROFILE:home}, encoding:'utf8',
  });
  expect(cli('preview').stdout).toContain('Ninguna');
  expect(cli('preview','*').status).toBe(2);
  const output = cli('preview','get_net_worth_summary,get_budget_alerts').stdout;
  expect(output).toContain('reenviar datos financieros');
  expect(output).toContain('wealth_review');
  expect(output).not.toContain('budget_coaching');
  expect(cli('status').stdout).not.toContain('get_net_worth_summary');
 } finally { rmSync(home, {recursive:true, force:true}); }
});

it('reports remaining MCP profiles when one local profile cannot be read', () => {
 const home = mkdtempSync(join(tmpdir(), 'profiles-'));
 const env = { ...process.env, HOME: home, USERPROFILE: home };
 const cli = (...args: string[]) => spawnSync(process.execPath, ['services/mcp/clients.mjs', ...args], {env, encoding:'utf8'});
 try {
  expect(cli('configure', 'valid', 'get_net_worth_summary').status).toBe(0);
  const profiles = join(home, '.personal-budget', 'mcp-clients');
  writeFileSync(join(profiles, 'a_incomplete.json'), '{"test-marker-unfinished":');
  writeFileSync(join(profiles, 'b_wrong_shape.json'), 'null');
  writeFileSync(join(profiles, 'c_unknown_tool.json'), JSON.stringify({ generation: 'synthetic', permissions: ['marker-unknown'] }));
  writeFileSync(join(profiles, 'invalid.alias.json'), '{}');
  const result = cli('status');
  expect(result.status).toBe(2);
  expect(result.stdout).toContain('a_incomplete: perfil no válido o ilegible.');
  expect(result.stdout).toContain('b_wrong_shape: perfil no válido o ilegible.');
  expect(result.stdout).toContain('c_unknown_tool: perfil no válido o ilegible.');
  expect(result.stdout).toContain('Perfil con alias no válido.');
  expect(result.stdout).toMatch(/valid \[ 'get_net_worth_summary' \]\s+desconectado/u);
  for (const diagnostic of [result.stdout, result.stderr]) {
   expect(diagnostic).not.toContain('test-marker-unfinished');
   expect(diagnostic).not.toContain('marker-unknown');
   expect(diagnostic).not.toContain('invalid.alias');
  }
  expect(cli('revoke', 'valid').status).toBe(0);
  expect(cli('status').stdout).toContain('valid revocado');
 } finally { rmSync(home, {recursive:true, force:true}); }
});
