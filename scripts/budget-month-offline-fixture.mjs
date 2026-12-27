import { lstat, mkdtemp, mkdir, readdir, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { strict as assert } from 'node:assert';
import { createServer } from 'node:net';
async function assertCategoryNet(app, data, rawMonth, categoryId) {
  const category = data.categories.find(item => item.categoryId === categoryId);
  const rawCategory = rawMonth.categoryGroups.flatMap(group => group.categories).find(item => item.id === categoryId);
  assert.equal(category.isExpenseConfirmed, true);
  assert.equal(category.spentMinor, Math.abs(rawCategory.spent));
  assert.equal(category.netSpentMinor, rawCategory.spent === 0 ? 0 : -rawCategory.spent);
  assert.equal(category.availableMinor, rawCategory.balance);
  if (data.month === '2026-11') assert.equal(category.netPercentUsed, null);
  if (data.month === '2027-01') assert.equal(category.netPercentUsed, 125);
  const freshAlerts = await app.inject({ method: 'GET', url: '/api/v1/budget-alerts?month=' + data.month });
  assert.equal(freshAlerts.statusCode, 200);
  const evaluated = freshAlerts.json().data.categories.find(item => item.categoryId === categoryId);
  assert.equal(evaluated.netSpentMinor, category.netSpentMinor);
  assert.equal(evaluated.netPercentUsed, category.netPercentUsed);
  assert.equal(evaluated.availableMinor, category.availableMinor);
}

async function assertSignedAlerts(app, stateDir, categoryId, refundMonth, carryoverMonth) {
  const saved = await app.inject({ method: 'PUT', url: '/api/v1/budget-alerts/rules', payload: { rules: [
    { categoryId, metric: 'percent_used', threshold: 80, enabled: true },
    { categoryId, metric: 'overspend_minor', threshold: 1, enabled: true },
    { categoryId, metric: 'remaining_minor', threshold: 15000, enabled: true },
  ] } });
  assert.equal(saved.statusCode, 200);
  const file = join(stateDir, 'financial-actions.json');
  const before = await readFile(file);
  const stateFiles = await readdir(stateDir);
  const readAlerts = async month => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/budget-alerts?month=' + month });
    assert.equal(response.statusCode, 200);
    return response.json().data.alerts;
  };
  const refund = await readAlerts(refundMonth);
  assert.equal(refund.some(item => item.metric === 'percent_used' || item.metric === 'overspend_minor'), false);
  const genuine = await readAlerts(carryoverMonth);
  assert.equal(genuine.find(item => item.metric === 'percent_used').observedValue, 125);
  assert.equal(genuine.find(item => item.metric === 'overspend_minor').observedValue, 2000);
  assert.deepEqual(await readdir(stateDir), stateFiles);
  assert.deepEqual(await readFile(file), before);
}

const root = process.argv[2];
const mode = process.argv[3];
const sdk = process.argv[4];
const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
assert(['envelope', 'tracking'].includes(mode));
assert.equal(process.env.PB_OFFLINE_SYNTHETIC_ACCEPTANCE, '1');
assert.equal(process.env.HOME, root);
assert.equal(process.env.TMPDIR, root);
assert.match(basename(root), /^budget-month-[A-Za-z0-9]+$/u);
assert(['acceptance', '.acceptance'].includes(basename(dirname(root))));
const info = await lstat(root);
assert(info.isDirectory() && !info.isSymbolicLink() && info.uid === process.getuid?.() && (info.mode & 0o077) === 0 && await realpath(root) === root);
assert.equal(fileURLToPath(sdk), await realpath(join(repo, 'node_modules', '@actual-app', 'api', 'dist', 'index.js')));
assert.equal(JSON.parse(await readFile(join(repo, 'node_modules', '@actual-app', 'api', 'package.json'), 'utf8')).version, '26.12.0');
await new Promise((resolve, reject) => {
  const canary = createServer();
  canary.once('error', error => error.code === 'EPERM' ? resolve() : reject(error));
  canary.once('listening', () => { canary.close(); reject(new Error('Socket admission not denied')); });
  canary.listen(0, '127.0.0.1');
});
assert.equal(process.env.ACTUAL_SERVER_URL, undefined);
assert.equal(process.env.ACTUAL_SERVER_PASSWORD, undefined);
assert.equal(process.env.ACTUAL_SERVER_SESSION_TOKEN, undefined);
assert.deepEqual(await readdir(root), []);
console.log('PB_BUDGET_MONTH_STAGE: fixture-preflight');
const dir = await mkdtemp(join(root, 'sdk-'));
const api = await import(sdk);
await api.init({ dataDir: dir });
console.log('PB_BUDGET_MONTH_STAGE: sdk-initialized');
try {
  assert.deepEqual(await api.getBudgets(), []);
  let visibleCat, account;
  await api.runImport('Synthetic monthly budget ' + mode, async () => {
    await api.setPreference('budgetType', mode);
    const group = await api.createCategoryGroup({ name: 'Synthetic expense group', hidden: false });
    visibleCat = await api.createCategory({ name: 'Synthetic expense', group_id: group, is_income: false, hidden: false });
    account = await api.createAccount({ name: 'Synthetic account', offbudget: false }, 0);
  });
  assert.equal((await api.getPreferences()).budgetType, mode);
  const { buildApp } = await import(repo + '/services/api/dist/app.js');
  const { createActualApiContract } = await import(repo + '/services/actual-adapter/dist/create-actual-api-contract.js');
  const { mapActualCategory } = await import(repo + '/services/actual-adapter/dist/actual-api-contract.js');
  const contract=createActualApiContract(api);
  const stateDir=join(root,'pb-state'); await mkdir(stateDir,{mode:0o700});
  const repository={
    isConfigured:true,
    listCategories:async()=> (await api.getCategories()).map(mapActualCategory),
    listAccounts:async()=> (await api.getAccounts()).map(x=>({id:x.id,name:x.name,closed:x.closed,offBudget:x.offbudget,currencyCode:'EUR',currentBalanceMinor:null})),
    listTransactions:async(id,start,end)=> api.getTransactions(id,start,end),
    getBudgetMonth: contract.getBudgetMonth,
    getBudgetAllocations: contract.getBudgetAllocations,
    setBudgetAmount: async()=>{ throw new Error('Production monthly and alert read-only proof attempted a write'); },
  };
  const config={environment:'test',host:'127.0.0.1',port:3000,apiMaxInFlightRequests:96,logLevel:'silent',actualServerURL:'http://127.0.0.1:5006',actualDataDir:stateDir,actualCacheDir:stateDir,appStateDir:stateDir,ollamaBaseURL:'http://127.0.0.1:11434',aiEnabled:false,aiCategoryClassificationEnabled:false,aiCategoryClassificationIncludePayee:true,ollamaTimeoutMs:120000,aiMaxContextChars:4000,openAiMaxRequestsPerMinute:10,webSearchEnabled:false,webSearchBaseURL:'http://127.0.0.1:8080',webSearchTimeoutMs:8000,webSearchMaxResults:5,webSearchMaxQueryChars:300,webSearchMaxResponseBytes:131072,budgetCurrency:'EUR',allowedOrigins:['http://127.0.0.1:5173']};
  const app=await buildApp({repository,config,logger:false});
  try {
    const refundMonth = '2026-11', carryoverSeed = '2026-12', carryoverMonth = '2027-01', zeroMonth = '2027-02';
    await api.setBudgetAmount(refundMonth, visibleCat, -8000);
    await api.addTransactions(account, [{ date: '2026-11-12', amount: 2500, category: visibleCat, notes: 'Synthetic refund' }]);
    await api.setBudgetAmount(carryoverSeed, visibleCat, 12000);
    await api.setBudgetCarryover(carryoverSeed, visibleCat, true);
    await api.addTransactions(account, [{ date: '2026-12-10', amount: -2000, category: visibleCat, notes: 'Synthetic carryover seed' }]);
    await api.setBudgetAmount(carryoverMonth, visibleCat, 8000);
    await api.addTransactions(account, [{ date: '2027-01-10', amount: -10000, category: visibleCat, notes: 'Synthetic carryover spend' }]);
    await api.setBudgetAmount(zeroMonth, visibleCat, 0);
    const signedMonths = [refundMonth, carryoverSeed, carryoverMonth, zeroMonth];
    const signedSnapshot = async () => ({
      preferences: await api.getPreferences(), groups: await api.getCategoryGroups(), categories: await api.getCategories(), accounts: await api.getAccounts(),
      months: await Promise.all(signedMonths.map(value => api.getBudgetMonth(value))),
      allocations: await Promise.all(signedMonths.map(value => contract.getBudgetAllocations(value))),
      movements: await api.getTransactions(account, '2026-09-01', '2027-02-28'),
    });
    console.log('PB_BUDGET_MONTH_STAGE: synthetic-seeded');
    const signedBefore = await signedSnapshot();
    const stateBefore = await readdir(stateDir);
    const [refund, , carryover, zero] = signedBefore.months;
    assert.equal(refund.totalBudgeted, mode === 'envelope' ? 8000 : -8000);
    assert.equal(refund.totalSpent, 2500);
    assert.equal(carryover.totalBudgeted, mode === 'envelope' ? -8000 : 8000);
    assert.equal(carryover.totalSpent, -10000);
    assert(carryover.totalBalance > 0 && carryover.totalBalance !== -2000);
    assert(zero.totalBudgeted === 0);
    assert(zero.totalSpent === 0);
    const asJsonMinor = value => value === 0 ? 0 : value ?? null;
    for (const [index, value] of signedMonths.entries()) {
      const row = signedBefore.months[index];
      const result = await app.inject({ method: 'GET', url: '/api/v1/budgets/' + value });
      assert.equal(result.statusCode, 200);
      const data = result.json().data;
      assert.deepEqual(data.presentation, { budgetMode: mode,
        assignedMinor: row.totalBudgeted === 0 ? 0 : mode === 'envelope' ? -row.totalBudgeted : row.totalBudgeted,
        netSpentMinor: row.totalSpent === 0 ? 0 : -row.totalSpent });
      await assertCategoryNet(app, data, row, visibleCat);
      assert.deepEqual(data.totals, { totalBudgetedMinor: asJsonMinor(row.totalBudgeted), totalSpentMinor: Math.abs(row.totalSpent), totalBalanceMinor: asJsonMinor(row.totalBalance),
        totalIncomeMinor: asJsonMinor(row.totalIncome), incomeAvailableMinor: asJsonMinor(row.incomeAvailable), toBudgetMinor: asJsonMinor(row.toBudget) });
    }
    console.log('PB_BUDGET_MONTH_STAGE: monthly-readback');
    assert.deepEqual(await signedSnapshot(), signedBefore);
    assert.deepEqual(await readdir(stateDir), stateBefore);
    await assertSignedAlerts(app, stateDir, visibleCat, refundMonth, carryoverMonth);
    assert.deepEqual(await signedSnapshot(), signedBefore);
    console.log('PB_BUDGET_CATEGORY_NET_OFFLINE_ENGINE_OK: ' + mode);
    console.log('PB_BUDGET_SIGN_OFFLINE_ENGINE_OK: ' + mode);

  } finally { await app.close(); }
} finally { await api.shutdown(); }
