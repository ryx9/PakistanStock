import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type * as echarts from 'echarts';
import { AlertTriangle, Check, ChevronRight, Plus } from 'lucide-react';
import { api } from '../api';
import { DataTable, type TableColumn } from '../components/DataTable';
import { EChartBox } from '../components/EChartBox';
import { KpiCard } from '../components/KpiCard';
import { useAppState } from '../state/AppStateContext';
import { useTheme } from '../state/ThemeContext';
import { fmtCompactNumber, fmtCompactPKR, fmtNumber, fmtPercent, pctColorClass } from '../utils/format';
import { chartTooltipStyle, hexAlpha } from '../utils/themeChart';
import { useCompactLayout } from '../utils/useCompactLayout';

const SECTOR_RANKING_COLS: TableColumn[] = [
  { key: 'sector_name', label: 'Sector', linkType: 'sector' },
  { key: 'period_return_pct', label: 'Avg Return %', format: 'percent', align: 'right' },
  { key: 'market_cap', label: 'Market Cap', format: 'pkr_compact', align: 'right' },
  { key: 'advancing_share_pct', label: 'Advancing %', format: 'percent', align: 'right' },
  { key: 'avg_volume_30d', label: '30d Avg Vol', format: 'compact', align: 'right' },
  { key: 'symbols', label: 'Constituents', format: 'integer', align: 'right' },
];

const CONSTITUENT_COLS: TableColumn[] = [
  { key: 'symbol', label: 'Symbol', linkType: 'stock' },
  { key: 'name', label: 'Company' },
  { key: 'price', label: 'Price', format: 'price', align: 'right' },
  { key: 'period_return_pct', label: 'Return %', format: 'percent', align: 'right' },
  { key: 'market_cap', label: 'Market Cap', format: 'pkr_compact', align: 'right' },
  { key: 'volume_avg_30d', label: '30d Avg Vol', format: 'compact', align: 'right' },
  { key: 'pe_ratio', label: 'P/E', format: 'number', align: 'right' },
  { key: 'dividend_yield', label: 'Div Yield %', format: 'percent', align: 'right' },
  { key: '52w_high', label: '52W High', format: 'price', align: 'right' },
  { key: '52w_low', label: '52W Low', format: 'price', align: 'right' },
  { key: 'distance_from_high_pct', label: 'vs 52W High', format: 'percent', align: 'right' },
];

export function SectorsPage() {
  const { sector } = useParams<{ sector?: string }>();
  const decodedSector = sector ? decodeURIComponent(sector) : '';
  const { range, customStart, customEnd, hasInCompare, toggleCompare } = useAppState();
  const { palette } = useTheme();
  const navigate = useNavigate();
  const isCompact = useCompactLayout();

  const [weighting, setWeighting] = useState<'equal' | 'cap'>('equal');
  const [benchmark, setBenchmark] = useState('None');
  const [corrCount, setCorrCount] = useState(10);

  const listQuery = useQuery({
    queryKey: ['sectors-list', range, range === 'Custom' ? customStart : '', range === 'Custom' ? customEnd : ''],
    queryFn: () =>
      api.sectors({
        range,
        start: range === 'Custom' ? customStart : undefined,
        end: range === 'Custom' ? customEnd : undefined,
      }),
    enabled: !decodedSector,
  });

  const detailQuery = useQuery({
    queryKey: [
      'sector-detail',
      decodedSector,
      range,
      range === 'Custom' ? customStart : '',
      range === 'Custom' ? customEnd : '',
      weighting,
      benchmark,
      corrCount,
    ],
    queryFn: () =>
      api.sectorDetail(decodedSector, {
        range,
        start: range === 'Custom' ? customStart : undefined,
        end: range === 'Custom' ? customEnd : undefined,
        weighting,
        benchmark,
        corrCount,
      }),
    enabled: Boolean(decodedSector),
  });

  const d = detailQuery.data;

  const leaders = useMemo(
    () =>
      [...(d?.constituents || [])]
        .sort((a, b) => (b.period_return_pct ?? -Infinity) - (a.period_return_pct ?? -Infinity))
        .slice(0, 5),
    [d?.constituents]
  );
  const laggards = useMemo(
    () =>
      [...(d?.constituents || [])]
        .sort((a, b) => (a.period_return_pct ?? Infinity) - (b.period_return_pct ?? Infinity))
        .slice(0, 5),
    [d?.constituents]
  );

  const indexOption = useMemo<echarts.EChartsCoreOption>(() => {
    const idx = d?.index_series || [];
    const bench = d?.benchmark_series || [];
    const dates = idx.map((p) => p.date);
    const benchMap = new Map(bench.map((p) => [p.date, p.return_pct]));
    const mutedCol = hexAlpha(palette.ink, 0.68);
    const gridCol = hexAlpha(palette.ink, 0.12);
    const series: echarts.SeriesOption[] = [
      {
        name: `${decodedSector} · ${weighting === 'cap' ? 'Cap-weighted' : 'Equal-weighted'}`,
        type: 'line',
        showSymbol: false,
        data: idx.map((p) => p.return_pct),
        lineStyle: { color: palette.ink, width: 2 },
        itemStyle: { color: palette.ink },
      },
    ];
    if (bench.length && d?.benchmark_label) {
      series.push({
        name: d.benchmark_label,
        type: 'line',
        showSymbol: false,
        data: dates.map((dt) => benchMap.get(dt) ?? null),
        lineStyle: { color: hexAlpha(palette.ink, 0.55), width: 1.5, type: 'dashed' },
        itemStyle: { color: hexAlpha(palette.ink, 0.55) },
      });
    }
    return {
      tooltip: { trigger: 'axis', ...chartTooltipStyle(palette) },
      legend: { top: 2, textStyle: { color: palette.ink, fontSize: 11 } },
      grid: { left: 50, right: 16, top: 34, bottom: 26 },
      xAxis: { type: 'category', data: dates, axisLabel: { color: mutedCol, fontSize: 10 }, axisLine: { lineStyle: { color: gridCol } } },
      yAxis: {
        type: 'value',
        axisLabel: { color: mutedCol, fontSize: 10, formatter: '{value}%' },
        splitLine: { lineStyle: { color: gridCol } },
      },
      series,
    };
  }, [d, decodedSector, weighting, palette]);

  const correlationOption = useMemo<echarts.EChartsCoreOption>(() => {
    const corr = d?.correlation;
    if (!corr || !corr.symbols.length) return {};
    const points: Array<[number, number, number | null]> = [];
    corr.matrix.forEach((row, y) => {
      row.forEach((val, x) => {
        points.push([x, y, val !== null ? Number(val.toFixed(2)) : null]);
      });
    });
    const mutedCol = hexAlpha(palette.ink, 0.68);
    return {
      tooltip: {
        position: 'top',
        ...chartTooltipStyle(palette),
        formatter: (p: any) =>
          `${corr.symbols[p.value[0]]} × ${corr.symbols[p.value[1]]}<br/>Correlation: <b>${p.value[2] ?? '—'}</b>`,
      },
      grid: { left: isCompact ? 54 : 70, right: isCompact ? 12 : 20, top: 12, bottom: 54 },
      xAxis: { type: 'category', data: corr.symbols, axisLabel: { color: palette.ink, fontSize: isCompact ? 9 : 10, rotate: 45 } },
      yAxis: { type: 'category', data: corr.symbols, axisLabel: { color: palette.ink, fontSize: isCompact ? 9 : 10 } },
      visualMap: {
        min: -1,
        max: 1,
        calculable: false,
        orient: 'horizontal',
        left: 'center',
        bottom: 0,
        itemWidth: 12,
        itemHeight: 120,
        textStyle: { color: mutedCol, fontSize: 10 },
        inRange: { color: [palette.loss, palette.bg, palette.gain] },
      },
      series: [
        {
          type: 'heatmap',
          data: points,
          label: { show: corr.symbols.length <= (isCompact ? 8 : 12), fontSize: 9, color: palette.ink },
        },
      ],
    };
  }, [d?.correlation, isCompact, palette]);

  if (!decodedSector) {
    const sectors = listQuery.data?.sectors || [];
    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--border)]">
          <div className="text-[13px] text-[var(--ink-muted)]">
            Synthetic weighted sector indices, breadth, correlation, and constituents.
            {listQuery.isFetching && listQuery.data && <span className="ml-2 text-[var(--ink)]">Updating…</span>}
          </div>
          {sectors.length > 0 && (
            <select
              value=""
              onChange={(e) => {
                if (e.target.value) navigate(`/sectors/${encodeURIComponent(e.target.value)}`);
              }}
              className="terminal-input h-8 px-2.5 text-[13px]"
            >
              <option value="">Jump to sector…</option>
              {sectors.map((s) => (
                <option key={s.sector_name} value={s.sector_name}>
                  {s.sector_name} ({s.symbols})
                </option>
              ))}
            </select>
          )}
        </div>

        {listQuery.isLoading && !listQuery.data ? (
          <div className="h-96 terminal-panel animate-pulse" />
        ) : (
          <>
            {sectors.length >= 3 && (
              <div className="grid grid-cols-1 md:grid-cols-3 border border-[var(--border)] rounded overflow-hidden">
                {sectors.slice(0, 3).map((s) => (
                  <Link
                    key={s.sector_name}
                    to={`/sectors/${encodeURIComponent(s.sector_name)}`}
                    className="p-4 border-b md:border-b-0 md:border-r last:border-r-0 border-[var(--border)] hover:bg-[var(--surface-hover)] block"
                  >
                    <div className="text-[12px] text-[var(--ink-muted)] truncate">{s.sector_name}</div>
                    <div className="mt-1 flex items-baseline justify-between gap-2">
                      <span className={`text-[20px] font-semibold tabular-nums ${pctColorClass(s.period_return_pct)}`}>
                        {fmtPercent(s.period_return_pct)}
                      </span>
                      <span className="text-[12px] text-[var(--ink-muted)] tabular-nums">{s.symbols} stocks</span>
                    </div>
                  </Link>
                ))}
              </div>
            )}

            <DataTable
              title="Sector Ranking"
              rows={sectors}
              columns={SECTOR_RANKING_COLS}
              compareKind="sector"
              compareKey="sector_name"
              defaultPageSize={50}
              filename="psx-sectors-ranking"
            />
          </>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--border)]">
        <div className="flex items-center gap-1.5 text-[13px] text-[var(--ink-muted)]">
          <Link to="/" className="terminal-link">Overview</Link>
          <ChevronRight className="w-3.5 h-3.5" />
          <Link to="/sectors" className="terminal-link">Sectors</Link>
          <ChevronRight className="w-3.5 h-3.5" />
          <span className="text-[var(--ink)] font-medium">{decodedSector}</span>
          {detailQuery.isFetching && d && <span className="ml-2 text-[12px]">Updating…</span>}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {d?.available_sectors && (
            <select
              value={decodedSector}
              onChange={(e) => navigate(`/sectors/${encodeURIComponent(e.target.value)}`)}
              className="terminal-input h-8 max-w-[230px] px-2 text-[13px]"
            >
              {d.available_sectors.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => toggleCompare('sector', decodedSector)}
            className="terminal-btn h-8 px-2.5 text-[13px] inline-flex items-center gap-1.5"
          >
            {hasInCompare('sector', decodedSector) ? (
              <>
                <Check className="w-3.5 h-3.5" /> In Compare
              </>
            ) : (
              <>
                <Plus className="w-3.5 h-3.5" /> Compare Sector
              </>
            )}
          </button>
        </div>
      </div>

      {detailQuery.isLoading && !d ? (
        <div className="h-96 terminal-panel animate-pulse" />
      ) : detailQuery.error && !d ? (
        <div className="terminal-panel p-4 flex items-center gap-2 text-[14px]">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{detailQuery.error instanceof Error ? detailQuery.error.message : 'Failed to load sector.'}</span>
        </div>
      ) : d ? (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 border border-[var(--border)] rounded overflow-hidden">
            <div className="border-r border-b lg:border-b-0 border-[var(--border)]">
              <KpiCard flat label="Constituents" value={d.summary.constituents.toLocaleString()} />
            </div>
            <div className="lg:border-r border-b lg:border-b-0 border-[var(--border)]">
              <KpiCard flat label="Range Return" value={fmtPercent(d.summary.range_return_pct)} delta={d.summary.range_return_pct} />
            </div>
            <div className="border-r border-b lg:border-b-0 border-[var(--border)]">
              <KpiCard flat label="Market Cap" value={fmtCompactPKR(d.summary.market_cap_total)} />
            </div>
            <div className="lg:border-r border-b sm:border-b-0 border-[var(--border)]">
              <KpiCard flat label="Avg P/E" value={fmtNumber(d.summary.avg_pe)} />
            </div>
            <div className="border-r border-[var(--border)]">
              <KpiCard flat label="Avg Div Yield" value={fmtPercent(d.summary.avg_dividend_yield)} />
            </div>
            <KpiCard
              flat
              label="Advancing"
              value={fmtPercent(d.summary.advancing_share_pct, 1)}
              subtext={`+${d.summary.advances} / -${d.summary.declines}`}
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-7">
              <EChartBox
                title="Synthetic Sector Index"
                subtitle="Uses current sector membership; cap weights use latest snapshot"
                height={380}
                filename={`psx-sector-${decodedSector}`}
                option={indexOption}
                headerRight={
                  <div className="flex items-center gap-2 text-[12px]">
                    <div className="inline-flex border border-[var(--border)] rounded overflow-hidden">
                      {(['equal', 'cap'] as const).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => setWeighting(mode)}
                          className={`px-2 h-7 cursor-pointer ${
                            weighting === mode ? 'bg-[var(--ink)] text-[var(--bg)] font-medium' : 'text-[var(--ink-muted)]'
                          }`}
                        >
                          {mode === 'equal' ? 'Equal' : 'Cap'}
                        </button>
                      ))}
                    </div>
                    <select value={benchmark} onChange={(e) => setBenchmark(e.target.value)} className="terminal-input h-7 max-w-[150px] px-2">
                      <option value="None">No benchmark</option>
                      <option value="Synthetic market">Synthetic market</option>
                      {d.available_sectors
                        .filter((name) => name !== decodedSector)
                        .map((name) => (
                          <option key={name} value={name}>{name}</option>
                        ))}
                    </select>
                  </div>
                }
              />
            </div>

            <div className="lg:col-span-5">
              <EChartBox
                title="Constituent Correlation"
                subtitle="1-year daily return correlation across largest constituents"
                height={380}
                filename={`psx-sector-corr-${decodedSector}`}
                option={correlationOption}
                headerRight={
                  <select value={corrCount} onChange={(e) => setCorrCount(Number(e.target.value))} className="terminal-input h-7 px-2 text-[12px]">
                    {[10, 20, 50].map((n) => (
                      <option key={n} value={n}>Top {n}</option>
                    ))}
                  </select>
                }
              />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 border border-[var(--border)] rounded overflow-hidden">
            <div className="border-r border-b sm:border-b-0 border-[var(--border)]">
              <KpiCard flat label="Above 50D MA" value={`${d.breadth.above50} / ${d.breadth.total_with_history}`} />
            </div>
            <div className="sm:border-r border-b sm:border-b-0 border-[var(--border)]">
              <KpiCard flat label="Above 200D MA" value={`${d.breadth.above200} / ${d.breadth.total_with_history}`} />
            </div>
            <div className="border-r border-b sm:border-b-0 border-[var(--border)]">
              <KpiCard flat label="Near 52W Highs" value={d.breadth.near_high.toLocaleString()} />
            </div>
            <div className="sm:border-r border-b sm:border-b-0 border-[var(--border)]">
              <KpiCard flat label="Near 52W Lows" value={d.breadth.near_low.toLocaleString()} />
            </div>
            <div className="col-span-2 sm:col-span-1">
              <KpiCard flat label="30d Avg Vol" value={`${fmtCompactNumber(d.summary.avg_volume_30d)} sh`} />
            </div>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <DataTable
              title="Sector Leaders"
              rows={leaders}
              columns={CONSTITUENT_COLS.slice(0, 6)}
              defaultPageSize={10}
              filename={`psx-${decodedSector}-leaders`}
            />
            <DataTable
              title="Sector Laggards"
              rows={laggards}
              columns={CONSTITUENT_COLS.slice(0, 6)}
              defaultPageSize={10}
              filename={`psx-${decodedSector}-laggards`}
            />
          </div>

          <DataTable
            title="All Sector Constituents"
            rows={d.constituents}
            columns={CONSTITUENT_COLS}
            defaultPageSize={25}
            filename={`psx-${decodedSector}-constituents`}
          />
        </>
      ) : null}
    </div>
  );
}
