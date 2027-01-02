import { useState } from 'react';
import { parseMovementBudgetSnapshot, type MovementBudgetSnapshot } from './movement-budget-snapshot.js';

export function AdditionalBudget({ budget }: { budget: MovementBudgetSnapshot }) {
  const [name, setName] = useState('');
  const [review, setReview] = useState<{ currency: string; reviewToken: string } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  async function submit() {
    if (busy || uncertain) return;
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/v1/budgets/additional', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), expectedMovementContext: budget.movementContext,
          ...(review ? { reviewToken: review.reviewToken, confirmed: true } : {}) }),
      });
      const result = await response.json();
      if (!response.ok || result?.data?.name !== name.trim()) throw new Error(result?.error?.message);
      if (review) {
        const snapshot = parseMovementBudgetSnapshot({ ...result, data: [result.data] });
        if (!snapshot || snapshot.key === budget.key || snapshot.movementContext === budget.movementContext) throw new Error();
        window.location.reload();
      } else {
        if (typeof result.data.reviewToken !== 'string' || !/^[A-Z]{3}$/.test(result.data.currency)) throw new Error();
        setReview(result.data);
      }
    } catch (reason) {
      if (review) {
        setUncertain(true);
        setError('Resultado sin confirmar. Reinicia Personal Budget y consulta la lista. No repitas la creación.');
      } else setError(reason instanceof Error && reason.message || 'No se pudo verificar la disponibilidad.');
    } finally { setBusy(false); }
  }
  return <details className="settings-disclosure">
    <summary>Crear otro presupuesto</summary>
    <form onSubmit={event => { event.preventDefault(); void submit(); }}>
      <label className="field-label">Nombre del nuevo presupuesto<input required maxLength={100} disabled={busy || Boolean(review)} value={name} onChange={event => setName(event.target.value)} /></label>
      {review && <p role="status">Se creará «{name.trim()}» en {review.currency}, con cuentas y preferencias independientes. Guarda tus cambios antes de confirmar. Se abrirá el nuevo presupuesto.</p>}
      <div className="button-row">
        <button className="button primary" disabled={!name.trim() || busy || uncertain}>{busy ? 'Comprobando…' : review ? 'Confirmar y abrir presupuesto' : 'Revisar presupuesto'}</button>
        {review && !uncertain && <button className="button secondary" type="button" disabled={busy} onClick={() => setReview(null)}>Cancelar</button>}
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  </details>;
}
