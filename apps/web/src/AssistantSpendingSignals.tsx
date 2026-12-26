import { expenseScopeKey, matchesSmallExpenses, smallExpenseMoney } from './small-expense-display.js';
import { useEffect, useRef, useState } from 'react';
import { sameSpendingAccounts, type SpendingPeriod, type SpendingSummary } from './assistant-spending.js';
import { formatCivilDate, isCivilDate } from './finance-format.js';
import { smallExpensesLink } from './summary-expenses-link.js';

type Scope = SpendingSummary['accountScope'];
type Group = {
  accountId: string; categoryName: string; currencyCode: string; occurrenceCount: number;
  firstDate: string; lastDate: string; netObservedAmountMinor: number; recurrence: object | null;
};
type Finding = {
  type: string; title: string; period: SpendingPeriod; accountScope: Scope;
  currency: string; reviewStatus: string; explanation: string; limitations: string[];
};
type Small = { accountScope: Scope; data: { period: SpendingPeriod; groups: Group[]; thresholdMajor: number; truncatedGroupCount: number } };
type Findings = { data: { accountScope: Scope; period: SpendingPeriod; currency: string; findings: Finding[];
  pagination: { total: number }; warnings: string[] } };

function matches(summary: SpendingSummary, period: SpendingPeriod, accountScope: Scope) {
  return summary.startDate === period.startDate && summary.endDate === period.endDate &&
    sameSpendingAccounts(summary, { accountScope });
}

function within(summary: SpendingSummary, start: string, end: string) {
  return isCivilDate(start) && isCivilDate(end) && summary.startDate <= start && start <= end && end <= summary.endDate;
}

async function smallCharges(summary: SpendingSummary, query: string, signal: AbortSignal) {
  const response = await fetch('/api/v1/insights/small-expenses?' + query + '&thresholdMajor=5', { signal });
  if (!response.ok) throw Error();
  const { data, accountScope } = await response.json() as Small;
  if (!matchesSmallExpenses(summary, expenseScopeKey(summary.accountScope.accountIds), accountScope, data) ||
      !summary.accountScope.accountIds.length ||
      !Number.isSafeInteger(data.truncatedGroupCount) || data.truncatedGroupCount < 0 ||
      data.groups.some(group => !Number.isSafeInteger(group.netObservedAmountMinor) ||
        !Number.isSafeInteger(group.occurrenceCount) || group.occurrenceCount <= 0 ||
        typeof group.categoryName !== 'string' || !/^[A-Z]{3}$/u.test(group.currencyCode))) throw Error();
  return { groups: data.groups.slice(0, 3), more: data.groups.length > 3 || data.truncatedGroupCount > 0 };
}

async function anomalies(summary: SpendingSummary, query: string, signal: AbortSignal) {
  const response = await fetch('/api/v1/intelligence/findings?' + query +
    '&reviewStatus=new&findingType=financial-anomaly&limit=3', { signal });
  if (!response.ok) throw Error();
  const { data } = await response.json() as Findings;
  if (!matches(summary, data.period, data.accountScope) || data.currency !== summary.currency ||
      !Array.isArray(data.findings) || data.findings.length > 3 || !Array.isArray(data.warnings) ||
      !Number.isSafeInteger(data.pagination.total) || data.pagination.total < data.findings.length ||
      data.findings.some(item => item.type !== 'financial-anomaly' || item.reviewStatus !== 'new' ||
        !sameSpendingAccounts(summary, item) || item.currency !== summary.currency ||
        !within(summary, item.period.startDate, item.period.endDate) || typeof item.title !== 'string' ||
        typeof item.explanation !== 'string' || !Array.isArray(item.limitations) ||
        item.limitations.some(note => typeof note !== 'string'))) throw Error();
  return { items: data.findings, more: data.pagination.total > data.findings.length, warnings: data.warnings.length };
}

type Signals = {
  small: Awaited<ReturnType<typeof smallCharges>> | null;
  anomalies: Awaited<ReturnType<typeof anomalies>> | null;
};

export function AssistantSpendingSignals({ summary }: { summary: SpendingSummary }) {
  const [results, setResults] = useState<Signals | null>(null);
  const [busy, setBusy] = useState(false);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function load() {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setResults(null);
    setBusy(true);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
    const query = new URLSearchParams({ startDate: summary.startDate, endDate: summary.endDate }).toString();
    const [small, findings] = await Promise.all([
      smallCharges(summary, query, signal).catch(() => null), anomalies(summary, query, signal).catch(() => null),
    ]);
    if (controller.signal.aborted) return;
    setResults({ small, anomalies: findings });
    setBusy(false);
  }

  return <div>
    <button ref={reviewButton} className="button secondary" type="button" aria-disabled={busy} onClick={() => {
      if (!busy) void load();
    }}>
      {busy ? 'Buscando señales…' : 'Revisar pequeños cargos y anomalías'}
    </button>
    {busy && <button className="button secondary" type="button" onClick={() => {
      active.current?.abort();
      setBusy(false);
      reviewButton.current?.focus();
    }}>Cancelar revisión</button>}
    {results && <section aria-label="Señales del mes elegido">
      <p>{summary.accountScope.label} · {formatCivilDate(summary.startDate)} a {formatCivilDate(summary.endDate)}</p>
      <h5>Cargos de hasta 5 unidades de su divisa original</h5>
      {!results.small ? <p>No se pudo verificar el desglose de pequeños cargos.</p> : <>
        {results.small.groups.length === 0 && <p>Sin grupos de pequeños cargos detectados.</p>}
        <ul>{results.small.groups.map((group, i) => <li key={i}>
          {group.categoryName} · {group.occurrenceCount} cargos · neto observado {smallExpenseMoney(group.netObservedAmountMinor, group.currencyCode)}
          {group.recurrence && ' · posible recurrencia'}
        </li>)}</ul>
        {results.small.more && <p>Se muestra una selección de los grupos.</p>}
        <a href={smallExpensesLink(summary.startDate, summary.endDate)}>Ver el desglose del periodo</a>
      </>}
      <h5>Anomalías pendientes de revisión</h5>
      {!results.anomalies ? <p>No se pudieron verificar las anomalías de este periodo.</p> : <>
        {results.anomalies.items.length === 0 && <p>Sin anomalías nuevas en los datos analizados.</p>}
        {results.anomalies.items.map((item, i) => <details key={i}>
          <summary>{item.title}</summary>
          <p>{formatCivilDate(item.period.startDate)} a {formatCivilDate(item.period.endDate)} · {item.currency}</p>
          <p>{item.explanation}</p>
          {item.limitations.map((note, j) => <p key={j}>{note}</p>)}
        </details>)}
        {results.anomalies.more && <p>Solo se muestran las tres primeras señales.</p>}
        {results.anomalies.warnings > 0 && <p>El análisis tiene avisos de cobertura. Revisa los hallazgos antes de decidir.</p>}
      </>}
      <p>Una operación puede aparecer en ambos análisis. Evita sumar las cifras. Los patrones no confirman un error ni un gasto prescindible.</p>
    </section>}
  </div>;
}
