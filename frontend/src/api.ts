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
  PortfolioDetailResponse,
  PortfoliosListResponse,
  ScreenerResponse,
  SectorDetailResponse,
  SectorsListResponse,
  StockDetailResponse,
  TradeWritePayload,
  TradingQuoteResponse,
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

  portfolios: () => fetchJson<PortfoliosListResponse>('/api/portfolios'),

  portfolioDetail: (portfolioId: number) =>
    fetchJson<PortfolioDetailResponse>(`/api/portfolios/${portfolioId}`),

  createPortfolio: (payload: {
    name: string;
    mode: 'paper' | 'live';
    description?: string;
    initial_cash: number;
    default_fee_bps?: number;
    default_div_wht_pct?: number;
    seed_recommended?: boolean;
  }) =>
    fetchJson<PortfolioDetailResponse>('/api/portfolios', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  updatePortfolio: (
    portfolioId: number,
    payload: {
      name?: string;
      description?: string;
      initial_cash?: number;
      default_fee_bps?: number;
      default_div_wht_pct?: number;
    }
  ) =>
    fetchJson<PortfolioDetailResponse>(`/api/portfolios/${portfolioId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  deletePortfolio: (portfolioId: number) =>
    fetchJson<{ deleted: boolean; portfolio_id: number }>(`/api/portfolios/${portfolioId}`, {
      method: 'DELETE',
    }),

  createTrade: (portfolioId: number, payload: TradeWritePayload) =>
    fetchJson<PortfolioDetailResponse>(`/api/portfolios/${portfolioId}/trades`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  updateTrade: (portfolioId: number, tradeId: number, payload: TradeWritePayload) =>
    fetchJson<PortfolioDetailResponse>(`/api/portfolios/${portfolioId}/trades/${tradeId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  deleteTrade: (portfolioId: number, tradeId: number) =>
    fetchJson<PortfolioDetailResponse>(`/api/portfolios/${portfolioId}/trades/${tradeId}`, {
      method: 'DELETE',
    }),

  resetPortfolio: (portfolioId: number, payload: { reseed_recommended: boolean; initial_cash?: number }) =>
    fetchJson<PortfolioDetailResponse>(`/api/portfolios/${portfolioId}/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  seedRecommendedPortfolio: (portfolioId: number) =>
    fetchJson<PortfolioDetailResponse>(`/api/portfolios/${portfolioId}/seed-recommended`, {
      method: 'POST',
    }),

  tradingQuote: (symbol: string) =>
    fetchJson<TradingQuoteResponse>(`/api/trading/quote/${encodeURIComponent(symbol.trim().toUpperCase())}`),

  watchlistEnriched: () =>
    fetchJson<{
      items: Array<{
        symbol: string;
        notes: string;
        added_at: string;
        note_count: number;
        name: string;
        sector_name: string;
        price: number | null;
        change_pct: number | null;
        market_cap: number | null;
        pe_ratio: number | null;
        dividend_yield: number | null;
      }>;
    }>('/api/watchlist/enriched'),

  addWatchlist: (symbol: string, notes = '') =>
    fetchJson<{ item: { symbol: string; notes: string; added_at: string } }>('/api/watchlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol: symbol.trim().toUpperCase(), notes }),
    }),

  removeWatchlist: (symbol: string) =>
    fetchJson<{ deleted: boolean }>(`/api/watchlist/${encodeURIComponent(symbol.trim().toUpperCase())}`, {
      method: 'DELETE',
    }),

  stockNotes: (symbol = '') =>
    fetchJson<{
      notes: Array<{
        id: number;
        symbol: string;
        title: string;
        content: string;
        created_at: string;
        updated_at: string;
      }>;
    }>(`/api/notes${qs({ symbol: symbol ? symbol.trim().toUpperCase() : undefined })}`),

  createStockNote: (payload: { symbol: string; title: string; content: string }) =>
    fetchJson<{
      note: { id: number; symbol: string; title: string; content: string; created_at: string; updated_at: string };
    }>('/api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        symbol: payload.symbol.trim().toUpperCase(),
        title: payload.title,
        content: payload.content,
      }),
    }),

  updateStockNote: (noteId: number, payload: { title?: string; content?: string }) =>
    fetchJson<{
      note: { id: number; symbol: string; title: string; content: string; created_at: string; updated_at: string };
    }>(`/api/notes/${noteId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  deleteStockNote: (noteId: number) =>
    fetchJson<{ deleted: boolean }>(`/api/notes/${noteId}`, {
      method: 'DELETE',
    }),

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

  radar: (refreshNews = false) =>
    fetchJson<{
      generated_at: string;
      held_symbols: string[];
      watched_symbols: string[];
      news_last_fetched_at: string | null;
      notices: Array<{
        kind: string;
        severity: string;
        symbol?: string | null;
        title: string;
        detail: string;
        source_url?: string;
        in_focus?: boolean;
      }>;
      news: Array<{
        id: number;
        source: string;
        source_label: string;
        source_url: string;
        title: string;
        summary: string;
        published_at: string;
        category: string;
        impact: string;
        matched_symbols: string[];
        matched_sectors: string[];
        touches_portfolio: boolean;
        touches_watchlist: boolean;
      }>;
      sector_rotation?: {
        empty: boolean;
        as_of_date?: string;
        macro_direction?: Record<string, string>;
        sectors: Array<{
          sector: string;
          stocks: number;
          quadrant: string;
          rs_3m_pct: number;
          rs_1m_pct: number;
          rs_momentum: number;
          breadth_above_sma50_pct: number;
          avg_conviction: number;
          top_symbol: string;
          top_score: number;
          top_setup?: string;
          macro_tags?: string[];
        }>;
      };
    }>(`/api/radar${qs({ refresh_news: refreshNews })}`),

  news: (params: { symbol?: string; category?: string; holdingsOnly?: boolean; limit?: number }) =>
    fetchJson<{
      last_fetched_at: string | null;
      count: number;
      items: Array<{
        id: number;
        source_label: string;
        source_url: string;
        title: string;
        summary: string;
        published_at: string;
        category: string;
        impact: string;
        matched_symbols: string[];
        matched_sectors: string[];
        touches_portfolio: boolean;
        touches_watchlist: boolean;
      }>;
    }>(
      `/api/news${qs({
        symbol: params.symbol,
        category: params.category,
        holdings_only: params.holdingsOnly || undefined,
        limit: params.limit ?? 30,
      })}`
    ),

  refreshNews: (force = true) =>
    fetchJson<{ refreshed: boolean; inserted: number; parsed?: number; errors: string[] }>(
      `/api/news/refresh${qs({ force })}`,
      { method: 'POST' },
      30_000
    ),
};
