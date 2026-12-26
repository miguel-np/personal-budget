import { describe, expect, it } from 'vitest';
import { buildCitedEvidenceCsv, buildCitedEvidencePrint, buildLocalAnalysisCsv } from '../src/analysis-evidence-export.js';
import type { Evidence } from '../src/analysis-evidence.js';

const spending = '7d9cec91-e554-4de6-bf09-d1e5ab236eab';
const categories = '1a8dd8a7-b559-45f2-a4a0-308b206c90f8';
const trend = '9cc56889-0378-45d5-a66b-1c25b8425357';
const unavailable = '0f5a639d-5049-4790-8d35-c6b9340a95d9';
const sample: Evidence = {
  period: { startDate: '2026-12-01', endDate: '2026-12-14', temporalStatus: 'open' },
  previousPeriod: { startDate: '2026-11-01', endDate: '2026-11-14', temporalStatus: 'ended' },
  currency: 'EUR',
  coverage: { nonTransferCount: 2, unconvertedCount: 0, excludedTransferCount: 1 },
  previousCoverage: { nonTransferCount: 1, unconvertedCount: 0, excludedTransferCount: 0 },
  metrics: [
    { operation: 'spending', evidenceId: spending, expenseMinor: Number.MAX_SAFE_INTEGER },
    { operation: 'categories', evidenceId: categories, categories: [{ label: ' =3+3', amountMinor: 0, movementCategoryId: 'marker-local-id' }] },
    { operation: 'trend', evidenceId: trend, currentExpenseMinor: 1250, priorExpenseMinor: 2500, expenseChangeMinor: -1250 },
    { operation: 'cash-flow', evidenceId: unavailable, unavailable: ['cash-flow-period'] },
  ],
};

describe('local assistant evidence CSV', () => {
  it('exports only the cited metrics and retains exact cents and coverage', () => {
    const report = buildCitedEvidenceCsv(sample, [spending, trend, unavailable, trend]);
    expect(report?.filename).toBe('personal-budget-evidencia-2026-12-01_a_2026-12-14.csv');
    expect(report?.rowCount).toBe(4);
    expect(report?.csv).toContain('"90071992547409,91";"EUR";"registrado"');
    expect(report?.csv).toContain('"-12,50";"EUR";"comparación"');
    expect(report?.csv).toContain('"Gasto neto del periodo analizado";"";"12,50";"EUR";"registrado"');
    const notedRows = report?.csv.split('\n').filter(row => row.includes('No se ajusta por el número de días.'));
    expect(notedRows).toHaveLength(1);
    expect(notedRows?.[0]).toContain('"Diferencia de gasto neto"');
    expect(report?.csv).toContain('"2026-12-01";"2026-12-14";"Sí";"2";"0";"1";"2026-11-01";"2026-11-14";"No";"1";"0";"0";"Sin verificar"');
    expect(report?.csv).not.toContain(categories);
    expect(report?.csv).not.toContain(unavailable);
  });

  it.each([
    ['all', 'Todas las cuentas abiertas'], ['selected', 'Cuentas seleccionadas'],
    [undefined, 'Ámbito no indicado'], ['=malicious-scope', 'Ámbito no indicado'],
  ] as const)('adds only the confirmed general scope to cited artifacts: %s', (mode, label) => {
    const report = buildCitedEvidenceCsv(sample, [spending], mode);
    expect(report?.csv).toContain('"ámbito de cuentas"');
    expect(report?.csv).toContain('"' + label + '"');
    expect(report?.scope).toBe(label);
    expect(report?.csv).not.toContain('=malicious-scope');
    const printable = buildCitedEvidencePrint(sample, [spending], mode);
    expect(printable?.body).toContain('Ámbito de cuentas: ' + label);
    expect(printable?.body).not.toContain('=malicious-scope');
  });

  it('keeps observed zero and serializes category labels as text', () => {
    const report = buildCitedEvidenceCsv(sample, [categories]);
    expect(report?.rowCount).toBe(1);
    expect(report?.csv).toContain('"\' =3+3";"0,00";"EUR";"registrado"');
    expect(report?.csv).not.toContain('2026-11-01');
    expect(report?.csv).not.toContain('marker-local-id');
    expect(report?.csv).not.toContain('No se ajusta por el número de días.');
    expect(buildCitedEvidencePrint(sample, [categories])?.body).not.toContain('No se ajusta por el número de días.');
  });

  it('builds a print view from the same values and escapes category names', () => {
    const evidence = { ...sample, metrics: [
      ...sample.metrics.filter(metric => metric.evidenceId !== categories),
      { operation: 'categories', evidenceId: categories, categories: [{ label: 'Casa <nuevo> & otros', amountMinor: 12500, movementCategoryId: 'marker-local-id' }] },
    ] };
    const printable = buildCitedEvidencePrint(evidence, [categories, trend, unavailable]);
    expect(printable?.body).toContain('Casa &lt;nuevo&gt; &amp; otros');
    expect(printable?.body).toContain('125,00 EUR');
    expect(printable?.body).toContain('-12,50 EUR');
    expect(printable?.body).toContain('Diferencia de gasto neto<br><small>La diferencia compara los importes registrados. No se ajusta por el número de días.</small>');
    expect(printable?.body.match(/No se ajusta por el número de días\./gu)).toHaveLength(1);
    expect(printable?.body).toContain('Periodo anterior');
    expect(printable?.body).toContain('Cobertura sin verificar');
    expect(printable?.body).not.toContain('Casa <nuevo>');
    expect(printable?.body).not.toContain('marker-local-id');
    expect(printable?.body).not.toContain(spending);
    expect(printable?.body).not.toContain(unavailable);
    expect(buildCitedEvidencePrint(evidence, [unavailable])).toBeNull();
  });

  it('preserves verified monthly reference warnings but not free text', () => {
    const monthly = '864dfa06-043e-4990-aac0-0a70b38265ce';
    const shortHistory = 'El historial cubre menos de tres meses naturales; la mediana puede no representar el comportamiento habitual.';
    const noIncome = 'Los ingresos mensuales observados son cero o negativos; no se puede asumir capacidad de ahorro positiva.';
    const privateText = 'Cuenta de ejemplo no incluida en el archivo';
    const evidence: Evidence = {
      ...sample, period: { startDate: '2026-11-01', endDate: '2026-11-30', temporalStatus: 'ended' },
      metrics: [...sample.metrics, {
        operation: 'cash-flow', evidenceId: monthly, monthlyNetMinor: -1250, warnings: [shortHistory, privateText, noIncome, shortHistory],
      }],
    };
    for (const artifact of [buildCitedEvidenceCsv(evidence, [monthly])?.csv, buildCitedEvidencePrint(evidence, [monthly])?.body]) {
      expect(artifact).toContain('-12,50');
      expect(artifact).toContain('No es una previsión de saldo.');
      expect(artifact?.split(shortHistory)).toHaveLength(2);
      expect(artifact?.split(noIncome)).toHaveLength(2);
      expect(artifact).not.toContain(privateText);
    }
    expect(buildCitedEvidenceCsv(evidence, [spending])?.csv).not.toContain(shortHistory);
    expect(buildCitedEvidencePrint(evidence, [spending])?.body).not.toContain(noIncome);
  });


  it('keeps calculation time separate from period dates and omits invalid times', () => {
    const calculatedAt = '2026-12-18T04:05:06.789Z';
    const evidence = { ...sample, calculatedAt };
    const csv = buildCitedEvidenceCsv(evidence, [spending])?.csv;
    expect(csv).toContain('"calculado_en_utc"');
    expect(csv).toContain('"' + calculatedAt + '"');
    expect(csv).toContain('"2026-12-01";"2026-12-14"');
    const printed = buildCitedEvidencePrint(evidence, [spending])?.body;
    expect(printed).toContain('datetime="' + calculatedAt + '"');
    expect(printed).toContain('04:05 UTC');
    expect(printed).toContain('No indica cuándo se actualizaron los movimientos.');
    for (const bad of ['2026-02-30T01:00:00.000Z', '2030-01-01', '<invalido>']) {
      const malformed = { ...sample, calculatedAt: bad };
      expect(buildCitedEvidenceCsv(malformed, [spending])?.csv).not.toContain(bad);
      expect(buildCitedEvidencePrint(malformed, [spending])?.body).not.toContain('Cálculo local:');
    }
    expect(buildCitedEvidencePrint(sample, [spending])?.body).not.toContain('Cálculo local:');
  });

  it('does not export absent evidence, a malformed scope or overlapping comparison dates', () => {
    expect(buildCitedEvidenceCsv(sample, ['spending', unavailable])).toBeNull();
    expect(buildCitedEvidenceCsv({ ...sample, currency: '===bad' }, [spending])).toBeNull();
    expect(buildCitedEvidenceCsv({ ...sample, coverage: { ...sample.coverage, nonTransferCount: -1 } }, [spending])).toBeNull();
    const overlapping = { ...sample, previousPeriod: sample.period };
    expect(buildCitedEvidenceCsv(overlapping, [trend])).toBeNull();
    expect(buildCitedEvidencePrint(overlapping, [trend])).toBeNull();
    const withoutComparisonCoverage = { ...sample };
    delete withoutComparisonCoverage.previousCoverage;
    expect(buildCitedEvidenceCsv(withoutComparisonCoverage, [trend])).toBeNull();
  });
});

describe('confirmed hybrid analysis CSV', () => {
  it('exports available calculations and omits unavailable rows and category IDs', () => {
    const report = buildLocalAnalysisCsv(sample, 'selected');
    expect(report?.rowCount).toBe(5);
    expect(report?.scope).toBe('Cuentas seleccionadas');
    expect(report?.csv).toContain('"ámbito de cuentas"');
    expect(report?.csv).toContain('"Cuentas seleccionadas"');
    const all = buildLocalAnalysisCsv(sample, 'all');
    expect(all?.scope).toBe('Todas las cuentas abiertas');
    expect(all?.csv).toContain('"Todas las cuentas abiertas"');
    expect(buildCitedEvidenceCsv(sample, [spending])?.csv).toContain('"Ámbito no indicado"');
    expect(report?.csv).toContain(spending);
    expect(report?.csv).toContain(trend);
    expect(report?.csv).toContain('"0,00";"EUR";"registrado"');
    expect(report?.csv).not.toContain(unavailable);
    expect(report?.csv).not.toContain('marker-local-id');
  });

  it('omits unsupported comparisons and produces no artifact without current coverage', () => {
    const partial = { ...sample, previousCoverage: { ...sample.previousCoverage, nonTransferCount: 0,
      unconvertedCount: 0, excludedTransferCount: 0 } };
    expect(buildLocalAnalysisCsv(partial, 'selected')?.csv).not.toContain(trend);
    const isolatedValue: Evidence = { ...partial, metrics: [
      { operation: 'trend', evidenceId: trend, unavailable: ['previous-no-observations'],
        observedTrendExpense: { period: 'current', expenseMinor: 12500 } },
    ] };
    expect(buildLocalAnalysisCsv(isolatedValue, 'selected')).toBeNull();
    expect(buildLocalAnalysisCsv({ ...sample, coverage: { nonTransferCount: 2, unconvertedCount: 1, excludedTransferCount: 1 } }, 'selected')).toBeNull();
    expect(buildLocalAnalysisCsv({ ...sample, metrics: sample.metrics.filter(metric => metric.unavailable) }, 'selected')).toBeNull();
  });
  it('does not export evidence with an absent or unrecognized scope', () => {
    expect(buildLocalAnalysisCsv(sample, undefined)).toBeNull();
    expect(buildLocalAnalysisCsv(sample, 'ámbito no indicado')).toBeNull();
  });

});
