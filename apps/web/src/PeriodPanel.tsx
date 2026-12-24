import { currentDate } from './app-period.js';
import { InterfaceIcon } from './InterfaceIcon.js';
import { DateField } from './DateField.js';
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
  function chooseAnchor(value: string) {
    setAnchor(value);
    setPage(1);
  }
  function adjacent(direction: number) {
    const next = new Date(anchor + 'T12:00:00Z');
    if (mode === 'month') next.setUTCMonth(next.getUTCMonth() + direction, 1);
    else if (mode === 'year') next.setUTCFullYear(next.getUTCFullYear() + direction, 0, 1);
    else next.setUTCDate(next.getUTCDate() + direction);
    return next.getUTCFullYear() < 1900 || next.getUTCFullYear() > 9999 ? null : next.toISOString().slice(0, 10);
  }
  const step = (direction: -1 | 1) => {
    const next = adjacent(direction);
    const unit = mode === 'month' ? 'Mes' : mode === 'year' ? 'Año' : 'Día';
    return <button type="button" className="period-step" disabled={!next}
      aria-label={unit + (direction === -1 ? ' anterior' : ' siguiente')}
      onClick={() => { if (next) chooseAnchor(next); }}>
      <InterfaceIcon name={direction === -1 ? 'left' : 'right'} />
    </button>;
  };
  const controls = (
    <section className="period-panel" aria-label="Periodo de consulta">
      <div className="period-modes" role="group" aria-label="Tipo de periodo">
        {(['day', 'month', 'year', 'custom'] as const).map((value) => (
          <button key={value} type="button" className={'mode-button' + (mode === value ? ' selected' : '')} aria-pressed={mode === value}
            onClick={() => updateMode(value)}>{value === 'day' ? 'Día' : value === 'month' ? 'Mes' : value === 'year' ? 'Año' : 'Personalizado'}</button>
        ))}
      </div>
      <div className="period-fields" data-mode={mode}>
        {mode !== 'custom' && step(-1)}
        {mode === 'year' ? <label className="field-label">Selecciona un año
          <YearInput locale={locale} value={anchor.slice(0, 4)} onYear={(year) => chooseAnchor(year + '-01-01')} />
        </label> : mode !== 'custom' ? <label className="field-label">{mode === 'month' ? 'Selecciona un mes' : 'Selecciona un día'}
          <DateField lang={locale} type={mode === 'month' ? 'month' : 'date'}
            value={mode === 'month' ? anchor.slice(0, 7) : anchor}
            onValueChange={value => {
              if (mode === 'month' && /^\d{4}-\d{2}$/.test(value)) chooseAnchor(value + '-01');
              else if (mode === 'day' && /^\d{4}-\d{2}-\d{2}$/.test(value)) chooseAnchor(value);
            }} />
        </label> : (
          <>
            <label className="field-label">Desde<DateField lang={locale} type="date" range={{ start: customStart, end: customEnd }} value={customStart} onValueChange={next => { setCustomStart(next); setPage(1); }} /></label>
            <label className="field-label">Hasta<DateField lang={locale} type="date" range={{ start: customStart, end: customEnd }} value={customEnd} onValueChange={next => { setCustomEnd(next); setPage(1); }} /></label>
          </>
        )}
        {mode !== 'custom' && step(1)}
        {mode === 'custom' && <div className="quick-periods" role="group" aria-label="Periodos rápidos">
          {[7, 30, 90].map(days => <button key={days} type="button" aria-label={'Últimos ' + days + ' días'} onClick={() => {
            const end = currentDate();
            const start = new Date(end + 'T12:00:00Z');
            start.setUTCDate(start.getUTCDate() - days + 1);
            setCustomStart(start.toISOString().slice(0, 10));
            setCustomEnd(end);
            setPage(1);
          }}><span>Últimos </span>{days} días</button>)}
        </div>}
        <p className="period-caption">{caption}</p>
      </div>
    </section>
  );
  return compact ? <PeriodDisclosure caption={caption} invalid={period.startDate > period.endDate}>{controls}</PeriodDisclosure> : controls;
}
