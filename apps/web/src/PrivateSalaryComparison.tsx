import { useId, useState } from 'react';
import { annualGross, compareGross } from './salary-comparison.js';
import { formatMoney } from './finance-format.js';

const fields = [
  ['current', 'Sueldo actual'], ['offer', 'Oferta o importe que quieres pedir'],
] as const;

export function PrivateSalaryComparison() {
  const id = useId();
  const [open, setOpen] = useState(false);
  return <>
    <button className="button secondary" type="button" aria-expanded={open} aria-controls={id}
      onClick={() => setOpen(!open)}>{open ? 'Borrar y cerrar la comparación privada' : 'Comparar salarios en privado'}</button>
    <div id={id} hidden={!open}>{open && <SalaryNotes />}</div>
  </>;
}

// Keep these inputs outside the script draft, form and download.
function SalaryNotes() {
  const [values, setValues] = useState({ current: '', offer: '', currentBasis: '', offerBasis: '' });
  const [confirmed, setConfirmed] = useState(false);
  const result = compareGross(values.current, values.currentBasis, values.offer, values.offerBasis, confirmed);
  function edit(key: keyof typeof values, value: string) {
    setValues(previous => ({ ...previous, [key]: value }));
    setConfirmed(false);
  }

  return <section aria-label="Comparación salarial privada">
    <p>Solo para preparar la conversación. Esta sección queda fuera del guion y de la descarga. Para borrar los datos, pulsa «Borrar y cerrar la comparación privada».</p>
    <div className="form-grid">
      <label className="field-label">Sector (opcional)<input autoComplete="off" spellCheck={false} maxLength={100} /></label>
      <label className="field-label">Experiencia relevante (opcional)<input autoComplete="off" spellCheck={false} maxLength={180} /></label>
      {fields.map(([key, label]) => {
        const basis = key === 'current' ? 'currentBasis' : 'offerBasis';
        const invalid = values[key].trim() !== '' && annualGross(values[key], 'annual') === null;
        return <div key={key} className="income-validation-long">
          <label className="field-label">{label} en euros brutos
            <input inputMode="decimal" autoComplete="off" value={values[key]}
              aria-invalid={invalid || undefined} aria-describedby={invalid ? key + '-salary-error' : undefined}
              onChange={event => edit(key, event.target.value)} />
          </label>
          {invalid && <p className="warning-text" id={key + '-salary-error'}>Usa hasta siete cifras enteras y dos decimales, sin separador de miles.</p>}
          <label className="field-label">Periodicidad · {label}
            <select value={values[basis]} onChange={event => edit(basis, event.target.value)}>
              <option value="">Elige una opción</option>
              <option value="annual">Total anual</option>
              <option value="12">Una de 12 pagas iguales</option>
              <option value="14">Una de 14 pagas iguales</option>
            </select>
          </label>
        </div>;
      })}
    </div>
    <p>Si las pagas extra son distintas, introduce el total anual. Se compara solo el fijo bruto, sin impuestos, variables ni beneficios.</p>
    <label className="check-field"><input type="checkbox" checked={confirmed}
      onChange={event => setConfirmed(event.target.checked)} />Ambos importes corresponden a la misma jornada y a un año completo.</label>
    <div role="status">{result ? <>
      <p>Bruto anual actual · {formatMoney(result.currentMinor, 'EUR')}</p>
      <p>Bruto anual propuesto · {formatMoney(result.offerMinor, 'EUR')}</p>
      <p>Diferencia anual · {formatMoney(result.differenceMinor, 'EUR')}</p>
      <p>Se multiplica cada paga por el número de pagas y se resta el total actual del propuesto. Esta diferencia no se suma al presupuesto.</p>
    </> : <p>Para comparar, completa los importes, elige su periodicidad y confirma la jornada.</p>}</div>
  </section>;
}
