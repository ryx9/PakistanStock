import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import type * as echarts from 'echarts';
import {
  AlertTriangle,
  Download,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api';
import { EChartBox } from '../components/EChartBox';
import { KpiCard } from '../components/KpiCard';
import { useTheme } from '../state/ThemeContext';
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
import { chartTooltipStyle, hexAlpha } from '../utils/themeChart';

type SubTab = 'positions' | 'closed' | 'journal' | 'settings';
type EquityMode = 'return' | 'value';

const TRADE_TYPES: TradeType[] = ['BUY', 'SELL', 'DIVIDEND', 'DEPOSIT', 'WITHDRAW'];

function fmtPKR(value: number | null | undefined, signed = false, decimals = 0): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const sign = signed ? (value > 0 ? '+' : value < 0 ? '-' : '') : value < 0 ? '-' : '';
  const abs = Math.abs(value);
  return `${sign}PKR ${abs.toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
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
  const [stopLoss, setStopLoss] = useState<string>('');
  const [riskCheck, setRiskCheck] = useState<{
    symbol: string;
    sector: string;
    projected_stock_weight_pct: number;
    projected_sector_weight_pct: number;
    avg_volume_30d: number | null;
    estimated_days_to_exit: number | null;
    suggested_max_shares_from_stop: number | null;
    trade_risk_pct: number | null;
    warnings: string[];
    blocked: boolean;
  } | null>(null);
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
    setStopLoss('');
    setRiskCheck(null);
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
  const stopLossNum = Number(stopLoss) || 0;
  const gross = isCashMove ? priceNum : qtyNum * priceNum;

  useEffect(() => {
    if (!open || tradeType !== 'BUY' || !symbol.trim() || qtyNum <= 0 || priceNum <= 0) {
      setRiskCheck(null);
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch('/api/risk/check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            portfolio_id: portfolioId,
            symbol: symbol.trim().toUpperCase(),
            quantity: qtyNum,
            price: priceNum,
            stop_price: stopLossNum > 0 ? stopLossNum : null,
          }),
        });
        if (!res.ok) {
          setRiskCheck(null);
          return;
        }
        const data = await res.json();
        setRiskCheck(data);
      } catch {
        setRiskCheck(null);
      }
    }, 280);
    return () => window.clearTimeout(timer);
  }, [open, portfolioId, tradeType, symbol, qtyNum, priceNum, stopLossNum]);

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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4" onClick={onClose}>
      <div
        className="w-full max-w-xl terminal-panel bg-[var(--bg)] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border)]">
          <div>
            <h2 className="text-[15px] font-semibold">
              {editingTrade ? `Edit Trade #${editingTrade.id}` : 'Record Trade / Cash Entry'}
            </h2>
            <p className="text-[12px] text-[var(--ink-muted)]">
              Log paper simulations or real PSX broker fills with fees &amp; tax
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close modal" className="text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer p-1">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form
          className="p-4 space-y-3.5 max-h-[82vh] overflow-y-auto"
          onSubmit={(e) => {
            e.preventDefault();
            setSubmitError(null);
            saveMutation.mutate();
          }}
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] uppercase tracking-wider text-[var(--ink-muted)] mb-1">
                Portfolio
              </label>
              <select
                value={portfolioId}
                disabled={Boolean(editingTrade)}
                onChange={(e) => setPortfolioId(Number(e.target.value))}
                className="terminal-input w-full h-9 px-2.5 text-[13px] disabled:opacity-60"
              >
                {portfolios.map((p) => (
                  <option key={p.id} value={p.id}>
                    [{p.mode.toUpperCase()}] {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] uppercase tracking-wider text-[var(--ink-muted)] mb-1">
                Date
              </label>
              <input
                type="date"
                required
                value={tradeDate}
                onChange={(e) => setTradeDate(e.target.value)}
                className="terminal-input w-full h-9 px-2.5 text-[13px] tabular-nums"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] uppercase tracking-wider text-[var(--ink-muted)] mb-1">
              Action
            </label>
            <div className="grid grid-cols-5 gap-1">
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
                  className={`h-8 rounded border text-[12px] font-medium cursor-pointer ${
                    tradeType === t
                      ? 'bg-[var(--ink)] text-[var(--bg)] border-[var(--ink)]'
                      : 'border-[var(--border)] text-[var(--ink-muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>
          </div>

          {!isCashMove && (
            <div>
              <label className="block text-[11px] uppercase tracking-wider text-[var(--ink-muted)] mb-1">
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
                  className="terminal-input flex-1 h-9 px-3 text-[13px] uppercase tabular-nums"
                />
                <button
                  type="button"
                  disabled={!symbol.trim() || quoteLoading}
                  onClick={() => void fetchQuote(symbol, true)}
                  className="terminal-btn h-9 px-3 text-[12px] disabled:opacity-40 whitespace-nowrap"
                >
                  {quoteLoading ? 'Loading…' : 'Use Latest Price'}
                </button>
              </div>
              {quote && (
                <div className="mt-1.5 flex flex-wrap items-center gap-x-3 text-[12px] text-[var(--ink-muted)] tabular-nums">
                  <span className="text-[var(--ink)] font-medium">{quote.name}</span>
                  <span>PKR {fmtNumber(quote.price)}</span>
                  <span className={pctColorClass(quote.change_pct)}>{fmtPercent(quote.change_pct)}</span>
                  {quote.price_date && <span>({quote.price_date})</span>}
                </div>
              )}
              {quoteError && (
                <p className="mt-1 text-[12px] flex items-center gap-1">
                  <AlertTriangle className="w-3.5 h-3.5" /> {quoteError}
                </p>
              )}
              {heldPos && (tradeType === 'SELL' || tradeType === 'DIVIDEND') && (
                <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[12px] text-[var(--ink-muted)]">
                  <span className="tabular-nums">
                    Held: <strong className="text-[var(--ink)]">{heldPos.quantity} sh</strong> @ PKR {fmtNumber(heldPos.avg_cost)}
                  </span>
                  {([0.25, 0.5, 1] as const).map((frac) => (
                    <button
                      key={frac}
                      type="button"
                      onClick={() => setQuantity(String(Math.floor(heldPos.quantity * frac) || heldPos.quantity))}
                      className="terminal-btn h-6 px-1.5 text-[11px]"
                    >
                      {frac === 1 ? '100%' : `${frac * 100}%`}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {!isCashMove && (
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] uppercase tracking-wider text-[var(--ink-muted)]">
                    {tradeType === 'DIVIDEND' ? 'Shares (or 1 for total)' : 'Quantity'}
                  </label>
                  {maxBuyShares !== null && maxBuyShares > 0 && (
                    <button
                      type="button"
                      onClick={() => setQuantity(String(maxBuyShares))}
                      className="terminal-link text-[11px] tabular-nums cursor-pointer"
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
                  className="terminal-input w-full h-9 px-3 text-[13px] tabular-nums"
                />
              </div>
            )}
            <div className={isCashMove ? 'sm:col-span-2' : ''}>
              <label className="block text-[11px] uppercase tracking-wider text-[var(--ink-muted)] mb-1">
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
                className="terminal-input w-full h-9 px-3 text-[13px] tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[11px] uppercase tracking-wider text-[var(--ink-muted)]">
                  Brokerage / Levies (PKR)
                </label>
                {feesManual && (
                  <button
                    type="button"
                    onClick={() => setFeesManual(false)}
                    className="terminal-link text-[11px] cursor-pointer"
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
                className="terminal-input w-full h-9 px-3 text-[13px] tabular-nums"
              />
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[11px] uppercase tracking-wider text-[var(--ink-muted)]">
                  {tradeType === 'DIVIDEND' ? `WHT / Tax (${whtPct}%)` : 'Tax / CGT (PKR)'}
                </label>
                {taxManual && tradeType === 'DIVIDEND' && (
                  <button
                    type="button"
                    onClick={() => setTaxManual(false)}
                    className="terminal-link text-[11px] cursor-pointer"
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
                className="terminal-input w-full h-9 px-3 text-[13px] tabular-nums"
              />
            </div>
          </div>

          {tradeType === 'BUY' && (
            <div className="space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                <div>
                  <label className="block text-[11px] uppercase tracking-wider text-[var(--ink-muted)] mb-1">
                    Stop-Loss Price (optional, for risk check)
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    placeholder="e.g. 640.00"
                    value={stopLoss}
                    onChange={(e) => setStopLoss(e.target.value)}
                    className="terminal-input w-full h-9 px-3 text-[13px] tabular-nums"
                  />
                </div>
                {riskCheck && (
                  <div className="text-[12px] text-[var(--ink-muted)] tabular-nums space-y-0.5 pb-1">
                    <div>
                      Weight: <strong className="text-[var(--ink)]">{fmtNumber(riskCheck.projected_stock_weight_pct, 1)}%</strong> · Sector ({riskCheck.sector}): <strong className="text-[var(--ink)]">{fmtNumber(riskCheck.projected_sector_weight_pct, 1)}%</strong>
                    </div>
                    <div>
                      Exit: <strong className="text-[var(--ink)]">{riskCheck.estimated_days_to_exit !== null ? `${fmtNumber(riskCheck.estimated_days_to_exit, 2)}d` : '—'}</strong>
                      {riskCheck.trade_risk_pct !== null && (
                        <> · Stop Risk: <strong className="text-[var(--ink)]">{fmtNumber(riskCheck.trade_risk_pct, 2)}%</strong></>
                      )}
                      {riskCheck.suggested_max_shares_from_stop !== null && (
                        <> (max {riskCheck.suggested_max_shares_from_stop} sh)</>
                      )}
                    </div>
                  </div>
                )}
              </div>
              {riskCheck && riskCheck.warnings.length > 0 && (
                <div className="terminal-panel px-3 py-2 space-y-1 text-[12px]">
                  {riskCheck.warnings.map((w, i) => (
                    <div key={i} className="flex items-start gap-2">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{w}</span>
                    </div>
                  ))}
                  <div className="text-[11px] text-[var(--ink-muted)]">Warning only — does not block logging a real fill.</div>
                </div>
              )}
            </div>
          )}

          <div>
            <label className="block text-[11px] uppercase tracking-wider text-[var(--ink-muted)] mb-1">
              Thesis / Notes (optional)
            </label>
            <textarea
              rows={2}
              placeholder="Entry thesis, stop-loss level, broker slip reference"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="terminal-input w-full px-3 py-2 text-[13px]"
            />
          </div>

          <div className="border-t border-b border-[var(--border)] py-2.5 grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-[12px] tabular-nums">
            <div>
              <div className="text-[11px] text-[var(--ink-muted)]">Gross Value</div>
              <div className="font-semibold">{fmtPKR(gross, false, 2)}</div>
            </div>
            <div>
              <div className="text-[11px] text-[var(--ink-muted)]">Cash Impact</div>
              <div className={`font-semibold ${pctColorClass(cashImpact)}`}>{fmtPKR(cashImpact, true, 2)}</div>
            </div>
            <div>
              <div className="text-[11px] text-[var(--ink-muted)]">Post-Trade Cash</div>
              <div className={`font-semibold ${postTradeCash < -0.01 ? 'text-loss' : ''}`}>
                {fmtPKR(postTradeCash, false, 2)}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-[var(--ink-muted)]">
                {estRealizedPnl !== null ? 'Est. Realized P&L' : 'Fees + Tax'}
              </div>
              <div className={`font-semibold ${estRealizedPnl !== null ? pctColorClass(estRealizedPnl) : ''}`}>
                {estRealizedPnl !== null ? fmtPKR(estRealizedPnl, true, 2) : fmtPKR(computedFee + computedTax, false, 2)}
              </div>
            </div>
          </div>

          {selectedPortfolio?.mode === 'paper' && postTradeCash < -0.01 && !editingTrade && (
            <div className="flex items-start gap-2 terminal-panel px-3 py-2 text-[12px]">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Insufficient paper cash ({fmtPKR(currentCash, false, 2)} available). Lower quantity or log a DEPOSIT first.
              </span>
            </div>
          )}

          {submitError && (
            <div className="flex items-start gap-2 terminal-panel px-3 py-2 text-[12px]">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{submitError}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button type="button" onClick={onClose} className="terminal-btn h-9 px-4 text-[13px]">
              Cancel
            </button>
            <button type="submit" disabled={saveMutation.isPending} className="terminal-btn-primary h-9 px-4 text-[13px] disabled:opacity-50">
              {saveMutation.isPending ? 'Saving…' : editingTrade ? 'Save Changes' : `Confirm ${tradeType}`}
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4" onClick={onClose}>
      <div className="w-full max-w-md terminal-panel bg-[var(--bg)] overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border)]">
          <h2 className="text-[15px] font-semibold">New Portfolio Book</h2>
          <button type="button" onClick={onClose} aria-label="Close modal" className="text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <form
          className="p-4 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            mutation.mutate();
          }}
        >
          <div className="grid grid-cols-2 gap-1.5">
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
                className={`h-9 rounded border text-[13px] font-medium cursor-pointer ${
                  mode === m ? 'bg-[var(--ink)] text-[var(--bg)] border-[var(--ink)]' : 'border-[var(--border)] text-[var(--ink-muted)]'
                }`}
              >
                {m === 'paper' ? 'Paper Trading' : 'Actual Trades'}
              </button>
            ))}
          </div>

          <div>
            <label className="block text-[11px] uppercase tracking-wider text-[var(--ink-muted)] mb-1">Name</label>
            <input
              type="text"
              required
              placeholder={mode === 'paper' ? 'e.g. Shariah Paper Test' : 'e.g. AKD / KTrade Live'}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="terminal-input w-full h-9 px-3 text-[13px]"
            />
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="block text-[11px] uppercase tracking-wider text-[var(--ink-muted)] mb-1">Initial Cash</label>
              <input type="number" min="0" step="any" value={initialCash} onChange={(e) => setInitialCash(e.target.value)} className="terminal-input w-full h-9 px-2 text-[13px] tabular-nums" />
            </div>
            <div>
              <label className="block text-[11px] uppercase tracking-wider text-[var(--ink-muted)] mb-1">Fee (bps)</label>
              <input type="number" min="0" step="1" value={feeBps} onChange={(e) => setFeeBps(e.target.value)} className="terminal-input w-full h-9 px-2 text-[13px] tabular-nums" />
            </div>
            <div>
              <label className="block text-[11px] uppercase tracking-wider text-[var(--ink-muted)] mb-1">Div WHT (%)</label>
              <input type="number" min="0" max="50" step="0.5" value={whtPct} onChange={(e) => setWhtPct(e.target.value)} className="terminal-input w-full h-9 px-2 text-[13px] tabular-nums" />
            </div>
          </div>

          <div>
            <label className="block text-[11px] uppercase tracking-wider text-[var(--ink-muted)] mb-1">Description</label>
            <input type="text" placeholder="Optional strategy notes" value={description} onChange={(e) => setDescription(e.target.value)} className="terminal-input w-full h-9 px-3 text-[13px]" />
          </div>

          {mode === 'paper' && (
            <label className="flex items-center gap-2 text-[13px] cursor-pointer">
              <input type="checkbox" checked={seedRecommended} onChange={(e) => setSeedRecommended(e.target.checked)} className="accent-[var(--ink)]" />
              Seed with Dec 22 4-lac core (POL, MEBL, FFC, ILP)
            </label>
          )}

          {error && (
            <div className="text-[12px] flex items-center gap-1">
              <AlertTriangle className="w-3.5 h-3.5" /> {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="terminal-btn h-9 px-3 text-[13px]">
              Cancel
            </button>
            <button type="submit" disabled={mutation.isPending} className="terminal-btn-primary h-9 px-4 text-[13px] disabled:opacity-50">
              {mutation.isPending ? 'Creating…' : 'Create Book'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function TradingPage() {
  const queryClient = useQueryClient();
  const { palette } = useTheme();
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

  useEffect(() => {
    if (portfolios.length === 0) return;
    const modeParam = searchParams.get('mode');
    if (selectedId === null || !portfolios.some((p) => p.id === selectedId)) {
      const target = (modeParam ? portfolios.find((p) => p.mode === modeParam) : undefined) || portfolios[0];
      setSelectedId(target.id);
    }
  }, [portfolios, selectedId, searchParams]);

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
      syncAfterMutation(updated, reseed ? 'Paper portfolio reset & re-seeded.' : 'Paper portfolio cleared.');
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

  const defaultPaper = portfolios.find((p) => p.mode === 'paper');
  const defaultLive = portfolios.find((p) => p.mode === 'live');

  const equityOption = useMemo<echarts.EChartsCoreOption>(() => {
    const curve = detail?.equity_curve || [];
    const dates = curve.map((c) => c.date);
    const mutedCol = hexAlpha(palette.ink, 0.68);
    const gridCol = hexAlpha(palette.ink, 0.12);
    if (curve.length === 0) {
      return {
        title: {
          text: 'No trades yet — record a BUY to plot equity & drawdown',
          left: 'center',
          top: 'center',
          textStyle: { color: mutedCol, fontSize: 12, fontWeight: 400 },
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
              symbolSize: curve.length <= 15 ? 5 : 3,
              lineStyle: { color: palette.ink, width: 2 },
              itemStyle: { color: palette.ink },
              areaStyle: { color: hexAlpha(palette.ink, 0.08) },
            },
            {
              name: 'KSE-100 %',
              type: 'line',
              xAxisIndex: 0,
              yAxisIndex: 0,
              data: curve.map((c) => c.kse100_return_pct),
              symbolSize: curve.length <= 15 ? 4 : 2,
              lineStyle: { color: hexAlpha(palette.ink, 0.55), width: 1.5, type: 'dashed' },
              itemStyle: { color: hexAlpha(palette.ink, 0.55) },
            },
          ]
        : [
            {
              name: 'Total Equity',
              type: 'line',
              xAxisIndex: 0,
              yAxisIndex: 0,
              data: curve.map((c) => c.equity),
              symbolSize: curve.length <= 15 ? 5 : 3,
              lineStyle: { color: palette.ink, width: 2 },
              itemStyle: { color: palette.ink },
            },
            {
              name: 'Capital In',
              type: 'line',
              xAxisIndex: 0,
              yAxisIndex: 0,
              data: curve.map((c) => c.capital_in),
              symbol: 'none',
              lineStyle: { color: hexAlpha(palette.ink, 0.55), width: 1.5, type: 'dashed' },
            },
          ];

    return {
      tooltip: { trigger: 'axis', axisPointer: { type: 'cross' }, ...chartTooltipStyle(palette) },
      legend: { top: 2, left: 8, textStyle: { color: palette.ink, fontSize: 11 } },
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      grid: [
        { left: 58, right: 16, top: 32, height: '52%' },
        { left: 58, right: 16, top: '72%', height: '19%' },
      ],
      xAxis: [
        { type: 'category', gridIndex: 0, data: dates, axisLabel: { show: false }, axisLine: { lineStyle: { color: gridCol } } },
        { type: 'category', gridIndex: 1, data: dates, axisLabel: { color: mutedCol, fontSize: 10 }, axisLine: { lineStyle: { color: gridCol } } },
      ],
      yAxis: [
        {
          type: 'value',
          gridIndex: 0,
          scale: equityMode === 'value',
          axisLabel: { color: mutedCol, fontSize: 10, formatter: (v: number) => (equityMode === 'return' ? `${v.toFixed(1)}%` : `${(v / 1000).toFixed(0)}k`) },
          splitLine: { lineStyle: { color: gridCol } },
        },
        {
          type: 'value',
          gridIndex: 1,
          max: 0,
          splitNumber: 2,
          axisLabel: { color: palette.loss, fontSize: 10, formatter: (v: number) => `${v.toFixed(2)}%` },
          splitLine: { lineStyle: { color: gridCol } },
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
          symbolSize: curve.length <= 15 ? 4 : 2,
          lineStyle: { color: palette.loss, width: 1.5 },
          itemStyle: { color: palette.loss },
          areaStyle: { color: hexAlpha(palette.loss, 0.16) },
        },
      ],
    };
  }, [detail?.equity_curve, equityMode, palette]);

  const pnlBarOption = useMemo<echarts.EChartsCoreOption>(() => {
    const items = [...(detail?.pnl_breakdown || [])].sort((a, b) => a.total_pnl - b.total_pnl);
    const mutedCol = hexAlpha(palette.ink, 0.68);
    const gridCol = hexAlpha(palette.ink, 0.12);
    if (items.length === 0) {
      return {
        title: {
          text: 'P&L breakdown will appear after trades are logged',
          left: 'center',
          top: 'center',
          textStyle: { color: mutedCol, fontSize: 12, fontWeight: 400 },
        },
      };
    }
    return {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        ...chartTooltipStyle(palette),
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [params];
          const idx = (list[0] as { dataIndex?: number })?.dataIndex ?? 0;
          const row = items[idx];
          if (!row) return '';
          return [
            `<b>${row.symbol}</b> — ${row.name}`,
            `Total P&L: ${fmtPKR(row.total_pnl, true, 2)}`,
            `Unrealized: ${fmtPKR(row.unrealized_pnl, true, 2)}`,
            `Realized: ${fmtPKR(row.realized_pnl, true, 2)}`,
            `Dividends: ${fmtPKR(row.dividends_received, true, 2)}`,
            `Fees: ${fmtPKR(row.fees_paid, false, 2)}`,
          ].join('<br/>');
        },
      },
      grid: { left: 56, right: 64, top: 12, bottom: 24 },
      xAxis: {
        type: 'value',
        min: (v: { min: number }) => (v.min < 0 ? Math.floor(v.min * 1.55) : 0),
        max: (v: { max: number }) => (v.max > 0 ? Math.ceil(v.max * 1.38) : 0),
        axisLabel: { color: mutedCol, fontSize: 10, formatter: (v: number) => (Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${v}`) },
        splitLine: { lineStyle: { color: gridCol } },
      },
      yAxis: {
        type: 'category',
        data: items.map((i) => i.symbol),
        axisLabel: { color: palette.ink, fontSize: 11, fontWeight: 600 },
        axisLine: { lineStyle: { color: gridCol } },
      },
      series: [
        {
          name: 'Total P&L',
          type: 'bar',
          barMaxWidth: 22,
          data: items.map((i) => ({
            value: i.total_pnl,
            itemStyle: { color: i.total_pnl >= 0 ? palette.gain : palette.loss },
            label: {
              position: i.total_pnl >= 0 ? 'right' : 'insideLeft',
              distance: i.total_pnl >= 0 ? 6 : -4,
            },
          })),
          label: {
            show: true,
            fontSize: 10,
            color: palette.ink,
            formatter: (p: { value?: unknown }) => {
              const v = Number(p.value) || 0;
              return `${v > 0 ? '+' : v < 0 ? '-' : ''}${Math.abs(v).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
            },
          },
        },
      ],
    };
  }, [detail?.pnl_breakdown, palette]);

  const sectorOption = useMemo<echarts.EChartsCoreOption>(() => {
    const sectors = detail?.sector_allocation || [];
    const cash = Math.max(0, detail?.summary.cash_balance ?? 0);
    const data = [
      ...sectors.map((s) => ({ name: s.sector, value: s.market_value })),
      ...(cash > 1 ? [{ name: 'CASH', value: cash }] : []),
    ];
    const mutedCol = hexAlpha(palette.ink, 0.68);
    if (data.length === 0) {
      return {
        title: {
          text: 'No holdings yet',
          left: 'center',
          top: 'center',
          textStyle: { color: mutedCol, fontSize: 12, fontWeight: 400 },
        },
      };
    }
    const shades = [0.92, 0.76, 0.6, 0.45, 0.34, 0.24, 0.16, 0.12].map((a) => hexAlpha(palette.ink, a));
    return {
      tooltip: {
        trigger: 'item',
        ...chartTooltipStyle(palette),
        formatter: '{b}: PKR {c} ({d}%)',
      },
      legend: {
        bottom: 4,
        icon: 'rect',
        itemWidth: 8,
        itemHeight: 8,
        type: 'scroll',
        textStyle: { color: palette.ink, fontSize: 11 },
      },
      color: shades,
      series: [
        {
          type: 'pie',
          radius: ['46%', '72%'],
          center: ['50%', '41%'],
          avoidLabelOverlap: true,
          itemStyle: { borderColor: palette.bg, borderWidth: 2 },
          label: { show: false },
          data,
        },
      ],
    };
  }, [detail?.sector_allocation, detail?.summary.cash_balance, palette]);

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
          'symbol', 'name', 'sector_name', 'quantity', 'avg_cost', 'cost_basis',
          'current_price', 'market_value', 'weight_pct', 'day_pnl', 'unrealized_pnl',
          'unrealized_pnl_pct', 'net_unrealized_after_exit', 'realized_pnl',
          'dividends_received', 'total_pnl', 'first_buy_date', 'holding_days',
        ],
        `${detail.portfolio.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-positions`
      );
    } else if (subTab === 'closed') {
      downloadCsv(
        detail.closed_trades.map((c) => ({ ...c })),
        [
          'symbol', 'entry_date', 'exit_date', 'holding_days', 'quantity',
          'entry_avg_cost', 'exit_price', 'gross_pnl', 'fees', 'tax', 'net_pnl',
          'return_pct', 'win', 'notes',
        ],
        `${detail.portfolio.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-closed`
      );
    } else {
      downloadCsv(
        detail.trades.map((t) => ({ ...t })),
        ['trade_date', 'trade_type', 'symbol', 'quantity', 'price', 'gross_value', 'fees', 'tax', 'cash_impact', 'notes'],
        `${detail.portfolio.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-journal`
      );
    }
  };

  const s = detail?.summary;
  const r = detail?.risk_metrics;
  const isPaper = detail?.portfolio.mode === 'paper';

  return (
    <div className="space-y-5">
      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          disabled={!detail}
          onClick={() => openNewTrade('', 'BUY')}
          className="terminal-btn-primary h-8 px-3 text-[13px] inline-flex items-center gap-1.5 disabled:opacity-40"
        >
          <Plus className="w-3.5 h-3.5" /> Record Trade
        </button>
        <button type="button" onClick={() => setNewPortfolioOpen(true)} className="terminal-btn h-8 px-2.5 text-[13px] inline-flex items-center gap-1">
          <Plus className="w-3.5 h-3.5" /> New Book
        </button>
        <button type="button" disabled={!detail} onClick={handleExportCsv} className="terminal-btn h-8 px-2.5 text-[13px] inline-flex items-center gap-1 disabled:opacity-40">
          <Download className="w-3.5 h-3.5" /> CSV
        </button>
        <button
          type="button"
          onClick={() => {
            void portfoliosQuery.refetch();
            void detailQuery.refetch();
          }}
          aria-label="Refresh mark-to-market prices"
          className="terminal-btn h-8 w-8 inline-flex items-center justify-center"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${detailQuery.isFetching ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {toast && (
        <div className="terminal-panel px-3 py-2 flex items-center justify-between text-[13px]">
          <span className="inline-flex items-center gap-2">
            {toast.kind === 'err' && <AlertTriangle className="w-4 h-4" />}
            {toast.text}
          </span>
          <button type="button" onClick={() => setToast(null)} className="cursor-pointer text-[var(--ink-muted)] hover:text-[var(--ink)]">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Portfolio Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap border-b border-[var(--border)]">
          {portfolios.map((p) => {
            const active = p.id === selectedId;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => setSelectedId(p.id)}
                className={`h-9 px-3 text-[13px] border-b-2 inline-flex items-center gap-2 cursor-pointer whitespace-nowrap ${
                  active
                    ? 'border-[var(--ink)] text-[var(--ink)] font-semibold'
                    : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink)]'
                }`}
              >
                <span className="text-[11px] uppercase text-[var(--ink-muted)]">[{p.mode}]</span>
                <span>{p.name}</span>
                <span className={`tabular-nums text-[12px] ${pctColorClass(p.summary.net_pnl)}`}>
                  {p.summary.trade_count > 0 || p.initial_cash > 0 ? fmtPercent(p.summary.net_return_pct) : 'empty'}
                </span>
              </button>
            );
          })}
        </div>

        {defaultPaper && defaultLive && (defaultLive.summary.trade_count > 0 || defaultPaper.summary.trade_count > 0) && (
          <div className="text-[12px] text-[var(--ink-muted)] tabular-nums">
            Paper:{' '}
            <span className={pctColorClass(defaultPaper.summary.net_pnl)}>{fmtPKR(defaultPaper.summary.net_pnl, true)}</span>
            {' · '}Live:{' '}
            <span className={pctColorClass(defaultLive.summary.net_pnl)}>
              {defaultLive.summary.trade_count > 0 ? fmtPKR(defaultLive.summary.net_pnl, true) : 'none'}
            </span>
          </div>
        )}
      </div>

      {/* Minimal Valuation Line */}
      {detail && s && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--ink-muted)] tabular-nums">
          <span>Valued {s.as_of_date}</span>
          {s.alpha_vs_kse100_pct !== null && (
            <span>
              α vs KSE-100:{' '}
              <span className={pctColorClass(s.alpha_vs_kse100_pct)}>{fmtPercent(s.alpha_vs_kse100_pct)}</span>
            </span>
          )}
        </div>
      )}

      {s?.cash_negative && (
        <div className="terminal-panel px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[13px]">
          <span className="inline-flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            Cash balance is negative ({fmtPKR(s.cash_balance, false, 2)}). Log a DEPOSIT or adjust Initial Cash in Settings.
          </span>
          <button type="button" onClick={() => openNewTrade('', 'DEPOSIT')} className="terminal-btn h-7 px-2.5 text-[12px]">
            + Log Deposit
          </button>
        </div>
      )}

      {/* Open KPI Strip */}
      {s && r && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-2">
          <KpiCard label="Total Equity" value={fmtPKR(s.total_equity)} subtext={`Cap in: ${fmtPKR(s.total_capital_in)}`} />
          <KpiCard label="Net P&L" value={fmtPKR(s.net_pnl, true)} delta={s.net_return_pct} deltaText={`${fmtPercent(s.net_return_pct)} total`} />
          <KpiCard label="Unrealized P&L" value={fmtPKR(s.unrealized_pnl, true)} delta={s.unrealized_pnl} deltaText={`${fmtPercent(s.unrealized_pnl_pct)} · ${s.open_winners_count}W / ${s.open_losers_count}L`} />
          <KpiCard
            label="Realized P&L"
            value={fmtPKR(s.realized_pnl, true)}
            delta={s.realized_pnl}
            deltaText={r.closed_trade_count > 0 ? `${r.closed_trade_count} closed · ${r.win_rate_pct ?? 0}% win` : 'None closed'}
          />
          <KpiCard label="Today's P&L" value={fmtPKR(s.day_pnl, true)} delta={s.day_pnl} deltaText={`${fmtPercent(s.day_pnl_pct)} session`} />
          <KpiCard
            label="Max Drawdown"
            value={fmtPercent(s.max_drawdown_pct)}
            delta={s.max_drawdown_pkr < 0 ? -1 : 0}
            deltaText={s.max_drawdown_pkr < 0 ? fmtPKR(s.max_drawdown_pkr, true) : '—'}
          />
          <KpiCard label="Dividends (Net)" value={fmtPKR(s.dividends_received)} subtext={`Est/yr: ${fmtPKR(s.est_annual_dividend)}`} />
          <KpiCard label="Cash Balance" value={fmtPKR(s.cash_balance)} subtext={`Fees+Tax: ${fmtPKR(s.total_fees_paid + s.total_tax_paid)}`} />
        </div>
      )}

      {/* Charts Row */}
      {detail && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
          <div className="xl:col-span-5">
            <EChartBox
              title="Equity Curve & Drawdown"
              subtitle={equityMode === 'return' ? 'Solid: portfolio %, dashed: KSE-100 %' : 'Solid: equity, dashed: capital in'}
              height={320}
              filename="portfolio-equity-curve"
              option={equityOption}
              headerRight={
                <div className="inline-flex border border-[var(--border)] rounded overflow-hidden text-[12px]">
                  {(['return', 'value'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setEquityMode(m)}
                      className={`px-2 h-7 cursor-pointer ${
                        equityMode === m ? 'bg-[var(--ink)] text-[var(--bg)] font-medium' : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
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
              subtitle="Unrealized + realized + dividends"
              height={320}
              filename="portfolio-pnl-breakdown"
              option={pnlBarOption}
            />
          </div>

          <div className="xl:col-span-3">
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

      {/* Empty CTA */}
      {detail && detail.trades.length === 0 && (
        <div className="terminal-panel border-dashed p-5 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h3 className="text-[14px] font-semibold">
              {isPaper ? 'This paper portfolio has no trades yet' : 'Start logging your actual PSX trades'}
            </h3>
            <p className="text-[13px] text-[var(--ink-muted)] mt-0.5">
              {isPaper
                ? 'Load the Dec 22 PKR 400,000 4-stock core (POL, MEBL, FFC, ILP) or place a simulated BUY.'
                : 'Record broker deposits, real BUY/SELL fills with commission & CGT, and dividends.'}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {isPaper && (
              <button type="button" disabled={seedMutation.isPending} onClick={() => seedMutation.mutate()} className="terminal-btn h-8 px-3 text-[13px]">
                Load Dec 22 Core (4 Lac)
              </button>
            )}
            <button type="button" onClick={() => openNewTrade('', isPaper ? 'BUY' : 'DEPOSIT')} className="terminal-btn-primary h-8 px-3 text-[13px]">
              {isPaper ? '+ Place Paper Trade' : '+ Log Deposit / Trade'}
            </button>
          </div>
        </div>
      )}

      {/* Sub-Tabs */}
      {detail && (
        <div className="terminal-panel overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 border-b border-[var(--border)]">
            <div className="flex flex-wrap">
              {(
                [
                  ['positions', `Open Positions (${detail.positions.length})`],
                  ['closed', `Closed & Losses (${detail.closed_trades.length})`],
                  ['journal', `Trade Journal (${detail.trades.length})`],
                  ['settings', 'Settings'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setSubTab(id)}
                  className={`h-10 px-3 text-[13px] border-b-2 cursor-pointer whitespace-nowrap ${
                    subTab === id
                      ? 'border-[var(--ink)] text-[var(--ink)] font-semibold'
                      : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {subTab === 'journal' && (
              <div className="flex flex-wrap items-center gap-2 py-1.5">
                <select value={journalTypeFilter} onChange={(e) => setJournalTypeFilter(e.target.value)} className="terminal-input h-7 px-2 text-[12px]">
                  <option value="ALL">All types</option>
                  {TRADE_TYPES.map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
                <input
                  type="text"
                  placeholder="Filter symbol or note…"
                  value={journalSearch}
                  onChange={(e) => setJournalSearch(e.target.value)}
                  className="terminal-input h-7 px-2 text-[12px] w-44"
                />
              </div>
            )}
          </div>

          {subTab === 'positions' && (
            <div className="overflow-x-auto">
              {detail.positions.length === 0 ? (
                <div className="p-8 text-center text-[13px] text-[var(--ink-muted)]">No open positions in this book yet.</div>
              ) : (
                <table className="terminal-table">
                  <thead>
                    <tr>
                      <th className="sticky-col text-left">Symbol</th>
                      <th className="text-right">Qty</th>
                      <th className="text-right">Avg Cost*</th>
                      <th className="text-right">Last Price</th>
                      <th className="text-right">Market Val</th>
                      <th className="text-right">Wt %</th>
                      <th className="text-right">Today</th>
                      <th className="text-right">Unrealized P&amp;L</th>
                      <th className="text-right">After Exit Fee</th>
                      <th className="text-right">Real. / Div</th>
                      <th className="text-right">Days</th>
                      <th className="text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.positions.map((pos) => (
                      <tr key={pos.symbol}>
                        <td className="sticky-col whitespace-nowrap">
                          <Link to={`/stocks/${encodeURIComponent(pos.symbol)}`} className="terminal-link font-semibold">
                            {pos.symbol}
                          </Link>
                          <div className="text-[11px] text-[var(--ink-muted)] truncate max-w-[160px]">{pos.sector_name}</div>
                        </td>
                        <td className="text-right tabular-nums">{pos.quantity.toLocaleString()}</td>
                        <td className="text-right tabular-nums text-[var(--ink-muted)]">{fmtNumber(pos.avg_cost)}</td>
                        <td className="text-right tabular-nums whitespace-nowrap">
                          <div>{fmtNumber(pos.current_price)}</div>
                          <div className={`text-[11px] ${pctColorClass(pos.day_change_pct)}`}>{fmtPercent(pos.day_change_pct)}</div>
                        </td>
                        <td className="text-right tabular-nums whitespace-nowrap">{fmtPKR(pos.market_value)}</td>
                        <td className="text-right tabular-nums text-[var(--ink-muted)]">{fmtNumber(pos.weight_pct, 1)}%</td>
                        <td className={`text-right tabular-nums whitespace-nowrap ${pctColorClass(pos.day_pnl)}`}>{fmtPKR(pos.day_pnl, true)}</td>
                        <td className={`text-right tabular-nums whitespace-nowrap ${pctColorClass(pos.unrealized_pnl)}`}>
                          <div className="font-medium">{fmtPKR(pos.unrealized_pnl, true, 2)}</div>
                          <div className="text-[11px]">{fmtPercent(pos.unrealized_pnl_pct)}</div>
                        </td>
                        <td className={`text-right tabular-nums whitespace-nowrap ${pctColorClass(pos.net_unrealized_after_exit)}`}>
                          {fmtPKR(pos.net_unrealized_after_exit, true, 2)}
                        </td>
                        <td className="text-right tabular-nums whitespace-nowrap text-[12px] text-[var(--ink-muted)]">
                          <div>R: <span className={pctColorClass(pos.realized_pnl)}>{fmtPKR(pos.realized_pnl, true)}</span></div>
                          <div>D: {fmtPKR(pos.dividends_received)}</div>
                        </td>
                        <td className="text-right tabular-nums text-[var(--ink-muted)]">{pos.holding_days ?? '—'}d</td>
                        <td className="text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button type="button" onClick={() => openNewTrade(pos.symbol, 'BUY')} className="terminal-btn h-6 px-1.5 text-[11px]">Buy</button>
                            <button type="button" onClick={() => openNewTrade(pos.symbol, 'SELL')} className="terminal-btn h-6 px-1.5 text-[11px]">Sell</button>
                            <button type="button" onClick={() => openNewTrade(pos.symbol, 'DIVIDEND')} className="terminal-btn h-6 px-1.5 text-[11px]">Div</button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {detail.positions.length > 0 && (
                <div className="px-3 py-2 text-[11px] text-[var(--ink-muted)] border-t border-[var(--border)]">
                  * Avg Cost includes capitalized BUY fees/taxes. After Exit Fee deducts {detail.portfolio.default_fee_bps} bps estimated exit commission/levy.
                </div>
              )}
            </div>
          )}

          {subTab === 'closed' && (
            <div className="space-y-4 p-3">
              {r && (
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-x-5 gap-y-2">
                  <KpiCard label="Win Rate" value={r.win_rate_pct !== null ? `${r.win_rate_pct.toFixed(1)}%` : '—'} subtext={`${r.winning_trades}W / ${r.losing_trades}L`} />
                  <KpiCard label="Avg Win" value={fmtPKR(r.avg_win_pkr, true)} delta={r.avg_win_pkr} />
                  <KpiCard label="Avg Loss" value={fmtPKR(r.avg_loss_pkr, true)} delta={r.avg_loss_pkr} />
                  <KpiCard
                    label="Profit Factor"
                    value={r.profit_factor !== null ? r.profit_factor.toFixed(2) : r.winning_trades > 0 && r.losing_trades === 0 ? '∞' : '—'}
                    subtext="Wins / losses"
                  />
                  <KpiCard label="Largest Gain" value={r.largest_gain ? fmtPKR(r.largest_gain.total_pnl, true) : '—'} delta={r.largest_gain?.total_pnl} deltaText={r.largest_gain?.symbol || undefined} />
                  <KpiCard label="Largest Loss" value={r.largest_loss ? fmtPKR(r.largest_loss.total_pnl, true) : '—'} delta={r.largest_loss?.total_pnl} deltaText={r.largest_loss?.symbol || undefined} />
                </div>
              )}

              {detail.closed_trades.length === 0 ? (
                <div className="border border-dashed border-[var(--border)] rounded p-6 text-center text-[13px] text-[var(--ink-muted)]">
                  No closed round-trip trades yet. Record a SELL to see realized gain/loss, fees, and holding period.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="terminal-table">
                    <thead>
                      <tr>
                        <th className="sticky-col text-left">Symbol</th>
                        <th className="text-left">Exit Date</th>
                        <th className="text-right">Qty</th>
                        <th className="text-right">Entry Avg</th>
                        <th className="text-right">Exit Price</th>
                        <th className="text-right">Gross P&amp;L</th>
                        <th className="text-right">Fees + Tax</th>
                        <th className="text-right">Net P&amp;L</th>
                        <th className="text-right">Return</th>
                        <th className="text-right">Hold</th>
                        <th className="text-center">Result</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.closed_trades.map((ct) => (
                        <tr key={ct.trade_id}>
                          <td className="sticky-col font-semibold">{ct.symbol}</td>
                          <td className="tabular-nums text-[var(--ink-muted)]">{ct.exit_date}</td>
                          <td className="text-right tabular-nums">{ct.quantity}</td>
                          <td className="text-right tabular-nums text-[var(--ink-muted)]">{fmtNumber(ct.entry_avg_cost)}</td>
                          <td className="text-right tabular-nums">{fmtNumber(ct.exit_price)}</td>
                          <td className={`text-right tabular-nums ${pctColorClass(ct.gross_pnl)}`}>{fmtPKR(ct.gross_pnl, true, 2)}</td>
                          <td className="text-right tabular-nums text-[var(--ink-muted)]">{fmtPKR(ct.fees + ct.tax, false, 2)}</td>
                          <td className={`text-right tabular-nums font-semibold ${pctColorClass(ct.net_pnl)}`}>{fmtPKR(ct.net_pnl, true, 2)}</td>
                          <td className={`text-right tabular-nums ${pctColorClass(ct.return_pct)}`}>{fmtPercent(ct.return_pct)}</td>
                          <td className="text-right tabular-nums text-[var(--ink-muted)]">{ct.holding_days ?? '—'}d</td>
                          <td className={`text-center text-[11px] font-semibold ${ct.win ? 'text-gain' : 'text-loss'}`}>
                            {ct.win ? 'WIN' : 'LOSS'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {subTab === 'journal' && (
            <div className="overflow-x-auto">
              {filteredJournal.length === 0 ? (
                <div className="p-8 text-center text-[13px] text-[var(--ink-muted)]">No transactions match the current filter.</div>
              ) : (
                <table className="terminal-table">
                  <thead>
                    <tr>
                      <th className="sticky-col text-left">Symbol</th>
                      <th className="text-left">Date</th>
                      <th className="text-left">Type</th>
                      <th className="text-right">Qty</th>
                      <th className="text-right">Price</th>
                      <th className="text-right">Fees</th>
                      <th className="text-right">Tax</th>
                      <th className="text-right">Cash Impact</th>
                      <th className="text-left">Notes</th>
                      <th className="text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredJournal.map((t) => (
                      <tr key={t.id}>
                        <td className="sticky-col whitespace-nowrap">
                          {t.symbol ? (
                            <Link to={`/stocks/${encodeURIComponent(t.symbol)}`} className="terminal-link font-semibold">
                              {t.symbol}
                            </Link>
                          ) : (
                            <span className="text-[var(--ink-muted)]">CASH</span>
                          )}
                        </td>
                        <td className="tabular-nums text-[var(--ink-muted)] whitespace-nowrap">{t.trade_date}</td>
                        <td className="text-[12px] font-medium whitespace-nowrap">{t.trade_type}</td>
                        <td className="text-right tabular-nums">{t.trade_type === 'DEPOSIT' || t.trade_type === 'WITHDRAW' ? '—' : t.quantity}</td>
                        <td className="text-right tabular-nums">{fmtNumber(t.price)}</td>
                        <td className="text-right tabular-nums text-[var(--ink-muted)]">{t.fees > 0 ? fmtNumber(t.fees) : '—'}</td>
                        <td className="text-right tabular-nums text-[var(--ink-muted)]">{t.tax > 0 ? fmtNumber(t.tax) : '—'}</td>
                        <td className={`text-right tabular-nums font-medium whitespace-nowrap ${pctColorClass(t.cash_impact)}`}>
                          {fmtPKR(t.cash_impact, true, 2)}
                        </td>
                        <td className="text-[12px] text-[var(--ink-muted)] max-w-[240px] truncate" title={t.notes}>{t.notes || '—'}</td>
                        <td className="text-right whitespace-nowrap">
                          {confirmDeleteTradeId === t.id ? (
                            <div className="inline-flex items-center gap-1">
                              <button type="button" disabled={deleteTradeMutation.isPending} onClick={() => deleteTradeMutation.mutate(t.id)} className="terminal-btn-primary h-6 px-2 text-[11px]">
                                Delete
                              </button>
                              <button type="button" onClick={() => setConfirmDeleteTradeId(null)} className="terminal-btn h-6 px-1.5 text-[11px]">
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <div className="inline-flex items-center gap-2">
                              <button type="button" onClick={() => { setEditingTrade(t); setTradeModalOpen(true); }} aria-label="Edit trade" className="text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer">
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button type="button" onClick={() => setConfirmDeleteTradeId(t.id)} aria-label="Delete trade" className="text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer">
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

          {subTab === 'settings' && (
            <div className="p-4 grid grid-cols-1 lg:grid-cols-2 gap-6">
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  updateSettingsMutation.mutate();
                }}
              >
                <h3 className="text-[14px] font-semibold">Book Settings</h3>
                <div>
                  <label className="block text-[11px] uppercase tracking-wider text-[var(--ink-muted)] mb-1">Name</label>
                  <input type="text" required value={setName} onChange={(e) => setSetName(e.target.value)} className="terminal-input w-full h-9 px-3 text-[13px]" />
                </div>
                <div>
                  <label className="block text-[11px] uppercase tracking-wider text-[var(--ink-muted)] mb-1">Description</label>
                  <input type="text" value={setDesc} onChange={(e) => setSetDesc(e.target.value)} className="terminal-input w-full h-9 px-3 text-[13px]" />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[11px] uppercase tracking-wider text-[var(--ink-muted)] mb-1">Initial Cash</label>
                    <input type="number" min="0" step="any" value={setInitialCash} onChange={(e) => setSetInitialCash(e.target.value)} className="terminal-input w-full h-9 px-2 text-[13px] tabular-nums" />
                  </div>
                  <div>
                    <label className="block text-[11px] uppercase tracking-wider text-[var(--ink-muted)] mb-1">Fee (bps)</label>
                    <input type="number" min="0" step="1" value={setFeeBps} onChange={(e) => setSetFeeBps(e.target.value)} className="terminal-input w-full h-9 px-2 text-[13px] tabular-nums" />
                  </div>
                  <div>
                    <label className="block text-[11px] uppercase tracking-wider text-[var(--ink-muted)] mb-1">Div WHT (%)</label>
                    <input type="number" min="0" max="50" step="0.5" value={setWhtPct} onChange={(e) => setSetWhtPct(e.target.value)} className="terminal-input w-full h-9 px-2 text-[13px] tabular-nums" />
                  </div>
                </div>
                <button type="submit" disabled={updateSettingsMutation.isPending} className="terminal-btn-primary h-9 px-4 text-[13px] disabled:opacity-50">
                  {updateSettingsMutation.isPending ? 'Saving…' : 'Save Settings'}
                </button>
              </form>

              <div className="space-y-4">
                <h3 className="text-[14px] font-semibold">Reset &amp; Management</h3>
                {isPaper && (
                  <div className="border-t border-[var(--border)] pt-3 space-y-2">
                    <div className="text-[13px] font-medium flex items-center gap-1.5">
                      <RotateCcw className="w-3.5 h-3.5" /> Reset Paper Portfolio
                    </div>
                    <p className="text-[12px] text-[var(--ink-muted)]">
                      Clear all simulated trades and optionally re-seed the Dec 22 PKR 400,000 core.
                    </p>
                    {confirmReset ? (
                      <div className="flex flex-wrap gap-2">
                        <button type="button" disabled={resetMutation.isPending} onClick={() => resetMutation.mutate(true)} className="terminal-btn-primary h-8 px-3 text-[12px]">
                          Reset + Re-seed Core
                        </button>
                        <button type="button" disabled={resetMutation.isPending} onClick={() => resetMutation.mutate(false)} className="terminal-btn h-8 px-3 text-[12px]">
                          Clear to Empty Cash
                        </button>
                        <button type="button" onClick={() => setConfirmReset(false)} className="terminal-btn h-8 px-3 text-[12px]">
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button type="button" onClick={() => setConfirmReset(true)} className="terminal-btn h-8 px-3 text-[12px]">
                        Reset Paper Book…
                      </button>
                    )}
                  </div>
                )}

                {portfolios.length > 1 && (
                  <div className="border-t border-[var(--border)] pt-3 space-y-2">
                    <div className="text-[13px] font-medium flex items-center gap-1.5">
                      <Trash2 className="w-3.5 h-3.5" /> Delete Portfolio Book
                    </div>
                    <p className="text-[12px] text-[var(--ink-muted)]">
                      Permanently deletes &ldquo;{detail.portfolio.name}&rdquo; and all {detail.trades.length} transactions.
                    </p>
                    {confirmDeletePortfolio ? (
                      <div className="flex gap-2">
                        <button type="button" disabled={deletePortfolioMutation.isPending} onClick={() => deletePortfolioMutation.mutate(detail.portfolio.id)} className="terminal-btn-primary h-8 px-3 text-[12px]">
                          Permanently Delete
                        </button>
                        <button type="button" onClick={() => setConfirmDeletePortfolio(false)} className="terminal-btn h-8 px-3 text-[12px]">
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button type="button" onClick={() => setConfirmDeletePortfolio(true)} className="terminal-btn h-8 px-3 text-[12px]">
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
            syncAfterMutation(updated, editingTrade ? 'Trade updated and P&L recalculated.' : 'Trade recorded and P&L updated.');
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
