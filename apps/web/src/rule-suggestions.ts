import type { MovementTransaction } from './movement-data.js';

export function ruleSuggestions(rows: readonly MovementTransaction[], categories: readonly { id: string; name: string }[]) {
  const groups = new Map<string, { name: string; category: string; ids: Set<string>; conflict: boolean }>();
  for (const row of rows) {
    const name = row.imported_payee?.trim();
    if (!name || name.length > 100 || /[\p{Cc}\p{Cf}]/u.test(name)) continue;
    const key = name.toLowerCase();
    const group = groups.get(key) ?? { name, category: '', ids: new Set<string>(), conflict: false };
    groups.set(key, group);
    if (row.transfer_id || row.is_parent || row.is_child || row.is_split_child || row.parent_id ||
        row.parent_transaction_id || row.subtransactions?.length || (row.category && group.category && row.category !== group.category)) {
      group.conflict = true;
    } else if (row.category) {
      group.category = row.category;
      group.ids.add(row.id);
    }
  }
  return [...groups.values()].flatMap(group => {
    const category = categories.find(item => item.id === group.category);
    if (!category || group.conflict || group.ids.size < 2) return [];
    return [{ name: group.name, category, count: group.ids.size }];
  }).sort((a, b) => b.count - a.count);
}
