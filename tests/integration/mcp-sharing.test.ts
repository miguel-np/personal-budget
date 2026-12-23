import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { afterEach, expect, it } from 'vitest';
import { cleanupTestApps, createRepository, createTestApp } from '../../services/api/tests/app-test-fixtures.js';
import { managedProfiles } from '../../services/api/src/sharing-status.js';

afterEach(cleanupTestApps);

it('projects real recurring findings through a managed stdio profile and stops reads after revocation', async () => {
  const day = (ago: number) => new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10);
  const transactions = [95, 65, 35, 5].map((days) => ({
    id: 'transaction-' + days,
    account: 'account-1',
    amount: -1500,
    date: day(days),
    currencyCode: 'EUR',
    category: 'food',
    payee_name: 'Ejemplo de tienda',
    notes: 'nota privada',
  }));
  const app = await createTestApp(
    createRepository({
      listTransactions: async (_account, start, end) =>
        transactions.filter((item) => item.date >= start && item.date <= end),
    }),
  );
  let reads = 0;
  const server = createServer(async (req, res) => {
    reads++;
    const response = await app.inject({ method: 'GET', url: req.url! });
    res.writeHead(response.statusCode, { 'Content-Type': 'application/json' }).end(response.body);
  });
  const home = await mkdtemp(join(tmpdir(), 'mcp-e2e-'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Missing fixture address');
  const env = { ...process.env, HOME: home, USERPROFILE: home, PERSONAL_BUDGET_API_URL: 'http://127.0.0.1:' + address.port };
  const cli = (...args: string[]) =>
    spawnSync(process.execPath, ['services/mcp/clients.mjs', ...args], { env, encoding: 'utf8' });
  const name = 'get_financial_findings';
  const directory = join(home, '.personal-budget', 'mcp-clients');
  try {
    for (const restricted of [false, true]) {
      const fields = restricted ? [JSON.stringify({ [name]: ['findings.type', 'findings.metrics.occurrenceCount'] })] : [];
      const config = cli('configure', 'demo', name, ...fields);
      expect(config.status).toBe(0);
      const args = JSON.parse(config.stdout.slice(config.stdout.indexOf('{'))).args as string[];
      const child = spawn(process.execPath, args, { env });
      const lines = createInterface({ input: child.stdout });
      try {
        const first = once(lines, 'line');
        child.stdin.write(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name, arguments: { startDate: day(120), endDate: day(0) } },
          }) + '\n',
        );
        const [result] = await first;
        expect(result).toContain('recurring-candidate-upcoming');
        expect(result).toContain('occurrenceCount');
        expect(result).not.toContain('account-1');
        expect(result).not.toContain('nota privada');
        if (restricted) expect(result).not.toContain('Ejemplo de tienda');
        else expect(result).toContain('Ejemplo de tienda');
        const profiles = await managedProfiles(directory);
        expect(profiles).toMatchObject([{ alias: 'demo', last: { tool: name, result: 'ok' } }]);
        expect(JSON.stringify(profiles)).not.toContain('generation');
        const closed = once(child, 'close');
        expect(cli('revoke', 'demo').status).toBe(0);
        await closed;
        expect(await managedProfiles(directory)).toEqual([]);
        expect(spawnSync(process.execPath, args, { env, input: '' }).status).toBe(2);
      } finally {
        lines.close();
        child.kill();
      }
    }
    expect(reads).toBe(2);
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(home, { recursive: true, force: true });
  }
}, 20000);
