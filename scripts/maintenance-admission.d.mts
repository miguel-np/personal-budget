import type { FastifyInstance } from 'fastify';

export interface MaintenanceAdmission {
  readonly state: 'fenced' | 'open' | 'draining' | 'drained' | 'failed';
  readonly inFlightCount: number;
  admit(): boolean;
  tryAcquire(): (() => void) | null;
  drain(timeoutMs: number): Promise<boolean>;
}

export function createMaintenanceAdmission(initiallyFenced?:boolean): MaintenanceAdmission;
export function registerMaintenanceAdmissionHooks(app: FastifyInstance, admission: MaintenanceAdmission): void;
