import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import { observeLocalChildExit } from '../../../scripts/start-local-approved.js';

describe('local launcher child completion', () => {
  it('resolves after disconnecting the readiness IPC channel and a normal process exit', async () => {
    const child = spawn(process.execPath, ['-e',
      "process.on('disconnect', () => process.exit(0)); process.send({ status: 'ready' });",
    ], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    try {
      const completed = observeLocalChildExit(child);
      await once(child, 'message');
      child.disconnect();
      await expect(completed).resolves.toBe(0);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }
  });

  it('preserves a nonzero exit code instead of declaring shutdown successful', async () => {
    const child = spawn(process.execPath, ['-e', 'process.exit(7)'], { stdio: 'ignore' });
    await expect(observeLocalChildExit(child)).resolves.toBe(7);
  });
});
