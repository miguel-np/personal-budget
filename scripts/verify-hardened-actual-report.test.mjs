import test from 'node:test';
import assert from 'node:assert/strict';
import { assertCandidatePackageLock, verifyHardenedActualReport } from './verify-hardened-actual-report.mjs';
import candidateLock from '../infrastructure/actual/package-lock.json' with { type: 'json' };

const imageId = 'sha256:' + 'a'.repeat(64);
const sourceCommit = 'b'.repeat(40);
const approvedSource = '668a1ba142c1bec2541c96cc9f785841296a3ef2';
const approvedImages = {
  amd64: 'sha256:b6c026991ff1b3a2ff203588a679b0267ef461ef76cef5cc94f601db9b658367',
  arm64: 'sha256:5d4b13a767bd130ce84a272f0c90248807d7952f772f7a3c96ad46c2131ab3f2',
};
const matcherPath = 'app/node_modules/minimatch/node_modules/@isaacs/nonrecursive-glob-match/package.json';

function report(architecture = 'amd64', profile = 'candidate') {
  const approved = profile === 'approved';
  return {
    ArtifactType: 'container_image',
    ArtifactName: '/actual.tar',
    Metadata: {
      ImageID: approved ? approvedImages[architecture] : imageId,
      ImageConfig: { os: 'linux', architecture, config: { Labels: { 'org.opencontainers.image.version': '26.12.0', 'org.opencontainers.image.source': 'https://github.com/miguel-np/personal-budget', 'org.opencontainers.image.revision': approved ? approvedSource : sourceCommit } } },
    },
    Results: [
      { Class: 'os-pkgs', Type: 'alpine', Packages: [{ Name: 'musl', Version: '1.2.6-r0' }] },
      { Class: 'lang-pkgs', Type: 'node-pkg', Packages: [
        ['axios', '1.23.0'], ['cross-spawn', '7.1.2'], ['glob', approved ? '14.0.9' : '15.0.21'],
        ['minimatch', approved ? '11.0.27' : '11.0.33'], ['semver', '7.8.6'], ['tar', approved ? '8.2.1' : '8.2.2'],
      ].map(([Name, Version]) => ({ Name, Version, FilePath: 'app/node_modules/' + Name + '/package.json' })).concat({
        Name: '@isaacs/nonrecursive-glob-match', Version: approved ? '1.1.13' : '1.1.15', FilePath: matcherPath,
      }) },
    ],
  };
}

test('complete zero-report inventory identifies each approved native platform', () => {
  for (const architecture of ['amd64', 'arm64']) {
    assert.deepEqual(verifyHardenedActualReport(report(architecture), imageId, architecture, sourceCommit), {
      imageId, platform: 'linux/' + architecture,
      osPackages: 1, nodePackages: 7, reportedVulnerabilities: 0,
    });
  }
});

test('rejects a different image, architecture, artifact, or server version', () => {
  const cases = [
    (item) => { item.Metadata.ImageID = 'sha256:' + 'b'.repeat(64); },
    (item) => { item.Metadata.ImageConfig.architecture = 'arm64'; },
    (item) => { item.Metadata.ImageConfig.os = 'windows'; },
    (item) => { item.ArtifactType = 'filesystem'; },
    (item) => { item.ArtifactName = '/different.tar'; },
    (item) => { item.Metadata.ImageConfig.config.Labels['org.opencontainers.image.version'] = '26.11.0'; },
  ];
  for (const mutate of cases) {
    const item = report();
    mutate(item);
    assert.throws(() => verifyHardenedActualReport(item, imageId, 'amd64', sourceCommit), /expected image and platform/u);
  }
  assert.throws(() => verifyHardenedActualReport(report(), imageId, 's390x', sourceCommit), /expected image and platform/u);
});

test('rejects a report from another source commit', () => {
  const item = report();
  item.Metadata.ImageConfig.config.Labels['org.opencontainers.image.revision'] = 'c'.repeat(40);
  assert.throws(() => verifyHardenedActualReport(item, imageId, 'amd64', sourceCommit), /expected source commit/u);
});

test('rejects empty or malformed package inventories in either ecosystem', () => {
  for (const index of [0, 1]) {
    const item = report();
    item.Results[index].Packages = [];
    assert.throws(() => verifyHardenedActualReport(item, imageId, 'amd64', sourceCommit), /package coverage/u);
    item.Results[index].Packages = [{ Name: 'unverified' }];
    assert.throws(() => verifyHardenedActualReport(item, imageId, 'amd64', sourceCommit), /package coverage/u);
  }
});

test('rejects a missing, outdated, misleadingly nested, or duplicated patched package', () => {
  const cases = [
    (packages) => { packages.shift(); },
    (packages) => { packages[0].Version = '1.21.0'; },
    (packages) => { packages.find((pkg) => pkg.Name === 'tar').Version = '8.2.1'; },
    (packages) => { packages.find((pkg) => pkg.Name === 'glob').Version = '14.0.9'; },
    (packages) => { packages.find((pkg) => pkg.Name === 'minimatch').Version = '11.0.18'; },
    (packages) => { packages.find((pkg) => pkg.Name === '@isaacs/nonrecursive-glob-match').Version = '1.1.9'; },
    (packages) => { packages.find((pkg) => pkg.Name === '@isaacs/nonrecursive-glob-match').FilePath = 'app/node_modules/@isaacs/nonrecursive-glob-match/package.json'; },
    (packages) => { packages.splice(packages.findIndex((pkg) => pkg.Name === '@isaacs/nonrecursive-glob-match'), 1); },
    (packages) => { packages[0].FilePath = 'elsewhere/node_modules/axios/package.json'; },
    (packages) => { packages.push({ ...packages[0] }); },
  ];
  for (const mutate of cases) {
    const item = report();
    mutate(item.Results[1].Packages);
    assert.throws(() => verifyHardenedActualReport(item, imageId, 'amd64', sourceCommit), /Unverified hardened Actual patch/u);
  }
});

test('rejects a vulnerability at any severity or in any result', () => {
  for (const severity of ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL', 'UNKNOWN']) {
    const item = report();
    item.Results.push({ Class: 'lang-pkgs', Type: 'node-pkg', Vulnerabilities: [{ Severity: severity }] });
    assert.throws(() => verifyHardenedActualReport(item, imageId, 'amd64', sourceCommit), /zero vulnerabilities/u);
  }
  const malformed = report();
  malformed.Results[0].Vulnerabilities = '';
  assert.throws(() => verifyHardenedActualReport(malformed, imageId, 'amd64', sourceCommit), /zero vulnerabilities/u);
});

test('approved scans retain only the package identities of the exact published image', () => {
  for (const architecture of ['amd64', 'arm64']) {
    const id = approvedImages[architecture];
    const item = report(architecture, 'approved');
    assert.deepEqual(verifyHardenedActualReport(item, id, architecture, approvedSource, 'approved'), {
      imageId: id, platform: 'linux/' + architecture,
      osPackages: 1, nodePackages: 7, reportedVulnerabilities: 0,
    });
    for (const [name, vulnerableVersion] of [['minimatch', '11.0.18'], ['@isaacs/nonrecursive-glob-match', '1.1.9']]) {
      const wrong = report(architecture, 'approved');
      wrong.Results[1].Packages.find((pkg) => pkg.Name === name).Version = vulnerableVersion;
      assert.throws(() => verifyHardenedActualReport(wrong, id, architecture, approvedSource, 'approved'), /Unverified hardened Actual patch/u);
    }
  }
});

test('approved identity cannot be reused for a different source or image', () => {
  const wrongSource = report('amd64', 'approved');
  wrongSource.Metadata.ImageConfig.config.Labels['org.opencontainers.image.revision'] = sourceCommit;
  assert.throws(() => verifyHardenedActualReport(wrongSource, approvedImages.amd64, 'amd64', sourceCommit, 'approved'), /approved Actual package identity/u);
  const wrongImage = report('amd64', 'approved');
  wrongImage.Metadata.ImageID = imageId;
  assert.throws(() => verifyHardenedActualReport(wrongImage, imageId, 'amd64', approvedSource, 'approved'), /approved Actual package identity/u);
  assert.throws(() => verifyHardenedActualReport(report(), imageId, 'amd64', sourceCommit, 'unknown'), /Unknown hardened Actual scan profile/u);
});

test('rejects the superseded hardened image identity despite the unchanged server version', () => {
  const previousSource = '21b056e987f8f68cc239f0562f853e3f6498b1d2';
  const previousImages = {
    amd64: 'sha256:758c786d9e0881e0599f6c8f3f26990d4779643915c6065654401a7821517fc4',
    arm64: 'sha256:8140b810b43054159f1f6c078309cb13f787f27b107b86f3b2a6eed9bb8c4a4f',
  };
  for (const architecture of ['amd64', 'arm64']) {
    const previous = report(architecture, 'approved');
    previous.Metadata.ImageID = previousImages[architecture];
    previous.Metadata.ImageConfig.config.Labels['org.opencontainers.image.revision'] = previousSource;
    assert.throws(() => verifyHardenedActualReport(previous, previousImages[architecture], architecture, previousSource, 'approved'), /approved Actual package identity/u);
  }
});

test('approved scans still reject every reported vulnerability regardless of severity', () => {
  for (const severity of ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL', 'UNKNOWN']) {
    const item = report('amd64', 'approved');
    item.Results[1].Vulnerabilities = [{ Severity: severity }];
    assert.throws(() => verifyHardenedActualReport(item, approvedImages.amd64, 'amd64', approvedSource, 'approved'), /zero vulnerabilities/u);
  }
});

test('both scan profiles reject extra copies of the patched matchers, even outside the expected package path', () => {
  for (const profile of ['candidate', 'approved']) {
    const id = profile === 'approved' ? approvedImages.amd64 : imageId;
    const commit = profile === 'approved' ? approvedSource : sourceCommit;
    for (const [name, vulnerable] of [['minimatch', '11.0.18'], ['@isaacs/nonrecursive-glob-match', '1.1.9']]) {
      const wrong = report('amd64', profile);
      const pkg = wrong.Results[1].Packages.find((entry) => entry.Name === name);
      wrong.Results[1].Packages.push({ ...pkg, Version: vulnerable, FilePath: 'app/node_modules/other/node_modules/' + name + '/package.json' });
      assert.throws(() => verifyHardenedActualReport(wrong, id, 'amd64', commit, profile), /Unverified hardened Actual patch/u);
      const duplicate = report('amd64', profile);
      duplicate.Results[1].Packages.push({ ...duplicate.Results[1].Packages.find((entry) => entry.Name === name) });
      assert.throws(() => verifyHardenedActualReport(duplicate, id, 'amd64', commit, profile), /Unverified hardened Actual patch/u);
    }
  }
});

test('candidate package expectations cannot silently diverge from the exact patch lock', () => {
  assert.doesNotThrow(() => assertCandidatePackageLock(candidateLock));
  for (const path of ['node_modules/glob', 'node_modules/tar', 'node_modules/minimatch', 'node_modules/minimatch/node_modules/@isaacs/nonrecursive-glob-match']) {
    const wrong = structuredClone(candidateLock);
    wrong.packages[path].version = '0.0.0';
    assert.throws(() => assertCandidatePackageLock(wrong), /Candidate hardened Actual package identity differs from lock/u);
    delete wrong.packages[path];
    assert.throws(() => assertCandidatePackageLock(wrong), /Candidate hardened Actual package identity differs from lock/u);
  }
});

test('new candidate versions are not proof of a change to the approved image', () => {
  for (const [name, version] of [['glob', '15.0.21'], ['tar', '8.2.2'], ['minimatch', '11.0.33'], ['@isaacs/nonrecursive-glob-match', '1.1.15']]) {
    const item = report('amd64', 'approved');
    item.Results[1].Packages.find((pkg) => pkg.Name === name).Version = version;
    assert.throws(() => verifyHardenedActualReport(item, approvedImages.amd64, 'amd64', approvedSource, 'approved'), /Unverified hardened Actual patch/u);
  }
});
