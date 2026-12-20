import { formatCivilDate, formatMoney, isCivilDate } from './finance-format.js';

export interface CashFlowEvent { id: string; date: string; amountMinor: number; source: 'actual_transaction' | 'manual_commitment' | 'confirmed_recurring' | 'recurring_candidate' | 'scenario'; label: string; clearedStatus?: 'cleared' | 'pending' | 'unknown'; isTransfer?: boolean; }

type KnownSource = 'actual_transaction' | 'manual_commitment' | 'confirmed_recurring';
interface KnownProjection {
  asOfDate: string;
  endDate: string;
  currency: string;
  actualEvents: readonly CashFlowEvent[];
  manualEvents: readonly CashFlowEvent[];
  confirmedRecurringEvents?: readonly CashFlowEvent[];
  scenarioEvents: readonly CashFlowEvent[];
  possibleDuplicateCommitments: readonly string[];
  projection: {
    asOfDate: string;
    startDate: string;
    endDate: string;
    sourceTotals: Record<string, { eventCount: number }>;
    timeline: readonly { date: string; eventIds: readonly string[] }[];
  };
}

function isKnownCashEvent(event: CashFlowEvent, source: KnownSource): boolean {
  if (event.source !== source || typeof event.id !== 'string' || typeof event.label !== 'string' ||
      !event.id.trim() || !event.label.trim() || !Number.isSafeInteger(event.amountMinor) ||
      event.amountMinor === 0 || !isCivilDate(event.date)) return false;
  return event.isTransfer === false || (source !== 'actual_transaction' && event.isTransfer === undefined);
}

function upcomingEvents(result: KnownProjection): CashFlowEvent[] {
  const { asOfDate, endDate, projection } = result;
  if (!isCivilDate(asOfDate) || !isCivilDate(endDate) || endDate < asOfDate ||
      projection.asOfDate !== asOfDate || projection.startDate !== asOfDate || projection.endDate !== endDate ||
      result.scenarioEvents.length > 0 || (projection.sourceTotals.scenario?.eventCount ?? 0) > 0 ||
      (projection.sourceTotals.recurring_candidate?.eventCount ?? 0) > 0 ||
      result.possibleDuplicateCommitments.length > 0) return [];

  const included = new Map(projection.timeline.map((day) => [day.date, new Set(day.eventIds)]));
  return [
    ...(result.actualEvents ?? []).filter((event) => isKnownCashEvent(event, 'actual_transaction')),
    ...(result.manualEvents ?? []).filter((event) => isKnownCashEvent(event, 'manual_commitment')),
    ...(result.confirmedRecurringEvents ?? []).filter((event) => isKnownCashEvent(event, 'confirmed_recurring')),
  ].filter((event) => event.date >= asOfDate && event.date <= endDate && included.get(event.date)?.has(event.id))
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
    .slice(0, 3);
}

function provenance(event: CashFlowEvent): string {
  if (event.source === 'manual_commitment') return 'Compromiso anotado';
  if (event.source === 'confirmed_recurring') return 'Compromiso periódico';
  if (event.clearedStatus === 'cleared') return 'Movimiento registrado, conciliado';
  return event.clearedStatus === 'pending' ? 'Movimiento registrado, pendiente' : 'Movimiento registrado';
}

export function CashFlowUpcoming({ result }: { readonly result: KnownProjection | null }) {
  if (!result) return null;
  const events = upcomingEvents(result);
  if (!events.length) return null;

  return (
    <details className="cash-flow-upcoming">
      <summary>Próximos cobros y pagos</summary>
      <p className="cash-flow-upcoming-note">Los primeros incluidos en este cálculo.</p>
      <ol role="list">
        {events.map((event) => (
          <li key={event.id}>
            <div><strong>{event.label}</strong><strong>{formatMoney(event.amountMinor, result.currency)}</strong></div>
            <p><time dateTime={event.date}>{formatCivilDate(event.date)}</time> · {event.amountMinor < 0 ? 'Pago' : 'Cobro'} · {provenance(event)}</p>
          </li>
        ))}
      </ol>
    </details>
  );
}
