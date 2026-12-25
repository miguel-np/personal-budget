import { useCallback, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { EmptyState, FeedbackMessage } from './AsyncStates.js';
import { DateField } from './DateField.js';
import { formatCivilDate, formatMoney, formatUnconvertedMoney, isCivilDate, localIsoDate } from './finance-format.js';
import type { Account, LocalDocument } from './wealth-types.js';
import { LinkConflictError, linkRequestError, type LinkConflict, type LinkSaveResult } from './document-link-client.js';

type Link = LocalDocument['links'][number];
type Candidate = Link & { description: string; amount: string };
type Search = { accountId: string; month: string; term: string };
type Results = { candidates: Candidate[]; total: number };
type SearchPayload = { data?: unknown; pagination?: { total?: number }; accountScope?: { accountIds?: string[] }; error?: { code?: string; message?: string } } | null;

function monthRange(month: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return null;
  const startDate = month + '-01';
  if (!isCivilDate(startDate)) return null;
  const end = new Date(startDate + 'T00:00:00Z');
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  return { startDate, endDate: end.toISOString().slice(0, 10) };
}

function candidateAmount(row: Record<string, unknown>): string {
  const value = row.amount;
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return 'Importe no disponible';
  const currency = row.currencyCode ?? row.currency_code;
  return typeof currency === 'string' && /^[A-Za-z]{3}$/.test(currency)
    ? formatMoney(value, currency) : formatUnconvertedMoney(value, null);
}

function candidateFrom(raw: unknown, accountId: string, range: { startDate: string; endDate: string }): Candidate | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  if (row.is_split_child || row.is_child || row.parent_id || row.parent_transaction_id) return null;
  if (typeof row.id !== 'string' || !row.id.trim() || row.id.length > 128 || row.account !== accountId ||
      typeof row.date !== 'string' || !isCivilDate(row.date) || row.date < range.startDate || row.date > range.endDate) return null;
  const concept = [row.payee_name, row.imported_payee, row.notes].find(value => typeof value === 'string' && value.trim());
  return { transactionId: row.id, accountId, transactionDate: row.date,
    description: typeof concept === 'string' ? concept : 'Movimiento sin concepto', amount: candidateAmount(row) };
}

async function findMovements(query: Search, signal: AbortSignal, linkContext: string): Promise<Results> {
  const range = monthRange(query.month);
  if (!query.accountId || !range) throw new Error('Elige una cuenta y un mes válidos.');
  const params = new URLSearchParams({ ...range, accountId: query.accountId, expectedLinkContext: linkContext, limit: '20', offset: '0',
    sortBy: 'date', order: 'desc', ...(query.term.trim() ? { search: query.term.trim() } : {}) });
  const response = await fetch('/api/v1/transactions?' + params.toString(), { signal, headers: { Accept: 'application/json' } });
  const payload = await response.json().catch(() => null) as SearchPayload;
  if (!response.ok) throw linkRequestError(response.status, payload?.error, 'No se pudieron buscar los movimientos.');
  return parseSearchResults(payload, query.accountId, range);
}

function parseSearchResults(payload: SearchPayload, accountId: string, range: { startDate: string; endDate: string }): Results {
  const total = payload?.pagination?.total;
  const ids = payload?.accountScope?.accountIds;
  if (!Array.isArray(payload?.data) || !Array.isArray(ids) || ids.length !== 1 || ids[0] !== accountId ||
      typeof total !== 'number' || !Number.isSafeInteger(total) || total < payload.data.length || payload.data.length > 20) {
    throw new Error('No se pudo confirmar la cuenta o los resultados. Vuelve a buscar.');
  }
  const candidates = payload.data.map(row => candidateFrom(row, accountId, range)).filter((row): row is Candidate => row !== null);
  const counts = new Map<string, number>();
  for (const row of candidates) counts.set(row.transactionId, (counts.get(row.transactionId) ?? 0) + 1);
  return { total, candidates: candidates.filter(row => counts.get(row.transactionId) === 1) };
}

function linkExists(links: readonly Link[], candidate: Link): boolean {
  return links.some(link => link.transactionId === candidate.transactionId);
}

function ManualLink({ accounts, blocked, links, onSave }: {
  accounts: readonly Account[]; blocked: boolean; links: readonly Link[];
  onSave: (link: Link) => Promise<LinkSaveResult>;
}) {
  const [draft, setDraft] = useState<Link>({ transactionId: '', accountId: '', transactionDate: '' });
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (blocked || !draft.transactionId || !draft.accountId || !draft.transactionDate) return;
    if (linkExists(links, draft)) { setError('El movimiento ya está vinculado.'); return; }
    const result = await onSave(draft);
    setError(result.kind === 'error' ? result.message : '');
    if (result.kind === 'saved') setDraft({ transactionId: '', accountId: '', transactionDate: '' });
  }
  return <details>
    <summary>Opciones avanzadas</summary>
    <p>Si conoces los datos del registro, puedes indicar un movimiento de otra cuenta abierta o el registro original de un desglose. Se comprueba que existe en el presupuesto.</p>
    <form className="document-link-form" onSubmit={(event) => { void submit(event); }}>
      <div className="form-grid">
        <label className="field-label">ID del movimiento<input required value={draft.transactionId} disabled={blocked} onChange={(event) => setDraft({ ...draft, transactionId: event.currentTarget.value })} /></label>
        <label className="field-label">Cuenta del vínculo manual<select required value={draft.accountId} disabled={blocked} onChange={(event) => setDraft({ ...draft, accountId: event.currentTarget.value })}><option value="">Selecciona cuenta</option>{accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
        <label className="field-label">Fecha<DateField required type="date" value={draft.transactionDate} disabled={blocked} onValueChange={(value) => setDraft({ ...draft, transactionDate: value })} /></label>
      </div>
      {error ? <FeedbackMessage tone="error">{error}</FeedbackMessage> : null}
      <button className="button secondary" type="submit" aria-disabled={blocked}>Guardar vínculo manual</button>
    </form>
  </details>;
}

function MovementChoices({ results, links, selected, blocked, onSelect }: {
  results: Results; links: readonly Link[]; selected: Candidate | null; blocked: boolean;
  onSelect: (candidate: Candidate) => void;
}) {
  return <>
    {results.total > 20 ? <p>La búsqueda encontró {results.total} movimientos. Solo se examinan los primeros 20; acota el concepto o el mes para encontrar otros.</p> : null}
    {results.candidates.length ? <ul className="document-movement-choices">
      {results.candidates.map(candidate => <li key={candidate.transactionId}>
        <button type="button" className="button secondary document-movement-choice" aria-pressed={selected?.transactionId === candidate.transactionId}
          disabled={blocked || linkExists(links, candidate)} onClick={() => onSelect(candidate)}>
          <strong>{candidate.description}</strong><span>{formatCivilDate(candidate.transactionDate)} · {candidate.amount}</span>
          {linkExists(links, candidate) ? <span>Ya vinculado</span> : null}
        </button>
      </li>)}
    </ul> : <EmptyState title="No hay movimientos que se puedan elegir aquí" body="Prueba otro concepto, mes o cuenta incluida. Los desgloses se vinculan desde las opciones avanzadas." />}
  </>;
}

function searchAvailability(scopeReady: boolean, blocked: boolean, chosenAccount: Account | undefined, searching: boolean, selected: Candidate | null) {
  const fieldsBlocked = !scopeReady || blocked;
  const showResults = scopeReady && Boolean(chosenAccount);
  return { fieldsBlocked, showResults, canSearch: !fieldsBlocked && Boolean(chosenAccount) && !searching,
    canSave: !fieldsBlocked && Boolean(chosenAccount) && Boolean(selected) && !searching };
}

function MovementSearchForm({ query, searchAccounts, scopeReady, blocked, canSearch, searching, onChange, onSearch }: {
  query: Search; searchAccounts: readonly Account[]; scopeReady: boolean; blocked: boolean; canSearch: boolean; searching: boolean;
  onChange: (field: keyof Search, value: string) => void; onSearch: (event: FormEvent<HTMLFormElement>) => Promise<void>;
}) {
  return <>
      {!scopeReady ? <p role="status">No se han confirmado las cuentas incluidas. Revisa el ámbito de análisis antes de buscar.</p> : null}
      {scopeReady && !searchAccounts.length ? <p role="status">No hay cuentas abiertas incluidas en el análisis.</p> : null}
      <form className="document-link-form" onSubmit={(event) => { void onSearch(event); }}>
        <div className="form-grid">
          <label className="field-label">Cuenta<select required value={query.accountId} disabled={blocked} onChange={(event) => onChange('accountId', event.currentTarget.value)}><option value="">Selecciona cuenta</option>{searchAccounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
          <label className="field-label">Mes del movimiento<DateField required type="month" value={query.month} disabled={blocked} onValueChange={(value) => onChange('month', value)} /></label>
          <label className="field-label">Concepto o descripción<input type="search" maxLength={200} value={query.term} disabled={blocked} onChange={(event) => onChange('term', event.currentTarget.value)} /></label>
        </div>
        <button className="button secondary" type="submit" aria-disabled={!canSearch}>{searching ? 'Buscando…' : 'Buscar movimientos'}</button>
      </form>
  </>;
}

export function DocumentMovementPicker({ documentItem, accounts, searchAccounts, scopeReady, blocked, linkContext, onConflict, onSave }: {
  documentItem: LocalDocument; accounts: readonly Account[]; searchAccounts: readonly Account[];
  scopeReady: boolean; blocked: boolean; linkContext: string | null;
  onConflict: (kind: LinkConflict) => void; onSave: (link: Link) => Promise<LinkSaveResult>;
}) {
  const [query, setQuery] = useState<Search>(() => ({ accountId: '', month: (documentItem.documentDate ?? localIsoDate()).slice(0, 7), term: '' }));
  const [results, setResults] = useState<Results | null>(null);
  const [selected, setSelected] = useState<Candidate | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [saveError, setSaveError] = useState('');
  const active = useRef<AbortController | null>(null);
  const alive = useRef(true);
  const saving = useRef(false);

  const invalidate = useCallback(() => {
    active.current?.abort(); active.current = null;
    setSearching(false); setResults(null); setSelected(null); setSearchError(''); setSaveError('');
  }, []);
  useLayoutEffect(() => { alive.current = true; return () => { alive.current = false; active.current?.abort(); active.current = null; }; }, []);
  useLayoutEffect(() => { if (!scopeReady || !linkContext) invalidate(); }, [scopeReady, linkContext, invalidate]);

  function change(field: keyof Search, value: string) {
    invalidate();
    setQuery(previous => ({ ...previous, [field]: value }));
  }
  const chosenAccount = searchAccounts.find(account => account.id === query.accountId);
  const availability = searchAvailability(scopeReady && Boolean(linkContext), blocked, chosenAccount, searching, selected);
  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!linkContext || !availability.canSearch) return;
    invalidate();
    const controller = new AbortController();
    active.current = controller; setSearching(true);
    try {
      const data = await findMovements(query, controller.signal, linkContext);
      if (active.current === controller && !controller.signal.aborted) setResults(data);
    } catch (caught) {
      if (active.current !== controller || controller.signal.aborted) return;
      if (caught instanceof LinkConflictError) { invalidate(); onConflict(caught.conflict); }
      else setSearchError(caught instanceof Error ? caught.message : 'No se pudieron buscar los movimientos.');
    } finally {
      if (active.current === controller) { active.current = null; setSearching(false); }
    }
  }
  async function save(link: Link): Promise<LinkSaveResult> {
    if (!linkContext || blocked || saving.current) return { kind: 'error', message: 'El contexto está cambiando o hay otra operación en curso. Vuelve a intentarlo.' };
    saving.current = true;
    try { return await onSave(link); }
    finally { saving.current = false; }
  }
  async function saveSelected() {
    if (!selected || !availability.canSave || linkExists(documentItem.links, selected)) return;
    setSaveError('');
    const { transactionId, accountId, transactionDate } = selected;
    const result = await save({ transactionId, accountId, transactionDate });
    if (!alive.current) return;
    setSaveError(result.kind === 'error' ? result.message : '');
    if (result.kind === 'saved') setSelected(null);
    if (result.kind === 'conflict') invalidate();
  }

  return <>
    <section className="document-movement-picker" aria-label="Buscar un movimiento">
      <p>Busca en una cuenta incluida en el análisis. Se consultan solo los movimientos del mes elegido. Guardar el vínculo no cambia el movimiento.</p>
      <MovementSearchForm query={query} searchAccounts={searchAccounts} scopeReady={scopeReady} blocked={availability.fieldsBlocked}
        canSearch={availability.canSearch} searching={searching} onChange={change} onSearch={search} />
      {searching ? <p role="status">Buscando movimientos locales…</p> : null}
      {searchError ? <FeedbackMessage tone="error">{searchError}</FeedbackMessage> : null}
      {availability.showResults && results ? <MovementChoices results={results} links={documentItem.links} selected={selected} blocked={blocked} onSelect={setSelected} /> : null}
      {availability.showResults && selected ? <p role="status">Elegido: {selected.description} · {formatCivilDate(selected.transactionDate)} · {selected.amount}</p> : null}
      {saveError ? <FeedbackMessage tone="error">{saveError}</FeedbackMessage> : null}
      <button className="button primary" type="button" aria-disabled={!availability.canSave}
        onClick={() => { void saveSelected(); }}>Guardar vínculo</button>
    </section>
    <ManualLink accounts={accounts} links={documentItem.links} blocked={blocked || !linkContext} onSave={save} />
  </>;
}
