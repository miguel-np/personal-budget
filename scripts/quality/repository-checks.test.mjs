import assert from 'node:assert/strict';
import test from 'node:test';
import { buildComplexityLintArgs, evaluateComplexityDiagnostics, evaluateFileBudget, extractMarkdownLinks, extractNpmCommands, getImportBoundaryViolation, getManifestBoundaryViolations } from './repository-checks.mjs';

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

test('enforces workspace dependency direction', () => {
  assert.match(getImportBoundaryViolation('packages/finance-core/src/domain.ts', '@personal-budget/actual-adapter') ?? '', /forbidden workspace boundary/u);
  assert.match(getImportBoundaryViolation('apps/web/src/App.tsx', '@actual-app/api') ?? '', /exclusively to services\/actual-adapter/u);
  assert.equal(getImportBoundaryViolation('services/api/src/app.ts', '@personal-budget/finance-core'), undefined);
  assert.equal(getImportBoundaryViolation('apps/web/vite.config.ts', '@personal-budget/app-config'), undefined);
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
