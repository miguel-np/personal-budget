type JsonSchema = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function typeMatches(value: unknown, type: string): boolean {
  if (type === 'null') return value === null;
  if (type === 'object') return isRecord(value);
  if (type === 'array') return Array.isArray(value);
  if (type === 'integer') return typeof value === 'number' && Number.isSafeInteger(value);
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (type === 'string') return typeof value === 'string';
  if (type === 'boolean') return typeof value === 'boolean';
  return false;
}

function allowedTypes(schema: JsonSchema): readonly string[] | undefined {
  const value = schema.type;
  if (typeof value === 'string') return [value];
  if (Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === 'string')) {
    return value as string[];
  }
  return undefined;
}

function enumMatches(value: unknown, schema: JsonSchema): boolean {
  if (!Array.isArray(schema.enum)) return true;
  if (schema.enum.length > 100) return false;
  const serialized = JSON.stringify(value);
  return schema.enum.some((candidate) => JSON.stringify(candidate) === serialized);
}

function stringMatches(value: string, schema: JsonSchema): boolean {
  const maximum = schema.maxLength;
  const minimum = schema.minLength;
  return (maximum === undefined || (Number.isSafeInteger(maximum) && value.length <= Number(maximum))) &&
    (minimum === undefined || (Number.isSafeInteger(minimum) && value.length >= Number(minimum)));
}

function numberMatches(value: number, schema: JsonSchema): boolean {
  const minimum = schema.minimum;
  const maximum = schema.maximum;
  return (minimum === undefined || (typeof minimum === 'number' && value >= minimum)) &&
    (maximum === undefined || (typeof maximum === 'number' && value <= maximum));
}

function arrayMatches(value: readonly unknown[], schema: JsonSchema, depth: number): boolean {
  const maximum = schema.maxItems;
  const minimum = schema.minItems;
  if (value.length > 100 ||
      (maximum !== undefined && (!Number.isSafeInteger(maximum) || value.length > Number(maximum))) ||
      (minimum !== undefined && (!Number.isSafeInteger(minimum) || value.length < Number(minimum)))) return false;
  if (schema.items === undefined) return true;
  if (!isRecord(schema.items)) return false;
  return value.every((item) => matchesSchema(item, schema.items as JsonSchema, depth + 1));
}

function objectMatches(value: Record<string, unknown>, schema: JsonSchema, depth: number): boolean {
  const properties = schema.properties === undefined ? {} : schema.properties;
  if (!isRecord(properties) || Object.keys(properties).length > 100 || Object.keys(value).length > 100) return false;
  const required = schema.required === undefined ? [] : schema.required;
  if (!Array.isArray(required) || required.some((item) => typeof item !== 'string')) return false;
  if (required.some((key) => !Object.hasOwn(value, key))) return false;
  if (schema.additionalProperties === false && Object.keys(value).some((key) => !Object.hasOwn(properties, key))) return false;
  return Object.entries(value).every(([key, item]) => {
    const childSchema = properties[key];
    return childSchema === undefined
      ? schema.additionalProperties !== false
      : isRecord(childSchema) && matchesSchema(item, childSchema, depth + 1);
  });
}

function matchesSchema(value: unknown, schema: JsonSchema, depth: number): boolean {
  if (depth > 12 || !enumMatches(value, schema)) return false;
  const types = allowedTypes(schema);
  if (types && !types.some((type) => typeMatches(value, type))) return false;
  if (typeof value === 'string') return stringMatches(value, schema);
  if (typeof value === 'number') return numberMatches(value, schema);
  if (Array.isArray(value)) return arrayMatches(value, schema, depth);
  if (isRecord(value)) return objectMatches(value, schema, depth);
  return true;
}

/** Validates only a bounded, deliberate JSON Schema subset used by provider calls. */
export function assertJsonValueMatchesSchema(value: unknown, schema: JsonSchema): void {
  if (!isRecord(schema) || JSON.stringify(schema).length > 16_384 ||
      !matchesSchema(value, schema, 0)) {
    throw new Error('The model response does not match the requested JSON schema.');
  }
}

export function assertValidProviderTools(
  tools: readonly { readonly name: string; readonly description: string; readonly parameters: JsonSchema }[],
): void {
  if (tools.length === 0 || tools.length > 16) throw new Error('The tool definition set is invalid.');
  const names = new Set<string>();
  for (const tool of tools) {
    if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(tool.name) ||
        tool.description.trim().length === 0 || tool.description.length > 500 ||
        !isRecord(tool.parameters) || JSON.stringify(tool.parameters).length > 16_384 ||
        names.has(tool.name)) {
      throw new Error('A tool definition is invalid.');
    }
    names.add(tool.name);
  }
}
