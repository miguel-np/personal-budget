import { lazy, Suspense } from 'react';
import { LoadingState } from './AsyncStates.js';
import type { CashFlowAccountContext } from './CashFlowPanel.js';

const PlanningPanel = lazy(() => import('./PlanningPanel.js').then((module) => ({ default: module.PlanningPanel })));

export function PlanningRoute({ currency, accountContext }: { currency: string; accountContext: CashFlowAccountContext }) {
  return <>
    <a className="button secondary planning-scope-link" href="#account-scope-heading">Cambiar cuentas del análisis</a>
    <Suspense fallback={<LoadingState />}><PlanningPanel currency={currency} accountContext={accountContext} /></Suspense>
  </>;
}
