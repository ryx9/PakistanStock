from __future__ import annotations

import json
import math
import os
import time
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Literal

import numpy as np
import pandas as pd
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from pakistan_stock.analysis import add_indicators, sanitize_ohlc, summarize
from pakistan_stock.backup import (
    DEFAULT_BACKUP_DIR,
    backup_before_migration,
    create_encrypted_backup,
    list_backups,
)
from pakistan_stock.backtest import run_all_strategy_backtests, run_strategy_backtest
from pakistan_stock.context import (
    compute_dividend_calendar,
    compute_valuation_context,
    import_macro_csv,
    list_macro_series,
    save_macro_point,
)
from pakistan_stock.corporate_actions import (
    apply_corporate_action_to_portfolio,
    create_corporate_action,
    detect_potential_splits,
    ensure_corporate_action_tables,
    get_adjusted_prices,
    import_corporate_actions_csv,
    list_applications,
    list_corporate_actions,
    scan_announcements_for_corporate_actions,
    undo_corporate_action_application,
    update_corporate_action_status,
)
from pakistan_stock.fundamentals import (
    compute_fundamental_metrics,
    get_fundamentals_coverage,
    import_fundamentals_csv,
    list_financial_statements,
    save_financial_statement,
)
from pakistan_stock.hygiene import (
    get_hygiene_summary,
    import_benchmark_csv,
    list_delisted_symbols,
    mark_symbol_delisted,
)
from pakistan_stock.scheduler import (
    list_scheduled_runs,
    run_daily_pipeline,
)
from pakistan_stock.monitoring import (
    add_announcement,
    add_watchlist_symbol,
    create_alert_rule,
    create_stock_note,
    delete_stock_note,
    delete_watchlist_symbol,
    evaluate_alerts,
    evaluate_pre_trade_risk,
    get_risk_settings,
    list_alert_events,
    list_alert_rules,
    list_announcements,
    list_stock_notes,
    list_theses,
    list_watchlist,
    retry_failed_alerts,
    save_thesis,
    update_risk_settings,
    update_stock_note,
)
from pakistan_stock.red_flags import (
    evaluate_red_flags,
    list_red_flag_rules,
    update_red_flag_rule,
)
from pakistan_stock.reconciliation import (
    ensure_reconciliation_tables,
    import_statement_csv,
    list_statement_presets,
    reconcile_portfolio,
)
from pakistan_stock.tax import (
    compute_tax_report,
    ensure_tax_tables,
    list_tax_configs,
    upsert_tax_config,
)
from pakistan_stock.database import (
    DEFAULT_DB_PATH,
    create_portfolio,
    delete_portfolio,
    get_portfolio,
    initialize,
    load_coverage,
    load_index_prices,
    load_index_range_performance,
    load_instruments,
    load_latest_debt_market_snapshot,
    load_latest_market_snapshot,
    load_market_breadth,
    load_price_date_bounds,
    load_prices,
    load_sync_failures,
    load_sync_runs,
    load_symbol_range_performance,
    save_market_snapshot,
    search_instruments,
    update_portfolio,
)
from pakistan_stock.agent import run_psx_agent
from pakistan_stock.llm import DEFAULT_SYSTEM_PROMPT, GroqAnalyzer
from pakistan_stock.market_data import PSXDataProvider
from pakistan_stock.news import (
    add_manual_news_item,
    build_worth_noticing_radar,
    list_news,
    refresh_news_feeds,
)
from pakistan_stock.rankings import compute_investment_picks, compute_sector_rotation
from pakistan_stock.reports import build_weighted_index, correlation_matrix
from pakistan_stock.sync_daemon import (
    acquire_sync_lock,
    request_market_snapshot_refresh,
)
from pakistan_stock.trading import (
    ensure_default_portfolios,
    get_portfolio_detail,
    get_symbol_quote,
    list_portfolios_summary,
    reset_paper_portfolio,
    seed_recommended_paper_trades,
    validate_and_create_trade,
    validate_and_delete_trade,
    validate_and_update_trade,
)

RANGE_OPTIONS = ["1D", "5D", "1M", "3M", "6M", "YTD", "1Y", "3Y", "5Y", "Max", "Custom"]
RANGE_DAYS = {"1M": 30, "3M": 91, "6M": 183, "1Y": 365, "3Y": 1095, "5Y": 1826}

FRONTEND_DIST = Path(__file__).resolve().parent.parent / "frontend" / "dist"


def _db_path() -> Path:
    return Path(os.getenv("PSX_DB_PATH", str(DEFAULT_DB_PATH)))


def _finite(value: object) -> float | None:
    try:
        numeric = float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    if math.isnan(numeric) or math.isinf(numeric):
        return None
    return numeric


def _clean_value(value: object) -> Any:
    if value is None or value is pd.NA:
        return None
    if isinstance(value, pd.Timestamp):
        if pd.isna(value):
            return None
        return value.date().isoformat() if value.hour == 0 and value.minute == 0 and value.second == 0 else value.isoformat()
    if isinstance(value, (date, datetime)):
        return value.isoformat()
    if isinstance(value, (np.bool_, bool)):
        return bool(value)
    if isinstance(value, (np.integer, int)):
        return int(value)
    if isinstance(value, (np.floating, float)):
        num = float(value)
        return None if (math.isnan(num) or math.isinf(num)) else num
    try:
        if pd.isna(value):  # type: ignore[arg-type]
            return None
    except (TypeError, ValueError):
        pass
    if hasattr(value, "item"):
        return _clean_value(value.item())
    return value


def _frame_records(frame: pd.DataFrame) -> list[dict[str, Any]]:
    if frame.empty:
        return []
    records = frame.to_dict("records")
    return [{str(k): _clean_value(v) for k, v in row.items()} for row in records]


_CORP_ACTION_JUMP_THRESHOLD = 0.40


def _snapshot_timestamp(frame: pd.DataFrame) -> pd.Timestamp | None:
    if frame.empty or "_retrieved_at" not in frame:
        return None
    try:
        return pd.to_datetime(frame["_retrieved_at"].iloc[0], utc=True)
    except (TypeError, ValueError):
        return None


def _snapshot_local_date(frame: pd.DataFrame) -> str | None:
    observed = _snapshot_timestamp(frame)
    if observed is None:
        return None
    return observed.tz_convert("Asia/Karachi").date().isoformat()


def _freshness_info(frame: pd.DataFrame) -> dict[str, Any]:
    observed = _snapshot_timestamp(frame)
    if observed is None:
        return {
            "label": "No market snapshot",
            "observed_at": None,
            "age_minutes": None,
            "is_today": False,
        }
    local = observed.tz_convert("Asia/Karachi")
    age = max(0, int((pd.Timestamp.now(tz="UTC") - observed).total_seconds() // 60))
    is_today = bool(local.date() == pd.Timestamp.now(tz="Asia/Karachi").date())
    tag = "today" if is_today else "last available"
    return {
        "label": f"{tag} · {local:%Y-%m-%d %H:%M} PKT · {age}m ago",
        "observed_at": observed.isoformat(),
        "local_label": f"{local:%Y-%m-%d %H:%M} PKT",
        "age_minutes": age,
        "is_today": is_today,
    }


def _worker_alive() -> bool:
    pid_file = _db_path().parent / "psx-sync.pid"
    try:
        os.kill(int(pid_file.read_text(encoding="utf-8").strip()), 0)
    except (OSError, ValueError):
        return False
    return True


def _range_bounds(
    preset: str,
    custom_start: str | None,
    custom_end: str | None,
    first_date: str | None,
) -> tuple[str, str]:
    today = date.today()
    if preset == "Max":
        return first_date or "1990-01-01", today.isoformat()
    if preset == "YTD":
        return date(today.year, 1, 1).isoformat(), today.isoformat()
    if preset == "Custom":
        try:
            left = date.fromisoformat(custom_start) if custom_start else today - timedelta(days=90)
            right = date.fromisoformat(custom_end) if custom_end else today
            return min(left, right).isoformat(), max(left, right).isoformat()
        except ValueError:
            return (today - timedelta(days=90)).isoformat(), today.isoformat()
    if preset == "1D":
        return today.isoformat(), today.isoformat()
    if preset == "5D":
        return (today - timedelta(days=7)).isoformat(), today.isoformat()
    days = RANGE_DAYS.get(preset, 365)
    return (today - timedelta(days=days)).isoformat(), today.isoformat()


def _universe_symbols(
    market: pd.DataFrame,
    coverage: pd.DataFrame,
    universe: str = "All PSX equities",
    compare_symbols: list[str] | None = None,
) -> list[str]:
    if market.empty:
        return []
    board = market
    if universe == "Active today" and "traded_today" in board:
        board = board[board["traded_today"].fillna(False).astype(bool)]
    equity_symbols = (
        set(coverage.loc[coverage["is_debt"] == 0, "symbol"].astype(str))
        if not coverage.empty
        else set(board["symbol"].astype(str))
    )
    if universe == "Compare tray":
        tray = set(s.strip().upper() for s in (compare_symbols or []) if s.strip())
        equity_symbols.intersection_update(tray)
    return [symbol for symbol in board["symbol"].astype(str).tolist() if symbol in equity_symbols]


def _period_performance_detailed(
    market: pd.DataFrame,
    symbols: list[str],
    preset: str,
    start: str,
    end: str,
) -> pd.DataFrame:
    cols = ["symbol", "period_return_pct", "last_date", "max_day_jump", "stale_reconciled"]
    if not symbols:
        return pd.DataFrame(columns=cols)
    if preset == "1D":
        values = market.loc[market["symbol"].astype(str).isin(symbols), ["symbol", "change_pct"]].copy()
        values["period_return_pct"] = pd.to_numeric(values["change_pct"], errors="coerce")
        values["last_date"] = _snapshot_local_date(market)
        values["max_day_jump"] = 0.0
        values["stale_reconciled"] = False
        return values[cols]

    perf = load_symbol_range_performance(symbols, start, end, db_path=_db_path())
    if perf.empty:
        return pd.DataFrame(columns=cols)

    perf["stale_reconciled"] = False
    snap_date = _snapshot_local_date(market)
    if snap_date and end >= snap_date and not market.empty and "price" in market:
        snap_prices = market[["symbol", "price"]].copy()
        snap_prices["symbol"] = snap_prices["symbol"].astype(str).str.upper()
        snap_prices["snap_price"] = pd.to_numeric(snap_prices["price"], errors="coerce")
        perf = perf.merge(snap_prices[["symbol", "snap_price"]], on="symbol", how="left")
        first_num = pd.to_numeric(perf["first_close"], errors="coerce")
        last_num = pd.to_numeric(perf["last_close"], errors="coerce")
        snap_num = pd.to_numeric(perf["snap_price"], errors="coerce")
        stale_mask = (
            perf["last_date"].notna()
            & (perf["last_date"].astype(str) < snap_date)
            & snap_num.notna()
            & (snap_num > 0)
            & first_num.notna()
            & (first_num > 0)
        )
        if stale_mask.any():
            perf.loc[stale_mask, "change_pct"] = (snap_num[stale_mask] / first_num[stale_mask] - 1.0) * 100.0
            perf.loc[stale_mask, "last_close"] = snap_num[stale_mask]
            perf.loc[stale_mask, "stale_reconciled"] = True

    if "sessions" in perf:
        try:
            span_days = (date.fromisoformat(end) - date.fromisoformat(start)).days
        except ValueError:
            span_days = 0
        max_sessions = int(pd.to_numeric(perf["sessions"], errors="coerce").max() or 0)
        if span_days >= 45 and max_sessions >= 30:
            short_mask = pd.to_numeric(perf["sessions"], errors="coerce").fillna(0) < 12
            perf.loc[short_mask, "change_pct"] = pd.NA

    perf = perf.rename(columns={"change_pct": "period_return_pct"})
    return perf.reindex(columns=cols)


def _period_performance(
    market: pd.DataFrame,
    symbols: list[str],
    preset: str,
    start: str,
    end: str,
) -> pd.DataFrame:
    detailed = _period_performance_detailed(market, symbols, preset, start, end)
    return detailed[["symbol", "period_return_pct"]]


def _performance_board(
    market: pd.DataFrame,
    symbols: list[str],
    preset: str,
    start: str,
    end: str,
) -> pd.DataFrame:
    if market.empty:
        return market.copy()
    board = market[market["symbol"].astype(str).isin(symbols)].copy()
    period = _period_performance(market, symbols, preset, start, end)
    return board.merge(period, on="symbol", how="left")


def _price_ranges(symbols: list[str], end: str) -> pd.DataFrame:
    cols = ["symbol", "latest_close", "52w_high", "52w_low", "distance_from_high_pct", "distance_from_low_pct"]
    if not symbols:
        return pd.DataFrame(columns=cols)
    begin = (date.fromisoformat(end) - timedelta(days=450)).isoformat()
    history = load_prices(symbols, begin, end, db_path=_db_path())
    if history.empty:
        return pd.DataFrame(columns=cols)
    history = sanitize_ohlc(history.sort_values(["symbol", "date"]))
    history = history.groupby("symbol", group_keys=False).tail(252)
    high_col = "high" if "high" in history else "close"
    low_col = "low" if "low" in history else "close"
    result = (
        history.groupby("symbol", as_index=False)
        .agg(
            sessions=("close", "count"),
            latest_close=("close", "last"),
            **{"52w_high": (high_col, "max"), "52w_low": (low_col, "min")},
        )
    )
    max_sessions = int(result["sessions"].max()) if not result.empty else 0
    if max_sessions >= 25:
        result = result[result["sessions"] >= 15].copy()
    result["distance_from_high_pct"] = (result["latest_close"] / result["52w_high"].replace(0, np.nan) - 1) * 100
    result["distance_from_low_pct"] = (result["latest_close"] / result["52w_low"].replace(0, np.nan) - 1) * 100
    return result[cols]


def _robust_sector_metric(
    values: pd.Series,
    caps: pd.Series | None,
    min_valid: float,
    max_valid: float,
) -> float | None:
    nums = pd.to_numeric(values, errors="coerce")
    valid = nums.notna() & (nums > min_valid) & (nums <= max_valid)
    if not valid.any():
        return None
    if caps is not None:
        w = pd.to_numeric(caps, errors="coerce").clip(lower=0)
        w_valid = valid & w.notna() & (w > 0)
        if w_valid.any():
            return _finite(np.average(nums[w_valid], weights=w[w_valid]))
    return _finite(nums[valid].mean())


def _sector_names(market: pd.DataFrame) -> list[str]:
    if market.empty or "sector_name" not in market:
        return []
    return sorted(market["sector_name"].dropna().astype(str).unique())


def _sector_symbols(market: pd.DataFrame, sector: str) -> list[str]:
    if market.empty or "sector_name" not in market:
        return []
    return market.loc[market["sector_name"].astype(str) == sector, "symbol"].astype(str).tolist()


def _weighted_snapshot_return(frame: pd.DataFrame) -> float | None:
    if frame.empty or not {"change_pct", "market_cap"}.issubset(frame.columns):
        return None
    changes = pd.to_numeric(frame["change_pct"], errors="coerce")
    weights = pd.to_numeric(frame["market_cap"], errors="coerce").clip(lower=0)
    valid = changes.notna() & weights.notna()
    if not valid.any():
        return None
    if weights[valid].sum() <= 0:
        return _finite(changes[valid].mean())
    return _finite(np.average(changes[valid], weights=weights[valid]))


def _return_since_index(index: pd.DataFrame, cutoff: date) -> float | None:
    if index.empty:
        return None
    available = index[index["date"].dt.date >= cutoff]
    if len(available) < 2:
        return None
    first = _finite(available.iloc[0]["index"])
    last = _finite(available.iloc[-1]["index"])
    if first is None or last is None or first == 0:
        return None
    return (last / first - 1) * 100


def _price_return_since(
    prices: pd.DataFrame,
    cutoff: date,
    live_price: float | None = None,
    snap_date: str | None = None,
) -> float | None:
    if prices.empty:
        return None
    ordered = prices.sort_values("date")
    prior = ordered[ordered["date"].dt.date < cutoff]
    available = ordered[ordered["date"].dt.date >= cutoff]
    if not prior.empty:
        first = _finite(prior.iloc[-1]["close"])
    elif not available.empty:
        first = _finite(available.iloc[0]["close"])
    else:
        return None

    last_row = available.iloc[-1] if not available.empty else ordered.iloc[-1]
    last_hist_date = last_row["date"].date().isoformat()
    last = _finite(last_row["close"])
    if (
        snap_date
        and live_price is not None
        and live_price > 0
        and last_hist_date < snap_date
        and cutoff.isoformat() <= snap_date
    ):
        last = live_price
    elif len(available) < 2 and prior.empty:
        return None
    if first is None or last is None or first == 0:
        return None
    return (last / first - 1) * 100


def _history_window_return(
    full_history: pd.DataFrame,
    range_preset: str,
    range_start: str,
    range_end: str,
    quote: dict[str, Any],
    snap_date: str | None,
) -> dict[str, Any]:
    if range_preset == "1D":
        return {
            "return_pct": _finite(quote.get("change_pct")),
            "prices_latest_date": _clean_value(full_history["date"].max()) if not full_history.empty else None,
            "stale_reconciled": False,
            "max_day_jump": 0.0,
        }
    if full_history.empty:
        return {
            "return_pct": None,
            "prices_latest_date": None,
            "stale_reconciled": False,
            "max_day_jump": 0.0,
        }
    ordered = full_history.sort_values("date")
    ordered = ordered[ordered["date"] <= pd.Timestamp(range_end)]
    if ordered.empty:
        return {
            "return_pct": None,
            "prices_latest_date": None,
            "stale_reconciled": False,
            "max_day_jump": 0.0,
        }
    prior = ordered[ordered["date"] < pd.Timestamp(range_start)] if range_start > "1990-01-01" else pd.DataFrame()
    in_win = ordered[ordered["date"] >= pd.Timestamp(range_start)] if range_start > "1990-01-01" else ordered
    if not prior.empty:
        base_row = prior.iloc[-1]
        base_close = _finite(base_row["close"])
        jump_series = ordered[ordered["date"] >= base_row["date"]]["close"].pct_change().abs().dropna()
    elif not in_win.empty:
        base_close = _finite(in_win.iloc[0]["close"])
        jump_series = in_win["close"].pct_change().abs().dropna()
    else:
        base_close = None
        jump_series = pd.Series(dtype=float)

    last_row = ordered.iloc[-1]
    last_hist_date = _clean_value(last_row["date"])
    last_hist_close = _finite(last_row["close"])
    live_price = _finite(quote.get("price"))
    stale_reconciled = bool(
        snap_date
        and range_end >= snap_date
        and isinstance(last_hist_date, str)
        and last_hist_date < snap_date
        and live_price is not None
        and live_price > 0
        and base_close is not None
        and base_close > 0
    )
    end_price = live_price if stale_reconciled else last_hist_close
    has_span = len(in_win) > 1 or (not prior.empty and len(in_win) >= 1) or stale_reconciled
    ret_pct = (
        ((end_price / base_close) - 1.0) * 100.0
        if (has_span and end_price is not None and base_close is not None and base_close > 0)
        else None
    )
    max_jump = float(jump_series.max()) if not jump_series.empty else 0.0
    return {
        "return_pct": ret_pct,
        "prices_latest_date": last_hist_date,
        "stale_reconciled": stale_reconciled,
        "max_day_jump": max_jump,
    }


def _enrich_company_indicators(history: pd.DataFrame) -> pd.DataFrame:
    frame = add_indicators(history)
    if frame.empty:
        return frame
    frame["ema_20"] = frame["close"].ewm(span=20, adjust=False).mean()
    frame["bb_mid"] = frame["close"].rolling(20, min_periods=1).mean()
    bb_std = frame["close"].rolling(20, min_periods=1).std().fillna(0)
    frame["bb_high"] = frame["bb_mid"] + 2 * bb_std
    frame["bb_low"] = frame["bb_mid"] - 2 * bb_std
    low14 = frame["low"].rolling(14, min_periods=1).min() if "low" in frame else frame["close"].rolling(14, min_periods=1).min()
    high14 = frame["high"].rolling(14, min_periods=1).max() if "high" in frame else frame["close"].rolling(14, min_periods=1).max()
    frame["stochastic"] = (frame["close"] - low14).div((high14 - low14).replace(0, np.nan)).mul(100)
    frame["volume_avg20"] = (
        frame["volume"].rolling(20, min_periods=1).mean()
        if "volume" in frame
        else pd.Series(index=frame.index, dtype=float)
    )
    return frame


def _attach_names(frame: pd.DataFrame, coverage: pd.DataFrame) -> pd.DataFrame:
    if frame.empty or coverage.empty or "name" in frame.columns:
        return frame
    return frame.merge(coverage[["symbol", "name"]], on="symbol", how="left")


@asynccontextmanager
async def _lifespan(_: FastAPI):
    db = _db_path()
    initialize(db)
    ensure_default_portfolios(db, seed_recommended=(db.resolve() == DEFAULT_DB_PATH.resolve()))
    yield


app = FastAPI(title="Pakistan Stock Exchange Analyzer API", version="1.0.0", lifespan=_lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class AnalyzeRequest(BaseModel):
    question: str = "Summarize trend, momentum, and notable caveats."
    range: str = "1Y"
    start: str | None = None
    end: str | None = None


class AiChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(..., min_length=1, max_length=12000)


class AiAnalyzeRequest(BaseModel):
    scope: Literal["stock", "sector", "compare", "market"] = "market"
    symbol: str | None = None
    sector: str | None = None
    entities: list[str] = Field(default_factory=list)
    range: str = "1Y"
    start: str | None = None
    end: str | None = None
    model: str | None = None
    messages: list[AiChatMessage] = Field(default_factory=list)
    agent_mode: bool = True


class PortfolioCreateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    mode: Literal["paper", "live"] = "paper"
    description: str = Field(default="", max_length=500)
    initial_cash: float = Field(default=0.0, ge=0.0)
    default_fee_bps: float = Field(default=15.0, ge=0.0, le=500.0)
    default_div_wht_pct: float = Field(default=15.0, ge=0.0, le=50.0)
    seed_recommended: bool = False


class PortfolioUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=500)
    initial_cash: float | None = Field(default=None, ge=0.0)
    default_fee_bps: float | None = Field(default=None, ge=0.0, le=500.0)
    default_div_wht_pct: float | None = Field(default=None, ge=0.0, le=50.0)


class TradeWriteRequest(BaseModel):
    symbol: str | None = None
    trade_type: Literal["BUY", "SELL", "DIVIDEND", "DEPOSIT", "WITHDRAW"]
    trade_date: str
    quantity: float = Field(default=0.0, ge=0.0)
    price: float = Field(default=0.0, ge=0.0)
    fees: float = Field(default=0.0, ge=0.0)
    tax: float = Field(default=0.0, ge=0.0)
    notes: str = Field(default="", max_length=1000)


class PortfolioResetRequest(BaseModel):
    reseed_recommended: bool = True
    initial_cash: float | None = Field(default=None, ge=0.0)


@app.get("/api/health")
def get_health() -> dict[str, Any]:
    db = _db_path()
    initialize(db)
    market = load_latest_market_snapshot(db)
    instruments = load_instruments(db)
    earliest, latest = load_price_date_bounds(db)
    return {
        "ok": True,
        "worker_alive": _worker_alive(),
        "freshness": _freshness_info(market),
        "earliest_date": _clean_value(earliest),
        "latest_date": _clean_value(latest),
        "sectors": _sector_names(market),
        "instrument_count": int(len(instruments)),
        "snapshot_count": int(len(market)),
    }


@app.get("/api/catalog")
def get_catalog(
    q: str = "",
    equities_only: bool = True,
    limit: int = Query(default=2000, ge=1, le=5000),
) -> dict[str, Any]:
    db = _db_path()
    catalog = search_instruments(q, db_path=db)
    instruments = load_instruments(db)
    if not catalog.empty and not instruments.empty:
        catalog = catalog.merge(instruments[["symbol", "is_debt", "is_etf", "is_gem"]], on="symbol", how="left")
        for col in ("is_debt", "is_etf", "is_gem"):
            catalog[col] = catalog[col].fillna(0).astype(int)
    else:
        for col in ("is_debt", "is_etf", "is_gem"):
            catalog[col] = pd.Series(dtype=int)
    if equities_only and not catalog.empty:
        catalog = catalog[catalog["is_debt"] == 0]
    if limit:
        catalog = catalog.head(limit)
    return {"items": _frame_records(catalog)}


@app.post("/api/snapshot/refresh")
def post_snapshot_refresh() -> dict[str, Any]:
    db = _db_path()
    requested_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
    try:
        if _worker_alive():
            request_market_snapshot_refresh(db)
            return {"status": "queued", "requested_at": requested_at}
        with acquire_sync_lock(db):
            count = save_market_snapshot(PSXDataProvider().market_snapshot(), db_path=db)
        market = load_latest_market_snapshot(db)
        return {
            "status": "complete",
            "rows": count,
            "freshness": _freshness_info(market),
        }
    except RuntimeError as error:
        if "already running" in str(error):
            request_market_snapshot_refresh(db)
            return {"status": "queued", "requested_at": requested_at}
        raise HTTPException(status_code=500, detail=str(error)) from error
    except Exception as error:
        raise HTTPException(status_code=500, detail=str(error)) from error


@app.get("/api/snapshot/refresh-status")
def get_snapshot_refresh_status(requested_at: str) -> dict[str, Any]:
    db = _db_path()
    snapshot = load_latest_market_snapshot(db)
    latest = _snapshot_timestamp(snapshot)
    try:
        requested = pd.to_datetime(requested_at, utc=True)
    except (TypeError, ValueError) as error:
        raise HTTPException(status_code=400, detail="Invalid requested_at timestamp") from error
    if latest is not None and latest >= requested:
        return {"status": "complete", "freshness": _freshness_info(snapshot)}
    return {"status": "queued", "freshness": _freshness_info(snapshot)}


@app.get("/api/overview")
def get_overview(
    universe: str = "All PSX equities",
    compare_symbols: str = "",
    range: str = "1D",
    start: str | None = None,
    end: str | None = None,
    selected_day: str | None = None,
    breadth_filter: str = "All stocks",
    sector_metric: str = "Average return (%)",
    include_advanced: bool = False,
    include_52w: bool = False,
) -> dict[str, Any]:
    db = _db_path()
    market = load_latest_market_snapshot(db)
    coverage = load_coverage(db)
    freshness = _freshness_info(market)
    earliest = _clean_value(coverage["first_date"].dropna().min()) if not coverage.empty else None
    range_start, range_end = _range_bounds(range, start, end, earliest)

    if market.empty:
        return {
            "freshness": freshness,
            "range": range,
            "range_start": range_start,
            "range_end": range_end,
            "empty": True,
        }

    compare_list = [s.strip().upper() for s in compare_symbols.split(",") if s.strip()]
    symbols = _universe_symbols(market, coverage, universe, compare_list)
    if not symbols:
        return {
            "freshness": freshness,
            "range": range,
            "range_start": range_start,
            "range_end": range_end,
            "empty": True,
            "empty_reason": "The selected universe has no symbols; choose another universe or add stocks to Compare.",
        }

    board = _performance_board(market, symbols, range, range_start, range_end)
    board = _attach_names(board, coverage)
    board["period_return_pct"] = pd.to_numeric(board["period_return_pct"], errors="coerce")

    active_day: str | None = None
    if range != "1D" and selected_day:
        try:
            day_obj = date.fromisoformat(selected_day[:10])
            active_day = day_obj.isoformat()
            selected_start = (day_obj - timedelta(days=10)).isoformat()
            selected_prices = load_prices(symbols, selected_start, active_day, db_path=db)
            if not selected_prices.empty:
                selected_prices = selected_prices.sort_values(["symbol", "date"])
                selected_prices["period_return_pct"] = (
                    selected_prices.groupby("symbol")["close"].pct_change() * 100
                )
                day_returns = selected_prices[selected_prices["date"].dt.date == day_obj][
                    ["symbol", "period_return_pct"]
                ]
                board = board.drop(columns=["period_return_pct"]).merge(day_returns, on="symbol", how="left")
        except ValueError:
            active_day = None

    if range == "1D" and "traded_today" in board:
        active = board[board["traded_today"].fillna(False).astype(bool)].copy()
    else:
        active = board.copy()
    active = active[active["period_return_pct"].notna()].copy()

    filtered = active
    if breadth_filter == "Advancers":
        filtered = active[active["period_return_pct"] > 0]
    elif breadth_filter == "Decliners":
        filtered = active[active["period_return_pct"] < 0]
    elif breadth_filter == "Unchanged":
        filtered = active[active["period_return_pct"] == 0]

    up = int((active["period_return_pct"] > 0).sum())
    down = int((active["period_return_pct"] < 0).sum())
    flat = int((active["period_return_pct"] == 0).sum())
    tracked = int((coverage["is_debt"] == 0).sum()) if not coverage.empty else 0
    has_history = int(((coverage["is_debt"] == 0) & (coverage["sessions"] > 0)).sum()) if not coverage.empty else 0

    breadth_history: list[dict[str, Any]] = []
    if range != "1D":
        bh = load_market_breadth(symbols, range_start, range_end, db_path=db)
        if not bh.empty:
            bh["advance_decline"] = bh["advancers"] - bh["decliners"]
            bh["up_down_volume_ratio"] = bh["up_volume"].div(bh["down_volume"].replace(0, pd.NA))
            bh["cumulative_ad"] = bh["advance_decline"].cumsum()
            breadth_history = _frame_records(bh)

    sector_frame = filtered.copy()
    if "sector_name" not in sector_frame:
        sector_frame["sector_name"] = "Unclassified"
    sector_frame["sector_name"] = sector_frame["sector_name"].fillna("Unclassified").astype(str)
    if sector_metric == "Market capitalization":
        sector_frame["metric_value"] = pd.to_numeric(sector_frame["market_cap"], errors="coerce")
        sector_agg = sector_frame.groupby("sector_name", as_index=False).agg(
            metric_value=("metric_value", "sum"), constituents=("symbol", "nunique")
        )
    elif sector_metric == "30-day average volume":
        sector_frame["metric_value"] = pd.to_numeric(sector_frame["volume_avg_30d"], errors="coerce")
        sector_agg = sector_frame.groupby("sector_name", as_index=False).agg(
            metric_value=("metric_value", "sum"), constituents=("symbol", "nunique")
        )
    elif sector_metric == "Estimated traded value (PKR)":
        sector_frame["metric_value"] = (
            pd.to_numeric(sector_frame["price"], errors="coerce")
            * pd.to_numeric(sector_frame["volume_avg_30d"], errors="coerce")
        )
        sector_agg = sector_frame.groupby("sector_name", as_index=False).agg(
            metric_value=("metric_value", "sum"), constituents=("symbol", "nunique")
        )
    elif sector_metric == "Advancing share (%)":
        sector_frame["is_up"] = sector_frame["period_return_pct"] > 0
        sector_agg = sector_frame.groupby("sector_name", as_index=False).agg(
            metric_value=("is_up", "mean"), constituents=("symbol", "nunique")
        )
        sector_agg["metric_value"] *= 100
    else:
        sector_agg = sector_frame.groupby("sector_name", as_index=False).agg(
            metric_value=("period_return_pct", "mean"), constituents=("symbol", "nunique")
        )
    sector_agg = sector_agg.sort_values("metric_value", ascending=False)

    map_frame = active.copy()
    map_frame["sector_name"] = map_frame["sector_name"].fillna("Unclassified").astype(str)
    map_frame["market_cap"] = pd.to_numeric(map_frame["market_cap"], errors="coerce").fillna(0)
    map_frame = map_frame[map_frame["market_cap"] > 0]
    map_cols = [c for c in ["symbol", "name", "sector_name", "price", "period_return_pct", "market_cap"] if c in map_frame]

    if range == "1D":
        caps = pd.to_numeric(active["market_cap"], errors="coerce").fillna(0)
        returns = active["period_return_pct"].fillna(0)
        cap_return = float(np.average(returns, weights=caps)) if caps.sum() else (float(returns.mean()) if not returns.empty else None)
        equal_return = float(returns.mean()) if not returns.empty else None
        internals: dict[str, Any] = {
            "mode": "1d",
            "cap_weighted_return": _clean_value(cap_return),
            "equal_weighted_return": _clean_value(equal_return),
        }
    else:
        index_symbols = market.sort_values("market_cap", ascending=False)["symbol"].astype(str).head(80).tolist()
        index_prices = load_prices(index_symbols, range_start, range_end, db_path=db)
        cap_map = market.set_index("symbol")["market_cap"].to_dict() if "market_cap" in market else {}
        equal = build_weighted_index(index_prices, weighting="equal")
        cap = build_weighted_index(index_prices, cap_map, weighting="cap")
        merged_idx = pd.DataFrame()
        if not equal.empty and not cap.empty:
            merged_idx = equal[["date", "return_pct"]].rename(columns={"return_pct": "equal_return_pct"}).merge(
                cap[["date", "return_pct"]].rename(columns={"return_pct": "cap_return_pct"}),
                on="date",
                how="outer",
            )
        internals = {
            "mode": "series",
            "series": _frame_records(merged_idx),
            "benchmark_indices": _frame_records(
                load_index_range_performance(["KSE100", "ALLSHR", "KSE30", "KMI30"], range_start, range_end, db_path=db)
            ),
        }

    advanced: dict[str, Any] | None = None
    if include_advanced and not active.empty:
        adv_frame = active.copy()
        adv_frame["estimated_value_30d"] = (
            pd.to_numeric(adv_frame["price"], errors="coerce")
            * pd.to_numeric(adv_frame["volume_avg_30d"], errors="coerce")
        )
        most_active = adv_frame.sort_values("estimated_value_30d", ascending=False).head(50)
        vol_symbols = adv_frame["symbol"].astype(str).tolist()
        vol_start = (date.fromisoformat(range_end) - timedelta(days=370)).isoformat()
        vol_prices = load_prices(vol_symbols, vol_start, range_end, db_path=db)
        highest_volatility_records: list[dict[str, Any]] = []
        if not vol_prices.empty:
            vol_sorted = vol_prices.sort_values(["symbol", "date"])
            vol_sorted["ret"] = vol_sorted.groupby("symbol")["close"].pct_change()
            vol_sorted["clean_ret"] = vol_sorted["ret"].where(vol_sorted["ret"].abs() <= 0.5)
            vol_stats = (
                vol_sorted.groupby("symbol")["clean_ret"]
                .agg(
                    sessions="count",
                    std="std",
                )
                .reset_index()
            )
            max_vol_sessions = int(vol_stats["sessions"].max()) if not vol_stats.empty else 0
            if max_vol_sessions >= 25:
                vol_stats = vol_stats[vol_stats["sessions"] >= 15].copy()
            vol_stats["annualized_volatility_pct"] = vol_stats["std"] * np.sqrt(252) * 100
            volatility = vol_stats[["symbol", "annualized_volatility_pct"]]
            vol_table = adv_frame.merge(volatility, on="symbol", how="inner").sort_values(
                "annualized_volatility_pct", ascending=False
            ).head(25)
            highest_volatility_records = _frame_records(vol_table)
        advanced = {
            "most_active": _frame_records(most_active),
            "highest_volatility": highest_volatility_records,
        }

    extremes_52w: dict[str, Any] | None = None
    if include_52w:
        ranges = _price_ranges(symbols, range_end)
        if not ranges.empty:
            with_ranges = active.merge(ranges, on="symbol", how="left")
            highs = with_ranges[with_ranges["distance_from_high_pct"] >= -0.5].sort_values(
                "distance_from_high_pct", ascending=False
            ).head(25)
            lows = with_ranges[with_ranges["distance_from_low_pct"] <= 0.5].sort_values(
                "distance_from_low_pct"
            ).head(25)
            extremes_52w = {
                "highs": _frame_records(highs),
                "lows": _frame_records(lows),
            }
        else:
            extremes_52w = {"highs": [], "lows": []}

    return {
        "empty": False,
        "freshness": freshness,
        "range": range,
        "range_start": range_start,
        "range_end": range_end,
        "selected_day": active_day,
        "sectors_list": _sector_names(market),
        "stats": {
            "board_symbols": len(symbols),
            "active_count": len(active),
            "up": up,
            "down": down,
            "flat": flat,
            "net_breadth": up - down,
            "history_covered": has_history,
            "history_total": tracked,
        },
        "breadth_history": breadth_history,
        "sector_performance": _frame_records(sector_agg),
        "treemap_preview": _frame_records(map_frame[map_cols]),
        "internals": internals,
        "active_board": _frame_records(filtered),
        "full_board": _frame_records(board),
        "advanced": advanced,
        "extremes_52w": extremes_52w,
    }


@app.get("/api/map")
def get_market_map(
    universe: str = "All PSX equities",
    compare_symbols: str = "",
    range: str = "1D",
    start: str | None = None,
    end: str | None = None,
    size_by: str = "Market cap",
    color_by: str = "Period return",
) -> dict[str, Any]:
    db = _db_path()
    market = load_latest_market_snapshot(db)
    instruments = load_instruments(db)
    freshness = _freshness_info(market)
    earliest, _ = load_price_date_bounds(db)
    range_start, range_end = _range_bounds(range, start, end, _clean_value(earliest))

    if market.empty:
        return {"empty": True, "freshness": freshness, "nodes": []}

    compare_list = [s.strip().upper() for s in compare_symbols.split(",") if s.strip()]
    symbols = _universe_symbols(market, instruments, universe, compare_list)
    if not symbols:
        return {
            "empty": True,
            "freshness": freshness,
            "range_start": range_start,
            "range_end": range_end,
            "nodes": [],
        }

    frame = market[market["symbol"].astype(str).isin(symbols)].copy()
    frame = _attach_names(frame, instruments)
    performance = _period_performance(market, symbols, range, range_start, range_end)
    frame = frame.merge(performance, on="symbol", how="left")

    size_column = {
        "Market cap": "market_cap",
        "30-day average volume": "volume_avg_30d",
        "Volume (30d avg)": "volume_avg_30d",
        "Volume": "volume_avg_30d",
        "Free float": "free_float",
    }.get(size_by)

    color_column = {
        "Period return": "period_return_pct",
        "Return percentile": "return_percentile",
        "Daily change": "change_pct",
        "Volatility (1Y)": "volatility_1y",
        "RSI (14)": "rsi_14",
        "Distance from SMA 50": "distance_sma50_pct",
        "P/E": "pe_ratio",
        "Dividend yield": "dividend_yield",
    }.get(color_by, "period_return_pct")

    if color_by in {"Volatility (1Y)", "RSI (14)", "Distance from SMA 50"}:
        technical_start = (date.fromisoformat(range_end) - timedelta(days=450)).isoformat()
        technical = load_prices(symbols, technical_start, range_end, db_path=db)
        if not technical.empty:
            calculated = []
            max_tech_sessions = int(technical.groupby("symbol")["close"].count().max() or 0)
            for symbol, bars in technical.groupby("symbol", sort=False):
                bars = add_indicators(bars)
                latest_bar = bars.iloc[-1]
                if color_by == "Volatility (1Y)":
                    if max_tech_sessions >= 25 and len(bars) < 15:
                        metric_value = None
                    else:
                        rets = bars["close"].pct_change().dropna()
                        clean_rets = rets[rets.abs() <= 0.5]
                        vol_rets = clean_rets if len(clean_rets) > 1 else rets
                        metric_value = vol_rets.std() * np.sqrt(252) * 100
                elif color_by == "RSI (14)":
                    metric_value = latest_bar["rsi_14"]
                else:
                    metric_value = (latest_bar["close"] / latest_bar["sma_50"] - 1) * 100 if latest_bar["sma_50"] else None
                calculated.append({"symbol": symbol, color_column: metric_value})
            frame = frame.merge(pd.DataFrame(calculated), on="symbol", how="left")

    frame["sector_name"] = frame["sector_name"].fillna("Unclassified").astype(str)
    period_ret = pd.to_numeric(frame.get("period_return_pct"), errors="coerce")
    if period_ret.notna().any():
        frame["return_percentile"] = period_ret.rank(pct=True) * 100.0
    else:
        frame["return_percentile"] = np.nan

    if size_by == "Estimated daily value":
        frame["map_size"] = (
            pd.to_numeric(frame.get("price"), errors="coerce")
            * pd.to_numeric(frame.get("volume_avg_30d"), errors="coerce")
        )
    elif size_by == "Return percentile":
        frame["map_size"] = pd.to_numeric(frame["return_percentile"], errors="coerce")
    elif size_by in {"Return magnitude (%)", "Return magnitude"}:
        frame["map_size"] = period_ret.abs().where(period_ret.notna()).clip(lower=0.05)
    elif size_by == "Equal weight":
        frame["map_size"] = 1.0
    else:
        frame["map_size"] = pd.to_numeric(frame.get(size_column), errors="coerce")
    frame["map_size"] = pd.to_numeric(frame["map_size"], errors="coerce").fillna(0).clip(lower=0)
    frame["map_color"] = pd.to_numeric(frame.get(color_column), errors="coerce")
    frame = frame[frame["map_size"] > 0]

    return {
        "empty": frame.empty,
        "freshness": freshness,
        "range_start": range_start,
        "range_end": range_end,
        "size_by": size_by,
        "color_by": color_by,
        "nodes": _frame_records(frame),
    }


@app.get("/api/sectors")
def get_sectors(
    range: str = "1Y",
    start: str | None = None,
    end: str | None = None,
) -> dict[str, Any]:
    db = _db_path()
    market = load_latest_market_snapshot(db)
    instruments = load_instruments(db)
    freshness = _freshness_info(market)
    earliest, _ = load_price_date_bounds(db)
    range_start, range_end = _range_bounds(range, start, end, _clean_value(earliest))

    if market.empty:
        return {"freshness": freshness, "range_start": range_start, "range_end": range_end, "sectors": []}

    symbols = _universe_symbols(market, instruments)
    frame = market[market["symbol"].astype(str).isin(symbols)].copy()
    perf = _period_performance(market, symbols, range, range_start, range_end)
    frame = frame.merge(perf, on="symbol", how="left")
    frame["sector_name"] = frame["sector_name"].fillna("Unclassified").astype(str)
    frame["period_return_pct"] = pd.to_numeric(frame["period_return_pct"], errors="coerce")
    frame["market_cap"] = pd.to_numeric(frame["market_cap"], errors="coerce")
    frame["volume_avg_30d"] = pd.to_numeric(frame["volume_avg_30d"], errors="coerce")
    frame["is_advancing"] = np.where(
        frame["period_return_pct"].notna(),
        (frame["period_return_pct"] > 0).astype(float),
        np.nan,
    )

    rollup = (
        frame.groupby("sector_name", dropna=False, as_index=False)
        .agg(
            period_return_pct=("period_return_pct", "mean"),
            market_cap=("market_cap", "sum"),
            avg_volume_30d=("volume_avg_30d", "sum"),
            advancing_share=("is_advancing", "mean"),
            symbols=("symbol", "nunique"),
        )
        .sort_values("period_return_pct", ascending=False)
    )
    rollup["advancing_share_pct"] = rollup["advancing_share"] * 100
    return {
        "freshness": freshness,
        "range_start": range_start,
        "range_end": range_end,
        "sectors": _frame_records(rollup),
    }


@app.get("/api/sectors/{sector_name:path}")
def get_sector_detail(
    sector_name: str,
    range: str = "1Y",
    start: str | None = None,
    end: str | None = None,
    weighting: str = "equal",
    benchmark: str = "None",
    corr_count: int = Query(default=10, ge=5, le=50),
) -> dict[str, Any]:
    db = _db_path()
    market = load_latest_market_snapshot(db)
    instruments = load_instruments(db)
    freshness = _freshness_info(market)
    earliest, _ = load_price_date_bounds(db)
    range_start, range_end = _range_bounds(range, start, end, _clean_value(earliest))

    symbols = _sector_symbols(market, sector_name)
    if not symbols:
        raise HTTPException(status_code=404, detail=f"Sector '{sector_name}' not found")

    members = market[market["symbol"].astype(str).isin(symbols)].copy()
    members = _attach_names(members, instruments)
    for col in ("market_cap", "price", "change_pct", "pe_ratio", "dividend_yield", "volume_avg_30d"):
        if col in members:
            members[col] = pd.to_numeric(members[col], errors="coerce")
    perf = _period_performance(market, symbols, range, range_start, range_end)
    members = members.merge(perf, on="symbol", how="left")
    if range == "1D":
        members["period_return_pct"] = members["period_return_pct"].fillna(members["change_pct"])

    if range == "1D" and "traded_today" in members:
        active = members[members["traded_today"].fillna(False).astype(bool)]
    else:
        active = members
    active = active[active["period_return_pct"].notna()]
    advances = int((active["period_return_pct"] > 0).sum())
    declines = int((active["period_return_pct"] < 0).sum())
    up_share = advances / len(active) * 100 if len(active) else None

    chart_start = range_start
    if range == "1D":
        chart_start = (date.fromisoformat(range_end) - timedelta(days=180)).isoformat()
    history = load_prices(symbols, chart_start, range_end, db_path=db)
    cap_map = market.set_index("symbol")["market_cap"].to_dict() if "market_cap" in market else {}
    weight_mode = "cap" if weighting == "cap" else "equal"
    index_df = build_weighted_index(history, members.set_index("symbol")["market_cap"].to_dict(), weight_mode)

    benchmark_series: list[dict[str, Any]] = []
    benchmark_label = ""
    if benchmark == "Synthetic market":
        peers = market["symbol"].astype(str).tolist()
        bench_prices = load_prices(peers, chart_start, range_end, db_path=db)
        bench_idx = build_weighted_index(bench_prices, cap_map, weight_mode)
        benchmark_series = _frame_records(bench_idx)
        benchmark_label = "PSX synthetic market"
    elif benchmark and benchmark != "None":
        peer_symbols = _sector_symbols(market, benchmark)
        if peer_symbols:
            bench_prices = load_prices(peer_symbols, chart_start, range_end, db_path=db)
            bench_idx = build_weighted_index(bench_prices, cap_map, weight_mode)
            benchmark_series = _frame_records(bench_idx)
            benchmark_label = benchmark

    lookback_start = (date.fromisoformat(range_end) - timedelta(days=450)).isoformat()
    technical = load_prices(symbols, lookback_start, range_end, db_path=db)
    above50 = above200 = total_with_history = near_high = near_low = 0
    if not technical.empty:
        enriched_parts = [add_indicators(one) for _, one in technical.groupby("symbol", sort=False)]
        tech_all = pd.concat(enriched_parts, ignore_index=True)
        latest = tech_all.sort_values("date").groupby("symbol").tail(1)
        total_with_history = len(latest)
        above50 = int((latest["close"] >= latest["sma_50"]).sum())
        above200 = int((latest["close"] >= latest["sma_200"]).sum())
    extremes = _price_ranges(symbols, range_end)
    if not extremes.empty:
        near_high = int((extremes["distance_from_high_pct"] >= -0.5).sum())
        near_low = int((extremes["distance_from_low_pct"] <= 0.5).sum())
        members = members.merge(
            extremes[["symbol", "52w_high", "52w_low", "distance_from_high_pct", "distance_from_low_pct"]],
            on="symbol",
            how="left",
        )

    top_symbols = members.sort_values("market_cap", ascending=False)["symbol"].astype(str).head(corr_count).tolist()
    corr_start = (date.fromisoformat(range_end) - timedelta(days=370)).isoformat()
    corr_prices = load_prices(top_symbols, corr_start, range_end, db_path=db)
    corr = correlation_matrix(corr_prices)
    corr_payload = {
        "symbols": list(corr.columns) if not corr.empty else [],
        "matrix": [[_clean_value(v) for v in row] for row in corr.values] if not corr.empty else [],
    }

    return {
        "sector": sector_name,
        "freshness": freshness,
        "range_start": range_start,
        "range_end": range_end,
        "available_sectors": _sector_names(market),
        "summary": {
            "constituents": len(members),
            "range_return_pct": _clean_value(members["period_return_pct"].mean()),
            "market_cap_total": _clean_value(members["market_cap"].sum(min_count=1)),
            "avg_pe": _clean_value(
                _robust_sector_metric(members["pe_ratio"], members.get("market_cap"), 0.0, 250.0)
                if "pe_ratio" in members
                else None
            ),
            "avg_dividend_yield": _clean_value(
                _robust_sector_metric(members["dividend_yield"], members.get("market_cap"), -0.001, 50.0)
                if "dividend_yield" in members
                else None
            ),
            "advancing_share_pct": _clean_value(up_share),
            "advances": advances,
            "declines": declines,
            "avg_volume_30d": _clean_value(members["volume_avg_30d"].sum(min_count=1)),
        },
        "index_series": _frame_records(index_df),
        "benchmark_series": benchmark_series,
        "benchmark_label": benchmark_label,
        "breadth": {
            "above50": above50,
            "above200": above200,
            "total_with_history": total_with_history,
            "near_high": near_high,
            "near_low": near_low,
        },
        "correlation": corr_payload,
        "constituents": _frame_records(members.sort_values("market_cap", ascending=False)),
    }


@app.get("/api/stocks/{symbol}")
def get_stock_detail(
    symbol: str,
    range: str = "1Y",
    start: str | None = None,
    end: str | None = None,
    peer: str | None = None,
) -> dict[str, Any]:
    db = _db_path()
    sym = symbol.strip().upper()
    instruments = load_instruments(db)
    market = load_latest_market_snapshot(db)
    freshness = _freshness_info(market)
    earliest, _ = load_price_date_bounds(db)
    range_start, range_end = _range_bounds(range, start, end, _clean_value(earliest))

    cat_row = instruments[instruments["symbol"].astype(str) == sym] if not instruments.empty else pd.DataFrame()
    quote_row = market[market["symbol"].astype(str) == sym] if not market.empty else pd.DataFrame()
    if cat_row.empty and quote_row.empty:
        raise HTTPException(status_code=404, detail=f"Symbol '{sym}' not found")

    name = str(cat_row.iloc[0]["name"]) if not cat_row.empty else sym
    sector = (
        str(quote_row.iloc[0]["sector_name"])
        if not quote_row.empty and pd.notna(quote_row.iloc[0].get("sector_name"))
        else (str(cat_row.iloc[0]["sector"]) if not cat_row.empty else "Unclassified")
    )
    quote = quote_row.iloc[0].to_dict() if not quote_row.empty else {}

    full_history = sanitize_ohlc(load_prices([sym], None, range_end, db_path=db))
    if full_history.empty:
        return {
            "symbol": sym,
            "name": name,
            "sector": sector,
            "freshness": freshness,
            "range_start": range_start,
            "range_end": range_end,
            "has_history": False,
            "quote": {str(k): _clean_value(v) for k, v in quote.items()},
        }

    start_with_indicators = (
        (date.fromisoformat(range_start) - timedelta(days=420)).isoformat()
        if range_start > "1990-01-01"
        else range_start
    )
    history = load_prices([sym], start_with_indicators, range_end, db_path=db)
    enriched = _enrich_company_indicators(history)
    visible = enriched[enriched["date"] >= pd.Timestamp(range_start)] if range_start > "1990-01-01" else enriched
    if range == "1D" and visible.empty:
        visible = enriched.tail(1)

    summary_stats = summarize(visible)
    last = enriched.iloc[-1]
    snap_date = _snapshot_local_date(market)
    win_ret = _history_window_return(full_history, range, range_start, range_end, quote, snap_date)
    selected_range_return = win_ret["return_pct"]
    close_price = _finite(quote.get("price")) or float(last["close"])
    last52 = full_history.sort_values("date").tail(252)
    range_high = float(last52["high"].max()) if "high" in last52 and last52["high"].notna().any() else float(last52["close"].max())
    range_low = float(last52["low"].min()) if "low" in last52 and last52["low"].notna().any() else float(last52["close"].min())

    peer_symbols = _sector_symbols(market, sector)
    compare_candidates = [c for c in peer_symbols if c != sym]

    peer_overlay_series: list[dict[str, Any]] = []
    if peer and peer != "None":
        peer_sym = peer.strip().upper()
        combined = load_prices([sym, peer_sym], range_start, range_end, db_path=db)
        if not combined.empty:
            combined = combined.sort_values(["symbol", "date"])
            combined["indexed"] = combined.groupby("symbol")["close"].transform(lambda v: v / v.iloc[0] * 100)
            pivoted = combined.pivot(index="date", columns="symbol", values="indexed").reset_index()
            peer_overlay_series = _frame_records(pivoted)

    today = date.today()
    five_year_start = (today - timedelta(days=1826)).isoformat()
    sector_history = load_prices(peer_symbols, five_year_start, range_end, db_path=db) if peer_symbols else pd.DataFrame()
    kse100_history = load_index_prices(["KSE100"], (today - timedelta(days=1900)).isoformat(), range_end, db_path=db)
    market_symbols = (
        market.sort_values("market_cap", ascending=False)["symbol"].astype(str).head(80).tolist()
        if not market.empty and kse100_history.empty
        else []
    )
    market_history = load_prices(market_symbols, five_year_start, range_end, db_path=db) if market_symbols else pd.DataFrame()
    caps = market.set_index("symbol")["market_cap"].to_dict() if "market_cap" in market else {}
    sector_index = build_weighted_index(sector_history, caps, "cap") if not sector_history.empty else pd.DataFrame()
    market_index = build_weighted_index(market_history, caps, "cap") if not market_history.empty else pd.DataFrame()
    sector_quotes = market[market["symbol"].astype(str).isin(peer_symbols)] if not market.empty else pd.DataFrame()
    daily_sector = _weighted_snapshot_return(sector_quotes)
    daily_market = _weighted_snapshot_return(market)
    if not kse100_history.empty and len(kse100_history) >= 2:
        k_sorted = kse100_history.sort_values("date")
        k_prev = _finite(k_sorted.iloc[-2]["close"])
        k_curr = _finite(k_sorted.iloc[-1]["close"])
        if k_prev and k_curr and k_prev > 0:
            daily_market = (k_curr / k_prev - 1.0) * 100.0

    windows = [
        ("1D", today),
        ("1W", today - timedelta(days=10)),
        ("1M", today - timedelta(days=30)),
        ("3M", today - timedelta(days=91)),
        ("6M", today - timedelta(days=183)),
        ("YTD", date(today.year, 1, 1)),
        ("1Y", today - timedelta(days=365)),
        ("3Y", today - timedelta(days=1095)),
        ("5Y", today - timedelta(days=1826)),
    ]
    return_rows = []
    for label, cutoff in windows:
        if label == "1D":
            s_ret = _finite(quote.get("change_pct"))
            sec_ret = _finite(daily_sector)
            mkt_ret = _finite(daily_market)
        else:
            s_ret = _price_return_since(full_history, cutoff, live_price=close_price, snap_date=snap_date)
            sec_ret = _return_since_index(sector_index, cutoff)
            mkt_ret = (
                _price_return_since(kse100_history, cutoff)
                if not kse100_history.empty
                else _return_since_index(market_index, cutoff)
            )
        return_rows.append(
            {
                "period": label,
                "stock_return": _clean_value(s_ret),
                "sector_return": _clean_value(sec_ret),
                "market_return": _clean_value(mkt_ret),
            }
        )
    if range not in {"1D", "1W", "1M", "3M", "6M", "YTD", "1Y", "3Y", "5Y"}:
        return_rows.append(
            {
                "period": f"Selected ({range})",
                "stock_return": _clean_value(selected_range_return),
                "sector_return": _clean_value(_return_since_index(sector_index, date.fromisoformat(range_start))),
                "market_return": _clean_value(_return_since_index(market_index, date.fromisoformat(range_start))),
            }
        )

    peers_table: list[dict[str, Any]] = []
    if peer_symbols:
        peers_df = _performance_board(market, peer_symbols, range, range_start, range_end)
        peers_df = _attach_names(peers_df, instruments)
        peers_df = peers_df.sort_values("period_return_pct", ascending=False)
        peers_table = _frame_records(peers_df)

    monthly = full_history.copy().sort_values("date")
    monthly["month"] = monthly["date"].dt.month
    monthly["year"] = monthly["date"].dt.year
    monthly = monthly.groupby(["year", "month"], as_index=False).agg(first=("close", "first"), last=("close", "last"))
    monthly["return_pct"] = (monthly["last"] / monthly["first"] - 1) * 100
    seasonality: list[dict[str, Any]] = _frame_records(monthly[["year", "month", "return_pct"]])

    return {
        "symbol": sym,
        "name": name,
        "sector": sector,
        "has_history": True,
        "freshness": freshness,
        "range": range,
        "range_start": range_start,
        "range_end": range_end,
        "quote": {str(k): _clean_value(v) for k, v in quote.items()},
        "metrics": {
            "last_price": _clean_value(close_price),
            "daily_change_pct": _clean_value(quote.get("change_pct")),
            "selected_range_return_pct": _clean_value(selected_range_return),
            "volatility_pct": _clean_value(summary_stats["volatility_pct"]),
            "sessions": summary_stats["sessions"],
            "market_cap": _clean_value(quote.get("market_cap")),
            "pe_ratio": _clean_value(quote.get("pe_ratio")),
            "dividend_yield": _clean_value(quote.get("dividend_yield")),
            "volume_avg_30d": _clean_value(quote.get("volume_avg_30d")),
            "range_52w_low": _clean_value(range_low),
            "range_52w_high": _clean_value(range_high),
            "latest_rsi_14": _clean_value(last.get("rsi_14")),
            "latest_sma_20": _clean_value(last.get("sma_20")),
            "latest_sma_50": _clean_value(last.get("sma_50")),
            "latest_sma_200": _clean_value(last.get("sma_200")),
            "latest_macd": _clean_value(last.get("macd")),
        },
        "bars": _frame_records(visible),
        "peer_candidates": compare_candidates[:100],
        "peer_overlay": peer_overlay_series,
        "returns_comparison": return_rows,
        "peer_leaders": peers_table,
        "seasonality": seasonality,
    }


def _r(value: object, digits: int = 2) -> Any:
    num = _finite(value)
    if num is None:
        return None
    return round(num, digits)


def _build_stock_ai_context(
    symbol: str,
    range_preset: str,
    start: str | None,
    end: str | None,
) -> tuple[dict[str, Any], str]:
    db = _db_path()
    sym = symbol.strip().upper()
    instruments = load_instruments(db)
    market = load_latest_market_snapshot(db)
    freshness = _freshness_info(market)
    earliest, _ = load_price_date_bounds(db)
    range_start, range_end = _range_bounds(range_preset, start, end, _clean_value(earliest))

    cat_row = instruments[instruments["symbol"].astype(str) == sym] if not instruments.empty else pd.DataFrame()
    quote_row = market[market["symbol"].astype(str) == sym] if not market.empty else pd.DataFrame()
    if cat_row.empty and quote_row.empty:
        raise HTTPException(status_code=404, detail=f"Symbol '{sym}' not found")

    name = str(cat_row.iloc[0]["name"]) if not cat_row.empty else sym
    sector = (
        str(quote_row.iloc[0]["sector_name"])
        if not quote_row.empty and pd.notna(quote_row.iloc[0].get("sector_name"))
        else (str(cat_row.iloc[0]["sector"]) if not cat_row.empty else "Unclassified")
    )
    quote = quote_row.iloc[0].to_dict() if not quote_row.empty else {}

    full_history = sanitize_ohlc(load_prices([sym], None, range_end, db_path=db))
    start_with_indicators = (
        (date.fromisoformat(range_start) - timedelta(days=420)).isoformat()
        if range_start > "1990-01-01"
        else range_start
    )
    history = load_prices([sym], start_with_indicators, range_end, db_path=db) if not full_history.empty else pd.DataFrame()

    fundamentals = {
        "price": _r(quote.get("price")),
        "daily_change_pct": _r(quote.get("change_pct")),
        "market_cap": _clean_value(quote.get("market_cap")),
        "pe_ratio": _r(quote.get("pe_ratio")),
        "dividend_yield_pct": _r(quote.get("dividend_yield")),
        "volume_avg_30d": _clean_value(quote.get("volume_avg_30d")),
        "free_float": _clean_value(quote.get("free_float")),
        "traded_today": _clean_value(quote.get("traded_today")),
    }

    if history.empty:
        ctx = {
            "scope": "stock",
            "symbol": sym,
            "name": name,
            "sector": sector,
            "freshness": freshness["label"],
            "range": range_preset,
            "range_start": range_start,
            "range_end": range_end,
            "has_history": False,
            "fundamentals": fundamentals,
            "caveat": "No daily price history is stored locally for this symbol yet.",
        }
        return ctx, f"Stock · {sym}"

    enriched = _enrich_company_indicators(history)
    visible = enriched[enriched["date"] >= pd.Timestamp(range_start)] if range_start > "1990-01-01" else enriched
    if visible.empty:
        visible = enriched.tail(1)
    summary_stats = summarize(visible)
    last = enriched.iloc[-1]
    snap_date = _snapshot_local_date(market)
    win_ret = _history_window_return(full_history, range_preset, range_start, range_end, quote, snap_date)
    selected_range_return = win_ret["return_pct"]
    close_price = _finite(quote.get("price")) or _finite(last["close"])
    last52 = full_history.sort_values("date").tail(252)
    high52 = (
        float(last52["high"].max())
        if "high" in last52 and last52["high"].notna().any()
        else float(last52["close"].max())
    )
    low52 = (
        float(last52["low"].min())
        if "low" in last52 and last52["low"].notna().any()
        else float(last52["close"].min())
    )
    dist_high = ((close_price / high52 - 1) * 100) if close_price and high52 else None
    dist_low = ((close_price / low52 - 1) * 100) if close_price and low52 else None

    flagged_bars = int(visible["is_anomaly"].fillna(0).astype(int).sum()) if "is_anomaly" in visible else 0
    max_drawdown = _finite(visible["drawdown_pct"].min()) if "drawdown_pct" in visible else None

    recent_bars = []
    for row in visible.tail(5).to_dict("records"):
        recent_bars.append(
            {
                "date": _clean_value(row.get("date")),
                "open": _r(row.get("open")),
                "high": _r(row.get("high")),
                "low": _r(row.get("low")),
                "close": _r(row.get("close")),
                "volume": _clean_value(row.get("volume")),
                "daily_return_pct": _r(row.get("daily_return_pct")),
                "is_anomaly": bool(row.get("is_anomaly", 0)),
            }
        )

    peer_symbols = [s for s in _sector_symbols(market, sector) if s != sym]
    peer_snapshot: list[dict[str, Any]] = []
    if peer_symbols:
        peers_df = _performance_board(market, peer_symbols, range_preset, range_start, range_end)
        peers_df["market_cap"] = pd.to_numeric(peers_df.get("market_cap"), errors="coerce")
        peers_df = peers_df.sort_values("market_cap", ascending=False).head(5)
        for row in peers_df.to_dict("records"):
            peer_snapshot.append(
                {
                    "symbol": row.get("symbol"),
                    "price": _r(row.get("price")),
                    "period_return_pct": _r(row.get("period_return_pct")),
                    "pe_ratio": _r(row.get("pe_ratio")),
                    "dividend_yield_pct": _r(row.get("dividend_yield")),
                }
            )

    has_corp_action = float(win_ret.get("max_day_jump") or 0.0) > _CORP_ACTION_JUMP_THRESHOLD
    perf_payload: dict[str, Any] = {
        "latest_close": _r(close_price),
        "selected_range_return_pct": _r(selected_range_return),
        "psx_screener_1y_return_pct": _r(quote.get("change_1y_pct")),
        "annualized_volatility_pct": _r(summary_stats["volatility_pct"]),
        "max_drawdown_pct": _r(max_drawdown),
        "52w_low": _r(low52),
        "52w_high": _r(high52),
        "distance_from_52w_high_pct": _r(dist_high),
        "distance_from_52w_low_pct": _r(dist_low),
    }
    if has_corp_action:
        perf_payload["unadjusted_corporate_action_warning"] = True
        perf_payload["max_single_day_move_pct"] = _r(float(win_ret["max_day_jump"]) * 100.0)

    ctx = {
        "scope": "stock",
        "symbol": sym,
        "name": name,
        "sector": sector,
        "freshness": freshness["label"],
        "prices_latest_date": win_ret.get("prices_latest_date"),
        "stale_history_reconciled_with_snapshot": bool(win_ret.get("stale_reconciled")),
        "range": range_preset,
        "range_start": range_start,
        "range_end": range_end,
        "has_history": True,
        "sessions_in_window": summary_stats["sessions"],
        "flagged_anomaly_bars": flagged_bars,
        "fundamentals": fundamentals,
        "performance": perf_payload,
        "technicals_latest": {
            "date": _clean_value(last.get("date")),
            "sma_20": _r(last.get("sma_20")),
            "sma_50": _r(last.get("sma_50")),
            "sma_200": _r(last.get("sma_200")),
            "ema_20": _r(last.get("ema_20")),
            "bb_high": _r(last.get("bb_high")),
            "bb_low": _r(last.get("bb_low")),
            "rsi_14": _r(last.get("rsi_14")),
            "macd": _r(last.get("macd"), 3),
            "macd_signal": _r(last.get("macd_signal"), 3),
            "macd_histogram": _r(last.get("macd_histogram"), 3),
            "stochastic": _r(last.get("stochastic")),
            "atr_14": _r(last.get("atr_14")),
            "volume_avg_20": _clean_value(last.get("volume_avg20")),
        },
        "recent_5_bars": recent_bars,
        "top_sector_peers": peer_snapshot,
    }
    return ctx, f"Stock · {sym} · {range_preset}"


def _build_sector_ai_context(
    sector_name: str | None,
    range_preset: str,
    start: str | None,
    end: str | None,
) -> tuple[dict[str, Any], str]:
    db = _db_path()
    market = load_latest_market_snapshot(db)
    instruments = load_instruments(db)
    freshness = _freshness_info(market)
    earliest, _ = load_price_date_bounds(db)
    range_start, range_end = _range_bounds(range_preset, start, end, _clean_value(earliest))

    if market.empty:
        return {"scope": "sector", "empty": True, "freshness": freshness["label"]}, "Sectors"

    if not sector_name:
        symbols = _universe_symbols(market, instruments)
        frame = market[market["symbol"].astype(str).isin(symbols)].copy()
        perf = _period_performance(market, symbols, range_preset, range_start, range_end)
        frame = frame.merge(perf, on="symbol", how="left")
        frame["sector_name"] = frame["sector_name"].fillna("Unclassified").astype(str)
        frame["period_return_pct"] = pd.to_numeric(frame["period_return_pct"], errors="coerce")
        frame["market_cap"] = pd.to_numeric(frame["market_cap"], errors="coerce")
        rollup = (
            frame.groupby("sector_name", as_index=False)
            .agg(
                period_return_pct=("period_return_pct", "mean"),
                market_cap=("market_cap", "sum"),
                constituents=("symbol", "nunique"),
            )
            .sort_values("period_return_pct", ascending=False)
        )
        rows = [
            {
                "sector": r["sector_name"],
                "avg_return_pct": _r(r["period_return_pct"]),
                "market_cap": _clean_value(r["market_cap"]),
                "constituents": int(r["constituents"]),
            }
            for r in rollup.to_dict("records")
        ]
        ctx = {
            "scope": "sector_rotation",
            "freshness": freshness["label"],
            "range": range_preset,
            "range_start": range_start,
            "range_end": range_end,
            "sector_count": len(rows),
            "top_sectors": rows[:10],
            "bottom_sectors": list(reversed(rows[-8:])) if len(rows) > 10 else [],
        }
        return ctx, f"All Sectors · {range_preset}"

    symbols = _sector_symbols(market, sector_name)
    if not symbols:
        raise HTTPException(status_code=404, detail=f"Sector '{sector_name}' not found")

    members = market[market["symbol"].astype(str).isin(symbols)].copy()
    members = _attach_names(members, instruments)
    for col in ("market_cap", "price", "change_pct", "pe_ratio", "dividend_yield", "volume_avg_30d"):
        if col in members:
            members[col] = pd.to_numeric(members[col], errors="coerce")
    perf = _period_performance_detailed(market, symbols, range_preset, range_start, range_end)
    members = members.merge(perf, on="symbol", how="left")
    if range_preset == "1D":
        members["period_return_pct"] = members["period_return_pct"].fillna(members["change_pct"])
    members["period_return_pct"] = pd.to_numeric(members["period_return_pct"], errors="coerce")
    members["max_day_jump"] = pd.to_numeric(members.get("max_day_jump"), errors="coerce").fillna(0.0)

    lookback_start = (date.fromisoformat(range_end) - timedelta(days=450)).isoformat()
    technical = load_prices(symbols, lookback_start, range_end, db_path=db)
    above50 = above200 = total_with_history = 0
    if not technical.empty:
        enriched_parts = [add_indicators(one) for _, one in technical.groupby("symbol", sort=False)]
        tech_all = pd.concat(enriched_parts, ignore_index=True)
        latest = tech_all.sort_values("date").groupby("symbol").tail(1)
        total_with_history = len(latest)
        above50 = int((latest["close"] >= latest["sma_50"]).sum())
        above200 = int((latest["close"] >= latest["sma_200"]).sum())

    valid_ret = members[members["period_return_pct"].notna()].copy()
    clean_mask = valid_ret["max_day_jump"] <= _CORP_ACTION_JUMP_THRESHOLD
    clean_ret = valid_ret[clean_mask].copy() if clean_mask.any() else valid_ret.copy()
    clean_caps = pd.to_numeric(clean_ret.get("market_cap"), errors="coerce").fillna(0.0).clip(lower=0.0)
    cap_weighted_ret = (
        float(np.average(clean_ret["period_return_pct"], weights=clean_caps))
        if not clean_ret.empty and clean_caps.sum() > 0
        else (float(clean_ret["period_return_pct"].mean()) if not clean_ret.empty else None)
    )
    ranked = clean_ret.sort_values("period_return_pct", ascending=False)
    def _pick(df: pd.DataFrame) -> list[dict[str, Any]]:
        return [
            {
                "symbol": r.get("symbol"),
                "name": r.get("name"),
                "price": _r(r.get("price")),
                "period_return_pct": _r(r.get("period_return_pct")),
                "pe_ratio": _r(r.get("pe_ratio")),
                "market_cap": _clean_value(r.get("market_cap")),
            }
            for r in df.to_dict("records")
        ]

    ctx = {
        "scope": "sector",
        "sector": sector_name,
        "freshness": freshness["label"],
        "range": range_preset,
        "range_start": range_start,
        "range_end": range_end,
        "summary": {
            "constituents": len(members),
            "cap_weighted_return_pct": _r(cap_weighted_ret),
            "median_return_pct": _r(clean_ret["period_return_pct"].median() if not clean_ret.empty else None),
            "equal_avg_return_pct": _r(clean_ret["period_return_pct"].mean() if not clean_ret.empty else None),
            "cap_weighted_1d_pct": _r(_weighted_snapshot_return(members)),
            "market_cap_total": _clean_value(members["market_cap"].sum(min_count=1)),
            "avg_pe": _r(
                _robust_sector_metric(members["pe_ratio"], members.get("market_cap"), 0.0, 250.0)
                if "pe_ratio" in members
                else None
            ),
            "avg_dividend_yield_pct": _r(
                _robust_sector_metric(members["dividend_yield"], members.get("market_cap"), -0.001, 50.0)
                if "dividend_yield" in members
                else None
            ),
            "above_sma50": above50,
            "above_sma200": above200,
            "with_history": total_with_history,
        },
        "leaders": _pick(ranked.head(6)),
        "laggards": _pick(ranked.tail(5).iloc[::-1]) if len(ranked) > 6 else [],
    }
    return ctx, f"Sector · {sector_name} · {range_preset}"


def _build_compare_ai_context(
    entities: list[str],
    range_preset: str,
    start: str | None,
    end: str | None,
) -> tuple[dict[str, Any], str]:
    db = _db_path()
    market = load_latest_market_snapshot(db)
    freshness = _freshness_info(market)
    earliest, _ = load_price_date_bounds(db)
    range_start, range_end = _range_bounds(range_preset, start, end, _clean_value(earliest))

    stock_symbols = set(market["symbol"].astype(str).tolist()) if not market.empty else set()
    sectors = set(_sector_names(market))
    valid_tokens: list[tuple[str, str]] = []
    for token in entities:
        kind, _, value = token.strip().partition(":")
        if (kind == "stock" and value in stock_symbols) or (kind == "sector" and value in sectors):
            if (kind, value) not in valid_tokens:
                valid_tokens.append((kind, value))

    if not valid_tokens:
        return {
            "scope": "compare",
            "freshness": freshness["label"],
            "range": range_preset,
            "entities": [],
            "note": "Compare tray is currently empty.",
        }, f"Compare · Empty"

    cap_map = market.set_index("symbol")["market_cap"].to_dict() if "market_cap" in market else {}
    compared_items: list[dict[str, Any]] = []
    for kind, value in valid_tokens:
        if range_preset == "1D":
            if kind == "stock":
                row = market[market["symbol"].astype(str) == value]
                ret = _finite(row.iloc[0].get("change_pct")) if not row.empty else None
            else:
                syms = _sector_symbols(market, value)
                row = market[market["symbol"].astype(str).isin(syms)]
                ret = _finite(pd.to_numeric(row.get("change_pct"), errors="coerce").mean()) if not row.empty else None
            compared_items.append(
                {"token": f"{kind}:{value}", "kind": kind, "name": value, "return_pct": _r(ret)}
            )
        else:
            syms = [value] if kind == "stock" else _sector_symbols(market, value)
            prices = load_prices(syms, range_start, range_end, db_path=db)
            idx = build_weighted_index(prices, cap_map, "equal")
            if idx.empty:
                compared_items.append({"token": f"{kind}:{value}", "kind": kind, "name": value, "return_pct": None})
            else:
                daily = idx["index"].pct_change().dropna()
                vol = float(daily.std() * np.sqrt(252) * 100) if len(daily) > 1 else None
                peak = idx["index"].cummax()
                max_dd = float(((idx["index"] / peak) - 1).min() * 100) if not idx.empty else None
                compared_items.append(
                    {
                        "token": f"{kind}:{value}",
                        "kind": kind,
                        "name": value,
                        "latest_date": _clean_value(idx.iloc[-1]["date"]),
                        "return_pct": _r(idx.iloc[-1]["return_pct"]),
                        "annualized_volatility_pct": _r(vol),
                        "max_drawdown_pct": _r(max_dd),
                        "sessions": int(len(idx)),
                    }
                )

    compared_items.sort(key=lambda item: (item.get("return_pct") is None, -(item.get("return_pct") or 0)))
    return {
        "scope": "compare",
        "freshness": freshness["label"],
        "range": range_preset,
        "range_start": range_start,
        "range_end": range_end,
        "compared": compared_items,
    }, f"Compare ({len(valid_tokens)}) · {range_preset}"


def _build_market_ai_context(
    range_preset: str,
    start: str | None,
    end: str | None,
) -> tuple[dict[str, Any], str]:
    db = _db_path()
    market = load_latest_market_snapshot(db)
    instruments = load_instruments(db)
    freshness = _freshness_info(market)
    earliest, _ = load_price_date_bounds(db)
    range_start, range_end = _range_bounds(range_preset, start, end, _clean_value(earliest))

    if market.empty:
        return {"scope": "market", "empty": True, "freshness": freshness["label"]}, "Market Overview"

    symbols = _universe_symbols(market, instruments)
    board = market[market["symbol"].astype(str).isin(symbols)].copy()
    detailed = _period_performance_detailed(market, symbols, range_preset, range_start, range_end)
    board = board.merge(detailed, on="symbol", how="left")
    board = _attach_names(board, instruments)
    board["period_return_pct"] = pd.to_numeric(board["period_return_pct"], errors="coerce")
    board["max_day_jump"] = pd.to_numeric(board.get("max_day_jump"), errors="coerce").fillna(0.0)
    active = board[board["traded_today"].fillna(False).astype(bool)].copy() if (range_preset == "1D" and "traded_today" in board) else board.copy()
    active = active[active["period_return_pct"].notna()].copy()

    clean_mask = active["max_day_jump"] <= _CORP_ACTION_JUMP_THRESHOLD
    corp_outliers = active[~clean_mask].copy()
    clean = active[clean_mask].copy() if clean_mask.any() else active.copy()

    up = int((active["period_return_pct"] > 0).sum())
    down = int((active["period_return_pct"] < 0).sum())
    flat = int((active["period_return_pct"] == 0).sum())

    sector_df = clean.copy()
    sector_df["sector_name"] = sector_df["sector_name"].fillna("Unclassified").astype(str)
    sector_agg = (
        sector_df.groupby("sector_name", as_index=False)
        .agg(avg_return_pct=("period_return_pct", "mean"), constituents=("symbol", "nunique"))
        .sort_values("avg_return_pct", ascending=False)
    )
    sector_rows = [
        {
            "sector": r["sector_name"],
            "avg_return_pct": _r(r["avg_return_pct"]),
            "constituents": int(r["constituents"]),
        }
        for r in sector_agg.to_dict("records")
    ]

    ranked = clean.sort_values("period_return_pct", ascending=False)
    def _movers(df: pd.DataFrame) -> list[dict[str, Any]]:
        return [
            {
                "symbol": r.get("symbol"),
                "name": r.get("name"),
                "sector": r.get("sector_name"),
                "price": _r(r.get("price")),
                "period_return_pct": _r(r.get("period_return_pct")),
            }
            for r in df.to_dict("records")
        ]

    caps = pd.to_numeric(clean["market_cap"], errors="coerce").fillna(0)
    rets = clean["period_return_pct"].fillna(0)
    cap_weighted = float(np.average(rets, weights=caps)) if caps.sum() > 0 else None
    equal_weighted = float(rets.mean()) if not rets.empty else None
    median_ret = float(rets.median()) if not rets.empty else None

    benchmark_indices: list[dict[str, Any]] = []
    idx_names = ["KSE100", "ALLSHR", "KSE30", "KMI30"]
    if range_preset == "1D":
        idx_hist = load_index_prices(idx_names, (date.today() - timedelta(days=30)).isoformat(), range_end, db_path=db)
        if not idx_hist.empty:
            for idx_sym in idx_names:
                sub = idx_hist[idx_hist["symbol"].astype(str) == idx_sym].sort_values("date")
                if len(sub) >= 2:
                    prev_c = _finite(sub.iloc[-2]["close"])
                    curr_c = _finite(sub.iloc[-1]["close"])
                    if prev_c and curr_c and prev_c > 0:
                        benchmark_indices.append(
                            {
                                "symbol": idx_sym,
                                "latest_date": _clean_value(sub.iloc[-1]["date"]),
                                "first_close": _r(prev_c),
                                "latest_close": _r(curr_c),
                                "period_return_pct": _r((curr_c / prev_c - 1.0) * 100.0),
                            }
                        )
    else:
        idx_perf = load_index_range_performance(idx_names, range_start, range_end, db_path=db)
        for row in idx_perf.to_dict("records"):
            benchmark_indices.append(
                {
                    "symbol": row.get("symbol"),
                    "first_date": row.get("first_date"),
                    "latest_date": row.get("last_date"),
                    "first_close": _r(row.get("first_close")),
                    "latest_close": _r(row.get("last_close")),
                    "period_return_pct": _r(row.get("change_pct")),
                }
            )

    corp_outlier_rows = []
    if not corp_outliers.empty:
        corp_outliers["abs_ret"] = corp_outliers["period_return_pct"].abs()
        for row in corp_outliers.sort_values("abs_ret", ascending=False).head(5).to_dict("records"):
            corp_outlier_rows.append(
                {
                    "symbol": row.get("symbol"),
                    "raw_unadjusted_return_pct": _r(row.get("period_return_pct")),
                    "max_single_day_move_pct": _r(float(row.get("max_day_jump") or 0.0) * 100.0),
                }
            )

    prices_latest = (
        _clean_value(active["last_date"].dropna().max())
        if "last_date" in active and active["last_date"].notna().any()
        else None
    )
    reconciled_count = (
        int(active["stale_reconciled"].fillna(False).astype(bool).sum())
        if "stale_reconciled" in active
        else 0
    )

    ctx: dict[str, Any] = {
        "scope": "market",
        "freshness": freshness["label"],
        "prices_latest_date": prices_latest,
        "stale_history_reconciled_count": reconciled_count,
        "range": range_preset,
        "range_start": range_start,
        "range_end": range_end,
        "benchmark_indices": benchmark_indices,
        "breadth": {
            "active_count": len(active),
            "clean_count": len(clean),
            "unadjusted_corp_action_excluded_count": len(corp_outliers),
            "advancers": up,
            "decliners": down,
            "unchanged": flat,
            "net_breadth": up - down,
            "cap_weighted_return_pct": _r(cap_weighted),
            "median_return_pct": _r(median_ret),
            "equal_weighted_avg_return_pct": _r(equal_weighted),
        },
        "top_5_sectors": sector_rows[:5],
        "bottom_5_sectors": list(reversed(sector_rows[-5:])) if len(sector_rows) > 5 else [],
        "top_5_gainers": _movers(ranked.head(5)),
        "top_5_decliners": _movers(ranked.tail(5).iloc[::-1]) if len(ranked) > 5 else [],
    }
    if corp_outlier_rows:
        ctx["unadjusted_corporate_action_outliers"] = corp_outlier_rows
    return ctx, f"Market · {range_preset}"


def _build_ai_context(payload: AiAnalyzeRequest) -> tuple[dict[str, Any], str]:
    if payload.scope == "stock":
        if not payload.symbol:
            raise HTTPException(status_code=400, detail="Symbol is required for stock AI analysis.")
        return _build_stock_ai_context(payload.symbol, payload.range, payload.start, payload.end)
    if payload.scope == "sector":
        return _build_sector_ai_context(payload.sector, payload.range, payload.start, payload.end)
    if payload.scope == "compare":
        return _build_compare_ai_context(payload.entities, payload.range, payload.start, payload.end)
    return _build_market_ai_context(payload.range, payload.start, payload.end)


@app.get("/api/ai/status")
def get_ai_status() -> dict[str, Any]:
    analyzer = GroqAnalyzer()
    models = analyzer.list_chat_models() if analyzer.configured else []
    return {
        "configured": analyzer.configured,
        "key_count": analyzer.key_count,
        "models": models,
        "default_model": models[0] if models else None,
    }


@app.post("/api/ai/analyze")
def post_ai_analyze(payload: AiAnalyzeRequest) -> dict[str, Any]:
    if not payload.messages:
        raise HTTPException(status_code=400, detail="At least one chat message is required.")

    context_data, context_label = _build_ai_context(payload)
    chat_messages = [{"role": m.role, "content": m.content} for m in payload.messages]

    try:
        if payload.agent_mode:
            result = run_psx_agent(
                messages=chat_messages,
                context_data=context_data,
                context_label=context_label,
                db_path=_db_path(),
                model=payload.model,
                analyzer=GroqAnalyzer(),
            )
        else:
            context_json = json.dumps(context_data, separators=(",", ":"), ensure_ascii=False)
            system_prompt = (
                f"{DEFAULT_SYSTEM_PROMPT}\n\n"
                f"Active PSX workspace context ({context_label}):\n"
                f"{context_json}"
            )
            result = GroqAnalyzer().chat(
                messages=chat_messages,
                model=payload.model,
                system_prompt=system_prompt,
            )
            result["tool_trace"] = []
    except Exception as error:
        raise HTTPException(status_code=502, detail=f"AI analysis failed: {error}") from error

    return {
        "scope": payload.scope,
        "context_label": context_label,
        "answer": result["answer"],
        "model": result["model"],
        "usage": result.get("usage") or {},
        "tool_trace": result.get("tool_trace") or [],
        "disclaimer": "Descriptive analysis only — not investment advice.",
        "context_summary": context_data,
    }


@app.post("/api/stocks/{symbol}/analyze")
def post_stock_analyze(symbol: str, payload: AnalyzeRequest) -> dict[str, Any]:
    sym = symbol.strip().upper()
    context_data, _ = _build_stock_ai_context(sym, payload.range, payload.start, payload.end)
    if not context_data.get("has_history"):
        raise HTTPException(status_code=404, detail=f"No daily price history saved for {sym}")

    prompt = (
        f"Question: {payload.question}\n"
        f"Context Data:\n{json.dumps(context_data, separators=(',', ':'), ensure_ascii=False)}"
    )
    try:
        answer = GroqAnalyzer().analyze(prompt)
    except Exception as error:
        raise HTTPException(status_code=502, detail=f"AI analysis failed: {error}") from error
    return {
        "symbol": sym,
        "answer": answer,
        "disclaimer": "Descriptive analysis only — not investment advice.",
        "data_summary": context_data,
    }


@app.get("/api/compare")
def get_compare(
    entities: str = "",
    range: str = "1Y",
    start: str | None = None,
    end: str | None = None,
    weighting: str = "equal",
) -> dict[str, Any]:
    db = _db_path()
    market = load_latest_market_snapshot(db)
    freshness = _freshness_info(market)
    earliest, _ = load_price_date_bounds(db)
    range_start, range_end = _range_bounds(range, start, end, _clean_value(earliest))

    stock_symbols = market["symbol"].astype(str).tolist() if not market.empty else []
    sectors = _sector_names(market)
    tokens = [t.strip() for t in entities.split(",") if ":" in t]

    valid_tokens: list[tuple[str, str]] = []
    for token in tokens:
        kind, _, value = token.partition(":")
        if (kind == "stock" and value in stock_symbols) or (kind == "sector" and value in sectors):
            if (kind, value) not in valid_tokens:
                valid_tokens.append((kind, value))

    if not valid_tokens:
        return {
            "freshness": freshness,
            "range": range,
            "range_start": range_start,
            "range_end": range_end,
            "mode": "1d" if range == "1D" else "series",
            "items": [],
            "series": [],
            "summary": [],
            "available_stocks": stock_symbols,
            "available_sectors": sectors,
        }

    if range == "1D":
        rows = []
        for kind, value in valid_tokens:
            if kind == "stock":
                quote = market[market["symbol"].astype(str) == value]
                change = _finite(quote.iloc[0].get("change_pct")) if not quote.empty else None
            else:
                syms = _sector_symbols(market, value)
                quote = market[market["symbol"].astype(str).isin(syms)]
                change = _finite(pd.to_numeric(quote.get("change_pct"), errors="coerce").mean()) if not quote.empty else None
            if change is not None:
                rows.append({"token": f"{kind}:{value}", "entity": f"{kind.title()} · {value}", "return_pct": change})
        rows.sort(key=lambda r: r["return_pct"], reverse=True)
        return {
            "freshness": freshness,
            "range": range,
            "range_start": range_start,
            "range_end": range_end,
            "mode": "1d",
            "items": rows,
            "series": [],
            "summary": rows,
            "available_stocks": stock_symbols,
            "available_sectors": sectors,
        }

    cap_map = market.set_index("symbol")["market_cap"].to_dict() if "market_cap" in market else {}
    weight_mode = "cap" if weighting == "cap" else "equal"
    series_list: list[dict[str, Any]] = []
    summary_rows: list[dict[str, Any]] = []
    for kind, value in valid_tokens:
        syms = [value] if kind == "stock" else _sector_symbols(market, value)
        if not syms:
            continue
        prices = load_prices(syms, range_start, range_end, db_path=db)
        idx = build_weighted_index(prices, cap_map, weight_mode)
        if idx.empty:
            continue
        label = f"{kind.title()} · {value}"
        points = [{"date": _clean_value(r["date"]), "return_pct": _clean_value(r["return_pct"])} for r in idx.to_dict("records")]
        series_list.append({"token": f"{kind}:{value}", "entity": label, "points": points})
        summary_rows.append(
            {
                "token": f"{kind}:{value}",
                "entity": label,
                "latest_date": points[-1]["date"],
                "return_pct": points[-1]["return_pct"],
            }
        )
    summary_rows.sort(key=lambda r: (r["return_pct"] is None, -(r["return_pct"] or 0)))

    return {
        "freshness": freshness,
        "range": range,
        "range_start": range_start,
        "range_end": range_end,
        "mode": "series",
        "items": [],
        "series": series_list,
        "summary": summary_rows,
        "available_stocks": stock_symbols,
        "available_sectors": sectors,
    }


@app.get("/api/screener")
def get_screener(
    range: str = "1D",
    start: str | None = None,
    end: str | None = None,
    sectors: str = "",
    active_only: bool = False,
    include_52w: bool = False,
    price_min: float = 0.0,
    cap_min: float = 0.0,
    volume_min: float = 0.0,
    pe_max: float = 0.0,
    dividend_min: float = 0.0,
    return_min: float = -100.0,
    return_max: float = 1000.0,
    sort_by: str = "period_return_pct",
    ascending: bool = False,
) -> dict[str, Any]:
    db = _db_path()
    market = load_latest_market_snapshot(db)
    instruments = load_instruments(db)
    freshness = _freshness_info(market)
    earliest, _ = load_price_date_bounds(db)
    range_start, range_end = _range_bounds(range, start, end, _clean_value(earliest))

    if market.empty:
        return {"freshness": freshness, "range_start": range_start, "range_end": range_end, "sectors": [], "rows": []}

    symbols = _universe_symbols(market, instruments)
    frame = _performance_board(market, symbols, range, range_start, range_end)
    frame = _attach_names(frame, instruments)
    frame["period_return_pct"] = pd.to_numeric(frame["period_return_pct"], errors="coerce")

    selected_sectors = [s.strip() for s in sectors.split(",") if s.strip()]
    if selected_sectors:
        frame = frame[frame["sector_name"].isin(selected_sectors)]
    if active_only and "traded_today" in frame:
        frame = frame[frame["traded_today"].fillna(False).astype(bool)]

    for column in ["price", "market_cap", "volume_avg_30d", "pe_ratio", "dividend_yield"]:
        if column in frame:
            frame[column] = pd.to_numeric(frame[column], errors="coerce")

    frame = frame[
        (frame["price"] >= price_min)
        & (frame["market_cap"] >= cap_min)
        & (frame["volume_avg_30d"] >= volume_min)
        & (frame["period_return_pct"].fillna(-999) >= return_min)
        & (frame["period_return_pct"].fillna(999) <= return_max)
    ]
    if pe_max > 0:
        frame = frame[frame["pe_ratio"].isna() | (frame["pe_ratio"] <= pe_max)]
    if dividend_min > 0:
        frame = frame[frame["dividend_yield"].fillna(0) >= dividend_min]
    if include_52w:
        ranges = _price_ranges(frame["symbol"].astype(str).tolist(), range_end)
        frame = frame.merge(ranges, on="symbol", how="left")
    if sort_by in frame:
        frame = frame.sort_values(sort_by, ascending=ascending, na_position="last")

    return {
        "freshness": freshness,
        "range_start": range_start,
        "range_end": range_end,
        "available_sectors": _sector_names(market),
        "total_matches": len(frame),
        "rows": _frame_records(frame),
    }


_PICKS_CACHE: dict[tuple[Any, ...], tuple[float, dict[str, Any]]] = {}
_PICKS_CACHE_TTL_SECONDS = 120.0


@app.get("/api/picks")
def get_investment_picks(
    strategy: str = "overall",
    sector: str = "",
    shariah_only: bool = False,
    kse100_only: bool = False,
    exclude_overbought: bool = False,
    min_market_cap: float = 0.0,
) -> dict[str, Any]:
    db = _db_path()
    market = load_latest_market_snapshot(db)
    freshness = _freshness_info(market)
    cache_key = (
        str(db.resolve()),
        freshness.get("observed_at"),
        strategy,
        sector,
        bool(shariah_only),
        bool(kse100_only),
        bool(exclude_overbought),
        float(min_market_cap),
    )
    now = time.monotonic()
    cached = _PICKS_CACHE.get(cache_key)
    if cached and (now - cached[0]) < _PICKS_CACHE_TTL_SECONDS:
        return cached[1]

    result = compute_investment_picks(
        db_path=db,
        strategy=strategy,
        sector=sector,
        shariah_only=shariah_only,
        kse100_only=kse100_only,
        exclude_overbought=exclude_overbought,
        min_market_cap=min_market_cap,
    )
    payload = {
        "freshness": freshness,
        **result,
    }
    if len(_PICKS_CACHE) >= 16:
        _PICKS_CACHE.clear()
    _PICKS_CACHE[cache_key] = (now, payload)
    return payload


@app.get("/api/sector-rotation")
def get_sector_rotation() -> dict[str, Any]:
    return compute_sector_rotation(db_path=_db_path())


@app.get("/api/trading/quote/{symbol}")
def api_trading_quote(symbol: str) -> dict[str, Any]:
    db = _db_path()
    try:
        return get_symbol_quote(symbol, db_path=db)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.get("/api/portfolios")
def api_list_portfolios() -> dict[str, Any]:
    db = _db_path()
    ensure_default_portfolios(db, seed_recommended=(db.resolve() == DEFAULT_DB_PATH.resolve()))
    market = load_latest_market_snapshot(db)
    return {
        "freshness": _freshness_info(market),
        "portfolios": list_portfolios_summary(db),
    }


@app.post("/api/portfolios", status_code=201)
def api_create_portfolio(payload: PortfolioCreateRequest) -> dict[str, Any]:
    db = _db_path()
    initialize(db)
    try:
        created = create_portfolio(
            name=payload.name,
            mode=payload.mode,
            description=payload.description,
            initial_cash=payload.initial_cash,
            default_fee_bps=payload.default_fee_bps,
            default_div_wht_pct=payload.default_div_wht_pct,
            db_path=db,
        )
        if payload.seed_recommended and payload.mode == "paper":
            seed_recommended_paper_trades(int(created["id"]), db_path=db)
    except Exception as exc:
        msg = str(exc)
        if "UNIQUE constraint failed" in msg:
            raise HTTPException(status_code=409, detail="A portfolio with that name already exists.") from exc
        raise HTTPException(status_code=400, detail=msg) from exc
    detail = get_portfolio_detail(int(created["id"]), db_path=db)
    market = load_latest_market_snapshot(db)
    return {"freshness": _freshness_info(market), **(detail or {})}


@app.get("/api/portfolios/{portfolio_id}")
def api_get_portfolio(portfolio_id: int) -> dict[str, Any]:
    db = _db_path()
    initialize(db)
    detail = get_portfolio_detail(portfolio_id, db_path=db)
    if detail is None:
        raise HTTPException(status_code=404, detail=f"Portfolio #{portfolio_id} not found.")
    market = load_latest_market_snapshot(db)
    return {"freshness": _freshness_info(market), **detail}


@app.patch("/api/portfolios/{portfolio_id}")
def api_update_portfolio(portfolio_id: int, payload: PortfolioUpdateRequest) -> dict[str, Any]:
    db = _db_path()
    existing = get_portfolio(portfolio_id, db_path=db)
    if existing is None:
        raise HTTPException(status_code=404, detail=f"Portfolio #{portfolio_id} not found.")
    try:
        update_portfolio(
            portfolio_id,
            name=payload.name,
            description=payload.description,
            initial_cash=payload.initial_cash,
            default_fee_bps=payload.default_fee_bps,
            default_div_wht_pct=payload.default_div_wht_pct,
            db_path=db,
        )
    except Exception as exc:
        msg = str(exc)
        if "UNIQUE constraint failed" in msg:
            raise HTTPException(status_code=409, detail="A portfolio with that name already exists.") from exc
        raise HTTPException(status_code=400, detail=msg) from exc
    detail = get_portfolio_detail(portfolio_id, db_path=db)
    market = load_latest_market_snapshot(db)
    return {"freshness": _freshness_info(market), **(detail or {})}


@app.delete("/api/portfolios/{portfolio_id}")
def api_delete_portfolio(portfolio_id: int) -> dict[str, Any]:
    db = _db_path()
    if not delete_portfolio(portfolio_id, db_path=db):
        raise HTTPException(status_code=404, detail=f"Portfolio #{portfolio_id} not found.")
    return {"deleted": True, "portfolio_id": portfolio_id}


@app.post("/api/portfolios/{portfolio_id}/trades", status_code=201)
def api_create_trade(portfolio_id: int, payload: TradeWriteRequest) -> dict[str, Any]:
    db = _db_path()
    try:
        trade = validate_and_create_trade(
            portfolio_id,
            symbol=payload.symbol,
            trade_type=payload.trade_type,
            trade_date=payload.trade_date,
            quantity=payload.quantity,
            price=payload.price,
            fees=payload.fees,
            tax=payload.tax,
            notes=payload.notes,
            db_path=db,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    detail = get_portfolio_detail(portfolio_id, db_path=db)
    market = load_latest_market_snapshot(db)
    return {"trade": trade, "freshness": _freshness_info(market), **(detail or {})}


@app.put("/api/portfolios/{portfolio_id}/trades/{trade_id}")
def api_update_trade(
    portfolio_id: int, trade_id: int, payload: TradeWriteRequest
) -> dict[str, Any]:
    db = _db_path()
    try:
        trade = validate_and_update_trade(
            portfolio_id,
            trade_id,
            symbol=payload.symbol,
            trade_type=payload.trade_type,
            trade_date=payload.trade_date,
            quantity=payload.quantity,
            price=payload.price,
            fees=payload.fees,
            tax=payload.tax,
            notes=payload.notes,
            db_path=db,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    detail = get_portfolio_detail(portfolio_id, db_path=db)
    market = load_latest_market_snapshot(db)
    return {"trade": trade, "freshness": _freshness_info(market), **(detail or {})}


@app.delete("/api/portfolios/{portfolio_id}/trades/{trade_id}")
def api_delete_trade(portfolio_id: int, trade_id: int) -> dict[str, Any]:
    db = _db_path()
    try:
        validate_and_delete_trade(portfolio_id, trade_id, db_path=db)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    detail = get_portfolio_detail(portfolio_id, db_path=db)
    market = load_latest_market_snapshot(db)
    return {"freshness": _freshness_info(market), **(detail or {})}


@app.post("/api/portfolios/{portfolio_id}/reset")
def api_reset_portfolio(
    portfolio_id: int, payload: PortfolioResetRequest
) -> dict[str, Any]:
    db = _db_path()
    try:
        detail = reset_paper_portfolio(
            portfolio_id,
            reseed_recommended=payload.reseed_recommended,
            initial_cash=payload.initial_cash,
            db_path=db,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    market = load_latest_market_snapshot(db)
    return {"freshness": _freshness_info(market), **detail}


@app.post("/api/portfolios/{portfolio_id}/seed-recommended")
def api_seed_recommended(portfolio_id: int) -> dict[str, Any]:
    db = _db_path()
    try:
        count = seed_recommended_paper_trades(portfolio_id, db_path=db)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    detail = get_portfolio_detail(portfolio_id, db_path=db)
    if detail is None:
        raise HTTPException(status_code=404, detail=f"Portfolio #{portfolio_id} not found.")
    market = load_latest_market_snapshot(db)
    return {"seeded_trades": count, "freshness": _freshness_info(market), **detail}


class CorporateActionCreateRequest(BaseModel):
    symbol: str
    action_type: Literal["SPLIT", "BONUS", "RIGHTS", "DIVIDEND", "BOOK_CLOSURE"]
    ex_date: str
    record_date: str | None = None
    payment_date: str | None = None
    book_closure_from: str | None = None
    book_closure_to: str | None = None
    ratio_from: float = 1.0
    ratio_to: float = 1.0
    ratio_pct: float | None = None
    subscription_price: float | None = None
    dividend_per_share: float | None = None
    source: str = "manual"
    source_url: str = ""
    period: str = ""
    published_date: str | None = None
    status: Literal["detected", "approved", "ignored"] = "approved"
    notes: str = ""


class CorporateActionApplyRequest(BaseModel):
    portfolio_id: int
    subscribed: bool = False
    wht_pct: float = Field(default=15.0, ge=0.0, le=50.0)
    cash_in_lieu_per_fraction: float = Field(default=0.0, ge=0.0)


class TaxConfigRequest(BaseModel):
    name: str
    effective_from: str
    effective_to: str | None = None
    same_day_average: bool = True
    loss_carry_forward_years: int = Field(default=3, ge=0, le=10)
    filer_dividend_wht_pct: float = Field(default=15.0, ge=0.0, le=50.0)
    non_filer_dividend_wht_pct: float = Field(default=30.0, ge=0.0, le=60.0)
    cgt_brackets: list[dict[str, Any]] | None = None
    source_citation: str = ""
    source_url: str = ""
    is_active: bool = True
    notes: str = ""


class StatementImportRequest(BaseModel):
    source_type: Literal["broker_csv", "cdc_csv"] = "broker_csv"
    filename: str = "statement.csv"
    csv_text: str
    preset: str = "generic"
    column_mapping: dict[str, str] | None = None
    notes: str = ""


@app.get("/api/backups")
def api_list_backups() -> dict[str, Any]:
    return {
        "backup_dir": str(DEFAULT_BACKUP_DIR),
        "passphrase_configured": bool(os.getenv("PSX_BACKUP_PASSPHRASE", "").strip()),
        "secondary_dir": os.getenv("PSX_BACKUP_SECONDARY_DIR", "").strip() or None,
        "backups": list_backups(DEFAULT_BACKUP_DIR),
    }


@app.post("/api/backups/run")
def api_run_backup() -> dict[str, Any]:
    db = _db_path()
    try:
        manifest = create_encrypted_backup(db, label="manual")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    return {"ok": True, "backup": manifest}


@app.get("/api/corporate-actions")
def api_list_corporate_actions(
    symbol: str = "", status: str = "", action_type: str = ""
) -> dict[str, Any]:
    db = _db_path()
    return {
        "actions": list_corporate_actions(
            symbol=symbol, status=status, action_type=action_type, db_path=db
        )
    }


@app.post("/api/corporate-actions", status_code=201)
def api_create_corporate_action(payload: CorporateActionCreateRequest) -> dict[str, Any]:
    db = _db_path()
    try:
        action = create_corporate_action(**payload.model_dump(), db_path=db)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"action": action}


@app.post("/api/corporate-actions/detect")
def api_detect_corporate_actions(
    jump_threshold: float = 0.35, lookback_days: int = 180
) -> dict[str, Any]:
    db = _db_path()
    found = detect_potential_splits(
        db_path=db, jump_threshold=jump_threshold, lookback_days=lookback_days
    )
    return {"detected_count": len(found), "detected": found}


@app.patch("/api/corporate-actions/{action_id}/status")
def api_update_corporate_action_status(
    action_id: int, status: Literal["detected", "approved", "ignored"] = Query(...)
) -> dict[str, Any]:
    db = _db_path()
    try:
        updated = update_corporate_action_status(action_id, status, db_path=db)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"action": updated}


@app.post("/api/corporate-actions/{action_id}/apply")
def api_apply_corporate_action(
    action_id: int, payload: CorporateActionApplyRequest
) -> dict[str, Any]:
    db = _db_path()
    try:
        app_rec = apply_corporate_action_to_portfolio(
            action_id,
            payload.portfolio_id,
            subscribed=payload.subscribed,
            wht_pct=payload.wht_pct,
            cash_in_lieu_per_fraction=payload.cash_in_lieu_per_fraction,
            db_path=db,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"application": app_rec}


@app.post("/api/corporate-actions/applications/{application_id}/undo")
def api_undo_corporate_action(application_id: int) -> dict[str, Any]:
    db = _db_path()
    try:
        rec = undo_corporate_action_application(application_id, db_path=db)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"application": rec}


@app.get("/api/corporate-actions/applications")
def api_list_ca_applications(portfolio_id: int | None = None) -> dict[str, Any]:
    return {"applications": list_applications(portfolio_id, db_path=_db_path())}


@app.get("/api/stocks/{symbol}/adjusted-prices")
def api_stock_adjusted_prices(symbol: str) -> dict[str, Any]:
    return get_adjusted_prices(symbol, db_path=_db_path())


@app.get("/api/tax/configs")
def api_list_tax_configs() -> dict[str, Any]:
    return {"configs": list_tax_configs(db_path=_db_path())}


@app.post("/api/tax/configs", status_code=201)
def api_create_tax_config(payload: TaxConfigRequest) -> dict[str, Any]:
    try:
        cfg = upsert_tax_config(**payload.model_dump(), db_path=_db_path())
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"config": cfg}


@app.put("/api/tax/configs/{config_id}")
def api_update_tax_config(config_id: int, payload: TaxConfigRequest) -> dict[str, Any]:
    try:
        cfg = upsert_tax_config(**payload.model_dump(), config_id=config_id, db_path=_db_path())
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"config": cfg}


@app.get("/api/portfolios/{portfolio_id}/tax-report")
def api_portfolio_tax_report(
    portfolio_id: int, filer: bool = True, config_id: int | None = None
) -> dict[str, Any]:
    try:
        return compute_tax_report(
            portfolio_id, filer=filer, config_id=config_id, db_path=_db_path()
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/portfolios/{portfolio_id}/reconcile/import")
def api_import_statement(
    portfolio_id: int, payload: StatementImportRequest
) -> dict[str, Any]:
    db = _db_path()
    try:
        res = import_statement_csv(
            portfolio_id,
            source_type=payload.source_type,
            filename=payload.filename,
            csv_text=payload.csv_text,
            preset=payload.preset,
            column_mapping=payload.column_mapping,
            notes=payload.notes,
            db_path=db,
        )
        recon = reconcile_portfolio(portfolio_id, db_path=db)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"import_result": res, "reconciliation": recon}


@app.get("/api/portfolios/{portfolio_id}/reconcile")
def api_reconcile_portfolio(
    portfolio_id: int, source_type: str | None = None
) -> dict[str, Any]:
    try:
        return reconcile_portfolio(
            portfolio_id, source_type=source_type, db_path=_db_path()
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


class FundamentalStatementRequest(BaseModel):
    symbol: str
    period: str
    period_type: Literal["annual", "quarterly"] = "annual"
    period_end_date: str
    published_date: str
    sales: float | None = None
    gross_profit: float | None = None
    net_profit: float | None = None
    eps: float | None = None
    operating_cash_flow: float | None = None
    total_debt: float | None = None
    cash: float | None = None
    receivables: float | None = None
    equity: float | None = None
    total_assets: float | None = None
    deposits: float | None = None
    shares_outstanding: float | None = None
    dividend_per_share: float | None = None
    is_financial_firm: bool | None = None
    source: str = "manual"
    source_url: str = ""
    notes: str = ""


class FundamentalsCsvRequest(BaseModel):
    csv_text: str
    source: str = "csv_import"
    source_url: str = ""


class RedFlagUpdateRequest(BaseModel):
    threshold: float | None = None
    action: Literal["warn", "exclude", "off"] | None = None


@app.get("/api/fundamentals/{symbol}")
def api_get_fundamentals(symbol: str, as_of_date: str | None = None) -> dict[str, Any]:
    return compute_fundamental_metrics(
        symbol, as_of_date=as_of_date, db_path=_db_path()
    )


@app.get("/api/fundamentals/{symbol}/history")
def api_get_fundamentals_history(symbol: str) -> dict[str, Any]:
    return {"statements": list_financial_statements(symbol, latest_only=False, db_path=_db_path())}


@app.post("/api/fundamentals", status_code=201)
def api_save_fundamental(payload: FundamentalStatementRequest) -> dict[str, Any]:
    try:
        stmt = save_financial_statement(**payload.model_dump(), db_path=_db_path())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"statement": stmt}


@app.post("/api/fundamentals/import-csv")
def api_import_fundamentals_csv(payload: FundamentalsCsvRequest) -> dict[str, Any]:
    return import_fundamentals_csv(
        payload.csv_text,
        source=payload.source,
        source_url=payload.source_url,
        db_path=_db_path(),
    )


@app.get("/api/red-flags/rules")
def api_list_red_flag_rules() -> dict[str, Any]:
    return {"rules": list_red_flag_rules(db_path=_db_path())}


@app.patch("/api/red-flags/rules/{flag_key}")
def api_update_red_flag_rule(
    flag_key: str, payload: RedFlagUpdateRequest
) -> dict[str, Any]:
    try:
        rule = update_red_flag_rule(
            flag_key,
            threshold=payload.threshold,
            action=payload.action,
            db_path=_db_path(),
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"rule": rule}


@app.get("/api/red-flags/{symbol}")
def api_evaluate_red_flags(symbol: str) -> dict[str, Any]:
    return evaluate_red_flags(symbol, db_path=_db_path())


@app.get("/api/backtest")
def api_run_backtest(
    strategy: str = "all",
    start_date: str | None = None,
    end_date: str | None = None,
    initial_capital: float = 400_000.0,
    top_n: int = 4,
    rebalance_days: int = 21,
    fee_bps: float = 15.0,
    cgt_rate_pct: float = 15.0,
) -> dict[str, Any]:
    db = _db_path()
    try:
        if strategy == "all":
            return run_all_strategy_backtests(
                db_path=db,
                start_date=start_date,
                end_date=end_date,
                initial_capital=initial_capital,
                top_n=top_n,
                rebalance_days=rebalance_days,
                fee_bps=fee_bps,
                cgt_rate_pct=cgt_rate_pct,
            )
        return run_strategy_backtest(
            strategy,
            db_path=db,
            start_date=start_date,
            end_date=end_date,
            initial_capital=initial_capital,
            top_n=top_n,
            rebalance_days=rebalance_days,
            fee_bps=fee_bps,
            cgt_rate_pct=cgt_rate_pct,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


class AnnouncementCreateRequest(BaseModel):
    symbol: str
    title: str
    published_date: str
    body: str = ""
    category: str | None = None
    source: str = "manual"
    source_url: str = ""


class WatchlistAddRequest(BaseModel):
    symbol: str
    notes: str = ""


class AlertRuleCreateRequest(BaseModel):
    rule_type: Literal["price_above", "price_below", "stop_loss", "volume_spike", "new_filing", "book_closure", "stale_sync"]
    symbol: str | None = None
    threshold: float | None = None
    channel: Literal["log", "telegram", "email"] = "log"
    notes: str = ""


class RiskSettingsUpdateRequest(BaseModel):
    max_stock_weight_pct: float | None = Field(default=None, gt=0.0, le=100.0)
    max_sector_weight_pct: float | None = Field(default=None, gt=0.0, le=100.0)
    max_risk_per_trade_pct: float | None = Field(default=None, gt=0.0, le=100.0)
    max_days_to_exit: float | None = Field(default=None, gt=0.0)
    participation_rate_pct: float | None = Field(default=None, gt=0.0, le=100.0)


class PreTradeRiskRequest(BaseModel):
    symbol: str
    quantity: float = Field(..., gt=0.0)
    price: float = Field(..., gt=0.0)
    stop_price: float | None = None


class ThesisWriteRequest(BaseModel):
    symbol: str
    reason: str
    portfolio_id: int | None = None
    target_price: float | None = None
    stop_loss_price: float | None = None
    invalidation_condition: str = ""
    review_date: str | None = None
    status: Literal["active", "achieved", "invalidated", "closed"] = "active"


class StockNoteCreateRequest(BaseModel):
    symbol: str
    title: str = ""
    content: str = ""


class StockNoteUpdateRequest(BaseModel):
    title: str | None = None
    content: str | None = None


@app.get("/api/watchlist")
def api_list_watchlist() -> dict[str, Any]:
    return {"items": list_watchlist(db_path=_db_path())}


@app.get("/api/watchlist/enriched")
def api_list_watchlist_enriched() -> dict[str, Any]:
    db = _db_path()
    items = list_watchlist(db_path=db)
    notes = list_stock_notes(db_path=db)
    note_counts: dict[str, int] = {}
    for n in notes:
        s = str(n.get("symbol", "")).upper()
        note_counts[s] = note_counts.get(s, 0) + 1
    market_df = load_latest_market_snapshot(db)
    snap_by_sym: dict[str, dict[str, Any]] = {}
    if not market_df.empty and "symbol" in market_df.columns:
        for rec in market_df.to_dict(orient="records"):
            sym = str(rec.get("symbol", "")).upper()
            if sym:
                snap_by_sym[sym] = rec
    enriched: list[dict[str, Any]] = []
    for item in items:
        sym = str(item.get("symbol", "")).upper()
        snap = snap_by_sym.get(sym, {})

        def _clean_num(val: Any) -> float | None:
            try:
                f = float(val)
                return f if math.isfinite(f) else None
            except (TypeError, ValueError):
                return None

        raw_name = snap.get("name")
        raw_sec = snap.get("sector_name") or snap.get("sector")
        enriched.append({
            "symbol": sym,
            "notes": item.get("notes", ""),
            "added_at": item.get("added_at", ""),
            "note_count": note_counts.get(sym, 0),
            "name": str(raw_name) if raw_name is not None and pd.notna(raw_name) else "",
            "sector_name": str(raw_sec) if raw_sec is not None and pd.notna(raw_sec) else "",
            "price": _clean_num(snap.get("price") or snap.get("close")),
            "change_pct": _clean_num(snap.get("change_pct")),
            "market_cap": _clean_num(snap.get("market_cap")),
            "pe_ratio": _clean_num(snap.get("pe_ratio")),
            "dividend_yield": _clean_num(snap.get("dividend_yield")),
        })
    return {"items": enriched}


@app.get("/api/notes")
def api_list_notes(symbol: str = "") -> dict[str, Any]:
    return {"notes": list_stock_notes(symbol=symbol, db_path=_db_path())}


@app.post("/api/notes", status_code=201)
def api_create_note(payload: StockNoteCreateRequest) -> dict[str, Any]:
    try:
        return {"note": create_stock_note(payload.symbol, payload.title, payload.content, db_path=_db_path())}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.put("/api/notes/{note_id}")
def api_update_note(note_id: int, payload: StockNoteUpdateRequest) -> dict[str, Any]:
    try:
        return {"note": update_stock_note(note_id, payload.title, payload.content, db_path=_db_path())}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/api/notes/{note_id}")
def api_delete_note(note_id: int) -> dict[str, Any]:
    return {"deleted": delete_stock_note(note_id, db_path=_db_path())}


@app.post("/api/watchlist", status_code=201)
def api_add_watchlist(payload: WatchlistAddRequest) -> dict[str, Any]:
    try:
        return {"item": add_watchlist_symbol(payload.symbol, payload.notes, db_path=_db_path())}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/api/watchlist/{symbol}")
def api_delete_watchlist(symbol: str) -> dict[str, Any]:
    return {"deleted": delete_watchlist_symbol(symbol, db_path=_db_path())}


@app.get("/api/announcements")
def api_list_announcements(symbol: str = "", category: str = "", limit: int = 100) -> dict[str, Any]:
    return {"announcements": list_announcements(symbol=symbol, category=category, limit=limit, db_path=_db_path())}


@app.post("/api/announcements", status_code=201)
def api_create_announcement(payload: AnnouncementCreateRequest) -> dict[str, Any]:
    try:
        return {"announcement": add_announcement(**payload.model_dump(), db_path=_db_path())}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/alerts/rules")
def api_list_alert_rules() -> dict[str, Any]:
    return {"rules": list_alert_rules(db_path=_db_path())}


@app.post("/api/alerts/rules", status_code=201)
def api_create_alert_rule(payload: AlertRuleCreateRequest) -> dict[str, Any]:
    return {"rule": create_alert_rule(**payload.model_dump(), db_path=_db_path())}


@app.get("/api/alerts/events")
def api_list_alert_events(limit: int = 100) -> dict[str, Any]:
    return {"events": list_alert_events(limit=limit, db_path=_db_path())}


@app.post("/api/alerts/evaluate")
def api_evaluate_alerts(deliver: bool = True) -> dict[str, Any]:
    return evaluate_alerts(db_path=_db_path(), deliver=deliver)


@app.post("/api/alerts/retry")
def api_retry_alerts() -> dict[str, Any]:
    return retry_failed_alerts(db_path=_db_path())


@app.get("/api/risk/settings")
def api_get_risk_settings() -> dict[str, Any]:
    return get_risk_settings(db_path=_db_path())


@app.patch("/api/risk/settings")
def api_update_risk_settings(payload: RiskSettingsUpdateRequest) -> dict[str, Any]:
    return update_risk_settings(**payload.model_dump(), db_path=_db_path())


@app.post("/api/portfolios/{portfolio_id}/risk-check")
def api_pre_trade_risk(portfolio_id: int, payload: PreTradeRiskRequest) -> dict[str, Any]:
    try:
        return evaluate_pre_trade_risk(
            portfolio_id,
            symbol=payload.symbol,
            quantity=payload.quantity,
            price=payload.price,
            stop_price=payload.stop_price,
            db_path=_db_path(),
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.get("/api/theses")
def api_list_theses() -> dict[str, Any]:
    return {"theses": list_theses(db_path=_db_path())}


@app.post("/api/theses", status_code=201)
def api_create_thesis(payload: ThesisWriteRequest) -> dict[str, Any]:
    try:
        return {"thesis": save_thesis(**payload.model_dump(), db_path=_db_path())}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.put("/api/theses/{thesis_id}")
def api_update_thesis(thesis_id: int, payload: ThesisWriteRequest) -> dict[str, Any]:
    try:
        return {"thesis": save_thesis(**payload.model_dump(), thesis_id=thesis_id, db_path=_db_path())}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


class MacroPointRequest(BaseModel):
    series_key: Literal["policy_rate", "inflation_cpi", "usd_pkr", "brent_oil", "foreign_flows"]
    period_date: str
    value: float
    source: str = "manual"
    source_url: str = ""
    published_date: str | None = None
    notes: str = ""


class MacroCsvRequest(BaseModel):
    csv_text: str
    source: str = "csv_import"
    source_url: str = ""


@app.get("/api/valuation/{symbol}")
def api_valuation_context(symbol: str) -> dict[str, Any]:
    return compute_valuation_context(symbol, db_path=_db_path())


@app.get("/api/macro")
def api_list_macro(series_key: str = "") -> dict[str, Any]:
    return list_macro_series(series_key=series_key, db_path=_db_path())


@app.post("/api/macro", status_code=201)
def api_save_macro_point(payload: MacroPointRequest) -> dict[str, Any]:
    try:
        return {"point": save_macro_point(**payload.model_dump(), db_path=_db_path())}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/macro/import-csv")
def api_import_macro_csv(payload: MacroCsvRequest) -> dict[str, Any]:
    return import_macro_csv(
        payload.csv_text,
        source=payload.source,
        source_url=payload.source_url,
        db_path=_db_path(),
    )


@app.get("/api/dividend-calendar")
def api_dividend_calendar(portfolio_id: int | None = None, filer: bool = True) -> dict[str, Any]:
    return compute_dividend_calendar(
        portfolio_id=portfolio_id, filer=filer, db_path=_db_path()
    )


@app.get("/api/coverage")
def get_coverage(
    q: str = "",
    only_missing: bool = False,
    only_anomalies: bool = False,
) -> dict[str, Any]:
    db = _db_path()
    coverage = load_coverage(db)
    market = load_latest_market_snapshot(db)
    runs = load_sync_runs(db)
    debt_tables = load_latest_debt_market_snapshot(db)

    equities = coverage[coverage["is_debt"] == 0] if not coverage.empty else pd.DataFrame()
    debts = coverage[coverage["is_debt"] == 1] if not coverage.empty else pd.DataFrame()
    history_count = int((equities["sessions"] > 0).sum()) if not equities.empty else 0
    missing_count = int((equities["sessions"] == 0).sum()) if not equities.empty else 0

    latest_failures: list[dict[str, Any]] = []
    if not runs.empty:
        latest_run_id = int(runs.iloc[0]["id"])
        failures = load_sync_failures(latest_run_id, db_path=db)
        latest_failures = _frame_records(failures)

    filtered = coverage.copy()
    if not filtered.empty:
        if q:
            mask = (
                filtered["symbol"].astype(str).str.contains(q, case=False, na=False)
                | filtered["name"].astype(str).str.contains(q, case=False, na=False)
                | filtered["sector"].astype(str).str.contains(q, case=False, na=False)
            )
            filtered = filtered[mask]
        if only_missing:
            filtered = filtered[(filtered["is_debt"] == 0) & (filtered["sessions"] == 0)]
        if only_anomalies:
            filtered = filtered[filtered["anomaly_rows"] > 0]

    return {
        "freshness": _freshness_info(market),
        "worker_alive": _worker_alive(),
        "totals": {
            "directory_instruments": len(coverage),
            "equities_total": len(equities),
            "equities_with_history": history_count,
            "missing_history": missing_count,
            "debt_listings": len(debts),
            "flagged_bars": int(coverage["anomaly_rows"].sum()) if not coverage.empty else 0,
        },
        "runs": _frame_records(runs.head(20)),
        "latest_failures": latest_failures,
        "directory": _frame_records(filtered),
        "debt_tables": {name: _frame_records(df) for name, df in debt_tables.items()},
    }


class PreTradeRiskRequest(BaseModel):
    portfolio_id: int
    symbol: str
    quantity: float
    price: float
    stop_price: float | None = None


class CorpActionCsvRequest(BaseModel):
    csv_text: str
    source: str = "csv_import"
    status: str = "detected"


class DelistedCreateRequest(BaseModel):
    symbol: str
    name: str = ""
    sector: str = ""
    delisted_date: str | None = None
    reason: str = "manual"


class BenchmarkCsvRequest(BaseModel):
    index_code: str = "KSE100"
    csv_text: str
    source: str = "csv_import"


class SchedulerRunRequest(BaseModel):
    run_backup: bool = True
    deliver_alerts: bool = True


@app.post("/api/corporate-actions/scan-announcements")
def api_scan_announcements_for_ca() -> dict[str, Any]:
    return scan_announcements_for_corporate_actions(db_path=_db_path())


@app.post("/api/corporate-actions/import-csv")
def api_import_corporate_actions_csv(payload: CorpActionCsvRequest) -> dict[str, Any]:
    return import_corporate_actions_csv(
        payload.csv_text, source=payload.source, status=payload.status, db_path=_db_path()
    )


@app.get("/api/reconcile/presets")
def api_list_reconcile_presets() -> dict[str, Any]:
    return {"presets": list_statement_presets()}


@app.get("/api/fundamentals/coverage")
def api_fundamentals_coverage(index_tag: str = "KSE100") -> dict[str, Any]:
    return get_fundamentals_coverage(index_tag=index_tag, db_path=_db_path())


@app.post("/api/risk/check")
def api_check_pre_trade_risk(payload: PreTradeRiskRequest) -> dict[str, Any]:
    try:
        return evaluate_pre_trade_risk(
            payload.portfolio_id,
            symbol=payload.symbol,
            quantity=payload.quantity,
            price=payload.price,
            stop_price=payload.stop_price,
            db_path=_db_path(),
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.get("/api/hygiene")
def api_hygiene_summary() -> dict[str, Any]:
    db = _db_path()
    return {**get_hygiene_summary(db_path=db), "delisted": list_delisted_symbols(db_path=db)}


@app.post("/api/hygiene/delisted", status_code=201)
def api_mark_delisted(payload: DelistedCreateRequest) -> dict[str, Any]:
    try:
        return {"symbol": mark_symbol_delisted(
            payload.symbol,
            name=payload.name,
            sector=payload.sector,
            delisted_date=payload.delisted_date,
            reason=payload.reason,
            db_path=_db_path(),
        )}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/hygiene/benchmarks/import")
def api_import_benchmarks(payload: BenchmarkCsvRequest) -> dict[str, Any]:
    return import_benchmark_csv(
        payload.csv_text, index_code=payload.index_code, source=payload.source, db_path=_db_path()
    )


@app.get("/api/scheduler/status")
def api_scheduler_status(limit: int = 15) -> dict[str, Any]:
    return {
        "backup_passphrase_configured": bool(os.getenv("PSX_BACKUP_PASSPHRASE", "").strip()),
        "runs": list_scheduled_runs(limit=limit, db_path=_db_path()),
    }


@app.post("/api/scheduler/run")
def api_scheduler_run(payload: SchedulerRunRequest) -> dict[str, Any]:
    return run_daily_pipeline(
        db_path=_db_path(),
        run_backup=payload.run_backup,
        deliver_alerts=payload.deliver_alerts,
    )


class ManualNewsRequest(BaseModel):
    title: str
    source: str = "manual"
    source_url: str = ""
    summary: str = ""
    published_at: str | None = None
    symbols: list[str] = Field(default_factory=list)


@app.get("/api/news")
def api_get_news(
    symbol: str | None = None,
    category: str | None = None,
    impact: str | None = None,
    holdings_only: bool = False,
    relevant_only: bool = True,
    limit: int = 40,
) -> dict[str, Any]:
    return list_news(
        db_path=_db_path(),
        symbol=symbol,
        category=category,
        impact=impact,
        holdings_only=holdings_only,
        relevant_only=relevant_only,
        limit=max(1, min(150, limit)),
    )


@app.post("/api/news/refresh")
def api_refresh_news(force: bool = True) -> dict[str, Any]:
    return refresh_news_feeds(db_path=_db_path(), force=force)


@app.post("/api/news", status_code=201)
def api_add_manual_news(payload: ManualNewsRequest) -> dict[str, Any]:
    try:
        item = add_manual_news_item(
            title=payload.title,
            source=payload.source,
            source_url=payload.source_url,
            summary=payload.summary,
            published_at=payload.published_at,
            symbols=payload.symbols,
            db_path=_db_path(),
        )
        return {"item": item}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/radar")
def api_worth_noticing_radar(refresh_news: bool = False) -> dict[str, Any]:
    db = _db_path()
    radar = build_worth_noticing_radar(db_path=db, auto_refresh_news=refresh_news)
    rotation = compute_sector_rotation(db_path=db)
    return {**radar, "sector_rotation": rotation}


if FRONTEND_DIST.exists():
    assets_dir = FRONTEND_DIST / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=assets_dir), name="assets")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str) -> FileResponse:
        candidate = FRONTEND_DIST / full_path
        if full_path and candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(FRONTEND_DIST / "index.html")
