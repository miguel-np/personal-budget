import { WEB_SEARCH_ACCEPTANCE_GROUPS } from './web-search-live-acceptance-config.mjs';

const approvedHosts = new Set(WEB_SEARCH_ACCEPTANCE_GROUPS.map(group => group.host));

const SUPPORTED_DOCUMENT_MIMES = new Set(['text/html', 'application/xhtml+xml', 'text/plain']);
const OFFICIAL_AUTHORITIES = new Set([
  'legislation', 'legal_consolidation', 'dgt_criteria', 'teac_criteria',
  'tax_administration', 'tax_agency_guidance', 'official_information',
]);

function mimeType(value) {
  return typeof value === 'string' ? value.split(';', 1)[0].trim().toLowerCase() : '';
}

export function isoTimestamp(value) {
  if (value === null || value === undefined || value === '') return { status: 'missing', value: null };
  if (typeof value !== 'string') return { status: 'invalid', value: null };
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return { status: 'invalid', value: null };
  const normalized = new Date(timestamp).toISOString();
  return normalized === value
    ? { status: 'valid', value: normalized }
    : { status: 'invalid', value: null };
}

function observedHost(value) {
  if (typeof value !== 'string') return null;
  try { return new URL(value).hostname.toLowerCase(); } catch { return null; }
}

/**
 * Keep only a public HTTPS URL for the exact host under test. Remove query and
 * fragment data by default; preserve only a validated public BOE identifier,
 * which is required to identify its consolidated document endpoint.
 */
export function sanitizePublicSourceUrl(value, expectedHost) {
  if (typeof value !== 'string' || typeof expectedHost !== 'string') return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  const host = expectedHost.toLowerCase();
  if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== host ||
      url.username || url.password || url.port) return null;

  const sanitized = new URL(url.origin + url.pathname);
  if (['boe.es', 'www.boe.es'].includes(host) && url.pathname === '/buscar/act.php') {
    const identifier = url.searchParams.get('id');
    if (typeof identifier === 'string' && /^BOE-A-\d{4}-\d{1,8}$/.test(identifier)) {
      sanitized.searchParams.set('id', identifier);
    }
  }
  return sanitized.toString();
}

const assessments = new Set([
  'consolidation_pending_update', 'annulled_by_reference_date', 'annulment_after_reference_date',
  'repealed_by_reference_date', 'derogation_after_reference_date', 'not_effective_yet',
  'exhausted_date_unknown', 'not_marked_derogated_or_exhausted', 'insufficient',
]);

function safeMime(value) {
  const mime = mimeType(value);
  return SUPPORTED_DOCUMENT_MIMES.has(mime) || ['application/json', 'application/xml', 'application/pdf', 'text/xml'].includes(mime)
    ? mime : null;
}

export function probeEvidence(source) {
  const observed = observedHost(source?.url);
  const host = observed?.endsWith('.dog.gal') ? 'dog.gal' : observed;
  return {
    host: approvedHosts.has(host) || host === 'example.com' || host === 'dog.gal' ? host : null,
    sourceAuthority: OFFICIAL_AUTHORITIES.has(source?.sourceAuthority) || source?.sourceAuthority === 'external'
      ? source.sourceAuthority : null,
    documentRetrieved: source?.document != null,
  };
}

function safeFetchEvidence(fetch) {
  return {
    host: approvedHosts.has(fetch?.host) ? fetch.host : null,
    endpoint: fetch?.endpoint === '/buscar/act.php' ? '/buscar/act.php' : null,
    httpStatus: Number.isSafeInteger(fetch?.httpStatus) ? fetch.httpStatus : null,
    contentType: safeMime(fetch?.contentType),
    bytesReceived: Number.isSafeInteger(fetch?.bytesReceived) && fetch.bytesReceived >= 0 ? fetch.bytesReceived : null,
    latencyMs: Number.isSafeInteger(fetch?.latencyMs) && fetch.latencyMs >= 0 ? fetch.latencyMs : null,
    outcome: fetch?.outcome === 'completed' || fetch?.outcome === 'failed' ? fetch.outcome : 'unknown',
  };
}

function isCivilDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    isoTimestamp(value + 'T00:00:00.000Z').status === 'valid';
}

const dateFields = ['referenceDate', 'publicationDate', 'effectiveDate', 'derogationDate', 'annulmentDate', 'lastRegistryUpdate'];

function validBoeMetadata(temporal) {
  return isCivilDate(temporal?.referenceDate) && isCivilDate(temporal?.publicationDate) &&
    dateFields.every(field => temporal[field] == null || isCivilDate(temporal[field]));
}

function safeTemporalEvidence(temporal) {
  if (!temporal || typeof temporal !== 'object') return null;
  return {
    assessment: assessments.has(temporal.assessment) ? temporal.assessment : null,
    ...Object.fromEntries(dateFields.map(field => [field, isCivilDate(temporal[field]) ? temporal[field] : null])),
  };
}

function safeHistoricalEvidence(historical) {
  if (!historical || typeof historical !== 'object') return null;
  return {
    status: historical.status === 'reconstructed' ? 'reconstructed' : 'insufficient',
    blockCount: Array.isArray(historical.blocks) ? historical.blocks.length : 0,
    blockStatuses: Array.isArray(historical.blocks)
      ? historical.blocks.map((block) => ['selected', 'not_yet_published', 'not_effective_yet', 'insufficient'].includes(block?.status) ? block.status : 'unknown')
      : [],
  };
}

/**
 * Produce a sanitized evidence row and a conservative acceptance decision.
 * A partial BOE extraction is useful evidence, but cannot count as a complete
 * host acceptance because its official temporal/analysis contract is missing.
 */
export function buildSourceAcceptanceEvidence(source, expectedHost) {
  const host = observedHost(source?.url);
  const sourceUrl = sanitizePublicSourceUrl(source?.url, expectedHost);
  const publishedAt = isoTimestamp(source?.publishedAt);
  const modifiedAt = isoTimestamp(source?.modifiedAt);
  const document = source?.document && typeof source.document === 'object' ? source.document : null;
  const fetches = Array.isArray(document?.fetches) ? document.fetches : [];
  const documentMime = mimeType(document?.contentType);
  const sourcePath = sourceUrl ? new URL(sourceUrl).pathname : null;
  const expectedPath = document?.documentType === 'boe_consolidated_legislation' ? '/buscar/act.php' : sourcePath;
  const hasSuccessfulTextFetch = fetches.slice(0, 12).some((fetch) =>
    fetch?.host === expectedHost && fetch.endpoint === expectedPath && mimeType(fetch.contentType) === documentMime && fetch.outcome === 'completed' &&
    fetch?.httpStatus === 200 &&
    Number.isSafeInteger(fetch?.bytesReceived) && fetch.bytesReceived > 0 && fetch.bytesReceived <= 1_048_576 &&
    SUPPORTED_DOCUMENT_MIMES.has(mimeType(fetch?.contentType)));
  const hasDocumentText = Number.isSafeInteger(document?.textLength) && document.textLength > 0;
  const retrievedAt = isoTimestamp(document?.retrievedAt);
  const metadataValid = publishedAt.status !== 'invalid' && modifiedAt.status !== 'invalid';

  let acceptanceStatus = 'not_retrieved';
  if (!sourceUrl || !OFFICIAL_AUTHORITIES.has(source?.sourceAuthority) || !metadataValid ||
      typeof source?.title !== 'string' || source.title.trim().length === 0) {
    acceptanceStatus = 'rejected';
  } else if (document?.status === 'partial') {
    acceptanceStatus = 'partial';
  } else if (document?.status === 'unavailable' || document?.status === 'unsupported') {
    acceptanceStatus = document.status;
  } else if (document?.status === 'retrieved') {
    const validType = document?.documentType === 'boe_consolidated_legislation' ||
      document?.documentType === 'official_html';
    const boeTemporalEvidencePresent = document?.documentType !== 'boe_consolidated_legislation' ||
      validBoeMetadata(document.temporal);
    acceptanceStatus = validType && boeTemporalEvidencePresent && retrievedAt.status === 'valid' &&
      SUPPORTED_DOCUMENT_MIMES.has(documentMime) && hasDocumentText && hasSuccessfulTextFetch
      ? 'accepted'
      : 'rejected';
  }

  return {
    host: approvedHosts.has(host) ? host : null,
    sourceObserved: host === expectedHost,
    sourceUrl,
    sourceAuthority: OFFICIAL_AUTHORITIES.has(source?.sourceAuthority) ? source.sourceAuthority : null,
    sourceKind: ['normativa', 'normativa_consolidada_informativa', 'criterio_administrativo', 'organismo_oficial', 'externa']
      .includes(source?.sourceKind) ? source.sourceKind : null,
    publishedAt: publishedAt.value,
    publishedAtStatus: publishedAt.status,
    modifiedAt: modifiedAt.value,
    modifiedAtStatus: modifiedAt.status,
    acceptanceStatus,
    documentAccepted: acceptanceStatus === 'accepted',
    document: document ? {
      status: ['retrieved', 'partial', 'unavailable', 'unsupported'].includes(document.status) ? document.status : 'unknown',
      documentType: ['boe_consolidated_legislation', 'official_html', 'unsupported_format'].includes(document.documentType) ? document.documentType : null,
      retrievedAt: retrievedAt.value,
      contentType: safeMime(document.contentType),
      textLength: Number.isSafeInteger(document.textLength) && document.textLength >= 0 ? document.textLength : 0,
      temporal: safeTemporalEvidence(document.temporal),
      historical: safeHistoricalEvidence(document.historical),
      fetches: fetches.slice(0, 12).map(safeFetchEvidence),
      limitationCount: Array.isArray(document.limitations) ? document.limitations.length : null,
    } : null,
  };
}

export function respectsDomainFilter(host, domains) {
  return approvedHosts.has(host) && domains.some(domain => host === domain || host.endsWith('.' + domain));
}

export function evaluateHostGroup(group, rows) {
  if (rows.some(row => !respectsDomainFilter(row.host, group.allowedDomains) ||
      !OFFICIAL_AUTHORITIES.has(row.sourceAuthority) || row.publishedAtStatus === 'invalid' || row.modifiedAtStatus === 'invalid')) {
    return 'rejected';
  }
  if (rows.some(row => row.documentAccepted)) return 'accepted';
  if (rows.some(row => row.acceptanceStatus === 'partial')) return 'partial';
  return rows.some(row => row.sourceObserved) ? 'document_not_accepted' : 'not_observed';
}

export function usableSearchResponse(data) {
  if (data?.provider !== 'SearXNG' || !Array.isArray(data.sources)) return false;
  return data.synthesisSkipped === undefined || (data.synthesisSkipped === 'no_results' && data.sources.length === 0);
}
