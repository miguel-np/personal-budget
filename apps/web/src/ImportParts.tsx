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
    ? 'Actual no declara una divisa fiable para esta cuenta. Confirmo que el extracto está expresado en ' + currencyCode + ' y corresponde a la cuenta destino seleccionada.'
    : 'El extracto no declara CURDEF o la cuenta no tiene divisa fiable. Confirmo que ambos corresponden a la misma divisa; no se aplicará conversión.';
}

export function OfxSummary({ parsed, mismatch, needsAcknowledgement, accountSelected, selectedCurrency, acknowledged, onAcknowledge }: OfxSummaryProps) {
  return (
    <div className="csv-sample ofx-import-summary" role="region" aria-label="Resumen de validación del extracto OFX">
      <strong>{parsed.profile} · {parsed.currencyCode ?? 'Divisa no declarada'}</strong>
      <p>{parsed.records.length} operaciones válidas · {parsed.rejected.length} rechazadas · {parsed.duplicateRecords} duplicadas dentro del archivo omitidas.</p>
      {parsed.warnings.map((warning, index) => <p className="tool-hint" key={'warning-' + index}>Aviso: {warning}</p>)}
      {parsed.omittedFields.map((field, index) => <p className="tool-hint" key={'omitted-' + index}>Dato omitido: {field}</p>)}
      {parsed.rejected.length > 0 ? <RejectedNote rejected={parsed.rejected} /> : null}
      {mismatch ? <FormAlert error>{'La divisa declarada (' + parsed.currencyCode + ') no coincide con la divisa de la cuenta destino (' + selectedCurrency + '). La importación está bloqueada y no se realizará ninguna conversión.'}</FormAlert> : null}
      {accountSelected && needsAcknowledgement ? (
        <label className="field-label ofx-currency-ack">
          <input type="checkbox" checked={acknowledged} onChange={(event) => onAcknowledge(event.currentTarget.checked)} />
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
];

interface CsvMappingProps {
  headers: readonly string[];
  rows: readonly (readonly string[])[];
  columns: CsvColumns;
  options: readonly ColumnOption[];
  onChange: (key: keyof CsvColumns, value: string) => void;
}

export function CsvMapping({ headers, rows, columns, options, onChange }: CsvMappingProps) {
  return (
    <>
      <fieldset className="form-section csv-mapping-fieldset">
        <legend>Asignar columnas del archivo</legend>
        <div className="csv-mapping-grid">
        {MAPPING_FIELDS.map((field) => (
          <label className="field-label" key={field.key}>{field.label}<select value={columns[field.key]} onChange={(event) => onChange(field.key, event.currentTarget.value)}><option value="">{field.empty}</option>{options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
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

interface CsvPreviewProps {
  records: readonly ImportRecord[];
  categories: readonly MovementCategory[];
  accountName: string | undefined;
  result: ImportResult | null;
  currency: string;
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

export function CsvPreview({ records, categories, accountName, result, currency }: CsvPreviewProps) {
  return (
    <div className="csv-preview-result">
      <div className="panel-heading"><div><p className="eyebrow">PREVISUALIZACIÓN DE CONCILIACIÓN</p><h4>Movimientos normalizados</h4></div><span className="muted-label">{records.length} filas</span></div>
      <p className="tool-hint">
        Cuenta destino: <strong>{accountName ?? 'Cuenta no disponible'}</strong>.
        {result?.dryRun ? ' Actual informa ' + result.added + ' movimientos nuevos y ' + result.updated + ' actualizables; el análisis no ha escrito cambios.' : ' Revisa las filas antes de confirmar.'}
      </p>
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
