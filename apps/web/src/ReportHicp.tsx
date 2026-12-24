import { DateField } from './DateField.js';
import { useEffect, useRef, useState } from 'react';

const countries = { ES: 'España', FR: 'Francia', PT: 'Portugal' };
type Country = keyof typeof countries;
type RowStatus = 'available' | 'missing' | 'stale' | 'unavailable' | 'disabled' | 'unknown-series';
type Row = {
  country: Country; status: RowStatus; value: number | null; latest?: string | null;
  revision?: string; downloadedAt?: string;
};
type Result = { comparable: boolean; rows: Row[]; month: string };

function matchesSelection(data: Result, selected: Country[], month: string) {
  return data?.month === month && Array.isArray(data.rows) && data.rows.length === selected.length &&
    data.rows.every((row, i) => row?.country === selected[i] &&
      (row.status === 'available' ? Number.isFinite(row.value) :
        row.value === null && ['missing', 'unavailable', 'stale', 'disabled', 'unknown-series'].includes(row.status)) &&
      (row.latest == null || /^202[345]-(0[1-9]|1[0-2])$/u.test(row.latest)) &&
      (row.downloadedAt === undefined || (typeof row.downloadedAt === 'string' && Number.isFinite(Date.parse(row.downloadedAt))))) &&
    data.comparable === data.rows.every(row => row.status === 'available');
}

function unavailableLabel(status: RowStatus) {
  if (status === 'missing') return 'Sin dato utilizable para este mes';
  if (status === 'stale') return 'Copia sin revalidar; no se usa';
  return 'No se pudo consultar la serie';
}

export function ReportHicp() {
  const [selected, setSelected] = useState<Country[]>([]);
  const [month, setMonth] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  function clear() {
    setFailed(false);
    setResult(null);
  }

  async function compare() {
    clear();
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    try {
      const response = await fetch('/api/v1/reports/hicp', {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ month, countries: selected, confirmed: true }),
      });
      if (!response.ok) throw new Error();
      const { data } = await response.json() as { data: Result };
      if (!matchesSelection(data, selected, month)) throw new Error();
      if (!controller.signal.aborted) setResult(data);
    } catch { if (!controller.signal.aborted) setFailed(true); }
    finally { if (!controller.signal.aborted) setPending(false); }
  }

  return <details className="panel">
    <summary>Comparar inflación histórica entre países</summary>
    <p>El IPCA mide cuánto variaron los precios respecto al mismo mes del año anterior. Esta consulta usa el archivo de Eurostat de 2023 a 2025: no muestra inflación actual ni permite saber en qué país era más caro comprar.</p>
    <p>El índice armonizado y el IPC nacional tienen coberturas distintas. Compara solo tasas armonizadas del mismo mes.</p>
    <fieldset disabled={pending}>
      <legend>Elige al menos dos países</legend>
      {(Object.keys(countries) as Country[]).map(code => <label key={code}>
        <input type="checkbox" checked={selected.includes(code)} onChange={event => {
          clear();
          setSelected(event.target.checked ? [...selected, code] : selected.filter(item => item !== code));
        }} /> {countries[code]}
      </label>)}
      <label className="field-label">Mes histórico de 2023 a 2025
        <DateField type="month" min="2023-01" max="2025-12" value={month}
          onValueChange={next => { clear(); setMonth(next); }} />
      </label>
      <p>Solo se solicitan a Eurostat las series públicas de los países elegidos para 2023–2025. No se envían importes ni categorías.</p>
      <button type="button" className="button secondary" onClick={compare}
        disabled={selected.length < 2 || !/^202[345]-(0[1-9]|1[0-2])$/u.test(month)}>Autorizar esta consulta a Eurostat</button>
    </fieldset>
    {pending && <button className="button secondary" type="button" onClick={() => {
      active.current?.abort();
      setPending(false);
    }}>Dejar de esperar</button>}
    <div role="status">
      {pending && 'Consultando Eurostat…'}
      {failed && 'Consulta no disponible.'}
      {result && <>
        <h3>IPCA general · {result.month} · variación interanual (%)</h3>
        {!result.comparable && <p>Sin comparación conjunta. Revisa el estado de cada país.</p>}
        <ul>{result.rows.map(row => <li key={row.country}>
          <strong>{countries[row.country]}</strong> {row.value === null
            ? unavailableLabel(row.status)
            : row.value.toLocaleString('es-ES') + ' %'}
          {row.revision === 'provisional' && ' (provisional)'}
          {row.revision === 'revised' && ' (revisado)'}
          {row.downloadedAt && <p>Último mes utilizable de la ventana · {row.latest ?? 'ninguno'}. Descarga · {row.downloadedAt.slice(0, 10)} UTC.</p>}
        </li>)}</ul>
        <a href="https://ec.europa.eu/eurostat/databrowser/view/prc_hicp_manr/default/table" rel="noreferrer">Eurostat · prc_hicp_manr · M · RCH_A · CP00</a>
      </>}
    </div>
  </details>;
}
