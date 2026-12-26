import { formatCivilDate, formatMoney } from './finance-format.js';
import { summarizePreparedRows } from './statement-preview-check.js';
import { FormAlert } from './MovementFormAlert.js';
import type { CsvColumns } from './movement-csv.js';
import type { OfxParseResult } from './ofx-import.js';
import type { ImportRecord, ImportResult, MovementCategory } from './movement-types.js';

export interface ColumnOption { readonly value: string; readonly label: string }

interface OfxSummaryProps {
  parsed: OfxParseResult;
  mismatch: boolean;
  needsAcknowledgement: boolean;
  accountSelected: boolean;
  selectedCurrency: string;
  acknowledged: boolean;
  onAcknowledge: (checked: boolean) => void;
  rejectedAcknowledged: boolean;
  onAcknowledgeRejected: (checked: boolean) => void;
  disabled: boolean;
}

function RejectedNote({ rejected }: { rejected: readonly string[] }) {
  return (
    <div role="note" aria-label="Registros rechazados">
      <strong>Registros rechazados ({rejected.length})</strong>
      <ul>{rejected.slice(0, 8).map((issue, index) => <li key={'rejected-' + index}>{issue}</li>)}</ul>
      {rejected.length > 8 ? <p className="tool-hint">Se muestran los primeros 8 de {rejected.length} errores de formato. El contenido del extracto no se registra en logs.</p> : null}
    </div>
  );
}
function acknowledgementText(currencyCode: string | null | undefined): string {
  return currencyCode
    ? 'La cuenta no tiene una divisa registrada que se pueda verificar. Confirmo que el extracto está expresado en ' + currencyCode + ' y corresponde a la cuenta destino seleccionada.'
    : 'El extracto no declara CURDEF o la cuenta no tiene divisa fiable. Confirmo que ambos corresponden a la misma divisa; no se aplicará conversión.';
}

export function OfxSummary({ parsed, mismatch, needsAcknowledgement, accountSelected, selectedCurrency, acknowledged, onAcknowledge, rejectedAcknowledged, onAcknowledgeRejected, disabled }: OfxSummaryProps) {
  return (
    <div className="csv-sample ofx-import-summary" role="region" aria-label={parsed.compatibleQfx ? "Resumen de validación del extracto QFX compatible" : "Resumen de validación del extracto OFX"}>
      <strong>{parsed.compatibleQfx ? "QFX compatible · " : ""}{parsed.profile} · {parsed.currencyCode ?? 'Divisa no declarada'}</strong>
      <p>{parsed.records.length} operaciones válidas · {parsed.rejected.length} rechazadas · {parsed.duplicateRecords} duplicadas dentro del archivo omitidas.</p>
      {parsed.warnings.map((warning, index) => <p className="tool-hint" key={'warning-' + index}>Aviso: {warning}</p>)}
      {parsed.omittedFields.map((field, index) => <p className="tool-hint" key={'omitted-' + index}>Dato omitido: {field}</p>)}
      {parsed.rejected.length > 0 ? (
        <>
          <RejectedNote rejected={parsed.rejected} />
          <label className="field-label ofx-currency-ack">
            <input type="checkbox" checked={rejectedAcknowledged} disabled={disabled} onChange={(event) => onAcknowledgeRejected(event.currentTarget.checked)} />
            Confirmo importar solo las {parsed.records.length} operaciones válidas y omitir las {parsed.rejected.length} rechazadas indicadas arriba.
          </label>
        </>
      ) : null}
      {mismatch ? <FormAlert error>{'La divisa declarada (' + parsed.currencyCode + ') no coincide con la divisa de la cuenta destino (' + selectedCurrency + '). La importación está bloqueada y no se realizará ninguna conversión.'}</FormAlert> : null}
      {accountSelected && needsAcknowledgement ? (
        <label className="field-label ofx-currency-ack">
          <input type="checkbox" checked={acknowledged} disabled={disabled} onChange={(event) => onAcknowledge(event.currentTarget.checked)} />
          {acknowledgementText(parsed.currencyCode)}
        </label>
      ) : null}
    </div>
  );
}

const MAPPING_FIELDS: readonly { key: keyof CsvColumns; label: string; empty: string }[] = [
  { key: 'date', label: 'Fecha', empty: 'Elegir columna…' },
  { key: 'description', label: 'Concepto / beneficiario', empty: 'Elegir columna…' },
  { key: 'amount', label: 'Importe firmado', empty: 'Usar cargo / abono…' },
  { key: 'debit', label: 'Cargos / gastos', empty: 'Sin columna de cargos' },
  { key: 'credit', label: 'Abonos / ingresos', empty: 'Sin columna de abonos' },
  { key: 'category', label: 'Categoría (opcional)', empty: 'Sin importar categorías' },
  { key: 'sourceId', label: 'Identificador bancario (opcional)', empty: 'Sin identificador de origen' },
];

interface CsvMappingProps {
  headers: readonly string[];
  rows: readonly (readonly string[])[];
  columns: CsvColumns;
  options: readonly ColumnOption[];
  onChange: (key: keyof CsvColumns, value: string) => void;
  disabled: boolean;
}

export function CsvMapping({ headers, rows, columns, options, onChange, disabled }: CsvMappingProps) {
  return (
    <>
      <fieldset className="form-section csv-mapping-fieldset">
        <legend>Asignar columnas del archivo</legend>
        <div className="csv-mapping-grid">
        {MAPPING_FIELDS.map((field) => (
          <label className="field-label" key={field.key}>{field.label}<select value={columns[field.key]} disabled={disabled} onChange={(event) => onChange(field.key, event.currentTarget.value)}><option value="">{field.empty}</option>{options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
        ))}
        </div>
      </fieldset>
      <div className="csv-sample">
        <strong>Ejemplo de cabecera detectada</strong>
        <div className="csv-sample-header">{headers.slice(0, 6).map((header, index) => <span key={index}>{header || ('Columna ' + (index + 1))}</span>)}</div>
        {rows.slice(0, 3).map((row, index) => <div className="csv-sample-row" key={index}>{row.slice(0, 6).map((cell, cellIndex) => <span key={cellIndex}>{cell}</span>)}</div>)}
      </div>
    </>
  );
}

export interface CsvDiagnosticsProps {
  rejected: readonly { readonly rowNumber: number; readonly reason: string }[];
  duplicateGroups: readonly { readonly rowNumbers: readonly number[] }[];
  duplicatePolicy: 'omit' | 'keep' | null;
  onDuplicatePolicy: (policy: 'omit' | 'keep') => void;
  validOnlyAcknowledged: boolean;
  onValidOnlyAcknowledged: (checked: boolean) => void;
  disabled: boolean;
}

export function CsvDiagnostics({
  rejected, duplicateGroups, duplicatePolicy, onDuplicatePolicy, validOnlyAcknowledged, onValidOnlyAcknowledged, disabled,
}: CsvDiagnosticsProps) {
  if (rejected.length === 0 && duplicateGroups.length === 0) return null;
  const duplicateCount = duplicateGroups.reduce((total, group) => total + group.rowNumbers.length - 1, 0);
  return (
    <div className="csv-sample import-diagnostics" role="region" aria-label="Diagnóstico de filas CSV">
      <strong>Resultado del análisis del CSV</strong>
      <p>{rejected.length} filas rechazadas y {duplicateCount} copias exactas en {duplicateGroups.length} grupos de duplicados</p>
      {rejected.length > 0 ? (
        <div role="note" aria-label="Filas CSV rechazadas">
          <strong>Filas que no se importarán ({rejected.length})</strong>
          <ul>{rejected.slice(0, 8).map((entry) => <li key={'csv-rejected-' + entry.rowNumber}>Fila {entry.rowNumber}: {entry.reason}</li>)}</ul>
          {rejected.length > 8 ? <p className="tool-hint">Se muestran las primeras 8 filas rechazadas. No se muestran valores del extracto en los diagnósticos.</p> : null}
          <label className="field-label ofx-currency-ack">
            <input type="checkbox" checked={validOnlyAcknowledged} disabled={disabled} onChange={(event) => onValidOnlyAcknowledged(event.currentTarget.checked)} />
            Confirmo importar solo las filas válidas y omitir las {rejected.length} filas rechazadas.
          </label>
        </div>
      ) : null}
      {duplicateGroups.length > 0 ? (
        <fieldset className="form-section">
          <legend>Decidir qué hacer con duplicados idénticos</legend>
          <p>Las filas indicadas comparten identidad y contenido. No se eliminarán ni conservarán copias automáticamente.</p>
          <ul>{duplicateGroups.slice(0, 8).map((group) => <li key={'csv-duplicate-' + group.rowNumbers.join('-')}>Filas {group.rowNumbers.join(', ')}</li>)}</ul>
          {duplicateGroups.length > 8 ? <p className="tool-hint">Se muestran 8 de {duplicateGroups.length} grupos.</p> : null}
          <label className="field-label">
            <input type="radio" name="csv-duplicate-policy" checked={duplicatePolicy === 'omit'} disabled={disabled} onChange={() => onDuplicatePolicy('omit')} />
            Omitir las copias idénticas y conservar una sola operación por grupo.
          </label>
          <label className="field-label">
            <input type="radio" name="csv-duplicate-policy" checked={duplicatePolicy === 'keep'} disabled={disabled} onChange={() => onDuplicatePolicy('keep')} />
            Conservar cada repetición como operación independiente, con un identificador distinto por copia.
          </label>
        </fieldset>
      ) : null}
    </div>
  );
}

interface CsvPreviewProps {
  records: readonly ImportRecord[];
  categories: readonly MovementCategory[];
  accountName: string | undefined;
  result: ImportResult | null;
  currency: string;
  controlCurrency: string | null;
}

function PreviewRow({ record, categories, currency }: { record: ImportRecord; categories: readonly MovementCategory[]; currency: string }) {
  const category = categories.find((candidate) => candidate.id === record.category);
  const amountLabel = new Intl.NumberFormat('es-ES', { style: 'currency', currency, maximumFractionDigits: 2 }).format(record.amount / 100);
  return (
    <tr>
      <td>{record.date}</td>
      <td>{record.payee_name}</td>
      <td>{category?.name ?? 'Sin categoría'}</td>
      <td className={'amount-cell ' + (record.amount < 0 ? 'expense' : 'income')}>{amountLabel}</td>
      <td><span className="cleared-badge">Pendiente de confirmación</span></td>
    </tr>
  );
}

function StatementPreviewCheck({ records, currency }: { records: readonly ImportRecord[]; currency: string | null }) {
  const check = summarizePreparedRows(records, currency);
  if (!check) return null;
  const { dateRange, totals } = check;
  return (
    <section className="statement-preview-check" aria-label="Comprobación del extracto">
      <h5>Comprueba el extracto</h5>
      <dl>
        <div><dt>Fechas de las filas</dt><dd>{dateRange.start === dateRange.end
          ? formatCivilDate(dateRange.start)
          : formatCivilDate(dateRange.start) + ' a ' + formatCivilDate(dateRange.end)}</dd></div>
        {totals ? <>
          <div><dt>Cargos</dt><dd>{formatMoney(totals.charges, totals.currency)}</dd></div>
          <div><dt>Abonos</dt><dd>{formatMoney(totals.credits, totals.currency)}</dd></div>
          <div><dt>Neto de las filas</dt><dd>{formatMoney(totals.net, totals.currency)}</dd></div>
        </> : null}
      </dl>
      <p>{totals
        ? 'Incluye todas las filas preparadas, también las que coincidan con movimientos registrados. No es el saldo de la cuenta.'
        : currency ? 'Los importes exceden el límite para mostrar sumas fiables.' : 'No se muestran sumas sin una única divisa verificable en el archivo.'}</p>
    </section>
  );
}

export function CsvPreview({ records, categories, accountName, result, currency, controlCurrency }: CsvPreviewProps) {
  return (
    <div className="csv-preview-result">
      <div className="panel-heading"><div><p className="eyebrow">PREVISUALIZACIÓN DE CONCILIACIÓN</p><h4>Movimientos normalizados</h4></div><span className="muted-label">{records.length} filas</span></div>
      <p className="tool-hint">
        Cuenta destino: <strong>{accountName ?? 'Cuenta no disponible'}</strong>.
        {result?.dryRun ? ' La previsualización indica ' + result.added + ' movimientos nuevos y ' + result.updated + ' actualizables; el análisis no ha escrito cambios.' : ' Revisa las filas antes de confirmar.'}
      </p>
      <StatementPreviewCheck records={records} currency={controlCurrency} />
      <div className="csv-preview-table-wrap" role="region" aria-label="Previsualización de movimientos importados; desplázate horizontalmente para ver todas las columnas" tabIndex={0}>
        <table className="csv-preview-table">
          <caption className="sr-only">Previsualización de los movimientos que se importarán</caption>
          <thead><tr><th scope="col">Fecha</th><th scope="col">Concepto</th><th scope="col">Categoría</th><th scope="col">Importe ({currency})</th><th scope="col">Resultado</th></tr></thead>
          <tbody>{records.slice(0, 50).map((record) => <PreviewRow key={record.imported_id} record={record} categories={categories} currency={currency} />)}</tbody>
        </table>
      </div>
      {records.length > 50 ? <p className="tool-hint">Se muestran las primeras 50 filas de {records.length}; todas se incluyen en la operación confirmada.</p> : null}
    </div>
  );
}
