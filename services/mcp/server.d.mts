import type { Interface as ReadlineInterface } from 'node:readline';

export type McpHandler = (message: unknown) => Promise<unknown>;

export interface McpHandlerOptions {
 fields?: Record<string, string[]>;
 allowedTools?: readonly string[];
}

export interface McpStdioOptions {
 inputStream?: NodeJS.ReadableStream;
 outputStream?: NodeJS.WritableStream;
 errorStream?: NodeJS.WritableStream;
 handler?: McpHandler;
}

export declare function createMcpHandler(options?: McpHandlerOptions): McpHandler;

export declare function filterAuthorizedPrompts<T extends { readonly name: string }>(
 candidates: readonly T[],
 requirements: ReadonlyMap<string, readonly string[]>,
 allowedToolNames: ReadonlySet<string>,
): T[];

export declare function startMcpStdio(options?: McpStdioOptions): ReadlineInterface | null;
