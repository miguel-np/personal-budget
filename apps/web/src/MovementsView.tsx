import { lazy, Suspense, useLayoutEffect, useState, type ComponentProps, type Dispatch, type SetStateAction } from 'react';
import { EmptyState, FeedbackMessage, LoadingState } from './AsyncStates.js';
import { MovementFilters } from './MovementFilters.js';

const MovementManager = lazy(() => import('./MovementManager.js').then((module) => ({ default: module.MovementManager })));
const MovementTools = lazy(() => import('./MovementTools.js').then((module) => ({ default: module.MovementTools })));

interface MovementResultsProps {
  manager: ComponentProps<typeof MovementManager>;
  page: number;
  setPage: Dispatch<SetStateAction<number>>;
}

function MovementResults({ manager, page, setPage }: MovementResultsProps) {
  const pageCount = Math.max(1, Math.ceil(manager.total / 20));
  const currentPage = Math.min(page, pageCount);
  return (
    <>
      <Suspense fallback={<LoadingState />}><MovementManager {...manager} /></Suspense>
      <div className="table-footer">
        <span>Página {currentPage} de {pageCount} · {manager.total} movimientos</span>
        <div className="pagination">
          <button className="button secondary" type="button" disabled={currentPage <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}>Anterior</button>
          <button className="button secondary" type="button" disabled={currentPage >= pageCount} onClick={() => setPage((value) => Math.min(pageCount, value + 1))}>Siguiente</button>
        </div>
      </div>
      <p className="section-footnote">Puedes consultar hasta cinco años a la vez. Los importes conservan su signo original. Los traspasos aparecen en el registro y se excluyen de los totales consolidados.</p>
    </>
  );
}

interface MovementsViewProps extends MovementResultsProps {
  filters: ComponentProps<typeof MovementFilters>;
  tools: Omit<ComponentProps<typeof MovementTools>, 'historyPending' | 'searchRevision'>;
  toolsContext: string;
  searchRevision: number;
  hasOpenAccounts: boolean;
  hasFindingSelection: boolean;
  onClearFinding: () => void;
  pending: boolean;
  error: string;
}

export function MovementsView({ manager, page, setPage, filters, tools, hasOpenAccounts, hasFindingSelection, onClearFinding, pending, error, toolsContext, searchRevision }: MovementsViewProps) {
  const ready = !pending && !error;
  const [lastReady, setLastReady] = useState<{ context: string; revision: number } | null>(null);
  useLayoutEffect(() => {
    if (ready) setLastReady({ context: toolsContext, revision: searchRevision });
    else setLastReady((previous) => error || previous?.context !== toolsContext || previous?.revision === searchRevision ? null : previous);
  }, [ready, error, toolsContext, searchRevision]);
  const retainTools = pending && !error && lastReady?.context === toolsContext && lastReady.revision !== searchRevision;
  return (
    <section className="content-section" aria-labelledby="movements-heading">
      <div className="section-heading movement-heading">
        <h2 id="movements-heading" tabIndex={-1}>Transacciones</h2>
        {ready ? <span className="movement-total">{manager.total} resultados</span> : null}
      </div>
      {hasOpenAccounts ? <MovementFilters {...filters} /> : null}
      {ready && hasFindingSelection ? (
        <div className="finding-transaction-filter" role="status">
          <p>Mostrando {manager.total} {manager.total === 1 ? 'operación concreta vinculada' : 'operaciones concretas vinculadas'} a la señal. El libro no se modifica.</p>
          <button className="button secondary" type="button" onClick={onClearFinding}>Mostrar todos los movimientos del periodo</button>
        </div>
      ) : null}
      {ready || retainTools ? <div hidden={!ready}><Suspense fallback={<LoadingState />}>
        <MovementTools key={toolsContext} {...tools} historyPending={pending} searchRevision={searchRevision} />
      </Suspense></div> : null}
      {pending ? <LoadingState message="Actualizando movimientos…" /> : null}
      {!pending && error ? <FeedbackMessage tone="error" title="No se han podido actualizar los datos"
        action={<button className="button secondary" type="button" onClick={() => window.location.reload()}>Reintentar</button>}>{error}</FeedbackMessage> : null}
      {ready && !hasOpenAccounts ? <EmptyState title="No hay cuentas disponibles" body="Crea o abre una cuenta en el presupuesto local. Si ya elegiste un archivo, tendrás que volver a elegirlo cuando regreses." action={<a className="button primary" href="/accounts">Crear cuenta desde Cuentas</a>} /> : null}
      {ready && hasOpenAccounts ? <MovementResults manager={manager} page={page} setPage={setPage} /> : null}
    </section>
  );
}
