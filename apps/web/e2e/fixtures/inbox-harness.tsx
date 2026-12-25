import { createRoot } from 'react-dom/client';
import { ConfirmDialogProvider } from '../../src/ConfirmDialog.js';
import { ImportPanel } from '../../src/ImportPanel.js';
import '../../src/styles.css';

createRoot(document.getElementById('root')!).render(
  <ConfirmDialogProvider>
    <ImportPanel open resetKey={0} movementContext={'c'.repeat(64)} onContextChanged={() => {}} openAccounts={[
      { id: 'synthetic-account-1', name: 'Cuenta sintética', closed: false, currencyCode: 'EUR' },
      { id: 'synthetic-account-2', name: 'Otra cuenta sintética', closed: false, currencyCode: 'EUR' },
    ]}
      categories={[]} onImported={() => {}} />
  </ConfirmDialogProvider>,
);
