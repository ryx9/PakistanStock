import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type * as echarts from 'echarts';
import { AlertTriangle } from 'lucide-react';
import { api } from '../api';
import { DataTable, type TableColumn } from '../components/DataTable';
import { EChartBox } from '../components/EChartBox';
import { KpiCard } from '../components/KpiCard';
import { useTheme } from '../state/ThemeContext';
import { chartTooltipStyle, hexAlpha } from '../utils/themeChart';

const DIRECTORY_COLS: TableColumn[] = [
  { key: 'symbol', label: 'Symbol', linkType: 'stock' },
  { key: 'name', label: 'Company' },
  { key: 'sector', label: 'Sector', linkType: 'sector' },
  { key: 'sessions', label: 'Sessions', format: 'integer', align: 'right' },
  { key: 'first_date', label: 'First Date' },
  { key: 'latest_date', label: 'Latest Date' },
  { key: 'anomaly_rows', label: 'Flagged Bars', format: 'integer', align: 'right' },
  { key: 'is_debt', label: 'Debt', format: 'boolean' },
  { key: 'is_etf', label: 'ETF', format: 'boolean' },
];

export function CoveragePage() {
  const { palette } = useTheme();
  const [query, setQuery] = useState('');
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [onlyAnomalies, setOnlyAnomalies] = useState(false);
  const [activeDebtKey, setActiveDebtKey] = useState<string>('');

  const { data, isLoading, isFetching, error } = useQuery({
    queryKey: ['coverage', query, onlyMissing, onlyAnomalies],
    queryFn: () => api.coverage({ q: query, onlyMissing, onlyAnomalies }),
  });

  const runHistoryOption = useMemo<echarts.EChartsCoreOption>(() => {
    const runs = [...(data?.runs || [])].reverse();
    const mutedCol = hexAlpha(palette.ink, 0.68);
    const gridCol = hexAlpha(palette.ink, 0.12);
    return {
      tooltip: { trigger: 'axis', ...chartTooltipStyle(palette) },
      grid: { left: 48, right: 20, top: 16, bottom: 26 },
      xAxis: {
        type: 'category',
        data: runs.map((r) => `#${r.id} (${r.status})`),
        axisLabel: { color: mutedCol, fontSize: 10 },
        axisLine: { lineStyle: { color: gridCol } },
      },
      yAxis: {
        type: 'value',
        max: 100,
        axisLabel: { color: mutedCol, fontSize: 10, formatter: '{value}%' },
        splitLine: { lineStyle: { color: gridCol } },
      },
      series: [
        {
          name: 'Completion %',
          type: 'bar',
          data: runs.map((r) => {
            const pct = r.expected_symbols ? (r.completed_symbols / r.expected_symbols) * 100 : 0;
            return {
              value: Number(pct.toFixed(1)),
              itemStyle: {
                color: hexAlpha(
                  palette.ink,
                  r.status === 'complete' ? 0.9 : r.status === 'partial' ? 0.52 : 0.25
                ),
              },
            };
          }),
        },
      ],
    };
  }, [data?.runs, palette]);

  if (isLoading && !data) {
    return <div className="h-96 terminal-panel animate-pulse" />;
  }

  if ((error && !data) || !data) {
    return (
      <div className="terminal-panel p-4 flex items-center gap-2 text-[14px]">
        <AlertTriangle className="w-4 h-4 shrink-0" />
        <span>{error instanceof Error ? error.message : 'Failed to load coverage data.'}</span>
      </div>
    );
  }

  const t = data.totals;
  const coveragePct = t.equities_total ? (t.equities_with_history / t.equities_total) * 100 : 0;
  const latestRun = data.runs[0];
  const debtKeys = Object.keys(data.debt_tables || {});
  const selectedDebtKey = activeDebtKey && debtKeys.includes(activeDebtKey) ? activeDebtKey : debtKeys[0] || '';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[var(--border)] text-[13px] text-[var(--ink-muted)]">
        <span>Local SQLite inventory, sync backfill status, fetch issues, and anomaly-flagged bars.</span>
        {isFetching && <span className="text-[var(--ink)]">Updating…</span>}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 border border-[var(--border)] rounded overflow-hidden">
        <div className="border-r border-b lg:border-b-0 border-[var(--border)]">
          <KpiCard flat label="Directory Instruments" value={t.directory_instruments.toLocaleString()} />
        </div>
        <div className="lg:border-r border-b lg:border-b-0 border-[var(--border)]">
          <KpiCard
            flat
            label="Equities w/ History"
            value={`${t.equities_with_history.toLocaleString()} / ${t.equities_total.toLocaleString()}`}
            subtext={`${coveragePct.toFixed(1)}% coverage`}
          />
        </div>
        <div className="border-r border-b sm:border-b-0 border-[var(--border)]">
          <KpiCard flat label="No Bars Yet" value={t.missing_history.toLocaleString()} />
        </div>
        <div className="lg:border-r border-b sm:border-b-0 border-[var(--border)]">
          <KpiCard flat label="Debt Listings" value={t.debt_listings.toLocaleString()} />
        </div>
        <div className="col-span-2 sm:col-span-1">
          <KpiCard flat label="Flagged Bars" value={t.flagged_bars.toLocaleString()} />
        </div>
      </div>

      {/* Coverage Progress Bar */}
      <div className="terminal-panel px-4 py-3 space-y-2">
        <div className="flex items-center justify-between text-[13px]">
          <span>
            Equity History Coverage ({t.equities_with_history.toLocaleString()} of {t.equities_total.toLocaleString()} non-debt symbols)
          </span>
          <span className="tabular-nums font-semibold">{coveragePct.toFixed(1)}%</span>
        </div>
        <div className="h-2 bg-[var(--border)] overflow-hidden">
          <div className="h-full bg-[var(--ink)]" style={{ width: `${coveragePct}%` }} />
        </div>
      </div>

      {latestRun && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-5 terminal-panel p-4 space-y-3">
            <h3 className="text-[14px] font-semibold">Latest Backfill Run</h3>
            <div className="text-[13px] space-y-1.5 tabular-nums">
              <div>
                Run <strong>#{latestRun.id}</strong> · <span className="uppercase font-semibold">{latestRun.status}</span>
              </div>
              <div className="text-[var(--ink-muted)]">
                {latestRun.completed_symbols.toLocaleString()} / {latestRun.expected_symbols.toLocaleString()} histories ·{' '}
                {latestRun.failed_symbols.toLocaleString()} issues · {latestRun.snapshot_rows.toLocaleString()} snapshot rows
              </div>
              <div className="text-[12px] text-[var(--ink-muted)]">
                Started: {latestRun.started_at}
                {latestRun.completed_at ? ` · Completed: ${latestRun.completed_at}` : ''}
              </div>
            </div>

            {data.latest_failures.length > 0 && (
              <div className="pt-2">
                <DataTable
                  title="Latest Run Issues"
                  rows={data.latest_failures}
                  defaultPageSize={10}
                  filename="psx-sync-failures"
                />
              </div>
            )}
          </div>

          <div className="lg:col-span-7">
            <EChartBox
              title="Recent Sync Runs"
              subtitle="History saved per sync run (%)"
              height={320}
              filename="psx-sync-runs"
              option={runHistoryOption}
            />
          </div>
        </div>
      )}

      {/* Instrument Directory */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-3 text-[13px]">
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by symbol, company, or sector…"
            className="terminal-input h-8 w-64 px-2.5"
          />
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={onlyMissing} onChange={(e) => setOnlyMissing(e.target.checked)} className="accent-[var(--ink)]" />
            No saved history only
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={onlyAnomalies} onChange={(e) => setOnlyAnomalies(e.target.checked)} className="accent-[var(--ink)]" />
            Has flagged bars
          </label>
        </div>

        <DataTable
          title="Instrument Directory"
          rows={data.directory}
          columns={DIRECTORY_COLS}
          defaultPageSize={25}
          filename="psx-instrument-directory"
        />
      </div>

      {debtKeys.length > 0 && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border)]">
            <h2 className="text-[14px] font-semibold mr-2 pb-2">Debt-Market Schedules</h2>
            {debtKeys.map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setActiveDebtKey(k)}
                className={`h-8 px-3 text-[13px] border-b-2 cursor-pointer ${
                  selectedDebtKey === k
                    ? 'border-[var(--ink)] text-[var(--ink)] font-semibold'
                    : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink)]'
                }`}
              >
                {k} ({data.debt_tables[k].length})
              </button>
            ))}
          </div>
          {selectedDebtKey && (
            <DataTable
              title={`Debt Market · ${selectedDebtKey}`}
              rows={data.debt_tables[selectedDebtKey]}
              defaultPageSize={25}
              filename={`psx-debt-${selectedDebtKey}`}
            />
          )}
        </div>
      )}
    </div>
  );
}
