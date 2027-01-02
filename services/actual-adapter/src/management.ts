import { randomUUID } from 'node:crypto';
import { isIsoDate, normalizeCurrencyCode, type LedgerAction, type LedgerDirectory, type LedgerReview } from '@personal-budget/finance-core';
import type { ActualApiContract, ActualAccountRecord } from './actual-api-contract.js';
import { ActualAdapterError } from './actual-adapter-error.js';
import { readCategoryCatalog } from './category-catalog.js';

interface Plan extends LedgerReview { write(): Promise<unknown>; verify(): Promise<boolean> }
function plan(state: unknown, summary: string, write: Plan['write'], verify: Plan['verify']): Plan {
  return { snapshot: JSON.stringify([state, summary]), summary, write, verify };
}
function reject(message = 'El elemento no está disponible. Actualiza la lista y revisa la selección.'): never {
  throw new ActualAdapterError('INVALID_INPUT', message);
}
function find<T extends { id: string }>(rows: readonly T[], id?: string): T {
  const matches = rows.filter(row => row.id === id);
  return matches.length === 1 && matches[0] ? matches[0] : reject();
}
function open(rows: readonly ActualAccountRecord[], id: string) {
  const row = find(rows, id);
  if (row.closed !== false || typeof row.offbudget !== 'boolean') reject();
  return row;
}
export async function balanceAt(api: ActualApiContract, id: string, date: string) {
  if (!isIsoDate(date) || !api.getAccountBalance) reject();
  const amount = await api.getAccountBalance(id, new Date(date + 'T12:00:00'));
  return Number.isSafeInteger(amount) ? amount : reject();
}
export async function directory(api: ActualApiContract): Promise<LedgerDirectory> {
  const payees = (await api.getPayees!()).filter(row => !row.transfer_acct && row.id && row.name)
    .map(row => ({ id: row.id!, name: row.name }));
  const accountGroups = (await api.getAccountGroups!()).map(({ id, name }) => ({ id, name }));
  const { rules, schedules } = await automations(api);
  return { payees, accountGroups, rules: rules.map(({id,name}) => ({id,name})),
    schedules: schedules.map(row => ({id: row.id, name: row.name + ' · ' + row.next_date + (row.posts_transaction ? ' · Automático' : ' · Recordatorio')})) };
}
async function currencyFor(api: ActualApiContract, account: ActualAccountRecord) {
  const currency = normalizeCurrencyCode(account.currency_code ?? account.currency ?? (await api.getPreferences?.())?.defaultCurrencyCode);
  return currency ?? reject('No se pudo verificar la divisa de la cuenta.');
}
async function destinationAccount(api: ActualApiContract, accounts: readonly ActualAccountRecord[], source: ActualAccountRecord, id: string, currency: string) {
  const dest = open(accounts, id);
  if (dest.id === source.id || source.offbudget !== dest.offbudget || await currencyFor(api, dest) !== currency) {
    reject('Elige otra cuenta abierta del mismo tipo y divisa.');
  }
  return dest;
}
type Closing = Extract<LedgerAction, {action: 'close-account' | 'remove-empty-account'}>;
async function closing(api: ActualApiContract, input: Closing) {
  const accounts = await api.getAccounts();
  const row = open(accounts, input.id);
  if (await api.bankConnection!(row.id)) reject('La cuenta está vinculada a un banco. No se puede cerrar ni eliminar desde aquí.');
  const currency = await currencyFor(api, row);
  const financialPlan = (...args: Parameters<typeof plan>) => ({ ...plan(...args), currency });
  const history = await api.aqlQuery!(api.q!('transactions').filter({account: row.id}).select(['id']).limit(1));
  const empty = history.data.length === 0;
  if (empty !== (input.action === 'remove-empty-account')) reject(empty ?
    'Esta cuenta está vacía. Usa Eliminar cuenta vacía.' : 'La cuenta tiene historial. Usa Cerrar cuenta para conservarlo.');
  const total = (id: string) => balanceAt(api, id, '9999-12-31');
  const balance = await total(row.id);
  if (balance && (empty || !input.destination)) reject('Selecciona una cuenta para transferir el saldo pendiente.');
  if (!balance && input.destination) reject('El saldo es cero. Deja el destino vacío.');
  const dest = input.destination ? await destinationAccount(api, accounts, row, input.destination, currency) : null;
  const previous = dest ? await total(dest.id) : 0;
  if (!Number.isSafeInteger(previous + balance)) reject();
  const summary = empty ? 'Eliminar definitivamente la cuenta vacía «' + row.name + '».' :
    'Cerrar «' + row.name + '» conservando su historial.' + (dest ? ' Transferir el saldo total, incluidos apuntes futuros, de ' +
      (balance / 100).toFixed(2) + ' ' + currency + ' a «' + dest.name + '».' : ' Saldo cero.');
  // closeAccount itself removes empty accounts. Never call the forced deletion method.
  return financialPlan([row, empty, balance, dest, previous, currency], summary + ' Se ha comprobado que no hay conexión bancaria.',
    () => api.closeAccount!(row.id, dest?.id), async () => {
      const after = await api.getAccounts();
      if (empty) return !after.some(item => item.id === row.id);
      return find(after, row.id).closed === true && await total(row.id) === 0 &&
        (!dest || await total(dest.id) === previous + balance);
    });
}

type Entry = Extract<LedgerAction, {account: string}>;
type EntryContext = {
  accounts: readonly ActualAccountRecord[];
  source: ActualAccountRecord;
  currency: string;
  financialPlan: (...args: Parameters<typeof plan>) => Plan & { currency: string };
  read: (account?: string) => ReturnType<ActualApiContract['getTransactions']>;
  rows: Awaited<ReturnType<ActualApiContract['getTransactions']>>;
};
type UndoSplit = Extract<Entry, { action: 'undo-split' }>;
type TransferEntry = Extract<Entry, { action: 'reverse-transfer' | 'redirect-transfer' }>;
type SimpleEntry = Exclude<Entry, UndoSplit | TransferEntry>;
function isTransferEntry(input: Entry): input is TransferEntry {
  return input.action === 'reverse-transfer' || input.action === 'redirect-transfer';
}


async function undoSplitPlan(api: ActualApiContract, input: UndoSplit, context: EntryContext): Promise<Plan> {
  const { source, currency, financialPlan, read, rows } = context;
  const parent = find(rows, input.parent);
  const children = parent.subtransactions ?? [];
  const child = find(children, input.id);
  if (!parent.is_parent || parent.transfer_id || parent.starting_balance_flag || parent.account !== source.id ||
      parent.date !== input.date || !Number.isSafeInteger(parent.amount) || child.amount !== input.amount ||
      ('reconciled' in parent && parent.reconciled) || ('schedule' in parent && parent.schedule) ||
      children.length < 2 || children.reduce((sum, part) => sum + part.amount, 0) !== parent.amount ||
      children.some(part => part.transfer_id || part.notes || part.imported_id || part.starting_balance_flag ||
        ('schedule' in part && part.schedule) || ('reconciled' in part && part.reconciled) ||
        ('payee' in part && part.payee !== ('payee' in parent ? parent.payee : null)))) {
    reject('Solo se puede deshacer un desglose sin vínculos, notas propias ni beneficiarios distintos.');
  }
  const affectedIds = [parent.id, ...children.map(item => item.id)];
  const summary = 'Unir las ' + children.length + ' partes del ' + parent.date + ' en «' + source.name + '» en un solo apunte de ' +
    (parent.amount / 100).toFixed(2) + ' ' + currency + '. Se quitarán las categorías de todas las partes. El importe total se conserva.';
  return { affectedIds, ...financialPlan([parent, source], summary,
    () => api.updateTransaction!(parent.id, { is_parent: false, category: null, subtransactions: [] }), async () => {
      const saved = find(await read(), parent.id);
      return !saved.is_parent && !saved.subtransactions?.length && !saved.category && saved.amount === parent.amount;
    }) };
}

async function transferPlan(api: ActualApiContract, input: TransferEntry, context: EntryContext): Promise<Plan> {
  const { accounts, source, currency, financialPlan, read, rows } = context;
  const row = find(rows, input.id);
  const payees = await api.getPayees!();
  const linked = (item: typeof row) => {
    if (!item.transfer_id || item.is_child || item.is_parent || item.parent_id || item.subtransactions?.length ||
        item.category || item.starting_balance_flag || item.date !== input.date || ('reconciled' in item && item.reconciled) ||
        ('schedule' in item && item.schedule) || !('payee' in item) || typeof item.payee !== 'string') reject('El traspaso no se puede modificar con seguridad.');
    const id = item.payee;
    const payee = payees.filter(candidate => candidate.id === id);
    return payee.length === 1 && payee[0]?.transfer_acct || reject();
  };
  if (row.account !== source.id || row.amount !== input.amount || !row.transfer_id) reject();
  const other = await destinationAccount(api, accounts, source, linked(row), currency);
  const pair = find(await read(other.id), row.transfer_id);
  if (pair.account !== other.id || linked(pair) !== source.id || pair.transfer_id !== row.id || pair.amount !== -row.amount) reject();
  const redirect = input.action === 'redirect-transfer';
  const target = redirect ? await destinationAccount(api, accounts, source, input.destination!, currency) : other;
  if (redirect && target.id === other.id) reject('Elige una cuenta distinta de la actual.');
  const candidates = payees.filter(item => item.transfer_acct === target.id);
  const payee = candidates[0]?.id;
  if (candidates.length !== 1 || !payee) reject();
  const next = redirect ? row.amount : -row.amount;
  const direction = (amount: number, name: string) => amount < 0 ? source.name + ' → ' + name : name + ' → ' + source.name;
  const summary = 'Corregir el traspaso del ' + input.date + ' por ' + (Math.abs(next) / 100).toFixed(2) + ' ' + currency +
    '. Antes «' + direction(row.amount, other.name) + '». Después «' + direction(next, target.name) + '». Se actualizarán ambos apuntes.';
  return { affectedIds: [row.id, pair.id], relatedAccount: other.id, ...financialPlan([source, row, other, pair, target, payee], summary,
    () => redirect ? api.changeTransferPayee!(row.id, payee) : api.updateTransaction!(row.id, { amount: next }),
    async () => {
      const left = find(await read(), row.id);
      const right = find(await read(target.id), pair.id);
      return left.amount === next && right.amount === -next && left.account === source.id && right.account === target.id &&
        left.transfer_id === right.id && right.transfer_id === left.id && linked(left) === target.id && linked(right) === source.id &&
        (!redirect || !(await read(other.id)).some(item => item.id === pair.id));
    }) };
}

async function simpleEntryPlan(api: ActualApiContract, input: SimpleEntry, context: EntryContext): Promise<Plan> {
  const { accounts, source, currency, financialPlan, read, rows } = context;
  function simple(id: string) {
    const row = find(rows, id);
    if (row.account !== source.id || row.date !== input.date || row.amount !== input.amount || row.is_parent || row.parent_id ||
        row.is_child || row.subtransactions?.length || row.transfer_id || row.starting_balance_flag ||
        ('reconciled' in row && row.reconciled) || ('schedule' in row && row.schedule)) reject('Solo se admiten movimientos simples sin conciliación bloqueada ni programación.');
    return row;
  }
  const row = simple(input.id);
  const description = (item: typeof row) => [item.imported_payee || item.payee_name, item.notes].filter(Boolean).join(' · ') || 'Sin concepto';
  const label = '«' + description(row) + '» del ' + row.date + ' por ' + (row.amount / 100).toFixed(2) + ' ' + currency + ' en «' + source.name + '»';
  const absent = async () => !(await read()).some(item => item.id === row.id);
  if (input.action === 'split-entry') {
    if (source.offbudget || input.parts.length < 2 || input.parts.length > 20 ||
        input.parts.some(part => !Number.isSafeInteger(part.amount) || Math.sign(part.amount) !== Math.sign(row.amount)) ||
        input.parts.reduce((sum, part) => sum + part.amount, 0) !== row.amount) reject('Las partes deben sumar el importe original y tener el mismo signo.');
    const { categories } = await readCategoryCatalog(api);
    const labels = input.parts.map(part => {
      const cat = find(categories, part.category);
      if (cat.hidden || cat.groupHidden || cat.isIncome !== (row.amount > 0)) reject('Selecciona categorías visibles del mismo tipo de movimiento.');
      return cat.name + ' ' + (part.amount / 100).toFixed(2);
    });
    const children = input.parts.map(part => ({ ...part, id: randomUUID(), date: row.date, account: row.account }));
    return financialPlan([source, row, labels], 'Dividir ' + label + ' en ' + labels.join(', ') + '.',
      () => api.updateTransaction!(row.id, { category: null, subtransactions: children }), async () => {
        const saved = find(await read(), row.id);
        return saved.is_parent === true && saved.amount === row.amount && saved.subtransactions?.length === children.length &&
          children.every(child => saved.subtransactions?.some(item => item.id === child.id && item.category === child.category && item.amount === child.amount));
      });
  }
  if (input.action === 'delete-entry') {
    return financialPlan([source, row], 'Eliminar definitivamente ' + label + '. El extracto no lo recuperará automáticamente.',
      () => api.deleteTransaction!(row.id), absent);
  }
  if (!input.destination || input.destination === row.id) reject();
  if (input.action === 'move-entry') {
    const dest = await destinationAccount(api, accounts, source, input.destination, currency);
    return financialPlan([source, row, dest], 'Mover ' + label + ' a «' + dest.name + '». Cambiarán ambos saldos.',
      () => api.moveEntry!(row.id, dest.id), async () => {
        const saved = find(await read(dest.id), row.id);
        return saved.account === dest.id && saved.amount === row.amount && await absent();
      });
  }
  const other = simple(input.destination);
  let kept: string;
  return financialPlan([source, row, other], 'Fusionar ' + label + ' con «' + description(other) + '». Quedará un único apunte. Se pueden perder notas o categorías diferentes.',
    async () => { kept = await api.mergeTransactions!([row.id, other.id]); }, async () => {
      const after = (await read()).filter(item => item.id === row.id || item.id === other.id);
      return after.length === 1 && after[0]?.id === kept && after[0].amount === row.amount;
    });
}

async function entry(api: ActualApiContract, input: Entry) {
  const accounts = await api.getAccounts();
  const source = open(accounts, input.account);
  const currency = await currencyFor(api, source);
  const financialPlan = (...args: Parameters<typeof plan>) => ({ ...plan(...args), currency });
  const read = (account = source.id) => api.getTransactions(account, input.date, input.date);
  const rows = await read();
  const context = { accounts, source, currency, financialPlan, read, rows };
  if (input.action === 'undo-split') return undoSplitPlan(api, input, context);
  if (isTransferEntry(input)) return transferPlan(api, input, context);
  return simpleEntryPlan(api, input, context);
}

async function automations(api: ActualApiContract) {
  const schedules = (await api.getSchedules!()).filter(row => row.name && row.account && typeof row.amount === 'number' && row.amountOp === 'is' &&
    typeof row.date === 'object' && row.date?.frequency === 'monthly' && row.date.interval === 1 && row.date.endMode === 'never');
  const categories = await api.getCategories();
  const rules = (await api.getRules!()).flatMap(rule => {
    const condition = rule.conditions[0], action = rule.actions[0];
    if (rule.stage !== null || rule.conditions.length !== 1 || rule.actions.length !== 1 || (condition?.op !== 'contains' && condition?.op !== 'is') ||
        condition.field !== 'imported_payee' || condition.options || action?.op !== 'set' || action.field !== 'category' ||
        typeof action.value !== 'string' || typeof condition.value !== 'string') return [];
    const category = categories.find(item => item.id === action.value);
    return category ? [{ id: rule.id, op: condition.op, name: (condition.op === 'is' ? 'Es ' : 'Contiene ') + condition.value + ' → ' + category.name, text: condition.value, category: category.id }] : [];
  });
  return { rules, schedules };
}

async function automationPlan(api: ActualApiContract, input: Extract<LedgerAction, {action: 'create-rule' | 'create-schedule' | 'delete-rule' | 'delete-schedule'}>) {
  const { rules, schedules } = await automations(api);
  if (input.action === 'create-rule') {
    const category = find((await readCategoryCatalog(api)).categories, input.destination);
    const op = input.exact ? 'is' : 'contains';
    const text = input.name.toLowerCase();
    const overlap = rules.some(rule => {
      const existing = rule.text.toLowerCase();
      return existing === text || (rule.op === 'contains' && text.includes(existing)) ||
        (op === 'contains' && existing.includes(text));
    });
    if (category.hidden || category.groupHidden || overlap) reject('Comprueba la categoría y las reglas que ya coinciden con ese concepto.');
    let created: string;
    return plan(category, 'Asignar «' + category.name + '» cuando el concepto importado ' + (input.exact ? 'sea exactamente' : 'contenga') + ' «' + input.name + '». Se aplicará a futuras importaciones que ejecuten reglas.',
      async () => {
        created = (await api.createRule!({ stage: 'default', conditionsOp: 'and',
          conditions: [{ field: 'imported_payee', op, value: input.name }],
          actions: [{ op: 'set', field: 'category', value: category.id }] })).id;
      }, async () => (await automations(api)).rules.some(rule => rule.id === created && rule.op === op && rule.text === input.name && rule.category === category.id));
  }
  if (input.action === 'create-schedule') {
    const source = open(await api.getAccounts(), input.id);
    const currency = await currencyFor(api, source);
    const payee = find((await directory(api)).payees, input.destination);
    if (input.date <= new Date().toISOString().slice(0,10) || schedules.some(row => row.name === input.name ||
        (row.account === input.id && row.payee === input.destination && row.amount === input.amount && !row.completed))) {
      reject('Elige una fecha futura y comprueba si ya existe esa programación.');
    }
    let created: string;
    return { currency, ...plan([source, payee], 'Programar «' + input.name + '» mensualmente desde ' + input.date + ' por ' +
      (input.amount / 100).toFixed(2) + ' ' + currency + ' en «' + source.name + '» con «' + payee.name + '». ' +
      (input.automatic ? 'El motor registrará los movimientos automáticamente.' : 'Solo recordatorio, sin registro automático.') + ' No ordena pagos al banco.',
      async () => {
        created = await api.createSchedule!({ name: input.name, account: input.id, payee: payee.id, posts_transaction: input.automatic,
          amount: input.amount, amountOp: 'is', date: { frequency: 'monthly', interval: 1, start: input.date, patterns: [], endMode: 'never', skipWeekend: false, weekendSolveMode: 'after' } });
      }, async () => (await automations(api)).schedules.some(row => row.id === created && row.account === input.id && row.payee === payee.id &&
        row.amount === input.amount && row.posts_transaction === input.automatic && row.name === input.name && row.next_date === input.date)) };
  }
  if (input.action === 'delete-rule') {
    const rule = find(rules, input.id);
    return plan(rule, 'Eliminar la regla «' + rule.name + '» para futuras importaciones.', () => api.deleteRule!(rule.id),
      async () => !(await api.getRules!()).some(row => row.id === rule.id));
  }
  const schedule = find(schedules, input.id);
  return plan(schedule, 'Eliminar la programación mensual «' + schedule.name + '» con próxima fecha ' + schedule.next_date + '. Los movimientos anteriores se conservan.',
    () => api.deleteSchedule!(schedule.id), async () => !(await api.getSchedules!()).some(row => row.id === schedule.id));
}

async function allocationPlan(api: ActualApiContract, input: Extract<LedgerAction, { action: 'reserve' | 'template' }>) {
  const read = async () => {
    const month = await api.getBudgetMonth!(input.month);
    if (month.month !== input.month || month.budgetMode !== 'envelope') reject('Selecciona un mes de un presupuesto por sobres.');
    return month;
  };
  const month = await read();
  const currency = normalizeCurrencyCode((await api.getPreferences!()).defaultCurrencyCode) ?? reject();
  const money = (value: number) => (value / 100).toFixed(2) + ' ' + currency;
  if (input.action === 'reserve') {
    const held = month.forNextMonth;
    if (held === undefined || !Number.isSafeInteger(held) || held < 0 || !Number.isSafeInteger(month.toBudget) ||
        (input.amount > 0 ? input.amount > month.toBudget! : held === 0) || !Number.isSafeInteger(held + input.amount)) reject('Revisa el importe disponible y la reserva existente.');
    const total = input.amount ? held + input.amount : 0;
    return plan([month.toBudget, held], 'Reserva de ' + input.month + ' para el mes siguiente. Pasará de ' + money(held) + ' a ' + money(total) + '.',
      () => input.amount ? api.holdBudgetForNextMonth!(input.month, input.amount) : api.resetBudgetHold!(input.month),
      async () => (await read()).forNextMonth === total);
  }
  const cat = find(month.categoryGroups.flatMap(group => group.is_income || group.hidden ? [] : group.categories ?? []), input.id);
  const target = await api.getCategoryTemplateAmount!(input.month, cat.id);
  if (cat.hidden || !Number.isSafeInteger(target) || !Number.isSafeInteger(cat.budgeted) || target < 0) reject();
  return plan([cat, target], 'Aplicar plantilla de «' + cat.name + '» en ' + input.month + '. La asignación pasará de ' + money(cat.budgeted!) + ' a ' + money(target) + '.',
    () => api.applyCategoryTemplate!(input.month, cat.id), async () => find((await read()).categoryGroups.flatMap(group => group.categories ?? []), cat.id).budgeted === target);
}

type RemovalAction = Extract<LedgerAction, { action: 'delete-payee' | 'delete-category' | 'delete-account-group' | 'delete-group' }>;
type DirectoryAction = Extract<LedgerAction, { action: 'create-payee' | 'create-account-group' | 'rename-payee' | 'rename-account-group' | 'merge-payees' | 'assign-account-group' }>;
type CatalogAction = Extract<LedgerAction, { action: 'hide-category' | 'show-category' | 'move-category' | 'hide-group' | 'show-group' | 'carryover' }>;
type AutomationAction = Extract<LedgerAction, { action: 'create-rule' | 'create-schedule' | 'delete-rule' | 'delete-schedule' }>;
function isRemovalAction(input: LedgerAction): input is RemovalAction {
  return input.action === 'delete-payee' || input.action === 'delete-category' || input.action === 'delete-account-group' || input.action === 'delete-group';
}
function isAutomationAction(input: LedgerAction): input is AutomationAction {
  return input.action === 'create-rule' || input.action === 'create-schedule' || input.action === 'delete-rule' || input.action === 'delete-schedule';
}
function isClosingAction(input: LedgerAction): input is Closing {
  return input.action === 'close-account' || input.action === 'remove-empty-account';
}
function isDirectoryAction(input: LedgerAction): input is DirectoryAction {
  return input.action === 'create-payee' || input.action === 'create-account-group' || input.action === 'rename-payee' ||
    input.action === 'rename-account-group' || input.action === 'merge-payees' || input.action === 'assign-account-group';
}


async function removeUnusedPlan(api: ActualApiContract, input: RemovalAction): Promise<Plan> {
  const id = input.id;
  const unused = 'Solo se pueden eliminar elementos sin uso. Revisa las referencias o conserva el historial.';
  if (await api.getNote!(id)) reject(unused);
  if (input.action === 'delete-account-group') {
    const group = find((await directory(api)).accountGroups, id);
    if ((await api.getAccounts()).some(account => account.account_group_id === id)) reject(unused);
    return plan(group, 'Eliminar definitivamente el grupo de cuentas vacío «' + group.name + '».',
      () => api.deleteAccountGroup!(id), async () => !(await directory(api)).accountGroups.some(item => item.id === id));
  }
  if (input.action === 'delete-payee') {
    const payee = find((await directory(api)).payees, id);
    if (await api.hasReferences!('payee', id)) reject(unused);
    return plan(payee, 'Eliminar definitivamente el beneficiario sin uso «' + payee.name + '».',
      () => api.deletePayee!(id), async () => !(await directory(api)).payees.some(item => item.id === id));
  }
  const before = await readCategoryCatalog(api);
  if (input.action === 'delete-group') {
    const group = find(before.groups, id);
    if (group.isIncome || group.hidden || before.categories.some(item => item.groupId === id) || JSON.stringify(await api.getRules!()).includes(id)) reject(unused);
    return plan(group, 'Eliminar definitivamente el grupo de gastos vacío «' + group.name + '».',
      () => api.deleteCategoryGroup!(id), async () => !(await readCategoryCatalog(api)).groups.some(item => item.id === id));
  }
  const category = find(before.categories, id);
  if (category.isIncome || category.hidden || category.groupHidden || await api.hasReferences!('category', id)) reject(unused);
  return plan(category, 'Eliminar definitivamente la categoría de gasto sin uso «' + category.name + '».',
    () => api.deleteCategory!(id), async () => !(await readCategoryCatalog(api)).categories.some(item => item.id === id));
}

async function bankSyncPlan(api: ActualApiContract, input: Extract<LedgerAction, { action: 'bank-sync' }>): Promise<Plan> {
  const source = open(await api.getAccounts(), input.id);
  const connection = await api.bankConnection!(source.id);
  if (!connection || !['simpleFin','goCardless','pluggyai','akahu','enableBanking'].includes(connection.source)) {
    reject('Esta cuenta no tiene una conexión bancaria compatible. Puedes importar un extracto en Movimientos.');
  }
  const currency = await currencyFor(api, source);
  return { currency, ...plan([source, connection], 'Sincronizar «' + source.name + '» con ' + connection.source +
    '. El proveedor bancario configurado recibirá la consulta. Se importarán y conciliarán apuntes en esta cuenta.',
    () => api.runBankSync!({ accountId: source.id }), async () => {
      const after = await api.bankConnection!(source.id);
      return after?.source === connection.source && after.account === connection.account && after.status === 'ok' &&
        Boolean(after.lastSync) && after.lastSync !== connection.lastSync;
    }) };
}

async function directoryEditPlan(api: ActualApiContract, input: DirectoryAction): Promise<Plan> {
  const data = await directory(api);
  const group = input.action.endsWith('account-group');
  const list = (items: LedgerDirectory) => group ? items.accountGroups : items.payees;
  if (input.action === 'assign-account-group') {
    const account = open(await api.getAccounts(), input.id);
    const target = find(data.accountGroups, input.destination);
    return plan([account, target], 'Asignar «' + account.name + '» al grupo «' + target.name + '».',
      () => api.updateAccount!(account.id, { account_group_id: target.id }),
      async () => open(await api.getAccounts(), account.id).account_group_id === target.id);
  }
  if (input.action === 'merge-payees') {
    const from = find(data.payees, input.id);
    const target = find(data.payees, input.destination);
    if (from.id === target.id) reject();
    return plan([from, target], 'Fusionar «' + from.name + '» en «' + target.name + '» en todo el historial. Esta acción es irreversible.',
      () => api.mergePayees!(target.id, [from.id]), async () => {
        const after = (await directory(api)).payees;
        return find(after, target.id).name === target.name && !after.some(item => item.id === from.id);
      });
  }
  if (!('name' in input)) reject();
  if (list(data).some(item => item.name.trim().toLowerCase() === input.name.toLowerCase())) reject('Ese nombre ya existe.');
  const current = 'id' in input ? find(list(data), input.id) : null;
  let id = current?.id;
  const fields = { name: input.name };
  return plan(current, (current ? 'Renombrar «' + current.name + '» como ' : group ? 'Crear grupo de cuentas ' : 'Crear beneficiario ') + '«' + input.name + '».',
    async () => {
      if (id) await (group ? api.updateAccountGroup! : api.updatePayee!)(id, fields);
      else id = await (group ? api.createAccountGroup! : api.createPayee!)(fields);
    }, async () => Boolean(id && find(list(await directory(api)), id).name === input.name));
}

async function catalogEditPlan(api: ActualApiContract, input: CatalogAction): Promise<Plan> {
  const catalog = await readCategoryCatalog(api);
  if (input.action === 'hide-group' || input.action === 'show-group') {
    const group = find(catalog.groups, input.id);
    const hidden = input.action === 'hide-group';
    if (group.hidden === hidden) reject();
    return plan(group, (hidden ? 'Ocultar' : 'Mostrar') + ' el grupo «' + group.name + '» y su contenido.',
      () => api.updateCategoryGroup!(group.id, { hidden }),
      async () => find((await readCategoryCatalog(api)).groups, group.id).hidden === hidden);
  }
  const category = find(catalog.categories, input.id);
  const read = async () => find((await readCategoryCatalog(api)).categories, category.id);
  if (category.groupHidden) reject('Muestra primero el grupo de la categoría.');
  if (input.action === 'carryover') {
    const monthCategory = async () => {
      const month = await api.getBudgetMonth!(input.month);
      if (month.month !== input.month || month.budgetMode !== 'envelope' || category.isIncome || category.hidden) reject('El arrastre requiere una categoría de gasto visible en un presupuesto por sobres.');
      return find(month.categoryGroups.flatMap(group => group.categories ?? []), category.id);
    };
    const before = await monthCategory();
    if (before.carryover === input.enabled) reject('El arrastre ya tiene ese valor.');
    return plan([category, before], (input.enabled ? 'Activar' : 'Desactivar') + ' el arrastre del saldo negativo de «' + category.name + '» en ' + input.month + '.',
      () => api.setBudgetCarryover!(input.month, category.id, input.enabled),
      async () => (await monthCategory()).carryover === input.enabled);
  }
  if (input.action === 'move-category') {
    const target = find(catalog.groups, input.destination);
    if (target.hidden || target.isIncome !== category.isIncome || target.id === category.groupId) reject('Elige otro grupo visible del mismo tipo.');
    return plan([category, target], 'Mover «' + category.name + '» al grupo «' + target.name + '».',
      () => api.updateCategory!(category.id, { group_id: target.id }), async () => (await read()).groupId === target.id);
  }
  if (input.action !== 'hide-category' && input.action !== 'show-category') reject();
  const hidden = input.action === 'hide-category';
  if (hidden === category.hidden) reject();
  return plan(category, (hidden ? 'Ocultar' : 'Mostrar') + ' la categoría «' + category.name + '».',
    () => api.updateCategory!(category.id, { hidden }), async () => (await read()).hidden === hidden);
}

export async function prepareAction(api: ActualApiContract, input: LedgerAction): Promise<Plan> {
  if (isRemovalAction(input)) return removeUnusedPlan(api, input);
  if (input.action === 'bank-sync') return bankSyncPlan(api, input);
  if (input.action === 'reserve' || input.action === 'template') return allocationPlan(api, input);
  if (isAutomationAction(input)) return automationPlan(api, input);
  if ('account' in input) return entry(api, input);
  if (isClosingAction(input)) return closing(api, input);
  if (isDirectoryAction(input)) return directoryEditPlan(api, input);
  return catalogEditPlan(api, input);
}
