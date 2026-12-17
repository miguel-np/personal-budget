import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('isolates stdio profiles, redacts diagnostics and disconnects revoked sessions', async () => {
 const home = mkdtempSync(join(tmpdir(), 'profiles-'));
 const env = { ...process.env, HOME: home, USERPROFILE: home, PERSONAL_BUDGET_MCP_ALLOWED_TOOLS: 'get_monthly_summary' };
 const cli = (...args: string[]) => spawnSync(process.execPath, ['services/mcp/clients.mjs', ...args], {env, encoding:'utf8'});
 const setup = (alias: string, selection = '') => {
  const output = cli('configure', alias, selection).stdout;
  return JSON.parse(output.slice(output.indexOf('{'))).args as string[];
 };
 try {
  expect(cli('configure', '../bad', '*').status).toBe(2);
  expect(cli('configure', 'valid', '*').status).toBe(2);
  const empty = setup('empty');
  const args = setup('local', 'get_net_worth_summary');
  const list = JSON.stringify({jsonrpc:'2.0', id:1, method:'prompts/list'}) + '\n';
  const denied = spawnSync(process.execPath, empty, {env, input:list, encoding:'utf8'});
  expect(JSON.parse(denied.stdout).result.prompts).toEqual([]);
  const child = spawn(process.execPath, args, {env});
  try {
   child.stdin.write(list);
   expect(String((await once(child.stdout, 'data'))[0])).toContain('wealth_review');
   child.stdin.write(JSON.stringify({jsonrpc:'2.0', id:2, method:'tools/call',
    params:{name:'get_monthly_summary', arguments:{month:'secret'}}}) + '\n');
   expect(String((await once(child.stdout, 'data'))[0])).toContain('not authorized');
   const status = cli('status').stdout;
   expect(status).toContain('get_monthly_summary error');
   expect(status).not.toContain('secret');
   const exit = once(child, 'exit');
   expect(cli('revoke','local').status).toBe(0);
   await exit;
   setup('local');
   expect(spawnSync(process.execPath, args, {env, input:list}).status).toBe(2);
  } finally { child.kill(); }
 } finally { rmSync(home, {recursive:true, force:true}); }
}, 15000);
