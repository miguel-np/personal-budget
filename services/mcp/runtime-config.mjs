const configuredTimeout = process.env.PERSONAL_BUDGET_MCP_API_TIMEOUT_MS;
const parsedTimeout = configuredTimeout === undefined ? 5000 : Number(configuredTimeout);
export function isValidMcpTimeout(value) {
 return Number.isInteger(value) && value >= 100 && value <= 30000;
}
export function isLoopbackApiUrl(value) {
 try {
  const url = new URL(value);
  return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname)
   && ['http:', 'https:'].includes(url.protocol)
   && !url.username
   && !url.password;
 } catch {
  return false;
 }
}
export const timeoutValid = isValidMcpTimeout(parsedTimeout);
const configuredBase = process.env.PERSONAL_BUDGET_API_URL || 'http://127.0.0.1:3000';
export const baseValid = isLoopbackApiUrl(configuredBase);
export const TIMEOUT = timeoutValid ? parsedTimeout : 5000;
export const base = baseValid ? configuredBase : 'http://127.0.0.1:3000';

/**
 * Parse a comma-separated, exact allowlist for financial MCP tools.
 * An absent or empty value is deny-by-default. Unknown/duplicate entries and
 * wildcards are configuration errors so newly added tools are never granted
 * implicitly.
 */
export function parseMcpAllowedTools(value, knownToolNames) {
 if (value === undefined || (typeof value === 'string' && value.trim() === '')) {
  return { valid: true, allowedTools: [] };
 }
 if (typeof value !== 'string') return { valid: false, allowedTools: [] };

 const names = value.split(',').map((name) => name.trim());
 if (
  names.some((name) => name.length === 0 || name === '*') ||
  new Set(names).size !== names.length ||
  names.some((name) => !knownToolNames.includes(name))
 ) {
  return { valid: false, allowedTools: [] };
 }
 return { valid: true, allowedTools: names };
}
