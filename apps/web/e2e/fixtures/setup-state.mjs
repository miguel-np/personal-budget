export let appPreferences = { theme: 'system', locale: 'es-ES' };
let setupCompleted = true;
let analysisHistoryMonths = 12;

export function resetAppPreferences(completed = true) {
  appPreferences = { theme: 'system', locale: 'es-ES' };
  setupCompleted = completed;
  analysisHistoryMonths = 12;
}

export function getAppPreferences() {
  return { ...appPreferences, setupCompleted, analysisHistoryMonths };
}

export const syntheticBudgetKey = 'a'.repeat(64);
export const syntheticMovementContext = 'c'.repeat(64);
let activeBudgetKey = syntheticBudgetKey;

export async function handleRequest(req, res, url, readBody, send) {
  if (req.method === 'GET' && url.pathname === '/api/v1/budgets') {
    send(res, 200, { data: [{ key: syntheticBudgetKey, name: 'Presupuesto sintético', active: activeBudgetKey === syntheticBudgetKey }], movementContext: syntheticMovementContext });
    return true;
  }
  if (req.method === 'GET' && url.pathname === '/api/v1/budgets/existing') {
    send(res, 200, { data: [] });
    return true;
  }
  if (req.method === 'POST' && url.pathname === '/api/v1/budgets/active') {
    const body = await readBody(req);
    if (body.key !== syntheticBudgetKey) {
      send(res, 400, { error: { code: 'INVALID_BUDGET_SELECTION', message: 'Presupuesto sintético no válido.' } });
      return true;
    }
    activeBudgetKey = body.key;
    send(res, 200, { data: { key: syntheticBudgetKey, name: 'Presupuesto sintético', active: true } });
    return true;
  }
  if (req.method === 'GET' && url.pathname === '/api/v1/setup') {
    send(res, 200, { data: {
      activeBudgetName: 'Presupuesto sintético', budgetNameAvailable: true,
      actualDefaultCurrencyCode: 'EUR', serverVersion: '26.12.0',
      lastSuccessfulSyncAt: null, importHistoryStatus: 'not_recorded',
    } });
    return true;
  }
  if (req.method === 'GET' && url.pathname === '/api/v1/preferences/app') {
    send(res, 200, { data: getAppPreferences() });
    return true;
  }
  if (req.method === 'PUT' && url.pathname === '/api/v1/preferences/app') {
    const body = await readBody(req);
    const next = { ...getAppPreferences(), ...body };
    if (!['system', 'dark', 'light'].includes(next.theme) || !['es-ES', 'en-GB'].includes(next.locale) ||
      typeof next.setupCompleted !== 'boolean' || ![3, 6, 12, 24, 60].includes(next.analysisHistoryMonths)) {
      send(res, 400, { error: { code: 'INVALID_APP_PREFERENCES', message: 'Las preferencias sintéticas no son válidas.' } });
      return true;
    }
    appPreferences = { theme: next.theme, locale: next.locale };
    setupCompleted = next.setupCompleted;
    analysisHistoryMonths = next.analysisHistoryMonths;
    send(res, 200, { data: getAppPreferences() });
    return true;
  }
  return false;
}
