import type { Stats } from 'node:fs';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

export const preparedName = '.fresh-actual-prepared.json';
export const attemptName = '.fresh-actual-attempted.json';
export const completedName = '.fresh-actual-completed.json';
export const recordSchema = z.object({
  version: z.literal(1), id: z.uuid(), passwordHash: z.string().regex(/^[a-f0-9]{64}$/u),
  runtime: z.record(z.string(), z.unknown()),
}).strict();
export const phaseSchema = z.object({ version: z.literal(1), id: z.uuid() }).strict();
export type FreshPrepared = z.infer<typeof recordSchema>;

export function privateOwned(info: Stats): boolean {
  return info.uid === process.getuid?.() && info.gid === process.getgid?.() && (info.mode & 0o077) === 0;
}
export async function readPrivateFreshFile(path: string): Promise<string | null> {
  const info = await lstat(path).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  });
  if (!info) return null;
  if (!info.isFile() || info.isSymbolicLink() || !privateOwned(info) || info.nlink !== 1 || info.size > 64 * 1024 || await realpath(path) !== path) {
    throw new Error('El registro de instalación no es un archivo privado válido. Consérvalo.');
  }
  return readFile(path, 'utf8');
}
export function freshMarkerPath(root: string, name: string): string {
  return join(root, '.local', 'hardened', name);
}
function parseRecord<T>(source: string, schema: z.ZodType<T>): T {
  try {
    const parsed = schema.safeParse(JSON.parse(source) as unknown);
    if (parsed.success) return parsed.data;
  } catch { /* Do not disclose record contents. */ }
  throw new Error('No se puede verificar el registro de primera instalación. No se reiniciará Actual.');
}
export async function readFreshRecord<T>(root: string, name: string, schema: z.ZodType<T>): Promise<T | null> {
  const raw = await readPrivateFreshFile(freshMarkerPath(root, name));
  return raw === null ? null : parseRecord(raw, schema);
}
export function assertFreshMarkerRuntime(expected: Readonly<Record<string, unknown>>, prepared: FreshPrepared): void {
  if (Object.keys(prepared.runtime).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([key, value]) => prepared.runtime[key] !== value)) {
    throw new Error('La instalación preparada corresponde a otra imagen o plataforma. Conserva los archivos.');
  }
}

/** Shared read-only admission guard for approved launchers and the API entry
 * point itself. No marker means an existing installation; never infer or
 * initialize credentials from it. Pending, partial or malformed state fails
 * before connecting to the ledger. */
export async function assertFreshInitializationState(
  root: string, getRuntime: () => Readonly<Record<string, unknown>>,
  getPrivateCredential: () => Promise<string | undefined>, inherited: string | undefined,
): Promise<void> {
  const prepared = await readFreshRecord(root, preparedName, recordSchema);
  const attempted = await readFreshRecord(root, attemptName, phaseSchema);
  const completed = await readFreshRecord(root, completedName, phaseSchema);
  if (!prepared && !attempted && !completed) return;
  if (!prepared || attempted?.id !== prepared.id || completed?.id !== prepared.id) {
    throw new Error('La primera instalación no se ha verificado. Si aún no la has iniciado, usa el comando de inicialización. No repitas un intento incierto.');
  }
  // Completion consumes initialization; an explicitly restored original
  // credential may differ from the one generated during initialization.
  assertFreshMarkerRuntime(getRuntime(), prepared);
  const current = await getPrivateCredential();
  if (!current || (inherited !== undefined && inherited !== current)) {
    throw new Error('La credencial exportada no coincide con la configuración privada. Conserva .env.');
  }
}
