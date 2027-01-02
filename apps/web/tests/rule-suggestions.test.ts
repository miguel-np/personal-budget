import { expect, test } from 'vitest';
import { ruleSuggestions } from '../src/rule-suggestions.js';

test('suggestions count distinct rows and omit conflicts, splits and transfers', () => {
  const first = { id: 'a', imported_payee: 'Café', account: 'bank', date: '2026-01-01', amount: -200, category: 'food' };
  const second = { ...first, id: 'b', imported_payee: 'CAFÉ' };
  const categories = [{ id: 'food', name: 'Comida' }];
  expect(ruleSuggestions([first, first], categories)).toEqual([]);
  expect(ruleSuggestions([first, second], categories)).toEqual([{ name: 'Café', category: categories[0], count: 2 }]);
  for (const change of [{ category: 'other' }, { transfer_id: 'pair' }, { is_split_child: true }]) {
    expect(ruleSuggestions([first, second, { ...first, id: 'c', ...change }], categories)).toEqual([]);
  }
});
