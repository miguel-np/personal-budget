import type { IncomingMessage } from 'node:http';
import type { RequestBoundaryInput, RequestBoundaryResult } from '../services/api/src/request-boundary.js';

export interface MaintenanceRequestGateOptions {
  readonly validateBoundary: (input: RequestBoundaryInput) => RequestBoundaryResult;
  readonly acceptsCredential?: (authorization: string | undefined) => boolean;
  readonly challenge?: string;
  readonly allowedOrigins: readonly string[];
  readonly frontendPort: number;
  readonly mayForward: () => boolean;
  readonly readStatus: () => unknown;
  readonly allowedForwardRoute: (method: string, rawUrl: string) => boolean;
}

export type MaintenanceRequestDecision =
  | { readonly kind: 'forward' }
  | { readonly kind: 'response'; readonly statusCode: number; readonly headers: Readonly<Record<string, string>>; readonly body: unknown };

export function createMaintenanceRequestGate(options: MaintenanceRequestGateOptions): {
  inspect(request: IncomingMessage): MaintenanceRequestDecision;
};

export function isMaintenanceStatus(value: unknown): boolean;
