import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Reviewed single-bind CI fixture, including its explicit create_host_path: false.
// A fixture change requires reviewing this source contract before allowing normalization.
const expectedSha256 = 'ac5701f4b40f089b54c4a9ad16d30d0cbd1a581b9c710557bd5cc1fc01a39b66';

export async function assertSyntheticComposeSource(root) {
  if (typeof root !== 'string' || resolve(root) !== root || await realpath(root) !== root) {
    throw new Error('Synthetic Compose source requires the real repository path.');
  }
  const path = join(root, 'infrastructure/actual/compose.synthetic.yaml');
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.uid !== process.getuid?.() ||
      (info.mode & 0o022) !== 0 || await realpath(path) !== path) {
    throw new Error('Synthetic Compose source is not the expected regular repository-owned file.');
  }
  const bytes = await readFile(path);
  if (createHash('sha256').update(bytes).digest('hex') !== expectedSha256) {
    throw new Error('Synthetic Compose source differs from the reviewed explicit no-host-path-creation fixture.');
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 3) throw new Error('Provide the real repository path for synthetic Compose source verification.');
  await assertSyntheticComposeSource(process.argv[2]);
}
