import { useState, useMemo, useEffect, useRef } from 'react';
import { requestJson, canBulkCategorize, type MovementManagerProps } from './movement-data.js';
import { confirmBatchCategoryChange } from './movement-confirmations.js';
function returnFocusAfterCategorySave(trigger: HTMLButtonElement): void {
  if (document.activeElement === trigger) document.getElementById('movements-heading')?.focus();
}

interface BatchOutcome {
  requested: number;
  applied?: number;
  changes: number;
  appliedTransactionIds?: string[];
  failedTransactionId?: string;
  conflictTransactionId?: string;
  persisted?: boolean;
  partial?: boolean;
  message?: string;
}

function describeBatch(outcome: BatchOutcome, partial: boolean) {
  return partial
    ? 'Resultado parcial: ' +
        (outcome.applied ?? outcome.changes) +
        ' de ' +
        outcome.requested +
        ' movimientos confirmados. ' +
        (outcome.failedTransactionId ? 'Revisa el ID técnico ' + outcome.failedTransactionId + '. ' : '') +
        (outcome.conflictTransactionId ? 'La categoría cambió después de la previsualización. ' : '') +
        (outcome.persisted === false ? 'La persistencia no se ha podido verificar. ' : '') +
        (outcome.message ?? 'Revisa Actual antes de volver a intentarlo; no se ha ejecutado ninguna deshacer automática.')
    : outcome.changes === 1
      ? 'Se ha confirmado la categoría de 1 movimiento en Actual Budget.'
      : 'Se han confirmado las categorías de ' + outcome.changes + ' movimientos en Actual Budget.';
}

export function useMovementBatch(props: MovementManagerProps, categoryNames: Map<string, string>) {
  const { transactions, categories, filterKey, startDate, endDate, onUpdated, confirm } = props;
  const pending = useRef<AbortController | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [batchCategoryId, setBatchCategoryId] = useState('');
  const [batchPreview, setBatchPreview] = useState(false);
  const [batchExpectedCategories, setBatchExpectedCategories] = useState<Record<string, string | null>>({});
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchError, setBatchError] = useState('');
  const [batchNotice, setBatchNotice] = useState('');
  const visibleIdKey = JSON.stringify(transactions.map((item) => item.id));
  const selectableTransactions = useMemo(() => transactions.filter(canBulkCategorize), [transactions]);
  const expenseCategories = useMemo(() => categories.filter((category) => !category.isIncome), [categories]);
  const selectedTransactions = useMemo(
    () => transactions.filter((item) => selectedIds.includes(item.id) && canBulkCategorize(item)),
    [transactions, selectedIds],
  );
  const allSelectableSelected =
    selectableTransactions.length > 0 && selectableTransactions.every((item) => selectedIds.includes(item.id));

  useEffect(() => {
    setSelectedIds([]);
    setBatchCategoryId('');
    setBatchPreview(false);
    setBatchExpectedCategories({});
    setBatchError('');
    setBatchNotice('');
    return () => {
      pending.current?.abort();
    };
  }, [filterKey]);

  useEffect(() => {
    // Keep the selection when a parent creates a new array with the same visible rows.
    const visibleIds = new Set<string>(JSON.parse(visibleIdKey) as string[]);
    setSelectedIds((previous) => previous.filter((id) => visibleIds.has(id)));
  }, [visibleIdKey]);

  function resetPreview() {
    pending.current?.abort();
    pending.current = null;
    setBatchPreview(false);
    setBatchExpectedCategories({});
    setBatchNotice('');
    setBatchError('');
  }
  function selectCategory(id: string) {
    setBatchCategoryId(id);
    resetPreview();
  }
  function selectAll(checked: boolean) {
    setSelectedIds(checked ? selectableTransactions.map((item) => item.id) : []);
    resetPreview();
  }
  function selectRow(id: string, checked: boolean) {
    setSelectedIds((previous) =>
      checked ? [...previous.filter((item) => item !== id), id] : previous.filter((item) => item !== id),
    );
    resetPreview();
  }

  const batchPayload = (commit = false) => ({
    startDate,
    endDate,
    commit,
    transactions: selectedTransactions.map((item) => ({
      transactionId: item.id,
      categoryId: batchCategoryId,
      ...(commit && Object.hasOwn(batchExpectedCategories, item.id)
        ? { expectedCategoryId: batchExpectedCategories[item.id] }
        : {}),
    })),
  });
  async function previewBatch(): Promise<void> {
    if (batchBusy || !batchCategoryId || selectedTransactions.length === 0) return;
    setBatchBusy(true);
    setBatchError('');
    setBatchNotice('');
    setBatchPreview(false);
    setBatchExpectedCategories({});
    const controller = new AbortController();
    pending.current = controller;
    try {
      const { response, payload } = await requestJson<{
        preview: boolean;
        requested: number;
        changes: number;
        baseline?: readonly { transactionId: string; expectedCategoryId: string | null }[];
      }>('/api/v1/insights/categorize', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify(batchPayload()),
      });
      if (!response.ok || !payload.data) throw new Error(payload.error?.message ?? 'La API no pudo validar el lote.');
      if (controller.signal.aborted) return;
      const baseline = payload.data.baseline;
      if (
        !baseline ||
        baseline.length !== selectedTransactions.length ||
        selectedTransactions.some((item) => !baseline.some((entry) => entry.transactionId === item.id))
      ) {
        throw new Error(
          'La API no devolvió una referencia de categoría verificable para cada movimiento. Vuelve a intentarlo.',
        );
      }
      setBatchExpectedCategories(
        Object.fromEntries(baseline.map((entry) => [entry.transactionId, entry.expectedCategoryId])),
      );
      setBatchPreview(true);
      setBatchNotice(
        'Previsualización validada: ' +
          payload.data.changes +
          ' movimientos de gasto. Se comprobará que sus categorías no cambien antes de escribir; todavía no se ha modificado ningún movimiento.',
      );
    } catch (error) {
      if (!controller.signal.aborted)
        setBatchError(error instanceof Error ? error.message : 'No se ha podido validar el lote.');
    } finally {
      setBatchBusy(false);
    }
  }
  async function commitBatch(trigger: HTMLButtonElement): Promise<void> {
    if (batchBusy || !batchPreview || !batchCategoryId || selectedTransactions.length === 0) return;
    if (selectedTransactions.some((item) => !Object.hasOwn(batchExpectedCategories, item.id))) {
      setBatchPreview(false);
      setBatchExpectedCategories({});
      setBatchError('La previsualización ya no cubre todos los movimientos seleccionados. Vuelve a previsualizar el lote.');
      return;
    }
    const confirmed = await confirmBatchCategoryChange(
      confirm,
      selectedTransactions.length,
      categoryNames.get(batchCategoryId) ?? batchCategoryId,
    );
    if (!confirmed) return;
    setBatchBusy(true);
    setBatchError('');
    setBatchNotice('');
    try {
      const { response, payload } = await requestJson<BatchOutcome>('/api/v1/insights/categorize', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(batchPayload(true)),
      });
      if (!response.ok || !payload.data) throw new Error(payload.error?.message ?? 'La API no pudo aplicar el lote.');
      const outcome = payload.data;
      const appliedIds = new Set(outcome.appliedTransactionIds ?? []);
      const partial = outcome.partial || outcome.applied !== outcome.requested || outcome.persisted === false;
      const batchMessage = describeBatch(outcome, partial);
      if (partial) {
        setSelectedIds((previous) => previous.filter((id) => !appliedIds.has(id)));
        setBatchPreview(false);
        setBatchExpectedCategories({});
        setBatchNotice(
          batchMessage +
            ' Solo quedan seleccionados los movimientos pendientes; previsualiza de nuevo antes de reintentar. La tabla se mantiene para conservar la selección; los cambios confirmados ya están en Actual y la vista se recargará al completar el lote.',
        );
      } else {
        setSelectedIds([]);
        setBatchPreview(false);
        setBatchExpectedCategories({});
        setBatchCategoryId('');
        setBatchNotice(batchMessage);
        returnFocusAfterCategorySave(trigger);
      }
      onUpdated(batchMessage, !partial);
    } catch (error) {
      setBatchPreview(false);
      setBatchExpectedCategories({});
      setBatchError(
        error instanceof Error
          ? error.message
          : 'No se ha podido completar el lote. Vuelve a previsualizar antes de reintentar.',
      );
    } finally {
      setBatchBusy(false);
    }
  }

  return {
    selectedIds,
    selectAll,
    selectRow,
    selectCategory,
    batchCategoryId,
    batchBusy,
    batchPreview,
    batchError,
    batchNotice,
    selectedTransactions,
    allSelectableSelected,
    expenseCategories,
    selectableTransactions,
    previewBatch,
    commitBatch,
  };
}
