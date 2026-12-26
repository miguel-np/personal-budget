import { readMovementBudgetSnapshot, sameMovementBudgetSnapshot, type MovementBudgetSnapshot } from './movement-budget-snapshot.js';

export type CatalogAction = 'create-group' | 'create-category' | 'rename-group' | 'rename-category';
export interface CatalogGroup { id: string; name: string; isIncome: boolean; hidden: boolean }
export interface CatalogCategory extends CatalogGroup { groupId: string; groupHidden: boolean }
export interface CatalogSnapshot { groups: CatalogGroup[]; categories: CatalogCategory[] }
export interface CatalogDraft { action: CatalogAction | ''; name: string; target: string }
interface CatalogDetails { action: CatalogAction; name: string; isIncome: boolean; id?: string; previousName?: string; groupId?: string; groupName?: string }
export interface CatalogReview extends CatalogDetails { reviewToken: string }
export interface CatalogReceipt extends CatalogDetails { id: string }
export interface CatalogRequest { action: CatalogAction; name: string; expectedMovementContext: string; id?: string; groupId?: string }
export interface CatalogPrepared { body: CatalogRequest; expected: CatalogDetails; ids: readonly string[] }

const catalogPath = '/api/v1/categories/catalog';
const nameKey = (name: string) => name.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('es');
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null; }
function isGroup(value: unknown): value is CatalogGroup {
  return isRecord(value) && typeof value.id === 'string' && value.id.trim().length > 0 && typeof value.name === 'string' && value.name.trim().length > 0 &&
    typeof value.isIncome === 'boolean' && typeof value.hidden === 'boolean';
}
function isCategory(value: unknown): value is CatalogCategory {
  return isGroup(value) && typeof (value as Partial<CatalogCategory>).groupId === 'string' && typeof (value as Partial<CatalogCategory>).groupHidden === 'boolean';
}
function uniqueIds(items: readonly CatalogGroup[]) { return new Set(items.map(item => item.id)).size === items.length; }
export function parseCatalog(value: unknown): CatalogSnapshot | null {
  if (!isRecord(value) || !Array.isArray(value.groups) || !Array.isArray(value.categories) || !value.groups.every(isGroup) || !value.categories.every(isCategory)) return null;
  const groups = value.groups;
  const categories = value.categories;
  if (!uniqueIds(groups) || !uniqueIds(categories)) return null;
  const byId = new Map(groups.map(group => [group.id, group]));
  if (!categories.every(category => { const group = byId.get(category.groupId); return group?.isIncome === category.isIncome && group.hidden === category.groupHidden; })) return null;
  return { groups, categories };
}
export function eligibleCategories(snapshot: CatalogSnapshot) { return snapshot.categories.filter(item => !item.hidden && !item.groupHidden); }
export function eligibleGroups(snapshot: CatalogSnapshot) { return snapshot.groups.filter(item => !item.hidden); }

export async function assertCatalogBudget(budget: MovementBudgetSnapshot | null): Promise<MovementBudgetSnapshot> {
  if (!budget || !sameMovementBudgetSnapshot(budget, await readMovementBudgetSnapshot())) throw new Error('El presupuesto activo ha cambiado o no se puede comprobar. Recarga la aplicación.');
  return budget;
}
export async function readCatalog(budget: MovementBudgetSnapshot | null): Promise<CatalogSnapshot> {
  await assertCatalogBudget(budget);
  const response = await fetch(catalogPath, { cache: 'no-store', headers: { Accept: 'application/json' } });
  const payload = await response.json().catch(() => null) as { data?: unknown } | null;
  const catalog = parseCatalog(payload?.data);
  if (!response.ok || !catalog) throw new Error('No se pudo consultar un catálogo válido.');
  await assertCatalogBudget(budget);
  return catalog;
}

function targetDetails(draft: CatalogDraft, snapshot: CatalogSnapshot): Pick<CatalogDetails, 'id' | 'previousName' | 'groupId' | 'groupName' | 'isIncome'> {
  const groups = eligibleGroups(snapshot);
  const category = draft.action === 'rename-category' ? eligibleCategories(snapshot).find(item => item.id === draft.target) : undefined;
  const group = groups.find(item => item.id === (category?.groupId ?? draft.target));
  if (draft.action === 'create-group') return { isIncome: false };
  if (draft.action === 'rename-group' && group) return { id: group.id, previousName: group.name, isIncome: group.isIncome };
  if (draft.action === 'create-category' && group) return { groupId: group.id, groupName: group.name, isIncome: group.isIncome };
  if (draft.action === 'rename-category' && category && group) return { id: category.id, previousName: category.name, groupId: group.id, groupName: group.name, isIncome: group.isIncome };
  throw new Error('Elige un grupo o una categoría visible del catálogo.');
}
export function prepareCatalogRequest(draft: CatalogDraft, snapshot: CatalogSnapshot, budget: MovementBudgetSnapshot): CatalogPrepared {
  const action = draft.action;
  const name = draft.name.trim();
  if (!action || !name || name.length > 120 || /[\p{Cc}\p{Cf}]/u.test(draft.name)) throw new Error('Elige una acción y escribe un nombre válido de hasta 120 caracteres.');
  const target = targetDetails(draft, snapshot);
  if (target.previousName === name) throw new Error('Escribe un nombre diferente para realizar el cambio.');
  const items = action.endsWith('category') ? snapshot.categories : snapshot.groups;
  if (items.some(item => item.id !== target.id && nameKey(item.name) === nameKey(name))) throw new Error('Ya existe ese nombre en el catálogo, incluso si está oculto. Elige otro.');
  return { body: { action, name, expectedMovementContext: budget.movementContext,
    ...(action === 'create-category' && target.groupId ? { groupId: target.groupId } : {}), ...(target.id ? { id: target.id } : {}) },
    expected: { action, name, ...target }, ids: [...snapshot.groups, ...snapshot.categories].map(item => item.id) };
}

function detailsMatch(value: unknown, expected: CatalogDetails, creatingReceipt = false): value is CatalogDetails {
  if (!isRecord(value)) return false;
  const keys = ['action', 'name', 'isIncome', 'previousName', 'groupId', 'groupName'] as const;
  return keys.every(key => value[key] === expected[key]) && (creatingReceipt || value.id === expected.id);
}
export function parseCatalogReview(value: unknown, expected: CatalogDetails): CatalogReview | null {
  if (!detailsMatch(value, expected)) return null;
  const token = (value as Partial<CatalogReview>).reviewToken;
  return typeof token === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu.test(token) ? { ...expected, reviewToken: token } : null;
}
export function parseCatalogReceipt(value: unknown, prepared: CatalogPrepared, status: number): CatalogReceipt | null {
  const creation = prepared.body.action.startsWith('create-');
  if (status !== (creation ? 201 : 200) || !detailsMatch(value, prepared.expected, creation)) return null;
  const id = value.id;
  if (typeof id !== 'string' || !id.trim() || (creation && prepared.ids.includes(id)) || (value as Partial<CatalogReview>).reviewToken !== undefined) return null;
  return { ...prepared.expected, id };
}
export function catalogConfirms(snapshot: CatalogSnapshot, receipt: CatalogReceipt): boolean {
  const item = receipt.action.endsWith('category') ? eligibleCategories(snapshot).find(category => category.id === receipt.id) : eligibleGroups(snapshot).find(group => group.id === receipt.id);
  if (!item || item.name !== receipt.name || item.isIncome !== receipt.isIncome) return false;
  if ('groupId' in item && item.groupId !== receipt.groupId) return false;
  return !receipt.groupId || snapshot.groups.some(group => group.id === receipt.groupId && group.name === receipt.groupName && !group.hidden && group.isIncome === receipt.isIncome);
}
export async function postCatalog(path: 'preview' | 'commit', body: object) {
  const response = await fetch(catalogPath + '/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
  const payload = await response.json().catch(() => null) as { data?: unknown; error?: { code?: string } } | null;
  return { status: response.status, data: payload?.data, code: payload?.error?.code };
}
export function catalogRejection(status: number, code: string | undefined): string | null {
  if (status === 429 && code === 'CATEGORY_REVIEW_LIMIT') return 'Hay demasiadas revisiones pendientes. Espera un momento y revisa de nuevo.';
  if (status !== 409) return null;
  switch (code) {
    case 'CATEGORY_NAME_EXISTS': return 'Ya existe ese nombre en el catálogo. Elige otro.';
    case 'CATEGORY_REVIEW_REQUIRED': return 'La revisión ya no es válida. Comprueba el catálogo y revisa de nuevo.';
    case 'MOVEMENT_CONTEXT_CHANGED': return 'El presupuesto activo ha cambiado. Recarga antes de revisar.';
    case 'TARGET_NOT_AVAILABLE': return 'El grupo o la categoría ya no está disponible. Comprueba el catálogo.';
    default: return null;
  }
}
