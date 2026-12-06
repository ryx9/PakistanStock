import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { RANGE_OPTIONS, type CompareItem, type CompareKind, type RangePreset } from '../types';

export type PageKey =
  | 'overview'
  | 'map'
  | 'sectors'
  | 'stock'
  | 'compare'
  | 'screener'
  | 'coverage';

const PAGE_DEFAULTS: Record<PageKey, RangePreset> = {
  overview: '1D',
  map: '1D',
  sectors: '1Y',
  stock: '1Y',
  compare: '1Y',
  screener: '1D',
  coverage: '1Y',
};

function getPageKey(pathname: string): PageKey {
  if (pathname.startsWith('/map')) return 'map';
  if (pathname.startsWith('/sectors')) return 'sectors';
  if (pathname.startsWith('/stocks')) return 'stock';
  if (pathname.startsWith('/compare')) return 'compare';
  if (pathname.startsWith('/screener')) return 'screener';
  if (pathname.startsWith('/coverage')) return 'coverage';
  return 'overview';
}

function defaultCustomDates(): { start: string; end: string } {
  const end = new Date();
  const start = new Date(end);
  start.setDate(start.getDate() - 90);
  return {
    start: start.toISOString().slice(0, 10),
    end: end.toISOString().slice(0, 10),
  };
}

interface RefreshBanner {
  status: 'idle' | 'running' | 'queued' | 'complete' | 'timeout' | 'error';
  message?: string;
}

interface AppStateValue {
  pageKey: PageKey;
  range: RangePreset;
  setRange: (next: RangePreset) => void;
  customStart: string;
  customEnd: string;
  setCustomDates: (start: string, end: string) => void;
  syncRanges: boolean;
  setSyncRanges: (sync: boolean) => void;
  compareTray: CompareItem[];
  hasInCompare: (kind: CompareKind, value: string) => boolean;
  addToCompare: (kind: CompareKind, value: string) => void;
  addManyToCompare: (items: Array<{ kind: CompareKind; value: string }>) => void;
  removeFromCompare: (token: string) => void;
  toggleCompare: (kind: CompareKind, value: string) => void;
  clearCompare: () => void;
  compareDrawerOpen: boolean;
  setCompareDrawerOpen: (open: boolean) => void;
  aiDrawerOpen: boolean;
  setAiDrawerOpen: (open: boolean) => void;
  commandPaletteOpen: boolean;
  setCommandPaletteOpen: (open: boolean) => void;
  refreshBanner: RefreshBanner;
  dismissRefreshBanner: () => void;
  triggerSnapshotRefresh: () => Promise<void>;
  health: ReturnType<typeof useQuery<Awaited<ReturnType<typeof api.health>>>>;
}

const AppStateContext = createContext<AppStateValue | null>(null);

const TRAY_STORAGE_KEY = 'psx_compare_tray_v1';

function parseTrayTokens(raw: string | null): CompareItem[] {
  if (!raw) return [];
  const items: CompareItem[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    const idx = trimmed.indexOf(':');
    if (idx <= 0) continue;
    const kind = trimmed.slice(0, idx);
    const value = trimmed.slice(idx + 1);
    if ((kind === 'stock' || kind === 'sector') && value && !seen.has(trimmed)) {
      seen.add(trimmed);
      items.push({ token: trimmed, kind, value });
    }
  }
  return items;
}

export function AppStateProvider({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const pageKey = getPageKey(location.pathname);

  const [perPageRanges, setPerPageRanges] = useState<Record<PageKey, RangePreset>>(() => {
    const urlRange = searchParams.get('range') as RangePreset | null;
    const initial = { ...PAGE_DEFAULTS };
    if (urlRange && RANGE_OPTIONS.includes(urlRange)) {
      initial[pageKey] = urlRange;
    }
    return initial;
  });

  const [syncRanges, setSyncRangesState] = useState<boolean>(false);
  const defaults = useMemo(() => defaultCustomDates(), []);
  const [customStart, setCustomStart] = useState<string>(
    searchParams.get('from') || defaults.start
  );
  const [customEnd, setCustomEnd] = useState<string>(searchParams.get('to') || defaults.end);

  const [compareTray, setCompareTray] = useState<CompareItem[]>(() => {
    const fromUrl = parseTrayTokens(searchParams.get('compare'));
    if (fromUrl.length > 0) return fromUrl;
    try {
      return parseTrayTokens(localStorage.getItem(TRAY_STORAGE_KEY));
    } catch {
      return [];
    }
  });

  const [compareDrawerOpen, setCompareDrawerOpen] = useState(false);
  const [aiDrawerOpen, setAiDrawerOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [refreshBanner, setRefreshBanner] = useState<RefreshBanner>({ status: 'idle' });

  const health = useQuery({
    queryKey: ['health'],
    queryFn: api.health,
    staleTime: 30_000,
  });

  const range = perPageRanges[pageKey];

  // Sync URL range/from/to if present on navigation
  useEffect(() => {
    const urlRange = searchParams.get('range') as RangePreset | null;
    if (urlRange && RANGE_OPTIONS.includes(urlRange) && urlRange !== perPageRanges[pageKey]) {
      setPerPageRanges((prev) => ({ ...prev, [pageKey]: urlRange }));
    }
    const urlFrom = searchParams.get('from');
    const urlTo = searchParams.get('to');
    if (urlFrom) setCustomStart(urlFrom);
    if (urlTo) setCustomEnd(urlTo);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname]);

  // Persist compare tray to localStorage and URL
  useEffect(() => {
    const serialized = compareTray.map((item) => item.token).join(',');
    try {
      localStorage.setItem(TRAY_STORAGE_KEY, serialized);
    } catch {
      // ignore storage errors
    }
    const currentUrlCompare = searchParams.get('compare') || '';
    if (currentUrlCompare === serialized) {
      return;
    }
    setSearchParams(
      (prev) => {
        if ((prev.get('compare') || '') === serialized) {
          return prev;
        }
        const next = new URLSearchParams(prev);
        if (serialized) {
          next.set('compare', serialized);
        } else {
          next.delete('compare');
        }
        return next;
      },
      { replace: true }
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compareTray]);

  const setRange = useCallback(
    (next: RangePreset) => {
      setPerPageRanges((prev) => {
        if (syncRanges) {
          return {
            overview: next,
            map: next,
            sectors: next,
            stock: next,
            compare: next,
            screener: next,
            coverage: next,
          };
        }
        return { ...prev, [pageKey]: next };
      });
      setSearchParams(
        (prev) => {
          const params = new URLSearchParams(prev);
          params.set('range', next);
          if (next === 'Custom') {
            params.set('from', customStart);
            params.set('to', customEnd);
          } else {
            params.delete('from');
            params.delete('to');
          }
          return params;
        },
        { replace: true }
      );
    },
    [customEnd, customStart, pageKey, setSearchParams, syncRanges]
  );

  const setCustomDates = useCallback(
    (start: string, end: string) => {
      const [lo, hi] = start <= end ? [start, end] : [end, start];
      setCustomStart(lo);
      setCustomEnd(hi);
      setSearchParams(
        (prev) => {
          const params = new URLSearchParams(prev);
          params.set('range', 'Custom');
          params.set('from', lo);
          params.set('to', hi);
          return params;
        },
        { replace: true }
      );
    },
    [setSearchParams]
  );

  const setSyncRanges = useCallback(
    (sync: boolean) => {
      setSyncRangesState(sync);
      if (sync) {
        const current = perPageRanges[pageKey];
        setPerPageRanges({
          overview: current,
          map: current,
          sectors: current,
          stock: current,
          compare: current,
          screener: current,
          coverage: current,
        });
      }
    },
    [pageKey, perPageRanges]
  );

  const hasInCompare = useCallback(
    (kind: CompareKind, value: string) =>
      compareTray.some((item) => item.token === `${kind}:${value}`),
    [compareTray]
  );

  const addToCompare = useCallback((kind: CompareKind, value: string) => {
    const token = `${kind}:${value}`;
    setCompareTray((prev) =>
      prev.some((i) => i.token === token) ? prev : [...prev, { token, kind, value }]
    );
  }, []);

  const addManyToCompare = useCallback(
    (items: Array<{ kind: CompareKind; value: string }>) => {
      setCompareTray((prev) => {
        const seen = new Set(prev.map((i) => i.token));
        const next = [...prev];
        for (const item of items) {
          const token = `${item.kind}:${item.value}`;
          if (!seen.has(token)) {
            seen.add(token);
            next.push({ token, kind: item.kind, value: item.value });
          }
        }
        return next;
      });
    },
    []
  );

  const removeFromCompare = useCallback((token: string) => {
    setCompareTray((prev) => prev.filter((item) => item.token !== token));
  }, []);

  const toggleCompare = useCallback((kind: CompareKind, value: string) => {
    const token = `${kind}:${value}`;
    setCompareTray((prev) =>
      prev.some((i) => i.token === token)
        ? prev.filter((i) => i.token !== token)
        : [...prev, { token, kind, value }]
    );
  }, []);

  const clearCompare = useCallback(() => {
    setCompareTray([]);
  }, []);

  // Global keyboard shortcut: Cmd/Ctrl+K or '/' opens command palette
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen((open) => !open);
        return;
      }
      if (
        e.key === '/' &&
        !(e.target instanceof HTMLInputElement) &&
        !(e.target instanceof HTMLTextAreaElement) &&
        !(e.target instanceof HTMLSelectElement)
      ) {
        e.preventDefault();
        setCommandPaletteOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const triggerSnapshotRefresh = useCallback(async () => {
    setRefreshBanner({ status: 'running', message: 'Refreshing PSX market snapshot…' });
    try {
      const result = await api.refreshSnapshot();
      if (result.status === 'complete') {
        setRefreshBanner({
          status: 'complete',
          message: `Snapshot updated (${result.rows?.toLocaleString() ?? 0} rows).`,
        });
        await queryClient.invalidateQueries();
        return;
      }
      const requestedAt = result.requested_at!;
      setRefreshBanner({
        status: 'queued',
        message: 'Queued for background sync worker; waiting for completion…',
      });
      const started = Date.now();
      const poll = async (): Promise<void> => {
        if (Date.now() - started > 60_000) {
          setRefreshBanner({
            status: 'timeout',
            message: 'Refresh did not complete within 60s; showing latest saved snapshot.',
          });
          return;
        }
        try {
          const check = await api.refreshStatus(requestedAt);
          if (check.status === 'complete') {
            setRefreshBanner({
              status: 'complete',
              message: 'Latest market snapshot saved.',
            });
            await queryClient.invalidateQueries();
            return;
          }
        } catch {
          // keep polling briefly
        }
        setTimeout(poll, 2000);
      };
      setTimeout(poll, 2000);
    } catch (err) {
      setRefreshBanner({
        status: 'error',
        message: err instanceof Error ? err.message : 'Snapshot refresh failed.',
      });
    }
  }, [queryClient]);

  const dismissRefreshBanner = useCallback(() => {
    setRefreshBanner({ status: 'idle' });
  }, []);

  return (
    <AppStateContext.Provider
      value={{
        pageKey,
        range,
        setRange,
        customStart,
        customEnd,
        setCustomDates,
        syncRanges,
        setSyncRanges,
        compareTray,
        hasInCompare,
        addToCompare,
        addManyToCompare,
        removeFromCompare,
        toggleCompare,
        clearCompare,
        compareDrawerOpen,
        setCompareDrawerOpen,
        aiDrawerOpen,
        setAiDrawerOpen,
        commandPaletteOpen,
        setCommandPaletteOpen,
        refreshBanner,
        dismissRefreshBanner,
        triggerSnapshotRefresh,
        health,
      }}
    >
      {children}
    </AppStateContext.Provider>
  );
}

export function useAppState(): AppStateValue {
  const ctx = useContext(AppStateContext);
  if (!ctx) throw new Error('useAppState must be used inside AppStateProvider');
  return ctx;
}
