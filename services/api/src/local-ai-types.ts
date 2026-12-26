export interface LocalAiConfig {
  readonly enabled: boolean;
  readonly baseURL: string;
  readonly model?: string;
  readonly timeoutMs: number;
  readonly maxContextChars: number;
}
export type AssistantComparisonUnavailable = 'no-activity' | 'missing-conversions' | 'unclassified-inflow';
export interface AssistantContext {
  readonly question: string;
  /** Internal-only scope fingerprint. Never serialized into the prompt or logs. */
  readonly deduplicationKey?: string;
  readonly summary: {
    readonly currency: string;
    readonly startDate: string;
    readonly endDate: string;
    readonly incomeMinor: number;
    readonly expenseMinor: number;
    readonly savingsMinor: number;
    readonly savingsRatePercent: number | null;
    readonly transactionCount: number;
    readonly excludedTransferCount: number;
    readonly unconvertedTransactionCount: number;
    readonly unclassifiedInflowExcluded?: true;
    readonly warnings: readonly string[];
  };
  readonly expensesByCategory: readonly {
    readonly categoryName: string;
    readonly amountMinor: number;
    readonly transactionCount: number;
  }[];
  readonly comparisonUnavailable?: AssistantComparisonUnavailable;
  readonly comparison?: {
    readonly startDate: string;
    readonly endDate: string;
    readonly incomeMinor: number;
    readonly expenseMinor: number;
    readonly savingsMinor: number;
  };
}
export interface LocalCategoryClassificationContext {
  readonly categories: readonly { readonly id: string; readonly name: string }[];
  readonly transactions: readonly { readonly reference: string; readonly payee: string }[];
}


export interface PlanningExtractionContext {
  readonly asOfDate: string;
  readonly currency: string;
  readonly goals: readonly { readonly id: string; readonly name: string }[];
}
export interface PlanningIntentDraft {
  readonly intent: 'goal_plan' | 'compare_contributions' | 'test_expense';
  readonly goalId: string | null;
  readonly goalName: string | null;
  /** User-facing major currency units, never authoritative financial calculations. */
  readonly targetAmountMajor: number | null;
  readonly targetDate: string | null;
  readonly initialAmountMajor: number | null;
  readonly monthlyContributionMajor: number | null;
  readonly contributionOptionsMajor: readonly number[];
  readonly monthlyIncomeMajor: number | null;
  readonly monthlyExpenseMajor: number | null;
  readonly expenseAmountMajor: number | null;
  readonly expenseDate: string | null;
  readonly currency: string | null;
  readonly clarificationQuestion: string | null;
}


export interface WebResearchRequest {
  readonly query: string;
  readonly mode: 'general' | 'tax';
  readonly jurisdiction?: string;
  readonly autonomousCommunity?: string;
  readonly municipality?: string;
  readonly taxpayerType?: 'individual' | 'self_employed' | 'company' | 'other';
  /** Date of the event or transaction being researched, distinct from the BOE reference date. */
  readonly eventDate?: string;
  readonly matter?: string;
  readonly taxYear?: string;
  readonly filingYear?: string;
  readonly referenceDate?: string;
}
export interface LocalAiStatus {
  readonly enabled: boolean;
  readonly status: 'disabled' | 'not_configured' | 'available' | 'model_missing' | 'unavailable';
  readonly model?: string;
}
export interface LocalAiMetric {
  readonly event: 'inference' | 'coalesced' | 'rejected';
  readonly outcome: 'success' | 'unavailable' | 'cancelled' | 'busy' | 'coalesced';
  readonly modelCalls: 0 | 1;
  readonly durationMs: number;
  readonly queueWaitMs: number;
  readonly contextChars: number;
  readonly estimatedInputTokens: number;
}
export class LocalAiUnavailableError extends Error {
  public constructor() {
    super('Local AI is unavailable.');
    this.name = 'LocalAiUnavailableError';
  }
}
export class LocalAiBusyError extends Error {
  public constructor() {
    super('Local AI is busy.');
    this.name = 'LocalAiBusyError';
  }
}
export class LocalAiCancelledError extends Error {
  public constructor() {
    super('Local AI request was cancelled.');
    this.name = 'LocalAiCancelledError';
  }
}
export class LocalAiToolCallUnsupportedError extends Error {
  public constructor() {
    super('The configured local model did not request the approved web_search tool with the exact user-approved query.');
    this.name = 'LocalAiToolCallUnsupportedError';
  }
}
export class LocalAiContextBudgetError extends Error {
  public constructor() {
    super('The local AI context exceeds its configured budget.');
    this.name = 'LocalAiContextBudgetError';
  }
}

export interface QueuedInference {
  readonly signal: AbortSignal;
  readonly start: () => void;
  readonly reject: (error: Error) => void;
  readonly onAbort: () => void;
}
export interface SharedInference {
  readonly key: string;
  readonly controller: AbortController;
  readonly signal: AbortSignal;
  readonly subscribers: Set<symbol>;
  promise: Promise<string>;
  settled: boolean;
  queueWaitMs: number;
  modelCallStarted: boolean;
  readonly contextChars: number;
  readonly estimatedInputTokens: number;
  readonly submittedAt: number;
}
export interface OllamaChatPayload {
  readonly message?: {
    readonly content?: string;
    readonly tool_calls?: readonly {
      readonly function?: { readonly name?: string; readonly arguments?: unknown };
    }[];
  };
}
