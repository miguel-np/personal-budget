import type {
  AssistantContext,
  LocalCategoryClassificationContext,
  PlanningExtractionContext,
  WebResearchRequest,
} from './local-ai-types.js';
import type { WebSearchProvider, WebSearchResponse } from './web-search.js';

export const researchLimitations = {
  no_results: 'No se encontraron fuentes que cumplan los filtros de búsqueda. Revisa los términos y los dominios seleccionados.',
  context_limit: 'Las fuentes superan el espacio disponible para la síntesis local. Puedes consultar los enlaces originales o acotar la búsqueda.',
  model_unavailable: 'La búsqueda terminó, pero Ollama no pudo preparar la síntesis. Puedes revisar las fuentes originales sin repetir la búsqueda.',
} as const;

export interface AiWebResearchResult {
  readonly synthesisSkipped?: keyof typeof researchLimitations;
  readonly answer: string;
  readonly evidenceAnswer: string;
  readonly search: WebSearchResponse;
}

export type AiProviderTaskRequest =
  | { readonly task: 'financial-assistant'; readonly model?: string; readonly context: AssistantContext }
  | { readonly task: 'savings-planning'; readonly question: string; readonly context: PlanningExtractionContext }
  | { readonly task: 'category-classification'; readonly context: LocalCategoryClassificationContext }
  | {
      readonly task: 'web-research';
      readonly request: WebResearchRequest;
      readonly searchProvider: WebSearchProvider;
      readonly domains: readonly string[];
    };

export type AiTaskId = 'reviewed-selection' | 'public-assistant' | AiProviderTaskRequest['task'];

export type AiProviderTaskResult =
  | { readonly task: 'financial-assistant'; readonly text: string }
  | { readonly task: 'savings-planning'; readonly draft: unknown }
  | { readonly task: 'category-classification'; readonly raw: string }
  | { readonly task: 'web-research'; readonly result: AiWebResearchResult };
