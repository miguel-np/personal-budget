import type { AiTaskId } from './ai-provider-tasks.js';

export type DataClassification = 'public' | 'synthetic' | 'personal' | 'financial' | 'restricted';
export type ContentTrust = 'trusted' | 'untrusted';
export type PrivacyDestination = 'local' | 'remote';
export type PrivacySource =
  | 'user-input'
  | 'finance-core'
  | 'actual-budget'
  | 'project-state'
  | 'document-metadata'
  | 'document-extraction'
  | 'ocr-extraction'
  | 'external-result'
  | 'configuration'
  | 'backend-derived'
  | 'backend-instructions'
  | 'unknown';

export interface PrivacySegment {
  readonly content: string;
  /** Missing or unknown classifications are treated as personal. */
  readonly classification?: DataClassification;
  /** Trust is independent from confidentiality and must survive transformations. */
  readonly trust: ContentTrust;
  readonly source: PrivacySource;
  readonly purpose?: string;
  readonly task?: AiTaskId;
  readonly derivedFrom?: readonly PrivacySource[];
}

export interface PrivacyPolicyRequest {
  readonly destination: PrivacyDestination;
  readonly purpose: string;
  readonly segments: readonly PrivacySegment[];
}

export type PrivacyBlockReason =
  | 'invalid_context'
  | 'context_too_large'
  | 'restricted_content'
  | 'remote_private_data'
  | 'sensitive_pattern_detected'
  | 'explicit_authorization_required';

export interface PrivacyPolicyDecision {
  readonly allowed: boolean;
  readonly reasons: readonly PrivacyBlockReason[];
  readonly segmentCount: number;
  readonly untrustedSegmentCount: number;
}

const MAX_SEGMENTS = 64;
const MAX_CONTEXT_CHARS = 32_000;

const SECRET_PATTERNS: readonly RegExp[] = [
  /\b(?:api[ _-]?key|password|passwd|contraseña|token|secret|clave[ _-]?api)["']?\s*[:=]\s*["']?[^\s"']+/i,
  /\b(?:bearer|basic)\s+[A-Za-z0-9._~+/-]{12,}={0,2}/i,
  /\bhttps?:\/\/[^\s/:]+:[^\s/]+@/i,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/i,
  /\b[A-Z0-9_]*(?:API[_-]?KEY|ACCESS[_-]?TOKEN|REFRESH[_-]?TOKEN|CLIENT[_-]?SECRET|SERVER[_-]?PASSWORD|ACTUAL[_-]?SERVER[_-]?PASSWORD)\b\s*[:=]\s*["']?[^\s"']{8,}/i,
  /\b(?:authorization)\s*[:=]\s*bearer\s+[A-Za-z0-9._~+/-]{8,}/i,
  /\b(?:password|passwd)\s*[:=]\s*["']?[^\s"']{8,}/i,
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}\b/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
];

function normalizeDigits(value: string): string {
  return value.replace(/\s+/g, '').toUpperCase();
}

function hasValidIban(value: string): boolean {
  const iban = normalizeDigits(value);
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const character of rearranged) {
    const digits = character >= 'A' && character <= 'Z'
      ? String(character.charCodeAt(0) - 55)
      : character;
    for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

function hasValidSpanishIdentity(value: string): boolean {
  const normalized = value.toUpperCase();
  const match = /\b([0-9]{8}|[XYZ][0-9]{7})[ -]?([A-Z])\b/.exec(normalized);
  if (!match) return false;
  const numeric = match[1]!.replace(/^X/, '0').replace(/^Y/, '1').replace(/^Z/, '2');
  const letters = 'TRWAGMYFPDXBNJZSQVHLCKE';
  return letters[Number(numeric) % 23] === match[2];
}

function hasLuhnValidCard(value: string): boolean {
  const digits = value.replace(/[ -]/g, '');
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  let doubleDigit = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let digit = Number(digits[index]);
    if (doubleDigit) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    doubleDigit = !doubleDigit;
  }
  return sum % 10 === 0;
}

function containsPersonalIdentifier(value: string): boolean {
  if (/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(value)) return true;
  if (/(?:^|\b)(?:ES)?\d{2}(?:[ ]?[A-Z0-9]){15,30}\b/i.test(value) && hasValidIban(
    /(?:^|\b)((?:[A-Z]{2}\s?\d{2})(?:\s?[A-Z0-9]){11,30})\b/i.exec(value)?.[1] ?? '',
  )) return true;
  if (hasValidSpanishIdentity(value)) return true;
  if (/(?:\+34[ .-]?)?[6789](?:[ .-]?\d){8}\b/.test(value)) return true;
  const cardCandidate = /\b(?:\d[ -]?){13,19}\b/g;
  for (const match of value.matchAll(cardCandidate)) {
    if (hasLuhnValidCard(match[0])) return true;
  }
  return false;
}

function hasPrivateFinanceDisclosure(value: string): boolean {
  const financeTerm = /\b(?:mi|mis|nuestro|nuestra|nuestros|nuestras|my|our)\s+(?:ingresos?|sueldos?|salarios?|n[oó]minas?|gastos?|deudas?|pr[eé]stamos?|hipotecas?|cuotas?|saldo|patrimonio|ahorros?|cuentas?|presupuesto|income|earnings?|paychecks?|expenses?|debts?|loans?|mortgages?|instalments?|balance|assets?|savings?|accounts?|salary|budget)\b/i;
  const firstPersonFinancialStatement = /\b(?:tengo|tenemos|debo|debemos|gano|ganamos|cobro|cobramos|pago|pagamos|me han cobrado|mi banco|mi cuenta|i earn|i make|i owe|i spent|i paid|i have|my bank|my account|we earn|we make|we owe|we spent|we paid|we have)\b/i;
  const numericAmount = /\b\d[\d.,]*\b/;
  const currencyAmount = /(?:\b\d[\d.,]*\s?(?:€|\b(?:eur|usd|gbp)\b)|(?:€|\$|£)\s?\d[\d.,]*)/i;
  return financeTerm.test(value) || (firstPersonFinancialStatement.test(value) && (numericAmount.test(value) || currencyAmount.test(value)));
}

export function detectedSensitivePattern(value: string): boolean {
  return SECRET_PATTERNS.some((pattern) => pattern.test(value)) ||
    containsPersonalIdentifier(value) || hasPrivateFinanceDisclosure(value);
}

const VALID_SOURCES = new Set<string>([
  'user-input', 'finance-core', 'actual-budget', 'project-state',
  'document-metadata', 'document-extraction', 'ocr-extraction', 'external-result',
  'configuration', 'backend-derived', 'backend-instructions', 'unknown',
]);
const VALID_CLASSIFICATIONS = new Set<string>(['public', 'synthetic', 'personal', 'financial', 'restricted']);
const REMOTE_RESTRICTED_SOURCES = new Set<string>([
  'finance-core', 'actual-budget', 'project-state', 'document-metadata',
  'document-extraction', 'ocr-extraction', 'external-result', 'configuration', 'unknown',
]);

interface ValidatedPrivacyRequest {
  readonly destination: PrivacyDestination;
  readonly segments: readonly PrivacySegment[];
}

function isValidOptionalPurpose(value: unknown): boolean {
  return value === undefined ||
    (typeof value === 'string' && value.trim().length > 0 && value.length <= 120);
}

function isValidOptionalLineage(value: unknown): boolean {
  return value === undefined || (
    Array.isArray(value) &&
    value.length <= MAX_SEGMENTS &&
    value.every((source) => typeof source === 'string' && VALID_SOURCES.has(source))
  );
}

function hasRequiredLineage(source: unknown, lineage: unknown): boolean {
  return source !== 'backend-derived' || (Array.isArray(lineage) && lineage.length > 0);
}

function isPrivacySegment(value: unknown): value is PrivacySegment {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const segment = value as Record<string, unknown>;
  return typeof segment.content === 'string' &&
    (segment.classification === undefined || typeof segment.classification === 'string') &&
    (segment.trust === 'trusted' || segment.trust === 'untrusted') &&
    typeof segment.source === 'string' && VALID_SOURCES.has(segment.source) &&
    isValidOptionalPurpose(segment.purpose) &&
    isValidOptionalLineage(segment.derivedFrom) &&
    hasRequiredLineage(segment.source, segment.derivedFrom);
}

function validatePrivacyRequest(candidate: unknown): ValidatedPrivacyRequest | undefined {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return undefined;
  const input = candidate as Record<string, unknown>;
  if ((input.destination !== 'local' && input.destination !== 'remote') ||
      typeof input.purpose !== 'string' || input.purpose.trim().length === 0 || input.purpose.length > 120 ||
      !Array.isArray(input.segments) || input.segments.length === 0 || input.segments.length > MAX_SEGMENTS) {
    return undefined;
  }
  if (!input.segments.every(isPrivacySegment)) return undefined;
  if (input.segments.some((segment) => {
    const purpose = (segment as unknown as Record<string, unknown>).purpose;
    return purpose !== undefined && purpose !== input.purpose;
  })) return undefined;
  return { destination: input.destination, segments: input.segments };
}

const UNTRUSTED_SOURCES = new Set<PrivacySource>([
  'user-input', 'document-metadata', 'document-extraction', 'ocr-extraction', 'external-result', 'unknown',
]);

export function effectiveTrust(segment: Pick<PrivacySegment, 'source' | 'derivedFrom' | 'trust'>): ContentTrust {
  return segment.trust === 'trusted' && !UNTRUSTED_SOURCES.has(segment.source) &&
    !segment.derivedFrom?.some(source => UNTRUSTED_SOURCES.has(source)) ? 'trusted' : 'untrusted';
}

function effectiveClassification(segment: PrivacySegment): DataClassification {
  return VALID_CLASSIFICATIONS.has(segment.classification ?? '')
    ? segment.classification!
    : 'personal';
}

function evaluatePrivacySegment(
  segment: PrivacySegment,
  destination: PrivacyDestination,
  reasons: Set<PrivacyBlockReason>,
  reviewed = false,
): void {
  if (segment.classification === 'restricted' || SECRET_PATTERNS.some((pattern) => pattern.test(segment.content))) {
    reasons.add('restricted_content');
  }
  if (reviewed) return;
  const classification = effectiveClassification(segment);
  if (destination === 'remote' && (
    REMOTE_RESTRICTED_SOURCES.has(segment.source) ||
    (segment.derivedFrom ?? []).some((source) => REMOTE_RESTRICTED_SOURCES.has(source)) ||
    (classification !== 'public' && classification !== 'synthetic')
  )) {
    reasons.add('remote_private_data');
  }
  if (destination === 'remote' && detectedSensitivePattern(segment.content)) {
    reasons.add('sensitive_pattern_detected');
  }
}

/**
 * Evaluates data before it crosses a provider/service boundary.
 * This module does not anonymize or transform content. It enforces provenance
 * labels and blocks high-confidence secret/identifier patterns as defence in depth.
 */
export function evaluatePrivacyPolicy(request: PrivacyPolicyRequest): PrivacyPolicyDecision {
  return evaluate(request, false);
}

function evaluate(request: PrivacyPolicyRequest, reviewed: boolean): PrivacyPolicyDecision {
  const validated = validatePrivacyRequest(request);
  if (!validated) {
    return { allowed: false, reasons: ['invalid_context'], segmentCount: 0, untrustedSegmentCount: 0 };
  }

  const reasons = new Set<PrivacyBlockReason>();
  let totalChars = 0;
  let untrustedSegmentCount = 0;
  for (const segment of validated.segments) {
    totalChars += segment.content.length;
    if (effectiveTrust(segment) === 'untrusted') untrustedSegmentCount += 1;
    evaluatePrivacySegment(segment, validated.destination, reasons, reviewed && segment === validated.segments[0]);
  }
  if (totalChars > MAX_CONTEXT_CHARS) reasons.add('context_too_large');
  return {
    allowed: reasons.size === 0,
    reasons: [...reasons],
    segmentCount: validated.segments.length,
    untrustedSegmentCount,
  };
}

export class PrivacyPolicyViolationError extends Error {
  public readonly reasons: readonly PrivacyBlockReason[];

  public constructor(reasons: readonly PrivacyBlockReason[]) {
    super('The requested AI context is blocked by the local privacy policy.');
    this.name = 'PrivacyPolicyViolationError';
    this.reasons = [...reasons];
  }
}

export function assertPrivacyPolicyAllows(request: PrivacyPolicyRequest, reviewed = false): PrivacyPolicyDecision {
  const decision = evaluate(request, reviewed && request.purpose === 'reviewed-selection');
  if (!decision.allowed) throw new PrivacyPolicyViolationError(decision.reasons);
  return decision;
}
