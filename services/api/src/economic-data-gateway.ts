import type { EconomicDownload, EconomicSeries, EconomicSource } from './economic-data-contract.js';
import { ineMonthlyCpi } from './economic-data-ine.js';
import { EconomicTransportError, fetchEconomicJson } from './economic-data-transport.js';

const MINUTE = 60_000;
const MAX_REQUESTS = 6;
const MAX_STALE_MS = 31 * 24 * 60 * MINUTE;
const CIRCUIT_THRESHOLD = 3;
const CIRCUIT_COOLDOWN_MS = MINUTE;

type Failure = 'busy' | 'rate-limited' | 'offline' | 'invalid-response';

interface Cached {
  readonly series: EconomicSeries;
  readonly dataUrl: string;
  readonly values: EconomicDownload;
  readonly downloadedMs: number;
  readonly checkedMs: number;
  readonly validators: Readonly<Record<string, string>>;
}

export type EconomicDataResult =
  | { readonly status: 'disabled' | 'unknown-series' }
  | { readonly status: 'unavailable'; readonly reason: Failure }
  | (EconomicDownload & {
      readonly status: 'fresh' | 'stale';
      readonly series: EconomicSeries;
      readonly request: { readonly officialDataUrl: string; readonly lastObservations: number };
      readonly downloadedAt: string;
      readonly checkedAt: string;
      readonly ageMs: number;
      readonly reason?: Failure;
    });

interface GatewayOptions {
  readonly source?: EconomicSource;
  readonly enabled?: boolean;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly random?: () => number;
  readonly sleep?: (milliseconds: number) => Promise<void>;
}

/**
 * Internal-only service. Accepts an enum-like catalogue key, never free-form
 * URLs, filters, credentials, or request context. No routes or model tools.
 */
export class EconomicDataGateway {
  private readonly source: EconomicSource;
  private readonly cache = new Map<string, Cached>();
  private readonly requests: number[] = [];
  private inFlight: string | null = null;
  private failures = 0;
  private blockedUntil = 0;
  private readonly now: () => number;
  private readonly fetcher: typeof fetch;
  private readonly random: () => number;
  private readonly sleep: (milliseconds: number) => Promise<void>;

  public constructor(private readonly options: GatewayOptions = {}) {
    this.source = options.source ?? ineMonthlyCpi;
    this.now = options.now ?? Date.now;
    this.fetcher = options.fetch ?? fetch;
    this.random = options.random ?? Math.random;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  public listSeries(): readonly EconomicSeries[] {
    return structuredClone(this.source.catalogue);
  }

  private show(entry: Cached, reason?: Failure): EconomicDataResult {
    const ageMs = Math.max(0, this.now() - entry.checkedMs);
    return structuredClone({
      ...entry.values, series: entry.series, status: reason ? 'stale' as const : 'fresh' as const,
      request: { officialDataUrl: entry.dataUrl, lastObservations: 36 },
      downloadedAt: new Date(entry.downloadedMs).toISOString(),
      checkedAt: new Date(entry.checkedMs).toISOString(), ageMs,
      warnings: [...entry.values.warnings, ...(reason ? ['Datos en caché sin validación reciente; no representan una consulta actual.'] : [])],
      ...(reason ? { reason } : {}),
    });
  }

  private fallback(cached: Cached | undefined, reason: Failure): EconomicDataResult {
    if (cached && this.now() - cached.checkedMs <= MAX_STALE_MS) return this.show(cached, reason);
    return { status: 'unavailable', reason };
  }

  private reserve(): boolean {
    const now = this.now();
    while (this.requests.length && this.requests[0]! <= now - MINUTE) this.requests.shift();
    if (this.requests.length >= MAX_REQUESTS) return false;
    this.requests.push(now);
    return true;
  }

  private async download(url: string, cached: Cached | undefined) {
    for (let attempt = 0; ; attempt += 1) {
      if (!this.reserve()) return { kind: 'limited' as const };
      try {
        return await fetchEconomicJson(this.fetcher, url, cached?.validators ?? {}, this.now());
      } catch (error) {
        const normalized = error instanceof EconomicTransportError ? error : new EconomicTransportError(true);
        if (!normalized.retryable) throw normalized;
        if (normalized.retryAfterMs > 0) this.blockedUntil = Math.max(this.blockedUntil, this.now() + normalized.retryAfterMs);
        const delay = Math.max(150 + Math.floor(this.random() * 200), normalized.retryAfterMs);
        if (attempt > 0 || delay > 1_000) throw normalized;
        await this.sleep(delay);
      }
    }
  }

  public async getSeries(id: string): Promise<EconomicDataResult> {
    if (this.options.enabled !== true) return { status: 'disabled' };
    const series = this.source.catalogue.find((entry) => entry.id === id);
    if (!series) return { status: 'unknown-series' };
    const cached = this.cache.get(series.id);
    if (cached && this.now() - cached.checkedMs < this.source.ttlMs) return this.show(cached);
    if (this.blockedUntil > this.now()) return this.fallback(cached, 'offline');
    if (this.inFlight) return this.fallback(cached, 'busy');
    this.inFlight = series.id;
    try {
      return await this.refresh(series, cached);
    } finally { this.inFlight = null; }
  }

  private async refresh(series: EconomicSeries, cached: Cached | undefined): Promise<EconomicDataResult> {
    const url = this.source.requestUrl(series);
    let response: Awaited<ReturnType<EconomicDataGateway['download']>>;
    try { response = await this.download(url, cached); }
    catch (error) {
      this.failures += 1;
      if (this.failures >= CIRCUIT_THRESHOLD) this.blockedUntil = Math.max(this.blockedUntil, this.now() + CIRCUIT_COOLDOWN_MS);
      return this.fallback(cached, error instanceof EconomicTransportError && !error.retryable ? 'invalid-response' : 'offline');
    }
    if (response.kind === 'limited') return this.fallback(cached, 'rate-limited');

    let next: Cached;
    if (response.kind === 'unchanged') {
      if (!cached) return { status: 'unavailable', reason: 'invalid-response' };
      next = { ...cached, checkedMs: this.now() };
    } else {
      try {
        const values = this.source.decode(series, response.body);
        const time = this.now();
        next = { series, dataUrl: url, values, downloadedMs: time, checkedMs: time, validators: response.validators };
      } catch { return this.fallback(cached, 'invalid-response'); }
    }
    this.failures = 0;
    this.cache.set(series.id, next);
    return this.show(next);
  }
}
