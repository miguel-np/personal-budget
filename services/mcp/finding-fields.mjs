const change =
  'currentMinor previousMinor deltaMinor percentageChange previousStartDate previousEndDate minimumAbsoluteChangeMinor minimumRelativeChangePercent';
const goal =
  'targetAmountMinor projectedBalanceMinor gapMinor projectedProgressPercent targetDate monthsRemaining achievableUnderCashFlow onTrack';
const fields = new Map([
  ['expense-change', change],
  ['income-change', change],
  ['goal-progress', goal],
  ['goal-at-risk', goal],
  ['budget-overspend', 'budgetedMinor spentMinor overByMinor percentUsed'],
  ['pending-categorization', 'transactionCount uncategorizedOutflowMinor unclassifiedInflowMinor'],
  ['commitment-upcoming', 'amountMinor direction date daysUntil frequency source'],
  [
    'recurring-candidate-upcoming',
    'nextExpectedDate daysUntil occurrenceCount estimatedIntervalDays meanAbsoluteAmountMinor amountDeviationPercent intervalDeviationPercent cadenceChanged currencyCode',
  ],
  [
    'financial-anomaly',
    'anomalyKind currentMinor baselineMedianMinor deltaMinor percentageChange medianAbsoluteDeviationMinor minimumAbsoluteChangeMinor minimumRelativeChangePercent triggerThresholdMinor historicalObservationCount referenceWindows seasonalBaseline transactionDate amountMinor matchingTransactionCount potentiallyRepeatedAmountMinor matchingRule',
  ],
]);

export function scalars(value, keys) {
  return Object.fromEntries(
    keys.split(' ').flatMap((key) => {
      const item = value?.[key];
      return item === null || ['string', 'number', 'boolean'].includes(typeof item) ? [[key, item]] : [];
    }),
  );
}

export function projectFinding(finding) {
  return {
    ...scalars(
      finding,
      'id type title explanation currency confidence priority priorityReason impactMinor calculatedAt reviewStatus',
    ),
    period: scalars(finding.period, 'startDate endDate'),
    metrics: scalars(finding.metrics, fields.get(finding.type) ?? ''),
    evidence: (finding.evidence ?? []).map((item) => scalars(item, 'label value source rule')),
    limitations: (finding.limitations ?? []).filter((item) => typeof item === 'string'),
  };
}
