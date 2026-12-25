import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyHardenedActualReport } from './verify-hardened-actual-report.mjs';

const imageId = 'sha256:' + 'a'.repeat(64);
const sourceCommit = 'b'.repeat(40);

function report(architecture = 'amd64') {
  return {
    ArtifactType: 'container_image',
    ArtifactName: '/actual.tar',
    Metadata: {
      ImageID: imageId,
      ImageConfig: { os: 'linux', architecture, config: { Labels: { 'org.opencontainers.image.version': '26.12.0', 'org.opencontainers.image.source': 'https://github.com/miguel-np/personal-budget', 'org.opencontainers.image.revision': sourceCommit } } },
    },
    Results: [
      { Class: 'os-pkgs', Type: 'alpine', Packages: [{ Name: 'musl', Version: '1.2.6-r0' }] },
      { Class: 'lang-pkgs', Type: 'node-pkg', Packages: [
        ['axios', '1.23.0'], ['cross-spawn', '7.1.2'], ['glob', '14.0.9'],
        ['minimatch', '11.0.18'], ['semver', '7.8.6'], ['tar', '8.2.1'],
      ].map(([Name, Version]) => ({ Name, Version, FilePath: 'app/node_modules/' + Name + '/package.json' })) },
    ],
  };
}

test('complete zero-report inventory identifies each approved native platform', () => {
  for (const architecture of ['amd64', 'arm64']) {
    assert.deepEqual(verifyHardenedActualReport(report(architecture), imageId, architecture, sourceCommit), {
      imageId, platform: 'linux/' + architecture,
      osPackages: 1, nodePackages: 6, reportedVulnerabilities: 0,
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
    (packages) => { packages.find((pkg) => pkg.Name === 'tar').Version = '8.1.10'; },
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
