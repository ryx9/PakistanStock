import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import type * as echarts from 'echarts';
import { AlertTriangle, Check, GitCompareArrows, Info, Plus, RotateCcw } from 'lucide-react';
import { api } from '../api';
import { DataTable, type TableColumn } from '../components/DataTable';
import { EChartBox } from '../components/EChartBox';
import { KpiCard } from '../components/KpiCard';
import { MonitorButton } from '../components/MonitorButton';
import { useAppState } from '../state/AppStateContext';
import { useTheme } from '../state/ThemeContext';
import type { PickItem } from '../types';
import { fmtCompactPKR, fmtNumber, fmtPercent, pctColorClass } from '../utils/format';
import { chartTooltipStyle, hexAlpha } from '../utils/themeChart';

const LEADERBOARD_COLUMNS: TableColumn[] = [
  { key: 'rank', label: '#', format: 'integer', align: 'right' },
  { key: 'symbol', label: 'Symbol', linkType: 'stock' },
  { key: 'name', label: 'Company' },
  { key: 'sector_name', label: 'Sector', linkType: 'sector' },
  { key: 'conviction_score', label: 'Score', format: 'number', decimals: 1, align: 'right' },
  { key: 'verdict', label: 'Verdict' },
  { key: 'entry_setup', label: 'Setup' },
  { key: 'stop_loss_ref', label: 'Stop Ref', format: 'price', align: 'right' },
  { key: 'reward_to_risk', label: 'R:R', format: 'number', decimals: 1, align: 'right' },
  { key: 'price', label: 'Price', format: 'price', align: 'right' },
  { key: 'ret_1y_pct', label: '1Y %', format: 'percent', align: 'right' },
  { key: 'alpha_1y_pct', label: 'Alpha vs KSE100', format: 'percent', align: 'right' },
  { key: 'ret_3m_pct', label: '3M %', format: 'percent', align: 'right' },
  { key: 'pe_ratio', label: 'P/E', format: 'number', align: 'right' },
  { key: 'dividend_yield', label: 'Div %', format: 'percent', align: 'right' },
  { key: 'max_drawdown_1y_pct', label: 'Max DD %', format: 'percent', align: 'right' },
  { key: 'volatility_1y_pct', label: 'Vol %', format: 'percent', align: 'right' },
  { key: 'rsi_14', label: 'RSI(14)', format: 'number', decimals: 1, align: 'right' },
  { key: 'market_cap', label: 'Market Cap', format: 'pkr_compact', align: 'right' },
  { key: 'momentum_score', label: 'Mom', format: 'number', decimals: 1, align: 'right' },
  { key: 'risk_score', label: 'Risk', format: 'number', decimals: 1, align: 'right' },
  { key: 'value_income_score', label: 'Value', format: 'number', decimals: 1, align: 'right' },
  { key: 'liquidity_scale_score', label: 'Liq', format: 'number', decimals: 1, align: 'right' },
  { key: 'trend_score', label: 'Trend', format: 'number', decimals: 1, align: 'right' },
  { key: 'headline', label: 'Thesis' },
];

function SpotlightPanel({
  pick,
  inCompare,
  onToggleCompare,
}: {
  pick: PickItem;
  inCompare: boolean;
  onToggleCompare: () => void;
}) {
  return (
    <article className="py-4 border-b border-[var(--border)] space-y-2.5">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        {/* Identity */}
        <div className="min-w-0 lg:w-[290px] shrink-0">
          <div className="flex items-baseline gap-2.5">
            <span className="text-[13px] tabular-nums text-[var(--ink-muted)]">#{pick.rank}</span>
            <Link
              to={`/stocks/${encodeURIComponent(pick.symbol)}`}
              className="text-[18px] font-semibold terminal-link"
            >
              {pick.symbol}
            </Link>
            <span className="text-[12px] text-[var(--ink-muted)]">{pick.verdict}</span>
            {pick.entry_setup && (
              <span className="border border-[var(--border)] rounded-[4px] px-1.5 py-0 text-[11px] text-[var(--ink)]">
                {pick.entry_setup}
              </span>
            )}
          </div>
          <div className="text-[13px] text-[var(--ink-muted)] truncate mt-0.5" title={pick.name}>
            {pick.name}
          </div>
          <p className="text-[13px] text-[var(--ink)] mt-1 line-clamp-1" title={pick.headline}>
            {pick.headline}
          </p>
        </div>

        {/* Key Numbers — generous spacing, zero boxes */}
        <div className="grid grid-cols-3 sm:grid-cols-5 gap-x-5 gap-y-2 flex-1 tabular-nums">
          <div>
            <div className="text-[11px] uppercase tracking-[0.04em] text-[var(--ink-muted)]">Price</div>
            <div className="text-[14px] font-medium">PKR {fmtNumber(pick.price)}</div>
          </div>
          <div>
            <div className="text-[11px] uppercase tracking-[0.04em] text-[var(--ink-muted)]">1Y</div>
            <div className={`text-[14px] font-medium ${pctColorClass(pick.ret_1y_pct)}`}>
              {fmtPercent(pick.ret_1y_pct)}
            </div>
          </div>
          <div>
            <div className="text-[11px] uppercase tracking-[0.04em] text-[var(--ink-muted)]">Alpha</div>
            <div className={`text-[14px] font-medium ${pctColorClass(pick.alpha_1y_pct)}`}>
              {fmtPercent(pick.alpha_1y_pct)}
            </div>
          </div>
          <div>
            <div className="text-[11px] uppercase tracking-[0.04em] text-[var(--ink-muted)]">P/E · Div</div>
            <div className="text-[14px] font-medium whitespace-nowrap">
              {pick.pe_ratio !== null ? `${fmtNumber(pick.pe_ratio, 1)}x` : '—'} ·{' '}
              {pick.dividend_yield !== null ? `${fmtNumber(pick.dividend_yield, 1)}%` : '—'}
            </div>
          </div>
          <div>
            <div className="text-[11px] uppercase tracking-[0.04em] text-[var(--ink-muted)]">Max DD</div>
            <div className={`text-[14px] font-medium ${pctColorClass(pick.max_drawdown_1y_pct)}`}>
              {fmtPercent(pick.max_drawdown_1y_pct)}
            </div>
          </div>
        </div>

        {/* Score & Actions */}
        <div className="flex items-center justify-between lg:justify-end gap-4 shrink-0">
          <div className="lg:text-right">
            <div className="text-[10px] uppercase tracking-[0.04em] text-[var(--ink-muted)]">Score</div>
            <div className="text-[20px] font-semibold tabular-nums leading-none">
              {pick.conviction_score.toFixed(1)}
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <MonitorButton symbol={pick.symbol} compact />
            <Link
              to={`/trading?symbol=${encodeURIComponent(pick.symbol)}&mode=paper`}
              className="terminal-btn-primary h-8 px-3 text-[12px] inline-flex items-center whitespace-nowrap"
            >
              Trade
            </Link>
            <button
              type="button"
              onClick={onToggleCompare}
              className="terminal-btn h-8 px-2.5 text-[12px] inline-flex items-center gap-1 whitespace-nowrap"
            >
              {inCompare ? <Check className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
              {inCompare ? 'Added' : 'Compare'}
            </button>
          </div>
        </div>
      </div>

      {/* Expandable rationale & caution — keeps default view clean & scannable */}
      <details className="group">
        <summary className="text-[12px] text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer select-none inline-flex items-center gap-2">
          <span>Rationale &amp; risks</span>
          <span className="tabular-nums text-[11px]">
            · {pick.sector_name} · RSI {fmtNumber(pick.rsi_14, 0)} · Cap {fmtCompactPKR(pick.market_cap).replace('PKR ', '')}
          </span>
        </summary>
        <div className="mt-2.5 pl-3 border-l border-[var(--border)] space-y-2 text-[13px]">
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-[var(--ink-muted)] tabular-nums">
            <span>Mom {pick.momentum_score?.toFixed(0) ?? '—'}</span>
            <span>Risk {pick.risk_score?.toFixed(0) ?? '—'}</span>
            <span>Value {pick.value_income_score?.toFixed(0) ?? '—'}</span>
            <span>Liq {pick.liquidity_scale_score?.toFixed(0) ?? '—'}</span>
            <span>Trend {pick.trend_score?.toFixed(0) ?? '—'}</span>
            {pick.entry_zone_low != null && pick.entry_zone_high != null && (
              <span>
                Zone <strong className="text-[var(--ink)]">{fmtNumber(pick.entry_zone_low)}–{fmtNumber(pick.entry_zone_high)}</strong>
              </span>
            )}
            {pick.stop_loss_ref != null && (
              <span>
                Stop <strong className="text-[var(--ink)]">{fmtNumber(pick.stop_loss_ref)}</strong>
              </span>
            )}
            {pick.reward_to_risk != null && (
              <span>
                R:R <strong className="text-[var(--ink)]">{pick.reward_to_risk.toFixed(1)}x</strong>
              </span>
            )}
            {pick.cash_conversion_pct != null && (
              <span>Cash Conv {pick.cash_conversion_pct.toFixed(0)}%</span>
            )}
            {pick.is_split_adjusted && <span>Split-Adjusted</span>}
          </div>
          <ul className="space-y-1 text-[var(--ink)] list-disc list-inside">
            {pick.reasons.slice(0, 3).map((r, idx) => (
              <li key={idx}>{r}</li>
            ))}
          </ul>
          {pick.cautions.length > 0 && (
            <div className="space-y-1 text-[12px] text-[var(--ink-muted)]">
              {pick.cautions.slice(0, 2).map((c, idx) => (
                <div key={idx} className="flex items-start gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[var(--ink)]" />
                  <span>{c}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </details>
    </article>
  );
}

export function PicksPage() {
  const { hasInCompare, toggleCompare, addManyToCompare } = useAppState();
  const { palette } = useTheme();
  const navigate = useNavigate();

  const [strategy, setStrategy] = useState('overall');
  const [sector, setSector] = useState('');
  const [shariahOnly, setShariahOnly] = useState(false);
  const [kse100Only, setKse100Only] = useState(false);
  const [excludeOverbought, setExcludeOverbought] = useState(false);
  const [minMarketCap, setMinMarketCap] = useState(0);

  const { data, isLoading, isFetching, error } = useQuery({
    queryKey: ['picks', strategy, sector, shariahOnly, kse100Only, excludeOverbought, minMarketCap],
    queryFn: () =>
      api.picks({
        strategy,
        sector: sector || undefined,
        shariahOnly,
        kse100Only,
        excludeOverbought,
        minMarketCap,
      }),
  });

  const picks = useMemo(() => data?.picks || [], [data?.picks]);
  const topThree = useMemo(() => picks.slice(0, 3), [picks]);
  const activeProfile = data?.active_profile;
  const kse100 = data?.benchmarks?.KSE100;
  const summary = data?.screen_summary;
  const topSector = data?.sector_leaders?.[0];

  const resetFilters = () => {
    setStrategy('overall');
    setSector('');
    setShariahOnly(false);
    setKse100Only(false);
    setExcludeOverbought(false);
    setMinMarketCap(0);
  };

  const compareTopFive = () => {
    const items = picks.slice(0, 5).map((p) => ({ kind: 'stock' as const, value: p.symbol }));
    if (items.length > 0) {
      addManyToCompare(items);
      navigate('/compare');
    }
  };

  const scatterOption = useMemo<echarts.EChartsCoreOption>(() => {
    if (!picks.length) return {};
    const valid = picks.filter((p) => p.volatility_1y_pct !== null && p.ret_1y_pct !== null);
    const seriesByTier: Record<string, Array<{ value: [number, number, number]; pick: PickItem }>> = {
      'High Conviction': [],
      Accumulate: [],
      Watchlist: [],
      Pass: [],
    };
    for (const p of valid.slice(0, 120)) {
      const bucket = seriesByTier[p.verdict] ? p.verdict : 'Pass';
      seriesByTier[bucket].push({
        value: [p.volatility_1y_pct as number, p.ret_1y_pct as number, p.market_cap || 1e9],
        pick: p,
      });
    }
    const tierOpacity: Record<string, number> = {
      'High Conviction': 0.95,
      Accumulate: 0.65,
      Watchlist: 0.38,
      Pass: 0.18,
    };
    const mutedCol = hexAlpha(palette.ink, 0.68);
    const gridCol = hexAlpha(palette.ink, 0.12);
    const kse1y = kse100?.ret_1y_pct;

    return {
      tooltip: {
        trigger: 'item',
        ...chartTooltipStyle(palette),
        formatter: (params: unknown) => {
          const item = (params as { data?: { pick?: PickItem } })?.data?.pick;
          if (!item) return '';
          return [
            `<b>#${item.rank} ${item.symbol}</b> · Score ${item.conviction_score.toFixed(1)}`,
            `${item.name}`,
            `1Y: ${fmtPercent(item.ret_1y_pct)} · Vol: ${fmtPercent(item.volatility_1y_pct)}`,
            `Max DD: ${fmtPercent(item.max_drawdown_1y_pct)} · P/E: ${fmtNumber(item.pe_ratio, 1)}x · Div: ${fmtNumber(item.dividend_yield, 1)}%`,
          ].join('<br/>');
        },
      },
      legend: { top: 0, textStyle: { color: palette.ink, fontSize: 11 } },
      grid: { left: 52, right: 20, top: 34, bottom: 40 },
      xAxis: {
        name: 'Annualized Volatility (%)',
        nameLocation: 'middle',
        nameGap: 24,
        nameTextStyle: { color: mutedCol, fontSize: 11 },
        axisLabel: { color: mutedCol, formatter: '{value}%' },
        splitLine: { lineStyle: { color: gridCol } },
      },
      yAxis: {
        name: '1Y Return (%)',
        nameTextStyle: { color: mutedCol, fontSize: 11 },
        axisLabel: { color: mutedCol, formatter: '{value}%' },
        splitLine: { lineStyle: { color: gridCol } },
      },
      series: Object.entries(seriesByTier).map(([tier, pts]) => ({
        name: tier,
        type: 'scatter',
        data: pts,
        symbolSize: (val: [number, number, number]) => {
          const logCap = Math.log10(Math.max(1e8, val[2] || 1e8));
          return Math.max(7, Math.min(22, (logCap - 7.8) * 5));
        },
        itemStyle: {
          color: hexAlpha(palette.ink, tierOpacity[tier]),
          borderColor: palette.bg,
          borderWidth: 1,
        },
        label: {
          show: tier === 'High Conviction',
          position: 'top',
          formatter: (p: unknown) => {
            const pick = (p as { data?: { pick?: PickItem } })?.data?.pick;
            return pick && pick.rank <= 12 ? pick.symbol : '';
          },
          color: palette.ink,
          fontSize: 10,
        },
        markLine:
          tier === 'High Conviction' && kse1y !== null && kse1y !== undefined
            ? {
                silent: true,
                symbol: 'none',
                lineStyle: { color: mutedCol, type: 'dashed', width: 1.25 },
                label: {
                  formatter: `KSE-100 1Y (${fmtPercent(kse1y)})`,
                  color: palette.ink,
                  fontSize: 10,
                  position: 'insideEndTop',
                },
                data: [{ yAxis: kse1y }],
              }
            : undefined,
      })),
    };
  }, [picks, kse100?.ret_1y_pct, palette]);

  const bucketLabels: Array<{ id: string; title: string; subtitle: string }> = [
    { id: 'overall', title: 'Overall Conviction', subtitle: 'Balanced 5-pillar leaders' },
    { id: 'compounders', title: 'Steady Compounders', subtitle: 'Best risk-adjusted stability' },
    { id: 'income_value', title: 'Dividend & Value', subtitle: 'Low P/E + cash yield' },
    { id: 'momentum', title: 'Momentum & Alpha', subtitle: 'Strongest KSE-100 beaters' },
  ];

  const strategies = data?.strategies || [
    { id: 'overall', short_label: 'Overall Conviction', label: 'Best Overall Conviction', tagline: '', description: '', weights: { momentum: 0.25, risk_adjusted: 0.22, value_income: 0.23, liquidity_scale: 0.15, trend: 0.15 } },
    { id: 'compounders', short_label: 'Steady Compounders', label: 'Risk-Adjusted Compounders', tagline: '', description: '', weights: { momentum: 0.2, risk_adjusted: 0.35, value_income: 0.2, liquidity_scale: 0.12, trend: 0.13 } },
    { id: 'income_value', short_label: 'Dividend & Value', label: 'Dividend & Value Fortress', tagline: '', description: '', weights: { momentum: 0.1, risk_adjusted: 0.18, value_income: 0.45, liquidity_scale: 0.15, trend: 0.12 } },
    { id: 'momentum', short_label: 'Momentum Leaders', label: 'Momentum & Alpha Leaders', tagline: '', description: '', weights: { momentum: 0.42, risk_adjusted: 0.15, value_income: 0.08, liquidity_scale: 0.15, trend: 0.2 } },
    { id: 'bluechip', short_label: 'KSE-100 Core', label: 'KSE-100 Core Blue-Chips', tagline: '', description: '', weights: { momentum: 0.22, risk_adjusted: 0.23, value_income: 0.25, liquidity_scale: 0.15, trend: 0.15 } },
  ];

  return (
    <div className="space-y-5">
      {/* Header Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-[12px] text-[var(--ink-muted)]">
          {isFetching && data ? 'Recalculating…' : ''}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={resetFilters}
            className="terminal-btn h-8 px-2.5 text-[13px] inline-flex items-center gap-1.5"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Reset
          </button>
          <button
            type="button"
            disabled={picks.length === 0}
            onClick={compareTopFive}
            className="terminal-btn-primary h-8 px-3 text-[13px] inline-flex items-center gap-1.5 disabled:opacity-40"
          >
            <GitCompareArrows className="w-3.5 h-3.5" /> Compare Top 5
          </button>
        </div>
      </div>

      {/* Strategy Tabs & Filter Bar */}
      <div className="space-y-3">
        <div className="flex flex-wrap border-b border-[var(--border)]">
          {strategies.map((prof) => {
            const active = strategy === prof.id;
            return (
              <button
                key={prof.id}
                type="button"
                onClick={() => setStrategy(prof.id)}
                className={`h-9 px-3 text-[13px] border-b-2 cursor-pointer whitespace-nowrap ${
                  active
                    ? 'border-[var(--ink)] text-[var(--ink)] font-semibold'
                    : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink)]'
                }`}
              >
                {prof.short_label}
              </button>
            );
          })}
        </div>

        {activeProfile && (
          <div className="text-[12px] text-[var(--ink-muted)] tabular-nums">
            Mom {(activeProfile.weights.momentum * 100).toFixed(0)}% · Risk{' '}
            {(activeProfile.weights.risk_adjusted * 100).toFixed(0)}% · Value{' '}
            {(activeProfile.weights.value_income * 100).toFixed(0)}% · Liq{' '}
            {(activeProfile.weights.liquidity_scale * 100).toFixed(0)}% · Trend{' '}
            {(activeProfile.weights.trend * 100).toFixed(0)}%
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          <select
            value={sector}
            onChange={(e) => setSector(e.target.value)}
            className="terminal-input h-8 px-2"
          >
            <option value="">All sectors</option>
            {(data?.available_sectors || []).map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>

          <select
            value={minMarketCap}
            onChange={(e) => setMinMarketCap(Number(e.target.value))}
            className="terminal-input h-8 px-2"
          >
            <option value={0}>Cap ≥ PKR 500M</option>
            <option value={5_000_000_000}>Cap ≥ PKR 5B</option>
            <option value={25_000_000_000}>Cap ≥ PKR 25B</option>
          </select>

          <button
            type="button"
            onClick={() => setShariahOnly((v) => !v)}
            aria-pressed={shariahOnly}
            className={`h-8 px-2.5 rounded border text-[13px] cursor-pointer ${
              shariahOnly ? 'border-[var(--ink)] bg-[var(--ink)] text-[var(--bg)] font-medium' : 'border-[var(--border)] text-[var(--ink-muted)] hover:text-[var(--ink)]'
            }`}
          >
            Shariah (KMI)
          </button>

          <button
            type="button"
            onClick={() => setKse100Only((v) => !v)}
            aria-pressed={kse100Only}
            className={`h-8 px-2.5 rounded border text-[13px] cursor-pointer ${
              kse100Only ? 'border-[var(--ink)] bg-[var(--ink)] text-[var(--bg)] font-medium' : 'border-[var(--border)] text-[var(--ink-muted)] hover:text-[var(--ink)]'
            }`}
          >
            KSE-100 Only
          </button>

          <button
            type="button"
            onClick={() => setExcludeOverbought((v) => !v)}
            aria-pressed={excludeOverbought}
            className={`h-8 px-2.5 rounded border text-[13px] cursor-pointer ${
              excludeOverbought ? 'border-[var(--ink)] bg-[var(--ink)] text-[var(--bg)] font-medium' : 'border-[var(--border)] text-[var(--ink-muted)] hover:text-[var(--ink)]'
            }`}
          >
            RSI ≤ 72
          </button>
        </div>
      </div>

      {isLoading && !data ? (
        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-6">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="border-t border-[var(--border)] pt-3 space-y-2">
                <div className="terminal-skeleton h-3 w-20" />
                <div className="terminal-skeleton h-6 w-24" />
              </div>
            ))}
          </div>
          <div className="terminal-skeleton h-64 w-full" />
        </div>
      ) : error && !data ? (
        <div className="terminal-panel p-4 flex items-center gap-2 text-[14px]">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error instanceof Error ? error.message : 'Failed to load investment picks.'}</span>
        </div>
      ) : data?.empty ? (
        <div className="terminal-panel p-6 text-center text-[13px] text-[var(--ink-muted)]">
          No qualifying equities available in the local snapshot yet.
        </div>
      ) : (
        <>
          {/* Open KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-x-6 gap-y-2">
            <KpiCard
              label="Investable Universe"
              value={`${summary?.filtered_count ?? 0} / ${summary?.qualified_count ?? 0}`}
              subtext={`Excluded ${summary?.excluded_non_compliant ?? 0} NC · ${summary?.excluded_corp_action ?? 0} corp · ${summary?.excluded_penny_or_illiquid ?? 0} illiq`}
            />
            <KpiCard
              label="High Conviction (≥74)"
              value={`${summary?.high_conviction_count ?? 0}`}
              subtext={`+${summary?.accumulate_count ?? 0} Accumulate (62–73.9)`}
            />
            <KpiCard
              label="KSE-100 (1Y)"
              value={fmtPercent(kse100?.ret_1y_pct)}
              delta={kse100?.ret_1y_pct}
              deltaText={`3M ${fmtPercent(kse100?.ret_3m_pct)} · 6M ${fmtPercent(kse100?.ret_6m_pct)}`}
            />
            <KpiCard
              label="Leading Sector"
              value={topSector ? topSector.sector : '—'}
              delta={topSector?.avg_ret_1y_pct ?? undefined}
              deltaText={
                topSector
                  ? `Score ${fmtNumber(topSector.avg_conviction, 1)} · 1Y ${fmtPercent(topSector.avg_ret_1y_pct)}`
                  : undefined
              }
            />
          </div>

          {/* Top 3 Conviction Spotlight — clean editorial rows, zero grid box */}
          <section className="space-y-1">
            <div className="flex flex-wrap items-baseline justify-between gap-2 pb-2 border-b border-[var(--border)]">
              <h2 className="text-[15px] font-semibold">Top 3 — {activeProfile?.label}</h2>
              <span className="text-[12px] text-[var(--ink-muted)] tabular-nums">
                Out of {summary?.qualified_count ?? 0} stocks
              </span>
            </div>
            {topThree.length === 0 ? (
              <div className="py-6 text-center text-[13px] text-[var(--ink-muted)]">
                No stocks match the current filter combination.
              </div>
            ) : (
              <div>
                {topThree.map((pick) => (
                  <SpotlightPanel
                    key={pick.symbol}
                    pick={pick}
                    inCompare={hasInCompare('stock', pick.symbol)}
                    onToggleCompare={() => toggleCompare('stock', pick.symbol)}
                  />
                ))}
              </div>
            )}
          </section>

          {/* 4 Strategy Buckets — open typographic columns */}
          <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-x-8 gap-y-5 pt-2">
            {bucketLabels.map((bucket) => {
              const items = data?.spotlight?.[bucket.id] || [];
              const isCurrent = strategy === bucket.id;
              return (
                <div
                  key={bucket.id}
                  onClick={() => setStrategy(bucket.id)}
                  className={`pt-2.5 border-t-2 cursor-pointer ${
                    isCurrent ? 'border-[var(--ink)]' : 'border-[var(--border)] hover:border-[var(--ink-muted)]'
                  }`}
                >
                  <div className="flex items-baseline justify-between mb-2">
                    <span className={`text-[13px] ${isCurrent ? 'font-bold' : 'font-semibold'}`}>{bucket.title}</span>
                    {isCurrent && <span className="text-[11px] text-[var(--ink-muted)]">Active</span>}
                  </div>
                  <div className="space-y-1.5">
                    {items.length === 0 ? (
                      <div className="text-[12px] text-[var(--ink-muted)]">No matches</div>
                    ) : (
                      items.map((item, idx) => (
                        <div
                          key={item.symbol}
                          className="flex items-center justify-between gap-2 text-[13px] tabular-nums"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="text-[11px] text-[var(--ink-muted)] w-4">{idx + 1}</span>
                            <Link to={`/stocks/${encodeURIComponent(item.symbol)}`} className="terminal-link font-medium">
                              {item.symbol}
                            </Link>
                            <span className={`text-[12px] ${pctColorClass(item.ret_1y_pct)}`}>
                              {fmtPercent(item.ret_1y_pct, 1)}
                            </span>
                          </div>
                          <span className="font-medium">{(item.bucket_score ?? item.conviction_score).toFixed(1)}</span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              );
            })}
          </section>

          {/* Risk vs Return Scatter + Leading Sectors */}
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
            <div className="xl:col-span-2">
              <EChartBox
                title="Risk vs. 1Y Return (Top 120)"
                subtitle="Top-left = highest return with lowest volatility · Click a point to open stock"
                height={360}
                option={scatterOption}
                filename="psx-picks-risk-return"
                onPointClick={(params) => {
                  const pick = (params?.data as { pick?: PickItem } | undefined)?.pick;
                  if (pick?.symbol) navigate(`/stocks/${encodeURIComponent(pick.symbol)}`);
                }}
              />
            </div>

            <div className="terminal-panel flex flex-col overflow-hidden">
              <div className="px-3 py-2.5 border-b border-[var(--border)] flex items-center justify-between">
                <div>
                  <h3 className="text-[13px] font-semibold">Leading Sectors by Score</h3>
                  <p className="text-[11px] text-[var(--ink-muted)]">Click to filter leaderboard</p>
                </div>
                {sector && (
                  <button
                    type="button"
                    onClick={() => setSector('')}
                    className="terminal-link text-[12px] cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
              <div className="flex-1 overflow-y-auto max-h-[340px] divide-y divide-[var(--border)]">
                {(data?.sector_leaders || []).slice(0, 14).map((sec) => {
                  const active = sector === sec.sector;
                  return (
                    <button
                      key={sec.sector}
                      type="button"
                      onClick={() => setSector(active ? '' : sec.sector)}
                      className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-left text-[13px] cursor-pointer ${
                        active ? 'bg-[var(--surface-hover)] font-medium' : 'hover:bg-[var(--surface-hover)]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="truncate">{sec.sector}</div>
                        <div className="text-[11px] text-[var(--ink-muted)] tabular-nums">
                          {sec.stocks} stocks · Div {sec.avg_div_yield_pct !== null ? `${fmtNumber(sec.avg_div_yield_pct, 1)}%` : '—'}
                        </div>
                      </div>
                      <div className="text-right shrink-0 tabular-nums">
                        <div className="font-medium">{fmtNumber(sec.avg_conviction, 1)}</div>
                        <div className={`text-[11px] ${pctColorClass(sec.avg_ret_1y_pct)}`}>
                          {fmtPercent(sec.avg_ret_1y_pct, 1)}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Full Scored Leaderboard */}
          <DataTable
            title={`Conviction Leaderboard — ${activeProfile?.short_label ?? 'Ranked'}`}
            subtitle={`${picks.length.toLocaleString()} ranked PSX equities`}
            rows={picks}
            columns={LEADERBOARD_COLUMNS}
            defaultSortKey="conviction_score"
            defaultSortDir="desc"
            defaultPageSize={25}
            filename={`psx-investment-picks-${strategy}`}
          />

          {/* Methodology */}
          <div className="terminal-panel px-3 py-2.5 text-[12px] text-[var(--ink-muted)] flex items-start gap-2">
            <Info className="w-4 h-4 shrink-0 mt-0.5 text-[var(--ink)]" />
            <div>
              <strong className="text-[var(--ink)]">Methodology (deterministic, zero AI):</strong> {data?.methodology_note}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
