import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertApprovedOwnerMarker } from './maintenance-approved-owner-marker.mjs';
import { serveOwnedApiChild } from './maintenance-owned-api-lifecycle.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const unavailable = () => new Error('Approved runtime owner could not be verified.');
export { assertApprovedOwnerMarker as assertApprovedOwnedApiMarker } from './maintenance-approved-owner-marker.mjs';

/** Dormant internal approved entry for the future owned launcher.
 * No CLI, env flag, listener or production call site is enabled here.
 */
export async function serveApprovedOwnedApiChild() {
  if (!process.connected || typeof process.send !== 'function') throw unavailable();
  // Reuse compiled API construction and canonical approved config; no Docker
  // command or user-provided path is accepted by this child.
  const {createLocalApiRuntime} = await import('../services/api/dist/local-api-runtime.js');
  const {nodeRuntimeFailure} = await import('../services/api/dist/node-runtime.js');
  const {readApprovedLocalConfig, assertEnrollment} = await import('./actual-runtime-preflight.ts');
  if (nodeRuntimeFailure(process.versions.node)) throw unavailable();
  serveOwnedApiChild(async (trustedRuntime, ownership) => {
    const config = await readApprovedLocalConfig(root);
    await assertEnrollment(root, config.runtime);
    await assertApprovedOwnerMarker(root, ownership.ownerBootId, config.runtime.identity, ownership.privatePort);
    const runtime = await createLocalApiRuntime(root, process.env, trustedRuntime);
    try {
      await assertApprovedOwnerMarker(root, ownership.ownerBootId, config.runtime.identity, ownership.privatePort);
      return runtime;
    } catch (error) {
      await runtime.close().catch(() => undefined);
      throw error;
    }
  }, 3000);
}
