import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, opendir, realpath, type FileHandle } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';

const MAX_FILE_BYTES = 350_000;
const MAX_DIRECTORY_ENTRIES = 2_000;
const MAX_STATEMENTS = 200;
const MAX_SCAN_BYTES = 20_000_000;

export interface StatementFile {
  readonly name: string;
  readonly format: 'csv' | 'ofx';
  readonly size: number;
  readonly sha256: string;
}

function statementFormat(name: string): StatementFile['format'] | null {
  if (/\.csv$/i.test(name)) return 'csv';
  if (/\.(?:ofx|qfx)$/i.test(name)) return 'ofx';
  return null;
}

function assertFileName(name: string): void {
  if (!name || name === '.' || name === '..' || basename(name) !== name || /[\\/\0]/.test(name)) {
    throw new Error('El nombre del extracto no es válido.');
  }
}

export class StatementDirectory {
  private active = 0;
  private closing = false;
  private closePromise: Promise<void> | null = null;
  private notifyDrained: (() => void) | null = null;

  private constructor(private readonly handle: FileHandle) {}

  static async open(path: string): Promise<StatementDirectory> {
    if (process.platform !== 'linux') throw new Error('La vigilancia de extractos solo está disponible en Linux.');
    if (!isAbsolute(path)) throw new Error('Las carpetas de extractos deben configurarse con rutas absolutas.');
    const canonical = await realpath(path);
    if (canonical !== resolve(path)) throw new Error('La carpeta configurada no puede atravesar enlaces simbólicos.');
    const handle = await open(canonical, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      if (await realpath('/proc/self/fd/' + handle.fd) !== canonical) {
        throw new Error('La carpeta autorizada cambió durante su apertura.');
      }
      return new StatementDirectory(handle);
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closing = true;
    this.closePromise = (async () => {
      if (this.active > 0) await new Promise<void>((resolve) => { this.notifyDrained = resolve; });
      await this.handle.close();
    })();
    return this.closePromise;
  }

  private async withHandle<T>(action: () => Promise<T>): Promise<T> {
    if (this.closing) throw new Error('La autorización de la carpeta ya no está activa.');
    this.active += 1;
    try {
      return await action();
    } finally {
      this.active -= 1;
      if (this.active === 0) this.notifyDrained?.();
    }
  }

  async read(name: string): Promise<{ file: StatementFile; bytes: Buffer }> {
    assertFileName(name);
    const format = statementFormat(name);
    if (!format) throw new Error('El formato de extracto no está admitido.');
    return this.withHandle(() => this.readFile(name, format));
  }

  private async readFile(name: string, format: StatementFile['format']): Promise<{ file: StatementFile; bytes: Buffer }> {
    const file = await open(join('/proc/self/fd', String(this.handle.fd), name),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const before = await file.stat();
      if (!before.isFile()) throw new Error('El extracto no es un archivo regular.');
      if (before.size < 1 || before.size > MAX_FILE_BYTES) {
        throw new Error('El extracto está vacío o supera el límite de 350 KB.');
      }
      const bytes = Buffer.alloc(before.size + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
        if (bytesRead === 0) break;
        offset += bytesRead;
      }
      const after = await file.stat();
      if (offset !== before.size || before.size !== after.size || before.mtimeMs !== after.mtimeMs ||
          before.ctimeMs !== after.ctimeMs || before.ino !== after.ino || before.dev !== after.dev) {
        throw new Error('El extracto cambió durante la lectura; vuelve a intentarlo cuando termine la descarga.');
      }
      const contents = bytes.subarray(0, offset);
      return {
        file: { name, format, size: offset, sha256: createHash('sha256').update(contents).digest('hex') },
        bytes: contents,
      };
    } finally {
      await file.close();
    }
  }

  async scan(): Promise<readonly StatementFile[]> {
    return this.withHandle(() => this.scanFiles());
  }

  private async scanFiles(): Promise<readonly StatementFile[]> {
    const directory = await opendir('/proc/self/fd/' + this.handle.fd);
    const names: string[] = [];
    let examined = 0;
    for await (const entry of directory) {
      examined += 1;
      if (examined > MAX_DIRECTORY_ENTRIES) {
        throw new Error('La carpeta supera el límite de 2.000 entradas; utiliza una carpeta más pequeña.');
      }
      if (entry.isFile() && statementFormat(entry.name)) {
        assertFileName(entry.name);
        names.push(entry.name);
        if (names.length > MAX_STATEMENTS) {
          throw new Error('La carpeta supera el límite de 200 extractos; utiliza una carpeta más pequeña.');
        }
      }
    }
    names.sort();
    const files: StatementFile[] = [];
    let totalBytes = 0;
    for (const name of names) {
      const { file } = await this.read(name);
      totalBytes += file.size;
      if (totalBytes > MAX_SCAN_BYTES) {
        throw new Error('Los extractos superan el límite de 20 MB por exploración; utiliza una carpeta más pequeña.');
      }
      files.push(file);
    }
    return files;
  }
}
