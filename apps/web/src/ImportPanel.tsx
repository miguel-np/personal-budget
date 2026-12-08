import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { parseCsv, type DateFormat, type Delimiter } from './csv-import.js';
import { decodeOfxBytes, MAX_OFX_FILE_BYTES, parseOfx, type OfxParseResult } from './ofx-import.js';
import { CsvMapping, CsvPreview, OfxSummary } from './ImportParts.js';
import { FormAlert } from './MovementFormAlert.js';
import { LoadingState } from './AsyncStates.js';
import { accountCurrency, accountNativeCurrency, sendImport } from './movement-api.js';
import {
  buildCsvRecords, detectColumns, EMPTY_COLUMNS, ofxCommitCurrencyError, ofxCurrencyState, ofxPreviewRecords, ofxSourceOptions,
  type CsvColumns,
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
}
function deriveView(input: ViewInput) {
  const { openAccounts, accountId, fileFormat, ofxParsed, csvRows, busy, ofxAcknowledged } = input;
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
  const previewBlocked = busy || !csvHasSource || !accountId || openAccounts.length === 0 || ofxCurrencyMismatch || (ofxNeedsAcknowledgement && !ofxAcknowledged);
  return { selectedAccount, selectedNativeCurrency, isOfx, ofxCurrencyMismatch, ofxNeedsAcknowledgement, importCurrency, previewBlocked };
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
  const version = useRef(0);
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
  }, [accountId, csvRows, fileFormat, ofxParsed, ofxAcknowledged, delimiter, decimalSeparator, dateFormat,
    invertSign, columns.date, columns.description, columns.amount, columns.debit, columns.credit, columns.category]);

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
  }
  async function loadOfx(file: File) {
    const parsed = parseOfx(decodeOfxBytes(new Uint8Array(await file.arrayBuffer())));
    setFileFormat('ofx');
    setOfxParsed(parsed);
    setFileName(file.name);
    setMessage(
      parsed.records.length + ' operaciones válidas; ' + parsed.rejected.length +
      ' rechazadas y ' + parsed.duplicateRecords +
      ' duplicadas dentro del archivo omitidas. El extracto se ha procesado íntegramente en este navegador.',
    );
  }
  async function loadCsv(file: File) {
    const text = await file.text();
    const table = readTable(text, delimiter, 'El archivo debe contener una cabecera y al menos una fila de datos.');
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
    const file = input.files?.[0];
    resetFile();
    if (!file) return;
    const format = classifyFile(file);
    if (!format) {
      setError('Selecciona un archivo .csv o .ofx. No se admiten QFX, QIF ni CAMT.');
      input.value = '';
      return;
    }
    if (file.size > MAX_OFX_FILE_BYTES) {
      setError('El archivo supera el límite de 350 KB. Divide el extracto en archivos más pequeños.');
      input.value = '';
      return;
    }
    try {
      if (format === 'ofx') await loadOfx(file);
      else await loadCsv(file);
    } catch (caught) {
      setFileFormat(null);
      setOfxParsed(null);
      setError(caught instanceof Error ? caught.message : 'No se ha podido leer el archivo local.');
      input.value = '';
    }
  }
  function rebuildForDelimiter(nextDelimiter: Delimiter) {
    setDelimiter(nextDelimiter);
    if (!csvText) return;
    try {
      const table = readTable(csvText, nextDelimiter, 'El archivo debe tener cabecera y datos.');
      setHeaders(table.headerRow);
      setCsvRows(table.rows);
      setColumns(detectColumns(table.headerRow));
      setRecords(null);
      setResult(null);
      setMessage(table.rows.length + ' filas detectadas con el nuevo delimitador.');
      setError('');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Delimitador no válido.');
    }
  }
  function updateColumn(key: keyof CsvColumns, value: string) {
    const splitColumn = key === 'debit' || key === 'credit';
    setColumns((current) => ({ ...current, [key]: value, ...(splitColumn ? { amount: '' } : {}) }));
    setRecords(null);
  }
  function resolveRecords(): ImportRecord[] {
    if (fileFormat === 'ofx') return ofxPreviewRecords(ofxParsed, selectedNativeCurrency, ofxAcknowledged);
    if (fileFormat !== 'csv' || !csvRows.length) throw new Error('Carga primero un archivo CSV con cabecera y datos.');
    return buildCsvRecords(csvRows, categories, { columns, dateFormat, decimalSeparator, invertSign });
  }
  function sourceOptions(): ImportSourceOptions | undefined {
    if (fileFormat !== 'ofx' || !ofxParsed) return undefined;
    return ofxSourceOptions(ofxParsed, ofxCurrencyState(ofxParsed, selectedNativeCurrency), ofxAcknowledged);
  }
  function requireOpenAccount(failure: string): void {
    if (!accountId || !openAccounts.some((account) => account.id === accountId)) throw new Error(failure);
  }

  async function previewImport() {
    setError('');
    setMessage('');
    // A failed re-preview must not leave an older import confirmation actionable.
    setRecords(null);
    setResult(null);
    setBusy(true);
    const previewAccount = accountId;
    const startVersion = version.current;
    try {
      requireOpenAccount('Selecciona explícitamente una cuenta de destino abierta.');
      const resolved = resolveRecords();
      const response = await sendImport('/api/v1/import/preview', previewAccount, resolved, sourceOptions());
      if (startVersion !== version.current) return;
      setRecords(resolved);
      setPreviewAccountId(previewAccount);
      setResult(response);
      setMessage(previewMessage(fileFormat, ofxParsed, resolved.length, response));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No se ha podido previsualizar la importación.');
    } finally {
      setBusy(false);
    }
  }
  async function commitImport() {
    if (!records) return;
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
      setResult(response);
      setRecords(null);
      onImported(
        (fileFormat === 'ofx' ? 'Importación OFX confirmada por Actual: ' : 'Importación confirmada por Actual: ') +
        response.added + ' añadido(s), ' + response.updated +
        ' actualizado(s) y ' + response.errors +
        ' error(es). Los movimientos se concilian mediante su identificador importado.',
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No se ha podido confirmar la importación.');
    } finally {
      setBusy(false);
    }
  }

  const columnOptions = useMemo(() => headers.map((header, index) => ({
    value: String(index),
    label: (header || ('Columna ' + (index + 1))) + ' (' + (index + 1) + ')',
  })), [headers]);
  const view = deriveView({ openAccounts, accountId, fileFormat, ofxParsed, csvRows, busy, ofxAcknowledged });
  const { selectedAccount, selectedNativeCurrency, isOfx, ofxCurrencyMismatch, ofxNeedsAcknowledgement, importCurrency, previewBlocked } = view;

  if (!open) return null;
  return (
    <div className="tool-panel">
      <div className="panel-heading"><div><p className="eyebrow">EXTRACTO LOCAL</p><h4>CSV / OFX con previsualización y conciliación</h4></div><span className="muted-label">Máx. 350 KB / 2.000 operaciones</span></div>
      <p className="tool-hint">Los archivos se leen y procesan localmente en el navegador. Selecciona la cuenta destino de forma explícita y revisa los registros, advertencias y posibles coincidencias antes de confirmar. OFX admite SGML 1.02/1.03 y XML OFX 2.x; no se admiten QFX, QIF ni CAMT. Consulta la <a href="https://github.com/miguel-np/personal-budget/blob/main/docs/ofx-import.md" target="_blank" rel="noreferrer">guía de importación OFX</a>.</p>
      <fieldset className="form-section import-source-fields">
        <legend>Archivo, cuenta y formato</legend>
        <div className="csv-controls-top">
        <label className="field-label">Archivo CSV u OFX<input type="file" accept=".csv,text/csv,.ofx,application/x-ofx,application/ofx" onChange={(event) => void handleFile(event)} /></label>
        <label className="field-label">Cuenta destino<select value={accountId} onChange={(event) => { setAccountId(event.currentTarget.value); setRecords(null); setResult(null); setOfxAcknowledged(false); setError(''); }} required><option value="">Selecciona cuenta destino…</option>{openAccounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
        <label className="field-label">Delimitador<select value={delimiter} onChange={(event) => rebuildForDelimiter(event.currentTarget.value as Delimiter)}><option value=";">Punto y coma (;)</option><option value=",">Coma (,)</option><option value={'\t'}>Tabulador</option></select></label>
        <label className="field-label">Separador decimal<select value={decimalSeparator} onChange={(event) => { setDecimalSeparator(event.currentTarget.value as ',' | '.'); setRecords(null); }}><option value=",">Coma (12,34)</option><option value=".">Punto (12.34)</option></select></label>
        <label className="field-label">Formato de fecha<select value={dateFormat} onChange={(event) => { setDateFormat(event.currentTarget.value as DateFormat); setRecords(null); }}><option value="iso">AAAA-MM-DD</option><option value="dmy">DD/MM/AAAA</option><option value="mdy">MM/DD/AAAA</option></select></label>
        <label className="field-label">Signo del importe<select value={invertSign ? 'invert' : 'signed'} onChange={(event) => { setInvertSign(event.currentTarget.value === 'invert'); setRecords(null); }}><option value="signed">Mantener signo del archivo</option><option value="invert">Invertir signo del importe</option></select></label>
        </div>
      </fieldset>
      {fileName ? <p className="file-caption">Archivo cargado: <strong>{fileName}</strong>{fileFormat === 'ofx' ? ' · Extracto OFX local' : ' · ' + csvRows.length + ' filas de datos'}</p> : null}
      {isOfx ? (
        <OfxSummary
          parsed={ofxParsed!}
          mismatch={ofxCurrencyMismatch}
          needsAcknowledgement={ofxNeedsAcknowledgement}
          accountSelected={Boolean(accountId)}
          selectedCurrency={selectedNativeCurrency}
          acknowledged={ofxAcknowledged}
          onAcknowledge={(checked) => { setOfxAcknowledged(checked); setRecords(null); setResult(null); setError(''); }}
        />
      ) : null}
      {fileFormat === 'csv' && headers.length ? <CsvMapping headers={headers} rows={csvRows} columns={columns} options={columnOptions} onChange={updateColumn} /> : null}
      {records ? <CsvPreview records={records} categories={categories} accountName={selectedAccount?.name} result={result} currency={importCurrency} /> : null}
      {busy ? <LoadingState message="Procesando el archivo o la operación local…" compact /> : null}
      <div className="tool-actions">
        <button className="button primary" type="button" disabled={previewBlocked} onClick={() => void previewImport()}>{busy ? 'Analizando…' : 'Validar y previsualizar'}</button>
        {records && previewAccountId === accountId ? <button className="button primary" type="button" disabled={busy} onClick={() => void commitImport()}>{busy ? 'Importando…' : 'Confirmar importación (' + records.length + ')'}</button> : null}
        {records ? <button className="button secondary" type="button" disabled={busy} onClick={() => { setRecords(null); setMessage('Confirmación cancelada. No se han escrito movimientos.'); }}>{'Cancelar'}</button> : null}
      </div>
      {result ? <FormAlert>{resultText(result)}</FormAlert> : null}
      {message ? <FormAlert>{message}</FormAlert> : null}
      {error ? <FormAlert error>{error}</FormAlert> : null}
    </div>
  );
}
