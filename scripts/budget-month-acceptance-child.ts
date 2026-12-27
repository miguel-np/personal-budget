import { execFileSync } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, mkdtemp, open, realpath, rm, type FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { sameFile } from './maintenance-rotation-files.js';

const outputLimit = 1024 * 1024;
const denialMarker = 'OFFLINE_SECCOMP_SOCKET_DENIAL_OK';
const stageMarkers = ['fixture-preflight', 'sdk-initialized', 'synthetic-seeded', 'monthly-readback'] as const;
type Stage = 'capture' | 'network-denial' | 'fixture-start' | typeof stageMarkers[number];

export class OfflineBudgetMonthChildError extends Error {
  constructor(readonly stage: Stage) {
    super('Offline synthetic budget acceptance failed at ' + stage + '.');
  }
}

async function openCapture(directory: string, name: string, handles: FileHandle[]): Promise<FileHandle> {
  const handle = await open(join(directory, name), constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  handles.push(handle);
  const info = await handle.stat({ bigint: true });
  if (!info.isFile() || info.uid !== BigInt(process.getuid!()) || info.nlink !== 1n || (info.mode & 0o777n) !== 0o600n || info.size !== 0n) {
    throw new OfflineBudgetMonthChildError('capture');
  }
  return handle;
}

async function readCapture(handle: FileHandle): Promise<string> {
  const before = await handle.stat({ bigint: true });
  if (!before.isFile() || before.uid !== BigInt(process.getuid!()) || before.nlink !== 1n ||
      (before.mode & 0o777n) !== 0o600n || before.size > BigInt(outputLimit)) throw new OfflineBudgetMonthChildError('capture');
  const bytes = Buffer.alloc(Number(before.size));
  const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
  if (bytesRead !== bytes.length || !sameFile(before, await handle.stat({ bigint: true }))) throw new OfflineBudgetMonthChildError('capture');
  return bytes.toString('utf8');
}

/** Node's pipe stdio uses socketpairs on Linux. Use exclusively created regular
 * files outside the initially empty SDK fixture instead. The Python guard
 * still refuses all inherited sockets and denies network syscalls. Read only
 * bounded output and report fixed stage markers, not child error text. */
export async function runOfflineBudgetMonthChild(root: string, disposable: string, mode: 'envelope' | 'tracking', sdkUrl: string): Promise<void> {
  const outputDirectory = await mkdtemp(join(dirname(disposable), 'budget-month-output-'));
  const handles: FileHandle[] = [];
  try {
    const info = await lstat(outputDirectory);
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid?.() ||
        (info.mode & 0o777) !== 0o700 || await realpath(outputDirectory) !== outputDirectory) throw new OfflineBudgetMonthChildError('capture');
    const stdout = await openCapture(outputDirectory, 'stdout', handles);
    const stderr = await openCapture(outputDirectory, 'stderr', handles);
    let exited = true;
    try {
      execFileSync('/usr/bin/python3', [
        join(root, 'scripts', 'deny-network-budget-month-synthetic.py'), process.execPath,
        join(root, 'scripts', 'budget-month-offline-fixture.mjs'), disposable, mode, sdkUrl,
      ], {
        env: { HOME: disposable, TMPDIR: disposable, PATH: '/usr/bin:/bin', NODE_ENV: 'production', PB_OFFLINE_SYNTHETIC_ACCEPTANCE: '1' },
        stdio: ['ignore', stdout.fd, stderr.fd], timeout: 120_000,
      });
    } catch { exited = false; }
    const output = (await readCapture(stdout)).split('\n');
    await readCapture(stderr); // Bound and verify the captured error without releasing any text.
    if (!output.includes(denialMarker)) throw new OfflineBudgetMonthChildError('network-denial');
    const proofMarkers = ['PB_BUDGET_SIGN_OFFLINE_ENGINE_OK: ', 'PB_BUDGET_CATEGORY_NET_OFFLINE_ENGINE_OK: '];
    if (!exited || !proofMarkers.every(marker => output.includes(marker + mode))) {
      const stage = stageMarkers.findLast(value => output.includes('PB_BUDGET_MONTH_STAGE: ' + value)) ?? 'fixture-start';
      throw new OfflineBudgetMonthChildError(stage);
    }
  } finally {
    const closed = await Promise.allSettled(handles.map(handle => handle.close()));
    await rm(outputDirectory, { recursive: true, force: true });
    if (closed.some(result => result.status === 'rejected')) throw new OfflineBudgetMonthChildError('capture');
  }
}
