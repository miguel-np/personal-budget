import assert from 'node:assert/strict';
import { createServer, get } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { observeSearchRequests } from './web-search-acceptance-isolation.mjs';

test('observes real loopback requests and retains counts only', async t => {
  const server = createServer((_, response) => response.end('{}'));
  t.after(() => server.close());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = new URL('http://127.0.0.1:' + server.address().port);
  const query = 'consulta pública';
  const path = '/search?' + new URLSearchParams({ q: query, format: 'json', safesearch: '2', pageno: '1' });
  const headers = { accept: 'application/json', 'user-agent': 'PersonalBudget/0.1 local-web-research' };
  async function send(suffix, extra) {
    const request = get(new URL(path + suffix, origin), { headers: { ...headers, ...extra } });
    const [response] = await once(request, 'response');
    response.resume();
    await once(response, 'end');
  }
  const finish = observeSearchRequests(origin, [query]);
  await send('');
  assert.deepEqual(finish(), { expected: 1, observed: 1, rejected: 0, matched: true });
  const audit = observeSearchRequests(origin, [query, query, query, 'different', query]);
  await send('&q=duplicate');
  await send('', { cookie: 'synthetic' });
  await send('', { authorization: 'synthetic' });
  await send('');
  assert.deepEqual(audit(), { expected: 5, observed: 4, rejected: 4, matched: false });
});
