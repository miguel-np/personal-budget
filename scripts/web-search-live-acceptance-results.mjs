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

const boeHosts = new Set(['boe.es', 'www.boe.es']);
const boeSourcePaths = new Set(['/buscar/act.php', '/diario_boe/txt.php']);
const boeHtmlPath = '/buscar/act.php';

function validatedPublicSource(value, expectedHost) {
  if (typeof value !== 'string' || !approvedHosts.has(expectedHost)) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  return url.protocol === 'https:' && url.hostname === expectedHost &&
    !url.username && !url.password && !url.port ? url : null;
}

function publicBoeIdentifier(url) {
  if (!url || !boeHosts.has(url.hostname) || !boeSourcePaths.has(url.pathname)) return null;
  const ids = url.searchParams.getAll('id');
  return ids.length === 1 && /^BOE-A-\d{4}-\d{1,8}$/u.test(ids[0]) ? ids[0] : null;
}

// Match using transient paths, but only persist an approved origin or a canonical public BOE ID.
function safeSourceReference(url, id) {
  if (!url) return null;
  return id ? 'https://www.boe.es' + boeHtmlPath + '?id=' + id : url.origin + '/';
}

export function sanitizePublicSourceUrl(value, expectedHost) {
  const url = validatedPublicSource(value, expectedHost);
  return safeSourceReference(url, publicBoeIdentifier(url));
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

function safeFetchEvidence(fetch, expectedHost, expectedPath) {
  return {
    host: approvedHosts.has(fetch?.host) ? fetch.host : null,
    pathMatched: Boolean(expectedPath && fetch?.host === expectedHost && fetch.endpoint === expectedPath),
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

function matchesSuccessfulFetch(fetch, host, path, mime) {
  return Boolean(path && fetch?.host === host && fetch.endpoint === path &&
    mimeType(fetch.contentType) === mime && fetch.outcome === 'completed' &&
    fetch.httpStatus === 200 && Number.isSafeInteger(fetch.bytesReceived) &&
    fetch.bytesReceived > 0 && fetch.bytesReceived <= 1_048_576);
}

function checkDocumentFetches(document, link, publicId, expectedHost) {
  const fetches = Array.isArray(document?.fetches) ? document.fetches.slice(0, 12) : [];
  const mime = mimeType(document?.contentType);
  const consolidated = document?.documentType === 'boe_consolidated_legislation';
  const fetchHost = consolidated && publicId ? 'www.boe.es' : expectedHost;
  const path = consolidated ? (publicId ? boeHtmlPath : null) : link?.pathname;
  const successfulText = fetches.some(fetch => matchesSuccessfulFetch(fetch, fetchHost, path, mime));
  const documentMatched = !consolidated || Boolean(publicId && ['metadatos', 'analisis'].every(kind =>
    fetches.some(fetch => matchesSuccessfulFetch(fetch, fetchHost,
      '/datosabiertos/api/legislacion-consolidada/id/' + publicId + '/' + kind, 'application/json'))));
  return { mime, consolidated, successfulText, documentMatched,
    evidence: fetches.map(fetch => safeFetchEvidence(fetch, fetchHost, path)) };
}

function validOfficialSource(source, sourceUrl, dates) {
  return Boolean(sourceUrl && OFFICIAL_AUTHORITIES.has(source?.sourceAuthority) &&
    dates.every(date => date.status !== 'invalid') && typeof source?.title === 'string' && source.title.trim() !== '');
}

function decideAcceptance(source, sourceUrl, dates, document, retrievedAt, checks) {
  if (!validOfficialSource(source, sourceUrl, dates)) return 'rejected';
  if (['partial', 'unavailable', 'unsupported'].includes(document?.status)) return document.status;
  if (document?.status !== 'retrieved') return 'not_retrieved';
  const validType = checks.consolidated || document.documentType === 'official_html';
  const validTemporal = !checks.consolidated || validBoeMetadata(document.temporal);
  const hasText = Number.isSafeInteger(document.textLength) && document.textLength > 0;
  return validType && checks.documentMatched && validTemporal && retrievedAt.status === 'valid' &&
    SUPPORTED_DOCUMENT_MIMES.has(checks.mime) && hasText && checks.successfulText ? 'accepted' : 'rejected';
}

function projectDocument(document, retrievedAt, fetches) {
  if (!document) return null;
  return {
    status: ['retrieved', 'partial', 'unavailable', 'unsupported'].includes(document.status) ? document.status : 'unknown',
    documentType: ['boe_consolidated_legislation', 'official_html', 'unsupported_format'].includes(document.documentType) ? document.documentType : null,
    retrievedAt: retrievedAt.value,
    contentType: safeMime(document.contentType),
    textLength: Number.isSafeInteger(document.textLength) && document.textLength >= 0 ? document.textLength : 0,
    temporal: safeTemporalEvidence(document.temporal),
    historical: safeHistoricalEvidence(document.historical),
    fetches,
    limitationCount: Array.isArray(document.limitations) ? document.limitations.length : null,
  };
}

export function buildSourceAcceptanceEvidence(source, expectedHost) {
  const host = observedHost(source?.url);
  const link = validatedPublicSource(source?.url, expectedHost);
  const publicId = publicBoeIdentifier(link);
  const sourceUrl = safeSourceReference(link, publicId);
  const publishedAt = isoTimestamp(source?.publishedAt);
  const modifiedAt = isoTimestamp(source?.modifiedAt);
  const document = source?.document && typeof source.document === 'object' ? source.document : null;
  const retrievedAt = isoTimestamp(document?.retrievedAt);
  const checks = checkDocumentFetches(document, link, publicId, expectedHost);
  const acceptanceStatus = decideAcceptance(source, sourceUrl, [publishedAt, modifiedAt], document, retrievedAt, checks);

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
    document: projectDocument(document, retrievedAt, checks.evidence),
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
