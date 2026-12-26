import type { FastifyInstance } from 'fastify';
import type { TrustedApiRuntime } from '../services/api/src/app.js';

export interface OwnedApiTransport {
  readonly trustedRuntime: TrustedApiRuntime;
  readonly state: 'fenced' | 'open' | 'draining' | 'drained' | 'failed';
  bind(app: FastifyInstance): void;
  accept(message: unknown, socket: unknown): boolean;
  admit():boolean;
  drain(timeoutMs: number): Promise<boolean>;
  close(runtime: { app: FastifyInstance; close: () => Promise<void> }): Promise<void>;
}
export function createOwnedApiTransport(key: Buffer, privatePort: number, initiallyFenced?:boolean): OwnedApiTransport;
