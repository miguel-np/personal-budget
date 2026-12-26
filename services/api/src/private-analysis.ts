import { issueLocalAnalysisPermission } from './local-analysis-permission.js';
import { privacyGateway } from './privacy-gateway.js';
import { PrivacyPolicyViolationError } from './privacy-policy.js';
import type { AiProviderAdapter } from './ai-provider.js';

export interface AnalysisScope {
  budgetKey: string;
  accountIds: readonly string[];
  currency: string;
  startDate: string;
  endDate: string;
  scopeRevision: string;
  modelId: string;
}

const purpose = 'financial-explanation';
const snapshot = (scope: AnalysisScope) => ({
  ...scope, purpose, origin: 'backend-effective-scope', destination: 'local', connectionId: 'ollama',
});

export function privateAnalysis(
  current: () => AnalysisScope, tools: readonly string[], signal: AbortSignal, refresh?: () => Promise<void>,
) {
  const scope = snapshot(current());
  const grant = issueLocalAnalysisPermission({ scope, tools, lifetimeMs: 60_000, maxReads: 4 });
  signal.addEventListener('abort', () => grant?.revoke(), { once: true });
  function deny(): never {
    grant?.revoke();
    throw new PrivacyPolicyViolationError(['invalid_context']);
  }
  function check() {
    if (signal.aborted || !grant?.validFor(snapshot(current()))) deny();
  }
  // Never reuse a permission after a failed read, denied context or provider error.
  let pending = false;
  async function guarded<T>(operation: () => Promise<T>) {
    if (pending) deny();
    pending = true;
    try {
      check();
      const value = await operation();
      check();
      return value;
    } catch (error) {
      grant?.revoke();
      throw error;
    } finally {
      pending = false;
    }
  }
  let remaining = 4;
  let inputBytes = 32_768;
  return {
    revoke: () => grant?.revoke(),
    async read<T>(tool: string, operation: () => Promise<T>) {
      return guarded(async () => {
        const read = grant?.beginRead(snapshot(current()), tool);
        if (!read?.allowed) return deny();
        const value = await operation();
        if (signal.aborted || !read.finish(snapshot(current())).accepted) deny();
        return value;
      });
    },
    async turn(provider: AiProviderAdapter, question: string, instructions: string, evidence?: string) {
      return guarded(async () => {
        inputBytes -= Buffer.byteLength(JSON.stringify([question, instructions, evidence]));
        if (inputBytes < 0 || provider.id !== 'ollama' || --remaining < 0) deny();
        const segments = [
          { content: question, classification: 'personal', trust: 'untrusted', source: 'user-input' },
          ...(evidence ? [{
            content: evidence, classification: 'financial', trust: 'untrusted', source: 'finance-core',
          } as const] : []),
        ] as const;
        const result = await privacyGateway.execute({
          destination: 'local', purpose, segments: [...segments, {
            content: instructions, source: 'backend-instructions', classification: 'public', trust: 'trusted',
          }],
        }, () => provider.generateText({
          model: scope.modelId, purpose, instructions, segments, maxOutputTokens: 256,
          beforeLocalSend: async () => {
            check();
            await refresh?.();
            check();
          },
        }, signal));
        if (result.provider !== 'ollama' || result.model !== scope.modelId) deny();
        return result.text;
      });
    },
  };
}
