import type {
  AiAnalyzeRequest,
  AiAnalyzeResponse,
  AiStatusResponse,
  CatalogItem,
  CompareResponse,
  CoverageResponse,
  HealthResponse,
  MapResponse,
  OverviewResponse,
  PicksResponse,
  ScreenerResponse,
  SectorDetailResponse,
  SectorsListResponse,
  StockDetailResponse,
} from './types';

function qs(params: Record<string, string | number | boolean | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, val] of Object.entries(params)) {
    if (val !== undefined && val !== null && val !== '') {
      search.set(key, String(val));
    }
  }
  const encoded = search.toString();
  return encoded ? `?${encoded}` : '';
}

async function fetchJson<T>(url: string, init?: RequestInit, timeoutMs = 45_000): Promise<T> {
  const method = (init?.method || 'GET').toUpperCase();
  const attempts = method === 'GET' ? 2 : 1;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        ...init,
        signal: init?.signal ?? controller.signal,
      });
      if (!res.ok) {
        let detail = `HTTP ${res.status}`;
        try {
          const data = await res.json();
          if (data?.detail) detail = String(data.detail);
        } catch {
          // ignore non-json error body
        }
        throw new Error(detail);
      }
      return (await res.json()) as T;
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw new Error('Request timed out waiting for the local API server. Please retry.');
      }
      if (error instanceof TypeError) {
        if (attempt + 1 < attempts) {
          await new Promise((resolve) => window.setTimeout(resolve, 350));
          continue;
        }
        throw new Error(
          'Could not reach the local API server (connection dropped or server restarting). Confirm uvicorn is running and retry.'
        );
      }
      throw error;
    } finally {
      window.clearTimeout(timer);
    }
  }
  throw new Error('Request failed unexpectedly.');
}

export const api = {
  health: () => fetchJson<HealthResponse>('/api/health'),

  catalog: (q = '', equitiesOnly = true) =>
    fetchJson<{ items: CatalogItem[] }>(`/api/catalog${qs({ q, equities_only: equitiesOnly })}`),

  refreshSnapshot: () =>
    fetchJson<{ status: 'queued' | 'complete'; requested_at?: string; rows?: number }>('/api/snapshot/refresh', {
      method: 'POST',
    }),

  refreshStatus: (requestedAt: string) =>
    fetchJson<{ status: 'queued' | 'complete' }>(`/api/snapshot/refresh-status${qs({ requested_at: requestedAt })}`),

  overview: (params: {
    universe: string;
    compareSymbols: string[];
    range: string;
    start?: string;
    end?: string;
    selectedDay?: string | null;
    breadthFilter: string;
    sectorMetric: string;
    includeAdvanced: boolean;
    include52w: boolean;
  }) =>
    fetchJson<OverviewResponse>(
      `/api/overview${qs({
        universe: params.universe,
        compare_symbols: params.compareSymbols.join(','),
        range: params.range,
        start: params.start,
        end: params.end,
        selected_day: params.selectedDay || undefined,
        breadth_filter: params.breadthFilter,
        sector_metric: params.sectorMetric,
        include_advanced: params.includeAdvanced,
        include_52w: params.include52w,
      })}`
    ),

  marketMap: (params: {
    universe: string;
    compareSymbols: string[];
    range: string;
    start?: string;
    end?: string;
    sizeBy: string;
    colorBy: string;
  }) =>
    fetchJson<MapResponse>(
      `/api/map${qs({
        universe: params.universe,
        compare_symbols: params.compareSymbols.join(','),
        range: params.range,
        start: params.start,
        end: params.end,
        size_by: params.sizeBy,
        color_by: params.colorBy,
      })}`
    ),

  sectors: (params: { range: string; start?: string; end?: string }) =>
    fetchJson<SectorsListResponse>(`/api/sectors${qs(params)}`),

  sectorDetail: (
    sector: string,
    params: {
      range: string;
      start?: string;
      end?: string;
      weighting: string;
      benchmark: string;
      corrCount: number;
    }
  ) =>
    fetchJson<SectorDetailResponse>(
      `/api/sectors/${encodeURIComponent(sector)}${qs({
        range: params.range,
        start: params.start,
        end: params.end,
        weighting: params.weighting,
        benchmark: params.benchmark,
        corr_count: params.corrCount,
      })}`
    ),

  stockDetail: (
    symbol: string,
    params: { range: string; start?: string; end?: string; peer?: string }
  ) =>
    fetchJson<StockDetailResponse>(
      `/api/stocks/${encodeURIComponent(symbol)}${qs({
        range: params.range,
        start: params.start,
        end: params.end,
        peer: params.peer,
      })}`
    ),

  analyzeStock: (
    symbol: string,
    payload: { question: string; range: string; start?: string; end?: string }
  ) =>
    fetchJson<{ symbol: string; answer: string; disclaimer: string }>(
      `/api/stocks/${encodeURIComponent(symbol)}/analyze`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }
    ),

  compare: (params: {
    entities: string[];
    range: string;
    start?: string;
    end?: string;
    weighting: string;
  }) =>
    fetchJson<CompareResponse>(
      `/api/compare${qs({
        entities: params.entities.join(','),
        range: params.range,
        start: params.start,
        end: params.end,
        weighting: params.weighting,
      })}`
    ),

  screener: (params: {
    range: string;
    start?: string;
    end?: string;
    sectors: string[];
    activeOnly: boolean;
    include52w: boolean;
    priceMin: number;
    capMin: number;
    volumeMin: number;
    peMax: number;
    dividendMin: number;
    returnMin: number;
    returnMax: number;
    sortBy: string;
    ascending: boolean;
  }) =>
    fetchJson<ScreenerResponse>(
      `/api/screener${qs({
        range: params.range,
        start: params.start,
        end: params.end,
        sectors: params.sectors.join(','),
        active_only: params.activeOnly,
        include_52w: params.include52w,
        price_min: params.priceMin,
        cap_min: params.capMin,
        volume_min: params.volumeMin,
        pe_max: params.peMax,
        dividend_min: params.dividendMin,
        return_min: params.returnMin,
        return_max: params.returnMax,
        sort_by: params.sortBy,
        ascending: params.ascending,
      })}`
    ),

  picks: (params: {
    strategy?: string;
    sector?: string;
    shariahOnly?: boolean;
    kse100Only?: boolean;
    excludeOverbought?: boolean;
    minMarketCap?: number;
  }) =>
    fetchJson<PicksResponse>(
      `/api/picks${qs({
        strategy: params.strategy,
        sector: params.sector,
        shariah_only: params.shariahOnly,
        kse100_only: params.kse100Only,
        exclude_overbought: params.excludeOverbought,
        min_market_cap: params.minMarketCap,
      })}`
    ),

  coverage: (params: { q?: string; onlyMissing?: boolean; onlyAnomalies?: boolean }) =>
    fetchJson<CoverageResponse>(
      `/api/coverage${qs({
        q: params.q,
        only_missing: params.onlyMissing,
        only_anomalies: params.onlyAnomalies,
      })}`
    ),

  aiStatus: () => fetchJson<AiStatusResponse>('/api/ai/status'),

  aiAnalyze: (payload: AiAnalyzeRequest) =>
    fetchJson<AiAnalyzeResponse>(
      '/api/ai/analyze',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      90_000
    ),
};
