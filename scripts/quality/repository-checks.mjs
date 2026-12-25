import { execFileSync } from 'node:child_process';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { evaluateVersionConsistency, extractMarkdownAnchors, extractMarkdownLinkTargets } from './documentation-checks.mjs';

const ROOT = process.cwd();
const EXCLUDED_DIRECTORIES = new Set(['.git', 'node_modules', 'dist', 'coverage', '.local', '.agents']);
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
const WORKSPACES = ['packages/app-config', 'packages/finance-core', 'packages/statement-import', 'services/actual-adapter', 'services/api', 'apps/web', 'services/mcp'];
const INTERNAL_PACKAGE_PATHS = new Map([
  ['@personal-budget/app-config', 'packages/app-config'],
  ['@personal-budget/finance-core', 'packages/finance-core'],
  ['@personal-budget/statement-import', 'packages/statement-import'],
  ['@personal-budget/actual-adapter', 'services/actual-adapter'],
  ['@personal-budget/api', 'services/api'],
  ['@personal-budget/web', 'apps/web'],
  ['@personal-budget/mcp', 'services/mcp'],
]);
const ALLOWED_WORKSPACE_IMPORTS = new Map([
  ['packages/app-config', new Set(['packages/app-config'])],
  ['packages/finance-core', new Set(['packages/finance-core'])],
  ['packages/statement-import', new Set(['packages/statement-import'])],
  ['services/actual-adapter', new Set(['services/actual-adapter', 'packages/finance-core'])],
  ['services/api', new Set(['services/api', 'services/actual-adapter', 'packages/app-config', 'packages/finance-core', 'packages/statement-import'])],
  ['apps/web', new Set(['apps/web', 'packages/app-config', 'packages/statement-import'])],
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
  ['packages/statement-import/package.json', new Set()],
  ['services/actual-adapter/package.json', new Set(['@personal-budget/finance-core'])],
  ['services/api/package.json', new Set(['@personal-budget/app-config', '@personal-budget/finance-core', '@personal-budget/actual-adapter', '@personal-budget/statement-import'])],
  ['apps/web/package.json', new Set(['@personal-budget/app-config', '@personal-budget/statement-import'])],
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

export function readPreviousSource(base, filePath, cwd = ROOT) {
  const options = { cwd, maxBuffer: 10 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] };
  const entry = execFileSync('git', ['--literal-pathspecs', 'ls-tree', '--full-tree', '-z', base, '--', filePath], options);
  return entry.length === 0 ? null : execFileSync('git', ['show', base + ':' + filePath], options);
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
    const previous = readPreviousSource(base, filePath);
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
export async function lintComplexityMessages(source, filePath, eslint) {
  try {
    const [result] = await eslint.lintText(source, { filePath });
    if (result && !result.fatalErrorCount && Array.isArray(result.messages)) return result.messages;
  } catch {
    // Surface a gate failure without including source or arbitrary tool diagnostics.
  }
  return [{ ruleId: 'complexity-check', line: 1, message: 'ESLint could not analyze the source.' }];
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
  // Parse each revision with the same project and rules, reusing the TypeScript service.
  const { ESLint } = await import('eslint');
  const eslint = new ESLint({
    cwd: ROOT,
    overrideConfig: { rules: { complexity: ['error', 20], 'max-depth': ['error', 4] } },
  });
  const errors = [];
  for (const filePath of changedPaths) {
    let current;
    try { current = await readFile(path.join(ROOT, filePath), 'utf8'); } catch { continue; }
    const previous = readPreviousSource(base, filePath);
    const before = previous === null ? [] : await lintComplexityMessages(previous.toString('utf8'), filePath, eslint);
    const after = await lintComplexityMessages(current, filePath, eslint);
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
async function resolveLocalLinkTarget(file, decodedPath) {
  if (!decodedPath) return { exists: true, file };
  const absolute = decodedPath.startsWith('/')
    ? path.resolve(ROOT, '.' + decodedPath)
    : path.resolve(path.dirname(file), decodedPath);
  const candidates = [absolute, absolute + '.md', path.join(absolute, 'README.md'), path.join(absolute, 'index.md')];
  let exists = false;
  for (const candidate of candidates) {
    try {
      const info = await stat(candidate);
      exists = true;
      if (info.isFile()) return { exists: true, file: candidate };
    } catch { /* Try the next Markdown target. */ }
  }
  return { exists, file: undefined };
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

    const target = await resolveLocalLinkTarget(file, decodedPath);
    if (!target.exists) {
      errors.push(relative + ' links to a missing local path: ' + destination);
      continue;
    }
    if (!fragment || !target.file || !/\.md$/iu.test(target.file)) continue;

    const targetContent = target.file === file ? content : await readFile(target.file, 'utf8');
    const anchors = extractMarkdownAnchors(targetContent);
    if (!anchors.has(fragment)) errors.push(relative + ' links to a missing Markdown anchor: ' + destination);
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
    ciWorkflow, securityWorkflow, mcpServer, mcpDoc, composeYaml, safeUpdates, approvedRuntimeJson,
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
    readDocument('compose.yaml'),
    readDocument('docs/safe-updates.md'),
    readDocument('infrastructure/actual/approved-runtime.json'),
  ]);
  errors.push(...evaluateVersionConsistency({
    nvmrc, rootManifest, lockfile, adapterManifest, versionBaseline,
    readme, contributing, installation, development, ciWorkflow, securityWorkflow,
    mcpServer, mcpDoc, composeYaml, safeUpdates, approvedRuntime: JSON.parse(approvedRuntimeJson),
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

  const inventory = await readDocument('DOCUMENTATION_INVENTORY.md');
  const inventoried = new Set([...inventory.matchAll(/^- (docs\/\S+\.md) — /gmu)].map((match) => match[1]));
  for (const file of markdownFiles) {
    const relative = relativePath(file);
    if (relative.startsWith('docs/') && !inventoried.has(relative)) {
      errors.push(relative + ' is missing from DOCUMENTATION_INVENTORY.md.');
    }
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
