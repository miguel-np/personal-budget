import assert from 'node:assert/strict';
import test from 'node:test';
import { publish } from './publish.mjs';

const sha = 'a'.repeat(40);
const pull = {
  number: 303, title: 'Recuperar el foco', user: { login: 'author' },
  body: '## Problema y solución\n\nSe recupera el foco.\n\n## Validación\n- Pruebas',
  html_url: 'https://github.com/example/repo/pull/303',
  base: { ref: 'main' }, merged_at: '2026-01-01', merge_commit_sha: sha,
};

function github({ pulls = [pull], security = 'success' } = {}) {
  const writes = [];
  const resources = new Map([
    [`commits/${sha}/pulls`, pulls],
    ['git/ref/tags/pr-303', null],
    ['releases/tags/pr-303', null],
  ]);
  async function api(path, data) {
    for (const workflow of ['ci.yml', 'security.yml']) {
      if (path === `actions/workflows/${workflow}/runs?branch=main&event=push&head_sha=${sha}&per_page=1`) {
        const conclusion = workflow === 'ci.yml' ? 'success' : security;
        return { workflow_runs: [{ head_sha: sha, conclusion }] };
      }
    }
    if (!data && resources.has(path)) return resources.get(path);
    writes.push(path);
    if (path === 'git/tags') {
      resources.set('git/tags/annotation', { tag: data.tag, object: { sha: data.object, type: data.type } });
      return { sha: 'annotation' };
    }
    if (path === 'git/refs') {
      resources.set(`git/ref/tags/pr-303`, { object: { type: 'tag', sha: data.sha } });
      assert.equal(data.ref, 'refs/tags/pr-303');
      return;
    }
    if (path === 'releases') {
      resources.set(`releases/tags/${data.tag_name}`, data);
      return { html_url: 'release-url' };
    }
    assert.fail(path);
  }
  return { api, resources, writes };
}

test('publishes the merge once and resumes after a partial publication', async () => {
  const { api, resources, writes } = github();
  assert.equal(await publish(sha, api), 'release-url');
  const release = resources.get('releases/tags/pr-303');
  assert.equal(release.target_commitish, sha);
  assert.equal(release.prerelease, true);
  assert.equal(release.make_latest, 'false');
  assert.equal(release.body, `Se recupera el foco.\n\n[PR #303](${pull.html_url}) · @author`);
  await publish(sha, api);
  assert.deepEqual(writes, ['git/tags', 'git/refs', 'releases']);
  resources.set('releases/tags/pr-303', null);
  await publish(sha, api);
  assert.equal(writes.length, 4);
  assert.equal(writes.at(-1), 'releases');
});

test('requires successful checks and a matching merge into main', async () => {
  for (const options of [
    { security: null }, { security: 'failure' }, { pulls: [] },
    { pulls: [{ ...pull, merged_at: null }] },
    { pulls: [{ ...pull, base: { ref: 'other' } }] },
    { pulls: [{ ...pull, merge_commit_sha: 'b'.repeat(40) }] },
  ]) {
    const { api, writes } = github(options);
    await publish(sha, api);
    assert.deepEqual(writes, []);
  }
});

test('refuses to reuse a tag on a different commit', async () => {
  const { api, resources, writes } = github();
  resources.set('git/ref/tags/pr-303', { object: { type: 'tag', sha: 'old' } });
  resources.set('git/tags/old', { tag: 'pr-303', object: { type: 'commit', sha: 'old' } });
  await assert.rejects(publish(sha, api), /does not match/);
  assert.deepEqual(writes, []);
});

test('uses the title when the PR template has no summary', async () => {
  for (const body of [null, '## Problema y solución\n\n## Validación\n- Pruebas']) {
    const { api, resources } = github({ pulls: [{ ...pull, body }] });
    await publish(sha, api);
    assert.equal(resources.get('releases/tags/pr-303').body.split('\n')[0], pull.title);
  }
});

test('falls back to plain text for nested HTML comments', async () => {
  const pr = { ...pull, title: 'Importe < 5', body: 'Texto <!<!-- -->-- oculto -->' };
  const { api, resources } = github({ pulls: [pr] });
  await publish(sha, api);
  assert.equal(resources.get('releases/tags/pr-303').body.split('\n')[0], 'Importe &lt; 5');
});
