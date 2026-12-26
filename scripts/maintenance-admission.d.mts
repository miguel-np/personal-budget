import type { FastifyInstance } from 'fastify';

export interface MaintenanceAdmission {
  readonly state: 'open' | 'draining' | 'drained' | 'failed';
  readonly inFlightCount: number;
  tryAcquire(): (() => void) | null;
  drain(timeoutMs: number): Promise<boolean>;
}

export function createMaintenanceAdmission(): MaintenanceAdmission;
export function registerMaintenanceAdmissionHooks(app: FastifyInstance, admission: MaintenanceAdmission): void;
