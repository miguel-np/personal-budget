import { DateField } from './DateField.js';
import { useDebtScheduleFocus } from './debt-schedule-focus.js';

export interface DebtRateChangeDraft {
  effectiveMonth: string;
  annualApr: string;
}

interface DebtAprScheduleEditorProps {
  changes: readonly DebtRateChangeDraft[];
  disabled: boolean;
  onChange: (index: number, field: keyof DebtRateChangeDraft, value: string) => void;
  onAdd: () => void;
  onRemove: (index: number) => void;
}

export function DebtAprScheduleEditor({
  changes,
  disabled,
  onChange,
  onAdd,
  onRemove,
}: DebtAprScheduleEditorProps) {
  const focus = useDebtScheduleFocus(changes, '.debt-rate-change-row', disabled);

  return (
    <fieldset ref={focus.editor} className="debt-rate-schedule">
      <legend>Cambios programados de APR</legend>
      <p className="field-help">
        Añade las fechas y tipos nominales que indique el contrato. Cada cambio se aplica desde el primer día del mes indicado.
      </p>
      {changes.map((change, index) => (
        <div className="debt-rate-change-row" key={index}>
          <label className="field-label">
            Mes efectivo del cambio APR {index + 1}
            <DateField
              type="month"
              value={change.effectiveMonth}
              disabled={disabled}
              required
              onValueChange={next => onChange(index, 'effectiveMonth', next)}
            />
          </label>
          <label className="field-label">
            APR desde ese mes (%) cambio APR {index + 1}
            <input
              inputMode="decimal"
              value={change.annualApr}
              disabled={disabled}
              required
              placeholder="12,50"
              onChange={(event) => onChange(index, 'annualApr', event.currentTarget.value)}
            />
          </label>
          <button
            className="button secondary small"
            type="button"
            disabled={disabled}
            aria-label={'Eliminar cambio APR ' + (index + 1)}
            onClick={() => { focus.beforeRemove(index); onRemove(index); }}
          >
            Eliminar
          </button>
        </div>
      ))}
      <div className="button-row">
        <button ref={focus.addButton} className="button secondary small" type="button" disabled={disabled || changes.length >= 600}
          onClick={() => { focus.beforeAdd(); onAdd(); }}>
          Añadir cambio de APR
        </button>
      </div>
    </fieldset>
  );
}
