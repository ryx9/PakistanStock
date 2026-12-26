import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import type * as echarts from 'echarts';
import {
  AlertTriangle,
  Award,
  Check,
  CheckCircle2,
  GitCompareArrows,
  Info,
  Layers,
  Plus,
  RotateCcw,
  ShieldCheck,
  TrendingUp,
} from 'lucide-react';
import { api } from '../api';
import { DataTable, type TableColumn } from '../components/DataTable';
import { EChartBox } from '../components/EChartBox';
import { KpiCard } from '../components/KpiCard';
import { useAppState } from '../state/AppStateContext';
import type { PickItem } from '../types';
import { fmtCompactPKR, fmtNumber, fmtPercent, pctColorClass } from '../utils/format';

const LEADERBOARD_COLUMNS: TableColumn[] = [
  { key: 'rank', label: '#', format: 'integer', align: 'right' },
  { key: 'symbol', label: 'Symbol', linkType: 'stock' },
  { key: 'name', label: 'Company' },
  { key: 'sector_name', label: 'Sector', linkType: 'sector' },
  { key: 'conviction_score', label: 'Score', format: 'number', decimals: 1, align: 'right' },
  { key: 'verdict', label: 'Verdict' },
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

function verdictClasses(verdict: string): string {
  switch (verdict) {
    case 'High Conviction':
      return 'border-emerald-400/45 bg-emerald-500/15 text-[#58dfb7]';
    case 'Accumulate':
      return 'border-sky-400/40 bg-sky-500/15 text-sky-300';
    case 'Watchlist':
      return 'border-amber-400/35 bg-amber-500/12 text-amber-200';
    default:
      return 'border-[rgba(165,195,205,0.2)] bg-[#142530] text-[#9cb1bb]';
  }
}

function PillarBar({ label, score }: { label: string; score: number | null }) {
  const val = score ?? 0;
  const barColor =
    val >= 75 ? 'bg-[#48d5ad]' : val >= 55 ? 'bg-sky-400' : val >= 40 ? 'bg-amber-400' : 'bg-rose-400';
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-[#8ca3ae]">{label}</span>
        <span className="font-mono-num text-[#dce8ed] font-medium">{score !== null ? val.toFixed(0) : '—'}</span>
      </div>
      <div className="h-1.5 rounded-full bg-[#132634] overflow-hidden">
        <div className={`h-full rounded-full ${barColor}`} style={{ width: `${Math.min(100, Math.max(0, val))}%` }} />
      </div>
    </div>
  );
}

function SpotlightCard({
  pick,
  inCompare,
  onToggleCompare,
}: {
  pick: PickItem;
  inCompare: boolean;
  onToggleCompare: () => void;
}) {
  return (
    <div className="rounded-xl border border-[rgba(165,195,205,0.16)] bg-gradient-to-br from-[#10222d] to-[#0b1720] p-4 flex flex-col justify-between gap-3.5 shadow-lg">
      <div className="space-y-3">
        {/* Top Row: Rank, Symbol, Score, Compare */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center justify-center rounded-md bg-[#48d5ad]/18 border border-[#48d5ad]/35 px-2 py-0.5 text-xs font-bold font-mono-num text-[#58dfb7]">
                #{pick.rank}
              </span>
              <Link
                to={`/stocks/${encodeURIComponent(pick.symbol)}`}
                className="text-lg font-bold tracking-tight text-[#eef5f7] hover:text-[#58dfb7] transition"
              >
                {pick.symbol}
              </Link>
              <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${verdictClasses(pick.verdict)}`}>
                {pick.verdict}
              </span>
            </div>
            <div className="text-xs text-[#c7d7de] truncate mt-0.5" title={pick.name}>
              {pick.name}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 mt-1">
              <Link
                to={`/sectors/${encodeURIComponent(pick.sector_name)}`}
                className="text-[11px] text-[#9eb8ff] hover:underline truncate max-w-[220px]"
              >
                {pick.sector_name}
              </Link>
              {pick.index_tags.slice(0, 3).map((tag) => (
                <span
                  key={tag}
                  className="rounded bg-[#162b38] px-1.5 py-0.2 text-[10px] font-mono-num text-[#9cb1bb]"
                >
                  {tag}
                </span>
              ))}
            </div>
          </div>

          <div className="flex flex-col items-end shrink-0 gap-1.5">
            <div className="text-right">
              <div className="text-[10px] uppercase tracking-wider text-[#78909c]">Score</div>
              <div className="text-2xl font-bold font-mono-num leading-none text-[#58dfb7]">
                {pick.conviction_score.toFixed(1)}
              </div>
            </div>
            <div className="flex items-center gap-1">
              <Link
                to={`/trading?symbol=${encodeURIComponent(pick.symbol)}&mode=paper`}
                className="h-6 inline-flex items-center gap-1 rounded-md border border-sky-400/35 bg-sky-500/12 px-2 text-[11px] font-medium text-sky-200 hover:bg-sky-500/20 transition"
                title={`Paper trade ${pick.symbol}`}
              >
                Trade
              </Link>
              <button
                type="button"
                onClick={onToggleCompare}
                className={`h-6 inline-flex items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition cursor-pointer ${
                  inCompare
                    ? 'border-[#48d5ad]/60 bg-[#48d5ad]/20 text-[#58dfb7]'
                    : 'border-[rgba(165,195,205,0.18)] bg-[#0f1f2a] text-[#9cb1bb] hover:text-white'
                }`}
              >
                {inCompare ? <Check className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                Compare
              </button>
            </div>
          </div>
        </div>

        {/* Thesis Headline */}
        <p className="text-xs font-medium text-[#dce8ed] bg-[#08131b]/70 border border-[rgba(165,195,205,0.1)] rounded-lg px-3 py-2">
          {pick.headline}
        </p>

        {/* Key Numbers Grid */}
        <div className="grid grid-cols-3 gap-2 text-xs">
          <div className="rounded-lg bg-[#09151d] px-2.5 py-1.5">
            <div className="text-[10px] text-[#78909c]">Price (PKR)</div>
            <div className="font-mono-num font-semibold text-[#eef5f7]">{fmtNumber(pick.price)}</div>
          </div>
          <div className="rounded-lg bg-[#09151d] px-2.5 py-1.5">
            <div className="text-[10px] text-[#78909c]">1Y Return</div>
            <div className={`font-mono-num font-semibold ${pctColorClass(pick.ret_1y_pct)}`}>
              {fmtPercent(pick.ret_1y_pct)}
            </div>
          </div>
          <div className="rounded-lg bg-[#09151d] px-2.5 py-1.5">
            <div className="text-[10px] text-[#78909c]">P/E · Div</div>
            <div className="font-mono-num font-semibold text-[#dce8ed]">
              {pick.pe_ratio !== null ? `${fmtNumber(pick.pe_ratio, 1)}x` : '—'} ·{' '}
              <span className="text-[#48d5ad]">{pick.dividend_yield !== null ? `${fmtNumber(pick.dividend_yield, 1)}%` : '—'}</span>
            </div>
          </div>
          <div className="rounded-lg bg-[#09151d] px-2.5 py-1.5">
            <div className="text-[10px] text-[#78909c]">Alpha vs KSE100</div>
            <div className={`font-mono-num font-semibold ${pctColorClass(pick.alpha_1y_pct)}`}>
              {fmtPercent(pick.alpha_1y_pct)}
            </div>
          </div>
          <div className="rounded-lg bg-[#09151d] px-2.5 py-1.5">
            <div className="text-[10px] text-[#78909c]">Max 1Y DD</div>
            <div className="font-mono-num font-semibold text-[#ff9c99]">
              {fmtPercent(pick.max_drawdown_1y_pct)}
            </div>
          </div>
          <div className="rounded-lg bg-[#09151d] px-2.5 py-1.5">
            <div className="text-[10px] text-[#78909c]">RSI(14) · Cap</div>
            <div className="font-mono-num font-semibold text-[#dce8ed]">
              {fmtNumber(pick.rsi_14, 0)} · {fmtCompactPKR(pick.market_cap).replace('PKR ', '')}
            </div>
          </div>
        </div>

        {/* 5-Pillar Breakdown */}
        <div className="grid grid-cols-5 gap-2 pt-1">
          <PillarBar label="Mom" score={pick.momentum_score} />
          <PillarBar label="Risk" score={pick.risk_score} />
          <PillarBar label="Value" score={pick.value_income_score} />
          <PillarBar label="Liq" score={pick.liquidity_scale_score} />
          <PillarBar label="Trend" score={pick.trend_score} />
        </div>
      </div>

      {/* Bull Reasons & Cautions */}
      <div className="space-y-2 pt-2 border-t border-[rgba(165,195,205,0.1)] text-[11px]">
        <div className="space-y-1">
          {pick.reasons.map((r, idx) => (
            <div key={idx} className="flex items-start gap-1.5 text-[#c7d7de]">
              <CheckCircle2 className="w-3.5 h-3.5 text-[#48d5ad] shrink-0 mt-0.5" />
              <span>{r}</span>
            </div>
          ))}
        </div>
        <div className="space-y-1">
          {pick.cautions.map((c, idx) => (
            <div key={idx} className="flex items-start gap-1.5 text-amber-200/90">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
              <span>{c}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function PicksPage() {
  const { hasInCompare, toggleCompare, addManyToCompare } = useAppState();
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
    const valid = picks.filter(
      (p) => p.volatility_1y_pct !== null && p.ret_1y_pct !== null
    );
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
    const tierColors: Record<string, string> = {
      'High Conviction': '#48d5ad',
      Accumulate: '#56b4ff',
      Watchlist: '#f5b942',
      Pass: '#6d828d',
    };
    const kse1y = kse100?.ret_1y_pct;

    return {
      tooltip: {
        trigger: 'item',
        backgroundColor: '#10212b',
        borderColor: 'rgba(165,195,205,0.24)',
        textStyle: { color: '#e7f0f3', fontSize: 12 },
        formatter: (params: unknown) => {
          const item = (params as { data?: { pick?: PickItem } })?.data?.pick;
          if (!item) return '';
          return [
            `<div style="font-weight:700;color:#58dfb7">#${item.rank} ${item.symbol} · Score ${item.conviction_score.toFixed(1)}</div>`,
            `<div style="color:#c7d7de;margin-bottom:4px">${item.name}</div>`,
            `<div>1Y Return: <b>${fmtPercent(item.ret_1y_pct)}</b> | Vol: <b>${fmtPercent(item.volatility_1y_pct)}</b></div>`,
            `<div>Max DD: <b>${fmtPercent(item.max_drawdown_1y_pct)}</b> | P/E: <b>${fmtNumber(item.pe_ratio, 1)}x</b> | Div: <b>${fmtNumber(item.dividend_yield, 1)}%</b></div>`,
          ].join('');
        },
      },
      legend: {
        top: 0,
        textStyle: { color: '#9cb1bb', fontSize: 11 },
      },
      grid: { left: 54, right: 24, top: 38, bottom: 42 },
      xAxis: {
        name: 'Annualized Volatility (%)',
        nameLocation: 'middle',
        nameGap: 26,
        nameTextStyle: { color: '#8ca3ae', fontSize: 11 },
        axisLabel: { color: '#8ca3ae', formatter: '{value}%' },
        splitLine: { lineStyle: { color: 'rgba(165,195,205,0.08)' } },
      },
      yAxis: {
        name: '1Y Return (%)',
        nameTextStyle: { color: '#8ca3ae', fontSize: 11 },
        axisLabel: { color: '#8ca3ae', formatter: '{value}%' },
        splitLine: { lineStyle: { color: 'rgba(165,195,205,0.08)' } },
      },
      series: Object.entries(seriesByTier).map(([tier, pts]) => ({
        name: tier,
        type: 'scatter',
        data: pts,
        symbolSize: (val: [number, number, number]) => {
          const logCap = Math.log10(Math.max(1e8, val[2] || 1e8));
          return Math.max(8, Math.min(26, (logCap - 7.8) * 5.5));
        },
        itemStyle: {
          color: tierColors[tier],
          opacity: tier === 'Pass' ? 0.45 : 0.85,
          borderColor: '#071118',
          borderWidth: 1,
        },
        label: {
          show: tier === 'High Conviction',
          position: 'top',
          formatter: (p: unknown) => {
            const pick = (p as { data?: { pick?: PickItem } })?.data?.pick;
            return pick && pick.rank <= 12 ? pick.symbol : '';
          },
          color: '#dce8ed',
          fontSize: 10,
        },
        markLine:
          tier === 'High Conviction' && kse1y !== null && kse1y !== undefined
            ? {
                silent: true,
                symbol: 'none',
                lineStyle: { color: '#f5b942', type: 'dashed', width: 1.5 },
                label: {
                  formatter: `KSE-100 1Y (${fmtPercent(kse1y)})`,
                  color: '#f5b942',
                  fontSize: 10,
                  position: 'insideEndTop',
                },
                data: [{ yAxis: kse1y }],
              }
            : undefined,
      })),
    };
  }, [picks, kse100?.ret_1y_pct]);

  const bucketLabels: Array<{ id: string; title: string; subtitle: string }> = [
    { id: 'overall', title: 'Overall Conviction', subtitle: 'Balanced 5-pillar leaders' },
    { id: 'compounders', title: 'Steady Compounders', subtitle: 'Best risk-adjusted stability' },
    { id: 'income_value', title: 'Dividend & Value', subtitle: 'Low P/E + cash yield' },
    { id: 'momentum', title: 'Momentum & Alpha', subtitle: 'Strongest KSE-100 beaters' },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-[#eef5f7] flex items-center gap-2">
              <Award className="w-6 h-6 text-[#48d5ad]" />
              Investment Picks
            </h1>
            <span className="inline-flex items-center gap-1 rounded-full border border-[#48d5ad]/35 bg-[#48d5ad]/12 px-2.5 py-0.5 text-[11px] font-semibold text-[#66e5c0]">
              <ShieldCheck className="w-3.5 h-3.5" />
              100% Deterministic · No AI
            </span>
            {isFetching && data && (
              <span className="rounded-full border border-sky-400/30 bg-sky-500/10 px-2 py-0.5 text-[10px] font-medium text-sky-300">
                Recalculating…
              </span>
            )}
          </div>
          <p className="text-xs text-[#8ca3ae] mt-1">
            Opinionated multi-factor PSX rankings across return alpha, downside risk, valuation &amp; yield, liquidity, and technical trend — with junk/defaulters filtered out.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={resetFilters}
            className="h-8 inline-flex items-center gap-1.5 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#0d1922] px-3 text-xs text-[#b8cbd3] hover:text-white cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Reset
          </button>
          <button
            type="button"
            disabled={picks.length === 0}
            onClick={compareTopFive}
            className="h-8 inline-flex items-center gap-1.5 rounded-lg bg-[#48d5ad] px-3 text-xs font-semibold text-[#061318] hover:bg-[#5ee2bc] disabled:opacity-40 cursor-pointer"
          >
            <GitCompareArrows className="w-3.5 h-3.5" /> Compare Top 5
          </button>
        </div>
      </div>

      {/* Strategy Lens Selector & Weights */}
      <div className="rounded-xl border border-[rgba(165,195,205,0.14)] bg-[#0c1821] p-4 space-y-3.5">
        <div className="flex flex-wrap items-center gap-2">
          {(data?.strategies || [
            { id: 'overall', short_label: 'Overall Conviction', label: 'Best Overall Conviction', tagline: '', description: '', weights: { momentum: 0.25, risk_adjusted: 0.22, value_income: 0.23, liquidity_scale: 0.15, trend: 0.15 } },
            { id: 'compounders', short_label: 'Steady Compounders', label: 'Risk-Adjusted Compounders', tagline: '', description: '', weights: { momentum: 0.2, risk_adjusted: 0.35, value_income: 0.2, liquidity_scale: 0.12, trend: 0.13 } },
            { id: 'income_value', short_label: 'Dividend & Value', label: 'Dividend & Value Fortress', tagline: '', description: '', weights: { momentum: 0.1, risk_adjusted: 0.18, value_income: 0.45, liquidity_scale: 0.15, trend: 0.12 } },
            { id: 'momentum', short_label: 'Momentum Leaders', label: 'Momentum & Alpha Leaders', tagline: '', description: '', weights: { momentum: 0.42, risk_adjusted: 0.15, value_income: 0.08, liquidity_scale: 0.15, trend: 0.2 } },
            { id: 'bluechip', short_label: 'KSE-100 Core', label: 'KSE-100 Core Blue-Chips', tagline: '', description: '', weights: { momentum: 0.22, risk_adjusted: 0.23, value_income: 0.25, liquidity_scale: 0.15, trend: 0.15 } },
          ]).map((prof) => {
            const active = strategy === prof.id;
            return (
              <button
                key={prof.id}
                type="button"
                onClick={() => setStrategy(prof.id)}
                className={`h-8 rounded-lg px-3 text-xs font-medium transition cursor-pointer border ${
                  active
                    ? 'bg-[#48d5ad] text-[#061318] border-[#48d5ad] font-semibold'
                    : 'bg-[#09141c] text-[#b8cbd3] border-[rgba(165,195,205,0.16)] hover:text-white hover:border-[#48d5ad]/40'
                }`}
              >
                {prof.short_label}
              </button>
            );
          })}
        </div>

        {activeProfile && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs bg-[#081219] border border-[rgba(165,195,205,0.08)] rounded-lg px-3 py-2">
            <span className="text-[#c7d7de]">{activeProfile.description}</span>
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono-num text-[#8ca3ae]">
              <span>Mom {(activeProfile.weights.momentum * 100).toFixed(0)}%</span>
              <span>·</span>
              <span>Risk {(activeProfile.weights.risk_adjusted * 100).toFixed(0)}%</span>
              <span>·</span>
              <span>Value {(activeProfile.weights.value_income * 100).toFixed(0)}%</span>
              <span>·</span>
              <span>Liq {(activeProfile.weights.liquidity_scale * 100).toFixed(0)}%</span>
              <span>·</span>
              <span>Trend {(activeProfile.weights.trend * 100).toFixed(0)}%</span>
            </div>
          </div>
        )}

        {/* Universe Filters */}
        <div className="flex flex-wrap items-center gap-3 pt-1 text-xs">
          <select
            value={sector}
            onChange={(e) => setSector(e.target.value)}
            className="h-8 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2.5 text-[#e7f0f3]"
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
            className="h-8 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2.5 text-[#e7f0f3]"
          >
            <option value={0}>Cap ≥ PKR 500M (Investable)</option>
            <option value={5_000_000_000}>Cap ≥ PKR 5B (Mid &amp; Large)</option>
            <option value={25_000_000_000}>Cap ≥ PKR 25B (Large Cap)</option>
          </select>

          <button
            type="button"
            onClick={() => setShariahOnly((v) => !v)}
            className={`h-8 rounded-lg border px-2.5 text-xs font-medium transition cursor-pointer ${
              shariahOnly
                ? 'border-[#48d5ad]/60 bg-[#48d5ad]/15 text-[#66e5c0]'
                : 'border-[rgba(165,195,205,0.18)] bg-[#09141c] text-[#9cb1bb] hover:text-white'
            }`}
          >
            Shariah Only (KMI)
          </button>

          <button
            type="button"
            onClick={() => setKse100Only((v) => !v)}
            className={`h-8 rounded-lg border px-2.5 text-xs font-medium transition cursor-pointer ${
              kse100Only
                ? 'border-[#48d5ad]/60 bg-[#48d5ad]/15 text-[#66e5c0]'
                : 'border-[rgba(165,195,205,0.18)] bg-[#09141c] text-[#9cb1bb] hover:text-white'
            }`}
          >
            KSE-100 Only
          </button>

          <button
            type="button"
            onClick={() => setExcludeOverbought((v) => !v)}
            className={`h-8 rounded-lg border px-2.5 text-xs font-medium transition cursor-pointer ${
              excludeOverbought
                ? 'border-[#48d5ad]/60 bg-[#48d5ad]/15 text-[#66e5c0]'
                : 'border-[rgba(165,195,205,0.18)] bg-[#09141c] text-[#9cb1bb] hover:text-white'
            }`}
          >
            Skip Overbought (RSI ≤ 72)
          </button>
        </div>
      </div>

      {isLoading && !data ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-24 rounded-xl bg-[#10202b] animate-pulse" />
            ))}
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-80 rounded-xl bg-[#10202b] animate-pulse" />
            ))}
          </div>
        </div>
      ) : error && !data ? (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-6 text-sm text-rose-200">
          {error instanceof Error ? error.message : 'Failed to load investment picks.'}
        </div>
      ) : data?.empty ? (
        <div className="rounded-xl border border-[rgba(165,195,205,0.14)] bg-[#0c1821] p-8 text-center text-sm text-[#8ca3ae]">
          No qualifying equities available in the local snapshot yet.
        </div>
      ) : (
        <>
          {/* KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <KpiCard
              label="Clean Investable Universe"
              value={`${summary?.filtered_count ?? 0} / ${summary?.qualified_count ?? 0}`}
              subtext={`Screened out ${summary?.excluded_non_compliant ?? 0} NC · ${summary?.excluded_corp_action ?? 0} corp-action · ${summary?.excluded_penny_or_illiquid ?? 0} penny/illiquid`}
            />
            <KpiCard
              label="High Conviction (≥74)"
              value={`${summary?.high_conviction_count ?? 0} Picks`}
              subtext={`+ ${summary?.accumulate_count ?? 0} Accumulate (62–73.9)`}
            />
            <KpiCard
              label="KSE-100 Benchmark (1Y)"
              value={fmtPercent(kse100?.ret_1y_pct)}
              delta={kse100?.ret_1y_pct}
              deltaText={`3M ${fmtPercent(kse100?.ret_3m_pct)} · 6M ${fmtPercent(kse100?.ret_6m_pct)}`}
            />
            <KpiCard
              label="Top Leading Sector"
              value={topSector ? topSector.sector : '—'}
              delta={topSector?.avg_ret_1y_pct ?? undefined}
              deltaText={
                topSector
                  ? `Avg Score ${fmtNumber(topSector.avg_conviction, 1)} · 1Y ${fmtPercent(topSector.avg_ret_1y_pct)}`
                  : undefined
              }
            />
          </div>

          {/* Top 3 Conviction Spotlight */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#eef5f7] flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-[#48d5ad]" />
                Top 3 Conviction Ideas — {activeProfile?.label}
              </h2>
              <span className="text-xs text-[#8ca3ae]">
                Scored 0–100 relative to {summary?.qualified_count ?? 0} investable PSX stocks
              </span>
            </div>
            {topThree.length === 0 ? (
              <div className="rounded-xl border border-[rgba(165,195,205,0.14)] bg-[#0c1821] p-6 text-center text-xs text-[#8ca3ae]">
                No stocks match the current filter combination. Try widening Sector, Market Cap, or RSI filters.
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                {topThree.map((pick) => (
                  <SpotlightCard
                    key={pick.symbol}
                    pick={pick}
                    inCompare={hasInCompare('stock', pick.symbol)}
                    onToggleCompare={() => toggleCompare('stock', pick.symbol)}
                  />
                ))}
              </div>
            )}
          </section>

          {/* 4 Investment Style Buckets */}
          <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
            {bucketLabels.map((bucket) => {
              const items = data?.spotlight?.[bucket.id] || [];
              const isCurrent = strategy === bucket.id;
              return (
                <div
                  key={bucket.id}
                  onClick={() => setStrategy(bucket.id)}
                  className={`rounded-xl border p-3.5 transition cursor-pointer ${
                    isCurrent
                      ? 'border-[#48d5ad]/50 bg-[#0f222d]'
                      : 'border-[rgba(165,195,205,0.14)] bg-[#0c1821] hover:border-[#48d5ad]/35'
                  }`}
                >
                  <div className="flex items-center justify-between mb-2">
                    <div>
                      <div className="text-xs font-semibold text-[#eef5f7]">{bucket.title}</div>
                      <div className="text-[11px] text-[#78909c]">{bucket.subtitle}</div>
                    </div>
                    {isCurrent && (
                      <span className="text-[10px] font-semibold text-[#58dfb7] bg-[#48d5ad]/15 px-1.5 py-0.5 rounded">
                        Active
                      </span>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    {items.length === 0 ? (
                      <div className="text-[11px] text-[#78909c]">No matches</div>
                    ) : (
                      items.map((item, idx) => (
                        <div
                          key={item.symbol}
                          className="flex items-center justify-between gap-2 rounded-lg bg-[#08131b] px-2.5 py-1.5 text-xs"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="font-mono-num text-[11px] text-[#78909c]">#{idx + 1}</span>
                            <Link
                              to={`/stocks/${encodeURIComponent(item.symbol)}`}
                              className="font-semibold text-[#58dfb7] hover:underline"
                            >
                              {item.symbol}
                            </Link>
                            <span className={`font-mono-num text-[11px] ${pctColorClass(item.ret_1y_pct)}`}>
                              {fmtPercent(item.ret_1y_pct, 1)}
                            </span>
                          </div>
                          <span className="font-mono-num font-semibold text-[#e7f0f3]">
                            {(item.bucket_score ?? item.conviction_score).toFixed(1)}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              );
            })}
          </section>

          {/* Risk vs Return Scatter + Sector Leadership */}
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
            <div className="xl:col-span-2">
              <EChartBox
                title="Risk vs. 1Y Return Landscape (Top 120 Ranked)"
                subtitle="Top-left = highest return with lowest volatility · Bubble size = Market Cap · Click a point to open stock"
                height={360}
                option={scatterOption}
                filename="psx-picks-risk-return"
                onPointClick={(params) => {
                  const pick = (params?.data as { pick?: PickItem } | undefined)?.pick;
                  if (pick?.symbol) {
                    navigate(`/stocks/${encodeURIComponent(pick.symbol)}`);
                  }
                }}
              />
            </div>

            <div className="rounded-xl border border-[rgba(165,195,205,0.14)] bg-[#0c1821] flex flex-col overflow-hidden">
              <div className="px-4 py-3 border-b border-[rgba(165,195,205,0.1)] flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-[#eef5f7] flex items-center gap-1.5">
                    <Layers className="w-4 h-4 text-[#9eb8ff]" />
                    Leading Sectors by Score
                  </h3>
                  <p className="text-[11px] text-[#8ca3ae]">Click a sector to filter the leaderboard</p>
                </div>
                {sector && (
                  <button
                    type="button"
                    onClick={() => setSector('')}
                    className="text-[11px] text-[#48d5ad] hover:underline cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
              <div className="flex-1 overflow-y-auto max-h-[340px] divide-y divide-[rgba(165,195,205,0.06)]">
                {(data?.sector_leaders || []).slice(0, 14).map((sec) => {
                  const active = sector === sec.sector;
                  return (
                    <button
                      key={sec.sector}
                      type="button"
                      onClick={() => setSector(active ? '' : sec.sector)}
                      className={`w-full flex items-center justify-between gap-2 px-4 py-2 text-left text-xs transition cursor-pointer ${
                        active ? 'bg-[#48d5ad]/14' : 'hover:bg-[#11232f]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-[#e7f0f3] truncate">{sec.sector}</div>
                        <div className="text-[10px] text-[#78909c]">
                          {sec.stocks} stocks · Div {sec.avg_div_yield_pct !== null ? `${fmtNumber(sec.avg_div_yield_pct, 1)}%` : '—'}
                        </div>
                      </div>
                      <div className="text-right shrink-0 font-mono-num">
                        <div className="font-semibold text-[#58dfb7]">{fmtNumber(sec.avg_conviction, 1)}</div>
                        <div className={`text-[10px] ${pctColorClass(sec.avg_ret_1y_pct)}`}>
                          {fmtPercent(sec.avg_ret_1y_pct, 1)} 1Y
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
            title={`Full Conviction Leaderboard — ${activeProfile?.short_label ?? 'Ranked'}`}
            subtitle={`${picks.length.toLocaleString()} ranked PSX equities`}
            rows={picks}
            columns={LEADERBOARD_COLUMNS}
            defaultSortKey="conviction_score"
            defaultSortDir="desc"
            defaultPageSize={25}
            filename={`psx-investment-picks-${strategy}`}
          />

          {/* Transparent Methodology Footer */}
          <div className="rounded-xl border border-[rgba(165,195,205,0.12)] bg-[#09141c] px-4 py-3 text-xs text-[#8ca3ae] flex items-start gap-2.5">
            <Info className="w-4 h-4 text-[#48d5ad] shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="font-semibold text-[#c7d7de]">
                How rankings work (pure quantitative math, zero AI)
              </div>
              <p>{data?.methodology_note}</p>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
