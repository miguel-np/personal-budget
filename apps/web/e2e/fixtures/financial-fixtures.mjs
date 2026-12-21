export function handlePlanningFixture({ res, url, currentMonthStart, now, iso, currencyPreferences, accounts, send }) {
  if (url.pathname.endsWith('/debts')) return send(res, 200, { data: { debts: [] } });
      const month = url.searchParams.get('month') || currentMonthStart.slice(0, 7);
      const commitmentDate = new Date(now);
      commitmentDate.setDate(commitmentDate.getDate() + 5);
      return send(res, 200, { data: {
        asOfDate: iso(now), month, currency: currencyPreferences.displayCurrency,
        accountScope: { mode: 'all', label: 'Todas las cuentas abiertas', accountIds: accounts.filter((item) => !item.closed).map((item) => item.id) },
        history: {
          startDate: currentMonthStart, endDate: iso(now), monthlyIncomeMinor: 425000, monthlyExpenseMinor: 48500,
          emptyMonths: 0, assumptions: ['Estimación sintética basada en el historial de pruebas.'], warnings: [],
        },
        goals: [], commitments: [],
        calendarItems: [{
          id: 'fixture-commitment', source: 'manual_commitment', title: 'Compromiso sintético', date: iso(commitmentDate),
          amountMinor: 12000, direction: 'expense', frequency: 'once', currency: currencyPreferences.displayCurrency, status: 'active',
        }],
        warnings: [], notes: ['Fixture sintético; no se modifican movimientos ni compromisos.'],
      } });
}

export function handleFindingsFixture({ res, url, currentMonthStart, now, iso, intelligenceReviews, merchantReviews, periodicFindingIdentity, periodicFindingEvidence, periodicFindingFingerprint, accountScope, accounts, currencyPreferences, account, categories, send }) {
      const startDate = url.searchParams.get('startDate') || currentMonthStart;
      const endDate = url.searchParams.get('endDate') || iso(now);
      const findingId = 'fi-v1-pending-categorization-' + startDate + '-' + endDate + '-fixture';
      const review = intelligenceReviews.get(findingId) || { status: 'new' };
      const finding = {
        schemaVersion: 1, id: findingId, identityKey: periodicFindingIdentity, evidenceFingerprint: periodicFindingEvidence, fingerprint: periodicFindingFingerprint,
        type: 'pending-categorization', title: 'Hay movimientos pendientes de clasificar',
        explanation: 'Hay movimientos sintéticos sin categoría en el periodo. No se aplican categorías automáticamente.',
        period: { startDate, endDate },
        accountScope: { mode: accountScope.mode, accountIds: accountScope.mode === 'selected' ? accountScope.accountIds : accounts.filter((item) => !item.closed).map((item) => item.id), label: accountScope.mode === 'selected' ? 'Ámbito seleccionado' : 'Todas las cuentas abiertas' },
        currency: currencyPreferences.displayCurrency, confidence: 'observed', priority: 'low',
        priorityReason: 'Prioridad informativa en el fixture sintético.',
        impactMinor: 2700,
        metrics: { transactionCount: 1, uncategorizedOutflowMinor: 2700, unclassifiedInflowMinor: 0 },
        evidence: [{ label: 'Movimientos sin categoría', value: 1, source: 'finance-core.normalizeTransactions', rule: 'Cuenta movimientos normalizados una vez; excluye traspasos internos.' }],
        limitations: ['Datos ficticios para las pruebas E2E.'],
        calculatedAt: now.toISOString(), reviewStatus: review.status,
        ...(review.snoozedUntil ? { snoozedUntil: review.snoozedUntil } : {}),
        navigationTarget: '/movements',
      };
      const merchantFindingId = 'fi-v1-financial-anomaly-' + startDate + '-' + endDate + '-new-merchant-fixture';
      const merchantRecord = merchantReviews.get(merchantFindingId) || { history: [], currentIndex: -1 };
      const merchantCurrent = merchantRecord.currentIndex >= 0 ? merchantRecord.history[merchantRecord.currentIndex].status : 'pending';
      const merchantFinding = {
        schemaVersion: 1, id: merchantFindingId, identityKey: periodicFindingIdentity, evidenceFingerprint: periodicFindingEvidence, fingerprint: periodicFindingFingerprint,
        type: 'financial-anomaly', title: 'Comercio nuevo para revisar: Supermercado sintético',
        explanation: 'No hay cargos previos comparables de este comercio en el historial sintético. Puede ser una compra legítima; no confirma fraude.',
        period: { startDate: iso(now), endDate: iso(now) },
        accountScope: finding.accountScope,
        currency: currencyPreferences.displayCurrency, confidence: 'candidate', priority: 'low',
        priorityReason: 'Prioridad sintética para comprobar la revisión local.',
        impactMinor: 2_500,
        metrics: { anomalyKind: 'new-payee', observedMinor: 2_500, historicalComparableChargeCount: 0 },
        evidence: [
          { label: 'Fecha del cargo observado', value: iso(now), source: 'fixture sintético', rule: 'Movimiento ya importado en el presupuesto de prueba.' },
          { label: 'Importe observado', value: 2_500, source: 'fixture sintético', rule: 'Importe absoluto en unidades menores de EUR.' },
        ],
        relatedTransactions: [{
          transactionId: 'synthetic-tx-1', accountId: account.id, accountName: account.name,
          date: iso(now), amountMinor: -2_500, currencyCode: 'EUR',
          payeeLabel: 'Supermercado sintético', categoryName: categories[0].name,
        }],
        limitations: ['Datos ficticios para pruebas E2E; no representan una alerta real.'],
        calculatedAt: now.toISOString(), reviewStatus: 'new',
        merchantReview: {
          status: merchantCurrent,
          history: merchantRecord.history,
          currentIndex: merchantRecord.currentIndex,
          canUndo: merchantRecord.currentIndex >= 0,
          canRedo: merchantRecord.currentIndex < merchantRecord.history.length - 1,
        },
        navigationTarget: '/movements',
      };
      return send(res, 200, { data: { schemaVersion: 1, findings: [finding, merchantFinding], warnings: [], period: { startDate, endDate }, accountScope: finding.accountScope, currency: currencyPreferences.displayCurrency, calculatedAt: now.toISOString(), aiEnabled: false, qualityMetrics: (() => { const feedback = [...intelligenceReviews.values()].filter((item) => item.status === 'reviewed' || item.status === 'dismissed'); const dismissedCount = feedback.filter((item) => item.status === 'dismissed').length; return { feedbackCount: feedback.length, usefulCount: feedback.filter((item) => item.status === 'reviewed').length, expectedCount: 0, dismissedCount, dismissalRatePercent: feedback.length ? dismissedCount / feedback.length * 100 : null, note: 'Métrica sintética de E2E.' }; })() } });
}

export async function handleMerchantReviewFixture({ req, res, readBody, merchantReviews, send }) {
      const body = await readBody(req);
      const expectedId = 'fi-v1-financial-anomaly-' + body.startDate + '-' + body.endDate + '-new-merchant-fixture';
      if (body.findingId !== expectedId || !['set', 'undo', 'redo'].includes(body.action)) {
        return send(res, 404, { error: { code: 'MERCHANT_SIGNAL_NOT_FOUND', message: 'Señal sintética no disponible.' } });
      }
      const record = merchantReviews.get(expectedId) || { history: [], currentIndex: -1 };
      if (body.action === 'set') {
        if (!['recognized', 'unknown', 'pending'].includes(body.status)) {
          return send(res, 400, { error: { code: 'INVALID_MERCHANT_STATUS', message: 'Clasificación sintética no válida.' } });
        }
        const currentStatus = record.currentIndex >= 0 ? record.history[record.currentIndex].status : 'pending';
        if (currentStatus !== body.status) {
          record.history = [...record.history.slice(0, record.currentIndex + 1), { status: body.status, updatedAt: new Date().toISOString() }];
          record.currentIndex = record.history.length - 1;
        }
      } else if (body.action === 'undo') {
        record.currentIndex = Math.max(-1, record.currentIndex - 1);
      } else {
        record.currentIndex = Math.min(record.history.length - 1, record.currentIndex + 1);
      }
      merchantReviews.set(expectedId, record);
      const status = record.currentIndex >= 0 ? record.history[record.currentIndex].status : 'pending';
      return send(res, 200, { data: {
        findingId: expectedId, action: body.action,
        merchantReview: {
          status, history: record.history, currentIndex: record.currentIndex,
          canUndo: record.currentIndex >= 0, canRedo: record.currentIndex < record.history.length - 1,
        },
      } });
}

