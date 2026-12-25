import { createRoot } from 'react-dom/client';
import { ConfirmDialogProvider } from '../../src/ConfirmDialog.js';
import { ImportPanel } from '../../src/ImportPanel.js';
import { parseMovementBudgetSnapshot } from '../../src/movement-budget-snapshot.js';
import '../../src/styles.css';

const response = await fetch('/api/v1/budgets', { cache: 'no-store' });
const movementBudget = response.ok ? parseMovementBudgetSnapshot(await response.json()) : null;

createRoot(document.getElementById('root')!).render(
  <ConfirmDialogProvider>
    <ImportPanel open resetKey={0} movementContext={movementBudget?.movementContext ?? null} onContextChanged={() => {}} openAccounts={[
      { id: 'synthetic-account-1', name: 'Cuenta sintética', closed: false, currencyCode: 'EUR' },
      { id: 'synthetic-account-2', name: 'Otra cuenta sintética', closed: false, currencyCode: 'EUR' },
    ]}
      categories={[]} onImported={() => {}} />
  </ConfirmDialogProvider>,
);
