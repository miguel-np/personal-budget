import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import approvedRuntime from '../infrastructure/actual/approved-runtime.json' with { type: 'json' };
import approvedScanPackages from '../infrastructure/actual/approved-scan-packages.json' with { type: 'json' };
import candidateLock from '../infrastructure/actual/package-lock.json' with { type: 'json' };

const sha256Image = /^sha256:[0-9a-f]{64}$/u;
const sourceRepository = 'https://github.com/miguel-np/personal-budget';
const architectures = new Set(['amd64', 'arm64']);
const packageLocations = new Map([
  ['axios', 'axios'],
  ['cross-spawn', 'cross-spawn'],
  ['glob', 'glob'],
  ['minimatch', 'minimatch'],
  ['@isaacs/nonrecursive-glob-match', 'minimatch/node_modules/@isaacs/nonrecursive-glob-match'],
  ['semver', 'semver'],
  ['tar', 'tar'],
]);
const uniqueMatcherNames = new Set(['minimatch', '@isaacs/nonrecursive-glob-match']);
const candidatePackages = {
  axios: '1.23.0',
  'cross-spawn': '7.1.2',
  glob: '15.0.21',
  minimatch: '11.0.33',
  '@isaacs/nonrecursive-glob-match': '1.1.15',
  semver: '7.8.6',
  tar: '8.2.2',
};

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

export function assertCandidatePackageLock(lock) {
  for (const [name, relativePath] of packageLocations) {
    // Axios is independently checksum-pinned in the Dockerfile, not part of this npm lock.
    if (name !== 'axios' && lock?.packages?.['node_modules/' + relativePath]?.version !== candidatePackages[name]) {
      throw new Error('Candidate hardened Actual package identity differs from lock: ' + name);
    }
  }
}

function expectedPackageVersions(profile, imageId, architecture, sourceCommit) {
  if (profile === 'candidate') {
    assertCandidatePackageLock(candidateLock);
    return candidatePackages;
  }
  if (profile !== 'approved') throw new Error('Unknown hardened Actual scan profile.');
  if (approvedScanPackages.schemaVersion !== 1 ||
      approvedScanPackages.reference !== approvedRuntime.reference ||
      approvedScanPackages.sourceCommit !== approvedRuntime.sourceCommit ||
      sourceCommit !== approvedRuntime.sourceCommit ||
      imageId !== approvedRuntime.platforms?.['linux/' + architecture]?.imageId) {
    throw new Error('Unverified approved Actual package identity.');
  }
  return approvedScanPackages.packages;
}

function requirePatchedPackages(packages, versions) {
  if (!versions || Object.keys(versions).length !== packageLocations.size ||
      [...packageLocations.keys()].some((name) => typeof versions[name] !== 'string' || !versions[name])) {
    throw new Error('Incomplete hardened Actual package identity.');
  }
  for (const [name, relativePath] of packageLocations) {
    const path = 'app/node_modules/' + relativePath + '/package.json';
    const matches = packages.filter((pkg) => pkg.FilePath === path);
    if (matches.length !== 1 || matches[0].Name !== name || matches[0].Version !== versions[name] ||
        (uniqueMatcherNames.has(name) && packages.filter((pkg) => pkg.Name === name).length !== 1)) {
      throw new Error('Unverified hardened Actual patch: ' + name);
    }
  }
}

export function verifyHardenedActualReport(report, imageId, architecture, sourceCommit, profile = 'candidate') {
  requireIdentity(report, imageId, architecture, sourceCommit);
  const results = report.Results;
  if (!Array.isArray(results) || results.some((result) =>
    result.Vulnerabilities != null && (!Array.isArray(result.Vulnerabilities) || result.Vulnerabilities.length !== 0))) {
    throw new Error('The hardened Actual scan does not report zero vulnerabilities.');
  }
  const osPackages = packagesFor(results, 'os-pkgs', 'alpine');
  const nodePackages = packagesFor(results, 'lang-pkgs', 'node-pkg');
  requirePatchedPackages(nodePackages, expectedPackageVersions(profile, imageId, architecture, sourceCommit));
  return { imageId, platform: 'linux/' + architecture, osPackages: osPackages.length, nodePackages: nodePackages.length, reportedVulnerabilities: 0 };
}

async function main() {
  const [reportPath, imageId, architecture, sourceCommit, dbMetadataPath, profile = 'candidate'] = process.argv.slice(2);
  if (!reportPath || !dbMetadataPath || !/^[0-9a-f]{40}$/u.test(sourceCommit ?? '')) {
    throw new Error('Provide the scan report, expected image ID, architecture, exact source commit, and database metadata.');
  }
  const bytes = await readFile(reportPath);
  const identity = verifyHardenedActualReport(JSON.parse(bytes.toString('utf8')), imageId, architecture, sourceCommit, profile);
  process.stdout.write(JSON.stringify({
    ...identity, sourceCommit, reportSha256: createHash('sha256').update(bytes).digest('hex'),
    dbMetadataSha256: createHash('sha256').update(await readFile(dbMetadataPath)).digest('hex'),
  }, null, 2) + '\n');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await main();
}
