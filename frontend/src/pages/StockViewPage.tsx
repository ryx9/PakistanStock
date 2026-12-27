import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type * as echarts from 'echarts';
import { AlertTriangle, ArrowLeft, Check, ChevronRight, MessageSquare, Plus } from 'lucide-react';
import { api } from '../api';
import { AiAnalystPanel } from '../components/AiAnalystPanel';
import { DataTable, type TableColumn } from '../components/DataTable';
import { EChartBox } from '../components/EChartBox';
import { KpiCard } from '../components/KpiCard';
import { useAppState } from '../state/AppStateContext';
import { useTheme } from '../state/ThemeContext';
import { fmtCompactNumber, fmtCompactPKR, fmtNumber, fmtPercent, pctColorClass } from '../utils/format';
import { chartTooltipStyle, hexAlpha } from '../utils/themeChart';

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
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { range, customStart, customEnd, hasInCompare, toggleCompare, addToCompare } = useAppState();
  const { palette } = useTheme();

  const [chartType, setChartType] = useState<ChartType>((searchParams.get('chart') as ChartType) || 'Candlestick');
  const [scale, setScale] = useState<'Linear' | 'Log'>('Linear');
  const [overlays, setOverlays] = useState<OverlayName[]>(['SMA 20', 'SMA 50']);
  const [showRsi, setShowRsi] = useState(true);
  const [showMacd, setShowMacd] = useState(false);
  const [showStoch, setShowStoch] = useState(false);
  const [peerSymbol, setPeerSymbol] = useState('None');
  const [bottomTab, setBottomTab] = useState<'seasonality' | 'ohlcv' | 'ai'>('ai');

  const { data, isLoading, isFetching, error } = useQuery({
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

  const toggleOverlay = (name: OverlayName) => {
    setOverlays((prev) => (prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name]));
  };

  const mainChartOption = useMemo<echarts.EChartsCoreOption>(() => {
    const bars = data?.bars || [];
    if (!bars.length) return {};

    const mutedCol = hexAlpha(palette.ink, 0.68);
    const gridCol = hexAlpha(palette.ink, 0.12);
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
        axisLine: { lineStyle: { color: gridCol } },
        axisLabel: { show: idx === totalPanels - 1, color: mutedCol, fontSize: 10 },
      });
      yAxes.push({
        type: idx === 0 && scale === 'Log' ? 'log' : 'value',
        gridIndex: idx,
        scale: true,
        name: idx === 0 ? 'PKR' : idx === 1 ? 'Vol' : activePanels[idx - 2],
        nameTextStyle: { color: mutedCol, fontSize: 10 },
        splitLine: { lineStyle: { color: gridCol } },
        axisLabel: {
          color: mutedCol,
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
          color: palette.gain,
          color0: palette.loss,
          borderColor: palette.gain,
          borderColor0: palette.loss,
        },
      });
    } else if (chartType === 'Daily bars') {
      series.push({
        name: 'Close',
        type: 'bar',
        xAxisIndex: 0,
        yAxisIndex: 0,
        data: bars.map((b) => b.close),
        itemStyle: { color: hexAlpha(palette.ink, 0.72) },
      });
    } else {
      series.push({
        name: 'Close',
        type: 'line',
        xAxisIndex: 0,
        yAxisIndex: 0,
        showSymbol: false,
        data: bars.map((b) => b.close),
        lineStyle: { color: palette.ink, width: 1.75 },
        areaStyle: { color: hexAlpha(palette.ink, 0.06) },
      });
    }

    const overlaySpecs: Array<{ name: OverlayName; field: keyof typeof bars[number]; opacity: number; dash: 'solid' | 'dashed' | 'dotted' }> = [
      { name: 'SMA 20', field: 'sma_20', opacity: 0.9, dash: 'dashed' },
      { name: 'SMA 50', field: 'sma_50', opacity: 0.65, dash: 'solid' },
      { name: 'SMA 200', field: 'sma_200', opacity: 0.45, dash: 'solid' },
      { name: 'EMA 20', field: 'ema_20', opacity: 0.55, dash: 'dotted' },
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
          lineStyle: { color: hexAlpha(palette.ink, spec.opacity), width: 1.25, type: spec.dash },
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
          lineStyle: { color: hexAlpha(palette.ink, 0.35), width: 1, type: 'dotted' },
        });
      }
    }

    const anomalyPoints = bars.filter((b) => Boolean(b.is_anomaly)).map((b) => [b.date, b.close]);
    if (anomalyPoints.length > 0) {
      series.push({
        name: 'Flagged Bar',
        type: 'scatter',
        xAxisIndex: 0,
        yAxisIndex: 0,
        symbol: 'diamond',
        symbolSize: 7,
        data: anomalyPoints,
        itemStyle: { color: palette.ink },
      });
    }

    series.push({
      name: 'Volume',
      type: 'bar',
      xAxisIndex: 1,
      yAxisIndex: 1,
      data: bars.map((b) => ({
        value: b.volume ?? 0,
        itemStyle: {
          color: hexAlpha(b.close >= (b.open ?? b.close) ? palette.gain : palette.loss, 0.55),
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
      lineStyle: { color: palette.ink, width: 1.1, type: 'dashed' },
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
        lineStyle: { color: palette.ink, width: 1.4 },
        markLine: {
          silent: true,
          symbol: 'none',
          lineStyle: { type: 'dashed', width: 1, color: hexAlpha(palette.ink, 0.35) },
          data: [{ yAxis: 70 }, { yAxis: 30 }],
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
          itemStyle: { color: hexAlpha((b.macd_histogram ?? 0) >= 0 ? palette.gain : palette.loss, 0.55) },
        })),
      });
      series.push({
        name: 'MACD',
        type: 'line',
        xAxisIndex: panelIdx,
        yAxisIndex: panelIdx,
        showSymbol: false,
        data: bars.map((b) => b.macd),
        lineStyle: { color: palette.ink, width: 1.3 },
      });
      series.push({
        name: 'Signal',
        type: 'line',
        xAxisIndex: panelIdx,
        yAxisIndex: panelIdx,
        showSymbol: false,
        data: bars.map((b) => b.macd_signal),
        lineStyle: { color: hexAlpha(palette.ink, 0.55), width: 1.1, type: 'dashed' },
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
        lineStyle: { color: palette.ink, width: 1.3 },
        markLine: {
          silent: true,
          symbol: 'none',
          lineStyle: { type: 'dashed', width: 1, color: hexAlpha(palette.ink, 0.35) },
          data: [{ yAxis: 80 }, { yAxis: 20 }],
        },
      });
    }

    const allAxisIndices = Array.from({ length: totalPanels }, (_, i) => i);

    return {
      tooltip: { trigger: 'axis', axisPointer: { type: 'cross' }, ...chartTooltipStyle(palette) },
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      legend: { top: 2, textStyle: { color: palette.ink, fontSize: 10 }, type: 'scroll' },
      grid: grids,
      xAxis: xAxes,
      yAxis: yAxes,
      dataZoom: [
        { type: 'inside', xAxisIndex: allAxisIndices },
        { type: 'slider', xAxisIndex: allAxisIndices, height: 18, bottom: 4, borderColor: gridCol, textStyle: { color: mutedCol } },
      ],
      series,
    };
  }, [activeSymbol, chartType, data?.bars, overlays, scale, showMacd, showRsi, showStoch, palette]);

  const peerChartOption = useMemo<echarts.EChartsCoreOption>(() => {
    const rows = data?.peer_overlay || [];
    if (!rows.length || peerSymbol === 'None') return {};
    const mutedCol = hexAlpha(palette.ink, 0.68);
    const gridCol = hexAlpha(palette.ink, 0.12);
    return {
      tooltip: { trigger: 'axis', ...chartTooltipStyle(palette) },
      legend: { top: 2, textStyle: { color: palette.ink, fontSize: 11 } },
      grid: { left: 48, right: 20, top: 32, bottom: 24 },
      xAxis: { type: 'category', data: rows.map((r) => r.date), axisLabel: { color: mutedCol, fontSize: 10 } },
      yAxis: { type: 'value', scale: true, axisLabel: { color: mutedCol, fontSize: 10 }, splitLine: { lineStyle: { color: gridCol } } },
      series: [
        { name: activeSymbol, type: 'line', showSymbol: false, data: rows.map((r) => r[activeSymbol]), lineStyle: { color: palette.ink, width: 1.75 } },
        { name: peerSymbol, type: 'line', showSymbol: false, data: rows.map((r) => r[peerSymbol]), lineStyle: { color: hexAlpha(palette.ink, 0.55), width: 1.5, type: 'dashed' } },
      ],
    };
  }, [activeSymbol, data?.peer_overlay, peerSymbol, palette]);

  const seasonalityOption = useMemo<echarts.EChartsCoreOption>(() => {
    const rows = data?.seasonality || [];
    if (!rows.length) return {};
    const mutedCol = hexAlpha(palette.ink, 0.68);
    const years = Array.from(new Set(rows.map((r) => r.year))).sort((a, b) => a - b);
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const points = rows.map((r) => [r.month - 1, years.indexOf(r.year), r.return_pct !== null ? Number(r.return_pct.toFixed(1)) : null]);
    return {
      tooltip: {
        position: 'top',
        ...chartTooltipStyle(palette),
        formatter: (p: any) =>
          `${months[p.value[0]]} ${years[p.value[1]]}: <b>${p.value[2] !== null ? fmtPercent(p.value[2]) : '—'}</b>`,
      },
      grid: { left: 52, right: 20, top: 14, bottom: 48 },
      xAxis: { type: 'category', data: months, axisLabel: { color: palette.ink, fontSize: 11 } },
      yAxis: { type: 'category', data: years.map(String), axisLabel: { color: palette.ink, fontSize: 11 } },
      visualMap: {
        min: -15,
        max: 15,
        orient: 'horizontal',
        left: 'center',
        bottom: 4,
        textStyle: { color: mutedCol, fontSize: 10 },
        inRange: { color: [palette.loss, palette.bg, palette.gain] },
      },
      series: [{ type: 'heatmap', data: points, label: { show: true, fontSize: 9, color: palette.ink } }],
    };
  }, [data?.seasonality, palette]);

  if (isLoading && !data) {
    return (
      <div className="space-y-4">
        <div className="h-20 terminal-panel animate-pulse" />
        <div className="h-[480px] terminal-panel animate-pulse" />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="terminal-panel p-4 flex items-center gap-2 text-[14px]">
        <AlertTriangle className="w-4 h-4 shrink-0" />
        <span>{error instanceof Error ? error.message : 'Failed to load stock details.'}</span>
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
  const chartHeight = 480 + activePanelsCount * 110;

  return (
    <div className="space-y-5">
      {/* Explicit Back Link & Breadcrumb + Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--border)]">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/'))}
            className="terminal-btn h-8 px-2.5 text-[13px] inline-flex items-center gap-1.5"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Back
          </button>
          <div className="flex items-center gap-1.5 text-[13px] text-[var(--ink-muted)]">
            <Link to={`/sectors/${encodeURIComponent(data.sector)}`} className="terminal-link">
              {data.sector}
            </Link>
            <ChevronRight className="w-3.5 h-3.5" />
            <span className="text-[var(--ink)] font-semibold">{data.symbol}</span>
            <span className="hidden sm:inline">· {data.name}</span>
            {isFetching && <span className="ml-2 text-[12px]">Updating…</span>}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Link
            to={`/trading?symbol=${encodeURIComponent(data.symbol)}&mode=paper`}
            className="terminal-btn-primary h-8 px-3 text-[13px] inline-flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" /> Trade {data.symbol}
          </Link>
          <button
            type="button"
            onClick={() => toggleCompare('stock', data.symbol)}
            className="terminal-btn h-8 px-2.5 text-[13px] inline-flex items-center gap-1.5"
          >
            {hasInCompare('stock', data.symbol) ? (
              <>
                <Check className="w-3.5 h-3.5" /> In Compare
              </>
            ) : (
              <>
                <Plus className="w-3.5 h-3.5" /> Compare
              </>
            )}
          </button>
        </div>
      </div>

      {!data.has_history ? (
        <div className="terminal-panel p-4 flex items-center gap-2 text-[13px]">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>No daily price history is saved for {data.symbol} yet. Run sync or check Data &amp; Coverage.</span>
        </div>
      ) : (
        <>
          {m && (
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 border border-[var(--border)] rounded overflow-hidden">
              <div className="border-r border-b lg:border-b-0 border-[var(--border)]">
                <KpiCard flat label="Last Price" value={`PKR ${fmtNumber(m.last_price)}`} delta={m.daily_change_pct} deltaText={fmtPercent(m.daily_change_pct)} />
              </div>
              <div className="sm:border-r border-b lg:border-b-0 border-[var(--border)]">
                <KpiCard flat label={`Return (${range})`} value={fmtPercent(m.selected_range_return_pct)} delta={m.selected_range_return_pct} />
              </div>
              <div className="border-r border-b lg:border-b-0 border-[var(--border)]">
                <KpiCard flat label="Market Cap" value={fmtCompactPKR(m.market_cap)} />
              </div>
              <div className="lg:border-r border-b lg:border-b-0 border-[var(--border)]">
                <KpiCard flat label="P/E Ratio" value={fmtNumber(m.pe_ratio)} />
              </div>
              <div className="border-r border-b sm:border-b-0 border-[var(--border)]">
                <KpiCard flat label="Div Yield" value={fmtPercent(m.dividend_yield)} />
              </div>
              <div className="sm:border-r border-b sm:border-b-0 border-[var(--border)]">
                <KpiCard flat label="Volatility (Ann.)" value={fmtPercent(m.volatility_pct)} subtext={`${m.sessions} sessions`} />
              </div>
              <div className="col-span-2 sm:col-span-1">
                <KpiCard flat label="30d Avg Vol" value={fmtCompactNumber(m.volume_avg_30d)} />
              </div>
            </div>
          )}

          {m && high52 > 0 && (
            <div className="terminal-panel px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] mb-2">
                <span className="text-[var(--ink-muted)]">52-Week Range (latest 252 sessions)</span>
                <span className="tabular-nums">
                  PKR {fmtNumber(low52)} — <strong>PKR {fmtNumber(lastPrice)}</strong> — PKR {fmtNumber(high52)}
                </span>
              </div>
              <div className="relative h-1.5 bg-[var(--border)]">
                <div className="absolute inset-y-0 left-0 bg-[var(--ink)] opacity-40" style={{ width: `${rangePct}%` }} />
                <div
                  className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2.5 h-3.5 bg-[var(--ink)] border border-[var(--bg)]"
                  style={{ left: `${rangePct}%` }}
                />
              </div>
            </div>
          )}

          {/* Chart Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 text-[12px]">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex border border-[var(--border)] rounded overflow-hidden">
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
                    className={`px-2.5 h-7 cursor-pointer ${
                      chartType === t ? 'bg-[var(--ink)] text-[var(--bg)] font-medium' : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>

              <div className="inline-flex border border-[var(--border)] rounded overflow-hidden">
                {(['Linear', 'Log'] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setScale(s)}
                    className={`px-2 h-7 cursor-pointer ${
                      scale === s ? 'bg-[var(--ink)] text-[var(--bg)] font-medium' : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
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
                      className={`px-2 h-7 rounded border cursor-pointer ${
                        active ? 'border-[var(--ink)] text-[var(--ink)] font-medium' : 'border-[var(--border)] text-[var(--ink-muted)] hover:text-[var(--ink)]'
                      }`}
                    >
                      {ov}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center gap-3">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={showRsi} onChange={(e) => setShowRsi(e.target.checked)} className="accent-[var(--ink)]" />
                RSI (14)
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={showMacd} onChange={(e) => setShowMacd(e.target.checked)} className="accent-[var(--ink)]" />
                MACD
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={showStoch} onChange={(e) => setShowStoch(e.target.checked)} className="accent-[var(--ink)]" />
                Stochastic
              </label>
            </div>
          </div>

          <EChartBox
            title={`${data.symbol} · ${chartType}`}
            subtitle="Scroll to zoom, drag slider to pan"
            option={mainChartOption}
            height={chartHeight}
            filename={`psx-${data.symbol}-chart`}
          />

          {data.peer_candidates && data.peer_candidates.length > 0 && (
            <div className="terminal-panel p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-[14px] font-semibold">Peer Comparison Overlay</h3>
                  <p className="text-[12px] text-[var(--ink-muted)]">Solid: {data.symbol}, dashed: peer (rebased to 100)</p>
                </div>
                <div className="flex items-center gap-2">
                  <select value={peerSymbol} onChange={(e) => setPeerSymbol(e.target.value)} className="terminal-input h-8 px-2 text-[13px]">
                    <option value="None">Select a peer…</option>
                    {data.peer_candidates.map((p) => (
                      <option key={p} value={p}>{p}</option>
                    ))}
                  </select>
                  {peerSymbol !== 'None' && (
                    <button type="button" onClick={() => addToCompare('stock', peerSymbol)} className="terminal-btn h-8 px-2.5 text-[12px] inline-flex items-center gap-1">
                      <Plus className="w-3.5 h-3.5" /> Compare {peerSymbol}
                    </button>
                  )}
                </div>
              </div>
              {peerSymbol !== 'None' && (data.peer_overlay?.length ?? 0) > 0 && (
                <EChartBox option={peerChartOption} height={280} filename={`psx-${data.symbol}-vs-${peerSymbol}`} />
              )}
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-5 terminal-panel overflow-hidden">
              <div className="px-3 py-2.5 border-b border-[var(--border)]">
                <h3 className="text-[13px] font-semibold">Returns vs Sector &amp; Market</h3>
                <p className="text-[11px] text-[var(--ink-muted)]">Sector cap-weighted; PSX ref is synthetic top-80</p>
              </div>
              <div className="overflow-x-auto">
                <table className="terminal-table">
                  <thead>
                    <tr>
                      <th className="sticky-col text-left">Period</th>
                      <th className="text-right">{data.symbol}</th>
                      <th className="text-right">Sector</th>
                      <th className="text-right">PSX Top-80</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(data.returns_comparison || []).map((row) => (
                      <tr key={row.period}>
                        <td className="sticky-col font-medium">{row.period}</td>
                        <td className={`text-right tabular-nums ${pctColorClass(row.stock_return)}`}>{fmtPercent(row.stock_return)}</td>
                        <td className={`text-right tabular-nums ${pctColorClass(row.sector_return)}`}>{fmtPercent(row.sector_return)}</td>
                        <td className={`text-right tabular-nums ${pctColorClass(row.market_return)}`}>{fmtPercent(row.market_return)}</td>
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

          <div className="terminal-panel overflow-hidden">
            <div className="flex flex-wrap items-center gap-1 px-3 border-b border-[var(--border)]">
              {[
                { id: 'ai', label: 'Optional AI Analysis', icon: MessageSquare },
                { id: 'seasonality', label: 'Monthly Seasonality' },
                { id: 'ohlcv', label: 'Daily OHLCV History' },
              ].map((tab) => {
                const active = bottomTab === tab.id;
                const Icon = tab.icon;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setBottomTab(tab.id as typeof bottomTab)}
                    className={`inline-flex items-center gap-1.5 px-3 h-10 text-[13px] border-b-2 cursor-pointer ${
                      active ? 'border-[var(--ink)] text-[var(--ink)] font-semibold' : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    {Icon && <Icon className="w-3.5 h-3.5" />}
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <div className="p-4">
              {bottomTab === 'ai' && <AiAnalystPanel scope="stock" symbol={data.symbol} />}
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
