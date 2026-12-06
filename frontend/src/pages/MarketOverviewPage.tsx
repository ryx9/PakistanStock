import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import type * as echarts from 'echarts';
import { Check, ExternalLink, Plus, X } from 'lucide-react';
import { api } from '../api';
import { DataTable, type TableColumn } from '../components/DataTable';
import { EChartBox } from '../components/EChartBox';
import { KpiCard } from '../components/KpiCard';
import { useAppState } from '../state/AppStateContext';
import { fmtNumber, fmtPercent } from '../utils/format';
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
  const { range, customStart, customEnd, compareTray, hasInCompare, toggleCompare } = useAppState();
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
  const [selectedMapEntity, setSelectedMapEntity] = useState<{
    kind: 'stock' | 'sector';
    value: string;
  } | null>(null);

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

  const treemapOption = useMemo<echarts.EChartsCoreOption>(() => {
    const nodes = data?.treemap_preview || [];
    const bySector = new Map<string, typeof nodes>();
    for (const n of nodes) {
      const list = bySector.get(n.sector_name) || [];
      list.push(n);
      bySector.set(n.sector_name, list);
    }
    const treeData = Array.from(bySector.entries()).map(([sector, children]) => ({
      name: sector,
      value: children.reduce((acc, c) => acc + c.market_cap, 0),
      entityKind: 'sector',
      children: children.map((c) => {
        const ret = c.period_return_pct ?? 0;
        return {
          name: c.symbol,
          value: [c.market_cap, ret],
          price: c.price,
          sector: c.sector_name,
          entityKind: 'stock',
          itemStyle: {
            color:
              ret > 3
                ? '#1e9e77'
                : ret > 0
                  ? '#2e6f63'
                  : ret < -3
                    ? '#c84b4e'
                    : ret < 0
                      ? '#7d3a3f'
                      : '#263a45',
          },
        };
      }),
    }));

    return {
      tooltip: {
        backgroundColor: '#10212b',
        borderColor: 'rgba(165,195,205,0.2)',
        textStyle: { color: '#e7f0f3', fontSize: 12 },
        formatter: (info: any) => {
          const d = info?.data;
          if (!d) return '';
          if (d.entityKind === 'stock') {
            return `<b>${d.name}</b> (${d.sector})<br/>Price: PKR ${fmtNumber(d.price)}<br/>Return: ${fmtPercent(d.value?.[1])}`;
          }
          return `<b>${d.name}</b><br/>Click to zoom into sector`;
        },
      },
      series: [
        {
          type: 'treemap',
          left: 4,
          right: 4,
          top: 32,
          bottom: 6,
          roam: false,
          nodeClick: 'zoomToNode',
          breadcrumb: {
            show: true,
            top: 3,
            left: 6,
            height: 21,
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
              const ret = p?.data?.value?.[1];
              return ret !== undefined ? `${p.name}\n${fmtPercent(ret, 1)}` : p.name;
            },
            fontSize: 10,
            color: '#eef5f7',
          },
          labelLayout: { hideOverlap: true },
          upperLabel: {
            show: true,
            height: 18,
            color: '#a8bec7',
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
  }, [data?.treemap_preview]);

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
      <div className="space-y-3">
        <EChartBox
          title="Market Map Preview"
          subtitle="Sized by market cap, colored by period return · Click any sector to zoom in or tile to inspect"
          height="clamp(320px, 46vh, 460px)"
          filename="psx-market-map-preview"
          option={treemapOption}
          onPointClick={(params: any) => {
            const kind = params?.data?.entityKind;
            const name = params?.data?.name;
            if (kind && name) {
              setSelectedMapEntity({ kind, value: name });
            }
          }}
          headerRight={
            <Link
              to="/map"
              className="inline-flex items-center gap-1 rounded-md border border-[rgba(165,195,205,0.18)] bg-[#11222d] px-2.5 py-1 text-[11px] font-medium text-[#66e5c0] hover:border-[#48d5ad]/50"
            >
              Full Map <ExternalLink className="w-3 h-3" />
            </Link>
          }
        />
        {selectedMapEntity && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#48d5ad]/35 bg-[#10242e] px-4 py-2.5 text-xs">
            <span>
              Selected {selectedMapEntity.kind}:{' '}
              <strong className="text-[#eef5f7]">{selectedMapEntity.value}</strong>
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  navigate(
                    selectedMapEntity.kind === 'stock'
                      ? `/stocks/${encodeURIComponent(selectedMapEntity.value)}`
                      : `/sectors/${encodeURIComponent(selectedMapEntity.value)}`
                  )
                }
                className="h-7 px-3 rounded-md bg-[#48d5ad] text-[#061318] font-semibold hover:bg-[#5ee2bc] cursor-pointer"
              >
                Open {selectedMapEntity.value}
              </button>
              <button
                type="button"
                onClick={() => toggleCompare(selectedMapEntity.kind, selectedMapEntity.value)}
                className="h-7 inline-flex items-center gap-1 px-3 rounded-md border border-[rgba(165,195,205,0.22)] bg-[#0b1720] text-[#e7f0f3] hover:border-[#48d5ad]/40 cursor-pointer"
              >
                {hasInCompare(selectedMapEntity.kind, selectedMapEntity.value) ? (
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
                onClick={() => setSelectedMapEntity(null)}
                className="text-[#8ca3ae] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>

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
