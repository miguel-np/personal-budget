import { useEffect, useRef, useState, type FormEvent } from 'react';
import { EmptyState, FeedbackMessage, LoadingState } from './AsyncStates.js';
import { formatCivilDate, formatMoney } from './finance-format.js';

type Option = { id: string; name: string; isIncome: boolean };
type Comparison = 'month' | 'twelve-months';
type Unavailable = 'incomplete-month' | 'missing-local' | 'missing-source' | 'stale-source';
interface Compared {
  status: 'ready';
  category: string;
  month: string;
  previousMonth: string;
  comparison?: Comparison;
  previousStartMonth?: string;
  currentStartMonth?: string;
  scopeLabel: string;
  previousExpenseMinor: number;
  currentExpenseMinor: number;
  previousIndex: number;
  currentIndex: number;
  nominalPercent: number;
  indexPercent: number;
  adjustedPercent: number;
  downloadedAt: string;
  checkedAt: string;
  series: {
    agency: string; table: string; seriesCode: string; indexBase: number;
    officialTableUrl: string; methodologyUrl: string; attribution: string; reuseTermsUrl: string;
  };
}
type Outcome = Compared | { status: Unavailable };
const unavailable: Record<Unavailable, string> = {
  'incomplete-month': 'Selecciona un mes natural ya cerrado.',
  'missing-local': 'No consta gasto neto positivo en euros en ambos meses, o faltan cuentas o movimientos comparables. Los datos ausentes no cuentan como cero.',
  'missing-source': 'El INE no devolvió todos los índices necesarios. Prueba con otro mes cerrado o vuelve más tarde.',
  'stale-source': 'No se pudo renovar la serie del INE. La copia desactualizada no se usa en la comparación.',
};
const percent = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 2, signDisplay: 'exceptZero', style: 'percent' });
const index = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 3 });

function latestClosedMonth(): string {
  const localMonth = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Madrid', month: '2-digit', year: 'numeric',
  }).format(new Date());
  return new Date(Date.UTC(Number(localMonth.slice(0, 4)), Number(localMonth.slice(5)) - 2, 1)).toISOString().slice(0, 7);
}

function CpiResult({ result }: { result: Compared }) {
  const annual = result.comparison === 'twelve-months';
  const recent = annual ? result.currentStartMonth + ' a ' + result.month : result.month;
  const earlier = annual ? result.previousStartMonth + ' a ' + result.previousMonth : result.previousMonth;
  const rows = [
    { label: 'Gasto neto registrado', value: result.nominalPercent, basis: formatMoney(result.previousExpenseMinor, 'EUR') + ' → ' + formatMoney(result.currentExpenseMinor, 'EUR') },
    { label: 'IPC oficial de alimentos', value: result.indexPercent, basis: index.format(result.previousIndex) + ' → ' + index.format(result.currentIndex) + (annual ? ' (media de doce índices mensuales)' : ' (nivel del índice)') },
    { label: 'Variación aproximada ajustada por IPC', value: result.adjustedPercent, basis: 'No mide cantidades compradas ni inflación personal.' },
  ];
  return <section aria-labelledby="report-cpi-result">
    <h4 id="report-cpi-result">{result.category}: {recent} frente a {earlier}</h4>
    <p>{result.scopeLabel} · EUR</p>
    <dl className="report-context">
      {rows.map((row) => <div key={row.label}><dt>{row.label}</dt>
        <dd><strong>{percent.format(row.value / 100)}</strong></dd><dd>{row.basis}</dd>
      </div>)}
    </dl>
    <p className="report-comparison-note">La cesta oficial puede no coincidir con esta categoría. La comparación no comprueba que el historial esté completo ni explica por qué cambió tu gasto.</p>
    <details className="report-method">
      <summary>Fuente y método</summary>
      <p>{result.series.attribution} · {result.series.agency}, territorio nacional, frecuencia mensual, base {result.series.indexBase}, serie {result.series.seriesCode}.
        {' '}<a href={result.series.officialTableUrl}>Tabla {result.series.table} del INE</a> · <a href={result.series.methodologyUrl}>Metodología</a> · <a href={result.series.reuseTermsUrl}>Reutilización</a>.</p>
      <p>Datos descargados el {formatCivilDate(result.downloadedAt.slice(0, 10))}; última comprobación de la fuente el {formatCivilDate(result.checkedAt.slice(0, 10))}.
        {' '}{annual ? 'Se divide la razón de gasto total por la razón entre las medias aritméticas del IPC de cada periodo.' :
          'Se divide la razón de gasto por la razón entre los niveles del IPC de ambos meses.'}</p>
    </details>
  </section>;
}

function CpiForm() {
  const [options, setOptions] = useState<readonly Option[] | null>(null);
  const [categoryError, setCategoryError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [categoryId, setCategoryId] = useState('');
  const [comparison, setComparison] = useState<Comparison>('month');
  const [month, setMonth] = useState(latestClosedMonth);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [error, setError] = useState(false);
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/v1/categories', { signal: controller.signal }).then(async (response) => {
      if (!response.ok) throw new Error();
      const { data } = await response.json() as { data: Option[] };
      if (!controller.signal.aborted) setOptions(data.filter((option) => !option.isIncome));
    }).catch(() => { if (!controller.signal.aborted) setCategoryError(true); });
    return () => controller.abort();
  }, [retry]);
  useEffect(() => () => request.current?.abort(), []);

  function reset() {
    request.current?.abort();
    request.current = null;
    setOutcome(null);
    setError(false);
    setBusy(false);
    setConfirmed(false);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!categoryId || !month || !confirmed || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setConfirmed(false);
    setBusy(true);
    setOutcome(null);
    setError(false);
    try {
      const response = await fetch('/api/v1/reports/category-cpi', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ categoryId, month, confirmed: true, ...(comparison === 'twelve-months' ? { comparison } : {}) }), signal: controller.signal,
      });
      if (!response.ok) throw new Error();
      const { data } = await response.json() as { data: Outcome };
      if (!controller.signal.aborted) setOutcome(data);
    } catch { if (!controller.signal.aborted) setError(true); }
    finally {
      if (!controller.signal.aborted) { request.current = null; setBusy(false); }
    }
  }

  if (categoryError) return <FeedbackMessage tone="error" title="No se pudieron cargar las categorías" action={
    <button className="button secondary" type="button" onClick={() => { setCategoryError(false); setRetry(retry + 1); }}>Reintentar</button>
  }>Comprueba la conexión con Actual.</FeedbackMessage>;
  if (!options) return <LoadingState compact message="Cargando categorías locales…" />;
  if (!options.length) return <EmptyState title="No hay categorías de gasto" body="Configura una categoría de gasto en Actual para poder comparar." />;

  return <>
    <form className="report-cpi-form" onSubmit={(event) => void submit(event)}>
      <label>Categoría de gasto
        <select required value={categoryId} onChange={(event) => { reset(); setCategoryId(event.currentTarget.value); }}>
          <option value="">Elige una categoría de alimentación</option>
          {options.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
        </select>
      </label>
      <label>Comparación
        <select value={comparison} onChange={(event) => {
          reset();
          setComparison(event.currentTarget.value === 'twelve-months' ? 'twelve-months' : 'month');
        }}>
          <option value="month">Mismo mes del año anterior</option>
          <option value="twelve-months">Dos periodos de doce meses</option>
        </select>
      </label>
      <label>{comparison === 'twelve-months' ? 'Último mes del periodo reciente' : 'Mes cerrado'}
        <input required type="month" min="2000-01" max={latestClosedMonth()} value={month}
          onChange={(event) => { reset(); setMonth(event.currentTarget.value); }} />
      </label>
      {comparison === 'twelve-months' ? <p>Se comparan doce meses cerrados hasta el mes elegido con los doce anteriores. Se necesita actividad registrada en el ámbito en cada mes; un mes con actividad pero sin gasto en la categoría no añade importe.</p> : null}
      <p id="report-cpi-privacy">Al INE solo se envía el código público de la serie y el tamaño fijo de la consulta. La categoría, el mes elegido, las cuentas y los importes se quedan en tu equipo.</p>
      <label className="check-field"><input type="checkbox" checked={confirmed} required aria-describedby="report-cpi-privacy"
        onChange={(event) => setConfirmed(event.currentTarget.checked)} /> Esta categoría corresponde a alimentos y bebidas sin alcohol. Autorizo esta consulta al INE.</label>
      <button className="button primary" type="submit" aria-disabled={!confirmed || !categoryId || !month || busy}>Consultar IPC y comparar</button>
    </form>
    {busy ? <LoadingState compact message="Consultando la serie oficial…" /> : null}
    {error ? <FeedbackMessage tone="error" title="No se pudo completar la comparación">Comprueba los datos locales y vuelve a autorizar la consulta para reintentar.</FeedbackMessage> : null}
    {outcome && outcome.status !== 'ready' ? <FeedbackMessage tone="info" title="Sin comparación">{comparison === 'twelve-months' && outcome.status === 'missing-local'
      ? 'Faltan meses con actividad registrada en las cuentas incluidas o no consta gasto neto positivo y comparable en euros en ambos periodos. No se rellenan los meses ausentes con cero.'
      : unavailable[outcome.status]}</FeedbackMessage> : null}
    {outcome?.status === 'ready' ? <div role="status"><CpiResult result={outcome} /></div> : null}
  </>;
}

export function ReportCategoryCpi() {
  const [open, setOpen] = useState(false);
  return <details className="panel report-cpi" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Comparar gasto de alimentación con el IPC</summary>
    <p>Compara el gasto neto registrado en euros con el IPC oficial: por mes o en dos periodos de doce meses.</p>
    {open ? <CpiForm /> : null}
  </details>;
}
