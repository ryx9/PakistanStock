import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import type * as echarts from 'echarts';
import { ArrowLeft, Check, ChevronRight, ExternalLink, Layers, Plus, X } from 'lucide-react';
import { api } from '../api';
import { DataTable, type TableColumn } from '../components/DataTable';
import { EChartBox } from '../components/EChartBox';
import { KpiCard } from '../components/KpiCard';
import { useAppState } from '../state/AppStateContext';
import { RANGE_OPTIONS, type RangePreset } from '../types';
import { fmtCompactPKR, fmtNumber, fmtPercent } from '../utils/format';
import {
  MAP_COLOR_OPTIONS,
  MAP_SIZE_OPTIONS,
  colorForMapValue,
  formatMapMetric,
  isDivergingMapColor,
} from '../utils/mapOptions';
import { useCompactLayout } from '../utils/useCompactLayout';

const MOVER_COLUMNS: TableColumn[] = [
  { key: 'symbol', label: 'Symbol', linkType: 'stock' },
  { key: 'name', label: 'Company' },
  { key: 'sector_name', label: 'Sector', linkType: 'sector' },
  { key: 'price', label: 'Price', format: 'price', align: 'right' },
  { key: 'period_return_pct', label: 'Return %', format: 'percent', align: 'right' },
  { key: 'volume_avg_30d', label: '30d Avg Vol', format: 'compact', align: 'right' },
  { key: 'market_cap', label: 'Market Cap', format: 'pkr_compact', align: 'right' },
];

export function MarketOverviewPage() {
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
  const isCompact = useCompactLayout();

  const [universe, setUniverse] = useState('All PSX equities');
  const [breadthFilter, setBreadthFilter] = useState('All stocks');
  const [sectorMetric, setSectorMetric] = useState('Average return (%)');
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [moverTopN, setMoverTopN] = useState(10);
  const [moverSector, setMoverSector] = useState('All sectors');
  const [minPrice, setMinPrice] = useState<string>('');
  const [minCap, setMinCap] = useState<string>('');
  const [minVol, setMinVol] = useState<string>('');
  const [includeAdvanced, setIncludeAdvanced] = useState(false);
  const [include52w, setInclude52w] = useState(false);
  const [previewSizeBy, setPreviewSizeBy] = useState('Market cap');
  const [previewColorBy, setPreviewColorBy] = useState('Period return');
  const [previewSector, setPreviewSector] = useState<string | null>(null);
  const [selectedPreviewSymbol, setSelectedPreviewSymbol] = useState<string | null>(null);

  const compareSymbols = useMemo(
    () => compareTray.filter((i) => i.kind === 'stock').map((i) => i.value),
    [compareTray]
  );

  const { data, isLoading, isFetching, error } = useQuery({
    queryKey: [
      'overview',
      universe,
      compareSymbols.join(','),
      range,
      range === 'Custom' ? customStart : '',
      range === 'Custom' ? customEnd : '',
      range !== '1D' ? selectedDay : '',
      breadthFilter,
      sectorMetric,
      includeAdvanced,
      include52w,
    ],
    queryFn: () =>
      api.overview({
        universe,
        compareSymbols,
        range,
        start: range === 'Custom' ? customStart : undefined,
        end: range === 'Custom' ? customEnd : undefined,
        selectedDay: range !== '1D' ? selectedDay : null,
        breadthFilter,
        sectorMetric,
        includeAdvanced,
        include52w,
      }),
  });

  const stats = data?.stats;

  const breadthDonutOption = useMemo<echarts.EChartsCoreOption>(() => {
    if (!stats) return {};
    return {
      tooltip: {
        trigger: 'item',
        backgroundColor: '#10212b',
        borderColor: 'rgba(165,195,205,0.2)',
        textStyle: { color: '#e7f0f3', fontSize: 12 },
      },
      series: [
        {
          type: 'pie',
          radius: ['62%', '86%'],
          avoidLabelOverlap: true,
          label: {
            color: '#c7d5db',
            fontSize: 11,
            formatter: '{b}\n{c}',
          },
          data: [
            { value: stats.up, name: 'Advancers', itemStyle: { color: '#48d5ad' } },
            { value: stats.down, name: 'Decliners', itemStyle: { color: '#ff7875' } },
            { value: stats.flat, name: 'Unchanged', itemStyle: { color: '#607885' } },
          ],
        },
      ],
      graphic: [
        {
          type: 'text',
          left: 'center',
          top: '43%',
          style: {
            text: `${stats.net_breadth >= 0 ? '+' : ''}${stats.net_breadth}`,
            fill: '#eef5f7',
            font: '700 22px JetBrains Mono, monospace',
          },
        },
        {
          type: 'text',
          left: 'center',
          top: '55%',
          style: {
            text: 'NET BREADTH',
            fill: '#8ca3ae',
            font: '600 10px Inter, sans-serif',
          },
        },
      ],
    };
  }, [stats]);

  const breadthSeriesOption = useMemo<echarts.EChartsCoreOption>(() => {
    const rows = data?.breadth_history || [];
    if (!rows.length) return {};
    const dates = rows.map((r) => r.date);
    return {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'cross' },
        backgroundColor: '#10212b',
        borderColor: 'rgba(165,195,205,0.2)',
        textStyle: { color: '#e7f0f3', fontSize: 11 },
      },
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      grid: [
        { left: 52, right: 20, top: 26, height: '46%' },
        { left: 52, right: 20, top: '64%', height: '22%' },
      ],
      xAxis: [
        {
          type: 'category',
          data: dates,
          axisLine: { lineStyle: { color: 'rgba(165,195,205,0.18)' } },
          axisLabel: { show: false },
        },
        {
          type: 'category',
          gridIndex: 1,
          data: dates,
          axisLine: { lineStyle: { color: 'rgba(165,195,205,0.18)' } },
          axisLabel: { color: '#8ca3ae', fontSize: 10 },
        },
      ],
      yAxis: [
        {
          type: 'value',
          name: 'Cum A/D',
          nameTextStyle: { color: '#8ca3ae', fontSize: 10 },
          splitLine: { lineStyle: { color: 'rgba(165,195,205,0.1)' } },
          axisLabel: { color: '#8ca3ae', fontSize: 10 },
        },
        {
          type: 'value',
          gridIndex: 1,
          name: 'Up/Dn Vol',
          nameTextStyle: { color: '#8ca3ae', fontSize: 10 },
          splitLine: { lineStyle: { color: 'rgba(165,195,205,0.1)' } },
          axisLabel: { color: '#8ca3ae', fontSize: 10 },
        },
      ],
      dataZoom: [
        { type: 'inside', xAxisIndex: [0, 1] },
        { type: 'slider', xAxisIndex: [0, 1], height: 18, bottom: 4, borderColor: 'transparent' },
      ],
      series: [
        {
          name: 'Cumulative A/D',
          type: 'line',
          data: rows.map((r) => r.cumulative_ad),
          showSymbol: false,
          lineStyle: { color: '#48d5ad', width: 2 },
          areaStyle: { color: 'rgba(72,213,173,0.12)' },
        },
        {
          name: 'Up/Down Vol Ratio',
          type: 'bar',
          xAxisIndex: 1,
          yAxisIndex: 1,
          data: rows.map((r) => r.up_down_volume_ratio),
          itemStyle: { color: '#8da4ff' },
        },
      ],
    };
  }, [data?.breadth_history]);

  const sectorChartOption = useMemo<echarts.EChartsCoreOption>(() => {
    const sectors = [...(data?.sector_performance || [])]
      .filter((s) => s.metric_value !== null)
      .reverse()
      .slice(-22);
    const isReturn = sectorMetric === 'Average return (%)';
    return {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: '#10212b',
        borderColor: 'rgba(165,195,205,0.2)',
        textStyle: { color: '#e7f0f3', fontSize: 11 },
      },
      grid: { left: isCompact ? 118 : 195, right: isCompact ? 14 : 26, top: 14, bottom: 26 },
      xAxis: {
        type: 'value',
        splitLine: { lineStyle: { color: 'rgba(165,195,205,0.1)' } },
        axisLabel: { color: '#8ca3ae', fontSize: 10 },
      },
      yAxis: {
        type: 'category',
        data: sectors.map((s) => s.sector_name),
        axisLabel: {
          color: '#c7d7de',
          fontSize: isCompact ? 9 : 10,
          width: isCompact ? 108 : 180,
          overflow: 'truncate',
        },
        axisLine: { lineStyle: { color: 'rgba(165,195,205,0.18)' } },
      },
      series: [
        {
          type: 'bar',
          data: sectors.map((s) => ({
            value: s.metric_value,
            itemStyle: {
              color: isReturn
                ? (s.metric_value ?? 0) >= 0
                  ? '#48d5ad'
                  : '#ff7875'
                : '#5ca9e6',
              borderRadius: [0, 4, 4, 0],
            },
          })),
        },
      ],
    };
  }, [data?.sector_performance, isCompact, sectorMetric]);

  const usesCustomPreviewMap =
    previewSizeBy !== 'Market cap' || previewColorBy !== 'Period return';

  const { data: customPreviewMapData, isFetching: isPreviewMapFetching } = useQuery({
    queryKey: [
      'overview-map-preview',
      universe,
      compareSymbols.join(','),
      range,
      range === 'Custom' ? customStart : '',
      range === 'Custom' ? customEnd : '',
      previewSizeBy,
      previewColorBy,
    ],
    enabled: usesCustomPreviewMap,
    queryFn: () =>
      api.marketMap({
        universe,
        compareSymbols,
        range,
        start: range === 'Custom' ? customStart : undefined,
        end: range === 'Custom' ? customEnd : undefined,
        sizeBy: previewSizeBy,
        colorBy: previewColorBy,
      }),
  });

  const previewNodes = useMemo(() => {
    if (usesCustomPreviewMap && customPreviewMapData?.nodes) {
      return customPreviewMapData.nodes.map((n) => ({
        symbol: n.symbol,
        name: n.name,
        sector_name: n.sector_name || 'Unclassified',
        price: n.price ?? null,
        period_return_pct: n.period_return_pct ?? null,
        market_cap: n.market_cap ?? 0,
        map_size: n.map_size,
        map_color: n.map_color,
        return_percentile:
          typeof n.return_percentile === 'number' ? n.return_percentile : null,
      }));
    }
    return (data?.treemap_preview || []).map((n) => ({
      symbol: n.symbol,
      name: n.name,
      sector_name: n.sector_name || 'Unclassified',
      price: n.price ?? null,
      period_return_pct: n.period_return_pct ?? null,
      market_cap: n.market_cap ?? 0,
      map_size: n.market_cap ?? 0,
      map_color: n.period_return_pct ?? null,
      return_percentile: null as number | null,
    }));
  }, [customPreviewMapData?.nodes, data?.treemap_preview, usesCustomPreviewMap]);

  const previewSectorSummaries = useMemo(() => {
    const bySector = new Map<string, typeof previewNodes>();
    for (const n of previewNodes) {
      const sec = n.sector_name || 'Unclassified';
      const list = bySector.get(sec) || [];
      list.push(n);
      bySector.set(sec, list);
    }
    return Array.from(bySector.entries())
      .map(([sector, items]) => {
        let totalSize = 0;
        let totalCap = 0;
        let colorNum = 0;
        let colorDen = 0;
        let retNum = 0;
        let retDen = 0;
        let upCount = 0;
        let downCount = 0;
        for (const item of items) {
          const sz =
            typeof item.map_size === 'number' && Number.isFinite(item.map_size) && item.map_size > 0
              ? item.map_size
              : 0;
          totalSize += sz;
          const cap =
            typeof item.market_cap === 'number' && Number.isFinite(item.market_cap) && item.market_cap > 0
              ? item.market_cap
              : 0;
          totalCap += cap;
          const col = item.map_color;
          if (typeof col === 'number' && Number.isFinite(col)) {
            const w = sz > 0 ? sz : 1;
            colorNum += col * w;
            colorDen += w;
          }
          const ret = item.period_return_pct;
          if (typeof ret === 'number' && Number.isFinite(ret)) {
            const w = cap > 0 ? cap : 1;
            retNum += ret * w;
            retDen += w;
            if (ret > 0) upCount += 1;
            else if (ret < 0) downCount += 1;
          }
        }
        const topSymbols = [...items]
          .sort((a, b) => (b.map_size || 0) - (a.map_size || 0))
          .slice(0, 3)
          .map((i) => i.symbol);
        return {
          sector,
          items,
          totalSize,
          totalCap,
          weightedColor: colorDen > 0 ? colorNum / colorDen : null,
          weightedReturn: retDen > 0 ? retNum / retDen : null,
          upCount,
          downCount,
          topSymbols,
        };
      })
      .sort((a, b) => b.totalSize - a.totalSize);
  }, [previewNodes]);

  const activePreviewSector = useMemo(() => {
    if (!previewSector) return null;
    return previewSectorSummaries.some((s) => s.sector === previewSector) ? previewSector : null;
  }, [previewSector, previewSectorSummaries]);

  const activePreviewSummary = useMemo(
    () => (activePreviewSector ? previewSectorSummaries.find((s) => s.sector === activePreviewSector) || null : null),
    [activePreviewSector, previewSectorSummaries]
  );

  const selectedPreviewStock = useMemo(() => {
    if (!selectedPreviewSymbol) return null;
    const found = previewNodes.find((n) => n.symbol === selectedPreviewSymbol) || null;
    if (!found) return null;
    if (activePreviewSector && found.sector_name !== activePreviewSector) return null;
    return found;
  }, [activePreviewSector, previewNodes, selectedPreviewSymbol]);

  const forwardRangeQuery = useMemo(() => {
    const params = new URLSearchParams();
    params.set('range', range);
    if (range === 'Custom') {
      params.set('from', customStart);
      params.set('to', customEnd);
    }
    return `?${params.toString()}`;
  }, [customEnd, customStart, range]);

  const fullMapLink = useMemo(() => {
    const params = new URLSearchParams();
    params.set('range', range);
    if (range === 'Custom') {
      params.set('from', customStart);
      params.set('to', customEnd);
    }
    if (universe !== 'All PSX equities') params.set('universe', universe);
    if (previewSizeBy !== 'Market cap') params.set('size_by', previewSizeBy);
    if (previewColorBy !== 'Period return') params.set('color_by', previewColorBy);
    if (activePreviewSector) params.set('sector', activePreviewSector);
    return `/map?${params.toString()}`;
  }, [activePreviewSector, customEnd, customStart, previewColorBy, previewSizeBy, range, universe]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }
      if (selectedPreviewSymbol) {
        setSelectedPreviewSymbol(null);
      } else if (activePreviewSector) {
        setPreviewSector(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activePreviewSector, selectedPreviewSymbol]);

  const treemapOption = useMemo<echarts.EChartsCoreOption>(() => {
    const isSectorRoot = !activePreviewSector;
    const threshold = isDivergingMapColor(previewColorBy) ? 10 : 10;
    const treeData = isSectorRoot
      ? previewSectorSummaries.map((s) => ({
          name: s.sector,
          value: [s.totalSize, s.weightedColor],
          entityKind: 'sector' as const,
          stockCount: s.items.length,
          totalCap: s.totalCap,
          weightedReturn: s.weightedReturn,
          upCount: s.upCount,
          downCount: s.downCount,
          topSymbols: s.topSymbols,
          cursor: 'pointer',
          itemStyle: {
            color: colorForMapValue(s.weightedColor, previewColorBy, threshold, true),
            borderColor: '#071017',
            borderWidth: 1.5,
          },
        }))
      : (activePreviewSummary?.items || []).map((c) => {
          const isSelected = selectedPreviewSymbol === c.symbol;
          return {
            name: c.symbol,
            companyName: c.name || '',
            value: [c.map_size, c.map_color],
            price: c.price,
            period_return_pct: c.period_return_pct,
            market_cap: c.market_cap,
            sector: c.sector_name,
            entityKind: 'stock' as const,
            cursor: 'pointer',
            itemStyle: {
              color: colorForMapValue(c.map_color, previewColorBy, threshold, true),
              borderColor: isSelected ? '#48d5ad' : '#071017',
              borderWidth: isSelected ? 2.5 : 1,
            },
          };
        });

    return {
      tooltip: {
        backgroundColor: '#10212b',
        borderColor: 'rgba(165,195,205,0.22)',
        textStyle: { color: '#e7f0f3', fontSize: 12 },
        formatter: (info: any) => {
          const d = info?.data;
          if (!d) return '';
          if (d.entityKind === 'sector') {
            return [
              `<b>${d.name}</b> · ${d.stockCount} stocks`,
              `${previewColorBy}: ${formatMapMetric(d.value?.[1], previewColorBy, false)}`,
              `Weighted return: ${fmtPercent(d.weightedReturn)}`,
              `Market cap: ${fmtCompactPKR(d.totalCap)}`,
              `Breadth: ${d.upCount}↑ / ${d.downCount}↓`,
              d.topSymbols?.length ? `Top: ${d.topSymbols.join(', ')}` : '',
              `<span style="color:#66e5c0">Click to open sector inside map</span>`,
            ]
              .filter(Boolean)
              .join('<br/>');
          }
          return [
            `<b>${d.name}</b>${d.companyName ? ` · ${d.companyName}` : ''}`,
            `Sector: ${d.sector}`,
            `Price: PKR ${fmtNumber(d.price)}`,
            `Period return: ${fmtPercent(d.period_return_pct)}`,
            `${previewColorBy}: ${formatMapMetric(d.value?.[1], previewColorBy, false)}`,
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
            lineHeight: 14,
            formatter: (p: any) => {
              const d = p?.data;
              if (!d) return p.name;
              const metricStr = formatMapMetric(d?.value?.[1], previewColorBy, true);
              if (d.entityKind === 'sector') {
                return `${d.name}\n${metricStr} · ${d.stockCount} stocks`;
              }
              return `${d.name}\n${metricStr}`;
            },
            fontSize: isSectorRoot ? 11 : 10,
            fontWeight: isSectorRoot ? 600 : 500,
            color: '#eef5f7',
          },
          labelLayout: { hideOverlap: true },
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
  }, [activePreviewSector, activePreviewSummary, previewColorBy, previewSectorSummaries, selectedPreviewSymbol]);

  const internalsOption = useMemo<echarts.EChartsCoreOption>(() => {
    if (data?.internals?.mode !== 'series') return {};
    const rows = data.internals.series || [];
    return {
      tooltip: {
        trigger: 'axis',
        backgroundColor: '#10212b',
        borderColor: 'rgba(165,195,205,0.2)',
        textStyle: { color: '#e7f0f3', fontSize: 11 },
      },
      legend: { top: 4, textStyle: { color: '#c7d5db', fontSize: 11 } },
      grid: { left: 48, right: 20, top: 38, bottom: 28 },
      xAxis: {
        type: 'category',
        data: rows.map((r) => r.date),
        axisLabel: { color: '#8ca3ae', fontSize: 10 },
      },
      yAxis: {
        type: 'value',
        axisLabel: { color: '#8ca3ae', fontSize: 10, formatter: '{value}%' },
        splitLine: { lineStyle: { color: 'rgba(165,195,205,0.1)' } },
      },
      series: [
        {
          name: 'Equal-weighted top 80',
          type: 'line',
          showSymbol: false,
          data: rows.map((r) => r.equal_return_pct),
          lineStyle: { color: '#48d5ad', width: 2 },
        },
        {
          name: 'Cap-weighted top 80',
          type: 'line',
          showSymbol: false,
          data: rows.map((r) => r.cap_return_pct),
          lineStyle: { color: '#8da4ff', width: 2 },
        },
      ],
    };
  }, [data?.internals]);

  const moverRows = useMemo(() => {
    const board = data?.active_board || [];
    const pMin = minPrice ? Number(minPrice) : 0;
    const cMin = minCap ? Number(minCap) : 0;
    const vMin = minVol ? Number(minVol) : 0;
    return board.filter((row) => {
      if (moverSector !== 'All sectors' && row.sector_name !== moverSector) return false;
      if (pMin > 0 && (row.price ?? 0) < pMin) return false;
      if (cMin > 0 && (row.market_cap ?? 0) < cMin) return false;
      if (vMin > 0 && (row.volume_avg_30d ?? 0) < vMin) return false;
      return true;
    });
  }, [data?.active_board, moverSector, minPrice, minCap, minVol]);

  const gainers = useMemo(
    () =>
      [...moverRows]
        .sort((a, b) => (b.period_return_pct ?? -Infinity) - (a.period_return_pct ?? -Infinity))
        .slice(0, moverTopN),
    [moverRows, moverTopN]
  );

  const decliners = useMemo(
    () =>
      [...moverRows]
        .sort((a, b) => (a.period_return_pct ?? Infinity) - (b.period_return_pct ?? Infinity))
        .slice(0, moverTopN),
    [moverRows, moverTopN]
  );

  if (isLoading && !data) {
    return (
      <div className="space-y-4 animate-pulse">
        <div className="h-8 w-56 rounded-lg bg-[#10202b]" />
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-24 rounded-xl bg-[#10202b]" />
          ))}
        </div>
        <div className="h-80 rounded-xl bg-[#10202b]" />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-6 text-sm text-rose-200">
        Failed to load Market Overview: {error instanceof Error ? error.message : 'Unknown error'}
      </div>
    );
  }

  if (data?.empty) {
    return (
      <div className="rounded-xl border border-amber-400/30 bg-amber-500/10 p-6 text-sm text-amber-200">
        {data.empty_reason || 'No PSX market snapshot is saved yet. Click Refresh to fetch live data.'}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Page Title & Controls */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-[#eef5f7]">Market Overview</h1>
            {isFetching && data && (
              <span className="rounded-full border border-[#48d5ad]/30 bg-[#48d5ad]/10 px-2 py-0.5 text-[10px] font-medium text-[#66e5c0]">
                Updating…
              </span>
            )}
          </div>
          <p className="text-xs text-[#8ca3ae] mt-0.5">
            Window: <span className="font-mono-num text-[#c7d7de]">{data?.range_start}</span> →{' '}
            <span className="font-mono-num text-[#c7d7de]">{data?.range_end}</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          <label className="flex items-center gap-1.5 text-[#8ca3ae]">
            Universe
            <select
              value={universe}
              onChange={(e) => setUniverse(e.target.value)}
              className="h-8 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#0d1922] px-2.5 text-xs text-[#e7f0f3]"
            >
              <option value="All PSX equities">All PSX equities</option>
              <option value="Active today">Active today</option>
              <option value="Compare tray">Compare tray</option>
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-[#8ca3ae]">
            Breadth filter
            <select
              value={breadthFilter}
              onChange={(e) => setBreadthFilter(e.target.value)}
              className="h-8 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#0d1922] px-2.5 text-xs text-[#e7f0f3]"
            >
              <option value="All stocks">All stocks</option>
              <option value="Advancers">Advancers</option>
              <option value="Decliners">Decliners</option>
              <option value="Unchanged">Unchanged</option>
            </select>
          </label>
        </div>
      </div>

      {selectedDay && range !== '1D' && (
        <div className="flex items-center justify-between rounded-xl border border-[#48d5ad]/35 bg-[#48d5ad]/10 px-4 py-2 text-xs text-[#8cf0d2]">
          <span>
            Report filtered to selected historical session:{' '}
            <strong className="font-mono-num">{selectedDay}</strong>
          </span>
          <button
            type="button"
            onClick={() => setSelectedDay(null)}
            className="inline-flex items-center gap-1 rounded-md bg-[#0d1922] px-2 py-1 text-[11px] text-[#e7f0f3] hover:text-white cursor-pointer"
          >
            <X className="w-3 h-3" /> Clear date filter
          </button>
        </div>
      )}

      {/* KPI Cards */}
      {stats && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          <KpiCard
            label="Board Symbols"
            value={stats.board_symbols.toLocaleString()}
            subtext={`${stats.active_count.toLocaleString()} active in window`}
          />
          <KpiCard
            label="Advancers"
            value={stats.up.toLocaleString()}
            delta={stats.active_count ? (stats.up / stats.active_count) * 100 : null}
            deltaText={
              stats.active_count ? `${((stats.up / stats.active_count) * 100).toFixed(1)}% of active` : undefined
            }
          />
          <KpiCard
            label="Decliners"
            value={stats.down.toLocaleString()}
            delta={stats.active_count ? -((stats.down / stats.active_count) * 100) : null}
            deltaText={
              stats.active_count ? `${((stats.down / stats.active_count) * 100).toFixed(1)}% of active` : undefined
            }
          />
          <KpiCard
            label="Net Breadth"
            value={`${stats.net_breadth >= 0 ? '+' : ''}${stats.net_breadth.toLocaleString()}`}
            subtext={`${stats.flat.toLocaleString()} unchanged`}
          />
          <KpiCard
            label="History Coverage"
            value={`${stats.history_covered.toLocaleString()} / ${stats.history_total.toLocaleString()}`}
            subtext="Non-debt equities with bars"
          />
        </div>
      )}

      {/* Breadth + Sector Performance */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-5">
          {range === '1D' ? (
            <EChartBox
              title="Market Breadth"
              subtitle="Advancers vs decliners (latest snapshot)"
              option={breadthDonutOption}
              height={380}
              filename="psx-breadth-1d"
            />
          ) : (
            <EChartBox
              title="Historical Market Breadth"
              subtitle="Click any session bar/point to filter report tables to that date"
              option={breadthSeriesOption}
              height={380}
              filename="psx-breadth-history"
              onPointClick={(params) => {
                if (params.name && /^\d{4}-\d{2}-\d{2}/.test(params.name)) {
                  setSelectedDay(params.name.slice(0, 10));
                }
              }}
            />
          )}
        </div>

        <div className="lg:col-span-7">
          <EChartBox
            title="Sector Performance"
            subtitle="Click a sector bar to open its full Sector Workspace"
            height={380}
            filename="psx-sector-performance"
            option={sectorChartOption}
            onPointClick={(params) => {
              if (params.name) {
                navigate(`/sectors/${encodeURIComponent(params.name)}`);
              }
            }}
            headerRight={
              <select
                value={sectorMetric}
                onChange={(e) => setSectorMetric(e.target.value)}
                className="h-7 rounded-md border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2 text-[11px] text-[#e7f0f3]"
              >
                <option value="Average return (%)">Average return (%)</option>
                <option value="Market capitalization">Market capitalization</option>
                <option value="Advancing share (%)">Advancing share (%)</option>
                <option value="30-day average volume">30-day average volume</option>
                <option value="Estimated traded value (PKR)">Estimated traded value (PKR)</option>
              </select>
            }
          />
        </div>
      </div>

      {/* Market Map Preview + Internals */}
      <EChartBox
        title={activePreviewSector ? `Market Map · ${activePreviewSector}` : 'Market Map Preview'}
        subtitle={
          activePreviewSector
            ? `Constituents inside ${activePreviewSector} · Sized by ${previewSizeBy.toLowerCase()}, colored by ${previewColorBy.toLowerCase()} (${range})`
            : `Sized by ${previewSizeBy.toLowerCase()}, colored by ${previewColorBy.toLowerCase()} (${range}) · Click any sector tile to open it inside the map`
        }
        height="clamp(340px, 48vh, 480px)"
        filename={
          activePreviewSector
            ? `psx-map-preview-${activePreviewSector.toLowerCase().replace(/\s+/g, '-')}`
            : 'psx-market-map-preview'
        }
        option={treemapOption}
        onPointClick={(params: any) => {
          const kind = params?.data?.entityKind;
          const name = params?.data?.name;
          if (!kind || !name) return;
          if (kind === 'sector') {
            setPreviewSector(name);
            setSelectedPreviewSymbol(null);
          } else if (kind === 'stock') {
            setSelectedPreviewSymbol((prev) => (prev === name ? null : name));
          }
        }}
        onPointDoubleClick={(params: any) => {
          const kind = params?.data?.entityKind;
          const name = params?.data?.name;
          if (kind === 'stock' && name) {
            navigate(`/stocks/${encodeURIComponent(name)}${forwardRangeQuery}`);
          }
        }}
        headerRight={
          <div className="flex items-center gap-2">
            {isPreviewMapFetching && (
              <span className="rounded-full border border-[#48d5ad]/30 bg-[#48d5ad]/10 px-2 py-0.5 text-[10px] font-medium text-[#66e5c0]">
                Updating…
              </span>
            )}
            <Link
              to={fullMapLink}
              className="inline-flex items-center gap-1 rounded-md border border-[rgba(165,195,205,0.18)] bg-[#11222d] px-2.5 py-1 text-[11px] font-medium text-[#66e5c0] hover:border-[#48d5ad]/50"
            >
              Full Map <ExternalLink className="w-3 h-3" />
            </Link>
          </div>
        }
        subHeader={
          <div className="space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                {activePreviewSector ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setPreviewSector(null);
                        setSelectedPreviewSymbol(null);
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-[rgba(165,195,205,0.22)] bg-[#10222d] px-2.5 py-1 font-medium text-[#e7f0f3] hover:border-[#48d5ad]/50 hover:text-white transition cursor-pointer"
                    >
                      <ArrowLeft className="w-3.5 h-3.5 text-[#48d5ad]" />
                      All Sectors
                    </button>
                    <ChevronRight className="w-3.5 h-3.5 text-[#647e8a]" />
                    <select
                      aria-label="Switch preview sector"
                      value={activePreviewSector}
                      onChange={(e) => {
                        setPreviewSector(e.target.value);
                        setSelectedPreviewSymbol(null);
                      }}
                      className="h-7 max-w-[230px] rounded-md border border-[#48d5ad]/40 bg-[#10242e] px-2 font-semibold text-[#eef5f7] cursor-pointer"
                    >
                      {previewSectorSummaries.map((s) => (
                        <option key={s.sector} value={s.sector}>
                          {s.sector} ({s.items.length})
                        </option>
                      ))}
                    </select>
                    {activePreviewSummary && (
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#9eb4be]">
                        <span className="rounded-md bg-[#0f202a] px-2 py-0.5 border border-[rgba(165,195,205,0.12)]">
                          {activePreviewSummary.items.length} stocks
                        </span>
                        <span className="rounded-md bg-[#0f202a] px-2 py-0.5 border border-[rgba(165,195,205,0.12)] font-mono-num">
                          Cap {fmtCompactPKR(activePreviewSummary.totalCap)}
                        </span>
                        <span className="rounded-md bg-[#0f202a] px-2 py-0.5 border border-[rgba(165,195,205,0.12)] font-mono-num">
                          {previewColorBy}: {formatMapMetric(activePreviewSummary.weightedColor, previewColorBy, false)}
                        </span>
                        <span className="rounded-md bg-[#0f202a] px-2 py-0.5 border border-[rgba(165,195,205,0.12)] font-mono-num">
                          <span className="text-[#48d5ad]">{activePreviewSummary.upCount}↑</span> /{' '}
                          <span className="text-rose-400">{activePreviewSummary.downCount}↓</span>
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
                      {previewSectorSummaries.length} sectors · {previewNodes.length} equities
                    </span>
                  </>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {!activePreviewSector && previewSectorSummaries.length > 0 && (
                  <select
                    aria-label="Open a sector inside preview map"
                    value=""
                    onChange={(e) => {
                      if (e.target.value) {
                        setPreviewSector(e.target.value);
                        setSelectedPreviewSymbol(null);
                      }
                    }}
                    className="h-7 rounded-md border border-[rgba(165,195,205,0.2)] bg-[#0c1821] px-2 text-[11px] text-[#c7d7de] cursor-pointer"
                  >
                    <option value="">Open sector in map…</option>
                    {previewSectorSummaries.map((s) => (
                      <option key={s.sector} value={s.sector}>
                        {s.sector} ({s.items.length})
                      </option>
                    ))}
                  </select>
                )}

                {activePreviewSector && (
                  <>
                    <button
                      type="button"
                      onClick={() => toggleCompare('sector', activePreviewSector)}
                      className="h-7 inline-flex items-center gap-1 rounded-md border border-[rgba(165,195,205,0.22)] bg-[#0b1720] px-2.5 text-[11px] text-[#e7f0f3] hover:border-[#48d5ad]/45 cursor-pointer"
                    >
                      {hasInCompare('sector', activePreviewSector) ? (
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
                      onClick={() => navigate(`/sectors/${encodeURIComponent(activePreviewSector)}${forwardRangeQuery}`)}
                      className="h-7 inline-flex items-center gap-1 rounded-md bg-[#48d5ad] px-2.5 text-[11px] font-semibold text-[#061318] hover:bg-[#5ee2bc] cursor-pointer"
                    >
                      Sector Page <ExternalLink className="w-3 h-3" />
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-1.5 border-t border-[rgba(165,195,205,0.08)] text-[11px]">
              <label className="inline-flex items-center gap-1.5 text-[#8ca3ae]">
                <span>Size</span>
                <select
                  aria-label="Preview map block size"
                  value={previewSizeBy}
                  onChange={(e) => setPreviewSizeBy(e.target.value)}
                  className="h-7 rounded-md border border-[rgba(165,195,205,0.2)] bg-[#0c1821] px-2 text-[#e7f0f3] cursor-pointer"
                >
                  {MAP_SIZE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="inline-flex items-center gap-1.5 text-[#8ca3ae]">
                <span>Color</span>
                <select
                  aria-label="Preview map block color"
                  value={previewColorBy}
                  onChange={(e) => setPreviewColorBy(e.target.value)}
                  className="h-7 rounded-md border border-[rgba(165,195,205,0.2)] bg-[#0c1821] px-2 text-[#e7f0f3] cursor-pointer"
                >
                  {MAP_COLOR_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="inline-flex items-center gap-1.5 text-[#8ca3ae]">
                <span>Range</span>
                <select
                  aria-label="Preview map time range"
                  value={range}
                  onChange={(e) => setRange(e.target.value as RangePreset)}
                  className="h-7 rounded-md border border-[rgba(165,195,205,0.2)] bg-[#0c1821] px-2 text-[#e7f0f3] cursor-pointer"
                >
                  {RANGE_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </label>

              {range === 'Custom' && (
                <div className="inline-flex items-center gap-1.5">
                  <input
                    type="date"
                    value={customStart}
                    onChange={(e) => setCustomDates(e.target.value, customEnd)}
                    className="h-7 rounded border border-[rgba(165,195,205,0.2)] bg-[#0c1821] px-1.5 text-[11px] text-[#e7f0f3]"
                  />
                  <span className="text-[#78909c]">→</span>
                  <input
                    type="date"
                    value={customEnd}
                    onChange={(e) => setCustomDates(customStart, e.target.value)}
                    className="h-7 rounded border border-[rgba(165,195,205,0.2)] bg-[#0c1821] px-1.5 text-[11px] text-[#e7f0f3]"
                  />
                </div>
              )}
            </div>
          </div>
        }
        footer={
          selectedPreviewStock ? (
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <div className="flex items-center gap-2">
                  <strong className="text-sm text-[#eef5f7]">{selectedPreviewStock.symbol}</strong>
                  {selectedPreviewStock.name && (
                    <span className="text-[#9eb4be]">{selectedPreviewStock.name}</span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#b8cbd3] font-mono-num">
                  <span>PKR {fmtNumber(selectedPreviewStock.price)}</span>
                  <span
                    className={
                      (selectedPreviewStock.period_return_pct ?? 0) > 0
                        ? 'text-[#48d5ad]'
                        : (selectedPreviewStock.period_return_pct ?? 0) < 0
                          ? 'text-rose-400'
                          : 'text-[#b8cbd3]'
                    }
                  >
                    {fmtPercent(selectedPreviewStock.period_return_pct)}
                  </span>
                  {typeof selectedPreviewStock.return_percentile === 'number' &&
                    Number.isFinite(selectedPreviewStock.return_percentile) && (
                      <span>P{Math.round(selectedPreviewStock.return_percentile)} pct</span>
                    )}
                  <span>Cap {fmtCompactPKR(selectedPreviewStock.market_cap)}</span>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => navigate(`/stocks/${encodeURIComponent(selectedPreviewStock.symbol)}${forwardRangeQuery}`)}
                  className="h-7 inline-flex items-center gap-1 px-3 rounded-md bg-[#48d5ad] text-[#061318] font-semibold hover:bg-[#5ee2bc] cursor-pointer"
                >
                  Open {selectedPreviewStock.symbol} <ExternalLink className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => toggleCompare('stock', selectedPreviewStock.symbol)}
                  className="h-7 inline-flex items-center gap-1 px-3 rounded-md border border-[rgba(165,195,205,0.22)] bg-[#0b1720] text-[#e7f0f3] hover:border-[#48d5ad]/45 cursor-pointer"
                >
                  {hasInCompare('stock', selectedPreviewStock.symbol) ? (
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
                  onClick={() => setSelectedPreviewSymbol(null)}
                  aria-label="Clear selected stock"
                  className="text-[#8ca3ae] hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          ) : undefined
        }
      />

      {/* Market Internals */}
      {data?.internals && (
        <div className="space-y-2">
          {data.internals.mode === '1d' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <KpiCard
                label="Synthetic Cap-Weighted Market (1D)"
                value={fmtPercent(data.internals.cap_weighted_return)}
                delta={data.internals.cap_weighted_return}
                subtext="Calculated reference · not an official PSX index"
              />
              <KpiCard
                label="Synthetic Equal-Weighted Market (1D)"
                value={fmtPercent(data.internals.equal_weighted_return)}
                delta={data.internals.equal_weighted_return}
                subtext="Calculated reference · not an official PSX index"
              />
            </div>
          ) : (
            <EChartBox
              title="Market Internals · Synthetic Top-80 Market Proxies"
              subtitle="Rebased return (%) — synthetic constituent proxies, not official PSX index histories"
              height={320}
              filename="psx-synthetic-internals"
              option={internalsOption}
            />
          )}
        </div>
      )}

      {/* Movers */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-[#eef5f7]">Market Movers</h2>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              value={moverTopN}
              onChange={(e) => setMoverTopN(Number(e.target.value))}
              className="h-8 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#0d1922] px-2 text-xs text-[#e7f0f3]"
            >
              {[5, 10, 25, 50].map((n) => (
                <option key={n} value={n}>
                  Top {n}
                </option>
              ))}
            </select>
            <select
              value={moverSector}
              onChange={(e) => setMoverSector(e.target.value)}
              className="h-8 max-w-[200px] rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#0d1922] px-2 text-xs text-[#e7f0f3]"
            >
              <option value="All sectors">All sectors</option>
              {(data?.sectors_list || []).map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <input
              type="number"
              placeholder="Min price"
              value={minPrice}
              onChange={(e) => setMinPrice(e.target.value)}
              className="h-8 w-24 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#0d1922] px-2 text-xs text-[#e7f0f3]"
            />
            <input
              type="number"
              placeholder="Min cap"
              value={minCap}
              onChange={(e) => setMinCap(e.target.value)}
              className="h-8 w-28 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#0d1922] px-2 text-xs text-[#e7f0f3]"
            />
            <input
              type="number"
              placeholder="Min 30d vol"
              value={minVol}
              onChange={(e) => setMinVol(e.target.value)}
              className="h-8 w-28 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#0d1922] px-2 text-xs text-[#e7f0f3]"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <DataTable
            title="Top Gainers"
            rows={gainers}
            columns={MOVER_COLUMNS}
            defaultPageSize={10}
            filename="psx-top-gainers"
          />
          <DataTable
            title="Top Decliners"
            rows={decliners}
            columns={MOVER_COLUMNS}
            defaultPageSize={10}
            filename="psx-top-decliners"
          />
        </div>
      </section>

      {/* Optional Advanced & 52W Extremes */}
      <div className="flex flex-wrap items-center gap-3">
        <label className="inline-flex items-center gap-2 rounded-xl border border-[rgba(165,195,205,0.16)] bg-[#0c1821] px-3.5 py-2 text-xs text-[#c7d7de] cursor-pointer hover:border-[#48d5ad]/40">
          <input
            type="checkbox"
            checked={includeAdvanced}
            onChange={(e) => setIncludeAdvanced(e.target.checked)}
            className="accent-[#48d5ad]"
          />
          Load most active &amp; highest volatility (annualized 1Y)
        </label>
        <label className="inline-flex items-center gap-2 rounded-xl border border-[rgba(165,195,205,0.16)] bg-[#0c1821] px-3.5 py-2 text-xs text-[#c7d7de] cursor-pointer hover:border-[#48d5ad]/40">
          <input
            type="checkbox"
            checked={include52w}
            onChange={(e) => setInclude52w(e.target.checked)}
            className="accent-[#48d5ad]"
          />
          Load 52-week highs &amp; lows from saved history
        </label>
      </div>

      {includeAdvanced && data?.advanced && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <DataTable
            title="Estimated Value Traded (Price × 30d Avg Volume)"
            rows={data.advanced.most_active}
            defaultPageSize={10}
            filename="psx-most-active"
          />
          <DataTable
            title="Highest Realized Volatility (1Y Annualized)"
            rows={data.advanced.highest_volatility}
            defaultPageSize={10}
            filename="psx-highest-volatility"
          />
        </div>
      )}

      {include52w && data?.extremes_52w && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <DataTable
            title="Near 52-Week Highs (≥ -0.5%)"
            rows={data.extremes_52w.highs}
            defaultPageSize={10}
            filename="psx-52w-highs"
          />
          <DataTable
            title="Near 52-Week Lows (≤ +0.5%)"
            rows={data.extremes_52w.lows}
            defaultPageSize={10}
            filename="psx-52w-lows"
          />
        </div>
      )}

      {/* Full Market Snapshot */}
      <DataTable
        title="Full Market Snapshot"
        subtitle="All equities in current universe"
        rows={data?.full_board || []}
        defaultPageSize={25}
        filename="psx-full-market-snapshot"
      />
    </div>
  );
}
