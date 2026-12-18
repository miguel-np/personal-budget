import { useEffect, type MouseEvent } from 'react';

const taskGroups = [
  { label: 'Tareas sin IA', links: [
    ['Comparar gasto', 'assistant-spending-heading'],
    ['Revisar el mes', 'assistant-review-task-heading'],
    ['Revisar cargos', 'assistant-recurring-heading'],
    ['Revisar presupuesto', 'assistant-budget-heading'],
    ['Revisar objetivo', 'assistant-goal-heading'],
    ['Planificar deudas', 'assistant-debt-heading'],
    ['Explorar ingresos extra', 'assistant-extra-income-heading'],
  ] },
  { label: 'Consultas opcionales', links: [
    ['Consulta al asistente', 'assistant-consultation'],
    ['Buscar fuentes públicas', 'web-research-heading'],
  ] },
] as const;

const targetIds = new Set<string>(taskGroups.flatMap(group => group.links.map(([, id]) => id)));

function focusTarget(id: string) {
  const target = document.getElementById(id);
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: 'start', behavior: 'instant' });
}

function followTask(event: MouseEvent<HTMLAnchorElement>, id: string) {
  if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  focusTarget(id);
}

export function AssistantTaskIndex() {
  useEffect(() => {
    const id = window.location.hash.slice(1);
    // The Asistente loads lazily; do not steal focus if the user has already moved it.
    if (targetIds.has(id) && document.activeElement === document.body) focusTarget(id);
  }, []);

  return <details className="assistant-task-index">
    <summary>Ir a una tarea o consulta</summary>
    <nav className="assistant-jump" aria-label="En el asistente">
      {taskGroups.map(group => <div key={group.label}>
        <p>{group.label}</p>
        <ul>{group.links.map(([label, id]) => <li key={id}>
          <a href={'#' + id} onClick={event => followTask(event, id)}>{label}</a>
        </li>)}</ul>
      </div>)}
    </nav>
  </details>;
}
