import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { decodeCsvBytes, MAX_CSV_FILE_BYTES, parseCsv, type DateFormat, type Delimiter } from './csv-import.js';
import { decodeOfxBytes, MAX_OFX_FILE_BYTES, parseOfx, type OfxParseResult } from './ofx-import.js';
import { CsvDiagnostics, CsvMapping, CsvPreview, OfxSummary } from './ImportParts.js';
import { FormAlert } from './MovementFormAlert.js';
import { LoadingState } from './AsyncStates.js';
import { accountCurrency, accountNativeCurrency, ImportRequestError, sendImport } from './movement-api.js';
import {
  buildCsvRecords, detectColumns, EMPTY_COLUMNS, ofxCommitCurrencyError, ofxCurrencyState, ofxPreviewRecords, ofxSourceOptions,
  type CsvColumns, type CsvDuplicatePolicy, type CsvBuildResult,
} from './movement-csv.js';
import type { ImportRecord, ImportResult, ImportSourceOptions, MovementAccount, MovementCategory } from './movement-types.js';

type FileFormat = 'csv' | 'ofx';

interface ImportPanelProps {
  open: boolean;
  resetKey: number;
  openAccounts: readonly MovementAccount[];
  categories: readonly MovementCategory[];
  onImported: (notice?: string) => void;
}

function classifyFile(file: File): FileFormat | null {
  const hasExtension = /\.[^.]+$/i.test(file.name);
  if (/\.csv$/i.test(file.name) || (!hasExtension && (file.type === 'text/csv' || file.type === 'application/vnd.ms-excel'))) return 'csv';
  if (/\.ofx$/i.test(file.name) || (!hasExtension && (file.type === 'application/x-ofx' || file.type === 'application/ofx'))) return 'ofx';
  return null;
}
function readTable(text: string, delimiter: Delimiter, failure: string): { headerRow: string[]; rows: string[][] } {
  const rows = parseCsv(text, delimiter);
  if (rows.length < 2) throw new Error(failure);
  return { headerRow: rows[0]!.map((cell) => cell.trim()), rows: rows.slice(1) };
}
function previewMessage(format: FileFormat | null, parsed: OfxParseResult | null, count: number, result: ImportResult): string {
  if (format === 'ofx' && parsed) {
    return 'Previsualización OFX de ' + parsed.profile + ': ' + count + ' operaciones válidas; ' +
      parsed.rejected.length + ' rechazadas y ' + parsed.duplicateRecords +
      ' duplicadas internas omitidas. Actual detecta ' + result.added + ' nuevas y ' + result.updated +
      ' posibles coincidencias/actualizaciones. No se han escrito cambios.';
  }
  return 'Previsualización completada: ' + result.added + ' movimientos nuevos y ' + result.updated + ' posibles conciliaciones/actualizaciones. No se han escrito cambios.';
}
function resultText(result: ImportResult): string {
  return result.dryRun
    ? 'Previsualización: ' + result.added + ' nuevos, ' + result.updated + ' posibles coincidencias, ' + result.errors + ' errores.'
    : 'Resultado confirmado: ' + result.added + ' añadidos, ' + result.updated + ' actualizados, ' + result.errors + ' errores.';
}

interface ViewInput {
  openAccounts: readonly MovementAccount[];
  accountId: string;
  fileFormat: FileFormat | null;
  ofxParsed: OfxParseResult | null;
  csvRows: readonly string[][];
  busy: boolean;
  ofxAcknowledged: boolean;
  ofxRejectedAcknowledged: boolean;
}
function deriveView(input: ViewInput) {
  const { openAccounts, accountId, fileFormat, ofxParsed, csvRows, busy, ofxAcknowledged, ofxRejectedAcknowledged } = input;
  const selectedAccount = openAccounts.find((account) => account.id === accountId);
  const selectedNativeCurrency = accountNativeCurrency(selectedAccount);
  const isOfx = fileFormat === 'ofx' && ofxParsed !== null;
  const currencyState = isOfx ? ofxCurrencyState(ofxParsed, selectedNativeCurrency) : 'ok';
  const ofxCurrencyMismatch = currencyState === 'mismatch';
  const ofxNeedsAcknowledgement = currencyState === 'unverified';
  const importCurrency = (fileFormat === 'ofx'
    ? selectedNativeCurrency || ofxParsed?.currencyCode
    : accountCurrency(selectedAccount)) || 'XXX';
  const csvHasSource = (fileFormat === 'csv' && csvRows.length > 0) || (fileFormat === 'ofx' && (ofxParsed?.records.length ?? 0) > 0);
  const previewBlocked = busy || !csvHasSource || !accountId || openAccounts.length === 0 || ofxCurrencyMismatch ||
    (ofxNeedsAcknowledgement && !ofxAcknowledged) || Boolean(ofxParsed?.rejected.length && !ofxRejectedAcknowledged);
  return { selectedAccount, selectedNativeCurrency, isOfx, ofxCurrencyMismatch, ofxNeedsAcknowledgement, importCurrency, previewBlocked };
}


type RecoveryState = 'none' | 'partial' | 'unknown';

interface ImportSourceFieldsProps {
  openAccounts: readonly MovementAccount[];
  accountId: string;
  fileName: string;
  fileFormat: FileFormat | null;
  csvRows: readonly string[][];
  delimiter: Delimiter;
  decimalSeparator: ',' | '.';
  dateFormat: DateFormat;
  invertSign: boolean;
  disabled: boolean;
  onFileChange: (event: ChangeEvent<HTMLInputElement>) => void;
  onAccountChange: (value: string) => void;
  onDelimiterChange: (value: Delimiter) => void;
  onDecimalSeparatorChange: (value: ',' | '.') => void;
  onDateFormatChange: (value: DateFormat) => void;
  onSignChange: (invert: boolean) => void;
}

function ImportSourceFields(props: ImportSourceFieldsProps) {
  const {
    openAccounts, accountId, fileName, fileFormat, csvRows, delimiter, decimalSeparator, dateFormat,
    invertSign, disabled, onFileChange, onAccountChange, onDelimiterChange, onDecimalSeparatorChange,
    onDateFormatChange, onSignChange,
  } = props;
  return (
    <>
      <fieldset className="form-section import-source-fields">
        <legend>Archivo, cuenta y formato</legend>
        <div className="csv-controls-top">
          <label className="field-label">Archivo CSV u OFX<input type="file" accept=".csv,text/csv,.ofx,application/x-ofx,application/ofx" disabled={disabled} onChange={onFileChange} /></label>
          <label className="field-label">Cuenta destino<select value={accountId} disabled={disabled} onChange={(event) => onAccountChange(event.currentTarget.value)} required><option value="">Selecciona cuenta destino…</option>{openAccounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
          <label className="field-label">Delimitador<select value={delimiter} disabled={disabled} onChange={(event) => onDelimiterChange(event.currentTarget.value as Delimiter)}><option value=";">Punto y coma (;)</option><option value=",">Coma (,)</option><option value={'\\t'}>Tabulador</option></select></label>
          <label className="field-label">Separador decimal<select value={decimalSeparator} disabled={disabled} onChange={(event) => onDecimalSeparatorChange(event.currentTarget.value as ',' | '.') }><option value=",">Coma (12,34)</option><option value=".">Punto (12.34)</option></select></label>
          <label className="field-label">Formato de fecha<select value={dateFormat} disabled={disabled} onChange={(event) => onDateFormatChange(event.currentTarget.value as DateFormat)}><option value="iso">AAAA-MM-DD</option><option value="dmy">DD/MM/AAAA</option><option value="mdy">MM/DD/AAAA</option></select></label>
          <label className="field-label">Signo del importe<select value={invertSign ? 'invert' : 'signed'} disabled={disabled} onChange={(event) => onSignChange(event.currentTarget.value === 'invert')}><option value="signed">Mantener signo del archivo</option><option value="invert">Invertir signo del importe</option></select></label>
        </div>
      </fieldset>
      {fileName ? <p className="file-caption">Archivo cargado: <strong>{fileName}</strong>{fileFormat === 'ofx' ? ' · Extracto OFX local' : ' · ' + csvRows.length + ' filas de datos'}</p> : null}
    </>
  );
}

interface ImportParsedSourceProps {
  fileFormat: FileFormat | null;
  ofxParsed: OfxParseResult | null;
  csvRows: readonly string[][];
  headers: readonly string[];
  columns: CsvColumns;
  columnOptions: readonly { value: string; label: string }[];
  accountId: string;
  selectedNativeCurrency: string;
  selectedAccountName: string | undefined;
  isOfx: boolean;
  ofxCurrencyMismatch: boolean;
  ofxNeedsAcknowledgement: boolean;
  ofxAcknowledged: boolean;
  ofxRejectedAcknowledged: boolean;
  csvAnalysis: CsvBuildResult | null;
  csvDuplicatePolicy: CsvDuplicatePolicy | null;
  csvValidOnlyAcknowledged: boolean;
  records: readonly ImportRecord[] | null;
  categories: readonly MovementCategory[];
  result: ImportResult | null;
  importCurrency: string;
  disabled: boolean;
  onOfxAcknowledged: (checked: boolean) => void;
  onOfxRejectedAcknowledged: (checked: boolean) => void;
  onColumnChange: (key: keyof CsvColumns, value: string) => void;
  onDuplicatePolicy: (policy: CsvDuplicatePolicy) => void;
  onValidOnlyAcknowledged: (checked: boolean) => void;
}

function ImportParsedSource(props: ImportParsedSourceProps) {
  const {
    fileFormat, ofxParsed, csvRows, headers, columns, columnOptions, accountId, selectedNativeCurrency,
    selectedAccountName, isOfx, ofxCurrencyMismatch, ofxNeedsAcknowledgement, ofxAcknowledged,
    ofxRejectedAcknowledged, csvAnalysis, csvDuplicatePolicy, csvValidOnlyAcknowledged, records,
    categories, result, importCurrency, disabled, onOfxAcknowledged, onOfxRejectedAcknowledged,
    onColumnChange, onDuplicatePolicy, onValidOnlyAcknowledged,
  } = props;
  return (
    <>
      {isOfx ? (
        <OfxSummary
          parsed={ofxParsed!}
          mismatch={ofxCurrencyMismatch}
          needsAcknowledgement={ofxNeedsAcknowledgement}
          accountSelected={Boolean(accountId)}
          selectedCurrency={selectedNativeCurrency}
          acknowledged={ofxAcknowledged}
          onAcknowledge={onOfxAcknowledged}
          rejectedAcknowledged={ofxRejectedAcknowledged}
          onAcknowledgeRejected={onOfxRejectedAcknowledged}
          disabled={disabled}
        />
      ) : null}
      {fileFormat === 'csv' && headers.length ? <CsvMapping headers={headers} rows={csvRows} columns={columns} options={columnOptions} onChange={onColumnChange} disabled={disabled} /> : null}
      {csvAnalysis ? (
        <CsvDiagnostics
          rejected={csvAnalysis.rejected}
          duplicateGroups={csvAnalysis.duplicateGroups}
          duplicatePolicy={csvDuplicatePolicy}
          onDuplicatePolicy={onDuplicatePolicy}
          validOnlyAcknowledged={csvValidOnlyAcknowledged}
          onValidOnlyAcknowledged={onValidOnlyAcknowledged}
          disabled={disabled}
        />
      ) : null}
      {records ? <CsvPreview records={records} categories={categories} accountName={selectedAccountName} result={result} currency={importCurrency} /> : null}
    </>
  );
}

interface ImportRecoveryPanelProps {
  state: RecoveryState;
  result: ImportResult | null;
  previewReady: boolean;
  acknowledged: boolean;
  onAcknowledge: (checked: boolean) => void;
}

function ImportRecoveryPanel({ state, result, previewReady, acknowledged, onAcknowledge }: ImportRecoveryPanelProps) {
  if (state === 'none') return null;
  return (
    <fieldset className="form-section import-recovery">
      <legend>Recuperación tras resultado {state === 'partial' ? 'parcial' : 'incierto'}</legend>
      <FormAlert error>
        {state === 'partial'
          ? 'Actual informó de errores parciales; algunos movimientos pueden haberse importado o actualizado. No se ha repetido ninguna escritura.'
          : 'No se recibió una confirmación verificable. La escritura pudo haberse aplicado en Actual aunque la respuesta se perdiera.'}
        {' '}Consulta la cuenta destino y comprueba los movimientos antes de autorizar otro envío.
      </FormAlert>
      {result ? (
        <p className="tool-hint">
          Último resultado parcial de Actual: {result.added} añadidos, {result.updated} actualizados y {result.errors} errores.
        </p>
      ) : null}
      {previewReady ? (
        <label className="field-label">
          <input type="checkbox" checked={acknowledged} onChange={(event) => onAcknowledge(event.currentTarget.checked)} />
          He revisado manualmente el resultado en Actual y autorizo continuar tras esta nueva previsualización.
        </label>
      ) : <p className="tool-hint">Ejecuta una nueva previsualización de solo lectura después de revisar Actual. La confirmación seguirá bloqueada hasta que autorices expresamente el reenvío.</p>}
    </fieldset>
  );
}

interface ImportActionButtonsProps {
  busy: boolean;
  previewBlocked: boolean;
  recoveryState: RecoveryState;
  records: readonly ImportRecord[] | null;
  previewAccountId: string;
  accountId: string;
  reconciliationPreviewReady: boolean;
  manualReviewAcknowledged: boolean;
  onPreview: () => void;
  onCommit: () => void;
  onCancel: () => void;
}

function ImportActionButtons(props: ImportActionButtonsProps) {
  const {
    busy, previewBlocked, recoveryState, records, previewAccountId, accountId,
    reconciliationPreviewReady, manualReviewAcknowledged, onPreview, onCommit, onCancel,
  } = props;
  const canConfirm = records !== null && previewAccountId === accountId;
  const confirmDisabled = busy || (recoveryState !== 'none' && (!reconciliationPreviewReady || !manualReviewAcknowledged));
  return (
    <>
      {busy ? <LoadingState message="Procesando el archivo o la operación local…" compact /> : null}
      <div className="tool-actions">
        <button className="button primary" type="button" disabled={previewBlocked} onClick={onPreview}>{busy ? 'Analizando…' : recoveryState !== 'none' ? 'Volver a previsualizar para conciliar' : 'Validar y previsualizar'}</button>
        {canConfirm ? <button className="button primary" type="button" disabled={confirmDisabled} onClick={onCommit}>{busy ? 'Importando…' : 'Confirmar importación (' + records.length + ')'}</button> : null}
        {records ? <button className="button secondary" type="button" disabled={busy} onClick={onCancel}>Cancelar</button> : null}
      </div>
    </>
  );
}

function ImportOutcomeMessages({ result, message, error }: { result: ImportResult | null; message: string; error: string }) {
  return (
    <>
      {result ? <FormAlert>{resultText(result)}</FormAlert> : null}
      {message ? <FormAlert>{message}</FormAlert> : null}
      {error ? <FormAlert error>{error}</FormAlert> : null}
    </>
  );
}

function ImportPanelHeading() {
  return <div className="panel-heading"><div><p className="eyebrow">EXTRACTO LOCAL</p><h4>CSV / OFX con previsualización y conciliación</h4></div><span className="muted-label">Máx. 350 KB / 2.000 operaciones</span></div>;
}

function ImportPanelGuidance() {
  return (
    <>
      <p className="tool-hint">Los archivos se leen y procesan localmente en el navegador. Selecciona la cuenta destino de forma explícita y revisa los registros, advertencias y posibles coincidencias antes de confirmar. OFX admite SGML 1.02/1.03 y XML OFX 2.x; no se admiten QFX, QIF ni CAMT. Consulta la <a href="https://github.com/miguel-np/personal-budget/blob/main/docs/ofx-import.md" target="_blank" rel="noreferrer">guía de importación OFX</a>.</p>
      <p className="tool-hint">Los IDs CSV generados por versiones anteriores (basados en el número de fila) no se migran automáticamente. Antes de reimportar un extracto que ya se cargó anteriormente, revisa los movimientos en Actual y compara el periodo para evitar duplicados.</p>
    </>
  );
}

export function ImportPanel({ open, resetKey, openAccounts, categories, onImported }: ImportPanelProps) {
  const [accountId, setAccountId] = useState('');
  const [fileName, setFileName] = useState('');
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
  const [recoveryState, setRecoveryState] = useState<'none' | 'partial' | 'unknown'>('none');
  const [recoveryResult, setRecoveryResult] = useState<ImportResult | null>(null);
  const [reconciliationPreviewReady, setReconciliationPreviewReady] = useState(false);
  const [manualReviewAcknowledged, setManualReviewAcknowledged] = useState(false);
  const version = useRef(0);
  const fileReadVersion = useRef(0);
  const operationVersion = useRef(0);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [fileFormat, setFileFormat] = useState<FileFormat | null>(null);
  const [ofxParsed, setOfxParsed] = useState<OfxParseResult | null>(null);
  const [ofxAcknowledged, setOfxAcknowledged] = useState(false);

  useEffect(() => {
    if (resetKey > 0) setError('');
  }, [resetKey]);

  useEffect(() => {
    version.current += 1;
    setRecords(null);
    setResult(null);
    setCsvAnalysis(null);
    setCsvDuplicatePolicy(null);
    setCsvValidOnlyAcknowledged(false);
    setOfxRejectedAcknowledged(false);
    setReconciliationPreviewReady(false);
    setManualReviewAcknowledged(false);
  }, [accountId, csvRows, fileFormat, ofxParsed, ofxAcknowledged, delimiter, decimalSeparator, dateFormat,
    invertSign, columns.date, columns.description, columns.amount, columns.debit, columns.credit, columns.category, columns.sourceId]);

  useEffect(() => () => {
    fileReadVersion.current += 1;
    version.current += 1;
  }, []);

  function resetFile(): void {
    setError('');
    setMessage('');
    setRecords(null);
    setResult(null);
    setCsvRows([]);
    setHeaders([]);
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
  async function loadOfx(file: File, readVersion: number) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (readVersion !== fileReadVersion.current) return;
    const parsed = parseOfx(decodeOfxBytes(bytes));
    if (readVersion !== fileReadVersion.current) return;
    setFileFormat('ofx');
    setOfxParsed(parsed);
    setFileName(file.name);
    setMessage(
      parsed.records.length + ' operaciones válidas; ' + parsed.rejected.length +
      ' rechazadas y ' + parsed.duplicateRecords +
      ' duplicadas dentro del archivo omitidas. El extracto se ha procesado íntegramente en este navegador.',
    );
  }
  async function loadCsv(file: File, readVersion: number) {
    const text = decodeCsvBytes(new Uint8Array(await file.arrayBuffer()));
    if (readVersion !== fileReadVersion.current) return;
    const table = readTable(text, delimiter, 'El archivo debe contener una cabecera y al menos una fila de datos.');
    if (readVersion !== fileReadVersion.current) return;
    setFileFormat('csv');
    setFileName(file.name);
    setCsvText(text);
    setHeaders(table.headerRow);
    setCsvRows(table.rows);
    setColumns(detectColumns(table.headerRow));
    setMessage(table.rows.length + ' filas detectadas. El archivo se procesa en el navegador y no se envía al servidor hasta que confirmes la importación.');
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
      setError('Selecciona un archivo .csv o .ofx. No se admiten QFX, QIF ni CAMT.');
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
        setMessage('Confirma que deseas continuar solo con los registros OFX válidos y omitir los rechazados.');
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
    if (analysis.records.length === 0) throw new Error('No hay movimientos válidos que importar. No se ha enviado ningún cambio a Actual.');
    return [...analysis.records];
  }
  function sourceOptions(): ImportSourceOptions | undefined {
    if (fileFormat !== 'ofx' || !ofxParsed) return undefined;
    return ofxSourceOptions(ofxParsed, ofxCurrencyState(ofxParsed, selectedNativeCurrency), ofxAcknowledged);
  }
  function requireOpenAccount(failure: string): void {
    if (!accountId || !openAccounts.some((account) => account.id === accountId)) throw new Error(failure);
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
    try {
      requireOpenAccount('Selecciona explícitamente una cuenta de destino abierta.');
      const resolved = await resolveRecords(startVersion);
      if (!resolved || startVersion !== version.current || previewAccount !== accountId) return;
      const response = await sendImport('/api/v1/import/preview', previewAccount, resolved, sourceOptions());
      if (startVersion !== version.current || previewAccount !== accountId) return;
      setRecords(resolved);
      if (recoveryState !== 'none') setReconciliationPreviewReady(true);
      setPreviewAccountId(previewAccount);
      setResult(response);
      setMessage(previewMessage(fileFormat, ofxParsed, resolved.length, response));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No se ha podido previsualizar la importación.');
    } finally {
      if (operationId === operationVersion.current) setBusy(false);
    }
  }
  async function commitImport() {
    if (!records) return;
    const operationId = ++operationVersion.current;
    if (recoveryState !== 'none' && (!reconciliationPreviewReady || !manualReviewAcknowledged)) {
      setError('Después de un resultado parcial o incierto, vuelve a previsualizar y confirma que has revisado manualmente Actual antes de reenviar.');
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
    try {
      requireOpenAccount('La cuenta destino ya no está abierta. Selecciona una cuenta y vuelve a previsualizar.');
      if (fileFormat === 'ofx') {
        const currencyError = ofxCommitCurrencyError(ofxParsed, selectedNativeCurrency, ofxAcknowledged);
        if (currencyError) {
          setRecords(null);
          throw new Error(currencyError);
        }
      }
      const response = await sendImport('/api/v1/import/commit', previewAccountId, records, sourceOptions());
      setRecoveryState('none');
      setRecoveryResult(null);
      setReconciliationPreviewReady(false);
      setManualReviewAcknowledged(false);
      setResult(response);
      setRecords(null);
      onImported(
        (fileFormat === 'ofx' ? 'Importación OFX confirmada por Actual: ' : 'Importación confirmada por Actual: ') +
        response.added + ' añadido(s), ' + response.updated +
        ' actualizado(s) y ' + response.errors +
        ' error(es). Los movimientos se concilian mediante su identificador importado.',
      );
    } catch (caught) {
      if (caught instanceof ImportRequestError && (caught.outcome === 'partial' || caught.outcome === 'unknown')) {
        setRecoveryState(caught.outcome);
        setReconciliationPreviewReady(false);
        setManualReviewAcknowledged(false);
        setRecords(null);
        setResult(null);
        setRecoveryResult(caught.result ?? null);
        setMessage(caught.outcome === 'partial'
          ? 'Actual devolvió un resultado parcial. No se repetirá ninguna escritura automáticamente; revisa los movimientos en Actual y vuelve a previsualizar antes de autorizar otro envío.'
          : 'No se pudo verificar el resultado de la confirmación. Actual pudo haber recibido la escritura; no vuelvas a enviarla hasta revisar el presupuesto en Actual.');
      } else {
        setError(caught instanceof Error ? caught.message : 'No se ha podido confirmar la importación.');
      }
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
    <div className="tool-panel">
      <ImportPanelHeading />
      <ImportPanelGuidance />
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
        disabled={busy || recoveryLocked}
        onFileChange={(event) => void handleFile(event)}
        onAccountChange={(value) => {
          version.current += 1;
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
        disabled={busy || recoveryLocked}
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
      />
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
          setMessage('Confirmación cancelada. No se han escrito movimientos.');
        }}
      />
      <ImportOutcomeMessages result={result} message={message} error={error} />
    </div>
  );
}
