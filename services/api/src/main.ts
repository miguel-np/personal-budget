import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nodeRuntimeFailure } from './node-runtime.js';
import { safeStartupFailure } from './startup-diagnostics.js';
import { createLocalApiRuntime } from './local-api-runtime.js';

const moduleDirectory = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(moduleDirectory, '../../..');

async function main(): Promise<void> {
  const blocked = nodeRuntimeFailure(process.versions.node);
  if (blocked) {
    process.stderr.write(blocked + '\n');
    process.exitCode = 1;
    return;
  }
  const runtime = await createLocalApiRuntime(repositoryRoot, process.env);
  const { app, config } = runtime;

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, 'Stopping local API.');
    try {
      await runtime.close();
      process.exitCode = 0;
    } catch {
      process.exitCode = 1;
    }
  };
  process.once('SIGINT', () => { void shutdown('SIGINT'); });
  process.once('SIGTERM', () => { void shutdown('SIGTERM'); });

  await app.listen({ host: config.host, port: config.port });
  app.log.info({ host: config.host, port: config.port }, 'Local API is listening.');
}

main().catch((error: unknown) => {
  process.stderr.write('personal-budget API failed to start; ' + safeStartupFailure(error) + '. Verify local configuration.\n');
  process.exitCode = 1;
});
