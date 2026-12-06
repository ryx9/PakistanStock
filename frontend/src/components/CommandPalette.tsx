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
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/65 backdrop-blur-sm pt-20 px-4"
      onClick={() => setCommandPaletteOpen(false)}
    >
      <div
        className="w-full max-w-xl rounded-2xl border border-[rgba(165,195,205,0.22)] bg-[#0c1922] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-[rgba(165,195,205,0.12)]">
          <Search className="w-4 h-4 text-[#48d5ad]" />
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
            placeholder="Jump to ticker, company, or sector… (OGDC, LUCK, Cement)"
            className="flex-1 bg-transparent text-sm text-[#eef5f7] placeholder-[#6e8692] focus:outline-none"
          />
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(false)}
            className="text-[#8ca3ae] hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-96 overflow-y-auto divide-y divide-[rgba(165,195,205,0.06)]">
          {results.length === 0 ? (
            <div className="py-10 text-center text-sm text-[#8ca3ae]">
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
                    className={`w-full flex items-center justify-between gap-3 px-4 py-2.5 text-left transition cursor-pointer ${
                      active ? 'bg-[#142b38]' : 'hover:bg-[#10222d]'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-[#48d5ad]/12 text-[#58dfb7] shrink-0">
                        <Building2 className="w-3.5 h-3.5" />
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-[#58dfb7]">{item.symbol}</span>
                          <span className="text-xs text-[#e7f0f3] truncate">{item.name}</span>
                        </div>
                        <div className="text-[11px] text-[#8ca3ae] truncate">{item.sector}</div>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-xs font-mono-num text-[#dce8ed]">
                        {item.price !== null ? `PKR ${fmtNumber(item.price)}` : '—'}
                      </div>
                      <div className="text-[10px] text-[#78909c]">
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
                  className={`w-full flex items-center justify-between gap-3 px-4 py-2.5 text-left transition cursor-pointer ${
                    active ? 'bg-[#142b38]' : 'hover:bg-[#10222d]'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-[#8da4ff]/14 text-[#9eb8ff] shrink-0">
                      <Layers className="w-3.5 h-3.5" />
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#9eb8ff] truncate">{item.sector}</div>
                      <div className="text-[11px] text-[#8ca3ae]">Sector Workspace</div>
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between px-4 py-2 border-t border-[rgba(165,195,205,0.1)] bg-[#09141c] text-[11px] text-[#78909c]">
          <span>Use ↑ ↓ to navigate · Enter to open</span>
          <span>Esc to close</span>
        </div>
      </div>
    </div>
  );
}
