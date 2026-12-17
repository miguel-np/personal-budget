import type {
  AssistantContext,
  LocalCategoryClassificationContext,
  PlanningExtractionContext,
  WebResearchRequest,
} from './local-ai-types.js';
import type { WebSearchProvider, WebSearchResponse } from './web-search.js';

export interface AiWebResearchResult {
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

export type AiTaskId = 'public-assistant' | AiProviderTaskRequest['task'];

export type AiProviderTaskResult =
  | { readonly task: 'financial-assistant'; readonly text: string }
  | { readonly task: 'savings-planning'; readonly draft: unknown }
  | { readonly task: 'category-classification'; readonly raw: string }
  | { readonly task: 'web-research'; readonly result: AiWebResearchResult };
