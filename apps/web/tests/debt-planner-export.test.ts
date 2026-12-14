import { describe, expect, it } from 'vitest';
import { buildXlsxBytes } from '../src/export-utils.js';
import {
  buildDebtScheduleCsv,
  buildDebtScheduleWorkbook,
  debtScheduleFilename,
} from '../src/debt-planner-export.js';
import type { DebtRepaymentScenario } from '../src/debt-planner-contract.js';

function readStoredZipEntries(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const entries = new Map<string, string>();
  let offset = 0;
  while (offset + 30 <= bytes.length && view.getUint32(offset, true) === 0x04034B50) {
    const size = view.getUint32(offset + 18, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLength + extraLength;
    const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLength));
    entries.set(name, decoder.decode(bytes.subarray(dataStart, dataStart + size)));
    offset = dataStart + size;
  }
  return entries;
}

function scenario(overrides: Partial<DebtRepaymentScenario> = {}): DebtRepaymentScenario {
  return {
    strategy: 'avalanche',
    status: 'paid_off',
    currency: 'KWD',
    startMonth: '2027-01',
    horizonMonths: 12,
    monthsSimulated: 2,
    initialBalanceMinor: 12_345,
    finalBalanceMinor: 0,
    monthlyMinimumBudgetMinor: 1_000,
    monthlyExtraMinor: 200,
    monthlyPaymentBudgetMinor: 1_200,
    priorityOrder: ['synthetic-debt-001'],
    totalCapitalizedFeesMinor: 0,
    totalInterestAccruedMinor: 246,
    totalPrincipalAmortizedMinor: 12_345,
    totalPaidMinor: 12_591,
    estimatedPayoffDate: '2027-02-28',
    debts: [{
      id: 'synthetic-debt-001',
      name: 'Deuda sintética',
      currency: 'KWD',
      initialBalanceMinor: 12_345,
      annualAprBps: 1_200,
      rateChanges: [{ effectiveMonth: '2027-02', annualAprBps: 2_400 }],
      minimumPaymentMinor: 1_000,
      finalBalanceMinor: 0,
      totalCapitalizedFeesMinor: 0,
      totalInterestAccruedMinor: 246,
      totalPrincipalAmortizedMinor: 12_345,
      totalPaidMinor: 12_591,
      estimatedPayoffDate: '2027-02-28',
    }],
    monthlySchedule: [{
      month: '2027-01',
      openingBalanceMinor: 12_345,
      interestAccruedMinor: 123,
      minimumPaymentsMinor: 1_000,
      additionalPaymentsMinor: 200,
      totalPaidMinor: 1_200,
      principalAmortizedMinor: 1_077,
      closingBalanceMinor: 11_268,
      capitalizedFeesMinor: 0, appliedFees: [],
      appliedAprByDebt: [{ debtId: 'synthetic-debt-001', debtName: 'Deuda sintética', annualAprBps: 1_200 }],
    }, {
      month: '2027-02',
      openingBalanceMinor: 11_268,
      interestAccruedMinor: 123,
      minimumPaymentsMinor: 800,
      additionalPaymentsMinor: 10_591,
      totalPaidMinor: 11_391,
      principalAmortizedMinor: 11_268,
      closingBalanceMinor: 0,
      capitalizedFeesMinor: 0, appliedFees: [],
      appliedAprByDebt: [{ debtId: 'synthetic-debt-001', debtName: 'Deuda sintética', annualAprBps: 2_400 }],
    }],
    assumptions: ['Interés nominal mensualizado sobre el saldo inicial.'],
    warnings: ['El pago mínimo por sí solo no cubre el interés estimado.'],
    ...overrides,
  };
}

describe('debt schedule CSV export', () => {
  it('exports the selected scenario with all monthly amounts and currency precision', () => {
    const csv = buildDebtScheduleCsv(scenario(), 'avalanche');
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('"Estrategia";"Estado";"Divisa";"Mes"');
    expect(csv).toContain('"APR aplicado por deuda"');
    expect(csv).toContain('"Deuda sintética: 12.00 %"');
    expect(csv).toContain('"Avalancha";"Deudas liquidadas";"KWD";"2027-01"');
    expect(csv).toContain('"12,345";"0,123";"1,000";"0,200";"1,077";"1,200";"11,268"');
    expect(csv).toContain('"Pagos mínimos (KWD)"');
    expect(csv.endsWith('\r\n')).toBe(true);
  });

  it('protects formula-like month values while leaving numeric payment columns intact', () => {
    const malicious = scenario({
      currency: 'EUR',
      debts: [{ ...scenario().debts[0]!, currency: 'EUR' }],
      monthlySchedule: [{
        month: '=HYPERLINK("https://invalid.example","open")',
        openingBalanceMinor: 100,
        interestAccruedMinor: 0,
        minimumPaymentsMinor: 100,
        additionalPaymentsMinor: 0,
        totalPaidMinor: 100,
        principalAmortizedMinor: 100,
        closingBalanceMinor: 0,
        capitalizedFeesMinor: 0, appliedFees: [],
        appliedAprByDebt: [],
      }],
    });
    const csv = buildDebtScheduleCsv(malicious, 'snowball');
    expect(csv).toContain('"\'=HYPERLINK(""https://invalid.example"",""open"")"');
    expect(csv).toContain(';"1,00";"0,00";"1,00";"0,00";"1,00";"1,00";"0,00"');
  });

  it('labels incomplete simulation states without inventing a payoff date', () => {
    const exhausted = scenario({
      status: 'horizon_exceeded',
      estimatedPayoffDate: null,
      warnings: ['El horizonte de la simulación se ha agotado.'],
    });
    const nonConvergent = scenario({
      status: 'non_convergent',
      estimatedPayoffDate: null,
      warnings: ['El saldo total no disminuye.'],
    });
    expect(buildDebtScheduleCsv(exhausted, 'avalanche')).toContain('"Horizonte agotado"');
    expect(buildDebtScheduleCsv(nonConvergent, 'snowball')).toContain('"La deuda no disminuye"');
    expect(buildDebtScheduleWorkbook(exhausted, 'avalanche', ['Aviso general de comparación'])[0]?.rows[2]).toEqual([
      'Estado', 'Horizonte agotado',
    ]);
    expect(buildDebtScheduleWorkbook(exhausted, 'avalanche', ['Aviso general de comparación'])[3]?.rows.slice(1)).toEqual([
      ['Supuesto', 'Interés nominal mensualizado sobre el saldo inicial.'],
      ['Advertencia', 'Aviso general de comparación'],
      ['Advertencia', 'El horizonte de la simulación se ha agotado.'],
    ]);
  });

  it('honors zero-fraction currency amounts in CSV and Excel', () => {
    const jpy = scenario({
      currency: 'JPY',
      initialBalanceMinor: 123,
      monthlyMinimumBudgetMinor: 100,
      monthlyExtraMinor: 0,
      monthlyPaymentBudgetMinor: 100,
      totalCapitalizedFeesMinor: 0,
      totalInterestAccruedMinor: 1,
      totalPrincipalAmortizedMinor: 123,
      totalPaidMinor: 124,
      debts: [{
        ...scenario().debts[0]!,
        currency: 'JPY',
        initialBalanceMinor: 123,
        minimumPaymentMinor: 100,
        totalCapitalizedFeesMinor: 0,
        totalInterestAccruedMinor: 1,
        totalPrincipalAmortizedMinor: 123,
        totalPaidMinor: 124,
      }],
      monthlySchedule: [{
        month: '2027-01',
        openingBalanceMinor: 123,
        interestAccruedMinor: 1,
        minimumPaymentsMinor: 100,
        additionalPaymentsMinor: 0,
        totalPaidMinor: 100,
        principalAmortizedMinor: 99,
        closingBalanceMinor: 24,
        capitalizedFeesMinor: 0, appliedFees: [],
        appliedAprByDebt: [],
      }],
    });
    expect(buildDebtScheduleCsv(jpy, 'snowball')).toContain('"123";"1";"100";"0";"99";"100";"24"');
    expect(buildDebtScheduleWorkbook(jpy, 'snowball')[1]?.rows[1]).toEqual([
      '2027-01', '', 123, 1, 100, 0, 99, 100, 24, 0,
    ]);
  });

  it('rejects debt result rows that declare a different currency', () => {
    const mixed = scenario({
      debts: [{ ...scenario().debts[0]!, currency: 'EUR' }],
    });
    expect(() => buildDebtScheduleWorkbook(mixed, 'avalanche'))
      .toThrow('No se puede exportar un calendario con varias divisas.');
  });

  it('refuses to create an empty calendar or use an invalid currency', () => {
    expect(() => buildDebtScheduleCsv(scenario({ monthlySchedule: [] }), 'avalanche'))
      .toThrow('La simulación no contiene un calendario mensual exportable.');
    expect(() => buildDebtScheduleWorkbook(scenario({ currency: '???' }), 'avalanche'))
      .toThrow('No se puede exportar una simulación sin un código de divisa válido.');
  });
});

describe('debt schedule XLSX export', () => {
  it('creates summary, schedule, per-debt and assumptions sheets with typed amounts', () => {
    const workbook = buildDebtScheduleWorkbook(scenario(), 'hybrid');
    expect(workbook.map((sheet) => sheet.name)).toEqual([
      'Resumen', 'Calendario', 'Por deuda', 'Supuestos',
    ]);
    expect(workbook[0]?.rows[1]).toEqual(['Estrategia', 'Híbrida']);
    expect(workbook[1]?.rows[1]).toEqual([
      '2027-01', 'Deuda sintética: 12.00 %', 12.345, 0.123, 1, 0.2, 1.077, 1.2, 11.268, 0,
    ]);
    expect(workbook[2]?.rows[1]).toEqual([
      'Deuda sintética', 'KWD', 12.345, 12, '2027-02: 24.00 %', 1, 0.246, 12.345, 12.591, 0, '2027-02-28', 0,
    ]);
    expect(workbook[3]?.rows.slice(1)).toEqual([
      ['Supuesto', 'Interés nominal mensualizado sobre el saldo inicial.'],
      ['Advertencia', 'El pago mínimo por sí solo no cubre el interés estimado.'],
    ]);

    const files = readStoredZipEntries(buildXlsxBytes(workbook));
    const workbookXml = files.get('xl/workbook.xml') ?? '';
    expect(workbookXml).toContain('name="Resumen"');
    expect(workbookXml).toContain('name="Calendario"');
    expect(workbookXml).toContain('name="Por deuda"');
    expect(workbookXml).toContain('name="Supuestos"');
    const calendarXml = files.get('xl/worksheets/sheet2.xml') ?? '';
    expect(calendarXml).toContain('APR aplicado por deuda');
    expect(calendarXml).toContain('<autoFilter ref="A1:J3"/>');
    expect(calendarXml).toContain('<v>12.345</v>');
    expect(calendarXml).not.toMatch(/<f(?:\s|>)/i);
  });

  it('keeps debt names as inline text instead of spreadsheet formulas', () => {
    const workbook = buildDebtScheduleWorkbook(scenario({
      debts: [{ ...scenario().debts[0]!, name: '=HYPERLINK("x","open")' }],
    }), 'avalanche');
    const files = readStoredZipEntries(buildXlsxBytes(workbook));
    const debtXml = files.get('xl/worksheets/sheet3.xml') ?? '';
    expect(debtXml).toContain('=HYPERLINK(&quot;x&quot;,&quot;open&quot;)');
    expect(debtXml).not.toMatch(/<f(?:\s|>)/i);
  });
});

describe('debt schedule export filenames', () => {
  it('uses the selected strategy, requested format and UTC date stamp', () => {
    expect(debtScheduleFilename('hybrid', 'xlsx', new Date('2027-03-04T22:30:00.000Z')))
      .toBe('calendario-amortizacion-hibrida-2027-03-04.xlsx');
    expect(debtScheduleFilename('snowball', 'csv', new Date('2027-03-04T22:30:00.000Z')))
      .toBe('calendario-amortizacion-bola-de-nieve-2027-03-04.csv');
  });
});

it('includes fee amount and month in CSV and individual amounts in the Excel fee sheet', () => {
  const base = scenario();
  const fee = { id: 'later', effectiveMonth: '2027-01', amountMinor: 125, debtId: 'synthetic-debt-001', debtName: 'Deuda sintética', description: 'Alta' };
  const withFee = scenario({
    totalCapitalizedFeesMinor: 125,
    debts: [{ ...base.debts[0]!, totalCapitalizedFeesMinor: 125 }],
    monthlySchedule: [{ ...base.monthlySchedule[0]!, capitalizedFeesMinor: 125, appliedFees: [fee] }],
  });
  const csv = buildDebtScheduleCsv(withFee, 'avalanche');
  expect(csv).toContain('"Cargos añadidos (KWD)";"Cargos por deuda"');
  expect(csv).toContain('"0,125";"Deuda sintética (2027-01): 0,125 · Alta"');
  expect(buildDebtScheduleWorkbook(withFee, 'avalanche').find((sheet) => sheet.name === 'Cargos')?.rows[1])
    .toEqual(['2027-01', '2027-01', 'Deuda sintética', 0.125, 'Alta']);
});
