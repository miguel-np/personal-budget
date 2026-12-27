import { DateField } from './DateField.js';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { localToday } from './assistant-spending.js';
import './personal-sharing.css';

export type SharingAccount = { id: string; name: string };
type Props = { accounts: readonly SharingAccount[]; provider: string; model: string; destination: string };
const labels = {
  date: 'Fecha',
  amount: 'Importe y divisa',
  category: 'Nombre de categoría',
  payee: 'Beneficiario',
  notes: 'Notas',
  account: 'Identificador de cuenta',
  id: 'Identificador de movimiento',
};
interface Review {
  confirmationId: string;
  input: string;
  instructions: string;
  destination: string;
  total: number;
  delivered: number;
}

export function SelectionReview({
  review,
  model,
  onSend,
  onDiscard,
}: {
  review: Review;
  model: string;
  onSend: () => void;
  onDiscard: () => void;
}) {
  return (
    <section className="external-send-preview" aria-label="Revisión de datos personales">
      <h3>Revisa el envío a {review.destination}</h3>
      <p>
        Modelo {model} ·{' '}
        {review.total ? `${review.delivered} de ${review.total} movimientos incluidos.` : 'Sin movimientos incluidos.'}
      </p>
      <p>Contenido exacto del mensaje</p>
      <pre tabIndex={0} aria-label="Mensaje completo">
        {review.input}
      </pre>
      <details>
        <summary>Instrucciones del sistema</summary>
        <p>{review.instructions}</p>
      </details>
      <p>
        El proveedor puede conservar estos datos y facturar la consulta. La autorización dura cinco minutos y sirve para un
        solo envío.
      </p>
      <button className="button secondary" type="button" onClick={onDiscard}>
        Descartar revisión
      </button>
      <button className="button primary" type="button" onClick={onSend}>
        Autorizar y enviar una vez
      </button>
    </section>
  );
}

function selectionFromForm(values: FormData, provider: string, model: string, mode: string) {
  const today = localToday();
  return {
    provider,
    model,
    mode,
    question: values.get('question'),
    startDate: values.get('startDate') ?? today,
    endDate: values.get('endDate') ?? today,
    accountIds: values.getAll('accounts'),
    fields: values.getAll('fields'),
    offset: Number(values.get('first') ?? 1) - 1,
    limit: Number(values.get('limit') ?? 10),
  };
}

function SharingDates({ today, clear }: { today: string; clear: () => void }) {
  const [start, setStart] = useState(today.slice(0, 7) + '-01');
  const [end, setEnd] = useState(today);
  return <>
    <label className="field-label">Desde
      <DateField range={{ start, end }} required name="startDate" type="date" value={start} onValueChange={date => { setStart(date); clear(); }} />
    </label>
    <label className="field-label">Hasta
      <DateField range={{ start, end }} required name="endDate" type="date" value={end} onValueChange={date => { setEnd(date); clear(); }} />
    </label>
  </>;
}

function ownsSharingFocus(panel: HTMLDetailsElement | null): boolean {
  const active = document.activeElement;
  return active === document.body || Boolean(panel?.contains(active));
}

function shouldRestoreReviewFocus(sending: boolean, status: number, panel: HTMLDetailsElement | null): boolean {
  return sending && status === 409 && ownsSharingFocus(panel);
}

export function PersonalSharing({ provider, destination, model, accounts }: Props) {
  const today = localToday();
  const [mode, setMode] = useState('manual');
  const [review, setReview] = useState<Review | null>(null);
  const [answer, setAnswer] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const panel = useRef<HTMLDetailsElement>(null);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const restoreReviewFocus = useRef(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  useLayoutEffect(() => {
    if (busy || review || !restoreReviewFocus.current) return;
    restoreReviewFocus.current = false;
    if (ownsSharingFocus(panel.current)) reviewButton.current?.focus();
  }, [busy, review]);
  // A local edit, explicit discard, provider change or unmount releases the pending preview.
  useEffect(() => {
    if (!review) return;
    return () => {
      void fetch('/api/v1/assistant/sharing/discard', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmationId: review.confirmationId }),
        keepalive: true,
      }).catch(() => undefined);
    };
  }, [review]);
  function clear() {
    setReview(null);
    setAnswer('');
    setError('');
  }
  function cancel() {
    active.current?.abort();
    active.current = null;
    setBusy(false);
    clear();
    if (busy && review) setError('Consulta interrumpida. El proveedor puede haber recibido los datos.');
  }

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (active.current || !form.current) return;
    const sending = !event;
    if (sending && !review) return;
    const values = new FormData(form.current);
    const body = {
      ...selectionFromForm(values, provider, model, mode),
      ...(sending ? { confirmed: true, confirmationId: review?.confirmationId } : {}),
    };
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError('');
    setAnswer('');
    try {
      const response = await fetch('/api/v1/assistant/sharing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const result = (await response.json()) as Review & { answer: string; error?: string };
      if (controller.signal.aborted) return;
      if (!response.ok) {
        restoreReviewFocus.current = shouldRestoreReviewFocus(sending, response.status, panel.current);
        throw new Error(typeof result.error === 'string' ? result.error : '');
      }
      if (sending) {
        setReview(null);
        setAnswer(result.answer);
      } else setReview(result);
    } catch (cause) {
      if (controller.signal.aborted) return;
      setReview(null);
      setError(
        cause instanceof Error && cause.name === 'Error' && cause.message
          ? cause.message
          : sending
            ? 'Entrega incierta. No se reintentó el envío.'
            : 'No se pudo preparar la revisión local.',
      );
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <details
      className="panel personal-sharing"
      ref={panel}
      onToggle={(event) => {
        if (!event.currentTarget.open) cancel();
      }}
    >
      <summary>Compartir mis datos con {destination}</summary>
      <p>
        Esta consulta es independiente del chat público. No pegues contraseñas ni claves. Para mantener los datos en tu
        equipo, elige Ollama en el selector de proveedor.
      </p>
      <form ref={form} onSubmit={submit} onChange={clear}>
        <fieldset disabled={busy} className="assistant-fields">
          <legend>Selección para {model}</legend>
          <label className="field-label">
            Datos que quieres compartir
            <select value={mode} onChange={(event) => setMode(event.target.value)}>
              <option value="manual">Solo el texto que escriba</option>
              <option value="totals">Totales del periodo</option>
              <option value="reduced">Fechas e importes sin identificadores</option>
              <option value="custom">Movimientos con campos personalizados</option>
            </select>
          </label>
          {mode !== 'manual' && (
            <>
              <fieldset>
                <legend>Cuentas incluidas</legend>
                {!accounts.length && <p>Incluye alguna cuenta abierta en el ámbito de la aplicación.</p>}
                {accounts.map((item) => (
                  <label className="field-label inline-field" key={item.id}>
                    <input name="accounts" type="checkbox" value={item.id} />
                    {item.name}
                  </label>
                ))}
              </fieldset>
              <SharingDates today={today} clear={clear} />
            </>
          )}
          {mode === 'custom' && (
            <fieldset>
              <legend>Campos que se enviarán</legend>
              {Object.entries(labels).map(([field, label]) => (
                <label className="field-label inline-field" key={field}>
                  <input name="fields" type="checkbox" value={field} />
                  {label}
                </label>
              ))}
            </fieldset>
          )}
          {['custom', 'reduced'].includes(mode) && (
            <>
              <p>
                En orden de fecha, sin duplicar líneas de desglose. Las fechas y cifras pueden identificarte. Los importes se
                expresan en unidades menores de la divisa.
              </p>
              <label className="field-label">
                Primer movimiento
                <input type="number" name="first" min="1" max="100001" defaultValue="1" required />
              </label>
              <label className="field-label">
                Cantidad máxima
                <input type="number" name="limit" min="1" max="100" defaultValue="10" required />
              </label>
            </>
          )}
          <label className="field-label">
            Texto de la consulta personal
            <textarea name="question" required maxLength={4000} rows={3} />
          </label>
          {!review && (
            <button className="button secondary" type="submit" ref={reviewButton}>
              Revisar en local
            </button>
          )}
        </fieldset>
      </form>
      {busy && (
        <>
          <p role="status">{review ? 'Enviando la consulta…' : 'Preparando la revisión local…'}</p>
          <button type="button" className="button secondary" onClick={cancel}>
            Cancelar operación
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {review && !busy && <SelectionReview review={review} model={model} onSend={() => void submit()} onDiscard={clear} />}
      {answer && (
        <div role="status">
          <h3>Respuesta de {destination}</h3>
          <p>{answer}</p>
        </div>
      )}
    </details>
  );
}
