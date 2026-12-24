import { DateField } from './DateField.js';
import { useMemo, useRef, useState } from 'react';
import { FeedbackMessage } from './AsyncStates.js';
import { calendarAmount, civilDate, monthTitle, type CalendarItem } from './goals-model.js';

function renderCalendarItem(item: CalendarItem) {
  const sourceLabel = item.source === 'manual_commitment'
    ? 'Compromiso manual'
    : item.source === 'actual_transaction' ? 'Movimiento registrado' : 'Candidato recurrente';
  const className = item.source === 'manual_commitment'
    ? 'agenda-item agenda-manual'
    : item.source === 'actual_transaction' ? 'agenda-item agenda-actual' : 'agenda-item agenda-candidate';
  return (
    <article className={className} key={item.id}>
      <div className="agenda-item-heading"><strong>{item.title}</strong><span className="agenda-source">{sourceLabel}</span></div>
      <p>{item.direction === 'expense' ? 'Salida' : 'Entrada'} · {calendarAmount(item)}</p>
      <p className="agenda-item-meta">{item.frequencyLabel ?? item.frequency} · {civilDate(item.date)}</p>
      {item.notes ? <p className="agenda-item-note">{item.notes}</p> : null}
    </article>
  );
}

export function GoalsAgenda({ month, onMonth, items, loading, error, onRetry }: {
  month: string;
  onMonth: (month: string) => void;
  items: readonly CalendarItem[] | null;
  loading: boolean;
  error: string;
  onRetry: (() => void) | undefined;
}) {
  const [agendaView, setAgendaView] = useState<'list' | 'calendar'>('list');
  const heading = useRef<HTMLHeadingElement>(null);
  const days = useMemo(() => {
    const [year, monthNumber] = month.split('-').map(Number);
    const count = new Date(Date.UTC(year!, monthNumber!, 0)).getUTCDate();
    const offset = (new Date(Date.UTC(year!, monthNumber! - 1, 1)).getUTCDay() + 6) % 7;
    return [
      ...Array.from({ length: offset }, (_item, index) => ({ date: '', day: index, empty: true })),
      ...Array.from({ length: count }, (_item, index) => ({ date: month + '-' + String(index + 1).padStart(2, '0'), day: index + 1, empty: false })),
    ];
  }, [month]);
  const itemsByDate = useMemo(() => {
    const result = new Map<string, CalendarItem[]>();
    for (const item of items ?? []) {
      const rows = result.get(item.date) ?? [];
      rows.push(item); result.set(item.date, rows);
    }
    return result;
  }, [items]);

  return (
    <section className="panel goals-agenda-panel" aria-labelledby="agenda-heading">
      <div className="panel-heading goals-agenda-heading">
        <div><h3 id="agenda-heading" ref={heading} tabIndex={-1}>Compromisos y próximos movimientos</h3></div>
        <label className="field-label agenda-month-picker">Mes
          <DateField type="month" value={month} onValueChange={next => onMonth(next)} />
        </label>
      </div>
      <div className="agenda-legend" aria-label="Origen de los elementos">
        <span><i className="agenda-legend-mark agenda-manual-mark" aria-hidden="true" /> Compromiso manual</span>
        <span><i className="agenda-legend-mark agenda-actual-mark" aria-hidden="true" /> Movimiento registrado</span>
        <span><i className="agenda-legend-mark agenda-candidate-mark" aria-hidden="true" /> Candidato recurrente no confirmado</span>
      </div>
      <div className="agenda-view-controls" role="group" aria-label="Vista de agenda">
        <button type="button" className={'button ' + (agendaView === 'list' ? 'primary' : 'secondary')} aria-pressed={agendaView === 'list'} onClick={() => setAgendaView('list')}>Lista</button>
        <button type="button" className={'button ' + (agendaView === 'calendar' ? 'primary' : 'secondary')} aria-pressed={agendaView === 'calendar'} onClick={() => setAgendaView('calendar')}>Calendario mensual</button>
      </div>
      <h4 className="agenda-month-title">{monthTitle(month)}</h4>
      {agendaView === 'calendar' && items && !loading ? <p id="agenda-scroll-hint" className="section-footnote agenda-scroll-hint">En pantallas estrechas puedes desplazar el calendario lateralmente.</p> : null}
      {loading ? <p className="muted-copy" role="status">Cargando la agenda de {monthTitle(month)}…</p> : null}
      {!loading && !items ? <div>
        {error ? <FeedbackMessage tone="error" title="No se pudo cargar la agenda de este mes">{error}</FeedbackMessage>
          : <p className="muted-copy">La agenda de este mes no está disponible.</p>}
        {onRetry && <button className="button secondary" type="button" onClick={() => {
          heading.current?.focus();
          onRetry();
        }}>Reintentar agenda</button>}
      </div> : null}
      {!loading && items && (agendaView === 'list' ? (
        <div className="agenda-list" aria-label={'Elementos de agenda para ' + monthTitle(month)}>
          {items.map(renderCalendarItem)}
          {items.length === 0 ? <p className="muted-copy">No hay compromisos activos ni movimientos/candidatos futuros para este mes.</p> : null}
        </div>
      ) : (
        <div className="agenda-calendar" role="region" tabIndex={0} aria-describedby="agenda-scroll-hint" aria-label={'Calendario de ' + monthTitle(month)}>
          <div className="agenda-calendar-content">
            <div className="goals-calendar-weekdays" aria-hidden="true">
              {['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'].map((day) => <span key={day}>{day}</span>)}
            </div>
            <div className="goals-calendar-grid">
              {days.map((day, index) => day.empty ? (
                <div className="calendar-day calendar-day-empty" aria-hidden="true" key={'empty-' + index} />
              ) : (
                <section className="calendar-day" aria-label={civilDate(day.date)} key={day.date}>
                  <h5>{day.day}</h5>
                  {(itemsByDate.get(day.date) ?? []).map(renderCalendarItem)}
                </section>
              ))}
            </div>
          </div>
          {items.length === 0 ? <p className="muted-copy">No hay elementos de agenda para este mes.</p> : null}
        </div>
      ))}
      <p className="section-footnote">La lista y el calendario muestran los mismos elementos. Los candidatos recurrentes son estimaciones en su divisa de origen; si no se conoce, se oculta el importe. Los movimientos registrados no se editan aquí.</p>
    </section>
  );
}
