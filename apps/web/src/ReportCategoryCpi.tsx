import { DateField } from './DateField.js';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { EmptyState, FeedbackMessage, LoadingState } from './AsyncStates.js';
import { formatCivilDate, formatMoney } from './finance-format.js';

type Option = { id: string; name: string; isIncome: boolean };
const topics = {
  food: {
    name: 'Alimentos y bebidas sin alcohol',
    category: 'Elige una categoría de alimentación',
    matching: 'Usa una categoría de alimentos y bebidas sin alcohol, sin incluir restaurantes.',
    index: 'IPC oficial de alimentos',
    limit: 'La cesta oficial puede no coincidir con esta categoría. El ajuste no mide cantidades compradas ni inflación personal.',
  },
  electricity: {
    name: 'Electricidad de la vivienda principal',
    category: 'Elige una categoría solo de electricidad',
    matching: 'Usa una categoría que solo incluya electricidad de tu vivienda principal. No mezcles gas, agua, otros servicios ni otras viviendas.',
    index: 'IPC oficial de electricidad',
    limit: 'El índice refleja precios en España, no tu tarifa ni el consumo o los cambios de contrato de tu factura.',
  },
  'natural-gas': {
    name: 'Gas natural de la vivienda principal',
    category: 'Elige una categoría solo de gas natural',
    matching: 'Usa una categoría que solo recoja gas natural de tu vivienda principal. No mezcles facturas de luz y gas, butano, propano ni otros combustibles.',
    index: 'IPC oficial de gas natural',
    limit: 'El índice refleja precios en España, no tu tarifa, tu consumo ni lo que debería costar tu factura.',
  },
  'water-supply': {
    name: 'Suministro de agua de red',
    category: 'Elige una categoría solo de agua de red',
    matching: 'Usa una categoría solo para el suministro doméstico de agua de red. No incluyas saneamiento, alcantarillado, agua embotellada ni cargos de otros servicios. Si no puedes separar esos cargos, no uses esa categoría.',
    index: 'IPC oficial del suministro de agua de red',
    limit: 'El índice refleja precios en España, no tu tarifa municipal, el consumo ni el importe de tu recibo.',
  },
} as const;
type Topic = keyof typeof topics;
function isTopic(value: string): value is Topic { return Object.hasOwn(topics, value); }
type Comparison = 'month' | 'twelve-months';
type Unavailable = 'incomplete-month' | 'missing-local' | 'missing-source' | 'stale-source' | 'unavailable-source' | 'not-comparable';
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
  request?: { officialDataUrl: string; lastObservations: number };
  series: {
    dimensions?: { group: string; classification: string };
    agency: string; table: string; seriesCode: string; indexBase: number;
    officialTableUrl: string; methodologyUrl: string; attribution: string; reuseTermsUrl: string;
  };
}
const localReasonMessage = {
  'selection-unavailable': 'No se encontró la categoría de gasto o no hay cuentas incluidas. Revisa las cuentas y la categoría elegida.',
  'activity-missing': 'Falta actividad registrada en al menos un mes. Revisa el historial de las cuentas incluidas o elige otro mes cerrado.',
  'non-eur': 'Algunos movimientos de la categoría no están registrados en euros o no tienen divisa conocida. Revisa la categoría y las cuentas incluidas.',
  'positive-net-spend-missing': 'No consta gasto neto positivo de la categoría en ambos periodos. Revisa los cargos y abonos o elige otro mes cerrado.',
} as const;
type UnavailableOutcome = { status: Exclude<Unavailable, 'missing-source' | 'missing-local'> }
  | { status: 'missing-source'; suggestedMonth?: string }
  | { status: 'missing-local'; reason?: keyof typeof localReasonMessage };
type Outcome = Compared | UnavailableOutcome;
const unavailable: Record<Unavailable, string> = {
  'incomplete-month': 'Selecciona un mes natural ya cerrado.',
  'missing-local': 'No consta gasto neto positivo en euros en ambos meses, o faltan cuentas o movimientos comparables. Los datos ausentes no cuentan como cero.',
  'missing-source': 'La serie del INE no tiene todos los índices necesarios para este periodo.',
  'unavailable-source': 'No se pudo consultar la serie del INE. Vuelve a intentarlo más tarde.',
  'not-comparable': 'No se pudo calcular una comparación válida con estos datos.',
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

const isoMonth = /^[1-9]\d{3}-(0[1-9]|1[0-2])$/u;
const displayMonth = new Intl.DateTimeFormat('es-ES', { month: 'long', year: 'numeric', timeZone: 'UTC' });

function formatMonth(month: string) {
  return displayMonth.format(new Date(month + '-01T00:00:00Z'));
}

function periodLabel(end: string, start?: string): string | null {
  if (!isoMonth.test(end) || (start !== undefined && (!isoMonth.test(start) || start > end))) return null;
  return start ? formatMonth(start) + ' a ' + formatMonth(end) : formatMonth(end);
}

function previewWindow(month: string, startOffset: number, endOffset: number) {
  const year = Number(month.slice(0, 4));
  const monthIndex = Number(month.slice(5)) - 1;
  const start = new Date(Date.UTC(year, monthIndex + startOffset, 1));
  const end = new Date(Date.UTC(year, monthIndex + endOffset + 1, 0));
  return formatCivilDate(start.toISOString().slice(0, 10)) + ' a ' + formatCivilDate(end.toISOString().slice(0, 10));
}

function CpiPreviewPeriods({ month, comparison, max }: { month: string; comparison: Comparison; max: string }) {
  if (!isoMonth.test(month) || month < '2000-01' || month > max) return null;
  const offset = comparison === 'twelve-months' ? -11 : 0;
  return <div id="report-cpi-period-preview">
    <strong>Periodos previstos</strong>
    <dl className="report-context">
      <div><dt>Periodo reciente</dt><dd>{previewWindow(month, offset, 0)}</dd></div>
      <div><dt>Periodo anterior</dt><dd>{previewWindow(month, offset - 12, -12)}</dd></div>
    </dl>
  </div>;
}

function shiftMonth(month: string, offset: number): string {
  return new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 1 + offset, 1)).toISOString().slice(0, 7);
}

function resultPeriods(result: Compared) {
  if (!isoMonth.test(result.month) || result.previousMonth !== shiftMonth(result.month, -12)) return null;
  const annual = result.comparison === 'twelve-months';
  if (annual && (result.currentStartMonth !== shiftMonth(result.month, -11) ||
    result.previousStartMonth !== shiftMonth(result.previousMonth, -11))) return null;
  return {
    annual,
    recent: periodLabel(result.month, annual ? result.currentStartMonth : undefined),
    earlier: periodLabel(result.previousMonth, annual ? result.previousStartMonth : undefined),
  };
}

function CpiResult({ result, topic }: { result: Compared; topic: Topic }) {
  const copy = topics[topic];
  const periods = resultPeriods(result);
  if (!periods) return <FeedbackMessage tone="info" title="Sin comparación">
    No se recibieron límites válidos para ambos periodos.
  </FeedbackMessage>;
  const { annual, recent, earlier } = periods;
  const rows = [
    { label: 'Gasto neto registrado', value: result.nominalPercent, basis: formatMoney(result.previousExpenseMinor, 'EUR') + ' → ' + formatMoney(result.currentExpenseMinor, 'EUR') },
    { label: copy.index, value: result.indexPercent, basis: index.format(result.previousIndex) + ' → ' + index.format(result.currentIndex) + (annual ? ' (media de doce índices mensuales)' : ' (nivel del índice)') },
    { label: 'Variación aproximada ajustada por IPC', value: result.adjustedPercent, basis: copy.limit },
  ];
  return <section aria-labelledby="report-cpi-result">
    <h4 id="report-cpi-result">{result.category}: {recent} frente a {earlier}</h4>
    <p>{result.scopeLabel} · EUR</p>
    <dl className="report-context">
      {rows.map((row) => <div key={row.label}><dt>{row.label}</dt>
        <dd><strong>{percent.format(row.value / 100)}</strong></dd><dd>{row.basis}</dd>
      </div>)}
    </dl>
    <p className="report-comparison-note">La comparación no comprueba que el historial esté completo ni explica por qué cambió tu gasto.</p>
    <details className="report-method">
      <summary>Fuente y método</summary>
      <p>{result.series.attribution} · {result.series.agency}, territorio nacional, frecuencia mensual, base {result.series.indexBase}, serie {result.series.seriesCode}.
        {' '}<a href={result.series.officialTableUrl}>Tabla {result.series.table} del INE</a> · <a href={result.series.methodologyUrl}>Metodología</a> · <a href={result.series.reuseTermsUrl}>Reutilización</a>.</p>
      {result.request && result.series.dimensions && <p>
        {result.series.dimensions.classification} · código {result.series.dimensions.group} · nivel del índice.
        {' '}<a href={result.request.officialDataUrl} rel="noreferrer">Consulta pública de los últimos {result.request.lastObservations} meses</a>.
        {' '}La descarga no indica cuándo se publicó o revisó cada dato.
      </p>}
      <p>Datos descargados el {formatCivilDate(result.downloadedAt.slice(0, 10))}; última comprobación de la fuente el {formatCivilDate(result.checkedAt.slice(0, 10))}.
        {' '}{annual ? 'Se divide la razón de gasto total por la razón entre las medias aritméticas del IPC de cada periodo.' :
          'Se divide la razón de gasto por la razón entre los niveles del IPC de ambos meses.'}</p>
    </details>
  </section>;
}

function CpiUnavailable({ outcome, comparison, selectMonth }: {
  outcome: UnavailableOutcome; comparison: Comparison; selectMonth: (month: string) => void;
}) {
  const suggested = outcome.status === 'missing-source' ? outcome.suggestedMonth : undefined;
  const localMessage = outcome.status === 'missing-local' && outcome.reason && Object.hasOwn(localReasonMessage, outcome.reason)
    ? localReasonMessage[outcome.reason] : undefined;
  const fallbackMessage = comparison === 'twelve-months' && outcome.status === 'missing-local'
    ? 'Faltan meses con actividad registrada en las cuentas incluidas o no consta gasto neto positivo y comparable en euros en ambos periodos. No se rellenan los meses ausentes con cero.'
    : unavailable[outcome.status];
  const monthLabel = suggested && formatMonth(suggested);
  return <FeedbackMessage tone="info" title="Sin comparación" action={suggested && monthLabel &&
    <button className="button secondary" type="button" onClick={() => selectMonth(suggested)}>Usar {monthLabel}</button>}>
    {localMessage ?? fallbackMessage}
    {suggested ? <p>La serie del INE sí cubre el periodo que termina en {monthLabel}. Tu historial se comprobará al autorizar otra consulta.</p> : null}
  </FeedbackMessage>;
}

function CpiForm() {
  const [options, setOptions] = useState<readonly Option[] | null>(null);
  const [categoryError, setCategoryError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [topic, setTopic] = useState<Topic>('food');
  const [categoryId, setCategoryId] = useState('');
  const [comparison, setComparison] = useState<Comparison>('month');
  const [month, setMonth] = useState(latestClosedMonth);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [error, setError] = useState(false);
  const request = useRef<AbortController | null>(null);
  const monthInput = useRef<HTMLInputElement>(null);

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

  function selectSuggestedMonth(value: string) {
    reset();
    setMonth(value);
    monthInput.current?.focus();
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
        body: JSON.stringify({ categoryId, month, confirmed: true, ...(topic !== 'food' ? { topic } : {}),
          ...(comparison === 'twelve-months' ? { comparison } : {}) }), signal: controller.signal,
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
  }>Comprueba la conexión local.</FeedbackMessage>;
  if (!options) return <LoadingState compact message="Cargando categorías locales…" />;
  if (!options.length) return <EmptyState title="No hay categorías de gasto" body="Añade una categoría de gasto al presupuesto para poder comparar." />;

  return <>
    <form className="report-cpi-form" onSubmit={(event) => void submit(event)}>
      <label>Índice oficial
        <select value={topic} onChange={(event) => {
          const value = event.currentTarget.value;
          if (!isTopic(value)) return;
          reset();
          setCategoryId('');
          setTopic(value);
        }}>
          {Object.entries(topics).map(([id, details]) => <option key={id} value={id}>{details.name}</option>)}
        </select>
      </label>
      <label>Categoría de gasto
        <select required aria-describedby="report-cpi-category-help" value={categoryId} onChange={(event) => { reset(); setCategoryId(event.currentTarget.value); }}>
          <option value="">{topics[topic].category}</option>
          {options.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
        </select>
      </label>
      <p id="report-cpi-category-help">{topics[topic].matching}</p>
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
        <DateField ref={monthInput} required type="month" min="2000-01" max={latestClosedMonth()} value={month}
          onValueChange={next => { reset(); setMonth(next); }} />
      </label>
      <CpiPreviewPeriods month={month} comparison={comparison} max={latestClosedMonth()} />
      {comparison === 'twelve-months' ? <p>Se comparan doce meses cerrados hasta el mes elegido con los doce anteriores. Se necesita actividad registrada en el ámbito en cada mes; un mes con actividad pero sin gasto en la categoría no añade importe.</p> : null}
      <p id="report-cpi-privacy">Al INE solo se envía el código público de la serie y el tamaño fijo de la consulta. La categoría, el mes elegido, las cuentas y los importes se quedan en tu equipo.</p>
      <label className="check-field"><input type="checkbox" checked={confirmed} required aria-describedby="report-cpi-category-help report-cpi-privacy"
        onChange={(event) => setConfirmed(event.currentTarget.checked)} /> Confirmo que la categoría solo incluye «{topics[topic].name}» y autorizo esta consulta al INE.</label>
      <button className="button primary" type="submit" aria-disabled={!confirmed || !categoryId || !month || busy}>Consultar IPC y comparar</button>
    </form>
    {busy ? <LoadingState compact message="Consultando la serie oficial…" /> : null}
    {error ? <FeedbackMessage tone="error" title="No se pudo completar la comparación">Comprueba los datos locales y vuelve a autorizar la consulta para reintentar.</FeedbackMessage> : null}
    {outcome && outcome.status !== 'ready' ? <CpiUnavailable outcome={outcome} comparison={comparison} selectMonth={selectSuggestedMonth} /> : null}
    {outcome?.status === 'ready' ? <div role="status"><CpiResult result={outcome} topic={topic} /></div> : null}
  </>;
}

export function ReportCategoryCpi() {
  const [open, setOpen] = useState(false);
  return <details className="panel report-cpi" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Comparar gasto con el IPC</summary>
    <p>Pon en contexto el gasto en alimentación, electricidad, gas natural o agua de red con el IPC oficial: por mes o en dos periodos de doce meses.</p>
    {open ? <CpiForm /> : null}
  </details>;
}
