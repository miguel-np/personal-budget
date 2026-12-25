export function withActualRuntimeLock<T>(root: string, operation: () => Promise<T>): Promise<T>;
