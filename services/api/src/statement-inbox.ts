import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { ImportRecord } from '@personal-budget/finance-core';
import { createPreviewConfirmations } from './preview-confirmations.js';
import { StatementDirectory } from './statement-files.js';

const EntrySchema = z.object({
  id: z.string().uuid(), folderId: z.string().regex(/^[a-f0-9]{64}$/),
  name: z.string().min(1).max(255).refine((name) => name !== '.' && name !== '..' && !/[\\/\0]/.test(name)),
  format: z.enum(['csv', 'ofx']), size: z.number().int().min(1).max(350_000),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  status: z.enum(['new', 'validating', 'prepared', 'review', 'partial', 'unknown', 'confirmed', 'imported']),
  needsReview: z.boolean(), previewHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  writeHashes: z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(4_000).optional(),
}).strict();
const MAX_PENDING_MANUAL_IMPORTS = 256;
const ManualPendingSchema = z.record(z.string().regex(/^[a-f0-9]{64}$/), z.string().uuid())
  .refine((pending) => Object.keys(pending).length <= MAX_PENDING_MANUAL_IMPORTS);
const StateSchema = z.object({
  version: z.literal(1), salt: z.string().regex(/^[a-f0-9]{64}$/), entries: z.array(EntrySchema).max(10_000),
  manualPending: ManualPendingSchema.optional(),
}).strict().refine((state) => new Set(state.entries.map((entry) => entry.id)).size === state.entries.length);
type Entry = z.infer<typeof EntrySchema>;
type State = z.infer<typeof StateSchema>;
const MAX_INDEX_BYTES = 16 * 1024 * 1024;

export class InboxError extends Error {
  constructor(readonly code: string, message: string, readonly status = 409) { super(message); }
}
interface Authorization { directory: StatementDirectory; timer: NodeJS.Timeout }

/** All state mutations and imports are serialized within one budget partition. */
export class StatementInbox {
  private readonly queues = new Map<string, Promise<void>>();
  private readonly manualPreviews = createPreviewConfirmations();
  private readonly initialized = new Set<string>();
  private readonly authorizations = new Map<string, Authorization>();
  private readonly generations = new Map<string, number>();
  private readonly scanErrors = new Map<string, { folderId: string; code: string; message: string }>();
  private readonly persistenceErrors = new Set<string>();
  private closing = false;

  constructor(private readonly folders: readonly string[], private readonly currentBudget: () => string) {}

  private enqueue<T>(budget: string, work: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(budget) ?? Promise.resolve();
    const result = previous.then(work);
    const tail = result.then(() => undefined, () => undefined);
    this.queues.set(budget, tail);
    void tail.then(() => { if (this.queues.get(budget) === tail) this.queues.delete(budget); });
    return result;
  }
  serialize<T>(budget: string, work: () => Promise<T>): Promise<T> {
    return this.enqueue(budget, async () => { this.assertBudget(budget); return work(); });
  }
  private assertBudget(budget: string): void {
    if (this.closing || budget !== this.currentBudget()) throw new InboxError('INBOX_INACTIVE', 'El presupuesto o la autorización ya no están activos.');
  }
  private key(budget: string, id: string): string { return budget + '\0' + id; }
  private reportScanError(budget: string, id: string): void {
    this.scanErrors.set(this.key(budget, id), { folderId: id, code: 'INBOX_SCAN_FAILED',
      message: 'No se pudo explorar la carpeta. Comprueba los permisos, los nombres y los límites de archivos y vuelve a explorar.' });
  }
  private id(state: State, path: string): string {
    return createHmac('sha256', Buffer.from(state.salt, 'hex')).update(path).digest('hex');
  }
  private recordHashes(state: State, records: readonly ImportRecord[]): string[] {
    return [...new Set(records.flatMap((record) => [
      ...(record.imported_id ? [this.id(state, 'imported-id\0' + record.imported_id)] : []),
      ...(record.payee_name ? [this.id(state, 'record\0' + JSON.stringify([record.date, record.amount, record.payee_name.trim()]))] : []),
    ]))];
  }
  private assertNoInboxOverlap(state: State, records: readonly ImportRecord[]): void {
    const hashes = new Set(this.recordHashes(state, records));
    if (state.entries.some((entry) =>
      (entry.needsReview || ['review', 'partial', 'unknown', 'confirmed'].includes(entry.status)) &&
      (!entry.writeHashes || entry.writeHashes.some((hash) => hashes.has(hash))))) {
      throw new InboxError('INBOX_REVIEW_REQUIRED',
        'Hay un extracto pendiente de revisión que puede contener estos movimientos. Revísalo y vuelve a importarlo desde la bandeja.');
    }
  }
  /** Called inside serialize so the journal is saved before the adapter can write. */
  async executeManual<T>(
    budget: string, request: { accountId: string; expectedMovementContext?: string | undefined; manualStatement: boolean;
      manualReviewToken?: string | undefined; reviewAcknowledged: boolean },
    records: readonly ImportRecord[], dryRun: boolean, run: () => Promise<T>, hasErrors: (result: T) => boolean,
  ): Promise<{ result: T; manualReviewToken?: string }> {
    const state = await this.load(budget);
    const pending = state.manualPending ??= {};
    // IDs identify the imported rows even if display fields or ordering changed.
    const ids = [...new Set(records.map(record => record.imported_id))].sort();
    const fingerprint = this.id(state, 'manual-import\0' + JSON.stringify([request.accountId, ids]));
    const attempt = pending[fingerprint];
    const binding = [budget, request.expectedMovementContext, fingerprint, attempt, records];
    if (dryRun) {
      const result = await run();
      if (!attempt || hasErrors(result)) return { result };
      const token = this.manualPreviews.issue(binding);
      if (!token) throw new InboxError('IMPORT_REVIEW_BUSY', 'Hay demasiadas revisiones abiertas. Vuelve a previsualizar en unos minutos.', 503);
      return { result, manualReviewToken: token };
    }

    if (this.persistenceErrors.has(budget)) throw new InboxError('INBOX_PERSISTENCE_FAILED', 'Revisa el almacenamiento y reinicia el servidor antes de importar.', 503);
    this.assertNoInboxOverlap(state, records);
    this.requireManualReview(request, attempt, binding);
    if (!request.manualStatement && !attempt) return { result: await run() };
    if (!attempt && Object.keys(pending).length >= MAX_PENDING_MANUAL_IMPORTS) {
      throw new InboxError('IMPORT_REVIEW_LIMIT', 'Hay demasiadas importaciones pendientes. Resuelve una revisión existente antes de importar otro extracto.', 503);
    }
    pending[fingerprint] = randomUUID();
    await this.save(budget, state);
    const result = await run();
    if (!hasErrors(result)) {
      delete pending[fingerprint];
      await this.save(budget, state);
    }
    return { result };
  }

  private requireManualReview(
    request: { manualReviewToken?: string | undefined; reviewAcknowledged: boolean },
    attempt: string | undefined, binding: readonly unknown[],
  ): void {
    if (!attempt && !request.manualReviewToken) return;
    if (attempt && request.reviewAcknowledged && this.manualPreviews.consume(request.manualReviewToken, binding)) return;
    throw new InboxError('IMPORT_MANUAL_REVIEW_REQUIRED', 'Vuelve a previsualizar el extracto y confirma la revisión de los movimientos antes de reenviarlo.');
  }
  private async save(budget: string, state: State): Promise<void> {
    const target = join(budget, 'statement-inbox.json');
    const temporary = join(budget, '.statement-inbox-' + randomUUID());
    let file;
    try {
      await mkdir(budget, { recursive: true, mode: 0o700 });
      const contents = JSON.stringify(state);
      if (Buffer.byteLength(contents) > MAX_INDEX_BYTES) throw new Error('Statement inbox index exceeds its limit.');
      file = await open(temporary, 'wx', 0o600);
      await file.writeFile(contents);
      await file.sync();
      await file.close();
      file = undefined;
      await rename(temporary, target);
      // Windows does not support opening directories for fsync through Node's file handles.
      // The index file itself is synced before the atomic rename on every platform; directory
      // fsync adds crash-durability on POSIX, but must not turn a successful Windows write into a 503.
      if (process.platform !== 'win32') {
        const directory = await open(budget, 'r');
        try { await directory.sync(); } finally { await directory.close(); }
      }
    } catch {
      this.persistenceErrors.add(budget);
      throw new InboxError('INBOX_PERSISTENCE_FAILED', 'No se pudo guardar el estado de la bandeja. Revisa el almacenamiento y reinicia el servidor.', 503);
    } finally {
      await file?.close().catch(() => undefined);
      await unlink(temporary).catch(() => undefined);
    }
  }
  private async load(budget: string): Promise<State> {
    let state: State;
    try {
      const file = await open(join(budget, 'statement-inbox.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size > MAX_INDEX_BYTES) throw new Error('Invalid statement inbox index.');
        const buffer = Buffer.alloc(stat.size + 1);
        let offset = 0;
        while (offset < buffer.length) {
          const result = await file.read(buffer, offset, buffer.length - offset, offset);
          if (!result.bytesRead) break;
          offset += result.bytesRead;
        }
        const after = await file.stat();
        if (offset !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs ||
            after.ctimeMs !== stat.ctimeMs || after.ino !== stat.ino || after.dev !== stat.dev) {
          throw new Error('Statement inbox index changed during reading.');
        }
        state = StateSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, offset))));
      } finally { await file.close(); }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new InboxError('INBOX_INDEX_INVALID', 'No se puede leer el índice de la bandeja. Revisa o restaura el estado local.', 503);
      }
      state = { version: 1, salt: randomBytes(32).toString('hex'), entries: [] };
      await this.save(budget, state);
    }
    if (!this.initialized.has(budget)) {
      let dirty = false;
      for (const entry of state.entries) {
        if (entry.status === 'confirmed') { entry.status = 'unknown'; entry.needsReview = true; dirty = true; }
        else if (entry.status === 'validating' || entry.status === 'prepared') {
          entry.status = 'review'; entry.needsReview = true; dirty = true;
        }
        if (entry.previewHash) { delete entry.previewHash; dirty = true; }
      }
      if (dirty) await this.save(budget, state);
      this.initialized.add(budget);
    }
    return state;
  }
  private folder(state: State, id: string): string {
    const path = this.folders.find((item) => this.id(state, item) === id);
    if (!path) throw new InboxError('INBOX_FOLDER_NOT_FOUND', 'La carpeta no está configurada.', 404);
    return path;
  }
  private entry(state: State, id: string): Entry {
    const entry = state.entries.find((item) => item.id === id);
    if (!entry) throw new InboxError('INBOX_STATEMENT_NOT_FOUND', 'No se encontró el extracto.', 404);
    return entry;
  }
  private authorization(budget: string, folderId: string): Authorization {
    this.assertBudget(budget);
    const auth = this.authorizations.get(this.key(budget, folderId));
    if (!auth) throw new InboxError('INBOX_FOLDER_PAUSED', 'La carpeta no está autorizada.');
    return auth;
  }
  private async readEntry(budget: string, state: State, entry: Entry): Promise<Buffer> {
    this.folder(state, entry.folderId);
    const auth = this.authorization(budget, entry.folderId);
    let result: Awaited<ReturnType<StatementDirectory['read']>>;
    try { result = await auth.directory.read(entry.name); }
    catch { throw new InboxError('INBOX_FILE_UNAVAILABLE', 'No se puede leer el extracto autorizado; comprueba el archivo y vuelve a explorar.'); }
    if (this.authorization(budget, entry.folderId) !== auth) throw new InboxError('INBOX_FOLDER_PAUSED', 'La autorización cambió.');
    if (result.file.sha256 !== entry.digest || result.file.size !== entry.size) {
      throw new InboxError('INBOX_FILE_CHANGED', 'El extracto ha cambiado; vuelve a explorar y revisar.');
    }
    return result.bytes;
  }
  async list(budget: string) {
    return this.enqueue(budget, async () => {
      this.assertBudget(budget);
      const state = await this.load(budget);
      this.assertBudget(budget);
      return {
        folders: this.folders.map((path, index) => {
          const id = this.id(state, path);
          return { id, label: 'Carpeta ' + (index + 1), enabled: this.authorizations.has(this.key(budget, id)) };
        }),
        statements: state.entries.map(({ id, folderId, name, format, size, status, needsReview }) =>
          ({ id, folderId, name, format, size, status, needsReview })),
      };
    });
  }
  errors(budget: string) {
    this.assertBudget(budget);
    const errors = [...this.scanErrors.entries()].filter(([key]) => key.startsWith(budget + '\0')).map(([, value]) => value);
    if (this.persistenceErrors.has(budget)) errors.push({ folderId: '', code: 'INBOX_PERSISTENCE_FAILED',
      message: 'No se pudo guardar el estado de la bandeja. Revisa el almacenamiento y reinicia el servidor.' });
    return { errors };
  }
  async enable(budget: string, id: string): Promise<void> {
    const key = this.key(budget, id);
    const generation = this.generations.get(key) ?? 0;
    await this.enqueue(budget, async () => {
      this.assertBudget(budget);
      if ((this.generations.get(key) ?? 0) !== generation) throw new InboxError('INBOX_FOLDER_PAUSED', 'La autorización cambió.');
      const state = await this.load(budget);
      const path = this.folder(state, id);
      if (this.authorizations.has(this.key(budget, id))) return;
      const directory = await StatementDirectory.open(path);
      try {
        this.assertBudget(budget);
        if ((this.generations.get(key) ?? 0) !== generation) throw new InboxError('INBOX_FOLDER_PAUSED', 'La autorización cambió.');
        const timer = setInterval(() => {
          if (budget !== this.currentBudget() || this.closing) {
            void this.pause(budget, id).catch(() => this.reportScanError(budget, id));
            return;
          }
          void this.scan(budget, id).catch(() => this.reportScanError(budget, id));
        }, 30_000);
        timer.unref();
        this.authorizations.set(this.key(budget, id), { directory, timer });
      } catch (error) { await directory.close(); throw error; }
    });
  }
  async pause(budget: string, id: string): Promise<void> {
    const key = this.key(budget, id);
    const generation = (this.generations.get(key) ?? 0) + 1;
    this.generations.set(key, generation);
    const auth = this.authorizations.get(key);
    if (auth) {
      this.authorizations.delete(key);
      clearInterval(auth.timer);
      await auth.directory.close();
    }
    try { await this.enqueue(budget, async () => { const state = await this.load(budget); this.folder(state, id); }); }
    finally { if (this.generations.get(key) === generation) this.generations.delete(key); }
  }
  async scan(budget: string, id: string): Promise<void> {
    let known = false;
    try {
      await this.enqueue(budget, async () => {
      const state = await this.load(budget);
      this.folder(state, id);
      known = true;
      const auth = this.authorization(budget, id);
      const files = await auth.directory.scan();
      if (this.authorization(budget, id) !== auth) throw new InboxError('INBOX_FOLDER_PAUSED', 'La autorización cambió.');
      let changed = false;
      for (const file of files) {
        const existing = state.entries.find((entry) => entry.digest === file.sha256);
        if (existing) {
          if (existing.folderId !== id && !this.authorizations.has(this.key(budget, existing.folderId))) {
            existing.folderId = id;
            existing.name = file.name;
            existing.format = file.format;
            changed = true;
          } else if (existing.folderId === id && !files.some((item) => item.name === existing.name && item.sha256 === existing.digest)) {
            existing.name = file.name;
            existing.format = file.format;
            changed = true;
          }
          continue;
        }
        if (state.entries.length >= 10_000) throw new InboxError('INBOX_LIMIT', 'La bandeja ha alcanzado su límite.');
        state.entries.push({ id: randomUUID(), folderId: id, name: file.name, format: file.format,
          size: file.size, digest: file.sha256, status: 'new', needsReview: false });
        changed = true;
      }
      if (changed) await this.save(budget, state);
      });
      this.scanErrors.delete(this.key(budget, id));
    } catch (error) {
      if (known || this.authorizations.has(this.key(budget, id))) this.reportScanError(budget, id);
      throw error;
    }
  }
  async file(budget: string, id: string): Promise<Buffer> {
    return this.enqueue(budget, async () => {
      const state = await this.load(budget);
      return this.readEntry(budget, state, this.entry(state, id));
    });
  }
  private async beginPreview(budget: string, state: State, entry: Entry, related: readonly Entry[], requiresReview: boolean): Promise<void> {
    if (entry.status === 'new' && !entry.needsReview && !entry.writeHashes) entry.writeHashes = [];
    entry.needsReview ||= requiresReview;
    for (const item of related) {
      if (item !== entry && item.previewHash) {
        delete item.previewHash;
        item.status = item.needsReview ? 'review' : 'new';
      }
    }
    entry.status = 'validating';
    delete entry.previewHash;
    await this.save(budget, state);
  }
  async execute<T>(
    budget: string, id: string, dryRun: boolean, reviewAcknowledged: boolean,
    payload: unknown, records: readonly ImportRecord[], validate: (bytes: Buffer, format: Entry['format'], name: string) => Promise<void>,
    run: () => Promise<T>, hasErrors: (result: T) => boolean,
  ): Promise<T> {
      const state = await this.load(budget);
      if (this.persistenceErrors.has(budget)) throw new InboxError('INBOX_PERSISTENCE_FAILED', 'Revisa el almacenamiento y reinicia el servidor antes de importar.', 503);
      const entry = this.entry(state, id);
      const related = state.entries.filter((item) => item.digest === entry.digest);
      const bytes = await this.readEntry(budget, state, entry);
      await validate(bytes, entry.format, entry.name);
      this.authorization(budget, entry.folderId);
      const hash = createHash('sha256').update(JSON.stringify([entry.digest, payload])).digest('hex');
      if (related.some((item) => item.status === 'imported')) throw new InboxError('INBOX_ALREADY_IMPORTED', 'El extracto ya se ha importado.');
      const requiresReview = related.some((item) => item.needsReview || ['review', 'partial', 'unknown', 'confirmed'].includes(item.status));
      if (!dryRun) {
        if (entry.status !== 'prepared' || entry.previewHash !== hash) {
          throw new InboxError('INBOX_PREVIEW_REQUIRED', 'Se requiere una previsualización idéntica antes de confirmar.');
        }
        if (requiresReview && !reviewAcknowledged) throw new InboxError('INBOX_REVIEW_REQUIRED', 'Confirma la revisión del resultado anterior.');
        const writeHashes = this.recordHashes(state, records);
        for (const item of related) { item.status = 'confirmed'; item.writeHashes = writeHashes; delete item.previewHash; }
        await this.save(budget, state);
        try {
          await this.readEntry(budget, state, entry);
        } catch (error) {
          entry.status = 'review';
          entry.needsReview = true;
          await this.save(budget, state);
          throw error;
        }
      } else {
        await this.beginPreview(budget, state, entry, related, requiresReview);
      }
      try {
        this.authorization(budget, entry.folderId);
        const result = await run();
        if (hasErrors(result)) {
          for (const item of related) { item.status = dryRun ? 'review' : 'partial'; item.needsReview = true; delete item.previewHash; }
        } else if (dryRun) {
          this.authorization(budget, entry.folderId);
          entry.status = 'prepared';
          entry.previewHash = hash;
        } else {
          for (const item of related) { item.status = 'imported'; item.needsReview = false; delete item.previewHash; }
        }
        await this.save(budget, state);
        return result;
      } catch (error) {
        for (const item of related) { item.status = dryRun ? 'review' : 'unknown'; item.needsReview = true; delete item.previewHash; }
        await this.save(budget, state);
        throw error;
      }
  }
  async close(): Promise<void> {
    this.closing = true;
    await this.pauseAll();
    await Promise.all(this.queues.values());
  }
  async pauseAll(): Promise<void> {
    const auths = [...this.authorizations.values()];
    this.authorizations.clear();
    for (const auth of auths) clearInterval(auth.timer);
    await Promise.all(auths.map((auth) => auth.directory.close()));
  }
}
