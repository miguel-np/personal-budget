import { readCamt, readQif } from './bank-statement.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { decodeCsvBytes, MAX_CSV_FILE_BYTES, parseCsv, type DateFormat, type Delimiter } from './csv-import.js';
import { decodeOfxBytes, MAX_OFX_FILE_BYTES, parseOfx, parseQfxBytes, type OfxParseResult } from './ofx-import.js';
import {
  ImportActionButtons, ImportCategoryGuidance, ImportOutcomeMessages, ImportPanelGuidance, ImportPanelHeading, ImportParsedSource,
  ImportRecoveryPanel, ImportSourceFields, importConfirmationLabel, previewMessage, type FileFormat,
} from './ImportPanelParts.js';
import { ImportBudgetChangedError, ImportRequestError, sendImport, MovementContextChangedError, requireMovementContext } from './movement-api.js';
import { deriveView } from './import-panel-view.js';
import { recoveryReviewScope, type RecoveryReviewScope } from './import-recovery-review.js';
import { commitStatement, previewManualReview, withManualReviewToken, type ManualReview } from './manual-import-review.js';
import { ImportRecoveryMovements } from './ImportRecoveryMovements.js';
import { StatementInbox } from './StatementInbox.js';
import { getInboxFile, inboxNeedsReview, type InboxStatement } from './statement-inbox-api.js';
import {
  buildCsvRecords, detectColumns, EMPTY_COLUMNS, ofxCommitCurrencyError, ofxCurrencyState, ofxPreviewRecords, ofxSourceOptions,
  type CsvColumns, type CsvDuplicatePolicy, type CsvBuildResult,
} from './movement-csv.js';
import type { ImportRecord, ImportResult, ImportSourceOptions, MovementAccount, MovementCategory } from './movement-types.js';
import { statementImportHeadingId } from './movement-category-link.js';

interface ImportPanelProps {
  open: boolean;
  resetKey: number;
  reviewRevision?: number;
  movementContext: string | null;
  onContextChanged: () => void;
  openAccounts: readonly MovementAccount[];
  categories: readonly MovementCategory[];
  onImported: (notice?: string) => void;
}

function classifyFile(file: File): FileFormat | null {
  const hasExtension = /\.[^.]+$/i.test(file.name);
  if (/\.(csv|qif|camt|xml)$/i.test(file.name) || (!hasExtension && (file.type === 'text/csv' || file.type === 'application/vnd.ms-excel'))) return 'csv';
  if (/\.(?:ofx|qfx)$/i.test(file.name) || (!hasExtension && (file.type === 'application/x-ofx' || file.type === 'application/ofx'))) return 'ofx';
  return null;
}
function readTable(text: string, delimiter: Delimiter, failure: string): { headerRow: string[]; rows: string[][] } {
  const rows = parseCsv(text, delimiter);
  if (rows.length < 2) throw new Error(failure);
  return { headerRow: rows[0]!.map((cell) => cell.trim()), rows: rows.slice(1) };
}
export function ImportPanel({ open, resetKey, openAccounts, categories, onImported, reviewRevision = 0, movementContext, onContextChanged }: ImportPanelProps) {
  const [accountId, setAccountId] = useState('');
  const [fileName, setFileName] = useState('');
  const [statementCurrency, setStatementCurrency] = useState<string | null>(null);
  const [csvText, setCsvText] = useState('');
  const [delimiter, setDelimiter] = useState<Delimiter>(';');
  const [decimalSeparator, setDecimalSeparator] = useState<',' | '.'>(',');
  const [dateFormat, setDateFormat] = useState<DateFormat>('dmy');
  const [headers, setHeaders] = useState<string[]>([]);
  const [csvRows, setCsvRows] = useState<string[][]>([]);
  const [columns, setColumns] = useState<CsvColumns>(EMPTY_COLUMNS);
  const [invertSign, setInvertSign] = useState(false);
  const [records, setRecords] = useState<ImportRecord[] | null>(null);
  const [previewAccountId, setPreviewAccountId] = useState('');
  const [csvAnalysis, setCsvAnalysis] = useState<CsvBuildResult | null>(null);
  const [csvDuplicatePolicy, setCsvDuplicatePolicy] = useState<CsvDuplicatePolicy | null>(null);
  const [csvValidOnlyAcknowledged, setCsvValidOnlyAcknowledged] = useState(false);
  const [ofxRejectedAcknowledged, setOfxRejectedAcknowledged] = useState(false);
  const [recoveryState, setRecoveryState] = useState<'none' | 'partial' | 'unknown' | 'review'>('none');
  const [recoveryScope, setRecoveryScope] = useState<RecoveryReviewScope | null>(null);
  const [recoveryResult, setRecoveryResult] = useState<ImportResult | null>(null);
  const [reconciliationPreviewReady, setReconciliationPreviewReady] = useState(false);
  const [manualReviewAcknowledged, setManualReviewAcknowledged] = useState(false);
  const version = useRef(0);
  const fileReadVersion = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const operationVersion = useRef(0);
  const manualReview = useRef<ManualReview | null>(null);
  const previewSourceOptions = useRef<ImportSourceOptions | undefined>(undefined);
  const inboxRecovery = useRef(new Map<string, 'partial' | 'unknown' | 'review'>());
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [fileFormat, setFileFormat] = useState<FileFormat | null>(null);
  const [ofxParsed, setOfxParsed] = useState<OfxParseResult | null>(null);
  const [ofxAcknowledged, setOfxAcknowledged] = useState(false);
  const [inboxId, setInboxId] = useState<string | null>(null);
  const [inboxRefreshKey, setInboxRefreshKey] = useState(0);

  useEffect(() => {
    if (resetKey > 0) setError('');
  }, [resetKey]);

  const csvPreviewSettings = fileFormat === 'csv' ? JSON.stringify([delimiter, decimalSeparator, dateFormat, invertSign, columns]) : null;
  const previewCsvRows = fileFormat === 'csv' ? csvRows : null;
  useLayoutEffect(() => {
    version.current += 1;
    setRecords(null);
    setResult(null);
    setCsvAnalysis(null);
    setCsvDuplicatePolicy(null);
    setCsvValidOnlyAcknowledged(false);
    setOfxRejectedAcknowledged(false);
    setReconciliationPreviewReady(false);
    setManualReviewAcknowledged(false);
  }, [accountId, fileFormat, ofxParsed, ofxAcknowledged, previewCsvRows, csvPreviewSettings, reviewRevision]);

  useLayoutEffect(() => { setMessage(''); setError(''); setOfxAcknowledged(false); }, [reviewRevision]);

  useEffect(() => () => {
    fileReadVersion.current += 1;
    version.current += 1;
  }, []);

  function resetFile(): void {
    setRecoveryScope(null);
    setInboxId(null);
    setError('');
    setMessage('');
    setRecords(null);
    setResult(null);
    setCsvRows([]);
    setHeaders([]);
    setStatementCurrency(null);
    setCsvText('');
    setFileName('');
    setFileFormat(null);
    setOfxParsed(null);
    setOfxAcknowledged(false);
    setCsvAnalysis(null);
    setCsvDuplicatePolicy(null);
    setCsvValidOnlyAcknowledged(false);
    setOfxRejectedAcknowledged(false);
    setReconciliationPreviewReady(false);
    setManualReviewAcknowledged(false);
  }
  async function loadOfx(file: File, readVersion: number, fromInbox = false) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (readVersion !== fileReadVersion.current) return;
    const parsed = /\.qfx$/iu.test(file.name) ? parseQfxBytes(bytes) : parseOfx(decodeOfxBytes(bytes));
    if (readVersion !== fileReadVersion.current) return;
    setFileFormat('ofx');
    setOfxParsed(parsed);
    setFileName(file.name);
    setMessage(
      parsed.records.length + ' operaciones válidas; ' + parsed.rejected.length +
      ' rechazadas y ' + parsed.duplicateRecords +
      ' duplicadas dentro del archivo omitidas. ' + (fromInbox
        ? 'El servidor local ha leído el archivo autorizado y lo ha entregado al navegador para analizarlo.'
        : 'El archivo seleccionado manualmente se ha leído y analizado en el navegador; el original no se envía al servidor.'),
    );
  }
  async function loadCsv(file: File, readVersion: number, fromInbox = false) {
    const original = decodeCsvBytes(new Uint8Array(await file.arrayBuffer()));
    if (readVersion !== fileReadVersion.current) return;
    const converted = !fromInbox && /\.qif$/iu.test(file.name) ? readQif(original) :
      !fromInbox && /\.(camt|xml)$/iu.test(file.name) ? readCamt(original) : null;
    const text = converted?.text ?? original;
    const table = readTable(text, converted ? ';' : delimiter, 'El archivo debe contener una cabecera y al menos una fila de datos.');
    if (readVersion !== fileReadVersion.current) return;
    if (converted) {
      setStatementCurrency(converted.currency);
      setDelimiter(';'); setDecimalSeparator('.'); setDateFormat(converted.dateFormat); setInvertSign(false);
    }
    setFileFormat('csv');
    setFileName(file.name);
    setCsvText(text);
    setHeaders(table.headerRow);
    setCsvRows(table.rows);
    setColumns(detectColumns(table.headerRow));
    setMessage(converted ? converted.hint : fromInbox
      ? table.rows.length + ' filas detectadas. El servidor local ha leído el archivo autorizado y lo ha entregado al navegador para analizarlo; al previsualizar o confirmar se envían los registros normalizados a la API local.'
      : table.rows.length + ' filas detectadas. El archivo original se procesa en el navegador y no se envía al servidor; al previsualizar o confirmar se envían los registros normalizados a la API local.');
  }
  async function handleFile(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const readVersion = ++fileReadVersion.current;
    version.current += 1;
    const file = input.files?.[0];
    resetFile();
    if (!file) return;
    const format = classifyFile(file);
    if (!format) {
      setError('Selecciona CSV, OFX, QFX, QIF o CAMT.053 compatible.');
      input.value = '';
      return;
    }
    const maxFileBytes = format === 'csv' ? MAX_CSV_FILE_BYTES : MAX_OFX_FILE_BYTES;
    if (file.size > maxFileBytes) {
      setError('El archivo supera el límite de 350 KB. Divide el extracto en archivos más pequeños.');
      input.value = '';
      return;
    }
    try {
      if (format === 'ofx') await loadOfx(file, readVersion);
      else await loadCsv(file, readVersion);
    } catch (caught) {
      if (readVersion !== fileReadVersion.current) return;
      setFileFormat(null);
      setOfxParsed(null);
      setError(caught instanceof Error ? caught.message : 'No se ha podido leer el archivo local.');
      input.value = '';
    }
  }
  async function selectInboxStatement(statement: InboxStatement) {
    const readVersion = ++fileReadVersion.current;
    version.current += 1;
    if (fileInputRef.current) fileInputRef.current.value = '';
    resetFile();
    setRecoveryState('none');
    setRecoveryResult(null);
    setBusy(true);
    try {
      const format = statement.format.toLowerCase();
      if (format !== 'csv' && format !== 'ofx') throw new Error('El formato de este extracto no es CSV ni OFX compatible.');
      const file = await getInboxFile(statement, format === 'csv' ? MAX_CSV_FILE_BYTES : MAX_OFX_FILE_BYTES);
      if (readVersion !== fileReadVersion.current) return;
      if (format === 'ofx') await loadOfx(file, readVersion, true);
      else await loadCsv(file, readVersion, true);
      if (readVersion !== fileReadVersion.current) return;
      setInboxId(statement.id);
      const remembered = inboxRecovery.current.get(statement.id);
      if (remembered) setRecoveryState(remembered);
      else if (inboxNeedsReview(statement)) {
        const status = statement.status.toLowerCase();
        setRecoveryState(status === 'partial' ? 'partial' : status === 'unknown' ? 'unknown' : 'review');
      }
    } catch (caught) {
      if (readVersion === fileReadVersion.current) setError(caught instanceof Error ? caught.message : 'No se ha podido cargar el extracto de la bandeja.');
    } finally {
      if (readVersion === fileReadVersion.current) setBusy(false);
    }
  }
  function rebuildForDelimiter(nextDelimiter: Delimiter) {
    version.current += 1;
    setRecords(null);
    setResult(null);
    setReconciliationPreviewReady(false);
    setManualReviewAcknowledged(false);
    setDelimiter(nextDelimiter);
    if (!csvText) return;
    try {
      const table = readTable(csvText, nextDelimiter, 'El archivo debe tener cabecera y datos.');
      setHeaders(table.headerRow);
      setCsvRows(table.rows);
      setColumns(detectColumns(table.headerRow));
      setRecords(null);
      setResult(null);
      setCsvAnalysis(null);
      setCsvDuplicatePolicy(null);
      setCsvValidOnlyAcknowledged(false);
      setMessage(table.rows.length + ' filas detectadas con el nuevo delimitador.');
      setError('');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Delimitador no válido.');
    }
  }
  function updateColumn(key: keyof CsvColumns, value: string) {
    version.current += 1;
    const splitColumn = key === 'debit' || key === 'credit';
    setColumns((current) => ({
      ...current,
      [key]: value,
      ...(splitColumn ? { amount: '' } : {}),
      ...(key === 'amount' && value !== '' ? { debit: '', credit: '' } : {}),
    }));
    setRecords(null);
    setResult(null);
    setCsvAnalysis(null);
    setCsvDuplicatePolicy(null);
    setCsvValidOnlyAcknowledged(false);
    setReconciliationPreviewReady(false);
    setManualReviewAcknowledged(false);
  }
  async function resolveRecords(expectedVersion: number): Promise<ImportRecord[] | null> {
    if (expectedVersion !== version.current) return null;
    if (fileFormat === 'ofx') {
      if (ofxParsed?.rejected.length && !ofxRejectedAcknowledged) {
        setMessage('Confirma que deseas continuar solo con los registros válidos del extracto y omitir los rechazados.');
        return null;
      }
      return ofxPreviewRecords(ofxParsed, selectedNativeCurrency, ofxAcknowledged);
    }
    if (fileFormat !== 'csv' || !csvRows.length) throw new Error('Carga primero un archivo CSV con cabecera y datos.');
    const analysis = await buildCsvRecords(csvRows, categories, {
      accountId, expectedColumns: headers.length, columns, dateFormat, decimalSeparator, invertSign,
    }, csvDuplicatePolicy);
    if (expectedVersion !== version.current) return null;
    setCsvAnalysis(analysis);
    if (analysis.duplicateGroups.length > 0 && csvDuplicatePolicy === null) {
      setMessage('El CSV contiene copias idénticas. Elige si deseas omitirlas o conservar cada repetición antes de previsualizar.');
      return null;
    }
    if (analysis.rejected.length > 0 && !csvValidOnlyAcknowledged) {
      setMessage('Hay filas CSV rechazadas. Revisa el diagnóstico y confirma si deseas importar únicamente las filas válidas.');
      return null;
    }
    if (analysis.records.length === 0) throw new Error('No hay movimientos válidos que importar. No se ha guardado ningún cambio.');
    return [...analysis.records];
  }
  function sourceOptions(): ImportSourceOptions {
    const context = { expectedMovementContext: requireMovementContext(movementContext) };
    const ofx = fileFormat === 'ofx' && ofxParsed
      ? ofxSourceOptions(ofxParsed, ofxCurrencyState(ofxParsed, selectedNativeCurrency), ofxAcknowledged) : undefined;
    if (!inboxId) return { ...context, ...ofx, manualStatement: true };
    if (fileFormat === 'ofx') return { ...context, ...ofx, inboxId, inboxOptions: { format: 'ofx', rejectedAcknowledged: ofxRejectedAcknowledged } };
    if (fileFormat === 'csv') return {
      ...context, inboxId,
      inboxOptions: {
        format: 'csv', delimiter, decimalSeparator, dateFormat, invertSign,
        columns: { ...columns }, duplicatePolicy: csvDuplicatePolicy, validOnlyAcknowledged: csvValidOnlyAcknowledged,
      },
    };
    throw new Error('Selecciona de nuevo el extracto de la bandeja antes de previsualizar.');
  }
  function requireOpenAccount(failure: string): void {
    if (statementCurrency && statementCurrency !== (selectedNativeCurrency || selectedAccount?.currencyCode)) {
      throw new Error('Elige una cuenta cuya divisa coincida con el extracto CAMT.053 en ' + statementCurrency + '.');
    }
    if (!accountId || !openAccounts.some((account) => account.id === accountId)) throw new Error(failure);
  }

  function applyPreviewReview(review: ManualReview | null, account: string, resolved: ImportRecord[], result: ImportResult) {
    manualReview.current = review;
    const needsReview = Boolean(result.manualReviewToken) || (review !== null && review.previous !== null);
    if (needsReview && recoveryState === 'none') {
      setRecoveryScope(recoveryReviewScope(account, selectedAccount, resolved, requireMovementContext(movementContext)));
      setRecoveryState('review');
    }
    setReconciliationPreviewReady(needsReview || recoveryState !== 'none');
  }

  async function previewImport() {
    const operationId = ++operationVersion.current;
    setError('');
    setMessage('');
    // A failed re-preview must not leave an older import confirmation actionable.
    setRecords(null);
    setResult(null);
    setReconciliationPreviewReady(false);
    setManualReviewAcknowledged(false);
    setBusy(true);
    const previewAccount = accountId;
    const startVersion = version.current;
    let inboxPreviewSent = false;
    try {
      requireOpenAccount('Selecciona explícitamente una cuenta de destino abierta.');
      const resolved = await resolveRecords(startVersion);
      if (!resolved || startVersion !== version.current || previewAccount !== accountId) return;
      const options = sourceOptions();
      inboxPreviewSent = Boolean(options?.inboxId);
      const review = options.inboxId ? null : await previewManualReview(requireMovementContext(movementContext), previewAccount, resolved);
      if (startVersion !== version.current) return;
      const response = await sendImport('/api/v1/import/preview', previewAccount, resolved, options);
      if (startVersion !== version.current || previewAccount !== accountId) return;
      applyPreviewReview(review, previewAccount, resolved, response);
      previewSourceOptions.current = withManualReviewToken(options, response);
      setRecords(resolved);
      setPreviewAccountId(previewAccount);
      setResult(response);
      const notice = review && review.previous === undefined
        ? ' El navegador no permite consultar las revisiones locales. Comprueba el historial antes de cada envío.' : '';
      setMessage(previewMessage(fileFormat, ofxParsed, resolved.length, response) + notice);
    } catch (caught) {
      if (caught instanceof MovementContextChangedError) { onContextChanged(); return; }
      if (inboxPreviewSent && inboxId) {
        inboxRecovery.current.set(inboxId, 'review');
        setRecoveryState('review');
        setInboxRefreshKey((key) => key + 1);
      }
      if (startVersion === version.current || inboxPreviewSent) setError(caught instanceof Error ? caught.message : 'No se ha podido previsualizar la importación.');
    } finally {
      if (operationId === operationVersion.current) setBusy(false);
    }
  }
  function handleCommitFailure(caught: unknown, scope: RecoveryReviewScope | null): void {
    if (caught instanceof ImportRequestError && (caught.outcome === 'partial' || caught.outcome === 'unknown')) {
      if (inboxId) {
        inboxRecovery.current.set(inboxId, caught.outcome);
        setInboxRefreshKey((key) => key + 1);
      }
      setRecoveryScope(scope);
      setRecoveryState(caught.outcome);
      setReconciliationPreviewReady(false);
      setManualReviewAcknowledged(false);
      setRecords(null);
      setResult(null);
      setRecoveryResult(caught.result ?? null);
      setMessage(caught.outcome === 'partial'
        ? 'La importación quedó incompleta. Revisa los movimientos del presupuesto y genera una nueva previsualización antes de autorizar otro envío.'
        : 'No se pudo verificar la importación. Es posible que se hayan guardado cambios. Revisa los movimientos del presupuesto antes de volver a enviar.');
    } else {
      setError(caught instanceof Error ? caught.message : 'No se ha podido confirmar la importación.');
    }
  }
  async function commitImport() {
    if (!records) return;
    const operationId = ++operationVersion.current;
    if (recoveryState !== 'none' && (!reconciliationPreviewReady || !manualReviewAcknowledged)) {
      setError('Después de un resultado parcial o incierto, vuelve a previsualizar y confirma que has revisado los movimientos del presupuesto antes de reenviar.');
      return;
    }
    if (previewAccountId !== accountId) {
      setRecords(null);
      setResult(null);
      setError('La cuenta destino ha cambiado desde la previsualización. Previsualiza de nuevo antes de confirmar.');
      return;
    }
    setBusy(true);
    setError('');
    setMessage('');
    let scope: RecoveryReviewScope | null = null;
    try {
      requireOpenAccount('La cuenta destino ya no está abierta. Selecciona una cuenta y vuelve a previsualizar.');
      if (fileFormat === 'ofx') {
        const currencyError = ofxCommitCurrencyError(ofxParsed, selectedNativeCurrency, ofxAcknowledged);
        if (currencyError) {
          setRecords(null);
          throw new Error(currencyError);
        }
      }
      const options = previewSourceOptions.current;
      if (options?.expectedMovementContext !== requireMovementContext(movementContext)) throw new MovementContextChangedError();
      scope = recoveryReviewScope(previewAccountId, selectedAccount, records, requireMovementContext(movementContext));
      const response = await commitStatement(previewAccountId, records, options, manualReview.current,
        recoveryState !== 'none' && manualReviewAcknowledged);
      if (inboxId) {
        inboxRecovery.current.delete(inboxId);
        setInboxRefreshKey((key) => key + 1);
      }
      setRecoveryScope(null);
      setRecoveryState('none');
      setRecoveryResult(null);
      setReconciliationPreviewReady(false);
      setManualReviewAcknowledged(false);
      setResult(response);
      setRecords(null);
      onImported(
        importConfirmationLabel(fileFormat, ofxParsed) +
        response.added + ' añadido(s), ' + response.updated +
        ' actualizado(s) y ' + response.errors +
        ' error(es). Los movimientos se concilian mediante su identificador importado.',
      );
    } catch (caught) {
      const budgetChanged = caught instanceof MovementContextChangedError || caught instanceof ImportBudgetChangedError;
      if (budgetChanged) { setRecords(null); setResult(null); onContextChanged(); return; }
      handleCommitFailure(caught, scope);
    } finally {
      if (operationId === operationVersion.current) setBusy(false);
    }
  }

  const columnOptions = useMemo(() => headers.map((header, index) => ({
    value: String(index),
    label: (header || ('Columna ' + (index + 1))) + ' (' + (index + 1) + ')',
  })), [headers]);
  const view = deriveView({ openAccounts, accountId, fileFormat, ofxParsed, csvRows, busy, ofxAcknowledged, ofxRejectedAcknowledged });
  const { selectedAccount, selectedNativeCurrency, isOfx, ofxCurrencyMismatch, ofxNeedsAcknowledgement, importCurrency, previewBlocked } = view;
  const recoveryLocked = recoveryState !== 'none';

  if (!open) return null;
  return (
    <div className="tool-panel import-panel">
      <ImportPanelHeading id={statementImportHeadingId} />
      <ImportPanelGuidance />
      <StatementInbox disabled={busy || (recoveryLocked && !inboxId)} refreshKey={inboxRefreshKey} onSelect={selectInboxStatement} />
      <ImportCategoryGuidance catalogLink={!busy && !recoveryLocked && !fileName} hasFile={!busy && !recoveryLocked && Boolean(fileName)} />
      <ImportSourceFields
        openAccounts={openAccounts}
        accountId={accountId}
        fileName={fileName}
        fileFormat={fileFormat}
        csvRows={csvRows}
        delimiter={delimiter}
        decimalSeparator={decimalSeparator}
        dateFormat={dateFormat}
        invertSign={invertSign}
        fileInputRef={fileInputRef}
        disabled={busy || (recoveryLocked && !inboxId)}
        onFileChange={(event) => void handleFile(event)}
        onAccountChange={(value) => {
          version.current += 1;
          setRecoveryScope(null);
          setAccountId(value);
          setRecords(null);
          setResult(null);
          setCsvAnalysis(null);
          setCsvDuplicatePolicy(null);
          setCsvValidOnlyAcknowledged(false);
          setOfxAcknowledged(false);
          setOfxRejectedAcknowledged(false);
          setError('');
        }}
        onDelimiterChange={rebuildForDelimiter}
        onDecimalSeparatorChange={(value) => {
          version.current += 1;
          setDecimalSeparator(value);
          setRecords(null);
          setResult(null);
          setCsvAnalysis(null);
          setCsvDuplicatePolicy(null);
          setCsvValidOnlyAcknowledged(false);
        }}
        onDateFormatChange={(value) => {
          version.current += 1;
          setDateFormat(value);
          setRecords(null);
          setResult(null);
          setCsvAnalysis(null);
          setCsvDuplicatePolicy(null);
          setCsvValidOnlyAcknowledged(false);
        }}
        onSignChange={(invert) => {
          version.current += 1;
          setInvertSign(invert);
          setRecords(null);
          setResult(null);
          setCsvAnalysis(null);
          setCsvDuplicatePolicy(null);
          setCsvValidOnlyAcknowledged(false);
        }}
      />
      <ImportParsedSource
        fileFormat={fileFormat}
        ofxParsed={ofxParsed}
        csvRows={csvRows}
        headers={headers}
        columns={columns}
        columnOptions={columnOptions}
        accountId={accountId}
        selectedNativeCurrency={selectedNativeCurrency}
        selectedAccountName={selectedAccount?.name}
        isOfx={isOfx}
        ofxCurrencyMismatch={ofxCurrencyMismatch}
        ofxNeedsAcknowledgement={ofxNeedsAcknowledgement}
        ofxAcknowledged={ofxAcknowledged}
        ofxRejectedAcknowledged={ofxRejectedAcknowledged}
        csvAnalysis={csvAnalysis}
        csvDuplicatePolicy={csvDuplicatePolicy}
        csvValidOnlyAcknowledged={csvValidOnlyAcknowledged}
        records={records}
        categories={categories}
        result={result}
        importCurrency={importCurrency}
        disabled={busy || (recoveryLocked && !inboxId)}
        onOfxAcknowledged={(checked) => {
          version.current += 1;
          setOfxAcknowledged(checked);
          setRecords(null);
          setResult(null);
          setError('');
          setReconciliationPreviewReady(false);
          setManualReviewAcknowledged(false);
        }}
        onOfxRejectedAcknowledged={(checked) => {
          version.current += 1;
          setOfxRejectedAcknowledged(checked);
          setRecords(null);
          setResult(null);
          setReconciliationPreviewReady(false);
          setManualReviewAcknowledged(false);
        }}
        onColumnChange={updateColumn}
        onDuplicatePolicy={(policy) => {
          version.current += 1;
          setCsvDuplicatePolicy(policy);
          setRecords(null);
          setResult(null);
          setReconciliationPreviewReady(false);
          setManualReviewAcknowledged(false);
        }}
        onValidOnlyAcknowledged={(checked) => {
          version.current += 1;
          setCsvValidOnlyAcknowledged(checked);
          setRecords(null);
          setResult(null);
          setReconciliationPreviewReady(false);
          setManualReviewAcknowledged(false);
        }}
      />
      <ImportRecoveryPanel
        state={recoveryState}
        result={recoveryResult}
        previewReady={reconciliationPreviewReady}
        acknowledged={manualReviewAcknowledged}
        onAcknowledge={setManualReviewAcknowledged}
      >
        {recoveryScope && recoveryScope.accountId === accountId && recoveryScope.expectedMovementContext === movementContext
          ? !busy && <ImportRecoveryMovements key={JSON.stringify([recoveryScope, reviewRevision])} scope={recoveryScope} onContextChanged={onContextChanged} />
          : <p className="tool-hint">No se dispone de la cuenta y las fechas verificadas del envío anterior. Revisa el historial de Movimientos antes de volver a previsualizar.</p>}
      </ImportRecoveryPanel>
      <ImportActionButtons
        busy={busy}
        previewBlocked={previewBlocked}
        recoveryState={recoveryState}
        records={records}
        previewAccountId={previewAccountId}
        accountId={accountId}
        reconciliationPreviewReady={reconciliationPreviewReady}
        manualReviewAcknowledged={manualReviewAcknowledged}
        onPreview={() => void previewImport()}
        onCommit={() => void commitImport()}
        onCancel={() => {
          setRecords(null);
          setPreviewAccountId('');
          previewSourceOptions.current = undefined;
          setResult(null);
          setReconciliationPreviewReady(false);
          setManualReviewAcknowledged(false);
          setError('');
          setMessage('Confirmación cancelada. No se han enviado movimientos.');
        }}
      />
      <ImportOutcomeMessages result={result} message={message} error={error} />
    </div>
  );
}
