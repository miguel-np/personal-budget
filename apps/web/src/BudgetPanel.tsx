import { SearchField } from './SearchField.js';
import { DateField } from './DateField.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { EmptyState, FeedbackMessage, LoadingState } from './AsyncStates.js';
import { useConfirm } from './ConfirmDialog.js';
import { BudgetAlertsPanel } from './BudgetAlertsPanel.js';
import { BudgetLedger, type BudgetCategory } from './BudgetLedger.js';
import { BudgetAllocationEditor, BudgetMonthSummary, type BudgetTotals } from './BudgetDetails.js';
import { parseBudgetAllocation } from './budget-allocation-amount.js';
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
async function getBudget(month: string, signal?: AbortSignal): Promise<BudgetData> {
  const response = await fetch('/api/v1/budgets/' + encodeURIComponent(month), {
    headers: { Accept: 'application/json' }, ...(signal ? { signal } : {}),
  });
  const payload = await response.json().catch(() => ({})) as ApiResponse<BudgetData>;
  if (!response.ok) throw new Error(payload.error?.message ?? 'No se ha podido consultar el presupuesto.');
  if (!payload.data) throw new Error('La API no devolvió un presupuesto válido.');
  return payload.data;
}
function allocationChanged(value: string, original: string): boolean {
  if (value === original) return false;
  const amount = parseBudgetAllocation(value);
  return amount === null || amount !== parseBudgetAllocation(original);
}

function BudgetMonthPicker({ month, saving, alertWritePending, onChange }: {
  month: string; saving: boolean; alertWritePending: boolean; onChange: (month: string, trigger: HTMLInputElement) => void;
}) {
  const disabled = saving || alertWritePending;
  return <>
    <div className="budget-month-control">
      <label className="field-label month-picker">Mes del presupuesto<DateField type="month" value={month} disabled={disabled}
        aria-describedby={alertWritePending ? 'budget-alert-write-status' : undefined} onValueChange={(value, input) => {
          if (!disabled && /^\d{4}-\d{2}$/.test(value)) onChange(value, input);
        }} /></label>
    </div>
    {alertWritePending ? <p id="budget-alert-write-status" role="status">Espera a que termine el cambio en los avisos antes de elegir otro mes.</p> : null}
  </>;
}

export function BudgetPanel({ currency, onBudgetUpdated }: { currency: string; onBudgetUpdated: () => void }) {
  const { confirm } = useConfirm();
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
  const originalAllocation = useRef('');
  const pendingDiscard = useRef(false);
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

  async function confirmDiscard(trigger: HTMLElement): Promise<boolean> {
    pendingDiscard.current = true;
    trigger.focus();
    try {
      return await confirm('¿Descartar los cambios de asignación?',
        'El importe escrito aún no se ha guardado. Cambiar de categoría o de mes no modifica el presupuesto.',
        'Descartar cambios') && trigger.isConnected;
    } finally {
      pendingDiscard.current = false;
    }
  }

  async function edit(category: BudgetCategory, trigger: HTMLButtonElement): Promise<void> {
    if (pendingDiscard.current || saving) return;
    if (editingId === category.categoryId) {
      editTrigger.current = trigger;
      allocationInput.current?.focus();
      return;
    }
    const dirty = Boolean(editingId) && allocationChanged(allocation, originalAllocation.current);
    if (dirty && !await confirmDiscard(trigger)) return;
    const initial = category.budgetedMinor === null ? '' : (category.budgetedMinor / 100).toFixed(2).replace('.', ',');
    editTrigger.current = trigger;
    originalAllocation.current = initial;
    setEditingId(category.categoryId);
    setAllocation(initial);
    setAllocationError('');
    setNotice('');
    if (dirty) window.setTimeout(() => {
      // The dialog returns focus to its opener first, including on confirmation.
      if (document.activeElement === trigger || document.activeElement === document.body) allocationInput.current?.focus();
    }, 0);
  }

  async function changeBudgetMonth(value: string, trigger: HTMLInputElement): Promise<void> {
    if (value === month || saving || alertWritePending || pendingDiscard.current) return;
    if (editingId && allocationChanged(allocation, originalAllocation.current) && !await confirmDiscard(trigger)) return;
    setEditingId('');
    setAllocationError('');
    setMonth(value);
    setReloadKey((key) => key + 1);
    setNotice('');
    setError('');
  }

  function showCategory(categoryId: string) {
    setSearch('');
    setOverOnly(false);
    setRowToFocus(categoryId);
  }

  async function saveAllocation(category: BudgetCategory) {
    if (saving || pendingDiscard.current) return;
    const amountMinor = parseBudgetAllocation(allocation);
    if (amountMinor === null) {
      setAllocationError('Introduce una asignación válida entre 0 y 1.000.000.000.000, con hasta dos decimales y sin símbolos de moneda. Para evitar confusiones, escribe los miles sin separar (por ejemplo, 1000 o 1234,56).');
      allocationInput.current?.focus();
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
      if (!response.ok) throw new Error(payload.error?.message ?? 'No se ha podido guardar el cambio en el presupuesto.');
      closeEditor();
      setNotice('Asignación guardada en el presupuesto.');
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
      <BudgetMonthPicker month={month} saving={saving} alertWritePending={alertWritePending}
        onChange={(value, trigger) => { void changeBudgetMonth(value, trigger); }} />
      {loading ? <LoadingState message="Cargando el presupuesto…" compact /> : null}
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
              <SearchField label="Buscar categorías" inputRef={searchInput} placeholder="Nombre de la categoría" value={search} onChange={setSearch} />
              <label className="check-field"><input type="checkbox" checked={overOnly} onChange={(event) => setOverOnly(event.currentTarget.checked)} /> Solo con saldo negativo</label>
              <span role="status">{shown.length} de {expenseCategories.length} categorías</span>
            </div> : null}
            {editingCategory ? <BudgetAllocationEditor currency={currency} editingCategory={editingCategory} month={month} allocation={allocation} saving={saving}
              allocationError={allocationError} inputRef={allocationInput} onChange={setAllocation} onSave={() => { void saveAllocation(editingCategory); }} onCancel={closeEditor} /> : null}
            {shown.length > 0 ? <BudgetLedger categories={shown} currency={currency} busy={saving || loading || Boolean(error) || showingLastRead} onEdit={(category, trigger) => { void edit(category, trigger); }} /> : (
              <EmptyState title={expenseCategories.length ? 'No hay categorías con estos filtros' : 'No hay categorías de gasto en este mes'}
                body={expenseCategories.length ? 'Prueba otro nombre o desactiva el filtro de saldo negativo.' : 'Comprueba si hay categorías de gasto visibles este mes.'}
                action={expenseCategories.length ? <button className="button secondary" type="button" onClick={() => { setSearch(''); setOverOnly(false); searchInput.current?.focus(); }}>Limpiar filtros</button> : undefined} />
            )}
          </div>
          <div className="panel budget-explainer">
            <p>Los cambios confirmados se guardan en el presupuesto.</p>
            <details><summary>Cómo interpretar los importes</summary>
              <p>«Disponible» es el saldo de la categoría y puede incluir arrastres. «Asignado menos gastado» compara los dos importes de este mes; no es el saldo de tus cuentas.</p>
              <p>Si los datos no permiten distinguir entre un cero y una asignación omitida, verás «Desconocido».</p>
              {displayedBudget.notes.map((note) => <p key={note}>{note}</p>)}
            </details>
          </div>
        </>
      ) : null}
      <BudgetAlertsPanel key={month} month={month} currency={currency} onCategoryLink={showCategory} onWritePending={setAlertWritePending} />
    </section>
  );
}
