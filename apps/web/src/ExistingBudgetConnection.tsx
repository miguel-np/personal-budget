import { useEffect, useRef, useState, type FormEvent } from 'react';
import { parseMovementBudgetSnapshot, type MovementBudgetSnapshot } from './movement-budget-snapshot.js';

export interface ExistingBudgetOption {
  readonly key: string;
  readonly name: string;
  readonly encrypted: boolean;
}
interface Review { readonly key: string; readonly name: string; readonly reviewToken: string }
interface Props {
  readonly budgets: readonly ExistingBudgetOption[];
  readonly onConnected: (snapshot: MovementBudgetSnapshot) => void;
  readonly onUncertain: () => void;
  readonly onRefresh: () => void;
}
const keyPattern = /^[a-f0-9]{64}$/u;
export function parseExistingBudgetOptions(value: unknown): readonly ExistingBudgetOption[] {
  if (!Array.isArray(value) || value.length > 1000) throw new Error('No se pudo confirmar la lista de presupuestos existentes.');
  const result = value.map((row: unknown) => {
    if (!row || typeof row !== 'object') throw new Error('No se pudo confirmar la lista de presupuestos existentes.');
    const option = row as Partial<ExistingBudgetOption>;
    if (typeof option.key !== 'string' || !keyPattern.test(option.key) ||
        typeof option.name !== 'string' || !option.name.trim() || option.name.length > 100 ||
        /[\p{Cc}\p{Cf}]/u.test(option.name) || typeof option.encrypted !== 'boolean') {
      throw new Error('No se pudo confirmar la lista de presupuestos existentes.');
    }
    return { key: option.key, name: option.name, encrypted: option.encrypted };
  });
  if (new Set(result.map(option => option.key)).size !== result.length) throw new Error('Hay presupuestos con referencias que no se pueden distinguir.');
  return result;
}
async function postConnection(path: string, payload: unknown) {
  const response = await fetch(path, {
    method: 'POST', headers: { Accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return { response, result: await response.json().catch(() => null) };
}
function readReview(value: unknown, selected: ExistingBudgetOption): Review | null {
  if (!value || typeof value !== 'object') return null;
  const review = value as Partial<Review>;
  if (review.key !== selected.key || review.name !== selected.name ||
      typeof review.reviewToken !== 'string' || !/^[a-f0-9-]{36}$/iu.test(review.reviewToken)) return null;
  return { key: selected.key, name: selected.name, reviewToken: review.reviewToken };
}
function definiteFailure(status: number, code: unknown): boolean {
  return (status === 409 && code === 'BUDGET_CONNECTION_REVIEW_REQUIRED') ||
    (status === 503 && code === 'BUDGET_CONNECTION_UNAVAILABLE') ||
    (status === 429 && code === 'BUDGET_CONNECTION_RATE_LIMITED');
}
export function ExistingBudgetConnection({ budgets, onConnected, onUncertain, onRefresh }: Props) {
  const [key, setKey] = useState('');
  const [review, setReview] = useState<Review | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const selection = useRef<HTMLSelectElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const selected = budgets.find(item => item.key === key && !item.encrypted && budgets.filter(other => other.name === item.name).length === 1);
  const hasDuplicate = new Set(budgets.map(item => item.name)).size !== budgets.length;
  useEffect(() => { if (review) reviewHeading.current?.focus(); }, [review]);

  function leaveReview() {
    setReview(null);
    requestAnimationFrame(() => selection.current?.focus());
  }
  async function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const { response, result } = await postConnection('/api/v1/budgets/existing/preview', { key: selected.key });
      if (result?.error?.code === 'BUDGET_CONNECTION_PENDING') return onUncertain();
      const next = response.ok ? readReview(result?.data, selected) : null;
      if (next) setReview(next);
      else setError('No se pudo comprobar el presupuesto. Actualiza la lista y vuelve a elegirlo.');
    } catch { setError('No se pudo comprobar el presupuesto. Actualiza la lista y vuelve a elegirlo.'); }
    finally { lock.current = false; setBusy(false); }
  }
  async function connect() {
    if (!review || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    let terminal = true;
    try {
      const { response, result } = await postConnection('/api/v1/budgets/existing', {
        key: review.key, reviewToken: review.reviewToken, confirmed: true,
      });
      const snapshot = response.status === 201 && result?.data?.key === review.key && result?.data?.name === review.name
        ? parseMovementBudgetSnapshot({ data: [result.data], movementContext: result.movementContext }) : null;
      if (snapshot) return onConnected(snapshot);
      if (definiteFailure(response.status, result?.error?.code)) {
        terminal = false;
        leaveReview();
        setError('La revisión ha cambiado o no se pudo completar. Actualiza la lista y revisa de nuevo el presupuesto.');
      } else onUncertain();
    } catch { onUncertain(); }
    finally { if (!terminal) { lock.current = false; setBusy(false); } }
  }

  return <>
    <h3>Usa un presupuesto existente</h3>
    <p className="setup-intro">Hemos encontrado tus presupuestos en el servicio local. Elige el que quieres abrir en Personal Budget, sin crear otro.</p>
    {!review ? <form className="setup-first-budget" onSubmit={event => { void prepare(event); }}>
      <label className="field-label" htmlFor="existing-budget-choice">Presupuesto disponible</label>
      <select id="existing-budget-choice" ref={selection} value={key} required disabled={busy}
        onChange={event => { setKey(event.currentTarget.value); setError(''); }}>
        <option value="" disabled>Elige un presupuesto</option>
        {budgets.map(item => {
          const duplicate = budgets.filter(other => other.name === item.name).length !== 1;
          return <option key={item.key} value={item.key} disabled={item.encrypted || duplicate}>{item.name}{item.encrypted ? ' · Cifrado' : duplicate ? ' · Nombre repetido' : ''}</option>;
        })}
      </select>
      {budgets.some(item => item.encrypted) ? <p className="setting-hint">Los presupuestos cifrados todavía no se pueden abrir con este método.</p> : null}
      {hasDuplicate ? <p className="setting-hint">Los nombres repetidos todavía no se pueden distinguir de forma segura.</p> : null}
      <button className="button primary" type="submit" disabled={busy || !selected}>{busy ? 'Comprobando…' : 'Revisar conexión'}</button>
    </form> : <div className="settings-panel setup-first-budget">
      <h3 tabIndex={-1} ref={reviewHeading}>Revisa el presupuesto que vas a abrir</h3>
      <dl className="setup-preferences"><div><dt>Presupuesto</dt><dd>{review.name}</dd></div></dl>
      <p className="setup-note">Se descargará y comprobará este presupuesto desde el servicio local. No se creará otro ni se sustituirán datos anteriores.</p>
      <div className="button-row">
        <button type="button" className="button primary" disabled={busy} onClick={() => { void connect(); }}>{busy ? 'Abriendo presupuesto…' : 'Abrir este presupuesto'}</button>
        <button type="button" className="button secondary" disabled={busy} onClick={leaveReview}>Cambiar presupuesto</button>
      </div>
    </div>}
    {error ? <p className="form-alert error" role="alert">{error}</p> : null}
    <button className="button secondary" type="button" disabled={busy} onClick={onRefresh}>Actualizar lista</button>
  </>;
}
