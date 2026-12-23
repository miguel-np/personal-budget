import { createHash, randomUUID } from 'node:crypto';

const previewLifetimeMs = 5 * 60_000;
const maxPendingPreviews = 256;

export function createPreviewConfirmations(now: () => number = () => performance.now()) {
  const pending = new Map<string, { fingerprint: string; expiresAt: number }>();
  const fingerprint = (binding: readonly unknown[]) =>
    createHash('sha256').update(JSON.stringify(binding)).digest('hex');

  return {
    issue(binding: readonly unknown[]) {
      const current = now();
      for (const [id, preview] of pending) {
        if (preview.expiresAt <= current) pending.delete(id);
      }
      if (pending.size >= maxPendingPreviews) return undefined;
      const id = randomUUID();
      if (pending.has(id)) return undefined;
      pending.set(id, { fingerprint: fingerprint(binding), expiresAt: current + previewLifetimeMs });
      return id;
    },
    discard(id: string) { pending.delete(id); },
    consume(id: string | undefined, binding: readonly unknown[]) {
      if (!id) return false;
      const preview = pending.get(id);
      if (!preview) return false;
      // Synchronous lookup and removal: no other request can claim this preview.
      pending.delete(id);
      return preview.expiresAt > now() && preview.fingerprint === fingerprint(binding);
    },
  };
}
