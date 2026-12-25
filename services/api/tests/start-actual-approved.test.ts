import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startApprovedActual } from '../../../scripts/start-actual-approved.js';

const preflight = vi.hoisted(() => ({
  readApprovedLocalConfig: vi.fn(),
  assertApprovedRuntime: vi.fn(),
  assertRuntimeContainer: vi.fn(),
  inspectApprovedContainer: vi.fn(),
  runApprovedDocker: vi.fn(),
}));
const provenance = vi.hoisted(() => ({ assertHardenedDataDirectory: vi.fn() }));
vi.mock('../../../scripts/actual-runtime-preflight.js', () => preflight);
vi.mock('../../../scripts/actual-runtime-provenance.js', () => provenance);
vi.mock('../../../scripts/actual-runtime-lock.mjs', () => ({
  withActualRuntimeLock: (_root: string, callback: () => Promise<unknown>) => callback(),
}));

const root = '/synthetic';
const dataDirectory = '/synthetic/.local/hardened/actual-server-data';
const operations: string[] = [];
const runtime = {};

beforeEach(() => {
  vi.resetAllMocks();
  operations.length = 0;
  preflight.readApprovedLocalConfig.mockResolvedValue({ dataDirectory });
  preflight.assertApprovedRuntime.mockResolvedValue(runtime);
  preflight.inspectApprovedContainer.mockResolvedValue('absent');
  preflight.assertRuntimeContainer.mockImplementation(async (_root: string, _runtime: unknown, _data: string, status: string) => {
    operations.push('verify:' + status);
  });
  preflight.runApprovedDocker.mockImplementation(async (_root: string, args: string[]) => {
    operations.push(args.join(' '));
    return { stdout: '', stderr: '' };
  });
  provenance.assertHardenedDataDirectory.mockResolvedValue(undefined);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })));
});

afterEach(() => vi.unstubAllGlobals());

describe('approved Actual startup sequencing', () => {
  it('creates without running and verifies stopped identity before starting the approved container', async () => {
    await startApprovedActual(root);
    expect(operations).toEqual([
      'compose create --no-build --pull never --no-recreate actual',
      'verify:stopped', 'compose start --wait --wait-timeout 120 actual', 'verify:running',
    ]);
    expect(provenance.assertHardenedDataDirectory).toHaveBeenCalledWith(dataDirectory, false);
  });

  it('never starts or stops a newly created unapproved container', async () => {
    preflight.assertRuntimeContainer.mockRejectedValueOnce(new Error('Unapproved container execution'));
    await expect(startApprovedActual(root)).rejects.toThrow('Unapproved container execution');
    expect(operations).toEqual(['compose create --no-build --pull never --no-recreate actual']);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('checks a stopped existing container again immediately before starting it', async () => {
    preflight.inspectApprovedContainer.mockResolvedValue('stopped');
    await startApprovedActual(root);
    expect(operations).toEqual([
      'verify:stopped', 'compose start --wait --wait-timeout 120 actual', 'verify:running',
    ]);
  });

  it('does not re-create, restart or stop an already running approved container', async () => {
    preflight.inspectApprovedContainer.mockResolvedValue('running');
    provenance.assertHardenedDataDirectory.mockRejectedValueOnce(new Error('marker mismatch'));
    await expect(startApprovedActual(root)).rejects.toThrow('marker mismatch');
    expect(operations).toEqual(['verify:running']);
    expect(preflight.inspectApprovedContainer).toHaveBeenCalledTimes(1);
  });

  it('stops only a newly started container whose running identity is still approved', async () => {
    preflight.inspectApprovedContainer.mockResolvedValueOnce('stopped').mockResolvedValueOnce('running');
    provenance.assertHardenedDataDirectory.mockRejectedValueOnce(new Error('marker mismatch'));
    await expect(startApprovedActual(root)).rejects.toThrow('marker mismatch');
    expect(operations).toEqual([
      'verify:stopped', 'compose start --wait --wait-timeout 120 actual', 'verify:running', 'compose stop actual',
    ]);
  });

  it('leaves a container with an unverified identity untouched even after a start attempt', async () => {
    preflight.inspectApprovedContainer.mockResolvedValueOnce('stopped').mockRejectedValueOnce(new Error('identity changed'));
    provenance.assertHardenedDataDirectory.mockRejectedValueOnce(new Error('marker mismatch'));
    await expect(startApprovedActual(root)).rejects.toThrow('identity changed');
    expect(operations).toEqual([
      'verify:stopped', 'compose start --wait --wait-timeout 120 actual', 'verify:running',
    ]);
  });
});
