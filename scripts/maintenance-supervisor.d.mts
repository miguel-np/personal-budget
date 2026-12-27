export interface BackupMaintenanceIntent {
  readonly version: 1;
  readonly kind: 'backup';
  readonly operationId: string;
}

export type MaintenanceAcknowledgement = Readonly<{
  version: 1;
  kind: 'backup-drained' | 'backup-closed';
  operationId: string;
}>;

export interface OwnerAcknowledgement {
  /** Parent-owned channel reference, never supplied by a message. */
  readonly owner: object;
  readonly message: unknown;
}

export interface GracefulCloseProof extends OwnerAcknowledgement {
  /** Actual observed process exit, not an assertion from the child. */
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
}

export interface MaintenanceDependencies {
  withLock(operation: () => Promise<void>): Promise<void>;
  preflight(): Promise<boolean>;
  pauseForwarding(): Promise<boolean>;
  drain(operationId: string): Promise<OwnerAcknowledgement | null>;
  stopGracefully(operationId: string): Promise<GracefulCloseProof | null>;
  isApiPortRefused(): Promise<boolean>;
  archive(): Promise<boolean>;
  verifyActualReady(): Promise<boolean>;
  restartOwnedApi(): Promise<object | null>;
  verifyApiContextReady(candidate: object): Promise<boolean>;
  /** Must revalidate exact ownership and context and fail closed on uncertainty. */
  resumeForwarding(candidate: object): Promise<boolean>;
}

export interface MaintenanceState {
  readonly operationId: string;
  readonly phase: 'locking' | 'pausing' | 'draining' | 'stopping' | 'archiving' | 'restarting' | 'restoring' | 'resuming' | 'complete' | 'failed';
  readonly restore?: 'pending' | 'verified' | 'skipped';
  readonly archive: 'not-started' | 'unknown' | 'verified';
  readonly runtime: 'unknown' | 'available';
}

export interface MaintenanceSupervisor {
  receive(sender: object, message: unknown): boolean;
  status(): MaintenanceState | null;
  settled(): Promise<void>;
}

export function createMaintenanceSupervisor(
  initialOwner: object,
  dependencies: MaintenanceDependencies,
): MaintenanceSupervisor;
