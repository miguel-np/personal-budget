export interface InboxFolder {
  id: string;
  label: string;
  enabled: boolean;
}

export interface InboxStatement {
  id: string;
  folderId: string;
  name: string;
  format: string;
  size: number;
  status: string;
  needsReview: boolean;
}

export interface StatementInbox {
  folders: InboxFolder[];
  statements: InboxStatement[];
}
export interface InboxScanError {
  folderId: string;
  code: string;
  message: string;
}

type FolderAction = 'enable' | 'pause' | 'revoke' | 'scan';

function segment(id: string): string {
  if (!id || id === '.' || id === '..' || /[\/\\]/.test(id)) throw new Error('Identificador de bandeja no válido.');
  return encodeURIComponent(id);
}

async function errorMessage(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => null);
  if (body && typeof body === 'object' && 'error' in body) {
    const error = body.error;
    if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') return error.message;
  }
  return 'La API local no ha podido completar la operación. Vuelve a intentarlo.';
}

export async function getStatementInbox(): Promise<StatementInbox> {
  const response = await fetch('/api/v1/statement-inbox', { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(await errorMessage(response));
  const payload: unknown = await response.json();
  if (!payload || typeof payload !== 'object' || !('data' in payload) || !payload.data || typeof payload.data !== 'object') {
    throw new Error('La API local no devolvió una bandeja válida.');
  }
  const data = payload.data as Partial<StatementInbox>;
  if (!Array.isArray(data.folders) || !Array.isArray(data.statements) ||
      !data.folders.every((folder) => folder && typeof folder.id === 'string' && typeof folder.label === 'string' && typeof folder.enabled === 'boolean') ||
      !data.statements.every((item) => item && typeof item.id === 'string' && typeof item.folderId === 'string' &&
        typeof item.name === 'string' && typeof item.format === 'string' && typeof item.size === 'number' &&
        Number.isSafeInteger(item.size) && item.size >= 0 && typeof item.status === 'string' && typeof item.needsReview === 'boolean')) {
    throw new Error('La API local no devolvió una bandeja válida.');
  }
  return data as StatementInbox;
}

export async function getInboxScanErrors(): Promise<InboxScanError[]> {
  const response = await fetch('/api/v1/statement-inbox/errors', { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(await errorMessage(response));
  const payload: unknown = await response.json();
  if (!payload || typeof payload !== 'object' || !('data' in payload) || !payload.data ||
      typeof payload.data !== 'object' || !('errors' in payload.data) || !Array.isArray(payload.data.errors) ||
      !payload.data.errors.every((item: unknown) => item && typeof item === 'object' &&
        'folderId' in item && typeof item.folderId === 'string' &&
        'code' in item && typeof item.code === 'string' && 'message' in item && typeof item.message === 'string')) {
    throw new Error('La API local no devolvió avisos de exploración válidos.');
  }
  return payload.data.errors as InboxScanError[];
}

export async function updateInboxFolder(id: string, action: FolderAction): Promise<void> {
  const response = await fetch('/api/v1/statement-inbox/folders/' + segment(id) + '/' + action, { method: 'POST' });
  if (!response.ok) throw new Error(await errorMessage(response));
}

export async function getInboxFile(statement: InboxStatement, maxBytes: number): Promise<File> {
  if (statement.size > maxBytes) throw new Error('El archivo supera el límite de 350 KB.');
  const response = await fetch('/api/v1/statement-inbox/statements/' + segment(statement.id) + '/file');
  if (!response.ok) throw new Error(await errorMessage(response));
  const length = Number(response.headers.get('content-length'));
  if (length > maxBytes) throw new Error('El archivo supera el límite de 350 KB.');
  const blob = await response.blob();
  if (blob.size > maxBytes) throw new Error('El archivo supera el límite de 350 KB.');
  return new File([blob], statement.name);
}

export function inboxNeedsReview(statement: InboxStatement): boolean {
  // Only states known to precede a write are safe to preview without recovery.
  return statement.needsReview || !['new', 'prepared', 'ready'].includes(statement.status.toLowerCase());
}
