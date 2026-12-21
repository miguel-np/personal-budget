import type { WealthSummary } from './wealth-types.js';
import { SignedAmountBar } from './SignedAmountBar.js';

export function WealthBreakdown({ summary, format }: {
  summary: WealthSummary; format: (amount: number | null, currency: string) => string;
}) {
  const debt = summary.external.liabilitiesMinor;
  const rows = [
    { label: 'Patrimonio en cuentas', amount: summary.actual.netWorthMinor, signed: summary.actual.netWorthMinor, detail: summary.actual.accountCount + ' cuentas consideradas' },
    { label: 'Activos externos', amount: summary.external.assetsMinor, signed: summary.external.assetsMinor, detail: 'Valoraciones recientes convertibles' },
    { label: 'Pasivos externos', amount: debt, signed: debt === null ? null : -Math.abs(debt), detail: 'Deudas y obligaciones manuales' },
  ];
  const values = rows.map((row) => row.signed).filter((value): value is number => value !== null);
  const comparable = summary.status === 'available' && values.length === rows.length;
  return <>
    <dl className="wealth-breakdown wealth-composition">
      {rows.map((row) => <div key={row.label}>
        <dt>{row.label}</dt>
        <dd><strong>{format(row.amount, summary.currency)}</strong><small>{row.detail}</small></dd>
        {comparable && row.signed !== null ? <dd className="wealth-composition-bar"><SignedAmountBar value={row.signed} values={values} /></dd> : null}
      </div>)}
    </dl>
    {comparable ? <p className="section-footnote">Escala común con origen en cero; los pasivos se representan restando.</p> : null}
  </>;
}
