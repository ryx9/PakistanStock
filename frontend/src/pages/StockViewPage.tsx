import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import type * as echarts from 'echarts';
import { Bot, Check, ChevronRight, Plus, Sparkles } from 'lucide-react';
import { api } from '../api';
import { DataTable, type TableColumn } from '../components/DataTable';
import { EChartBox } from '../components/EChartBox';
import { KpiCard } from '../components/KpiCard';
import { useAppState } from '../state/AppStateContext';
import { fmtCompactNumber, fmtCompactPKR, fmtNumber, fmtPercent, pctColorClass } from '../utils/format';

type ChartType = 'Candlestick' | 'Line' | 'Daily bars';
type OverlayName = 'SMA 20' | 'SMA 50' | 'SMA 200' | 'EMA 20' | 'Bollinger Bands';

const OVERLAY_OPTIONS: OverlayName[] = ['SMA 20', 'SMA 50', 'SMA 200', 'EMA 20', 'Bollinger Bands'];

const OHLCV_COLUMNS: TableColumn[] = [
  { key: 'date', label: 'Date' },
  { key: 'open', label: 'Open', format: 'price', align: 'right' },
  { key: 'high', label: 'High', format: 'price', align: 'right' },
  { key: 'low', label: 'Low', format: 'price', align: 'right' },
  { key: 'close', label: 'Close', format: 'price', align: 'right' },
  { key: 'volume', label: 'Volume', format: 'compact', align: 'right' },
  { key: 'daily_return_pct', label: 'Daily %', format: 'percent', align: 'right' },
  { key: 'rsi_14', label: 'RSI 14', format: 'number', align: 'right' },
  { key: 'is_anomaly', label: 'Flagged', format: 'boolean', align: 'left' },
];

const PEER_COLUMNS: TableColumn[] = [
  { key: 'symbol', label: 'Symbol', linkType: 'stock' },
  { key: 'name', label: 'Company' },
  { key: 'price', label: 'Price', format: 'price', align: 'right' },
  { key: 'period_return_pct', label: 'Return %', format: 'percent', align: 'right' },
  { key: 'market_cap', label: 'Market Cap', format: 'pkr_compact', align: 'right' },
];

export function StockViewPage() {
  const { symbol } = useParams<{ symbol?: string }>();
  const activeSymbol = (symbol || 'OGDC').toUpperCase();
  const [searchParams, setSearchParams] = useSearchParams();
  const { range, customStart, customEnd, hasInCompare, toggleCompare, addToCompare } = useAppState();

  const [chartType, setChartType] = useState<ChartType>(
    (searchParams.get('chart') as ChartType) || 'Candlestick'
  );
  const [scale, setScale] = useState<'Linear' | 'Log'>('Linear');
  const [overlays, setOverlays] = useState<OverlayName[]>(['SMA 20', 'SMA 50']);
  const [showRsi, setShowRsi] = useState(true);
  const [showMacd, setShowMacd] = useState(false);
  const [showStoch, setShowStoch] = useState(false);
  const [peerSymbol, setPeerSymbol] = useState('None');
  const [bottomTab, setBottomTab] = useState<'seasonality' | 'ohlcv' | 'ai'>('ai');

  const [aiQuestion, setAiQuestion] = useState('Summarize trend, momentum, and notable caveats.');
  const [aiResult, setAiResult] = useState<{ answer: string; disclaimer: string } | null>(null);

  const { data, isLoading, error } = useQuery({
    queryKey: [
      'stock-detail',
      activeSymbol,
      range,
      range === 'Custom' ? customStart : '',
      range === 'Custom' ? customEnd : '',
      peerSymbol,
    ],
    queryFn: () =>
      api.stockDetail(activeSymbol, {
        range,
        start: range === 'Custom' ? customStart : undefined,
        end: range === 'Custom' ? customEnd : undefined,
        peer: peerSymbol !== 'None' ? peerSymbol : undefined,
      }),
  });

  const aiMutation = useMutation({
    mutationFn: () =>
      api.analyzeStock(activeSymbol, {
        question: aiQuestion,
        range,
        start: range === 'Custom' ? customStart : undefined,
        end: range === 'Custom' ? customEnd : undefined,
      }),
    onSuccess: (res) => {
      setAiResult({ answer: res.answer, disclaimer: res.disclaimer });
    },
  });

  const toggleOverlay = (name: OverlayName) => {
    setOverlays((prev) =>
      prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name]
    );
  };

  const mainChartOption = useMemo<echarts.EChartsCoreOption>(() => {
    const bars = data?.bars || [];
    if (!bars.length) return {};

    const dates = bars.map((b) => b.date);
    const activePanels: Array<'RSI' | 'MACD' | 'Stochastic'> = [];
    if (showRsi) activePanels.push('RSI');
    if (showMacd) activePanels.push('MACD');
    if (showStoch) activePanels.push('Stochastic');

    const totalPanels = 2 + activePanels.length;
    const priceHeight = activePanels.length === 0 ? 58 : activePanels.length === 1 ? 46 : 38;
    const volHeight = 14;
    const subHeight = activePanels.length ? Math.floor((82 - priceHeight - volHeight) / activePanels.length) : 0;

    const grids: echarts.GridComponentOption[] = [];
    const xAxes: echarts.XAXisComponentOption[] = [];
    const yAxes: echarts.YAXisComponentOption[] = [];

    let topPct = 6;
    const heights = [priceHeight, volHeight, ...activePanels.map(() => subHeight)];
    heights.forEach((h, idx) => {
      grids.push({ left: 56, right: 20, top: `${topPct}%`, height: `${h}%` });
      xAxes.push({
        type: 'category',
        gridIndex: idx,
        data: dates,
        boundaryGap: true,
        axisLine: { lineStyle: { color: 'rgba(165,195,205,0.18)' } },
        axisLabel: { show: idx === totalPanels - 1, color: '#8ca3ae', fontSize: 10 },
      });
      yAxes.push({
        type: idx === 0 && scale === 'Log' ? 'log' : 'value',
        gridIndex: idx,
        scale: true,
        name: idx === 0 ? 'PKR' : idx === 1 ? 'Vol' : activePanels[idx - 2],
        nameTextStyle: { color: '#78909c', fontSize: 10 },
        splitLine: { lineStyle: { color: 'rgba(165,195,205,0.09)' } },
        axisLabel: {
          color: '#8ca3ae',
          fontSize: 10,
          formatter: idx === 1 ? (v: number) => fmtCompactNumber(v) : undefined,
        },
      });
      topPct += h + 4;
    });

    const series: echarts.SeriesOption[] = [];

    if (chartType === 'Candlestick') {
      series.push({
        name: activeSymbol,
        type: 'candlestick',
        xAxisIndex: 0,
        yAxisIndex: 0,
        data: bars.map((b) => [b.open ?? b.close, b.close, b.low ?? b.close, b.high ?? b.close]),
        itemStyle: {
          color: '#48d5ad',
          color0: '#ff7875',
          borderColor: '#48d5ad',
          borderColor0: '#ff7875',
        },
      });
    } else if (chartType === 'Daily bars') {
      series.push({
        name: 'Close',
        type: 'bar',
        xAxisIndex: 0,
        yAxisIndex: 0,
        data: bars.map((b) => b.close),
        itemStyle: { color: '#48d5ad' },
      });
    } else {
      series.push({
        name: 'Close',
        type: 'line',
        xAxisIndex: 0,
        yAxisIndex: 0,
        showSymbol: false,
        data: bars.map((b) => b.close),
        lineStyle: { color: '#48d5ad', width: 2 },
        areaStyle: { color: 'rgba(72,213,173,0.1)' },
      });
    }

    const overlaySpecs: Array<{ name: OverlayName; field: keyof typeof bars[number]; color: string }> = [
      { name: 'SMA 20', field: 'sma_20', color: '#f3c976' },
      { name: 'SMA 50', field: 'sma_50', color: '#8da4ff' },
      { name: 'SMA 200', field: 'sma_200', color: '#db9eff' },
      { name: 'EMA 20', field: 'ema_20', color: '#ff9f70' },
    ];
    for (const spec of overlaySpecs) {
      if (overlays.includes(spec.name)) {
        series.push({
          name: spec.name,
          type: 'line',
          xAxisIndex: 0,
          yAxisIndex: 0,
          showSymbol: false,
          data: bars.map((b) => b[spec.field]),
          lineStyle: { color: spec.color, width: 1.3 },
        });
      }
    }

    if (overlays.includes('Bollinger Bands')) {
      for (const [label, key] of [
        ['BB High', 'bb_high'],
        ['BB Mid', 'bb_mid'],
        ['BB Low', 'bb_low'],
      ] as const) {
        series.push({
          name: label,
          type: 'line',
          xAxisIndex: 0,
          yAxisIndex: 0,
          showSymbol: false,
          data: bars.map((b) => b[key]),
          lineStyle: { color: '#7f9b9f', width: 1, type: 'dotted' },
        });
      }
    }

    const anomalyPoints = bars
      .filter((b) => Boolean(b.is_anomaly))
      .map((b) => [b.date, b.close]);
    if (anomalyPoints.length > 0) {
      series.push({
        name: 'Flagged Bar',
        type: 'scatter',
        xAxisIndex: 0,
        yAxisIndex: 0,
        symbol: 'diamond',
        symbolSize: 8,
        data: anomalyPoints,
        itemStyle: { color: '#ff9f70' },
      });
    }

    // Volume Pane
    series.push({
      name: 'Volume',
      type: 'bar',
      xAxisIndex: 1,
      yAxisIndex: 1,
      data: bars.map((b) => ({
        value: b.volume ?? 0,
        itemStyle: {
          color: b.close >= (b.open ?? b.close) ? 'rgba(72,213,173,0.62)' : 'rgba(255,120,117,0.62)',
        },
      })),
    });
    series.push({
      name: '20d Vol Avg',
      type: 'line',
      xAxisIndex: 1,
      yAxisIndex: 1,
      showSymbol: false,
      data: bars.map((b) => b.volume_avg20),
      lineStyle: { color: '#f3c976', width: 1.2 },
    });

    let panelIdx = 2;
    if (showRsi) {
      series.push({
        name: 'RSI 14',
        type: 'line',
        xAxisIndex: panelIdx,
        yAxisIndex: panelIdx,
        showSymbol: false,
        data: bars.map((b) => b.rsi_14),
        lineStyle: { color: '#c29aff', width: 1.5 },
        markLine: {
          silent: true,
          symbol: 'none',
          lineStyle: { type: 'dashed', width: 1 },
          data: [
            { yAxis: 70, lineStyle: { color: 'rgba(255,120,117,0.65)' } },
            { yAxis: 30, lineStyle: { color: 'rgba(72,213,173,0.65)' } },
          ],
        },
      });
      panelIdx++;
    }
    if (showMacd) {
      series.push({
        name: 'MACD Hist',
        type: 'bar',
        xAxisIndex: panelIdx,
        yAxisIndex: panelIdx,
        data: bars.map((b) => ({
          value: b.macd_histogram,
          itemStyle: {
            color: (b.macd_histogram ?? 0) >= 0 ? 'rgba(72,213,173,0.55)' : 'rgba(255,120,117,0.55)',
          },
        })),
      });
      series.push({
        name: 'MACD',
        type: 'line',
        xAxisIndex: panelIdx,
        yAxisIndex: panelIdx,
        showSymbol: false,
        data: bars.map((b) => b.macd),
        lineStyle: { color: '#67baff', width: 1.4 },
      });
      series.push({
        name: 'Signal',
        type: 'line',
        xAxisIndex: panelIdx,
        yAxisIndex: panelIdx,
        showSymbol: false,
        data: bars.map((b) => b.macd_signal),
        lineStyle: { color: '#f3c976', width: 1.2 },
      });
      panelIdx++;
    }
    if (showStoch) {
      series.push({
        name: 'Stochastic',
        type: 'line',
        xAxisIndex: panelIdx,
        yAxisIndex: panelIdx,
        showSymbol: false,
        data: bars.map((b) => b.stochastic),
        lineStyle: { color: '#a89bff', width: 1.4 },
        markLine: {
          silent: true,
          symbol: 'none',
          lineStyle: { type: 'dashed', width: 1 },
          data: [
            { yAxis: 80, lineStyle: { color: 'rgba(255,120,117,0.65)' } },
            { yAxis: 20, lineStyle: { color: 'rgba(72,213,173,0.65)' } },
          ],
        },
      });
    }

    const allAxisIndices = Array.from({ length: totalPanels }, (_, i) => i);

    return {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'cross' },
        backgroundColor: '#10212b',
        borderColor: 'rgba(165,195,205,0.2)',
        textStyle: { color: '#e7f0f3', fontSize: 11 },
      },
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      legend: { top: 2, textStyle: { color: '#c7d5db', fontSize: 10 }, type: 'scroll' },
      grid: grids,
      xAxis: xAxes,
      yAxis: yAxes,
      dataZoom: [
        { type: 'inside', xAxisIndex: allAxisIndices },
        { type: 'slider', xAxisIndex: allAxisIndices, height: 18, bottom: 4, borderColor: 'transparent' },
      ],
      series,
    };
  }, [activeSymbol, chartType, data?.bars, overlays, scale, showMacd, showRsi, showStoch]);

  const peerChartOption = useMemo<echarts.EChartsCoreOption>(() => {
    const rows = data?.peer_overlay || [];
    if (!rows.length || peerSymbol === 'None') return {};
    return {
      tooltip: {
        trigger: 'axis',
        backgroundColor: '#10212b',
        borderColor: 'rgba(165,195,205,0.2)',
        textStyle: { color: '#e7f0f3', fontSize: 11 },
      },
      legend: { top: 4, textStyle: { color: '#c7d5db', fontSize: 11 } },
      grid: { left: 48, right: 20, top: 36, bottom: 26 },
      xAxis: {
        type: 'category',
        data: rows.map((r) => r.date),
        axisLabel: { color: '#8ca3ae', fontSize: 10 },
      },
      yAxis: {
        type: 'value',
        scale: true,
        axisLabel: { color: '#8ca3ae', fontSize: 10 },
        splitLine: { lineStyle: { color: 'rgba(165,195,205,0.1)' } },
      },
      series: [
        {
          name: activeSymbol,
          type: 'line',
          showSymbol: false,
          data: rows.map((r) => r[activeSymbol]),
          lineStyle: { color: '#48d5ad', width: 2 },
        },
        {
          name: peerSymbol,
          type: 'line',
          showSymbol: false,
          data: rows.map((r) => r[peerSymbol]),
          lineStyle: { color: '#8da4ff', width: 2 },
        },
      ],
    };
  }, [activeSymbol, data?.peer_overlay, peerSymbol]);

  const seasonalityOption = useMemo<echarts.EChartsCoreOption>(() => {
    const rows = data?.seasonality || [];
    if (!rows.length) return {};
    const years = Array.from(new Set(rows.map((r) => r.year))).sort((a, b) => a - b);
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const points = rows.map((r) => [
      r.month - 1,
      years.indexOf(r.year),
      r.return_pct !== null ? Number(r.return_pct.toFixed(1)) : null,
    ]);
    return {
      tooltip: {
        position: 'top',
        backgroundColor: '#10212b',
        borderColor: 'rgba(165,195,205,0.2)',
        textStyle: { color: '#e7f0f3', fontSize: 11 },
        formatter: (p: any) =>
          `${months[p.value[0]]} ${years[p.value[1]]}: <b>${p.value[2] !== null ? fmtPercent(p.value[2]) : '—'}</b>`,
      },
      grid: { left: 52, right: 20, top: 18, bottom: 48 },
      xAxis: { type: 'category', data: months, axisLabel: { color: '#b8cbd3', fontSize: 11 } },
      yAxis: {
        type: 'category',
        data: years.map(String),
        axisLabel: { color: '#b8cbd3', fontSize: 11 },
      },
      visualMap: {
        min: -15,
        max: 15,
        orient: 'horizontal',
        left: 'center',
        bottom: 4,
        textStyle: { color: '#8ca3ae', fontSize: 10 },
        inRange: { color: ['#ed7373', '#172a33', '#48d5ad'] },
      },
      series: [
        {
          type: 'heatmap',
          data: points,
          label: { show: true, fontSize: 9, color: '#eef5f7' },
        },
      ],
    };
  }, [data?.seasonality]);

  if (isLoading) {
    return (
      <div className="space-y-4 animate-pulse">
        <div className="h-10 w-64 rounded-lg bg-[#10202b]" />
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
          {Array.from({ length: 7 }).map((_, i) => (
            <div key={i} className="h-20 rounded-xl bg-[#10202b]" />
          ))}
        </div>
        <div className="h-[520px] rounded-xl bg-[#10202b]" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-6 text-sm text-rose-200">
        {error instanceof Error ? error.message : 'Failed to load stock details.'}
      </div>
    );
  }

  if (!data) return null;

  const m = data.metrics;
  const low52 = m?.range_52w_low ?? 0;
  const high52 = m?.range_52w_high ?? 0;
  const lastPrice = m?.last_price ?? 0;
  const rangePct = high52 > low52 ? Math.max(0, Math.min(100, ((lastPrice - low52) / (high52 - low52)) * 100)) : 50;

  const activePanelsCount = (showRsi ? 1 : 0) + (showMacd ? 1 : 0) + (showStoch ? 1 : 0);
  const chartHeight = 520 + activePanelsCount * 115;

  return (
    <div className="space-y-6">
      {/* Header & Breadcrumb */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-1.5 text-xs text-[#8ca3ae] mb-1">
            <Link to="/" className="hover:text-white">
              Market
            </Link>
            <ChevronRight className="w-3.5 h-3.5" />
            <Link to={`/sectors/${encodeURIComponent(data.sector)}`} className="hover:text-white">
              {data.sector}
            </Link>
            <ChevronRight className="w-3.5 h-3.5" />
            <span className="text-[#eef5f7] font-semibold">{data.symbol}</span>
          </div>
          <div className="flex flex-wrap items-baseline gap-3">
            <h1 className="text-2xl font-bold tracking-tight text-[#eef5f7]">{data.symbol}</h1>
            <span className="text-sm text-[#9cb1bb]">{data.name}</span>
          </div>
        </div>

        <button
          type="button"
          onClick={() => toggleCompare('stock', data.symbol)}
          className={`h-8 inline-flex items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition cursor-pointer ${
            hasInCompare('stock', data.symbol)
              ? 'border-[#48d5ad]/50 bg-[#48d5ad]/15 text-[#58dfb7]'
              : 'border-[rgba(165,195,205,0.2)] bg-[#0d1922] text-[#e7f0f3] hover:border-[#48d5ad]/40'
          }`}
        >
          {hasInCompare('stock', data.symbol) ? (
            <>
              <Check className="w-3.5 h-3.5" /> In Compare
            </>
          ) : (
            <>
              <Plus className="w-3.5 h-3.5" /> Add {data.symbol} to Compare
            </>
          )}
        </button>
      </div>

      {!data.has_history ? (
        <div className="rounded-xl border border-amber-400/30 bg-amber-500/10 p-6 text-sm text-amber-200">
          No daily price history is saved for {data.symbol} yet. Run the sync worker or check Data &amp; Coverage.
        </div>
      ) : (
        <>
          {/* KPI Strip */}
          {m && (
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
              <KpiCard
                label="Last Price"
                value={`PKR ${fmtNumber(m.last_price)}`}
                delta={m.daily_change_pct}
                deltaText={fmtPercent(m.daily_change_pct)}
              />
              <KpiCard
                label={`Return (${range})`}
                value={fmtPercent(m.selected_range_return_pct)}
                delta={m.selected_range_return_pct}
              />
              <KpiCard label="Market Cap" value={fmtCompactPKR(m.market_cap)} />
              <KpiCard label="P/E Ratio" value={fmtNumber(m.pe_ratio)} />
              <KpiCard label="Div Yield" value={fmtPercent(m.dividend_yield)} />
              <KpiCard
                label="Volatility (Ann.)"
                value={fmtPercent(m.volatility_pct)}
                subtext={`${m.sessions} sessions`}
              />
              <KpiCard label="30d Avg Vol" value={fmtCompactNumber(m.volume_avg_30d)} />
            </div>
          )}

          {/* 52-Week Range Position Bar */}
          {m && high52 > 0 && (
            <div className="rounded-xl border border-[rgba(165,195,205,0.14)] bg-[#0c1821] px-4 py-3">
              <div className="flex items-center justify-between text-xs mb-2">
                <span className="text-[#8ca3ae]">52-Week Price Range (latest 252 saved sessions)</span>
                <span className="font-mono-num text-[#dce8ed]">
                  PKR {fmtNumber(low52)} — <strong className="text-[#58dfb7]">PKR {fmtNumber(lastPrice)}</strong> — PKR{' '}
                  {fmtNumber(high52)}
                </span>
              </div>
              <div className="relative h-2 rounded-full bg-[#162a36]">
                <div
                  className="absolute inset-y-0 left-0 rounded-full bg-gradient-to-r from-[#ff7875]/60 via-[#8da4ff]/60 to-[#48d5ad]/80"
                  style={{ width: `${rangePct}%` }}
                />
                <div
                  className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-[#48d5ad] border-2 border-[#071017] shadow"
                  style={{ left: `${rangePct}%` }}
                />
              </div>
            </div>
          )}

          {/* Chart Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[rgba(165,195,205,0.14)] bg-[#0c1821] px-4 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-lg border border-[rgba(165,195,205,0.16)] bg-[#09141c] p-0.5">
                {(['Candlestick', 'Line', 'Daily bars'] as ChartType[]).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => {
                      setChartType(t);
                      setSearchParams(
                        (prev) => {
                          const next = new URLSearchParams(prev);
                          next.set('chart', t);
                          return next;
                        },
                        { replace: true }
                      );
                    }}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition cursor-pointer ${
                      chartType === t
                        ? 'bg-[#48d5ad] text-[#061318] font-semibold'
                        : 'text-[#9cb1bb] hover:text-white'
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>

              <div className="inline-flex rounded-lg border border-[rgba(165,195,205,0.16)] bg-[#09141c] p-0.5">
                {(['Linear', 'Log'] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setScale(s)}
                    className={`px-2 py-1 rounded-md text-[11px] font-medium cursor-pointer ${
                      scale === s ? 'bg-[#1a3342] text-white' : 'text-[#8ca3ae] hover:text-white'
                    }`}
                  >
                    {s}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-1">
                {OVERLAY_OPTIONS.map((ov) => {
                  const active = overlays.includes(ov);
                  return (
                    <button
                      key={ov}
                      type="button"
                      onClick={() => toggleOverlay(ov)}
                      className={`px-2 py-1 rounded-md border text-[11px] transition cursor-pointer ${
                        active
                          ? 'border-[#48d5ad]/45 bg-[#48d5ad]/12 text-[#7de5c7]'
                          : 'border-[rgba(165,195,205,0.14)] bg-[#09141c] text-[#8ca3ae] hover:text-white'
                      }`}
                    >
                      {ov}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center gap-3 text-[11px] text-[#c7d7de]">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showRsi}
                  onChange={(e) => setShowRsi(e.target.checked)}
                  className="accent-[#48d5ad]"
                />
                RSI (14)
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showMacd}
                  onChange={(e) => setShowMacd(e.target.checked)}
                  className="accent-[#48d5ad]"
                />
                MACD
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showStoch}
                  onChange={(e) => setShowStoch(e.target.checked)}
                  className="accent-[#48d5ad]"
                />
                Stochastic
              </label>
            </div>
          </div>

          <EChartBox
            title={`${data.symbol} · ${chartType}`}
            subtitle="Scroll to zoom, drag slider to pan, hover for OHLCV & technical values"
            option={mainChartOption}
            height={chartHeight}
            filename={`psx-${data.symbol}-chart`}
          />

          {/* Peer Overlay */}
          {data.peer_candidates && data.peer_candidates.length > 0 && (
            <div className="rounded-xl border border-[rgba(165,195,205,0.14)] bg-[#0c1821] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-[#eef5f7]">Peer Comparison Overlay</h3>
                  <p className="text-xs text-[#8ca3ae]">
                    Rebase closes to 100 against a same-sector peer over the selected window
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <select
                    value={peerSymbol}
                    onChange={(e) => setPeerSymbol(e.target.value)}
                    className="h-8 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2.5 text-xs text-[#e7f0f3]"
                  >
                    <option value="None">Select a peer…</option>
                    {data.peer_candidates.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                  {peerSymbol !== 'None' && (
                    <button
                      type="button"
                      onClick={() => addToCompare('stock', peerSymbol)}
                      className="h-8 inline-flex items-center gap-1 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#10202b] px-2.5 text-xs text-[#58dfb7] hover:border-[#48d5ad]/40 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" /> Compare {peerSymbol}
                    </button>
                  )}
                </div>
              </div>
              {peerSymbol !== 'None' && (data.peer_overlay?.length ?? 0) > 0 && (
                <EChartBox
                  option={peerChartOption}
                  height={280}
                  filename={`psx-${data.symbol}-vs-${peerSymbol}`}
                />
              )}
            </div>
          )}

          {/* Returns vs Sector & Market + Peer Leaders */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-5 rounded-xl border border-[rgba(165,195,205,0.14)] bg-[#0c1821] overflow-hidden">
              <div className="px-4 py-3 border-b border-[rgba(165,195,205,0.1)]">
                <h3 className="text-sm font-semibold text-[#eef5f7]">Returns vs Sector &amp; Market</h3>
                <p className="text-xs text-[#8ca3ae]">
                  Sector is cap-weighted; PSX reference is synthetic top-80 basket
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead>
                    <tr className="border-b border-[rgba(165,195,205,0.1)] bg-[#09141c]/70 text-[#8ca3ae]">
                      <th className="py-2 px-3 font-medium">Period</th>
                      <th className="py-2 px-3 font-medium text-right">{data.symbol}</th>
                      <th className="py-2 px-3 font-medium text-right">Sector</th>
                      <th className="py-2 px-3 font-medium text-right">PSX Top-80</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[rgba(165,195,205,0.07)]">
                    {(data.returns_comparison || []).map((row) => (
                      <tr key={row.period} className="hover:bg-white/5">
                        <td className="py-2 px-3 font-medium text-[#e7f0f3]">{row.period}</td>
                        <td className={`py-2 px-3 text-right font-mono-num ${pctColorClass(row.stock_return)}`}>
                          {fmtPercent(row.stock_return)}
                        </td>
                        <td className={`py-2 px-3 text-right font-mono-num ${pctColorClass(row.sector_return)}`}>
                          {fmtPercent(row.sector_return)}
                        </td>
                        <td className={`py-2 px-3 text-right font-mono-num ${pctColorClass(row.market_return)}`}>
                          {fmtPercent(row.market_return)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="lg:col-span-7">
              <DataTable
                title="Peer Leaders"
                subtitle={data.sector}
                rows={data.peer_leaders || []}
                columns={PEER_COLUMNS}
                defaultPageSize={10}
                filename={`psx-${data.symbol}-peers`}
              />
            </div>
          </div>

          {/* Bottom Tabbed Panel: AI Analysis / Seasonality / Daily OHLCV */}
          <div className="rounded-xl border border-[rgba(165,195,205,0.14)] bg-[#0c1821] overflow-hidden">
            <div className="flex flex-wrap items-center gap-1 px-4 pt-3 border-b border-[rgba(165,195,205,0.1)]">
              {[
                { id: 'ai', label: 'Optional AI Analysis (Groq)', icon: Sparkles },
                { id: 'seasonality', label: 'Monthly Seasonality Heatmap' },
                { id: 'ohlcv', label: 'Daily OHLCV History' },
              ].map((tab) => {
                const active = bottomTab === tab.id;
                const Icon = tab.icon;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setBottomTab(tab.id as typeof bottomTab)}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium border-b-2 transition cursor-pointer ${
                      active
                        ? 'border-[#48d5ad] text-[#66e5c0]'
                        : 'border-transparent text-[#8ca3ae] hover:text-white'
                    }`}
                  >
                    {Icon && <Icon className="w-3.5 h-3.5" />}
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <div className="p-4">
              {bottomTab === 'ai' && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-[#8ca3ae]">
                      Runs only when requested. Sends a compact summary of {data.symbol}&apos;s latest indicators and
                      your question to Groq (with automatic key rotation).
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {[
                        'Summarize trend, momentum, and notable caveats.',
                        'Compare moving average alignment (SMA 20/50/200) and RSI-14.',
                        'Assess recent realized volatility and drawdown risk.',
                      ].map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setAiQuestion(preset)}
                          className="rounded-md border border-[rgba(165,195,205,0.16)] bg-[#09141c] px-2 py-1 text-[11px] text-[#9cb1bb] hover:text-white cursor-pointer"
                        >
                          {preset.slice(0, 34)}…
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-col sm:flex-row gap-2.5">
                    <textarea
                      rows={2}
                      value={aiQuestion}
                      onChange={(e) => setAiQuestion(e.target.value)}
                      className="flex-1 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-3 py-2 text-xs text-[#eef5f7] focus:outline-none focus:border-[#48d5ad]/60"
                    />
                    <button
                      type="button"
                      disabled={aiMutation.isPending || !aiQuestion.trim()}
                      onClick={() => aiMutation.mutate()}
                      className="sm:w-44 h-10 self-end inline-flex items-center justify-center gap-2 rounded-lg bg-[#48d5ad] px-4 text-xs font-semibold text-[#061318] hover:bg-[#5ee2bc] disabled:opacity-50 cursor-pointer"
                    >
                      <Bot className="w-4 h-4" />
                      {aiMutation.isPending ? 'Analyzing…' : 'Generate Analysis'}
                    </button>
                  </div>

                  {aiMutation.isError && (
                    <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-200">
                      {aiMutation.error instanceof Error ? aiMutation.error.message : 'AI analysis failed.'}
                    </div>
                  )}

                  {aiResult && (
                    <div className="rounded-xl border border-[#48d5ad]/30 bg-[#09141c] p-4 space-y-2">
                      <div className="text-xs text-[#e7f0f3] whitespace-pre-wrap leading-relaxed">
                        {aiResult.answer}
                      </div>
                      <div className="text-[11px] text-[#78909c] pt-1 border-t border-[rgba(165,195,205,0.1)]">
                        {aiResult.disclaimer}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {bottomTab === 'seasonality' && (
                <EChartBox
                  option={seasonalityOption}
                  height={Math.max(300, (new Set((data.seasonality || []).map((r) => r.year)).size || 5) * 28)}
                  filename={`psx-${data.symbol}-seasonality`}
                />
              )}

              {bottomTab === 'ohlcv' && (
                <DataTable
                  rows={[...(data.bars || [])].reverse()}
                  columns={OHLCV_COLUMNS}
                  defaultPageSize={25}
                  filename={`psx-${data.symbol}-ohlcv`}
                />
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
