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
    connect,
    load_index_prices,
    load_instruments,
    load_latest_market_snapshot,
    load_prices,
)
from pakistan_stock.fundamentals import compute_fundamental_metrics
from pakistan_stock.red_flags import ensure_red_flag_tables, list_red_flag_rules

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


def _sector_pct_rank_series(
    values: pd.Series,
    sectors: pd.Series,
    *,
    higher_is_better: bool = True,
    missing_fill: float = 45.0,
) -> np.ndarray:
    """Blend 50% sector-relative percentile rank with 50% market-wide rank (fixes bank P/E skew)."""
    global_rank = _pct_rank_series(values, higher_is_better=higher_is_better, missing_fill=missing_fill)
    num = pd.to_numeric(values, errors="coerce")
    out = global_rank.copy()
    for _, idxs in sectors.groupby(sectors).groups.items():
        sub = num.loc[idxs]
        if sub.notna().sum() < 3:
            continue
        sec_r = sub.rank(pct=True, ascending=higher_is_better) * 100.0
        for i in idxs:
            pos = values.index.get_loc(i)
            val = sec_r.loc[i]
            if pd.notna(val):
                out[pos] = 0.50 * float(val) + 0.50 * float(global_rank[pos])
    return np.clip(out, 0.0, 100.0)


def _bulk_load_psx_overlays(
    db_path: str | Path, symbols: list[str]
) -> tuple[dict[str, list[dict[str, Any]]], dict[str, dict[str, Any]], dict[str, list[dict[str, Any]]], dict[str, dict[str, Any]]]:
    """Bulk-load approved split/bonus actions, red-flag rules, announcements, and latest fundamentals."""
    split_map: dict[str, list[dict[str, Any]]] = {}
    ann_map: dict[str, list[dict[str, Any]]] = {}
    fund_map: dict[str, dict[str, Any]] = {}
    rules_map: dict[str, dict[str, Any]] = {}

    try:
        ensure_red_flag_tables(db_path)
        rules_map = {r["flag_key"]: r for r in list_red_flag_rules(db_path)}
    except Exception:
        rules_map = {}

    with connect(db_path) as conn:
        tables = {
            str(r[0])
            for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        }
        if "corporate_actions" in tables:
            ca_rows = conn.execute(
                """
                SELECT UPPER(symbol) AS symbol, ex_date, action_type, ratio_from, ratio_to
                FROM corporate_actions
                WHERE action_type IN ('SPLIT', 'BONUS')
                  AND status IN ('approved', 'applied')
                ORDER BY ex_date ASC, id ASC
                """
            ).fetchall()
            for r in ca_rows:
                split_map.setdefault(str(r["symbol"]), []).append(dict(r))

        if "announcements" in tables:
            ann_rows = conn.execute(
                """
                SELECT UPPER(symbol) AS symbol, category, title, published_date
                FROM announcements
                ORDER BY published_date DESC, id DESC
                """
            ).fetchall()
            for r in ann_rows:
                lst = ann_map.setdefault(str(r["symbol"]), [])
                if len(lst) < 25:
                    lst.append(dict(r))

        if "financial_statements" in tables:
            fin_syms = {
                str(r[0])
                for r in conn.execute("SELECT DISTINCT UPPER(symbol) FROM financial_statements").fetchall()
            }
            target_syms = fin_syms.intersection({s.upper() for s in symbols})
            for sym in target_syms:
                try:
                    m = compute_fundamental_metrics(sym, db_path=db_path)
                    if m.get("has_data"):
                        fund_map[sym] = m
                except Exception:
                    continue

    return split_map, rules_map, ann_map, fund_map


def _classify_entry_setup(row: dict[str, Any]) -> dict[str, Any]:
    """Deterministic PSX entry setup classifier + actionable reference levels."""
    price = _finite(row.get("price"))
    sma20 = _finite(row.get("sma_20"))
    sma50 = _finite(row.get("sma_50"))
    sma200 = _finite(row.get("sma_200"))
    rsi = _finite(row.get("rsi_14"))
    dist_high = _finite(row.get("distance_from_high_pct"))
    high_52w = _finite(row.get("52w_high"))
    atr14 = _finite(row.get("atr_14"))
    swing_low = _finite(row.get("swing_low_20d"))
    ud_vol = _finite(row.get("up_down_vol_ratio_20d"))
    vol_trend = _finite(row.get("volume_trend_ratio"))
    val_score = _finite(row.get("value_income_score")) or 50.0

    dist_sma20_pct = ((price / sma20) - 1.0) * 100.0 if (price and sma20 and sma20 > 0) else None
    dist_sma50_pct = ((price / sma50) - 1.0) * 100.0 if (price and sma50 and sma50 > 0) else None

    uptrend = bool(price and sma50 and sma200 and price > sma50 and sma50 >= sma200 * 0.98)
    setup = "Constructive"
    if (rsi is not None and rsi >= 72.0) or (dist_sma20_pct is not None and dist_sma20_pct > 8.5):
        setup = "Extended / Wait"
    elif (
        uptrend
        and (rsi is not None and 38.0 <= rsi <= 62.0)
        and (
            (dist_sma20_pct is not None and -3.0 <= dist_sma20_pct <= 4.5)
            or (dist_sma50_pct is not None and -2.5 <= dist_sma50_pct <= 4.5)
        )
    ):
        setup = "Pullback to Support"
    elif (
        price
        and sma20
        and sma50
        and price >= sma20 >= sma50 * 0.98
        and dist_high is not None
        and dist_high >= -10.0
        and (rsi is None or 50.0 <= rsi < 72.0)
        and ((ud_vol is not None and ud_vol >= 1.20) or (vol_trend is not None and vol_trend >= 1.15))
    ):
        setup = "Base Breakout"
    elif val_score >= 65.0 and price and sma200 and price >= sma200 * 0.96 and (rsi is not None and rsi <= 48.0):
        setup = "Value Rebound"
    elif (price and sma200 and price < sma200 * 0.95) or (rsi is not None and rsi < 34.0):
        setup = "Weak / Below Trend"

    entry_low = entry_high = stop_ref = target_ref = rr = None
    if price and price > 0:
        anchor = sma20 if (sma20 and sma20 > 0 and sma20 < price) else price * 0.97
        if setup == "Extended / Wait" and sma20 and sma20 > 0:
            entry_low = round(sma20 * 0.99, 2)
            entry_high = round(sma20 * 1.02, 2)
        else:
            entry_low = round(min(price, anchor * 0.99), 2)
            entry_high = round(price * 1.015, 2)

        atr_stop = (price - 2.0 * atr14) if (atr14 and atr14 > 0) else (price * 0.92)
        candidates_stop = [x for x in (swing_low, atr_stop) if x is not None and 0 < x < price * 0.985]
        stop_ref = round(max(candidates_stop) if candidates_stop else price * 0.92, 2)

        target_ref = round(max(high_52w or 0.0, price * 1.15), 2)
        risk = price - stop_ref
        reward = target_ref - price
        if risk > 0 and reward > 0:
            rr = round(reward / risk, 2)

    return {
        "entry_setup": setup,
        "entry_zone_low": entry_low,
        "entry_zone_high": entry_high,
        "stop_loss_ref": stop_ref,
        "target_ref": target_ref,
        "reward_to_risk": rr,
    }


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
    if turnover is not None and turnover < 3_000_000:
        cautions.append("Moderate daily turnover — use limit orders rather than market sweeps.")

    fund_cc = _finite(row.get("cash_conversion_pct"))
    fund_roe = _finite(row.get("roe_pct"))
    if fund_roe is not None and fund_roe >= 18.0:
        reasons.append(f"Strong business quality: {fund_roe:.1f}% ROE from saved filings.")
    if fund_cc is not None and not row.get("is_financial_firm"):
        if fund_cc >= 80.0:
            reasons.append(f"Clean cash conversion ({fund_cc:.0f}% OCF/Net Profit — low circular-debt risk).")
        elif fund_cc < 45.0:
            cautions.insert(0, f"Low cash conversion ({fund_cc:.0f}% OCF/Net Profit) — watch receivables/circular-debt drag.")

    ud_vol = _finite(row.get("up_down_vol_ratio_20d"))
    if ud_vol is not None and ud_vol >= 1.35 and len(reasons) < 3:
        reasons.append(f"Institutional accumulation: 20D up/down volume ratio at {ud_vol:.2f}x.")

    for rf in (row.get("red_flags") or []):
        cautions.insert(0, f"Red flag ({rf.get('label')}): {rf.get('evidence')}")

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
    split_map, rules_map, ann_map, fund_map = _bulk_load_psx_overlays(db_path, candidate_symbols)

    max_sessions = 0
    if not prices.empty:
        max_sessions = int(prices.groupby("symbol")["date"].count().max() or 0)
    min_required_sessions = 60 if max_sessions >= 120 else min(15, max(5, max_sessions // 2))

    snap_price_map = candidates.set_index("symbol")["price"].to_dict()
    snap_ff_map = candidates.set_index("symbol")["free_float"].to_dict()
    metrics_rows: list[dict[str, Any]] = []
    excluded_corp_action = 0
    excluded_insufficient_history = 0
    excluded_red_flags = 0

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
        c = close_arr[lo:hi].copy()
        h = high_arr[lo:hi].copy()
        l_ = low_arr[lo:hi].copy()
        v = vol_arr[lo:hi].copy()

        # Apply approved/applied split & bonus adjustments backward so real compounders are NOT dropped
        ca_events = split_map.get(sym)
        is_adjusted = False
        if ca_events:
            for ev in ca_events:
                ex_str = str(ev.get("ex_date") or "").replace("-", "")
                if len(ex_str) != 8 or not ex_str.isdigit():
                    continue
                ex_ymd = int(ex_str)
                r_from = float(ev.get("ratio_from") or 1.0)
                r_to = float(ev.get("ratio_to") or 1.0)
                factor = (r_to / r_from) if r_from > 0 else 1.0
                if factor <= 0 or abs(factor - 1.0) < 1e-12:
                    continue
                mask = d_ns < ex_ymd
                if np.any(mask):
                    c[mask] = c[mask] / factor
                    h[mask] = h[mask] / factor
                    l_[mask] = l_[mask] / factor
                    v[mask] = v[mask] * factor
                    is_adjusted = True

        rets = np.diff(c) / c[:-1]
        max_jump = float(np.max(np.abs(rets))) if len(rets) > 0 else 0.0
        if max_jump > _CORP_ACTION_JUMP_THRESHOLD:
            excluded_corp_action += 1
            continue

        # PSX Red-Flag evaluation (bulk, deterministic)
        sym_flags: list[dict[str, Any]] = []
        sym_excluded = False

        def _check_flag(key: str, cond: bool, evidence: str, val: Any) -> None:
            nonlocal sym_excluded
            rule = rules_map.get(key)
            if not cond or not rule or rule.get("action") == "off":
                return
            action = str(rule.get("action") or "warn")
            if action == "exclude":
                sym_excluded = True
            sym_flags.append({"flag_key": key, "label": rule.get("label", key), "action": action, "value": val, "evidence": evidence})

        # 1) Upper-lock count in last 20 sessions (PSX Reg 19.3: 10% cap, check >=7.2% matching red_flags.py)
        tail_rets = rets[-20:] if len(rets) >= 1 else np.array([], dtype=np.float64)
        upper_locks_20d = int(np.sum(tail_rets >= 0.072))
        ul_rule = rules_map.get("repeated_upper_locks")
        if ul_rule:
            _check_flag(
                "repeated_upper_locks",
                upper_locks_20d >= int(ul_rule["threshold"]),
                f"{upper_locks_20d} sessions >= +7.2% in last 20 trading days.",
                upper_locks_20d,
            )

        # 2) Low free float (PSX operator-trap guard)
        ff_val = _finite(snap_ff_map.get(sym))
        ff_rule = rules_map.get("low_free_float")
        if ff_rule and ff_val is not None and is_large_real_board:
            _check_flag(
                "low_free_float",
                ff_val < float(ff_rule["threshold"]),
                f"Free float {ff_val:,.0f} shares < {float(ff_rule['threshold']):,.0f}.",
                ff_val,
            )

        # 3) Announcement-based flags (insider selling, auditor qualification, unusual movement)
        insider_buys = 0
        insider_sells = 0
        for ann in ann_map.get(sym, []):
            tlow = str(ann.get("title") or "").lower()
            cat = str(ann.get("category") or "").lower()
            if cat == "insider_trade" or "insider" in tlow or "director" in tlow or "5.6.4" in tlow:
                if any(k in tlow for k in ("sell", "sold", "disposal", "sale")):
                    insider_sells += 1
                elif any(k in tlow for k in ("buy", "bought", "purchase", "acquired")):
                    insider_buys += 1
            if any(k in tlow for k in ("qualified opinion", "adverse opinion", "disclaimer of opinion", "going concern")):
                _check_flag("auditor_qualification", True, f"Filing ({ann.get('published_date')}): {ann.get('title')}", ann.get("published_date"))
            if "unusual movement" in tlow or "price/volume movement" in tlow:
                _check_flag("unusual_movement", True, f"PSX notice ({ann.get('published_date')}): {ann.get('title')}", ann.get("published_date"))
        ins_rule = rules_map.get("insider_selling")
        if ins_rule and insider_sells >= int(ins_rule["threshold"]):
            _check_flag("insider_selling", True, f"{insider_sells} insider sell disclosure(s) on record.", insider_sells)

        # 4) Fundamentals quality & fundamental red flags (when filings exist)
        f_info = fund_map.get(sym)
        roe_pct = cash_conv_pct = debt_to_eq = fund_quality_score = None
        is_fin_firm = False
        if f_info and f_info.get("has_data"):
            fm = f_info.get("metrics") or {}
            is_fin_firm = bool(f_info.get("is_financial_firm"))
            roe_pct = _finite(fm.get("roe_pct"))
            cash_conv_pct = _finite(fm.get("cash_conversion_pct"))
            debt_to_eq = _finite(fm.get("leverage_debt_to_equity"))
            pb_val = _finite(fm.get("pb_ratio"))
            cons_years = int(fm.get("profitable_years_count") or 0)
            loss_years = int(fm.get("loss_years_count") or 0)

            rl_rule = rules_map.get("repeated_losses")
            if rl_rule and loss_years >= int(rl_rule["threshold"]):
                _check_flag("repeated_losses", True, f"{loss_years} loss-making periods in saved filings.", loss_years)
            pb_rule = rules_map.get("extreme_pb")
            if pb_rule and pb_val is not None and pb_val > float(pb_rule["threshold"]):
                _check_flag("extreme_pb", True, f"P/B {pb_val:.2f}x > {float(pb_rule['threshold']):.1f}x.", pb_val)

            # Compute deterministic Fundamental Quality score (0-100) only from real filed numbers
            fq_parts: list[float] = []
            if roe_pct is not None:
                fq_parts.append(float(np.clip(35.0 + roe_pct * 2.5, 0.0, 100.0)))
            if not is_fin_firm and cash_conv_pct is not None:
                # Circular debt reality check: OCF / Net Profit
                fq_parts.append(float(np.clip(cash_conv_pct * 0.9, 0.0, 100.0)))
            if not is_fin_firm and debt_to_eq is not None:
                fq_parts.append(float(np.clip(95.0 - debt_to_eq * 30.0, 10.0, 100.0)))
            if cons_years + loss_years > 0:
                fq_parts.append(100.0 * (cons_years / (cons_years + loss_years)))
            if fq_parts:
                fund_quality_score = round(sum(fq_parts) / len(fq_parts), 1)

        if sym_excluded:
            excluded_red_flags += 1
            continue

        live_p = _finite(snap_price_map.get(sym))
        r_1m = _array_return_since(d_ns, c, c1m_ns, live_price=live_p, snap_date_ns=snap_ns)
        r_3m = _array_return_since(d_ns, c, c3m_ns, live_price=live_p, snap_date_ns=snap_ns)
        r_6m = _array_return_since(d_ns, c, c6m_ns, live_price=live_p, snap_date_ns=snap_ns)
        r_1y = _array_return_since(d_ns, c, c1y_ns, live_price=live_p, snap_date_ns=snap_ns)

        # Skip-month momentum (12-1M and 6-1M) avoids chasing parabolic 1-month spikes
        r_12_1m = (((1.0 + r_1y / 100.0) / (1.0 + r_1m / 100.0)) - 1.0) * 100.0 if (r_1y is not None and r_1m is not None and r_1m > -95.0) else r_1y
        r_6_1m = (((1.0 + r_6m / 100.0) / (1.0 + r_1m / 100.0)) - 1.0) * 100.0 if (r_6m is not None and r_1m is not None and r_1m > -95.0) else r_6m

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

        # 20D Up/Down Volume Ratio (institutional accumulation signal)
        if n >= 5:
            win = min(20, n - 1)
            r_win = rets[-win:]
            v_win = v[-win:]
            up_v = float(np.sum(v_win[r_win > 0]))
            dn_v = float(np.sum(v_win[r_win < 0]))
            up_down_vol = round(up_v / dn_v, 2) if dn_v > 0 else (2.5 if up_v > 0 else None)
        else:
            up_down_vol = None

        # 14D ATR & 20D Swing Low for entry/stop levels
        if n >= 2:
            tr = np.maximum(h[1:] - l_[1:], np.maximum(np.abs(h[1:] - c[:-1]), np.abs(l_[1:] - c[:-1])))
            atr_14 = float(np.mean(tr[-min(14, len(tr)):]))
        else:
            atr_14 = None
        swing_low_20d = float(np.min(l_[-min(20, n):])) if n >= 1 else None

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
                "ret_12_1m_pct": r_12_1m,
                "ret_6_1m_pct": r_6_1m,
                "alpha_3m_pct": (r_3m - kse_3m) if (r_3m is not None and kse_3m is not None) else None,
                "alpha_1y_pct": (effective_1y - kse_1y) if (effective_1y is not None and kse_1y is not None) else None,
                "volatility_1y_pct": vol_1y,
                "sharpe_like": sharpe_like,
                "sortino_like": sortino_like,
                "max_drawdown_1y_pct": max_dd_1y,
                "positive_months_ratio": pos_months_ratio,
                "volume_trend_ratio": vol_trend,
                "up_down_vol_ratio_20d": up_down_vol,
                "atr_14": atr_14,
                "swing_low_20d": swing_low_20d,
                "upper_locks_20d": upper_locks_20d,
                "is_split_adjusted": is_adjusted,
                "insider_buys_count": insider_buys,
                "red_flags": sym_flags,
                "red_flag_warn_count": sum(1 for f in sym_flags if f.get("action") == "warn"),
                "roe_pct": roe_pct,
                "cash_conversion_pct": cash_conv_pct,
                "debt_to_equity": debt_to_eq,
                "is_financial_firm": is_fin_firm,
                "fundamental_quality_score": fund_quality_score,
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
                "excluded_red_flags": excluded_red_flags,
                "qualified_count": 0,
            },
        }

    metrics_df = pd.DataFrame(metrics_rows)
    df = candidates.merge(metrics_df, on="symbol", how="inner")

    tags_list = [_index_tags(v) for v in df.get("listed_in", pd.Series("", index=df.index))]
    df["index_tags"] = [sorted(t) for t in tags_list]
    df["is_kse100"] = ["KSE100" in t for t in tags_list]
    df["is_shariah"] = [bool(t & {"KMI30", "KMIALLSHR", "MII30"}) for t in tags_list]

    # --- Pillar 1: Momentum & Alpha (0-100) — uses skip-month 12-1M & 6-1M + accumulation ---
    r12_1_score = _pct_rank_series(df["ret_12_1m_pct"], higher_is_better=True, missing_fill=40.0)
    r6_1_score = _pct_rank_series(df["ret_6_1m_pct"], higher_is_better=True, missing_fill=40.0)
    r3m_score = _pct_rank_series(df["ret_3m_pct"], higher_is_better=True, missing_fill=40.0)
    pm_score = _pct_rank_series(df["positive_months_ratio"], higher_is_better=True, missing_fill=45.0)
    ud_score = _pct_rank_series(df["up_down_vol_ratio_20d"], higher_is_better=True, missing_fill=50.0)
    mom = 0.32 * r12_1_score + 0.25 * r6_1_score + 0.18 * r3m_score + 0.15 * pm_score + 0.10 * ud_score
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

    # --- Pillar 3: Sector-Relative Valuation, Income & Business Quality (0-100) ---
    pe_raw = pd.to_numeric(df["pe_ratio"], errors="coerce")
    valid_pe = pe_raw.notna() & (pe_raw > 0) & (pe_raw <= 100.0)
    eff_ey = pd.Series(np.nan, index=df.index, dtype=float)
    eff_ey.loc[valid_pe] = 100.0 / pe_raw.loc[valid_pe].clip(lower=3.0)
    pe_score = _sector_pct_rank_series(eff_ey, df["sector_name"], higher_is_better=True, missing_fill=25.0)
    pe_score = np.where(pe_raw.notna() & (pe_raw <= 0), 18.0, pe_score)

    dy_raw = pd.to_numeric(df["dividend_yield"], errors="coerce").fillna(0.0).clip(lower=0.0, upper=25.0)
    pos_dy = dy_raw.where(dy_raw > 0, np.nan)
    dy_rank = _sector_pct_rank_series(pos_dy, df["sector_name"], higher_is_better=True, missing_fill=20.0)
    dy_score = np.where(dy_raw > 0, 42.0 + 0.58 * dy_rank, 18.0)

    val_inc = 0.50 * pe_score + 0.50 * dy_score + np.where(valid_pe & (dy_raw >= 3.0), 5.0, 0.0)
    # Blend in real Fundamental Quality (ROE + OCF cash conversion + leverage) when filings are stored
    fq_num = pd.to_numeric(df["fundamental_quality_score"], errors="coerce")
    val_inc = np.where(fq_num.notna(), 0.70 * val_inc + 0.30 * fq_num.fillna(50.0), val_inc)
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
        # Transparent PSX red-flag warning penalty (-4 per active warn flag, capped at -12)
        rf_warns = pd.to_numeric(frame["red_flag_warn_count"], errors="coerce").fillna(0.0)
        raw = raw - np.minimum(12.0, rf_warns * 4.0)
        # Modest boost for director/sponsor open-market buying (PSX Reg 5.6.4)
        ins_buys = pd.to_numeric(frame["insider_buys_count"], errors="coerce").fillna(0.0)
        raw = raw + np.where(ins_buys > 0, 2.5, 0.0)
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
        setup_info = _classify_entry_setup(raw_row)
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
                "fundamental_quality_score": _round_or_none(raw_row.get("fundamental_quality_score"), 1),
                "roe_pct": _round_or_none(raw_row.get("roe_pct"), 1),
                "cash_conversion_pct": _round_or_none(raw_row.get("cash_conversion_pct"), 1),
                "is_split_adjusted": bool(raw_row.get("is_split_adjusted")),
                "up_down_vol_ratio_20d": _round_or_none(raw_row.get("up_down_vol_ratio_20d"), 2),
                "upper_locks_20d": int(raw_row.get("upper_locks_20d") or 0),
                "red_flags": raw_row.get("red_flags") or [],
                **setup_info,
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
            "excluded_red_flags": excluded_red_flags,
            "qualified_count": len(df),
            "filtered_count": len(picks),
            "high_conviction_count": sum(1 for p in picks if p["verdict"] == "High Conviction"),
            "accumulate_count": sum(1 for p in picks if p["verdict"] == "Accumulate"),
            "actionable_setups_count": sum(
                1 for p in picks if p.get("entry_setup") in {"Pullback to Support", "Base Breakout", "Value Rebound"}
            ),
        },
        "spotlight": spotlight,
        "sector_leaders": sector_leaders,
        "picks": picks,
        "methodology_note": (
            "100% deterministic PSX rule engine (no AI/LLM): uses split/bonus-adjusted history, skip-month momentum "
            "(12-1M & 6-1M) + 20D up/down volume, sector-relative valuation, filed ROE & OCF cash-conversion checks "
            "(circular-debt guard), PSX red-flag gating (Reg 5.11.1 NC, Reg 19.3 upper-lock & low-float traps), "
            "and entry setup levels (Pullback / Breakout / Extended). Research only — not financial advice."
        ),
    }


def compute_sector_rotation(db_path: str | Path = DEFAULT_DB_PATH) -> dict[str, Any]:
    """RRG-style PSX sector rotation radar (Leading / Improving / Weakening / Lagging) + macro tags."""
    result = compute_investment_picks(db_path=db_path, strategy="overall")
    if result.get("empty") or not result.get("picks"):
        return {"empty": True, "as_of_date": result.get("as_of_date"), "sectors": [], "macro_context": {}}

    kse = (result.get("benchmarks") or {}).get("KSE100") or {}
    kse_1m = _finite(kse.get("ret_1m_pct")) or 0.0
    kse_3m = _finite(kse.get("ret_3m_pct")) or 0.0

    # Read latest stored macro direction if available
    macro_dir: dict[str, str] = {}
    with connect(db_path) as conn:
        has_macro = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='macro_series'"
        ).fetchone()
        if has_macro:
            for key in ("policy_rate", "usd_pkr", "brent_oil", "inflation_cpi"):
                rows = conn.execute(
                    "SELECT value FROM macro_series WHERE series_key=? ORDER BY period_date DESC LIMIT 2",
                    (key,),
                ).fetchall()
                if len(rows) >= 2:
                    curr, prev = float(rows[0]["value"]), float(rows[1]["value"])
                    if curr < prev:
                        macro_dir[key] = "falling"
                    elif curr > prev:
                        macro_dir[key] = "rising"
                    else:
                        macro_dir[key] = "flat"

    by_sec: dict[str, list[dict[str, Any]]] = {}
    for p in result["picks"]:
        by_sec.setdefault(str(p["sector_name"]), []).append(p)

    sectors_out: list[dict[str, Any]] = []
    for sec_name, items in by_sec.items():
        if len(items) < 1:
            continue
        r3 = [x["ret_3m_pct"] for x in items if x.get("ret_3m_pct") is not None]
        r1 = [x["ret_1m_pct"] for x in items if x.get("ret_1m_pct") is not None]
        avg_3m = float(np.mean(r3)) if r3 else 0.0
        avg_1m = float(np.mean(r1)) if r1 else 0.0
        rs_3m = round(avg_3m - kse_3m, 2)
        rs_1m = round(avg_1m - kse_1m, 2)
        rs_momentum = round(rs_1m - (rs_3m / 3.0), 2)

        if rs_3m >= 0 and rs_momentum >= 0:
            quadrant = "Leading"
        elif rs_3m < 0 and rs_momentum >= 0:
            quadrant = "Improving"
        elif rs_3m >= 0 and rs_momentum < 0:
            quadrant = "Weakening"
        else:
            quadrant = "Lagging"

        above_50 = sum(
            1 for x in items if x.get("price") and x.get("sma_50") and float(x["price"]) > float(x["sma_50"])
        )
        breadth_50 = round((above_50 / len(items)) * 100.0, 0)

        sec_up = sec_name.upper()
        tailwinds: list[str] = []
        if macro_dir.get("policy_rate") == "falling" and any(
            k in sec_up for k in ("CEMENT", "AUTOMOBILE", "TEXTILE", "PHARMACEUTICAL", "ENGINEERING", "STEEL", "REAL ESTATE")
        ):
            tailwinds.append("SBP easing tailwind")
        if macro_dir.get("usd_pkr") == "rising" and any(
            k in sec_up for k in ("EXPLORATION", "TECHNOLOGY", "TEXTILE")
        ):
            tailwinds.append("USD revenue hedge")
        if macro_dir.get("brent_oil") == "rising" and "EXPLORATION" in sec_up:
            tailwinds.append("Higher oil tailwind")

        top_pick = items[0]
        sectors_out.append(
            {
                "sector": sec_name,
                "stocks": len(items),
                "quadrant": quadrant,
                "rs_3m_pct": rs_3m,
                "rs_1m_pct": rs_1m,
                "rs_momentum": rs_momentum,
                "breadth_above_sma50_pct": breadth_50,
                "avg_conviction": round(float(np.mean([x["conviction_score"] for x in items])), 1),
                "top_symbol": top_pick["symbol"],
                "top_score": top_pick["conviction_score"],
                "top_setup": top_pick.get("entry_setup"),
                "macro_tags": tailwinds,
            }
        )

    order = {"Leading": 0, "Improving": 1, "Weakening": 2, "Lagging": 3}
    sectors_out.sort(key=lambda x: (order.get(x["quadrant"], 9), -x["avg_conviction"]))
    return {
        "empty": False,
        "as_of_date": result.get("as_of_date"),
        "benchmark_kse100": kse,
        "macro_direction": macro_dir,
        "sectors": sectors_out,
    }
