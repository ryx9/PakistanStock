import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import type * as echarts from 'echarts';
import { AlertTriangle, ArrowLeft, Check, ChevronRight, ExternalLink, Layers, Plus, X } from 'lucide-react';
import { api } from '../api';
import { DataTable, type TableColumn } from '../components/DataTable';
import { EChartBox } from '../components/EChartBox';
import { KpiCard } from '../components/KpiCard';
import { MarketPulsePanel } from '../components/MarketPulsePanel';
import { useAppState } from '../state/AppStateContext';
import { useTheme } from '../state/ThemeContext';
import { RANGE_OPTIONS, type RangePreset } from '../types';
import { fmtCompactPKR, fmtNumber, fmtPercent, pctColorClass } from '../utils/format';
import {
  MAP_COLOR_OPTIONS,
  MAP_SIZE_OPTIONS,
  colorForMapValue,
  formatMapMetric,
  mapLabelColor,
} from '../utils/mapOptions';
import { chartTooltipStyle, hexAlpha } from '../utils/themeChart';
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
  const { palette } = useTheme();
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
    const borderCol = hexAlpha(palette.ink, 0.12);
    const mutedCol = hexAlpha(palette.ink, 0.68);
    return {
      tooltip: {
        trigger: 'item',
        ...chartTooltipStyle(palette),
      },
      legend: {
        bottom: 6,
        icon: 'rect',
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { color: palette.ink, fontSize: 12, fontFamily: 'IBM Plex Sans, sans-serif' },
        formatter: (name: string) => {
          const val = name === 'Advancers' ? stats.up : name === 'Decliners' ? stats.down : stats.flat;
          return `${name}: ${val}`;
        },
      },
      series: [
        {
          type: 'pie',
          center: ['50%', '44%'],
          radius: ['54%', '78%'],
          avoidLabelOverlap: true,
          label: { show: false },
          itemStyle: { borderColor: palette.bg, borderWidth: 2 },
          data: [
            { value: stats.up, name: 'Advancers', itemStyle: { color: palette.gain } },
            { value: stats.down, name: 'Decliners', itemStyle: { color: palette.loss } },
            { value: stats.flat, name: 'Unchanged', itemStyle: { color: hexAlpha(palette.ink, 0.32) } },
          ],
        },
      ],
      graphic: [
        {
          type: 'text',
          left: 'center',
          top: '38%',
          style: {
            text: `${stats.net_breadth >= 0 ? '+' : ''}${stats.net_breadth}`,
            fill: stats.net_breadth > 0 ? palette.gain : stats.net_breadth < 0 ? palette.loss : palette.ink,
            font: '600 22px "IBM Plex Sans", sans-serif',
          },
        },
        {
          type: 'text',
          left: 'center',
          top: '48%',
          style: {
            text: 'NET BREADTH',
            fill: mutedCol,
            font: '500 10px "IBM Plex Sans", sans-serif',
          },
        },
      ],
      axisPointer: { lineStyle: { color: borderCol } },
    };
  }, [stats, palette]);

  const breadthSeriesOption = useMemo<echarts.EChartsCoreOption>(() => {
    const rows = data?.breadth_history || [];
    if (!rows.length) return {};
    const dates = rows.map((r) => r.date);
    const mutedCol = hexAlpha(palette.ink, 0.68);
    const gridCol = hexAlpha(palette.ink, 0.12);
    return {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'cross' },
        ...chartTooltipStyle(palette),
      },
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      grid: [
        { left: 52, right: 16, top: 26, height: '44%' },
        { left: 52, right: 16, top: '62%', height: '22%' },
      ],
      xAxis: [
        {
          type: 'category',
          data: dates,
          axisLine: { lineStyle: { color: gridCol } },
          axisLabel: { show: false },
        },
        {
          type: 'category',
          gridIndex: 1,
          data: dates,
          axisLine: { lineStyle: { color: gridCol } },
          axisLabel: { color: mutedCol, fontSize: 10 },
        },
      ],
      yAxis: [
        {
          type: 'value',
          name: 'Cum A/D',
          nameTextStyle: { color: mutedCol, fontSize: 10 },
          splitLine: { lineStyle: { color: gridCol } },
          axisLabel: { color: mutedCol, fontSize: 10 },
        },
        {
          type: 'value',
          gridIndex: 1,
          name: 'Up/Dn Vol',
          nameTextStyle: { color: mutedCol, fontSize: 10 },
          splitLine: { lineStyle: { color: gridCol } },
          axisLabel: { color: mutedCol, fontSize: 10 },
        },
      ],
      dataZoom: [
        { type: 'inside', xAxisIndex: [0, 1] },
        { type: 'slider', xAxisIndex: [0, 1], height: 18, bottom: 4, borderColor: gridCol, textStyle: { color: mutedCol } },
      ],
      series: [
        {
          name: 'Cumulative A/D',
          type: 'line',
          data: rows.map((r) => r.cumulative_ad),
          showSymbol: false,
          lineStyle: { color: palette.ink, width: 1.75 },
          areaStyle: { color: hexAlpha(palette.ink, 0.08) },
        },
        {
          name: 'Up/Down Vol Ratio',
          type: 'bar',
          xAxisIndex: 1,
          yAxisIndex: 1,
          data: rows.map((r) => r.up_down_volume_ratio),
          itemStyle: { color: hexAlpha(palette.ink, 0.45) },
        },
      ],
    };
  }, [data?.breadth_history, palette]);

  const sectorChartOption = useMemo<echarts.EChartsCoreOption>(() => {
    const sectors = [...(data?.sector_performance || [])]
      .filter((s) => s.metric_value !== null)
      .reverse()
      .slice(-22);
    const isReturn = sectorMetric === 'Average return (%)';
    const mutedCol = hexAlpha(palette.ink, 0.68);
    const gridCol = hexAlpha(palette.ink, 0.12);
    return {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        ...chartTooltipStyle(palette),
      },
      grid: { left: isCompact ? 116 : 190, right: isCompact ? 14 : 24, top: 10, bottom: 24 },
      xAxis: {
        type: 'value',
        splitLine: { lineStyle: { color: gridCol } },
        axisLabel: { color: mutedCol, fontSize: 10 },
      },
      yAxis: {
        type: 'category',
        data: sectors.map((s) => s.sector_name),
        axisLabel: {
          color: palette.ink,
          fontSize: isCompact ? 10 : 11,
          width: isCompact ? 106 : 176,
          overflow: 'truncate',
        },
        axisLine: { lineStyle: { color: gridCol } },
      },
      series: [
        {
          type: 'bar',
          data: sectors.map((s) => ({
            value: s.metric_value,
            itemStyle: {
              color: isReturn
                ? (s.metric_value ?? 0) >= 0
                  ? palette.gain
                  : palette.loss
                : hexAlpha(palette.ink, 0.72),
            },
          })),
        },
      ],
    };
  }, [data?.sector_performance, isCompact, sectorMetric, palette]);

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
    const threshold = 10;
    const treeData = isSectorRoot
      ? previewSectorSummaries.map((s) => {
          const cellColor = colorForMapValue(s.weightedColor, previewColorBy, threshold, true, palette);
          const cellLabel = mapLabelColor(s.weightedColor, previewColorBy, threshold, palette);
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
            cursor: 'pointer',
            itemStyle: {
              color: cellColor,
              borderColor: palette.bg,
              borderWidth: 1.5,
            },
            label: {
              color: cellLabel,
            },
            emphasis: {
              itemStyle: { color: cellColor, borderColor: palette.ink, borderWidth: 2, opacity: 1 },
              label: { color: cellLabel, opacity: 1 },
            },
          };
        })
      : (activePreviewSummary?.items || []).map((c) => {
          const isSelected = selectedPreviewSymbol === c.symbol;
          const cellColor = colorForMapValue(c.map_color, previewColorBy, threshold, true, palette);
          const cellLabel = mapLabelColor(c.map_color, previewColorBy, threshold, palette);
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
              color: cellColor,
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
        });

    return {
      tooltip: {
        ...chartTooltipStyle(palette),
        formatter: (info: any) => {
          const d = info?.data;
          if (!d) return '';
          if (d.entityKind === 'sector') {
            return [
              `<b>${d.name}</b> · ${d.stockCount} stocks`,
              `${previewColorBy}: ${formatMapMetric(d.value?.[1], previewColorBy, false)}`,
              `Weighted return: ${fmtPercent(d.weightedReturn)}`,
              `Market cap: ${fmtCompactPKR(d.totalCap)}`,
              `Breadth: +${d.upCount} / -${d.downCount}`,
              d.topSymbols?.length ? `Top: ${d.topSymbols.join(', ')}` : '',
              `Click to drill into sector`,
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
              const metricStr = formatMapMetric(d?.value?.[1], previewColorBy, true);
              if (d.entityKind === 'sector') {
                return `${d.name}\n${metricStr} · ${d.stockCount}`;
              }
              return `${d.name}\n${metricStr}`;
            },
            fontSize: isSectorRoot ? 11 : 10,
            fontWeight: isSectorRoot ? 600 : 500,
            fontFamily: 'IBM Plex Sans, sans-serif',
          },
          labelLayout: { hideOverlap: true },
          itemStyle: {
            borderColor: palette.bg,
            borderWidth: isSectorRoot ? 1.5 : 1,
            gapWidth: 1,
          },
          emphasis: {
            focus: 'none',
            itemStyle: {
              borderColor: palette.ink,
              borderWidth: 2,
            },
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
  }, [activePreviewSector, activePreviewSummary, previewColorBy, previewSectorSummaries, selectedPreviewSymbol, palette]);

  const internalsOption = useMemo<echarts.EChartsCoreOption>(() => {
    if (data?.internals?.mode !== 'series') return {};
    const rows = data.internals.series || [];
    const mutedCol = hexAlpha(palette.ink, 0.68);
    const gridCol = hexAlpha(palette.ink, 0.12);
    return {
      tooltip: {
        trigger: 'axis',
        ...chartTooltipStyle(palette),
      },
      legend: { top: 2, textStyle: { color: palette.ink, fontSize: 11 } },
      grid: { left: 48, right: 16, top: 34, bottom: 24 },
      xAxis: {
        type: 'category',
        data: rows.map((r) => r.date),
        axisLabel: { color: mutedCol, fontSize: 10 },
        axisLine: { lineStyle: { color: gridCol } },
      },
      yAxis: {
        type: 'value',
        axisLabel: { color: mutedCol, fontSize: 10, formatter: '{value}%' },
        splitLine: { lineStyle: { color: gridCol } },
      },
      series: [
        {
          name: 'Equal-weighted top 80',
          type: 'line',
          showSymbol: false,
          data: rows.map((r) => r.equal_return_pct),
          lineStyle: { color: palette.ink, width: 1.75, type: 'solid' },
        },
        {
          name: 'Cap-weighted top 80',
          type: 'line',
          showSymbol: false,
          data: rows.map((r) => r.cap_return_pct),
          lineStyle: { color: hexAlpha(palette.ink, 0.55), width: 1.5, type: 'dashed' },
        },
      ],
    };
  }, [data?.internals, palette]);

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
      <div className="space-y-8">
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-6">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="border-t border-[var(--border)] pt-3 space-y-2">
              <div className="terminal-skeleton h-3 w-20" />
              <div className="terminal-skeleton h-6 w-24" />
              <div className="terminal-skeleton h-3 w-28" />
            </div>
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          <div className="lg:col-span-5 terminal-skeleton h-80" />
          <div className="lg:col-span-7 terminal-skeleton h-80" />
        </div>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="terminal-panel p-4 flex items-center gap-2 text-[14px]">
        <AlertTriangle className="w-4 h-4 shrink-0" />
        <span>Failed to load Market Overview: {error instanceof Error ? error.message : 'Unknown error'}</span>
      </div>
    );
  }

  if (data?.empty) {
    return (
      <div className="terminal-panel p-4 flex items-center gap-2 text-[14px]">
        <AlertTriangle className="w-4 h-4 shrink-0" />
        <span>{data.empty_reason || 'No PSX market snapshot is saved yet. Click Refresh to fetch live data.'}</span>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {/* Window & Universe Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3 text-[13px]">
        <div className="flex items-center gap-3 text-[var(--ink-muted)] tabular-nums">
          <span>
            <span className="text-[var(--ink)]">{data?.range_start}</span> –{' '}
            <span className="text-[var(--ink)]">{data?.range_end}</span>
          </span>
          {isFetching && data && <span className="text-[12px]">Updating…</span>}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1.5 text-[var(--ink-muted)] text-[12px]">
            <span>Universe</span>
            <select
              value={universe}
              onChange={(e) => setUniverse(e.target.value)}
              className="terminal-input h-8 px-2 text-[13px]"
            >
              <option value="All PSX equities">All PSX equities</option>
              <option value="Active today">Active today</option>
              <option value="Compare tray">Compare tray</option>
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-[var(--ink-muted)] text-[12px]">
            <span>Breadth</span>
            <select
              value={breadthFilter}
              onChange={(e) => setBreadthFilter(e.target.value)}
              className="terminal-input h-8 px-2 text-[13px]"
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
        <div className="border-y border-[var(--border)] py-2 flex items-center justify-between text-[13px]">
          <span>
            Filtered to session <strong className="tabular-nums">{selectedDay}</strong>
          </span>
          <button
            type="button"
            onClick={() => setSelectedDay(null)}
            className="terminal-ghost h-7 px-2 text-[12px] inline-flex items-center gap-1 cursor-pointer"
          >
            <X className="w-3 h-3" /> Clear date
          </button>
        </div>
      )}

      {/* Hero KPI Row — Lead Metric Prominent Top-Left */}
      {stats && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-x-8 gap-y-4">
          <KpiCard
            prominent
            label="Net Breadth"
            value={`${stats.net_breadth >= 0 ? '+' : ''}${stats.net_breadth.toLocaleString()}`}
            delta={stats.net_breadth}
            deltaText={`${stats.up.toLocaleString()} up · ${stats.down.toLocaleString()} down`}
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
            label="Board Symbols"
            value={stats.board_symbols.toLocaleString()}
            subtext={`${stats.active_count.toLocaleString()} active · ${stats.flat.toLocaleString()} flat`}
          />
          <KpiCard
            label="History Coverage"
            value={`${stats.history_covered.toLocaleString()} / ${stats.history_total.toLocaleString()}`}
            subtext="Equities with daily bars"
          />
        </div>
      )}

      {/* Market Pulse — News, Worth Noticing Radar & Sector Rotation */}
      <MarketPulsePanel />

      {/* Breadth + Sector Performance — Borderless Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        <div className="lg:col-span-5">
          {range === '1D' ? (
            <EChartBox
              borderless
              title="Market Breadth"
              subtitle="Advancers vs decliners (latest snapshot)"
              option={breadthDonutOption}
              height={340}
              filename="psx-breadth-1d"
            />
          ) : (
            <EChartBox
              borderless
              title="Historical Market Breadth"
              subtitle="Click any session to filter tables to that date"
              option={breadthSeriesOption}
              height={340}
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
            borderless
            title="Sector Performance"
            subtitle="Click a bar to open the Sector Workspace"
            height={340}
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
                className="terminal-input h-7 px-2 text-[12px]"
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

      {/* Market Map Preview */}
      <EChartBox
        borderless
        title={activePreviewSector ? `Market Map · ${activePreviewSector}` : 'Market Map Preview'}
        subtitle={
          activePreviewSector
            ? `Constituents sized by ${previewSizeBy.toLowerCase()}, colored by ${previewColorBy.toLowerCase()} (${range})`
            : `Sized by ${previewSizeBy.toLowerCase()}, colored by ${previewColorBy.toLowerCase()} (${range}) · Click a sector to drill in`
        }
        height="clamp(340px, 46vh, 460px)"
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
          <div className="flex items-center gap-2 text-[12px]">
            {isPreviewMapFetching && <span className="text-[var(--ink-muted)]">Updating…</span>}
            <Link to={fullMapLink} className="terminal-link inline-flex items-center gap-1">
              Full Map <ExternalLink className="w-3 h-3" />
            </Link>
          </div>
        }
        subHeader={
          <div className="space-y-2 text-[12px]">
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
                      className="terminal-btn h-7 px-2 inline-flex items-center gap-1"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      All Sectors
                    </button>
                    <ChevronRight className="w-3.5 h-3.5 text-[var(--ink-muted)]" />
                    <select
                      aria-label="Switch preview sector"
                      value={activePreviewSector}
                      onChange={(e) => {
                        setPreviewSector(e.target.value);
                        setSelectedPreviewSymbol(null);
                      }}
                      className="terminal-input h-7 max-w-[220px] px-2 font-medium"
                    >
                      {previewSectorSummaries.map((s) => (
                        <option key={s.sector} value={s.sector}>
                          {s.sector} ({s.items.length})
                        </option>
                      ))}
                    </select>
                    {activePreviewSummary && (
                      <span className="text-[var(--ink-muted)] tabular-nums">
                        {activePreviewSummary.items.length} stocks · Cap {fmtCompactPKR(activePreviewSummary.totalCap)} ·{' '}
                        <span className="text-gain">+{activePreviewSummary.upCount}</span> /{' '}
                        <span className="text-loss">-{activePreviewSummary.downCount}</span>
                      </span>
                    )}
                  </>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-[var(--ink-muted)]">
                    <Layers className="w-3.5 h-3.5" />
                    {previewSectorSummaries.length} sectors · {previewNodes.length} equities
                  </span>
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
                    className="terminal-input h-7 px-2"
                  >
                    <option value="">Open sector…</option>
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
                      className="terminal-btn h-7 px-2 inline-flex items-center gap-1"
                    >
                      {hasInCompare('sector', activePreviewSector) ? (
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
                      onClick={() => navigate(`/sectors/${encodeURIComponent(activePreviewSector)}${forwardRangeQuery}`)}
                      className="terminal-btn-primary h-7 px-2.5 inline-flex items-center gap-1"
                    >
                      Sector Page <ExternalLink className="w-3 h-3" />
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1.5 border-t border-[var(--border)]">
              <label className="inline-flex items-center gap-1.5 text-[var(--ink-muted)]">
                <span>Size</span>
                <select
                  aria-label="Preview map block size"
                  value={previewSizeBy}
                  onChange={(e) => setPreviewSizeBy(e.target.value)}
                  className="terminal-input h-7 px-2"
                >
                  {MAP_SIZE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="inline-flex items-center gap-1.5 text-[var(--ink-muted)]">
                <span>Color</span>
                <select
                  aria-label="Preview map block color"
                  value={previewColorBy}
                  onChange={(e) => setPreviewColorBy(e.target.value)}
                  className="terminal-input h-7 px-2"
                >
                  {MAP_COLOR_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="inline-flex items-center gap-1.5 text-[var(--ink-muted)]">
                <span>Range</span>
                <select
                  aria-label="Preview map time range"
                  value={range}
                  onChange={(e) => setRange(e.target.value as RangePreset)}
                  className="terminal-input h-7 px-2"
                >
                  {RANGE_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </label>

              {range === 'Custom' && (
                <div className="inline-flex items-center gap-1">
                  <input
                    type="date"
                    value={customStart}
                    onChange={(e) => setCustomDates(e.target.value, customEnd)}
                    className="terminal-input h-7 px-1.5 tabular-nums"
                  />
                  <span className="text-[var(--ink-muted)]">–</span>
                  <input
                    type="date"
                    value={customEnd}
                    onChange={(e) => setCustomDates(customStart, e.target.value)}
                    className="terminal-input h-7 px-1.5 tabular-nums"
                  />
                </div>
              )}
            </div>
          </div>
        }
        footer={
          selectedPreviewStock ? (
            <div className="flex flex-wrap items-center justify-between gap-3 text-[13px]">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span>
                  <strong className="text-[var(--ink)]">{selectedPreviewStock.symbol}</strong>
                  {selectedPreviewStock.name && (
                    <span className="text-[var(--ink-muted)] ml-2">{selectedPreviewStock.name}</span>
                  )}
                </span>
                <span className="tabular-nums text-[var(--ink-muted)]">
                  PKR {fmtNumber(selectedPreviewStock.price)} ·{' '}
                  <span className={pctColorClass(selectedPreviewStock.period_return_pct)}>
                    {fmtPercent(selectedPreviewStock.period_return_pct)}
                  </span>{' '}
                  · Cap {fmtCompactPKR(selectedPreviewStock.market_cap)}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => navigate(`/stocks/${encodeURIComponent(selectedPreviewStock.symbol)}${forwardRangeQuery}`)}
                  className="terminal-btn-primary h-7 px-2.5 text-[12px] inline-flex items-center gap-1"
                >
                  Open {selectedPreviewStock.symbol} <ExternalLink className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => toggleCompare('stock', selectedPreviewStock.symbol)}
                  className="terminal-btn h-7 px-2 text-[12px] inline-flex items-center gap-1"
                >
                  {hasInCompare('stock', selectedPreviewStock.symbol) ? 'In Compare' : '+ Compare'}
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedPreviewSymbol(null)}
                  aria-label="Clear selected stock"
                  className="text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer"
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
        <div>
          {data.internals.mode === '1d' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2">
              <KpiCard
                label="Synthetic Cap-Weighted (1D)"
                value={fmtPercent(data.internals.cap_weighted_return)}
                delta={data.internals.cap_weighted_return}
                subtext="Calculated reference"
              />
              <KpiCard
                label="Synthetic Equal-Weighted (1D)"
                value={fmtPercent(data.internals.equal_weighted_return)}
                delta={data.internals.equal_weighted_return}
                subtext="Calculated reference"
              />
            </div>
          ) : (
            <EChartBox
              title="Market Internals · Synthetic Top-80 Proxies"
              subtitle="Rebased return (%) — solid: equal-weighted, dashed: cap-weighted"
              height={300}
              filename="psx-synthetic-internals"
              option={internalsOption}
            />
          )}
        </div>
      )}

      {/* Movers */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-[15px] font-semibold text-[var(--ink)]">Market Movers</h2>
          <div className="flex flex-wrap items-center gap-2 text-[12px]">
            <select
              value={moverTopN}
              onChange={(e) => setMoverTopN(Number(e.target.value))}
              className="terminal-input h-8 px-2"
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
              className="terminal-input h-8 max-w-[190px] px-2"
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
              className="terminal-input h-8 w-24 px-2 tabular-nums"
            />
            <input
              type="number"
              placeholder="Min cap"
              value={minCap}
              onChange={(e) => setMinCap(e.target.value)}
              className="terminal-input h-8 w-24 px-2 tabular-nums"
            />
            <input
              type="number"
              placeholder="Min 30d vol"
              value={minVol}
              onChange={(e) => setMinVol(e.target.value)}
              className="terminal-input h-8 w-24 px-2 tabular-nums"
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
      <div className="flex flex-wrap items-center gap-4 text-[13px] pt-1">
        <label className="inline-flex items-center gap-2 cursor-pointer text-[var(--ink)]">
          <input
            type="checkbox"
            checked={includeAdvanced}
            onChange={(e) => setIncludeAdvanced(e.target.checked)}
            className="accent-[var(--ink)]"
          />
          Load most active &amp; highest volatility (1Y annualized)
        </label>
        <label className="inline-flex items-center gap-2 cursor-pointer text-[var(--ink)]">
          <input
            type="checkbox"
            checked={include52w}
            onChange={(e) => setInclude52w(e.target.checked)}
            className="accent-[var(--ink)]"
          />
          Load 52-week highs &amp; lows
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
