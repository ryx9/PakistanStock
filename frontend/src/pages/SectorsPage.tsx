import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type * as echarts from 'echarts';
import { Check, ChevronRight, Plus } from 'lucide-react';
import { api } from '../api';
import { DataTable, type TableColumn } from '../components/DataTable';
import { EChartBox } from '../components/EChartBox';
import { KpiCard } from '../components/KpiCard';
import { useAppState } from '../state/AppStateContext';
import { fmtCompactNumber, fmtCompactPKR, fmtNumber, fmtPercent } from '../utils/format';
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
  const navigate = useNavigate();
  const isCompact = useCompactLayout();

  const [weighting, setWeighting] = useState<'equal' | 'cap'>('equal');
  const [benchmark, setBenchmark] = useState('None');
  const [corrCount, setCorrCount] = useState(10);

  const listQuery = useQuery({
    queryKey: [
      'sectors-list',
      range,
      range === 'Custom' ? customStart : '',
      range === 'Custom' ? customEnd : '',
    ],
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
    const series: echarts.SeriesOption[] = [
      {
        name: `${decodedSector} · ${weighting === 'cap' ? 'Cap-weighted' : 'Equal-weighted'}`,
        type: 'line',
        showSymbol: false,
        data: idx.map((p) => p.return_pct),
        lineStyle: { color: '#48d5ad', width: 2.2 },
      },
    ];
    if (bench.length && d?.benchmark_label) {
      series.push({
        name: d.benchmark_label,
        type: 'line',
        showSymbol: false,
        data: dates.map((dt) => benchMap.get(dt) ?? null),
        lineStyle: { color: '#8da4ff', width: 1.8 },
      });
    }
    return {
      tooltip: {
        trigger: 'axis',
        backgroundColor: '#10212b',
        borderColor: 'rgba(165,195,205,0.2)',
        textStyle: { color: '#e7f0f3', fontSize: 11 },
      },
      legend: { top: 4, textStyle: { color: '#c7d5db', fontSize: 11 } },
      grid: { left: 50, right: 20, top: 38, bottom: 28 },
      xAxis: {
        type: 'category',
        data: dates,
        axisLabel: { color: '#8ca3ae', fontSize: 10 },
      },
      yAxis: {
        type: 'value',
        axisLabel: { color: '#8ca3ae', fontSize: 10, formatter: '{value}%' },
        splitLine: { lineStyle: { color: 'rgba(165,195,205,0.1)' } },
      },
      series,
    };
  }, [d, decodedSector, weighting]);

  const correlationOption = useMemo<echarts.EChartsCoreOption>(() => {
    const corr = d?.correlation;
    if (!corr || !corr.symbols.length) return {};
    const points: Array<[number, number, number | null]> = [];
    corr.matrix.forEach((row, y) => {
      row.forEach((val, x) => {
        points.push([x, y, val !== null ? Number(val.toFixed(2)) : null]);
      });
    });
    return {
      tooltip: {
        position: 'top',
        backgroundColor: '#10212b',
        borderColor: 'rgba(165,195,205,0.2)',
        textStyle: { color: '#e7f0f3', fontSize: 11 },
        formatter: (p: any) =>
          `${corr.symbols[p.value[0]]} × ${corr.symbols[p.value[1]]}<br/>Correlation: <b>${p.value[2] ?? '—'}</b>`,
      },
      grid: { left: isCompact ? 54 : 70, right: isCompact ? 12 : 24, top: 14, bottom: 56 },
      xAxis: {
        type: 'category',
        data: corr.symbols,
        axisLabel: { color: '#b8cbd3', fontSize: isCompact ? 9 : 10, rotate: 45 },
      },
      yAxis: {
        type: 'category',
        data: corr.symbols,
        axisLabel: { color: '#b8cbd3', fontSize: isCompact ? 9 : 10 },
      },
      visualMap: {
        min: -1,
        max: 1,
        calculable: false,
        orient: 'horizontal',
        left: 'center',
        bottom: 0,
        itemWidth: 12,
        itemHeight: 120,
        textStyle: { color: '#8ca3ae', fontSize: 10 },
        inRange: { color: ['#e97172', '#152833', '#48d5ad'] },
      },
      series: [
        {
          type: 'heatmap',
          data: points,
          label: {
            show: corr.symbols.length <= (isCompact ? 8 : 12),
            fontSize: 9,
            color: '#eef5f7',
          },
        },
      ],
    };
  }, [d?.correlation, isCompact]);

  if (!decodedSector) {
    const sectors = listQuery.data?.sectors || [];
    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl font-bold tracking-tight text-[#eef5f7]">Sectors</h1>
              {listQuery.isFetching && listQuery.data && (
                <span className="rounded-full border border-[#48d5ad]/30 bg-[#48d5ad]/10 px-2 py-0.5 text-[10px] font-medium text-[#66e5c0]">
                  Updating…
                </span>
              )}
            </div>
            <p className="text-xs text-[#8ca3ae] mt-0.5">
              Select any sector for synthetic weighted indices, breadth, correlation, and constituents
            </p>
          </div>
          {sectors.length > 0 && (
            <select
              value=""
              onChange={(e) => {
                if (e.target.value) navigate(`/sectors/${encodeURIComponent(e.target.value)}`);
              }}
              className="h-9 rounded-lg border border-[rgba(165,195,205,0.2)] bg-[#0d1922] px-3 text-xs text-[#e7f0f3]"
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
          <div className="h-96 rounded-xl bg-[#10202b] animate-pulse" />
        ) : (
          <>
            {sectors.length >= 3 && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {sectors.slice(0, 3).map((s) => (
                  <Link
                    key={s.sector_name}
                    to={`/sectors/${encodeURIComponent(s.sector_name)}`}
                    className="rounded-xl border border-[rgba(165,195,205,0.14)] bg-[#0c1821] p-4 hover:border-[#48d5ad]/40 transition block"
                  >
                    <div className="text-xs font-medium text-[#8ca3ae] truncate">{s.sector_name}</div>
                    <div className="mt-1 flex items-baseline justify-between">
                      <span className="text-xl font-bold font-mono-num text-[#48d5ad]">
                        {fmtPercent(s.period_return_pct)}
                      </span>
                      <span className="text-xs text-[#8ca3ae]">{s.symbols} constituents</span>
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
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-1.5 text-xs text-[#8ca3ae] mb-1">
            <Link to="/" className="hover:text-white">
              Market
            </Link>
            <ChevronRight className="w-3.5 h-3.5" />
            <Link to="/sectors" className="hover:text-white">
              Sectors
            </Link>
            <ChevronRight className="w-3.5 h-3.5" />
            <span className="text-[#eef5f7]">{decodedSector}</span>
          </div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-[#eef5f7]">{decodedSector}</h1>
            {detailQuery.isFetching && d && (
              <span className="rounded-full border border-[#48d5ad]/30 bg-[#48d5ad]/10 px-2 py-0.5 text-[10px] font-medium text-[#66e5c0]">
                Updating…
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {d?.available_sectors && (
            <select
              value={decodedSector}
              onChange={(e) => navigate(`/sectors/${encodeURIComponent(e.target.value)}`)}
              className="h-8 max-w-[240px] rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#0d1922] px-2.5 text-xs text-[#e7f0f3]"
            >
              {d.available_sectors.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => toggleCompare('sector', decodedSector)}
            className={`h-8 inline-flex items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition cursor-pointer ${
              hasInCompare('sector', decodedSector)
                ? 'border-[#48d5ad]/50 bg-[#48d5ad]/15 text-[#58dfb7]'
                : 'border-[rgba(165,195,205,0.2)] bg-[#0d1922] text-[#e7f0f3] hover:border-[#48d5ad]/40'
            }`}
          >
            {hasInCompare('sector', decodedSector) ? (
              <>
                <Check className="w-3.5 h-3.5" /> In Compare
              </>
            ) : (
              <>
                <Plus className="w-3.5 h-3.5" /> Add Sector to Compare
              </>
            )}
          </button>
        </div>
      </div>

      {detailQuery.isLoading && !d ? (
        <div className="h-96 rounded-xl bg-[#10202b] animate-pulse" />
      ) : detailQuery.error && !d ? (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-6 text-sm text-rose-200">
          {detailQuery.error instanceof Error ? detailQuery.error.message : 'Failed to load sector.'}
        </div>
      ) : d ? (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <KpiCard label="Constituents" value={d.summary.constituents.toLocaleString()} />
            <KpiCard
              label="Range Return"
              value={fmtPercent(d.summary.range_return_pct)}
              delta={d.summary.range_return_pct}
            />
            <KpiCard label="Aggregate Market Cap" value={fmtCompactPKR(d.summary.market_cap_total)} />
            <KpiCard label="Average P/E" value={fmtNumber(d.summary.avg_pe)} />
            <KpiCard label="Avg Div Yield" value={fmtPercent(d.summary.avg_dividend_yield)} />
            <KpiCard
              label="Advancing Share"
              value={fmtPercent(d.summary.advancing_share_pct, 1)}
              subtext={`${d.summary.advances} up / ${d.summary.declines} down`}
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-7">
              <EChartBox
                title="Synthetic Sector Index"
                subtitle="Uses current sector membership; cap weights use latest snapshot"
                height={390}
                filename={`psx-sector-${decodedSector}`}
                option={indexOption}
                headerRight={
                  <div className="flex items-center gap-2 text-xs">
                    <div className="inline-flex rounded-md border border-[rgba(165,195,205,0.18)] bg-[#09141c] p-0.5">
                      {(['equal', 'cap'] as const).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => setWeighting(mode)}
                          className={`px-2 py-0.5 rounded text-[11px] cursor-pointer ${
                            weighting === mode
                              ? 'bg-[#48d5ad] text-[#061318] font-semibold'
                              : 'text-[#8ca3ae] hover:text-white'
                          }`}
                        >
                          {mode === 'equal' ? 'Equal' : 'Cap'}
                        </button>
                      ))}
                    </div>
                    <select
                      value={benchmark}
                      onChange={(e) => setBenchmark(e.target.value)}
                      className="h-7 max-w-[160px] rounded-md border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2 text-[11px] text-[#e7f0f3]"
                    >
                      <option value="None">No benchmark</option>
                      <option value="Synthetic market">Synthetic market</option>
                      {d.available_sectors
                        .filter((name) => name !== decodedSector)
                        .map((name) => (
                          <option key={name} value={name}>
                            {name}
                          </option>
                        ))}
                    </select>
                  </div>
                }
              />
            </div>

            <div className="lg:col-span-5">
              <EChartBox
                title="Constituent Return Correlation"
                subtitle="1-year daily return correlation across largest constituents"
                height={390}
                filename={`psx-sector-corr-${decodedSector}`}
                option={correlationOption}
                headerRight={
                  <select
                    value={corrCount}
                    onChange={(e) => setCorrCount(Number(e.target.value))}
                    className="h-7 rounded-md border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2 text-[11px] text-[#e7f0f3]"
                  >
                    {[10, 20, 50].map((n) => (
                      <option key={n} value={n}>
                        Top {n}
                      </option>
                    ))}
                  </select>
                }
              />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <KpiCard
              label="Above 50-Day Avg"
              value={`${d.breadth.above50} / ${d.breadth.total_with_history}`}
            />
            <KpiCard
              label="Above 200-Day Avg"
              value={`${d.breadth.above200} / ${d.breadth.total_with_history}`}
            />
            <KpiCard label="Near 52W Highs" value={d.breadth.near_high.toLocaleString()} />
            <KpiCard label="Near 52W Lows" value={d.breadth.near_low.toLocaleString()} />
            <KpiCard
              label="Est. 30d Avg Vol"
              value={`${fmtCompactNumber(d.summary.avg_volume_30d)} sh`}
            />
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
