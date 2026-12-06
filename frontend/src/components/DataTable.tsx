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
      return fmtNumber(value, col.decimals ?? 2);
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
  const columns = useMemo(
    () => providedColumns || inferColumns(rows),
    [providedColumns, rows]
  );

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
    <div className="rounded-xl border border-[rgba(165,195,205,0.14)] bg-[#0c1821]/90 overflow-visible">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-[rgba(165,195,205,0.1)]">
        <div>
          {title && <h3 className="text-sm font-semibold text-[#e7f0f3] tracking-tight">{title}</h3>}
          <p className="text-xs text-[#8ca3ae]">
            {subtitle ? `${subtitle} · ` : ''}
            <span className="font-mono-num text-[#c7d7de]">{filtered.length.toLocaleString()}</span>{' '}
            {filtered.length === 1 ? 'row' : 'rows'}
            {filtered.length > 0 && ` (showing ${startIdx + 1}–${Math.min(startIdx + pageSize, filtered.length)})`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {headerActions}
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#7f97a3] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search table…"
              className="h-8 w-44 sm:w-52 rounded-lg border border-[rgba(165,195,205,0.16)] bg-[#09141c] pl-8 pr-7 text-xs text-[#e7f0f3] placeholder-[#68818d] focus:outline-none focus:border-[#48d5ad]/60"
            />
            {search && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setPage(1);
                }}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[#7f97a3] hover:text-white cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Column Filter Popover */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setShowFilterPicker((v) => !v);
                setShowColPicker(false);
              }}
              className={`h-8 inline-flex items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition cursor-pointer ${
                hasActiveFilter
                  ? 'border-[#48d5ad]/50 bg-[#48d5ad]/12 text-[#7de5c7]'
                  : 'border-[rgba(165,195,205,0.16)] bg-[#10202a] text-[#b8cbd3] hover:text-white'
              }`}
            >
              <Filter className="w-3.5 h-3.5" />
              Filter
            </button>
            {showFilterPicker && (
              <div className="absolute right-0 top-10 z-30 w-72 rounded-xl border border-[rgba(165,195,205,0.2)] bg-[#0f1f29] p-3 shadow-2xl space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#e7f0f3]">Column filter</span>
                  <button
                    type="button"
                    onClick={() => setShowFilterPicker(false)}
                    className="text-[#8ca3ae] hover:text-white cursor-pointer"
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
                  className="w-full h-8 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2 text-xs text-[#e7f0f3]"
                >
                  <option value="">No column filter</option>
                  {columns.map((c) => (
                    <option key={c.key} value={c.key}>
                      {c.label}
                    </option>
                  ))}
                </select>
                {filterCol && isNumericFilterCol && (
                  <div className="flex gap-2">
                    <select
                      value={filterOp}
                      onChange={(e) => {
                        setFilterOp(e.target.value as '≥' | '>' | '=' | '<' | '≤');
                        setPage(1);
                      }}
                      className="w-16 h-8 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2 text-xs text-[#e7f0f3]"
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
                      className="flex-1 h-8 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2.5 text-xs text-[#e7f0f3]"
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
                    className="w-full h-8 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2.5 text-xs text-[#e7f0f3]"
                  />
                )}
                {hasActiveFilter && (
                  <button
                    type="button"
                    onClick={clearAllFilters}
                    className="w-full h-7 rounded-lg bg-[#162b38] text-xs font-medium text-[#b8cbd3] hover:text-white cursor-pointer"
                  >
                    Clear search & filters
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Column Chooser Popover */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setShowColPicker((v) => !v);
                setShowFilterPicker(false);
              }}
              className="h-8 inline-flex items-center gap-1.5 rounded-lg border border-[rgba(165,195,205,0.16)] bg-[#10202a] px-2.5 text-xs font-medium text-[#b8cbd3] hover:text-white transition cursor-pointer"
            >
              <Columns3 className="w-3.5 h-3.5" />
              Columns
            </button>
            {showColPicker && (
              <div className="absolute right-0 top-10 z-30 w-56 max-h-72 overflow-y-auto rounded-xl border border-[rgba(165,195,205,0.2)] bg-[#0f1f29] p-2.5 shadow-2xl space-y-1">
                <div className="flex items-center justify-between px-1 pb-1.5 border-b border-[rgba(165,195,205,0.1)]">
                  <span className="text-xs font-semibold text-[#e7f0f3]">Visible columns</span>
                  <button
                    type="button"
                    onClick={() => setHiddenCols(new Set())}
                    className="text-[11px] text-[#48d5ad] hover:underline cursor-pointer"
                  >
                    Reset
                  </button>
                </div>
                {columns.map((col) => {
                  const visible = !hiddenCols.has(col.key);
                  return (
                    <label
                      key={col.key}
                      className="flex items-center gap-2 px-1.5 py-1 rounded-md hover:bg-white/5 text-xs text-[#c7d7de] cursor-pointer"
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
                        className="accent-[#48d5ad]"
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
            className="h-8 inline-flex items-center gap-1.5 rounded-lg border border-[rgba(165,195,205,0.16)] bg-[#10202a] px-2.5 text-xs font-medium text-[#b8cbd3] hover:text-white hover:border-[#48d5ad]/40 disabled:opacity-40 transition cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            CSV
          </button>
        </div>
      </div>

      {pagedRows.length === 0 ? (
        <div className="py-10 text-center text-sm text-[#8ca3ae]">{emptyMessage}</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[rgba(165,195,205,0.12)] bg-[#09141c]/70 text-[#8ca3ae]">
                {resolvedCompareKind && <th className="py-2.5 pl-3 pr-1 w-9 font-medium">Cmp</th>}
                {visibleColumns.map((col) => {
                  const activeSort = sortKey === col.key;
                  return (
                    <th
                      key={col.key}
                      onClick={() => toggleSort(col.key)}
                      className={`py-2.5 px-3 font-medium whitespace-nowrap select-none cursor-pointer hover:text-white transition ${
                        col.align === 'right' ? 'text-right' : 'text-left'
                      }`}
                    >
                      <span className="inline-flex items-center gap-1">
                        {col.label}
                        {activeSort ? (
                          sortDir === 'asc' ? (
                            <ArrowUp className="w-3 h-3 text-[#48d5ad]" />
                          ) : (
                            <ArrowDown className="w-3 h-3 text-[#48d5ad]" />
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
            <tbody className="divide-y divide-[rgba(165,195,205,0.07)]">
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
                  <tr
                    key={`${compareVal || idx}-${startIdx + idx}`}
                    className="hover:bg-[#132633]/65 transition-colors"
                  >
                    {resolvedCompareKind && (
                      <td className="py-2 pl-3 pr-1">
                        {compareVal ? (
                          <button
                            type="button"
                            onClick={() => toggleCompare(resolvedCompareKind, compareVal)}
                            title={inCompare ? 'Remove from Compare' : 'Add to Compare'}
                            className={`w-6 h-6 inline-flex items-center justify-center rounded-md border transition cursor-pointer ${
                              inCompare
                                ? 'border-[#48d5ad]/60 bg-[#48d5ad]/20 text-[#58dfb7]'
                                : 'border-[rgba(165,195,205,0.16)] bg-[#0e1c25] text-[#8ca3ae] hover:text-white hover:border-[#48d5ad]/40'
                            }`}
                          >
                            {inCompare ? <Check className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                          </button>
                        ) : null}
                      </td>
                    )}
                    {visibleColumns.map((col) => {
                      const raw = row[col.key];
                      const formatted = formatCell(raw, col);
                      const isPct = col.format === 'percent';
                      const colorCls = isPct
                        ? pctColorClass(raw)
                        : col.align === 'right'
                          ? 'text-[#dce8ed]'
                          : 'text-[#c7d7de]';

                      if (col.linkType === 'stock' && raw) {
                        const sym = String(raw);
                        return (
                          <td key={col.key} className="py-2 px-3 whitespace-nowrap font-semibold">
                            <Link
                              to={`/stocks/${encodeURIComponent(sym)}`}
                              className="text-[#58dfb7] hover:text-[#8df2d3] hover:underline"
                            >
                              {sym}
                            </Link>
                          </td>
                        );
                      }
                      if (col.linkType === 'sector' && raw) {
                        const sec = String(raw);
                        return (
                          <td key={col.key} className="py-2 px-3 whitespace-nowrap max-w-[220px] truncate">
                            <Link
                              to={`/sectors/${encodeURIComponent(sec)}`}
                              className="text-[#9eb8ff] hover:text-[#c7d6ff] hover:underline"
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
                          className={`py-2 px-3 whitespace-nowrap ${
                            col.align === 'right' ? 'text-right font-mono-num' : 'max-w-[260px] truncate'
                          } ${colorCls}`}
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
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-t border-[rgba(165,195,205,0.1)] text-xs text-[#8ca3ae]">
          <div className="flex items-center gap-2">
            <span>Rows per page</span>
            <select
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
              className="h-7 rounded-md border border-[rgba(165,195,205,0.16)] bg-[#09141c] px-2 text-xs text-[#e7f0f3]"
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
              className="h-7 px-2.5 rounded-md border border-[rgba(165,195,205,0.16)] bg-[#0f1f29] text-[#c7d7de] hover:text-white disabled:opacity-40 cursor-pointer"
            >
              Prev
            </button>
            <span className="px-2 font-mono-num">
              Page {safePage} / {pageCount}
            </span>
            <button
              type="button"
              disabled={safePage >= pageCount}
              onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
              className="h-7 px-2.5 rounded-md border border-[rgba(165,195,205,0.16)] bg-[#0f1f29] text-[#c7d7de] hover:text-white disabled:opacity-40 cursor-pointer"
            >
              Next
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
