import { pathToFileURL } from 'node:url';

async function request(path, data) {
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GH_TOKEN } = process.env;
  const response = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/${path}`, {
    method: data ? 'POST' : 'GET',
    headers: {
      Authorization: `Bearer ${GH_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(30000),
  });
  if (response.status === 404 && !data) return null;
  if (!response.ok) throw new Error(`GitHub returned ${response.status} for ${path}`);
  return response.json();
}

function releaseNotes(pr) {
  const summary = (pr.body ?? '')
    .replace(/^\s*## Problema y solución\s*/i, '')
    .trim()
    .split(/\n\s*\n|\n## /)[0].trim();
  const useTitle = !summary || summary.includes('<') || /^(?:#|Describe el problema,)/i.test(summary);
  const description = (useTitle ? pr.title : summary).replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return `${description}\n\n[PR #${pr.number}](${pr.html_url}) · @${pr.user?.login ?? 'ghost'}`;
}

export async function publish(sha, api = request) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('Invalid merge SHA');
  for (const workflow of ['ci.yml', 'security.yml']) {
    const { workflow_runs: runs } = await api(
      `actions/workflows/${workflow}/runs?branch=main&event=push&head_sha=${sha}&per_page=1`,
    );
    const run = runs[0];
    if (run?.head_sha !== sha || run.conclusion !== 'success') {
      return `Waiting for ${workflow} to succeed on ${sha}`;
    }
  }

  const pulls = await api(`commits/${sha}/pulls`);
  const pr = pulls.find(item =>
    item.merged_at && item.base.ref === 'main' && item.merge_commit_sha === sha
  );
  if (!pr) return 'No merged PR for this push';

  const tag = `pr-${pr.number}`;
  const name = `${pr.title} (#${pr.number})`;
  const body = releaseNotes(pr);
  const refPath = `git/ref/tags/${tag}`;
  let ref = await api(refPath);
  if (!ref) {
    const annotation = await api('git/tags', {
      tag, message: `${name}\n\n${body}`, object: sha, type: 'commit',
    });
    await api('git/refs', { ref: `refs/tags/${tag}`, sha: annotation.sha });
    ref = await api(refPath);
  }

  // A retry can resume after the tag was pushed, but must never move it.
  if (ref?.object.type !== 'tag') throw new Error(`Expected annotated tag ${tag}`);
  const target = await api(`git/tags/${ref.object.sha}`);
  if (target.tag !== tag || target.object.type !== 'commit' || target.object.sha !== sha) {
    throw new Error(`Tag ${tag} does not match ${sha}`);
  }
  if (await api(`releases/tags/${tag}`)) return `Already published ${tag}`;
  const release = await api('releases', {
    tag_name: tag, target_commitish: sha, name, body, prerelease: true, make_latest: 'false',
  });
  return release.html_url;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(await publish(process.env.MERGE_SHA));
}
