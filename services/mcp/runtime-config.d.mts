export declare function isValidMcpTimeout(value: unknown): boolean;
export declare function isLoopbackApiUrl(value: string): boolean;
export declare const timeoutValid: boolean;
export declare const baseValid: boolean;
export declare const TIMEOUT: number;
export declare const base: string;
export declare function parseMcpAllowedTools(
  value: string | undefined,
  knownToolNames: readonly string[],
): { readonly valid: boolean; readonly allowedTools: readonly string[] };
