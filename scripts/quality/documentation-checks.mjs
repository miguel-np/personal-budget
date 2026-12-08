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
    .replace(/<[^>]*>/gu, '')
    .replace(codeSpan, '$1')
    .replace(/(?:\*\*|__|\*|_|~~)/gu, '')
    .replace(/&amp;/giu, '&')
    .replace(/&quot;/giu, '"')
    .replace(/&#39;|&apos;/giu, "'");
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

export function evaluateVersionConsistency(input) {
  const {
    nvmrc, rootManifest, lockfile, adapterManifest, versionBaseline,
    readme, contributing, installation, development, ciWorkflow, securityWorkflow,
    mcpServer, mcpDoc, composeYaml, safeUpdates,
  } = input;
  const errors = [];
  const nodeVersion = nvmrc.trim();
  const npmVersion = rootManifest.packageManager?.match(/^npm@([0-9]+\.[0-9]+\.[0-9]+)$/u)?.[1];
  const actualApiVersion = rootManifest.dependencies?.['@actual-app/api'];
  const nodeMajor = nodeVersion.split('.')[0];
  const npmMajor = npmVersion?.split('.')[0];

  if (!/^\d+\.\d+\.\d+$/u.test(nodeVersion)) errors.push('.nvmrc must contain one pinned Node.js semantic version.');
  if (!npmVersion) errors.push('package.json must pin packageManager as npm@<version>.');
  if (rootManifest.engines?.node !== '>=' + nodeVersion + ' <' + (Number(nodeMajor) + 1)) {
    errors.push('package.json engines.node does not match .nvmrc.');
  }
  if (npmVersion && rootManifest.engines?.npm !== '>=' + npmVersion + ' <' + (Number(npmMajor) + 1)) {
    errors.push('package.json engines.npm does not match packageManager.');
  }

  const lockedRoot = lockfile.packages?.[''];
  if (lockedRoot?.engines?.node !== rootManifest.engines?.node ||
      lockedRoot?.engines?.npm !== rootManifest.engines?.npm) {
    errors.push('package-lock.json root engines do not match package.json.');
  }
  if (lockedRoot?.dependencies?.['@actual-app/api'] !== actualApiVersion) {
    errors.push('package-lock.json root Actual API version does not match package.json.');
  }
  if (adapterManifest.dependencies?.['@actual-app/api'] !== actualApiVersion) {
    errors.push('services/actual-adapter/package.json Actual API version does not match the root manifest.');
  }
  if (lockfile.packages?.['services/actual-adapter']?.dependencies?.['@actual-app/api'] !== actualApiVersion) {
    errors.push('package-lock.json Actual adapter version does not match its workspace manifest.');
  }

  const baselineNode = markdownTableVersion(versionBaseline, 'Node.js');
  const baselineNpm = markdownTableVersion(versionBaseline, 'npm CLI');
  const baselineActual = markdownTableVersion(versionBaseline, 'Actual Budget server');
  const baselineApi = markdownTableVersion(versionBaseline, '@actual-app/api');
  if (baselineNode !== nodeVersion) errors.push('docs/version-baseline.md Node.js version does not match .nvmrc.');
  if (baselineNpm !== npmVersion) errors.push('docs/version-baseline.md npm version does not match packageManager.');
  if (baselineActual !== actualApiVersion) errors.push('docs/version-baseline.md Actual server version does not match the pinned SDK target.');
  if (baselineApi !== actualApiVersion) errors.push('docs/version-baseline.md Actual API version does not match package.json.');

  if (markdownTableVersion(readme, 'Node.js') !== nodeVersion) errors.push('README.md Node.js requirement does not match .nvmrc.');
  if (markdownTableVersion(readme, 'npm') !== npmVersion) errors.push('README.md npm requirement does not match packageManager.');
  if (!readme.includes(actualApiVersion ?? '')) errors.push('README.md does not mention the pinned Actual server/API target version.');

  for (const [file, content] of [
    ['CONTRIBUTING.md', contributing],
    ['docs/installation.md', installation],
    ['docs/development.md', development],
  ]) {
    if (!content.includes(nodeVersion)) errors.push(file + ' does not mention the pinned Node.js version.');
    if (!npmVersion || !content.includes(npmVersion)) errors.push(file + ' does not mention the pinned npm version.');
  }
  if (!installation.includes(actualApiVersion ?? '')) {
    errors.push('docs/installation.md does not mention the pinned Actual API target version.');
  }

  const composeVersion = composeYaml.match(/image:\s*\$\{ACTUAL_IMAGE:-actualbudget\/actual-server:([0-9]+\.[0-9]+\.[0-9]+)/u)?.[1];
  if (!composeVersion) errors.push('compose.yaml must expose the explicit Actual fallback image version.');
  for (const [file, content] of [
    ['README.md', readme],
    ['docs/version-baseline.md', versionBaseline],
    ['docs/installation.md', installation],
    ['docs/safe-updates.md', safeUpdates],
  ]) {
    if (!composeVersion || !content.includes(composeVersion)) {
      errors.push(file + ' does not document the intentional Compose Actual source version.');
    }
  }
  if (npmVersion && !ciWorkflow.includes('npm install --global npm@' + npmVersion)) {
    errors.push('.github/workflows/ci.yml does not install the pinned npm CLI version.');
  }
  if (npmVersion && !securityWorkflow.includes('npm install --global npm@' + npmVersion)) {
    errors.push('.github/workflows/security.yml does not install the pinned npm CLI version.');
  }

  const serverVersion = mcpServer.match(/serverInfo\s*:\s*\{[^}]*version:\s*['"]([^'"]+)['"]/su)?.[1];
  const tick = String.fromCharCode(96);
  if (!serverVersion || !mcpDoc.includes('versión de servidor ' + tick + serverVersion + tick)) {
    errors.push('docs/mcp.md server version does not match services/mcp/server.mjs.');
  }
  return errors;
}
