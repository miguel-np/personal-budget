import { useEffect, useLayoutEffect, useRef, useState, type Ref, type MouseEvent, type FormEvent } from 'react';
import type { MovementBudgetSnapshot } from './movement-budget-snapshot.js';
import { eligibleCategories, eligibleGroups, type CatalogAction, type CatalogCategory, type CatalogReceipt, type CatalogReview, type CatalogSnapshot } from './category-catalog.js';
import { useCategoryCatalog } from './use-category-catalog.js';
import './category-catalog.css';

const actions: Record<CatalogAction, string> = { 'create-group': 'Crear grupo de gasto', 'create-category': 'Crear categoría', 'rename-group': 'Renombrar grupo', 'rename-category': 'Renombrar categoría' };
const typeLabel = (income: boolean) => income ? 'Ingresos' : 'Gastos';
function resultLabel(receipt: CatalogReceipt) {
  return ({ 'create-group': 'Grupo creado', 'create-category': 'Categoría creada', 'rename-group': 'Grupo renombrado', 'rename-category': 'Categoría renombrada' }[receipt.action]) + ': ' + receipt.name;
}
function CatalogInventory({ catalog }: { catalog: CatalogSnapshot }) {
  return <details className="catalog-inventory"><summary>Ver catálogo completo ({catalog.groups.length} grupos)</summary>
    {catalog.groups.length === 0 ? <p>No hay grupos registrados.</p> : <ul>{catalog.groups.map(group => <li key={group.id}>
      <strong>{group.name}</strong> <small>{typeLabel(group.isIncome)}{group.hidden ? ' · Oculto' : ''}</small>
      <ul>{catalog.categories.filter(category => category.groupId === group.id).map(category => <li key={category.id}>{category.name}{category.hidden || category.groupHidden ? ' · Oculta (histórico)' : ''}</li>)}</ul>
    </li>)}</ul>}
  </details>;
}
function CatalogReviewDetails({ review }: { review: CatalogReview }) {
  return <>
    <dl className="catalog-review-data">
      <div><dt>Acción</dt><dd>{actions[review.action]}</dd></div>
      {review.previousName && <div><dt>Nombre anterior</dt><dd>{review.previousName}</dd></div>}
      <div><dt>Nombre</dt><dd>{review.name}</dd></div>
      {review.groupName && <div><dt>Grupo</dt><dd>{review.groupName}</dd></div>}
      <div><dt>Tipo</dt><dd>{typeLabel(review.isIncome)}</dd></div>
    </dl>
    {review.action.startsWith('rename-') ? <p>El nuevo nombre también aparecerá en el histórico de movimientos y presupuestos. No cambia los importes ni sus vínculos.</p> : <p>Se guardará en el presupuesto local. No se asignará dinero automáticamente.</p>}
  </>;
}
type CatalogState = ReturnType<typeof useCategoryCatalog>;
function CatalogFields({ state, disabled, actionInput }: { state: CatalogState; disabled: boolean; actionInput: Ref<HTMLSelectElement> }) {
  const groups = state.snapshot ? eligibleGroups(state.snapshot) : [];
  const categories = state.snapshot ? eligibleCategories(state.snapshot) : [];
  const categoryTarget = state.draft.action === 'rename-category';
  const needsTarget = Boolean(state.draft.action) && state.draft.action !== 'create-group';
  return <fieldset disabled={disabled || Boolean(state.outcome)}>
    <legend>Organiza tu presupuesto</legend>
    <label className="field-label">Qué quieres hacer<select ref={actionInput} value={state.draft.action} onChange={event => state.edit('action', event.target.value as CatalogAction | '')}>
      <option value="">Selecciona una acción</option>{Object.entries(actions).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select></label>
    {needsTarget && <label className="field-label">{categoryTarget ? 'Categoría' : 'Grupo'}<select value={state.draft.target} onChange={event => state.edit('target', event.target.value)}>
      <option value="">Seleccionar…</option>
      {categoryTarget ? categories.map(item => <option key={item.id} value={item.id}>{item.name} · {groups.find(group => group.id === item.groupId)?.name}</option>) : groups.map(item => <option key={item.id} value={item.id}>{item.name} · {typeLabel(item.isIncome)}</option>)}
    </select></label>}
    {state.draft.action && <label className="field-label">Nombre<input value={state.draft.name} onChange={event => state.edit('name', event.target.value)} required maxLength={120} /></label>}
  </fieldset>;
}
function CatalogForm({ state, disabled, actionInput, reviewHeading, onReview, onCommit }: {
  state: CatalogState; disabled: boolean; actionInput: Ref<HTMLSelectElement>; reviewHeading: Ref<HTMLHeadingElement>;
  onReview: (event: FormEvent<HTMLFormElement>) => void; onCommit: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const canReview = Boolean(state.snapshot && state.draft.action && state.draft.name.trim() && (state.draft.action === 'create-group' || state.draft.target));
  return <form className="catalog-form" onSubmit={event => { event.preventDefault(); if (canReview && !disabled && !state.outcome) onReview(event); }}>
    <CatalogFields state={state} disabled={disabled} actionInput={actionInput} />
    {state.review && <section className="catalog-review" aria-labelledby="catalog-review-heading"><h4 id="catalog-review-heading" ref={reviewHeading} tabIndex={-1}>Revisar cambio</h4><CatalogReviewDetails review={state.review} /></section>}
    {!state.outcome && <div className="button-row catalog-actions">
      <button type="submit" className={state.review ? 'button secondary' : 'button primary'} disabled={disabled || !canReview}>Revisar cambio</button>
      {state.review && <button type="button" className="button primary" disabled={disabled} onClick={onCommit}>Confirmar y guardar</button>}
    </div>}
  </form>;
}
function CatalogResults({ state, disabled, result, onReadback }: {
  state: CatalogState; disabled: boolean; result: Ref<HTMLParagraphElement>; onReadback: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const completed = state.outcome?.kind === 'receipt' && state.outcome.checked;
  return <>
    {completed && state.outcome?.kind === 'receipt' && <><p ref={result} tabIndex={-1} role="status">{resultLabel(state.outcome.receipt)}</p><p>Al registrar o importar movimientos, puedes elegir las categorías visibles del presupuesto.</p><button type="button" className="button secondary" disabled={disabled} onClick={state.another}>Gestionar otro cambio</button></>}
    {state.outcome && <button className="button secondary" type="button" disabled={disabled} onClick={onReadback}>Comprobar catálogo</button>}
    {!state.outcome && state.snapshot && <button className="button secondary" type="button" disabled={disabled} onClick={() => void state.refresh()}>Actualizar catálogo</button>}
    {state.notice && <p ref={!completed && !state.error ? result : undefined} tabIndex={-1} role="status">{state.notice}</p>}
    {state.error && <p ref={result} tabIndex={-1} className="form-alert warning" role="alert">{state.error}</p>}
  </>;
}
interface Props { budget: MovementBudgetSnapshot | null; disabled: boolean; onBusy: (busy: boolean) => void; onRefresh: (categories: CatalogCategory[]) => void }
export function CategoryCatalog(props: Props) {
  const state = useCategoryCatalog(props);
  const [open, setOpen] = useState(window.location.hash === '#category-catalog');
  const trigger = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const linked = useRef(window.location.hash === '#category-catalog');
  const actionInput = useRef<HTMLSelectElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const result = useRef<HTMLParagraphElement>(null);
  const focusRequest = useRef<{ target: 'action' | 'review' | 'result'; owner: Element | null } | null>(null);
  useLayoutEffect(() => {
    if (state.busy || !focusRequest.current) return;
    const request = focusRequest.current;
    focusRequest.current = null;
    if (document.activeElement !== request.owner && document.activeElement !== document.body) return;
    (request.target === 'action' ? actionInput.current : request.target === 'review' ? reviewHeading.current : result.current)?.focus();
  }, [state.busy, state.snapshot, state.review, state.outcome, state.notice, state.error]);
  useEffect(() => {
    if (!linked.current) return;
    linked.current = false; heading.current?.focus(); void state.refresh(false);
  }, [state.refresh]);
  const disabled = props.disabled || state.busy;
  const completed = state.outcome?.kind === 'receipt' && state.outcome.checked;
  function toggle() {
    if (state.busy) return;
    if (open) { state.invalidateReview(); setOpen(false); return; }
    setOpen(true); focusRequest.current = { target: 'action', owner: trigger.current };
    void state.refresh(Boolean(state.outcome));
  }
  return <section id="category-catalog" className="panel budget-catalog" aria-labelledby="category-catalog-heading">
    <div className="panel-heading"><h3 id="category-catalog-heading" ref={heading} tabIndex={-1}>Catálogo de categorías</h3>
      <button ref={trigger} type="button" className="button secondary" aria-expanded={open} aria-controls="category-catalog-content" disabled={disabled} onClick={toggle}>{open ? 'Cerrar gestión' : 'Gestionar categorías'}</button>
    </div>
    {!open && <p>Crea grupos o categorías y cambia sus nombres sin modificar las asignaciones del mes.</p>}
    <div id="category-catalog-content" hidden={!open}>{open && <>
      {props.disabled && <p role="status">Espera a que termine el cambio de asignaciones o avisos.</p>}
      {state.busy && !state.snapshot && <p role="status">Consultando el catálogo…</p>}
      {state.snapshot && <CatalogInventory catalog={state.snapshot} />}
      {!state.snapshot && !state.outcome && <button type="button" className="button secondary" disabled={disabled} onClick={() => void state.refresh(false)}>Consultar catálogo</button>}
      {(state.snapshot || state.outcome) && !completed && <CatalogForm state={state} disabled={disabled} actionInput={actionInput} reviewHeading={reviewHeading}
        onReview={() => { focusRequest.current = { target: 'review', owner: document.activeElement }; void state.prepare(); }}
        onCommit={event => { focusRequest.current = { target: 'result', owner: event.currentTarget }; void state.commit(); }} />}
      <CatalogResults state={state} disabled={disabled} result={result} onReadback={event => { focusRequest.current = { target: 'result', owner: event.currentTarget }; void state.refresh(); }} />
    </>}</div>
  </section>;
}
