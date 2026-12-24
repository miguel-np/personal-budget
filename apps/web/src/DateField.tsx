import { useLayoutEffect, useRef, useState, type ComponentPropsWithRef, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { currentDate } from './app-period.js';
import { getFinanceLocale } from './finance-format.js';
import { InterfaceIcon } from './InterfaceIcon.js';

type DateFieldProps = Omit<ComponentPropsWithRef<'input'>, 'onChange' | 'type' | 'value'> & {
  type: 'date' | 'month';
  range?: { start: string; end: string };
  value: string;
  onValueChange: (value: string, input: HTMLInputElement) => void;
  clearable?: boolean;
};

function civilDate(value: string) {
  return new Date((value.length === 7 ? value + '-01' : value) + 'T12:00:00Z');
}

function format(value: string, options: Intl.DateTimeFormatOptions) {
  return civilDate(value).toLocaleDateString(getFinanceLocale(), { ...options, timeZone: 'UTC' });
}

function calendarLabel(value: string) {
  return format(value, { year: 'numeric', month: value.length === 7 ? 'long' : 'short', day: value.length === 7 ? undefined : 'numeric' });
}

export function DateField({ type, value, range, onValueChange, clearable = false, ...props }: DateFieldProps) {
  const [editing, setEditing] = useState(false);
  const [target, setTarget] = useState<HTMLInputElement | null>(null);
  const placeholder = type === 'month' ? 'Elegir mes' : 'Elegir fecha';
  return <span className="date-control" data-editing={editing}>
    <input {...props} type={type} value={value} aria-haspopup="dialog" aria-keyshortcuts="Alt+ArrowDown"
      onChange={event => onValueChange(event.currentTarget.value, event.currentTarget)}
      onBlur={() => setEditing(false)}
      onClick={event => {
        event.preventDefault();
        if (!event.currentTarget.readOnly) setTarget(event.currentTarget);
      }}
      onKeyDown={event => {
        if ((event.key === ' ' || (event.altKey && event.key === 'ArrowDown')) && !event.currentTarget.readOnly) {
          event.preventDefault();
          setTarget(event.currentTarget);
        } else if (!event.metaKey && !event.ctrlKey && !event.altKey) {
          // Reveal the browser's editable segments only during keyboard entry.
          setEditing(true);
        }
      }} />
    <span aria-hidden="true" className="date-display">
      <InterfaceIcon name="/planning" />
      <span data-label={value ? calendarLabel(value) : placeholder}
        data-short={value && type === 'month' ? format(value, { month: 'short', year: 'numeric' }) : undefined} />
      <InterfaceIcon name="down" />
    </span>
    {target && createPortal(<Calendar range={range} key={type} input={target} clearable={clearable} selected={value} monthOnly={type === 'month'}
      close={(next) => {
        setTarget(null);
        setEditing(false);
        target.focus({ preventScroll: true });
        if (next !== undefined && next !== value && !target.matches(':disabled')) onValueChange(next, target);
      }} />, document.body)}
  </span>;
}

type CalendarView = 'days' | 'months' | 'years';

function calendarGrid(cursor: string, view: CalendarView) {
  const year = cursor.slice(0, 4);
  const month = cursor.slice(0, 7);
  const firstYear = Math.floor((Number(year) - 1) / 12) * 12 + 1;
  const lastYear = Math.min(9999, firstYear + 11);
  const title = view === 'years' ? firstYear + ' – ' + lastYear
    : view === 'months' ? year : calendarLabel(month).replace(/^./u, letter => letter.toUpperCase());
  const offset = view === 'days' ? (civilDate(month).getUTCDay() + 6) % 7 : 0;
  const end = civilDate(month);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  const count = view === 'years' ? lastYear - firstYear + 1 : view === 'months' ? 12 : end.getUTCDate();
  const columns = view === 'days' ? 7 : 3;
  const first = view === 'years' ? String(firstYear).padStart(4, '0') : view === 'months' ? year : month;
  const last = view === 'years' ? String(lastYear).padStart(4, '0') : first;
  return { year, month, firstYear, title, offset, count, columns, first, last };
}

function Calendar({ range, selected, input, monthOnly, clearable, close }: {
  range: DateFieldProps['range'];
  selected: string;
  input: HTMLInputElement;
  monthOnly: boolean;
  clearable: boolean;
  close: (next?: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const today = currentDate().slice(0, monthOnly ? 7 : 10);
  const min = input.min || (monthOnly ? '0001-01' : '0001-01-01');
  const max = input.max || (monthOnly ? '9999-12' : '9999-12-31');
  const clamp = (date: string) => date < min ? min : date > max ? max : date;
  const [cursor, setCursor] = useState(() => clamp(selected || today));
  const [view, setView] = useState<CalendarView>(monthOnly ? 'months' : 'days');
  const moveFocus = useRef(false);
  const { year, month, firstYear, title, offset, count, columns, first, last } = calendarGrid(cursor, view);
  const allowed = (key: string) => key >= min.slice(0, key.length) && key <= max.slice(0, key.length);

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    node.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
    return () => node.close();
  }, []);
  useLayoutEffect(() => {
    if (moveFocus.current) dialog.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
    moveFocus.current = false;
  }, [cursor, view]);

  function shift(amount: number, page: boolean) {
    const next = civilDate(view === 'days' ? cursor : month);
    if (view === 'years') {
      const target = Number(year) + amount * (page ? 12 : 1);
      next.setUTCFullYear(Math.max(1, Math.min(9999, target)));
    } else if (page) {
      next.setUTCDate(1);
      next.setUTCMonth(next.getUTCMonth() + amount * (view === 'months' ? 12 : 1));
    } else if (view === 'months') next.setUTCMonth(next.getUTCMonth() + amount);
    else next.setUTCDate(next.getUTCDate() + amount);
    if (next.getUTCFullYear() < 1 || next.getUTCFullYear() > 9999) return cursor;
    return clamp(next.toISOString().slice(0, today.length));
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns, PageUp: -1, PageDown: 1 };
    const step = steps[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const next = shift(step, event.key.startsWith('Page'));
    moveFocus.current = next !== cursor;
    setCursor(next);
  }

  function pick(key: string) {
    if (view === 'days' || (view === 'months' && monthOnly)) return close(key);
    moveFocus.current = true;
    if (view === 'years') {
      setCursor(clamp(key + month.slice(4) + (monthOnly ? '' : '-01')));
      setView('months');
    } else {
      setCursor(clamp(key + '-01'));
      setView('days');
    }
  }

  return <dialog className="date-picker" ref={dialog} aria-label={monthOnly ? 'Elegir mes' : 'Elegir fecha'}
    onCancel={event => { event.preventDefault(); close(); }}
    onKeyDown={event => event.stopPropagation()}
    onClick={event => {
      event.stopPropagation();
      if (event.target === dialog.current) close();
    }}>
    <div className="calendar-body">
      <header>
        <button type="button" aria-label="Anterior" disabled={first <= min.slice(0, first.length)} onClick={() => setCursor(shift(-1, true))}><InterfaceIcon name="left" /></button>
        <div aria-live="polite">{view !== 'years'
          ? <button type="button" onClick={() => { moveFocus.current = true; setView(view === 'days' ? 'months' : 'years'); }}>{title}<InterfaceIcon name="down" /></button>
          : <strong>{title}</strong>}</div>
        <button type="button" aria-label="Siguiente" disabled={last >= max.slice(0, last.length)} onClick={() => setCursor(shift(1, true))}><InterfaceIcon name="right" /></button>
      </header>
      <div key={title} className={'calendar-options' + (view === 'days' ? '' : ' by-month')} onKeyDown={navigate}>
        {view === 'days' && (getFinanceLocale() === 'es-ES' ? 'LMXJVSD' : 'MTWTFSS').split('').map((letter, i) => <span aria-hidden="true" key={i}>{letter}</span>)}
        {Array.from({ length: count }, (_, i) => {
          const key = view === 'years' ? String(firstYear + i).padStart(4, '0') : first + '-' + String(i + 1).padStart(2, '0');
          return <button key={key} type="button" tabIndex={cursor.startsWith(key) ? 0 : -1}
            style={i === 0 ? { gridColumnStart: offset + 1 } : undefined}
            data-range={view === 'days' && range?.start && range.end && key >= range.start && key <= range.end
              ? key === range.start || key === range.end ? 'edge' : 'inside' : undefined}
            aria-label={view === 'years' ? key : calendarLabel(key)} aria-pressed={selected.startsWith(key)} disabled={!allowed(key)}
            aria-current={today.startsWith(key) ? 'date' : undefined} onClick={() => pick(key)}>
            {view === 'years' ? key : view === 'months' ? format(key, { month: 'short' }).replace('.', '') : i + 1}
          </button>;
        })}
      </div>
      <footer>
        <button type="button" onClick={() => close()}>Cancelar</button>
        {clearable && selected &&
          <button type="button" onClick={() => close('')}>Borrar</button>}
        {allowed(today) && <button type="button" onClick={() => close(today)}>{monthOnly ? 'Este mes' : 'Hoy'}</button>}
      </footer>
    </div>
  </dialog>;
}
