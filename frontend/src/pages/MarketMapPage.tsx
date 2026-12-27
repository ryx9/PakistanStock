import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type * as echarts from 'echarts';
import { AlertTriangle, ArrowLeft, Check, ChevronRight, ExternalLink, Layers, Plus, X } from 'lucide-react';
import { api } from '../api';
import { DataTable, type TableColumn } from '../components/DataTable';
import { EChartBox } from '../components/EChartBox';
import { useAppState } from '../state/AppStateContext';
import { useTheme } from '../state/ThemeContext';
import { RANGE_OPTIONS, type MapNode, type RangePreset } from '../types';
import { fmtCompactPKR, fmtNumber, fmtPercent, pctColorClass } from '../utils/format';
import {
  MAP_COLOR_OPTIONS,
  MAP_SIZE_OPTIONS,
  colorForMapValue,
  formatMapMetric,
  isDivergingMapColor,
  mapLabelColor,
} from '../utils/mapOptions';
import { chartTooltipStyle, hexAlpha } from '../utils/themeChart';

type MapGrouping = 'Sector drill-down' | 'Expanded (Sector → stock)' | 'All stocks';

interface SectorSummary {
  sector: string;
  items: MapNode[];
  totalSize: number;
  totalCap: number;
  weightedColor: number | null;
  weightedReturn: number | null;
  upCount: number;
  downCount: number;
  topSymbols: string[];
  matchedStocks: string[];
  sectorMatched: boolean;
}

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

function weightedAverage(
  items: MapNode[],
  getValue: (item: MapNode) => number | null | undefined,
  useCapWeight = false
): number | null {
  let num = 0;
  let den = 0;
  for (const item of items) {
    const val = getValue(item);
    if (val === null || val === undefined || !Number.isFinite(val)) continue;
    const rawW = useCapWeight ? item.market_cap : item.map_size;
    const w = typeof rawW === 'number' && Number.isFinite(rawW) && rawW > 0 ? rawW : 1;
    num += val * w;
    den += w;
  }
  return den > 0 ? num / den : null;
}

export function MarketMapPage() {
  const { range, setRange, customStart, customEnd, setCustomDates, compareTray, hasInCompare, toggleCompare } = useAppState();
  const { palette } = useTheme();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [universe, setUniverse] = useState(() => searchParams.get('universe') || 'All PSX equities');
  const [sizeBy, setSizeBy] = useState(() => searchParams.get('size_by') || 'Market cap');
  const [colorBy, setColorBy] = useState(() => searchParams.get('color_by') || 'Period return');
  const [grouping, setGrouping] = useState<MapGrouping>('Sector drill-down');
  const [highlight, setHighlight] = useState('');
  const [threshold, setThreshold] = useState(10);
  const [focusedSector, setFocusedSector] = useState<string | null>(() => searchParams.get('sector') || null);
  const [selectedStockSymbol, setSelectedStockSymbol] = useState<string | null>(null);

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

  const isDiverging = isDivergingMapColor(colorBy);

  const sectorSummaries = useMemo<SectorSummary[]>(() => {
    const nodes = data?.nodes || [];
    const q = deferredHighlight.trim().toLowerCase();
    const bySector = new Map<string, MapNode[]>();
    for (const n of nodes) {
      const sec = n.sector_name || 'Unclassified';
      const list = bySector.get(sec) || [];
      list.push(n);
      bySector.set(sec, list);
    }

    return Array.from(bySector.entries())
      .map(([sector, items]) => {
        const sortedBySize = [...items].sort((a, b) => (b.map_size || 0) - (a.map_size || 0));
        const totalSize = items.reduce((acc, i) => acc + (i.map_size || 0), 0);
        const totalCap = items.reduce(
          (acc, i) => acc + (typeof i.market_cap === 'number' && Number.isFinite(i.market_cap) ? i.market_cap : 0),
          0
        );
        const weightedColor = weightedAverage(items, (i) => i.map_color, false);
        const weightedReturn = weightedAverage(items, (i) => i.period_return_pct, true);
        let upCount = 0;
        let downCount = 0;
        const matchedStocks: string[] = [];
        for (const item of items) {
          const ret = item.period_return_pct;
          if (typeof ret === 'number' && Number.isFinite(ret)) {
            if (ret > 0) upCount += 1;
            else if (ret < 0) downCount += 1;
          }
          if (q && (item.symbol.toLowerCase().includes(q) || String(item.name || '').toLowerCase().includes(q))) {
            matchedStocks.push(item.symbol);
          }
        }
        const sectorMatched = !q || sector.toLowerCase().includes(q) || matchedStocks.length > 0;
        return {
          sector,
          items,
          totalSize,
          totalCap,
          weightedColor,
          weightedReturn,
          upCount,
          downCount,
          topSymbols: sortedBySize.slice(0, 3).map((i) => i.symbol),
          matchedStocks,
          sectorMatched,
        };
      })
      .sort((a, b) => b.totalSize - a.totalSize);
  }, [data?.nodes, deferredHighlight]);

  const activeSector = useMemo(() => {
    if (grouping !== 'Sector drill-down' || !focusedSector) return null;
    return sectorSummaries.some((s) => s.sector === focusedSector) ? focusedSector : null;
  }, [focusedSector, grouping, sectorSummaries]);

  const activeSectorSummary = useMemo(
    () => (activeSector ? sectorSummaries.find((s) => s.sector === activeSector) || null : null),
    [activeSector, sectorSummaries]
  );

  const selectedStock = useMemo(() => {
    if (!selectedStockSymbol) return null;
    const nodes = data?.nodes || [];
    const found = nodes.find((n) => n.symbol === selectedStockSymbol) || null;
    if (!found) return null;
    if (activeSector && found.sector_name !== activeSector) return null;
    return found;
  }, [activeSector, data?.nodes, selectedStockSymbol]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return;
      if (selectedStockSymbol) setSelectedStockSymbol(null);
      else if (activeSector) setFocusedSector(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeSector, selectedStockSymbol]);

  const treemapOption = useMemo<echarts.EChartsCoreOption>(() => {
    const nodes = data?.nodes || [];
    const q = deferredHighlight.trim().toLowerCase();

    const formatMetric = (val: number | null | undefined) => formatMapMetric(val, colorBy, true);

    const makeLeaf = (n: MapNode) => {
      const matched =
        !q ||
        n.symbol.toLowerCase().includes(q) ||
        (n.sector_name || '').toLowerCase().includes(q) ||
        String(n.name || '').toLowerCase().includes(q);
      const isSelected = selectedStockSymbol === n.symbol;
      const cellColor = colorForMapValue(n.map_color, colorBy, deferredThreshold, matched, palette);
      const cellLabel = mapLabelColor(n.map_color, colorBy, deferredThreshold, palette);
      return {
        name: n.symbol,
        companyName: n.name || '',
        value: [n.map_size, n.map_color],
        price: n.price,
        sector: n.sector_name,
        period_return_pct: n.period_return_pct,
        market_cap: n.market_cap,
        pe_ratio: n.pe_ratio,
        dividend_yield: n.dividend_yield,
        entityKind: 'stock' as const,
        cursor: 'pointer',
        itemStyle: {
          color: cellColor,
          opacity: matched ? 1 : 0.3,
          borderColor: isSelected ? palette.ink : palette.bg,
          borderWidth: isSelected ? 2.5 : 1,
        },
        label: {
          color: cellLabel,
        },
        emphasis: {
          itemStyle: { color: cellColor, borderColor: palette.ink, borderWidth: 2, opacity: 1 },
          label: { color: cellLabel, opacity: 1 },
        },
      };
    };

    const isSectorRoot = grouping === 'Sector drill-down' && !activeSector;

    let treeData: unknown[] = [];
    if (isSectorRoot) {
      treeData = sectorSummaries.map((s) => {
        const cellColor = colorForMapValue(s.weightedColor, colorBy, deferredThreshold, s.sectorMatched, palette);
        const cellLabel = mapLabelColor(s.weightedColor, colorBy, deferredThreshold, palette);
        return {
          name: s.sector,
          value: [s.totalSize, s.weightedColor],
          entityKind: 'sector' as const,
          stockCount: s.items.length,
          totalCap: s.totalCap,
          weightedReturn: s.weightedReturn,
          upCount: s.upCount,
          downCount: s.downCount,
          topSymbols: s.topSymbols,
          matchedStocks: s.matchedStocks,
          cursor: 'pointer',
          itemStyle: {
            color: cellColor,
            opacity: s.sectorMatched ? 1 : 0.28,
            borderColor: q && s.matchedStocks.length > 0 ? palette.ink : palette.bg,
            borderWidth: q && s.matchedStocks.length > 0 ? 2 : 1.5,
          },
          label: {
            color: cellLabel,
          },
          emphasis: {
            itemStyle: { color: cellColor, borderColor: palette.ink, borderWidth: 2, opacity: 1 },
            label: { color: cellLabel, opacity: 1 },
          },
        };
      });
    } else if (grouping === 'Sector drill-down' && activeSector) {
      treeData = nodes.filter((n) => (n.sector_name || 'Unclassified') === activeSector).map(makeLeaf);
    } else if (grouping === 'Expanded (Sector → stock)') {
      treeData = sectorSummaries.map((s) => ({
        name: s.sector,
        value: [s.totalSize, s.weightedColor],
        entityKind: 'sector' as const,
        stockCount: s.items.length,
        totalCap: s.totalCap,
        weightedReturn: s.weightedReturn,
        upCount: s.upCount,
        downCount: s.downCount,
        topSymbols: s.topSymbols,
        matchedStocks: s.matchedStocks,
        cursor: 'pointer',
        children: s.items.map(makeLeaf),
      }));
    } else {
      treeData = nodes.map(makeLeaf);
    }

    return {
      tooltip: {
        ...chartTooltipStyle(palette),
        formatter: (info: any) => {
          const d = info?.data;
          if (!d) return '';
          if (d.entityKind === 'sector') {
            const matchLine = d.matchedStocks?.length > 0 ? `<br/>Matches: ${d.matchedStocks.slice(0, 5).join(', ')}` : '';
            return [
              `<b>${d.name}</b> · ${d.stockCount} stocks`,
              `${colorBy}: ${formatMetric(d.value?.[1])}`,
              `Weighted return: ${fmtPercent(d.weightedReturn)}`,
              `Total cap: ${fmtCompactPKR(d.totalCap)}`,
              `Breadth: +${d.upCount} / -${d.downCount}`,
              d.topSymbols?.length ? `Top: ${d.topSymbols.join(', ')}` : '',
              `Click to open sector${matchLine}`,
            ]
              .filter(Boolean)
              .join('<br/>');
          }
          return [
            `<b>${d.name}</b>${d.companyName ? ` · ${d.companyName}` : ''}`,
            `Sector: ${d.sector}`,
            `Price: PKR ${fmtNumber(d.price)}`,
            `Period return: ${fmtPercent(d.period_return_pct)}`,
            `${colorBy}: ${formatMetric(d.value?.[1])}`,
            `Market cap: ${fmtCompactPKR(d.market_cap)}`,
            `Click to inspect · Double-click to open page`,
          ].join('<br/>');
        },
      },
      series: [
        {
          type: 'treemap',
          left: 2,
          right: 2,
          top: 2,
          bottom: 2,
          roam: false,
          nodeClick: false,
          breadcrumb: { show: false },
          label: {
            show: true,
            overflow: 'truncate',
            lineHeight: 14,
            formatter: (p: any) => {
              const d = p?.data;
              if (!d) return p.name;
              const metric = formatMetric(d.value?.[1]);
              if (d.entityKind === 'sector') {
                const matchBadge = q && d.matchedStocks?.length ? ` · ${d.matchedStocks.length} match` : '';
                return `${d.name}\n${metric} · ${d.stockCount}${matchBadge}`;
              }
              return `${d.name}\n${metric}`;
            },
            fontSize: isSectorRoot ? 11 : 10,
            fontWeight: isSectorRoot ? 600 : 500,
            fontFamily: 'IBM Plex Sans, sans-serif',
          },
          labelLayout: { hideOverlap: true },
          upperLabel: {
            show: grouping === 'Expanded (Sector → stock)',
            height: 20,
            color: palette.ink,
            fontSize: 10,
            backgroundColor: hexAlpha(palette.bg, 0.92),
          },
          itemStyle: {
            borderColor: palette.bg,
            borderWidth: isSectorRoot ? 1.5 : 1,
            gapWidth: 1,
          },
          emphasis: {
            focus: 'none',
            itemStyle: { borderColor: palette.ink, borderWidth: 2 },
            label: { opacity: 1 },
          },
          blur: {
            itemStyle: { opacity: 1 },
            label: { opacity: 1 },
          },
          data: treeData,
        },
      ],
    };
  }, [activeSector, colorBy, data?.nodes, deferredHighlight, deferredThreshold, grouping, sectorSummaries, selectedStockSymbol, palette]);

  const tableRows = useMemo(() => {
    const nodes = data?.nodes || [];
    return activeSector ? nodes.filter((n) => (n.sector_name || 'Unclassified') === activeSector) : nodes;
  }, [activeSector, data?.nodes]);

  const matchedSectorsForJump = useMemo(() => {
    const q = deferredHighlight.trim();
    if (!q || grouping !== 'Sector drill-down') return [];
    return sectorSummaries.filter((s) => s.sectorMatched && s.sector !== activeSector).slice(0, 6);
  }, [activeSector, deferredHighlight, grouping, sectorSummaries]);

  const forwardRangeQuery = useMemo(() => {
    const params = new URLSearchParams();
    params.set('range', range);
    if (range === 'Custom') {
      params.set('from', customStart);
      params.set('to', customEnd);
    }
    return `?${params.toString()}`;
  }, [customEnd, customStart, range]);

  const mapSubHeader = (
    <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
      <div className="flex flex-wrap items-center gap-2">
        {grouping === 'Sector drill-down' ? (
          activeSector ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setFocusedSector(null);
                  setSelectedStockSymbol(null);
                }}
                className="terminal-btn h-7 px-2 inline-flex items-center gap-1"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> All Sectors
              </button>
              <ChevronRight className="w-3.5 h-3.5 text-[var(--ink-muted)]" />
              <select
                aria-label="Switch focused sector"
                value={activeSector}
                onChange={(e) => {
                  setFocusedSector(e.target.value);
                  setSelectedStockSymbol(null);
                }}
                className="terminal-input h-7 max-w-[230px] px-2 font-medium"
              >
                {sectorSummaries.map((s) => (
                  <option key={s.sector} value={s.sector}>
                    {s.sector} ({s.items.length})
                  </option>
                ))}
              </select>
              {activeSectorSummary && (
                <span className="text-[var(--ink-muted)] tabular-nums">
                  {activeSectorSummary.items.length} stocks · Cap {fmtCompactPKR(activeSectorSummary.totalCap)} ·{' '}
                  <span className="text-gain">+{activeSectorSummary.upCount}</span> /{' '}
                  <span className="text-loss">-{activeSectorSummary.downCount}</span>
                </span>
              )}
            </>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-[var(--ink-muted)]">
              <Layers className="w-3.5 h-3.5" />
              {sectorSummaries.length} sectors · {data?.nodes.length || 0} stocks
            </span>
          )
        ) : (
          <span className="text-[var(--ink-muted)]">
            {grouping === 'Expanded (Sector → stock)' ? 'Expanded sector view' : `Flat stock view · ${data?.nodes.length || 0} equities`}
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {grouping === 'Sector drill-down' && !activeSector && sectorSummaries.length > 0 && (
          <select
            aria-label="Open a sector inside map"
            value=""
            onChange={(e) => {
              if (e.target.value) {
                setFocusedSector(e.target.value);
                setSelectedStockSymbol(null);
              }
            }}
            className="terminal-input h-7 px-2"
          >
            <option value="">Open sector…</option>
            {sectorSummaries.map((s) => (
              <option key={s.sector} value={s.sector}>
                {s.sector} ({s.items.length})
              </option>
            ))}
          </select>
        )}

        {matchedSectorsForJump.length > 0 && (
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-[var(--ink-muted)]">Jump:</span>
            {matchedSectorsForJump.slice(0, 3).map((s) => (
              <button
                key={s.sector}
                type="button"
                onClick={() => {
                  setFocusedSector(s.sector);
                  setSelectedStockSymbol(s.matchedStocks[0] || null);
                }}
                className="terminal-btn h-6 px-2 text-[11px]"
              >
                {s.sector}
              </button>
            ))}
          </div>
        )}

        {activeSector && (
          <>
            <button type="button" onClick={() => toggleCompare('sector', activeSector)} className="terminal-btn h-7 px-2 inline-flex items-center gap-1">
              {hasInCompare('sector', activeSector) ? (
                <>
                  <Check className="w-3 h-3" /> In Compare
                </>
              ) : (
                <>
                  <Plus className="w-3 h-3" /> Compare Sector
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => navigate(`/sectors/${encodeURIComponent(activeSector)}${forwardRangeQuery}`)}
              className="terminal-btn-primary h-7 px-2.5 inline-flex items-center gap-1"
            >
              Sector Page <ExternalLink className="w-3 h-3" />
            </button>
          </>
        )}
      </div>
    </div>
  );

  const mapFooter = selectedStock ? (
    <div className="flex flex-wrap items-center justify-between gap-3 text-[13px]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <strong>{selectedStock.symbol}</strong>
        {selectedStock.name && <span className="text-[var(--ink-muted)]">{selectedStock.name}</span>}
        <span className="text-[12px] text-[var(--ink-muted)] tabular-nums">
          PKR {fmtNumber(selectedStock.price)} ·{' '}
          <span className={pctColorClass(selectedStock.period_return_pct)}>
            {fmtPercent(selectedStock.period_return_pct)}
          </span>{' '}
          · Cap {fmtCompactPKR(selectedStock.market_cap)}
        </span>
      </div>

      <div className="flex items-center gap-2">
        {grouping !== 'Sector drill-down' && selectedStock.sector_name && (
          <button
            type="button"
            onClick={() => {
              setGrouping('Sector drill-down');
              setFocusedSector(selectedStock.sector_name);
            }}
            className="terminal-btn h-7 px-2 text-[12px]"
          >
            Open {selectedStock.sector_name}
          </button>
        )}
        <button
          type="button"
          onClick={() => navigate(`/stocks/${encodeURIComponent(selectedStock.symbol)}${forwardRangeQuery}`)}
          className="terminal-btn-primary h-7 px-2.5 text-[12px] inline-flex items-center gap-1"
        >
          Open {selectedStock.symbol} <ExternalLink className="w-3 h-3" />
        </button>
        <button type="button" onClick={() => toggleCompare('stock', selectedStock.symbol)} className="terminal-btn h-7 px-2 text-[12px]">
          {hasInCompare('stock', selectedStock.symbol) ? 'In Compare' : '+ Compare'}
        </button>
        <button type="button" onClick={() => setSelectedStockSymbol(null)} aria-label="Clear selected stock" className="text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer">
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  ) : undefined;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[var(--border)] text-[13px] text-[var(--ink-muted)]">
        <span>
          Sized by {sizeBy.toLowerCase()}, colored by {colorBy.toLowerCase()} ({range}). Click a sector tile to drill in.
        </span>
        {isFetching && data && <span className="text-[var(--ink)]">Updating…</span>}
      </div>

      {/* Controls */}
      <div className="terminal-panel p-3 space-y-3 text-[13px]">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--ink-muted)]">Universe</span>
            <select value={universe} onChange={(e) => setUniverse(e.target.value)} className="terminal-input w-full h-8 px-2">
              <option value="All PSX equities">All PSX equities</option>
              <option value="Active today">Active today</option>
              <option value="Compare tray">Compare tray</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--ink-muted)]">Size blocks by</span>
            <select value={sizeBy} onChange={(e) => setSizeBy(e.target.value)} className="terminal-input w-full h-8 px-2">
              {MAP_SIZE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--ink-muted)]">Color blocks by</span>
            <select value={colorBy} onChange={(e) => setColorBy(e.target.value)} className="terminal-input w-full h-8 px-2">
              {MAP_COLOR_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--ink-muted)]">Time range</span>
            <select value={range} onChange={(e) => setRange(e.target.value as RangePreset)} className="terminal-input w-full h-8 px-2">
              {RANGE_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>{opt}</option>
              ))}
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--ink-muted)]">Map mode</span>
            <select
              value={grouping}
              onChange={(e) => {
                const next = e.target.value as MapGrouping;
                setGrouping(next);
                if (next !== 'Sector drill-down') setFocusedSector(null);
              }}
              className="terminal-input w-full h-8 px-2"
            >
              <option value="Sector drill-down">Sector drill-down</option>
              <option value="Expanded (Sector → stock)">Expanded (Sector → stock)</option>
              <option value="All stocks">All stocks (flat)</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--ink-muted)]">Highlight</span>
            <input
              type="text"
              value={highlight}
              onChange={(e) => setHighlight(e.target.value)}
              placeholder="OGDC or Cement"
              className="terminal-input w-full h-8 px-2"
            />
          </label>
        </div>

        {range === 'Custom' && (
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--border)] text-[12px]">
            <span className="text-[var(--ink-muted)]">Custom dates:</span>
            <input type="date" value={customStart} onChange={(e) => setCustomDates(e.target.value, customEnd)} className="terminal-input h-7 px-2 tabular-nums" />
            <span className="text-[var(--ink-muted)]">–</span>
            <input type="date" value={customEnd} onChange={(e) => setCustomDates(customStart, e.target.value)} className="terminal-input h-7 px-2 tabular-nums" />
          </div>
        )}
      </div>

      {isDiverging && (
        <div className="flex items-center gap-3 text-[12px] text-[var(--ink-muted)]">
          <span>Color scale saturation:</span>
          <input type="range" min={1} max={30} value={threshold} onChange={(e) => setThreshold(Number(e.target.value))} className="w-40 accent-[var(--ink)]" />
          <span className="tabular-nums text-[var(--ink)]">±{threshold}%</span>
        </div>
      )}

      {isLoading && !data ? (
        <div className="h-[520px] terminal-panel animate-pulse" />
      ) : error && !data ? (
        <div className="terminal-panel p-4 flex items-center gap-2 text-[14px]">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error instanceof Error ? error.message : 'Could not build Market Map.'}</span>
        </div>
      ) : data?.empty ? (
        <div className="terminal-panel p-8 text-center text-[13px] text-[var(--ink-muted)]">
          {universe === 'Compare tray' ? 'Add stocks to the Compare tray first, or switch Universe.' : 'No positive size values match this map configuration.'}
        </div>
      ) : (
        <>
          <EChartBox
            title={activeSector ? `Sector Map · ${activeSector}` : 'PSX Sector Map'}
            subtitle={activeSector ? `Click a stock to inspect, double-click to open` : 'Click a sector tile to drill in'}
            option={treemapOption}
            height="clamp(380px, 64vh, 660px)"
            filename={activeSector ? `psx-map-${activeSector.toLowerCase().replace(/\s+/g, '-')}` : 'psx-market-map'}
            subHeader={mapSubHeader}
            footer={mapFooter}
            onPointClick={(params: any) => {
              const kind = params?.data?.entityKind;
              const name = params?.data?.name;
              if (!kind || !name) return;
              if (kind === 'sector') {
                setGrouping('Sector drill-down');
                setFocusedSector(name);
                setSelectedStockSymbol(null);
              } else if (kind === 'stock') {
                setSelectedStockSymbol((prev) => (prev === name ? null : name));
              }
            }}
            onPointDoubleClick={(params: any) => {
              const kind = params?.data?.entityKind;
              const name = params?.data?.name;
              if (kind === 'stock' && name) navigate(`/stocks/${encodeURIComponent(name)}${forwardRangeQuery}`);
            }}
          />

          <DataTable
            title={activeSector ? `${activeSector} Constituents` : 'Map Constituents'}
            subtitle={`${tableRows.length} stocks`}
            rows={tableRows}
            columns={MAP_TABLE_COLUMNS}
            defaultPageSize={25}
            filename={activeSector ? `psx-map-${activeSector.toLowerCase()}` : 'psx-map-constituents'}
          />
          <p className="text-[12px] text-[var(--ink-muted)]">
            PSX public data does not expose a consistent industry hierarchy, so the map groups by sector and stock.
          </p>
        </>
      )}
    </div>
  );
}
