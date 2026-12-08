import { execFileSync } from 'node:child_process';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const EXCLUDED_DIRECTORIES = new Set(['.git', 'node_modules', 'dist', 'coverage', '.local', '.agents']);
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
const WORKSPACES = ['packages/app-config', 'packages/finance-core', 'services/actual-adapter', 'services/api', 'apps/web', 'services/mcp'];
const INTERNAL_PACKAGE_PATHS = new Map([
  ['@personal-budget/app-config', 'packages/app-config'],
  ['@personal-budget/finance-core', 'packages/finance-core'],
  ['@personal-budget/actual-adapter', 'services/actual-adapter'],
  ['@personal-budget/api', 'services/api'],
  ['@personal-budget/web', 'apps/web'],
  ['@personal-budget/mcp', 'services/mcp'],
]);
const ALLOWED_WORKSPACE_IMPORTS = new Map([
  ['packages/app-config', new Set(['packages/app-config'])],
  ['packages/finance-core', new Set(['packages/finance-core'])],
  ['services/actual-adapter', new Set(['services/actual-adapter', 'packages/finance-core'])],
  ['services/api', new Set(['services/api', 'services/actual-adapter', 'packages/app-config', 'packages/finance-core'])],
  ['apps/web', new Set(['apps/web', 'packages/app-config'])],
  ['services/mcp', new Set(['services/mcp'])],
]);
const RESTRICTED_PACKAGES = new Map([
  ['@actual-app/api', 'services/actual-adapter'],
  ['fastify', 'services/api'],
  ['@fastify/helmet', 'services/api'],
  ['react', 'apps/web'],
  ['react-dom', 'apps/web'],
  ['@modelcontextprotocol/client', 'services/mcp'],
]);
const MANIFEST_RULES = new Map([
  ['package.json', new Set()],
  ['packages/app-config/package.json', new Set()],
  ['packages/finance-core/package.json', new Set()],
  ['services/actual-adapter/package.json', new Set(['@personal-budget/finance-core'])],
  ['services/api/package.json', new Set(['@personal-budget/app-config', '@personal-budget/finance-core', '@personal-budget/actual-adapter'])],
  ['apps/web/package.json', new Set(['@personal-budget/app-config'])],
  ['services/mcp/package.json', new Set()],
]);
const MANIFEST_DEPENDENCY_SECTIONS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];

const FILE_LINE_LIMIT = 600;
const FILE_BYTE_LIMIT = 40 * 1024;

async function walkFiles(directory, predicate) {
  const result = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && EXCLUDED_DIRECTORIES.has(entry.name)) continue;
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) result.push(...await walkFiles(absolute, predicate));
    else if (entry.isFile() && predicate(absolute)) result.push(absolute);
  }
  return result;
}

function relativePath(file) {
  return path.relative(ROOT, file).split(path.sep).join('/');
}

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

function workspaceForPath(candidate) {
  const normalized = candidate.split(path.sep).join('/');
  return WORKSPACES.find((workspace) => normalized === workspace || normalized.startsWith(workspace + '/'));
}

function packageName(specifier) {
  if (specifier.startsWith('@')) return specifier.split('/').slice(0, 2).join('/');
  return specifier.split('/')[0] ?? specifier;
}

function importedWorkspace(filePath, specifier) {
  if (INTERNAL_PACKAGE_PATHS.has(specifier)) return INTERNAL_PACKAGE_PATHS.get(specifier);
  if (!specifier.startsWith('.')) return undefined;
  const absolute = path.resolve(ROOT, path.dirname(filePath), specifier);
  const candidate = path.relative(ROOT, absolute);
  if (candidate.startsWith('..') || path.isAbsolute(candidate)) return undefined;
  return workspaceForPath(candidate);
}

export function getImportBoundaryViolation(filePath, specifier) {
  const sourceWorkspace = workspaceForPath(filePath);
  if (!sourceWorkspace) return undefined;
  const restrictedOwner = RESTRICTED_PACKAGES.get(packageName(specifier));
  if (restrictedOwner && restrictedOwner !== sourceWorkspace) {
    return filePath + ' imports ' + specifier + '; this dependency belongs exclusively to ' + restrictedOwner + '.';
  }
  const targetWorkspace = importedWorkspace(filePath, specifier);
  if (!targetWorkspace) return undefined;
  if (!ALLOWED_WORKSPACE_IMPORTS.get(sourceWorkspace)?.has(targetWorkspace)) {
    return filePath + ' imports ' + targetWorkspace + ' across a forbidden workspace boundary.';
  }
  return undefined;
}

function extractImportSpecifiers(source) {
  const specifiers = new Set();
  const expressions = [
    /\bimport\s+(?:type\s+)?(?:[^'";]*?\s+from\s*)?['"]([^'"]+)['"]/g,
    /\bexport\s+(?:type\s+)?[^'";]*?\s+from\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const expression of expressions) {
    for (const match of source.matchAll(expression)) {
      if (match[1]) specifiers.add(match[1]);
    }
  }
  return [...specifiers];
}

export function getManifestBoundaryViolations(manifestPath, manifest) {
  const allowed = MANIFEST_RULES.get(manifestPath);
  if (!allowed) return [];
  const violations = [];
  for (const section of MANIFEST_DEPENDENCY_SECTIONS) {
    const dependencies = Object.keys(manifest[section] ?? {}).filter((name) => name.startsWith('@personal-budget/'));
    for (const dependency of dependencies) {
      if (!allowed.has(dependency)) {
        violations.push(manifestPath + ' declares forbidden workspace dependency ' + dependency + ' in ' + section + '.');
      }
    }
  }
  return violations;
}

async function checkArchitecture() {
  const errors = [];
  for (const workspace of WORKSPACES) {
    const directory = path.join(ROOT, workspace);
    try { await stat(directory); } catch { continue; }
    const files = await walkFiles(directory, (file) => SOURCE_EXTENSIONS.has(path.extname(file)));
    for (const file of files) {
      const relative = relativePath(file);
      const source = await readFile(file, 'utf8');
      for (const specifier of extractImportSpecifiers(source)) {
        const violation = getImportBoundaryViolation(relative, specifier);
        if (violation) errors.push(violation);
      }
    }
  }

  for (const [manifestPath] of MANIFEST_RULES) {
    const manifest = JSON.parse(await readFile(path.join(ROOT, manifestPath), 'utf8'));
    errors.push(...getManifestBoundaryViolations(manifestPath, manifest));
  }
  return errors;
}

function lineCount(content) {
  return content.split(/\r?\n/u).filter((line) => {
    const value = line.trim();
    return value.length > 0 && !/^(?:import|export\s+type)\b/u.test(value);
  }).length;
}
function normalizedByteLength(content) {
  return Buffer.byteLength(content.toString('utf8').replace(/\r\n/gu, '\n'), 'utf8');
}

export function evaluateFileBudget(previous, current, filePath) {
  const previousLines = previous === null ? 0 : lineCount(previous.toString('utf8'));
  const currentLines = lineCount(current.toString('utf8'));
  const previousBytes = previous === null ? 0 : normalizedByteLength(previous);
  const currentBytes = normalizedByteLength(current);
  const wasOverBudget = previous !== null && (previousLines > FILE_LINE_LIMIT || previousBytes > FILE_BYTE_LIMIT);

  if (previous === null) {
    return currentLines > FILE_LINE_LIMIT || currentBytes > FILE_BYTE_LIMIT
      ? filePath + ' is new and exceeds the maintainability budget (' + currentLines + ' lines, ' + currentBytes + ' bytes).'
      : undefined;
  }
  if (wasOverBudget) {
    if (currentLines > previousLines || currentBytes > previousBytes) {
      return filePath + ' already exceeded the maintainability budget and must not grow (' +
        previousLines + ' → ' + currentLines + ' lines; ' + previousBytes + ' → ' + currentBytes + ' bytes).';
    }
    return undefined;
  }
  if (currentLines > FILE_LINE_LIMIT || currentBytes > FILE_BYTE_LIMIT) {
    return filePath + ' crosses the maintainability budget (' + currentLines + ' lines, ' + currentBytes +
      ' bytes; maximum ' + FILE_LINE_LIMIT + ' lines and ' + FILE_BYTE_LIMIT + ' bytes).';
  }
  return undefined;
}

function readChangedSourcePaths(base, head) {
  const changedOutput = execFileSync('git', [
    'diff', '--name-only', '--diff-filter=ACMR', '-z', base + '...' + head,
  ], { cwd: ROOT, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  return changedOutput.split('\0').filter((file) => file && SOURCE_EXTENSIONS.has(path.extname(file)));
}

async function checkChangedFileBudgets() {
  const base = process.env.QUALITY_BASE_SHA;
  const head = process.env.QUALITY_HEAD_SHA || 'HEAD';
  if (!base || !/^[0-9a-f]{40}$/i.test(base) || base === '0000000000000000000000000000000000000000') {
    console.log('Maintainability delta check skipped: no valid base SHA was supplied.');
    return [];
  }
  const changedPaths = readChangedSourcePaths(base, head);
  const errors = [];

  for (const filePath of changedPaths) {
    let current;
    try { current = await readFile(path.join(ROOT, filePath)); } catch { continue; }
    let previous = null;
    try {
      previous = execFileSync('git', ['show', base + ':' + filePath], {
        cwd: ROOT, maxBuffer: 10 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      // New paths receive the full file budget.
    }
    const violation = evaluateFileBudget(previous, current, filePath);
    if (violation) errors.push(violation);
    const lines = lineCount(current.toString('utf8'));
    if (lines > FILE_LINE_LIMIT || current.byteLength > FILE_BYTE_LIMIT) {
      console.log('Existing maintainability exception: ' + filePath + ' (' + lines + ' lines, ' + current.byteLength + ' bytes).');
    }
  }
  return errors;
}

export function buildComplexityLintArgs(files, eslintPath) {
  return [
    eslintPath,
    '--rule', 'complexity:["error",20]',
    '--rule', 'max-depth:["error",4]',
    ...files,
  ];
}

export function evaluateComplexityDiagnostics(previousMessages, currentMessages, filePath) {
  const checkerFailure = [...previousMessages, ...currentMessages].find((diagnostic) => diagnostic.ruleId === 'complexity-check');
  if (checkerFailure) return [filePath + ': ' + checkerFailure.message];
  const metric = (message, ruleId) => {
    const match = ruleId === 'complexity'
      ? message.match(/complexity of (\d+)/u)
      : message.match(/nested too deeply \((\d+)\)/u);
    return match ? Number(match[1]) : null;
  };
  const identity = (diagnostic) => {
    if (diagnostic.ruleId === 'complexity') {
      const named = diagnostic.message.match(/^(?:Async )?function '([^']+)'/iu);
      return diagnostic.ruleId + ':' + (diagnostic.nodeType ?? '') + ':' + (named?.[1] ?? diagnostic.message.replace(/\d+/gu, '#'));
    }
    return diagnostic.ruleId + ':' + (diagnostic.nodeType ?? '') + ':' + diagnostic.message.replace(/\d+/gu, '#');
  };
  const previous = new Map();
  for (const diagnostic of previousMessages) {
    if (!['complexity', 'max-depth'].includes(diagnostic.ruleId)) continue;
    const value = metric(diagnostic.message, diagnostic.ruleId);
    if (value === null) continue;
    const key = identity(diagnostic);
    previous.set(key, [...(previous.get(key) ?? []), value].sort((a, b) => b - a));
  }
  const current = new Map();
  for (const diagnostic of currentMessages) {
    if (!['complexity', 'max-depth'].includes(diagnostic.ruleId)) continue;
    const value = metric(diagnostic.message, diagnostic.ruleId);
    if (value === null) continue;
    const key = identity(diagnostic);
    current.set(key, [...(current.get(key) ?? []), { value, diagnostic }]);
  }
  const errors = [];
  for (const [key, entries] of current) {
    entries.sort((a, b) => b.value - a.value);
    const baseline = previous.get(key) ?? [];
    for (let index = 0; index < entries.length; index += 1) {
      const { value, diagnostic } = entries[index];
      const prior = baseline[index];
      const limit = diagnostic.ruleId === 'complexity' ? 20 : 4;
      if (value > limit && (prior === undefined || value > prior)) {
        errors.push(filePath + ':' + diagnostic.line + ' ' + diagnostic.message);
      }
    }
  }
  return errors;
}
function lintComplexityMessages(source, filePath, eslintPath) {
  const args = [eslintPath, '--stdin', '--stdin-filename', filePath, '--format', 'json',
    '--rule', 'complexity:["error",20]', '--rule', 'max-depth:["error",4]'];
  let output = '';
  try {
    output = execFileSync(process.execPath, args, { cwd: ROOT, input: source, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
  } catch (error) {
    output = error.stdout?.toString() ?? '';
  }
  try {
    return JSON.parse(output)[0]?.messages ?? [];
  } catch {
    return [{ ruleId: 'complexity-check', line: 1, message: 'ESLint did not return valid JSON diagnostics.' }];
  }
}

async function checkChangedCodeComplexity() {
  const base = process.env.QUALITY_BASE_SHA;
  const head = process.env.QUALITY_HEAD_SHA || 'HEAD';
  if (!base || !/^[0-9a-f]{40}$/i.test(base) || base === '0000000000000000000000000000000000000000') {
    console.log('Changed-code complexity check skipped: no valid base SHA was supplied.');
    return [];
  }
  const changedPaths = readChangedSourcePaths(base, head);
  if (changedPaths.length === 0) {
    console.log('Changed-code complexity: no source files changed.');
    return [];
  }
  const eslintPath = path.join(ROOT, 'node_modules', 'eslint', 'bin', 'eslint.js');
  const errors = [];
  for (const filePath of changedPaths) {
    let current;
    try { current = await readFile(path.join(ROOT, filePath), 'utf8'); } catch { continue; }
    let previous = null;
    try {
      previous = execFileSync('git', ['show', base + ':' + filePath], { cwd: ROOT, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
    } catch {
      // New files are compared with an empty diagnostic baseline.
    }
    const before = previous === null ? [] : lintComplexityMessages(previous, filePath, eslintPath);
    const after = lintComplexityMessages(current, filePath, eslintPath);
    errors.push(...evaluateComplexityDiagnostics(before, after, filePath));
  }
  return errors.length ? ['Changed-code complexity/depth regressions (maximum complexity 20, nesting depth 4):\\n' + errors.join('\\n')] : [];
}

export function extractNpmCommands(markdown) {
  const samples = [...markdown.matchAll(/```[\s\S]*?```|~~~[\s\S]*?~~~/g)].map((match) => match[0].slice(3, -3));
  const backtick = String.fromCharCode(96);
  const inlineCode = new RegExp(backtick + '([^' + backtick + '\n]+)' + backtick, 'g');
  for (const match of markdown.matchAll(inlineCode)) samples.push(match[1] ?? '');
  const commands = [];
  const expression = /\bnpm\s+run\s+([a-zA-Z0-9:_-]+)([^\n]*)/g;
  for (const sample of samples) {
    for (const match of sample.matchAll(expression)) {
      commands.push({ script: match[1], suffix: match[2] ?? '' });
    }
  }
  return commands;
}
async function checkMarkdownFileLinks(file, relative, content) {
  const errors = [];
  for (const destination of extractMarkdownLinkTargets(content)) {
    const separator = destination.indexOf('#');
    const rawPath = separator < 0 ? destination : destination.slice(0, separator);
    const rawFragment = separator < 0 ? '' : destination.slice(separator + 1);
    let decodedPath;
    let fragment;
    try {
      decodedPath = decodeURIComponent(rawPath.split('?')[0] ?? '');
      fragment = decodeURIComponent(rawFragment);
    } catch {
      errors.push(relative + ' contains an invalid encoded link: ' + destination);
      continue;
    }

    let resolvedFile = decodedPath ? undefined : file;
    let exists = !decodedPath;
    if (decodedPath) {
      const absolute = decodedPath.startsWith('/')
        ? path.resolve(ROOT, '.' + decodedPath)
        : path.resolve(path.dirname(file), decodedPath);
      const candidates = [absolute, absolute + '.md', path.join(absolute, 'README.md'), path.join(absolute, 'index.md')];
      for (const candidate of candidates) {
        try {
          const info = await stat(candidate);
          exists = true;
          if (info.isFile()) {
            resolvedFile = candidate;
            break;
          }
        } catch { /* Try the next Markdown target. */ }
      }
    }

    if (!exists) {
      errors.push(relative + ' links to a missing local path: ' + destination);
      continue;
    }
    if (!fragment || !resolvedFile || !/\.md$/iu.test(resolvedFile)) continue;

    const targetContent = resolvedFile === file ? content : await readFile(resolvedFile, 'utf8');
    const anchors = extractMarkdownAnchors(targetContent);
    if (!anchors.has(fragment)) {
      errors.push(relative + ' links to a missing Markdown anchor: ' + destination);
    }
  }
  return errors;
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
    mcpServer, mcpDoc,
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

function checkDocumentedCommands(relative, content, rootScripts, workspaceScripts) {
  const errors = [];
  for (const { script, suffix } of extractNpmCommands(content)) {
    const workspaceMatch = suffix.match(/(?:--workspace(?:=|\s+)|-w\s+)([^\s]+)/);
    if (workspaceMatch) {
      const scripts = workspaceScripts.get(workspaceMatch[1]);
      if (scripts && !scripts.has(script)) {
        errors.push(relative + ' documents an unknown workspace npm script: ' + workspaceMatch[1] + ' run ' + script + '.');
      }
      continue;
    }
    if (!rootScripts.has(script)) errors.push(relative + ' documents an unknown root npm script: ' + script + '.');
  }
  return errors;
}

async function checkDocumentation() {
  const errors = [];
  const markdownFiles = await walkFiles(ROOT, (file) => file.toLowerCase().endsWith('.md'));
  const rootManifest = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8'));
  const lockfile = JSON.parse(await readFile(path.join(ROOT, 'package-lock.json'), 'utf8'));
  const adapterManifest = JSON.parse(await readFile(path.join(ROOT, 'services/actual-adapter/package.json'), 'utf8'));
  const readDocument = (filePath) => readFile(path.join(ROOT, filePath), 'utf8');
  const [
    nvmrc, versionBaseline, readme, contributing, installation, development,
    ciWorkflow, securityWorkflow, mcpServer, mcpDoc,
  ] = await Promise.all([
    readDocument('.nvmrc'),
    readDocument('docs/version-baseline.md'),
    readDocument('README.md'),
    readDocument('CONTRIBUTING.md'),
    readDocument('docs/installation.md'),
    readDocument('docs/development.md'),
    readDocument('.github/workflows/ci.yml'),
    readDocument('.github/workflows/security.yml'),
    readDocument('services/mcp/server.mjs'),
    readDocument('docs/mcp.md'),
  ]);
  errors.push(...evaluateVersionConsistency({
    nvmrc, rootManifest, lockfile, adapterManifest, versionBaseline,
    readme, contributing, installation, development, ciWorkflow, securityWorkflow,
    mcpServer, mcpDoc,
  }));

  const rootScripts = new Set(Object.keys(rootManifest.scripts ?? {}));
  const workspaceScripts = new Map();

  for (const workspacePattern of rootManifest.workspaces ?? []) {
    const workspaceRoot = workspacePattern.replace(/\/\*$/, '');
    try {
      const manifest = JSON.parse(await readFile(path.join(ROOT, workspaceRoot, 'package.json'), 'utf8'));
      workspaceScripts.set(manifest.name, new Set(Object.keys(manifest.scripts ?? {})));
      workspaceScripts.set(workspaceRoot, new Set(Object.keys(manifest.scripts ?? {})));
    } catch {
      // Workspace globs without a direct package manifest are not script targets.
    }
  }

  for (const file of markdownFiles) {
    const relative = relativePath(file);
    const content = await readFile(file, 'utf8');
    errors.push(...await checkMarkdownFileLinks(file, relative, content));
    errors.push(...checkDocumentedCommands(relative, content, rootScripts, workspaceScripts));
  }
  return errors;
}
async function main() {
  const [documentationErrors, architectureErrors, budgetErrors, complexityErrors] = await Promise.all([
    checkDocumentation(), checkArchitecture(), checkChangedFileBudgets(), checkChangedCodeComplexity(),
  ]);
  const groups = [
    ['Documentation', documentationErrors],
    ['Architecture', architectureErrors],
    ['Maintainability', budgetErrors],
    ['Complexity', complexityErrors],
  ];
  let total = 0;
  for (const [name, errors] of groups) {
    if (errors.length === 0) console.log(name + ': passed.');
    else {
      total += errors.length;
      console.error(name + ' violations:');
      for (const error of errors) console.error(' - ' + error);
    }
  }
  if (total > 0) process.exitCode = 1;
  else console.log('Repository quality gates passed.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();
