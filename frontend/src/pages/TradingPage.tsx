import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import type * as echarts from 'echarts';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Briefcase,
  Coins,
  Download,
  FlaskConical,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings,
  Trash2,
  TrendingDown,
  TrendingUp,
  Wallet,
  X,
} from 'lucide-react';
import { api } from '../api';
import { EChartBox } from '../components/EChartBox';
import { KpiCard } from '../components/KpiCard';
import type {
  PortfolioDetailResponse,
  PortfolioListItem,
  PortfolioMode,
  PortfolioPosition,
  TradeJournalItem,
  TradeType,
  TradingQuoteResponse,
} from '../types';
import { downloadCsv, fmtNumber, fmtPercent, pctColorClass } from '../utils/format';

type SubTab = 'positions' | 'closed' | 'journal' | 'settings';
type EquityMode = 'return' | 'value';

const TRADE_TYPES: TradeType[] = ['BUY', 'SELL', 'DIVIDEND', 'DEPOSIT', 'WITHDRAW'];
const DONUT_COLORS = ['#48d5ad', '#6c9eff', '#f3c976', '#c29aff', '#ff9f70', '#7dd3fc', '#f472b6', '#a3e635'];

function fmtPKR(value: number | null | undefined, signed = false, decimals = 0): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const sign = signed ? (value > 0 ? '+' : value < 0 ? '−' : '') : value < 0 ? '−' : '';
  const abs = Math.abs(value);
  return `${sign}PKR ${abs.toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

function tradeTypeBadge(t: TradeType): string {
  switch (t) {
    case 'BUY':
      return 'border-emerald-400/40 bg-emerald-500/15 text-[#58dfb7]';
    case 'SELL':
      return 'border-rose-400/40 bg-rose-500/15 text-[#ff9c99]';
    case 'DIVIDEND':
      return 'border-amber-400/40 bg-amber-500/15 text-amber-200';
    case 'DEPOSIT':
      return 'border-sky-400/40 bg-sky-500/15 text-sky-300';
    case 'WITHDRAW':
      return 'border-slate-400/35 bg-slate-500/15 text-slate-300';
  }
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

interface TradeModalProps {
  open: boolean;
  onClose: () => void;
  portfolios: PortfolioListItem[];
  activePortfolioId: number;
  activePositions: PortfolioPosition[];
  editingTrade: TradeJournalItem | null;
  initialSymbol?: string;
  initialType?: TradeType;
  initialMode?: PortfolioMode;
  onSaved: (detail: PortfolioDetailResponse) => void;
}

function TradeTicketModal({
  open,
  onClose,
  portfolios,
  activePortfolioId,
  activePositions,
  editingTrade,
  initialSymbol,
  initialType,
  onSaved,
}: TradeModalProps) {
  const [portfolioId, setPortfolioId] = useState<number>(activePortfolioId);
  const [tradeType, setTradeType] = useState<TradeType>(initialType || 'BUY');
  const [symbol, setSymbol] = useState<string>(initialSymbol || '');
  const [tradeDate, setTradeDate] = useState<string>(todayIso());
  const [quantity, setQuantity] = useState<string>('100');
  const [price, setPrice] = useState<string>('');
  const [fees, setFees] = useState<string>('');
  const [feesManual, setFeesManual] = useState<boolean>(false);
  const [tax, setTax] = useState<string>('0');
  const [taxManual, setTaxManual] = useState<boolean>(false);
  const [notes, setNotes] = useState<string>('');
  const [quote, setQuote] = useState<TradingQuoteResponse | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const selectedPortfolio = portfolios.find((p) => p.id === portfolioId) || portfolios[0];
  const isCashMove = tradeType === 'DEPOSIT' || tradeType === 'WITHDRAW';

  useEffect(() => {
    if (!open) return;
    setSubmitError(null);
    setQuoteError(null);
    if (editingTrade) {
      setPortfolioId(editingTrade.portfolio_id);
      setTradeType(editingTrade.trade_type);
      setSymbol(editingTrade.symbol || '');
      setTradeDate(editingTrade.trade_date);
      setQuantity(String(editingTrade.quantity));
      setPrice(String(editingTrade.price));
      setFees(String(editingTrade.fees));
      setFeesManual(true);
      setTax(String(editingTrade.tax));
      setTaxManual(true);
      setNotes(editingTrade.notes || '');
      setQuote(null);
      return;
    }
    setPortfolioId(activePortfolioId);
    setTradeType(initialType || 'BUY');
    setSymbol((initialSymbol || '').toUpperCase());
    setTradeDate(todayIso());
    setQuantity(initialType === 'DIVIDEND' ? '1' : '100');
    setPrice('');
    setFees('');
    setFeesManual(false);
    setTax('0');
    setTaxManual(false);
    setNotes('');
    setQuote(null);
  }, [open, editingTrade, activePortfolioId, initialSymbol, initialType]);

  const fetchQuote = async (symInput?: string, fillPrice = false) => {
    const clean = (symInput ?? symbol).trim().toUpperCase();
    if (!clean || isCashMove) return;
    setQuoteLoading(true);
    setQuoteError(null);
    try {
      const q = await api.tradingQuote(clean);
      setQuote(q);
      if (fillPrice || !price) {
        if (tradeType === 'BUY' || tradeType === 'SELL') {
          setPrice(String(q.price));
        }
      }
    } catch (err) {
      setQuote(null);
      setQuoteError(err instanceof Error ? err.message : 'Ticker quote not found');
    } finally {
      setQuoteLoading(false);
    }
  };

  useEffect(() => {
    if (open && !editingTrade && initialSymbol && (initialType === 'BUY' || initialType === 'SELL' || !initialType)) {
      void fetchQuote(initialSymbol, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialSymbol, editingTrade]);

  const qtyNum = Number(quantity) || 0;
  const priceNum = Number(price) || 0;
  const gross = isCashMove ? priceNum : qtyNum * priceNum;

  const feeBps = selectedPortfolio?.default_fee_bps ?? 15;
  const whtPct = selectedPortfolio?.default_div_wht_pct ?? 15;

  const computedFee = feesManual
    ? Math.max(0, Number(fees) || 0)
    : tradeType === 'BUY' || tradeType === 'SELL'
      ? Math.round(gross * (feeBps / 10_000) * 100) / 100
      : 0;

  const computedTax = taxManual
    ? Math.max(0, Number(tax) || 0)
    : tradeType === 'DIVIDEND'
      ? Math.round(gross * (whtPct / 100) * 100) / 100
      : 0;

  useEffect(() => {
    if (!feesManual) {
      setFees(computedFee > 0 ? String(computedFee) : '0');
    }
  }, [computedFee, feesManual]);

  useEffect(() => {
    if (!taxManual) {
      setTax(computedTax > 0 ? String(computedTax) : '0');
    }
  }, [computedTax, taxManual]);

  const heldPos =
    portfolioId === activePortfolioId
      ? activePositions.find((p) => p.symbol.toUpperCase() === symbol.trim().toUpperCase())
      : undefined;

  const cashImpact =
    tradeType === 'BUY' || tradeType === 'WITHDRAW'
      ? -(gross + computedFee + computedTax)
      : gross - computedFee - computedTax;

  const currentCash = selectedPortfolio?.summary.cash_balance ?? 0;
  const postTradeCash = currentCash + cashImpact;

  const estRealizedPnl =
    tradeType === 'SELL' && heldPos && qtyNum > 0 && priceNum > 0
      ? gross - computedFee - computedTax - heldPos.avg_cost * qtyNum
      : null;

  const maxBuyShares =
    tradeType === 'BUY' && priceNum > 0 && currentCash > 0
      ? Math.floor(currentCash / (priceNum * (1 + feeBps / 10_000)))
      : null;

  const saveMutation = useMutation({
    mutationFn: async () => {
      const payload = {
        symbol: isCashMove ? null : symbol.trim().toUpperCase(),
        trade_type: tradeType,
        trade_date: tradeDate,
        quantity: isCashMove ? 1 : qtyNum,
        price: priceNum,
        fees: computedFee,
        tax: computedTax,
        notes: notes.trim(),
      };
      if (editingTrade) {
        return api.updateTrade(portfolioId, editingTrade.id, payload);
      }
      return api.createTrade(portfolioId, payload);
    },
    onSuccess: (detail) => {
      onSaved(detail);
      onClose();
    },
    onError: (err) => {
      setSubmitError(err instanceof Error ? err.message : 'Failed to save trade.');
    },
  });

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-[2px] p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-2xl border border-[rgba(165,195,205,0.2)] bg-[#0b1720] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-[rgba(165,195,205,0.12)]">
          <div>
            <h2 className="text-base font-semibold text-[#eef5f7]">
              {editingTrade ? `Edit Trade #${editingTrade.id}` : 'Record Trade / Cash Entry'}
            </h2>
            <p className="text-xs text-[#8ca3ae]">
              Log paper simulations or real PSX broker fills with fees &amp; tax
            </p>
          </div>
          <button type="button" onClick={onClose} className="text-[#8ca3ae] hover:text-white cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form
          className="p-5 space-y-4 max-h-[82vh] overflow-y-auto"
          onSubmit={(e) => {
            e.preventDefault();
            setSubmitError(null);
            saveMutation.mutate();
          }}
        >
          {/* Portfolio selector */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] uppercase tracking-wider text-[#78909c] mb-1">
                Portfolio
              </label>
              <select
                value={portfolioId}
                disabled={Boolean(editingTrade)}
                onChange={(e) => setPortfolioId(Number(e.target.value))}
                className="w-full h-9 rounded-lg border border-[rgba(165,195,205,0.2)] bg-[#0f1f2a] px-2.5 text-xs text-[#eef5f7] disabled:opacity-60"
              >
                {portfolios.map((p) => (
                  <option key={p.id} value={p.id}>
                    [{p.mode.toUpperCase()}] {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] uppercase tracking-wider text-[#78909c] mb-1">
                Date
              </label>
              <input
                type="date"
                required
                value={tradeDate}
                onChange={(e) => setTradeDate(e.target.value)}
                className="w-full h-9 rounded-lg border border-[rgba(165,195,205,0.2)] bg-[#0f1f2a] px-2.5 text-xs text-[#eef5f7] font-mono-num"
              />
            </div>
          </div>

          {/* Trade type pills */}
          <div>
            <label className="block text-[11px] uppercase tracking-wider text-[#78909c] mb-1.5">
              Action
            </label>
            <div className="grid grid-cols-5 gap-1.5">
              {TRADE_TYPES.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => {
                    setTradeType(t);
                    if (t === 'DIVIDEND' && heldPos && !editingTrade) {
                      setQuantity(String(heldPos.quantity));
                    }
                  }}
                  className={`h-8 rounded-lg border text-[11px] font-semibold transition cursor-pointer ${
                    tradeType === t
                      ? tradeTypeBadge(t)
                      : 'border-[rgba(165,195,205,0.14)] bg-[#0f1f2a] text-[#8ca3ae] hover:text-white'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>
          </div>

          {/* Symbol + Live quote */}
          {!isCashMove && (
            <div>
              <label className="block text-[11px] uppercase tracking-wider text-[#78909c] mb-1">
                PSX Ticker
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  required
                  placeholder="e.g. POL, MEBL, FFC, ILP"
                  value={symbol}
                  onChange={(e) => setSymbol(e.target.value.toUpperCase())}
                  onBlur={() => {
                    if (symbol.trim()) void fetchQuote(symbol, false);
                  }}
                  className="flex-1 h-9 rounded-lg border border-[rgba(165,195,205,0.2)] bg-[#0f1f2a] px-3 text-xs text-[#eef5f7] font-mono-num uppercase"
                />
                <button
                  type="button"
                  disabled={!symbol.trim() || quoteLoading}
                  onClick={() => void fetchQuote(symbol, true)}
                  className="h-9 px-3 rounded-lg border border-[#48d5ad]/40 bg-[#48d5ad]/12 text-[#58dfb7] text-xs font-medium hover:bg-[#48d5ad]/20 disabled:opacity-40 transition cursor-pointer whitespace-nowrap"
                >
                  {quoteLoading ? 'Loading…' : 'Use Latest Price'}
                </button>
              </div>
              {quote && (
                <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#9cb1bb]">
                  <span className="text-[#e7f0f3] font-medium">{quote.name}</span>
                  <span>
                    Last:{' '}
                    <span className="font-mono-num text-[#eef5f7]">PKR {fmtNumber(quote.price)}</span>
                  </span>
                  <span className={`font-mono-num ${pctColorClass(quote.change_pct)}`}>
                    {fmtPercent(quote.change_pct)}
                  </span>
                  {quote.price_date && <span className="font-mono-num text-[#78909c]">({quote.price_date})</span>}
                </div>
              )}
              {quoteError && <p className="mt-1 text-[11px] text-amber-300">{quoteError}</p>}
              {heldPos && (tradeType === 'SELL' || tradeType === 'DIVIDEND') && (
                <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-[#8ca3ae]">
                  <span>
                    Held: <span className="font-mono-num text-[#eef5f7]">{heldPos.quantity} sh</span> @{' '}
                    <span className="font-mono-num">PKR {fmtNumber(heldPos.avg_cost)}</span>
                  </span>
                  <div className="flex items-center gap-1">
                    {([0.25, 0.5, 1] as const).map((frac) => (
                      <button
                        key={frac}
                        type="button"
                        onClick={() => setQuantity(String(Math.floor(heldPos.quantity * frac) || heldPos.quantity))}
                        className="rounded border border-[rgba(165,195,205,0.2)] bg-[#132634] px-1.5 py-0.5 text-[10px] text-[#c7d7de] hover:text-white cursor-pointer"
                      >
                        {frac === 1 ? '100%' : `${frac * 100}%`}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Qty & Price / Amount */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {!isCashMove && (
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] uppercase tracking-wider text-[#78909c]">
                    {tradeType === 'DIVIDEND' ? 'Shares (or 1 for total)' : 'Quantity (Shares)'}
                  </label>
                  {maxBuyShares !== null && maxBuyShares > 0 && (
                    <button
                      type="button"
                      onClick={() => setQuantity(String(maxBuyShares))}
                      className="text-[10px] font-mono-num text-[#58dfb7] hover:underline cursor-pointer"
                    >
                      Max {maxBuyShares}
                    </button>
                  )}
                </div>
                <input
                  type="number"
                  step="any"
                  min="0.0001"
                  required
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                  className="w-full h-9 rounded-lg border border-[rgba(165,195,205,0.2)] bg-[#0f1f2a] px-3 text-xs text-[#eef5f7] font-mono-num"
                />
              </div>
            )}
            <div className={isCashMove ? 'sm:col-span-2' : ''}>
              <label className="block text-[11px] uppercase tracking-wider text-[#78909c] mb-1">
                {isCashMove
                  ? `${tradeType === 'DEPOSIT' ? 'Deposit' : 'Withdrawal'} Amount (PKR)`
                  : tradeType === 'DIVIDEND'
                    ? 'Dividend / Share (or Total PKR)'
                    : 'Execution Price (PKR)'}
              </label>
              <input
                type="number"
                step="any"
                min="0.01"
                required
                placeholder="0.00"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                className="w-full h-9 rounded-lg border border-[rgba(165,195,205,0.2)] bg-[#0f1f2a] px-3 text-xs text-[#eef5f7] font-mono-num"
              />
            </div>
          </div>

          {/* Fees & Tax */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[11px] uppercase tracking-wider text-[#78909c]">
                  Brokerage / Levies (PKR)
                </label>
                {feesManual && (
                  <button
                    type="button"
                    onClick={() => setFeesManual(false)}
                    className="text-[10px] text-[#58dfb7] hover:underline cursor-pointer"
                  >
                    Auto ({feeBps} bps)
                  </button>
                )}
              </div>
              <input
                type="number"
                step="0.01"
                min="0"
                value={fees}
                onChange={(e) => {
                  setFeesManual(true);
                  setFees(e.target.value);
                }}
                className="w-full h-9 rounded-lg border border-[rgba(165,195,205,0.2)] bg-[#0f1f2a] px-3 text-xs text-[#eef5f7] font-mono-num"
              />
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[11px] uppercase tracking-wider text-[#78909c]">
                  {tradeType === 'DIVIDEND' ? `WHT / Tax (default ${whtPct}%)` : 'Tax / CGT (PKR)'}
                </label>
                {taxManual && tradeType === 'DIVIDEND' && (
                  <button
                    type="button"
                    onClick={() => setTaxManual(false)}
                    className="text-[10px] text-[#58dfb7] hover:underline cursor-pointer"
                  >
                    Auto ({whtPct}%)
                  </button>
                )}
              </div>
              <input
                type="number"
                step="0.01"
                min="0"
                value={tax}
                onChange={(e) => {
                  setTaxManual(true);
                  setTax(e.target.value);
                }}
                className="w-full h-9 rounded-lg border border-[rgba(165,195,205,0.2)] bg-[#0f1f2a] px-3 text-xs text-[#eef5f7] font-mono-num"
              />
            </div>
          </div>

          {/* Notes */}
          <div>
            <label className="block text-[11px] uppercase tracking-wider text-[#78909c] mb-1">
              Thesis / Notes (optional)
            </label>
            <textarea
              rows={2}
              placeholder="Entry thesis, stop-loss level, broker slip reference, etc."
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full rounded-lg border border-[rgba(165,195,205,0.2)] bg-[#0f1f2a] px-3 py-2 text-xs text-[#eef5f7]"
            />
          </div>

          {/* Live Cash & P&L Preview */}
          <div className="rounded-xl border border-[rgba(165,195,205,0.14)] bg-[#08131b] p-3 grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
            <div>
              <div className="text-[10px] text-[#78909c]">Gross Value</div>
              <div className="font-mono-num font-semibold text-[#eef5f7]">{fmtPKR(gross, false, 2)}</div>
            </div>
            <div>
              <div className="text-[10px] text-[#78909c]">Cash Impact</div>
              <div className={`font-mono-num font-semibold ${pctColorClass(cashImpact)}`}>
                {fmtPKR(cashImpact, true, 2)}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-[#78909c]">Post-Trade Cash</div>
              <div
                className={`font-mono-num font-semibold ${
                  postTradeCash < -0.01 ? 'text-[#ff7875]' : 'text-[#dce8ed]'
                }`}
              >
                {fmtPKR(postTradeCash, false, 2)}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-[#78909c]">
                {estRealizedPnl !== null ? 'Est. Realized P&L' : 'Fees + Tax'}
              </div>
              <div
                className={`font-mono-num font-semibold ${
                  estRealizedPnl !== null ? pctColorClass(estRealizedPnl) : 'text-amber-200'
                }`}
              >
                {estRealizedPnl !== null
                  ? fmtPKR(estRealizedPnl, true, 2)
                  : fmtPKR(computedFee + computedTax, false, 2)}
              </div>
            </div>
          </div>

          {selectedPortfolio?.mode === 'paper' && postTradeCash < -0.01 && !editingTrade && (
            <div className="flex items-start gap-2 rounded-lg border border-rose-400/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Insufficient paper cash ({fmtPKR(currentCash, false, 2)} available). Lower quantity or log a DEPOSIT first.
              </span>
            </div>
          )}

          {submitError && (
            <div className="flex items-start gap-2 rounded-lg border border-rose-400/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{submitError}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[rgba(165,195,205,0.12)]">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-4 rounded-lg border border-[rgba(165,195,205,0.2)] bg-[#10202b] text-xs font-medium text-[#b8cbd3] hover:text-white cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saveMutation.isPending}
              className="h-9 px-4 rounded-lg bg-[#48d5ad] text-[#061318] text-xs font-semibold hover:bg-[#5ee2bc] disabled:opacity-50 cursor-pointer"
            >
              {saveMutation.isPending
                ? 'Saving…'
                : editingTrade
                  ? 'Save Changes'
                  : `Confirm ${tradeType}`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface NewPortfolioModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (detail: PortfolioDetailResponse) => void;
}

function NewPortfolioModal({ open, onClose, onCreated }: NewPortfolioModalProps) {
  const [name, setName] = useState('');
  const [mode, setMode] = useState<PortfolioMode>('paper');
  const [description, setDescription] = useState('');
  const [initialCash, setInitialCash] = useState('400000');
  const [feeBps, setFeeBps] = useState('15');
  const [whtPct, setWhtPct] = useState('15');
  const [seedRecommended, setSeedRecommended] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName('');
    setMode('paper');
    setDescription('');
    setInitialCash('400000');
    setFeeBps('15');
    setWhtPct('15');
    setSeedRecommended(false);
    setError(null);
  }, [open]);

  const mutation = useMutation({
    mutationFn: () =>
      api.createPortfolio({
        name: name.trim(),
        mode,
        description: description.trim(),
        initial_cash: Math.max(0, Number(initialCash) || 0),
        default_fee_bps: Math.max(0, Number(feeBps) || 0),
        default_div_wht_pct: Math.max(0, Number(whtPct) || 0),
        seed_recommended: mode === 'paper' ? seedRecommended : false,
      }),
    onSuccess: (detail) => {
      onCreated(detail);
      onClose();
    },
    onError: (err) => setError(err instanceof Error ? err.message : 'Failed to create portfolio'),
  });

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-[2px] p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-[rgba(165,195,205,0.2)] bg-[#0b1720] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-[rgba(165,195,205,0.12)]">
          <h2 className="text-base font-semibold text-[#eef5f7]">New Portfolio Book</h2>
          <button type="button" onClick={onClose} className="text-[#8ca3ae] hover:text-white cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <form
          className="p-5 space-y-3.5"
          onSubmit={(e) => {
            e.preventDefault();
            mutation.mutate();
          }}
        >
          <div className="grid grid-cols-2 gap-2">
            {(['paper', 'live'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  setMode(m);
                  if (m === 'live') {
                    setInitialCash('0');
                    setSeedRecommended(false);
                  } else {
                    setInitialCash('400000');
                  }
                }}
                className={`h-9 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
                  mode === m
                    ? m === 'paper'
                      ? 'border-sky-400/50 bg-sky-500/18 text-sky-200'
                      : 'border-emerald-400/50 bg-emerald-500/18 text-[#58dfb7]'
                    : 'border-[rgba(165,195,205,0.16)] bg-[#0f1f2a] text-[#9cb1bb]'
                }`}
              >
                {m === 'paper' ? <FlaskConical className="w-3.5 h-3.5" /> : <Briefcase className="w-3.5 h-3.5" />}
                {m === 'paper' ? 'Paper Trading' : 'Actual Trades'}
              </button>
            ))}
          </div>

          <div>
            <label className="block text-[11px] uppercase tracking-wider text-[#78909c] mb-1">
              Name
            </label>
            <input
              type="text"
              required
              placeholder={mode === 'paper' ? 'e.g. Shariah Paper Test' : 'e.g. AKD / KTrade Live'}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full h-9 rounded-lg border border-[rgba(165,195,205,0.2)] bg-[#0f1f2a] px-3 text-xs text-[#eef5f7]"
            />
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="block text-[10px] uppercase tracking-wider text-[#78909c] mb-1">
                Initial Cash
              </label>
              <input
                type="number"
                min="0"
                step="any"
                value={initialCash}
                onChange={(e) => setInitialCash(e.target.value)}
                className="w-full h-9 rounded-lg border border-[rgba(165,195,205,0.2)] bg-[#0f1f2a] px-2 text-xs text-[#eef5f7] font-mono-num"
              />
            </div>
            <div>
              <label className="block text-[10px] uppercase tracking-wider text-[#78909c] mb-1">
                Fee (bps)
              </label>
              <input
                type="number"
                min="0"
                step="1"
                value={feeBps}
                onChange={(e) => setFeeBps(e.target.value)}
                className="w-full h-9 rounded-lg border border-[rgba(165,195,205,0.2)] bg-[#0f1f2a] px-2 text-xs text-[#eef5f7] font-mono-num"
              />
            </div>
            <div>
              <label className="block text-[10px] uppercase tracking-wider text-[#78909c] mb-1">
                Div WHT (%)
              </label>
              <input
                type="number"
                min="0"
                max="50"
                step="0.5"
                value={whtPct}
                onChange={(e) => setWhtPct(e.target.value)}
                className="w-full h-9 rounded-lg border border-[rgba(165,195,205,0.2)] bg-[#0f1f2a] px-2 text-xs text-[#eef5f7] font-mono-num"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] uppercase tracking-wider text-[#78909c] mb-1">
              Description
            </label>
            <input
              type="text"
              placeholder="Optional strategy notes"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full h-9 rounded-lg border border-[rgba(165,195,205,0.2)] bg-[#0f1f2a] px-3 text-xs text-[#eef5f7]"
            />
          </div>

          {mode === 'paper' && (
            <label className="flex items-center gap-2 text-xs text-[#c7d7de] cursor-pointer">
              <input
                type="checkbox"
                checked={seedRecommended}
                onChange={(e) => setSeedRecommended(e.target.checked)}
                className="rounded border-[rgba(165,195,205,0.3)]"
              />
              Seed with Dec 22 recommended 4-lac core (POL, MEBL, FFC, ILP)
            </label>
          )}

          {error && <div className="text-xs text-rose-300">{error}</div>}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-3 rounded-lg border border-[rgba(165,195,205,0.2)] bg-[#10202b] text-xs text-[#b8cbd3] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={mutation.isPending}
              className="h-9 px-4 rounded-lg bg-[#48d5ad] text-[#061318] text-xs font-semibold hover:bg-[#5ee2bc] disabled:opacity-50 cursor-pointer"
            >
              {mutation.isPending ? 'Creating…' : 'Create Portfolio'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function TradingPage() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [subTab, setSubTab] = useState<SubTab>('positions');
  const [equityMode, setEquityMode] = useState<EquityMode>('return');
  const [journalTypeFilter, setJournalTypeFilter] = useState<string>('ALL');
  const [journalSearch, setJournalSearch] = useState<string>('');
  const [tradeModalOpen, setTradeModalOpen] = useState(false);
  const [editingTrade, setEditingTrade] = useState<TradeJournalItem | null>(null);
  const [prefillSymbol, setPrefillSymbol] = useState<string>('');
  const [prefillType, setPrefillType] = useState<TradeType>('BUY');
  const [newPortfolioOpen, setNewPortfolioOpen] = useState(false);
  const [confirmDeleteTradeId, setConfirmDeleteTradeId] = useState<number | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmDeletePortfolio, setConfirmDeletePortfolio] = useState(false);
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Settings form state
  const [setName, setSetName] = useState('');
  const [setDesc, setSetDesc] = useState('');
  const [setInitialCash, setSetInitialCash] = useState('');
  const [setFeeBps, setSetFeeBps] = useState('');
  const [setWhtPct, setSetWhtPct] = useState('');

  const showToast = (kind: 'ok' | 'err', text: string) => {
    setToast({ kind, text });
    window.setTimeout(() => setToast((prev) => (prev?.text === text ? null : prev)), 4000);
  };

  const portfoliosQuery = useQuery({
    queryKey: ['portfolios'],
    queryFn: () => api.portfolios(),
    staleTime: 15_000,
  });

  const portfolios = portfoliosQuery.data?.portfolios || [];

  // Select default portfolio on load
  useEffect(() => {
    if (portfolios.length === 0) return;
    const modeParam = searchParams.get('mode');
    if (selectedId === null || !portfolios.some((p) => p.id === selectedId)) {
      const target =
        (modeParam ? portfolios.find((p) => p.mode === modeParam) : undefined) || portfolios[0];
      setSelectedId(target.id);
    }
  }, [portfolios, selectedId, searchParams]);

  // Handle ?symbol=XYZ deep-link from PicksPage / StockViewPage
  useEffect(() => {
    const sym = searchParams.get('symbol');
    if (sym && portfolios.length > 0 && selectedId !== null) {
      setPrefillSymbol(sym.toUpperCase());
      setPrefillType('BUY');
      setEditingTrade(null);
      setTradeModalOpen(true);
      const next = new URLSearchParams(searchParams);
      next.delete('symbol');
      next.delete('mode');
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, portfolios, selectedId, setSearchParams]);

  const detailQuery = useQuery({
    queryKey: ['portfolio-detail', selectedId],
    queryFn: () => api.portfolioDetail(selectedId!),
    enabled: selectedId !== null,
    staleTime: 10_000,
  });

  const detail = detailQuery.data;

  useEffect(() => {
    if (!detail) return;
    setSetName(detail.portfolio.name);
    setSetDesc(detail.portfolio.description);
    setSetInitialCash(String(detail.portfolio.initial_cash));
    setSetFeeBps(String(detail.portfolio.default_fee_bps));
    setSetWhtPct(String(detail.portfolio.default_div_wht_pct));
  }, [detail]);

  const syncAfterMutation = (updated: PortfolioDetailResponse, msg?: string) => {
    queryClient.setQueryData(['portfolio-detail', updated.portfolio.id], updated);
    void queryClient.invalidateQueries({ queryKey: ['portfolios'] });
    if (msg) showToast('ok', msg);
  };

  const deleteTradeMutation = useMutation({
    mutationFn: (tradeId: number) => api.deleteTrade(selectedId!, tradeId),
    onSuccess: (updated) => {
      setConfirmDeleteTradeId(null);
      syncAfterMutation(updated, 'Trade deleted and P&L recalculated.');
    },
    onError: (err) => showToast('err', err instanceof Error ? err.message : 'Delete failed'),
  });

  const resetMutation = useMutation({
    mutationFn: (reseed: boolean) => api.resetPortfolio(selectedId!, { reseed_recommended: reseed }),
    onSuccess: (updated, reseed) => {
      setConfirmReset(false);
      syncAfterMutation(
        updated,
        reseed ? 'Paper portfolio reset & re-seeded with Dec 22 core.' : 'Paper portfolio cleared.'
      );
    },
    onError: (err) => showToast('err', err instanceof Error ? err.message : 'Reset failed'),
  });

  const seedMutation = useMutation({
    mutationFn: () => api.seedRecommendedPortfolio(selectedId!),
    onSuccess: (updated) => syncAfterMutation(updated, 'Seeded Dec 22 4-lac core positions.'),
    onError: (err) => showToast('err', err instanceof Error ? err.message : 'Seed failed'),
  });

  const updateSettingsMutation = useMutation({
    mutationFn: () =>
      api.updatePortfolio(selectedId!, {
        name: setName.trim(),
        description: setDesc.trim(),
        initial_cash: Math.max(0, Number(setInitialCash) || 0),
        default_fee_bps: Math.max(0, Number(setFeeBps) || 0),
        default_div_wht_pct: Math.max(0, Number(setWhtPct) || 0),
      }),
    onSuccess: (updated) => syncAfterMutation(updated, 'Portfolio settings saved.'),
    onError: (err) => showToast('err', err instanceof Error ? err.message : 'Save failed'),
  });

  const deletePortfolioMutation = useMutation({
    mutationFn: (id: number) => api.deletePortfolio(id),
    onSuccess: () => {
      setConfirmDeletePortfolio(false);
      setSelectedId(null);
      void queryClient.invalidateQueries({ queryKey: ['portfolios'] });
      showToast('ok', 'Portfolio deleted.');
    },
    onError: (err) => showToast('err', err instanceof Error ? err.message : 'Delete failed'),
  });

  // Quick paper vs live summary
  const defaultPaper = portfolios.find((p) => p.mode === 'paper');
  const defaultLive = portfolios.find((p) => p.mode === 'live');

  // Equity + Drawdown ECharts option
  const equityOption = useMemo<echarts.EChartsCoreOption>(() => {
    const curve = detail?.equity_curve || [];
    const dates = curve.map((c) => c.date);
    if (curve.length === 0) {
      return {
        title: {
          text: 'No trades yet — record a BUY to plot equity curve & drawdowns',
          left: 'center',
          top: 'center',
          textStyle: { color: '#78909c', fontSize: 12, fontWeight: 400 },
        },
      };
    }

    const topSeries: echarts.SeriesOption[] =
      equityMode === 'return'
        ? [
            {
              name: 'Portfolio %',
              type: 'line',
              xAxisIndex: 0,
              yAxisIndex: 0,
              data: curve.map((c) => c.return_pct),
              smooth: 0.15,
              symbolSize: curve.length <= 15 ? 7 : 4,
              lineStyle: { color: '#48d5ad', width: 2.4 },
              itemStyle: { color: '#48d5ad' },
              areaStyle: {
                color: {
                  type: 'linear',
                  x: 0,
                  y: 0,
                  x2: 0,
                  y2: 1,
                  colorStops: [
                    { offset: 0, color: 'rgba(72,213,173,0.22)' },
                    { offset: 1, color: 'rgba(72,213,173,0.01)' },
                  ],
                },
              },
            },
            {
              name: 'KSE-100 %',
              type: 'line',
              xAxisIndex: 0,
              yAxisIndex: 0,
              data: curve.map((c) => c.kse100_return_pct),
              smooth: 0.15,
              symbolSize: curve.length <= 15 ? 6 : 3,
              lineStyle: { color: '#f3c976', width: 1.8, type: 'dashed' },
              itemStyle: { color: '#f3c976' },
            },
          ]
        : [
            {
              name: 'Total Equity',
              type: 'line',
              xAxisIndex: 0,
              yAxisIndex: 0,
              data: curve.map((c) => c.equity),
              smooth: 0.15,
              symbolSize: curve.length <= 15 ? 7 : 4,
              lineStyle: { color: '#48d5ad', width: 2.4 },
              itemStyle: { color: '#48d5ad' },
            },
            {
              name: 'Capital In',
              type: 'line',
              xAxisIndex: 0,
              yAxisIndex: 0,
              data: curve.map((c) => c.capital_in),
              symbol: 'none',
              lineStyle: { color: '#8da4ff', width: 1.5, type: 'dashed' },
              itemStyle: { color: '#8da4ff' },
            },
          ];

    return {
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'cross' },
        backgroundColor: '#0b161f',
        borderColor: 'rgba(165,195,205,0.25)',
        textStyle: { color: '#e7f0f3', fontSize: 11 },
      },
      legend: {
        top: 2,
        left: 12,
        textStyle: { color: '#9cb1bb', fontSize: 11 },
      },
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      grid: [
        { left: 62, right: 20, top: 34, height: '53%' },
        { left: 62, right: 20, top: '72%', height: '19%' },
      ],
      xAxis: [
        {
          type: 'category',
          gridIndex: 0,
          data: dates,
          axisLabel: { show: false },
          axisLine: { lineStyle: { color: 'rgba(165,195,205,0.18)' } },
        },
        {
          type: 'category',
          gridIndex: 1,
          data: dates,
          axisLabel: { color: '#8ca3ae', fontSize: 10 },
          axisLine: { lineStyle: { color: 'rgba(165,195,205,0.18)' } },
        },
      ],
      yAxis: [
        {
          type: 'value',
          gridIndex: 0,
          scale: equityMode === 'value',
          axisLabel: {
            color: '#8ca3ae',
            fontSize: 10,
            formatter: (v: number) =>
              equityMode === 'return' ? `${v.toFixed(1)}%` : `${(v / 1000).toFixed(0)}k`,
          },
          splitLine: { lineStyle: { color: 'rgba(165,195,205,0.08)' } },
        },
        {
          type: 'value',
          gridIndex: 1,
          max: 0,
          axisLabel: {
            color: '#ff9c99',
            fontSize: 10,
            formatter: (v: number) => `${v.toFixed(1)}%`,
          },
          splitLine: { lineStyle: { color: 'rgba(165,195,205,0.06)' } },
        },
      ],
      series: [
        ...topSeries,
        {
          name: 'Drawdown %',
          type: 'line',
          xAxisIndex: 1,
          yAxisIndex: 1,
          data: curve.map((c) => c.drawdown_pct),
          smooth: 0.1,
          symbolSize: curve.length <= 15 ? 5 : 2,
          lineStyle: { color: '#ff7875', width: 1.5 },
          itemStyle: { color: '#ff7875' },
          areaStyle: { color: 'rgba(255,120,117,0.22)' },
        },
      ],
    };
  }, [detail?.equity_curve, equityMode]);

  // Winners vs Losers horizontal diverging bar chart
  const pnlBarOption = useMemo<echarts.EChartsCoreOption>(() => {
    const items = [...(detail?.pnl_breakdown || [])].sort((a, b) => a.total_pnl - b.total_pnl);
    if (items.length === 0) {
      return {
        title: {
          text: 'P&L breakdown will appear once you log trades',
          left: 'center',
          top: 'center',
          textStyle: { color: '#78909c', fontSize: 12, fontWeight: 400 },
        },
      };
    }
    return {
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: '#0b161f',
        borderColor: 'rgba(165,195,205,0.25)',
        textStyle: { color: '#e7f0f3', fontSize: 11 },
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [params];
          const idx = (list[0] as { dataIndex?: number })?.dataIndex ?? 0;
          const row = items[idx];
          if (!row) return '';
          return [
            `<strong>${row.symbol}</strong> — ${row.name}`,
            `Total P&L: <span style="color:${row.total_pnl >= 0 ? '#48d5ad' : '#ff7875'}">${fmtPKR(row.total_pnl, true, 2)}</span>`,
            `Unrealized: ${fmtPKR(row.unrealized_pnl, true, 2)}`,
            `Realized: ${fmtPKR(row.realized_pnl, true, 2)}`,
            `Dividends (net): ${fmtPKR(row.dividends_received, true, 2)}`,
            `Fees paid: ${fmtPKR(row.fees_paid, false, 2)}`,
          ].join('<br/>');
        },
      },
      grid: { left: 56, right: 64, top: 14, bottom: 26 },
      xAxis: {
        type: 'value',
        axisLabel: {
          color: '#8ca3ae',
          fontSize: 10,
          formatter: (v: number) => (Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${v}`),
        },
        splitLine: { lineStyle: { color: 'rgba(165,195,205,0.08)' } },
      },
      yAxis: {
        type: 'category',
        data: items.map((i) => i.symbol),
        axisLabel: { color: '#e7f0f3', fontSize: 11, fontWeight: 600 },
        axisLine: { lineStyle: { color: 'rgba(165,195,205,0.18)' } },
      },
      series: [
        {
          name: 'Total P&L',
          type: 'bar',
          barMaxWidth: 26,
          data: items.map((i) => ({
            value: i.total_pnl,
            itemStyle: {
              color: i.total_pnl >= 0 ? '#48d5ad' : '#ff7875',
              borderRadius: i.total_pnl >= 0 ? [0, 4, 4, 0] : [4, 0, 0, 4],
            },
          })),
          label: {
            show: true,
            position: 'outside',
            fontSize: 10,
            color: '#c7d7de',
            formatter: (p: { value?: unknown }) => {
              const v = Number(p.value) || 0;
              return `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
            },
          },
        },
      ],
    };
  }, [detail?.pnl_breakdown]);

  // Sector allocation donut
  const sectorOption = useMemo<echarts.EChartsCoreOption>(() => {
    const sectors = detail?.sector_allocation || [];
    const cash = Math.max(0, detail?.summary.cash_balance ?? 0);
    const data = [
      ...sectors.map((s) => ({ name: s.sector, value: s.market_value })),
      ...(cash > 1 ? [{ name: 'CASH', value: cash }] : []),
    ];
    if (data.length === 0) {
      return {
        title: {
          text: 'No holdings yet',
          left: 'center',
          top: 'center',
          textStyle: { color: '#78909c', fontSize: 12, fontWeight: 400 },
        },
      };
    }
    return {
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'item',
        backgroundColor: '#0b161f',
        borderColor: 'rgba(165,195,205,0.25)',
        textStyle: { color: '#e7f0f3', fontSize: 11 },
        formatter: '{b}: PKR {c} ({d}%)',
      },
      legend: {
        bottom: 0,
        textStyle: { color: '#9cb1bb', fontSize: 10 },
      },
      color: [...DONUT_COLORS, '#475569'],
      series: [
        {
          type: 'pie',
          radius: ['46%', '70%'],
          center: ['50%', '43%'],
          avoidLabelOverlap: true,
          itemStyle: { borderColor: '#0c1821', borderWidth: 2 },
          label: { show: false },
          data,
        },
      ],
    };
  }, [detail?.sector_allocation, detail?.summary.cash_balance]);

  const filteredJournal = useMemo(() => {
    const list = detail?.trades || [];
    return list.filter((t) => {
      if (journalTypeFilter !== 'ALL' && t.trade_type !== journalTypeFilter) return false;
      if (journalSearch.trim()) {
        const q = journalSearch.trim().toLowerCase();
        const hay = `${t.symbol || ''} ${t.instrument_name || ''} ${t.notes || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [detail?.trades, journalTypeFilter, journalSearch]);

  const openNewTrade = (sym = '', type: TradeType = 'BUY') => {
    setEditingTrade(null);
    setPrefillSymbol(sym);
    setPrefillType(type);
    setTradeModalOpen(true);
  };

  const handleExportCsv = () => {
    if (!detail) return;
    if (subTab === 'positions') {
      downloadCsv(
        detail.positions.map((p) => ({ ...p })),
        [
          'symbol',
          'name',
          'sector_name',
          'quantity',
          'avg_cost',
          'cost_basis',
          'current_price',
          'market_value',
          'weight_pct',
          'day_pnl',
          'unrealized_pnl',
          'unrealized_pnl_pct',
          'net_unrealized_after_exit',
          'realized_pnl',
          'dividends_received',
          'total_pnl',
          'first_buy_date',
          'holding_days',
        ],
        `${detail.portfolio.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-positions`
      );
    } else if (subTab === 'closed') {
      downloadCsv(
        detail.closed_trades.map((c) => ({ ...c })),
        [
          'symbol',
          'entry_date',
          'exit_date',
          'holding_days',
          'quantity',
          'entry_avg_cost',
          'exit_price',
          'gross_pnl',
          'fees',
          'tax',
          'net_pnl',
          'return_pct',
          'win',
          'notes',
        ],
        `${detail.portfolio.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-closed`
      );
    } else {
      downloadCsv(
        detail.trades.map((t) => ({ ...t })),
        [
          'trade_date',
          'trade_type',
          'symbol',
          'quantity',
          'price',
          'gross_value',
          'fees',
          'tax',
          'cash_impact',
          'notes',
        ],
        `${detail.portfolio.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-journal`
      );
    }
  };

  const s = detail?.summary;
  const r = detail?.risk_metrics;
  const isPaper = detail?.portfolio.mode === 'paper';

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#48d5ad]/15 border border-[#48d5ad]/30 flex items-center justify-center text-[#58dfb7]">
              <Wallet className="w-4 h-4" />
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight text-[#eef5f7]">
                Paper Trading &amp; Live Trade Tracker
              </h1>
              <p className="text-xs text-[#8ca3ae]">
                Mark-to-market P&amp;L, losses, drawdowns, fees, dividends, and actual broker fills — all reconciled to PSX quotes
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!detail}
            onClick={() => openNewTrade('', 'BUY')}
            className="h-9 inline-flex items-center gap-1.5 rounded-lg bg-[#48d5ad] px-3.5 text-xs font-semibold text-[#061318] hover:bg-[#5ee2bc] disabled:opacity-40 transition cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
            Record Trade
          </button>
          <button
            type="button"
            onClick={() => setNewPortfolioOpen(true)}
            className="h-9 inline-flex items-center gap-1.5 rounded-lg border border-[rgba(165,195,205,0.2)] bg-[#0f1f2a] px-3 text-xs font-medium text-[#dce8ed] hover:text-white hover:border-[#48d5ad]/40 transition cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            New Book
          </button>
          <button
            type="button"
            disabled={!detail}
            onClick={handleExportCsv}
            className="h-9 inline-flex items-center gap-1.5 rounded-lg border border-[rgba(165,195,205,0.2)] bg-[#0f1f2a] px-3 text-xs font-medium text-[#b8cbd3] hover:text-white disabled:opacity-40 transition cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            CSV
          </button>
          <button
            type="button"
            onClick={() => {
              void portfoliosQuery.refetch();
              void detailQuery.refetch();
            }}
            className="h-9 inline-flex items-center gap-1.5 rounded-lg border border-[rgba(165,195,205,0.2)] bg-[#0f1f2a] px-2.5 text-xs text-[#b8cbd3] hover:text-white transition cursor-pointer"
            title="Refresh mark-to-market prices"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${detailQuery.isFetching ? 'animate-spin text-[#48d5ad]' : ''}`} />
          </button>
        </div>
      </div>

      {/* Toast */}
      {toast && (
        <div
          className={`flex items-center justify-between rounded-xl border px-4 py-2 text-xs ${
            toast.kind === 'ok'
              ? 'border-emerald-400/35 bg-emerald-500/12 text-emerald-200'
              : 'border-rose-400/35 bg-rose-500/12 text-rose-200'
          }`}
        >
          <span>{toast.text}</span>
          <button type="button" onClick={() => setToast(null)} className="cursor-pointer opacity-75 hover:opacity-100">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Portfolio Switcher Pills */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {portfolios.map((p) => {
            const active = p.id === selectedId;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => setSelectedId(p.id)}
                className={`inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs transition cursor-pointer ${
                  active
                    ? p.mode === 'paper'
                      ? 'border-sky-400/50 bg-sky-500/15 text-[#eef5f7]'
                      : 'border-[#48d5ad]/55 bg-[#48d5ad]/15 text-[#eef5f7]'
                    : 'border-[rgba(165,195,205,0.16)] bg-[#0c1821] text-[#9cb1bb] hover:text-white hover:border-[rgba(165,195,205,0.3)]'
                }`}
              >
                <span
                  className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider ${
                    p.mode === 'paper'
                      ? 'bg-sky-500/20 text-sky-300'
                      : 'bg-emerald-500/20 text-[#58dfb7]'
                  }`}
                >
                  {p.mode === 'paper' ? <FlaskConical className="w-2.5 h-2.5" /> : <Briefcase className="w-2.5 h-2.5" />}
                  {p.mode}
                </span>
                <span className="font-semibold">{p.name}</span>
                <span className={`font-mono-num text-[11px] ${pctColorClass(p.summary.net_pnl)}`}>
                  {p.summary.trade_count > 0 || p.initial_cash > 0
                    ? `${fmtPercent(p.summary.net_return_pct)}`
                    : 'empty'}
                </span>
              </button>
            );
          })}
        </div>

        {/* Side-by-side Paper vs Live quick chip */}
        {defaultPaper && defaultLive && (defaultLive.summary.trade_count > 0 || defaultPaper.summary.trade_count > 0) && (
          <div className="flex items-center gap-3 rounded-xl border border-[rgba(165,195,205,0.14)] bg-[#09141c] px-3 py-1.5 text-[11px]">
            <span className="text-[#78909c]">Paper vs Live:</span>
            <span className="font-mono-num">
              <span className="text-sky-300">P</span>{' '}
              <span className={pctColorClass(defaultPaper.summary.net_pnl)}>
                {fmtPKR(defaultPaper.summary.net_pnl, true)}
              </span>
            </span>
            <span className="text-[#38505f]">|</span>
            <span className="font-mono-num">
              <span className="text-[#58dfb7]">L</span>{' '}
              <span className={pctColorClass(defaultLive.summary.net_pnl)}>
                {defaultLive.summary.trade_count > 0
                  ? fmtPKR(defaultLive.summary.net_pnl, true)
                  : 'No live trades yet'}
              </span>
            </span>
          </div>
        )}
      </div>

      {/* Mode Banner / Warnings */}
      {detail && s && (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-xs ${
            isPaper
              ? 'border-sky-400/25 bg-sky-500/8 text-sky-100'
              : 'border-emerald-400/25 bg-emerald-500/8 text-emerald-100'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {isPaper ? (
              <FlaskConical className="w-4 h-4 text-sky-300 shrink-0" />
            ) : (
              <Briefcase className="w-4 h-4 text-[#58dfb7] shrink-0" />
            )}
            <span className="truncate">
              <strong>{isPaper ? 'Paper Simulation' : 'Actual Trade Ledger'}:</strong>{' '}
              {detail.portfolio.description || 'Track positions, fees, dividends, and mark-to-market P&L.'}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0 text-[11px] font-mono-num text-[#b8cbd3]">
            <span>Valued as of {s.as_of_date}</span>
            {s.alpha_vs_kse100_pct !== null && (
              <span
                className={`rounded-full px-2 py-0.5 font-semibold ${
                  s.alpha_vs_kse100_pct >= 0
                    ? 'bg-emerald-500/20 text-[#58dfb7]'
                    : 'bg-rose-500/20 text-[#ff9c99]'
                }`}
              >
                α vs KSE100: {fmtPercent(s.alpha_vs_kse100_pct)}
              </span>
            )}
          </div>
        </div>
      )}

      {s?.cash_negative && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-400/35 bg-amber-500/10 px-4 py-2 text-xs text-amber-200">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              Cash balance is negative ({fmtPKR(s.cash_balance, false, 2)}). Log a <strong>DEPOSIT</strong> entry (or set Initial Cash in Settings) to match your brokerage funding so return % is accurate.
            </span>
          </div>
          <button
            type="button"
            onClick={() => openNewTrade('', 'DEPOSIT')}
            className="rounded-lg border border-amber-400/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/25 cursor-pointer shrink-0"
          >
            + Log Deposit
          </button>
        </div>
      )}

      {/* KPI Strip */}
      {s && r && (
        <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-8 gap-2.5">
          <KpiCard
            label="Total Equity"
            value={fmtPKR(s.total_equity)}
            subtext={`Cap in: ${fmtPKR(s.total_capital_in)}`}
          />
          <KpiCard
            label="Net P&L"
            value={fmtPKR(s.net_pnl, true)}
            delta={s.net_return_pct}
            deltaText={`${fmtPercent(s.net_return_pct)} total return`}
          />
          <KpiCard
            label="Unrealized P&L"
            value={fmtPKR(s.unrealized_pnl, true)}
            delta={s.unrealized_pnl}
            deltaText={`${fmtPercent(s.unrealized_pnl_pct)} · ${s.open_winners_count}W / ${s.open_losers_count}L`}
          />
          <KpiCard
            label="Realized P&L"
            value={fmtPKR(s.realized_pnl, true)}
            delta={s.realized_pnl}
            deltaText={
              r.closed_trade_count > 0
                ? `${r.closed_trade_count} closed · ${r.win_rate_pct ?? 0}% win`
                : 'No closed trades'
            }
          />
          <KpiCard
            label="Today's P&L"
            value={fmtPKR(s.day_pnl, true)}
            delta={s.day_pnl}
            deltaText={`${fmtPercent(s.day_pnl_pct)} session`}
          />
          <KpiCard
            label="Max Drawdown"
            value={fmtPercent(s.max_drawdown_pct)}
            delta={s.max_drawdown_pkr < 0 ? -1 : 0}
            deltaText={s.max_drawdown_pkr < 0 ? fmtPKR(s.max_drawdown_pkr, true) : 'No drawdown'}
          />
          <KpiCard
            label="Dividends (Net)"
            value={fmtPKR(s.dividends_received)}
            subtext={`Est/yr: ${fmtPKR(s.est_annual_dividend)}`}
          />
          <KpiCard
            label="Cash / Fees"
            value={fmtPKR(s.cash_balance)}
            subtext={`Fees+Tax: ${fmtPKR(s.total_fees_paid + s.total_tax_paid)}`}
          />
        </div>
      )}

      {/* Charts Row */}
      {detail && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
          <div className="xl:col-span-6">
            <EChartBox
              title="Equity Curve & Underwater Drawdown"
              subtitle={
                equityMode === 'return'
                  ? 'Unitized portfolio return % vs KSE-100 benchmark (lower pane: drawdown %)'
                  : 'Total portfolio equity PKR vs net capital invested'
              }
              height={320}
              filename="portfolio-equity-curve"
              option={equityOption}
              headerRight={
                <div className="inline-flex rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#0f1f2a] p-0.5 text-[11px]">
                  {(['return', 'value'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setEquityMode(m)}
                      className={`px-2 py-0.5 rounded-md cursor-pointer transition ${
                        equityMode === m ? 'bg-[#48d5ad] text-[#061318] font-semibold' : 'text-[#9cb1bb]'
                      }`}
                    >
                      {m === 'return' ? '% vs KSE100' : 'PKR'}
                    </button>
                  ))}
                </div>
              }
            />
          </div>

          <div className="xl:col-span-4">
            <EChartBox
              title="Gains & Losses by Stock"
              subtitle="Total P&L (unrealized + realized + dividends)"
              height={320}
              filename="portfolio-pnl-breakdown"
              option={pnlBarOption}
            />
          </div>

          <div className="xl:col-span-2">
            <EChartBox
              title="Allocation"
              subtitle="Sectors + cash"
              height={320}
              filename="portfolio-allocation"
              option={sectorOption}
            />
          </div>
        </div>
      )}

      {/* Empty CTA for new / empty live or paper book */}
      {detail && detail.trades.length === 0 && (
        <div className="rounded-xl border border-dashed border-[rgba(165,195,205,0.22)] bg-[#0c1821]/70 p-6 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-[#eef5f7]">
              {isPaper ? 'This paper portfolio has no trades yet' : 'Start logging your actual PSX trades'}
            </h3>
            <p className="text-xs text-[#8ca3ae] mt-1">
              {isPaper
                ? 'Load the recommended Dec 22 PKR 400,000 4-stock core (POL, MEBL, FFC, ILP) or place your own simulated BUY order.'
                : 'Record your broker deposits, real BUY/SELL fills (with exact commission & CGT), and dividends received.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {isPaper && (
              <button
                type="button"
                disabled={seedMutation.isPending}
                onClick={() => seedMutation.mutate()}
                className="h-9 px-3.5 rounded-lg border border-sky-400/40 bg-sky-500/15 text-xs font-semibold text-sky-200 hover:bg-sky-500/25 cursor-pointer"
              >
                Load Dec 22 Core (4 Lac)
              </button>
            )}
            <button
              type="button"
              onClick={() => openNewTrade('', isPaper ? 'BUY' : 'DEPOSIT')}
              className="h-9 px-3.5 rounded-lg bg-[#48d5ad] text-[#061318] text-xs font-semibold hover:bg-[#5ee2bc] cursor-pointer"
            >
              {isPaper ? '+ Place Paper Trade' : '+ Log Deposit / Trade'}
            </button>
          </div>
        </div>
      )}

      {/* Sub-Tabs */}
      {detail && (
        <div className="rounded-xl border border-[rgba(165,195,205,0.14)] bg-[#0c1821]/90 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-[rgba(165,195,205,0.12)]">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['positions', `Open Positions (${detail.positions.length})`, TrendingUp],
                  ['closed', `Closed & Losses (${detail.closed_trades.length})`, TrendingDown],
                  ['journal', `Trade Journal (${detail.trades.length})`, Coins],
                  ['settings', 'Settings', Settings],
                ] as const
              ).map(([id, label, Icon]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setSubTab(id)}
                  className={`h-8 inline-flex items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition cursor-pointer ${
                    subTab === id
                      ? 'bg-[#48d5ad]/16 text-[#66e5c0] border border-[#48d5ad]/35'
                      : 'text-[#9cb1bb] hover:text-white border border-transparent hover:bg-white/5'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {label}
                </button>
              ))}
            </div>

            {subTab === 'journal' && (
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={journalTypeFilter}
                  onChange={(e) => setJournalTypeFilter(e.target.value)}
                  className="h-7 rounded-md border border-[rgba(165,195,205,0.18)] bg-[#0f1f2a] px-2 text-[11px] text-[#dce8ed]"
                >
                  <option value="ALL">All types</option>
                  {TRADE_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  placeholder="Filter symbol or note…"
                  value={journalSearch}
                  onChange={(e) => setJournalSearch(e.target.value)}
                  className="h-7 rounded-md border border-[rgba(165,195,205,0.18)] bg-[#0f1f2a] px-2.5 text-[11px] text-[#eef5f7] w-44"
                />
              </div>
            )}
          </div>

          {/* Tab 1: Open Positions */}
          {subTab === 'positions' && (
            <div className="overflow-x-auto">
              {detail.positions.length === 0 ? (
                <div className="p-8 text-center text-xs text-[#78909c]">
                  No open positions in this book yet.
                </div>
              ) : (
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-[rgba(165,195,205,0.12)] text-[10px] uppercase tracking-wider text-[#78909c]">
                      <th className="text-left px-4 py-2.5">Symbol</th>
                      <th className="text-right px-2.5 py-2.5">Qty</th>
                      <th className="text-right px-2.5 py-2.5">Avg Cost*</th>
                      <th className="text-right px-2.5 py-2.5">Last Price</th>
                      <th className="text-right px-2.5 py-2.5">Market Val</th>
                      <th className="text-right px-2.5 py-2.5">Wt %</th>
                      <th className="text-right px-2.5 py-2.5">Today</th>
                      <th className="text-right px-2.5 py-2.5">Unrealized P&amp;L</th>
                      <th className="text-right px-2.5 py-2.5">After Exit Fee</th>
                      <th className="text-right px-2.5 py-2.5">Real. / Div</th>
                      <th className="text-right px-2.5 py-2.5">Days</th>
                      <th className="text-right px-4 py-2.5">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.positions.map((pos) => (
                      <tr
                        key={pos.symbol}
                        className={`border-b border-[rgba(165,195,205,0.08)] last:border-b-0 transition ${
                          pos.is_loss
                            ? 'bg-rose-500/[0.045] hover:bg-rose-500/[0.08]'
                            : 'hover:bg-white/[0.025]'
                        }`}
                      >
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <Link
                              to={`/stocks/${encodeURIComponent(pos.symbol)}`}
                              className="font-bold text-[#eef5f7] hover:text-[#58dfb7]"
                            >
                              {pos.symbol}
                            </Link>
                            {pos.is_loss ? (
                              <ArrowDownRight className="w-3.5 h-3.5 text-[#ff7875]" />
                            ) : (
                              <ArrowUpRight className="w-3.5 h-3.5 text-[#48d5ad]" />
                            )}
                          </div>
                          <div className="text-[10px] text-[#78909c] truncate max-w-[170px]">
                            {pos.sector_name}
                          </div>
                        </td>
                        <td className="text-right px-2.5 py-2.5 font-mono-num text-[#dce8ed]">
                          {pos.quantity.toLocaleString()}
                        </td>
                        <td className="text-right px-2.5 py-2.5 font-mono-num text-[#b8cbd3]">
                          {fmtNumber(pos.avg_cost)}
                        </td>
                        <td className="text-right px-2.5 py-2.5 font-mono-num whitespace-nowrap">
                          <div className="text-[#eef5f7]">{fmtNumber(pos.current_price)}</div>
                          <div className={`text-[10px] ${pctColorClass(pos.day_change_pct)}`}>
                            {fmtPercent(pos.day_change_pct)}
                          </div>
                        </td>
                        <td className="text-right px-2.5 py-2.5 font-mono-num text-[#eef5f7] whitespace-nowrap">
                          {fmtPKR(pos.market_value)}
                        </td>
                        <td className="text-right px-2.5 py-2.5 font-mono-num text-[#9cb1bb]">
                          {fmtNumber(pos.weight_pct, 1)}%
                        </td>
                        <td className={`text-right px-2.5 py-2.5 font-mono-num whitespace-nowrap ${pctColorClass(pos.day_pnl)}`}>
                          {fmtPKR(pos.day_pnl, true)}
                        </td>
                        <td className={`text-right px-2.5 py-2.5 font-mono-num whitespace-nowrap ${pctColorClass(pos.unrealized_pnl)}`}>
                          <div className="font-semibold">{fmtPKR(pos.unrealized_pnl, true, 2)}</div>
                          <div className="text-[10px]">{fmtPercent(pos.unrealized_pnl_pct)}</div>
                        </td>
                        <td className={`text-right px-2.5 py-2.5 font-mono-num whitespace-nowrap ${pctColorClass(pos.net_unrealized_after_exit)}`}>
                          {fmtPKR(pos.net_unrealized_after_exit, true, 2)}
                        </td>
                        <td className="text-right px-2.5 py-2.5 font-mono-num whitespace-nowrap text-[11px] text-[#9cb1bb]">
                          <div>
                            R:{' '}
                            <span className={pctColorClass(pos.realized_pnl)}>
                              {fmtPKR(pos.realized_pnl, true)}
                            </span>
                          </div>
                          <div>D: {fmtPKR(pos.dividends_received)}</div>
                        </td>
                        <td className="text-right px-2.5 py-2.5 font-mono-num text-[#9cb1bb]">
                          {pos.holding_days ?? '—'}d
                        </td>
                        <td className="text-right px-4 py-2.5 whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => openNewTrade(pos.symbol, 'BUY')}
                              className="rounded border border-emerald-400/35 bg-emerald-500/12 px-2 py-0.5 text-[10px] font-semibold text-[#58dfb7] hover:bg-emerald-500/20 cursor-pointer"
                            >
                              Buy
                            </button>
                            <button
                              type="button"
                              onClick={() => openNewTrade(pos.symbol, 'SELL')}
                              className="rounded border border-rose-400/35 bg-rose-500/12 px-2 py-0.5 text-[10px] font-semibold text-[#ff9c99] hover:bg-rose-500/20 cursor-pointer"
                            >
                              Sell
                            </button>
                            <button
                              type="button"
                              onClick={() => openNewTrade(pos.symbol, 'DIVIDEND')}
                              className="rounded border border-amber-400/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200 hover:bg-amber-500/20 cursor-pointer"
                              title="Log dividend"
                            >
                              Div
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {detail.positions.length > 0 && (
                <div className="px-4 py-2 text-[10px] text-[#78909c] border-t border-[rgba(165,195,205,0.08)]">
                  * Avg Cost includes capitalized BUY fees/taxes. &ldquo;After Exit Fee&rdquo; deducts an estimated{' '}
                  {detail.portfolio.default_fee_bps} bps exit commission/CDC levy.
                </div>
              )}
            </div>
          )}

          {/* Tab 2: Closed Trades & Loss Analysis */}
          {subTab === 'closed' && (
            <div className="p-4 space-y-4">
              {r && (
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
                  <KpiCard
                    label="Win Rate"
                    value={r.win_rate_pct !== null ? `${r.win_rate_pct.toFixed(1)}%` : '—'}
                    subtext={`${r.winning_trades}W / ${r.losing_trades}L`}
                  />
                  <KpiCard
                    label="Avg Win"
                    value={fmtPKR(r.avg_win_pkr, true)}
                    delta={r.avg_win_pkr}
                  />
                  <KpiCard
                    label="Avg Loss"
                    value={fmtPKR(r.avg_loss_pkr, true)}
                    delta={r.avg_loss_pkr}
                  />
                  <KpiCard
                    label="Profit Factor"
                    value={
                      r.profit_factor !== null
                        ? r.profit_factor.toFixed(2)
                        : r.winning_trades > 0 && r.losing_trades === 0
                          ? '∞'
                          : '—'
                    }
                    subtext="Gross wins / losses"
                  />
                  <KpiCard
                    label="Largest Gain"
                    value={r.largest_gain ? fmtPKR(r.largest_gain.total_pnl, true) : '—'}
                    delta={r.largest_gain?.total_pnl}
                    deltaText={r.largest_gain?.symbol || undefined}
                  />
                  <KpiCard
                    label="Largest Loss"
                    value={r.largest_loss ? fmtPKR(r.largest_loss.total_pnl, true) : '—'}
                    delta={r.largest_loss?.total_pnl}
                    deltaText={r.largest_loss?.symbol || undefined}
                  />
                </div>
              )}

              {detail.closed_trades.length === 0 ? (
                <div className="rounded-lg border border-dashed border-[rgba(165,195,205,0.18)] p-6 text-center text-xs text-[#78909c]">
                  No closed round-trip trades yet. When you record a <strong>SELL</strong>, exact realized gain/loss, holding period, fees, and win/loss stats appear here.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-[rgba(165,195,205,0.12)] text-[10px] uppercase tracking-wider text-[#78909c]">
                        <th className="text-left px-3 py-2">Exit Date</th>
                        <th className="text-left px-3 py-2">Symbol</th>
                        <th className="text-right px-2.5 py-2">Qty</th>
                        <th className="text-right px-2.5 py-2">Entry Avg</th>
                        <th className="text-right px-2.5 py-2">Exit Price</th>
                        <th className="text-right px-2.5 py-2">Gross P&amp;L</th>
                        <th className="text-right px-2.5 py-2">Fees + Tax</th>
                        <th className="text-right px-2.5 py-2">Net P&amp;L</th>
                        <th className="text-right px-2.5 py-2">Return</th>
                        <th className="text-right px-2.5 py-2">Hold</th>
                        <th className="text-center px-2.5 py-2">Result</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.closed_trades.map((ct) => (
                        <tr
                          key={ct.trade_id}
                          className={`border-b border-[rgba(165,195,205,0.08)] last:border-b-0 ${
                            ct.win ? 'hover:bg-white/[0.02]' : 'bg-rose-500/[0.045] hover:bg-rose-500/[0.08]'
                          }`}
                        >
                          <td className="px-3 py-2 font-mono-num text-[#9cb1bb]">{ct.exit_date}</td>
                          <td className="px-3 py-2 font-bold text-[#eef5f7]">{ct.symbol}</td>
                          <td className="text-right px-2.5 py-2 font-mono-num">{ct.quantity}</td>
                          <td className="text-right px-2.5 py-2 font-mono-num text-[#b8cbd3]">
                            {fmtNumber(ct.entry_avg_cost)}
                          </td>
                          <td className="text-right px-2.5 py-2 font-mono-num text-[#eef5f7]">
                            {fmtNumber(ct.exit_price)}
                          </td>
                          <td className={`text-right px-2.5 py-2 font-mono-num ${pctColorClass(ct.gross_pnl)}`}>
                            {fmtPKR(ct.gross_pnl, true, 2)}
                          </td>
                          <td className="text-right px-2.5 py-2 font-mono-num text-amber-200/90">
                            {fmtPKR(ct.fees + ct.tax, false, 2)}
                          </td>
                          <td className={`text-right px-2.5 py-2 font-mono-num font-semibold ${pctColorClass(ct.net_pnl)}`}>
                            {fmtPKR(ct.net_pnl, true, 2)}
                          </td>
                          <td className={`text-right px-2.5 py-2 font-mono-num ${pctColorClass(ct.return_pct)}`}>
                            {fmtPercent(ct.return_pct)}
                          </td>
                          <td className="text-right px-2.5 py-2 font-mono-num text-[#9cb1bb]">
                            {ct.holding_days ?? '—'}d
                          </td>
                          <td className="text-center px-2.5 py-2">
                            <span
                              className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                                ct.win
                                  ? 'border-emerald-400/40 bg-emerald-500/15 text-[#58dfb7]'
                                  : 'border-rose-400/40 bg-rose-500/15 text-[#ff9c99]'
                              }`}
                            >
                              {ct.win ? 'WIN' : 'LOSS'}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* Tab 3: Trade Journal */}
          {subTab === 'journal' && (
            <div className="overflow-x-auto">
              {filteredJournal.length === 0 ? (
                <div className="p-8 text-center text-xs text-[#78909c]">
                  No transactions match the current filter.
                </div>
              ) : (
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-[rgba(165,195,205,0.12)] text-[10px] uppercase tracking-wider text-[#78909c]">
                      <th className="text-left px-4 py-2.5">Date</th>
                      <th className="text-left px-2.5 py-2.5">Type</th>
                      <th className="text-left px-2.5 py-2.5">Symbol</th>
                      <th className="text-right px-2.5 py-2.5">Qty</th>
                      <th className="text-right px-2.5 py-2.5">Price</th>
                      <th className="text-right px-2.5 py-2.5">Fees</th>
                      <th className="text-right px-2.5 py-2.5">Tax</th>
                      <th className="text-right px-2.5 py-2.5">Cash Impact</th>
                      <th className="text-left px-3 py-2.5">Notes</th>
                      <th className="text-right px-4 py-2.5">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredJournal.map((t) => (
                      <tr
                        key={t.id}
                        className="border-b border-[rgba(165,195,205,0.08)] last:border-b-0 hover:bg-white/[0.025]"
                      >
                        <td className="px-4 py-2.5 font-mono-num text-[#9cb1bb] whitespace-nowrap">
                          {t.trade_date}
                        </td>
                        <td className="px-2.5 py-2.5 whitespace-nowrap">
                          <span className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-semibold ${tradeTypeBadge(t.trade_type)}`}>
                            {t.trade_type}
                          </span>
                        </td>
                        <td className="px-2.5 py-2.5 whitespace-nowrap">
                          {t.symbol ? (
                            <Link
                              to={`/stocks/${encodeURIComponent(t.symbol)}`}
                              className="font-bold text-[#eef5f7] hover:text-[#58dfb7]"
                            >
                              {t.symbol}
                            </Link>
                          ) : (
                            <span className="text-[#78909c]">CASH</span>
                          )}
                        </td>
                        <td className="text-right px-2.5 py-2.5 font-mono-num text-[#dce8ed]">
                          {t.trade_type === 'DEPOSIT' || t.trade_type === 'WITHDRAW' ? '—' : t.quantity}
                        </td>
                        <td className="text-right px-2.5 py-2.5 font-mono-num text-[#eef5f7]">
                          {fmtNumber(t.price)}
                        </td>
                        <td className="text-right px-2.5 py-2.5 font-mono-num text-amber-200/90">
                          {t.fees > 0 ? fmtNumber(t.fees) : '—'}
                        </td>
                        <td className="text-right px-2.5 py-2.5 font-mono-num text-amber-200/90">
                          {t.tax > 0 ? fmtNumber(t.tax) : '—'}
                        </td>
                        <td className={`text-right px-2.5 py-2.5 font-mono-num font-semibold whitespace-nowrap ${pctColorClass(t.cash_impact)}`}>
                          {fmtPKR(t.cash_impact, true, 2)}
                        </td>
                        <td className="px-3 py-2.5 text-[11px] text-[#9cb1bb] max-w-[260px] truncate" title={t.notes}>
                          {t.notes || '—'}
                        </td>
                        <td className="text-right px-4 py-2.5 whitespace-nowrap">
                          {confirmDeleteTradeId === t.id ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={deleteTradeMutation.isPending}
                                onClick={() => deleteTradeMutation.mutate(t.id)}
                                className="rounded bg-rose-500 px-2 py-0.5 text-[10px] font-semibold text-white cursor-pointer"
                              >
                                Delete
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteTradeId(null)}
                                className="rounded border border-[rgba(165,195,205,0.25)] px-1.5 py-0.5 text-[10px] text-[#b8cbd3] cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingTrade(t);
                                  setTradeModalOpen(true);
                                }}
                                title="Edit trade"
                                className="text-[#9cb1bb] hover:text-[#58dfb7] cursor-pointer"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteTradeId(t.id)}
                                title="Delete trade"
                                className="text-[#9cb1bb] hover:text-[#ff7875] cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}

          {/* Tab 4: Settings */}
          {subTab === 'settings' && (
            <div className="p-5 grid grid-cols-1 lg:grid-cols-2 gap-6">
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  updateSettingsMutation.mutate();
                }}
              >
                <h3 className="text-sm font-semibold text-[#eef5f7]">Book Settings</h3>
                <div>
                  <label className="block text-[11px] uppercase tracking-wider text-[#78909c] mb-1">
                    Name
                  </label>
                  <input
                    type="text"
                    required
                    value={setName}
                    onChange={(e) => setSetName(e.target.value)}
                    className="w-full h-9 rounded-lg border border-[rgba(165,195,205,0.2)] bg-[#0f1f2a] px-3 text-xs text-[#eef5f7]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] uppercase tracking-wider text-[#78909c] mb-1">
                    Description
                  </label>
                  <input
                    type="text"
                    value={setDesc}
                    onChange={(e) => setSetDesc(e.target.value)}
                    className="w-full h-9 rounded-lg border border-[rgba(165,195,205,0.2)] bg-[#0f1f2a] px-3 text-xs text-[#eef5f7]"
                  />
                </div>
                <div className="grid grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-[10px] uppercase tracking-wider text-[#78909c] mb-1">
                      Initial Cash
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={setInitialCash}
                      onChange={(e) => setSetInitialCash(e.target.value)}
                      className="w-full h-9 rounded-lg border border-[rgba(165,195,205,0.2)] bg-[#0f1f2a] px-2.5 text-xs text-[#eef5f7] font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] uppercase tracking-wider text-[#78909c] mb-1">
                      Default Fee (bps)
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={setFeeBps}
                      onChange={(e) => setSetFeeBps(e.target.value)}
                      className="w-full h-9 rounded-lg border border-[rgba(165,195,205,0.2)] bg-[#0f1f2a] px-2.5 text-xs text-[#eef5f7] font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] uppercase tracking-wider text-[#78909c] mb-1">
                      Div WHT (%)
                    </label>
                    <input
                      type="number"
                      min="0"
                      max="50"
                      step="0.5"
                      value={setWhtPct}
                      onChange={(e) => setSetWhtPct(e.target.value)}
                      className="w-full h-9 rounded-lg border border-[rgba(165,195,205,0.2)] bg-[#0f1f2a] px-2.5 text-xs text-[#eef5f7] font-mono-num"
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={updateSettingsMutation.isPending}
                  className="h-9 px-4 rounded-lg bg-[#48d5ad] text-[#061318] text-xs font-semibold hover:bg-[#5ee2bc] disabled:opacity-50 cursor-pointer"
                >
                  {updateSettingsMutation.isPending ? 'Saving…' : 'Save Settings'}
                </button>
              </form>

              <div className="space-y-4">
                <h3 className="text-sm font-semibold text-[#eef5f7]">Reset &amp; Management</h3>
                {isPaper && (
                  <div className="rounded-xl border border-sky-400/25 bg-sky-500/8 p-4 space-y-2.5">
                    <div className="text-xs font-semibold text-sky-200 flex items-center gap-1.5">
                      <RotateCcw className="w-3.5 h-3.5" />
                      Reset Paper Portfolio
                    </div>
                    <p className="text-[11px] text-[#b8cbd3]">
                      Clear all simulated trades in this paper book and optionally re-seed the Dec 22 PKR 400,000 recommended core.
                    </p>
                    {confirmReset ? (
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={resetMutation.isPending}
                          onClick={() => resetMutation.mutate(true)}
                          className="h-8 px-3 rounded-lg bg-sky-500 text-[#061318] text-xs font-semibold cursor-pointer"
                        >
                          Confirm Reset + Re-seed Core
                        </button>
                        <button
                          type="button"
                          disabled={resetMutation.isPending}
                          onClick={() => resetMutation.mutate(false)}
                          className="h-8 px-3 rounded-lg border border-amber-400/40 bg-amber-500/15 text-amber-200 text-xs font-semibold cursor-pointer"
                        >
                          Clear to Empty Cash
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmReset(false)}
                          className="h-8 px-3 rounded-lg border border-[rgba(165,195,205,0.2)] text-xs text-[#b8cbd3] cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmReset(true)}
                        className="h-8 px-3 rounded-lg border border-sky-400/40 bg-sky-500/15 text-sky-200 text-xs font-semibold hover:bg-sky-500/25 cursor-pointer"
                      >
                        Reset Paper Book…
                      </button>
                    )}
                  </div>
                )}

                {portfolios.length > 1 && (
                  <div className="rounded-xl border border-rose-400/25 bg-rose-500/8 p-4 space-y-2.5">
                    <div className="text-xs font-semibold text-rose-200 flex items-center gap-1.5">
                      <Trash2 className="w-3.5 h-3.5" />
                      Delete Portfolio Book
                    </div>
                    <p className="text-[11px] text-[#b8cbd3]">
                      Permanently deletes &ldquo;{detail.portfolio.name}&rdquo; and all {detail.trades.length} recorded transactions inside it.
                    </p>
                    {confirmDeletePortfolio ? (
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={deletePortfolioMutation.isPending}
                          onClick={() => deletePortfolioMutation.mutate(detail.portfolio.id)}
                          className="h-8 px-3 rounded-lg bg-rose-500 text-white text-xs font-semibold cursor-pointer"
                        >
                          Permanently Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeletePortfolio(false)}
                          className="h-8 px-3 rounded-lg border border-[rgba(165,195,205,0.2)] text-xs text-[#b8cbd3] cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeletePortfolio(true)}
                        className="h-8 px-3 rounded-lg border border-rose-400/40 bg-rose-500/15 text-rose-200 text-xs font-semibold hover:bg-rose-500/25 cursor-pointer"
                      >
                        Delete Book…
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Modals */}
      {selectedId !== null && (
        <TradeTicketModal
          open={tradeModalOpen}
          onClose={() => {
            setTradeModalOpen(false);
            setEditingTrade(null);
            setPrefillSymbol('');
          }}
          portfolios={portfolios}
          activePortfolioId={selectedId}
          activePositions={detail?.positions || []}
          editingTrade={editingTrade}
          initialSymbol={prefillSymbol}
          initialType={prefillType}
          onSaved={(updated) => {
            setSelectedId(updated.portfolio.id);
            syncAfterMutation(
              updated,
              editingTrade ? 'Trade updated and P&L recalculated.' : 'Trade recorded and P&L updated.'
            );
          }}
        />
      )}

      <NewPortfolioModal
        open={newPortfolioOpen}
        onClose={() => setNewPortfolioOpen(false)}
        onCreated={(created) => {
          setSelectedId(created.portfolio.id);
          syncAfterMutation(created, `Created "${created.portfolio.name}".`);
        }}
      />
    </div>
  );
}
