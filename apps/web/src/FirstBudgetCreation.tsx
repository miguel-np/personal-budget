import { useEffect, useRef, useState, type FormEvent } from 'react';
import { parseMovementBudgetSnapshot, type MovementBudgetSnapshot } from './movement-budget-snapshot.js';

interface Review {
  readonly name: string;
  readonly currency: string;
  readonly reviewToken: string;
}

interface Props {
  readonly onCreated: (snapshot: MovementBudgetSnapshot) => void;
  readonly onUncertain: () => void;
  readonly onRefresh: () => void;
}

async function postCreation(path: string, payload: unknown) {
  const response = await fetch(path, {
    method: 'POST', headers: { Accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const result = await response.json().catch(() => null);
  return { response, result };
}

function creationMessage(code: unknown): string {
  if (code === 'BUDGET_CREATION_NOT_EMPTY') return 'Ya hay un presupuesto disponible. Actualiza la lista.';
  if (code === 'BUDGET_CREATION_REVIEW_REQUIRED') return 'La revisión ha caducado. Revisa de nuevo los datos.';
  return 'No se pudo preparar la creación automática. Comprueba que el servicio local está iniciado y disponible. Actualiza la lista cuando esté listo.';
}

function readReview(value: unknown, name: string): Review | null {
  if (!value || typeof value !== 'object') return null;
  const review = value as Partial<Review>;
  if (review.name !== name || typeof review.currency !== 'string' || !/^[A-Z]{3}$/u.test(review.currency) ||
    typeof review.reviewToken !== 'string' || !review.reviewToken) return null;
  return { name, currency: review.currency, reviewToken: review.reviewToken };
}

export function FirstBudgetCreation({ onCreated, onUncertain, onRefresh }: Props) {
  const [name, setName] = useState('');
  const [review, setReview] = useState<Review | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (review) reviewHeading.current?.focus(); }, [review]);

  async function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleaned = name.trim();
    if (!cleaned || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const { response, result } = await postCreation('/api/v1/budgets/preview', { name: cleaned });
      if (result?.error?.code === 'BUDGET_CREATION_PENDING') return onUncertain();
      const next = response.ok ? readReview(result?.data, cleaned) : null;
      if (!next) setError(creationMessage(result?.error?.code));
      else setReview(next);
    } catch { setError(creationMessage(null)); }
    finally { lock.current = false; setBusy(false); }
  }

  async function create() {
    if (!review || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    let terminal = true;
    try {
      const { response, result } = await postCreation('/api/v1/budgets', {
        name: review.name, reviewToken: review.reviewToken, confirmed: true,
      });
      const snapshot = response.status === 201 && result?.data?.name === review.name
        ? parseMovementBudgetSnapshot({ data: [result.data], movementContext: result.movementContext }) : null;
      if (snapshot) return onCreated(snapshot);
      const code = result?.error?.code;
      if ((response.status === 409 && ['BUDGET_CREATION_NOT_EMPTY', 'BUDGET_CREATION_REVIEW_REQUIRED'].includes(code)) ||
          (response.status === 503 && code === 'BUDGET_CREATION_UNAVAILABLE')) {
        terminal = false;
        setReview(null);
        setError(creationMessage(code));
      } else onUncertain();
    } catch { onUncertain(); }
    finally { if (!terminal) { lock.current = false; setBusy(false); } }
  }

  return <>
    <p className="setup-intro">No se han encontrado presupuestos disponibles. Puedes revisar si es posible crear el primero desde esta aplicación.</p>
    {!review ? <form className="setup-first-budget" onSubmit={(event) => { void prepare(event); }}>
      <label className="field-label" htmlFor="first-budget-name">Nombre del presupuesto</label>
      <input id="first-budget-name" ref={nameInput} value={name} required disabled={busy}
        onChange={event => { setName(event.currentTarget.value); setError(''); }} />
      <button className="button primary" type="submit" disabled={busy || !name.trim()}>{busy ? 'Comprobando…' : 'Revisar creación'}</button>
    </form> : null}
    {review ? <div className="settings-panel setup-first-budget">
      <h2 tabIndex={-1} ref={reviewHeading}>Revisa tu nuevo presupuesto</h2>
      <dl className="setup-preferences">
        <div><dt>Nombre</dt><dd>{review.name}</dd></div>
        <div><dt>Moneda</dt><dd>{review.currency}</dd></div>
      </dl>
      <p className="setup-note">Se creará un presupuesto local nuevo. No se modificarán otros presupuestos.</p>
      <div className="button-row">
        <button type="button" className="button primary" disabled={busy} onClick={() => { void create(); }}>
          {busy ? 'Creando presupuesto…' : 'Crear presupuesto'}
        </button>
        <button type="button" className="button secondary" disabled={busy} onClick={() => { setReview(null); requestAnimationFrame(() => nameInput.current?.focus()); }}>Cambiar nombre</button>
      </div>
    </div> : null}
    {error ? <p className="form-alert error" role="alert">{error}</p> : null}
    <button className="button secondary" type="button" disabled={busy} onClick={onRefresh}>Actualizar lista</button>
  </>;
}

export function PendingFirstBudget({ onRefresh }: Pick<Props, 'onRefresh'>) {
  const [recovery, setRecovery] = useState<{ name: string; reviewToken: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function recover() {
    setBusy(true);
    try {
      const { response, result } = await postCreation('/api/v1/budgets/recovery', recovery ?
        { confirmed: true, reviewToken: recovery.reviewToken } : { preview: true });
      if (!response.ok) throw new Error();
      if (recovery && result?.data?.recovered === true) { window.location.reload(); return; }
      if (recovery || typeof result?.data?.name !== 'string' || typeof result.data.reviewToken !== 'string') throw new Error();
      setRecovery(result.data);
    } catch {
      setRecovery(null);
      setMessage('No se pudo verificar la configuración. Conserva los datos y consulta la guía de diagnóstico antes de continuar.');
    } finally { setBusy(false); }
  }
  const status = useRef<HTMLButtonElement>(null);
  useEffect(() => { status.current?.focus(); }, []);
  return <>
    <p className="form-alert error" role="alert">No se ha podido confirmar el resultado de la configuración. No repitas la operación.</p>
    <p className="setup-intro">Puedes volver a consultar el estado, sin repetir la operación. No se abrirá automáticamente ningún presupuesto hasta que la configuración esté confirmada.</p>
    <p>Después de reiniciar Personal Budget puedes revisar una configuración pendiente con identidad registrada. Se comprobarán los datos locales y del servidor sin repetir el alta.</p>
    {recovery && <p role="status">Comprobar y completar la configuración de «{recovery.name}».</p>}
    {message && <p role="alert">{message}</p>}
    <button type="button" className="button primary" disabled={busy || Boolean(message)} onClick={() => void recover()}>{busy ? 'Comprobando…' : recovery ? 'Confirmar recuperación' : 'Revisar recuperación'}</button>
    <button disabled={busy} ref={status} type="button" className="button secondary" onClick={onRefresh}>Consultar estado</button>
  </>;
}
