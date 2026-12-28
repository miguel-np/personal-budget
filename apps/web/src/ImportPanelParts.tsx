import { useRef } from 'react';
import type { ChangeEvent, RefObject, ReactNode } from 'react';
import { CsvDiagnostics, CsvMapping, CsvPreview, OfxSummary } from './ImportParts.js';
import { statementControlCurrency } from './statement-preview-check.js';
import { FormAlert } from './MovementFormAlert.js';
import { LoadingState } from './AsyncStates.js';
import type { DateFormat, Delimiter } from './csv-import.js';
import type { OfxParseResult } from './ofx-import.js';
import type { CsvBuildResult, CsvColumns, CsvDuplicatePolicy } from './movement-csv.js';
import type { ImportRecord, ImportResult, MovementAccount, MovementCategory } from './movement-types.js';

export type FileFormat = 'csv' | 'ofx';
export type RecoveryState = 'none' | 'partial' | 'unknown' | 'review';

export function importConfirmationLabel(format: FileFormat | null, parsed: OfxParseResult | null): string {
  if (format !== 'ofx') return 'Importación confirmada: ';
  return parsed?.compatibleQfx ? 'Importación QFX compatible confirmada: ' : 'Importación OFX confirmada: ';
}

export function previewMessage(format: FileFormat | null, parsed: OfxParseResult | null, count: number, result: ImportResult): string {
  if (format === 'ofx' && parsed) {
    return (parsed.compatibleQfx ? 'Previsualización QFX compatible de ' : 'Previsualización OFX de ') + parsed.profile + ': ' + count + ' operaciones válidas; ' +
      parsed.rejected.length + ' rechazadas y ' + parsed.duplicateRecords +
      ' duplicadas internas omitidas. La previsualización indica ' + result.added + ' nuevas y ' + result.updated +
      ' posibles coincidencias/actualizaciones. No se han escrito cambios.';
  }
  return 'Previsualización completada: ' + result.added + ' movimientos nuevos y ' + result.updated + ' posibles conciliaciones/actualizaciones. No se han escrito cambios.';
}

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
  fileInputRef: RefObject<HTMLInputElement | null>;
  onFileChange: (event: ChangeEvent<HTMLInputElement>) => void;
  onAccountChange: (value: string) => void;
  onDelimiterChange: (value: Delimiter) => void;
  onDecimalSeparatorChange: (value: ',' | '.') => void;
  onDateFormatChange: (value: DateFormat) => void;
  onSignChange: (invert: boolean) => void;
}

export function ImportSourceFields(props: ImportSourceFieldsProps) {
  const {
    openAccounts, accountId, fileName, fileFormat, csvRows, delimiter, decimalSeparator, dateFormat,
    invertSign, disabled, fileInputRef, onFileChange, onAccountChange, onDelimiterChange, onDecimalSeparatorChange,
    onDateFormatChange, onSignChange,
  } = props;
  return (
    <>
      <fieldset className="form-section import-source-fields">
        <legend>Archivo, cuenta y formato</legend>
        <div className="csv-controls-top">
          <label className="field-label">Archivo CSV, OFX o QFX compatible, QIF o CAMT.053<input ref={fileInputRef} type="file" accept=".csv,text/csv,.ofx,application/x-ofx,application/ofx,.qfx,.qif,.camt,.xml" disabled={disabled} onChange={onFileChange} /></label>
          <label className="field-label">Cuenta destino<select value={accountId} disabled={disabled} onChange={(event) => onAccountChange(event.currentTarget.value)} required><option value="">Selecciona cuenta destino…</option>{openAccounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
          {fileFormat !== 'ofx' && (<>
            <label className="field-label">Delimitador<select value={delimiter === '\t' ? 'tab' : delimiter} disabled={disabled} onChange={(event) => onDelimiterChange(event.currentTarget.value === 'tab' ? '\t' : event.currentTarget.value as Delimiter)}><option value=";">Punto y coma (;)</option><option value=",">Coma (,)</option><option value="tab">Tabulador</option></select></label>
            <label className="field-label">Separador decimal<select value={decimalSeparator} disabled={disabled} onChange={(event) => onDecimalSeparatorChange(event.currentTarget.value as ',' | '.') }><option value=",">Coma (12,34)</option><option value=".">Punto (12.34)</option></select></label>
            <label className="field-label">Formato de fecha<select value={dateFormat} disabled={disabled} onChange={(event) => onDateFormatChange(event.currentTarget.value as DateFormat)}><option value="iso">AAAA-MM-DD</option><option value="dmy">DD/MM/AAAA</option><option value="mdy">MM/DD/AAAA</option></select></label>
            <label className="field-label">Signo del importe<select value={invertSign ? 'invert' : 'signed'} disabled={disabled} onChange={(event) => onSignChange(event.currentTarget.value === 'invert')}><option value="signed">Mantener signo del archivo</option><option value="invert">Invertir signo del importe</option></select></label>
          </>)}
        </div>
      </fieldset>
      {fileName ? <p className="file-caption">Archivo cargado: <strong>{fileName}</strong>{fileFormat === 'ofx' ? (/\.qfx$/iu.test(fileName) ? ' · Extracto QFX compatible' : ' · Extracto OFX local') : ' · ' + csvRows.length + ' filas de datos'}</p> : null}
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

export function ImportParsedSource(props: ImportParsedSourceProps) {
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
      {records ? <CsvPreview records={records} categories={categories} accountName={selectedAccountName} result={result} currency={importCurrency}
        controlCurrency={statementControlCurrency(fileFormat === 'ofx' ? ofxParsed : null)} /> : null}
    </>
  );
}

interface ImportRecoveryPanelProps {
  children?: ReactNode;
  state: RecoveryState;
  result: ImportResult | null;
  previewReady: boolean;
  acknowledged: boolean;
  onAcknowledge: (checked: boolean) => void;
}

export function ImportRecoveryPanel({ state, result, previewReady, acknowledged, onAcknowledge, children }: ImportRecoveryPanelProps) {
  if (state === 'none') return null;
  return (
    <fieldset className="form-section import-recovery">
      <legend>{state === 'review' ? 'Revisión requerida' : 'Recuperación tras resultado ' + (state === 'partial' ? 'parcial' : 'incierto')}</legend>
      <FormAlert error>
        {state === 'partial'
          ? 'La importación quedó incompleta. Algunos movimientos pueden haberse importado o actualizado. No se ha enviado de nuevo.'
          : state === 'unknown'
            ? 'No se recibió una confirmación verificable. Los cambios pueden haberse guardado aunque la respuesta se perdiera.'
            : 'El estado de este extracto requiere una revisión manual. No presupongas que una operación anterior terminó correctamente.'}
        {' '}Consulta la cuenta destino y comprueba los movimientos antes de autorizar otro envío.
      </FormAlert>
      {result ? (
        <p className="tool-hint">
          Último resultado parcial: {result.added} añadidos, {result.updated} actualizados y {result.errors} errores.
        </p>
      ) : null}
      {children}
      {previewReady ? (
        <label className="field-label">
          <input type="checkbox" checked={acknowledged} onChange={(event) => onAcknowledge(event.currentTarget.checked)} />
          He revisado los movimientos del presupuesto y autorizo continuar tras esta nueva previsualización.
        </label>
      ) : <p className="tool-hint">Ejecuta una nueva previsualización de solo lectura después de revisar los movimientos del presupuesto. La confirmación seguirá bloqueada hasta que autorices expresamente el reenvío.</p>}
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

export function ImportActionButtons(props: ImportActionButtonsProps) {
  const {
    busy, previewBlocked, recoveryState, records, previewAccountId, accountId,
    reconciliationPreviewReady, manualReviewAcknowledged, onPreview, onCommit, onCancel,
  } = props;
  const previewButton = useRef<HTMLButtonElement>(null);
  const canConfirm = records !== null && previewAccountId === accountId;
  const confirmDisabled = busy || (recoveryState !== 'none' && (!reconciliationPreviewReady || !manualReviewAcknowledged));
  return (
    <>
      {busy ? <LoadingState message="Procesando el archivo o la operación local…" compact /> : null}
      <div className="tool-actions">
        <button className={canConfirm && !confirmDisabled ? 'button secondary' : 'button primary'} type="button" ref={previewButton} disabled={previewBlocked} onClick={onPreview}>{busy ? 'Analizando…' : recoveryState !== 'none' ? 'Volver a previsualizar para conciliar' : 'Validar y previsualizar'}</button>
        {canConfirm ? <button className="button primary" type="button" disabled={confirmDisabled} onClick={onCommit}>{busy ? 'Importando…' : 'Confirmar importación (' + records.length + ')'}</button> : null}
        {records ? <button className="button secondary" type="button" disabled={busy} onClick={() => { onCancel(); previewButton.current?.focus(); }}>Cancelar</button> : null}
      </div>
    </>
  );
}

export function ImportOutcomeMessages({ result, message, error }: { result: ImportResult | null; message: string; error: string }) {
  return (
    <>
      {result ? <FormAlert>{resultText(result)}</FormAlert> : null}
      {message ? <FormAlert>{message}</FormAlert> : null}
      {error ? <FormAlert error>{error}</FormAlert> : null}
    </>
  );
}

export function ImportPanelHeading({ id }: { id: string }) {
  return <div className="panel-heading import-panel-heading"><div><p className="eyebrow">EXTRACTO LOCAL</p><h4 id={id} tabIndex={-1}>Importar CSV, OFX o QFX compatible</h4></div><span className="muted-label">Máx. 350 KB / 2.000 operaciones</span></div>;
}

export function ImportPanelGuidance() {
  return (
    <>
      <p className="tool-hint">Selección manual: el archivo original se lee y analiza en el navegador y no se envía al servidor. Bandeja: el servidor local lee el archivo autorizado y lo entrega al navegador para analizarlo. En ambos casos, al previsualizar o confirmar se envían los registros normalizados a la API local.</p>
      <p className="tool-hint">Selecciona la cuenta destino de forma explícita y revisa los registros, advertencias y posibles coincidencias antes de confirmar. OFX admite SGML 1.02/1.03 y XML OFX 2.x. QFX solo se admite si contiene un extracto bancario o de tarjeta compatible, sin extensiones propietarias. Si no es compatible, exporta OFX o CSV desde tu banco. Puedes seleccionar QIF bancario con año completo o CAMT.053 XML de una cuenta. Ambos se revisan como tabla CSV. Consulta la <a href="https://github.com/miguel-np/personal-budget/blob/main/docs/ofx-import.md" target="_blank" rel="noreferrer">guía de importación OFX</a>.</p>
      <p className="tool-hint">Los IDs CSV generados por versiones anteriores (basados en el número de fila) no se migran automáticamente. Antes de reimportar un extracto que ya se cargó anteriormente, revisa los movimientos ya registrados y compara el periodo para evitar duplicados.</p>
    </>
  );
}

export function ImportCategoryGuidance({ catalogLink, hasFile }: { catalogLink: boolean; hasFile: boolean }) {
  return <>
      {catalogLink && <p className="tool-hint">¿Falta una categoría? <a href="/budgets#category-catalog">Gestiona las categorías en Presupuestos</a> antes de elegir el extracto.</p>}
      {hasFile && <p className="tool-hint">Si necesitas crear una categoría en Presupuestos, tendrás que volver a seleccionar el archivo al regresar.</p>}
  </>;
}

function resultText(result: ImportResult): string {
  const errors = `${result.errors} ${result.errors === 1 ? 'error' : 'errores'}.`;
  return result.dryRun
    ? `Previsualización: ${result.added} ${result.added === 1 ? 'nuevo' : 'nuevos'}, ${result.updated} ${result.updated === 1 ? 'posible coincidencia' : 'posibles coincidencias'}, ${errors}`
    : `Resultado confirmado: ${result.added} ${result.added === 1 ? 'añadido' : 'añadidos'}, ${result.updated} ${result.updated === 1 ? 'actualizado' : 'actualizados'}, ${errors}`;
}

