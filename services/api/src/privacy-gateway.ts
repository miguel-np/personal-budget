import { assertPrivacyPolicyAllows, PrivacyPolicyViolationError } from './privacy-policy.js';
import type { PrivacyPolicyDecision, PrivacyPolicyRequest } from './privacy-policy.js';

export type PrivacyAuthorization = 'user-confirmed-public' | 'explicit-web-query';

export interface PrivacyGatewayRequest extends PrivacyPolicyRequest {
  /** Backend-issued authorization; never copied from an arbitrary client field. */
  readonly authorization?: PrivacyAuthorization;
}

/** Single backend authorization gate for model and external-service egress. */
export class PrivacyGateway {
  public authorize(request: PrivacyGatewayRequest): PrivacyPolicyDecision {
    if (request.destination === 'remote' &&
        request.authorization !== 'user-confirmed-public' &&
        request.authorization !== 'explicit-web-query') {
      throw new PrivacyPolicyViolationError(['explicit_authorization_required']);
    }
    return assertPrivacyPolicyAllows(request);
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
