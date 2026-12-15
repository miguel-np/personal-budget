import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { registerDebtPlannerRoutes } from '../src/debt-planner-routes.js';

const directories: string[] = [];
const applications: FastifyInstance[] = [];

async function createApp(dataDirectory: string): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  await registerDebtPlannerRoutes(app, {
    dataDirectory: () => dataDirectory,
    sanitizedErrorResponse: (error) => ({
      statusCode: error instanceof Error ? 400 : 500,
      body: { error: { code: 'INVALID_REQUEST', message: error instanceof Error ? error.message : 'Request failed.' } },
    }),
  });
  applications.push(app);
  return app;
}

function debt(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Tarjeta sintética',
    currency: 'EUR',
    balanceMinor: 10_000,
    annualAprBps: 1_200,
    minimumPaymentMinor: 1_000,
    ...overrides,
  };
}

afterEach(async () => {
  await Promise.all(applications.splice(0).map((app) => app.close()));
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('debt planner API and versioned local storage', () => {
  it('migrates version-one planning data without losing goals or commitments on the first write', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-debt-migration-'));
    directories.push(directory);
    const timestamp = '2026-12-01T10:00:00.000Z';
    const scope = { mode: 'all', accountIds: [] };
    const legacy = {
      version: 1,
      goals: [{
        id: '00000000-0000-4000-8000-000000000101',
        name: 'Fondo sintético',
        targetAmountMinor: 100_000,
        initialAmountMinor: 10_000,
        monthlyContributionMinor: 5_000,
        targetDate: '2027-12-31',
        monthlyIncomeMinor: null,
        monthlyExpenseMinor: null,
        currency: 'EUR',
        scope,
        status: 'active',
        createdAt: timestamp,
        updatedAt: timestamp,
      }],
      commitments: [{
        id: '00000000-0000-4000-8000-000000000102',
        title: 'Factura sintética',
        amountMinor: 2_500,
        date: '2027-01-15',
        direction: 'expense',
        frequency: 'monthly',
        notes: 'Fixture',
        currency: 'EUR',
        scope,
        status: 'active',
        createdAt: timestamp,
        updatedAt: timestamp,
      }],
    };
    await writeFile(join(directory, 'planning-data.json'), JSON.stringify(legacy), { mode: 0o600 });
    const app = await createApp(directory);

    const read = await app.inject({ method: 'GET', url: '/api/v1/planning/debts' });
    expect(read.statusCode).toBe(200);
    expect(read.json().data.debts).toEqual([]);

    const created = await app.inject({ method: 'POST', url: '/api/v1/planning/debts', payload: debt() });
    expect(created.statusCode).toBe(201);
    expect(created.json().data).toMatchObject({
      name: 'Tarjeta sintética', currency: 'EUR', balanceMinor: 10_000,
      annualAprBps: 1_200, minimumPaymentMinor: 1_000, status: 'active',
    });

    const stored = JSON.parse(await readFile(join(directory, 'planning-data.json'), 'utf8')) as Record<string, unknown>;
    expect(stored).toMatchObject({ version: 4 });
    expect(stored.goals).toEqual(legacy.goals);
    expect(stored.commitments).toEqual(legacy.commitments);
    expect(stored.debts).toHaveLength(1);
  });

  it('migrates version-two debts without losing records and defaults their APR schedules', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-debt-v2-migration-'));
    directories.push(directory);
    const timestamp = '2026-12-01T10:00:00.000Z';
    const legacy = {
      version: 2,
      goals: [{
        id: '00000000-0000-4000-8000-000000000202',
        name: 'Meta sintética conservada',
        targetAmountMinor: 80_000,
        initialAmountMinor: 5_000,
        monthlyContributionMinor: 2_000,
        targetDate: '2027-10-31',
        monthlyIncomeMinor: null,
        monthlyExpenseMinor: null,
        currency: 'EUR',
        scope: { mode: 'all', accountIds: [] },
        status: 'active',
        createdAt: timestamp,
        updatedAt: timestamp,
      }],
      commitments: [{
        id: '00000000-0000-4000-8000-000000000203',
        title: 'Pago sintético conservado',
        amountMinor: 1_500,
        date: '2027-02-15',
        direction: 'expense',
        frequency: 'monthly',
        notes: 'Migración de prueba',
        currency: 'EUR',
        scope: { mode: 'all', accountIds: [] },
        status: 'active',
        createdAt: timestamp,
        updatedAt: timestamp,
      }],
      debts: [{
        id: '00000000-0000-4000-8000-000000000201',
        ...debt(),
        status: 'active',
        createdAt: timestamp,
        updatedAt: timestamp,
      }],
    };
    await writeFile(join(directory, 'planning-data.json'), JSON.stringify(legacy), { mode: 0o600 });
    const app = await createApp(directory);

    const listed = await app.inject({ method: 'GET', url: '/api/v1/planning/debts' });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().data.debts).toHaveLength(1);
    expect(listed.json().data.debts[0]).toMatchObject({
      id: legacy.debts[0]!.id,
      annualAprBps: 1_200,
      rateChanges: [],
    });

    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/planning/debts',
      payload: debt({ name: 'Nueva deuda sintética' }),
    });
    expect(created.statusCode).toBe(201);

    const stored = JSON.parse(await readFile(join(directory, 'planning-data.json'), 'utf8')) as Record<string, unknown>;
    expect(stored.version).toBe(4);
    expect(stored.goals).toEqual(legacy.goals);
    expect(stored.commitments).toEqual(legacy.commitments);
    expect(stored.debts).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: legacy.debts[0]!.id, rateChanges: [] }),
      expect.objectContaining({ name: 'Nueva deuda sintética', rateChanges: [] }),
    ]));
  });

  it('rejects invalid names, currencies, amounts, APR values and unsafe integers', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-debt-validation-'));
    directories.push(directory);
    const app = await createApp(directory);
    const invalid = [
      debt({ name: '  ' }),
      debt({ currency: 'EURO' }),
      debt({ balanceMinor: -1 }),
      debt({ balanceMinor: Number.MAX_SAFE_INTEGER + 1 }),
      debt({ annualAprBps: -1 }),
      debt({ annualAprBps: 100_001 }),
      debt({ minimumPaymentMinor: -1 }),
      debt({ rateChanges: [{ effectiveMonth: '2027-13', annualAprBps: 1_500 }] }),
      debt({ rateChanges: [{ effectiveMonth: '2027-02', annualAprBps: 1_500 }, { effectiveMonth: '2027-01', annualAprBps: 1_800 }] }),
      debt({ rateChanges: [{ effectiveMonth: '2027-02', annualAprBps: 1_500 }, { effectiveMonth: '2027-02', annualAprBps: 1_800 }] }),
      debt({ rateChanges: Array.from({ length: 601 }, () => ({ effectiveMonth: '2027-01', annualAprBps: 1_200 })) }),
    ];
    for (const payload of invalid) {
      const response = await app.inject({ method: 'POST', url: '/api/v1/planning/debts', payload });
      expect(response.statusCode).toBe(400);
    }
    const listed = await app.inject({ method: 'GET', url: '/api/v1/planning/debts' });
    expect(listed.json().data.debts).toEqual([]);
  });

  it('reads legacy v3 APR and archived status, then preserves stable IDs on v4 writes', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-debt-v3-'));
    directories.push(directory);
    const app = await createApp(directory);
    const id = '00000000-0000-4000-8000-000000000010';
    const timestamp = '2026-12-01T10:00:00.000Z';
    const rateChanges = [{ effectiveMonth: '2027-01', annualAprBps: 2_400 }];
    await writeFile(join(directory, 'planning-data.json'), JSON.stringify({
      version: 3, goals: [], commitments: [],
      debts: [{ ...debt({ rateChanges }), id, status: 'archived', createdAt: timestamp, updatedAt: timestamp }],
    }));
    const listed = await app.inject({ method: 'GET', url: '/api/v1/planning/debts' });
    expect(listed.json().data.debts[0]).toMatchObject({ rateChanges, status: 'archived', capitalizedFees: [] });
    const fee = { id: '00000000-0000-4000-8000-000000000011', effectiveMonth: '2027-01', amountMinor: 500 };
    const updated = await app.inject({ method: 'PUT', url: '/api/v1/planning/debts/' + id, payload: debt({ rateChanges, capitalizedFees: [fee] }) });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().data).toMatchObject({ id, status: 'archived', rateChanges, capitalizedFees: [fee] });
    const stored = JSON.parse(await readFile(join(directory, 'planning-data.json'), 'utf8'));
    expect(stored).toMatchObject({ version: 4, debts: [{ id, capitalizedFees: [fee] }] });
    const duplicate = await app.inject({ method: 'PUT', url: '/api/v1/planning/debts/' + id, payload: debt({ capitalizedFees: [fee, fee] }) });
    expect(duplicate.statusCode).toBe(400);
  });

  it('persists exactly 600 distinct same-month fees and rejects invalid replacements without losing them', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-debt-fee-limit-'));
    directories.push(directory);
    const app = await createApp(directory);
    const url = '/api/v1/planning/debts';
    const fees = Array.from({ length: 601 }, (_, index) => ({
      id: '00000000-0000-4000-8000-' + String(index + 1).padStart(12, '0'),
      effectiveMonth: '2027-01', amountMinor: index + 1,
    }));
    const saved = fees.slice(0, 600);
    const created = await app.inject({ method: 'POST', url, payload: debt({ capitalizedFees: saved }) });
    expect(created.statusCode).toBe(201);
    const id = created.json().data.id as string;
    const invalid = [
      fees,
      [{ ...fees[0]!, effectiveMonth: '2027-13' }],
      [{ ...fees[0]!, amountMinor: 0 }],
      [{ ...fees[0]!, amountMinor: 1.5 }],
      [{ ...fees[0]!, description: 'a'.repeat(161) }],
    ];
    for (const capitalizedFees of invalid) {
      const updated = await app.inject({ method: 'PUT', url: url + '/' + id, payload: debt({ capitalizedFees }) });
      expect(updated.statusCode).toBe(400);
    }
    const listed = await app.inject({ method: 'GET', url });
    expect(listed.json().data.debts[0].capitalizedFees).toEqual(saved);
  });

  it('supports editing and archiving a debt without deleting its record', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-debt-crud-'));
    directories.push(directory);
    const app = await createApp(directory);
    const created = await app.inject({ method: 'POST', url: '/api/v1/planning/debts', payload: debt() });
    const id = created.json().data.id as string;

    const updated = await app.inject({
      method: 'PUT', url: '/api/v1/planning/debts/' + id,
      payload: debt({
        name: 'Tarjeta revisada', balanceMinor: 8_000,
        rateChanges: [{ effectiveMonth: '2027-04', annualAprBps: 2_400 }],
      }),
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().data).toMatchObject({
      id, name: 'Tarjeta revisada', balanceMinor: 8_000,
      rateChanges: [{ effectiveMonth: '2027-04', annualAprBps: 2_400 }],
    });

    const archived = await app.inject({
      method: 'PATCH', url: '/api/v1/planning/debts/' + id + '/status',
      payload: { status: 'archived' },
    });
    expect(archived.statusCode).toBe(200);
    expect(archived.json().data.status).toBe('archived');

    const listed = await app.inject({ method: 'GET', url: '/api/v1/planning/debts' });
    expect(listed.json().data.debts).toHaveLength(1);
    expect(listed.json().data.debts[0]).toMatchObject({ id, status: 'archived' });
    const simulation = await app.inject({
      method: 'POST', url: '/api/v1/planning/debts/simulate',
      payload: { currency: 'EUR', monthlyExtraMinor: 0, startMonth: '2026-12', horizonMonths: 12, hybridFirstDebtId: null },
    });
    expect(simulation.statusCode).toBe(409);
  });

  it('simulates one currency only, exposes all strategies and requires an explicit hybrid priority', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-debt-simulate-'));
    directories.push(directory);
    const app = await createApp(directory);
    const eur = await app.inject({
      method: 'POST', url: '/api/v1/planning/debts',
      payload: debt({ rateChanges: [{ effectiveMonth: '2026-12', annualAprBps: 2_400 }] }),
    });
    const eurId = eur.json().data.id as string;
    await app.inject({ method: 'POST', url: '/api/v1/planning/debts', payload: debt({ name: 'Saldo USD', currency: 'USD' }) });
    const archived = await app.inject({ method: 'POST', url: '/api/v1/planning/debts', payload: debt({ name: 'Archivada' }) });
    await app.inject({
      method: 'PATCH', url: '/api/v1/planning/debts/' + archived.json().data.id + '/status',
      payload: { status: 'archived' },
    });

    const response = await app.inject({
      method: 'POST', url: '/api/v1/planning/debts/simulate',
      payload: { currency: 'EUR', monthlyExtraMinor: 500, startMonth: '2026-12', horizonMonths: 120, hybridFirstDebtId: eurId },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.debts).toHaveLength(1);
    expect(response.json().data.debts[0].currency).toBe('EUR');
    expect(response.json().data.snowball.strategy).toBe('snowball');
    expect(response.json().data.avalanche.strategy).toBe('avalanche');
    expect(response.json().data.hybrid.strategy).toBe('hybrid');
    expect(response.json().data.hybrid.priorityOrder[0]).toBe(eurId);
    expect(response.json().data.snowball.monthlySchedule[0].totalPaidMinor).toBeGreaterThan(0);
    expect(response.json().data.snowball.monthlySchedule[0].appliedAprByDebt[0]).toMatchObject({ debtId: eurId, annualAprBps: 2_400 });

    const withoutHybrid = await app.inject({
      method: 'POST', url: '/api/v1/planning/debts/simulate',
      payload: { currency: 'EUR', monthlyExtraMinor: 500, startMonth: '2026-12', horizonMonths: 120, hybridFirstDebtId: null },
    });
    expect(withoutHybrid.json().data.hybrid).toBeNull();
  });
});
