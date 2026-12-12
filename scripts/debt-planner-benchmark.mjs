import { createHash } from 'node:crypto';
import { cpus } from 'node:os';
import { performance } from 'node:perf_hooks';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_PORTFOLIO_SIZE = 50;
const MAX_HORIZON_MONTHS = 600;
const STRATEGIES = ['snowball', 'avalanche', 'hybrid'];

export function parsePositiveInteger(raw, name, fallback, minimum, maximum) {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new RangeError(name + ' must be an integer between ' + minimum + ' and ' + maximum + '.');
  }
  return value;
}

export function parseBenchmarkArgs(args, environment = process.env) {
  const unknown = args.filter((argument) => argument !== '--smoke');
  if (unknown.length > 0) throw new RangeError('Unsupported benchmark argument: ' + unknown[0] + '.');
  const smokeMode = args.includes('--smoke');
  const repeats = smokeMode
    ? 1
    : parsePositiveInteger(environment.DEBT_BENCHMARK_REPEATS, 'DEBT_BENCHMARK_REPEATS', 3, 1, 10);
  return { smokeMode, repeats };
}

/**
 * Builds deterministic, synthetic inputs only. The limits intentionally match
 * the public limits of finance-core's debt amortization engine.
 */
export function createSyntheticDebtInput(debtCount, horizonMonths, profile = 'standard') {
  if (!Number.isSafeInteger(debtCount) || debtCount < 1 || debtCount > MAX_PORTFOLIO_SIZE) {
    throw new RangeError('debtCount must be an integer from 1 to ' + MAX_PORTFOLIO_SIZE + '.');
  }
  if (!Number.isSafeInteger(horizonMonths) || horizonMonths < 1 || horizonMonths > MAX_HORIZON_MONTHS) {
    throw new RangeError('horizonMonths must be an integer from 1 to ' + MAX_HORIZON_MONTHS + '.');
  }
  if (profile !== 'standard' && profile !== 'long-horizon') {
    throw new RangeError('profile must be standard or long-horizon.');
  }

  const debts = Array.from({ length: debtCount }, (_, index) => {
    const balanceMinor = 250_000 + index * 25_000;
    return {
      id: 'synthetic-debt-' + String(index + 1).padStart(3, '0'),
      name: 'Synthetic debt ' + String(index + 1).padStart(3, '0'),
      currency: 'EUR',
      balanceMinor,
      annualAprBps: 350 + (index * 137) % 2_500,
      minimumPaymentMinor: profile === 'long-horizon'
        ? 1
        : Math.max(100, Math.ceil(balanceMinor / 120)),
    };
  });

  return {
    debts,
    currency: 'EUR',
    startMonth: '2027-01',
    monthlyExtraMinor: profile === 'long-horizon' ? 0 : debtCount * 1_000,
    horizonMonths,
  };
}

export function summarizeSamples(samples) {
  if (!Array.isArray(samples) || samples.length === 0 ||
      samples.some((sample) => !Number.isFinite(sample) || sample < 0)) {
    throw new RangeError('samples must contain one or more finite, non-negative durations.');
  }
  const sorted = [...samples].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const medianMs = sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
  const p95Index = Math.max(0, Math.ceil(sorted.length * 0.95) - 1);
  const rounded = (value) => Number(value.toFixed(3));
  return {
    sampleCount: sorted.length,
    medianMs: rounded(medianMs),
    p95Ms: rounded(sorted[p95Index]),
    minMs: rounded(sorted[0]),
    maxMs: rounded(sorted[sorted.length - 1]),
  };
}

export function fingerprintScenario(scenario) {
  return createHash('sha256').update(JSON.stringify(scenario)).digest('hex');
}

function measureScenario(simulate, repeats) {
  const expectedFingerprint = fingerprintScenario(simulate());
  const durations = [];
  let representative;
  for (let iteration = 0; iteration < repeats; iteration += 1) {
    const startedAt = performance.now();
    const result = simulate();
    durations.push(performance.now() - startedAt);
    if (fingerprintScenario(result) !== expectedFingerprint) {
      throw new Error('Non-deterministic result detected during debt planner benchmark.');
    }
    representative = result;
  }
  return {
    status: representative.status,
    monthsSimulated: representative.monthsSimulated,
    totalInterestMinor: representative.totalInterestAccruedMinor,
    totalPaidMinor: representative.totalPaidMinor,
    checksum: expectedFingerprint,
    ...summarizeSamples(durations),
  };
}

function createScenarioMatrix(portfolioSizes, horizons, profiles) {
  return profiles.flatMap((profile) => portfolioSizes.flatMap((debtCount) =>
    horizons.map((horizonMonths) => ({ profile, debtCount, horizonMonths }))));
}

export async function runDebtPlannerBenchmark({ smokeMode = false, repeats = 3 } = {}) {
  if (!Number.isSafeInteger(repeats) || repeats < 1 || repeats > 10) {
    throw new RangeError('repeats must be an integer from 1 to 10.');
  }
  const { simulateDebtRepayment } = await import('../packages/finance-core/dist/debt-amortization.js');
  const portfolioSizes = smokeMode ? [1, 5] : [1, 10, 25, MAX_PORTFOLIO_SIZE];
  const horizons = smokeMode ? [12, 36] : [12, 120, MAX_HORIZON_MONTHS];
  const profiles = smokeMode ? ['standard'] : ['standard', 'long-horizon'];
  const matrix = createScenarioMatrix(portfolioSizes, horizons, profiles);
  const scenarios = [];

  for (const { profile, debtCount, horizonMonths } of matrix) {
    const input = createSyntheticDebtInput(debtCount, horizonMonths, profile);
    for (const strategy of STRATEGIES) {
      const hybridFirstDebtId = strategy === 'hybrid' ? input.debts[0].id : undefined;
      const simulate = () => simulateDebtRepayment(input, strategy, hybridFirstDebtId);
      scenarios.push({
        profile,
        debtCount,
        horizonMonths,
        strategy,
        ...measureScenario(simulate, repeats),
      });
    }
  }

  const cpu = cpus()[0];
  return {
    benchmark: 'personal-budget-debt-planner',
    version: 1,
    environment: {
      node: process.version,
      platform: process.platform,
      architecture: process.arch,
      logicalCpuCount: cpus().length,
      cpuModel: cpu?.model ?? 'unknown',
    },
    repeats,
    scenarioCount: scenarios.length,
    scenarios,
  };
}

async function main() {
  const { smokeMode, repeats } = parseBenchmarkArgs(process.argv.slice(2));
  const report = await runDebtPlannerBenchmark({ smokeMode, repeats });
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
}

const isDirectExecution = process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isDirectExecution) {
  main().catch((error) => {
    process.stderr.write('Debt planner benchmark failed: ' + error.message + '\n');
    process.exitCode = 1;
  });
}
