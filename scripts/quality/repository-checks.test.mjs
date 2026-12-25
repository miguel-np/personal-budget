import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { lintComplexityMessages, buildComplexityLintArgs, evaluateComplexityDiagnostics, evaluateFileBudget, extractNpmCommands, getImportBoundaryViolation, getManifestBoundaryViolations, readPreviousSource } from './repository-checks.mjs';
import { evaluateVersionConsistency, extractMarkdownAnchors, extractMarkdownLinkTargets, extractMarkdownLinks, slugifyGitHubHeading } from './documentation-checks.mjs';

test('extracts local Markdown links and ignores code examples and external URLs', () => {
  const markdown = [
    '[Guide](../docs/guide.md#setup)',
    '[External](https://example.com/path)',
    '[Email](mailto:team@example.com)',
    '~~~md',
    '[also not a link](missing-again.md)',
    '~~~',
  ].join('\n');
  assert.deepEqual(extractMarkdownLinks(markdown), ['../docs/guide.md#setup']);
});


test('preserves same-page Markdown links so their anchors can be validated', () => {
  const fence = String.fromCharCode(96).repeat(3);
  const markdown = [
    '[Guide](../docs/guide.md#setup)',
    '[On this page](#first-steps)',
    '[External](https://example.com/path#outside)',
    fence + 'md',
    '[not a link](missing-again.md#missing)',
    fence,
  ].join('\n');
  assert.deepEqual(extractMarkdownLinkTargets(markdown), [
    '../docs/guide.md#setup',
    '#first-steps',
  ]);
  assert.deepEqual(extractMarkdownLinks(markdown), ['../docs/guide.md#setup']);
});

test('generates GitHub-style heading anchors including accents, duplicates and explicit ids', () => {
  const tick = String.fromCharCode(96);
  const markdown = [
    '# Primeros pasos',
    '## Qué necesitas: ' + tick + 'npm' + tick + ' y **Actual**?',
    '### Sección repetida',
    '### Sección repetida',
    'Título Setext',
    '-------------',
    '<span id="legacy-section"></span>',
    tick.repeat(3) + 'md',
    '# Not a real heading',
    tick.repeat(3),
  ].join('\n');
  const anchors = extractMarkdownAnchors(markdown);
  assert.equal(anchors.has('primeros-pasos'), true);
  assert.equal(anchors.has('qué-necesitas-npm-y-actual'), true);
  assert.equal(anchors.has('sección-repetida'), true);
  assert.equal(anchors.has('sección-repetida-1'), true);
  assert.equal(anchors.has('título-setext'), true);
  assert.equal(anchors.has('legacy-section'), true);
  assert.equal(anchors.has('not-a-real-heading'), false);
  assert.equal(slugifyGitHubHeading('A/B — C'), 'ab-c');
  assert.equal(slugifyGitHubHeading('<script>alert(1)</script>'), 'scriptalert1script');
  assert.equal(slugifyGitHubHeading('A &amp; B'), 'a-amp-b');
});

test('runtime, dependency and critical documentation versions stay synchronized', () => {
  const tick = String.fromCharCode(96);
  const input = {
    nvmrc: '26.14.0\n',
    rootManifest: {
      packageManager: 'npm@12.2.3',
      engines: { node: '>=26.14.0 <27', npm: '>=12.2.3 <13' },
      dependencies: { '@actual-app/api': '26.12.0' },
    },
    lockfile: {
      packages: {
        '': {
          engines: { node: '>=26.14.0 <27', npm: '>=12.2.3 <13' },
          dependencies: { '@actual-app/api': '26.12.0' },
        },
        'services/actual-adapter': { dependencies: { '@actual-app/api': '26.12.0' } },
      },
    },
    adapterManifest: { dependencies: { '@actual-app/api': '26.12.0' } },
    composeYaml: 'services:\n  actual:\n    image: ghcr.io/miguel-np/personal-budget-actual@sha256:' + 'a'.repeat(64) + '\n',
    safeUpdates: 'Compose 26.12.0 hardened',
    versionBaseline: [
      '| Node.js Active LTS | 26.14.0 |',
      '| npm CLI | 12.2.3 |',
      '| Actual Budget server | 26.12.0 |',
      '| @actual-app/api | 26.12.0 |',
      'Compose usa Actual 26.12.0 endurecido',
    ].join('\n'),
    readme: [
      '| Node.js | 26.14.0 |',
      '| npm | 12.2.3 |',
    ].join('\n'),
    contributing: 'Node.js 26.14.0 y npm 12.2.3',
    installation: 'Node.js 26.14.0 y npm 12.2.3; API y Compose 26.12.0',
    development: 'Node.js 26.14.0 y npm 12.2.3',
    ciWorkflow: 'npm install --global npm@12.2.3',
    securityWorkflow: 'npm install --global npm@12.2.3',
    mcpServer: "serverInfo: { name: 'personal-budget-readonly', version: '0.3.0' }",
    mcpDoc: 'versión de servidor ' + tick + '0.3.0' + tick,
  };
  input.approvedRuntime = {
    schemaVersion: 1, actualVersion: '26.12.0',
    reference: 'ghcr.io/miguel-np/personal-budget-actual@sha256:' + 'a'.repeat(64),
    composeSha256: createHash('sha256').update(input.composeYaml).digest('hex'),
  };
  assert.deepEqual(evaluateVersionConsistency(input), []);
  const changedCompose = structuredClone(input);
  changedCompose.composeYaml += '    build: .\n';
  assert.equal(evaluateVersionConsistency(changedCompose).some((error) => error.includes('immutable approved')), true);

  const stale = structuredClone(input);
  stale.readme = stale.readme.replace('26.14.0', '24.0.0');
  stale.mcpDoc = stale.mcpDoc.replace('0.3.0', '0.2.0');
  assert.equal(evaluateVersionConsistency(stale).some((error) => error.includes('README.md Node.js')), true);
  assert.equal(evaluateVersionConsistency(stale).some((error) => error.includes('docs/mcp.md server version')), true);
});

test('enforces workspace dependency direction', () => {
  assert.match(getImportBoundaryViolation('packages/finance-core/src/domain.ts', '@personal-budget/actual-adapter') ?? '', /forbidden workspace boundary/u);
  assert.match(getImportBoundaryViolation('apps/web/src/App.tsx', '@actual-app/api') ?? '', /exclusively to services\/actual-adapter/u);
  assert.equal(getImportBoundaryViolation('services/api/src/app.ts', '@personal-budget/finance-core'), undefined);
  assert.equal(getImportBoundaryViolation('apps/web/vite.config.ts', '@personal-budget/app-config'), undefined);
  assert.equal(getImportBoundaryViolation('apps/web/src/csv-import.ts', '@personal-budget/statement-import'), undefined);
  assert.equal(getImportBoundaryViolation('services/api/src/statement-validation.ts', '@personal-budget/statement-import'), undefined);
  assert.match(getImportBoundaryViolation('packages/statement-import/src/index.ts', '@personal-budget/finance-core') ?? '', /forbidden workspace boundary/u);
  assert.match(getImportBoundaryViolation('apps/web/src/App.tsx', '@personal-budget/finance-core') ?? '', /forbidden workspace boundary/u);
  assert.equal(getImportBoundaryViolation('packages/finance-core/src/domain.ts', '@personal-budget/app-config')?.includes('forbidden workspace boundary'), true);
  assert.equal(getImportBoundaryViolation('services/actual-adapter/src/adapter.ts', '@actual-app/api'), undefined);
});

test('applies file budgets to new files and prevents growth of inherited exceptions', () => {
  const withinBudget = Buffer.from('const value = 1;\n');
  const oversized = Buffer.from('x\n'.repeat(601));
  const slightlyLarger = Buffer.from('x\n'.repeat(602));
  assert.equal(evaluateFileBudget(null, withinBudget, 'new-file.ts'), undefined);
  assert.match(evaluateFileBudget(null, oversized, 'new-file.ts') ?? '', /new and exceeds/u);
  assert.equal(evaluateFileBudget(oversized, oversized, 'legacy.ts'), undefined);
  assert.match(evaluateFileBudget(oversized, slightlyLarger, 'legacy.ts') ?? '', /must not grow/u);
});

test('only validates npm commands shown as inline or fenced code', () => {
  const markdown = [
    'The phrase npm run explanatory is ordinary prose, not a command.',
    '`npm run lint` is an inline command.',
    '~~~bash',
    'npm run quality:repo',
    '~~~',
  ].join('\n');
  assert.deepEqual(extractNpmCommands(markdown).sort((left, right) => left.script.localeCompare(right.script)), [
    { script: 'lint', suffix: '' },
    { script: 'quality:repo', suffix: '' },
  ]);
});

test('enforces internal workspace boundaries across every dependency section', () => {
  const violations = getManifestBoundaryViolations('packages/finance-core/package.json', {
    dependencies: {},
    devDependencies: { '@personal-budget/api': '0.1.0' },
    peerDependencies: { '@personal-budget/actual-adapter': '0.1.0' },
    optionalDependencies: {},
  });
  assert.equal(violations.length, 2);
  assert.match(violations[0] ?? '', /devDependencies/u);
  assert.match(violations[1] ?? '', /peerDependencies/u);
  assert.equal(getManifestBoundaryViolations('services/api/package.json', {
    devDependencies: { '@personal-budget/finance-core': '0.1.0' },
  }).length, 0);
  assert.equal(getManifestBoundaryViolations('apps/web/package.json', {
    dependencies: { '@personal-budget/app-config': '0.1.0' },
  }).length, 0);
  assert.equal(getManifestBoundaryViolations('package.json', {
    devDependencies: { '@personal-budget/api': '0.1.0' },
  }).length, 1);
  assert.match(
    getImportBoundaryViolation('packages/finance-core/src/domain.ts', '@personal-budget/api') ?? '',
    /forbidden workspace boundary/u,
  );
});

test('uses native ESLint complexity rules for changed source files', () => {
  assert.deepEqual(buildComplexityLintArgs(['apps/web/src/new-view.tsx'], 'node_modules/eslint/bin/eslint.js'), [
    'node_modules/eslint/bin/eslint.js',
    '--rule', 'complexity:["error",20]',
    '--rule', 'max-depth:["error",4]',
    'apps/web/src/new-view.tsx',
  ]);
});

test('complexity gate blocks only new or increased violations against the baseline', () => {
  const diagnostic = (ruleId, message, nodeType = 'FunctionDeclaration') => ({ ruleId, message, nodeType, line: 10 });
  const baseline = [
    diagnostic('complexity', "Function 'App' has a complexity of 107. Maximum allowed is 20."),
    diagnostic('max-depth', 'Blocks are nested too deeply (5). Maximum allowed is 4.', 'IfStatement'),
  ];
  const unchanged = [
    diagnostic('complexity', "Function 'App' has a complexity of 107. Maximum allowed is 20."),
    diagnostic('max-depth', 'Blocks are nested too deeply (5). Maximum allowed is 4.', 'IfStatement'),
  ];
  assert.deepEqual(evaluateComplexityDiagnostics(baseline, unchanged, 'App.tsx'), []);
  assert.equal(evaluateComplexityDiagnostics(baseline, [
    diagnostic('complexity', "Function 'App' has a complexity of 109. Maximum allowed is 20."),
    ...unchanged.slice(1),
  ], 'App.tsx').length, 1);
  assert.equal(evaluateComplexityDiagnostics([], [
    diagnostic('complexity', "Function 'NewPanel' has a complexity of 21. Maximum allowed is 20."),
  ], 'NewPanel.tsx').length, 1);
  assert.equal(evaluateComplexityDiagnostics(baseline, [
    diagnostic('complexity', "Function 'App' has a complexity of 90. Maximum allowed is 20."),
    diagnostic('max-depth', 'Blocks are nested too deeply (6). Maximum allowed is 4.', 'IfStatement'),
  ], 'App.tsx').length, 1);
});

test('maintainability line budgets ignore blank lines but retain byte limits', () => {
  const source = Buffer.from('const value = 1;\n');
  const formatted = Buffer.from('const value = 1;\n\n\n');
  assert.equal(evaluateFileBudget(source, formatted, 'formatting-only.ts'), undefined);
});

test('maintainability line budgets exclude imports while retaining the byte budget', () => {
  const importsOnly = Buffer.from('import { value } from "module";\n'.repeat(601));
  assert.equal(evaluateFileBudget(null, importsOnly, 'imports-only.ts'), undefined);
});

test('complexity diagnostics are paired by descending complexity', () => {
  const diagnostic = (value) => ({ ruleId: 'complexity', nodeType: 'ArrowFunctionExpression', message: 'Arrow function has a complexity of ' + value + '. Maximum allowed is 20.', line: 1 });
  assert.equal(evaluateComplexityDiagnostics([diagnostic(25), diagnostic(22)], [diagnostic(23), diagnostic(24)], 'arrows.ts').length, 1);
});

test('complexity gate fails closed when ESLint diagnostics cannot be read', () => {
  assert.equal(evaluateComplexityDiagnostics([], [
    { ruleId: 'complexity-check', message: 'ESLint did not return valid JSON diagnostics.', line: 1 },
  ], 'broken.ts').length, 1);
});

test('maintainability byte budgets normalize Windows CRLF line endings', () => {
  const lf = Buffer.from('const value = 1;\n'.repeat(601));
  const crlf = Buffer.from('const value = 1;\r\n'.repeat(601));
  assert.equal(evaluateFileBudget(lf, crlf, 'windows-line-endings.ts'), undefined);
});

test('treats a new source as absent but propagates baseline lookup failures', (context) => {
  const cwd = mkdtempSync(join(tmpdir(), 'quality-baseline-'));
  context.after(() => rmSync(cwd, { force: true, recursive: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init');
  writeFileSync(join(cwd, 'existing.ts'), 'export const present = true;\n');
  git('add', 'existing.ts');
  git('-c', 'user.name=Quality test', '-c', 'user.email=quality@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'Baseline');
  const base = git('rev-parse', 'HEAD');
  writeFileSync(join(cwd, 'new.ts'), 'export const added = true;\n');
  assert.equal(readPreviousSource(base, 'new.ts', cwd), null);
  assert.equal(readPreviousSource(base, 'existing.ts', cwd).toString('utf8'), 'export const present = true;\n');
  assert.throws(() => readPreviousSource('a'.repeat(40), 'existing.ts', cwd), { status: 128 });
});

test('uses diagnostics for both revisions and fails closed on parser errors', async () => {
  const calls = [];
  const eslint = { async lintText(source, {filePath}) {
    calls.push([source, filePath]);
    return [{ fatalErrorCount: source === 'invalid' ? 1 : 0, messages: [] }];
  } };
  assert.deepEqual(await lintComplexityMessages('before', 'sample.ts', eslint), []);
  assert.deepEqual(await lintComplexityMessages('after', 'sample.ts', eslint), []);
  assert.equal((await lintComplexityMessages('invalid', 'sample.ts', eslint))[0].ruleId, 'complexity-check');
  assert.equal(calls.length, 3);
});
