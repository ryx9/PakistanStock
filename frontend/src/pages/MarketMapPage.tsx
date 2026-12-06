import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type * as echarts from 'echarts';
import { ArrowLeft, Check, ChevronRight, ExternalLink, Layers, Plus, X } from 'lucide-react';
import { api } from '../api';
import { DataTable, type TableColumn } from '../components/DataTable';
import { EChartBox } from '../components/EChartBox';
import { useAppState } from '../state/AppStateContext';
import { RANGE_OPTIONS, type MapNode, type RangePreset } from '../types';
import { fmtCompactPKR, fmtNumber, fmtPercent } from '../utils/format';
import {
  MAP_COLOR_OPTIONS,
  MAP_SIZE_OPTIONS,
  colorForMapValue,
  formatMapMetric,
  isDivergingMapColor,
} from '../utils/mapOptions';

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
  const {
    range,
    setRange,
    customStart,
    customEnd,
    setCustomDates,
    compareTray,
    hasInCompare,
    toggleCompare,
  } = useAppState();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [universe, setUniverse] = useState(
    () => searchParams.get('universe') || 'All PSX equities'
  );
  const [sizeBy, setSizeBy] = useState(
    () => searchParams.get('size_by') || 'Market cap'
  );
  const [colorBy, setColorBy] = useState(
    () => searchParams.get('color_by') || 'Period return'
  );
  const [grouping, setGrouping] = useState<MapGrouping>('Sector drill-down');
  const [highlight, setHighlight] = useState('');
  const [threshold, setThreshold] = useState(10);
  const [focusedSector, setFocusedSector] = useState<string | null>(
    () => searchParams.get('sector') || null
  );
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
          if (
            q &&
            (item.symbol.toLowerCase().includes(q) || String(item.name || '').toLowerCase().includes(q))
          ) {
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
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }
      if (selectedStockSymbol) {
        setSelectedStockSymbol(null);
      } else if (activeSector) {
        setFocusedSector(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeSector, selectedStockSymbol]);

  const treemapOption = useMemo<echarts.EChartsCoreOption>(() => {
    const nodes = data?.nodes || [];
    const q = deferredHighlight.trim().toLowerCase();

    const colorForValue = (val: number | null, isMatched: boolean): string =>
      colorForMapValue(val, colorBy, deferredThreshold, isMatched);

    const formatMetric = (val: number | null | undefined) =>
      formatMapMetric(val, colorBy, true);

    const makeLeaf = (n: MapNode) => {
      const matched =
        !q ||
        n.symbol.toLowerCase().includes(q) ||
        (n.sector_name || '').toLowerCase().includes(q) ||
        String(n.name || '').toLowerCase().includes(q);
      const isSelected = selectedStockSymbol === n.symbol;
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
          color: colorForValue(n.map_color, matched),
          opacity: matched ? 1 : 0.3,
          borderColor: isSelected ? '#48d5ad' : '#071017',
          borderWidth: isSelected ? 2.5 : 1,
        },
      };
    };

    const isSectorRoot = grouping === 'Sector drill-down' && !activeSector;

    let treeData: unknown[] = [];
    if (isSectorRoot) {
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
        itemStyle: {
          color: colorForValue(s.weightedColor, s.sectorMatched),
          opacity: s.sectorMatched ? 1 : 0.28,
          borderColor: q && s.matchedStocks.length > 0 ? '#48d5ad' : '#071017',
          borderWidth: q && s.matchedStocks.length > 0 ? 2 : 1.5,
        },
      }));
    } else if (grouping === 'Sector drill-down' && activeSector) {
      const sectorItems = nodes.filter((n) => (n.sector_name || 'Unclassified') === activeSector);
      treeData = sectorItems.map(makeLeaf);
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
        backgroundColor: '#10212b',
        borderColor: 'rgba(165,195,205,0.22)',
        textStyle: { color: '#e7f0f3', fontSize: 12 },
        formatter: (info: any) => {
          const d = info?.data;
          if (!d) return '';
          if (d.entityKind === 'sector') {
            const matchLine =
              d.matchedStocks?.length > 0
                ? `<br/><span style="color:#66e5c0">Matches: ${d.matchedStocks.slice(0, 5).join(', ')}</span>`
                : '';
            return [
              `<b>${d.name}</b> · ${d.stockCount} stocks`,
              `${colorBy}: ${formatMetric(d.value?.[1])}`,
              `Weighted return: ${fmtPercent(d.weightedReturn)}`,
              `Total market cap: ${fmtCompactPKR(d.totalCap)}`,
              `Breadth: ${d.upCount}↑ / ${d.downCount}↓`,
              d.topSymbols?.length ? `Top: ${d.topSymbols.join(', ')}` : '',
              `<span style="color:#66e5c0">Click to open sector inside map</span>${matchLine}`,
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
            `<span style="color:#66e5c0">Click to inspect · Double-click to open page</span>`,
          ].join('<br/>');
        },
      },
      series: [
        {
          type: 'treemap',
          left: 6,
          right: 6,
          top: 6,
          bottom: 6,
          roam: false,
          nodeClick: false,
          breadcrumb: { show: false },
          label: {
            show: true,
            overflow: 'truncate',
            lineHeight: 15,
            formatter: (p: any) => {
              const d = p?.data;
              if (!d) return p.name;
              const metric = formatMetric(d.value?.[1]);
              if (d.entityKind === 'sector') {
                const matchBadge =
                  q && d.matchedStocks?.length ? ` · ${d.matchedStocks.length} match` : '';
                return `${d.name}\n${metric} · ${d.stockCount} stocks${matchBadge}`;
              }
              return `${d.name}\n${metric}`;
            },
            fontSize: isSectorRoot ? 11 : 10,
            fontWeight: isSectorRoot ? 600 : 500,
            color: '#eef5f7',
          },
          labelLayout: { hideOverlap: true },
          upperLabel: {
            show: grouping === 'Expanded (Sector → stock)',
            height: 20,
            color: '#c7d9e0',
            fontSize: 10,
            backgroundColor: '#0c1821',
          },
          itemStyle: {
            borderColor: '#071017',
            borderWidth: isSectorRoot ? 2 : 1,
            gapWidth: isSectorRoot ? 2 : 1,
          },
          emphasis: {
            itemStyle: {
              borderColor: '#48d5ad',
              borderWidth: 2,
            },
          },
          data: treeData,
        },
      ],
    };
  }, [
    activeSector,
    colorBy,
    data?.nodes,
    deferredHighlight,
    deferredThreshold,
    grouping,
    isDiverging,
    sectorSummaries,
    selectedStockSymbol,
  ]);

  const tableRows = useMemo(() => {
    const nodes = data?.nodes || [];
    if (activeSector) {
      return nodes.filter((n) => (n.sector_name || 'Unclassified') === activeSector);
    }
    return nodes;
  }, [activeSector, data?.nodes]);

  const matchedSectorsForJump = useMemo(() => {
    const q = deferredHighlight.trim();
    if (!q || grouping !== 'Sector drill-down') return [];
    return sectorSummaries.filter((s) => s.sectorMatched && s.sector !== activeSector).slice(0, 6);
  }, [activeSector, deferredHighlight, grouping, sectorSummaries]);

  const formatSummaryColorMetric = (val: number | null | undefined) =>
    formatMapMetric(val, colorBy, false);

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
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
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
                className="inline-flex items-center gap-1 rounded-md border border-[rgba(165,195,205,0.22)] bg-[#10222d] px-2.5 py-1 font-medium text-[#e7f0f3] hover:border-[#48d5ad]/50 hover:text-white transition cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5 text-[#48d5ad]" />
                All Sectors
              </button>
              <ChevronRight className="w-3.5 h-3.5 text-[#647e8a]" />
              <select
                aria-label="Switch focused sector"
                value={activeSector}
                onChange={(e) => {
                  setFocusedSector(e.target.value);
                  setSelectedStockSymbol(null);
                }}
                className="h-7 max-w-[240px] rounded-md border border-[#48d5ad]/40 bg-[#10242e] px-2 font-semibold text-[#eef5f7] cursor-pointer"
              >
                {sectorSummaries.map((s) => (
                  <option key={s.sector} value={s.sector}>
                    {s.sector} ({s.items.length})
                  </option>
                ))}
              </select>
              {activeSectorSummary && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#9eb4be]">
                  <span className="rounded-md bg-[#0f202a] px-2 py-0.5 border border-[rgba(165,195,205,0.12)]">
                    {activeSectorSummary.items.length} stocks
                  </span>
                  <span className="rounded-md bg-[#0f202a] px-2 py-0.5 border border-[rgba(165,195,205,0.12)] font-mono-num">
                    Cap {fmtCompactPKR(activeSectorSummary.totalCap)}
                  </span>
                  <span className="rounded-md bg-[#0f202a] px-2 py-0.5 border border-[rgba(165,195,205,0.12)] font-mono-num">
                    {colorBy}: {formatSummaryColorMetric(activeSectorSummary.weightedColor)}
                  </span>
                  <span className="rounded-md bg-[#0f202a] px-2 py-0.5 border border-[rgba(165,195,205,0.12)] font-mono-num">
                    <span className="text-[#48d5ad]">{activeSectorSummary.upCount}↑</span> /{' '}
                    <span className="text-rose-400">{activeSectorSummary.downCount}↓</span>
                  </span>
                </div>
              )}
            </>
          ) : (
            <>
              <span className="inline-flex items-center gap-1.5 rounded-md bg-[#10242e] border border-[#48d5ad]/30 px-2.5 py-1 font-semibold text-[#eef5f7]">
                <Layers className="w-3.5 h-3.5 text-[#48d5ad]" />
                All Sectors
              </span>
              <span className="text-[11px] text-[#8ca3ae]">
                {sectorSummaries.length} sectors · {data?.nodes.length || 0} stocks · Click any sector block to open inside map
              </span>
            </>
          )
        ) : (
          <span className="text-[11px] text-[#8ca3ae]">
            {grouping === 'Expanded (Sector → stock)'
              ? 'Expanded sector view · Click any sector header to drill in, or click a stock to inspect'
              : `Flat stock view · ${data?.nodes.length || 0} equities`}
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
            className="h-7 rounded-md border border-[rgba(165,195,205,0.2)] bg-[#0c1821] px-2 text-[11px] text-[#c7d7de] cursor-pointer"
          >
            <option value="">Open sector in map…</option>
            {sectorSummaries.map((s) => (
              <option key={s.sector} value={s.sector}>
                {s.sector} ({s.items.length})
              </option>
            ))}
          </select>
        )}

        {matchedSectorsForJump.length > 0 && (
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-[11px] text-[#8ca3ae]">Jump:</span>
            {matchedSectorsForJump.slice(0, 3).map((s) => (
              <button
                key={s.sector}
                type="button"
                onClick={() => {
                  setFocusedSector(s.sector);
                  setSelectedStockSymbol(s.matchedStocks[0] || null);
                }}
                className="rounded-md border border-[#48d5ad]/35 bg-[#48d5ad]/10 px-2 py-0.5 text-[11px] font-medium text-[#66e5c0] hover:bg-[#48d5ad]/20 cursor-pointer"
              >
                {s.sector}
              </button>
            ))}
          </div>
        )}

        {activeSector && (
          <>
            <button
              type="button"
              onClick={() => toggleCompare('sector', activeSector)}
              className="h-7 inline-flex items-center gap-1 rounded-md border border-[rgba(165,195,205,0.22)] bg-[#0b1720] px-2.5 text-[11px] text-[#e7f0f3] hover:border-[#48d5ad]/45 cursor-pointer"
            >
              {hasInCompare('sector', activeSector) ? (
                <>
                  <Check className="w-3.5 h-3.5 text-[#48d5ad]" /> In Compare
                </>
              ) : (
                <>
                  <Plus className="w-3.5 h-3.5" /> Compare Sector
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => navigate(`/sectors/${encodeURIComponent(activeSector)}${forwardRangeQuery}`)}
              className="h-7 inline-flex items-center gap-1 rounded-md bg-[#48d5ad] px-2.5 text-[11px] font-semibold text-[#061318] hover:bg-[#5ee2bc] cursor-pointer"
            >
              Sector Page <ExternalLink className="w-3 h-3" />
            </button>
          </>
        )}
      </div>
    </div>
  );

  const mapFooter = selectedStock ? (
    <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <div className="flex items-center gap-2">
          <strong className="text-sm text-[#eef5f7]">{selectedStock.symbol}</strong>
          {selectedStock.name && <span className="text-[#9eb4be]">{selectedStock.name}</span>}
          <span className="rounded bg-[#11232f] px-1.5 py-0.5 text-[10px] text-[#8ca3ae]">
            {selectedStock.sector_name}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#b8cbd3] font-mono-num">
          <span>PKR {fmtNumber(selectedStock.price)}</span>
          <span
            className={
              (selectedStock.period_return_pct ?? 0) > 0
                ? 'text-[#48d5ad]'
                : (selectedStock.period_return_pct ?? 0) < 0
                  ? 'text-rose-400'
                  : 'text-[#b8cbd3]'
            }
          >
            {fmtPercent(selectedStock.period_return_pct)}
          </span>
          {typeof selectedStock.return_percentile === 'number' && Number.isFinite(selectedStock.return_percentile) && (
            <span>P{Math.round(selectedStock.return_percentile)} pct</span>
          )}
          <span>Cap {fmtCompactPKR(selectedStock.market_cap)}</span>
          {selectedStock.pe_ratio !== null && selectedStock.pe_ratio !== undefined && (
            <span>P/E {fmtNumber(selectedStock.pe_ratio, 1)}</span>
          )}
          {selectedStock.dividend_yield !== null && selectedStock.dividend_yield !== undefined && (
            <span>Div {fmtPercent(selectedStock.dividend_yield, 1)}</span>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2">
        {grouping !== 'Sector drill-down' && selectedStock.sector_name && (
          <button
            type="button"
            onClick={() => {
              setGrouping('Sector drill-down');
              setFocusedSector(selectedStock.sector_name);
            }}
            className="h-7 px-2.5 rounded-md border border-[rgba(165,195,205,0.22)] bg-[#0b1720] text-[#e7f0f3] hover:border-[#48d5ad]/45 cursor-pointer"
          >
            Open {selectedStock.sector_name}
          </button>
        )}
        <button
          type="button"
          onClick={() => navigate(`/stocks/${encodeURIComponent(selectedStock.symbol)}${forwardRangeQuery}`)}
          className="h-7 inline-flex items-center gap-1 px-3 rounded-md bg-[#48d5ad] text-[#061318] font-semibold hover:bg-[#5ee2bc] cursor-pointer"
        >
          Open {selectedStock.symbol} <ExternalLink className="w-3 h-3" />
        </button>
        <button
          type="button"
          onClick={() => toggleCompare('stock', selectedStock.symbol)}
          className="h-7 inline-flex items-center gap-1 px-3 rounded-md border border-[rgba(165,195,205,0.22)] bg-[#0b1720] text-[#e7f0f3] hover:border-[#48d5ad]/45 cursor-pointer"
        >
          {hasInCompare('stock', selectedStock.symbol) ? (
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
          onClick={() => setSelectedStockSymbol(null)}
          aria-label="Clear selected stock"
          className="text-[#8ca3ae] hover:text-white cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  ) : undefined;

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
            Treemap sized by {sizeBy.toLowerCase()}, colored by {colorBy.toLowerCase()} ({range}) · Click a sector to open it inside the map
          </p>
        </div>
      </div>

      {/* Controls Bar */}
      <div className="space-y-3 rounded-xl border border-[rgba(165,195,205,0.14)] bg-[#0c1821] p-3.5 text-xs">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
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
              {MAP_SIZE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-[#8ca3ae]">Color blocks by</span>
            <select
              value={colorBy}
              onChange={(e) => setColorBy(e.target.value)}
              className="w-full h-8 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2.5 text-[#e7f0f3]"
            >
              {MAP_COLOR_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-[#8ca3ae]">Time range</span>
            <select
              value={range}
              onChange={(e) => setRange(e.target.value as RangePreset)}
              className="w-full h-8 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2.5 text-[#e7f0f3]"
            >
              {RANGE_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-[#8ca3ae]">Map mode</span>
            <select
              value={grouping}
              onChange={(e) => {
                const next = e.target.value as MapGrouping;
                setGrouping(next);
                if (next !== 'Sector drill-down') {
                  setFocusedSector(null);
                }
              }}
              className="w-full h-8 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2.5 text-[#e7f0f3]"
            >
              <option value="Sector drill-down">Sector drill-down (clickable)</option>
              <option value="Expanded (Sector → stock)">Expanded (Sector → stock)</option>
              <option value="All stocks">All stocks (flat)</option>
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

        {range === 'Custom' && (
          <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-[rgba(165,195,205,0.1)]">
            <span className="text-[#8ca3ae]">Custom dates:</span>
            <input
              type="date"
              value={customStart}
              onChange={(e) => setCustomDates(e.target.value, customEnd)}
              className="h-7 rounded border border-[rgba(165,195,205,0.2)] bg-[#09141c] px-2 text-[#e7f0f3]"
            />
            <span className="text-[#78909c]">→</span>
            <input
              type="date"
              value={customEnd}
              onChange={(e) => setCustomDates(customStart, e.target.value)}
              className="h-7 rounded border border-[rgba(165,195,205,0.2)] bg-[#09141c] px-2 text-[#e7f0f3]"
            />
          </div>
        )}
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
            title={activeSector ? `Sector Map · ${activeSector}` : 'Interactive PSX Sector Map'}
            subtitle={
              activeSector
                ? `Constituents inside ${activeSector} · Click a stock to inspect, double-click to open`
                : grouping === 'Sector drill-down'
                  ? 'Click any sector tile to open its stocks inside the map'
                  : 'Click a tile to inspect · Click a sector header to focus it'
            }
            option={treemapOption}
            height="clamp(380px, 64vh, 680px)"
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
              if (kind === 'stock' && name) {
                navigate(`/stocks/${encodeURIComponent(name)}${forwardRangeQuery}`);
              }
            }}
          />

          <DataTable
            title={activeSector ? `${activeSector} Constituents` : 'Map Constituents'}
            subtitle={
              activeSector
                ? `Showing ${tableRows.length} stocks inside ${activeSector}`
                : `All ${tableRows.length} stocks in current map universe`
            }
            rows={tableRows}
            columns={MAP_TABLE_COLUMNS}
            defaultPageSize={25}
            filename={activeSector ? `psx-map-${activeSector.toLowerCase()}` : 'psx-map-constituents'}
          />
          <p className="text-xs text-[#78909c]">
            The PSX public source does not expose a consistent industry hierarchy, so the map groups by sector and stock.
          </p>
        </>
      )}
    </div>
  );
}
