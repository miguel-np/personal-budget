import { createHash } from 'node:crypto';

function stripCodeExamples(markdown) {
  const backtickFence = String.fromCharCode(96).repeat(3);
  return markdown
    .split(backtickFence).filter((_, index) => index % 2 === 0).join('')
    .split('~~~').filter((_, index) => index % 2 === 0).join('');
}

export function extractMarkdownLinkTargets(markdown) {
  const source = stripCodeExamples(markdown);
  const links = [];
  for (const match of source.matchAll(/!?\[[^\]]*\]\(([^)\n]+)\)/g)) {
    let destination = (match[1] ?? '').trim();
    if (destination.startsWith('<') && destination.includes('>')) {
      destination = destination.slice(1, destination.indexOf('>'));
    } else {
      destination = destination.split(/\s+/u, 1)[0] ?? '';
    }
    if (!destination || /^(?:https?:|mailto:|tel:|data:|javascript:|\/\/)/i.test(destination)) continue;
    links.push(destination);
  }
  return links;
}

export function extractMarkdownLinks(markdown) {
  return extractMarkdownLinkTargets(markdown).filter((destination) => !destination.startsWith('#'));
}

export function slugifyGitHubHeading(value) {
  const backtick = String.fromCharCode(96);
  const codeSpan = new RegExp(backtick + '([^' + backtick + ']*)' + backtick, 'gu');
  const text = value
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(/[<>]/gu, '')
    .replace(codeSpan, '$1')
    .replace(/(?:\*\*|__|\*|_|~~)/gu, '');
  return text.toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '')
    .trim()
    .replace(/\s+/gu, '-');
}

export function extractMarkdownAnchors(markdown) {
  const source = stripCodeExamples(markdown);
  const lines = source.split(/\r?\n/u);
  const anchors = new Set();
  const headingSlugs = new Set();

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const atx = line.match(/^ {0,3}#{1,6}[ \t]+(.+?)\s*#*\s*$/u);
    const setext = !atx && index + 1 < lines.length && /^ {0,3}(?:=+|-+)\s*$/u.test(lines[index + 1] ?? '');
    const heading = atx?.[1] ?? (setext ? line.trim() : undefined);
    if (!heading) continue;

    const base = slugifyGitHubHeading(heading);
    if (!base) continue;
    let slug = base;
    let suffix = 0;
    while (headingSlugs.has(slug) || anchors.has(slug)) {
      suffix += 1;
      slug = base + '-' + suffix;
    }
    headingSlugs.add(slug);
    anchors.add(slug);
  }

  for (const match of source.matchAll(/\b(?:id|name)\s*=\s*(["'])([^"']+)\1/giu)) {
    if (match[2]) anchors.add(match[2]);
  }
  return anchors;
}

function markdownTableVersion(markdown, label) {
  const row = markdown.split(/\r?\n/u).find((line) => {
    if (!line.trimStart().startsWith('|')) return false;
    const cells = line.split('|').map((cell) => cell.trim());
    return (cells[1] ?? '').startsWith(label);
  });
  const value = row?.split('|').map((cell) => cell.trim())[2] ?? '';
  return value.match(/\d+\.\d+\.\d+/u)?.[0];
}

function getPinnedVersions(input) {
  const nodeVersion = input.nvmrc.trim();
  const npmVersion = input.rootManifest.packageManager?.match(/^npm@([0-9]+\.[0-9]+\.[0-9]+)$/u)?.[1];
  const actualApiVersion = input.rootManifest.dependencies?.['@actual-app/api'];
  return { nodeVersion, npmVersion, actualApiVersion };
}

function evaluateRuntimePinning(input, pinned) {
  const errors = [];
  const nodeMajor = pinned.nodeVersion.split('.')[0];
  const npmMajor = pinned.npmVersion?.split('.')[0];
  if (!/^\d+\.\d+\.\d+$/u.test(pinned.nodeVersion)) {
    errors.push('.nvmrc must contain one pinned Node.js semantic version.');
  }
  if (!pinned.npmVersion) errors.push('package.json must pin packageManager as npm@<version>.');
  if (input.rootManifest.engines?.node !== '>=' + pinned.nodeVersion + ' <' + (Number(nodeMajor) + 1)) {
    errors.push('package.json engines.node does not match .nvmrc.');
  }
  if (pinned.npmVersion && input.rootManifest.engines?.npm !== '>=' + pinned.npmVersion + ' <' + (Number(npmMajor) + 1)) {
    errors.push('package.json engines.npm does not match packageManager.');
  }
  return errors;
}

function evaluateLockfilePinning(input, pinned) {
  const errors = [];
  const lockedRoot = input.lockfile.packages?.[''];
  if (lockedRoot?.engines?.node !== input.rootManifest.engines?.node ||
      lockedRoot?.engines?.npm !== input.rootManifest.engines?.npm) {
    errors.push('package-lock.json root engines do not match package.json.');
  }
  if (lockedRoot?.dependencies?.['@actual-app/api'] !== pinned.actualApiVersion) {
    errors.push('package-lock.json root Actual API version does not match package.json.');
  }
  if (input.adapterManifest.dependencies?.['@actual-app/api'] !== pinned.actualApiVersion) {
    errors.push('services/actual-adapter/package.json Actual API version does not match the root manifest.');
  }
  if (input.lockfile.packages?.['services/actual-adapter']?.dependencies?.['@actual-app/api'] !== pinned.actualApiVersion) {
    errors.push('package-lock.json Actual adapter version does not match its workspace manifest.');
  }
  return errors;
}

function evaluateBaselinePinning(input, pinned) {
  const errors = [];
  const baselineNode = markdownTableVersion(input.versionBaseline, 'Node.js');
  const baselineNpm = markdownTableVersion(input.versionBaseline, 'npm CLI');
  const baselineActual = markdownTableVersion(input.versionBaseline, 'Actual Budget server');
  const baselineApi = markdownTableVersion(input.versionBaseline, '@actual-app/api');
  if (baselineNode !== pinned.nodeVersion) errors.push('docs/version-baseline.md Node.js version does not match .nvmrc.');
  if (baselineNpm !== pinned.npmVersion) errors.push('docs/version-baseline.md npm version does not match packageManager.');
  if (baselineActual !== pinned.actualApiVersion) errors.push('docs/version-baseline.md Actual server version does not match the pinned SDK target.');
  if (baselineApi !== pinned.actualApiVersion) errors.push('docs/version-baseline.md Actual API version does not match package.json.');
  return errors;
}

function evaluateGuidePinning(input, pinned) {
  const errors = [];
  if (markdownTableVersion(input.readme, 'Node.js') !== pinned.nodeVersion) {
    errors.push('README.md Node.js requirement does not match .nvmrc.');
  }
  if (markdownTableVersion(input.readme, 'npm') !== pinned.npmVersion) {
    errors.push('README.md npm requirement does not match packageManager.');
  }
  const guides = [
    ['CONTRIBUTING.md', input.contributing],
    ['docs/installation.md', input.installation],
    ['docs/development.md', input.development],
  ];
  for (const [file, content] of guides) {
    if (!content.includes(pinned.nodeVersion)) errors.push(file + ' does not mention the pinned Node.js version.');
    if (!pinned.npmVersion || !content.includes(pinned.npmVersion)) errors.push(file + ' does not mention the pinned npm version.');
  }
  if (!pinned.actualApiVersion || !input.installation.includes(pinned.actualApiVersion)) {
    errors.push('docs/installation.md does not mention the pinned Actual API target version.');
  }
  if (pinned.npmVersion && !input.ciWorkflow.includes('npm install --global npm@' + pinned.npmVersion)) {
    errors.push('.github/workflows/ci.yml does not install the pinned npm CLI version.');
  }
  if (pinned.npmVersion && !input.securityWorkflow.includes('npm install --global npm@' + pinned.npmVersion)) {
    errors.push('.github/workflows/security.yml does not install the pinned npm CLI version.');
  }
  return errors;
}

function evaluateComposePinning(input) {
  const errors = [];
  const policy = input.approvedRuntime ?? {};
  const reference = input.composeYaml.match(/^\s{4}image:\s*(ghcr\.io\/miguel-np\/personal-budget-actual@sha256:[0-9a-f]{64})\s*$/mu)?.[1];
  const composeHash = createHash('sha256').update(input.composeYaml).digest('hex');
  if (!reference || policy.reference !== reference || policy.composeSha256 !== composeHash ||
      policy.schemaVersion !== 1 || policy.actualVersion !== input.rootManifest.dependencies?.['@actual-app/api'] ||
      /^\s*(?:build:|ACTUAL_BASE:)/mu.test(input.composeYaml) || input.composeYaml.includes('ACTUAL_IMAGE')) {
    errors.push('compose.yaml must match the immutable approved hardened Actual runtime policy and SDK version.');
  }
  const documents = [
    ['docs/version-baseline.md', input.versionBaseline],
    ['docs/installation.md', input.installation],
    ['docs/safe-updates.md', input.safeUpdates],
  ];
  for (const [file, content] of documents) {
    if (!policy.actualVersion || !content.includes(policy.actualVersion)) {
      errors.push(file + ' does not document the approved hardened Actual version.');
    }
  }
  return errors;
}

function evaluateMcpPinning(input) {
  const errors = [];
  const serverVersion = input.mcpServer.match(/serverInfo\s*:\s*\{[^}]*version:\s*['"]([^'"]+)['"]/su)?.[1];
  const tick = String.fromCharCode(96);
  if (!serverVersion || !input.mcpDoc.includes('versión de servidor ' + tick + serverVersion + tick)) {
    errors.push('docs/mcp.md server version does not match services/mcp/server.mjs.');
  }
  return errors;
}

export function evaluateVersionConsistency(input) {
  const pinned = getPinnedVersions(input);
  return [
    ...evaluateRuntimePinning(input, pinned),
    ...evaluateLockfilePinning(input, pinned),
    ...evaluateBaselinePinning(input, pinned),
    ...evaluateGuidePinning(input, pinned),
    ...evaluateComposePinning(input),
    ...evaluateMcpPinning(input),
  ];
}

