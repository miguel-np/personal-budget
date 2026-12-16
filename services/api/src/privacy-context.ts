import { effectiveTrust } from './privacy-policy.js';
import type { ContentTrust, DataClassification, PrivacySegment, PrivacySource } from './privacy-policy.js';

const CLASSIFICATION_RANK: Readonly<Record<DataClassification, number>> = Object.freeze({
  public: 0, synthetic: 1, personal: 2, financial: 3, restricted: 4,
});

export interface PrivacySegmentInput {
  readonly content: string;
  readonly classification?: DataClassification;
  readonly trust: ContentTrust;
  readonly source: PrivacySource;
  readonly purpose: string;
  readonly task?: PrivacySegment['task'];
  readonly derivedFrom?: readonly PrivacySource[];
}

export function createPrivacySegment(input: PrivacySegmentInput): PrivacySegment {
  if (typeof input.content !== 'string' || input.content.length > 32_000) {
    throw new TypeError('Privacy segment content is invalid or too large.');
  }
  if (!input.purpose.trim() || input.purpose.length > 120) {
    throw new TypeError('Privacy segment purpose is invalid.');
  }
  const knownSources: readonly string[] = [
    'user-input', 'finance-core', 'actual-budget', 'project-state', 'document-metadata',
    'document-extraction', 'ocr-extraction', 'external-result', 'configuration', 'backend-derived', 'backend-instructions', 'unknown',
  ];
  const knownClassifications: readonly string[] = ['public', 'synthetic', 'personal', 'financial', 'restricted'];
  if (!knownSources.includes(input.source) ||
      (input.classification !== undefined && !knownClassifications.includes(input.classification)) ||
      (input.trust !== 'trusted' && input.trust !== 'untrusted') ||
      (input.source === 'backend-derived' && (!input.derivedFrom || input.derivedFrom.length === 0)) ||
      (input.derivedFrom ?? []).some((source) => !knownSources.includes(source))) {
    throw new TypeError('Privacy segment metadata is invalid.');
  }
  return Object.freeze({
    content: input.content,
    classification: input.classification ?? 'personal',
    trust: effectiveTrust(input),
    source: input.source,
    purpose: input.purpose,
    ...(input.task ? { task: input.task } : {}),
    ...(input.derivedFrom?.length
      ? { derivedFrom: Object.freeze([...new Set(input.derivedFrom)]) }
      : {}),
  });
}

/** Inherits the highest sensitivity and lowest trust of every source segment. */
export function derivePrivacySegment(input: {
  readonly content: string;
  readonly sources: readonly PrivacySegment[];
  readonly source?: PrivacySource;
  readonly purpose: string;
  readonly task?: PrivacySegment['task'];
}): PrivacySegment {
  if (input.sources.length === 0 || input.sources.length > 64) {
    throw new TypeError('Derived privacy segments require between 1 and 64 source segments.');
  }
  const task = input.task ?? input.sources.find(source => source.task)?.task;
  if (input.sources.some(source => source.task && source.task !== task)) {
    throw new TypeError('Derived privacy segments must belong to the same task.');
  }
  let classification: DataClassification = 'public';
  for (const segment of input.sources) {
    const inherited = segment.classification && Object.hasOwn(CLASSIFICATION_RANK, segment.classification)
      ? segment.classification
      : 'personal';
    if (CLASSIFICATION_RANK[inherited] > CLASSIFICATION_RANK[classification]) classification = inherited;
  }
  const trust: ContentTrust = input.sources.every((segment) => effectiveTrust(segment) === 'trusted')
    ? 'trusted' : 'untrusted';
  const derivedFrom = input.sources.flatMap((segment) => [segment.source, ...(segment.derivedFrom ?? [])]);
  return createPrivacySegment({
    content: input.content,
    classification,
    trust,
    source: input.source ?? 'backend-derived',
    purpose: input.purpose,
    task,
    derivedFrom,
  });
}

export function freezePrivacySegments(segments: readonly PrivacySegment[]): readonly PrivacySegment[] {
  if (segments.length === 0 || segments.length > 64) {
    throw new TypeError('Privacy context must contain between 1 and 64 segments.');
  }
  const sources = new Set<string>([
    'user-input', 'finance-core', 'actual-budget', 'project-state', 'document-metadata',
    'document-extraction', 'ocr-extraction', 'external-result', 'configuration', 'backend-derived', 'backend-instructions', 'unknown',
  ]);
  const classifications = new Set<string>(['public', 'synthetic', 'personal', 'financial', 'restricted']);
  return Object.freeze(segments.map((segment) => {
    if (!segment || typeof segment.content !== 'string' || segment.content.length > 32_000 ||
        !sources.has(segment.source) ||
        (segment.classification !== undefined && !classifications.has(segment.classification)) ||
        (segment.trust !== 'trusted' && segment.trust !== 'untrusted') ||
        (segment.purpose !== undefined && (!segment.purpose.trim() || segment.purpose.length > 120)) ||
        (segment.derivedFrom !== undefined && (
          segment.derivedFrom.length > 64 || segment.derivedFrom.some((source) => !sources.has(source))
        )) ||
        (segment.source === 'backend-derived' && (!segment.derivedFrom || segment.derivedFrom.length === 0))) {
      throw new TypeError('Privacy segment metadata is invalid.');
    }
    return Object.freeze({
      ...segment,
      trust: effectiveTrust(segment),
      ...(segment.derivedFrom?.length
        ? { derivedFrom: Object.freeze([...new Set(segment.derivedFrom)]) }
        : {}),
    });
  }));
}
