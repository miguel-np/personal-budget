import { derivePrivacySegment } from './privacy-context.js';
import { privacyGateway } from './privacy-gateway.js';
import type { PrivacySegment } from './privacy-policy.js';

export function authorizeDerivedLocalContext(
  purpose: string,
  content: string,
  sources: readonly PrivacySegment[],
): void {
  const segment = derivePrivacySegment({ content, sources, purpose });
  privacyGateway.authorize({ destination: 'local', purpose, segments: [segment] });
}
