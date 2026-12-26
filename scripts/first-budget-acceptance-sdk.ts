import type { ActualApiContract } from '../services/actual-adapter/src/index.js';

let persistenceScopeActive = false;

/**
 * Only used by the already-guarded, disposable native acceptance fixture.
 * Actual SDK 26.12 savePrefs intentionally skips metadata.json in NODE_ENV=test.
 * Exercise its real persistence during the original runImport (one upload), then
 * restore the test environment before the independent identity/readback checks.
 */
export function withNativeRunImportPersistence(api: ActualApiContract): ActualApiContract {
  const runImport = api.runImport;
  if (!runImport) return api;
  api.runImport = async (name, callback) => {
    const previous = process.env.NODE_ENV;
    if (previous !== 'test' || persistenceScopeActive) {
      throw new Error('SDK persistence scope requires the exclusive native synthetic test fixture.');
    }
    persistenceScopeActive = true;
    try {
      process.env.NODE_ENV = 'production';
      await runImport(name, callback);
    } finally {
      process.env.NODE_ENV = previous;
      persistenceScopeActive = false;
    }
  };
  return api;
}
