import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createSyntheticDebtInput,
  fingerprintScenario,
  parseBenchmarkArgs,
  parsePositiveInteger,
  summarizeSamples,
} from './debt-planner-benchmark.mjs';

test('builds deterministic synthetic debt portfolios within engine limits', () => {
  const first = createSyntheticDebtInput(3, 120);
  const second = createSyntheticDebtInput(3, 120);
  assert.deepEqual(first, second);
  assert.equal(first.debts.length, 3);
  assert.equal(first.currency, 'EUR');
  assert.equal(first.startMonth, '2027-01');
  assert.equal(new Set(first.debts.map((debt) => debt.id)).size, 3);
  assert.ok(first.debts.every((debt) => debt.id.startsWith('synthetic-debt-')));
  assert.ok(first.debts.every((debt) => debt.currency === 'EUR'));
});

test('generates a long-horizon stress profile with a one-minor-unit minimum', () => {
  const input = createSyntheticDebtInput(50, 600, 'long-horizon');
  assert.equal(input.debts.length, 50);
  assert.equal(input.horizonMonths, 600);
  assert.equal(input.monthlyExtraMinor, 0);
  assert.ok(input.debts.every((debt) => debt.minimumPaymentMinor === 1));
});

test('rejects invalid portfolio sizes, horizons and profiles', () => {
  assert.throws(() => createSyntheticDebtInput(0, 12), /debtCount/u);
  assert.throws(() => createSyntheticDebtInput(51, 12), /debtCount/u);
  assert.throws(() => createSyntheticDebtInput(1, 0), /horizonMonths/u);
  assert.throws(() => createSyntheticDebtInput(1, 601), /horizonMonths/u);
  assert.throws(() => createSyntheticDebtInput(1, 12, 'unknown'), /profile/u);
});

test('parses smoke mode and bounds configured repetitions', () => {
  assert.deepEqual(parseBenchmarkArgs(['--smoke']), { smokeMode: true, repeats: 1 });
  assert.deepEqual(parseBenchmarkArgs([], { DEBT_BENCHMARK_REPEATS: '5' }), {
    smokeMode: false,
    repeats: 5,
  });
  assert.throws(() => parseBenchmarkArgs(['--unknown']), /Unsupported benchmark argument/u);
  assert.throws(() => parseBenchmarkArgs([], { DEBT_BENCHMARK_REPEATS: '0' }), /between 1 and 10/u);
  assert.equal(parsePositiveInteger(undefined, 'REPEATS', 3, 1, 10), 3);
  assert.throws(() => parsePositiveInteger('1.5', 'REPEATS', 3, 1, 10), /between 1 and 10/u);
});

test('summarizes benchmark durations using median and nearest-rank p95', () => {
  assert.deepEqual(summarizeSamples([8, 2, 4, 10]), {
    sampleCount: 4,
    medianMs: 6,
    p95Ms: 10,
    minMs: 2,
    maxMs: 10,
  });
  assert.throws(() => summarizeSamples([]), /one or more/u);
  assert.throws(() => summarizeSamples([1, Number.NaN]), /finite/u);
});

test('fingerprints the complete deterministic simulation result', () => {
  const scenario = { status: 'paid_off', monthsSimulated: 12, schedule: [{ month: '2027-01', paid: 100 }] };
  assert.equal(fingerprintScenario(scenario), fingerprintScenario(structuredClone(scenario)));
  assert.notEqual(fingerprintScenario(scenario), fingerprintScenario({ ...scenario, monthsSimulated: 13 }));
});
