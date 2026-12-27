import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type * as echarts from 'echarts';
import { AlertTriangle, Plus, Trash2, X } from 'lucide-react';
import { api } from '../api';
import { DataTable, type TableColumn } from '../components/DataTable';
import { EChartBox } from '../components/EChartBox';
import { useAppState } from '../state/AppStateContext';
import { useTheme } from '../state/ThemeContext';
import { chartTooltipStyle, hexAlpha } from '../utils/themeChart';
import { useCompactLayout } from '../utils/useCompactLayout';

const SUMMARY_COLS: TableColumn[] = [
  { key: 'entity', label: 'Entity' },
  { key: 'latest_date', label: 'Latest Date' },
  { key: 'return_pct', label: 'Return %', format: 'percent', align: 'right' },
];

const LINE_STYLES: Array<{ opacity: number; dash: 'solid' | 'dashed' | 'dotted'; width: number }> = [
  { opacity: 1.0, dash: 'solid', width: 2 },
  { opacity: 0.72, dash: 'dashed', width: 1.75 },
  { opacity: 0.55, dash: 'dotted', width: 1.75 },
  { opacity: 0.85, dash: 'solid', width: 1.25 },
  { opacity: 0.45, dash: 'dashed', width: 1.5 },
  { opacity: 0.35, dash: 'solid', width: 1.5 },
];

export function ComparePage() {
  const { range, customStart, customEnd, compareTray, addToCompare, removeFromCompare, clearCompare } = useAppState();
  const { palette } = useTheme();
  const isCompact = useCompactLayout();

  const [weighting, setWeighting] = useState<'equal' | 'cap'>('equal');
  const [pickerValue, setPickerValue] = useState('');

  const entityTokens = useMemo(() => compareTray.map((i) => i.token), [compareTray]);

  const { data, isLoading, isFetching, error } = useQuery({
    queryKey: [
      'compare',
      entityTokens.join(','),
      range,
      range === 'Custom' ? customStart : '',
      range === 'Custom' ? customEnd : '',
      weighting,
    ],
    queryFn: () =>
      api.compare({
        entities: entityTokens,
        range,
        start: range === 'Custom' ? customStart : undefined,
        end: range === 'Custom' ? customEnd : undefined,
        weighting,
      }),
  });

  const chartOption = useMemo<echarts.EChartsCoreOption>(() => {
    if (!data) return {};
    const mutedCol = hexAlpha(palette.ink, 0.68);
    const gridCol = hexAlpha(palette.ink, 0.12);

    if (data.mode === '1d') {
      const items = [...data.items].reverse();
      return {
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, ...chartTooltipStyle(palette) },
        grid: { left: isCompact ? 105 : 170, right: isCompact ? 14 : 24, top: 16, bottom: 26 },
        xAxis: {
          type: 'value',
          axisLabel: { color: mutedCol, fontSize: 10, formatter: '{value}%' },
          splitLine: { lineStyle: { color: gridCol } },
        },
        yAxis: {
          type: 'category',
          data: items.map((i) => i.entity),
          axisLabel: {
            color: palette.ink,
            fontSize: isCompact ? 10 : 11,
            width: isCompact ? 95 : 155,
            overflow: 'truncate',
          },
          axisLine: { lineStyle: { color: gridCol } },
        },
        series: [
          {
            type: 'bar',
            data: items.map((i) => ({
              value: i.return_pct,
              itemStyle: { color: i.return_pct >= 0 ? palette.gain : palette.loss },
            })),
          },
        ],
      };
    }

    const allDates = Array.from(new Set(data.series.flatMap((s) => s.points.map((p) => p.date)))).sort();
    const series: echarts.SeriesOption[] = data.series.map((s, idx) => {
      const map = new Map(s.points.map((p) => [p.date, p.return_pct]));
      const style = LINE_STYLES[idx % LINE_STYLES.length];
      return {
        name: s.entity,
        type: 'line',
        showSymbol: false,
        connectNulls: true,
        data: allDates.map((d) => map.get(d) ?? null),
        lineStyle: { color: hexAlpha(palette.ink, style.opacity), width: style.width, type: style.dash },
        itemStyle: { color: hexAlpha(palette.ink, style.opacity) },
        endLabel: {
          show: data.series.length <= 6,
          formatter: '{a}',
          color: palette.ink,
          fontSize: 10,
        },
      };
    });

    return {
      tooltip: { trigger: 'axis', ...chartTooltipStyle(palette) },
      legend: { top: 2, textStyle: { color: palette.ink, fontSize: 11 }, type: 'scroll' },
      grid: { left: 52, right: data.series.length <= 6 ? 78 : 20, top: 36, bottom: 38 },
      xAxis: {
        type: 'category',
        data: allDates,
        axisLabel: { color: mutedCol, fontSize: 10 },
        axisLine: { lineStyle: { color: gridCol } },
      },
      yAxis: {
        type: 'value',
        axisLabel: { color: mutedCol, fontSize: 10, formatter: '{value}%' },
        splitLine: { lineStyle: { color: gridCol } },
      },
      dataZoom: [
        { type: 'inside' },
        { type: 'slider', height: 18, bottom: 4, borderColor: gridCol, textStyle: { color: mutedCol } },
      ],
      series,
    };
  }, [data, isCompact, palette]);

  const handleAddToken = () => {
    const idx = pickerValue.indexOf(':');
    if (idx <= 0) return;
    const kind = pickerValue.slice(0, idx) as 'stock' | 'sector';
    const value = pickerValue.slice(idx + 1);
    if ((kind === 'stock' || kind === 'sector') && value) {
      addToCompare(kind, value);
      setPickerValue('');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--border)]">
        <div className="text-[13px] text-[var(--ink-muted)]">
          Compare stocks and synthetic sector indices from a 0% baseline.
          {isFetching && data && <span className="ml-2 text-[var(--ink)]">Updating…</span>}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          <div className="inline-flex border border-[var(--border)] rounded overflow-hidden">
            {(['equal', 'cap'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setWeighting(mode)}
                className={`px-2.5 h-8 text-[12px] cursor-pointer ${
                  weighting === mode
                    ? 'bg-[var(--ink)] text-[var(--bg)] font-medium'
                    : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                }`}
              >
                Sector: {mode === 'equal' ? 'Equal' : 'Cap'}
              </button>
            ))}
          </div>

          <select
            value={pickerValue}
            onChange={(e) => setPickerValue(e.target.value)}
            className="terminal-input h-8 max-w-[230px] px-2 text-[13px]"
          >
            <option value="">Pick stock or sector…</option>
            <optgroup label="Stocks">
              {(data?.available_stocks || []).map((s) => (
                <option key={`stock:${s}`} value={`stock:${s}`}>
                  Stock · {s}
                </option>
              ))}
            </optgroup>
            <optgroup label="Sectors">
              {(data?.available_sectors || []).map((s) => (
                <option key={`sector:${s}`} value={`sector:${s}`}>
                  Sector · {s}
                </option>
              ))}
            </optgroup>
          </select>

          <button
            type="button"
            disabled={!pickerValue}
            onClick={handleAddToken}
            className="terminal-btn-primary h-8 px-3 text-[13px] inline-flex items-center gap-1 disabled:opacity-40"
          >
            <Plus className="w-3.5 h-3.5" /> Add
          </button>
        </div>
      </div>

      {compareTray.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          {compareTray.map((item) => (
            <span
              key={item.token}
              className="inline-flex items-center gap-1.5 rounded border border-[var(--border)] px-2 py-1"
            >
              <span className="text-[10px] uppercase text-[var(--ink-muted)]">{item.kind}</span>
              <Link
                to={
                  item.kind === 'stock'
                    ? `/stocks/${encodeURIComponent(item.value)}`
                    : `/sectors/${encodeURIComponent(item.value)}`
                }
                className="terminal-link font-medium"
              >
                {item.value}
              </Link>
              <button
                type="button"
                onClick={() => removeFromCompare(item.token)}
                aria-label={`Remove ${item.value}`}
                className="text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </span>
          ))}
          <button
            type="button"
            onClick={clearCompare}
            className="ml-auto inline-flex items-center gap-1 text-[12px] text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" /> Clear all
          </button>
        </div>
      )}

      {compareTray.length === 0 ? (
        <div className="terminal-panel border-dashed p-10 text-center text-[13px] text-[var(--ink-muted)]">
          The Compare tray is empty. Use the picker above or click <strong className="text-[var(--ink)]">+</strong> on
          any stock, sector, map tile, or table row.
        </div>
      ) : isLoading && !data ? (
        <div className="h-[420px] terminal-panel animate-pulse" />
      ) : error && !data ? (
        <div className="terminal-panel p-4 flex items-center gap-2 text-[14px]">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error instanceof Error ? error.message : 'Comparison failed.'}</span>
        </div>
      ) : data && ((data.mode === '1d' && data.items.length > 0) || (data.mode === 'series' && data.series.length > 0)) ? (
        <>
          <EChartBox
            title={
              data.mode === '1d'
                ? 'Selected-Session Snapshot Comparison (1D)'
                : 'Relative Return Comparison · 0% Baseline'
            }
            subtitle={`Window: ${data.range_start} – ${data.range_end}`}
            height={data.mode === '1d' ? Math.max(300, data.items.length * 44) : 440}
            filename="psx-compare"
            option={chartOption}
          />
          <DataTable
            title="Comparison Summary"
            rows={data.summary}
            columns={SUMMARY_COLS}
            defaultPageSize={25}
            filename="psx-compare-summary"
          />
        </>
      ) : (
        <div className="terminal-panel p-4 flex items-center gap-2 text-[13px]">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>The selected symbols or sectors have no historical prices in this range.</span>
        </div>
      )}
    </div>
  );
}
