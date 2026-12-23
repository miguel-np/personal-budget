import type { AiTaskId } from './ai-provider-tasks.js';
import { assertPrivacyPolicyAllows, PrivacyPolicyViolationError } from './privacy-policy.js';
import type { PrivacyPolicyDecision, PrivacyPolicyRequest } from './privacy-policy.js';

export type PrivacyAuthorization = 'confirmed-selection' | 'user-confirmed-public' | 'explicit-web-query';

export interface PrivacyGatewayRequest extends PrivacyPolicyRequest {
  /** Backend-issued authorization; never copied from an arbitrary client field. */
  readonly authorization?: PrivacyAuthorization;
}

const tasks = new Map<string, AiTaskId>([
  ['reviewed-selection', 'reviewed-selection'],
  ['public-search-draft', 'public-assistant'],
  ['public-general-assistant', 'public-assistant'], ['public-product-explanation', 'public-assistant'],
  ['explicit-web-search', 'web-research'], ['official-document-retrieval', 'web-research'],
  ['web-research-request', 'web-research'], ['web-research-synthesis', 'web-research'],
  ['financial-explanation', 'financial-assistant'], ['savings-planning-intent', 'savings-planning'],
  ['hybrid-category-classification', 'category-classification'],
]);

export function taskForPurpose(purpose: string) {
  return tasks.get(purpose);
}

function reviewedSelectionAllowed(request: PrivacyGatewayRequest) {
  const { segments, authorization } = request;
  const question = segments?.[0];
  const origins = question?.derivedFrom;
  return authorization === 'confirmed-selection' && question?.source === 'backend-derived' &&
    question.task === 'reviewed-selection' && question.purpose === 'reviewed-selection' &&
    question.classification === 'financial' && question.trust === 'untrusted' &&
    origins?.[0] === 'user-input' && (origins.length === 1 || (origins.length === 2 && origins[1] === 'actual-budget')) &&
    segments.slice(1).every(item => item.source === 'backend-instructions' &&
      item.trust === 'trusted' && item.classification === 'public' && !item.derivedFrom?.length);
}

function remoteAllowed(request: PrivacyGatewayRequest, task: AiTaskId | undefined): boolean {
  const { segments, authorization, purpose } = request;
  const question = segments[0];
  if (task === 'reviewed-selection') return reviewedSelectionAllowed(request);
  if (question?.source !== 'user-input' || question.trust !== 'untrusted' || question.derivedFrom?.length) return false;
  if (task === 'public-assistant') {
    return authorization === 'user-confirmed-public' && segments.slice(1).every(segment =>
      segment.source === 'backend-instructions' && segment.trust === 'trusted' && !segment.derivedFrom?.length);
  }
  return authorization === 'explicit-web-query' && segments.length === 1 &&
    (purpose === 'explicit-web-search' || purpose === 'official-document-retrieval');
}

/** Single backend authorization gate for model and external-service egress. */
export class PrivacyGateway {
  public authorize(request: PrivacyGatewayRequest): PrivacyPolicyDecision {
    const task = taskForPurpose(request.purpose);
    const decision = assertPrivacyPolicyAllows(request, task === 'reviewed-selection' && reviewedSelectionAllowed(request));
    if (request.segments.some(segment => segment.task !== undefined && segment.task !== task)) {
      throw new PrivacyPolicyViolationError(['invalid_context']);
    }
    if (request.destination === 'remote' && !remoteAllowed(request, task)) {
      throw new PrivacyPolicyViolationError(['explicit_authorization_required']);
    }
    return decision;
  }

  public async execute<T>(
    request: PrivacyGatewayRequest,
    operation: () => T | Promise<T>,
  ): Promise<T> {
    this.authorize(request);
    return await operation();
  }
}

export const privacyGateway = new PrivacyGateway();
