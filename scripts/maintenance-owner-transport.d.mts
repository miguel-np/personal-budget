import type { ChildProcess } from 'node:child_process';
import type { Server as TlsServer, TLSSocket, TlsOptions } from 'node:tls';

export interface OwnedTransport {
  readonly port: number;
  open(candidate: unknown): boolean;
  pause(): Promise<void>;
  close(): Promise<void>;
}

/** Parent-private, per-owned-child boot capability; never a browser value. */
export interface OwnerTransportCapability {
  readonly port: number;
  readonly key: Buffer;
}

export function ownerServerTlsOptions(key: Buffer): TlsOptions;
export function acceptOwnedSocket(server: TlsServer, message: unknown, socket: unknown): boolean;
export function bindOwnedTransport(owner: ChildProcess, requestedPort?: number): Promise<OwnedTransport>;
export function connectVerifiedOwner(capability: OwnerTransportCapability, mayForward: () => boolean): Promise<TLSSocket>;
