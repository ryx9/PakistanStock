import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { Grid2x2, RotateCcw } from 'lucide-react';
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
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-[#eef5f7]">Screener</h1>
            {isFetching && data && (
              <span className="rounded-full border border-[#48d5ad]/30 bg-[#48d5ad]/10 px-2 py-0.5 text-[10px] font-medium text-[#66e5c0]">
                Updating…
              </span>
            )}
          </div>
          <p className="text-xs text-[#8ca3ae] mt-0.5">
            Filter the latest PSX snapshot by liquidity, valuation, dividend yield, and selected-range return
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={resetFilters}
            className="h-8 inline-flex items-center gap-1.5 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#0d1922] px-3 text-xs text-[#b8cbd3] hover:text-white cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Reset
          </button>
          <button
            type="button"
            disabled={rows.length === 0}
            onClick={sendToMap}
            className="h-8 inline-flex items-center gap-1.5 rounded-lg bg-[#48d5ad] px-3 text-xs font-semibold text-[#061318] hover:bg-[#5ee2bc] disabled:opacity-40 cursor-pointer"
          >
            <Grid2x2 className="w-3.5 h-3.5" /> Send Results to Compare &amp; Map
          </button>
        </div>
      </div>

      {/* Filters Card */}
      <div className="rounded-xl border border-[rgba(165,195,205,0.14)] bg-[#0c1821] p-4 space-y-4 text-xs">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <label className="space-y-1">
            <span className="text-[#8ca3ae]">Sector</span>
            <select
              value={selectedSectors[0] || ''}
              onChange={(e) => setSelectedSectors(e.target.value ? [e.target.value] : [])}
              className="w-full h-8 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2.5 text-[#e7f0f3]"
            >
              <option value="">All sectors</option>
              {(data?.available_sectors || []).map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-[#8ca3ae]">Sort by</span>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              className="w-full h-8 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2.5 text-[#e7f0f3]"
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
            <label className="inline-flex items-center gap-1.5 text-[#c7d7de] cursor-pointer">
              <input
                type="checkbox"
                checked={ascending}
                onChange={(e) => setAscending(e.target.checked)}
                className="accent-[#48d5ad]"
              />
              Ascending
            </label>
            <label className="inline-flex items-center gap-1.5 text-[#c7d7de] cursor-pointer">
              <input
                type="checkbox"
                checked={activeOnly}
                onChange={(e) => setActiveOnly(e.target.checked)}
                className="accent-[#48d5ad]"
              />
              Traded today only
            </label>
          </div>

          <div className="flex items-end pb-1">
            <label className="inline-flex items-center gap-1.5 text-[#c7d7de] cursor-pointer">
              <input
                type="checkbox"
                checked={include52w}
                onChange={(e) => setInclude52w(e.target.checked)}
                className="accent-[#48d5ad]"
              />
              Include 52-week metrics
            </label>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 pt-2 border-t border-[rgba(165,195,205,0.08)]">
          <label className="space-y-1">
            <span className="text-[#8ca3ae]">Min price (PKR)</span>
            <input
              type="number"
              min={0}
              value={priceMin}
              onChange={(e) => setPriceMin(Number(e.target.value) || 0)}
              className="w-full h-8 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2.5 text-[#e7f0f3]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#8ca3ae]">Min market cap</span>
            <input
              type="number"
              min={0}
              value={capMin}
              onChange={(e) => setCapMin(Number(e.target.value) || 0)}
              className="w-full h-8 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2.5 text-[#e7f0f3]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#8ca3ae]">Min 30d avg vol</span>
            <input
              type="number"
              min={0}
              value={volumeMin}
              onChange={(e) => setVolumeMin(Number(e.target.value) || 0)}
              className="w-full h-8 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2.5 text-[#e7f0f3]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#8ca3ae]">Max P/E (0 = off)</span>
            <input
              type="number"
              min={0}
              step="0.5"
              value={peMax}
              onChange={(e) => setPeMax(Number(e.target.value) || 0)}
              className="w-full h-8 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2.5 text-[#e7f0f3]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#8ca3ae]">Min div yield (%)</span>
            <input
              type="number"
              min={0}
              step="0.5"
              value={dividendMin}
              onChange={(e) => setDividendMin(Number(e.target.value) || 0)}
              className="w-full h-8 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2.5 text-[#e7f0f3]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#8ca3ae]">Min return (%)</span>
            <input
              type="number"
              value={returnMin}
              onChange={(e) => setReturnMin(Number(e.target.value))}
              className="w-full h-8 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2.5 text-[#e7f0f3]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#8ca3ae]">Max return (%)</span>
            <input
              type="number"
              value={returnMax}
              onChange={(e) => setReturnMax(Number(e.target.value))}
              className="w-full h-8 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2.5 text-[#e7f0f3]"
            />
          </label>
        </div>
      </div>

      {isLoading && !data ? (
        <div className="h-96 rounded-xl bg-[#10202b] animate-pulse" />
      ) : error && !data ? (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-6 text-sm text-rose-200">
          {error instanceof Error ? error.message : 'Screener failed.'}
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
