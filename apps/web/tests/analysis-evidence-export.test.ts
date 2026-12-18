import { describe, expect, it } from 'vitest';
import { buildCitedEvidenceCsv, buildCitedEvidencePrint } from '../src/analysis-evidence-export.js';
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
    expect(report?.csv).toContain('"2026-12-01";"2026-12-14";"Sí";"2";"0";"1";"2026-11-01";"2026-11-14";"No";"1";"0";"0";"Sin verificar"');
    expect(report?.csv).not.toContain(categories);
    expect(report?.csv).not.toContain(unavailable);
  });

  it('keeps observed zero and serializes category labels as text', () => {
    const report = buildCitedEvidenceCsv(sample, [categories]);
    expect(report?.rowCount).toBe(1);
    expect(report?.csv).toContain('"\' =3+3";"0,00";"EUR";"registrado"');
    expect(report?.csv).not.toContain('2026-11-01');
    expect(report?.csv).not.toContain('marker-local-id');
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
    expect(printable?.body).toContain('Periodo anterior');
    expect(printable?.body).toContain('Cobertura sin verificar');
    expect(printable?.body).not.toContain('Casa <nuevo>');
    expect(printable?.body).not.toContain('marker-local-id');
    expect(printable?.body).not.toContain(spending);
    expect(printable?.body).not.toContain(unavailable);
    expect(buildCitedEvidencePrint(evidence, [unavailable])).toBeNull();
  });

  it('does not export absent evidence, a malformed scope or overlapping comparison dates', () => {
    expect(buildCitedEvidenceCsv(sample, ['spending', unavailable])).toBeNull();
    expect(buildCitedEvidenceCsv({ ...sample, currency: '===bad' }, [spending])).toBeNull();
    expect(buildCitedEvidenceCsv({ ...sample, coverage: { ...sample.coverage, nonTransferCount: -1 } }, [spending])).toBeNull();
    expect(buildCitedEvidenceCsv({ ...sample, previousPeriod: sample.period }, [trend])).toBeNull();
    const withoutComparisonCoverage = { ...sample };
    delete withoutComparisonCoverage.previousCoverage;
    expect(buildCitedEvidenceCsv(withoutComparisonCoverage, [trend])).toBeNull();
  });
});
