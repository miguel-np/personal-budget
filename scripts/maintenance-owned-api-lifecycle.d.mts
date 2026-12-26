import type { TrustedApiRuntime } from '../services/api/src/app.js';
import type { createLocalApiRuntime } from '../services/api/src/local-api-runtime.js';

type LocalRuntime = Awaited<ReturnType<typeof createLocalApiRuntime>>;
export function serveOwnedApiChild(createRuntime: (trusted: TrustedApiRuntime, ownership: Readonly<{ ownerBootId: string; bootId: string; privatePort: number }>) => Promise<LocalRuntime>, port: number): void;
