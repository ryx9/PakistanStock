from __future__ import annotations

import math
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from pakistan_stock.corporate_actions import apply_split_adjustments_to_frame
from pakistan_stock.database import DEFAULT_DB_PATH, connect
from pakistan_stock.rankings import STRATEGY_PROFILES


def _load_universe_panel(db_path: str | Path, start_date: str, end_date: str) -> tuple[dict[str, pd.DataFrame], dict[str, float], list[str], dict[str, str]]:
    """Load daily adjusted OHLCV frames for all equities + KSE100 strictly within [start, end]."""
    with connect(db_path) as conn:
        inst_rows = conn.execute(
            "SELECT UPPER(symbol) AS sym, sector, is_debt FROM instruments"
        ).fetchall()
        non_debt = {r["sym"] for r in inst_rows if int(r["is_debt"] or 0) == 0}
        latest_date_by_sym = {
            r["sym"]: str(r["max_d"])
            for r in conn.execute(
                "SELECT UPPER(symbol) AS sym, MAX(date) AS max_d FROM prices GROUP BY UPPER(symbol)"
            ).fetchall()
        }
        price_rows = conn.execute(
            """
            SELECT UPPER(symbol) AS sym, date, open, high, low, close, volume
            FROM prices
            WHERE date >= ? AND date <= ? AND close IS NOT NULL AND close > 0
            ORDER BY UPPER(symbol), date ASC
            """,
            (start_date, end_date),
        ).fetchall()
        idx_rows = conn.execute(
            """
            SELECT date, close FROM index_prices
            WHERE UPPER(symbol)='KSE100' AND date >= ? AND date <= ? AND close > 0
            ORDER BY date ASC
            """,
            (start_date, end_date),
        ).fetchall()

    grouped: dict[str, list[dict[str, Any]]] = {}
    for r in price_rows:
        sym = str(r["sym"])
        if non_debt and sym not in non_debt:
            continue
        grouped.setdefault(sym, []).append(
            {
                "date": str(r["date"]),
                "open": float(r["open"]) if r["open"] is not None else float(r["close"]),
                "high": float(r["high"]) if r["high"] is not None else float(r["close"]),
                "low": float(r["low"]) if r["low"] is not None else float(r["close"]),
                "close": float(r["close"]),
                "volume": float(r["volume"] or 0.0),
            }
        )

    # Batch-load all approved/applied SPLIT/BONUS corporate actions ONCE (avoid N+1 DB connections!)
    from pakistan_stock.corporate_actions import ensure_corporate_action_tables

    ensure_corporate_action_tables(db_path)
    events_by_sym: dict[str, list[dict[str, Any]]] = {}
    with connect(db_path) as conn:
        for r in conn.execute(
            """
            SELECT UPPER(symbol) AS sym, ex_date, ratio_from, ratio_to
            FROM corporate_actions
            WHERE action_type IN ('SPLIT', 'BONUS')
              AND status IN ('approved', 'applied')
            ORDER BY ex_date ASC, id ASC
            """
        ).fetchall():
            events_by_sym.setdefault(str(r["sym"]), []).append(dict(r))

    panel: dict[str, pd.DataFrame] = {}
    for sym, rows in grouped.items():
        df = pd.DataFrame(rows)
        ev_list = events_by_sym.get(sym)
        if ev_list:
            df["adj_close"] = df["close"].astype(float)
            for ev in ev_list:
                rf = float(ev["ratio_from"])
                rt = float(ev["ratio_to"])
                factor = rt / rf if rf > 0 else 1.0
                if factor > 0 and abs(factor - 1.0) > 1e-12:
                    df.loc[df["date"] < str(ev["ex_date"]), "adj_close"] /= factor
            df["px"] = df["adj_close"]
        else:
            df["px"] = df["close"].astype(float)
        panel[sym] = df.set_index("date", drop=False)

    kse = {str(r["date"]): float(r["close"]) for r in idx_rows}
    all_dates = sorted({d for df in panel.values() for d in df["date"].tolist()} | set(kse.keys()))
    return panel, kse, all_dates, latest_date_by_sym


def _score_point_in_time(
    panel: dict[str, pd.DataFrame],
    decision_date: str,
    strategy_id: str,
    *,
    min_history: int = 60,
    min_avg_turnover: float = 250_000.0,
) -> list[str]:
    """Point-in-time deterministic ranking using ONLY price/volume bars <= decision_date."""
    profile = STRATEGY_PROFILES.get(strategy_id, STRATEGY_PROFILES["overall"])
    w = profile["weights"]
    rows: list[dict[str, Any]] = []

    for sym, df in panel.items():
        sub = df[df["date"] <= decision_date]
        if len(sub) < min_history:
            continue
        closes = sub["px"].to_numpy(dtype=float)
        vols = sub["volume"].to_numpy(dtype=float)
        last_px = closes[-1]
        if last_px < 5.0:
            continue
        avg_vol_30 = float(np.mean(vols[-30:])) if len(vols) >= 30 else float(np.mean(vols))
        turnover_30 = avg_vol_30 * last_px
        if turnover_30 < min_avg_turnover:
            continue

        ret_1y = (last_px / closes[max(0, len(closes) - 252)] - 1.0) * 100.0
        ret_3m = (last_px / closes[max(0, len(closes) - 63)] - 1.0) * 100.0
        daily_rets = np.diff(closes[-252:]) / closes[-252:-1] if len(closes) >= 20 else np.array([0.0])
        vol_ann = float(np.std(daily_rets) * math.sqrt(252) * 100.0) if len(daily_rets) > 1 else 50.0
        sharpe = (ret_1y / vol_ann) if vol_ann > 1.0 else 0.0
        peak = np.maximum.accumulate(closes[-252:])
        max_dd = float(np.min((closes[-252:] - peak) / peak) * 100.0)
        sma50 = float(np.mean(closes[-50:])) if len(closes) >= 50 else last_px
        sma200 = float(np.mean(closes[-200:])) if len(closes) >= 200 else sma50
        trend = (100.0 if (last_px > sma50 > sma200) else (60.0 if last_px > sma50 else 25.0))

        # Approximate value/income proxy from trend stability when no PIT fundamentals exist
        # (never invents P/E or dividends — explicitly documented in caveats!)
        value_proxy = max(0.0, 100.0 - abs(ret_3m)) if ret_1y > 0 else 20.0

        rows.append(
            {
                "symbol": sym,
                "momentum": 0.6 * ret_1y + 0.4 * ret_3m,
                "risk": sharpe * 30.0 + max_dd * 0.5,
                "value": value_proxy,
                "liquidity": math.log10(max(turnover_30, 1.0)),
                "trend": trend,
            }
        )

    if not rows:
        return []
    frame = pd.DataFrame(rows)
    for col in ("momentum", "risk", "value", "liquidity", "trend"):
        frame[f"{col}_pct"] = frame[col].rank(pct=True) * 100.0
    frame["score"] = (
        w["momentum"] * frame["momentum_pct"]
        + w["risk_adjusted"] * frame["risk_pct"]
        + w["value_income"] * frame["value_pct"]
        + w["liquidity_scale"] * frame["liquidity_pct"]
        + w["trend"] * frame["trend_pct"]
    )
    frame = frame.sort_values("score", ascending=False)
    return frame["symbol"].head(8).tolist()


def run_strategy_backtest(
    strategy_id: str = "overall",
    *,
    start_date: str | None = None,
    end_date: str | None = None,
    initial_capital: float = 400_000.0,
    top_n: int = 4,
    rebalance_days: int = 21,
    fee_bps: float = 15.0,
    cgt_rate_pct: float = 15.0,
    max_participation_pct: float = 5.0,
    circuit_limit_pct: float = 7.3,
    db_path: str | Path = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    """Walk-forward deterministic backtest with fees, CGT, liquidity cap, circuit locks, and OOS split."""
    if strategy_id not in STRATEGY_PROFILES:
        raise ValueError(f"Unknown strategy '{strategy_id}'.")

    with connect(db_path) as conn:
        bounds = conn.execute("SELECT MIN(date), MAX(date) FROM prices").fetchone()
    if not bounds or not bounds[1]:
        return {"empty": True, "strategy": strategy_id, "message": "No historical price data available."}

    max_avail = str(bounds[1])
    end_d = end_date or max_avail
    if not start_date:
        start_d = (pd.Timestamp(end_d) - pd.Timedelta(days=450)).date().isoformat()
    else:
        start_d = start_date

    panel, kse, all_dates, latest_by_sym = _load_universe_panel(db_path, start_d, end_d)
    if len(all_dates) < 25:
        return {"empty": True, "strategy": strategy_id, "message": "Insufficient trading days for backtest."}

    # Track potential survivorship gaps (symbols disappearing > 30 days before end)
    end_ts = pd.Timestamp(end_d)
    delisted_or_stale = sorted(
        sym
        for sym, last_d in latest_by_sym.items()
        if sym in panel and (end_ts - pd.Timestamp(last_d)).days > 30
    )

    cash = float(initial_capital)
    holdings: dict[str, float] = {}
    cost_basis: dict[str, float] = {}
    last_px: dict[str, float] = {}
    prev_px: dict[str, float] = {}
    total_fees = 0.0
    total_cgt = 0.0
    turnover_traded = 0.0
    circuit_skips = 0
    liquidity_caps = 0
    rebalance_count = 0

    fee_rate = max(0.0, fee_bps) / 10_000.0
    cgt_rate = max(0.0, cgt_rate_pct) / 100.0

    # Warm-up first ~60 dates so indicators are populated strictly point-in-time
    warmup_idx = min(60, max(5, len(all_dates) // 4))
    eval_dates = all_dates[warmup_idx:]
    base_kse = next((kse[d] for d in eval_dates if d in kse), None)

    curve: list[dict[str, Any]] = []
    for i, d in enumerate(eval_dates):
        for sym, df in panel.items():
            if d in df.index:
                if sym in last_px:
                    prev_px[sym] = last_px[sym]
                last_px[sym] = float(df.loc[d, "px"])

        if i % rebalance_days == 0:
            rebalance_count += 1
            picks = _score_point_in_time(panel, d, strategy_id, min_history=min(60, warmup_idx))[:top_n]
            total_eq = cash + sum(q * last_px.get(s, 0.0) for s, q in holdings.items())
            target_val = total_eq / len(picks) if picks else 0.0

            # Sell positions not in target picks
            for sym in list(holdings.keys()):
                if sym in picks:
                    continue
                px = last_px.get(sym, 0.0)
                if px <= 0:
                    continue
                # Circuit-breaker lower-lock check
                p_prev = prev_px.get(sym)
                if p_prev and ((px - p_prev) / p_prev) * 100.0 <= -circuit_limit_pct:
                    circuit_skips += 1
                    continue
                qty = holdings.pop(sym)
                basis = cost_basis.pop(sym, 0.0)
                gross = qty * px
                fee = gross * fee_rate
                gain = gross - fee - basis
                cgt = gain * cgt_rate if gain > 0 else 0.0
                cash += gross - fee - cgt
                total_fees += fee
                total_cgt += cgt
                turnover_traded += gross

            # Buy target picks respecting cash, liquidity cap & upper circuit lock
            for sym in picks:
                if sym in holdings:
                    continue
                px = last_px.get(sym, 0.0)
                if px <= 0 or target_val <= 0:
                    continue
                p_prev = prev_px.get(sym)
                if p_prev and ((px - p_prev) / p_prev) * 100.0 >= circuit_limit_pct:
                    circuit_skips += 1
                    continue
                df = panel[sym]
                sub_vol = float(df[df["date"] <= d]["volume"].tail(30).mean())
                max_buy_val = sub_vol * px * (max_participation_pct / 100.0)
                alloc = min(target_val, cash / (1.0 + fee_rate), max_buy_val if max_buy_val > 0 else target_val)
                if max_buy_val > 0 and target_val > max_buy_val:
                    liquidity_caps += 1
                qty = math.floor(alloc / px)
                if qty <= 0:
                    continue
                gross = qty * px
                fee = gross * fee_rate
                cash -= gross + fee
                holdings[sym] = float(qty)
                cost_basis[sym] = gross + fee
                total_fees += fee
                turnover_traded += gross

        eq = cash + sum(q * last_px.get(s, 0.0) for s, q in holdings.items())
        kse_ret = ((kse[d] - base_kse) / base_kse) * 100.0 if (base_kse and d in kse) else None
        curve.append(
            {
                "date": d,
                "equity": round(eq, 2),
                "return_pct": round((eq / initial_capital - 1.0) * 100.0, 2),
                "kse100_return_pct": round(kse_ret, 2) if kse_ret is not None else None,
            }
        )

    def _window_stats(pts: list[dict[str, Any]]) -> dict[str, Any]:
        if len(pts) < 2:
            return {"return_pct": 0.0, "max_drawdown_pct": 0.0, "kse100_return_pct": None}
        start_eq = float(pts[0]["equity"])
        end_eq = float(pts[-1]["equity"])
        eq_arr = np.array([float(p["equity"]) for p in pts])
        peaks = np.maximum.accumulate(eq_arr)
        mdd = float(np.min((eq_arr - peaks) / peaks) * 100.0)
        k_vals = [p["kse100_return_pct"] for p in pts if p["kse100_return_pct"] is not None]
        k_ret = round(k_vals[-1] - k_vals[0], 2) if len(k_vals) >= 2 else None
        return {
            "start_date": pts[0]["date"],
            "end_date": pts[-1]["date"],
            "return_pct": round((end_eq / start_eq - 1.0) * 100.0, 2) if start_eq > 0 else 0.0,
            "max_drawdown_pct": round(mdd, 2),
            "kse100_return_pct": k_ret,
        }

    split_idx = max(2, int(len(curve) * 0.7))
    full_stats = _window_stats(curve)
    in_sample = _window_stats(curve[:split_idx])
    out_of_sample = _window_stats(curve[split_idx:])
    avg_eq = float(np.mean([p["equity"] for p in curve])) if curve else initial_capital
    turnover_pct = round((turnover_traded / avg_eq) * 100.0, 1) if avg_eq > 0 else 0.0

    return {
        "empty": False,
        "strategy": strategy_id,
        "strategy_label": STRATEGY_PROFILES[strategy_id]["label"],
        "initial_capital": initial_capital,
        "final_equity": curve[-1]["equity"] if curve else initial_capital,
        "full": full_stats,
        "in_sample": in_sample,
        "out_of_sample": out_of_sample,
        "rebalance_count": rebalance_count,
        "turnover_pct": turnover_pct,
        "total_fees": round(total_fees, 2),
        "total_cgt": round(total_cgt, 2),
        "circuit_breaker_skips": circuit_skips,
        "liquidity_cap_events": liquidity_caps,
        "delisted_or_stale_count": len(delisted_or_stale),
        "survivorship_caveat": (
            f"Backtest uses locally stored PSX history ({len(delisted_or_stale)} symbols ended >30d early). "
            "Delisted companies purged from the public PSX portal are NOT included (survivorship bias). "
            "When historical PIT fundamental statements are absent, value/income uses a return-stability proxy rather than invented P/E or dividends."
        ),
        "curve": curve,
    }


def run_all_strategy_backtests(
    *, db_path: str | Path = DEFAULT_DB_PATH, **kwargs: Any
) -> dict[str, Any]:
    results = [
        run_strategy_backtest(sid, db_path=db_path, **kwargs)
        for sid in STRATEGY_PROFILES.keys()
    ]
    return {"strategies": results}
