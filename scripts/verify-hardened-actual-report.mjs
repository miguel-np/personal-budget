import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const sha256Image = /^sha256:[0-9a-f]{64}$/u;
const sourceRepository = 'https://github.com/miguel-np/personal-budget';
const architectures = new Set(['amd64', 'arm64']);
const expectedPackages = new Map([
  ['axios', '1.23.0'],
  ['cross-spawn', '7.1.2'],
  ['glob', '14.0.9'],
  ['minimatch', '11.0.18'],
  ['semver', '7.8.6'],
  ['tar', '8.1.10'],
]);

function requireIdentity(report, imageId, architecture, sourceCommit) {
  const metadata = report.Metadata;
  const labels = metadata?.ImageConfig?.config?.Labels;
  if (!sha256Image.test(imageId) || !architectures.has(architecture) ||
      report.ArtifactType !== 'container_image' || report.ArtifactName !== '/actual.tar' ||
      metadata?.ImageID !== imageId || metadata.ImageConfig?.os !== 'linux' ||
      metadata.ImageConfig?.architecture !== architecture ||
      labels?.['org.opencontainers.image.version'] !== '26.12.0') {
    throw new Error('The hardened Actual scan does not identify the expected image and platform.');
  }
  if (!/^[0-9a-f]{40}$/u.test(sourceCommit ?? '') || labels['org.opencontainers.image.source'] !== sourceRepository ||
      labels['org.opencontainers.image.revision'] !== sourceCommit) {
    throw new Error('The hardened Actual scan does not identify the expected source commit.');
  }
}

function packagesFor(results, className, type) {
  const packages = results.filter((result) => result.Class === className && result.Type === type)
    .flatMap((result) => Array.isArray(result.Packages) ? result.Packages : []);
  if (!packages.length || packages.some((pkg) =>
    typeof pkg.Name !== 'string' || !pkg.Name || typeof pkg.Version !== 'string' || !pkg.Version)) {
    throw new Error('Incomplete hardened Actual package coverage: ' + type);
  }
  return packages;
}

function requirePatchedPackages(packages) {
  for (const [name, version] of expectedPackages) {
    const path = 'app/node_modules/' + name + '/package.json';
    const matches = packages.filter((pkg) => pkg.FilePath === path);
    if (matches.length !== 1 || matches[0].Name !== name || matches[0].Version !== version) {
      throw new Error('Unverified hardened Actual patch: ' + name);
    }
  }
}

export function verifyHardenedActualReport(report, imageId, architecture, sourceCommit) {
  requireIdentity(report, imageId, architecture, sourceCommit);
  const results = report.Results;
  if (!Array.isArray(results) || results.some((result) =>
    result.Vulnerabilities != null && (!Array.isArray(result.Vulnerabilities) || result.Vulnerabilities.length !== 0))) {
    throw new Error('The hardened Actual scan does not report zero vulnerabilities.');
  }
  const osPackages = packagesFor(results, 'os-pkgs', 'alpine');
  const nodePackages = packagesFor(results, 'lang-pkgs', 'node-pkg');
  requirePatchedPackages(nodePackages);
  return { imageId, platform: 'linux/' + architecture, osPackages: osPackages.length, nodePackages: nodePackages.length, reportedVulnerabilities: 0 };
}

async function main() {
  const [reportPath, imageId, architecture, sourceCommit, dbMetadataPath] = process.argv.slice(2);
  if (!reportPath || !dbMetadataPath || !/^[0-9a-f]{40}$/u.test(sourceCommit ?? '')) {
    throw new Error('Provide the scan report, expected image ID, architecture, exact source commit, and database metadata.');
  }
  const bytes = await readFile(reportPath);
  const identity = verifyHardenedActualReport(JSON.parse(bytes.toString('utf8')), imageId, architecture, sourceCommit);
  process.stdout.write(JSON.stringify({
    ...identity, sourceCommit, reportSha256: createHash('sha256').update(bytes).digest('hex'),
    dbMetadataSha256: createHash('sha256').update(await readFile(dbMetadataPath)).digest('hex'),
  }, null, 2) + '\n');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await main();
}
