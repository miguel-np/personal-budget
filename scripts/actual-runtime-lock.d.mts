declare const runtimeLockLeaseBrand: unique symbol;

/** Opaque same-process lease; exists only while the original callback runs. */
export interface ActualRuntimeLockLease {
  readonly [runtimeLockLeaseBrand]: true;
}

export function withActualRuntimeLock<T>(root: string, operation: () => Promise<T>): Promise<T>;
export function withActualRuntimeLockLease<T>(root: string, operation: (lease: ActualRuntimeLockLease) => Promise<T>): Promise<T>;
export function assertActualRuntimeLockHeld(root: string, lease: unknown): Promise<void>;
