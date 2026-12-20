import { useEffect, useMemo, useRef, useState } from 'react';
import { EmptyState, FeedbackMessage, LoadingState } from './AsyncStates.js';
import { BudgetAlertsPanel } from './BudgetAlertsPanel.js';
import { BudgetLedger, type BudgetCategory } from './BudgetLedger.js';
import { BudgetAllocationEditor, BudgetMonthSummary, type BudgetTotals } from './BudgetDetails.js';
import { monthInLocation } from './review-navigation.js';
import './budget-editorial.css';

interface BudgetData {
  month: string;
  totals: BudgetTotals;
  categories: BudgetCategory[];
  notes: string[];
}
interface ApiResponse<T> {
  data?: T;
  error?: { code?: string; message?: string };
}
function localMonth(): string {
  const now = new Date();
  return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
}
function parseAllocation(raw: string): number | null {
  let value = raw.trim().replace(/[\s€$£]/g, '');
  if (!value) return null;
  if (value.includes(',') && value.includes('.')) {
    if (value.lastIndexOf(',') > value.lastIndexOf('.')) value = value.replace(/\./g, '').replace(',', '.');
    else value = value.replace(/,/g, '');
  } else if (value.includes(',')) value = value.replace(',', '.');
  if (!/^\+?\d+(?:\.\d{1,2})?$/.test(value)) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1_000_000_000_000) return null;
  const minor = Math.round(parsed * 100);
  return Number.isSafeInteger(minor) ? minor : null;
}
async function getBudget(month: string, signal?: AbortSignal): Promise<BudgetData> {
  const response = await fetch('/api/v1/budgets/' + encodeURIComponent(month), {
    headers: { Accept: 'application/json' }, ...(signal ? { signal } : {}),
  });
  const payload = await response.json().catch(() => ({})) as ApiResponse<BudgetData>;
  if (!response.ok) throw new Error(payload.error?.message ?? 'No se ha podido consultar el presupuesto de Actual Budget.');
  if (!payload.data) throw new Error('La API no devolvió un presupuesto válido.');
  return payload.data;
}
function BudgetMonthPicker({ month, saving, alertWritePending, onChange }: {
  month: string; saving: boolean; alertWritePending: boolean; onChange: (month: string) => void;
}) {
  const disabled = saving || alertWritePending;
  return <>
    <div className="budget-month-control">
      <label className="field-label month-picker">Mes del presupuesto<input type="month" value={month} disabled={disabled}
        aria-describedby={alertWritePending ? 'budget-alert-write-status' : undefined} onChange={(event) => {
          const value = event.currentTarget.value;
          if (!disabled && /^\d{4}-\d{2}$/.test(value)) onChange(value);
        }} /></label>
    </div>
    {alertWritePending ? <p id="budget-alert-write-status" role="status">Espera a que termine el cambio en los avisos antes de elegir otro mes.</p> : null}
  </>;
}

export function BudgetPanel({ currency, onBudgetUpdated }: { currency: string; onBudgetUpdated: () => void }) {
  const [month, setMonth] = useState(() => monthInLocation(window.location.search) ?? localMonth());
  const [budgetRead, setBudgetRead] = useState<{ data: BudgetData; generation: number } | null>(null);
  const budget = budgetRead?.data;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [allocationError, setAllocationError] = useState('');
  const [search, setSearch] = useState('');
  const [overOnly, setOverOnly] = useState(false);
  const [rowToFocus, setRowToFocus] = useState('');
  const allocationInput = useRef<HTMLInputElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const editTrigger = useRef<HTMLButtonElement | null>(null);
  const [editingId, setEditingId] = useState('');
  const [allocation, setAllocation] = useState('');
  const [saving, setSaving] = useState(false);
  const [alertWritePending, setAlertWritePending] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    void getBudget(month, controller.signal)
      .then((data) => { if (!controller.signal.aborted) setBudgetRead({ data, generation: reloadKey }); })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'No se ha podido cargar el presupuesto.');
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [month, reloadKey]);

  const expenseCategories = useMemo(() =>
    (budget?.categories ?? [])
      .filter((category) => !category.isIncome && !category.hidden)
      .sort((left, right) => left.groupName.localeCompare(right.groupName, 'es') || left.categoryName.localeCompare(right.categoryName, 'es')),
  [budget]);
  const editingCategory = expenseCategories.find((category) => category.categoryId === editingId);
  const overCount = expenseCategories.filter((category) => (category.availableMinor ?? 0) < 0).length;
  const shown = expenseCategories.filter((category) => {
    const matchesText = (category.categoryName + ' ' + category.groupName).toLocaleLowerCase('es').includes(search.trim().toLocaleLowerCase('es'));
    return matchesText && (!overOnly || (category.availableMinor ?? 0) < 0);
  });
  const displayedBudget = budget?.month === month ? budget : null;
  const showingLastRead = budgetRead?.generation !== reloadKey;

  useEffect(() => {
    if (editingId) allocationInput.current?.focus();
  }, [editingId]);
  useEffect(() => {
    if (!rowToFocus || !displayedBudget) return;
    document.getElementById('budget-category-' + rowToFocus)?.focus();
    setRowToFocus('');
  }, [rowToFocus, displayedBudget]);

  function closeEditor() {
    setEditingId('');
    setAllocationError('');
    if (editTrigger.current?.isConnected && !editTrigger.current.disabled) editTrigger.current.focus();
    else document.getElementById('budget-detail-heading')?.focus();
  }

  function edit(category: BudgetCategory, trigger: HTMLButtonElement) {
    editTrigger.current = trigger;
    setEditingId(category.categoryId);
    setAllocation(category.budgetedMinor === null ? '' : (category.budgetedMinor / 100).toFixed(2).replace('.', ','));
    setAllocationError('');
    setNotice('');
  }

  function showCategory(categoryId: string) {
    setSearch('');
    setOverOnly(false);
    setRowToFocus(categoryId);
  }

  async function saveAllocation(category: BudgetCategory) {
    if (saving) return;
    const amountMinor = parseAllocation(allocation);
    if (amountMinor === null) {
      setAllocationError('Introduce una asignación igual o superior a cero, con un máximo de dos decimales.');
      return;
    }
    setSaving(true);
    setAllocationError('');
    setNotice('');
    try {
      const response = await fetch('/api/v1/budgets/' + encodeURIComponent(month) + '/' + encodeURIComponent(category.categoryId), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ amountMinor }),
      });
      const payload = await response.json().catch(() => ({})) as ApiResponse<{ updated: boolean }>;
      if (!response.ok) throw new Error(payload.error?.message ?? 'Actual Budget no ha aceptado el cambio.');
      closeEditor();
      setNotice('Asignación actualizada en Actual Budget.');
      setReloadKey((value) => value + 1);
      onBudgetUpdated();
    } catch (cause) {
      setAllocationError(cause instanceof Error ? cause.message : 'No se ha podido actualizar la asignación.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="content-section budget-page" aria-labelledby="budget-heading">
      <h2 className="sr-only" id="budget-heading">Presupuestos por categoría</h2>
      <BudgetMonthPicker month={month} saving={saving} alertWritePending={alertWritePending} onChange={(value) => {
        setEditingId('');
        setAllocationError('');
        setMonth(value);
        setReloadKey((key) => key + 1);
        setNotice('');
        setError('');
      }} />
      {loading ? <LoadingState message="Consultando el presupuesto de Actual Budget…" compact /> : null}
      {error ? <FeedbackMessage tone="error" title="No se ha podido consultar el presupuesto"
        action={<button className="button secondary" type="button" onClick={() => setReloadKey((value) => value + 1)}>Reintentar</button>}>{error}</FeedbackMessage> : null}
      {notice ? <FeedbackMessage tone="success">{notice}</FeedbackMessage> : null}
      {displayedBudget ? (
        <>
          {showingLastRead ? <p className="form-alert warning">
            <strong>Importes de la última consulta.</strong> Todavía no se han confirmado los importes actualizados de este mes.
          </p> : null}
          <BudgetMonthSummary totals={displayedBudget.totals} currency={currency} />
          <div className="panel budget-panel">
            <div className="panel-heading"><h3 id="budget-detail-heading" tabIndex={-1}>Categorías de gasto</h3><span className="budget-attention">{overCount === 1 ? '1 categoría en negativo' : overCount + ' categorías en negativo'}</span></div>
            {expenseCategories.length > 0 ? <div className="budget-filter-bar">
              <label className="field-label">Buscar categorías<input ref={searchInput} type="search" value={search} onChange={(event) => setSearch(event.currentTarget.value)} /></label>
              <label className="check-field"><input type="checkbox" checked={overOnly} onChange={(event) => setOverOnly(event.currentTarget.checked)} /> Solo con saldo negativo</label>
              <span role="status">{shown.length} de {expenseCategories.length} categorías</span>
            </div> : null}
            {editingCategory ? <BudgetAllocationEditor editingCategory={editingCategory} month={month} allocation={allocation} saving={saving}
              allocationError={allocationError} inputRef={allocationInput} onChange={setAllocation} onSave={() => { void saveAllocation(editingCategory); }} onCancel={closeEditor} /> : null}
            {shown.length > 0 ? <BudgetLedger categories={shown} currency={currency} busy={saving || loading || Boolean(error) || showingLastRead} onEdit={edit} /> : (
              <EmptyState title={expenseCategories.length ? 'No hay categorías con estos filtros' : 'No hay categorías de gasto en este mes'}
                body={expenseCategories.length ? 'Prueba otro nombre o desactiva el filtro de saldo negativo.' : 'Comprueba que el mes contiene categorías de gasto visibles en Actual Budget.'}
                action={expenseCategories.length ? <button className="button secondary" type="button" onClick={() => { setSearch(''); setOverOnly(false); searchInput.current?.focus(); }}>Limpiar filtros</button> : undefined} />
            )}
          </div>
          <div className="panel budget-explainer">
            <p>Los cambios confirmados se guardan en Actual Budget.</p>
            <details><summary>Cómo interpretar los importes</summary>
              <p>«Disponible» es el saldo de la categoría que informa Actual y puede incluir arrastres. «Asignado menos gastado» compara los dos importes de este mes; no es el saldo de tus cuentas.</p>
              <p>Si Actual no distingue entre una asignación omitida y un cero explícito, se muestra como desconocida en lugar de deducir un importe.</p>
              {displayedBudget.notes.map((note) => <p key={note}>{note}</p>)}
            </details>
          </div>
        </>
      ) : null}
      <BudgetAlertsPanel key={month} month={month} currency={currency} onCategoryLink={showCategory} onWritePending={setAlertWritePending} />
    </section>
  );
}
