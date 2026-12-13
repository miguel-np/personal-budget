import { describe, expect, it } from 'vitest';
import { assertJsonValueMatchesSchema, assertValidProviderTools } from '../src/provider-schema.js';

describe('provider schema guards', () => {
  it('validates bounded nested output values', () => {
    expect(() => assertJsonValueMatchesSchema({ suggestions: [{ reference: 'c1', categoryId: null }] }, {
      type: 'object',
      properties: {
        suggestions: {
          type: 'array',
          maxItems: 2,
          items: {
            type: 'object',
            properties: {
              reference: { type: 'string', minLength: 2, maxLength: 8 },
              categoryId: { type: ['string', 'null'], maxLength: 128 },
            },
            required: ['reference', 'categoryId'],
            additionalProperties: false,
          },
        },
      },
      required: ['suggestions'],
      additionalProperties: false,
    })).not.toThrow();
  });

  it('rejects missing required fields, extra properties and out-of-range values', () => {
    const schema = {
      type: 'object',
      properties: { count: { type: 'integer', minimum: 0, maximum: 10 } },
      required: ['count'],
      additionalProperties: false,
    };
    expect(() => assertJsonValueMatchesSchema({}, schema)).toThrow();
    expect(() => assertJsonValueMatchesSchema({ count: 11 }, schema)).toThrow();
    expect(() => assertJsonValueMatchesSchema({ count: 1, extra: true }, schema)).toThrow();
  });

  it('rejects malformed or duplicate provider tool definitions', () => {
    expect(() => assertValidProviderTools([])).toThrow();
    expect(() => assertValidProviderTools([
      { name: 'lookup', description: 'Synthetic lookup', parameters: { type: 'object' } },
      { name: 'lookup', description: 'Duplicate', parameters: { type: 'object' } },
    ])).toThrow();
    expect(() => assertValidProviderTools([
      { name: 'lookup;drop', description: 'Invalid name', parameters: { type: 'object' } },
    ])).toThrow();
  });
});
