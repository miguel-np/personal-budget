import { LedgerManagement } from './LedgerManagement.js';
import { DateField } from './DateField.js';
import { MovementSelectionTarget } from './MovementSelectionTarget.js';
import { useMovementBatch } from './use-movement-batch.js';
import { useMovementExport } from './use-movement-export.js';
import { canBulkCategorize, canEdit, requestJson, transactionDescription, type MovementTransaction, type MovementManagerProps } from './movement-data.js';
import { movementEditSuccessNotice } from './movement-edit-notice.js';
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type Ref } from 'react';
import { EmptyState } from './AsyncStates.js';
import { FormAlert } from './MovementFormAlert.js';
import { MovementHistoryActions } from './MovementHistoryActions.js';
import { formatCivilDate, formatMoney } from './finance-format.js';
import { parseAmountInput } from './ledger-amount.js';
import { MissingConversion, MovementEditAmount, nativeLedgerAmount } from './movement-ledger-amount.js';
interface EditDraft {
  date: string;
  amount: string;
  concept: string;
  categoryId: string;
  notes: string;
  cleared: boolean;
}
interface UpdateFields {
  date?: string;
  amount?: number;
  imported_payee?: string;
  category?: string | null;
  notes?: string;
  cleared?: boolean;
}


function amountInput(amountMinor: number, locale: 'es-ES' | 'en-GB'): string {
  const value = Math.abs(amountMinor);
  const sign = amountMinor < 0 ? '-' : '';
  const separator = locale === 'es-ES' ? ',' : '.';
  return sign + Math.floor(value / 100).toString() + separator + String(value % 100).padStart(2, '0');
}
function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [yearText, monthText, dayText] = value.split('-');
  const date = new Date(Number(yearText), Number(monthText) - 1, Number(dayText), 12);
  return date.getFullYear() === Number(yearText) && date.getMonth() === Number(monthText) - 1 && date.getDate() === Number(dayText);
}
function SortDirectionIcon({ ascending }: { ascending: boolean }) {
  return (
    <svg key={String(ascending)} className="sort-indicator" aria-hidden="true" focusable="false" viewBox="0 0 16 16" fill="none">
      <path
        d={ascending ? 'M8 12V4m-3 3 3-3 3 3' : 'M8 4v8m-3-3 3 3 3-3'}
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function MovementToolbar({ batch, exportState }: { batch: ReturnType<typeof useMovementBatch>; exportState: ReturnType<typeof useMovementExport> }) {
  const { selectedTransactions, selectableTransactions, expenseCategories, batchCategoryId, batchPreview, batchBusy, batchError, batchNotice,
    selectCategory, previewBatch, commitBatch } = batch;
  const { exportBusy, exportMessage, exportError, exportPreview, prepareExport, downloadExport, cancelExport } = exportState;
  return (
    <div className="movement-actions-toolbar panel">
    <MovementHistoryActions selectedCount={selectedTransactions.length} hasEligibleExpenses={selectableTransactions.length > 0}
      expenseCategories={expenseCategories} categoryId={batchCategoryId} previewReady={batchPreview} batchBusy={batchBusy}
      exportBusy={exportBusy} onExport={() => { void prepareExport(); }}
      onSelectCategory={selectCategory}
      onReview={() => { void previewBatch(); }} onConfirm={(trigger) => { void commitBatch(trigger); }} />
    {batchError ? <FormAlert error>{batchError}</FormAlert> : null}
    {batchNotice ? <FormAlert>{batchNotice}</FormAlert> : null}
    {exportError ? <FormAlert error>{exportError}</FormAlert> : null}
    {exportMessage ? <FormAlert>{exportMessage}</FormAlert> : null}
    {exportPreview ? (
      <section className="confirmation-panel export-preview" aria-label="Previsualización de exportación de movimientos">
        <h4>Previsualización — todavía no se ha creado ningún archivo</h4>
        <dl className="export-preview-metadata">
          <div><dt>Periodo</dt><dd>{exportPreview.filters.startDate} — {exportPreview.filters.endDate}</dd></div>
          <div><dt>Cuenta</dt><dd>{exportPreview.filters.account}</dd></div>
          <div><dt>Categoría</dt><dd>{exportPreview.filters.category}</dd></div>
          <div><dt>Búsqueda</dt><dd>{exportPreview.filters.search || 'Sin búsqueda textual'}</dd></div>
          <div><dt>Sin categoría</dt><dd>{exportPreview.filters.uncategorizedOnly ? 'Sí' : 'No'}</dd></div>
          <div><dt>Resultados</dt><dd>{exportPreview.rows.length} {exportPreview.rows.length === 1 ? 'movimiento' : 'movimientos'}</dd></div>
          <div><dt>Ámbito guardado</dt><dd>{exportPreview.filters.accountScope}</dd></div>
        </dl>
        <p className="setting-hint">CSV: UTF-8 con BOM, separador punto y coma, fechas ISO y cantidades enteras en unidades menores. JSON conserva identificadores, relaciones e información de conversión disponible. La exportación es local y no sustituye a una copia de seguridad completa. XLSX conserva fechas y cantidades en celdas tipadas y añade una hoja de criterios; el PDF imprimible está limitado a 1.000 movimientos. Texto y notas nunca se interpretan como fórmulas.</p>
        <div className="button-row">
          <button className="button primary" type="button" aria-disabled={exportBusy} onClick={() => { void downloadExport('xlsx'); }}>Descargar Excel (XLSX)</button>
          <button className="button secondary" type="button" aria-disabled={exportBusy} onClick={() => { void downloadExport('pdf'); }}>Imprimir / Guardar como PDF</button>
          <button className="button secondary" type="button" aria-disabled={exportBusy} onClick={() => { void downloadExport('csv'); }}>Descargar CSV</button>
          <button className="button secondary" type="button" aria-disabled={exportBusy} onClick={() => { void downloadExport('json'); }}>Descargar JSON</button>
          <button className="button secondary" type="button" onClick={cancelExport}>Cancelar</button>
        </div>
      </section>
    ) : null}
      </div>
  );
}


function MovementTable({ props, batch, accountNames, openEditor }: {
  props: MovementManagerProps; batch: ReturnType<typeof useMovementBatch>; accountNames: Map<string, string>; openEditor: (transaction: MovementTransaction) => void;
}) {
  const { transactions, categories, currency, locale, sortKey, sortAscending, onSort } = props;
  const { selectedIds, selectAll, selectRow, batchBusy, allSelectableSelected } = batch;
  return transactions.length === 0 ? <EmptyState title="No se han encontrado movimientos" body="Prueba con otro periodo o ajusta los filtros."
    action={<a className="button secondary" href="#movement-filters">Revisar filtros</a>} /> : (
    <div className="table-wrap" role="region" aria-label="Movimientos paginados" tabIndex={0}>
      <table className="transactions-table"><caption className="sr-only">Movimientos de la página actual</caption>
        <thead><tr>
          <th scope="col"><MovementSelectionTarget name="Seleccionar todos los gastos ordinarios de esta página" checked={allSelectableSelected}
            disabled={batchBusy} onChange={event => selectAll(event.currentTarget.checked)} /></th>
          <th scope="col" aria-sort={sortKey === 'date' ? (sortAscending ? 'ascending' : 'descending') : undefined}>
            <button type="button" className="sort-button" onClick={() => onSort('date')}>
              Fecha{sortKey === 'date' ? <SortDirectionIcon ascending={sortAscending} /> : null}
            </button>
          </th>
          <th scope="col" aria-sort={sortKey === 'description' ? (sortAscending ? 'ascending' : 'descending') : undefined}>
            <button type="button" className="sort-button" onClick={() => onSort('description')}>
              Descripción{sortKey === 'description' ? <SortDirectionIcon ascending={sortAscending} /> : null}
            </button>
          </th>
          <th scope="col">Cuenta</th><th scope="col">Categoría</th>
          <th className="ledger-amount-heading" scope="col" aria-sort={sortKey === 'amount' ? (sortAscending ? 'ascending' : 'descending') : undefined}>
            <button type="button" className="sort-button" onClick={() => onSort('amount')}>
              Importe{sortKey === 'amount' ? <SortDirectionIcon ascending={sortAscending} /> : null}
            </button>
          </th>
          <th scope="col">Estado</th><th scope="col">Acción</th>
        </tr></thead>
        <tbody>{transactions.map((transaction) => {
          const category = categories.find((item) => item.id === transaction.category);
          const editable = canEdit(transaction);
          const bulkSelectable = canBulkCategorize(transaction);
          const description = transactionDescription(transaction);
          const reason = transaction.transfer_id ? 'Edita las dos partes de la transferencia juntas.' : 'Los movimientos divididos se protegen para evitar perder o duplicar apuntes.';
          return <tr key={transaction.id}>
            <td><MovementSelectionTarget name={'Seleccionar ' + description} checked={selectedIds.includes(transaction.id)} disabled={!bulkSelectable || batchBusy} title={!bulkSelectable ? (editable ? 'La categorización en lote está limitada a gastos.' : reason) : undefined}
              onChange={event => selectRow(transaction.id, event.currentTarget.checked)} /></td>
            <td>{formatCivilDate(transaction.date, locale)}</td>
            <td><strong className="transaction-name">{description}</strong>{transaction.notes ? <small className="transaction-note">{transaction.notes}</small> : null}</td>
            <td>{accountNames.get(transaction.account) ?? 'Cuenta desconocida'}</td>
            <td>{category?.name ?? <span className="uncategorized">Sin categoría</span>}</td>
            <td className={'amount-cell ' + (transaction.amount < 0 ? 'expense' : 'income')}>{transaction.displayAmountMinor !== null && transaction.displayAmountMinor !== undefined
              ? formatMoney(transaction.displayAmountMinor, transaction.displayCurrency ?? currency, locale)
              : <MissingConversion amount={transaction.amount} source={transaction} locale={locale} />}</td>
            <td><span className={'cleared-badge ' + (transaction.cleared ? 'cleared' : '')}>{transaction.cleared ? 'Conciliado' : 'Pendiente'}</span></td>
            <td><button className="button small secondary" type="button" data-transaction-edit={transaction.id} disabled={!editable} title={!editable ? reason : 'Editar movimiento'} onClick={() => openEditor(transaction)}>Editar</button></td>
          </tr>;
        })}</tbody>
      </table>
    </div>
      );
}


function MovementEditPreview({ editing, draft, locale, categoryNames, syncTransferDate, editPreviewHeading }: {
  editing: MovementTransaction; draft: EditDraft; locale: MovementManagerProps['locale']; categoryNames: Map<string, string>;
  syncTransferDate: boolean; editPreviewHeading: Ref<HTMLHeadingElement>;
}) {
  return (
    <section className="confirmation-panel" aria-label="Previsualización de cambios">
      <h3 ref={editPreviewHeading} tabIndex={-1}>Previsualización — todavía sin guardar</h3>
      <p><strong>{transactionDescription(editing)}</strong> · {formatCivilDate(editing.date, locale)} · {nativeLedgerAmount(editing.amount, editing, locale)}</p>
      <p>Nuevo valor: <strong>{draft.concept.trim() || 'Sin concepto'}</strong> · {formatCivilDate(draft.date, locale)} · {nativeLedgerAmount(parseAmountInput(draft.amount), editing, locale)}</p>
      {editing.transfer_id && draft.date !== editing.date ? <p>{syncTransferDate
        ? 'La nueva fecha se aplicará a ambas cuentas.'
        : 'La nueva fecha solo se aplicará a esta cuenta; la otra conservará su fecha.'}</p> : null}
      <p>Categoría: {categoryNames.get(editing.category ?? '') ?? 'Sin categoría'} → {categoryNames.get(draft.categoryId) ?? 'Sin categoría'}; estado: {editing.cleared ? 'Conciliado' : 'Pendiente'} → {draft.cleared ? 'Conciliado' : 'Pendiente'}.</p>
      <p>Notas: <strong>{editing.notes?.trim() || 'Sin notas'}</strong> → <strong>{draft.notes.trim() || 'Sin notas'}</strong>.</p>
    </section>
  );
}


interface MovementEditorDialogProps {
  editing: MovementTransaction;
  draft: EditDraft;
  props: MovementManagerProps;
  accountNames: Map<string, string>;
  categoryNames: Map<string, string>;
  editPreview: boolean;
  editBusy: boolean;
  editError: string;
  editNotice: string;
  syncTransferDate: boolean;
  dateInput: Ref<HTMLInputElement>;
  editPreviewHeading: Ref<HTMLHeadingElement>;
  changeDraft: <K extends keyof EditDraft>(field: K, value: EditDraft[K]) => void;
  setSyncTransferDate: (value: boolean) => void;
  setEditPreview: (value: boolean) => void;
  setEditError: (value: string) => void;
  setEditNotice: (value: string) => void;
  onDialogKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  closeEditor: () => void;
  handleEditSubmit: (event: FormEvent<HTMLFormElement>) => void;
  confirmEdit: () => Promise<void>;
}
function MovementEditorDialog({ editing, draft, props, accountNames, categoryNames, editPreview, editBusy, editError, editNotice,
  syncTransferDate, dateInput, editPreviewHeading, changeDraft, setSyncTransferDate, setEditPreview, setEditError, setEditNotice,
  onDialogKeyDown, closeEditor, handleEditSubmit, confirmEdit }: MovementEditorDialogProps) {
  const { locale, categories } = props;
  return (
    <div className="transaction-edit-backdrop">
      <div className="transaction-edit-dialog panel" role="dialog" aria-modal="true" aria-labelledby="transaction-edit-title" onKeyDown={onDialogKeyDown}>
        <div className="section-heading"><div><p className="eyebrow">EDICIÓN DE MOVIMIENTO</p><h2 id="transaction-edit-title">Revisar cambios</h2></div><button className="button secondary" type="button" disabled={editBusy} onClick={closeEditor}>Cerrar</button></div>
        <p className="setting-hint">{editing.transfer_id
          ? 'La transferencia está enlazada: el importe y las notas se aplican a las dos patas; la fecha solo cambia en esta cuenta salvo que elijas sincronizarla. La conciliación es independiente por cuenta. No se puede cambiar su dirección ni su categoría desde aquí.'
          : editing.is_split_child
            ? 'Esta parte se guarda reenviando el desglose completo con todos sus IDs. Categoría y notas pertenecen a esta parte; fecha, concepto y conciliación afectan al movimiento padre. Cambiar el importe recalcula el total del padre.'
            : 'La edición conserva la cuenta de origen. El servicio local valida los campos antes de guardar.'}</p>
        <form onSubmit={(event) => { void handleEditSubmit(event); }}>
          <fieldset disabled={editBusy} className="edit-fields-grid form-section"><legend>Datos del movimiento</legend>
            <label className="field-label">Fecha<DateField ref={dateInput} autoFocus type="date" required value={draft.date} onValueChange={nextDate => {
              changeDraft('date', nextDate);
              if (editing.transfer_id && nextDate === editing.date) setSyncTransferDate(false);
            }} /></label>
            {editing.transfer_id ? <label className="check-field edit-full-width"><input type="checkbox" checked={syncTransferDate} disabled={editBusy || draft.date === editing.date} onChange={(event) => {
              setSyncTransferDate(event.currentTarget.checked);
              setEditPreview(false);
              setEditError('');
              setEditNotice('');
            }} /> Sincronizar también la fecha con la otra cuenta <small>Por defecto, cada cuenta conserva su propia fecha.</small></label> : null}
            <MovementEditAmount source={editing} value={draft.amount} onChange={(amount) => changeDraft('amount', amount)} />
            <label className="field-label edit-full-width">Concepto importado<input maxLength={500} disabled={Boolean(editing.transfer_id)} value={draft.concept} onChange={(event) => changeDraft('concept', event.currentTarget.value)} /></label>
            {editing.transfer_id ? <p className="setting-hint">El enlace y el beneficiario de transferencia están protegidos.</p> : <label className="field-label">Categoría<select value={draft.categoryId} onChange={(event) => changeDraft('categoryId', event.currentTarget.value)}><option value="">Sin categoría</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.name}{category.isIncome ? ' · Ingreso' : ' · Gasto'}</option>)}</select></label>}
            <label className="field-label">Cuenta<input value={accountNames.get(editing.account) ?? 'Cuenta desconocida'} disabled readOnly /></label>
            <label className="field-label edit-full-width">Notas<textarea rows={3} maxLength={2000} value={draft.notes} onChange={(event) => changeDraft('notes', event.currentTarget.value)} /></label>
            <label className="check-field edit-full-width"><input type="checkbox" checked={draft.cleared} onChange={(event) => changeDraft('cleared', event.currentTarget.checked)} /> Movimiento conciliado</label>
          </fieldset>
          {editPreview ? (
            <MovementEditPreview editing={editing} draft={draft} locale={locale} categoryNames={categoryNames} syncTransferDate={syncTransferDate} editPreviewHeading={editPreviewHeading} />
          ) : null}
          {editError ? <FormAlert error>{editError}</FormAlert> : null}
          {editNotice ? <FormAlert>{editNotice}</FormAlert> : null}
          <div className="button-row">
            <button className="button secondary" type="button" disabled={editBusy} onClick={closeEditor}>Cancelar</button>
            {editPreview ? <button className="button primary" type="button" disabled={editBusy} onClick={() => { void confirmEdit(); }}>{editBusy ? 'Guardando…' : 'Confirmar y guardar'}</button> : <button className="button primary" type="submit" disabled={editBusy}>Previsualizar cambios</button>}
          </div>
        </form>
      </div>
    </div>
  );
}


export function MovementManager(props: MovementManagerProps) {
  const {
    transactions, accounts, categories, locale, startDate, endDate, onUpdated,
  } = props;
  const [editing, setEditing] = useState<MovementTransaction | null>(null);
  const [draft, setDraft] = useState<EditDraft | null>(null);
  const [editPreview, setEditPreview] = useState(false);
  const editPreviewHeading = useRef<HTMLHeadingElement>(null);
  const savingEdit = useRef(false);
  useEffect(() => {
    if (editPreview) editPreviewHeading.current?.focus();
  }, [editPreview]);
  const [syncTransferDate, setSyncTransferDate] = useState(false);
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState('');
  const [editNotice, setEditNotice] = useState('');
  const managerRegion = useRef<HTMLElement>(null);
  const lastEditId = useRef<string | null>(null);
  const dateInput = useRef<HTMLInputElement>(null);
  const accountNames = useMemo(() => new Map(accounts.map((item) => [item.id, item.name])), [accounts]);
  const categoryNames = useMemo(() => new Map(categories.map((item) => [item.id, item.name])), [categories]);
  const batch = useMovementBatch(props, categoryNames);
  const { selectAll } = batch;
  const exportState = useMovementExport(props, accountNames, categoryNames);
  useEffect(() => {
    if (editing || !lastEditId.current) return;
    const id = lastEditId.current;
    lastEditId.current = null;
    const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-transaction-edit]'));
    const target = buttons.find((button) => button.getAttribute('data-transaction-edit') === id);
    if (target) target.focus();
    else managerRegion.current?.focus();
  }, [editing?.id]);

  function openEditor(transaction: MovementTransaction): void {
    // Initialize the draft in the same event as opening the dialog so the first
    // render is complete; an effect must not overwrite input entered immediately.
    lastEditId.current = transaction.id;
    setDraft({
      date: transaction.date,
      amount: amountInput(transaction.amount, locale),
      concept: transaction.imported_payee?.trim() || transaction.payee_name?.trim() || '',
      categoryId: transaction.category ?? '',
      notes: transaction.notes ?? '',
      cleared: Boolean(transaction.cleared),
    });
    setEditPreview(false);
    setSyncTransferDate(false);
    setEditError('');
    setEditNotice('');
    setEditing(transaction);
  }

  function closeEditor(): void {
    setEditing(null);
    setDraft(null);
    setEditPreview(false);
    setSyncTransferDate(false);
    setEditError('');
  }
  function onDialogKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape' && !editBusy) {
      event.preventDefault();
      closeEditor();
      return;
    }
    if (event.key !== 'Tab') return;
    const dialog = event.currentTarget;
    const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )).filter((element) => element.tabIndex >= 0);
    if (focusable.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusable[0]!;
    const last = focusable[focusable.length - 1]!;
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !dialog.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
      event.preventDefault();
      first.focus();
    }
  }
  function changeDraft<K extends keyof EditDraft>(field: K, value: EditDraft[K]): void {
    setDraft((previous) => previous ? { ...previous, [field]: value } : previous);
    setEditPreview(false);
    setEditError('');
    setEditNotice('');
  }
  function buildChanges(): UpdateFields | null {
    if (!editing || !draft) return null;
    if (!isIsoDate(draft.date)) throw new Error('Introduce una fecha real con formato AAAA-MM-DD.');
    const amountMinor = parseAmountInput(draft.amount);
    if (amountMinor === null) throw new Error('El importe debe ser distinto de cero, seguro y tener como máximo dos decimales. No uses separadores de miles.');
    if (editing.transfer_id && Math.sign(amountMinor) !== Math.sign(editing.amount)) {
      throw new Error('No se puede invertir la dirección de una transferencia enlazada desde este editor.');
    }
    if (draft.concept.trim().length > 500) throw new Error('El concepto no puede superar 500 caracteres.');
    if (draft.notes.length > 2_000) throw new Error('Las notas no pueden superar 2.000 caracteres.');
    const fields: UpdateFields = {};
    if (draft.date !== editing.date) fields.date = draft.date;
    if (amountMinor !== editing.amount) fields.amount = amountMinor;
    const originalConcept = editing.imported_payee?.trim() || editing.payee_name?.trim() || '';
    if (!editing.transfer_id && draft.concept.trim() !== originalConcept) fields.imported_payee = draft.concept.trim();
    const nextCategory = draft.categoryId || null;
    if (!editing.transfer_id && nextCategory !== (editing.category ?? null)) fields.category = nextCategory;
    if (draft.notes !== (editing.notes ?? '')) fields.notes = draft.notes;
    if (draft.cleared !== Boolean(editing.cleared)) fields.cleared = draft.cleared;
    if (nextCategory) {
      const category = categories.find((item) => item.id === nextCategory);
      if (!category) throw new Error('Selecciona una categoría disponible.');
      if ((amountMinor > 0) !== category.isIncome) throw new Error('La categoría debe corresponder al tipo de movimiento: ingreso o gasto.');
    }
    if (Object.keys(fields).length === 0) throw new Error('No hay cambios que guardar.');
    return fields;
  }

  function handleEditSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!editing || !draft || editBusy || editPreview || savingEdit.current) return;
    setEditError('');
    setEditNotice('');
    try {
      if (!buildChanges()) return;
      setEditPreview(true);
    } catch (error) {
      setEditError(error instanceof Error ? error.message : 'No se han podido validar los cambios.');
    }
  }

  async function confirmEdit(): Promise<void> {
    if (!editing || !draft || !editPreview || editBusy || savingEdit.current) return;
    setEditError('');
    setEditNotice('');
    let changes: UpdateFields;
    try {
      const parsed = buildChanges();
      if (!parsed) return;
      changes = parsed;
    } catch (error) {
      setEditPreview(false);
      setEditError(error instanceof Error ? error.message : 'No se han podido validar los cambios.');
      return;
    }
    await commitEdit(editing, changes);
  }

  async function commitEdit(editing: MovementTransaction, changes: UpdateFields): Promise<void> {
    savingEdit.current = true;
    setEditBusy(true);
    try {
      const { response, payload } = await requestJson<{
        transactionId: string;
        updatedFields: string[];
        persisted: boolean;
        partial?: boolean;
        counterpartTransactionId?: string;
        updatedTransactionIds?: string[];
        parentTransactionId?: string;
        parentAmount?: number;
        failedTransactionId?: string;
      }>(
        '/api/v1/transactions/' + encodeURIComponent(editing.id),
        {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ accountId: editing.account, startDate, endDate, syncTransferDate: Boolean(editing.transfer_id && syncTransferDate && changes.date !== undefined), changes }),
        },
      );
      if (!response.ok || !payload.data) throw new Error(payload.error?.message ?? 'No se han podido guardar los cambios.');
      if (payload.data.partial) {
        const warning = 'Se ha confirmado una parte de la transferencia. La otra puede haberse actualizado automáticamente. Revisa ambas cuentas antes de volver a intentarlo.';
        onUpdated(warning);
        throw new Error(warning);
      }
      const transferUpdatedBothLegs = (payload.data.updatedTransactionIds?.length ?? 0) === 2;
      const transferRequiresBothLegs = Boolean(editing.transfer_id) && (
        changes.amount !== undefined || changes.notes !== undefined ||
        (changes.date !== undefined && syncTransferDate)
      );
      if (editing.transfer_id && transferRequiresBothLegs && !transferUpdatedBothLegs) {
        const warning = 'No se pudieron confirmar ambas partes de la transferencia. Comprueba las dos cuentas antes de volver a intentarlo.';
        onUpdated(warning);
        throw new Error(warning);
      }
      const notice = movementEditSuccessNotice(editing, changes, syncTransferDate);
      setEditNotice(notice);
      lastEditId.current = editing.id;
      setEditing(null);
      setDraft(null);
      setEditPreview(false);
      setSyncTransferDate(false);
      selectAll(false);
      onUpdated(notice);
    } catch (error) {
      setEditError(error instanceof Error ? error.message : 'No se han podido guardar los cambios.');
    } finally {
      savingEdit.current = false;
      setEditBusy(false);
    }
  }

  return (
    <section className="movement-manager" aria-label="Gestión de movimientos" ref={managerRegion} tabIndex={-1}>
      <LedgerManagement key={props.filterKey + props.movementBudget?.movementContext} budget={props.movementBudget ?? null} accounts={accounts} transactions={transactions} categories={categories} onSaved={() => onUpdated("Cambio guardado y comprobado.")} />
      <MovementToolbar batch={batch} exportState={exportState} />
      {editNotice ? <FormAlert>{editNotice}</FormAlert> : null}
      <MovementTable props={props} batch={batch} accountNames={accountNames} openEditor={openEditor} />
      <p className="setting-hint movement-export-note">La exportación consulta todas las páginas del conjunto filtrado, no solo la página visible. Conserva importes originales en unidades menores, informa de la divisa nativa y añade el importe de análisis únicamente cuando la API dispone de conversión válida.</p>
      {editing && draft ? <MovementEditorDialog editing={editing} draft={draft} props={props} accountNames={accountNames} categoryNames={categoryNames}
        editPreview={editPreview} editBusy={editBusy} editError={editError} editNotice={editNotice} syncTransferDate={syncTransferDate}
        dateInput={dateInput} editPreviewHeading={editPreviewHeading} changeDraft={changeDraft} setSyncTransferDate={setSyncTransferDate}
        setEditPreview={setEditPreview} setEditError={setEditError} setEditNotice={setEditNotice}
        onDialogKeyDown={onDialogKeyDown} closeEditor={closeEditor} handleEditSubmit={handleEditSubmit} confirmEdit={confirmEdit} /> : null}
    </section>
  );
}
