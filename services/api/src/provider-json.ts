import type { ProviderJsonSchema, ProviderToolDefinition } from './ai-provider.js';

const MAX_SCHEMA_BYTES = 8_192;
const MAX_TOOL_COUNT = 3;
const MAX_TOOL_ARGUMENT_BYTES = 8_192;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function schemaTypeMatches(value: unknown, type: unknown): boolean {
  const types = Array.isArray(type) ? type : [type];
  return types.some((candidate) => {
    if (candidate === 'null') return value === null;
    if (candidate === 'object') return isRecord(value);
    if (candidate === 'array') return Array.isArray(value);
    if (candidate === 'string') return typeof value === 'string';
    if (candidate === 'number') return typeof value === 'number' && Number.isFinite(value);
    if (candidate === 'integer') return typeof value === 'number' && Number.isSafeInteger(value);
    if (candidate === 'boolean') return typeof value === 'boolean';
    return false;
  });
}

function schemaIsSafe(schema: unknown, depth = 0): schema is Record<string, unknown> {
  if (!isRecord(schema) || depth > 12) return false;
  const type = schema.type;
  const types = Array.isArray(type) ? type : [type];
  if (types.length === 0 || types.length > 4 ||
      types.some((item) => !['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'].includes(String(item)))) return false;
  if (schema.enum !== undefined && (!Array.isArray(schema.enum) || schema.enum.length > 100)) return false;
  if (schema.type === 'object') {
    if (!isRecord(schema.properties) || schema.additionalProperties !== false) return false;
    const required = schema.required;
    if (!Array.isArray(required) || required.some((item) => typeof item !== 'string' || !(item in schema.properties!))) return false;
    for (const child of Object.values(schema.properties)) if (!schemaIsSafe(child, depth + 1)) return false;
  }
  if (schema.type === 'array' && schema.items !== undefined && !schemaIsSafe(schema.items, depth + 1)) return false;
  return true;
}

export function assertSafeJsonSchema(schema: ProviderJsonSchema): void {
  let serialized: string;
  try { serialized = JSON.stringify(schema); } catch { throw new Error('Invalid provider JSON schema.'); }
  if (byteLength(serialized) > MAX_SCHEMA_BYTES || !schemaIsSafe(schema)) throw new Error('Invalid provider JSON schema.');
}

function validateValue(value: unknown, schema: Record<string, unknown>, depth = 0): boolean {
  if (depth > 12 || !schemaTypeMatches(value, schema.type)) return false;
  if (Array.isArray(schema.enum) && !schema.enum.some((candidate) => JSON.stringify(candidate) === JSON.stringify(value))) return false;
  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) return false;
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) return false;
  }
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) return false;
    if (typeof schema.maximum === 'number' && value > schema.maximum) return false;
  }
  if (Array.isArray(value)) {
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) return false;
    if (isRecord(schema.items) && !value.every((item) => validateValue(item, schema.items as Record<string, unknown>, depth + 1))) return false;
  }
  if (isRecord(value)) {
    const properties = schema.properties as Record<string, Record<string, unknown>>;
    const required = schema.required as string[];
    if (required.some((key) => !(key in value))) return false;
    if (schema.additionalProperties === false && Object.keys(value).some((key) => !(key in properties))) return false;
    for (const [key, child] of Object.entries(properties)) {
      if (key in value && !validateValue(value[key], child, depth + 1)) return false;
    }
  }
  return true;
}

export function assertJsonValueMatchesSchema(value: unknown, schema: ProviderJsonSchema): void {
  assertSafeJsonSchema(schema);
  if (!validateValue(value, schema)) throw new Error('Provider output did not match its JSON schema.');
}

export function validateToolDefinitions(tools: readonly ProviderToolDefinition[]): void {
  if (tools.length === 0 || tools.length > MAX_TOOL_COUNT) throw new Error('Invalid provider tool set.');
  const names = new Set<string>();
  for (const tool of tools) {
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(tool.name) || names.has(tool.name) ||
        tool.description.trim().length === 0 || tool.description.length > 512) {
      throw new Error('Invalid provider tool definition.');
    }
    names.add(tool.name);
    assertSafeJsonSchema(tool.parameters);
    const properties = tool.parameters.properties as Record<string, unknown>;
    const required = tool.parameters.required as string[];
    if (tool.parameters.type !== 'object' || Object.keys(properties).some((key) => !required.includes(key)) ||
        required.some((key) => !(key in properties))) {
      throw new Error('Tool schemas must be strict objects with every property required.');
    }
  }
}

export function parseBoundedToolArguments(serialized: string, schema: ProviderJsonSchema): unknown {
  if (byteLength(serialized) > MAX_TOOL_ARGUMENT_BYTES) throw new Error('Provider tool arguments exceed the configured budget.');
  const value: unknown = JSON.parse(serialized);
  assertJsonValueMatchesSchema(value, schema);
  return value;
}

export function schemaNameIsValid(value: string): boolean {
  return /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value);
}
