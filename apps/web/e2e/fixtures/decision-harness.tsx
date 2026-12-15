import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FinancialDecisionCenter } from '../../src/FinancialDecisionCenter.js';
import { App } from '../../src/App.js';

function Harness() {
  const [period, setPeriod] = useState({ startDate: '2021-01-01', endDate: '2021-12-31' });
  const [movement, setMovement] = useState('');
  return <>
    <button type="button" onClick={() => setPeriod({ startDate: '2020-01-01', endDate: '2020-01-31' })}>Periodo anterior</button>
    <FinancialDecisionCenter key={period.startDate} {...period} currency="EUR" asOfDate="2026-12-30"
      onOpenFinding={() => {}} onNavigate={() => {}} onReviewLink={() => {}}
      onOpenMovement={(item) => setMovement(item.id)} />
    <output>{movement}</output>
  </>;
}

const appMode = new URLSearchParams(window.location.search).has('app');
if (appMode) window.history.replaceState(null, '', '/');
createRoot(document.getElementById('root')!).render(appMode ? <App confirm={async () => false} /> : <Harness />);
