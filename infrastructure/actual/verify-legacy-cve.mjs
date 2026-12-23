import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';

const expected = ['LICENSE', 'README.md', 'index.js', 'package.json'];
function check(directory, version) {
  const entries = readdirSync(directory).sort();
  if (JSON.stringify(entries) !== JSON.stringify(expected) ||
      entries.some(name => !lstatSync(join(directory, name)).isFile())) {
    throw new Error('Unexpected package layout; do not overlay files.');
  }
  const metadata = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
  if (metadata.name !== 'http-cache-semantics' || metadata.version !== version) {
    throw new Error('Unexpected package identity.');
  }
  return metadata;
}
const patch = check('/patch', '4.3.0');
if (Object.keys(patch.dependencies ?? {}).length ||
    Object.keys(patch.optionalDependencies ?? {}).length ||
    Object.keys(patch.peerDependencies ?? {}).length ||
    patch.main !== 'index.js' || patch.exports) {
  throw new Error('Unexpected replacement dependency or entry point.');
}
const targets = process.argv.slice(2);
if (!['app,npm', 'npm'].includes(targets.join(','))) throw new Error('Invalid target matrix');
for (const target of targets) check('/original/' + target, '4.2.0');
