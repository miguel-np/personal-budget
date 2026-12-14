import type { DebtRepaymentScenario, Strategy } from './debt-planner-contract.js';
import {
  currencyMinorUnitExponent,
  exportDateStamp,
  minorUnitsToMajor,
  serializeCsv,
  type XlsxCellValue,
  type XlsxSheet,
} from './export-utils.js';

export type DebtScheduleExportFormat = 'csv' | 'xlsx';

const STRATEGY_LABELS: Record<Strategy, string> = {
  snowball: 'Bola de nieve',
  avalanche: 'Avalancha',
  hybrid: 'Híbrida',
};

function statusLabel(status: DebtRepaymentScenario['status']): string {
  if (status === 'paid_off') return 'Deudas liquidadas';
  if (status === 'non_convergent') return 'La deuda no disminuye';
  return 'Horizonte agotado';
}

function assertExportable(scenario: DebtRepaymentScenario): void {
  if (!/^[A-Z]{3}$/.test(scenario.currency)) {
    throw new Error('No se puede exportar una simulación sin un código de divisa válido.');
  }
  if (!Array.isArray(scenario.monthlySchedule) || scenario.monthlySchedule.length === 0) {
    throw new Error('La simulación no contiene un calendario mensual exportable.');
  }
  if (!Array.isArray(scenario.debts) || scenario.debts.length === 0) {
    throw new Error('La simulación no contiene un desglose de deudas exportable.');
  }
  if (scenario.debts.some((debt) => debt.currency !== scenario.currency)) {
    throw new Error('No se puede exportar un calendario con varias divisas.');
  }
}

function major(amountMinor: number, currency: string): number {
  return minorUnitsToMajor(amountMinor, currency);
}

function csvAmount(amountMinor: number, currency: string): string {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) {
    throw new RangeError('El importe exportado debe ser un entero no negativo en unidades menores.');
  }
  const digits = currencyMinorUnitExponent(currency);
  const scale = 10n ** BigInt(digits);
  const amount = BigInt(amountMinor);
  const whole = (amount / scale).toString();
  if (digits === 0) return whole;
  const fraction = (amount % scale).toString().padStart(digits, '0');
  return whole + ',' + fraction;
}

function currencyColumn(label: string, currency: string): string {
  return label + ' (' + currency + ')';
}

/** CSV contains only the selected strategy's monthly schedule and its interpretation context. */
export function buildDebtScheduleCsv(
  scenario: DebtRepaymentScenario,
  strategy: Strategy,
): string {
  assertExportable(scenario);
  const headers = [
    'Estrategia',
    'Estado',
    'Divisa',
    'Mes',
    'APR aplicado por deuda',
    currencyColumn('Saldo inicial', scenario.currency),
    currencyColumn('Intereses', scenario.currency),
    currencyColumn('Pagos mínimos', scenario.currency),
    currencyColumn('Pagos adicionales', scenario.currency),
    currencyColumn('Principal amortizado', scenario.currency),
    currencyColumn('Pago total', scenario.currency),
    currencyColumn('Saldo final', scenario.currency),
    currencyColumn('Cargos añadidos', scenario.currency),
    'Cargos por deuda',
  ];
  const rows = scenario.monthlySchedule.map((row) => [
    STRATEGY_LABELS[strategy],
    statusLabel(scenario.status),
    scenario.currency,
    row.month,
    row.appliedAprByDebt.map((rate) => rate.debtName + ': ' + (rate.annualAprBps / 100).toFixed(2) + ' %').join(' · '),
    csvAmount(row.openingBalanceMinor, scenario.currency),
    csvAmount(row.interestAccruedMinor, scenario.currency),
    csvAmount(row.minimumPaymentsMinor, scenario.currency),
    csvAmount(row.additionalPaymentsMinor, scenario.currency),
    csvAmount(row.principalAmortizedMinor, scenario.currency),
    csvAmount(row.totalPaidMinor, scenario.currency),
    csvAmount(row.closingBalanceMinor, scenario.currency),
    csvAmount(row.capitalizedFeesMinor, scenario.currency),
    row.appliedFees.map((fee) => fee.debtName + ' (' + fee.effectiveMonth + '): ' + csvAmount(fee.amountMinor, scenario.currency) + (fee.description ? ' · ' + fee.description : '')).join(' | '),
  ]);
  return serializeCsv(headers, rows, [0, 1, 2, 3, 4, 13]);
}

/** A local workbook with summary, monthly schedule, per-debt results and assumptions. */
export function buildDebtScheduleWorkbook(
  scenario: DebtRepaymentScenario,
  strategy: Strategy,
  additionalWarnings: readonly string[] = [],
): readonly XlsxSheet[] {
  assertExportable(scenario);
  const currency = scenario.currency;
  const summaryRows: XlsxCellValue[][] = [
    ['Campo', 'Valor'],
    ['Estrategia', STRATEGY_LABELS[strategy]],
    ['Estado', statusLabel(scenario.status)],
    ['Divisa', currency],
    ['Mes inicial', scenario.startMonth],
    ['Horizonte solicitado (meses)', scenario.horizonMonths],
    ['Meses simulados', scenario.monthsSimulated],
    ['Fecha estimada de liquidación', scenario.estimatedPayoffDate ?? 'No estimada'],
    ['Saldo inicial', major(scenario.initialBalanceMinor, currency)],
    ['Saldo final', major(scenario.finalBalanceMinor, currency)],
    ['Presupuesto mensual mínimo', major(scenario.monthlyMinimumBudgetMinor, currency)],
    ['Importe adicional mensual', major(scenario.monthlyExtraMinor, currency)],
    ['Presupuesto mensual total', major(scenario.monthlyPaymentBudgetMinor, currency)],
    ['Intereses acumulados', major(scenario.totalInterestAccruedMinor, currency)],
    ['Principal amortizado', major(scenario.totalPrincipalAmortizedMinor, currency)],
    ['Total pagado', major(scenario.totalPaidMinor, currency)],
    ['Cargos añadidos al saldo', major(scenario.totalCapitalizedFeesMinor, currency)],
  ];

  const scheduleHeaders = [
    'Mes',
    'APR aplicado por deuda',
    currencyColumn('Saldo inicial', currency),
    currencyColumn('Intereses', currency),
    currencyColumn('Pagos mínimos', currency),
    currencyColumn('Pagos adicionales', currency),
    currencyColumn('Principal amortizado', currency),
    currencyColumn('Pago total', currency),
    currencyColumn('Saldo final', currency),
    currencyColumn('Cargos añadidos', currency),
  ];
  const scheduleRows: XlsxCellValue[][] = [
    scheduleHeaders,
    ...scenario.monthlySchedule.map((row) => [
      row.month,
      row.appliedAprByDebt.map((rate) => rate.debtName + ': ' + (rate.annualAprBps / 100).toFixed(2) + ' %').join(' · '),
      major(row.openingBalanceMinor, currency),
      major(row.interestAccruedMinor, currency),
      major(row.minimumPaymentsMinor, currency),
      major(row.additionalPaymentsMinor, currency),
      major(row.principalAmortizedMinor, currency),
      major(row.totalPaidMinor, currency),
      major(row.closingBalanceMinor, currency),
      major(row.capitalizedFeesMinor, currency),
    ]),
  ];

  const debtHeaders = [
    'Deuda',
    'Divisa',
    currencyColumn('Saldo inicial', currency),
    'APR nominal anual (%)',
    'Cambios APR programados',
    currencyColumn('Pago mínimo mensual', currency),
    currencyColumn('Intereses acumulados', currency),
    currencyColumn('Principal amortizado', currency),
    currencyColumn('Total pagado', currency),
    currencyColumn('Saldo final', currency),
    'Liquidación estimada',
    currencyColumn('Cargos añadidos', currency),
  ];
  const debtRows: XlsxCellValue[][] = [
    debtHeaders,
    ...scenario.debts.map((debt) => [
      debt.name,
      debt.currency,
      major(debt.initialBalanceMinor, debt.currency),
      debt.annualAprBps / 100,
      debt.rateChanges.length > 0
        ? debt.rateChanges.map((change) => change.effectiveMonth + ': ' + (change.annualAprBps / 100).toFixed(2) + ' %').join(' · ')
        : 'Sin cambios programados',
      major(debt.minimumPaymentMinor, debt.currency),
      major(debt.totalInterestAccruedMinor, debt.currency),
      major(debt.totalPrincipalAmortizedMinor, debt.currency),
      major(debt.totalPaidMinor, debt.currency),
      major(debt.finalBalanceMinor, debt.currency),
      debt.estimatedPayoffDate ?? 'No estimada',
      major(debt.totalCapitalizedFeesMinor, debt.currency),
    ]),
  ];

  const noteRows: XlsxCellValue[][] = [
    ['Tipo', 'Detalle'],
    ...scenario.assumptions.map((item) => ['Supuesto', item]),
    ...[...new Set([...additionalWarnings, ...scenario.warnings])].map((item) => ['Advertencia', item]),
  ];
  if (noteRows.length === 1) noteRows.push(['Estado', 'Sin advertencias ni supuestos adicionales.']);

  return [
    { name: 'Resumen', rows: summaryRows, widths: [36, 34], headerRows: [1] },
    {
      name: 'Calendario',
      rows: scheduleRows,
      widths: [14, 42, 22, 18, 22, 24, 24, 18, 22, 22],
      headerRows: [1],
      filterHeaderRow: 1,
    },
    {
      name: 'Por deuda',
      rows: debtRows,
      widths: [30, 12, 22, 22, 42, 24, 22, 24, 18, 22, 22, 22],
      headerRows: [1],
      filterHeaderRow: 1,
    },
    ...(scenario.totalCapitalizedFeesMinor > 0 ? [{
      name: 'Cargos',
      rows: [
        ['Mes aplicado', 'Mes efectivo', 'Deuda', currencyColumn('Importe', currency), 'Descripción'],
        ...scenario.monthlySchedule.flatMap((row) => row.appliedFees.map((fee) =>
          [row.month, fee.effectiveMonth, fee.debtName, major(fee.amountMinor, currency), fee.description ?? ''])),
      ],
      widths: [18, 18, 35, 18, 45], headerRows: [1], filterHeaderRow: 1,
    }] : []),
    { name: 'Supuestos', rows: noteRows, widths: [18, 100], headerRows: [1] },
  ];
}

export function debtScheduleFilename(
  strategy: Strategy,
  format: DebtScheduleExportFormat,
  date = new Date(),
): string {
  const slug: Record<Strategy, string> = {
    snowball: 'bola-de-nieve',
    avalanche: 'avalancha',
    hybrid: 'hibrida',
  };
  return 'calendario-amortizacion-' + slug[strategy] + '-' + exportDateStamp(date) + '.' + format;
}
