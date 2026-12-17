from __future__ import annotations

import math
import re
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from pakistan_stock.database import (
    DEFAULT_DB_PATH,
    load_index_prices,
    load_instruments,
    load_latest_market_snapshot,
    load_prices,
)

_CORP_ACTION_JUMP_THRESHOLD = 0.40
_RIGHT_OR_PREF_RE = re.compile(
    r"(?:\b(?:right|pref|preference)\b|\(r\)|\(right\)|\(pref\))",
    re.IGNORECASE,
)

STRATEGY_PROFILES: dict[str, dict[str, Any]] = {
    "overall": {
        "id": "overall",
        "label": "Best Overall Conviction",
        "short_label": "Overall Conviction",
        "tagline": "Balanced compounders across momentum, risk, value, yield, and liquidity",
        "description": (
            "Our flagship multi-factor ranking. Rewards stocks beating KSE-100 with controlled "
            "drawdowns, sensible P/E and cash dividends, deep order-book liquidity, and constructive trend."
        ),
        "weights": {
            "momentum": 0.25,
            "risk_adjusted": 0.22,
            "value_income": 0.23,
            "liquidity_scale": 0.15,
            "trend": 0.15,
        },
    },
    "compounders": {
        "id": "compounders",
        "label": "Risk-Adjusted Compounders",
        "short_label": "Steady Compounders",
        "tagline": "Highest return per unit of volatility with shallow 1Y drawdowns",
        "description": (
            "Favors smooth equity curves, high Sharpe/Sortino efficiency, high monthly win rates, "
            "and capital preservation over speculative spikes."
        ),
        "weights": {
            "momentum": 0.20,
            "risk_adjusted": 0.35,
            "value_income": 0.20,
            "liquidity_scale": 0.12,
            "trend": 0.13,
        },
    },
    "income_value": {
        "id": "income_value",
        "label": "Dividend & Value Fortress",
        "short_label": "Dividend & Value",
        "tagline": "Low-P/E cash generators paying strong, sustainable dividend yields",
        "description": (
            "Prioritizes earnings yield and dividend yield backed by scale and profitability, "
            "avoiding falling-knife value traps through a trend/risk floor."
        ),
        "weights": {
            "momentum": 0.10,
            "risk_adjusted": 0.18,
            "value_income": 0.45,
            "liquidity_scale": 0.15,
            "trend": 0.12,
        },
    },
    "momentum": {
        "id": "momentum",
        "label": "Momentum & Alpha Leaders",
        "short_label": "Momentum Leaders",
        "tagline": "Strongest KSE-100 outperformers with institutional volume & breakout trend",
        "description": (
            "Concentrates on stocks leading across 1M–1Y horizons, trading above key moving averages "
            "and near 52-week highs with real daily turnover."
        ),
        "weights": {
            "momentum": 0.42,
            "risk_adjusted": 0.15,
            "value_income": 0.08,
            "liquidity_scale": 0.15,
            "trend": 0.20,
        },
    },
    "bluechip": {
        "id": "bluechip",
        "label": "KSE-100 Core Blue-Chips",
        "short_label": "KSE-100 Core",
        "tagline": "Liquid benchmark heavyweights ranked for core long-term allocation",
        "description": (
            "Restricts the universe to KSE-100 index constituents and scores them across balanced "
            "fundamentals, trend health, and risk-adjusted outperformance."
        ),
        "weights": {
            "momentum": 0.22,
            "risk_adjusted": 0.23,
            "value_income": 0.25,
            "liquidity_scale": 0.15,
            "trend": 0.15,
        },
    },
}


def _finite(value: object) -> float | None:
    try:
        numeric = float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    if math.isnan(numeric) or math.isinf(numeric):
        return None
    return numeric


def _round_or_none(value: object, digits: int = 2) -> float | None:
    num = _finite(value)
    return None if num is None else round(num, digits)


def _snapshot_local_date(frame: pd.DataFrame) -> str | None:
    if frame.empty or "_retrieved_at" not in frame:
        return None
    try:
        observed = pd.to_datetime(frame["_retrieved_at"].iloc[0], utc=True)
        return observed.tz_convert("Asia/Karachi").date().isoformat()
    except (TypeError, ValueError):
        return None


def _index_tags(listed_in: object) -> set[str]:
    if listed_in is None or (isinstance(listed_in, float) and math.isnan(listed_in)):
        return set()
    return {part.strip().upper() for part in str(listed_in).split(",") if part.strip()}


def _ema_series(values: np.ndarray, span: int) -> np.ndarray:
    alpha = 2.0 / (span + 1.0)
    out = np.empty_like(values, dtype=np.float64)
    out[0] = values[0]
    one_m = 1.0 - alpha
    for i in range(1, len(values)):
        out[i] = alpha * values[i] + one_m * out[i - 1]
    return out


def _wilder_rsi_last(closes: np.ndarray, period: int = 14) -> float:
    if len(closes) <= period:
        return 50.0
    deltas = np.diff(closes)
    gains = np.where(deltas > 0.0, deltas, 0.0)
    losses = np.where(deltas < 0.0, -deltas, 0.0)
    alpha = 1.0 / period
    one_m = 1.0 - alpha
    avg_gain = gains[0]
    avg_loss = losses[0]
    for i in range(1, len(gains)):
        avg_gain = alpha * gains[i] + one_m * avg_gain
        avg_loss = alpha * losses[i] + one_m * avg_loss
    if avg_loss == 0.0:
        return 100.0 if avg_gain > 0.0 else 50.0
    rs = avg_gain / avg_loss
    return float(100.0 - 100.0 / (1.0 + rs))


def _array_return_since(
    dates_ns: np.ndarray,
    closes: np.ndarray,
    cutoff_ns: int,
    live_price: float | None = None,
    snap_date_ns: int | None = None,
) -> float | None:
    if len(closes) == 0:
        return None
    idx = int(np.searchsorted(dates_ns, cutoff_ns, side="left"))
    if idx > 0:
        first = float(closes[idx - 1])
        avail_count = len(closes) - idx
    elif len(closes) > 0:
        first = float(closes[0])
        avail_count = len(closes)
    else:
        return None

    last_hist_ns = int(dates_ns[-1])
    last = float(closes[-1])
    if (
        snap_date_ns is not None
        and live_price is not None
        and live_price > 0.0
        and last_hist_ns < snap_date_ns
        and cutoff_ns <= snap_date_ns
    ):
        last = live_price
    elif avail_count < 2 and idx == 0:
        return None

    if first <= 0.0 or not math.isfinite(first) or not math.isfinite(last):
        return None
    return (last / first - 1.0) * 100.0


def _pct_rank_series(
    values: pd.Series,
    *,
    higher_is_better: bool = True,
    missing_fill: float = 35.0,
) -> pd.Series:
    numeric = pd.to_numeric(values, errors="coerce")
    valid = numeric.notna() & np.isfinite(numeric)
    out = pd.Series(missing_fill, index=values.index, dtype=float)
    if valid.sum() == 0:
        return out
    if valid.sum() == 1:
        out.loc[valid] = 75.0
        return out
    ranks = numeric[valid].rank(method="average", ascending=higher_is_better)
    scaled = (ranks - 1.0) / max(1, int(valid.sum()) - 1) * 100.0
    out.loc[valid] = scaled
    return out


def _trend_component_score(row: pd.Series) -> float:
    score = 0.0
    price = _finite(row.get("price"))
    sma20 = _finite(row.get("sma_20"))
    sma50 = _finite(row.get("sma_50"))
    sma200 = _finite(row.get("sma_200"))
    rsi = _finite(row.get("rsi_14"))
    dist_high = _finite(row.get("distance_from_high_pct"))
    macd = _finite(row.get("macd"))
    macd_sig = _finite(row.get("macd_signal"))
    vol_ratio = _finite(row.get("volume_trend_ratio"))

    if price and sma50 and price > sma50:
        score += 18.0
    if price and sma200 and price > sma200:
        score += 15.0
    if sma50 and sma200 and sma50 > sma200:
        score += 12.0
    elif price and sma20 and price > sma20 and (not sma50 or price <= sma50):
        score += 5.0

    if rsi is not None:
        if 45.0 <= rsi <= 68.0:
            score += 25.0
        elif (38.0 <= rsi < 45.0) or (68.0 < rsi <= 74.0):
            score += 17.0
        elif rsi > 74.0:
            score += 8.0
        else:
            score += 6.0
    else:
        score += 12.0

    if dist_high is not None:
        if dist_high >= -12.0:
            score += 20.0
        elif dist_high >= -22.0:
            score += 14.0
        elif dist_high >= -35.0:
            score += 8.0
        else:
            score += 3.0
    else:
        score += 10.0

    if macd is not None and macd_sig is not None and macd > macd_sig:
        score += 6.0
    if vol_ratio is not None and vol_ratio >= 1.0:
        score += 4.0

    return min(100.0, max(0.0, score))


def _tier_for_score(score: float) -> str:
    if score >= 74.0:
        return "High Conviction"
    if score >= 62.0:
        return "Accumulate"
    if score >= 50.0:
        return "Watchlist"
    return "Pass"


def _build_opinionated_rationale(row: dict[str, Any]) -> tuple[str, list[str], list[str]]:
    reasons: list[str] = []
    cautions: list[str] = []

    ret_1y = _finite(row.get("ret_1y_pct"))
    ret_6m = _finite(row.get("ret_6m_pct"))
    ret_3m = _finite(row.get("ret_3m_pct"))
    alpha_1y = _finite(row.get("alpha_1y_pct"))
    pe = _finite(row.get("pe_ratio"))
    dy = _finite(row.get("dividend_yield"))
    dd = _finite(row.get("max_drawdown_1y_pct"))
    vol = _finite(row.get("volatility_1y_pct"))
    rsi = _finite(row.get("rsi_14"))
    price = _finite(row.get("price"))
    sma20 = _finite(row.get("sma_20"))
    sma50 = _finite(row.get("sma_50"))
    sma200 = _finite(row.get("sma_200"))
    pos_months = _finite(row.get("positive_months_ratio"))
    dist_high = _finite(row.get("distance_from_high_pct"))
    turnover = _finite(row.get("daily_turnover_30d"))
    tags = set(row.get("index_tags") or [])

    if ret_1y is not None and ret_1y > 12.0:
        if alpha_1y is not None and alpha_1y > 5.0:
            reasons.append(f"Delivered {ret_1y:+.1f}% over 1Y (+{alpha_1y:.1f}% vs KSE-100).")
        else:
            reasons.append(f"Strong 1Y appreciation of {ret_1y:+.1f}% across trailing sessions.")
    elif ret_3m is not None and ret_3m > 6.0:
        reasons.append(f"Constructive medium-term relative strength ({ret_3m:+.1f}% over 3M).")

    if pe is not None and 0 < pe <= 11.0 and dy is not None and dy >= 4.0:
        reasons.append(f"Attractive value + cash yield: {pe:.1f}x P/E with {dy:.1f}% dividend yield.")
    elif pe is not None and 0 < pe <= 9.5:
        reasons.append(f"Undemanding earnings multiple at {pe:.1f}x P/E.")
    elif dy is not None and dy >= 5.5:
        reasons.append(f"Substantial cash income support ({dy:.1f}% dividend yield).")

    if dd is not None and dd >= -18.0 and (ret_1y is None or ret_1y > 0):
        reasons.append(f"Controlled downside: worst 1Y drawdown capped at {dd:.1f}%.")
    if pos_months is not None and pos_months >= 0.65:
        reasons.append(f"Consistent compounder: closed green in {pos_months * 100:.0f}% of trailing months.")
    if price and sma50 and sma200 and price > sma50 > sma200:
        reasons.append("Bullish trend stack: price > SMA-50 > SMA-200.")
    if "KSE100" in tags and len(reasons) < 3:
        badge_str = "KSE-100 & KMI-30" if "KMI30" in tags else "KSE-100"
        reasons.append(f"{badge_str} benchmark member with deep daily liquidity.")

    if not reasons:
        reasons.append("Balanced composite standing across liquidity, valuation, and trend metrics.")

    if rsi is not None and rsi >= 72.0:
        if sma20:
            cautions.append(f"Overbought short term (RSI {rsi:.0f}); avoid chasing above SMA-20 (PKR {sma20:.2f}).")
        else:
            cautions.append(f"Stretched short-term momentum (RSI {rsi:.0f}); pullback risk elevated.")
    elif rsi is not None and rsi <= 34.0:
        cautions.append(f"Weak near-term tape (RSI {rsi:.0f}); wait for base confirmation.")

    if dy is None or dy <= 0.0:
        cautions.append("Zero dividend yield — thesis relies purely on price/earnings appreciation.")
    if pe is None or pe <= 0:
        cautions.append("Missing or negative P/E ratio — verify latest quarterly earnings before sizing up.")
    elif pe > 22.0:
        cautions.append(f"Rich valuation at {pe:.1f}x P/E leaves less margin of safety.")

    if dd is not None and dd <= -28.0:
        cautions.append(f"Deep 1Y peak-to-trough drawdown ({dd:.1f}%) signals higher volatility.")
    elif vol is not None and vol >= 48.0:
        cautions.append(f"Elevated annualized volatility ({vol:.1f}%); size positions conservatively.")

    if dist_high is not None and dist_high <= -25.0:
        cautions.append(f"Trading {abs(dist_high):.1f}% below 52W high — overhead supply remains.")
    elif turnover is not None and turnover < 3_000_000:
        cautions.append("Moderate daily turnover — use limit orders rather than market sweeps.")

    if not cautions:
        cautions.append("Monitor sector rotation and upcoming quarterly payout announcements.")

    momentum = _finite(row.get("momentum_score")) or 50.0
    value = _finite(row.get("value_income_score")) or 50.0
    risk = _finite(row.get("risk_score")) or 50.0
    if value >= 72 and (ret_1y or 0) >= 10.0 and (dd or -99) >= -30.0:
        headline = "GARP standout: solid uptrend without paying a bubble multiple."
    elif value >= 74 and (dy or 0) >= 6.0 and (dd or -99) >= -25.0:
        headline = "Cash-rich value play paying substantial dividend yield with disciplined risk."
    elif value >= 74 and (dy or 0) >= 6.0:
        headline = "High-yield value contender backed by strong earnings coverage."
    elif momentum >= 78 and risk >= 65 and (ret_1y or 0) >= 15.0:
        headline = "Clean institutional momentum leader with disciplined downside control."
    elif risk >= 72 and (ret_1y or 0) > 0 and (dd or -99) >= -22.0:
        headline = "Steady low-drawdown compounder suited for core portfolio stability."
    elif momentum >= 75 and (ret_1y or 0) >= 15.0:
        headline = "High-alpha trend leader outpacing KSE-100 across key windows."
    elif (alpha_1y or 0) > 3.0 and (dy or 0) >= 4.0:
        headline = "Resilient dividend-backed performer outpacing a soft KSE-100 tape."
    else:
        headline = "Well-rounded PSX contender with balanced multi-factor strength."

    return headline, reasons[:3], cautions[:2]


def compute_investment_picks(
    db_path: str | Path = DEFAULT_DB_PATH,
    *,
    strategy: str = "overall",
    sector: str = "",
    shariah_only: bool = False,
    kse100_only: bool = False,
    exclude_overbought: bool = False,
    min_market_cap: float = 0.0,
) -> dict[str, Any]:
    profile = STRATEGY_PROFILES.get(strategy, STRATEGY_PROFILES["overall"])
    strategy_id = profile["id"]

    market = load_latest_market_snapshot(db_path)
    instruments = load_instruments(db_path)

    if market.empty:
        return {
            "empty": True,
            "strategy": strategy_id,
            "strategies": list(STRATEGY_PROFILES.values()),
            "picks": [],
            "spotlight": {},
            "sector_leaders": [],
            "benchmarks": {},
            "screen_summary": {},
        }

    snap_date = _snapshot_local_date(market)
    today_dt = date.fromisoformat(snap_date) if snap_date else date.today()
    end_iso = today_dt.isoformat()
    start_iso = (today_dt - timedelta(days=430)).isoformat()

    board = market.copy()
    board["symbol"] = board["symbol"].astype(str).str.upper()
    if not instruments.empty:
        inst_clean = instruments[["symbol", "name", "sector", "is_etf", "is_debt", "is_gem"]].copy()
        inst_clean["symbol"] = inst_clean["symbol"].astype(str).str.upper()
        board = board.merge(inst_clean, on="symbol", how="left", suffixes=("", "_inst"))
    else:
        board["name"] = board["symbol"]
        board["sector"] = board.get("sector_name", "Unclassified")
        board["is_etf"] = 0
        board["is_debt"] = 0
        board["is_gem"] = 0

    board["name"] = board["name"].fillna(board["symbol"]).astype(str)
    if "sector_name" in board:
        board["sector_name"] = board["sector_name"].fillna(board["sector"]).fillna("Unclassified").astype(str)
    else:
        board["sector_name"] = board["sector"].fillna("Unclassified").astype(str)

    for col in ("price", "change_pct", "market_cap", "volume_avg_30d", "pe_ratio", "dividend_yield", "free_float"):
        if col in board:
            board[col] = pd.to_numeric(board[col], errors="coerce")
        else:
            board[col] = np.nan

    board["daily_turnover_30d"] = board["price"].fillna(0) * board["volume_avg_30d"].fillna(0)
    board["free_float_value"] = board["price"].fillna(0) * board["free_float"].fillna(0)

    total_snapshot = len(board)
    is_non_equity = (
        (board["is_debt"].fillna(0) == 1)
        | (board["is_etf"].fillna(0) == 1)
        | (board["is_gem"].fillna(0) == 1)
        | board["name"].astype(str).str.contains(_RIGHT_OR_PREF_RE, na=False)
    )
    is_nc = (
        board["badge"].fillna("").astype(str).str.upper().eq("NC")
        if "badge" in board
        else pd.Series(False, index=board.index)
    )
    is_penny_or_zero = board["price"].fillna(0) < 5.0

    median_cap = float(board["market_cap"].dropna().median() or 0)
    is_large_real_board = total_snapshot >= 100 and median_cap > 1e8
    cap_floor = max(min_market_cap, 500_000_000.0 if is_large_real_board else 0.0)
    vol_floor = 10_000.0 if is_large_real_board else 0.0
    turnover_floor = 250_000.0 if is_large_real_board else 0.0

    is_illiquid = (
        (board["market_cap"].fillna(0) < cap_floor)
        | (board["volume_avg_30d"].fillna(0) < vol_floor)
        | (board["daily_turnover_30d"].fillna(0) < turnover_floor)
    )

    eligible_mask = (~is_non_equity) & (~is_nc) & (~is_penny_or_zero) & (~is_illiquid)
    candidates = board[eligible_mask].copy()

    def _ymd(d: date) -> int:
        return d.year * 10000 + d.month * 100 + d.day

    snap_ns = _ymd(today_dt) if snap_date else None
    c1m_ns = _ymd(today_dt - timedelta(days=30))
    c3m_ns = _ymd(today_dt - timedelta(days=91))
    c6m_ns = _ymd(today_dt - timedelta(days=183))
    c1y_ns = _ymd(today_dt - timedelta(days=365))

    idx_hist = load_index_prices(["KSE100"], start_iso, end_iso, db_path=db_path)
    kse_1m = kse_3m = kse_6m = kse_1y = None
    if not idx_hist.empty:
        kse_sorted = idx_hist[idx_hist["symbol"].astype(str).str.upper() == "KSE100"].sort_values("date")
        if not kse_sorted.empty:
            k_dates = (
                kse_sorted["date"].dt.year * 10000
                + kse_sorted["date"].dt.month * 100
                + kse_sorted["date"].dt.day
            ).to_numpy(dtype=np.int64)
            k_closes = pd.to_numeric(kse_sorted["close"], errors="coerce").to_numpy(dtype=np.float64)
            kse_1m = _array_return_since(k_dates, k_closes, c1m_ns)
            kse_3m = _array_return_since(k_dates, k_closes, c3m_ns)
            kse_6m = _array_return_since(k_dates, k_closes, c6m_ns)
            kse_1y = _array_return_since(k_dates, k_closes, c1y_ns)

    candidate_symbols = candidates["symbol"].tolist()
    prices = load_prices(candidate_symbols, start_iso, end_iso, db_path=db_path)

    max_sessions = 0
    if not prices.empty:
        max_sessions = int(prices.groupby("symbol")["date"].count().max() or 0)
    min_required_sessions = 60 if max_sessions >= 120 else min(15, max(5, max_sessions // 2))

    snap_price_map = candidates.set_index("symbol")["price"].to_dict()
    metrics_rows: list[dict[str, Any]] = []
    excluded_corp_action = 0
    excluded_insufficient_history = 0

    if not prices.empty:
        prices = prices.sort_values(["symbol", "date"], kind="mergesort")
        prices["close"] = pd.to_numeric(prices["close"], errors="coerce")
        prices = prices[prices["close"].notna() & (prices["close"] > 0)].copy()
        prices["date_ymd"] = (
            prices["date"].dt.year * 10000
            + prices["date"].dt.month * 100
            + prices["date"].dt.day
        )
        prices["ym_int"] = prices["date"].dt.year * 12 + prices["date"].dt.month
        if "high" in prices:
            h_num = pd.to_numeric(prices["high"], errors="coerce")
            prices["high"] = np.maximum(np.where(h_num > 0, h_num, prices["close"]), prices["close"])
        else:
            prices["high"] = prices["close"]
        if "low" in prices:
            l_num = pd.to_numeric(prices["low"], errors="coerce")
            prices["low"] = np.minimum(np.where(l_num > 0, l_num, prices["close"]), prices["close"])
        else:
            prices["low"] = prices["close"]
        prices["volume"] = pd.to_numeric(prices.get("volume"), errors="coerce").fillna(0.0)

        sym_arr = prices["symbol"].astype(str).to_numpy()
        date_ns_arr = prices["date_ymd"].to_numpy(dtype=np.int64)
        ym_arr = prices["ym_int"].to_numpy()
        close_arr = prices["close"].to_numpy(dtype=np.float64)
        high_arr = prices["high"].to_numpy(dtype=np.float64)
        low_arr = prices["low"].to_numpy(dtype=np.float64)
        vol_arr = prices["volume"].to_numpy(dtype=np.float64)

        _, starts, counts = np.unique(sym_arr, return_index=True, return_counts=True)
        sym_slices = {str(sym_arr[s]): (int(s), int(s + c)) for s, c in zip(starts, counts)}
    else:
        sym_slices = {}

    for sym in candidate_symbols:
        bounds = sym_slices.get(sym)
        if bounds is None:
            excluded_insufficient_history += 1
            continue
        lo, hi = bounds
        n = hi - lo
        if n < min_required_sessions:
            excluded_insufficient_history += 1
            continue

        d_ns = date_ns_arr[lo:hi]
        yms = ym_arr[lo:hi]
        c = close_arr[lo:hi]
        h = high_arr[lo:hi]
        l_ = low_arr[lo:hi]
        v = vol_arr[lo:hi]

        rets = np.diff(c) / c[:-1]
        max_jump = float(np.max(np.abs(rets))) if len(rets) > 0 else 0.0
        if max_jump > _CORP_ACTION_JUMP_THRESHOLD:
            excluded_corp_action += 1
            continue

        live_p = _finite(snap_price_map.get(sym))
        r_1m = _array_return_since(d_ns, c, c1m_ns, live_price=live_p, snap_date_ns=snap_ns)
        r_3m = _array_return_since(d_ns, c, c3m_ns, live_price=live_p, snap_date_ns=snap_ns)
        r_6m = _array_return_since(d_ns, c, c6m_ns, live_price=live_p, snap_date_ns=snap_ns)
        r_1y = _array_return_since(d_ns, c, c1y_ns, live_price=live_p, snap_date_ns=snap_ns)

        span_ret = (float(c[-1]) / float(c[0]) - 1.0) * 100.0 if c[0] > 0 else 0.0
        effective_1y = r_1y if r_1y is not None else span_ret

        clean_rets = rets[np.abs(rets) <= 0.50]
        vol_source = clean_rets if len(clean_rets) > 2 else rets
        vol_1y = float(np.std(vol_source, ddof=1) * math.sqrt(252) * 100.0) if len(vol_source) > 1 else None
        neg_rets = vol_source[vol_source < 0.0]
        downside_vol = float(np.std(neg_rets, ddof=1) * math.sqrt(252) * 100.0) if len(neg_rets) > 2 else vol_1y

        sharpe_like = (effective_1y / max(vol_1y, 5.0)) if vol_1y is not None else None
        sortino_like = (effective_1y / max(downside_vol, 5.0)) if downside_vol is not None else sharpe_like

        tail_start = max(0, n - 252)
        c252 = c[tail_start:]
        peaks = np.maximum.accumulate(c252)
        max_dd_1y = float(np.min((c252 / peaks - 1.0) * 100.0))

        high_252 = float(np.max(h[tail_start:]))
        low_252 = float(np.min(l_[tail_start:]))
        ref_price = live_p if (live_p and live_p > 0.0) else float(c[-1])
        dist_high = ((ref_price / high_252) - 1.0) * 100.0 if high_252 > 0 else None
        dist_low = ((ref_price / low_252) - 1.0) * 100.0 if low_252 > 0 else None

        # Monthly win-rate consistency (last value per month)
        month_end_mask = np.empty(n, dtype=bool)
        month_end_mask[:-1] = yms[:-1] != yms[1:]
        month_end_mask[-1] = True
        m_closes = c[month_end_mask][-13:]
        if len(m_closes) >= 3:
            m_rets = np.diff(m_closes) / m_closes[:-1]
            pos_months_ratio: float | None = float(np.mean(m_rets > 0.0))
        else:
            pos_months_ratio = None

        vol20 = float(np.mean(v[-20:])) if n >= 20 else float(np.mean(v))
        vol60 = float(np.mean(v[-60:])) if n >= 40 else vol20
        vol_trend = (vol20 / vol60) if vol60 > 0 else None

        sma_20 = float(np.mean(c[-min(n, 20):]))
        sma_50 = float(np.mean(c[-min(n, 50):]))
        sma_200 = float(np.mean(c[-min(n, 200):]))
        rsi_14 = _wilder_rsi_last(c, 14)

        ema12 = _ema_series(c, 12)
        ema26 = _ema_series(c, 26)
        macd_line = ema12 - ema26
        macd_sig_line = _ema_series(macd_line, 9)

        last_ymd = int(d_ns[-1])
        last_bar_iso = f"{last_ymd // 10000:04d}-{(last_ymd // 100) % 100:02d}-{last_ymd % 100:02d}"

        metrics_rows.append(
            {
                "symbol": sym,
                "sessions": int(n),
                "latest_bar_date": last_bar_iso,
                "ret_1m_pct": r_1m,
                "ret_3m_pct": r_3m,
                "ret_6m_pct": r_6m,
                "ret_1y_pct": effective_1y,
                "alpha_3m_pct": (r_3m - kse_3m) if (r_3m is not None and kse_3m is not None) else None,
                "alpha_1y_pct": (effective_1y - kse_1y) if (effective_1y is not None and kse_1y is not None) else None,
                "volatility_1y_pct": vol_1y,
                "sharpe_like": sharpe_like,
                "sortino_like": sortino_like,
                "max_drawdown_1y_pct": max_dd_1y,
                "positive_months_ratio": pos_months_ratio,
                "volume_trend_ratio": vol_trend,
                "52w_high": high_252,
                "52w_low": low_252,
                "distance_from_high_pct": dist_high,
                "distance_from_low_pct": dist_low,
                "rsi_14": rsi_14,
                "sma_20": sma_20,
                "sma_50": sma_50,
                "sma_200": sma_200,
                "macd": float(macd_line[-1]),
                "macd_signal": float(macd_sig_line[-1]),
            }
        )

    if not metrics_rows:
        return {
            "empty": True,
            "strategy": strategy_id,
            "strategies": list(STRATEGY_PROFILES.values()),
            "picks": [],
            "spotlight": {},
            "sector_leaders": [],
            "benchmarks": {},
            "screen_summary": {
                "total_snapshot": total_snapshot,
                "excluded_non_equity": int(is_non_equity.sum()),
                "excluded_non_compliant": int(is_nc.sum()),
                "excluded_penny_or_illiquid": int((is_penny_or_zero | is_illiquid).sum()),
                "excluded_insufficient_history": excluded_insufficient_history,
                "excluded_corp_action": excluded_corp_action,
                "qualified_count": 0,
            },
        }

    metrics_df = pd.DataFrame(metrics_rows)
    df = candidates.merge(metrics_df, on="symbol", how="inner")

    tags_list = [_index_tags(v) for v in df.get("listed_in", pd.Series("", index=df.index))]
    df["index_tags"] = [sorted(t) for t in tags_list]
    df["is_kse100"] = ["KSE100" in t for t in tags_list]
    df["is_shariah"] = [bool(t & {"KMI30", "KMIALLSHR", "MII30"}) for t in tags_list]

    # --- Pillar 1: Momentum & Alpha (0-100) ---
    r1y_score = _pct_rank_series(df["ret_1y_pct"], higher_is_better=True, missing_fill=40.0)
    r6m_score = _pct_rank_series(df["ret_6m_pct"], higher_is_better=True, missing_fill=40.0)
    r3m_score = _pct_rank_series(df["ret_3m_pct"], higher_is_better=True, missing_fill=40.0)
    pm_score = _pct_rank_series(df["positive_months_ratio"], higher_is_better=True, missing_fill=45.0)
    mom = 0.35 * r1y_score + 0.30 * r6m_score + 0.20 * r3m_score + 0.15 * pm_score
    all_pos = (
        (pd.to_numeric(df["ret_1m_pct"], errors="coerce").fillna(-1) > 0)
        & (pd.to_numeric(df["ret_3m_pct"], errors="coerce").fillna(-1) > 0)
        & (pd.to_numeric(df["ret_1y_pct"], errors="coerce").fillna(-1) > 0)
    )
    mom = (mom + np.where(all_pos, 4.0, 0.0)).clip(0.0, 100.0)
    downtrend_cap = (
        (pd.to_numeric(df["ret_1y_pct"], errors="coerce").fillna(0) <= 0)
        & (pd.to_numeric(df["ret_6m_pct"], errors="coerce").fillna(0) <= 0)
    )
    mom = np.where(downtrend_cap, np.minimum(mom, 45.0), mom)
    df["momentum_score"] = np.round(mom, 1)

    # --- Pillar 2: Risk-Adjusted Quality (0-100) ---
    sharpe_s = _pct_rank_series(df["sharpe_like"], higher_is_better=True, missing_fill=40.0)
    sortino_s = _pct_rank_series(df["sortino_like"], higher_is_better=True, missing_fill=40.0)
    dd_s = _pct_rank_series(df["max_drawdown_1y_pct"], higher_is_better=True, missing_fill=40.0)
    vol_s = _pct_rank_series(df["volatility_1y_pct"], higher_is_better=False, missing_fill=45.0)
    df["risk_score"] = np.round((0.40 * sharpe_s + 0.25 * sortino_s + 0.20 * dd_s + 0.15 * vol_s).clip(0.0, 100.0), 1)

    # --- Pillar 3: Valuation & Shareholder Income (0-100) ---
    pe_raw = pd.to_numeric(df["pe_ratio"], errors="coerce")
    valid_pe = pe_raw.notna() & (pe_raw > 0) & (pe_raw <= 100.0)
    eff_ey = pd.Series(np.nan, index=df.index, dtype=float)
    eff_ey.loc[valid_pe] = 100.0 / pe_raw.loc[valid_pe].clip(lower=3.0)
    pe_score = _pct_rank_series(eff_ey, higher_is_better=True, missing_fill=25.0)
    pe_score = np.where(pe_raw.notna() & (pe_raw <= 0), 18.0, pe_score)

    dy_raw = pd.to_numeric(df["dividend_yield"], errors="coerce").fillna(0.0).clip(lower=0.0, upper=25.0)
    pos_dy = dy_raw.where(dy_raw > 0, np.nan)
    dy_rank = _pct_rank_series(pos_dy, higher_is_better=True, missing_fill=20.0)
    dy_score = np.where(dy_raw > 0, 42.0 + 0.58 * dy_rank, 18.0)

    val_inc = 0.50 * pe_score + 0.50 * dy_score + np.where(valid_pe & (dy_raw >= 3.0), 5.0, 0.0)
    df["value_income_score"] = np.round(np.clip(val_inc, 0.0, 100.0), 1)

    # --- Pillar 4: Scale & Institutional Liquidity (0-100) ---
    turn_s = _pct_rank_series(np.log1p(df["daily_turnover_30d"].clip(lower=0)), higher_is_better=True, missing_fill=30.0)
    cap_s = _pct_rank_series(np.log1p(df["market_cap"].clip(lower=0)), higher_is_better=True, missing_fill=30.0)
    ff_s = _pct_rank_series(np.log1p(df["free_float_value"].clip(lower=0)), higher_is_better=True, missing_fill=35.0)
    tier_bonus = np.array(
        [
            100.0 if "KSE30" in t else (85.0 if "KSE100" in t else (78.0 if "KMI30" in t else (50.0 if "ALLSHR" in t else 25.0)))
            for t in tags_list
        ],
        dtype=float,
    )
    df["liquidity_scale_score"] = np.round((0.40 * turn_s + 0.35 * cap_s + 0.15 * ff_s + 0.10 * tier_bonus).clip(0.0, 100.0), 1)

    # --- Pillar 5: Trend & Entry Timing (0-100) ---
    df["trend_score"] = np.round([_trend_component_score(row) for _, row in df.iterrows()], 1)

    def _compute_composite(frame: pd.DataFrame, prof_id: str) -> np.ndarray:
        w = STRATEGY_PROFILES[prof_id]["weights"]
        raw = (
            w["momentum"] * frame["momentum_score"].to_numpy()
            + w["risk_adjusted"] * frame["risk_score"].to_numpy()
            + w["value_income"] * frame["value_income_score"].to_numpy()
            + w["liquidity_scale"] * frame["liquidity_scale_score"].to_numpy()
            + w["trend"] * frame["trend_score"].to_numpy()
        )
        if prof_id == "income_value":
            no_div = pd.to_numeric(frame["dividend_yield"], errors="coerce").fillna(0.0) <= 0.0
            raw = raw - np.where(no_div, 8.0, 0.0)
        deep_dd = pd.to_numeric(frame["max_drawdown_1y_pct"], errors="coerce").fillna(0.0) < -35.0
        raw = raw - np.where(deep_dd, 4.0, 0.0)
        falling_knife = pd.to_numeric(frame["rsi_14"], errors="coerce").fillna(50.0) < 30.0
        raw = raw - np.where(falling_knife, 5.0, 0.0)
        if prof_id in {"overall", "momentum"}:
            below_200 = (
                (pd.to_numeric(frame["ret_1y_pct"], errors="coerce").fillna(0.0) < 0.0)
                & (frame["price"].fillna(0.0) < pd.to_numeric(frame["sma_200"], errors="coerce").fillna(0.0))
            )
            raw = raw - np.where(below_200, 6.0, 0.0)
        return np.round(np.clip(raw, 0.0, 100.0), 1)

    for pid in STRATEGY_PROFILES:
        df[f"_score_{pid}"] = _compute_composite(df, pid)

    df["conviction_score"] = df[f"_score_{strategy_id}"]

    filtered = df.copy()
    has_kse100_tags = bool(filtered["is_kse100"].any())
    if (strategy_id == "bluechip" or kse100_only) and has_kse100_tags:
        filtered = filtered[filtered["is_kse100"]]
    if shariah_only and bool(filtered["is_shariah"].any()):
        filtered = filtered[filtered["is_shariah"]]
    if sector and sector != "All sectors":
        filtered = filtered[filtered["sector_name"] == sector]
    if exclude_overbought:
        filtered = filtered[filtered["rsi_14"].isna() | (filtered["rsi_14"] <= 72.0)]

    filtered = filtered.sort_values(
        ["conviction_score", "risk_score", "ret_1y_pct"],
        ascending=[False, False, False],
    ).reset_index(drop=True)
    filtered["rank"] = np.arange(1, len(filtered) + 1)

    sector_df = (
        df.groupby("sector_name", as_index=False)
        .agg(
            stocks=("symbol", "count"),
            avg_conviction=("conviction_score", "mean"),
            top_conviction=("conviction_score", "max"),
            avg_ret_1y=("ret_1y_pct", "mean"),
            avg_ret_3m=("ret_3m_pct", "mean"),
            avg_div_yield=(
                "dividend_yield",
                lambda s: pd.to_numeric(s, errors="coerce").dropna().mean()
                if pd.to_numeric(s, errors="coerce").notna().any()
                else np.nan,
            ),
        )
        .sort_values(["avg_conviction", "avg_ret_1y"], ascending=[False, False])
    )
    sector_leaders = [
        {
            "sector": r["sector_name"],
            "stocks": int(r["stocks"]),
            "avg_conviction": _round_or_none(r["avg_conviction"], 1),
            "top_conviction": _round_or_none(r["top_conviction"], 1),
            "avg_ret_1y_pct": _round_or_none(r["avg_ret_1y"], 2),
            "avg_ret_3m_pct": _round_or_none(r["avg_ret_3m"], 2),
            "avg_div_yield_pct": _round_or_none(r["avg_div_yield"], 2),
        }
        for r in sector_df.to_dict("records")
    ]

    picks: list[dict[str, Any]] = []
    for raw_row in filtered.to_dict("records"):
        headline, reasons, cautions = _build_opinionated_rationale(raw_row)
        score = float(raw_row["conviction_score"])
        picks.append(
            {
                "rank": int(raw_row["rank"]),
                "symbol": raw_row["symbol"],
                "name": raw_row["name"],
                "sector_name": raw_row["sector_name"],
                "price": _round_or_none(raw_row.get("price"), 2),
                "change_pct": _round_or_none(raw_row.get("change_pct"), 2),
                "conviction_score": round(score, 1),
                "verdict": _tier_for_score(score),
                "momentum_score": _round_or_none(raw_row.get("momentum_score"), 1),
                "risk_score": _round_or_none(raw_row.get("risk_score"), 1),
                "value_income_score": _round_or_none(raw_row.get("value_income_score"), 1),
                "liquidity_scale_score": _round_or_none(raw_row.get("liquidity_scale_score"), 1),
                "trend_score": _round_or_none(raw_row.get("trend_score"), 1),
                "ret_1m_pct": _round_or_none(raw_row.get("ret_1m_pct"), 2),
                "ret_3m_pct": _round_or_none(raw_row.get("ret_3m_pct"), 2),
                "ret_6m_pct": _round_or_none(raw_row.get("ret_6m_pct"), 2),
                "ret_1y_pct": _round_or_none(raw_row.get("ret_1y_pct"), 2),
                "alpha_1y_pct": _round_or_none(raw_row.get("alpha_1y_pct"), 2),
                "volatility_1y_pct": _round_or_none(raw_row.get("volatility_1y_pct"), 2),
                "sharpe_like": _round_or_none(raw_row.get("sharpe_like"), 2),
                "max_drawdown_1y_pct": _round_or_none(raw_row.get("max_drawdown_1y_pct"), 2),
                "positive_months_pct": _round_or_none((_finite(raw_row.get("positive_months_ratio")) or 0.0) * 100.0, 0)
                if raw_row.get("positive_months_ratio") is not None
                else None,
                "pe_ratio": _round_or_none(raw_row.get("pe_ratio"), 2),
                "dividend_yield": _round_or_none(raw_row.get("dividend_yield"), 2),
                "market_cap": _round_or_none(raw_row.get("market_cap"), 0),
                "volume_avg_30d": _round_or_none(raw_row.get("volume_avg_30d"), 0),
                "daily_turnover_30d": _round_or_none(raw_row.get("daily_turnover_30d"), 0),
                "rsi_14": _round_or_none(raw_row.get("rsi_14"), 1),
                "distance_from_high_pct": _round_or_none(raw_row.get("distance_from_high_pct"), 2),
                "sma_50": _round_or_none(raw_row.get("sma_50"), 2),
                "sma_200": _round_or_none(raw_row.get("sma_200"), 2),
                "is_kse100": bool(raw_row.get("is_kse100")),
                "is_shariah": bool(raw_row.get("is_shariah")),
                "index_tags": [t for t in (raw_row.get("index_tags") or []) if t in {"KSE100", "KSE30", "KMI30", "PSXDIV20", "MII30"}],
                "headline": headline,
                "reasons": reasons,
                "cautions": cautions,
            }
        )

    spotlight: dict[str, list[dict[str, Any]]] = {}
    if not filtered.empty:
        pick_by_sym = {p["symbol"]: p for p in picks}
        for bucket_id in ("overall", "compounders", "income_value", "momentum"):
            top_syms = (
                filtered.sort_values([f"_score_{bucket_id}", "ret_1y_pct"], ascending=[False, False])
                .head(3)["symbol"]
                .tolist()
            )
            spotlight[bucket_id] = [
                {
                    **pick_by_sym[s],
                    "bucket_score": float(filtered.loc[filtered["symbol"] == s, f"_score_{bucket_id}"].iloc[0]),
                }
                for s in top_syms
                if s in pick_by_sym
            ]

    available_sectors = sorted(df["sector_name"].dropna().unique().tolist())

    return {
        "empty": False,
        "as_of_date": end_iso,
        "strategy": strategy_id,
        "active_profile": profile,
        "strategies": list(STRATEGY_PROFILES.values()),
        "available_sectors": available_sectors,
        "benchmarks": {
            "KSE100": {
                "ret_1m_pct": _round_or_none(kse_1m, 2),
                "ret_3m_pct": _round_or_none(kse_3m, 2),
                "ret_6m_pct": _round_or_none(kse_6m, 2),
                "ret_1y_pct": _round_or_none(kse_1y, 2),
            }
        },
        "screen_summary": {
            "total_snapshot": total_snapshot,
            "excluded_non_equity": int(is_non_equity.sum()),
            "excluded_non_compliant": int(is_nc.sum()),
            "excluded_penny_or_illiquid": int((is_penny_or_zero | is_illiquid).sum()),
            "excluded_insufficient_history": excluded_insufficient_history,
            "excluded_corp_action": excluded_corp_action,
            "qualified_count": len(df),
            "filtered_count": len(picks),
            "high_conviction_count": sum(1 for p in picks if p["verdict"] == "High Conviction"),
            "accumulate_count": sum(1 for p in picks if p["verdict"] == "Accumulate"),
        },
        "spotlight": spotlight,
        "sector_leaders": sector_leaders,
        "picks": picks,
        "methodology_note": (
            "100% deterministic multi-factor quantitative model (no AI/LLM). Excludes Non-Compliant (NC), "
            "debt/ETF/GEM/rights issues, sub-PKR 5 penny counters, illiquid stocks (<10k avg vol or <PKR 250k daily turnover), "
            "and unadjusted >40% single-day corporate-action spikes. Quantitative ranking for research — not financial advice."
        ),
    }
