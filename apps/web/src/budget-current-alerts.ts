import type { AlertsData } from './BudgetAlertsPanel.js';
import { verifiedBudgetObservation } from './budget-net-evidence.js';

type AlertCategory = AlertsData['categories'][number];
export function currentAlertCategories(data: AlertsData): AlertCategory[] {
  return data.categories.filter(category => category && typeof category.categoryId === 'string' && category.categoryId.length > 0 && typeof category.categoryName === 'string' && category.categoryName.trim().length > 0 && !category.hidden && category.isIncome !== true);
}

export function verifiedCurrentAlerts(data: AlertsData | null, currency: string): AlertsData['alerts'] {
  if (!data || data.currency !== currency) return [];
  const visible = currentAlertCategories(data);
  const categories = new Map(visible.map(category => [category.categoryId, category]));
  const allCategoryIds = new Set(data.categories.map(category => category?.categoryId));
  const rules = new Map(data.rules.filter(rule => rule && typeof rule.id === 'string').map(rule => [rule.id, rule]));
  if (allCategoryIds.size !== data.categories.length || categories.size !== visible.length || rules.size !== data.rules.length) return [];
  const eventIds = new Set(data.alerts.map(alert => alert?.eventId));
  if (eventIds.size !== data.alerts.length) return [];
  return data.alerts.filter(alert => {
    if (!alert || typeof alert.eventId !== 'string' || !alert.eventId || typeof alert.ruleId !== 'string' || typeof alert.categoryId !== 'string' || alert.status !== 'active' || alert.month !== data.month || alert.currency !== currency) return false;
    const category = categories.get(alert.categoryId);
    const rule = rules.get(alert.ruleId);
    if (!category || category.hidden !== false || !rule || rule.enabled !== true || rule.categoryId !== alert.categoryId || rule.metric !== alert.metric || rule.threshold !== alert.threshold || category.categoryName !== alert.categoryName) return false;
    const observed = verifiedBudgetObservation(rule, category);
    return observed !== null && observed === alert.observedValue;
  });
}
