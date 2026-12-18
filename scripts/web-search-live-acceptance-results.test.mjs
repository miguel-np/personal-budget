import assert from 'node:assert/strict';
import test from 'node:test';
import { probeEvidence, usableSearchResponse, evaluateHostGroup, buildSourceAcceptanceEvidence, sanitizePublicSourceUrl } from './web-search-live-acceptance-results.mjs';

function source(overrides = {}) {
  return {
    title: 'Documento oficial de prueba',
    url: 'https://www.boe.es/buscar/act.php?id=BOE-A-2024-1234&token=must-not-be-recorded#fragment',
    sourceAuthority: 'legislation',
    sourceKind: 'normativa',
    publishedAt: null,
    modifiedAt: '2024-02-01T00:00:00.000Z',
    document: {
      status: 'retrieved',
      documentType: 'boe_consolidated_legislation',
      retrievedAt: '2026-11-22T12:00:00.000Z',
      contentType: 'text/html; charset=utf-8',
      textLength: 1200,
      temporal: { referenceDate: '2026-11-22', assessment: 'not_marked_derogated_or_exhausted', publicationDate: '2024-02-01' },
      historical: { status: 'insufficient', blocks: [] },
      fetches: [{
        host: 'www.boe.es', endpoint: '/buscar/act.php',
        httpStatus: 200,
        contentType: 'text/html; charset=utf-8',
        bytesReceived: 1200,
        latencyMs: 45,
        outcome: 'completed',
      }, ...['metadatos', 'analisis'].map(kind => ({
        host: 'www.boe.es', endpoint: '/datosabiertos/api/legislacion-consolidada/id/BOE-A-2024-1234/' + kind,
        httpStatus: 200, contentType: 'application/json', bytesReceived: 180, latencyMs: 20, outcome: 'completed'
      }))],
      limitations: ['El contenido consolidado es informativo.'],
      excerpt: 'No debe conservarse en el informe.',
    },
    snippet: 'Tampoco debe conservarse.',
    ...overrides,
  };
}

test('accepts only a complete retrieved document and preserves a sanitized public URL', () => {
  const evidence = buildSourceAcceptanceEvidence(source(), 'www.boe.es');
  assert.equal(evidence.acceptanceStatus, 'accepted');
  assert.equal(evidence.documentAccepted, true);
  assert.equal(evidence.sourceUrl, 'https://www.boe.es/buscar/act.php?id=BOE-A-2024-1234');
  assert.equal(evidence.publishedAt, null);
  assert.equal(evidence.publishedAtStatus, 'missing');
  assert.equal(evidence.modifiedAt, '2024-02-01T00:00:00.000Z');
  assert.equal(evidence.document.documentType, 'boe_consolidated_legislation');
  assert.equal(evidence.document.fetches[0].httpStatus, 200);
  assert.equal(JSON.stringify(evidence).includes('must-not-be-recorded'), false);
  assert.equal(JSON.stringify(evidence).includes('No debe conservarse'), false);
  assert.equal(JSON.stringify(evidence).includes('Tampoco debe conservarse'), false);
});

test('does not promote a partial BOE text extraction to complete host acceptance', () => {
  const evidence = buildSourceAcceptanceEvidence(source({
    document: {
      ...source().document,
      status: 'partial',
      temporal: null,
      limitations: ['No se pudieron validar todos los metadatos oficiales.'],
    },
  }), 'www.boe.es');
  assert.equal(evidence.acceptanceStatus, 'partial');
  assert.equal(evidence.documentAccepted, false);
  assert.equal(evidence.document.status, 'partial');
});

test('rejects non-HTTPS, mismatched, credentialed and explicit-port source URLs', () => {
  for (const url of [
    'http://www.boe.es/documento',
    'https://evil.example/documento',
    'https://user:pass@www.boe.es/documento',
    'https://www.boe.es:8443/documento',
  ]) {
    assert.equal(sanitizePublicSourceUrl(url, 'www.boe.es'), null, url);
    assert.equal(buildSourceAcceptanceEvidence(source({ url }), 'www.boe.es').acceptanceStatus, 'rejected', url);
  }
});

test('rejects invalid provider date metadata and unsupported MIME values', () => {
  const invalidDate = buildSourceAcceptanceEvidence(source({ publishedAt: 'not-a-date' }), 'www.boe.es');
  assert.equal(invalidDate.publishedAt, null);
  assert.equal(invalidDate.publishedAtStatus, 'invalid');
  assert.equal(invalidDate.acceptanceStatus, 'rejected');

  const invalidMime = buildSourceAcceptanceEvidence(source({
    document: {
      ...source().document,
      contentType: 'text/html-malicious',
      fetches: [{ ...source().document.fetches[0], contentType: 'text/html-malicious' }],
    },
  }), 'www.boe.es');
  assert.equal(invalidMime.acceptanceStatus, 'rejected');
});


test('rejects non-official source classification and incomplete BOE temporal evidence', () => {
  const external = buildSourceAcceptanceEvidence(source({ sourceAuthority: 'external' }), 'www.boe.es');
  assert.equal(external.acceptanceStatus, 'rejected');

  const unclassified = buildSourceAcceptanceEvidence(source({ sourceAuthority: 'unknown' }), 'www.boe.es');
  assert.equal(unclassified.acceptanceStatus, 'rejected');

  const missingTemporal = buildSourceAcceptanceEvidence(source({
    document: { ...source().document, temporal: null },
  }), 'www.boe.es');
  assert.equal(missingTemporal.acceptanceStatus, 'rejected');
});

test('does not accept a document without a successful bounded extractor fetch', () => {
  const evidence = buildSourceAcceptanceEvidence(source({
    document: { ...source().document, fetches: [{ ...source().document.fetches[0], httpStatus: 302 }] },
  }), 'www.boe.es');
  assert.equal(evidence.acceptanceStatus, 'rejected');
});

test('credits the canonical BOE download only when the source ID matches the metadata and analysis', () => {
  const evidence = buildSourceAcceptanceEvidence(source({
    url: 'https://boe.es/buscar/act.php?id=BOE-A-2024-1234',
  }), 'boe.es');
  assert.equal(evidence.sourceObserved, true);
  assert.equal(evidence.document.fetches[0].host, 'www.boe.es');
  assert.equal(evidence.documentAccepted, true);
  assert.equal(buildSourceAcceptanceEvidence(source({ url: 'https://boe.es/buscar/act.php' }), 'boe.es').documentAccepted, false);
  assert.equal(buildSourceAcceptanceEvidence(source({
    url: 'https://boe.es/buscar/act.php?id=BOE-A-2024-9999',
  }), 'boe.es').documentAccepted, false);
});

test('rejects invalid official dates without inventing missing effective dates', () => {
  for (const temporal of [{}, { ...source().document.temporal, effectiveDate: '2025-02-29' }]) {
    const row = buildSourceAcceptanceEvidence(source({ document: { ...source().document, temporal } }), 'www.boe.es');
    assert.equal(row.documentAccepted, false);
    assert.equal(row.document.temporal.effectiveDate, null);
  }
});

test('one accepted result cannot hide an out-of-filter or unapproved sibling host', () => {
  const group = { allowedDomains: ['boe.es'] };
  const accepted = buildSourceAcceptanceEvidence(source(), 'www.boe.es');
  assert.equal(evaluateHostGroup(group, [accepted]), 'accepted');
  for (const host of ['other.boe.es', 'www.xunta.gal', null]) {
    assert.equal(evaluateHostGroup(group, [accepted, { ...accepted, host }]), 'rejected');
  }
});

test('does not count a failed synthesis as a successful host or filter probe', () => {
  const data = { provider: 'SearXNG', sources: [source()] };
  assert.equal(usableSearchResponse(data), true);
  for (const synthesisSkipped of ['no_results', 'context_limit', 'model_unavailable']) {
    assert.equal(usableSearchResponse({ ...data, synthesisSkipped }), false);
  }
  assert.equal(usableSearchResponse({ ...data, sources: [], synthesisSkipped: 'no_results' }), true);
});

test('a successful fetch for a sibling path or different format cannot certify a document', () => {
  for (const change of [{ bytesReceived: 1_048_577 }, { endpoint: '/different' }, { contentType: 'text/plain' }]) {
    const { document } = source();
    const row = buildSourceAcceptanceEvidence(source({
      document: { ...document, fetches: [{ ...document.fetches[0], ...change }] },
    }), 'www.boe.es');
    assert.equal(row.documentAccepted, false);
  }
});

test('does not persist untrusted free text in acceptance metadata or negative probes', () => {
  const marker = 'private-test-marker';
  const { document } = source();
  const response = source({
    url: 'https://www.boe.es/' + marker, sourceAuthority: marker, sourceKind: marker,
    document: {
      ...document, contentType: 'text/html; custom=' + marker, limitations: [marker],
      temporal: { ...document.temporal, assessment: marker }, historical: { blocks: [{ status: marker }] },
      fetches: [{ ...document.fetches[0], endpoint: '/?' + marker, contentType: marker }],
    },
  });
  const result = buildSourceAcceptanceEvidence(response, 'www.boe.es');
  assert.equal(result.document.limitationCount, 1);
  assert.equal(JSON.stringify(result).includes(marker), false);
  const external = probeEvidence({ url: 'https://' + marker + '.example.org/', sourceAuthority: marker });
  assert.equal(JSON.stringify(external).includes(marker), false);
  assert.equal(probeEvidence({ url: 'https://test.dog.gal/' }).host, 'dog.gal');
  assert.equal(probeEvidence({ url: 'https://example.com/', sourceAuthority: 'external' }).sourceAuthority, 'external');
});

test('matches a generic source path in memory without persisting it', () => {
  const { document } = source();
  const host = 'www.xunta.gal';
  const path = '/example-document';
  const row = buildSourceAcceptanceEvidence(source({
    url: 'https://' + host + path,
    document: {
      ...document, documentType: 'official_html',
      fetches: [{ ...document.fetches[0], host, endpoint: path }]
    },
  }), host);
  assert.equal(row.documentAccepted, true);
  assert.equal(row.sourceUrl, 'https://' + host + '/');
  assert.equal(row.document.fetches[0].pathMatched, true);
  assert.equal(JSON.stringify(row).includes(path), false);
});
