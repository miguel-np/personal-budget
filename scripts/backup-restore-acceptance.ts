import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmod, lstat, mkdir, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checksumSidecarContents } from './backup-restore.js';
import { assertHardenedAcceptanceFixture } from './hardened-candidate-fixture.js';
import { assertApprovedRuntime, assertRuntimeContainer, runCandidateDocker } from './hardened-candidate-actual-runtime-preflight.js';
import { assertApprovedRuntime as assertPublishedRuntime, assertRuntimeContainer as assertPublishedContainer, runApprovedDocker } from './actual-runtime-preflight.js';
import { assertHardenedDataDirectory } from './hardened-candidate-actual-runtime-provenance.js';
import { readAccountScope } from '../services/api/src/account-scope.js';
import { readAppPreferences } from '../services/api/src/app-preferences.js';
import { readFindingReviewState } from '../services/api/src/intelligence-store.js';
import { readFinancialActionState } from '../services/api/src/financial-actions-store.js';
import { readWealthData } from '../services/api/src/wealth-store.js';
import { readDocumentFile, readDocumentIndex } from '../services/api/src/documents-store.js';
import { readPlanningData } from '../services/api/src/planning-store.js';
import { readCurrencyPreferences } from '../services/api/src/currency-preferences.js';
import { readPeriodicReviewState } from '../services/api/src/periodic-review-store.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const acceptance = await assertHardenedAcceptanceFixture(root);
const { appState: appStateDir, legacyData: legacyDataDir, backupDirectory: backupDir, keyFile } = acceptance.paths;
const backupScript = acceptance.mode === 'published' ? 'scripts/actual-backup.ts' : 'scripts/hardened-candidate-actual-backup.ts';
const files = [
  'account-scope-preferences.json',
  'app-preferences.json',
  'currency-preferences.json',
  'financial-intelligence-state.json',
  'financial-actions.json',
  'periodic-reviews.json',
  'planning-data.json',
  'wealth-data.json',
  'documents-index.json',
  'statement-inbox.json',
] as const;
type StateFile = typeof files[number];
type StateFixture = Record<StateFile, unknown>;

const budgetAKey = createHash('sha256').update('personal-budget:actual:synthetic-sync-budget-a').digest('hex');
const budgetBKey = createHash('sha256').update('personal-budget:actual:synthetic-sync-budget-b').digest('hex');
const budgetAUuid = '00000000-0000-4000-8000-000000000010';
const budgetBUuid = '00000000-0000-4000-8000-000000000013';
const syntheticDocumentBytes = (tag: 'A' | 'B') => Buffer.from('%PDF-1.4\n% synthetic evidence budget ' + tag + '\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n', 'ascii');
const documentId = (tag: 'A' | 'B') => tag === 'A' ? budgetAUuid : budgetBUuid;
const documentFileName = (tag: 'A' | 'B') => documentId(tag) + '.pdf';
const documentHash = (tag: 'A' | 'B') => createHash('sha256').update(syntheticDocumentBytes(tag)).digest('hex');

function inboxFixture(tag: 'A' | 'B', restored = false) {
  const lower = tag.toLowerCase();
  const common = { folderId: lower.repeat(64), name: 'synthetic-' + tag + '.csv', format: 'csv', size: 100, digest: 'c'.repeat(64) };
  return {
    version: 1,
    salt: lower.repeat(64),
    manualPending: { [lower.repeat(64)]: '00000000-0000-4000-8000-000000000024' },
    entries: [
      {
        ...common, id: '00000000-0000-4000-8000-000000000021',
        status: restored ? 'review' : 'new', needsReview: restored,
        ...(restored ? {} : { previewHash: 'd'.repeat(64) }),
      },
      { ...common, id: '00000000-0000-4000-8000-000000000022', status: 'imported', needsReview: false },
      { ...common, id: '00000000-0000-4000-8000-000000000023', name: 'synthetic-compatible.qfx', format: 'ofx', digest: 'e'.repeat(64), status: restored ? 'review' : 'partial', needsReview: true, writeHashes: ['f'.repeat(64)] },
    ],
  };
}

function fixtureFor(tag: 'A' | 'B'): StateFixture {
  const lower = tag.toLowerCase();
  const id = tag === 'A' ? '00000000-0000-4000-8000-000000000011' : '00000000-0000-4000-8000-000000000014';
  const valuationId = tag === 'A' ? '00000000-0000-4000-8000-000000000012' : '00000000-0000-4000-8000-000000000015';
  const timestamp = '2026-11-01T00:00:00.000Z';
  return {
    'account-scope-preferences.json': { mode: 'selected', accountIds: ['synthetic-account-' + tag] },
    'app-preferences.json': { theme: tag === 'A' ? 'dark' : 'light', locale: 'es-ES', setupCompleted: true, analysisHistoryMonths: 12 },
    'currency-preferences.json': { displayCurrency: tag === 'A' ? 'EUR' : 'USD', accountCurrencyOverrides: {}, exchangeRates: [] },
    'financial-intelligence-state.json': {
      version: 1,
      reviews: [{ findingId: 'synthetic-finding-' + tag, fingerprint: lower.repeat(16), status: 'reviewed', updatedAt: timestamp }],
    },
    'financial-actions.json': {
      version: 1,
      budgetAlerts: { rules: [], events: [] },
      budgetImprovements: {
        goal: tag === 'A' ? 'increase_monthly_margin' : 'free_cash_flow',
        categories: [], decisions: [], scenarios: [],
      },
    },
    'periodic-reviews.json': {
      version: 1,
      reviews: [{
        id: tag === 'A' ? '00000000-0000-4000-8000-000000000002' : '00000000-0000-4000-8000-000000000016',
        periodType: 'monthly', startDate: '2026-10-01', endDate: '2026-10-31', generatedAt: timestamp,
        currency: tag === 'A' ? 'EUR' : 'USD',
        accountScope: { mode: 'all', label: 'Synthetic Budget ' + tag, fingerprint: lower.repeat(16) },
        status: 'completed', completedAt: timestamp, items: [],
      }],
    },
    'planning-data.json': {
      version: 1,
      goals: [{
        id: tag === 'A' ? '00000000-0000-4000-8000-000000000001' : '00000000-0000-4000-8000-000000000017',
        name: 'Emergency fund ' + tag, targetAmountMinor: tag === 'A' ? 500_000 : 900_000,
        initialAmountMinor: 10_000, monthlyContributionMinor: 25_000, targetDate: '2027-12-31',
        monthlyIncomeMinor: null, monthlyExpenseMinor: null, currency: tag === 'A' ? 'EUR' : 'USD',
        scope: { mode: 'all', accountIds: [] }, status: 'active', createdAt: timestamp, updatedAt: timestamp,
      }],
      commitments: [],
    },
    'wealth-data.json': {
      version: 1,
      settings: { staleAfterDays: 90, includeOffBudgetAccounts: true },
      accountClassifications: [],
      assets: [{
        id, name: 'Synthetic portfolio ' + tag, kind: 'investment_portfolio', currency: tag === 'A' ? 'EUR' : 'USD',
        status: 'active', includeInNetWorth: true,
        valuations: [{
          id: valuationId, valuedAt: '2026-11-01', amountMinor: tag === 'A' ? 125_000 : 775_000,
          currency: tag === 'A' ? 'EUR' : 'USD', source: 'manual', createdAt: timestamp,
        }],
        createdAt: timestamp, updatedAt: timestamp,
      }],
    },
    'documents-index.json': {
      version: 1,
      documents: [{
        id: documentId(tag), fileName: documentFileName(tag), displayName: 'Synthetic evidence ' + tag,
        mediaType: 'application/pdf', sizeBytes: syntheticDocumentBytes(tag).length, sha256: documentHash(tag),
        addedAt: timestamp, classification: 'receipt', reviewStatus: 'pending', tags: ['synthetic', tag], links: [],
      }],
    },
    'statement-inbox.json': inboxFixture(tag),
  };
}

function budgetDirectory(key: string): string { return join(appStateDir, 'budgets', key); }
function run(program: string, args: readonly string[]): void {
  execFileSync(program, [...args], { cwd: root, env: process.env, stdio: 'inherit' });
}
function expectFailure(program: string, args: readonly string[]): void {
  const result = spawnSync(program, [...args], { cwd: root, env: process.env, encoding: 'utf8', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status === 0) throw new Error('Expected the restore command to fail closed, but it succeeded.');
  const output = (result.stdout ?? '') + (result.stderr ?? '');
  if (!/authentication failed|key may be wrong|altered/i.test(output)) {
    throw new Error('Restore failed for an unexpected reason during the wrong-key acceptance check.');
  }
}
async function writeBudget(tag: 'A' | 'B'): Promise<void> {
  const key = tag === 'A' ? budgetAKey : budgetBKey;
  const directory = budgetDirectory(key);
  const fixture = fixtureFor(tag);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(join(directory, '.personal-budget-context.json'), JSON.stringify({ version: 1, budgetKey: key }) + '\n', { mode: 0o600 });
  for (const name of files) {
    await writeFile(join(directory, name), JSON.stringify(fixture[name], null, 2) + '\n', { mode: 0o600 });
    await chmod(join(directory, name), 0o600).catch(() => undefined);
  }
  const documentDirectory = join(directory, 'documents');
  await mkdir(documentDirectory, { recursive: true, mode: 0o700 });
  await writeFile(join(documentDirectory, documentFileName(tag)), syntheticDocumentBytes(tag), { flag: 'w', mode: 0o600 });
  await chmod(join(documentDirectory, documentFileName(tag)), 0o600).catch(() => undefined);
}

async function seed(): Promise<void> {
  await mkdir(join(appStateDir, 'budgets'), { recursive: true, mode: 0o700 });
  await writeBudget('A');
  await writeBudget('B');
  await mkdir(legacyDataDir, { recursive: true, mode: 0o700 });
  await writeFile(join(legacyDataDir, 'app-preferences.json'), JSON.stringify({
    theme: 'system', locale: 'es-ES', setupCompleted: true, analysisHistoryMonths: 6,
  }, null, 2) + '\n', { mode: 0o600 });
  await writeFile(join(appStateDir, '.legacy-state-owner.json'), JSON.stringify({ version: 1, budgetKey: budgetAKey }) + '\n', { mode: 0o600 });
  process.stdout.write('Seeded two independent synthetic budget partitions, twenty JSON state files, two documents and a legacy state owner marker.\n');
}

async function verifyFixtureFiles(directory: string, fixture: StateFixture, tag: 'A' | 'B', restored: boolean): Promise<void> {
  for (const name of files) {
    const content = await readFile(join(directory, name), 'utf8');
    const expectedValue = name === 'statement-inbox.json' && restored ? inboxFixture(tag, true) : fixture[name];
    const expected = JSON.stringify(expectedValue, null, 2) + '\n';
    if (content !== expected) throw new Error('Restored budget ' + tag + ' state differs from its synthetic fixture: ' + name);
  }
  const key = tag === 'A' ? budgetAKey : budgetBKey;
  const marker = JSON.parse(await readFile(join(directory, '.personal-budget-context.json'), 'utf8')) as { version?: number; budgetKey?: string };
  if (marker.version !== 1 || marker.budgetKey !== key) throw new Error('Budget ' + tag + ' identity marker does not match.');
}

async function verifyPreferencesAndActions(directory: string, tag: 'A' | 'B'): Promise<void> {
  await readAccountScope(directory);
  const preferences = await readAppPreferences(directory);
  if (preferences.theme !== (tag === 'A' ? 'dark' : 'light')) throw new Error('Budget ' + tag + ' app preferences are not isolated.');
  await readFindingReviewState(directory);
  const actions = await readFinancialActionState(directory);
  if (actions.budgetImprovements.goal !== (tag === 'A' ? 'increase_monthly_margin' : 'free_cash_flow')) {
    throw new Error('Budget ' + tag + ' financial actions are not isolated.');
  }
  await readPlanningData(directory);
}

async function verifyWealthAndCurrency(directory: string, tag: 'A' | 'B'): Promise<void> {
  const wealth = await readWealthData(directory);
  if (wealth.assets.length !== 1 || wealth.assets[0]?.valuations[0]?.amountMinor !== (tag === 'A' ? 125_000 : 775_000)) {
    throw new Error('Budget ' + tag + ' wealth valuation differs from the synthetic fixture.');
  }
  const currency = await readCurrencyPreferences(directory, 'EUR');
  if (currency.displayCurrency !== (tag === 'A' ? 'EUR' : 'USD')) {
    throw new Error('Budget ' + tag + ' currency preferences are not isolated.');
  }
}

async function verifyDocumentsAndReviews(directory: string, tag: 'A' | 'B'): Promise<void> {
  const documents = await readDocumentIndex(directory);
  if (documents.documents.length !== 1 || documents.documents[0]?.sha256 !== documentHash(tag)) {
    throw new Error('Budget ' + tag + ' document index differs from its synthetic fixture.');
  }
  const document = await readDocumentFile(directory, documents.documents[0]!);
  if (!document.equals(syntheticDocumentBytes(tag))) throw new Error('Budget ' + tag + ' document binary differs from its fixture.');
  const periodic = await readPeriodicReviewState(directory);
  if (periodic.reviews.length !== 1 || periodic.reviews[0]?.accountScope.label !== 'Synthetic Budget ' + tag) {
    throw new Error('Budget ' + tag + ' periodic review state is not isolated.');
  }
}

async function verifyBudgetState(tag: 'A' | 'B', restored = false): Promise<void> {
  const key = tag === 'A' ? budgetAKey : budgetBKey;
  const directory = budgetDirectory(key);
  await verifyFixtureFiles(directory, fixtureFor(tag), tag, restored);
  await verifyPreferencesAndActions(directory, tag);
  await verifyWealthAndCurrency(directory, tag);
  await verifyDocumentsAndReviews(directory, tag);
}

async function verifyAppState(restored = false): Promise<void> {
  await verifyBudgetState('A', restored);
  await verifyBudgetState('B', restored);
  const owner = JSON.parse(await readFile(join(appStateDir, '.legacy-state-owner.json'), 'utf8')) as { version?: number; budgetKey?: string };
  if (owner.version !== 1 || owner.budgetKey !== budgetAKey) throw new Error('Legacy state owner marker was not restored.');
  const legacyPreferences = await readAppPreferences(legacyDataDir);
  if (legacyPreferences.theme !== 'system' || legacyPreferences.analysisHistoryMonths !== 6) {
    throw new Error('Legacy global state was not preserved by backup and restore.');
  }
  process.stdout.write('Verified two independent budget partitions, all twenty state files, two documents and the legacy state owner.\n');
}

async function verifySyntheticDataChild(path: string): Promise<void> {
  const info = await lstat(path);
  if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory()) ||
      info.uid !== process.getuid?.() || await realpath(path) !== path) {
    throw new Error('Synthetic Actual data contains an unsafe entry; no wipe was attempted.');
  }
  if (info.isDirectory()) {
    for (const name of await readdir(path)) await verifySyntheticDataChild(join(path, name));
  }
}

async function clearSyntheticActualForRestore(): Promise<void> {
  const data = acceptance.dataDirectory;
  await assertHardenedDataDirectory(data, false);
  if (acceptance.mode === 'published') {
    const runtime = await assertPublishedRuntime(root, data);
    await assertPublishedContainer(root, runtime, data, 'running');
    await runApprovedDocker(root, ['compose', 'stop', 'actual']);
    await assertPublishedContainer(root, runtime, data, 'stopped');
  } else {
    const runtime = await assertApprovedRuntime(root, data);
    await assertRuntimeContainer(root, runtime, data, 'running');
    await runCandidateDocker(root, ['compose', 'stop', 'actual']);
    await assertRuntimeContainer(root, runtime, data, 'stopped');
  }
  await assertHardenedDataDirectory(data, false);
  if (await realpath(data) !== data) throw new Error('Synthetic Actual data path changed before the wipe.');
  const children = (await readdir(data)).map((name) => join(data, name));
  for (const child of children) await verifySyntheticDataChild(child);
  for (const child of children) await rm(child, { recursive: true });
  await assertHardenedDataDirectory(data, true);
}

async function verifyCanonicalDurablePair(archive: string): Promise<void> {
  const [archiveInfo, checksumInfo] = await Promise.all([lstat(archive), lstat(archive + '.sha256')]);
  if ([archiveInfo, checksumInfo].some(info => !info.isFile() || info.isSymbolicLink() ||
      info.nlink !== 1 || (info.mode & 0o777) !== 0o600 || info.uid !== process.getuid?.())) {
    throw new Error('Published canonical backup pair is not private and singly linked.');
  }
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(archive)) hash.update(chunk);
  if (await readFile(archive + '.sha256', 'utf8') !== checksumSidecarContents(archive, hash.digest('hex')) ||
      (await readdir(backupDir)).some(name => name.startsWith('.backup-stage-') || name.startsWith('.backup-work-'))) {
    throw new Error('Published canonical backup has an unverified checksum or remaining stages.');
  }
}

async function roundtrip(): Promise<void> {
  await verifyAppState();
  const backupStartedAt = performance.now();
  run(process.execPath, ['--import', 'tsx', backupScript, 'backup']);
  const backupDurationMs = Math.round(performance.now() - backupStartedAt);
  const keyBefore = await readFile(keyFile);

  const archives = (await readdir(backupDir))
    .filter((name) => /^personal-budget-.*\.tar\.gz\.enc$/.test(name))
    .sort();
  const archiveName = archives.at(-1);
  if (!archiveName) throw new Error('The unified backup command did not create an encrypted archive.');
  const archive = join(backupDir, archiveName);
  const archiveSizeBytes = (await stat(archive)).size;
  if (acceptance.mode === 'published') await verifyCanonicalDurablePair(archive);

  // A wrong key must fail during authenticated decryption, before Actual or app state is touched.
  let wrongKeyRejectionDurationMs = 0;
  try {
    await writeFile(keyFile, randomBytes(32), { mode: 0o600 });
    await chmod(keyFile, 0o600).catch(() => undefined);
    const wrongKeyStartedAt = performance.now();
    expectFailure(process.execPath, ['--import', 'tsx', backupScript, 'restore', archive, '--confirm-data-restore']);
    wrongKeyRejectionDurationMs = Math.round(performance.now() - wrongKeyStartedAt);
  } finally {
    await writeFile(keyFile, keyBefore, { mode: 0o600 });
    await chmod(keyFile, 0o600).catch(() => undefined);
  }
  await verifyAppState();
  run(process.execPath, ['--import', 'tsx', 'scripts/actual-update-acceptance.ts', 'verify']);

  // Selective restore must only replace the requested partition.
  const budgetAPath = budgetDirectory(budgetAKey);
  const budgetBPath = budgetDirectory(budgetBKey);
  await writeFile(join(budgetAPath, 'app-preferences.json'), JSON.stringify({
    theme: 'system', locale: 'es-ES', setupCompleted: true, analysisHistoryMonths: 12,
  }, null, 2) + '\n', { mode: 0o600 });
  await writeFile(join(budgetBPath, 'app-preferences.json'), JSON.stringify({
    theme: 'system', locale: 'en-GB', setupCompleted: true, analysisHistoryMonths: 24,
  }, null, 2) + '\n', { mode: 0o600 });
  const selectiveStartedAt = performance.now();
  run(process.execPath, ['--import', 'tsx', backupScript, 'restore', archive, '--confirm-data-restore', '--budget-key', budgetAKey]);
  const selectiveRestoreDurationMs = Math.round(performance.now() - selectiveStartedAt);
  if ((await readAppPreferences(budgetAPath)).theme !== 'dark') throw new Error('Selective restore did not restore budget A.');
  await verifyBudgetState('A', true);
  const inboxB = await readFile(join(budgetBPath, 'statement-inbox.json'), 'utf8');
  if (inboxB !== JSON.stringify(fixtureFor('B')['statement-inbox.json'], null, 2) + '\n') {
    throw new Error('Selective restore altered budget B inbox state.');
  }
  const preservedB = await readAppPreferences(budgetBPath);
  if (preservedB.theme !== 'system' || preservedB.locale !== 'en-GB' || preservedB.analysisHistoryMonths !== 24) {
    throw new Error('Selective restore overwrote state owned by budget B.');
  }
  const ownerAfterSelective = JSON.parse(await readFile(join(appStateDir, '.legacy-state-owner.json'), 'utf8')) as { budgetKey?: string };
  if (ownerAfterSelective.budgetKey !== budgetAKey) throw new Error('Selective restore altered legacy state ownership.');

  // A full restore is exercised only against the disposable synthetic CI server and state directories.
  await clearSyntheticActualForRestore();
  await rm(join(appStateDir, 'budgets'), { recursive: true, force: true });
  await rm(join(appStateDir, '.legacy-state-owner.json'), { force: true });
  for (const name of files) await rm(join(legacyDataDir, name), { force: true });
  await rm(join(legacyDataDir, 'documents'), { recursive: true, force: true });

  const restoreStartedAt = performance.now();
  run(process.execPath, ['--import', 'tsx', backupScript, 'restore', archive, '--confirm-data-restore']);
  await verifyAppState(true);
  run(process.execPath, ['--import', 'tsx', 'scripts/actual-update-acceptance.ts', 'verify']);
  const restoreAndVerifyDurationMs = Math.round(performance.now() - restoreStartedAt);
  process.stdout.write('BACKUP_RESTORE_SYNTHETIC_ACCEPTANCE ' + JSON.stringify({
    node: process.version,
    platform: process.platform,
    architecture: process.arch,
    budgetPartitionCount: 2,
    stateFileCount: files.length * 2,
    documentFileCount: 2,
    archiveSizeBytes,
    backupDurationMs,
    wrongKeyRejectionDurationMs,
    selectiveRestoreDurationMs,
    restoreAndVerifyDurationMs,
    measurementsAreSingleAcceptanceSamples: true,
    disposableSyntheticActualRequired: true,
  }) + '\n');
  if (acceptance.mode === 'published') {
    await verifyCanonicalDurablePair(archive);
    process.stdout.write('PB_CANONICAL_DURABLE_BACKUP_OK\n');
  }
  process.stdout.write('Unified encrypted restore preserved the synthetic Actual inventory and all app-owned budget partitions.\n');
}

async function requireSyntheticRollbackWitness(): Promise<void> {
  if (process.env.CI !== 'true' || process.env.GITHUB_ACTIONS !== 'true' || process.env.NODE_ENV !== 'test' ||
      process.env.ACTUAL_IMAGE !== 'personal-budget-actual:26.12.0-hardened' ||
      process.env.ACTUAL_SERVER_URL !== 'http://127.0.0.1:5006' ||
      !process.env.RUNNER_TEMP) {
    throw new Error('Rollback witnesses are restricted to the isolated hardened synthetic CI state.');
  }
  const runnerRoot = await realpath(process.env.RUNNER_TEMP);
  const stateRoot = await realpath(appStateDir);
  if (stateRoot !== appStateDir || !/^actual-candidate-state\.[A-Za-z0-9]+\/state$/u.test(relative(runnerRoot, stateRoot))) {
    throw new Error('Rollback witness path is not a disposable CI state directory.');
  }
  const preferences = join(budgetDirectory(budgetAKey), 'app-preferences.json');
  const info = await lstat(preferences);
  if (!info.isFile() || info.isSymbolicLink() || await realpath(preferences) !== preferences) {
    throw new Error('Rollback witness preferences path is unsafe.');
  }
}

async function prepareRollbackWitness(): Promise<void> {
  await requireSyntheticRollbackWitness();
  await verifyAppState(true);
  const path = join(budgetDirectory(budgetAKey), 'app-preferences.json');
  const current = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
  if (current.theme !== 'dark') throw new Error('Unexpected baseline theme for the rollback witness.');
  await writeFile(path, JSON.stringify({ ...current, theme: 'light' }, null, 2) + '\n', { mode: 0o600 });
}

async function verifyRollbackWitness(): Promise<void> {
  await requireSyntheticRollbackWitness();
  const budgetPath = budgetDirectory(budgetAKey);
  if ((await readAppPreferences(budgetPath)).theme !== 'light') {
    throw new Error('Failed restore did not preserve the previous synthetic application preference.');
  }
  await writeFile(join(budgetPath, 'app-preferences.json'),
    JSON.stringify(fixtureFor('A')['app-preferences.json'], null, 2) + '\n', { mode: 0o600 });
  await verifyAppState(true);
}

const action = process.argv[2];
if (action === 'seed') await seed();
else if (action === 'verify') await verifyAppState();
else if (action === 'verify-restored') await verifyAppState(true);
else if (action === 'prepare-rollback-witness') await prepareRollbackWitness();
else if (action === 'verify-rollback-witness') await verifyRollbackWitness();
else if (action === 'roundtrip') await roundtrip();
else throw new Error('Choose seed, verify, verify-restored, prepare-rollback-witness, verify-rollback-witness or roundtrip.');
