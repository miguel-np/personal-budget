import { DateField } from './DateField.js';
import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { EmptyState, FeedbackMessage, LoadingState } from './AsyncStates.js';
import { formatCivilDate } from './finance-format.js';
import './wealth-editorial.css';
import { useConfirm } from './ConfirmDialog.js';
import { currencyMinorUnitExponent, downloadTextFile, exportDateStamp } from './export-utils.js';

import { WealthBreakdown } from './WealthBreakdown.js';
import { DocumentMovementPicker } from './DocumentMovementPicker.js';
import { DocumentLinkRecoveryNotice, LinkConflictError, readDocumentSnapshot, submitDocumentLink, useDocumentLinkSnapshot, type LinkSaveResult } from './document-link-client.js';
import { formatValuationAmount } from './wealth-valuation-display.js';
import type { Account, LocalDocument, Valuation, WealthAsset, WealthData, WealthKind, WealthSummary } from './wealth-types.js';

interface ApiPayload<T> { readonly data?: T; readonly error?: { readonly message?: string }; }

const WEALTH_KINDS: readonly { value: WealthKind; label: string }[] = [
  { value: 'cash_external', label: 'Efectivo o depósito externo' },
  { value: 'investment_portfolio', label: 'Cartera de inversión' },
  { value: 'security', label: 'Acciones o valores' },
  { value: 'crypto', label: 'Criptoactivos' },
  { value: 'real_estate', label: 'Inmueble' },
  { value: 'vehicle', label: 'Vehículo' },
  { value: 'loan_receivable', label: 'Préstamo a cobrar' },
  { value: 'other_asset', label: 'Otro activo' },
  { value: 'loan', label: 'Préstamo pendiente' },
  { value: 'mortgage', label: 'Hipoteca' },
  { value: 'other_liability', label: 'Otro pasivo' },
];
const PORTABLE_DATASETS = [
  { id: 'planning', label: 'Objetivos y compromisos' },
  { id: 'preferences', label: 'Preferencias de la aplicación' },
  { id: 'financial-actions', label: 'Alertas, decisiones y escenarios' },
  { id: 'periodic-reviews', label: 'Revisiones financieras' },
  { id: 'wealth', label: 'Patrimonio y valoraciones externas' },
  { id: 'documents', label: 'Metadatos y vínculos de justificantes' },
  { id: 'budgets', label: 'Presupuestos mensuales' },
] as const;
type RetryResource = 'wealth' | 'documents';
const wealthUrl = '/api/v1/wealth';
const summaryUrl = '/api/v1/wealth/summary';

type PortableDataset = typeof PORTABLE_DATASETS[number]['id'];

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const payload = await response.json().catch(() => ({})) as ApiPayload<T>;
  if (!response.ok || payload.data === undefined) throw new Error(payload.error?.message ?? 'La API local no pudo completar la operación.');
  return payload.data;
}
function money(amountMinor: number | null, currency: string): string {
  if (amountMinor === null) return 'No disponible';
  try { return new Intl.NumberFormat('es-ES', { style: 'currency', currency }).format(amountMinor / 100); }
  catch { return amountMinor.toLocaleString('es-ES') + ' unidades menores · ' + currency; }
}
function latest(asset: WealthAsset): Valuation | null {
  return [...asset.valuations].sort((a, b) => b.valuedAt.localeCompare(a.valuedAt) || b.createdAt.localeCompare(a.createdAt))[0] ?? null;
}
function formatSize(bytes: number): string {
  return bytes < 1024 * 1024 ? Math.ceil(bytes / 1024) + ' KiB' : (bytes / (1024 * 1024)).toFixed(1) + ' MiB';
}

function documentCountLabel(count: number): string {
  return count + (count === 1 ? ' visible' : ' visibles');
}

function WealthHeadline({ summary }: { summary: WealthSummary | null }) {
  if (!summary) return <article className="panel"><h3>Patrimonio consolidado no disponible</h3><p>El cálculo necesita saldos clasificados y valoraciones externas vigentes que puedan convertirse a la divisa de análisis.</p></article>;
  return (
        <article className="panel wealth-summary" aria-labelledby="wealth-summary-heading">
          <div className="panel-heading"><div><h3 id="wealth-summary-heading">Patrimonio neto en {summary.currency}</h3><p className="wealth-coverage-date">Valorado a {formatCivilDate(summary.asOfDate)}</p></div><span className="status-chip">{summary.status === 'available' ? 'Cobertura completa' : 'Cobertura incompleta'}</span></div>
          <strong className="wealth-net-worth">{money(summary.netWorthMinor, summary.currency)}</strong>
          <WealthBreakdown summary={summary} format={money} />
          <p className="section-footnote">La liquidez se presenta separada del patrimonio: efectivo externo identificado {money(summary.liquidity.cashLikeExternalMinor, summary.currency)}. No se considera dinero disponible para gastar ni se infiere rentabilidad.</p>
          {summary.warnings.length ? <ul className="warning-list">{summary.warnings.map((item) => <li key={item}>{item}</li>)}</ul> : null}
        </article>
  );
}

function valuationMinor(raw: string, currency: string): number {
  const digits = currencyMinorUnitExponent(currency);
  const match = /^(\d+)(?:[,.](\d+))?$/.exec(raw.trim());
  const fraction = match?.[2] ?? '';
  if (!match || fraction.length > digits) {
    const precision = digits === 0 ? 'sin decimales' : 'con hasta ' + digits + ' decimales';
    throw new Error('Importe: escribe cero o un número positivo ' + precision + ', sin separadores de miles.');
  }
  const exact = Number(match[1]! + fraction.padEnd(digits, '0'));
  if (!Number.isSafeInteger(exact)) throw new Error('Importe: supera el rango admitido.');
  return exact;
}

function ValuationForm({ asset, today, busy, onSubmitAttempt, onSave }: {
  asset: WealthAsset;
  today: string;
  busy: boolean;
  onSubmitAttempt: () => void;
  onSave: (form: HTMLFormElement, valuedAt: FormDataEntryValue | null, asset: WealthAsset, amountMinor: number) => Promise<void>;
}) {
  const [valuationDate, setValuationDate] = useState(today);
  const [amountError, setAmountError] = useState('');
  const amountErrorId = useId();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSubmitAttempt();
    const form = event.currentTarget;
    const draft = new FormData(form);
    let amountMinor: number;
    try {
      amountMinor = valuationMinor(String(draft.get('amount') ?? ''), asset.currency);
    } catch (caught) {
      setAmountError(caught instanceof Error ? caught.message : 'Importe: escribe un número válido.');
      form.querySelector<HTMLInputElement>('input[name="amount"]')?.focus();
      return;
    }
    setAmountError('');
    void onSave(form, draft.get('date'), asset, amountMinor);
  }

  return (
    <form onReset={() => setValuationDate(today)} className="wealth-valuation-form" aria-label={'Valoración de ' + asset.name} onSubmit={submit}>
      <div>
        <label className="field-label">Importe ({asset.currency})<input name="amount" required inputMode="decimal" disabled={busy} placeholder="0"
          aria-invalid={Boolean(amountError) || undefined} aria-describedby={amountError ? amountErrorId : undefined} onInput={() => setAmountError('')} /></label>
        {amountError ? <div id={amountErrorId}><FeedbackMessage tone="error">{amountError}</FeedbackMessage></div> : null}
      </div>
      <label className="field-label">Fecha de valoración<DateField name="date" required type="date" max={today} value={valuationDate} onValueChange={setValuationDate} disabled={busy} /></label>
      <button className="button secondary" type="submit" disabled={busy}>Guardar valoración</button>
    </form>
  );
}

export function WealthDocumentsPanel({ accounts, currency, scopeRevision, searchAccounts, scopeReady, scopeUpdating }: {
  accounts: readonly Account[]; currency: string; scopeRevision: number; searchAccounts: readonly Account[]; scopeReady: boolean; scopeUpdating: boolean;
}) {
  const { confirm } = useConfirm();
  const [wealth, setWealth] = useState<WealthData | null>(null);
  const [summary, setSummary] = useState<WealthSummary | null>(null);
  const { documents, linkContext, recovery, accept: acceptDocuments, forget: forgetDocuments, refresh: refreshDocuments, conflict: markLinkConflict } = useDocumentLinkSnapshot();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [includeArchivedDocuments, setIncludeArchivedDocuments] = useState(false);
  const scope = useMemo(() => ({ scopeRevision, currency }), [scopeRevision, currency]);
  const activeScope = useRef<typeof scope | null>(null);
  const fullRequest = useRef<AbortController | null>(null);
  const retryRequest = useRef<AbortController | null>(null);
  const retryFocus = useRef<{ trigger: HTMLButtonElement; headingId: string } | null>(null);
  const [retrying, setRetrying] = useState<RetryResource | null>(null);
  const [wealthUnavailable, setWealthUnavailable] = useState(false);
  const [documentsUnavailable, setDocumentsUnavailable] = useState(false);
  const [assetName, setAssetName] = useState('');
  const [assetKind, setAssetKind] = useState<WealthKind>('investment_portfolio');
  const [assetCurrency, setAssetCurrency] = useState(currency);
  const [assetAccount, setAssetAccount] = useState('');
  const [assetDescription, setAssetDescription] = useState('');
  const [selectedFiles, setSelectedFiles] = useState<FileList | null>(null);
  const [documentName, setDocumentName] = useState('');
  const [documentDate, setDocumentDate] = useState('');
  const [documentIssuer, setDocumentIssuer] = useState('');
  const [documentClass, setDocumentClass] = useState<LocalDocument['classification']>('receipt');
  const linkWrite = useRef(false);
  const [datasets, setDatasets] = useState<PortableDataset[]>(['planning', 'preferences', 'wealth']);
  const [budgetMonth, setBudgetMonth] = useState(new Date().toISOString().slice(0, 7));
  const [includeDocumentFiles, setIncludeDocumentFiles] = useState(false);

  const load = useCallback(async () => {
    if (activeScope.current !== scope) return;
    fullRequest.current?.abort();
    retryRequest.current?.abort();
    retryRequest.current = null;
    retryFocus.current = null;
    setRetrying(null);
    const controller = new AbortController();
    fullRequest.current = controller;
    setLoading(true);
    setError('');
    const [nextWealth, nextDocuments, nextSummary] = await Promise.allSettled([
      request<WealthData>(wealthUrl, { signal: controller.signal }),
      readDocumentSnapshot(controller.signal),
      request<WealthSummary>(summaryUrl, { signal: controller.signal }),
    ]);
    if (controller.signal.aborted) return;
    fullRequest.current = null;
    setWealth(nextWealth.status === 'fulfilled' ? nextWealth.value : null);
    setWealthUnavailable(nextWealth.status === 'rejected');
    if (nextDocuments.status === 'fulfilled') acceptDocuments(nextDocuments.value); else forgetDocuments();
    setDocumentsUnavailable(nextDocuments.status === 'rejected');
    setSummary(nextSummary.status === 'fulfilled' ? nextSummary.value : null);
    setLoading(false);
  }, [scope, acceptDocuments, forgetDocuments]);

  useLayoutEffect(() => {
    activeScope.current = scope;
    void load();
    return () => {
      activeScope.current = null;
      fullRequest.current?.abort();
      retryRequest.current?.abort();
      retryFocus.current = null;
    };
  }, [load, scope]);

  useLayoutEffect(() => {
    const target = retryFocus.current;
    if (!target || retrying !== null) return;
    retryFocus.current = null;
    if (document.activeElement === target.trigger || document.activeElement === document.body) {
      document.getElementById(target.headingId)?.focus();
    }
  }, [retrying]);

  async function retry(resource: RetryResource, trigger: HTMLButtonElement) {
    if (busy || fullRequest.current || retryRequest.current || activeScope.current !== scope) return;
    const controller = new AbortController();
    retryRequest.current = controller;
    setRetrying(resource);
    try {
      if (resource === 'wealth') {
        const [inventory, consolidated] = await Promise.allSettled([
          request<WealthData>(wealthUrl, { signal: controller.signal }),
          request<WealthSummary>(summaryUrl, { signal: controller.signal }),
        ]);
        if (controller.signal.aborted || inventory.status !== 'fulfilled' || consolidated.status !== 'fulfilled') return;
        setWealth(inventory.value);
        setSummary(consolidated.value);
        setWealthUnavailable(false);
      } else {
        const data = await readDocumentSnapshot(controller.signal);
        if (controller.signal.aborted) return;
        refreshDocuments(data);
        setDocumentsUnavailable(false);
      }
      if (document.activeElement === trigger) {
        retryFocus.current = { trigger, headingId: resource === 'wealth' ? 'wealth-register-heading' : 'wealth-documents-list-heading' };
      }
    } catch {
      // Keep the existing section error and retry action; other sections remain unchanged.
    } finally {
      if (!controller.signal.aborted) {
        retryRequest.current = null;
        setRetrying(null);
      }
    }
  }

  function retryAction(resource: RetryResource, label: string) {
    return <button className="button secondary" type="button" aria-disabled={loading || busy || retrying !== null} onClick={(event) => { void retry(resource, event.currentTarget); }}>{retrying === resource ? 'Reintentando…' : label}</button>;
  }

  const activeAssets = useMemo(() => (wealth?.assets ?? []).filter((asset) => includeArchived || asset.status === 'active'), [wealth, includeArchived]);
  const openAccounts = useMemo(() => accounts.filter((account) => !account.closed), [accounts]);
  const classifications = useMemo(() => new Map((wealth?.accountClassifications ?? []).map((entry) => [entry.accountId, entry.classification])), [wealth]);

  async function mutate<T>(url: string, method: string, body?: unknown): Promise<T> {
    return request<T>(url, {
      method,
      headers: { 'content-type': 'application/json', Accept: 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  async function saveAsset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(''); setNotice('');
    try {
      await mutate('/api/v1/wealth/assets', 'POST', {
        name: assetName, kind: assetKind, currency: assetCurrency.toUpperCase(),
        ...(assetDescription.trim() ? { description: assetDescription.trim() } : {}),
        ...(assetAccount ? { actualAccountId: assetAccount, includeInNetWorth: false } : { includeInNetWorth: true }),
      });
      setAssetName(''); setAssetDescription(''); setAssetAccount('');
      setNotice(assetAccount
        ? 'Elemento vinculado a una cuenta. No se suma como elemento externo. El saldo de la cuenta solo se refleja si está incluida en Patrimonio.'
        : 'Elemento patrimonial guardado. Añade una valoración fechada para que pueda sumarse al patrimonio.');
      await load();
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'No se pudo guardar el elemento.'); }
    finally { setBusy(false); }
  }
  async function saveValuation(form: HTMLFormElement, valuedAt: FormDataEntryValue | null, asset: WealthAsset, amountMinor: number) {
    setBusy(true);
    try {
      await mutate('/api/v1/wealth/assets/' + asset.id + '/valuations', 'POST', {
        valuedAt, amountMinor, currency: asset.currency, source: 'manual',
      });
      form.reset(); setNotice('Valoración guardada. El historial anterior se conserva.');
      await load();
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'No se pudo guardar la valoración.'); }
    finally { setBusy(false); }
  }
  async function classifyAccount(accountId: string, value: string) {
    setBusy(true); setError(''); setNotice('');
    try {
      await mutate('/api/v1/wealth/accounts/' + encodeURIComponent(accountId) + '/classification', 'PUT', { classification: value || null });
      setNotice('Clasificación patrimonial de la cuenta actualizada.');
      await load();
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'No se pudo clasificar la cuenta.'); }
    finally { setBusy(false); }
  }
  async function saveSettings(staleAfterDays: number, includeOffBudgetAccounts: boolean) {
    if (!wealth) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await mutate('/api/v1/wealth/settings', 'PUT', { staleAfterDays, includeOffBudgetAccounts });
      setNotice('Reglas de vigencia y ámbito patrimonial guardadas.');
      await load();
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'No se pudo guardar la configuración.'); }
    finally { setBusy(false); }
  }
  async function archiveAsset(asset: WealthAsset) {
    const archived = asset.status === 'active';
    if (!await confirm((archived ? '¿Archivar «' : '¿Reactivar «') + asset.name + '»?', archived ? 'Dejará de contar en el patrimonio activo, pero conserva sus valoraciones.' : 'Volverá a contar en el patrimonio activo.', archived ? 'Archivar elemento' : 'Reactivar elemento')) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await mutate('/api/v1/wealth/assets/' + asset.id + '/status', 'PATCH', { status: archived ? 'archived' : 'active' });
      setNotice(archived ? 'Elemento archivado; conserva sus valoraciones.' : 'Elemento reactivado.');
      await load();
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'No se pudo cambiar el estado.'); }
    finally { setBusy(false); }
  }
  async function removeAsset(asset: WealthAsset) {
    if (!await confirm('¿Eliminar «' + asset.name + '»?', 'Se eliminará el elemento y su historial de valoraciones. No se puede deshacer.', 'Eliminar elemento', 'danger')) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await mutate('/api/v1/wealth/assets/' + asset.id, 'DELETE', { confirm: true });
      setNotice('Elemento y su historial eliminados.');
      await load();
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'No se pudo eliminar el elemento.'); }
    finally { setBusy(false); }
  }
  async function uploadDocument(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(''); setNotice('');
    try {
      const file = selectedFiles?.[0];
      if (!file) throw new Error('Selecciona un archivo PDF, JPEG o PNG.');
      if (file.size > 10 * 1024 * 1024) throw new Error('El archivo supera el límite de 10 MiB.');
      const metadata = {
        displayName: documentName.trim() || file.name,
        ...(documentDate ? { documentDate } : {}),
        ...(documentIssuer.trim() ? { issuer: documentIssuer.trim() } : {}),
        classification: documentClass, reviewStatus: 'pending',
      };
      await request<LocalDocument>('/api/v1/documents', {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream', 'x-document-metadata': JSON.stringify(metadata), Accept: 'application/json' },
        body: file,
      });
      setSelectedFiles(null); setDocumentName(''); setDocumentDate(''); setDocumentIssuer('');
      const input = document.querySelector<HTMLInputElement>('#local-document-file');
      if (input) input.value = '';
      setNotice('Justificante guardado localmente y verificado por su firma binaria.');
      await load();
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'No se pudo guardar el justificante.'); }
    finally { setBusy(false); }
  }
  async function updateDocument(documentItem: LocalDocument, patch: Record<string, unknown>) {
    setBusy(true); setError(''); setNotice('');
    try {
      await mutate('/api/v1/documents/' + documentItem.id, 'PATCH', patch);
      setNotice('Metadatos del justificante actualizados.');
      await load();
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'No se pudo actualizar el justificante.'); }
    finally { setBusy(false); }
  }
  async function updateLinks(documentItem: LocalDocument, draft: LocalDocument['links'][number]): Promise<LinkSaveResult> {
    if (!linkContext || busy || loading || documentsUnavailable || scopeUpdating || linkWrite.current || activeScope.current !== scope) {
      return { kind: 'error', message: 'Espera a que se confirme el contexto antes de guardar el vínculo.' };
    }
    if (!draft.transactionId || !draft.accountId || !draft.transactionDate) return { kind: 'error', message: 'Elige un movimiento válido.' };
    if (documentItem.links.some(link => link.transactionId === draft.transactionId)) return { kind: 'error', message: 'El movimiento ya está vinculado.' };
    linkWrite.current = true;
    setBusy(true); setError(''); setNotice('');
    try {
      await submitDocumentLink(documentItem, draft, linkContext);
      if (activeScope.current !== scope) return { kind: 'conflict' };
      setNotice('Vínculo guardado después de verificar que el movimiento está registrado en el presupuesto.');
      await load();
      return { kind: 'saved' };
    } catch (caught) {
      if (caught instanceof LinkConflictError) { markLinkConflict(caught.conflict); return { kind: 'conflict' }; }
      return { kind: 'error', message: caught instanceof Error ? caught.message : 'No se pudo vincular el movimiento.' };
    } finally { linkWrite.current = false; setBusy(false); }
  }
  async function archiveDocument(documentItem: LocalDocument) {
    const archived = !documentItem.archivedAt;
    if (!await confirm((archived ? '¿Archivar «' : '¿Reactivar «') + documentItem.displayName + '»?', archived ? 'El justificante se archiva y sus vínculos se conservan.' : 'El justificante volverá a estar activo.', archived ? 'Archivar justificante' : 'Reactivar justificante')) return;
    await updateDocumentArchive(documentItem, archived);
  }
  async function updateDocumentArchive(documentItem: LocalDocument, archived: boolean) {
    setBusy(true); setError(''); setNotice('');
    try {
      await mutate('/api/v1/documents/' + documentItem.id + '/archive', 'PATCH', { archived });
      setNotice(archived ? 'Justificante archivado.' : 'Justificante reactivado.');
      await load();
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'No se pudo archivar el justificante.'); }
    finally { setBusy(false); }
  }
  async function removeDocument(documentItem: LocalDocument) {
    if (!await confirm('¿Eliminar «' + documentItem.displayName + '»?', 'Se eliminará el archivo y sus vínculos. No se puede deshacer.', 'Eliminar archivo', 'danger')) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await mutate('/api/v1/documents/' + documentItem.id, 'DELETE', { confirm: true });
      setNotice('Archivo local y metadatos eliminados.');
      await load();
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'No se pudo eliminar el justificante.'); }
    finally { setBusy(false); }
  }
  async function exportPortable(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(''); setNotice('');
    try {
      if (datasets.length === 0) throw new Error('Selecciona al menos un conjunto de datos.');
      const query = new URLSearchParams({ datasets: datasets.join(','), includeDocumentFiles: datasets.includes('documents') && includeDocumentFiles ? 'true' : 'false', ...(datasets.includes('budgets') ? { budgetMonths: budgetMonth } : {}) });
      const response = await fetch('/api/v1/portable-export?' + query.toString(), { headers: { Accept: 'application/json' } });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({})) as ApiPayload<unknown>;
        throw new Error(payload.error?.message ?? 'No se pudo crear la exportación portable.');
      }
      const text = JSON.stringify(await response.json(), null, 2) + '\n';
      downloadTextFile('personal-budget-portable-' + exportDateStamp() + '.json', text, 'application/json;charset=utf-8');
      setNotice('Exportación portable generada en este navegador. No sustituye al backup cifrado.');
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'No se pudo exportar el estado local.'); }
    finally { setBusy(false); }
  }
  const visibleDocuments = documents.filter((item) => includeArchivedDocuments || !item.archivedAt);
  const selectedDocumentCount = visibleDocuments.length;
  const today = new Date().toISOString().slice(0, 10);

  function changeDataset(id: PortableDataset, checked: boolean) {
    setDatasets((current) => checked ? [...current, id] : current.filter((item) => item !== id));
    if (id === 'documents' && !checked) setIncludeDocumentFiles(false);
  }

  return (
    <section className="content-section wealth-documents" aria-labelledby="wealth-documents-heading">
      <div className="section-heading">
        <div><h2 id="wealth-documents-heading">Patrimonio y justificantes</h2></div>
        <span className="date-badge">Datos locales</span>
      </div>
      <p className="section-context">Las valoraciones y los justificantes se guardan en este equipo sin crear movimientos.</p>
      <nav className="wealth-jump" aria-label="En esta página">
        {wealth ? <a href="#wealth-register-heading">Ir al inventario</a> : null}<a href="#wealth-documents-list-heading">Ir a justificantes</a>
        <a href="#wealth-export-heading">Ir a exportar</a><a href="#account-scope-heading">Cambiar cuentas del análisis</a>
      </nav>
      {error ? <FeedbackMessage tone="error" title="No se ha podido completar la operación">{error}</FeedbackMessage> : null}
      {notice ? <FeedbackMessage tone="success">{notice}</FeedbackMessage> : null}
      {loading ? <LoadingState message="Cargando patrimonio y justificantes locales…" /> : null}

      {!loading ? <WealthHeadline summary={summary} /> : null}

      {wealthUnavailable ? <FeedbackMessage tone="error" title="No se ha podido cargar el inventario" action={retryAction('wealth', 'Reintentar inventario')}>El inventario y el patrimonio consolidado se vuelven a consultar juntos. Los justificantes se cargan por separado.</FeedbackMessage> : null}
      {wealth ? (
        <>
          <article className="panel wealth-settings">
            <h3>Clasificación y vigencia</h3>
            <details><summary>Configurar qué cuenta en el patrimonio</summary>
            <p>Indica si cada cuenta es un activo o un pasivo. El nombre y el signo del saldo no bastan para clasificarla.</p>
            <div className="wealth-account-classifications">
              {openAccounts.map((account) => (
                <label className="field-label" key={account.id}>{account.name}
                  <select disabled={busy} value={classifications.get(account.id) ?? ''} onChange={(event) => { void classifyAccount(account.id, event.currentTarget.value); }}>
                    <option value="">Sin clasificar</option><option value="asset">Activo</option><option value="liability">Pasivo</option>
                  </select>
                </label>
              ))}
              {!openAccounts.length ? <p className="muted-copy">No hay cuentas abiertas disponibles.</p> : null}
            </div>
            <div className="form-grid">
              <label className="field-label">Antigüedad máxima de valoración (días)
                <input type="number" min={30} max={365} defaultValue={wealth.settings.staleAfterDays} key={'stale-' + wealth.settings.staleAfterDays} id="wealth-stale-days" />
              </label>
              <label className="check-field"><input type="checkbox" defaultChecked={wealth.settings.includeOffBudgetAccounts} key={'offbudget-' + wealth.settings.includeOffBudgetAccounts} id="wealth-offbudget" /> Incluir cuentas fuera de presupuesto</label>
            </div>
            <div className="button-row"><button className="button secondary" type="button" disabled={busy} onClick={() => {
              const stale = Number(document.querySelector<HTMLInputElement>('#wealth-stale-days')?.value ?? wealth.settings.staleAfterDays);
              const include = document.querySelector<HTMLInputElement>('#wealth-offbudget')?.checked ?? wealth.settings.includeOffBudgetAccounts;
              void saveSettings(stale, include);
            }}>Guardar cobertura</button></div>
            </details>
          </article>

          <div className="wealth-management-grid">
            <article className="panel">
              <div className="panel-heading"><h3 id="wealth-register-heading" tabIndex={-1}>Activos y pasivos externos ({activeAssets.length})</h3><label className="check-field"><input type="checkbox" checked={includeArchived} onChange={(event) => setIncludeArchived(event.currentTarget.checked)} /> Mostrar archivados</label></div>
              {activeAssets.length ? <div className="wealth-asset-list">{activeAssets.map((asset) => {
                const valuation = latest(asset);
                const type = ['loan', 'mortgage', 'other_liability'].includes(asset.kind) ? 'Pasivo' : 'Activo';
                const source = asset.actualAccountId ? 'vinculado' : 'externo';
                return <article className="wealth-asset-card" key={asset.id}>
                  <div className="wealth-asset-title"><div><h4>{asset.name}</h4><p>{type} {source} · {asset.status === 'active' ? 'Vigente' : 'Archivado'}</p></div><strong>{valuation ? formatValuationAmount(valuation) : asset.actualAccountId ? 'Sin importe propio' : 'Sin valoración'}</strong></div>
                  <p>{WEALTH_KINDS.find((kind) => kind.value === asset.kind)?.label}
                    {valuation ? ' · Valorado el ' + valuation.valuedAt : !asset.actualAccountId && asset.status === 'active' ? ' · Añade una valoración fechada' : ''}
                    {asset.actualAccountId ? ' · Vinculado a una cuenta (no suma como elemento externo)' : ''}
                  </p>
                  {asset.description ? <p>{asset.description}</p> : null}
                  {asset.valuations.length > 1 ? <details><summary>Historial de {asset.valuations.length} valoraciones</summary><ul>{[...asset.valuations].sort((a,b)=>b.valuedAt.localeCompare(a.valuedAt)).map((item)=><li key={item.id}>{item.valuedAt} · {formatValuationAmount(item)} · {item.source}</li>)}</ul></details> : null}
                  {asset.status === 'active' && !asset.actualAccountId ? <details className="wealth-row-details">
                    <summary>Añadir valoración</summary>
                    <ValuationForm asset={asset} today={today} busy={busy}
                      onSubmitAttempt={() => { setError(''); setNotice(''); }} onSave={saveValuation} />
                  </details> : null}
                  <div className="button-row"><button className="button secondary" type="button" disabled={busy} onClick={()=>{void archiveAsset(asset);}}>{asset.status === 'active' ? 'Archivar' : 'Reactivar'}</button><button className="button danger" type="button" disabled={busy} onClick={()=>{void removeAsset(asset);}}>Eliminar historial</button></div>
                </article>;
              })}</div> : <p className="muted-copy">No hay elementos externos en esta vista. Consulta los saldos registrados en Cuentas.</p>}
            </article>
            <article className="panel">
              <h3>Añadir activo o pasivo externo</h3>
              <p>Vincula una cuenta solo si el valor ya figura en ella. Si la vinculas, el elemento no suma como externo.</p>
              <form onSubmit={(event) => { void saveAsset(event); }}>
                <label className="field-label">Nombre<input required maxLength={120} value={assetName} onChange={(event) => setAssetName(event.currentTarget.value)} /></label>
                <label className="field-label">Tipo<select value={assetKind} onChange={(event) => setAssetKind(event.currentTarget.value as WealthKind)}>{WEALTH_KINDS.map((kind) => <option key={kind.value} value={kind.value}>{kind.label}</option>)}</select></label>
                <label className="field-label">Divisa<input required maxLength={3} minLength={3} pattern="[A-Za-z]{3}" value={assetCurrency} onChange={(event) => setAssetCurrency(event.currentTarget.value.toUpperCase())} /></label>
                <label className="field-label">Cuenta que ya incluye este valor (opcional)<select value={assetAccount} onChange={(event) => setAssetAccount(event.currentTarget.value)}><option value="">Ninguna cuenta</option>{openAccounts.map((account) => <option value={account.id} key={account.id}>{account.name}</option>)}</select></label>
                <label className="field-label">Notas<input maxLength={2_000} value={assetDescription} onChange={(event) => setAssetDescription(event.currentTarget.value)} /></label>
                <button className="button primary" type="submit" disabled={busy}>Guardar elemento</button>
              </form>
            </article>
          </div>
        </>
      ) : null}

      <article className="panel local-documents">
        <div className="panel-heading"><h3 id="wealth-documents-list-heading" tabIndex={-1}>Justificantes y contratos</h3>{!documentsUnavailable && !loading ? <span>{documentCountLabel(selectedDocumentCount)}</span> : null}</div>
        <p>PDF, JPEG o PNG, hasta 10 MiB por archivo. Los justificantes se guardan localmente; no se envían a terceros ni se extrae su texto.</p>
        <details className="wealth-upload"><summary>Añadir un justificante</summary>
        <form onSubmit={(event)=>{void uploadDocument(event);}} className="document-upload-form">
          <label className="field-label">Archivo<input id="local-document-file" required type="file" accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png" onChange={(event)=>setSelectedFiles(event.currentTarget.files)} /></label>
          <label className="field-label">Nombre visible<input maxLength={200} value={documentName} onChange={(event)=>setDocumentName(event.currentTarget.value)} placeholder="Nombre del justificante" /></label>
          <label className="field-label">Fecha del documento<DateField type="date" clearable value={documentDate} onValueChange={next => setDocumentDate(next)} /></label>
          <label className="field-label">Emisor<input maxLength={200} value={documentIssuer} onChange={(event)=>setDocumentIssuer(event.currentTarget.value)} /></label>
          <label className="field-label">Tipo<select value={documentClass} onChange={(event)=>setDocumentClass(event.currentTarget.value as LocalDocument['classification'])}>
            <option value="receipt">Recibo</option><option value="invoice_received">Factura recibida</option><option value="invoice_issued">Factura emitida</option><option value="expense">Gasto</option><option value="income">Ingreso</option><option value="asset">Activo</option><option value="contract">Contrato</option><option value="other">Otro</option>
          </select></label>
          <button className="button primary" type="submit" disabled={busy || documentsUnavailable}>Guardar justificante</button>
        </form>
        </details>
        {documentsUnavailable ? <FeedbackMessage tone="error" title="No se han podido consultar los justificantes" action={retryAction('documents', 'Reintentar justificantes')}>No se muestran como vacíos mientras no se pueda consultar el archivo.</FeedbackMessage> : null}
        <DocumentLinkRecoveryNotice recovery={recovery} linkContext={linkContext} loading={loading} documentsUnavailable={documentsUnavailable}
          busy={busy} retrying={retrying !== null} onRefresh={trigger => { void retry('documents', trigger); }} />
        <div className="document-list-controls"><label className="check-field"><input type="checkbox" checked={includeArchivedDocuments} onChange={(event) => setIncludeArchivedDocuments(event.currentTarget.checked)} /> Mostrar justificantes archivados</label></div>
        <div className="local-document-list">
          {visibleDocuments.map((item) => (
            <article className="local-document-card" key={item.id}>
              <div className="wealth-asset-title"><div><h4>{item.displayName}</h4><p>{item.mediaType === 'application/pdf' ? 'PDF' : item.mediaType === 'image/png' ? 'PNG' : 'JPEG'} · {formatSize(item.sizeBytes)} · {item.documentDate ? formatCivilDate(item.documentDate) : 'Fecha no indicada'} · {item.reviewStatus === 'reviewed' ? 'Revisado' : item.reviewStatus === 'incomplete' ? 'Incompleto' : 'Pendiente de revisar'}</p></div><a className="button secondary" href={'/api/v1/documents/' + item.id + '/file'} aria-label={'Descargar ' + item.displayName}>Descargar</a></div>
              {item.issuer ? <p>Emisor: {item.issuer}</p> : null}
              {item.links.length ? <p>{item.links.length} movimiento(s) vinculado(s): {item.links.map((link) => formatCivilDate(link.transactionDate) + ' · ' + (accounts.find((account) => account.id === link.accountId)?.name ?? link.accountId)).join('; ')}</p> : <p className="muted-copy">Sin movimientos vinculados.</p>}
              <details className="wealth-row-details"><summary>Vincular a un movimiento</summary>
                <DocumentMovementPicker key={JSON.stringify([scopeRevision, currency])} documentItem={item}
                  accounts={openAccounts} searchAccounts={searchAccounts} scopeReady={scopeReady && !scopeUpdating}
                  linkContext={linkContext} onConflict={markLinkConflict} blocked={busy || loading || documentsUnavailable || scopeUpdating} onSave={(draft) => updateLinks(item, draft)} />
              </details>
              <div className="button-row">
                <label className="field-label">Revisión<select disabled={busy} value={item.reviewStatus} onChange={(event)=>{void updateDocument(item,{reviewStatus:event.currentTarget.value});}}><option value="pending">Pendiente</option><option value="reviewed">Revisado</option><option value="incomplete">Incompleto</option></select></label>
                <button className="button secondary" type="button" disabled={busy} onClick={()=>{void archiveDocument(item);}}>{item.archivedAt?'Reactivar':'Archivar'}</button>
                <button className="button danger" type="button" disabled={busy} onClick={()=>{void removeDocument(item);}}>Eliminar</button>
              </div>
            </article>
          ))}
          {!selectedDocumentCount && !documentsUnavailable && !loading ? <EmptyState title="No hay justificantes en esta vista" body="Puedes guardar un archivo o mostrar los justificantes archivados." /> : null}
        </div>
      </article>

      <article className="panel portable-export-panel">
        <div className="panel-heading"><h3 id="wealth-export-heading" tabIndex={-1}>Exportar estado local</h3></div>
        <p>Elige qué datos incluir en el archivo JSON. Los movimientos y los informes tienen sus propias exportaciones.</p>
        <form onSubmit={(event)=>{void exportPortable(event);}}>
          <div className="portable-dataset-list">{PORTABLE_DATASETS.map((dataset)=>(
            <label className="check-field" key={dataset.id}><input type="checkbox" checked={datasets.includes(dataset.id)} onChange={(event) => changeDataset(dataset.id, event.currentTarget.checked)} /> {dataset.label}</label>
          ))}</div>
          {datasets.includes('documents')?<label className="check-field"><input type="checkbox" checked={includeDocumentFiles} onChange={(event)=>setIncludeDocumentFiles(event.currentTarget.checked)} /> Incluir los archivos de los justificantes, no solo sus datos (hasta 20 MiB)</label>:null}
          {datasets.includes('budgets')?<label className="field-label">Mes presupuestario a incluir<DateField type="month" required value={budgetMonth} onValueChange={next => setBudgetMonth(next)} /></label>:null}
          <p className="section-footnote">El archivo no es una copia de seguridad. Si incluyes los justificantes, quien reciba el JSON podrá acceder a su contenido.</p>
          <button className="button primary" type="submit" disabled={busy || datasets.length===0}>Generar exportación portable JSON</button>
        </form>
      </article>
    </section>
  );
}
