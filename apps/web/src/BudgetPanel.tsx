import { readCatalog } from './category-catalog.js';
import { LedgerManagement } from './LedgerManagement.js';
import { CategoryCatalog } from './CategoryCatalog.js';
import type { CatalogCategory } from './category-catalog.js';
import type { MovementBudgetSnapshot } from './movement-budget-snapshot.js';
import { SearchField } from './SearchField.js';
import { DateField } from './DateField.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { EmptyState, FeedbackMessage, LoadingState } from './AsyncStates.js';
import { useConfirm } from './ConfirmDialog.js';
import { BudgetAlertsPanel, type AlertsData } from './BudgetAlertsPanel.js';
import { BudgetEarlyWarnings } from './BudgetEarlyWarnings.js';
import { BudgetLedger, HistoricalBudgetCategories, type BudgetCategory } from './BudgetLedger.js';
import { BudgetAllocationEditor, BudgetMonthSummary, type BudgetTotals } from './BudgetDetails.js';
import { parseBudgetAllocation } from './budget-allocation-amount.js';
import { monthInLocation } from './review-navigation.js';
import './budget-editorial.css';

interface BudgetData {
  month: string;
  currency: string;
  totals: BudgetTotals;
  presentation?: unknown;
  categories: BudgetCategory[];
  notes: string[];
}
interface PendingAllocation {
  month: string;
  categoryId: string;
  amountMinor: number;
  currency: string;
}
interface ApiResponse<T> {
  data?: T;
  error?: { code?: string; message?: string };
}
function localMonth(): string {
  const now = new Date();
  return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
}
function budgetMatches(data: BudgetData | undefined, month: string, currency: string): data is BudgetData {
  return data?.month === month && data.currency === currency;
}

async function getBudget(month: string, currency: string, signal?: AbortSignal, cache: RequestCache = 'default'): Promise<BudgetData> {
  const response = await fetch('/api/v1/budgets/' + encodeURIComponent(month) + '?includeHidden=true', {
    headers: { Accept: 'application/json' }, cache, ...(signal ? { signal } : {}),
  });
  const payload = await response.json().catch(() => ({})) as ApiResponse<BudgetData>;
  if (!response.ok) throw new Error(payload.error?.message ?? 'No se ha podido consultar el presupuesto.');
  if (!budgetMatches(payload?.data, month, currency)) throw new Error('La API no devolvió un presupuesto válido para el mes y la divisa consultados.');
  return payload.data;
}
function allocationAcknowledged(value: unknown, pending: PendingAllocation): boolean {
  if (!value || typeof value !== 'object') return false;
  const receipt = value as Record<string, unknown>;
  return receipt.updated === true && receipt.month === pending.month &&
    receipt.categoryId === pending.categoryId && receipt.amountMinor === pending.amountMinor;
}

function knownMinor(value: unknown): boolean {
  return value === null || (typeof value === 'number' && Number.isSafeInteger(value));
}

function validReadbackCategory(category: BudgetCategory): boolean {
  return Boolean(category && typeof category.categoryId === 'string' && typeof category.categoryName === 'string' &&
    typeof category.groupName === 'string' && typeof category.isIncome === 'boolean' && typeof category.hidden === 'boolean' &&
    knownMinor(category.budgetedMinor) && knownMinor(category.spentMinor) && knownMinor(category.availableMinor) &&
    (category.percentUsed === null || Number.isFinite(category.percentUsed)) &&
    ['budgeted', 'zero', 'unbudgeted', 'unknown'].includes(category.state));
}

function validReadback(data: BudgetData): boolean {
  const totals = data.totals;
  return Boolean(totals && [totals.totalBudgetedMinor, totals.totalSpentMinor, totals.totalBalanceMinor,
    totals.totalIncomeMinor, totals.incomeAvailableMinor, totals.toBudgetMinor].every(knownMinor) &&
    Array.isArray(data.notes) && data.notes.every((note) => typeof note === 'string') &&
    Array.isArray(data.categories) && data.categories.every(validReadbackCategory));
}

function readbackCategory(data: BudgetData, pending: PendingAllocation): BudgetCategory | null {
  if (!budgetMatches(data, pending.month, pending.currency) || !validReadback(data)) return null;
  const matches = data.categories.filter((category) => category?.categoryId === pending.categoryId);
  const category = matches.length === 1 ? matches[0]! : null;
  if (!category || category.isIncome !== false || category.hidden !== false) return null;
  const amount = category.budgetedMinor;
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount)) return null;
  if (category.state === 'unbudgeted' || category.state === 'zero') return amount === 0 ? category : null;
  return category.state === 'budgeted' && amount !== 0 ? category : null;
}

function budgetEditorOwnsFocus(): boolean {
  return document.activeElement === document.body || Boolean(document.activeElement?.closest('.budget-editor'));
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

function BudgetCatalogManagement({ budget, month, blocked, busy, onBusy, onRefresh }: {
  budget: MovementBudgetSnapshot | null;
  month: string;
  blocked: boolean;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onRefresh: (categories: CatalogCategory[]) => void;
}) {
  return <>
    <LedgerManagement key={month + budget?.movementContext} budget={budget} month={month} disabled={blocked || busy}
      onSaved={async () => { const latest = await readCatalog(budget); onRefresh(latest.categories); }} />
    <CategoryCatalog budget={budget} disabled={blocked} onBusy={onBusy} onRefresh={onRefresh} />
  </>;
}

export function BudgetPanel({ currency, movementBudget, onCatalogRefresh, onBudgetUpdated }: { currency: string; movementBudget: MovementBudgetSnapshot | null; onCatalogRefresh: (categories: CatalogCategory[]) => void; onBudgetUpdated: () => void }) {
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
  const editorContext = useRef({ month, categoryId: editingId, currency });
  useLayoutEffect(() => { editorContext.current = { month, categoryId: editingId, currency }; }, [month, editingId, currency]);
  const [allocation, setAllocation] = useState('');
  const [saving, setSaving] = useState(false);
  const writeInFlight = useRef(false);
  const checkInFlight = useRef(false);
  const [unconfirmed, setUnconfirmed] = useState<PendingAllocation | null>(null);
  const [checkingAllocation, setCheckingAllocation] = useState(false);
  const [readbackNotice, setReadbackNotice] = useState('');
  const checkAllocationButton = useRef<HTMLButtonElement>(null);
  const [alertWritePending, setAlertWritePending] = useState(false);
  const [alertEvaluation, setAlertEvaluation] = useState<AlertsData | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [catalogRevision, setCatalogRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    void getBudget(month, currency, controller.signal)
      .then((data) => { if (!controller.signal.aborted) setBudgetRead({ data, generation: reloadKey }); })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'No se ha podido cargar el presupuesto.');
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [month, currency, reloadKey]);

  const expenseCategories = useMemo(() =>
    (budget?.categories ?? [])
      .filter((category) => !category.isIncome)
      .sort((left, right) => left.groupName.localeCompare(right.groupName, 'es') || left.categoryName.localeCompare(right.categoryName, 'es')),
  [budget]);
  const activeCategories = expenseCategories.filter(category => !category.hidden);
  const historicalCategories = expenseCategories.filter(category => category.hidden);
  const editingCategory = activeCategories.find((category) => category.categoryId === editingId);
  const overCount = activeCategories.filter((category) => (category.availableMinor ?? 0) < 0).length;
  const shown = activeCategories.filter((category) => {
    const matchesText = (category.categoryName + ' ' + category.groupName).toLocaleLowerCase('es').includes(search.trim().toLocaleLowerCase('es'));
    return matchesText && (!overOnly || (category.availableMinor ?? 0) < 0);
  });
  const displayedBudget = budgetMatches(budget, month, currency) ? budget : null;
  const budgetReadStale = budgetRead?.generation !== reloadKey;
  const showingLastRead = budgetReadStale || Boolean(unconfirmed);
  const allocationLocked = saving || checkingAllocation || Boolean(unconfirmed);
  const ledgerBusy = [allocationLocked, loading, Boolean(error), showingLastRead, catalogBusy].some(Boolean);
  const editorBlocked = [catalogBusy, budgetReadStale, loading, Boolean(error)].some(Boolean);
  const monthLocked = [allocationLocked, catalogBusy].some(Boolean);
  const catalogBlocked = [allocationLocked, alertWritePending].some(Boolean);

  useEffect(() => {
    if (editingId) allocationInput.current?.focus();
  }, [editingId]);
  useEffect(() => {
    if (!budgetEditorOwnsFocus()) return;
    if (unconfirmed && !checkingAllocation) checkAllocationButton.current?.focus();
    if (!unconfirmed && readbackNotice && !checkingAllocation) allocationInput.current?.focus();
  }, [unconfirmed, checkingAllocation, readbackNotice]);
  useEffect(() => {
    if (!rowToFocus || !displayedBudget) return;
    document.getElementById('budget-category-' + rowToFocus)?.focus();
    setRowToFocus('');
  }, [rowToFocus, displayedBudget]);

  function closeEditor() {
    setEditingId('');
    setAllocationError('');
    setReadbackNotice('');
    if (!budgetEditorOwnsFocus()) return;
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
    if (pendingDiscard.current || ledgerBusy) return;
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
    setReadbackNotice('');
    setNotice('');
    if (dirty) window.setTimeout(() => {
      // The dialog returns focus to its opener first, including on confirmation.
      if (document.activeElement === trigger || document.activeElement === document.body) allocationInput.current?.focus();
    }, 0);
  }

  async function changeBudgetMonth(value: string, trigger: HTMLInputElement): Promise<void> {
    if (value === month || monthLocked || alertWritePending || pendingDiscard.current) return;
    if (editingId && allocationChanged(allocation, originalAllocation.current) && !await confirmDiscard(trigger)) return;
    setEditingId('');
    setAllocationError('');
    setReadbackNotice('');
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

  function matchesEditorContext(pending: PendingAllocation): boolean {
    const current = editorContext.current;
    return current.month === pending.month && current.categoryId === pending.categoryId && current.currency === pending.currency;
  }

  function markUnconfirmed(pending: PendingAllocation) {
    setUnconfirmed(pending);
    setAllocationError('No se ha podido confirmar la asignación. Comprueba el importe actual antes de volver a guardar.');
  }

  async function saveAllocation(category: BudgetCategory) {
    if (ledgerBusy || writeInFlight.current || pendingDiscard.current) return;
    const amountMinor = parseBudgetAllocation(allocation);
    if (amountMinor === null) {
      setAllocationError('Introduce una asignación válida entre 0 y 1.000.000.000.000, con hasta dos decimales y sin símbolos de moneda. Para evitar confusiones, escribe los miles sin separar (por ejemplo, 1000 o 1234,56).');
      allocationInput.current?.focus();
      return;
    }
    const pending = { month, categoryId: category.categoryId, amountMinor, currency };
    writeInFlight.current = true;
    setSaving(true);
    setAllocationError('');
    setReadbackNotice('');
    setNotice('');
    try {
      const response = await fetch('/api/v1/budgets/' + encodeURIComponent(pending.month) + '/' + encodeURIComponent(pending.categoryId), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ amountMinor }),
      });
      const payload = await response.json().catch(() => null) as ApiResponse<unknown> | null;
      if (!response.ok) {
        if (response.status >= 400 && response.status < 500 && response.status !== 408 &&
            typeof payload?.error?.code === 'string' && payload.error.code.trim()) {
          setAllocationError(typeof payload.error.message === 'string' ? payload.error.message : 'La API local rechazó la asignación.');
        } else markUnconfirmed(pending);
        return;
      }
      if (!allocationAcknowledged(payload?.data, pending) || !matchesEditorContext(pending)) {
        markUnconfirmed(pending);
        return;
      }
      closeEditor();
      setNotice('Asignación guardada en el presupuesto.');
      setReloadKey((value) => value + 1);
      onBudgetUpdated();
    } catch {
      markUnconfirmed(pending);
    } finally {
      writeInFlight.current = false;
      setSaving(false);
    }
  }

  async function checkUnconfirmedAllocation() {
    const pending = unconfirmed;
    if (!pending || saving || checkInFlight.current) return;
    if (!matchesEditorContext(pending)) {
      setAllocationError('El contexto de la asignación ha cambiado. No se puede confirmar el importe anterior.');
      return;
    }
    checkInFlight.current = true;
    setCheckingAllocation(true);
    setAllocationError('');
    try {
      const data = await getBudget(pending.month, pending.currency, undefined, 'no-store');
      const category = readbackCategory(data, pending);
      if (!category || !matchesEditorContext(pending)) throw new Error('La asignación no está disponible en la consulta del mes.');
      setBudgetRead({ data, generation: reloadKey });
      setUnconfirmed(null);
      setError('');
      onBudgetUpdated();
      if (category.state !== 'unbudgeted' && category.budgetedMinor === pending.amountMinor) {
        closeEditor();
        setNotice('La consulta confirma la asignación actual.');
      } else {
        originalAllocation.current = category.state === 'unbudgeted' || category.budgetedMinor === null
          ? '' : (category.budgetedMinor / 100).toFixed(2).replace('.', ',');
        setReadbackNotice('La consulta no confirma la asignación solicitada. Revisa el importe y el estado de la categoría antes de guardar de nuevo.');
      }
    } catch {
      setAllocationError('No se ha podido confirmar la asignación mediante la consulta. Comprueba el presupuesto actual y vuelve a comprobar sin perder el borrador.');
    } finally {
      checkInFlight.current = false;
      setCheckingAllocation(false);
    }
  }

  async function leaveUnconfirmedAllocation() {
    if (!unconfirmed || checkingAllocation || pendingDiscard.current) return;
    pendingDiscard.current = true;
    try {
      const confirmed = await confirm('¿Cerrar sin comprobar la asignación?',
        'Es posible que la asignación se haya guardado. Cerrar solo descarta el borrador y no revierte un posible cambio. Se volverá a consultar el presupuesto antes de editar.',
        'Cerrar sin comprobar');
      if (!confirmed) return;
      setUnconfirmed(null);
      setReloadKey((value) => value + 1);
      closeEditor();
      window.setTimeout(() => {
        if (document.activeElement === document.body) document.getElementById('budget-detail-heading')?.focus();
      }, 0);
    } finally { pendingDiscard.current = false; }
  }

  return (
    <section className="content-section budget-page" aria-labelledby="budget-heading">
      <h2 className="sr-only" id="budget-heading">Presupuestos por categoría</h2>
      <BudgetMonthPicker month={month} saving={monthLocked} alertWritePending={alertWritePending}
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
          <BudgetMonthSummary totals={displayedBudget.totals} presentation={displayedBudget.presentation} currency={currency} />
          {!ledgerBusy ? <BudgetEarlyWarnings data={alertEvaluation} categories={activeCategories} month={month}
            currency={currency} onCategory={showCategory} /> : null}
          <div className="panel budget-panel">
            <div className="panel-heading"><h3 id="budget-detail-heading" tabIndex={-1}>Categorías de gasto</h3><span className="budget-attention">{overCount === 1 ? '1 categoría en negativo' : overCount + ' categorías en negativo'}</span></div>
            {activeCategories.length > 0 ? <div className="budget-filter-bar">
              <SearchField label="Buscar categorías" inputRef={searchInput} placeholder="Nombre de la categoría" value={search} onChange={setSearch} />
              <label className="check-field"><input type="checkbox" checked={overOnly} onChange={(event) => setOverOnly(event.currentTarget.checked)} /> Solo con saldo negativo</label>
              <span role="status">{shown.length} de {activeCategories.length} categorías activas</span>
            </div> : null}
            {editingCategory ? <BudgetAllocationEditor currency={currency} editingCategory={editingCategory} month={month} allocation={allocation} saving={saving}
              blocked={editorBlocked} unconfirmed={Boolean(unconfirmed)} checking={checkingAllocation} readbackNotice={readbackNotice} checkRef={checkAllocationButton}
              allocationError={allocationError} inputRef={allocationInput} onChange={setAllocation} onSave={() => { void saveAllocation(editingCategory); }}
              onCheck={() => { void checkUnconfirmedAllocation(); }} onLeave={() => { void leaveUnconfirmedAllocation(); }} onCancel={closeEditor} /> : null}
            {shown.length > 0 ? <BudgetLedger categories={shown} currency={currency} busy={ledgerBusy} onEdit={(category, trigger) => { void edit(category, trigger); }} /> : (
              <EmptyState title={activeCategories.length ? 'No hay categorías con estos filtros' : 'No hay categorías de gasto activas en este mes'}
                body={activeCategories.length ? 'Prueba otro nombre o desactiva el filtro de saldo negativo.' : 'Las categorías ocultas se pueden consultar en el historial.'}
                action={activeCategories.length ? <button className="button secondary" type="button" onClick={() => { setSearch(''); setOverOnly(false); searchInput.current?.focus(); }}>Limpiar filtros</button> : undefined} />
            )}
            <HistoricalBudgetCategories categories={historicalCategories} currency={currency} />
          </div>
          <div className="panel budget-explainer">
            <p>Los cambios confirmados se guardan en el presupuesto.</p>
            <details><summary>Cómo interpretar los importes</summary>
              <p>«Disponible» es el saldo de la categoría y puede incluir arrastres. El saldo del presupuesto procede de Actual y el gasto neto descuenta los reembolsos.</p>
              <p>Si los datos no permiten distinguir entre un cero y una asignación omitida, verás «Desconocido».</p>
              {displayedBudget.notes.map((note) => <p key={note}>{note}</p>)}
            </details>
          </div>
        </>
      ) : null}
      <BudgetCatalogManagement budget={movementBudget} month={month} blocked={catalogBlocked} busy={catalogBusy} onBusy={setCatalogBusy}
        onRefresh={current => { onCatalogRefresh(current); setReloadKey(value => value + 1); setCatalogRevision(value => value + 1); }} />
      <BudgetAlertsPanel key={month} month={month} currency={currency} catalogRevision={catalogRevision} catalogBusy={catalogBusy} onCategoryLink={showCategory} onWritePending={setAlertWritePending} onEvaluation={setAlertEvaluation} />
    </section>
  );
}
