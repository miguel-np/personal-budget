import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';

const packageFiles = ['LICENSE', 'README.md', 'index.js', 'package.json'];
// Node's bundled npm omits this dependency's README (unlike the npm tarball).
const bundledNpmFiles = ['LICENSE', 'index.js', 'package.json'];
function check(directory, version, expected) {
  const entries = readdirSync(directory).sort();
  const layout = entries.map(name => {
    const stat = lstatSync(join(directory, name));
    const type = stat.isFile() ? 'file' : stat.isSymbolicLink() ? 'symlink' : stat.isDirectory() ? 'directory' : 'other';
    return { name, type };
  });
  if (JSON.stringify(entries) !== JSON.stringify(expected) || layout.some(entry => entry.type !== 'file')) {
    throw new Error(`Unexpected package layout in ${directory}; do not overlay files. Expected ${JSON.stringify(expected)}, observed ${JSON.stringify(layout)}.`);
  }
  const metadata = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
  if (metadata.name !== 'http-cache-semantics' || metadata.version !== version) {
    throw new Error('Unexpected package identity.');
  }
  return metadata;
}
const patch = check('/patch', '4.3.0', packageFiles);
if (Object.keys(patch.dependencies ?? {}).length ||
    Object.keys(patch.optionalDependencies ?? {}).length ||
    Object.keys(patch.peerDependencies ?? {}).length ||
    patch.main !== 'index.js' || patch.exports) {
  throw new Error('Unexpected replacement dependency or entry point.');
}
const targets = process.argv.slice(2);
if (!['app,npm', 'npm'].includes(targets.join(','))) throw new Error('Invalid target matrix');
for (const target of targets) check('/original/' + target, '4.2.0', target === 'npm' ? bundledNpmFiles : packageFiles);
