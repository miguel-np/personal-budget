import type { AlertsData } from './BudgetAlertsPanel.js';
import type { BudgetCategory } from './BudgetLedger.js';

function sameRead(current: BudgetCategory | undefined, evaluated: AlertsData['categories'][number] | undefined): boolean {
  if (!current || !evaluated || current.hidden || current.isIncome || evaluated.hidden) return false;
  if (current.state !== 'budgeted' || evaluated.state !== current.state) return false;
  if (current.budgetedMinor === null || current.budgetedMinor <= 0 || !Number.isSafeInteger(current.budgetedMinor)) return false;
  if (!Number.isSafeInteger(current.spentMinor) || !Number.isSafeInteger(current.availableMinor)) return false;
  return current.budgetedMinor === evaluated.budgetedMinor &&
    current.spentMinor === evaluated.spentMinor &&
    current.availableMinor === evaluated.availableMinor;
}

function activePercentageWarning(alert: AlertsData['alerts'][number], data: AlertsData): boolean {
  if (alert.metric !== 'percent_used' || alert.status !== 'active' || alert.month !== data.month || alert.currency !== data.currency) return false;
  if (!Number.isSafeInteger(alert.threshold) || alert.threshold < 1 || alert.threshold > 500) return false;
  if (!Number.isSafeInteger(alert.observedValue) || alert.observedValue < alert.threshold) return false;
  return data.rules.some((rule) => rule.enabled === true && rule.id === alert.ruleId &&
    rule.categoryId === alert.categoryId && rule.metric === alert.metric && rule.threshold === alert.threshold);
}

function currentWarnings(data: AlertsData, categories: readonly BudgetCategory[]) {
  const currentById = new Map(categories.map((category) => [category.categoryId, category]));
  const evaluatedById = new Map(data.categories.map((category) => [category.categoryId, category]));
  if (currentById.size !== categories.length || evaluatedById.size !== data.categories.length) return [];
  const seen = new Set<string>();
  return data.alerts.flatMap((alert) => {
    const current = currentById.get(alert.categoryId);
    if (!current || seen.has(alert.categoryId) || !activePercentageWarning(alert, data)) return [];
    if (!sameRead(current, evaluatedById.get(alert.categoryId))) return [];
    if (current.percentUsed === null || !Number.isFinite(current.percentUsed) || Math.round(current.percentUsed) !== alert.observedValue) return [];
    seen.add(alert.categoryId);
    return [{ ...alert, categoryName: current.categoryName }];
  });
}

export function BudgetEarlyWarnings({ data, categories, month, currency, onCategory }: {
  data: AlertsData | null; categories: readonly BudgetCategory[]; month: string; currency: string;
  onCategory: (id: string) => void;
}) {
  if (!data || data.month !== month || data.currency !== currency) return null;
  const warnings = currentWarnings(data, categories);
  if (!warnings.length) return null;
  const percentage = (value: number) => new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1 }).format(value) + ' %';
  return (
    <section className="panel budget-early-warnings" aria-labelledby="budget-early-warnings-heading">
      <h3 id="budget-early-warnings-heading">Avisos tempranos</h3>
      <p>Consumo de lo asignado según tus reglas activas. No indica por sí solo un saldo negativo: puede haber arrastres.</p>
      <ul>
        {warnings.slice(0, 3).map((warning) => (
          <li key={warning.eventId}>
            <div><strong>{warning.categoryName}</strong>
              <span>Consumido: {percentage(warning.observedValue)} · Umbral configurado: {percentage(warning.threshold)}</span></div>
            <button type="button" className="button secondary" onClick={() => onCategory(warning.categoryId)}
              aria-label={'Ver categoría ' + warning.categoryName}>Ver categoría</button>
          </li>
        ))}
      </ul>
      {warnings.length > 3 ? <p>Mostramos 3 de {warnings.length} avisos de consumo. Todos tus avisos están en Alertas presupuestarias locales.</p> : null}
    </section>
  );
}
