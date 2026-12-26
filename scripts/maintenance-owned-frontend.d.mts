export interface OwnedApiCapability {
  readonly bootId: string;
  readonly port: number;
  readonly key: Buffer;
}
export interface OwnedFrontendOptions {
  readonly owner: OwnedApiCapability;
  readonly frontendPort: number;
  readonly magicDnsOrigin?: string;
  readonly localAccessToken?: string;
  readonly allowedOrigins: readonly string[];
  readonly readStatus: () => unknown;
  /** Trusted owner/config assertion before opening or rotating forwarding. */
  readonly assertOwner?: (privatePort: number) => Promise<void>;
  /** Trusted internal fixture root; never supplied by IPC or user configuration. */
  readonly webRoot?: string;
}
export interface OwnedFrontend {
  readonly bootId: string;
  readonly inFlightCount: number;
  readonly forwarding: boolean;
  pause(timeoutMs?: number): Promise<boolean>;
  resume(previousBootId: string, candidate: OwnedApiCapability): Promise<boolean>;
  retire(): void;
  close(): Promise<void>;
}
export function startOwnedFrontend(options: OwnedFrontendOptions): Promise<OwnedFrontend>;
