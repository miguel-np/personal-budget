import { InterfaceIcon, type IconName } from './InterfaceIcon.js';
import { useEffect, type MouseEvent } from 'react';

type TaskLink = readonly [label: string, id: string, icon: IconName];

const everydayTasks = [
  ['Comparar mis gastos', 'assistant-spending-heading', '/reports'],
  ['Revisar el mes', 'assistant-review-task-heading', '/review'],
  ['Encontrar cargos que se repiten', 'assistant-recurring-heading', 'repeat'],
] as const satisfies readonly TaskLink[];

const planningTasks = [
  ['Revisar presupuesto', 'assistant-budget-heading', '/budgets'],
  ['Revisar objetivo', 'assistant-goal-heading', '/goals'],
  ['Planificar deudas', 'assistant-debt-heading', 'debt'],
  ['Explorar ingresos extra', 'assistant-extra-income-heading', 'income'],
] as const satisfies readonly TaskLink[];

const optionalConsultations = [
  ['Hacer una pregunta', 'assistant-consultation', '/assistant'],
  ['Buscar fuentes públicas', 'web-research-heading', 'search'],
] as const satisfies readonly TaskLink[];

const targetIds = new Set<string>([...everydayTasks, ...planningTasks, ...optionalConsultations].map(([, id]) => id));

function focusTarget(id: string) {
  const target = document.getElementById(id);
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: 'start', behavior: 'instant' });
}

function followTask(event: MouseEvent<HTMLAnchorElement>, id: string) {
  if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  focusTarget(id);
}

function TaskLinks({ links }: { readonly links: readonly TaskLink[] }) {
  return <ul>{links.map(([label, id, icon]) => <li key={id}>
    <a href={'#' + id} onClick={(event) => followTask(event, id)}><InterfaceIcon name={icon} />{label}</a>
  </li>)}</ul>;
}

export function AssistantTaskIndex() {
  useEffect(() => {
    const id = window.location.hash.slice(1);
    // The Asistente loads lazily; do not steal focus if the user has already moved it.
    if (targetIds.has(id) && document.activeElement === document.body) focusTarget(id);
  }, []);

  return <details className="assistant-task-index">
      <summary><InterfaceIcon name="tasks" />Ir a una tarea o consulta</summary>
      <nav className="assistant-jump" aria-label="En el asistente">
        <div>
          <p>Estas tareas no envían tus datos fuera del equipo.</p>
          <TaskLinks links={everydayTasks} />
        </div>
        <details className="assistant-task-group">
          <summary>Planificar mi dinero</summary>
          <TaskLinks links={planningTasks} />
        </details>
        <details className="assistant-task-group">
          <summary>Preguntar o buscar información</summary>
          <p>Si usas un servicio externo, podrás revisar qué se enviará antes de decidir.</p>
          <TaskLinks links={optionalConsultations} />
        </details>
      </nav>
  </details>;
}

export function AssistantQuestionShortcut() {
  return <div className="assistant-entry">
    <a className="button primary" href="#assistant-consultation" onClick={(event) => followTask(event, 'assistant-consultation')}>Hacer una pregunta</a>
  </div>;
}
