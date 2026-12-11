import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FinancialDecisionCenter } from '../../src/FinancialDecisionCenter.js';

function Harness() {
  const [period, setPeriod] = useState({ startDate: '2021-01-01', endDate: '2021-12-31' });
  const [movement, setMovement] = useState('');
  return <>
    <button type="button" onClick={() => setPeriod({ startDate: '2020-01-01', endDate: '2020-01-31' })}>Periodo anterior</button>
    <FinancialDecisionCenter {...period} currency="EUR" reloadKey={0} onOpenFinding={() => {}} onNavigate={() => {}}
      onOpenMovement={(item) => setMovement(item.id)} />
    <output>{movement}</output>
  </>;
}

createRoot(document.getElementById('root')!).render(<Harness />);
