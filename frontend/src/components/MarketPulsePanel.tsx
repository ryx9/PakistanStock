import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { AlertTriangle, ExternalLink, RefreshCw } from 'lucide-react';
import { api } from '../api';
import { fmtNumber, fmtPercent, pctColorClass } from '../utils/format';

interface MarketPulsePanelProps {
  symbol?: string;
}

type PulseTab = 'radar' | 'news' | 'rotation';
type NewsFilter = 'all' | 'focus' | 'macro' | 'earnings';

const KIND_LABELS: Record<string, string> = {
  entry_setup: 'Setup',
  volume_spike: 'Volume',
  circuit_lock: 'Lock',
  pending_ca: 'Corp Action',
  upcoming_ex_date: 'Ex-Date',
  filing: 'Filing',
  alert: 'Alert',
};

function fmtShortTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return iso.slice(0, 16).replace('T', ' ');
}

export function MarketPulsePanel({ symbol }: MarketPulsePanelProps) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<PulseTab>(symbol ? 'news' : 'radar');
  const [newsFilter, setNewsFilter] = useState<NewsFilter>('all');
  const [refreshNote, setRefreshNote] = useState<string | null>(null);

  const radarQuery = useQuery({
    queryKey: ['radar'],
    queryFn: () => api.radar(true),
    enabled: !symbol,
    staleTime: 120_000,
  });

  const symbolNewsQuery = useQuery({
    queryKey: ['symbol-news', symbol],
    queryFn: () => api.news({ symbol, limit: 15 }),
    enabled: Boolean(symbol),
    staleTime: 120_000,
  });

  const refreshMutation = useMutation({
    mutationFn: () => api.refreshNews(true),
    onSuccess: (res) => {
      setRefreshNote(
        res.errors?.length
          ? `Fetched ${res.inserted} new (${res.errors.length} feed error)`
          : `Fetched ${res.inserted} new headline(s)`
      );
      void qc.invalidateQueries({ queryKey: ['radar'] });
      if (symbol) void qc.invalidateQueries({ queryKey: ['symbol-news', symbol] });
    },
    onError: (err) => {
      setRefreshNote(err instanceof Error ? err.message : 'News refresh failed');
    },
  });

  // Compact single-symbol news view for StockViewPage
  if (symbol) {
    const items = symbolNewsQuery.data?.items || [];
    return (
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
          <span className="text-[var(--ink-muted)]">
            Matched PSX news for <strong className="text-[var(--ink)]">{symbol}</strong>
            {symbolNewsQuery.data?.last_fetched_at && (
              <> · Updated {fmtShortTime(symbolNewsQuery.data.last_fetched_at)} UTC</>
            )}
          </span>
          <div className="flex items-center gap-2">
            {refreshNote && <span className="text-[var(--ink-muted)]">{refreshNote}</span>}
            <button
              type="button"
              disabled={refreshMutation.isPending}
              onClick={() => refreshMutation.mutate()}
              className="terminal-btn h-7 px-2.5 text-[12px] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${refreshMutation.isPending ? 'animate-spin' : ''}`} />
              Refresh News
            </button>
          </div>
        </div>

        {symbolNewsQuery.isLoading ? (
          <div className="text-[13px] text-[var(--ink-muted)] py-3">Loading news…</div>
        ) : items.length === 0 ? (
          <div className="text-[13px] text-[var(--ink-muted)] py-3">
            No recent Pakistani business headlines matched {symbol}. Click Refresh News to pull latest RSS feeds.
          </div>
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {items.map((item) => (
              <article key={item.id} className="py-2.5 space-y-1">
                <div className="flex items-start justify-between gap-3">
                  <a
                    href={item.source_url}
                    target="_blank"
                    rel="noreferrer"
                    className="terminal-link text-[13px] font-medium leading-snug"
                  >
                    {item.title}
                  </a>
                  <ExternalLink className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[var(--ink-muted)]" />
                </div>
                {item.summary && (
                  <p className="text-[12px] text-[var(--ink-muted)] line-clamp-2">{item.summary}</p>
                )}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--ink-muted)] tabular-nums">
                  <span>{item.source_label}</span>
                  <span>{fmtShortTime(item.published_at)}</span>
                  <span className="uppercase">{item.category}</span>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    );
  }

  const radar = radarQuery.data;
  const notices = radar?.notices || [];
  const allNews = radar?.news || [];
  const filteredNews = allNews.filter((it) => {
    if (newsFilter === 'focus') return it.touches_portfolio || it.touches_watchlist;
    if (newsFilter === 'macro') return it.category === 'macro' || it.category === 'market';
    if (newsFilter === 'earnings') return it.category === 'earnings' || it.category === 'dividend';
    return true;
  });
  const rotationSectors = radar?.sector_rotation?.sectors || [];

  return (
    <section className="border-t border-[var(--border)] pt-2">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)]">
        <div className="flex items-center overflow-x-auto">
          {(
            [
              ['radar', `Worth Noticing (${notices.length})`],
              ['news', `PSX News (${allNews.length})`],
              ['rotation', `Sector Rotation (${rotationSectors.length})`],
            ] as Array<[PulseTab, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`h-10 px-3 first:pl-0 text-[13px] border-b-2 cursor-pointer whitespace-nowrap transition-colors ${
                tab === id
                  ? 'border-[var(--ink)] text-[var(--ink)] font-semibold'
                  : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 py-1.5 text-[12px]">
          {refreshNote && <span className="text-[var(--ink-muted)] hidden sm:inline">{refreshNote}</span>}
          {radar?.news_last_fetched_at && !refreshNote && (
            <span className="text-[var(--ink-muted)] tabular-nums hidden md:inline">
              Feeds: {fmtShortTime(radar.news_last_fetched_at)} UTC
            </span>
          )}
          <button
            type="button"
            disabled={refreshMutation.isPending}
            onClick={() => refreshMutation.mutate()}
            className="terminal-ghost h-7 px-2.5 text-[12px] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3 h-3 ${refreshMutation.isPending ? 'animate-spin' : ''}`} />
            Refresh Feeds
          </button>
        </div>
      </div>

      <div className="pt-3">
        {radarQuery.isLoading ? (
          <div className="space-y-2.5 py-2">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="terminal-skeleton h-8 w-full" />
            ))}
          </div>
        ) : radarQuery.isError ? (
          <div className="flex items-center gap-2 text-[13px]">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>Could not load Market Pulse radar.</span>
          </div>
        ) : tab === 'radar' ? (
          notices.length === 0 ? (
            <div className="text-[13px] text-[var(--ink-muted)] py-3">
              No tape anomalies, actionable setups, or pending corporate actions detected right now.
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)] max-h-[340px] overflow-y-auto pr-1">
              {notices.slice(0, 18).map((n, idx) => (
                <div key={`${n.kind}-${n.symbol || idx}-${idx}`} className="py-2 flex flex-wrap items-start justify-between gap-2 text-[13px]">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="border border-[var(--border)] rounded-[4px] px-1.5 py-0.2 text-[11px] uppercase tracking-wider text-[var(--ink-muted)]">
                        {KIND_LABELS[n.kind] || n.kind}
                      </span>
                      {n.in_focus && (
                        <span className="border border-[var(--ink)] rounded-[4px] px-1.5 py-0.2 text-[11px] font-medium">
                          Held / Watched
                        </span>
                      )}
                      {n.symbol ? (
                        <Link to={`/stocks/${encodeURIComponent(n.symbol)}`} className="terminal-link font-medium">
                          {n.title}
                        </Link>
                      ) : (
                        <span className="font-medium">{n.title}</span>
                      )}
                    </div>
                    <div className="text-[12px] text-[var(--ink-muted)] tabular-nums">{n.detail}</div>
                  </div>
                  {n.source_url && (
                    <a href={n.source_url} target="_blank" rel="noreferrer" className="terminal-link text-[12px] shrink-0">
                      Source
                    </a>
                  )}
                </div>
              ))}
            </div>
          )
        ) : tab === 'news' ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['all', 'All Relevant'],
                  ['focus', 'My Holdings & Watchlist'],
                  ['macro', 'Macro & PSX'],
                  ['earnings', 'Earnings & Dividends'],
                ] as Array<[NewsFilter, string]>
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setNewsFilter(id)}
                  className={`h-7 px-2.5 text-[12px] rounded-[4px] border cursor-pointer ${
                    newsFilter === id
                      ? 'bg-[var(--ink)] text-[var(--bg)] border-[var(--ink)] font-medium'
                      : 'border-[var(--border)] text-[var(--ink-muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {filteredNews.length === 0 ? (
              <div className="text-[13px] text-[var(--ink-muted)] py-3">
                No headlines match this filter yet. Click Refresh Feeds to pull Business Recorder, Dawn, and Tribune RSS.
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-subtle)] max-h-[340px] overflow-y-auto pr-1">
                {filteredNews.slice(0, 20).map((item) => (
                  <article key={item.id} className="py-2.5 space-y-1">
                    <div className="flex items-start justify-between gap-3">
                      <a
                        href={item.source_url}
                        target="_blank"
                        rel="noreferrer"
                        className="terminal-link text-[13px] font-medium leading-snug"
                      >
                        {item.title}
                      </a>
                      <ExternalLink className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[var(--ink-muted)]" />
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-[var(--ink-muted)] tabular-nums">
                      <span>{item.source_label}</span>
                      <span>{fmtShortTime(item.published_at)}</span>
                      <span className="uppercase">{item.category}</span>
                      {(item.touches_portfolio || item.touches_watchlist) && (
                        <span className="text-[var(--ink)] font-semibold">
                          {item.touches_portfolio ? 'In Portfolio' : 'Monitored'}
                        </span>
                      )}
                      {item.matched_symbols.slice(0, 5).map((sym) => (
                        <Link
                          key={sym}
                          to={`/stocks/${encodeURIComponent(sym)}`}
                          className="border border-[var(--border)] rounded-[3px] px-1.5 py-0 text-[var(--ink)] hover:bg-[var(--hover)]"
                        >
                          {sym}
                        </Link>
                      ))}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
        ) : rotationSectors.length === 0 ? (
          <div className="text-[13px] text-[var(--ink-muted)] py-3">Not enough history to compute sector rotation.</div>
        ) : (
          <div className="overflow-x-auto max-h-[340px] overflow-y-auto">
            <table className="terminal-table">
              <thead>
                <tr>
                  <th className="sticky-col text-left">Sector</th>
                  <th className="text-left">Quadrant</th>
                  <th className="text-right">RS 3M vs KSE100</th>
                  <th className="text-right">RS Mom</th>
                  <th className="text-right">&gt; SMA50</th>
                  <th className="text-left">Top Pick</th>
                  <th className="text-left">Macro / Setup</th>
                </tr>
              </thead>
              <tbody>
                {rotationSectors.map((sec) => (
                  <tr key={sec.sector} className="tabular-nums">
                    <td className="sticky-col font-medium">
                      <Link to={`/sectors/${encodeURIComponent(sec.sector)}`} className="terminal-link">
                        {sec.sector}
                      </Link>
                    </td>
                    <td className="font-medium">{sec.quadrant}</td>
                    <td className={`text-right ${pctColorClass(sec.rs_3m_pct)}`}>{fmtPercent(sec.rs_3m_pct)}</td>
                    <td className={`text-right ${pctColorClass(sec.rs_momentum)}`}>{fmtPercent(sec.rs_momentum)}</td>
                    <td className="text-right">{fmtNumber(sec.breadth_above_sma50_pct, 0)}%</td>
                    <td>
                      <Link to={`/stocks/${encodeURIComponent(sec.top_symbol)}`} className="terminal-link font-semibold">
                        {sec.top_symbol}
                      </Link>{' '}
                      <span className="text-[12px] text-[var(--ink-muted)]">{sec.top_score.toFixed(1)}</span>
                    </td>
                    <td className="text-[12px] text-[var(--ink-muted)]">
                      {[sec.top_setup, ...(sec.macro_tags || [])].filter(Boolean).join(' · ') || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
