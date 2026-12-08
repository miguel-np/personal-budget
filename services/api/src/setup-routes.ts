import type { FastifyInstance } from 'fastify';

export interface ActiveBudgetMetadata {
  readonly activeBudgetName: string | null;
  readonly budgetNameAvailable: boolean;
  readonly actualDefaultCurrencyCode: string | null;
  readonly serverVersion: string | null;
  readonly lastSuccessfulSyncAt: string | null;
}

type SanitizedErrorResponse = {
  readonly statusCode: number;
  readonly body: { readonly error: { readonly code: string; readonly message: string } };
};

export async function registerSetupRoutes(
  app: FastifyInstance,
  dependencies: {
    readonly activeBudgetMetadata?: () => Promise<ActiveBudgetMetadata>;
    readonly sanitizedErrorResponse: (error: unknown) => SanitizedErrorResponse;
  },
): Promise<void> {
  app.get('/api/v1/setup', async (_request, reply) => {
    try {
      const metadata = dependencies.activeBudgetMetadata
        ? await dependencies.activeBudgetMetadata()
        : {
          activeBudgetName: null,
          budgetNameAvailable: false,
          actualDefaultCurrencyCode: null,
          serverVersion: null,
          lastSuccessfulSyncAt: null,
        };
      const currency = metadata.actualDefaultCurrencyCode?.trim().toUpperCase();
      return {
        data: {
          activeBudgetName: typeof metadata.activeBudgetName === 'string' ? metadata.activeBudgetName.trim().slice(0, 120) || null : null,
          budgetNameAvailable: metadata.budgetNameAvailable === true,
          actualDefaultCurrencyCode: currency && /^[A-Z]{3}$/.test(currency) ? currency : null,
          serverVersion: typeof metadata.serverVersion === 'string' ? metadata.serverVersion.trim().slice(0, 64) || null : null,
          lastSuccessfulSyncAt: typeof metadata.lastSuccessfulSyncAt === 'string' &&
            Number.isFinite(Date.parse(metadata.lastSuccessfulSyncAt)) ? metadata.lastSuccessfulSyncAt : null,
          importHistoryStatus: 'not_recorded' as const,
        },
      };
    } catch (error) {
      const normalized = dependencies.sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });
}
