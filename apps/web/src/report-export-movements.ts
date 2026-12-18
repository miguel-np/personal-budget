export interface ReportMovement {
  id: string;
  date: string;
  account: string;
  amount: number;
  currencyCode?: string | null;
  currency_code?: string | null;
  displayAmountMinor?: number | null;
  displayCurrency?: string | null;
  category?: string | null;
  payee_name?: string | null;
  imported_payee?: string | null;
  notes?: string | null;
  cleared?: boolean;
  transfer_id?: string | null;
  parent_id?: string | null;
  parent_transaction_id?: string | null;
  is_parent?: boolean;
  is_child?: boolean;
  is_split_child?: boolean;
  conversion?: { warning?: string; rate?: string | null; effectiveDate?: string | null; source?: string | null };
}
interface ReportMovementResponse {
  data?: ReportMovement[];
  error?: { message?: string };
  pagination?: { total: number; limit: number; offset: number };
}
type Period = { startDate: string; endDate: string };
type AccountScope = { mode: 'all' | 'selected'; accountIds: readonly string[] };

async function movementPage(filters: URLSearchParams, offset: number, signal: AbortSignal) {
  signal.throwIfAborted();
  filters.set('offset', String(offset));
  const response = await fetch('/api/v1/transactions?' + filters.toString(), { headers: { Accept: 'application/json' }, signal });
  const payload = await response.json().catch(() => ({})) as ReportMovementResponse;
  signal.throwIfAborted();
  if (!response.ok || !Array.isArray(payload.data)) {
    throw new Error(payload.error?.message ?? 'No se han podido consultar los movimientos del informe.');
  }
  const page = payload.data;
  const total = payload.pagination?.total ?? (offset === 0 ? page.length : undefined);
  if (total === undefined || !Number.isSafeInteger(total) || total < 0) {
    throw new Error('La API devolvió un total de movimientos no válido. No se ha creado ningún archivo.');
  }
  return { page, total };
}

async function accountMovements(
  accountId: string | null, period: Period, limits: { remaining: number; maximum: number }, signal: AbortSignal,
): Promise<ReportMovement[]> {
  const filters = new URLSearchParams({
    startDate: period.startDate, endDate: period.endDate, limit: '200', sortBy: 'date', order: 'asc',
  });
  if (accountId) filters.set('accountId', accountId);
  const localRows: ReportMovement[] = [];
  let expectedTotal: number | null = null;
  while (true) {
    const { page, total } = await movementPage(filters, localRows.length, signal);
    if (expectedTotal === null) {
      expectedTotal = total;
      if (total > limits.remaining) {
        throw new Error('El anexo incluiría más de ' + limits.maximum + ' movimientos. Reduce el periodo o el ámbito de cuentas; no se ha creado ningún archivo parcial.');
      }
    } else if (total !== expectedTotal) {
      throw new Error('El total de movimientos cambió durante la consulta del anexo. Vuelve a preparar la exportación.');
    }
    if (page.length === 0 && localRows.length < expectedTotal) {
      throw new Error('La consulta del anexo quedó incompleta. No se ha creado ningún archivo.');
    }
    localRows.push(...page);
    if (localRows.length > expectedTotal) {
      throw new Error('La consulta del anexo devolvió más movimientos de los esperados. No se ha creado ningún archivo.');
    }
    if (localRows.length === expectedTotal) break;
  }
  if (new Set(localRows.map(item => item.id)).size !== localRows.length) {
    throw new Error('No se pudo verificar el total o la unicidad de los movimientos del anexo. No se ha creado ningún archivo.');
  }
  return localRows;
}

export async function fetchReportMovements(
  scope: AccountScope | undefined, period: Period, maxRows: number, signal: AbortSignal,
): Promise<readonly ReportMovement[]> {
  const selectedIds = scope?.mode === 'selected' ? scope.accountIds : [];
  if (scope?.mode === 'selected' && selectedIds.length === 0) {
    throw new Error('El informe declara cuentas seleccionadas, pero no proporciona sus identificadores. No se exportará un conjunto más amplio por defecto.');
  }
  const requestedAccounts: (string | null)[] = selectedIds.length ? [...selectedIds] : [null];
  const allRows: ReportMovement[] = [];
  for (const accountId of requestedAccounts) {
    allRows.push(...await accountMovements(accountId, period, { remaining: maxRows - allRows.length, maximum: maxRows }, signal));
  }
  if (new Set(allRows.map(item => item.id)).size !== allRows.length) {
    throw new Error('Se han detectado identificadores repetidos al combinar las cuentas. No se ha creado ningún archivo.');
  }
  return allRows;
}
