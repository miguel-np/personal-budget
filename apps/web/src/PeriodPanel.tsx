import { useEffect, useRef, useState, type ReactNode } from 'react';
import { formatCivilDate } from './finance-format.js';

export type PeriodMode = 'day' | 'month' | 'year' | 'custom';

const NARROW_PERIOD = '(max-width: 600px)';

function PeriodDisclosure({ caption, invalid, children }: { caption: string; invalid: boolean; children: ReactNode }) {
  const disclosure = useRef<HTMLDetailsElement>(null);
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW_PERIOD).matches);
  useEffect(() => {
    const query = window.matchMedia(NARROW_PERIOD);
    const update = () => setNarrow(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    if (invalid && disclosure.current) disclosure.current.open = true;
  }, [invalid, narrow]);
  if (!narrow) return <>{children}</>;
  return <details className="summary-period-disclosure" ref={disclosure}>
    <summary><span>Cambiar periodo</span><strong>{invalid ? 'Revisa las fechas del periodo' : caption}</strong></summary>
    {children}
  </details>;
}

function YearInput({ value, locale, onYear }: { value: string; locale: string; onYear: (year: string) => void }) {
  const [yearDraft, setYearDraft] = useState({ committed: value, text: value });
  const draft = yearDraft.committed === value ? yearDraft.text : value;
  return <input lang={locale} type="number" min={1900} max={9999} value={draft}
    onChange={(event) => {
      const current = event.currentTarget.value;
      const valid = /^\d{4}$/.test(current) && Number(current) >= 1900;
      setYearDraft({ committed: valid ? current : value, text: current });
      if (valid) onYear(current);
    }}
    onBlur={() => setYearDraft({ committed: value, text: value })} />;
}

export function PeriodPanel({ compact, locale, mode, anchor, customStart, customEnd, period, updateMode, setAnchor, setCustomStart, setCustomEnd, setPage }: {
  compact?: boolean;
  locale: 'es-ES' | 'en-GB';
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
  const caption = formatCivilDate(period.startDate, locale) + ' — ' + formatCivilDate(period.endDate, locale);
  const controls = (
    <section className="period-panel" aria-label="Periodo de consulta">
      <div className="period-modes" role="group" aria-label="Tipo de periodo">
        {(['day', 'month', 'year', 'custom'] as const).map((value) => (
          <button key={value} type="button" className={'mode-button' + (mode === value ? ' selected' : '')} aria-pressed={mode === value}
            onClick={() => updateMode(value)}>{value === 'day' ? 'Día' : value === 'month' ? 'Mes' : value === 'year' ? 'Año' : 'Personalizado'}</button>
        ))}
      </div>
      <div className="period-fields">
        {mode === 'year' ? <label className="field-label">Selecciona un año
          <YearInput locale={locale} value={anchor.slice(0, 4)} onYear={(year) => setAnchor(year + '-01-01')} />
        </label> : mode !== 'custom' ? <label className="field-label">{mode === 'month' ? 'Selecciona un mes' : 'Selecciona un día'}
          <input lang={locale} type={mode === 'month' ? 'month' : 'date'}
            value={mode === 'month' ? anchor.slice(0, 7) : anchor}
            onChange={(event) => {
              const value = event.currentTarget.value;
              if (mode === 'month' && /^\d{4}-\d{2}$/.test(value)) setAnchor(value + '-01');
              else if (mode === 'day' && /^\d{4}-\d{2}-\d{2}$/.test(value)) setAnchor(value);
            }} />
        </label> : (
          <>
            <label className="field-label">Desde<input lang={locale} type="date" value={customStart} onChange={(event) => { setCustomStart(event.currentTarget.value); setPage(1); }} /></label>
            <label className="field-label">Hasta<input lang={locale} type="date" value={customEnd} onChange={(event) => { setCustomEnd(event.currentTarget.value); setPage(1); }} /></label>
          </>
        )}
        <p className="period-caption">{caption}</p>
      </div>
    </section>
  );
  return compact ? <PeriodDisclosure caption={caption} invalid={period.startDate > period.endDate}>{controls}</PeriodDisclosure> : controls;
}
