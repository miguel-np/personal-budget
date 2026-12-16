import { derivePrivacySegment } from './privacy-context.js';
import { privacyGateway, taskForPurpose } from './privacy-gateway.js';
import type { PrivacySegment } from './privacy-policy.js';

export function authorizeDerivedLocalContext(
  purpose: string,
  content: string,
  sources: readonly PrivacySegment[],
): void {
  const segment = derivePrivacySegment({ content, sources, purpose, task: taskForPurpose(purpose) });
  privacyGateway.authorize({ destination: 'local', purpose, segments: [segment] });
}
