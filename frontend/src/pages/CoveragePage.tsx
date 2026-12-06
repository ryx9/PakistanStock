import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type * as echarts from 'echarts';
import { api } from '../api';
import { DataTable, type TableColumn } from '../components/DataTable';
import { EChartBox } from '../components/EChartBox';
import { KpiCard } from '../components/KpiCard';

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
  const [query, setQuery] = useState('');
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [onlyAnomalies, setOnlyAnomalies] = useState(false);
  const [activeDebtKey, setActiveDebtKey] = useState<string>('');

  const { data, isLoading, isFetching, error } = useQuery({
    queryKey: ['coverage', query, onlyMissing, onlyAnomalies],
    queryFn: () =>
      api.coverage({
        q: query,
        onlyMissing,
        onlyAnomalies,
      }),
  });

  const runHistoryOption = useMemo<echarts.EChartsCoreOption>(() => {
    const runs = [...(data?.runs || [])].reverse();
    return {
      tooltip: {
        trigger: 'axis',
        backgroundColor: '#10212b',
        borderColor: 'rgba(165,195,205,0.2)',
        textStyle: { color: '#e7f0f3', fontSize: 11 },
      },
      grid: { left: 48, right: 20, top: 20, bottom: 28 },
      xAxis: {
        type: 'category',
        data: runs.map((r) => `#${r.id} (${r.status})`),
        axisLabel: { color: '#8ca3ae', fontSize: 10 },
      },
      yAxis: {
        type: 'value',
        max: 100,
        axisLabel: { color: '#8ca3ae', fontSize: 10, formatter: '{value}%' },
        splitLine: { lineStyle: { color: 'rgba(165,195,205,0.1)' } },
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
                color:
                  r.status === 'complete'
                    ? '#48d5ad'
                    : r.status === 'partial'
                      ? '#f3c976'
                      : '#ff7875',
                borderRadius: [4, 4, 0, 0],
              },
            };
          }),
        },
      ],
    };
  }, [data?.runs]);

  if (isLoading && !data) {
    return <div className="h-96 rounded-xl bg-[#10202b] animate-pulse" />;
  }

  if ((error && !data) || !data) {
    return (
      <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-6 text-sm text-rose-200">
        {error instanceof Error ? error.message : 'Failed to load coverage data.'}
      </div>
    );
  }

  const t = data.totals;
  const coveragePct = t.equities_total ? (t.equities_with_history / t.equities_total) * 100 : 0;
  const latestRun = data.runs[0];
  const debtKeys = Object.keys(data.debt_tables || {});
  const selectedDebtKey = activeDebtKey && debtKeys.includes(activeDebtKey) ? activeDebtKey : debtKeys[0] || '';

  return (
    <div className="space-y-6">
      <div>
        <div className="flex items-center gap-2.5">
          <h1 className="text-2xl font-bold tracking-tight text-[#eef5f7]">Data &amp; Coverage</h1>
          {isFetching && (
            <span className="rounded-full border border-[#48d5ad]/30 bg-[#48d5ad]/10 px-2 py-0.5 text-[10px] font-medium text-[#66e5c0]">
              Updating…
            </span>
          )}
        </div>
        <p className="text-xs text-[#8ca3ae] mt-0.5">
          Local SQLite inventory, sync backfill status, fetch issues, and anomaly-flagged bars
        </p>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <KpiCard label="Directory Instruments" value={t.directory_instruments.toLocaleString()} />
        <KpiCard
          label="Equities w/ History"
          value={`${t.equities_with_history.toLocaleString()} / ${t.equities_total.toLocaleString()}`}
          subtext={`${coveragePct.toFixed(1)}% coverage`}
        />
        <KpiCard label="No Bars Yet" value={t.missing_history.toLocaleString()} />
        <KpiCard label="Debt Listings" value={t.debt_listings.toLocaleString()} />
        <KpiCard label="Flagged Bars" value={t.flagged_bars.toLocaleString()} />
      </div>

      {/* Coverage Progress Bar */}
      <div className="rounded-xl border border-[rgba(165,195,205,0.14)] bg-[#0c1821] px-4 py-3 space-y-2">
        <div className="flex items-center justify-between text-xs">
          <span className="text-[#c7d7de] font-medium">
            Equity History Coverage ({t.equities_with_history.toLocaleString()} of{' '}
            {t.equities_total.toLocaleString()} non-debt symbols)
          </span>
          <span className="font-mono-num text-[#58dfb7]">{coveragePct.toFixed(1)}%</span>
        </div>
        <div className="h-2.5 rounded-full bg-[#162a36] overflow-hidden">
          <div
            className="h-full rounded-full bg-gradient-to-r from-[#2c9f82] to-[#48d5ad]"
            style={{ width: `${coveragePct}%` }}
          />
        </div>
      </div>

      {latestRun && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-5 rounded-xl border border-[rgba(165,195,205,0.14)] bg-[#0c1821] p-4 space-y-3">
            <h3 className="text-sm font-semibold text-[#eef5f7]">Latest Backfill Run</h3>
            <div className="text-xs text-[#c7d7de] space-y-1.5">
              <div>
                Run <strong className="font-mono-num">#{latestRun.id}</strong> ·{' '}
                <span className="uppercase font-semibold text-[#58dfb7]">{latestRun.status}</span>
              </div>
              <div className="font-mono-num text-[#8ca3ae]">
                {latestRun.completed_symbols.toLocaleString()} / {latestRun.expected_symbols.toLocaleString()}{' '}
                histories · {latestRun.failed_symbols.toLocaleString()} issues ·{' '}
                {latestRun.snapshot_rows.toLocaleString()} snapshot rows
              </div>
              <div className="text-[11px] text-[#78909c]">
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
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[rgba(165,195,205,0.14)] bg-[#0c1821] px-4 py-3 text-xs">
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter directory by symbol, company, or sector…"
            className="h-8 w-64 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-3 text-[#e7f0f3]"
          />
          <label className="inline-flex items-center gap-1.5 text-[#c7d7de] cursor-pointer">
            <input
              type="checkbox"
              checked={onlyMissing}
              onChange={(e) => setOnlyMissing(e.target.checked)}
              className="accent-[#48d5ad]"
            />
            No saved history only
          </label>
          <label className="inline-flex items-center gap-1.5 text-[#c7d7de] cursor-pointer">
            <input
              type="checkbox"
              checked={onlyAnomalies}
              onChange={(e) => setOnlyAnomalies(e.target.checked)}
              className="accent-[#48d5ad]"
            />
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
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-[#eef5f7] mr-2">Debt-Market Schedules</h2>
            {debtKeys.map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setActiveDebtKey(k)}
                className={`h-7 px-3 rounded-lg text-xs font-medium border cursor-pointer ${
                  selectedDebtKey === k
                    ? 'border-[#48d5ad]/45 bg-[#48d5ad]/15 text-[#66e5c0]'
                    : 'border-[rgba(165,195,205,0.16)] bg-[#0c1821] text-[#8ca3ae] hover:text-white'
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
