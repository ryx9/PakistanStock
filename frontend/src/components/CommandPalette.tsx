import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { Building2, Layers, Search, X } from 'lucide-react';
import { api } from '../api';
import { useAppState } from '../state/AppStateContext';
import { fmtNumber } from '../utils/format';

type SearchResult =
  | { kind: 'stock'; symbol: string; name: string; sector: string; price: number | null; sessions: number }
  | { kind: 'sector'; sector: string };

export function CommandPalette() {
  const { commandPaletteOpen, setCommandPaletteOpen, health } = useAppState();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const navigate = useNavigate();

  const { data: catalogData } = useQuery({
    queryKey: ['catalog'],
    queryFn: () => api.catalog('', true),
    staleTime: 5 * 60_000,
    enabled: commandPaletteOpen,
  });

  useEffect(() => {
    if (commandPaletteOpen) {
      setQuery('');
      setActiveIndex(0);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [commandPaletteOpen]);

  const results = useMemo<SearchResult[]>(() => {
    const q = query.trim().toLowerCase();
    const items = catalogData?.items || [];
    const sectors = health.data?.sectors || [];

    const matchedSectors: SearchResult[] = sectors
      .filter((s) => !q || s.toLowerCase().includes(q))
      .slice(0, q ? 5 : 4)
      .map((sector) => ({ kind: 'sector', sector }));

    const matchedStocks: SearchResult[] = items
      .filter((item) => {
        if (!q) return true;
        return (
          item.symbol.toLowerCase().includes(q) ||
          item.name.toLowerCase().includes(q) ||
          item.sector.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (!q) return b.sessions - a.sessions;
        const aExact = a.symbol.toLowerCase() === q ? 0 : a.symbol.toLowerCase().startsWith(q) ? 1 : 2;
        const bExact = b.symbol.toLowerCase() === q ? 0 : b.symbol.toLowerCase().startsWith(q) ? 1 : 2;
        if (aExact !== bExact) return aExact - bExact;
        return b.sessions - a.sessions;
      })
      .slice(0, 14)
      .map((item) => ({
        kind: 'stock',
        symbol: item.symbol,
        name: item.name,
        sector: item.sector,
        price: item.latest_close,
        sessions: item.sessions,
      }));

    return [...matchedStocks, ...matchedSectors];
  }, [catalogData, health.data?.sectors, query]);

  const selectResult = (item: SearchResult) => {
    setCommandPaletteOpen(false);
    if (item.kind === 'stock') {
      navigate(`/stocks/${encodeURIComponent(item.symbol)}`);
    } else {
      navigate(`/sectors/${encodeURIComponent(item.sector)}`);
    }
  };

  if (!commandPaletteOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Search ticker or sector"
      className="fixed inset-0 z-50 flex items-start justify-center bg-[var(--ink)]/30 pt-20 px-4"
      onClick={() => setCommandPaletteOpen(false)}
    >
      <div
        className="terminal-panel w-full max-w-xl overflow-hidden bg-[var(--bg)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 px-3 py-2.5 border-b border-[var(--border)]">
          <Search className="w-4 h-4 text-muted shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setCommandPaletteOpen(false);
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIndex((i) => Math.min(results.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIndex((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter' && results[activeIndex]) {
                e.preventDefault();
                selectResult(results[activeIndex]);
              }
            }}
            placeholder="Jump to ticker, company, or sector…"
            className="flex-1 bg-transparent text-[14px] text-[var(--ink)] placeholder:text-muted focus:outline-none"
          />
          <button
            type="button"
            aria-label="Close search"
            onClick={() => setCommandPaletteOpen(false)}
            className="text-muted hover:text-[var(--ink)] cursor-pointer p-1"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-96 overflow-y-auto divide-y divide-[var(--border)]">
          {results.length === 0 ? (
            <div className="py-8 text-center text-[13px] text-muted">
              No matching stocks or sectors found.
            </div>
          ) : (
            results.map((item, idx) => {
              const active = idx === activeIndex;
              if (item.kind === 'stock') {
                return (
                  <button
                    key={`stock-${item.symbol}`}
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => selectResult(item)}
                    className={`w-full flex items-center justify-between gap-3 px-3 py-2 text-left cursor-pointer ${
                      active ? 'bg-[var(--hover)]' : ''
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Building2 className="w-3.5 h-3.5 text-muted shrink-0" />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-[13px] font-semibold text-[var(--ink)]">{item.symbol}</span>
                          <span className="text-[13px] text-muted truncate">{item.name}</span>
                        </div>
                        <div className="text-[11px] text-muted truncate">{item.sector}</div>
                      </div>
                    </div>
                    <div className="text-right shrink-0 tabular-nums">
                      <div className="text-[13px] text-[var(--ink)]">
                        {item.price !== null ? `PKR ${fmtNumber(item.price)}` : '—'}
                      </div>
                      <div className="text-[11px] text-muted">
                        {item.sessions > 0 ? `${item.sessions.toLocaleString()} bars` : 'No history'}
                      </div>
                    </div>
                  </button>
                );
              }
              return (
                <button
                  key={`sector-${item.sector}`}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => selectResult(item)}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 text-left cursor-pointer ${
                    active ? 'bg-[var(--hover)]' : ''
                  }`}
                >
                  <Layers className="w-3.5 h-3.5 text-muted shrink-0" />
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold text-[var(--ink)] truncate">{item.sector}</div>
                    <div className="text-[11px] text-muted">Sector</div>
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between px-3 py-1.5 border-t border-[var(--border)] text-[11px] text-muted">
          <span>↑ ↓ navigate · Enter open</span>
          <span>Esc close</span>
        </div>
      </div>
    </div>
  );
}
