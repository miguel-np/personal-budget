import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AppContainer } from './AppContainer.js';
import { ConfirmDialogProvider } from './ConfirmDialog.js';
import './styles.css';
import './small-expenses.css';
import './ui-refinement.css';
import './controls.css';
import './interactions.css';

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Missing root element.');

createRoot(rootElement).render(
  <StrictMode>
    <ConfirmDialogProvider>
      <AppContainer />
    </ConfirmDialogProvider>
  </StrictMode>,
);
