import { describe, expect, it } from 'vitest';
import { readManualCategoryPreference, saveManualCategoryPreference, manualCategoryChoices } from '../src/manual-category-preference.js';

const keyA = 'a'.repeat(64);
const keyB = 'b'.repeat(64);
const categories = [
  { id: 'food', name: 'Alimentación', isIncome: false },
  { id: 'transport', name: 'Transporte', isIncome: false },
  { id: 'income', name: 'Nómina', isIncome: true },
];
function memoryStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

describe('manual category preference is an explicit budget-local browser choice', () => {
  it('starts with all categories and never infers frequent use', () => {
    const storage = () => memoryStorage();
    expect(readManualCategoryPreference(keyA, storage)).toEqual({ categoryIds: [], unavailable: false });
    expect(manualCategoryChoices(categories, [], '', false)).toEqual({ options: categories, frequentCount: 0, canShorten: false });
  });

  it('persists exactly the chosen IDs for one budget and can restore the full list', () => {
    const memory = memoryStorage(), storage = () => memory;
    expect(saveManualCategoryPreference(keyA, ['transport', 'food'], storage)).toBe(true);
    expect(readManualCategoryPreference(keyA, storage)).toEqual({ categoryIds: ['transport', 'food'], unavailable: false });
    expect(readManualCategoryPreference(keyB, storage)).toEqual({ categoryIds: [], unavailable: false });
    expect([...memory.values.values()].join('')).not.toContain('Alimentación');
    expect(saveManualCategoryPreference(keyA, [], storage)).toBe(true);
    expect(readManualCategoryPreference(keyA, storage)).toEqual({ categoryIds: [], unavailable: false });
    expect(memory.values.size).toBe(0);
    expect(saveManualCategoryPreference(keyA, ['food', 'food'], storage)).toBe(false);
    expect(memory.values.size).toBe(0);
  });

  it('fails open on invalid, malformed or inaccessible storage without writing anything', () => {
    const memory = memoryStorage(), storage = () => memory;
    expect(saveManualCategoryPreference(keyA, ['food'], storage)).toBe(true);
    const storedKey = [...memory.values.keys()][0]!;
    for (const raw of ['{', '{"version":2,"categoryIds":["food"]}', '{"version":1,"categoryIds":["food","food"]}', '{"version":1,"categoryIds":[5]}']) {
      memory.values.set(storedKey, raw);
      expect(readManualCategoryPreference(keyA, storage)).toEqual({ categoryIds: [], unavailable: true });
      expect(memory.values.get(storedKey)).toBe(raw);
    }
    const blocked = () => { throw new Error('denied'); };
    expect(readManualCategoryPreference(keyA, blocked)).toEqual({ categoryIds: [], unavailable: true });
    expect(saveManualCategoryPreference(keyA, ['food'], blocked)).toBe(false);
    expect(readManualCategoryPreference('not-a-budget', storage)).toEqual({ categoryIds: [], unavailable: true });
    expect(saveManualCategoryPreference('not-a-budget', ['food'], storage)).toBe(false);
    const readOnly = () => ({ ...memory, setItem: () => { throw new Error('full'); }, removeItem: () => { throw new Error('blocked'); } });
    expect(saveManualCategoryPreference(keyA, ['food'], readOnly)).toBe(false);
    expect(saveManualCategoryPreference(keyA, [], readOnly)).toBe(false);
  });

  it('does not silently replace a current selection and preserves ordering, full access and removed choices', () => {
    expect(manualCategoryChoices(categories, ['transport', 'food'], 'income', false)).toEqual({ options: categories, frequentCount: 2, canShorten: true });
    expect(manualCategoryChoices(categories, ['transport'], 'food', false)).toEqual({ options: categories.slice(0, 2), frequentCount: 1, canShorten: true });
    expect(manualCategoryChoices(categories, ['transport'], '', true)).toEqual({ options: categories, frequentCount: 1, canShorten: true });
    expect(manualCategoryChoices(categories, ['removed'], '', false)).toEqual({ options: categories, frequentCount: 0, canShorten: false });
    expect(manualCategoryChoices(categories, categories.map(item => item.id), '', false)).toEqual({ options: categories, frequentCount: 3, canShorten: false });
  });
});
