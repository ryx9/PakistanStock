import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type * as echarts from 'echarts';
import { Plus, Trash2, X } from 'lucide-react';
import { api } from '../api';
import { DataTable, type TableColumn } from '../components/DataTable';
import { EChartBox } from '../components/EChartBox';
import { useAppState } from '../state/AppStateContext';
import { useCompactLayout } from '../utils/useCompactLayout';

const SUMMARY_COLS: TableColumn[] = [
  { key: 'entity', label: 'Entity' },
  { key: 'latest_date', label: 'Latest Date' },
  { key: 'return_pct', label: 'Return %', format: 'percent', align: 'right' },
];

const PALETTE = ['#48d5ad', '#8da4ff', '#f3c976', '#ff7875', '#c29aff', '#5fd4ff', '#ff9f70', '#a3e635'];

export function ComparePage() {
  const {
    range,
    customStart,
    customEnd,
    compareTray,
    addToCompare,
    removeFromCompare,
    clearCompare,
  } = useAppState();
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
    if (data.mode === '1d') {
      const items = [...data.items].reverse();
      return {
        tooltip: {
          trigger: 'axis',
          axisPointer: { type: 'shadow' },
          backgroundColor: '#10212b',
          borderColor: 'rgba(165,195,205,0.2)',
          textStyle: { color: '#e7f0f3', fontSize: 11 },
        },
        grid: { left: isCompact ? 105 : 170, right: isCompact ? 14 : 24, top: 20, bottom: 26 },
        xAxis: {
          type: 'value',
          axisLabel: { color: '#8ca3ae', fontSize: 10, formatter: '{value}%' },
          splitLine: { lineStyle: { color: 'rgba(165,195,205,0.1)' } },
        },
        yAxis: {
          type: 'category',
          data: items.map((i) => i.entity),
          axisLabel: {
            color: '#dce8ed',
            fontSize: isCompact ? 10 : 11,
            width: isCompact ? 95 : 155,
            overflow: 'truncate',
          },
        },
        series: [
          {
            type: 'bar',
            data: items.map((i) => ({
              value: i.return_pct,
              itemStyle: { color: i.return_pct >= 0 ? '#48d5ad' : '#ff7875', borderRadius: [0, 4, 4, 0] },
            })),
          },
        ],
      };
    }

    const allDates = Array.from(
      new Set(data.series.flatMap((s) => s.points.map((p) => p.date)))
    ).sort();
    const series: echarts.SeriesOption[] = data.series.map((s, idx) => {
      const map = new Map(s.points.map((p) => [p.date, p.return_pct]));
      return {
        name: s.entity,
        type: 'line',
        showSymbol: false,
        connectNulls: true,
        data: allDates.map((d) => map.get(d) ?? null),
        lineStyle: { color: PALETTE[idx % PALETTE.length], width: 2 },
      };
    });

    return {
      tooltip: {
        trigger: 'axis',
        backgroundColor: '#10212b',
        borderColor: 'rgba(165,195,205,0.2)',
        textStyle: { color: '#e7f0f3', fontSize: 11 },
      },
      legend: { top: 4, textStyle: { color: '#c7d5db', fontSize: 11 }, type: 'scroll' },
      grid: { left: 52, right: 20, top: 40, bottom: 38 },
      xAxis: {
        type: 'category',
        data: allDates,
        axisLabel: { color: '#8ca3ae', fontSize: 10 },
      },
      yAxis: {
        type: 'value',
        axisLabel: { color: '#8ca3ae', fontSize: 10, formatter: '{value}%' },
        splitLine: { lineStyle: { color: 'rgba(165,195,205,0.1)' } },
      },
      dataZoom: [
        { type: 'inside' },
        { type: 'slider', height: 18, bottom: 4, borderColor: 'transparent' },
      ],
      series,
    };
  }, [data, isCompact]);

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
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-[#eef5f7]">Compare</h1>
            {isFetching && data && (
              <span className="rounded-full border border-[#48d5ad]/30 bg-[#48d5ad]/10 px-2 py-0.5 text-[10px] font-medium text-[#66e5c0]">
                Updating…
              </span>
            )}
          </div>
          <p className="text-xs text-[#8ca3ae] mt-0.5">
            Compare stocks and synthetic sector indices side by side from a 0% baseline
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="inline-flex rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#0d1922] p-0.5">
            {(['equal', 'cap'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setWeighting(mode)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer ${
                  weighting === mode
                    ? 'bg-[#48d5ad] text-[#061318] font-semibold'
                    : 'text-[#9cb1bb] hover:text-white'
                }`}
              >
                Sector: {mode === 'equal' ? 'Equal' : 'Cap'}
              </button>
            ))}
          </div>

          <select
            value={pickerValue}
            onChange={(e) => setPickerValue(e.target.value)}
            className="h-8 max-w-[240px] rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#0d1922] px-2.5 text-xs text-[#e7f0f3]"
          >
            <option value="">Pick stock or sector to add…</option>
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
            className="h-8 inline-flex items-center gap-1 rounded-lg bg-[#48d5ad] px-3 text-xs font-semibold text-[#061318] hover:bg-[#5ee2bc] disabled:opacity-40 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> Add
          </button>
        </div>
      </div>

      {/* Active Tray Chips */}
      {compareTray.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[rgba(165,195,205,0.14)] bg-[#0c1821] px-3.5 py-2.5">
          {compareTray.map((item) => (
            <span
              key={item.token}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#10212b] px-2.5 py-1 text-xs"
            >
              <span
                className={`text-[10px] font-semibold uppercase ${
                  item.kind === 'stock' ? 'text-[#58dfb7]' : 'text-[#9eb8ff]'
                }`}
              >
                {item.kind}
              </span>
              <Link
                to={
                  item.kind === 'stock'
                    ? `/stocks/${encodeURIComponent(item.value)}`
                    : `/sectors/${encodeURIComponent(item.value)}`
                }
                className="font-medium text-[#e7f0f3] hover:underline"
              >
                {item.value}
              </Link>
              <button
                type="button"
                onClick={() => removeFromCompare(item.token)}
                className="text-[#78909c] hover:text-[#ff7875] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </span>
          ))}
          <button
            type="button"
            onClick={clearCompare}
            className="ml-auto inline-flex items-center gap-1 text-xs text-[#ff7875] hover:underline cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" /> Clear all
          </button>
        </div>
      )}

      {compareTray.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[rgba(165,195,205,0.2)] bg-[#0c1821]/60 p-10 text-center text-sm text-[#8ca3ae]">
          The Compare tray is empty. Use the picker above or click <strong className="text-[#58dfb7]">+</strong> on
          any stock, sector, map tile, or table row across the app.
        </div>
      ) : isLoading && !data ? (
        <div className="h-[440px] rounded-xl bg-[#10202b] animate-pulse" />
      ) : error && !data ? (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-6 text-sm text-rose-200">
          {error instanceof Error ? error.message : 'Comparison failed.'}
        </div>
      ) : data && ((data.mode === '1d' && data.items.length > 0) || (data.mode === 'series' && data.series.length > 0)) ? (
        <>
          <EChartBox
            title={
              data.mode === '1d'
                ? 'Selected-Session Snapshot Comparison (1D)'
                : 'Relative Return Comparison · 0% Baseline'
            }
            subtitle={`Window: ${data.range_start} → ${data.range_end}`}
            height={data.mode === '1d' ? Math.max(300, data.items.length * 46) : 450}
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
        <div className="rounded-xl border border-amber-400/30 bg-amber-500/10 p-6 text-sm text-amber-200">
          The selected symbols or sectors have no historical prices in this range.
        </div>
      )}
    </div>
  );
}
