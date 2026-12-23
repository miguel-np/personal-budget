import { useId, useLayoutEffect, useRef, useState, type MouseEvent, type KeyboardEvent } from 'react';
import { NAV_ITEMS } from './app-navigation.js';
import './section-guide.css';

type GuideRoute = (typeof NAV_ITEMS)[number]['href'];

const STEPS = [
  { href: '/', title: 'Entiende tu dinero', body: 'Comprueba el periodo y las cuentas incluidas. El balance es la diferencia entre ingresos y gastos registrados, no dinero disponible en el banco.' },
  { href: '/movements', title: 'Comprueba un movimiento', body: 'Busca un cargo y revisa su fecha, cuenta y categoría. Añadir movimientos o importar un extracto requiere tu confirmación.' },
  { href: '/accounts', title: 'Conoce tus cuentas', body: 'Consulta los saldos y qué cuentas se incluyen. Cambiar las cuentas del análisis no modifica las cuentas en Actual.' },
  { href: '/budgets', title: 'Organiza tus gastos', body: 'Mira lo disponible por categoría. Esta sección usa el presupuesto completo, aunque hayas filtrado cuentas en el análisis.' },
  { href: '/planning', title: 'Anticipa pagos y cobros', body: 'Consulta lo que viene y simula cambios sin guardar movimientos. Una previsión no es dinero disponible hoy.' },
  { href: '/goals', title: 'Sigue tus metas de ahorro', body: 'Distingue lo que has ahorrado y anotado de las aportaciones previstas y las estimaciones.' },
  { href: '/reports', title: 'Compara tus gastos', body: 'Revisa las fechas, cuentas y divisa de dos periodos antes de interpretar una diferencia entre sus importes.' },
  { href: '/intelligence', title: 'Entiende los avisos', body: 'Consulta qué merece revisión y por qué. Un aviso señala algo que conviene comprobar, no una prueba de fraude.' },
  { href: '/review', title: 'Revisa a tu ritmo', body: 'Elige una semana o un mes para repasar tus finanzas. Marcar un punto revisado no cambia tus movimientos ni presupuestos.' },
  { href: '/patrimony', title: 'Conoce lo que tienes y debes', body: 'Consulta tus bienes, deudas y justificantes. Una valoración tiene fecha y puede faltar; no sustituye al saldo de tus cuentas.' },
  { href: '/assistant', title: 'Resuelve dudas', body: 'Compara gastos sin IA. Si eliges consultar un modelo externo, debes revisar y autorizar lo que se enviará.' },
  { href: '/settings', title: 'Personaliza tu experiencia', body: 'Comprueba el presupuesto activo, las cuentas, la divisa y las conexiones locales. Puedes revisar tu configuración inicial cuando quieras.' },
] as const satisfies readonly { href: GuideRoute; title: string; body: string }[];

type GuideStatus = 'active' | 'skipped' | 'completed';
interface GuideProgress { version: 1; step: number; status: GuideStatus }
const GUIDE_KEY = 'personal-budget:guide:v1';
const initialProgress: GuideProgress = { version: 1, step: 0, status: 'active' };
let temporaryProgress = initialProgress;
let storageUnavailable = false;

function readProgress(): GuideProgress {
  if (storageUnavailable) return temporaryProgress;
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(GUIDE_KEY);
  } catch {
    storageUnavailable = true;
    return temporaryProgress;
  }
  try {
    if (!raw) return initialProgress;
    const value = JSON.parse(raw) as Partial<GuideProgress> | null;
    if (value?.version !== 1 || !Number.isInteger(value.step) || typeof value.step !== 'number' ||
      value.step < 0 || value.step >= STEPS.length ||
      (value.status !== 'active' && value.status !== 'skipped' && value.status !== 'completed') ||
      (value.status === 'completed' && value.step !== STEPS.length - 1)) return initialProgress;
    return { version: 1, step: value.step, status: value.status };
  } catch {
    return initialProgress;
  }
}

function persistProgress(value: GuideProgress): void {
  temporaryProgress = value;
  if (storageUnavailable) return;
  try {
    window.localStorage.setItem(GUIDE_KEY, JSON.stringify(value));
  } catch {
    storageUnavailable = true;
  }
}

export function SectionGuide({ route, navigate }: {
  route: string;
  navigate: (event: MouseEvent<HTMLAnchorElement>, href: string) => void;
}) {
  const panelId = useId();
  const progressId = useId();
  const [open, setOpen] = useState(false);
  const [progress, setProgress] = useState(readProgress);
  const opener = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const panel = useRef<HTMLElement>(null);
  const focusHeading = useRef(false);
  const focusDestination = useRef(false);
  const step = STEPS[progress.step]!;
  const label = NAV_ITEMS.find(item => item.href === step.href)!.label;

  useLayoutEffect(() => {
    if (!open && focusDestination.current) {
      focusDestination.current = false;
      const pageHeading = document.querySelector<HTMLHeadingElement>('.page-header h1');
      if (pageHeading) {
        pageHeading.focus({ preventScroll: true });
        pageHeading.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'auto' });
      } else opener.current?.focus();
    }
    if (open && focusHeading.current) {
      focusHeading.current = false;
      heading.current?.focus({ preventScroll: true });
      panel.current?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
      heading.current?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
    }
  }, [open, progress]);

  function update(next: GuideProgress, focus = true): void {
    persistProgress(next);
    focusHeading.current = focus;
    setProgress(next);
  }

  function pause(): void {
    focusHeading.current = false;
    setOpen(false);
    opener.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (!open || event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    pause();
  }

  function openSection(event: MouseEvent<HTMLAnchorElement>): void {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (route === step.href) {
      event.preventDefault();
      focusDestination.current = true;
      setOpen(false);
    } else {
      navigate(event, step.href);
      setOpen(false);
    }
  }

  return (
    <div className="section-guide" onKeyDown={onKeyDown}>
      <button className="section-guide-trigger" ref={opener} type="button" aria-expanded={open} aria-controls={panelId}
        onClick={() => { if (open) pause(); else { focusHeading.current = true; setProgress(readProgress()); setOpen(true); } }}>
        <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
          <circle cx="10" cy="10" r="8" /><path d="M7.8 7.3a2.3 2.3 0 1 1 3.2 2.1c-.7.4-1 1-1 1.8M10 14h.01" />
        </svg>
        <span>Guía de uso</span>
      </button>
      <section ref={panel} id={panelId} className="section-guide-panel" aria-label="Guía de uso" hidden={!open}>
        {progress.status === 'active' ? <>
          <p className="section-guide-progress" id={progressId}>Paso {progress.step + 1} de {STEPS.length}</p>
          <h2 ref={heading} tabIndex={-1} aria-describedby={progressId}>{step.title}</h2>
          <p>{step.body}</p>
          <a className="section-guide-control" href={step.href} onClick={openSection}>Abrir {label}</a>
          <div className="section-guide-actions">
            <button type="button" className="section-guide-control" disabled={progress.step === 0}
              onClick={() => update({ ...progress, step: progress.step - 1 })}>Anterior</button>
            {progress.step === STEPS.length - 1 ?
              <button type="button" className="section-guide-control section-guide-primary"
                onClick={() => update({ ...progress, status: 'completed' })}>Terminar guía</button> :
              <button type="button" className="section-guide-control section-guide-primary"
                onClick={() => update({ ...progress, step: progress.step + 1 })}>Siguiente</button>}
          </div>
          <div className="section-guide-actions">
            <button type="button" className="section-guide-quiet" onClick={pause}>Pausar guía</button>
            <button type="button" className="section-guide-quiet"
              onClick={() => { update({ ...progress, status: 'skipped' }, false); pause(); }}>Omitir guía</button>
          </div>
        </> : <>
          <h2 ref={heading} tabIndex={-1}>{progress.status === 'completed' ? 'Has terminado la guía.' : 'Dejaste la guía para otro momento.'}</h2>
          <p>Puedes volver a consultarla cuando quieras. La guía no modifica tus movimientos ni presupuestos.</p>
          {progress.status === 'skipped' ? <button type="button" className="section-guide-control section-guide-primary"
            onClick={() => update({ ...progress, status: 'active' })}>Retomar guía</button> : null}
          <button type="button" className="section-guide-control" onClick={() => update({ ...initialProgress })}>Empezar de nuevo</button>
          <button type="button" className="section-guide-quiet" onClick={pause}>Pausar guía</button>
        </>}
        {storageUnavailable ? <p role="status">El progreso se conserva hasta que recargues o cierres esta pestaña.</p> : null}
      </section>
    </div>
  );
}
