export declare function invoke(name: string, args: unknown): Promise<unknown>;
export declare function createExecutor(read: (path: string, options?: { method?: string; body?: unknown }) => Promise<unknown>): typeof invoke;
