import { period, parse } from './tool-definitions.mjs';
import { api } from './api-reader.mjs';
import { projectFinding, scalars } from './finding-fields.mjs';

const q = (path, params) => '/api/v1/' + path + '?' + new URLSearchParams(params);

function boundedCollection(items, limit) {
  const values = items.slice(0, limit);
  return { values, page: pageInfo(items.length, values.length) };
}

function pageInfo(total, delivered) {
  return { total, delivered, truncated: total === null ? null : total > delivered };
}

export function createExecutor(read = api) {
  async function sum(startDate, endDate) {
    period(startDate, endDate);
    const { data } = await read(q('reports/summary', { startDate, endDate }));
    if (!data || !Number.isSafeInteger(data.expenseMinor)) throw Error('Invalid summary.');
    return data;
  }

  function count(value) {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }

  // A totals permission must never inherit new fields from the richer reports API.
  function totals(summary) {
    const { startDate, endDate, currency, incomeMinor, expenseMinor, savingsMinor, transactionCount } = summary;
    if (
      ![incomeMinor, expenseMinor, savingsMinor].every(Number.isSafeInteger) ||
      typeof currency !== 'string' ||
      !/^[A-Z]{3}$/.test(currency)
    )
      throw Error('Invalid summary.');
    period(startDate, endDate);
    return {
      startDate,
      endDate,
      currency,
      incomeMinor,
      expenseMinor,
      savingsMinor,
      transactionCount: count(transactionCount),
      unconvertedTransactionCount: count(summary.unconvertedTransactionCount),
      warningCount: Array.isArray(summary.warnings) ? summary.warnings.length : null,
    };
  }

  async function invokeMonthlySummary(args) {
    return totals(await sum(args.startDate, args.endDate));
  }

  async function invokeSpendingByCategory(args) {
    const summary = await sum(args.startDate, args.endDate);
    return {
      currency: summary.currency,
      startDate: summary.startDate,
      endDate: summary.endDate,
      expensesByCategory: summary.expensesByCategory.map(({ categoryName, amountMinor, transactionCount }) => {
        if ((categoryName !== null && typeof categoryName !== 'string') || !Number.isSafeInteger(amountMinor))
          throw Error('Invalid category.');
        return {
          categoryName,
          amountMinor,
          transactionCount: Number.isSafeInteger(transactionCount) ? transactionCount : null,
        };
      }),
      warningCount: Array.isArray(summary.warnings) ? summary.warnings.length : null,
    };
  }

  function sameSummaryAccounts(current, previous) {
    const ids = current.accountScope?.accountIds;
    const priorIds = previous.accountScope?.accountIds;
    const valid = (entries) =>
      Array.isArray(entries) &&
      entries.length > 0 &&
      entries.every((id) => typeof id === 'string' && id.trim().length > 0) &&
      new Set(entries).size === entries.length;
    return valid(ids) && valid(priorIds) && ids.length === priorIds.length && ids.every((id) => priorIds.includes(id));
  }

  async function invokePeriodComparison(args) {
    const [current, previous] = await Promise.all([
      sum(args.currentStartDate, args.currentEndDate),
      sum(args.previousStartDate, args.previousEndDate),
    ]);
    if (current.currency !== previous.currency) throw Error('Incompatible currencies.');
    const currentTotals = totals(current);
    const previousTotals = totals(previous);
    const comparable =
      [currentTotals, previousTotals].every(
        (item) => item.transactionCount !== null && item.transactionCount > 0 && item.unconvertedTransactionCount === 0,
      ) &&
      current.startDate === args.currentStartDate &&
      current.endDate === args.currentEndDate &&
      previous.startDate === args.previousStartDate &&
      previous.endDate === args.previousEndDate &&
      sameSummaryAccounts(current, previous);
    const difference = {
      incomeMinor: currentTotals.incomeMinor - previousTotals.incomeMinor,
      expenseMinor: currentTotals.expenseMinor - previousTotals.expenseMinor,
      savingsMinor: currentTotals.savingsMinor - previousTotals.savingsMinor,
    };
    return {
      currency: currentTotals.currency,
      current: currentTotals,
      previous: previousTotals,
      delta: comparable && Object.values(difference).every(Number.isSafeInteger) ? difference : null,
    };
  }

  async function invokeYearlyOverview(args) {
    const { data } = await read(q('reports/yearly-totals', { year: String(args.year) }));
    if (data?.year !== args.year || !Array.isArray(data.months) || data.months.length !== 12) {
      throw Error('Invalid yearly overview.');
    }
    const months = data.months.map((report, index) => {
      const month = args.year + '-' + String(index + 1).padStart(2, '0');
      const endDate = new Date(Date.UTC(args.year, index + 1, 0)).toISOString().slice(0, 10);
      if (report.currency !== data.currency || report.startDate !== month + '-01' || report.endDate !== endDate) {
        throw Error('Invalid yearly period or currency.');
      }
      const item = totals(report);
      return {
        ...item,
        month,
        warningCount: count(report.warningCount),
        allAmountsConverted: item.unconvertedTransactionCount === 0,
      };
    });
    return { year: args.year, currency: data.currency, months };
  }

  async function invokeUncategorizedTransactions(args) {
    const { data: records, pagination } = await read(
      q('transactions', {
        startDate: args.startDate,
        endDate: args.endDate,
        limit: '200',
        offset: '0',
        sortBy: 'date',
        order: 'asc',
        uncategorized: 'true',
      }),
    );
    if (!Array.isArray(records)) throw Error('Invalid transactions.');
    const total = count(pagination?.total);
    if (total !== null && total < records.length) throw Error('Invalid transaction count.');
    return {
      ...pageInfo(total, Math.min(200, records.length)),
      transactions: records.slice(0, 200).map((transaction) => ({
        id: transaction.id,
        date: transaction.date,
        amount: transaction.amount,
        account: transaction.account,
        category: transaction.category ?? null,
      })),
    };
  }

  async function invokeRecurringCandidates(args) {
    const response = await read(
      q('insights/recurring', {
        startDate: args.startDate,
        endDate: args.endDate,
      }),
    );
    const candidates = response.data;
    if (!Array.isArray(candidates)) throw Error('Invalid recurring-candidates response.');
    return {
      candidates: candidates.slice(0, args.limit).map((candidate) => ({
        payee: candidate.payee,
        accountId: candidate.accountId,
        categoryId: candidate.categoryId ?? null,
        currencyCode: candidate.currencyCode ?? null,
        occurrenceCount: candidate.occurrenceCount,
        estimatedIntervalDays: candidate.estimatedIntervalDays,
        estimatedFrequency: candidate.estimatedFrequency,
        meanAbsoluteAmountMinor: candidate.meanAbsoluteAmountMinor,
        amountDeviationPercent: candidate.amountDeviationPercent,
        intervalDeviationPercent: candidate.intervalDeviationPercent,
        cadenceChanged: candidate.cadenceChanged,
        firstDate: candidate.firstDate,
        lastDate: candidate.lastDate,
        dates: candidate.dates,
        confidence: 'candidate_only',
        signals: candidate.signals ?? [],
        warning: candidate.warnings?.[0] ?? null,
        warnings: candidate.warnings ?? [],
      })),
      sourceRecords: response.sourceRecords ?? null,
      sourceCandidates: candidates.length,
      truncated: candidates.length > args.limit,
      accountScopeLabel: response.accountScope?.label ?? null,
      warnings: response.notes ?? [],
    };
  }

  async function invokeBudgetSimulation(args) {
    const summary = await sum(args.startDate, args.endDate);
    const category = summary.expensesByCategory.find(
      (item) => item.categoryName?.toLocaleLowerCase('es') === args.categoryName.toLocaleLowerCase('es'),
    );
    if (!category) throw Error('Category was not found in the selected period.');
    const baseline = Math.max(0, category.amountMinor);
    const reduction = Math.round((baseline * args.reductionPercent) / 100);
    return {
      isEstimate: true,
      persisted: false,
      currency: summary.currency,
      startDate: summary.startDate,
      endDate: summary.endDate,
      categoryName: category.categoryName,
      baselineExpenseMinor: baseline,
      reductionPercent: args.reductionPercent,
      estimatedReductionMinor: reduction,
      estimatedExpenseMinorAfterChange: Math.max(0, summary.expenseMinor - reduction),
    };
  }

  async function invokeFinancialFindings(args) {
    const response = await read(q('intelligence/findings', { startDate: args.startDate, endDate: args.endDate }));
    const data = response.data;
    if (!data || !Array.isArray(data.findings)) throw Error('Invalid financial findings response.');
    return {
      period: scalars(data.period, 'startDate endDate'),
      currency: data.currency,
      accountScopeLabel: typeof data.accountScope?.label === 'string' ? data.accountScope.label : null,
      findings: data.findings.slice(0, 50).map(projectFinding),
      ...pageInfo(count(data.pagination?.total) ?? data.findings.length, Math.min(data.findings.length, 50)),
      warnings: (data.warnings ?? []).filter((item) => typeof item === 'string'),
    };
  }

  async function invokeBudgetAlerts(args) {
    const params = args.month ? { month: args.month } : {};
    const response = await read(q('budget-alerts', params));
    const data = response.data;
    if (!data || !Array.isArray(data.alerts) || !Array.isArray(data.categories)) {
      throw Error('Invalid budget alerts response.');
    }
    const alerts = boundedCollection(data.alerts, 50);
    const categories = boundedCollection(data.categories ?? [], 100);
    return {
      month: data.month,
      currency: data.currency,
      alerts: alerts.values.map((alert) => ({
        categoryName: alert.categoryName,
        metric: alert.metric,
        threshold: alert.threshold,
        observedValue: alert.observedValue,
        message: alert.message,
        status: alert.status,
      })),
      categories: categories.values.map((category) => ({
        categoryName: category.categoryName,
        budgetedMinor: category.budgetedMinor,
        spentMinor: category.spentMinor,
        availableMinor: category.availableMinor,
        state: category.state,
      })),
      pagination: { alerts: alerts.page, categories: categories.page },
      truncated: alerts.page.truncated || categories.page.truncated,
      warnings: data.warnings ?? [],
    };
  }

  function mapBudgetProposal(proposal) {
    return {
      categoryName: proposal.categoryName,
      kind: proposal.kind,
      suggestedReductionPercent: proposal.suggestedReductionPercent,
      observedMonthlyExpenseMinor: proposal.observedMonthlyExpenseMinor,
      estimatedMonthlySavingsMinor: proposal.estimatedMonthlySavingsMinor,
      estimatedAnnualSavingsMinor: proposal.estimatedAnnualSavingsMinor,
      confidence: proposal.confidence,
      explanation: proposal.explanation,
      evidence: proposal.evidence,
      assumptions: proposal.assumptions,
      warnings: proposal.warnings,
      priorityRank: proposal.priorityRank,
      priorityReason: proposal.priorityReason,
      goalImpact: proposal.goalImpact
        ? {
            goalName: proposal.goalImpact.goalName,
            monthlyContributionGapMinor: proposal.goalImpact.monthlyContributionGapMinor,
            estimatedGapCoveredMinor: proposal.goalImpact.estimatedGapCoveredMinor,
            estimatedGapRemainingMinor: proposal.goalImpact.estimatedGapRemainingMinor,
          }
        : null,
    };
  }

  function mapSavingsGoal(goal) {
    const projection = goal.projection;
    return {
      name: goal.name,
      targetDate: goal.targetDate,
      targetAmountMinor: goal.targetAmountMinor,
      initialAmountMinor: goal.initialAmountMinor,
      monthlyContributionMinor: goal.monthlyContributionMinor,
      currency: goal.currency,
      status: goal.status,
      projection: projection
        ? {
            projectedBalanceMinor: projection.projectedBalanceMinor,
            projectedProgressPercent: projection.projectedProgressPercent,
            requiredMonthlyContributionMinor: projection.requiredMonthlyContributionMinor,
            estimatedCompletionDate: projection.estimatedCompletionDate,
            achievableUnderCashFlow: projection.achievableUnderCashFlow,
          }
        : null,
      warnings: goal.warnings ?? [],
    };
  }

  async function invokeBudgetImprovements(args) {
    const response = await read(q('budget-improvements', { periodMonths: String(args.periodMonths) }));
    const data = response.data;
    if (!data || !data.baseline || !Array.isArray(data.proposals)) {
      throw Error('Invalid budget improvement response.');
    }
    const proposals = boundedCollection(data.proposals, 25);
    const savingsGoals = boundedCollection(data.savingsGoals ?? [], 25);
    return {
      asOfDate: data.asOfDate,
      currency: data.currency,
      goal: data.goal,
      baseline: {
        startDate: data.baseline.startDate,
        endDate: data.baseline.endDate,
        periodMonths: data.baseline.periodMonths,
        monthlyIncomeMinor: data.baseline.monthlyIncomeMinor,
        monthlyExpenseMinor: data.baseline.monthlyExpenseMinor,
        monthlySavingsMinor: data.baseline.monthlySavingsMinor,
        savingsRatePercent: data.baseline.savingsRatePercent,
        transactionCount: data.baseline.transactionCount,
        unconvertedTransactionCount: data.baseline.unconvertedTransactionCount,
      },
      proposals: proposals.values.map(mapBudgetProposal),
      savingsGoals: savingsGoals.values.map(mapSavingsGoal),
      pagination: { proposals: proposals.page, savingsGoals: savingsGoals.page },
      truncated: proposals.page.truncated || savingsGoals.page.truncated,
      warnings: data.warnings ?? [],
    };
  }

  function mapCashFlowTimelinePoint(point) {
    return {
      date: point.date,
      netChangeMinor: point.netChangeMinor,
      totalInflowMinor: point.totalInflowMinor,
      totalOutflowMinor: point.totalOutflowMinor,
      totalTransferInflowMinor: point.totalTransferInflowMinor,
      totalTransferOutflowMinor: point.totalTransferOutflowMinor,
      projectedBalanceMinor: point.projectedBalanceMinor,
      belowReserve: point.belowReserve,
    };
  }

  function mapRecurringProjectionCandidate(candidate) {
    return {
      candidateId: candidate.id,
      payee: candidate.payee,
      occurrenceCount: candidate.occurrenceCount,
      estimatedIntervalDays: candidate.estimatedIntervalDays,
      estimatedFrequency: candidate.estimatedFrequency,
      meanAbsoluteAmountMinor: candidate.meanAbsoluteAmountMinor,
      amountDeviationPercent: candidate.amountDeviationPercent,
      nextDate: candidate.nextDate,
      upcomingEventsCount: candidate.upcomingEventsCount,
      confidence: 'candidate_only',
      warnings: candidate.warnings ?? [],
    };
  }

  async function invokeCashFlowProjection(args) {
    const body = {
      horizonDays: args.horizonDays,
      recurringCandidateIds: args.recurringCandidateIds,
      ...(args.reserveMinor === undefined ? {} : { reserveMinor: args.reserveMinor }),
    };
    const response = await read('/api/v1/cash-flow/project', { method: 'POST', body });
    const data = response.data;
    const projection = data?.projection;
    if (!data || !projection || !Array.isArray(projection.timeline)) {
      throw Error('Invalid cash-flow projection response.');
    }
    const recurring = data.recurringCandidates ?? [];
    return {
      asOfDate: data.asOfDate,
      endDate: data.endDate,
      currency: data.currency,
      openingBalanceMinor: data.openingBalanceMinor,
      unknownOpeningAccountCount: Array.isArray(data.unknownOpeningAccounts) ? data.unknownOpeningAccounts.length : 0,
      projection: {
        isEstimate: true,
        openingBalanceMinor: projection.openingBalanceMinor,
        endingBalanceMinor: projection.endingBalanceMinor,
        minimumProjectedBalanceMinor: projection.minimumProjectedBalanceMinor,
        minimumBalanceDate: projection.minimumBalanceDate,
        firstDeficitDate: projection.firstDeficitDate,
        reserveMinor: projection.reserveMinor,
        firstReserveBreachDate: projection.firstReserveBreachDate,
        totalInflowMinor: projection.totalInflowMinor,
        totalOutflowMinor: projection.totalOutflowMinor,
        netChangeMinor: projection.netChangeMinor,
        sourceTotals: projection.sourceTotals,
        timeline: projection.timeline.map(mapCashFlowTimelinePoint),
        assumptions: projection.assumptions ?? [],
        warnings: projection.warnings ?? [],
      },
      recurringCandidates: recurring.slice(0, 30).map(mapRecurringProjectionCandidate),
      truncated: recurring.length > 30,
      warnings: data.warnings ?? [],
      notes: data.notes ?? [],
    };
  }

  async function invokeNetWorthSummary() {
    const response = await read('/api/v1/wealth/summary');
    const data = response.data;
    if (!data || !data.actual || !data.external || !data.coverage) {
      throw Error('Invalid net-worth summary response.');
    }
    return {
      asOfDate: data.asOfDate,
      currency: data.currency,
      status: data.status,
      netWorthMinor: data.netWorthMinor,
      actual: data.actual,
      external: data.external,
      liquidity: data.liquidity,
      coverage: {
        includedActualAccounts: data.coverage.includedActualAccounts,
        unclassifiedAccountCount: data.coverage.unclassifiedAccountIds?.length ?? 0,
        unconvertibleAccountCount: data.coverage.unconvertibleAccountIds?.length ?? 0,
        staleAssetCount: data.coverage.staleAssetIds?.length ?? 0,
        missingValuationCount: data.coverage.missingValuationIds?.length ?? 0,
        excludedDuplicateOrOptOutCount: data.coverage.excludedDuplicateOrOptOutIds?.length ?? 0,
      },
      warnings: data.warnings ?? [],
    };
  }

  const toolExecutors = {
    get_monthly_summary: invokeMonthlySummary,
    get_spending_by_category: invokeSpendingByCategory,
    compare_periods: invokePeriodComparison,
    get_yearly_overview: invokeYearlyOverview,
    get_uncategorized_transactions: invokeUncategorizedTransactions,
    get_recurring_candidates: invokeRecurringCandidates,
    simulate_budget_change: invokeBudgetSimulation,
    get_financial_findings: invokeFinancialFindings,
    get_budget_alerts: invokeBudgetAlerts,
    get_budget_improvement_context: invokeBudgetImprovements,
    project_cash_flow: invokeCashFlowProjection,
    get_net_worth_summary: invokeNetWorthSummary,
  };

  return async function invoke(name, args) {
    const normalized = parse(name, args);
    const executor = toolExecutors[name];
    if (!executor) throw Error('Unknown tool.');
    return executor(normalized);
  };
}

export const invoke = createExecutor();
