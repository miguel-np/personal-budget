import { useEffect, useState } from 'react';

interface ExplanationTarget {
  id: string;
  fingerprint: string;
  period: { startDate: string; endDate: string };
  currency: string;
  accountScope: { mode: string; accountIds: readonly string[] };
}

export function findingExplanationKey(finding: ExplanationTarget): string | null {
  if (typeof finding.id !== 'string' || !finding.id.trim() ||
      typeof finding.fingerprint !== 'string' || !finding.fingerprint.trim()) return null;
  return JSON.stringify([finding.id, finding.fingerprint, finding.period.startDate, finding.period.endDate, finding.currency,
    finding.accountScope.mode, [...finding.accountScope.accountIds].sort()]);
}

interface Explanation {
  text: string | undefined;
  error?: string;
}
interface Session {
  scope: string;
  eligible: ReadonlySet<string>;
  entries: ReadonlyMap<string, Explanation>;
  pending: { key: string; token: symbol } | null;
}

function emptySession(scope = '', keys: readonly string[] = []): Session {
  return { scope, eligible: new Set(keys), entries: new Map(), pending: null };
}

export function createFindingExplanationSession(update: (value: Session) => void) {
  let current = emptySession();
  function publish(next: Session): void {
    current = next;
    update(next);
  }
  function reconcile(scope: string, keys?: readonly string[]): void {
    if (current.scope !== scope) {
      publish(emptySession(scope, keys));
    } else if (keys !== undefined) {
      const eligible = new Set(keys);
      const entries = new Map([...current.entries].filter(([key]) => eligible.has(key)));
      const pending = current.pending && eligible.has(current.pending.key) ? current.pending : null;
      publish({ scope, eligible, entries, pending });
    }
  }
  function settle(token: symbol, key: string, outcome: Explanation): void {
    if (current.pending?.token !== token) return;
    publish({ ...current, entries: new Map(current.entries).set(key, outcome), pending: null });
  }
  async function request(scope: string, key: string, load: () => Promise<string>): Promise<void> {
    if (scope !== current.scope || !current.eligible.has(key) || current.pending) return;
    const token = Symbol();
    const entries = new Map(current.entries);
    entries.set(key, { text: entries.get(key)?.text });
    publish({ ...current, pending: { key, token }, entries });
    let outcome: Explanation;
    try {
      outcome = { text: await load() };
    } catch (cause) {
      outcome = { text: entries.get(key)?.text,
        error: cause instanceof Error ? cause.message : 'La explicación local no está disponible.' };
    }
    settle(token, key, outcome);
  }
  function dispose(): void { current = emptySession(); }
  return { reconcile, request, dispose };
}

export function useFindingExplanations() {
  const [state, setState] = useState(emptySession);
  const [session] = useState(() => createFindingExplanationSession(setState));
  useEffect(() => session.dispose, [session]);
  return { state, reconcile: session.reconcile, request: session.request };
}
