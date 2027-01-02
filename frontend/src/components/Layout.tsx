import { useEffect, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  Award,
  Check,
  Database,
  Filter,
  GitCompareArrows,
  Grid2x2,
  Layers,
  Link2,
  MessageSquare,
  Monitor,
  Moon,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  Star,
  Sun,
  Trash2,
  Wallet,
  Wrench,
  X,
} from 'lucide-react';
import { useAppState } from '../state/AppStateContext';
import { useTheme, type ThemePreference } from '../state/ThemeContext';
import { RANGE_OPTIONS, type AiScope } from '../types';
import { AiAnalystPanel } from './AiAnalystPanel';
import { CommandPalette } from './CommandPalette';

interface NavEntry {
  to: string;
  label: string;
  icon: typeof Activity;
  end?: boolean;
  matchPrefix?: string;
}

const NAV_GROUPS: Array<{ title: string; items: NavEntry[] }> = [
  {
    title: 'Market',
    items: [
      { to: '/', label: 'Overview', icon: Activity, end: true },
      { to: '/map', label: 'Map', icon: Grid2x2 },
      { to: '/sectors', label: 'Sectors', icon: Layers, matchPrefix: '/sectors' },
    ],
  },
  {
    title: 'Research',
    items: [
      { to: '/picks', label: 'Top Picks', icon: Award },
      { to: '/watchlist', label: 'Monitor', icon: Star },
      { to: '/screener', label: 'Screener', icon: Filter },
      { to: '/compare', label: 'Compare', icon: GitCompareArrows },
    ],
  },
  {
    title: 'Portfolio',
    items: [{ to: '/trading', label: 'Paper & Trades', icon: Wallet }],
  },
  {
    title: 'System',
    items: [
      { to: '/ops', label: 'Ops & Tax', icon: Wrench },
      { to: '/coverage', label: 'Data & Coverage', icon: Database },
    ],
  },
];

const MOBILE_PRIMARY: NavEntry[] = [
  { to: '/', label: 'Overview', icon: Activity, end: true },
  { to: '/picks', label: 'Picks', icon: Award },
  { to: '/screener', label: 'Screener', icon: Filter },
  { to: '/trading', label: 'Trading', icon: Wallet },
];

const MOBILE_MORE_LINKS: NavEntry[] = [
  { to: '/watchlist', label: 'Monitor', icon: Star },
  { to: '/map', label: 'Map', icon: Grid2x2 },
  { to: '/sectors', label: 'Sectors', icon: Layers, matchPrefix: '/sectors' },
  { to: '/compare', label: 'Compare', icon: GitCompareArrows },
  { to: '/ops', label: 'Ops & Tax', icon: Wrench },
  { to: '/coverage', label: 'Data & Coverage', icon: Database },
];

const THEME_OPTIONS: Array<{ mode: ThemePreference; label: string; icon: typeof Sun }> = [
  { mode: 'light', label: 'Light', icon: Sun },
  { mode: 'dark', label: 'Dark', icon: Moon },
  { mode: 'system', label: 'System', icon: Monitor },
];

const SIDEBAR_KEY = 'psx_sidebar_collapsed_v1';

function isRangeRoute(pathname: string): boolean {
  if (pathname === '/') return true;
  if (pathname.startsWith('/map')) return true;
  if (pathname.startsWith('/sectors')) return true;
  if (pathname.startsWith('/stocks')) return true;
  if (pathname.startsWith('/compare')) return true;
  if (pathname.startsWith('/screener')) return true;
  return false;
}

function getPageTitle(pathname: string): string {
  if (pathname === '/') return 'Overview';
  if (pathname.startsWith('/map')) return 'Market Map';
  if (pathname.startsWith('/sectors/')) {
    const sec = decodeURIComponent(pathname.slice('/sectors/'.length));
    return sec || 'Sector';
  }
  if (pathname.startsWith('/sectors')) return 'Sectors';
  if (pathname.startsWith('/stocks/')) {
    const sym = decodeURIComponent(pathname.slice('/stocks/'.length).split('/')[0] || '');
    return sym ? sym.toUpperCase() : 'Stock';
  }
  if (pathname.startsWith('/picks')) return 'Top Picks';
  if (pathname.startsWith('/watchlist')) return 'Monitor';
  if (pathname.startsWith('/screener')) return 'Screener';
  if (pathname.startsWith('/compare')) return 'Compare';
  if (pathname.startsWith('/trading')) return 'Paper & Trades';
  if (pathname.startsWith('/ops')) return 'Ops & Tax';
  if (pathname.startsWith('/coverage')) return 'Data & Coverage';
  return 'PSX Terminal';
}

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
  const { preference: themeMode, setPreference: setThemeMode } = useTheme();

  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SIDEBAR_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [moreOpen, setMoreOpen] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_KEY, sidebarCollapsed ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  }, [sidebarCollapsed]);

  const navigate = useNavigate();
  const location = useLocation();
  const pathname = location.pathname;
  const pageTitle = getPageTitle(pathname);
  const showRangeControls = isRangeRoute(pathname);
  const freshnessLabel = health.data?.freshness?.label || 'Loading…';
  const isRefreshing = refreshBanner.status === 'running' || refreshBanner.status === 'queued';

  const isRouteActive = (item: NavEntry) => {
    if (item.end) return pathname === item.to;
    if (item.matchPrefix) return pathname === item.matchPrefix || pathname.startsWith(`${item.matchPrefix}/`);
    return pathname === item.to || pathname.startsWith(`${item.to}/`);
  };

  const moreRouteActive = MOBILE_MORE_LINKS.some((item) => isRouteActive(item)) || pathname.startsWith('/stocks/');

  const aiContext = (() => {
    if (pathname.startsWith('/stocks/')) {
      const sym = decodeURIComponent(pathname.slice('/stocks/'.length).split('/')[0] || 'OGDC').toUpperCase();
      return { scope: 'stock' as AiScope, symbol: sym };
    }
    if (pathname.startsWith('/sectors/')) {
      const sec = decodeURIComponent(pathname.slice('/sectors/'.length));
      return { scope: 'sector' as AiScope, sector: sec || undefined };
    }
    if (pathname.startsWith('/sectors')) {
      return { scope: 'sector' as AiScope };
    }
    if (pathname.startsWith('/compare')) {
      return { scope: 'compare' as AiScope, entities: compareTray.map((item) => item.token) };
    }
    return { scope: 'market' as AiScope };
  })();

  return (
    <div className="min-h-screen flex bg-[var(--bg)] text-[var(--ink)]">
      {/* Desktop Collapsible Sidebar */}
      <aside
        className={`hidden md:flex flex-col shrink-0 sticky top-0 h-screen border-r border-[var(--border)] bg-[var(--bg)] select-none transition-[width] duration-150 ${
          sidebarCollapsed ? 'w-[56px]' : 'w-[204px]'
        }`}
      >
        <div
          className={`h-13 flex items-center border-b border-[var(--border)] shrink-0 ${
            sidebarCollapsed ? 'justify-center px-2' : 'justify-between px-4'
          }`}
        >
          {!sidebarCollapsed && (
            <NavLink to="/" className="text-[13px] font-semibold tracking-tight text-[var(--ink)] truncate">
              PSX Terminal
            </NavLink>
          )}
          <button
            type="button"
            onClick={() => setSidebarCollapsed((c) => !c)}
            title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="terminal-ghost w-7 h-7 inline-flex items-center justify-center cursor-pointer"
          >
            {sidebarCollapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
          </button>
        </div>

        <nav aria-label="Primary navigation" className="flex-1 overflow-y-auto py-3">
          {NAV_GROUPS.map((group) => (
            <div key={group.title} className="mb-4">
              {!sidebarCollapsed && (
                <div className="px-4 pb-1.5 text-[10px] font-medium uppercase tracking-[0.07em] text-[var(--ink-muted)]">
                  {group.title}
                </div>
              )}
              <div className="flex flex-col gap-0.5">
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const active = isRouteActive(item);
                  return (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      end={item.end}
                      title={sidebarCollapsed ? item.label : undefined}
                      className={`h-8 flex items-center gap-2.5 text-[13px] border-l-2 whitespace-nowrap transition-colors ${
                        sidebarCollapsed ? 'justify-center px-0' : 'px-3.5'
                      } ${
                        active
                          ? 'border-[var(--ink)] text-[var(--ink)] font-semibold'
                          : 'border-transparent text-[var(--ink-muted)] font-normal hover:text-[var(--ink)] hover:bg-[var(--surface-hover)]'
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" />
                      {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
                    </NavLink>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        {/* Docked Compare & AI Triggers */}
        <div className="border-t border-[var(--border)] py-2.5 flex flex-col gap-0.5 shrink-0">
          <button
            type="button"
            onClick={() => setCompareDrawerOpen(true)}
            title="Compare tray"
            className={`h-8 flex items-center gap-2.5 text-[13px] cursor-pointer text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-hover)] transition-colors ${
              sidebarCollapsed ? 'justify-center px-0' : 'justify-between px-4'
            }`}
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <GitCompareArrows className="w-4 h-4 shrink-0" />
              {!sidebarCollapsed && <span className="truncate">Compare tray</span>}
            </span>
            {!sidebarCollapsed && (
              <span className="text-[12px] tabular-nums text-[var(--ink-muted)]">{compareTray.length}</span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setAiDrawerOpen(true)}
            title="AI Research Agent (runs only when sent)"
            className={`h-8 flex items-center gap-2.5 text-[13px] cursor-pointer text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-hover)] transition-colors ${
              sidebarCollapsed ? 'justify-center px-0' : 'px-4'
            }`}
          >
            <MessageSquare className="w-4 h-4 shrink-0" />
            {!sidebarCollapsed && <span className="truncate">AI Agent</span>}
          </button>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Compact Top Bar */}
        <header className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--bg)]">
          <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 h-13 flex items-center justify-between gap-3">
            <h1 className="text-[18px] font-semibold tracking-[-0.015em] text-[var(--ink)] truncate leading-none">
              {pageTitle}
            </h1>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setCommandPaletteOpen(true)}
                aria-label="Search tickers or sectors"
                className="terminal-btn h-8 px-2.5 text-[13px] text-[var(--ink-muted)] hover:text-[var(--ink)] inline-flex items-center gap-2 cursor-pointer"
              >
                <Search className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden lg:inline">Search ticker…</span>
                <kbd className="hidden sm:inline border border-[var(--border)] rounded px-1 text-[11px] tabular-nums text-[var(--ink-muted)]">
                  ⌘K
                </kbd>
              </button>

              <span
                className="hidden xl:inline text-[12px] text-[var(--ink-muted)] tabular-nums whitespace-nowrap px-1.5"
                title={`Last updated: ${freshnessLabel}`}
              >
                {health.data?.worker_alive ? 'Live · ' : ''}
                {freshnessLabel}
              </span>

              <button
                type="button"
                disabled={isRefreshing}
                onClick={triggerSnapshotRefresh}
                title={`Refresh market snapshot (As of ${freshnessLabel})`}
                aria-label="Refresh market snapshot"
                className="terminal-ghost h-8 px-2.5 text-[13px] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                <span className="hidden lg:inline">Refresh</span>
              </button>

              {/* Theme Switch (Light / Dark / System) */}
              <div
                role="group"
                aria-label="Theme mode"
                className="hidden sm:inline-flex items-center border border-[var(--border)] rounded overflow-hidden"
              >
                {THEME_OPTIONS.map((opt) => {
                  const Icon = opt.icon;
                  const active = themeMode === opt.mode;
                  return (
                    <button
                      key={opt.mode}
                      type="button"
                      onClick={() => setThemeMode(opt.mode)}
                      title={`${opt.label} theme`}
                      aria-label={`${opt.label} theme`}
                      aria-pressed={active}
                      className={`h-8 w-8 inline-flex items-center justify-center cursor-pointer border-r last:border-r-0 border-[var(--border)] ${
                        active
                          ? 'bg-[var(--ink)] text-[var(--bg)]'
                          : 'bg-[var(--bg)] text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-hover)]'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Conditional Range Strip — rendered only on routes that consume range */}
          {showRangeControls && (
            <div className="hidden md:block border-t border-[var(--border-subtle)]">
              <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-2 px-4 sm:px-6 lg:px-8 py-1.5 text-[12px]">
                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-[var(--ink-muted)] mr-1.5 uppercase tracking-[0.06em] text-[10px] font-medium">Range</span>
                  {RANGE_OPTIONS.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => setRange(opt)}
                      className={`h-6 px-2 rounded cursor-pointer border text-[12px] tabular-nums transition-colors ${
                        range === opt
                          ? 'border-[var(--ink)] bg-[var(--ink)] text-[var(--bg)] font-medium'
                          : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-hover)]'
                      }`}
                    >
                      {opt}
                    </button>
                  ))}
                  {range === 'Custom' && (
                    <div className="flex items-center gap-1 ml-2">
                      <input
                        type="date"
                        value={customStart}
                        onChange={(e) => setCustomDates(e.target.value, customEnd)}
                        className="terminal-input h-6 px-1.5 text-[12px] tabular-nums"
                      />
                      <span className="text-[var(--ink-muted)]">–</span>
                      <input
                        type="date"
                        value={customEnd}
                        onChange={(e) => setCustomDates(customStart, e.target.value)}
                        className="terminal-input h-6 px-1.5 text-[12px] tabular-nums"
                      />
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => setSyncRanges(!syncRanges)}
                    title="Keep the same date range when switching workspaces"
                    aria-pressed={syncRanges}
                    className={`ml-2 h-6 px-2 rounded inline-flex items-center gap-1 border cursor-pointer text-[12px] transition-colors ${
                      syncRanges
                        ? 'border-[var(--ink)] text-[var(--ink)] font-medium'
                        : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-hover)]'
                    }`}
                  >
                    <Link2 className="w-3 h-3" />
                    Sync ranges
                  </button>
                </div>
                <span className="xl:hidden text-[12px] text-[var(--ink-muted)] tabular-nums">
                  As of {freshnessLabel}
                </span>
              </div>
            </div>
          )}
        </header>

        {/* Snapshot Refresh Status Banner */}
        {refreshBanner.status !== 'idle' && (
          <div className="max-w-[1440px] w-full mx-auto px-4 sm:px-6 lg:px-8 pt-4">
            <div className="flex items-center justify-between gap-3 rounded border border-[var(--border)] bg-[var(--surface-subtle)] px-3.5 py-2 text-[13px] text-[var(--ink)]">
              <span className="inline-flex items-center gap-2 min-w-0">
                {refreshBanner.status === 'error' || refreshBanner.status === 'timeout' ? (
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                ) : refreshBanner.status === 'complete' ? (
                  <Check className="w-4 h-4 shrink-0" />
                ) : (
                  <RefreshCw className="w-4 h-4 shrink-0 animate-spin" />
                )}
                <span className="truncate">{refreshBanner.message}</span>
              </span>
              <button
                type="button"
                onClick={dismissRefreshBanner}
                aria-label="Dismiss notification"
                className="text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* Main Workspace Container */}
        <main className="flex-1 min-w-0 w-full max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-6 pb-20 md:pb-10">
          {children}
        </main>
      </div>

      {/* Mobile Bottom Navigation Bar */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-30 h-14 border-t border-[var(--border)] bg-[var(--bg)] grid grid-cols-5"
      >
        {MOBILE_PRIMARY.map((item) => {
          const Icon = item.icon;
          const active = isRouteActive(item);
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] border-t-2 ${
                active
                  ? 'border-[var(--ink)] text-[var(--ink)] font-semibold'
                  : 'border-transparent text-[var(--ink-muted)]'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{item.label}</span>
            </NavLink>
          );
        })}
        <button
          type="button"
          onClick={() => setMoreOpen(true)}
          aria-label="More navigation and settings"
          className={`flex flex-col items-center justify-center gap-0.5 text-[11px] border-t-2 cursor-pointer ${
            moreRouteActive || moreOpen
              ? 'border-[var(--ink)] text-[var(--ink)] font-semibold'
              : 'border-transparent text-[var(--ink-muted)]'
          }`}
        >
          <MoreHorizontal className="w-4 h-4" />
          <span>More</span>
        </button>
      </nav>

      {/* Mobile More Sheet */}
      {moreOpen && (
        <div
          className="md:hidden fixed inset-0 z-50 flex flex-col justify-end bg-black/50"
          onClick={() => setMoreOpen(false)}
        >
          <div
            className="bg-[var(--bg)] border-t border-[var(--border)] max-h-[82vh] overflow-y-auto px-4 pt-3 pb-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[var(--border)] pb-2">
              <span className="text-[14px] font-semibold">More</span>
              <button
                type="button"
                onClick={() => setMoreOpen(false)}
                aria-label="Close menu"
                className="text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-1">
              {MOBILE_MORE_LINKS.map((item) => {
                const Icon = item.icon;
                const active = isRouteActive(item);
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    onClick={() => setMoreOpen(false)}
                    className={`h-10 px-2 rounded flex items-center gap-3 text-[14px] border-l-2 ${
                      active
                        ? 'border-[var(--ink)] bg-[var(--surface-hover)] font-semibold text-[var(--ink)]'
                        : 'border-transparent text-[var(--ink-muted)]'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    {item.label}
                  </NavLink>
                );
              })}
            </div>

            <div className="border-t border-[var(--border)] pt-3 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  setCompareDrawerOpen(true);
                }}
                className="terminal-btn h-9 px-3 text-[13px] inline-flex items-center justify-center gap-2"
              >
                <GitCompareArrows className="w-4 h-4" />
                Tray ({compareTray.length})
              </button>
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  setAiDrawerOpen(true);
                }}
                className="terminal-btn h-9 px-3 text-[13px] inline-flex items-center justify-center gap-2"
              >
                <MessageSquare className="w-4 h-4" />
                AI Analyst
              </button>
            </div>

            {showRangeControls && (
              <div className="border-t border-[var(--border)] pt-3 space-y-2">
                <div className="text-[11px] uppercase tracking-wider text-[var(--ink-muted)]">Date Range</div>
                <div className="flex flex-wrap gap-1.5">
                  {RANGE_OPTIONS.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => setRange(opt)}
                      className={`h-8 px-2.5 rounded border text-[13px] cursor-pointer ${
                        range === opt
                          ? 'bg-[var(--ink)] text-[var(--bg)] border-[var(--ink)] font-medium'
                          : 'border-[var(--border)] text-[var(--ink-muted)]'
                      }`}
                    >
                      {opt}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setSyncRanges(!syncRanges)}
                  className={`h-8 px-2.5 rounded border text-[13px] inline-flex items-center gap-1.5 cursor-pointer ${
                    syncRanges ? 'border-[var(--ink)] text-[var(--ink)] font-medium' : 'border-[var(--border)] text-[var(--ink-muted)]'
                  }`}
                >
                  <Link2 className="w-3.5 h-3.5" />
                  Sync ranges
                </button>
              </div>
            )}

            <div className="border-t border-[var(--border)] pt-3 space-y-2">
              <div className="text-[11px] uppercase tracking-wider text-[var(--ink-muted)]">Theme</div>
              <div className="grid grid-cols-3 gap-1.5">
                {THEME_OPTIONS.map((opt) => {
                  const Icon = opt.icon;
                  const active = themeMode === opt.mode;
                  return (
                    <button
                      key={opt.mode}
                      type="button"
                      onClick={() => setThemeMode(opt.mode)}
                      className={`h-9 rounded border text-[13px] inline-flex items-center justify-center gap-1.5 cursor-pointer ${
                        active
                          ? 'bg-[var(--ink)] text-[var(--bg)] border-[var(--ink)] font-medium'
                          : 'border-[var(--border)] text-[var(--ink-muted)]'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="text-[12px] text-[var(--ink-muted)] tabular-nums">
              As of {freshnessLabel}
            </div>
          </div>
        </div>
      )}

      {/* Compare Tray Slide-over Drawer */}
      {compareDrawerOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/50"
          onClick={() => setCompareDrawerOpen(false)}
        >
          <aside
            className="w-full max-w-sm bg-[var(--bg)] border-l border-[var(--border)] h-full flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border)]">
              <div>
                <h2 className="text-[14px] font-semibold text-[var(--ink)]">Compare Tray</h2>
                <p className="text-[12px] text-[var(--ink-muted)]">Stocks and sectors across workspaces</p>
              </div>
              <button
                type="button"
                onClick={() => setCompareDrawerOpen(false)}
                aria-label="Close compare tray"
                className="text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-2">
              {compareTray.length === 0 ? (
                <div className="rounded border border-dashed border-[var(--border)] p-6 text-center text-[13px] text-[var(--ink-muted)]">
                  Tray is empty. Click <strong className="text-[var(--ink)]">+</strong> on any row, tile, stock, or
                  sector to add it here.
                </div>
              ) : (
                compareTray.map((item) => (
                  <div
                    key={item.token}
                    className="flex items-center justify-between gap-2 rounded border border-[var(--border)] px-3 py-2"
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
                      className="flex items-center gap-2 text-left min-w-0 cursor-pointer terminal-link"
                    >
                      <span className="border border-[var(--border)] rounded px-1.5 py-0.5 text-[11px] uppercase text-[var(--ink-muted)]">
                        {item.kind}
                      </span>
                      <span className="text-[13px] font-medium truncate">{item.value}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => removeFromCompare(item.token)}
                      aria-label={`Remove ${item.value}`}
                      className="text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>

            <div className="p-4 border-t border-[var(--border)] flex items-center gap-2">
              <button
                type="button"
                disabled={compareTray.length === 0}
                onClick={() => {
                  setCompareDrawerOpen(false);
                  navigate('/compare');
                }}
                className="terminal-btn-primary flex-1 h-9 text-[13px] disabled:opacity-40"
              >
                Open Compare ({compareTray.length})
              </button>
              {compareTray.length > 0 && (
                <button
                  type="button"
                  onClick={clearCompare}
                  title="Clear all items"
                  aria-label="Clear compare tray"
                  className="terminal-btn h-9 px-3 text-[var(--ink-muted)] hover:text-[var(--ink)]"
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
          className="fixed inset-0 z-50 flex justify-end bg-black/50"
          onClick={() => setAiDrawerOpen(false)}
        >
          <aside
            className="w-full max-w-xl bg-[var(--bg)] border-l border-[var(--border)] h-full flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border)]">
              <div className="flex items-center gap-2">
                <MessageSquare className="w-4 h-4 text-[var(--ink)]" />
                <div>
                  <h2 className="text-[14px] font-semibold text-[var(--ink)]">PSX AI Analyst</h2>
                  <p className="text-[12px] text-[var(--ink-muted)]">Runs only when you send a prompt</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setAiDrawerOpen(false)}
                aria-label="Close AI analyst"
                className="text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer p-1"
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
