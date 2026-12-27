import type { MovementCategory } from './movement-types.js';

type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type Preference = { categoryIds: readonly string[]; unavailable: boolean };

const validBudgetKey = (key: string) => /^[a-f0-9]{64}$/u.test(key);
const storageKey = (key: string) => 'personal-budget:manual-category-preference:v1:' + key;
const validCategoryIds = (ids: unknown): ids is string[] =>
  Array.isArray(ids) && ids.length <= 10_000 &&
  ids.every(id => typeof id === 'string' && id.length > 0 && id.length <= 256 && id.trim() === id) &&
  new Set(ids).size === ids.length;

/** Only an explicit local choice is stored; missing or unreadable preferences mean all categories. */
export function readManualCategoryPreference(budgetKey: string, storage: () => PreferenceStorage): Preference {
  try {
    if (!validBudgetKey(budgetKey)) throw new Error();
    const raw = storage().getItem(storageKey(budgetKey));
    if (raw === null) return { categoryIds: [], unavailable: false };
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error();
    const preference = value as { version?: unknown; categoryIds?: unknown };
    if (preference.version !== 1 || Object.keys(preference).length !== 2 || !validCategoryIds(preference.categoryIds)) throw new Error();
    return { categoryIds: preference.categoryIds, unavailable: false };
  } catch {
    return { categoryIds: [], unavailable: true };
  }
}

export function saveManualCategoryPreference(budgetKey: string, categoryIds: readonly string[], storage: () => PreferenceStorage): boolean {
  try {
    if (!validBudgetKey(budgetKey) || !validCategoryIds(categoryIds)) return false;
    const target = storage(), key = storageKey(budgetKey);
    if (categoryIds.length === 0) target.removeItem(key);
    else target.setItem(key, JSON.stringify({ version: 1, categoryIds }));
    return true;
  } catch {
    return false;
  }
}

/** Keep the catalog order and the actual draft selection; never apply this view preference elsewhere. */
export function manualCategoryChoices(categories: readonly MovementCategory[], frequentIds: readonly string[], selectedId: string, showAll: boolean) {
  const preferred = new Set(frequentIds);
  const frequentCount = categories.filter(category => preferred.has(category.id)).length;
  const canShorten = frequentCount > 0 && frequentCount < categories.length;
  const options = canShorten && !showAll
    ? categories.filter(category => preferred.has(category.id) || category.id === selectedId)
    : categories;
  return { options, frequentCount, canShorten };
}
