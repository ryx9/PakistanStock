from __future__ import annotations

import json
import math
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path
from typing import Any

from pakistan_stock.database import (
    DEFAULT_DB_PATH,
    clear_portfolio_trades,
    connect,
    create_portfolio,
    get_portfolio,
    initialize,
    insert_trade,
    list_portfolios,
    list_trades,
)

DEFAULT_PAPER_NAME = "Paper — 4 Lac Core"
DEFAULT_LIVE_NAME = "Actual Trades"
DEFAULT_FEE_BPS = 15.0  # ~0.15% blended brokerage + SST + CDC/NCCPL levies per leg
DEFAULT_DIV_WHT_PCT = 15.0  # Filer dividend withholding tax %

RECOMMENDED_SEED_DATE = "2026-12-22"
RECOMMENDED_PAPER_TRADES: list[dict[str, Any]] = [
    {
        "symbol": "POL",
        "trade_type": "BUY",
        "trade_date": RECOMMENDED_SEED_DATE,
        "quantity": 178.0,
        "price": 673.07,
        "fee_bps": DEFAULT_FEE_BPS,
        "notes": "Dec 22 recommended 4-lac core (30%): defensive cash-yield anchor, 13%+ trailing DY, TAL-block discovery upside.",
    },
    {
        "symbol": "MEBL",
        "trade_type": "BUY",
        "trade_date": RECOMMENDED_SEED_DATE,
        "quantity": 186.0,
        "price": 537.29,
        "fee_bps": DEFAULT_FEE_BPS,
        "notes": "Dec 22 recommended 4-lac core (25%): Shariah banking compounder on pullback; 12% SBP rate tailwind, super tax priced in.",
    },
    {
        "symbol": "FFC",
        "trade_type": "BUY",
        "trade_date": RECOMMENDED_SEED_DATE,
        "quantity": 173.0,
        "price": 576.63,
        "fee_bps": DEFAULT_FEE_BPS,
        "notes": "Dec 22 recommended 4-lac core (25%): 49% urea share, Mari gas advantage (PKR 580/MMBtu), ~8.7% trailing DY.",
    },
    {
        "symbol": "ILP",
        "trade_type": "BUY",
        "trade_date": RECOMMENDED_SEED_DATE,
        "quantity": 790.0,
        "price": 100.00,
        "fee_bps": DEFAULT_FEE_BPS,
        "notes": "Dec 22 recommended 4-lac core (20%): exporter growth kicker (super tax repealed, US tariff edge); trimmed 10 sh to cover ~0.15% fees inside PKR 400k.",
    },
]

_EPS = 1e-9


def _r(value: float | None, digits: int = 2) -> float | None:
    if value is None or math.isnan(value) or math.isinf(value):
        return None
    return round(float(value), digits)


def _safe_float(value: object, default: float = 0.0) -> float:
    try:
        num = float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return default
    if math.isnan(num) or math.isinf(num):
        return default
    return num


def _parse_iso_date(value: str) -> date:
    try:
        return date.fromisoformat(value.strip())
    except (AttributeError, ValueError) as exc:
        raise ValueError(f"Invalid trade_date '{value}'. Expected YYYY-MM-DD.") from exc


def _days_between(start_iso: str | None, end_iso: str | None) -> int | None:
    if not start_iso or not end_iso:
        return None
    try:
        return max(0, (date.fromisoformat(end_iso) - date.fromisoformat(start_iso)).days)
    except ValueError:
        return None


def _normalize_trade_fields(
    *,
    symbol: str | None,
    trade_type: str,
    trade_date: str,
    quantity: float,
    price: float,
    fees: float = 0.0,
    tax: float = 0.0,
    notes: str = "",
) -> dict[str, Any]:
    t_type = trade_type.strip().upper()
    if t_type not in ("BUY", "SELL", "DIVIDEND", "DEPOSIT", "WITHDRAW"):
        raise ValueError(
            f"Unsupported trade_type '{trade_type}'. Must be BUY, SELL, DIVIDEND, DEPOSIT, or WITHDRAW."
        )
    parsed_date = _parse_iso_date(trade_date).isoformat()
    qty = _safe_float(quantity, 0.0)
    px = _safe_float(price, 0.0)
    fee_val = _safe_float(fees, 0.0)
    tax_val = _safe_float(tax, 0.0)
    if fee_val < 0 or tax_val < 0:
        raise ValueError("Fees and tax cannot be negative.")

    norm_symbol = symbol.strip().upper() if symbol and symbol.strip() else None
    if t_type in ("BUY", "SELL"):
        if not norm_symbol:
            raise ValueError(f"Symbol is required for {t_type} trades.")
        if qty <= 0:
            raise ValueError(f"Quantity must be positive for {t_type} trades.")
        if px <= 0:
            raise ValueError(f"Price must be positive for {t_type} trades.")
    elif t_type == "DIVIDEND":
        if not norm_symbol:
            raise ValueError("Symbol is required for DIVIDEND entries.")
        if qty <= 0:
            qty = 1.0
        if px <= 0:
            raise ValueError("Dividend amount/per-share value must be positive.")
    else:  # DEPOSIT / WITHDRAW
        norm_symbol = None
        if qty <= 0:
            qty = 1.0
        if px <= 0:
            raise ValueError(f"Amount must be positive for {t_type} entries.")
        # For cash movements keep qty=1 and total amount in price for clarity
        px = qty * px
        qty = 1.0

    return {
        "symbol": norm_symbol,
        "trade_type": t_type,
        "trade_date": parsed_date,
        "quantity": qty,
        "price": px,
        "fees": fee_val,
        "tax": tax_val,
        "notes": notes.strip(),
    }


@dataclass
class _PositionState:
    symbol: str
    quantity: float = 0.0
    cost_basis: float = 0.0  # Includes buy fees & taxes
    realized_pnl: float = 0.0
    realized_cost_basis: float = 0.0
    dividends_received: float = 0.0  # Net of dividend WHT/fees
    dividends_gross: float = 0.0
    fees_paid: float = 0.0
    tax_paid: float = 0.0
    buy_count: int = 0
    sell_count: int = 0
    first_buy_date: str | None = None
    last_trade_date: str | None = None
    gross_bought: float = 0.0
    gross_sold: float = 0.0
    notes: list[str] = field(default_factory=list)

    @property
    def avg_cost(self) -> float:
        return (self.cost_basis / self.quantity) if self.quantity > _EPS else 0.0


def _load_market_quotes(
    symbols: list[str], db_path: str | Path
) -> tuple[dict[str, dict[str, Any]], str | None, str | None]:
    """Load latest reconciled quote + metadata for symbols, plus latest market date & snapshot date."""
    clean_syms = sorted({s.strip().upper() for s in symbols if s and s.strip()})
    quotes: dict[str, dict[str, Any]] = {}
    with connect(db_path) as connection:
        latest_snap_at = connection.execute(
            "SELECT MAX(observed_at) FROM market_snapshot_rows"
        ).fetchone()[0]
        latest_price_date = connection.execute(
            "SELECT MAX(date) FROM prices"
        ).fetchone()[0]
        snap_date: str | None = None
        if latest_snap_at:
            # Convert ISO UTC timestamp to YYYY-MM-DD in Asia/Karachi (+05:00)
            try:
                from datetime import datetime, timedelta, timezone

                dt = datetime.fromisoformat(str(latest_snap_at).replace("Z", "+00:00"))
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                snap_date = dt.astimezone(timezone(timedelta(hours=5))).date().isoformat()
            except ValueError:
                snap_date = None

        if not clean_syms:
            return quotes, latest_price_date, snap_date

        placeholders = ",".join("?" for _ in clean_syms)

        # Instrument metadata
        inst_rows = connection.execute(
            f"SELECT UPPER(symbol) AS sym, name, sector FROM instruments WHERE UPPER(symbol) IN ({placeholders})",
            clean_syms,
        ).fetchall()
        inst_map = {row["sym"]: (row["name"], row["sector"]) for row in inst_rows}

        # Latest 2 EOD price rows per symbol for close & prev_close
        for sym in clean_syms:
            price_rows = connection.execute(
                """
                SELECT date, close, volume
                FROM prices
                WHERE UPPER(symbol)=? AND close IS NOT NULL AND close > 0
                ORDER BY date DESC
                LIMIT 2
                """,
                (sym,),
            ).fetchall()
            latest_close = float(price_rows[0]["close"]) if len(price_rows) >= 1 else None
            latest_date = str(price_rows[0]["date"]) if len(price_rows) >= 1 else None
            prev_close = float(price_rows[1]["close"]) if len(price_rows) >= 2 else None
            name, sector = inst_map.get(sym, (sym, "Unclassified"))
            quotes[sym] = {
                "symbol": sym,
                "name": name or sym,
                "sector_name": sector or "Unclassified",
                "price": latest_close,
                "price_date": latest_date,
                "prev_close": prev_close,
                "change_pct": (
                    ((latest_close - prev_close) / prev_close) * 100.0
                    if latest_close is not None and prev_close and prev_close > 0
                    else None
                ),
                "price_source": "prices" if latest_close is not None else "missing",
                "dividend_yield": None,
                "pe_ratio": None,
                "market_cap": None,
                "listed_in": "",
            }

        # Overlay latest snapshot row when available
        if latest_snap_at:
            snap_rows = connection.execute(
                f"""
                SELECT UPPER(symbol) AS sym, payload_json
                FROM market_snapshot_rows
                WHERE observed_at=? AND UPPER(symbol) IN ({placeholders})
                """,
                [latest_snap_at, *clean_syms],
            ).fetchall()
            for row in snap_rows:
                sym = row["sym"]
                payload = json.loads(row["payload_json"])
                entry = quotes.setdefault(
                    sym,
                    {
                        "symbol": sym,
                        "name": sym,
                        "sector_name": "Unclassified",
                        "price": None,
                        "price_date": None,
                        "prev_close": None,
                        "change_pct": None,
                        "price_source": "snapshot",
                        "dividend_yield": None,
                        "pe_ratio": None,
                        "market_cap": None,
                        "listed_in": "",
                    },
                )
                snap_sector = str(payload.get("sector_name") or "").strip()
                if snap_sector:
                    entry["sector_name"] = snap_sector
                entry["dividend_yield"] = _r(_safe_float(payload.get("dividend_yield"), math.nan), 2)
                pe_raw = _safe_float(payload.get("pe_ratio"), math.nan)
                entry["pe_ratio"] = _r(pe_raw, 2) if not math.isnan(pe_raw) else None
                mcap_raw = _safe_float(payload.get("market_cap"), math.nan)
                entry["market_cap"] = _r(mcap_raw, 0) if not math.isnan(mcap_raw) else None
                entry["listed_in"] = str(payload.get("listed_in") or "")

                snap_price = _safe_float(payload.get("price"), math.nan)
                snap_chg = _safe_float(payload.get("change_pct"), math.nan)
                if not math.isnan(snap_price) and snap_price > 0:
                    # Prefer snapshot if EOD history is missing or snapshot date >= EOD date
                    use_snap = entry["price"] is None or (
                        snap_date is not None
                        and (entry["price_date"] is None or snap_date >= entry["price_date"])
                    )
                    if use_snap:
                        # Only override date to snap_date if price actually moved from last EOD bar
                        # (avoids stamping Saturday/holiday snapshot date onto Friday's unchanged close)
                        price_changed = (
                            entry["price"] is None
                            or abs(snap_price - float(entry["price"])) > 1e-4
                        )
                        if price_changed:
                            entry["prev_close"] = (
                                snap_price / (1.0 + snap_chg / 100.0)
                                if not math.isnan(snap_chg) and abs(1.0 + snap_chg / 100.0) > 1e-6
                                else entry["price"]
                            )
                            entry["price"] = snap_price
                            entry["price_date"] = snap_date or entry["price_date"]
                            entry["price_source"] = "snapshot"
                            if not math.isnan(snap_chg):
                                entry["change_pct"] = snap_chg
                        elif entry["change_pct"] is None and not math.isnan(snap_chg):
                            entry["change_pct"] = snap_chg

    return quotes, latest_price_date, snap_date


def _load_price_history(
    symbols: list[str], start_date: str, end_date: str, db_path: str | Path
) -> tuple[dict[str, dict[str, float]], dict[str, float], list[str]]:
    """Load daily closes for portfolio symbols + KSE100 benchmark across [start_date, end_date]."""
    clean_syms = sorted({s.strip().upper() for s in symbols if s and s.strip()})
    sym_prices: dict[str, dict[str, float]] = {s: {} for s in clean_syms}
    kse_prices: dict[str, float] = {}
    all_dates: set[str] = set()

    with connect(db_path) as connection:
        # Include a lookback close before start_date to seed forward-fill
        if clean_syms:
            placeholders = ",".join("?" for _ in clean_syms)
            rows = connection.execute(
                f"""
                SELECT UPPER(symbol) AS sym, date, close
                FROM prices
                WHERE UPPER(symbol) IN ({placeholders})
                  AND date >= ? AND date <= ?
                  AND close IS NOT NULL AND close > 0
                ORDER BY date ASC
                """,
                [*clean_syms, start_date, end_date],
            ).fetchall()
            for row in rows:
                d = str(row["date"])
                sym_prices[row["sym"]][d] = float(row["close"])
                all_dates.add(d)

            # Seed prior close for each symbol if no bar exists on start_date
            for sym in clean_syms:
                if start_date not in sym_prices[sym]:
                    prior = connection.execute(
                        """
                        SELECT date, close FROM prices
                        WHERE UPPER(symbol)=? AND date < ? AND close IS NOT NULL AND close > 0
                        ORDER BY date DESC LIMIT 1
                        """,
                        (sym, start_date),
                    ).fetchone()
                    if prior:
                        sym_prices[sym][str(prior["date"])] = float(prior["close"])

        idx_rows = connection.execute(
            """
            SELECT date, close FROM index_prices
            WHERE UPPER(symbol)='KSE100'
              AND date >= ? AND date <= ?
              AND close IS NOT NULL AND close > 0
            ORDER BY date ASC
            """,
            (start_date, end_date),
        ).fetchall()
        for row in idx_rows:
            d = str(row["date"])
            kse_prices[d] = float(row["close"])
            all_dates.add(d)

        if start_date not in kse_prices:
            prior_idx = connection.execute(
                """
                SELECT date, close FROM index_prices
                WHERE UPPER(symbol)='KSE100' AND date < ? AND close IS NOT NULL AND close > 0
                ORDER BY date DESC LIMIT 1
                """,
                (start_date,),
            ).fetchone()
            if prior_idx:
                kse_prices[str(prior_idx["date"])] = float(prior_idx["close"])

    return sym_prices, kse_prices, sorted(all_dates)


def _replay_trades(
    *,
    portfolio: dict[str, Any],
    trades: list[dict[str, Any]],
    enforce_cash: bool = False,
) -> dict[str, Any]:
    """Deterministically replay trades in (trade_date, id) order using Weighted Average Cost."""
    initial_cash = _safe_float(portfolio.get("initial_cash"), 0.0)
    cash = initial_cash
    net_deposits = 0.0
    total_fees = 0.0
    total_tax = 0.0
    total_dividends_net = 0.0
    total_dividends_gross = 0.0
    total_realized_pnl = 0.0
    unallocated_fees = 0.0

    positions: dict[str, _PositionState] = {}
    closed_trades: list[dict[str, Any]] = []
    ordered_trades = sorted(
        trades,
        key=lambda t: (str(t["trade_date"]), int(t.get("id") or 0)),
    )

    for tr in ordered_trades:
        t_type = str(tr["trade_type"]).upper()
        t_date = str(tr["trade_date"])
        sym = str(tr["symbol"]).upper() if tr.get("symbol") else None
        qty = _safe_float(tr.get("quantity"), 0.0)
        px = _safe_float(tr.get("price"), 0.0)
        fees = _safe_float(tr.get("fees"), 0.0)
        tax = _safe_float(tr.get("tax"), 0.0)
        notes = str(tr.get("notes") or "")

        total_fees += fees
        total_tax += tax

        if t_type == "DEPOSIT":
            amount = qty * px
            cash += amount - fees - tax
            net_deposits += amount
            unallocated_fees += fees + tax
            continue

        if t_type == "WITHDRAW":
            amount = qty * px
            if enforce_cash and amount + fees + tax > cash + 0.01:
                raise ValueError(
                    f"Insufficient cash to withdraw PKR {amount:,.2f} on {t_date} (available PKR {cash:,.2f})."
                )
            cash -= amount + fees + tax
            net_deposits -= amount
            unallocated_fees += fees + tax
            continue

        if not sym:
            raise ValueError(f"Trade #{tr.get('id')} ({t_type}) is missing a symbol.")
        pos = positions.setdefault(sym, _PositionState(symbol=sym))
        pos.last_trade_date = t_date
        if notes:
            pos.notes.append(notes)

        if t_type == "BUY":
            gross = qty * px
            total_cost = gross + fees + tax
            if enforce_cash and total_cost > cash + 0.01:
                raise ValueError(
                    f"Insufficient cash in paper portfolio to BUY {qty:g} {sym} @ PKR {px:.2f} "
                    f"(need PKR {total_cost:,.2f}, available PKR {cash:,.2f})."
                )
            cash -= total_cost
            if pos.quantity <= _EPS:
                pos.first_buy_date = t_date
            pos.quantity += qty
            pos.cost_basis += total_cost
            pos.gross_bought += gross
            pos.fees_paid += fees
            pos.tax_paid += tax
            pos.buy_count += 1
        elif t_type == "SELL":
            if qty > pos.quantity + _EPS:
                raise ValueError(
                    f"Cannot SELL {qty:g} {sym} on {t_date}: only {pos.quantity:g} shares held at that date."
                )
            gross = qty * px
            proceeds = gross - fees - tax
            avg_cost = pos.avg_cost
            cost_removed = avg_cost * qty
            gross_pnl = gross - cost_removed
            net_pnl = proceeds - cost_removed
            return_pct = (net_pnl / cost_removed) * 100.0 if cost_removed > _EPS else 0.0

            cash += proceeds
            pos.quantity -= qty
            pos.cost_basis -= cost_removed
            if pos.quantity <= _EPS:
                pos.quantity = 0.0
                pos.cost_basis = 0.0
            pos.realized_pnl += net_pnl
            pos.realized_cost_basis += cost_removed
            pos.gross_sold += gross
            pos.fees_paid += fees
            pos.tax_paid += tax
            pos.sell_count += 1
            total_realized_pnl += net_pnl

            closed_trades.append(
                {
                    "trade_id": tr.get("id"),
                    "symbol": sym,
                    "entry_date": pos.first_buy_date,
                    "exit_date": t_date,
                    "holding_days": _days_between(pos.first_buy_date, t_date),
                    "quantity": _r(qty, 4),
                    "entry_avg_cost": _r(avg_cost, 2),
                    "exit_price": _r(px, 2),
                    "cost_basis": _r(cost_removed, 2),
                    "proceeds": _r(proceeds, 2),
                    "gross_pnl": _r(gross_pnl, 2),
                    "fees": _r(fees, 2),
                    "tax": _r(tax, 2),
                    "net_pnl": _r(net_pnl, 2),
                    "return_pct": _r(return_pct, 2),
                    "win": bool(net_pnl > 0),
                    "notes": notes,
                }
            )
            if pos.quantity <= _EPS:
                pos.first_buy_date = None
        elif t_type == "DIVIDEND":
            gross = qty * px
            net_div = gross - fees - tax
            cash += net_div
            pos.dividends_gross += gross
            pos.dividends_received += net_div
            pos.fees_paid += fees
            pos.tax_paid += tax
            total_dividends_gross += gross
            total_dividends_net += net_div

    return {
        "initial_cash": initial_cash,
        "net_deposits": net_deposits,
        "total_capital_in": initial_cash + net_deposits,
        "cash_balance": cash,
        "total_fees_paid": total_fees,
        "total_tax_paid": total_tax,
        "unallocated_fees": unallocated_fees,
        "total_dividends_gross": total_dividends_gross,
        "total_dividends_net": total_dividends_net,
        "total_realized_pnl": total_realized_pnl,
        "positions": positions,
        "closed_trades": closed_trades,
        "ordered_trades": ordered_trades,
    }


def _build_equity_curve(
    *,
    portfolio: dict[str, Any],
    ordered_trades: list[dict[str, Any]],
    quotes: dict[str, dict[str, Any]],
    db_path: str | Path,
) -> tuple[list[dict[str, Any]], dict[str, float | None]]:
    if not ordered_trades:
        initial_cash = _safe_float(portfolio.get("initial_cash"), 0.0)
        return [], {
            "peak_equity": _r(initial_cash, 2) if initial_cash > 0 else 0.0,
            "max_drawdown_pct": 0.0,
            "max_drawdown_pkr": 0.0,
            "kse100_return_pct": None,
            "alpha_vs_kse100_pct": None,
        }

    start_date = str(ordered_trades[0]["trade_date"])
    traded_syms = sorted({str(t["symbol"]).upper() for t in ordered_trades if t.get("symbol")})
    end_candidates = [str(ordered_trades[-1]["trade_date"])]
    for q in quotes.values():
        if q.get("price_date"):
            end_candidates.append(str(q["price_date"]))
    end_date = max(end_candidates)

    sym_prices, kse_prices, hist_dates = _load_price_history(traded_syms, start_date, end_date, db_path)
    trade_dates = {str(t["trade_date"]) for t in ordered_trades}
    all_dates = sorted({*hist_dates, *trade_dates, end_date})
    all_dates = [d for d in all_dates if start_date <= d <= end_date]

    # Seed last known close per symbol from history before start_date
    last_px: dict[str, float] = {}
    for sym in traded_syms:
        priors = [d for d in sym_prices.get(sym, {}) if d < start_date]
        if priors:
            last_px[sym] = sym_prices[sym][max(priors)]

    last_kse: float | None = None
    prior_kse_dates = [d for d in kse_prices if d < start_date]
    if prior_kse_dates:
        last_kse = kse_prices[max(prior_kse_dates)]
    base_kse: float | None = None

    trades_by_date: dict[str, list[dict[str, Any]]] = {}
    for tr in ordered_trades:
        trades_by_date.setdefault(str(tr["trade_date"]), []).append(tr)

    initial_cash = _safe_float(portfolio.get("initial_cash"), 0.0)
    cash = initial_cash
    capital_in = initial_cash
    held: dict[str, float] = {}
    cost_basis_by_sym: dict[str, float] = {}

    # Unitized NAV prevents deposits/withdrawals from creating fake return spikes
    units = initial_cash / 100.0 if initial_cash > _EPS else 0.0
    nav = 100.0
    peak_nav = 100.0
    peak_equity = initial_cash
    max_dd_pct = 0.0
    max_dd_pkr = 0.0

    curve: list[dict[str, Any]] = []
    for d in all_dates:
        # Advance market prices
        for sym in traded_syms:
            if d in sym_prices.get(sym, {}):
                last_px[sym] = sym_prices[sym][d]
            elif d == end_date and quotes.get(sym, {}).get("price"):
                last_px[sym] = float(quotes[sym]["price"])
        if d in kse_prices:
            last_kse = kse_prices[d]

        # Apply trades dated `d`
        for tr in trades_by_date.get(d, []):
            t_type = str(tr["trade_type"]).upper()
            sym = str(tr["symbol"]).upper() if tr.get("symbol") else None
            qty = _safe_float(tr.get("quantity"), 0.0)
            px = _safe_float(tr.get("price"), 0.0)
            fees = _safe_float(tr.get("fees"), 0.0)
            tax = _safe_float(tr.get("tax"), 0.0)

            if t_type == "DEPOSIT":
                amt = qty * px
                cash += amt - fees - tax
                capital_in += amt
                if nav > _EPS:
                    units += (amt - fees - tax) / nav
            elif t_type == "WITHDRAW":
                amt = qty * px
                cash -= amt + fees + tax
                capital_in -= amt
                if nav > _EPS:
                    units = max(0.0, units - (amt + fees + tax) / nav)
            elif t_type == "BUY" and sym:
                cost = qty * px + fees + tax
                cash -= cost
                held[sym] = held.get(sym, 0.0) + qty
                cost_basis_by_sym[sym] = cost_basis_by_sym.get(sym, 0.0) + cost
                if sym not in last_px:
                    last_px[sym] = px
            elif t_type == "SELL" and sym:
                prev_q = held.get(sym, 0.0)
                if prev_q > _EPS:
                    avg = cost_basis_by_sym.get(sym, 0.0) / prev_q
                    cost_basis_by_sym[sym] = max(0.0, cost_basis_by_sym.get(sym, 0.0) - avg * qty)
                held[sym] = max(0.0, prev_q - qty)
                cash += qty * px - fees - tax
                last_px[sym] = px
            elif t_type == "DIVIDEND":
                cash += qty * px - fees - tax

        holdings_val = sum(
            qty * last_px.get(sym, 0.0) for sym, qty in held.items() if qty > _EPS
        )
        total_cost_open = sum(val for sym, val in cost_basis_by_sym.items() if held.get(sym, 0.0) > _EPS)
        equity = cash + holdings_val
        net_pnl = equity - capital_in

        if units > _EPS:
            nav = equity / units
        elif equity > _EPS:
            units = equity / 100.0
            nav = 100.0

        if base_kse is None and last_kse is not None and last_kse > 0:
            base_kse = last_kse

        ret_pct = (nav / 100.0 - 1.0) * 100.0 if units > _EPS else 0.0
        if nav > peak_nav:
            peak_nav = nav
        if equity > peak_equity:
            peak_equity = equity
        dd_pct = ((nav - peak_nav) / peak_nav) * 100.0 if peak_nav > _EPS else 0.0
        dd_pkr = equity - peak_equity
        if dd_pct < max_dd_pct:
            max_dd_pct = dd_pct
        if dd_pkr < max_dd_pkr:
            max_dd_pkr = dd_pkr

        kse_ret_pct = (
            ((last_kse - base_kse) / base_kse) * 100.0
            if base_kse and last_kse and base_kse > 0
            else None
        )

        curve.append(
            {
                "date": d,
                "equity": _r(equity, 2),
                "cash": _r(cash, 2),
                "holdings_value": _r(holdings_val, 2),
                "cost_basis": _r(total_cost_open, 2),
                "capital_in": _r(capital_in, 2),
                "net_pnl": _r(net_pnl, 2),
                "return_pct": _r(ret_pct, 2),
                "drawdown_pct": _r(dd_pct, 2),
                "kse100_return_pct": _r(kse_ret_pct, 2),
            }
        )

    last_kse_ret = curve[-1]["kse100_return_pct"] if curve else None
    last_port_ret = curve[-1]["return_pct"] if curve else 0.0
    alpha = (
        (last_port_ret - last_kse_ret)
        if last_port_ret is not None and last_kse_ret is not None
        else None
    )

    return curve, {
        "peak_equity": _r(peak_equity, 2),
        "max_drawdown_pct": _r(max_dd_pct, 2),
        "max_drawdown_pkr": _r(max_dd_pkr, 2),
        "kse100_return_pct": _r(last_kse_ret, 2),
        "alpha_vs_kse100_pct": _r(alpha, 2),
    }


def _evaluate_portfolio(
    portfolio: dict[str, Any], trades: list[dict[str, Any]], db_path: str | Path
) -> dict[str, Any]:
    replay = _replay_trades(portfolio=portfolio, trades=trades, enforce_cash=False)
    pos_map: dict[str, _PositionState] = replay["positions"]
    all_syms = sorted(pos_map.keys())
    quotes, latest_price_date, snap_date = _load_market_quotes(all_syms, db_path)
    as_of_date = max(
        [d for d in (latest_price_date, snap_date) if d] or [date.today().isoformat()]
    )

    default_fee_bps = _safe_float(portfolio.get("default_fee_bps"), DEFAULT_FEE_BPS)
    default_fee_rate = max(0.0, default_fee_bps) / 10_000.0

    open_positions: list[dict[str, Any]] = []
    market_value_total = 0.0
    open_cost_total = 0.0
    unrealized_total = 0.0
    day_pnl_total = 0.0
    est_exit_fees_total = 0.0
    est_annual_div_total = 0.0

    pnl_breakdown: list[dict[str, Any]] = []
    sector_buckets: dict[str, dict[str, Any]] = {}

    for sym, pos in pos_map.items():
        quote = quotes.get(sym, {})
        last_price = quote.get("price")
        # Fallback to last known trade price if no DB price exists
        fallback_price = None
        if last_price is None:
            for tr in reversed(replay["ordered_trades"]):
                if str(tr.get("symbol") or "").upper() == sym and tr["trade_type"] in ("BUY", "SELL"):
                    fallback_price = _safe_float(tr.get("price"), 0.0)
                    break
            last_price = fallback_price

        current_px = float(last_price) if last_price is not None else 0.0
        prev_close = quote.get("prev_close")
        day_chg_pct = quote.get("change_pct")
        div_yield_pct = quote.get("dividend_yield")

        unrealized_pnl = 0.0
        unrealized_pnl_pct = 0.0
        mv = 0.0
        est_exit_fee = 0.0
        day_pnl = 0.0
        est_annual_div = 0.0

        if pos.quantity > _EPS:
            mv = pos.quantity * current_px
            unrealized_pnl = mv - pos.cost_basis
            unrealized_pnl_pct = (
                (unrealized_pnl / pos.cost_basis) * 100.0 if pos.cost_basis > _EPS else 0.0
            )
            est_exit_fee = mv * default_fee_rate
            if prev_close and prev_close > 0:
                # Only count intraday move if held prior to the latest quote date
                if not pos.first_buy_date or not quote.get("price_date") or pos.first_buy_date < str(quote.get("price_date")):
                    day_pnl = (current_px - float(prev_close)) * pos.quantity
            if div_yield_pct is not None and div_yield_pct > 0:
                est_annual_div = mv * (float(div_yield_pct) / 100.0)

            market_value_total += mv
            open_cost_total += pos.cost_basis
            unrealized_total += unrealized_pnl
            day_pnl_total += day_pnl
            est_exit_fees_total += est_exit_fee
            est_annual_div_total += est_annual_div

            open_positions.append(
                {
                    "symbol": sym,
                    "name": quote.get("name") or sym,
                    "sector_name": quote.get("sector_name") or "Unclassified",
                    "quantity": _r(pos.quantity, 4),
                    "avg_cost": _r(pos.avg_cost, 2),
                    "cost_basis": _r(pos.cost_basis, 2),
                    "current_price": _r(current_px, 2) if last_price is not None else None,
                    "price_date": quote.get("price_date"),
                    "price_source": quote.get("price_source") if quote.get("price") is not None else "trade_fallback",
                    "prev_close": _r(prev_close, 2) if prev_close is not None else None,
                    "day_change_pct": _r(day_chg_pct, 2),
                    "market_value": _r(mv, 2),
                    "weight_pct": 0.0,  # filled after total equity known
                    "unrealized_pnl": _r(unrealized_pnl, 2),
                    "unrealized_pnl_pct": _r(unrealized_pnl_pct, 2),
                    "est_exit_fees": _r(est_exit_fee, 2),
                    "net_unrealized_after_exit": _r(unrealized_pnl - est_exit_fee, 2),
                    "day_pnl": _r(day_pnl, 2),
                    "realized_pnl": _r(pos.realized_pnl, 2),
                    "dividends_received": _r(pos.dividends_received, 2),
                    "total_pnl": _r(unrealized_pnl + pos.realized_pnl + pos.dividends_received, 2),
                    "fees_paid": _r(pos.fees_paid, 2),
                    "tax_paid": _r(pos.tax_paid, 2),
                    "dividend_yield": _r(div_yield_pct, 2),
                    "est_annual_dividend": _r(est_annual_div, 2),
                    "pe_ratio": quote.get("pe_ratio"),
                    "first_buy_date": pos.first_buy_date,
                    "holding_days": _days_between(pos.first_buy_date, as_of_date),
                    "is_loss": bool(unrealized_pnl < 0),
                }
            )

            sector = str(quote.get("sector_name") or "Unclassified")
            sb = sector_buckets.setdefault(
                sector,
                {
                    "sector": sector,
                    "market_value": 0.0,
                    "cost_basis": 0.0,
                    "unrealized_pnl": 0.0,
                    "positions_count": 0,
                },
            )
            sb["market_value"] += mv
            sb["cost_basis"] += pos.cost_basis
            sb["unrealized_pnl"] += unrealized_pnl
            sb["positions_count"] += 1

        sym_total_pnl = unrealized_pnl + pos.realized_pnl + pos.dividends_received
        pnl_breakdown.append(
            {
                "symbol": sym,
                "name": quote.get("name") or sym,
                "sector_name": quote.get("sector_name") or "Unclassified",
                "is_open": bool(pos.quantity > _EPS),
                "unrealized_pnl": _r(unrealized_pnl, 2),
                "realized_pnl": _r(pos.realized_pnl, 2),
                "dividends_received": _r(pos.dividends_received, 2),
                "fees_paid": _r(pos.fees_paid, 2),
                "total_pnl": _r(sym_total_pnl, 2),
                "cost_basis": _r(pos.cost_basis if pos.quantity > _EPS else pos.realized_cost_basis, 2),
            }
        )

    cash_balance = replay["cash_balance"]
    total_equity = cash_balance + market_value_total
    total_capital_in = replay["total_capital_in"]
    net_pnl = total_equity - total_capital_in
    net_return_pct = (net_pnl / total_capital_in) * 100.0 if total_capital_in > _EPS else 0.0
    unrealized_pnl_pct = (
        (unrealized_total / open_cost_total) * 100.0 if open_cost_total > _EPS else 0.0
    )
    prev_equity = total_equity - day_pnl_total
    day_pnl_pct = (day_pnl_total / prev_equity) * 100.0 if prev_equity > _EPS else 0.0
    exposure_pct = (market_value_total / total_equity) * 100.0 if total_equity > _EPS else 0.0

    for item in open_positions:
        item["weight_pct"] = _r(
            (float(item["market_value"]) / total_equity) * 100.0 if total_equity > _EPS else 0.0,
            2,
        )
    open_positions.sort(key=lambda r: float(r["market_value"] or 0.0), reverse=True)

    sector_allocation: list[dict[str, Any]] = []
    for sb in sector_buckets.values():
        cost_b = sb["cost_basis"]
        sector_allocation.append(
            {
                "sector": sb["sector"],
                "market_value": _r(sb["market_value"], 2),
                "cost_basis": _r(cost_b, 2),
                "weight_pct": _r((sb["market_value"] / total_equity) * 100.0 if total_equity > _EPS else 0.0, 2),
                "unrealized_pnl": _r(sb["unrealized_pnl"], 2),
                "unrealized_pnl_pct": _r((sb["unrealized_pnl"] / cost_b) * 100.0 if cost_b > _EPS else 0.0, 2),
                "positions_count": sb["positions_count"],
            }
        )
    sector_allocation.sort(key=lambda r: float(r["market_value"] or 0.0), reverse=True)
    pnl_breakdown.sort(key=lambda r: float(r["total_pnl"] or 0.0), reverse=True)

    closed = replay["closed_trades"]
    wins = [c for c in closed if c["net_pnl"] > 0]
    losses = [c for c in closed if c["net_pnl"] < 0]
    win_rate_pct = (len(wins) / len(closed)) * 100.0 if closed else None
    avg_win_pkr = sum(c["net_pnl"] for c in wins) / len(wins) if wins else None
    avg_loss_pkr = sum(c["net_pnl"] for c in losses) / len(losses) if losses else None
    gross_wins = sum(c["net_pnl"] for c in wins)
    gross_losses_abs = abs(sum(c["net_pnl"] for c in losses))
    profit_factor = (
        (gross_wins / gross_losses_abs)
        if gross_losses_abs > _EPS
        else (None if not wins else None)
    )

    largest_gain = max(pnl_breakdown, key=lambda x: float(x["total_pnl"] or 0.0), default=None)
    largest_loss = min(pnl_breakdown, key=lambda x: float(x["total_pnl"] or 0.0), default=None)

    open_winners = sum(1 for p in open_positions if float(p["unrealized_pnl"] or 0.0) > 0)
    open_losers = sum(1 for p in open_positions if float(p["unrealized_pnl"] or 0.0) < 0)

    equity_curve, curve_stats = _build_equity_curve(
        portfolio=portfolio,
        ordered_trades=replay["ordered_trades"],
        quotes=quotes,
        db_path=db_path,
    )

    # Enrich raw trades with quote names and cash impact for journal view
    journal: list[dict[str, Any]] = []
    for tr in reversed(replay["ordered_trades"]):
        t_type = str(tr["trade_type"]).upper()
        sym = str(tr["symbol"]).upper() if tr.get("symbol") else None
        qty = _safe_float(tr.get("quantity"), 0.0)
        px = _safe_float(tr.get("price"), 0.0)
        fees = _safe_float(tr.get("fees"), 0.0)
        tax = _safe_float(tr.get("tax"), 0.0)
        gross = qty * px
        if t_type == "BUY":
            cash_impact = -(gross + fees + tax)
        elif t_type == "SELL":
            cash_impact = gross - fees - tax
        elif t_type == "DIVIDEND":
            cash_impact = gross - fees - tax
        elif t_type == "DEPOSIT":
            cash_impact = gross - fees - tax
        else:
            cash_impact = -(gross + fees + tax)
        journal.append(
            {
                "id": int(tr["id"]),
                "portfolio_id": int(tr["portfolio_id"]),
                "symbol": sym,
                "instrument_name": (quotes.get(sym, {}).get("name") if sym else None) or tr.get("instrument_name"),
                "sector_name": (quotes.get(sym, {}).get("sector_name") if sym else None) or tr.get("instrument_sector"),
                "trade_type": t_type,
                "trade_date": str(tr["trade_date"]),
                "quantity": _r(qty, 4),
                "price": _r(px, 2),
                "gross_value": _r(gross, 2),
                "fees": _r(fees, 2),
                "tax": _r(tax, 2),
                "cash_impact": _r(cash_impact, 2),
                "notes": str(tr.get("notes") or ""),
                "created_at": tr.get("created_at"),
            }
        )

    return {
        "portfolio": {
            "id": int(portfolio["id"]),
            "name": str(portfolio["name"]),
            "mode": str(portfolio["mode"]),
            "description": str(portfolio.get("description") or ""),
            "initial_cash": _r(replay["initial_cash"], 2),
            "default_fee_bps": _r(default_fee_bps, 2),
            "default_div_wht_pct": _r(_safe_float(portfolio.get("default_div_wht_pct"), DEFAULT_DIV_WHT_PCT), 2),
            "is_default": bool(portfolio.get("is_default")),
            "created_at": portfolio.get("created_at"),
            "updated_at": portfolio.get("updated_at"),
        },
        "summary": {
            "as_of_date": as_of_date,
            "initial_cash": _r(replay["initial_cash"], 2),
            "net_deposits": _r(replay["net_deposits"], 2),
            "total_capital_in": _r(total_capital_in, 2),
            "cash_balance": _r(cash_balance, 2),
            "cash_negative": bool(cash_balance < -0.01),
            "market_value": _r(market_value_total, 2),
            "total_equity": _r(total_equity, 2),
            "exposure_pct": _r(exposure_pct, 2),
            "total_cost_basis": _r(open_cost_total, 2),
            "unrealized_pnl": _r(unrealized_total, 2),
            "unrealized_pnl_pct": _r(unrealized_pnl_pct, 2),
            "est_exit_fees": _r(est_exit_fees_total, 2),
            "unrealized_pnl_after_exit": _r(unrealized_total - est_exit_fees_total, 2),
            "realized_pnl": _r(replay["total_realized_pnl"], 2),
            "dividends_received": _r(replay["total_dividends_net"], 2),
            "dividends_gross": _r(replay["total_dividends_gross"], 2),
            "est_annual_dividend": _r(est_annual_div_total, 2),
            "total_fees_paid": _r(replay["total_fees_paid"], 2),
            "total_tax_paid": _r(replay["total_tax_paid"], 2),
            "net_pnl": _r(net_pnl, 2),
            "net_return_pct": _r(net_return_pct, 2),
            "day_pnl": _r(day_pnl_total, 2),
            "day_pnl_pct": _r(day_pnl_pct, 2),
            "open_positions_count": len(open_positions),
            "open_winners_count": open_winners,
            "open_losers_count": open_losers,
            "trade_count": len(trades),
            **curve_stats,
        },
        "risk_metrics": {
            "closed_trade_count": len(closed),
            "winning_trades": len(wins),
            "losing_trades": len(losses),
            "win_rate_pct": _r(win_rate_pct, 1),
            "avg_win_pkr": _r(avg_win_pkr, 2),
            "avg_loss_pkr": _r(avg_loss_pkr, 2),
            "profit_factor": _r(profit_factor, 2),
            "largest_gain": (
                largest_gain
                if largest_gain and float(largest_gain["total_pnl"] or 0.0) > 0
                else None
            ),
            "largest_loss": (
                largest_loss
                if largest_loss and float(largest_loss["total_pnl"] or 0.0) < 0
                else None
            ),
            "peak_equity": curve_stats["peak_equity"],
            "max_drawdown_pct": curve_stats["max_drawdown_pct"],
            "max_drawdown_pkr": curve_stats["max_drawdown_pkr"],
        },
        "positions": open_positions,
        "closed_trades": list(reversed(closed)),
        "trades": journal,
        "equity_curve": equity_curve,
        "sector_allocation": sector_allocation,
        "pnl_breakdown": pnl_breakdown,
    }


def seed_recommended_paper_trades(
    portfolio_id: int, db_path: str | Path = DEFAULT_DB_PATH
) -> int:
    """Seed the Dec 22 PKR 400,000 recommended 4-stock core into an empty paper portfolio."""
    portfolio = get_portfolio(portfolio_id, db_path)
    if not portfolio:
        raise ValueError(f"Portfolio #{portfolio_id} not found.")
    if portfolio["mode"] != "paper":
        raise ValueError("Recommended seed trades can only be loaded into a paper portfolio.")
    existing = list_trades(portfolio_id, db_path)
    if existing:
        raise ValueError("Portfolio already has trades. Reset it before loading seed trades.")

    seed_rows: list[tuple[dict[str, Any], float, str]] = []
    with connect(db_path) as connection:
        for item in RECOMMENDED_PAPER_TRADES:
            sym = item["symbol"]
            row = connection.execute(
                """
                SELECT close, date FROM prices
                WHERE UPPER(symbol)=? AND date <= ? AND close IS NOT NULL AND close > 0
                ORDER BY date DESC LIMIT 1
                """,
                (sym, item["trade_date"]),
            ).fetchone()
            px = float(row["close"]) if row else float(item["price"])
            t_date = str(row["date"]) if row else str(item["trade_date"])
            seed_rows.append((item, px, t_date))

    inserted = 0
    for item, px, t_date in seed_rows:
        qty = float(item["quantity"])
        fees = round(qty * px * (float(item["fee_bps"]) / 10_000.0), 2)
        insert_trade(
            portfolio_id=portfolio_id,
            symbol=item["symbol"],
            trade_type=item["trade_type"],
            trade_date=t_date,
            quantity=qty,
            price=px,
            fees=fees,
            tax=0.0,
            notes=item["notes"],
            db_path=db_path,
        )
        inserted += 1
    return inserted


def ensure_default_portfolios(
    db_path: str | Path = DEFAULT_DB_PATH, *, seed_recommended: bool = False
) -> None:
    initialize(db_path)
    existing = list_portfolios(db_path)
    if existing:
        return
    paper = create_portfolio(
        name=DEFAULT_PAPER_NAME,
        mode="paper",
        description="Simulated PKR 400,000 4-stock PSX core portfolio (POL, MEBL, FFC, ILP) seeded from Dec 22 picks with 0.15% brokerage/CDC levies.",
        initial_cash=400_000.0,
        default_fee_bps=DEFAULT_FEE_BPS,
        default_div_wht_pct=DEFAULT_DIV_WHT_PCT,
        is_default=True,
        db_path=db_path,
    )
    create_portfolio(
        name=DEFAULT_LIVE_NAME,
        mode="live",
        description="Track your actual PSX trades, broker fees, WHT, dividends, and real P&L separately from paper trades.",
        initial_cash=0.0,
        default_fee_bps=DEFAULT_FEE_BPS,
        default_div_wht_pct=DEFAULT_DIV_WHT_PCT,
        is_default=True,
        db_path=db_path,
    )
    if seed_recommended:
        try:
            # Verify at least one seed symbol has history on/before seed date before auto-seeding
            with connect(db_path) as connection:
                cnt = connection.execute(
                    "SELECT COUNT(DISTINCT UPPER(symbol)) FROM prices WHERE UPPER(symbol) IN ('POL','MEBL','FFC','ILP') AND date <= ?",
                    (RECOMMENDED_SEED_DATE,),
                ).fetchone()[0]
            if cnt == 4:
                seed_recommended_paper_trades(int(paper["id"]), db_path)
        except ValueError:
            pass


def list_portfolios_summary(db_path: str | Path = DEFAULT_DB_PATH) -> list[dict[str, Any]]:
    portfolios = list_portfolios(db_path)
    items: list[dict[str, Any]] = []
    for p in portfolios:
        trades = list_trades(int(p["id"]), db_path)
        evaluated = _evaluate_portfolio(p, trades, db_path)
        items.append(
            {
                **evaluated["portfolio"],
                "summary": evaluated["summary"],
                "risk_metrics": evaluated["risk_metrics"],
            }
        )
    return items


def get_portfolio_detail(
    portfolio_id: int, db_path: str | Path = DEFAULT_DB_PATH
) -> dict[str, Any] | None:
    portfolio = get_portfolio(portfolio_id, db_path)
    if not portfolio:
        return None
    trades = list_trades(portfolio_id, db_path)
    return _evaluate_portfolio(portfolio, trades, db_path)


def validate_and_create_trade(
    portfolio_id: int,
    *,
    symbol: str | None,
    trade_type: str,
    trade_date: str,
    quantity: float,
    price: float,
    fees: float = 0.0,
    tax: float = 0.0,
    notes: str = "",
    db_path: str | Path = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    portfolio = get_portfolio(portfolio_id, db_path)
    if not portfolio:
        raise KeyError(f"Portfolio #{portfolio_id} not found.")
    normalized = _normalize_trade_fields(
        symbol=symbol,
        trade_type=trade_type,
        trade_date=trade_date,
        quantity=quantity,
        price=price,
        fees=fees,
        tax=tax,
        notes=notes,
    )
    existing = list_trades(portfolio_id, db_path)
    candidate = {**normalized, "id": 999_999_999, "portfolio_id": portfolio_id}
    _replay_trades(
        portfolio=portfolio,
        trades=[*existing, candidate],
        enforce_cash=(portfolio["mode"] == "paper"),
    )
    return insert_trade(portfolio_id=portfolio_id, **normalized, db_path=db_path)


def validate_and_update_trade(
    portfolio_id: int,
    trade_id: int,
    *,
    symbol: str | None,
    trade_type: str,
    trade_date: str,
    quantity: float,
    price: float,
    fees: float = 0.0,
    tax: float = 0.0,
    notes: str = "",
    db_path: str | Path = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    portfolio = get_portfolio(portfolio_id, db_path)
    if not portfolio:
        raise KeyError(f"Portfolio #{portfolio_id} not found.")
    existing = list_trades(portfolio_id, db_path)
    if not any(int(t["id"]) == int(trade_id) for t in existing):
        raise KeyError(f"Trade #{trade_id} not found in portfolio #{portfolio_id}.")
    normalized = _normalize_trade_fields(
        symbol=symbol,
        trade_type=trade_type,
        trade_date=trade_date,
        quantity=quantity,
        price=price,
        fees=fees,
        tax=tax,
        notes=notes,
    )
    updated_seq = [
        ({**normalized, "id": trade_id, "portfolio_id": portfolio_id} if int(t["id"]) == int(trade_id) else t)
        for t in existing
    ]
    _replay_trades(
        portfolio=portfolio,
        trades=updated_seq,
        enforce_cash=(portfolio["mode"] == "paper"),
    )
    from pakistan_stock.database import update_trade

    updated = update_trade(portfolio_id, trade_id, **normalized, db_path=db_path)
    if not updated:
        raise KeyError(f"Trade #{trade_id} not found.")
    return updated


def validate_and_delete_trade(
    portfolio_id: int, trade_id: int, db_path: str | Path = DEFAULT_DB_PATH
) -> None:
    portfolio = get_portfolio(portfolio_id, db_path)
    if not portfolio:
        raise KeyError(f"Portfolio #{portfolio_id} not found.")
    existing = list_trades(portfolio_id, db_path)
    if not any(int(t["id"]) == int(trade_id) for t in existing):
        raise KeyError(f"Trade #{trade_id} not found in portfolio #{portfolio_id}.")
    remaining = [t for t in existing if int(t["id"]) != int(trade_id)]
    _replay_trades(
        portfolio=portfolio,
        trades=remaining,
        enforce_cash=(portfolio["mode"] == "paper"),
    )
    from pakistan_stock.database import delete_trade

    delete_trade(portfolio_id, trade_id, db_path=db_path)


def reset_paper_portfolio(
    portfolio_id: int,
    *,
    reseed_recommended: bool = True,
    initial_cash: float | None = None,
    db_path: str | Path = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    portfolio = get_portfolio(portfolio_id, db_path)
    if not portfolio:
        raise KeyError(f"Portfolio #{portfolio_id} not found.")
    if portfolio["mode"] != "paper":
        raise ValueError("Only paper portfolios can be reset.")
    clear_portfolio_trades(portfolio_id, db_path)
    if initial_cash is not None:
        from pakistan_stock.database import update_portfolio

        update_portfolio(portfolio_id, initial_cash=float(initial_cash), db_path=db_path)
    if reseed_recommended:
        seed_recommended_paper_trades(portfolio_id, db_path)
    detail = get_portfolio_detail(portfolio_id, db_path)
    assert detail is not None
    return detail


def get_symbol_quote(symbol: str, db_path: str | Path = DEFAULT_DB_PATH) -> dict[str, Any]:
    sym = symbol.strip().upper()
    if not sym:
        raise ValueError("Symbol cannot be empty.")
    quotes, latest_price_date, snap_date = _load_market_quotes([sym], db_path)
    quote = quotes.get(sym)
    if not quote or quote.get("price") is None:
        raise KeyError(f"No price data found for '{sym}'.")
    return {
        **quote,
        "latest_price_date": latest_price_date,
        "snapshot_date": snap_date,
    }
