import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  Award,
  BarChart3,
  Database,
  Filter,
  GitCompareArrows,
  Grid2x2,
  Layers,
  Link2,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  TrendingUp,
  Wallet,
  Wrench,
  X,
} from 'lucide-react';
import { useAppState } from '../state/AppStateContext';
import { RANGE_OPTIONS, type AiScope } from '../types';
import { AiAnalystPanel } from './AiAnalystPanel';
import { CommandPalette } from './CommandPalette';

const NAV_ITEMS = [
  { to: '/', label: 'Overview', icon: Activity, end: true },
  { to: '/picks', label: 'Top Picks', icon: Award },
  { to: '/trading', label: 'Paper & Trades', icon: Wallet },
  { to: '/ops', label: 'Ops & Tax', icon: Wrench },
  { to: '/map', label: 'Market Map', icon: Grid2x2 },
  { to: '/sectors', label: 'Sectors', icon: Layers },
  { to: '/stocks/OGDC', matchPrefix: '/stocks', label: 'Stock View', icon: TrendingUp },
  { to: '/compare', label: 'Compare', icon: GitCompareArrows },
  { to: '/screener', label: 'Screener', icon: Filter },
  { to: '/coverage', label: 'Data & Coverage', icon: Database },
];

export function Layout({ children }: { children: React.ReactNode }) {
  const {
    range,
    setRange,
    customStart,
    customEnd,
    setCustomDates,
    syncRanges,
    setSyncRanges,
    compareTray,
    removeFromCompare,
    clearCompare,
    compareDrawerOpen,
    setCompareDrawerOpen,
    aiDrawerOpen,
    setAiDrawerOpen,
    setCommandPaletteOpen,
    refreshBanner,
    dismissRefreshBanner,
    triggerSnapshotRefresh,
    health,
  } = useAppState();

  const navigate = useNavigate();
  const location = useLocation();
  const freshnessLabel = health.data?.freshness?.label || 'Loading market status…';
  const isRefreshing = refreshBanner.status === 'running' || refreshBanner.status === 'queued';

  const aiContext = (() => {
    const path = location.pathname;
    if (path.startsWith('/stocks/')) {
      const sym = decodeURIComponent(path.slice('/stocks/'.length).split('/')[0] || 'OGDC').toUpperCase();
      return { scope: 'stock' as AiScope, symbol: sym };
    }
    if (path.startsWith('/sectors/')) {
      const sec = decodeURIComponent(path.slice('/sectors/'.length));
      return { scope: 'sector' as AiScope, sector: sec || undefined };
    }
    if (path.startsWith('/sectors')) {
      return { scope: 'sector' as AiScope };
    }
    if (path.startsWith('/compare')) {
      return { scope: 'compare' as AiScope, entities: compareTray.map((item) => item.token) };
    }
    return { scope: 'market' as AiScope };
  })();

  return (
    <div className="min-h-screen flex flex-col">
      {/* Top Primary Navigation */}
      <header className="sticky top-0 z-40 border-b border-[rgba(165,195,205,0.14)] bg-[#08131c]/92 backdrop-blur-md">
        <div className="max-w-[1600px] mx-auto px-4 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3 py-2.5">
            <div className="flex items-center gap-4 min-w-0">
              <NavLink to="/" className="flex items-center gap-2.5 shrink-0">
                <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-[#48d5ad] to-[#1a7a68] flex items-center justify-center text-[#061217] shadow-sm">
                  <BarChart3 className="w-4 h-4 stroke-[2.4]" />
                </div>
                <div className="leading-tight">
                  <div className="text-sm font-bold tracking-tight text-[#eef5f7]">PSX Analyzer</div>
                  <div className="text-[10px] text-[#78909c] hidden sm:block">Pakistan Stock Exchange</div>
                </div>
              </NavLink>

              <nav className="flex items-center gap-1 overflow-x-auto py-0.5">
                {NAV_ITEMS.map((item) => {
                  const Icon = item.icon;
                  return (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      end={item.end}
                      className={({ isActive }) => {
                        const active =
                          item.matchPrefix && typeof window !== 'undefined'
                            ? window.location.pathname.startsWith(item.matchPrefix)
                            : isActive;
                        return `inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition ${
                          active
                            ? 'bg-[#48d5ad]/15 text-[#66e5c0] border border-[#48d5ad]/30'
                            : 'text-[#9cb1bb] hover:text-white hover:bg-white/5 border border-transparent'
                        }`;
                      }}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      {item.label}
                    </NavLink>
                  );
                })}
              </nav>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setCommandPaletteOpen(true)}
                className="h-8 inline-flex items-center gap-2 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#0c1922] px-3 text-xs text-[#9cb1bb] hover:text-white hover:border-[#48d5ad]/40 transition cursor-pointer"
              >
                <Search className="w-3.5 h-3.5 text-[#48d5ad]" />
                <span className="hidden md:inline">Search ticker or sector…</span>
                <span className="md:hidden">Search</span>
                <kbd className="hidden sm:inline-block rounded bg-[#142632] px-1.5 py-0.5 text-[10px] font-mono-num text-[#8ca3ae]">
                  ⌘K
                </kbd>
              </button>

              <button
                type="button"
                onClick={() => setAiDrawerOpen(true)}
                className={`h-8 inline-flex items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition cursor-pointer ${
                  aiDrawerOpen
                    ? 'border-[#48d5ad]/55 bg-[#48d5ad]/18 text-[#66e5c0]'
                    : 'border-[rgba(165,195,205,0.18)] bg-[#0c1922] text-[#b8cbd3] hover:text-white hover:border-[#48d5ad]/45'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5 text-[#48d5ad]" />
                <span className="hidden sm:inline">AI Analyst</span>
              </button>

              <button
                type="button"
                onClick={() => setCompareDrawerOpen(true)}
                className={`h-8 inline-flex items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition cursor-pointer ${
                  compareTray.length > 0
                    ? 'border-[#48d5ad]/45 bg-[#48d5ad]/12 text-[#66e5c0]'
                    : 'border-[rgba(165,195,205,0.18)] bg-[#0c1922] text-[#b8cbd3] hover:text-white'
                }`}
              >
                <GitCompareArrows className="w-3.5 h-3.5" />
                Compare
                <span className="rounded-full bg-[#152a36] px-1.5 py-0.2 text-[11px] font-mono-num">
                  {compareTray.length}
                </span>
              </button>

              <button
                type="button"
                disabled={isRefreshing}
                onClick={triggerSnapshotRefresh}
                title={`Data freshness: ${freshnessLabel}`}
                className="h-8 inline-flex items-center gap-1.5 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#0c1922] px-2.5 text-xs font-medium text-[#b8cbd3] hover:text-white hover:border-[#48d5ad]/40 disabled:opacity-50 transition cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-[#48d5ad]' : ''}`} />
                <span className="hidden xl:inline">Refresh</span>
              </button>
            </div>
          </div>

          {/* Secondary Global Range & Freshness Strip */}
          <div className="flex flex-wrap items-center justify-between gap-2 py-2 border-t border-[rgba(165,195,205,0.08)] text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] uppercase tracking-wider text-[#78909c] mr-1">Range</span>
              <div className="inline-flex flex-wrap items-center gap-1">
                {RANGE_OPTIONS.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => setRange(opt)}
                    className={`h-6 px-2 rounded-md text-[11px] font-medium transition cursor-pointer ${
                      range === opt
                        ? 'bg-[#48d5ad] text-[#061318] font-semibold'
                        : 'bg-[#0f1f29] text-[#9cb1bb] hover:text-white hover:bg-[#152a37]'
                    }`}
                  >
                    {opt}
                  </button>
                ))}
              </div>
              {range === 'Custom' && (
                <div className="flex items-center gap-1.5 ml-2">
                  <input
                    type="date"
                    value={customStart}
                    onChange={(e) => setCustomDates(e.target.value, customEnd)}
                    className="h-6 rounded border border-[rgba(165,195,205,0.2)] bg-[#09141c] px-1.5 text-[11px] text-[#e7f0f3]"
                  />
                  <span className="text-[#78909c]">→</span>
                  <input
                    type="date"
                    value={customEnd}
                    onChange={(e) => setCustomDates(customStart, e.target.value)}
                    className="h-6 rounded border border-[rgba(165,195,205,0.2)] bg-[#09141c] px-1.5 text-[11px] text-[#e7f0f3]"
                  />
                </div>
              )}
              <button
                type="button"
                onClick={() => setSyncRanges(!syncRanges)}
                title="Keep the same date range when switching workspaces"
                className={`ml-1 h-6 inline-flex items-center gap-1 rounded-md px-2 text-[11px] border transition cursor-pointer ${
                  syncRanges
                    ? 'border-[#48d5ad]/40 bg-[#48d5ad]/12 text-[#66e5c0]'
                    : 'border-transparent text-[#78909c] hover:text-[#b8cbd3]'
                }`}
              >
                <Link2 className="w-3 h-3" />
                Sync ranges
              </button>
            </div>

            <div className="flex items-center gap-3 text-[11px] text-[#8ca3ae]">
              {health.data?.worker_alive && (
                <span className="inline-flex items-center gap-1.5 text-[#58dfb7]">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#48d5ad] animate-pulse" />
                  Sync worker active
                </span>
              )}
              <span className="font-mono-num">As of {freshnessLabel}</span>
            </div>
          </div>
        </div>
      </header>

      {/* Snapshot Refresh Status Banner */}
      {refreshBanner.status !== 'idle' && (
        <div className="max-w-[1600px] w-full mx-auto px-4 sm:px-6 pt-3">
          <div
            className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-2 text-xs ${
              refreshBanner.status === 'error' || refreshBanner.status === 'timeout'
                ? 'border-amber-400/35 bg-amber-500/10 text-amber-200'
                : refreshBanner.status === 'complete'
                  ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200'
                  : 'border-sky-400/35 bg-sky-500/10 text-sky-200'
            }`}
          >
            <span>{refreshBanner.message}</span>
            <button
              type="button"
              onClick={dismissRefreshBanner}
              className="opacity-75 hover:opacity-100 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Main Workspace Container */}
      <main className="flex-1 max-w-[1600px] w-full mx-auto px-4 sm:px-6 py-5">{children}</main>

      {/* Compare Tray Slide-over Drawer */}
      {compareDrawerOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-[2px]"
          onClick={() => setCompareDrawerOpen(false)}
        >
          <aside
            className="w-full max-w-sm bg-[#0b1720] border-l border-[rgba(165,195,205,0.18)] h-full flex flex-col shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-3.5 border-b border-[rgba(165,195,205,0.12)]">
              <div>
                <h2 className="text-sm font-semibold text-[#eef5f7]">Compare Tray</h2>
                <p className="text-xs text-[#8ca3ae]">
                  Collect stocks and sectors across workspaces
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCompareDrawerOpen(false)}
                className="text-[#8ca3ae] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-2">
              {compareTray.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[rgba(165,195,205,0.2)] p-6 text-center text-xs text-[#8ca3ae]">
                  Tray is empty. Click the <span className="text-[#58dfb7] font-semibold">+</span> button
                  on any table row, map tile, stock, or sector to add it here.
                </div>
              ) : (
                compareTray.map((item) => (
                  <div
                    key={item.token}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[rgba(165,195,205,0.14)] bg-[#10202b] px-3 py-2"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setCompareDrawerOpen(false);
                        navigate(
                          item.kind === 'stock'
                            ? `/stocks/${encodeURIComponent(item.value)}`
                            : `/sectors/${encodeURIComponent(item.value)}`
                        );
                      }}
                      className="flex items-center gap-2 text-left min-w-0 cursor-pointer hover:underline"
                    >
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase ${
                          item.kind === 'stock'
                            ? 'bg-[#48d5ad]/15 text-[#58dfb7]'
                            : 'bg-[#8da4ff]/15 text-[#9eb8ff]'
                        }`}
                      >
                        {item.kind}
                      </span>
                      <span className="text-xs font-medium text-[#e7f0f3] truncate">
                        {item.value}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => removeFromCompare(item.token)}
                      className="text-[#78909c] hover:text-[#ff7875] cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>

            <div className="p-4 border-t border-[rgba(165,195,205,0.12)] flex items-center gap-2">
              <button
                type="button"
                disabled={compareTray.length === 0}
                onClick={() => {
                  setCompareDrawerOpen(false);
                  navigate('/compare');
                }}
                className="flex-1 h-9 rounded-lg bg-[#48d5ad] text-[#061318] text-xs font-semibold hover:bg-[#5ee2bc] disabled:opacity-40 transition cursor-pointer"
              >
                Open Compare Workspace ({compareTray.length})
              </button>
              {compareTray.length > 0 && (
                <button
                  type="button"
                  onClick={clearCompare}
                  title="Clear all items"
                  className="h-9 px-3 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#10202a] text-[#ff7875] hover:bg-[#ff7875]/10 transition cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* AI Analyst Slide-over Drawer */}
      {aiDrawerOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-[2px]"
          onClick={() => setAiDrawerOpen(false)}
        >
          <aside
            className="w-full max-w-xl bg-[#0b1720] border-l border-[rgba(165,195,205,0.18)] h-full flex flex-col shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-3.5 border-b border-[rgba(165,195,205,0.12)]">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-[#48d5ad]/15 border border-[#48d5ad]/30 flex items-center justify-center text-[#58dfb7]">
                  <Sparkles className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-[#eef5f7]">PSX AI Analyst</h2>
                  <p className="text-[11px] text-[#8ca3ae]">
                    Context-aware quantitative Q&amp;A (runs only when sent)
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setAiDrawerOpen(false)}
                className="text-[#8ca3ae] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 min-h-0 p-4 flex flex-col">
              <AiAnalystPanel
                scope={aiContext.scope}
                symbol={aiContext.symbol}
                sector={aiContext.sector}
                entities={aiContext.entities}
                compact
              />
            </div>
          </aside>
        </div>
      )}

      <CommandPalette />
    </div>
  );
}
