import { useDeferredValue, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import type * as echarts from 'echarts';
import { Check, Plus, X } from 'lucide-react';
import { api } from '../api';
import { DataTable, type TableColumn } from '../components/DataTable';
import { EChartBox } from '../components/EChartBox';
import { useAppState } from '../state/AppStateContext';
import { fmtCompactPKR, fmtNumber, fmtPercent } from '../utils/format';

const MAP_TABLE_COLUMNS: TableColumn[] = [
  { key: 'symbol', label: 'Symbol', linkType: 'stock' },
  { key: 'name', label: 'Company' },
  { key: 'sector_name', label: 'Sector', linkType: 'sector' },
  { key: 'price', label: 'Price', format: 'price', align: 'right' },
  { key: 'period_return_pct', label: 'Return %', format: 'percent', align: 'right' },
  { key: 'market_cap', label: 'Market Cap', format: 'pkr_compact', align: 'right' },
  { key: 'volume_avg_30d', label: '30d Avg Vol', format: 'compact', align: 'right' },
  { key: 'pe_ratio', label: 'P/E', format: 'number', align: 'right' },
  { key: 'dividend_yield', label: 'Div Yield %', format: 'percent', align: 'right' },
];

export function MarketMapPage() {
  const { range, customStart, customEnd, compareTray, hasInCompare, toggleCompare } = useAppState();
  const navigate = useNavigate();

  const [universe, setUniverse] = useState('All PSX equities');
  const [sizeBy, setSizeBy] = useState('Market cap');
  const [colorBy, setColorBy] = useState('Period return');
  const [grouping, setGrouping] = useState<'Sector → stock' | 'All stocks'>('Sector → stock');
  const [highlight, setHighlight] = useState('');
  const [threshold, setThreshold] = useState(10);
  const [selected, setSelected] = useState<{ kind: 'stock' | 'sector'; value: string } | null>(null);

  const deferredHighlight = useDeferredValue(highlight);
  const deferredThreshold = useDeferredValue(threshold);

  const compareSymbols = useMemo(
    () => compareTray.filter((i) => i.kind === 'stock').map((i) => i.value),
    [compareTray]
  );

  const { data, isLoading, isFetching, error } = useQuery({
    queryKey: [
      'market-map',
      universe,
      compareSymbols.join(','),
      range,
      range === 'Custom' ? customStart : '',
      range === 'Custom' ? customEnd : '',
      sizeBy,
      colorBy,
    ],
    queryFn: () =>
      api.marketMap({
        universe,
        compareSymbols,
        range,
        start: range === 'Custom' ? customStart : undefined,
        end: range === 'Custom' ? customEnd : undefined,
        sizeBy,
        colorBy,
      }),
  });

  const isDiverging =
    colorBy === 'Period return' || colorBy === 'Daily change' || colorBy === 'Distance from SMA 50';

  const treemapOption = useMemo<echarts.EChartsCoreOption>(() => {
    const nodes = data?.nodes || [];
    const q = deferredHighlight.trim().toLowerCase();

    const colorForValue = (val: number | null, isMatched: boolean): string => {
      if (!isMatched) return '#16252e';
      if (val === null || val === undefined || !Number.isFinite(val)) return '#223642';
      if (isDiverging) {
        const ratio = Math.max(-1, Math.min(1, val / Math.max(1, deferredThreshold)));
        if (ratio > 0.5) return '#1fa97f';
        if (ratio > 0.15) return '#247f69';
        if (ratio > 0) return '#275953';
        if (ratio < -0.5) return '#d65254';
        if (ratio < -0.15) return '#a14348';
        if (ratio < 0) return '#67363d';
        return '#233b45';
      }
      // Sequential blue-teal scale for RSI / Volatility / P/E / Dividend Yield
      if (val > 70) return '#2a7bb5';
      if (val > 40) return '#255c87';
      if (val > 15) return '#1f4463';
      return '#1a3247';
    };

    const makeLeaf = (n: (typeof nodes)[number]) => {
      const matched =
        !q ||
        n.symbol.toLowerCase().includes(q) ||
        (n.sector_name || '').toLowerCase().includes(q) ||
        String(n.name || '').toLowerCase().includes(q);
      return {
        name: n.symbol,
        value: [n.map_size, n.map_color],
        price: n.price,
        sector: n.sector_name,
        period_return_pct: n.period_return_pct,
        market_cap: n.market_cap,
        entityKind: 'stock',
        itemStyle: {
          color: colorForValue(n.map_color, matched),
          opacity: matched ? 1 : 0.35,
        },
      };
    };

    let treeData: unknown[] = [];
    if (grouping === 'Sector → stock') {
      const bySector = new Map<string, typeof nodes>();
      for (const n of nodes) {
        const list = bySector.get(n.sector_name) || [];
        list.push(n);
        bySector.set(n.sector_name, list);
      }
      treeData = Array.from(bySector.entries()).map(([sector, items]) => ({
        name: sector,
        value: items.reduce((acc, i) => acc + i.map_size, 0),
        entityKind: 'sector',
        children: items.map(makeLeaf),
      }));
    } else {
      treeData = nodes.map(makeLeaf);
    }

    return {
      tooltip: {
        backgroundColor: '#10212b',
        borderColor: 'rgba(165,195,205,0.2)',
        textStyle: { color: '#e7f0f3', fontSize: 12 },
        formatter: (info: any) => {
          const d = info?.data;
          if (!d) return '';
          if (d.entityKind === 'stock') {
            return [
              `<b>${d.name}</b> · ${d.sector}`,
              `Price: PKR ${fmtNumber(d.price)}`,
              `Period return: ${fmtPercent(d.period_return_pct)}`,
              `${colorBy}: ${fmtNumber(d.value?.[1])}`,
              `Market cap: ${fmtCompactPKR(d.market_cap)}`,
            ].join('<br/>');
          }
          return `<b>${d.name}</b><br/>Click to zoom into sector`;
        },
      },
      series: [
        {
          type: 'treemap',
          left: 4,
          right: 4,
          top: 34,
          bottom: 6,
          roam: false,
          nodeClick: 'zoomToNode',
          breadcrumb: {
            show: true,
            top: 4,
            left: 6,
            height: 22,
            emptyItemWidth: 24,
            itemStyle: {
              color: '#10222d',
              borderColor: 'rgba(165,195,205,0.22)',
              borderWidth: 1,
              textStyle: { color: '#dce8ed', fontSize: 11 },
            },
            emphasis: {
              itemStyle: {
                color: '#173242',
                textStyle: { color: '#48d5ad' },
              },
            },
          },
          label: {
            show: true,
            formatter: (p: any) => {
              const v = p?.data?.value?.[1];
              if (v === null || v === undefined) return p.name;
              return `${p.name}\n${isDiverging ? fmtPercent(v, 1) : fmtNumber(v, 1)}`;
            },
            fontSize: 10,
            color: '#eef5f7',
          },
          labelLayout: { hideOverlap: true },
          upperLabel: {
            show: grouping === 'Sector → stock',
            height: 19,
            color: '#b8cbd3',
            fontSize: 10,
            backgroundColor: '#0c1821',
          },
          itemStyle: {
            borderColor: '#071017',
            borderWidth: 1,
            gapWidth: 1,
          },
          data: treeData,
        },
      ],
    };
  }, [colorBy, data?.nodes, deferredHighlight, deferredThreshold, grouping, isDiverging]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-[#eef5f7]">Market Map</h1>
            {isFetching && data && (
              <span className="rounded-full border border-[#48d5ad]/30 bg-[#48d5ad]/10 px-2 py-0.5 text-[10px] font-medium text-[#66e5c0]">
                Updating…
              </span>
            )}
          </div>
          <p className="text-xs text-[#8ca3ae] mt-0.5">
            Treemap sized by {sizeBy.toLowerCase()} and colored by {colorBy.toLowerCase()} · Click any sector to zoom in or click a tile to inspect
          </p>
        </div>
      </div>

      {/* Controls Bar */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 rounded-xl border border-[rgba(165,195,205,0.14)] bg-[#0c1821] p-3.5 text-xs">
        <label className="space-y-1">
          <span className="text-[#8ca3ae]">Universe</span>
          <select
            value={universe}
            onChange={(e) => setUniverse(e.target.value)}
            className="w-full h-8 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2.5 text-[#e7f0f3]"
          >
            <option value="All PSX equities">All PSX equities</option>
            <option value="Active today">Active today</option>
            <option value="Compare tray">Compare tray</option>
          </select>
        </label>

        <label className="space-y-1">
          <span className="text-[#8ca3ae]">Size blocks by</span>
          <select
            value={sizeBy}
            onChange={(e) => setSizeBy(e.target.value)}
            className="w-full h-8 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2.5 text-[#e7f0f3]"
          >
            <option value="Market cap">Market cap</option>
            <option value="Estimated daily value">Estimated daily value</option>
            <option value="30-day average volume">30-day average volume</option>
            <option value="Free float">Free float</option>
          </select>
        </label>

        <label className="space-y-1">
          <span className="text-[#8ca3ae]">Color blocks by</span>
          <select
            value={colorBy}
            onChange={(e) => setColorBy(e.target.value)}
            className="w-full h-8 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2.5 text-[#e7f0f3]"
          >
            <option value="Period return">Period return</option>
            <option value="Daily change">Daily change</option>
            <option value="Volatility (1Y)">Volatility (1Y)</option>
            <option value="RSI (14)">RSI (14)</option>
            <option value="Distance from SMA 50">Distance from SMA 50</option>
            <option value="P/E">P/E</option>
            <option value="Dividend yield">Dividend yield</option>
          </select>
        </label>

        <label className="space-y-1">
          <span className="text-[#8ca3ae]">Group blocks</span>
          <select
            value={grouping}
            onChange={(e) => setGrouping(e.target.value as 'Sector → stock' | 'All stocks')}
            className="w-full h-8 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2.5 text-[#e7f0f3]"
          >
            <option value="Sector → stock">Sector → stock</option>
            <option value="All stocks">All stocks</option>
          </select>
        </label>

        <label className="space-y-1">
          <span className="text-[#8ca3ae]">Highlight ticker / sector</span>
          <input
            type="text"
            value={highlight}
            onChange={(e) => setHighlight(e.target.value)}
            placeholder="e.g. OGDC or Cement"
            className="w-full h-8 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2.5 text-[#e7f0f3]"
          />
        </label>
      </div>

      {isDiverging && (
        <div className="flex items-center gap-3 text-xs text-[#8ca3ae]">
          <span>Color scale saturation threshold:</span>
          <input
            type="range"
            min={1}
            max={30}
            value={threshold}
            onChange={(e) => setThreshold(Number(e.target.value))}
            className="w-44 accent-[#48d5ad]"
          />
          <span className="font-mono-num text-[#e7f0f3]">±{threshold}%</span>
        </div>
      )}

      {isLoading && !data ? (
        <div className="h-[560px] rounded-xl bg-[#10202b] animate-pulse" />
      ) : error && !data ? (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-6 text-sm text-rose-200">
          {error instanceof Error ? error.message : 'Could not build Market Map.'}
        </div>
      ) : data?.empty ? (
        <div className="rounded-xl border border-[rgba(165,195,205,0.16)] bg-[#0c1821] p-8 text-center text-sm text-[#8ca3ae]">
          {universe === 'Compare tray'
            ? 'Add stocks to the Compare tray first, or switch Universe.'
            : 'No positive size values match this map configuration.'}
        </div>
      ) : (
        <>
          <EChartBox
            option={treemapOption}
            height="clamp(360px, 64vh, 680px)"
            filename="psx-market-map"
            onPointClick={(params: any) => {
              const kind = params?.data?.entityKind;
              const name = params?.data?.name;
              if (kind && name) setSelected({ kind, value: name });
            }}
          />

          {selected && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#48d5ad]/35 bg-[#10242e] px-4 py-2.5 text-xs">
              <span>
                Selected {selected.kind}: <strong className="text-white">{selected.value}</strong>
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    navigate(
                      selected.kind === 'stock'
                        ? `/stocks/${encodeURIComponent(selected.value)}`
                        : `/sectors/${encodeURIComponent(selected.value)}`
                    )
                  }
                  className="h-7 px-3 rounded-md bg-[#48d5ad] text-[#061318] font-semibold hover:bg-[#5ee2bc] cursor-pointer"
                >
                  Open {selected.value}
                </button>
                <button
                  type="button"
                  onClick={() => toggleCompare(selected.kind, selected.value)}
                  className="h-7 inline-flex items-center gap-1 px-3 rounded-md border border-[rgba(165,195,205,0.22)] bg-[#0b1720] text-[#e7f0f3] cursor-pointer"
                >
                  {hasInCompare(selected.kind, selected.value) ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-[#48d5ad]" /> In Compare
                    </>
                  ) : (
                    <>
                      <Plus className="w-3.5 h-3.5" /> Add to Compare
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setSelected(null)}
                  className="text-[#8ca3ae] hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          <DataTable
            title="Map Constituents"
            rows={data?.nodes || []}
            columns={MAP_TABLE_COLUMNS}
            defaultPageSize={25}
            filename="psx-map-constituents"
          />
          <p className="text-xs text-[#78909c]">
            The PSX public source does not expose a consistent industry hierarchy, so the map groups by sector and stock.
          </p>
        </>
      )}
    </div>
  );
}
