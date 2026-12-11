import { formatCivilDate } from './finance-format.js';

export type PeriodMode = 'day' | 'month' | 'year' | 'custom';

export function PeriodPanel({ mode, anchor, customStart, customEnd, period, updateMode, setAnchor, setCustomStart, setCustomEnd, setPage }: {
  mode: PeriodMode;
  anchor: string;
  customStart: string;
  customEnd: string;
  period: { startDate: string; endDate: string };
  updateMode: (mode: PeriodMode) => void;
  setAnchor: (value: string) => void;
  setCustomStart: (value: string) => void;
  setCustomEnd: (value: string) => void;
  setPage: (page: number) => void;
}) {
  return (
    <section className="period-panel" aria-label="Periodo de consulta">
      <div className="period-modes" role="group" aria-label="Tipo de periodo">
        {(['day', 'month', 'year', 'custom'] as const).map((value) => (
          <button key={value} type="button" className={'mode-button' + (mode === value ? ' selected' : '')} aria-pressed={mode === value}
            onClick={() => updateMode(value)}>{value === 'day' ? 'Día' : value === 'month' ? 'Mes' : value === 'year' ? 'Año' : 'Personalizado'}</button>
        ))}
      </div>
      <div className="period-fields">
        {mode !== 'custom' ? <label className="field-label">{mode === 'year' ? 'Selecciona una fecha del año' : mode === 'month' ? 'Selecciona un mes' : 'Selecciona un día'}
          <input type={mode === 'year' ? 'number' : mode === 'month' ? 'month' : 'date'}
            min={mode === 'year' ? '1900' : undefined} max={mode === 'year' ? '9999' : undefined}
            value={mode === 'year' ? anchor.slice(0, 4) : mode === 'month' ? anchor.slice(0, 7) : anchor}
            onChange={(event) => {
              const value = event.currentTarget.value;
              if (mode === 'year' && /^\d{4}$/.test(value)) setAnchor(value + '-01-01');
              else if (mode === 'month' && /^\d{4}-\d{2}$/.test(value)) setAnchor(value + '-01');
              else if (mode === 'day' && /^\d{4}-\d{2}-\d{2}$/.test(value)) setAnchor(value);
            }} />
        </label> : (
          <>
            <label className="field-label">Desde<input type="date" value={customStart} onChange={(event) => { setCustomStart(event.currentTarget.value); setPage(1); }} /></label>
            <label className="field-label">Hasta<input type="date" value={customEnd} onChange={(event) => { setCustomEnd(event.currentTarget.value); setPage(1); }} /></label>
          </>
        )}
        <p className="period-caption">{formatCivilDate(period.startDate)} — {formatCivilDate(period.endDate)}</p>
      </div>
    </section>
  );
}
