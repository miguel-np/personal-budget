import { describe, expect, it, vi } from 'vitest';
import { startFreshActual } from '../../../scripts/start-actual-fresh.js';
import type { ApprovedLocalConfig, ValidatedActualRuntime } from '../../../scripts/actual-runtime-preflight.js';

type Dependencies = NonNullable<Parameters<typeof startFreshActual>[1]>;
function fixture() {
  const events: string[] = [];
  const runtime = {} as ValidatedActualRuntime;
  const config = { runtime, dataDirectory: '/synthetic/data', values: {} } as ApprovedLocalConfig;
  const admission = { id: 'synthetic-id', password: 'synthetic-secret' };
  const deps: Dependencies = {
    readConfig: vi.fn(async () => config),
    lock: async (_root, callback) => callback(),
    admit: vi.fn(async () => admission),
    runtime: vi.fn(async () => runtime),
    inspect: vi.fn(async (): Promise<'absent' | 'stopped' | 'running'> => 'absent'),
    assertContainer: vi.fn(async (_root, _runtime, _directory, status) => { events.push('assert:' + status); }),
    freePort: vi.fn(async port => { events.push('port:' + port); }),
    recordAttempt: vi.fn(async () => { events.push('attempt'); }),
    docker: vi.fn(async (_root, args) => { events.push(args.join(' ')); return { stdout: '', stderr: '' }; }),
    health: vi.fn(async () => { events.push('health'); }),
    verifyCredential: vi.fn(async () => { events.push('credential'); }),
    initialize: vi.fn(async () => { events.push('initialize'); }),
    request: vi.fn(async () => { throw new Error('No network in admission tests'); }),
    complete: vi.fn(async () => { events.push('complete'); }),
  };
  return { deps, events, admission, runtime };
}

describe('explicit first-install launcher', () => {
  it('writes durable attempt before Docker, checks exact stopped/running identities, then authenticates once', async () => {
    const { deps, events, admission } = fixture();
    await startFreshActual('/synthetic', deps);
    expect(events).toEqual([
      'port:5006', 'port:3000', 'port:4173', 'attempt',
      'compose create --no-build --pull never --no-recreate actual', 'assert:stopped', 'compose start actual',
      'health', 'credential', 'assert:running', 'initialize', 'complete',
    ]);
    expect(deps.initialize).toHaveBeenCalledExactlyOnceWith(deps.request, admission.password);
  });

  it('rejects an existing container before attempt or any Docker mutation', async () => {
    const { deps } = fixture();
    vi.mocked(deps.inspect).mockResolvedValue('stopped');
    await expect(startFreshActual('/synthetic', deps)).rejects.toThrow(/Ya existe/);
    expect(deps.recordAttempt).not.toHaveBeenCalled();
    expect(deps.docker).not.toHaveBeenCalled();
    expect(deps.initialize).not.toHaveBeenCalled();
  });

  it('does not start if port or durable attempt is unavailable', async () => {
    const { deps } = fixture();
    vi.mocked(deps.freePort).mockRejectedValueOnce(new Error('busy'));
    await expect(startFreshActual('/synthetic', deps)).rejects.toThrow();
    expect(deps.recordAttempt).not.toHaveBeenCalled();
    vi.mocked(deps.recordAttempt).mockRejectedValueOnce(new Error('failed durable marker'));
    await expect(startFreshActual('/synthetic', deps)).rejects.toThrow();
    expect(deps.docker).not.toHaveBeenCalled();
  });

  it('never retries an uncertain POST, never writes completion and stops only the approved running container', async () => {
    const { deps, events } = fixture();
    vi.mocked(deps.inspect).mockResolvedValueOnce('absent').mockResolvedValueOnce('running');
    vi.mocked(deps.initialize).mockRejectedValueOnce(new Error('synthetic-secret should not be disclosed'));
    await expect(startFreshActual('/synthetic', deps)).rejects.toThrow(/No se pudo verificar/);
    expect(deps.initialize).toHaveBeenCalledTimes(1);
    expect(deps.complete).not.toHaveBeenCalled();
    expect(events.at(-1)).toBe('compose stop actual');
    vi.mocked(deps.admit).mockRejectedValueOnce(new Error('previous attempt'));
    await expect(startFreshActual('/synthetic', deps)).rejects.toThrow(/previous attempt/);
    expect(deps.initialize).toHaveBeenCalledTimes(1);
  });

  it('does not POST when identity or private credential changed after startup', async () => {
    const { deps } = fixture();
    vi.mocked(deps.verifyCredential).mockRejectedValueOnce(new Error('credential changed'));
    vi.mocked(deps.inspect).mockResolvedValueOnce('absent').mockRejectedValueOnce(new Error('identity changed'));
    await expect(startFreshActual('/synthetic', deps)).rejects.toThrow(/No se pudo verificar/);
    expect(deps.initialize).not.toHaveBeenCalled();
    expect(deps.complete).not.toHaveBeenCalled();
    expect(deps.docker).toHaveBeenCalledTimes(2);
  });
});
