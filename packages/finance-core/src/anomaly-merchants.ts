import type { BudgetCategory } from './domain.js';
import type { FinancialFinding } from './intelligence.js';
import { createFinancialFinding } from './intelligence.js';
import type { FinancialAnomalyOptions } from './anomalies.js';
import { addDays, addSafe, priorityFor, relatedTransaction } from './anomaly-utils.js';
import type { EntrySignal } from './anomaly-utils.js';

const SMALL_CHARGE_MAX_MINOR = 1_000;
const SMALL_CHARGE_MIN_OCCURRENCES = 3;
const MAX_RELATED_TRANSACTIONS = 50;
const source = 'finance-core.buildFinancialAnomalyFindings';

export function addNewPayeeFindings(enabled: boolean, current: readonly EntrySignal[], historical: readonly EntrySignal[], findings: FinancialFinding[], categoryById: ReadonlyMap<string, BudgetCategory>, context: FinancialAnomalyOptions, historyStart: string): void {
  if (!enabled) return;
    const historicalPayees = new Set(historical
      .filter((signal) => !signal.entry.isSplitLine && signal.flow === 'expense' && signal.payee && signal.amountMinor > 0)
      .map((signal) => signal.payee));
    const candidates = new Map<string, EntrySignal>();
    for (const signal of current) {
      if (signal.entry.isSplitLine || signal.flow !== 'expense' || !signal.payee || signal.amountMinor <= 0) continue;
      const existing = candidates.get(signal.payee);
      if (!historicalPayees.has(signal.payee) && (!existing || signal.entry.date < existing.entry.date)) {
        candidates.set(signal.payee, signal);
      }
    }
    for (const [payee, signal] of candidates) {
      const priority = priorityFor(signal.amountMinor, 0);
      findings.push(createFinancialFinding({
        entityKey: 'new-payee:' + payee, type: 'financial-anomaly',
        title: 'Comercio nuevo para revisar: ' + payee,
        explanation: 'No hay cargos previos comparables de este comercio en el historial analizado. Puede ser una compra legítima, una descripción bancaria nueva o un cargo que convenga verificar; no confirma fraude.',
        period: { startDate: signal.entry.date, endDate: signal.entry.date }, accountScope: context.accountScope,
        currency: context.currency, confidence: 'candidate', priority: priority.priority,
        priorityReason: priority.reason + ' La prioridad ordena la revisión por importe, no mide la probabilidad de fraude.',
        impactMinor: signal.amountMinor,
        metrics: {
          anomalyKind: 'new-payee', transactionDate: signal.entry.date, observedMinor: signal.amountMinor,
          historicalComparableChargeCount: 0, historyStartDate: historyStart, historyEndDate: addDays(context.period.startDate, -1),
          matchingRule: 'normalized-payee-expense-not-seen-in-history',
        },
        evidence: [
          { label: 'Fecha del cargo observado', value: signal.entry.date, source, rule: 'Fecha del movimiento ya importado o sincronizado.' },
          { label: 'Importe observado', value: signal.amountMinor, source, rule: 'Importe absoluto del cargo en unidades menores de ' + context.currency + '.' },
          { label: 'Cargos históricos comparables', value: 0, source, rule: 'No hay cargos anteriores con el mismo comercio normalizado, cuenta incluida en el ámbito y divisa analizada.' },
          { label: 'Ventana de historial', value: historyStart + ' a ' + addDays(context.period.startDate, -1), source, rule: 'Solo se usa el historial disponible dentro de la ventana seleccionada; no hay consulta externa ni autorizaciones en tiempo real.' },
        ],
        relatedTransactions: [relatedTransaction(signal, categoryById, context.currency)],
        limitations: [
          'Un comercio desconocido para la persona no significa que sea fraudulento.',
          'El descriptor bancario puede cambiar, ser incompleto o diferir del nombre comercial.',
          'Un historial incompleto, una importación reciente o una ventana corta pueden invalidar la señal.',
          'Se excluyen transferencias, reembolsos, ingresos, líneas divididas y movimientos con divisa no comparable.',
          'La señal solo analiza movimientos ya importados o sincronizados; no vigila autorizaciones en tiempo real ni contacta al banco.',
        ],
        calculatedAt: context.calculatedAt, navigationTarget: '/movements',
      }));
    }
}

export function addRepeatedSmallChargeFindings(enabled: boolean, current: readonly EntrySignal[], findings: FinancialFinding[], categoryById: ReadonlyMap<string, BudgetCategory>, context: FinancialAnomalyOptions): void {
  if (!enabled) return;
    const groups = new Map<string, EntrySignal[]>();
    for (const signal of current) {
      if (signal.entry.isSplitLine || signal.flow !== 'expense' || !signal.payee ||
          signal.amountMinor <= 0 || signal.amountMinor > SMALL_CHARGE_MAX_MINOR) continue;
      const group = groups.get(signal.payee) ?? [];
      group.push(signal);
      groups.set(signal.payee, group);
    }
    for (const [payee, group] of groups) {
      const unique = [...new Map(group.map((signal) => [signal.entry.id, signal])).values()]
        .sort((left, right) => left.entry.date.localeCompare(right.entry.date) || left.entry.id.localeCompare(right.entry.id));
      if (unique.length < SMALL_CHARGE_MIN_OCCURRENCES) continue;
      const totalMinor = unique.reduce((total, signal) =>
        addSafe(total, signal.amountMinor, 'Repeated small charge aggregate'), 0);
      const first = unique[0]!;
      const label = first.entry.payeeLabel?.trim() || payee;
      const priority = priorityFor(totalMinor, 0);
      findings.push(createFinancialFinding({
        entityKey: 'repeated-small-charges:' + payee,
        type: 'financial-anomaly',
        title: 'Cargos pequeños repetidos para ' + label,
        explanation: 'Se observaron ' + unique.length + ' cargos de hasta ' + SMALL_CHARGE_MAX_MINOR +
          ' unidades menores cada uno en el periodo, por un total de ' + totalMinor +
          ' unidades menores de ' + context.currency + '. Pueden ser legítimos; el patrón solo invita a revisar el acumulado.',
        period: context.period,
        accountScope: context.accountScope,
        currency: context.currency,
        confidence: 'candidate',
        priority: priority.priority,
        priorityReason: priority.reason + ' La prioridad refleja el importe agregado, no una probabilidad de fraude.',
        impactMinor: totalMinor,
        metrics: {
          anomalyKind: 'repeated-small-charges',
          occurrenceCount: unique.length,
          maximumChargeMinor: SMALL_CHARGE_MAX_MINOR,
          repeatedTotalMinor: totalMinor,
          matchingRule: 'same-normalized-payee-small-expenses-in-selected-period',
        },
        evidence: [
          { label: 'Cargos pequeños coincidentes', value: unique.length, source, rule: 'Al menos ' + SMALL_CHARGE_MIN_OCCURRENCES + ' gastos del mismo beneficiario normalizado; se excluyen líneas divididas.' },
          { label: 'Límite por cargo', value: SMALL_CHARGE_MAX_MINOR, source, rule: 'Cada gasto debe ser de hasta ' + SMALL_CHARGE_MAX_MINOR + ' unidades menores de ' + context.currency + '.' },
          { label: 'Importe total observado', value: totalMinor, source, rule: 'Suma de los importes absolutos de los cargos coincidentes en el periodo.' },
        ],
        relatedTransactions: unique.slice(0, MAX_RELATED_TRANSACTIONS)
          .map((signal) => relatedTransaction(signal, categoryById, context.currency)),
        limitations: [
          'Los cargos repetidos pueden corresponder a compras, tarifas o servicios legítimos; no demuestran fraude.',
          'El umbral v1 agrupa al menos ' + SMALL_CHARGE_MIN_OCCURRENCES + ' cargos de hasta ' + SMALL_CHARGE_MAX_MINOR + ' unidades menores por beneficiario normalizado.',
          'No se incluyen reembolsos, ingresos, transferencias, líneas divididas ni divisas no comparables.',
          'La regla examina movimientos ya importados o sincronizados, no autorizaciones bancarias en tiempo real.',
          ...(unique.length > MAX_RELATED_TRANSACTIONS ? ['Se muestran como máximo ' + MAX_RELATED_TRANSACTIONS + ' operaciones coincidentes.'] : []),
        ],
        calculatedAt: context.calculatedAt,
        navigationTarget: '/movements',
      }));
    }
}
