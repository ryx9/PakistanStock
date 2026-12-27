import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Grid2x2, RotateCcw } from 'lucide-react';
import { api } from '../api';
import { DataTable, type TableColumn } from '../components/DataTable';
import { useAppState } from '../state/AppStateContext';

const BASE_COLS: TableColumn[] = [
  { key: 'symbol', label: 'Symbol', linkType: 'stock' },
  { key: 'name', label: 'Company' },
  { key: 'sector_name', label: 'Sector', linkType: 'sector' },
  { key: 'price', label: 'Price', format: 'price', align: 'right' },
  { key: 'period_return_pct', label: 'Return %', format: 'percent', align: 'right' },
  { key: 'market_cap', label: 'Market Cap', format: 'pkr_compact', align: 'right' },
  { key: 'volume_avg_30d', label: '30d Avg Vol', format: 'compact', align: 'right' },
  { key: 'pe_ratio', label: 'P/E', format: 'number', align: 'right' },
  { key: 'dividend_yield', label: 'Div Yield %', format: 'percent', align: 'right' },
  { key: 'traded_today', label: 'Traded Today', format: 'boolean' },
];

const COLS_52W: TableColumn[] = [
  ...BASE_COLS,
  { key: '52w_high', label: '52W High', format: 'price', align: 'right' },
  { key: '52w_low', label: '52W Low', format: 'price', align: 'right' },
  { key: 'distance_from_high_pct', label: 'vs 52W High', format: 'percent', align: 'right' },
];

export function ScreenerPage() {
  const { range, customStart, customEnd, addManyToCompare } = useAppState();
  const navigate = useNavigate();

  const [selectedSectors, setSelectedSectors] = useState<string[]>([]);
  const [activeOnly, setActiveOnly] = useState(false);
  const [include52w, setInclude52w] = useState(false);
  const [sortBy, setSortBy] = useState('period_return_pct');
  const [ascending, setAscending] = useState(false);
  const [priceMin, setPriceMin] = useState(0);
  const [capMin, setCapMin] = useState(0);
  const [volumeMin, setVolumeMin] = useState(0);
  const [peMax, setPeMax] = useState(0);
  const [dividendMin, setDividendMin] = useState(0);
  const [returnMin, setReturnMin] = useState(-100);
  const [returnMax, setReturnMax] = useState(1000);

  const { data, isLoading, isFetching, error } = useQuery({
    queryKey: [
      'screener',
      range,
      range === 'Custom' ? customStart : '',
      range === 'Custom' ? customEnd : '',
      selectedSectors.join(','),
      activeOnly,
      include52w,
      priceMin,
      capMin,
      volumeMin,
      peMax,
      dividendMin,
      returnMin,
      returnMax,
      sortBy,
      ascending,
    ],
    queryFn: () =>
      api.screener({
        range,
        start: range === 'Custom' ? customStart : undefined,
        end: range === 'Custom' ? customEnd : undefined,
        sectors: selectedSectors,
        activeOnly,
        include52w,
        priceMin,
        capMin,
        volumeMin,
        peMax,
        dividendMin,
        returnMin,
        returnMax,
        sortBy,
        ascending,
      }),
  });

  const resetFilters = () => {
    setSelectedSectors([]);
    setActiveOnly(false);
    setInclude52w(false);
    setPriceMin(0);
    setCapMin(0);
    setVolumeMin(0);
    setPeMax(0);
    setDividendMin(0);
    setReturnMin(-100);
    setReturnMax(1000);
    setSortBy('period_return_pct');
    setAscending(false);
  };

  const rows = useMemo(() => data?.rows || [], [data?.rows]);

  const sendToMap = () => {
    const items = rows.slice(0, 100).map((r) => ({ kind: 'stock' as const, value: String(r.symbol) }));
    addManyToCompare(items);
    navigate('/map');
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--border)]">
        <div className="text-[13px] text-[var(--ink-muted)]">
          Filter PSX equities by liquidity, valuation, dividend yield, and selected-range return.
          {isFetching && data && <span className="ml-2 text-[var(--ink)]">Updating…</span>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={resetFilters} className="terminal-btn h-8 px-2.5 text-[13px] inline-flex items-center gap-1.5">
            <RotateCcw className="w-3.5 h-3.5" /> Reset
          </button>
          <button
            type="button"
            disabled={rows.length === 0}
            onClick={sendToMap}
            className="terminal-btn-primary h-8 px-3 text-[13px] inline-flex items-center gap-1.5 disabled:opacity-40"
          >
            <Grid2x2 className="w-3.5 h-3.5" /> Send to Compare &amp; Map
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="terminal-panel p-4 space-y-3 text-[13px]">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <label className="space-y-1">
            <span className="text-[11px] uppercase tracking-wider text-[var(--ink-muted)]">Sector</span>
            <select
              value={selectedSectors[0] || ''}
              onChange={(e) => setSelectedSectors(e.target.value ? [e.target.value] : [])}
              className="terminal-input w-full h-8 px-2 text-[13px]"
            >
              <option value="">All sectors</option>
              {(data?.available_sectors || []).map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-[11px] uppercase tracking-wider text-[var(--ink-muted)]">Sort by</span>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              className="terminal-input w-full h-8 px-2 text-[13px]"
            >
              <option value="period_return_pct">Period return (%)</option>
              <option value="market_cap">Market cap</option>
              <option value="volume_avg_30d">30d average volume</option>
              <option value="pe_ratio">P/E ratio</option>
              <option value="dividend_yield">Dividend yield (%)</option>
              <option value="price">Price (PKR)</option>
            </select>
          </label>

          <div className="flex items-end gap-4 pb-1">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={ascending} onChange={(e) => setAscending(e.target.checked)} className="accent-[var(--ink)]" />
              Ascending
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={activeOnly} onChange={(e) => setActiveOnly(e.target.checked)} className="accent-[var(--ink)]" />
              Traded today
            </label>
          </div>

          <div className="flex items-end pb-1">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={include52w} onChange={(e) => setInclude52w(e.target.checked)} className="accent-[var(--ink)]" />
              Include 52W metrics
            </label>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 pt-3 border-t border-[var(--border)]">
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--ink-muted)]">Min price</span>
            <input type="number" min={0} value={priceMin} onChange={(e) => setPriceMin(Number(e.target.value) || 0)} className="terminal-input w-full h-8 px-2 tabular-nums" />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--ink-muted)]">Min cap</span>
            <input type="number" min={0} value={capMin} onChange={(e) => setCapMin(Number(e.target.value) || 0)} className="terminal-input w-full h-8 px-2 tabular-nums" />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--ink-muted)]">Min 30d vol</span>
            <input type="number" min={0} value={volumeMin} onChange={(e) => setVolumeMin(Number(e.target.value) || 0)} className="terminal-input w-full h-8 px-2 tabular-nums" />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--ink-muted)]">Max P/E (0=off)</span>
            <input type="number" min={0} step="0.5" value={peMax} onChange={(e) => setPeMax(Number(e.target.value) || 0)} className="terminal-input w-full h-8 px-2 tabular-nums" />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--ink-muted)]">Min div %</span>
            <input type="number" min={0} step="0.5" value={dividendMin} onChange={(e) => setDividendMin(Number(e.target.value) || 0)} className="terminal-input w-full h-8 px-2 tabular-nums" />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--ink-muted)]">Min ret %</span>
            <input type="number" value={returnMin} onChange={(e) => setReturnMin(Number(e.target.value))} className="terminal-input w-full h-8 px-2 tabular-nums" />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--ink-muted)]">Max ret %</span>
            <input type="number" value={returnMax} onChange={(e) => setReturnMax(Number(e.target.value))} className="terminal-input w-full h-8 px-2 tabular-nums" />
          </label>
        </div>
      </div>

      {isLoading && !data ? (
        <div className="h-96 terminal-panel animate-pulse" />
      ) : error && !data ? (
        <div className="terminal-panel p-4 flex items-center gap-2 text-[14px]">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error instanceof Error ? error.message : 'Screener failed.'}</span>
        </div>
      ) : (
        <DataTable
          title="Screener Results"
          subtitle={`${data?.total_matches.toLocaleString() ?? 0} instruments match`}
          rows={rows}
          columns={include52w ? COLS_52W : BASE_COLS}
          defaultPageSize={50}
          filename="psx-screener-results"
        />
      )}
    </div>
  );
}
