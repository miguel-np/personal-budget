import { useState, type FormEvent } from 'react';
import { formatMoney } from './finance-format.js';

const fields = [
  ['referenceMonth', 'Mes de referencia del Euríbor a 12 meses', 'month'],
  ['published', 'Fecha de publicación de la media mensual', 'date'],
  ['review', 'Fecha de revisión del contrato', 'date'],
  ['euribor', 'Euríbor medio mensual (%)', 'text'],
  ['spread', 'Diferencial contractual (puntos porcentuales)', 'text'],
  ['nominal', 'Tipo nominal anual aplicado (%)', 'text'],
  ['payment', 'Cuota mensual observada (€)', 'text'],
] as const;
type Changes = { paymentDeltaMinor: number; euriborDelta: number; nominalDelta: number; spreadDelta: number };

function points(value: number) {
  return (value / 1000).toLocaleString('es-ES', { maximumFractionDigits: 3, signDisplay: 'exceptZero' });
}

export function MortgageReviews() {
  const [result, setResult] = useState<Changes | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  function clear() { setError(''); setResult(null); }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const point = (key: string) => Object.fromEntries(fields.map(([field]) => [field, data.get(key + field)]));
    clear();
    setBusy(true);
    try {
      const response = await fetch('/api/v1/planning/mortgage-reviews', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ first: point('first'), last: point('last') }),
      });
      if (response.status === 400) {
        setError('Comprueba las cifras y el orden de las fechas. La publicación debe ser posterior al mes de referencia y no superar la fecha de revisión. No uses fechas futuras.');
      } else if (response.ok) {
        setResult((await response.json() as { data: Changes }).data);
      } else throw new Error();
    } catch { setError('No se pudo completar la comparación local.'); }
    finally { setBusy(false); }
  }

  return <details className="panel income-scenario">
    <summary>Comparar dos revisiones hipotecarias</summary>
    <p>Usa dos revisiones pasadas del mismo préstamo en euros, de la más antigua a la más reciente. Copia la media mensual del Euríbor a doce meses y la fecha de publicación de cada referencia. Si ambas revisiones usan la misma referencia, apúntala en las dos.</p>
    <p>Todos los datos son tuyos y se procesan en local sin guardarlos. La aplicación no consulta ni verifica la serie del Banco de España. Admite tres decimales en tipos y dos en cuotas. Escribe 0 solo si la cuota observada fue cero.</p>
    <form onSubmit={submit} onChange={clear} onReset={clear} autoComplete="off">
      {['first', 'last'].map(key => <fieldset disabled={busy} className="form-grid" key={key}>
        <legend>{key === 'first' ? 'Revisión anterior' : 'Revisión posterior'}</legend>
        {fields.map(([name, label, type]) => <label className="field-label" key={name}>{label}
          <input required name={key + name} type={type} maxLength={12} />
        </label>)}
      </fieldset>)}
      <button type="submit" className="button primary" disabled={busy}>Comparar en local</button>
      <button type="reset" className="button secondary" disabled={busy}>Borrar revisiones</button>
    </form>
    {error && <p role="alert">{error}</p>}
    <div role="status">{result && <>
      <h3>Cambio entre las dos revisiones</h3>
      <p>Cuota observada · {formatMoney(result.paymentDeltaMinor, 'EUR')}</p>
      <p>Cambios en puntos porcentuales</p>
      <ul><li>Euríbor aportado · {points(result.euriborDelta)}</li>
        <li>Diferencial · {points(result.spreadDelta)}</li>
        <li>Tipo nominal aplicado · {points(result.nominalDelta)}</li></ul>
      <p>La cuota puede incluir principal, intereses, seguros y comisiones. Estas diferencias no explican la causa del cambio ni anticipan la próxima cuota.</p>
    </>}</div>
  </details>;
}
