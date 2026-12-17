export type RangePreset =
  | '1D'
  | '5D'
  | '1M'
  | '3M'
  | '6M'
  | 'YTD'
  | '1Y'
  | '3Y'
  | '5Y'
  | 'Max'
  | 'Custom';

export const RANGE_OPTIONS: RangePreset[] = [
  '1D',
  '5D',
  '1M',
  '3M',
  '6M',
  'YTD',
  '1Y',
  '3Y',
  '5Y',
  'Max',
  'Custom',
];

export interface FreshnessInfo {
  label: string;
  observed_at: string | null;
  local_label?: string;
  age_minutes: number | null;
  is_today: boolean;
}

export interface HealthResponse {
  ok: boolean;
  worker_alive: boolean;
  freshness: FreshnessInfo;
  earliest_date: string | null;
  latest_date: string | null;
  sectors: string[];
  instrument_count: number;
  snapshot_count: number;
}

export interface CatalogItem {
  symbol: string;
  name: string;
  sector: string;
  sessions: number;
  latest_date: string | null;
  latest_close: number | null;
  is_debt: number;
  is_etf: number;
  is_gem: number;
}

export type CompareKind = 'stock' | 'sector';

export interface CompareItem {
  token: string;
  kind: CompareKind;
  value: string;
}

export interface BoardRow {
  symbol: string;
  name?: string;
  sector_name?: string;
  price?: number | null;
  change_pct?: number | null;
  period_return_pct?: number | null;
  market_cap?: number | null;
  volume_avg_30d?: number | null;
  pe_ratio?: number | null;
  dividend_yield?: number | null;
  free_float?: number | null;
  traded_today?: boolean | null;
  estimated_value_30d?: number | null;
  annualized_volatility_pct?: number | null;
  '52w_high'?: number | null;
  '52w_low'?: number | null;
  distance_from_high_pct?: number | null;
  distance_from_low_pct?: number | null;
  [key: string]: unknown;
}

export interface OverviewResponse {
  empty: boolean;
  empty_reason?: string;
  freshness: FreshnessInfo;
  range: string;
  range_start: string;
  range_end: string;
  selected_day?: string | null;
  sectors_list?: string[];
  stats?: {
    board_symbols: number;
    active_count: number;
    up: number;
    down: number;
    flat: number;
    net_breadth: number;
    history_covered: number;
    history_total: number;
  };
  breadth_history?: Array<{
    date: string;
    advancers: number;
    decliners: number;
    unchanged: number;
    up_volume: number;
    down_volume: number;
    advance_decline: number;
    cumulative_ad: number;
    up_down_volume_ratio: number | null;
  }>;
  sector_performance?: Array<{
    sector_name: string;
    metric_value: number | null;
    constituents: number;
  }>;
  treemap_preview?: Array<{
    symbol: string;
    name?: string;
    sector_name: string;
    price: number | null;
    period_return_pct: number | null;
    market_cap: number;
  }>;
  internals?:
    | {
        mode: '1d';
        cap_weighted_return: number | null;
        equal_weighted_return: number | null;
      }
    | {
        mode: 'series';
        series: Array<{
          date: string;
          equal_return_pct: number | null;
          cap_return_pct: number | null;
        }>;
      };
  active_board?: BoardRow[];
  full_board?: BoardRow[];
  advanced?: {
    most_active: BoardRow[];
    highest_volatility: BoardRow[];
  } | null;
  extremes_52w?: {
    highs: BoardRow[];
    lows: BoardRow[];
  } | null;
}

export interface MapNode extends BoardRow {
  sector_name: string;
  map_size: number;
  map_color: number | null;
  return_percentile?: number | null;
}

export interface MapResponse {
  empty: boolean;
  freshness: FreshnessInfo;
  range_start?: string;
  range_end?: string;
  size_by?: string;
  color_by?: string;
  nodes: MapNode[];
}

export interface SectorRollupRow {
  sector_name: string;
  period_return_pct: number | null;
  market_cap: number | null;
  avg_volume_30d: number | null;
  advancing_share: number | null;
  advancing_share_pct: number | null;
  symbols: number;
}

export interface SectorsListResponse {
  freshness: FreshnessInfo;
  range_start: string;
  range_end: string;
  sectors: SectorRollupRow[];
}

export interface SectorDetailResponse {
  sector: string;
  freshness: FreshnessInfo;
  range_start: string;
  range_end: string;
  available_sectors: string[];
  summary: {
    constituents: number;
    range_return_pct: number | null;
    market_cap_total: number | null;
    avg_pe: number | null;
    avg_dividend_yield: number | null;
    advancing_share_pct: number | null;
    advances: number;
    declines: number;
    avg_volume_30d: number | null;
  };
  index_series: Array<{ date: string; return_pct: number; index: number }>;
  benchmark_series: Array<{ date: string; return_pct: number; index: number }>;
  benchmark_label: string;
  breadth: {
    above50: number;
    above200: number;
    total_with_history: number;
    near_high: number;
    near_low: number;
  };
  correlation: {
    symbols: string[];
    matrix: Array<Array<number | null>>;
  };
  constituents: BoardRow[];
}

export interface StockBar {
  date: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number;
  volume: number | null;
  is_anomaly: number;
  daily_return_pct: number | null;
  sma_20: number | null;
  sma_50: number | null;
  sma_200: number | null;
  ema_20: number | null;
  bb_mid: number | null;
  bb_high: number | null;
  bb_low: number | null;
  rsi_14: number | null;
  macd: number | null;
  macd_signal: number | null;
  macd_histogram: number | null;
  stochastic: number | null;
  volume_avg20: number | null;
  drawdown_pct: number | null;
  atr_14: number | null;
}

export interface StockDetailResponse {
  symbol: string;
  name: string;
  sector: string;
  has_history: boolean;
  freshness: FreshnessInfo;
  range?: string;
  range_start: string;
  range_end: string;
  quote: Record<string, unknown>;
  metrics?: {
    last_price: number | null;
    daily_change_pct: number | null;
    selected_range_return_pct: number | null;
    volatility_pct: number | null;
    sessions: number;
    market_cap: number | null;
    pe_ratio: number | null;
    dividend_yield: number | null;
    volume_avg_30d: number | null;
    range_52w_low: number | null;
    range_52w_high: number | null;
    latest_rsi_14: number | null;
    latest_sma_20: number | null;
    latest_sma_50: number | null;
    latest_sma_200: number | null;
    latest_macd: number | null;
  };
  bars?: StockBar[];
  peer_candidates?: string[];
  peer_overlay?: Array<Record<string, string | number | null>>;
  returns_comparison?: Array<{
    period: string;
    stock_return: number | null;
    sector_return: number | null;
    market_return: number | null;
  }>;
  peer_leaders?: BoardRow[];
  seasonality?: Array<{ year: number; month: number; return_pct: number | null }>;
}

export interface CompareResponse {
  freshness: FreshnessInfo;
  range: string;
  range_start: string;
  range_end: string;
  mode: '1d' | 'series';
  items: Array<{ token: string; entity: string; return_pct: number }>;
  series: Array<{
    token: string;
    entity: string;
    points: Array<{ date: string; return_pct: number | null }>;
  }>;
  summary: Array<{
    token: string;
    entity: string;
    latest_date?: string;
    return_pct: number | null;
  }>;
  available_stocks: string[];
  available_sectors: string[];
}

export interface ScreenerResponse {
  freshness: FreshnessInfo;
  range_start: string;
  range_end: string;
  available_sectors: string[];
  total_matches: number;
  rows: BoardRow[];
}

export interface CoverageResponse {
  freshness: FreshnessInfo;
  worker_alive: boolean;
  totals: {
    directory_instruments: number;
    equities_total: number;
    equities_with_history: number;
    missing_history: number;
    debt_listings: number;
    flagged_bars: number;
  };
  runs: Array<{
    id: number;
    source: string;
    started_at: string;
    completed_at: string | null;
    expected_symbols: number;
    completed_symbols: number;
    failed_symbols: number;
    snapshot_rows: number;
    status: string;
  }>;
  latest_failures: Array<{
    run_id: number;
    symbol: string;
    error: string;
  }>;
  directory: Array<{
    symbol: string;
    name: string;
    sector: string;
    is_etf: number;
    is_debt: number;
    is_gem: number;
    sessions: number;
    first_date: string | null;
    latest_date: string | null;
    anomaly_rows: number;
  }>;
  debt_tables: Record<string, Array<Record<string, unknown>>>;
}

export type AiScope = 'stock' | 'sector' | 'compare' | 'market';

export interface AiStatusResponse {
  configured: boolean;
  key_count: number;
  models: string[];
  default_model: string | null;
}

export interface AiChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AiAnalyzeRequest {
  scope: AiScope;
  symbol?: string;
  sector?: string;
  entities?: string[];
  range: string;
  start?: string;
  end?: string;
  model?: string;
  messages: AiChatMessage[];
}

export interface AiAnalyzeResponse {
  scope: AiScope;
  context_label: string;
  answer: string;
  model: string;
  usage: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    [key: string]: unknown;
  };
  disclaimer: string;
  context_summary: Record<string, unknown>;
}

export interface PicksStrategyProfile {
  id: string;
  label: string;
  short_label: string;
  tagline: string;
  description: string;
  weights: {
    momentum: number;
    risk_adjusted: number;
    value_income: number;
    liquidity_scale: number;
    trend: number;
  };
}

export interface PickItem {
  rank: number;
  symbol: string;
  name: string;
  sector_name: string;
  price: number | null;
  change_pct: number | null;
  conviction_score: number;
  bucket_score?: number;
  verdict: 'High Conviction' | 'Accumulate' | 'Watchlist' | 'Pass' | string;
  momentum_score: number | null;
  risk_score: number | null;
  value_income_score: number | null;
  liquidity_scale_score: number | null;
  trend_score: number | null;
  ret_1m_pct: number | null;
  ret_3m_pct: number | null;
  ret_6m_pct: number | null;
  ret_1y_pct: number | null;
  alpha_1y_pct: number | null;
  volatility_1y_pct: number | null;
  sharpe_like: number | null;
  max_drawdown_1y_pct: number | null;
  positive_months_pct: number | null;
  pe_ratio: number | null;
  dividend_yield: number | null;
  market_cap: number | null;
  volume_avg_30d: number | null;
  daily_turnover_30d: number | null;
  rsi_14: number | null;
  distance_from_high_pct: number | null;
  sma_50: number | null;
  sma_200: number | null;
  is_kse100: boolean;
  is_shariah: boolean;
  index_tags: string[];
  headline: string;
  reasons: string[];
  cautions: string[];
}

export interface PicksSectorLeader {
  sector: string;
  stocks: number;
  avg_conviction: number | null;
  top_conviction: number | null;
  avg_ret_1y_pct: number | null;
  avg_ret_3m_pct: number | null;
  avg_div_yield_pct: number | null;
}

export interface PicksResponse {
  empty: boolean;
  freshness: FreshnessInfo;
  as_of_date?: string;
  strategy: string;
  active_profile?: PicksStrategyProfile;
  strategies: PicksStrategyProfile[];
  available_sectors?: string[];
  benchmarks: {
    KSE100?: {
      ret_1m_pct: number | null;
      ret_3m_pct: number | null;
      ret_6m_pct: number | null;
      ret_1y_pct: number | null;
    };
  };
  screen_summary: {
    total_snapshot?: number;
    excluded_non_equity?: number;
    excluded_non_compliant?: number;
    excluded_penny_or_illiquid?: number;
    excluded_insufficient_history?: number;
    excluded_corp_action?: number;
    qualified_count?: number;
    filtered_count?: number;
    high_conviction_count?: number;
    accumulate_count?: number;
  };
  spotlight: Record<string, PickItem[]>;
  sector_leaders: PicksSectorLeader[];
  picks: PickItem[];
  methodology_note?: string;
}

