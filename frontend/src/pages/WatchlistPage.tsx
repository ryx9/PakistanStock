import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertTriangle,
  Bold,
  Code,
  ExternalLink,
  Heading2,
  Italic,
  Link2,
  List,
  Pencil,
  Plus,
  Quote,
  Strikethrough,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api';
import { fmtCompactPKR, fmtNumber, fmtPercent, pctColorClass } from '../utils/format';

interface NoteRecord {
  id: number;
  symbol: string;
  title: string;
  content: string;
  created_at: string;
  updated_at: string;
}

function formatDateTime(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16).replace('T', ' ');
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function NoteEditor({
  symbol,
  editing,
  onSaved,
  onCancel,
}: {
  symbol: string;
  editing: NoteRecord | null;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(editing?.title || '');
  const [content, setContent] = useState(editing?.content || '');
  const [preview, setPreview] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setTitle(editing?.title || '');
    setContent(editing?.content || '');
    setPreview(false);
    setErr(null);
  }, [editing, symbol]);

  const wrapSelection = (before: string, after = before, placeholder = 'text') => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart ?? content.length;
    const end = el.selectionEnd ?? content.length;
    const selected = content.slice(start, end) || placeholder;
    const next = content.slice(0, start) + before + selected + after + content.slice(end);
    setContent(next);
    window.requestAnimationFrame(() => {
      el.focus();
      const selStart = start + before.length;
      el.setSelectionRange(selStart, selStart + selected.length);
    });
  };

  const prefixLine = (prefix: string) => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart ?? 0;
    const lineStart = content.lastIndexOf('\n', start - 1) + 1;
    const next = content.slice(0, lineStart) + prefix + content.slice(lineStart);
    setContent(next);
    window.requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + prefix.length, start + prefix.length);
    });
  };

  const saveMutation = useMutation({
    mutationFn: () =>
      editing
        ? api.updateStockNote(editing.id, { title, content })
        : api.createStockNote({ symbol, title, content }),
    onSuccess: () => {
      setTitle('');
      setContent('');
      setPreview(false);
      onSaved();
    },
    onError: (e) => setErr(e instanceof Error ? e.message : 'Failed to save note'),
  });

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      wrapSelection('**', '**', 'bold');
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'i') {
      e.preventDefault();
      wrapSelection('*', '*', 'italic');
    } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      if (title.trim() || content.trim()) saveMutation.mutate();
    }
  };

  return (
    <form
      className="space-y-2.5 pb-4 border-b border-[var(--border)]"
      onSubmit={(e) => {
        e.preventDefault();
        setErr(null);
        saveMutation.mutate();
      }}
    >
      <input
        type="text"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="Note title…"
        className="terminal-input w-full h-9 px-3 text-[14px] font-medium"
      />

      <div className="border border-[var(--border)] rounded overflow-hidden">
        {/* Rich text formatting toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-1 px-2 py-1 border-b border-[var(--border)]">
          <div className="flex flex-wrap items-center gap-0.5">
            <button
              type="button"
              onClick={() => wrapSelection('**', '**', 'bold')}
              title="Bold (⌘B)"
              className="h-7 w-7 inline-flex items-center justify-center rounded hover:bg-[var(--hover)] text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer"
            >
              <Bold className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => wrapSelection('*', '*', 'italic')}
              title="Italic (⌘I)"
              className="h-7 w-7 inline-flex items-center justify-center rounded hover:bg-[var(--hover)] text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer"
            >
              <Italic className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => wrapSelection('~~', '~~', 'strike')}
              title="Strikethrough"
              className="h-7 w-7 inline-flex items-center justify-center rounded hover:bg-[var(--hover)] text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer"
            >
              <Strikethrough className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => prefixLine('## ')}
              title="Heading"
              className="h-7 w-7 inline-flex items-center justify-center rounded hover:bg-[var(--hover)] text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer"
            >
              <Heading2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => prefixLine('- ')}
              title="Bullet list"
              className="h-7 w-7 inline-flex items-center justify-center rounded hover:bg-[var(--hover)] text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer"
            >
              <List className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => prefixLine('> ')}
              title="Quote"
              className="h-7 w-7 inline-flex items-center justify-center rounded hover:bg-[var(--hover)] text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer"
            >
              <Quote className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => wrapSelection('`', '`', 'code')}
              title="Inline code"
              className="h-7 w-7 inline-flex items-center justify-center rounded hover:bg-[var(--hover)] text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer"
            >
              <Code className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => wrapSelection('[', '](https://)', 'link text')}
              title="Insert link"
              className="h-7 w-7 inline-flex items-center justify-center rounded hover:bg-[var(--hover)] text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer"
            >
              <Link2 className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="inline-flex border border-[var(--border)] rounded overflow-hidden text-[11px]">
            <button
              type="button"
              onClick={() => setPreview(false)}
              className={`px-2 h-6 cursor-pointer ${
                !preview ? 'bg-[var(--ink)] text-[var(--bg)] font-medium' : 'text-[var(--ink-muted)]'
              }`}
            >
              Write
            </button>
            <button
              type="button"
              onClick={() => setPreview(true)}
              className={`px-2 h-6 cursor-pointer ${
                preview ? 'bg-[var(--ink)] text-[var(--bg)] font-medium' : 'text-[var(--ink-muted)]'
              }`}
            >
              Preview
            </button>
          </div>
        </div>

        {preview ? (
          <div className="min-h-[120px] p-3 text-[13px] space-y-2 [&_h1]:text-[16px] [&_h1]:font-semibold [&_h2]:text-[15px] [&_h2]:font-semibold [&_h3]:text-[14px] [&_h3]:font-semibold [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_blockquote]:border-l-2 [&_blockquote]:border-[var(--border)] [&_blockquote]:pl-3 [&_blockquote]:text-[var(--ink-muted)] [&_code]:bg-[var(--hover)] [&_code]:px-1 [&_code]:rounded [&_a]:underline [&_strong]:font-semibold">
            {content.trim() ? (
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>
            ) : (
              <span className="text-[var(--ink-muted)]">Nothing to preview.</span>
            )}
          </div>
        ) : (
          <textarea
            ref={textareaRef}
            rows={5}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Write thesis, entry levels, risks… (supports **bold**, *italic*, ~~strike~~, lists, links)"
            className="w-full p-3 bg-[var(--bg)] text-[var(--ink)] text-[13px] focus:outline-none resize-y"
          />
        )}
      </div>

      {err && (
        <div className="flex items-center gap-1.5 text-[12px]">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>{err}</span>
        </div>
      )}

      <div className="flex items-center justify-end gap-2">
        <button type="button" onClick={onCancel} className="terminal-btn h-8 px-3 text-[12px]">
          Cancel
        </button>
        <button
          type="submit"
          disabled={saveMutation.isPending || (!title.trim() && !content.trim())}
          className="terminal-btn-primary h-8 px-3 text-[12px] disabled:opacity-40"
        >
          {saveMutation.isPending ? 'Saving…' : editing ? 'Update Note' : 'Save Note'}
        </button>
      </div>
    </form>
  );
}

export function WatchlistPage() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [newSymbol, setNewSymbol] = useState('');
  const [selectedSymbol, setSelectedSymbol] = useState<string>(
    () => (searchParams.get('symbol') || '').toUpperCase()
  );
  const [composerOpen, setComposerOpen] = useState(false);
  const [editingNote, setEditingNote] = useState<NoteRecord | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const listQuery = useQuery({
    queryKey: ['watchlist-enriched'],
    queryFn: () => api.watchlistEnriched(),
    staleTime: 10_000,
  });

  const items = listQuery.data?.items || [];

  useEffect(() => {
    const paramSym = (searchParams.get('symbol') || '').toUpperCase();
    if (paramSym && items.some((i) => i.symbol === paramSym)) {
      setSelectedSymbol(paramSym);
      return;
    }
    if ((!selectedSymbol || !items.some((i) => i.symbol === selectedSymbol)) && items.length > 0) {
      setSelectedSymbol(items[0].symbol);
    }
  }, [items, selectedSymbol, searchParams]);

  const activeItem = items.find((i) => i.symbol === selectedSymbol) || null;

  const notesQuery = useQuery({
    queryKey: ['stock-notes', selectedSymbol],
    queryFn: () => api.stockNotes(selectedSymbol),
    enabled: Boolean(selectedSymbol),
    staleTime: 10_000,
  });

  const addMutation = useMutation({
    mutationFn: (sym: string) => api.addWatchlist(sym),
    onSuccess: (res) => {
      setNewSymbol('');
      setErrorMsg(null);
      setSelectedSymbol(res.item.symbol);
      void queryClient.invalidateQueries({ queryKey: ['watchlist-enriched'] });
      void queryClient.invalidateQueries({ queryKey: ['watchlist-symbols'] });
    },
    onError: (e) => setErrorMsg(e instanceof Error ? e.message : 'Failed to add symbol'),
  });

  const removeMutation = useMutation({
    mutationFn: (sym: string) => api.removeWatchlist(sym),
    onSuccess: (_, sym) => {
      if (selectedSymbol === sym) setSelectedSymbol('');
      void queryClient.invalidateQueries({ queryKey: ['watchlist-enriched'] });
      void queryClient.invalidateQueries({ queryKey: ['watchlist-symbols'] });
    },
  });

  const deleteNoteMutation = useMutation({
    mutationFn: (id: number) => api.deleteStockNote(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['stock-notes', selectedSymbol] });
      void queryClient.invalidateQueries({ queryKey: ['watchlist-enriched'] });
    },
  });

  const selectStock = (sym: string) => {
    setSelectedSymbol(sym);
    setComposerOpen(false);
    setEditingNote(null);
    const next = new URLSearchParams(searchParams);
    next.set('symbol', sym);
    setSearchParams(next, { replace: true });
  };

  return (
    <div className="space-y-5">
      {/* Quick Add */}
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (newSymbol.trim()) addMutation.mutate(newSymbol.trim());
        }}
      >
        <input
          type="text"
          value={newSymbol}
          onChange={(e) => setNewSymbol(e.target.value.toUpperCase())}
          placeholder="Add ticker to monitor (e.g. OGDC, POL, MEBL)…"
          className="terminal-input h-9 px-3 text-[13px] w-72 uppercase tabular-nums"
        />
        <button
          type="submit"
          disabled={!newSymbol.trim() || addMutation.isPending}
          className="terminal-btn-primary h-9 px-3.5 text-[13px] inline-flex items-center gap-1.5 disabled:opacity-40"
        >
          <Plus className="w-3.5 h-3.5" /> Monitor
        </button>
        {errorMsg && (
          <span className="inline-flex items-center gap-1.5 text-[12px]">
            <AlertTriangle className="w-3.5 h-3.5" /> {errorMsg}
          </span>
        )}
      </form>

      {listQuery.isLoading && !listQuery.data ? (
        <div className="h-64 terminal-panel animate-pulse" />
      ) : items.length === 0 ? (
        <div className="py-12 border-t border-b border-[var(--border)] text-center text-[13px] text-[var(--ink-muted)]">
          No monitored stocks yet. Add a ticker above or click <strong>Monitor</strong> on any stock page or top pick.
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left: Monitored Stocks List */}
          <div className="lg:col-span-4 border-t border-[var(--border)] divide-y divide-[var(--border)]">
            {items.map((item) => {
              const active = item.symbol === selectedSymbol;
              return (
                <div
                  key={item.symbol}
                  onClick={() => selectStock(item.symbol)}
                  className={`py-2.5 px-2.5 flex items-center justify-between gap-2 cursor-pointer border-l-2 ${
                    active
                      ? 'border-[var(--ink)] bg-[var(--hover)]'
                      : 'border-transparent hover:bg-[var(--hover)]'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className={`text-[14px] ${active ? 'font-bold' : 'font-semibold'}`}>{item.symbol}</span>
                      {item.note_count > 0 && (
                        <span className="text-[11px] text-[var(--ink-muted)] tabular-nums">
                          {item.note_count} {item.note_count === 1 ? 'note' : 'notes'}
                        </span>
                      )}
                    </div>
                    <div className="text-[12px] text-[var(--ink-muted)] truncate">{item.name || item.sector_name || '—'}</div>
                  </div>
                  <div className="text-right shrink-0 tabular-nums">
                    <div className="text-[13px] font-medium">
                      {item.price !== null ? `PKR ${fmtNumber(item.price)}` : '—'}
                    </div>
                    <div className={`text-[12px] ${pctColorClass(item.change_pct)}`}>
                      {fmtPercent(item.change_pct)}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Right: Selected Stock & Rich Notes */}
          <div className="lg:col-span-8 space-y-5">
            {activeItem && (
              <>
                <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[var(--border)]">
                  <div>
                    <div className="flex items-baseline gap-2.5">
                      <Link
                        to={`/stocks/${encodeURIComponent(activeItem.symbol)}`}
                        className="text-[20px] font-semibold terminal-link inline-flex items-center gap-1.5"
                      >
                        {activeItem.symbol}
                        <ExternalLink className="w-3.5 h-3.5" />
                      </Link>
                      <span className={`text-[14px] tabular-nums font-medium ${pctColorClass(activeItem.change_pct)}`}>
                        {activeItem.price !== null ? `PKR ${fmtNumber(activeItem.price)}` : '—'}{' '}
                        {activeItem.change_pct !== null ? `(${fmtPercent(activeItem.change_pct)})` : ''}
                      </span>
                    </div>
                    <div className="text-[12px] text-[var(--ink-muted)] mt-0.5 tabular-nums">
                      {activeItem.name}
                      {activeItem.sector_name ? ` · ${activeItem.sector_name}` : ''}
                      {activeItem.market_cap ? ` · Cap ${fmtCompactPKR(activeItem.market_cap)}` : ''}
                      {activeItem.pe_ratio !== null ? ` · P/E ${fmtNumber(activeItem.pe_ratio, 1)}x` : ''}
                      {activeItem.dividend_yield !== null ? ` · Div ${fmtNumber(activeItem.dividend_yield, 1)}%` : ''}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <Link
                      to={`/trading?symbol=${encodeURIComponent(activeItem.symbol)}&mode=paper`}
                      className="terminal-btn-primary h-8 px-3 text-[12px] inline-flex items-center"
                    >
                      Trade
                    </Link>
                    <button
                      type="button"
                      onClick={() => removeMutation.mutate(activeItem.symbol)}
                      title="Remove from monitor"
                      className="terminal-btn h-8 px-2.5 text-[12px] inline-flex items-center gap-1 text-[var(--ink-muted)] hover:text-[var(--ink)]"
                    >
                      <X className="w-3.5 h-3.5" /> Remove
                    </button>
                  </div>
                </div>

                {/* Notes section */}
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="text-[15px] font-semibold">
                      Notes ({notesQuery.data?.notes.length ?? 0})
                    </h2>
                    {!composerOpen && !editingNote && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingNote(null);
                          setComposerOpen(true);
                        }}
                        className="terminal-btn h-8 px-3 text-[12px] inline-flex items-center gap-1.5"
                      >
                        <Plus className="w-3.5 h-3.5" /> New Note
                      </button>
                    )}
                  </div>

                  {(composerOpen || editingNote) && (
                    <NoteEditor
                      symbol={activeItem.symbol}
                      editing={editingNote}
                      onSaved={() => {
                        setComposerOpen(false);
                        setEditingNote(null);
                        void queryClient.invalidateQueries({ queryKey: ['stock-notes', activeItem.symbol] });
                        void queryClient.invalidateQueries({ queryKey: ['watchlist-enriched'] });
                      }}
                      onCancel={() => {
                        setComposerOpen(false);
                        setEditingNote(null);
                      }}
                    />
                  )}

                  {(notesQuery.data?.notes || []).length === 0 && !composerOpen && !editingNote ? (
                    <div className="py-6 text-[13px] text-[var(--ink-muted)]">
                      No notes for {activeItem.symbol} yet.
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--border)]">
                      {(notesQuery.data?.notes || []).map((note) => (
                        <article key={note.id} className="py-3.5 space-y-1.5">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <h3 className="text-[14px] font-semibold text-[var(--ink)]">
                                {note.title || 'Untitled note'}
                              </h3>
                              <div className="text-[11px] text-[var(--ink-muted)] tabular-nums">
                                Updated {formatDateTime(note.updated_at)}
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => {
                                  setComposerOpen(false);
                                  setEditingNote(note);
                                }}
                                aria-label="Edit note"
                                className="text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer p-1"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => deleteNoteMutation.mutate(note.id)}
                                aria-label="Delete note"
                                className="text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer p-1"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                          {note.content && (
                            <div className="text-[13px] text-[var(--ink)] space-y-1.5 [&_h1]:text-[15px] [&_h1]:font-semibold [&_h2]:text-[14px] [&_h2]:font-semibold [&_h3]:text-[13px] [&_h3]:font-semibold [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_blockquote]:border-l-2 [&_blockquote]:border-[var(--border)] [&_blockquote]:pl-3 [&_blockquote]:text-[var(--ink-muted)] [&_code]:bg-[var(--hover)] [&_code]:px-1 [&_code]:rounded [&_a]:underline [&_strong]:font-semibold">
                              <ReactMarkdown remarkPlugins={[remarkGfm]}>{note.content}</ReactMarkdown>
                            </div>
                          )}
                        </article>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
