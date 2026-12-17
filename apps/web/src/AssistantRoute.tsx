import { lazy, Suspense } from 'react';
import { LoadingState } from './AsyncStates.js';

const AssistantPanel = lazy(() => import('./AssistantPanel.js').then(module => ({ default: module.AssistantPanel })));

export function AssistantRoute({ currency, revision, scope }: {
  currency: string;
  revision: number;
  scope: { label?: string } | null;
}) {
  return <Suspense fallback={<LoadingState />}>
    <AssistantPanel currency={currency} scopeRevision={revision} scopeLabel={scope?.label} />
  </Suspense>;
}
