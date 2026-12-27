import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  Columns3,
  Download,
  Filter,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { useAppState } from '../state/AppStateContext';
import {
  downloadCsv,
  fmtCompactNumber,
  fmtCompactPKR,
  fmtNumber,
  fmtPercent,
  pctColorClass,
} from '../utils/format';

export interface TableColumn {
  key: string;
  label: string;
  align?: 'left' | 'right';
  format?: 'text' | 'number' | 'price' | 'pkr_compact' | 'compact' | 'percent' | 'integer' | 'boolean';
  decimals?: number;
  linkType?: 'stock' | 'sector';
}

interface DataTableProps<T extends object> {
  rows: T[];
  columns?: TableColumn[];
  title?: string;
  subtitle?: string;
  defaultPageSize?: number;
  filename?: string;
  compareKind?: 'stock' | 'sector';
  compareKey?: string;
  defaultSortKey?: string;
  defaultSortDir?: 'asc' | 'desc';
  emptyMessage?: string;
  headerActions?: React.ReactNode;
}

const KNOWN_LABELS: Record<string, Partial<TableColumn>> = {
  symbol: { label: 'Symbol', linkType: 'stock', align: 'left' },
  name: { label: 'Company', align: 'left' },
  sector_name: { label: 'Sector', linkType: 'sector', align: 'left' },
  sector: { label: 'Sector', linkType: 'sector', align: 'left' },
  price: { label: 'Price (PKR)', format: 'price', align: 'right' },
  close: { label: 'Close', format: 'price', align: 'right' },
  open: { label: 'Open', format: 'price', align: 'right' },
  high: { label: 'High', format: 'price', align: 'right' },
  low: { label: 'Low', format: 'price', align: 'right' },
  change_pct: { label: '1D %', format: 'percent', align: 'right' },
  period_return_pct: { label: 'Return %', format: 'percent', align: 'right' },
  return_pct: { label: 'Return %', format: 'percent', align: 'right' },
  daily_return_pct: { label: 'Daily %', format: 'percent', align: 'right' },
  market_cap: { label: 'Market Cap', format: 'pkr_compact', align: 'right' },
  volume_avg_30d: { label: '30d Avg Vol', format: 'compact', align: 'right' },
  avg_volume_30d: { label: '30d Avg Vol', format: 'compact', align: 'right' },
  volume: { label: 'Volume', format: 'compact', align: 'right' },
  estimated_value_30d: { label: 'Est. Daily Value', format: 'pkr_compact', align: 'right' },
  pe_ratio: { label: 'P/E', format: 'number', align: 'right' },
  dividend_yield: { label: 'Div Yield %', format: 'percent', align: 'right' },
  free_float: { label: 'Free Float', format: 'compact', align: 'right' },
  annualized_volatility_pct: { label: 'Volatility %', format: 'percent', align: 'right' },
  '52w_high': { label: '52W High', format: 'price', align: 'right' },
  '52w_low': { label: '52W Low', format: 'price', align: 'right' },
  distance_from_high_pct: { label: 'vs 52W High', format: 'percent', align: 'right' },
  distance_from_low_pct: { label: 'vs 52W Low', format: 'percent', align: 'right' },
  advancing_share_pct: { label: 'Advancing %', format: 'percent', align: 'right' },
  symbols: { label: 'Stocks', format: 'integer', align: 'right' },
  sessions: { label: 'Sessions', format: 'integer', align: 'right' },
  first_date: { label: 'First Date', align: 'left' },
  latest_date: { label: 'Latest Date', align: 'left' },
  anomaly_rows: { label: 'Flagged Bars', format: 'integer', align: 'right' },
  traded_today: { label: 'Traded Today', format: 'boolean', align: 'left' },
  date: { label: 'Date', align: 'left' },
};

function inferColumns(rows: Array<Record<string, unknown>>): TableColumn[] {
  if (!rows.length) return [];
  const skip = new Set(['_retrieved_at', '_source', 'is_advancing', 'advancing_share']);
  return Object.keys(rows[0])
    .filter((key) => !skip.has(key))
    .map((key) => {
      const preset = KNOWN_LABELS[key] || {};
      const sample = rows.find((r) => r[key] !== null && r[key] !== undefined)?.[key];
      const isNum = typeof sample === 'number';
      return {
        key,
        label: preset.label || key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
        align: preset.align || (isNum ? 'right' : 'left'),
        format: preset.format || (isNum ? 'number' : 'text'),
        decimals: preset.decimals,
        linkType: preset.linkType,
      };
    });
}

function formatCell(value: unknown, col: TableColumn): string {
  if (value === null || value === undefined || value === '') return '—';
  switch (col.format) {
    case 'price':
    case 'number':
      return fmtNumber(value, col.decimals ?? 2);
    case 'integer':
      return fmtNumber(value, 0);
    case 'pkr_compact':
      return fmtCompactPKR(value);
    case 'compact':
      return fmtCompactNumber(value);
    case 'percent':
      return fmtPercent(value, col.decimals ?? 2);
    case 'boolean':
      return value ? 'Yes' : 'No';
    default:
      return String(value);
  }
}

export function DataTable<T extends object>({
  rows: rawRows,
  columns: providedColumns,
  title,
  subtitle,
  defaultPageSize = 25,
  filename = 'psx-export',
  compareKind,
  compareKey,
  defaultSortKey,
  defaultSortDir = 'desc',
  emptyMessage = 'No rows match this selection.',
  headerActions,
}: DataTableProps<T>) {
  const rows = rawRows as Array<Record<string, unknown>>;
  const { hasInCompare, toggleCompare } = useAppState();
  const columns = useMemo(() => providedColumns || inferColumns(rows), [providedColumns, rows]);

  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState<string>(defaultSortKey || '');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>(defaultSortDir);
  const [pageSize, setPageSize] = useState<number>(defaultPageSize);
  const [page, setPage] = useState<number>(1);
  const [hiddenCols, setHiddenCols] = useState<Set<string>>(() => new Set());
  const [showColPicker, setShowColPicker] = useState(false);
  const [showFilterPicker, setShowFilterPicker] = useState(false);

  const [filterCol, setFilterCol] = useState<string>('');
  const [filterOp, setFilterOp] = useState<'≥' | '>' | '=' | '<' | '≤'>('≥');
  const [filterNum, setFilterNum] = useState<string>('');
  const [filterText, setFilterText] = useState<string>('');

  const visibleColumns = useMemo(
    () => columns.filter((col) => !hiddenCols.has(col.key)),
    [columns, hiddenCols]
  );

  const filterColMeta = useMemo(
    () => columns.find((c) => c.key === filterCol),
    [columns, filterCol]
  );

  const isNumericFilterCol = useMemo(() => {
    if (!filterColMeta) return false;
    if (
      filterColMeta.format &&
      ['price', 'number', 'integer', 'pkr_compact', 'compact', 'percent'].includes(
        filterColMeta.format
      )
    ) {
      return true;
    }
    const sample = rows.find((r) => r[filterColMeta.key] !== null && r[filterColMeta.key] !== undefined)?.[
      filterColMeta.key
    ];
    return typeof sample === 'number';
  }, [filterColMeta, rows]);

  const filtered = useMemo(() => {
    let result = rows;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      result = result.filter((row) =>
        columns.some((col) => {
          const val = row[col.key];
          return val !== null && val !== undefined && String(val).toLowerCase().includes(q);
        })
      );
    }
    if (filterCol) {
      if (isNumericFilterCol && filterNum !== '') {
        const target = Number(filterNum);
        if (Number.isFinite(target)) {
          result = result.filter((row) => {
            const raw = row[filterCol];
            if (raw === null || raw === undefined || raw === '') return false;
            const num = Number(raw);
            if (!Number.isFinite(num)) return false;
            if (filterOp === '≥') return num >= target;
            if (filterOp === '>') return num > target;
            if (filterOp === '=') return num === target;
            if (filterOp === '<') return num < target;
            return num <= target;
          });
        }
      } else if (!isNumericFilterCol && filterText.trim()) {
        const q = filterText.trim().toLowerCase();
        result = result.filter((row) => {
          const raw = row[filterCol];
          return raw !== null && raw !== undefined && String(raw).toLowerCase().includes(q);
        });
      }
    }
    if (sortKey) {
      const copy = [...result];
      copy.sort((a, b) => {
        const va = a[sortKey];
        const vb = b[sortKey];
        if (va === null || va === undefined || va === '') return 1;
        if (vb === null || vb === undefined || vb === '') return -1;
        if (typeof va === 'number' && typeof vb === 'number') {
          return sortDir === 'asc' ? va - vb : vb - va;
        }
        const sa = String(va);
        const sb = String(vb);
        return sortDir === 'asc' ? sa.localeCompare(sb) : sb.localeCompare(sa);
      });
      return copy;
    }
    return result;
  }, [rows, search, columns, filterCol, isNumericFilterCol, filterNum, filterOp, filterText, sortKey, sortDir]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, pageCount);
  const startIdx = (safePage - 1) * pageSize;
  const pagedRows = filtered.slice(startIdx, startIdx + pageSize);

  const toggleSort = (key: string) => {
    setPage(1);
    if (sortKey === key) {
      setSortDir((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortKey(key);
      setSortDir('desc');
    }
  };

  const hasActiveFilter = Boolean(
    search.trim() || (filterCol && (isNumericFilterCol ? filterNum !== '' : filterText.trim() !== ''))
  );

  const clearAllFilters = () => {
    setSearch('');
    setFilterCol('');
    setFilterNum('');
    setFilterText('');
    setPage(1);
  };

  const resolvedCompareKind: 'stock' | 'sector' | undefined =
    compareKind ||
    (columns.some((c) => c.key === 'symbol')
      ? 'stock'
      : columns.some((c) => c.key === 'sector_name' || c.key === 'sector')
        ? 'sector'
        : undefined);
  const resolvedCompareKey =
    compareKey ||
    (resolvedCompareKind === 'stock'
      ? 'symbol'
      : columns.some((c) => c.key === 'sector_name')
        ? 'sector_name'
        : 'sector');

  return (
    <div className="terminal-panel overflow-visible">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 border-b border-[var(--border)]">
        <div className="min-w-0">
          {title && <h3 className="text-[14px] font-semibold text-[var(--ink)]">{title}</h3>}
          <p className="text-[12px] text-muted tabular-nums">
            {subtitle ? `${subtitle} · ` : ''}
            <span className="text-[var(--ink)] font-medium">{filtered.length.toLocaleString()}</span>{' '}
            {filtered.length === 1 ? 'row' : 'rows'}
            {filtered.length > 0 && ` (${startIdx + 1}–${Math.min(startIdx + pageSize, filtered.length)})`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {headerActions}
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-muted absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search table…"
              className="terminal-input h-7 w-36 sm:w-44 pl-7 pr-6 text-[13px]"
            />
            {search && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => {
                  setSearch('');
                  setPage(1);
                }}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-muted hover:text-[var(--ink)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setShowFilterPicker((v) => !v);
                setShowColPicker(false);
              }}
              className={`h-7 inline-flex items-center gap-1 px-2 text-[12px] cursor-pointer ${
                hasActiveFilter ? 'terminal-btn-primary' : 'terminal-btn'
              }`}
            >
              <Filter className="w-3.5 h-3.5" />
              Filter
            </button>
            {showFilterPicker && (
              <div className="terminal-panel absolute right-0 top-9 z-30 w-68 p-3 space-y-2 bg-[var(--bg)]">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-semibold">Column filter</span>
                  <button
                    type="button"
                    aria-label="Close filter"
                    onClick={() => setShowFilterPicker(false)}
                    className="text-muted hover:text-[var(--ink)] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <select
                  value={filterCol}
                  onChange={(e) => {
                    setFilterCol(e.target.value);
                    setFilterNum('');
                    setFilterText('');
                    setPage(1);
                  }}
                  className="terminal-input w-full h-7 px-2 text-[12px]"
                >
                  <option value="">No column filter</option>
                  {columns.map((c) => (
                    <option key={c.key} value={c.key}>
                      {c.label}
                    </option>
                  ))}
                </select>
                {filterCol && isNumericFilterCol && (
                  <div className="flex gap-1.5">
                    <select
                      value={filterOp}
                      onChange={(e) => {
                        setFilterOp(e.target.value as '≥' | '>' | '=' | '<' | '≤');
                        setPage(1);
                      }}
                      className="terminal-input w-14 h-7 px-1.5 text-[12px]"
                    >
                      {['≥', '>', '=', '<', '≤'].map((op) => (
                        <option key={op} value={op}>
                          {op}
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      step="any"
                      value={filterNum}
                      onChange={(e) => {
                        setFilterNum(e.target.value);
                        setPage(1);
                      }}
                      placeholder="Value…"
                      className="terminal-input flex-1 h-7 px-2 text-[12px]"
                    />
                  </div>
                )}
                {filterCol && !isNumericFilterCol && (
                  <input
                    type="text"
                    value={filterText}
                    onChange={(e) => {
                      setFilterText(e.target.value);
                      setPage(1);
                    }}
                    placeholder={`Contains in ${filterColMeta?.label || filterCol}…`}
                    className="terminal-input w-full h-7 px-2 text-[12px]"
                  />
                )}
                {hasActiveFilter && (
                  <button
                    type="button"
                    onClick={clearAllFilters}
                    className="terminal-btn w-full h-7 text-[12px] cursor-pointer"
                  >
                    Clear filters
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setShowColPicker((v) => !v);
                setShowFilterPicker(false);
              }}
              className="terminal-btn h-7 inline-flex items-center gap-1 px-2 text-[12px] cursor-pointer"
            >
              <Columns3 className="w-3.5 h-3.5" />
              Columns
            </button>
            {showColPicker && (
              <div className="terminal-panel absolute right-0 top-9 z-30 w-52 max-h-72 overflow-y-auto p-2 space-y-1 bg-[var(--bg)]">
                <div className="flex items-center justify-between px-1 pb-1.5 border-b border-[var(--border)]">
                  <span className="text-[12px] font-semibold">Visible columns</span>
                  <button
                    type="button"
                    onClick={() => setHiddenCols(new Set())}
                    className="terminal-link text-[11px] cursor-pointer"
                  >
                    Reset
                  </button>
                </div>
                {columns.map((col) => {
                  const visible = !hiddenCols.has(col.key);
                  return (
                    <label
                      key={col.key}
                      className="flex items-center gap-2 px-1 py-1 rounded-[4px] hover:bg-[var(--hover)] text-[12px] cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={visible}
                        onChange={() => {
                          setHiddenCols((prev) => {
                            const next = new Set(prev);
                            if (next.has(col.key)) next.delete(col.key);
                            else if (columns.length - next.size > 1) next.add(col.key);
                            return next;
                          });
                        }}
                        className="accent-[var(--ink)]"
                      />
                      <span className="truncate">{col.label}</span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          <button
            type="button"
            disabled={filtered.length === 0}
            onClick={() =>
              downloadCsv(
                filtered,
                visibleColumns.map((c) => c.key),
                filename
              )
            }
            className="terminal-btn h-7 inline-flex items-center gap-1 px-2 text-[12px] cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            CSV
          </button>
        </div>
      </div>

      {pagedRows.length === 0 ? (
        <div className="py-8 text-center text-[13px] text-muted">{emptyMessage}</div>
      ) : (
        <div className="overflow-auto max-h-[68vh]">
          <table className="terminal-table">
            <thead>
              <tr>
                {resolvedCompareKind && (
                  <th className="w-9 text-center">Cmp</th>
                )}
                {visibleColumns.map((col, colIdx) => {
                  const activeSort = sortKey === col.key;
                  const isSticky = colIdx === 0;
                  return (
                    <th
                      key={col.key}
                      onClick={() => toggleSort(col.key)}
                      className={`select-none cursor-pointer hover:text-[var(--ink)] ${
                        col.align === 'right' ? 'text-right' : 'text-left'
                      } ${isSticky ? 'sticky-col border-r border-[var(--border)]' : ''}`}
                    >
                      <span className={`inline-flex items-center gap-1 ${col.align === 'right' ? 'justify-end' : ''}`}>
                        {col.label}
                        {activeSort ? (
                          sortDir === 'asc' ? (
                            <ArrowUp className="w-3 h-3 text-[var(--ink)]" />
                          ) : (
                            <ArrowDown className="w-3 h-3 text-[var(--ink)]" />
                          )
                        ) : (
                          <ArrowUpDown className="w-3 h-3 opacity-30" />
                        )}
                      </span>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {pagedRows.map((row, idx) => {
                const compareVal =
                  resolvedCompareKind && row[resolvedCompareKey] != null
                    ? String(row[resolvedCompareKey])
                    : '';
                const inCompare =
                  resolvedCompareKind && compareVal
                    ? hasInCompare(resolvedCompareKind, compareVal)
                    : false;
                return (
                  <tr key={`${compareVal || idx}-${startIdx + idx}`} data-selected={inCompare ? 'true' : undefined}>
                    {resolvedCompareKind && (
                      <td className="text-center">
                        {compareVal ? (
                          <button
                            type="button"
                            onClick={() => toggleCompare(resolvedCompareKind, compareVal)}
                            aria-label={inCompare ? `Remove ${compareVal} from Compare` : `Add ${compareVal} to Compare`}
                            title={inCompare ? 'Remove from Compare' : 'Add to Compare'}
                            className={`w-6 h-6 inline-flex items-center justify-center cursor-pointer ${
                              inCompare ? 'terminal-btn-primary' : 'terminal-btn'
                            }`}
                          >
                            {inCompare ? <Check className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                          </button>
                        ) : null}
                      </td>
                    )}
                    {visibleColumns.map((col, colIdx) => {
                      const raw = row[col.key];
                      const formatted = formatCell(raw, col);
                      const isPct = col.format === 'percent';
                      const isSticky = colIdx === 0;
                      const stickyCls = isSticky ? 'sticky-col border-r border-[var(--border)]' : '';

                      if (col.linkType === 'stock' && raw) {
                        const sym = String(raw);
                        return (
                          <td key={col.key} className={`font-semibold ${stickyCls}`}>
                            <Link to={`/stocks/${encodeURIComponent(sym)}`} className="terminal-link">
                              {sym}
                            </Link>
                          </td>
                        );
                      }
                      if (col.linkType === 'sector' && raw) {
                        const sec = String(raw);
                        return (
                          <td key={col.key} className={`max-w-[220px] truncate ${stickyCls}`}>
                            <Link
                              to={`/sectors/${encodeURIComponent(sec)}`}
                              className="terminal-link"
                              title={sec}
                            >
                              {sec}
                            </Link>
                          </td>
                        );
                      }
                      return (
                        <td
                          key={col.key}
                          className={`${col.align === 'right' ? 'text-right tabular-nums' : 'max-w-[260px] truncate'} ${
                            isPct ? pctColorClass(raw) : ''
                          } ${stickyCls}`}
                          title={col.format === 'pkr_compact' && raw != null ? fmtNumber(raw, 0) : formatted}
                        >
                          {formatted}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {filtered.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-t border-[var(--border)] text-[12px] text-muted">
          <div className="flex items-center gap-2">
            <span>Rows</span>
            <select
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
              className="terminal-input h-7 px-1.5 text-[12px]"
            >
              {[10, 25, 50, 100].map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="terminal-btn h-7 px-2 text-[12px] cursor-pointer"
            >
              Prev
            </button>
            <span className="px-2 tabular-nums text-[var(--ink)]">
              {safePage} / {pageCount}
            </span>
            <button
              type="button"
              disabled={safePage >= pageCount}
              onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
              className="terminal-btn h-7 px-2 text-[12px] cursor-pointer"
            >
              Next
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
