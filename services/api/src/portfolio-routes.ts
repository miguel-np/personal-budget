import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { BudgetRepository } from '@personal-budget/finance-core';
import { z, ZodError } from 'zod';
import type { AppConfig } from './config.js';
import { readAccountScope } from './account-scope.js';
import { readCurrencyPreferences } from './currency-preferences.js';
import { ExportDatasetSchema, PortableExportTooLargeError, buildPortableExport } from './portable-export.js';
import { buildWealthSummary } from './wealth-summary.js';
import { DocumentLinkContextSchema, documentLinkContextChanged, type DocumentLinkContext } from './document-link-context.js';
import {
  ExternalAssetSchema, WealthKindSchema, WealthClassificationSchema,
  calculateQuantityAmountMinor, readWealthData, updateWealthData,
} from './wealth-store.js';
import {
  DocumentInputSchema, DocumentLinksChangedError, addDocument, archiveDocument, deleteDocument, readDocumentFile,
  readDocumentIndex, setDocumentLinks, updateDocumentMetadata,
} from './documents-store.js';

const UUID = z.string().uuid();
const today = () => new Date().toISOString().slice(0, 10);
const AssetInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  kind: WealthKindSchema,
  description: z.string().trim().max(2_000).optional(),
  owner: z.string().trim().max(120).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  acquiredAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  includeInNetWorth: z.boolean().default(true),
  actualAccountId: z.string().trim().min(1).max(128).optional(),
}).strict();
const AssetPatchSchema = AssetInputSchema.partial().extend({ actualAccountId: z.string().trim().min(1).max(128).nullable().optional() }).strict();
const ValuationInputSchema = z.object({
  valuedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amountMinor: z.number().int().refine(Number.isSafeInteger).nonnegative().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  source: z.enum(['manual', 'statement', 'document']).default('manual'),
  notes: z.string().trim().max(1_000).optional(),
  quantity: z.string().regex(/^(?:0|[1-9]\d{0,15})(?:\.\d{1,8})?$/).optional(),
  unitPriceMinor: z.number().int().refine(Number.isSafeInteger).nonnegative().optional(),
}).strict().superRefine((value, context) => {
  if ((value.quantity === undefined) !== (value.unitPriceMinor === undefined)) context.addIssue({ code: 'custom', path: ['quantity'], message: 'Quantity and unit price must be supplied together.' });
  if (value.quantity !== undefined) {
    const calculated = calculateQuantityAmountMinor(value.quantity, value.unitPriceMinor!);
    if (value.amountMinor !== undefined && value.amountMinor !== calculated) context.addIssue({ code: 'custom', path: ['amountMinor'], message: 'Amount must match quantity × unit price.' });
  } else if (value.amountMinor === undefined) {
    context.addIssue({ code: 'custom', path: ['amountMinor'], message: 'A total amount or quantity and unit price are required.' });
  }
});
const IdParams = z.object({ id: UUID }).strict();
const DeleteConfirmation = z.object({ confirm: z.literal(true) }).strict();
const DocumentMetadataHeader = z.string().max(8_000);
const LinkListSchema = z.array(z.object({
  transactionId: z.string().trim().min(1).max(128),
  accountId: z.string().trim().min(1).max(128),
  transactionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
}).strict()).max(100);

const LinkRequestSchema = z.union([LinkListSchema, z.object({
  expectedLinkContext: DocumentLinkContextSchema,
  expectedLinks: LinkListSchema,
  links: LinkListSchema,
}).strict()]);

interface Dependencies { readonly config: AppConfig; readonly repository: BudgetRepository; readonly documentLinkContext: DocumentLinkContext; }
function error(reply: FastifyReply, status: number, code: string, message: string) {
  return reply.code(status).send({ error: { code, message } });
}
function safeDisplayName(value: string): string { return value.replace(/[\r\n"\\]/g, '_').slice(0, 160); }

export async function registerPortfolioRoutes(app: FastifyInstance, dependencies: Dependencies): Promise<void> {
  const { config, repository, documentLinkContext } = dependencies;
  const directory = () => config.actualDataDir;
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: 10 * 1024 * 1024 }, (_request, body, done) => done(null, body));

  app.get('/api/v1/wealth', async (_request, reply) => {
    try { return { data: await readWealthData(directory()) }; }
    catch { return error(reply, 500, 'WEALTH_STORAGE_UNAVAILABLE', 'No se pudo leer el registro patrimonial local.'); }
  });

  app.post('/api/v1/wealth/assets', async (request, reply) => {
    try {
      const input = AssetInputSchema.parse(request.body);
      if (input.actualAccountId) {
        const accounts = await repository.listAccounts();
        if (!accounts.some((account) => account.id === input.actualAccountId)) return error(reply, 400, 'UNKNOWN_ACTUAL_ACCOUNT', 'La cuenta indicada no existe en el presupuesto.');
        if (input.includeInNetWorth) return error(reply, 400, 'DUPLICATE_ASSET', 'Un elemento ya representado por una cuenta del presupuesto no puede sumarse otra vez.');
      }
      const now = new Date().toISOString();
      const created = ExternalAssetSchema.parse({
        ...input, id: randomUUID(), status: 'active', includeInNetWorth: input.actualAccountId ? false : input.includeInNetWorth,
        valuations: [], createdAt: now, updatedAt: now,
      });
      const result = await updateWealthData(directory(), (current) => {
        if (created.actualAccountId && current.assets.some((item) => item.actualAccountId === created.actualAccountId)) {
          throw new RangeError('La cuenta ya está vinculada a otro elemento patrimonial.');
        }
        return { data: { ...current, assets: [...current.assets, created] }, result: created };
      });
      return reply.code(201).send({ data: result });
    } catch (caught) {
      if (caught instanceof ZodError) return error(reply, 400, 'INVALID_WEALTH_INPUT', 'Los datos del elemento patrimonial no son válidos.');
      if (caught instanceof RangeError) return error(reply, 409, 'WEALTH_CONFLICT', caught.message);
      return error(reply, 500, 'WEALTH_STORAGE_UNAVAILABLE', 'No se pudo guardar el elemento patrimonial.');
    }
  });

  app.patch('/api/v1/wealth/assets/:id', async (request, reply) => {
    try {
      const { id } = IdParams.parse(request.params);
      const patch = AssetPatchSchema.parse(request.body);
      if (patch.actualAccountId) {
        const accounts = await repository.listAccounts();
        if (!accounts.some((account) => account.id === patch.actualAccountId)) return error(reply, 400, 'UNKNOWN_ACTUAL_ACCOUNT', 'La cuenta indicada no existe en el presupuesto.');
        if (patch.includeInNetWorth === true) return error(reply, 400, 'DUPLICATE_ASSET', 'Ese elemento ya está representado por una cuenta del presupuesto.');
      }
      const result = await updateWealthData(directory(), (current) => {
        const existing = current.assets.find((item) => item.id === id);
        if (!existing) return { data: current, result: null };
        const actualAccountId = patch.actualAccountId === undefined ? existing.actualAccountId : (patch.actualAccountId ?? undefined);
        const includeInNetWorth = actualAccountId ? false : (patch.actualAccountId === null ? (patch.includeInNetWorth ?? true) : (patch.includeInNetWorth ?? existing.includeInNetWorth));
        if (actualAccountId && current.assets.some((item) => item.id !== id && item.actualAccountId === actualAccountId)) {
          throw new RangeError('La cuenta ya está vinculada a otro elemento patrimonial.');
        }
        const updated = ExternalAssetSchema.parse({ ...existing, ...patch, actualAccountId, includeInNetWorth, id, status: existing.status, valuations: existing.valuations, createdAt: existing.createdAt, updatedAt: new Date().toISOString() });
        return { data: { ...current, assets: current.assets.map((item) => item.id === id ? updated : item) }, result: updated };
      });
      if (!result) return error(reply, 404, 'WEALTH_ASSET_NOT_FOUND', 'No existe ese elemento patrimonial.');
      return { data: result };
    } catch (caught) {
      if (caught instanceof ZodError) return error(reply, 400, 'INVALID_WEALTH_INPUT', 'Los datos del elemento patrimonial no son válidos.');
      if (caught instanceof RangeError) return error(reply, 409, 'WEALTH_CONFLICT', caught.message);
      return error(reply, 500, 'WEALTH_STORAGE_UNAVAILABLE', 'No se pudo actualizar el elemento patrimonial.');
    }
  });

  app.post('/api/v1/wealth/assets/:id/valuations', async (request, reply) => {
    try {
      const { id } = IdParams.parse(request.params);
      const input = ValuationInputSchema.parse(request.body);
      if (input.valuedAt > today()) return error(reply, 400, 'FUTURE_VALUATION', 'La fecha de valoración no puede ser futura.');
      const amountMinor = input.quantity !== undefined ? calculateQuantityAmountMinor(input.quantity, input.unitPriceMinor!) : input.amountMinor!;
      const result = await updateWealthData(directory(), (current) => {
        const existing = current.assets.find((item) => item.id === id);
        if (!existing) return { data: current, result: null };
        if (input.currency !== existing.currency) throw new RangeError('La valoración debe usar la divisa del elemento; cambia la divisa al editar el elemento, no al sobrescribir su historial.');
        if (existing.valuations.length >= 500) throw new RangeError('El elemento ha alcanzado el límite de snapshots de valoración.');
        const valuation = {
          id: randomUUID(), valuedAt: input.valuedAt, amountMinor, currency: input.currency,
          source: input.source, ...(input.notes ? { notes: input.notes } : {}),
          ...(input.quantity !== undefined ? { quantity: input.quantity, unitPriceMinor: input.unitPriceMinor! } : {}),
          createdAt: new Date().toISOString(),
        };
        const updated = ExternalAssetSchema.parse({ ...existing, valuations: [...existing.valuations, valuation], updatedAt: new Date().toISOString() });
        return { data: { ...current, assets: current.assets.map((item) => item.id === id ? updated : item) }, result: valuation };
      });
      if (!result) return error(reply, 404, 'WEALTH_ASSET_NOT_FOUND', 'No existe ese elemento patrimonial.');
      return reply.code(201).send({ data: result });
    } catch (caught) {
      if (caught instanceof ZodError) return error(reply, 400, 'INVALID_VALUATION', 'Los datos de la valoración no son válidos.');
      if (caught instanceof RangeError) return error(reply, 409, 'WEALTH_CONFLICT', caught.message);
      return error(reply, 500, 'WEALTH_STORAGE_UNAVAILABLE', 'No se pudo guardar la valoración.');
    }
  });

  app.patch('/api/v1/wealth/assets/:id/status', async (request, reply) => {
    try {
      const { id } = IdParams.parse(request.params);
      const body = z.object({ status: z.enum(['active', 'archived']) }).strict().parse(request.body);
      const result = await updateWealthData(directory(), (current) => {
        const existing = current.assets.find((item) => item.id === id);
        if (!existing) return { data: current, result: null };
        const updated = ExternalAssetSchema.parse({ ...existing, status: body.status, updatedAt: new Date().toISOString() });
        return { data: { ...current, assets: current.assets.map((item) => item.id === id ? updated : item) }, result: updated };
      });
      if (!result) return error(reply, 404, 'WEALTH_ASSET_NOT_FOUND', 'No existe ese elemento patrimonial.');
      return { data: result };
    } catch (caught) {
      if (caught instanceof ZodError) return error(reply, 400, 'INVALID_REQUEST', 'El estado solicitado no es válido.');
      return error(reply, 500, 'WEALTH_STORAGE_UNAVAILABLE', 'No se pudo cambiar el estado patrimonial.');
    }
  });

  app.delete('/api/v1/wealth/assets/:id', async (request, reply) => {
    try {
      const { id } = IdParams.parse(request.params);
      DeleteConfirmation.parse(request.body);
      const removed = await updateWealthData(directory(), (current) => {
        const exists = current.assets.some((item) => item.id === id);
        return { data: { ...current, assets: current.assets.filter((item) => item.id !== id) }, result: exists };
      });
      if (!removed) return error(reply, 404, 'WEALTH_ASSET_NOT_FOUND', 'No existe ese elemento patrimonial.');
      return { data: { id, deleted: true } };
    } catch (caught) {
      if (caught instanceof ZodError) return error(reply, 400, 'CONFIRMATION_REQUIRED', 'Confirma expresamente la eliminación del elemento y de su historial.');
      return error(reply, 500, 'WEALTH_STORAGE_UNAVAILABLE', 'No se pudo eliminar el elemento patrimonial.');
    }
  });

  app.put('/api/v1/wealth/settings', async (request, reply) => {
    try {
      const settings = z.object({ staleAfterDays: z.number().int().min(30).max(365), includeOffBudgetAccounts: z.boolean() }).strict().parse(request.body);
      const updated = await updateWealthData(directory(), (current) => ({ data: { ...current, settings }, result: settings }));
      return { data: updated };
    } catch (caught) {
      if (caught instanceof ZodError) return error(reply, 400, 'INVALID_WEALTH_SETTINGS', 'La configuración patrimonial no es válida.');
      return error(reply, 500, 'WEALTH_STORAGE_UNAVAILABLE', 'No se pudo guardar la configuración patrimonial.');
    }
  });

  app.put('/api/v1/wealth/accounts/:accountId/classification', async (request, reply) => {
    try {
      const params = z.object({ accountId: z.string().trim().min(1).max(128) }).strict().parse(request.params);
      const body = z.object({ classification: WealthClassificationSchema.nullable() }).strict().parse(request.body);
      const accounts = await repository.listAccounts();
      if (!accounts.some((item) => item.id === params.accountId)) return error(reply, 404, 'ACTUAL_ACCOUNT_NOT_FOUND', 'Esa cuenta no existe en el presupuesto.');
      const result = await updateWealthData(directory(), (current) => {
        const other = current.accountClassifications.filter((item) => item.accountId !== params.accountId);
        const accountClassifications = body.classification === null ? other : [...other, { accountId: params.accountId, classification: body.classification, updatedAt: new Date().toISOString() }];
        return { data: { ...current, accountClassifications }, result: accountClassifications.find((item) => item.accountId === params.accountId) ?? null };
      });
      return { data: result };
    } catch (caught) {
      if (caught instanceof ZodError) return error(reply, 400, 'INVALID_ACCOUNT_CLASSIFICATION', 'La clasificación debe ser activo, pasivo o null.');
      return error(reply, 500, 'WEALTH_STORAGE_UNAVAILABLE', 'No se pudo guardar la clasificación.');
    }
  });

  app.get('/api/v1/wealth/summary', async (_request, reply) => {
    try {
      const [wealth, accounts, preferences, scopePreference] = await Promise.all([
        readWealthData(directory()), repository.listAccounts(), readCurrencyPreferences(directory(), config.budgetCurrency), readAccountScope(directory()),
      ]);
      return { data: buildWealthSummary({ wealth, accounts, preferences, scopePreference, todayDate: today() }) };
    } catch (caught) {
      if (caught instanceof ZodError) return error(reply, 400, 'INVALID_WEALTH_STATE', 'La configuración o el ámbito patrimonial local no son válidos.');
      return error(reply, 500, 'WEALTH_SUMMARY_UNAVAILABLE', 'No se pudo calcular el patrimonio consolidado con datos verificables.');
    }
  });

  app.get('/api/v1/documents', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    try {
      const query = z.object({
        transactionId: z.string().trim().min(1).max(128).optional(),
        includeArchived: z.enum(['true', 'false']).default('false'),
      }).strict().parse(request.query);
      const linkContext = documentLinkContext();
      const index = await readDocumentIndex(directory());
      const documents = index.documents.filter((item) =>
        (query.includeArchived === 'true' || !item.archivedAt) &&
        (!query.transactionId || item.links.some((link) => link.transactionId === query.transactionId)));
      return { data: documents, linkContext };
    } catch { return error(reply, 500, 'DOCUMENT_INDEX_UNAVAILABLE', 'No se pudo leer el archivo documental local.'); }
  });

  app.post('/api/v1/documents', { bodyLimit: 10 * 1024 * 1024 }, async (request, reply) => {
    try {
      if (!Buffer.isBuffer(request.body)) return error(reply, 415, 'DOCUMENT_CONTENT_TYPE_REQUIRED', 'Envía el archivo como application/octet-stream.');
      const rawHeader = request.headers['x-document-metadata'];
      const header = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
      if (!header) return error(reply, 400, 'DOCUMENT_METADATA_REQUIRED', 'Faltan los metadatos del documento.');
      const metadata = DocumentInputSchema.parse(JSON.parse(DocumentMetadataHeader.parse(header)));
      const record = await addDocument(directory(), request.body, metadata);
      return reply.code(201).send({ data: record });
    } catch (caught) {
      if (caught instanceof ZodError || caught instanceof SyntaxError) return error(reply, 400, 'INVALID_DOCUMENT_METADATA', 'Los metadatos del documento no son válidos.');
      if (caught instanceof RangeError) return error(reply, 413, 'DOCUMENT_SIZE_LIMIT', 'El documento supera los límites admitidos.');
      if (caught instanceof TypeError) return error(reply, 415, 'UNSUPPORTED_DOCUMENT_TYPE', 'Solo se admiten documentos PDF, JPEG o PNG válidos.');
      return error(reply, 500, 'DOCUMENT_STORAGE_UNAVAILABLE', 'No se pudo guardar el documento local.');
    }
  });

  app.patch('/api/v1/documents/:id', async (request, reply) => {
    try {
      const { id } = IdParams.parse(request.params);
      const result = await updateDocumentMetadata(directory(), id, request.body);
      if (!result) return error(reply, 404, 'DOCUMENT_NOT_FOUND', 'No existe ese documento.');
      return { data: result };
    } catch (caught) {
      if (caught instanceof ZodError) return error(reply, 400, 'INVALID_DOCUMENT_METADATA', 'Los metadatos del documento no son válidos.');
      return error(reply, 500, 'DOCUMENT_STORAGE_UNAVAILABLE', 'No se pudo actualizar el documento.');
    }
  });

  app.put('/api/v1/documents/:id/links', async (request, reply) => {
    try {
      const { id } = IdParams.parse(request.params);
      const submitted = LinkRequestSchema.parse(request.body);
      const { links, expectedLinks, expectedLinkContext } = Array.isArray(submitted)
        ? { links: submitted, expectedLinks: undefined, expectedLinkContext: undefined } : submitted;
      if (expectedLinkContext !== undefined && expectedLinkContext !== documentLinkContext()) return reply.code(409).send(documentLinkContextChanged);
      const stateDirectory = directory();
      for (const link of links) {
        const rows = await repository.listTransactions(link.accountId, link.transactionDate, link.transactionDate);
        if (!rows.some((row) => row.id === link.transactionId && row.account === link.accountId && row.date === link.transactionDate)) {
          return error(reply, 409, 'TRANSACTION_LINK_NOT_VERIFIED', 'Uno de los movimientos ya no existe o no coincide con su cuenta/fecha; no se guardó ningún vínculo.');
        }
      }
      const result = await setDocumentLinks(stateDirectory, id, links, expectedLinks);
      if (!result) return error(reply, 404, 'DOCUMENT_NOT_FOUND', 'No existe ese documento.');
      return { data: result };
    } catch (caught) {
      if (caught instanceof ZodError) return error(reply, 400, 'INVALID_DOCUMENT_LINKS', 'La lista de movimientos vinculados no es válida.');
      if (caught instanceof DocumentLinksChangedError) return error(reply, 409, 'DOCUMENT_LINKS_CHANGED', 'Los vínculos de este justificante han cambiado. Actualiza la lista y vuelve a revisar antes de guardar.');
      return error(reply, 502, 'TRANSACTION_LOOKUP_FAILED', 'No se pudieron verificar los movimientos seleccionados.');
    }
  });

  app.patch('/api/v1/documents/:id/archive', async (request, reply) => {
    try {
      const { id } = IdParams.parse(request.params);
      const body = z.object({ archived: z.boolean() }).strict().parse(request.body);
      const result = await archiveDocument(directory(), id, body.archived);
      if (!result) return error(reply, 404, 'DOCUMENT_NOT_FOUND', 'No existe ese documento.');
      return { data: result };
    } catch (caught) {
      if (caught instanceof ZodError) return error(reply, 400, 'INVALID_REQUEST', 'La solicitud de archivo no es válida.');
      return error(reply, 500, 'DOCUMENT_STORAGE_UNAVAILABLE', 'No se pudo cambiar el estado del documento.');
    }
  });

  app.delete('/api/v1/documents/:id', async (request, reply) => {
    try {
      const { id } = IdParams.parse(request.params);
      DeleteConfirmation.parse(request.body);
      const removed = await deleteDocument(directory(), id);
      if (!removed) return error(reply, 404, 'DOCUMENT_NOT_FOUND', 'No existe ese documento.');
      return { data: { id, deleted: true } };
    } catch (caught) {
      if (caught instanceof ZodError) return error(reply, 400, 'CONFIRMATION_REQUIRED', 'Confirma expresamente la eliminación irreversible del archivo.');
      return error(reply, 500, 'DOCUMENT_STORAGE_UNAVAILABLE', 'No se pudo eliminar el documento local.');
    }
  });

  app.get('/api/v1/documents/:id/file', async (request, reply) => {
    try {
      const { id } = IdParams.parse(request.params);
      const index = await readDocumentIndex(directory());
      const record = index.documents.find((item) => item.id === id);
      if (!record) return error(reply, 404, 'DOCUMENT_NOT_FOUND', 'No existe ese documento.');
      const file = await readDocumentFile(directory(), record);
      reply.header('content-type', record.mediaType);
      reply.header('content-disposition', 'attachment; filename="' + safeDisplayName(record.fileName) + '"');
      reply.header('content-length', String(file.length));
      reply.header('x-content-type-options', 'nosniff');
      return reply.send(file);
    } catch { return error(reply, 500, 'DOCUMENT_FILE_UNAVAILABLE', 'El archivo no está disponible o no supera su comprobación de integridad.'); }
  });

  app.get('/api/v1/portable-export', async (request, reply) => {
    try {
      const query = z.object({
        datasets: z.string().min(1).max(300),
        budgetMonths: z.string().max(100).optional(),
        includeDocumentFiles: z.enum(['true', 'false']).default('false'),
      }).strict().parse(request.query);
      const names = [...new Set(query.datasets.split(',').map((item) => item.trim()).filter(Boolean))];
      const datasets = z.array(ExportDatasetSchema).min(1).max(7).parse(names);
      return reply.send(await buildPortableExport(datasets, { directory: directory(), budgetCurrency: config.budgetCurrency, repository }, query));
    } catch (caught) {
      if (caught instanceof PortableExportTooLargeError) return error(reply, 413, 'PORTABLE_EXPORT_TOO_LARGE', 'Selecciona menos documentos: la exportación portable admite hasta 20 MiB de contenido binario.');
      if (caught instanceof ZodError) return error(reply, 400, 'INVALID_PORTABLE_EXPORT_SELECTION', 'Selecciona únicamente conjuntos de datos disponibles.');
      return error(reply, 500, 'PORTABLE_EXPORT_FAILED', 'No se pudo generar la exportación local.');
    }
  });
}
