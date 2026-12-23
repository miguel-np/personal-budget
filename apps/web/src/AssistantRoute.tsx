import { lazy, Suspense } from 'react';
import { LoadingState } from './AsyncStates.js';

const AssistantPanel = lazy(() => import('./AssistantPanel.js').then(module => ({ default: module.AssistantPanel })));

export function AssistantRoute({ accounts, currency, revision, scope }: {
  accounts: readonly { id: string; name: string }[];
  currency: string;
  revision: number;
  scope: { label?: string; activeAccountIds?: readonly string[] } | null;
}) {
  return <Suspense fallback={<LoadingState />}>
    <AssistantPanel accounts={accounts} currency={currency} scopeRevision={revision} scopeLabel={scope?.label}
      noSavedAccounts={scope?.activeAccountIds?.length === 0} />
  </Suspense>;
}
