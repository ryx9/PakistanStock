from __future__ import annotations

import csv
import io
import math
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from pakistan_stock.database import DEFAULT_DB_PATH, connect

_FINANCIAL_SECTOR_TOKENS = ("BANK", "INSURANCE", "MODARABA", "LEASING", "INVESTMENT", "FINANCIAL")


def ensure_fundamentals_tables(db_path: str | Path = DEFAULT_DB_PATH) -> None:
    with connect(db_path) as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS financial_statements (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                symbol TEXT NOT NULL COLLATE NOCASE,
                period TEXT NOT NULL,
                period_type TEXT NOT NULL CHECK (period_type IN ('annual', 'quarterly')),
                period_end_date TEXT NOT NULL,
                published_date TEXT NOT NULL,
                version INTEGER NOT NULL DEFAULT 1,
                is_restated INTEGER NOT NULL DEFAULT 0,
                is_financial_firm INTEGER NOT NULL DEFAULT 0,
                sales REAL,
                gross_profit REAL,
                net_profit REAL,
                eps REAL,
                operating_cash_flow REAL,
                total_debt REAL,
                cash REAL,
                receivables REAL,
                equity REAL,
                total_assets REAL,
                deposits REAL,
                shares_outstanding REAL,
                dividend_per_share REAL,
                source TEXT NOT NULL DEFAULT 'manual',
                source_url TEXT NOT NULL DEFAULT '',
                fetched_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                notes TEXT NOT NULL DEFAULT '',
                UNIQUE(symbol, period, period_type, version)
            );
            CREATE INDEX IF NOT EXISTS idx_fin_stmt_sym ON financial_statements(symbol, period_type, period_end_date DESC, version DESC);
            """
        )


def _opt_float(val: object) -> float | None:
    if val is None or val == "":
        return None
    try:
        n = float(str(val).replace(",", "").strip())
    except ValueError:
        return None
    return None if (math.isnan(n) or math.isinf(n)) else n


def _is_financial_sector(sector: str | None) -> bool:
    if not sector:
        return False
    up = sector.upper()
    return any(tok in up for tok in _FINANCIAL_SECTOR_TOKENS)


def save_financial_statement(
    *,
    symbol: str,
    period: str,
    period_type: str,
    period_end_date: str,
    published_date: str,
    sales: float | None = None,
    gross_profit: float | None = None,
    net_profit: float | None = None,
    eps: float | None = None,
    operating_cash_flow: float | None = None,
    total_debt: float | None = None,
    cash: float | None = None,
    receivables: float | None = None,
    equity: float | None = None,
    total_assets: float | None = None,
    deposits: float | None = None,
    shares_outstanding: float | None = None,
    dividend_per_share: float | None = None,
    is_financial_firm: bool | None = None,
    source: str = "manual",
    source_url: str = "",
    notes: str = "",
    db_path: str | Path = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    """Insert a financial statement period. Restatements are always stored as a NEW version."""
    ensure_fundamentals_tables(db_path)
    sym = symbol.strip().upper()
    if not sym:
        raise ValueError("Symbol is required.")
    ptype = period_type.strip().lower()
    if ptype not in ("annual", "quarterly"):
        raise ValueError("period_type must be 'annual' or 'quarterly'.")
    if not period.strip() or not period_end_date.strip() or not published_date.strip():
        raise ValueError("period, period_end_date, and published_date are required.")

    with connect(db_path) as conn:
        if is_financial_firm is None:
            inst = conn.execute(
                "SELECT sector FROM instruments WHERE UPPER(symbol)=?", (sym,)
            ).fetchone()
            is_fin = _is_financial_sector(inst["sector"] if inst else None)
        else:
            is_fin = bool(is_financial_firm)

        prev_ver = conn.execute(
            """
            SELECT MAX(version) FROM financial_statements
            WHERE UPPER(symbol)=? AND period=? AND period_type=?
            """,
            (sym, period.strip(), ptype),
        ).fetchone()[0]
        version = int(prev_ver or 0) + 1
        is_restated = 1 if version > 1 else 0

        cur = conn.execute(
            """
            INSERT INTO financial_statements(
                symbol, period, period_type, period_end_date, published_date,
                version, is_restated, is_financial_firm,
                sales, gross_profit, net_profit, eps, operating_cash_flow,
                total_debt, cash, receivables, equity, total_assets, deposits,
                shares_outstanding, dividend_per_share,
                source, source_url, fetched_at, notes
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                sym,
                period.strip(),
                ptype,
                period_end_date.strip(),
                published_date.strip(),
                version,
                is_restated,
                int(is_fin),
                _opt_float(sales),
                _opt_float(gross_profit),
                _opt_float(net_profit),
                _opt_float(eps),
                _opt_float(operating_cash_flow),
                _opt_float(total_debt),
                _opt_float(cash),
                _opt_float(receivables),
                _opt_float(equity),
                _opt_float(total_assets),
                _opt_float(deposits),
                _opt_float(shares_outstanding),
                _opt_float(dividend_per_share),
                source.strip() or "manual",
                source_url.strip(),
                datetime.now(timezone.utc).isoformat(timespec="seconds"),
                notes.strip(),
            ),
        )
        row = conn.execute(
            "SELECT * FROM financial_statements WHERE id=?", (int(cur.lastrowid),)
        ).fetchone()
    return dict(row)


def import_fundamentals_csv(
    csv_text: str, *, source: str = "csv_import", source_url: str = "", db_path: str | Path = DEFAULT_DB_PATH
) -> dict[str, Any]:
    ensure_fundamentals_tables(db_path)
    reader = csv.DictReader(io.StringIO(csv_text.lstrip("\ufeff")))
    inserted = 0
    errors: list[str] = []
    for idx, raw in enumerate(reader, start=1):
        try:
            save_financial_statement(
                symbol=str(raw.get("symbol") or ""),
                period=str(raw.get("period") or ""),
                period_type=str(raw.get("period_type") or "annual"),
                period_end_date=str(raw.get("period_end_date") or ""),
                published_date=str(raw.get("published_date") or raw.get("period_end_date") or ""),
                sales=_opt_float(raw.get("sales")),
                gross_profit=_opt_float(raw.get("gross_profit")),
                net_profit=_opt_float(raw.get("net_profit")),
                eps=_opt_float(raw.get("eps")),
                operating_cash_flow=_opt_float(raw.get("operating_cash_flow")),
                total_debt=_opt_float(raw.get("total_debt")),
                cash=_opt_float(raw.get("cash")),
                receivables=_opt_float(raw.get("receivables")),
                equity=_opt_float(raw.get("equity")),
                total_assets=_opt_float(raw.get("total_assets")),
                deposits=_opt_float(raw.get("deposits")),
                shares_outstanding=_opt_float(raw.get("shares_outstanding")),
                dividend_per_share=_opt_float(raw.get("dividend_per_share")),
                source=str(raw.get("source") or source),
                source_url=str(raw.get("source_url") or source_url),
                notes=str(raw.get("notes") or ""),
                db_path=db_path,
            )
            inserted += 1
        except Exception as exc:
            errors.append(f"Row {idx}: {exc}")
    return {"inserted": inserted, "errors": errors}


FUNDAMENTALS_CSV_COLUMNS = [
    "symbol",
    "period",
    "period_type",
    "period_end_date",
    "published_date",
    "sales",
    "gross_profit",
    "net_profit",
    "eps",
    "operating_cash_flow",
    "total_debt",
    "cash",
    "receivables",
    "equity",
    "total_assets",
    "deposits",
    "shares_outstanding",
    "dividend_per_share",
    "source",
    "source_url",
    "notes",
]

FUNDAMENTALS_CSV_TEMPLATE = ",".join(FUNDAMENTALS_CSV_COLUMNS) + "\n"


def get_fundamentals_coverage(
    *, index_tag: str = "KSE100", db_path: str | Path = DEFAULT_DB_PATH
) -> dict[str, Any]:
    """Summarize fundamental filing coverage, defaulting to the KSE-100 universe."""
    ensure_fundamentals_tables(db_path)
    tag = index_tag.strip().upper()
    with connect(db_path) as conn:
        covered_rows = conn.execute(
            "SELECT DISTINCT UPPER(symbol) AS sym FROM financial_statements"
        ).fetchall()
        covered_set = {str(r["sym"]) for r in covered_rows}

        has_inst = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='instruments'"
        ).fetchone()
        universe: list[str] = []
        if has_inst:
            cols = {r["name"] for r in conn.execute("PRAGMA table_info(instruments)").fetchall()}
            if "listed_in" in cols and tag:
                rows = conn.execute(
                    "SELECT UPPER(symbol) AS sym FROM instruments WHERE is_debt=0 AND UPPER(COALESCE(listed_in,'')) LIKE ? ORDER BY symbol ASC",
                    (f"%{tag}%",),
                ).fetchall()
                universe = [str(r["sym"]) for r in rows]
            if not universe:
                rows = conn.execute(
                    "SELECT UPPER(symbol) AS sym FROM instruments WHERE is_debt=0 ORDER BY symbol ASC LIMIT 100"
                ).fetchall()
                universe = [str(r["sym"]) for r in rows]

    covered_in_universe = [s for s in universe if s in covered_set]
    missing_in_universe = [s for s in universe if s not in covered_set]
    total = len(universe)
    return {
        "index_tag": tag,
        "total_universe": total,
        "covered_count": len(covered_in_universe),
        "missing_count": len(missing_in_universe),
        "coverage_pct": round((len(covered_in_universe) / total) * 100.0, 1) if total > 0 else 0.0,
        "total_symbols_with_filings": len(covered_set),
        "covered_symbols": covered_in_universe,
        "missing_symbols": missing_in_universe,
        "csv_template": FUNDAMENTALS_CSV_TEMPLATE,
    }


def list_financial_statements(
    symbol: str,
    *,
    period_type: str = "",
    latest_only: bool = False,
    as_of_date: str | None = None,
    db_path: str | Path = DEFAULT_DB_PATH,
) -> list[dict[str, Any]]:
    ensure_fundamentals_tables(db_path)
    clauses = ["UPPER(symbol)=?"]
    params: list[object] = [symbol.strip().upper()]
    if period_type.strip():
        clauses.append("period_type=?")
        params.append(period_type.strip().lower())
    if as_of_date:
        clauses.append("published_date <= ?")
        params.append(as_of_date)
    where = " AND ".join(clauses)
    with connect(db_path) as conn:
        rows = conn.execute(
            f"""
            SELECT * FROM financial_statements
            WHERE {where}
            ORDER BY period_end_date DESC, version DESC, id DESC
            """,
            params,
        ).fetchall()
    items = [dict(r) for r in rows]
    if latest_only:
        seen: set[tuple[str, str]] = set()
        deduped: list[dict[str, Any]] = []
        for it in items:
            key = (str(it["period"]), str(it["period_type"]))
            if key not in seen:
                seen.add(key)
                deduped.append(it)
        return deduped
    return items


def compute_fundamental_metrics(
    symbol: str,
    *,
    current_price: float | None = None,
    as_of_date: str | None = None,
    db_path: str | Path = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    """Compute fundamentals metrics cleanly. Missing values stay None; banks handled separately."""
    sym = symbol.strip().upper()
    annual = list_financial_statements(
        sym, period_type="annual", latest_only=True, as_of_date=as_of_date, db_path=db_path
    )
    quarterly = list_financial_statements(
        sym, period_type="quarterly", latest_only=True, as_of_date=as_of_date, db_path=db_path
    )
    all_versions = list_financial_statements(sym, latest_only=False, as_of_date=as_of_date, db_path=db_path)

    # Resolve current price if not provided
    if current_price is None:
        with connect(db_path) as conn:
            pr = conn.execute(
                "SELECT close FROM prices WHERE UPPER(symbol)=? AND close > 0 ORDER BY date DESC LIMIT 1",
                (sym,),
            ).fetchone()
            if pr:
                current_price = float(pr["close"])

    latest = annual[0] if annual else (quarterly[0] if quarterly else None)
    if not latest:
        return {
            "symbol": sym,
            "has_data": False,
            "is_financial_firm": False,
            "metrics": None,
            "annual_statements": [],
            "quarterly_statements": [],
            "versions_count": 0,
        }

    is_fin = bool(latest.get("is_financial_firm"))
    net_profit = latest.get("net_profit")
    equity = latest.get("equity")
    total_debt = latest.get("total_debt")
    total_assets = latest.get("total_assets")
    deposits = latest.get("deposits")
    ocf = latest.get("operating_cash_flow")
    eps = latest.get("eps")
    shares = latest.get("shares_outstanding")
    dps = latest.get("dividend_per_share")
    negative_equity = equity is not None and equity <= 0

    roe = (
        round((net_profit / equity) * 100.0, 2)
        if net_profit is not None and equity is not None and equity > 0
        else None
    )
    # Banks/financial firms: skip industrial debt/equity & cash-conversion distortions
    leverage = (
        round(total_debt / equity, 2)
        if (not is_fin) and total_debt is not None and equity is not None and equity > 0
        else None
    )
    cash_conversion = (
        round((ocf / net_profit) * 100.0, 2)
        if (not is_fin) and ocf is not None and net_profit is not None and net_profit > 0
        else None
    )
    equity_to_assets_pct = (
        round((equity / total_assets) * 100.0, 2)
        if equity is not None and total_assets is not None and total_assets > 0
        else None
    )
    roa_pct = (
        round((net_profit / total_assets) * 100.0, 2)
        if net_profit is not None and total_assets is not None and total_assets > 0
        else None
    )
    deposits_to_equity = (
        round(deposits / equity, 2)
        if is_fin and deposits is not None and equity is not None and equity > 0
        else None
    )

    series = annual if annual else quarterly
    profits = [float(s["net_profit"]) for s in series if s.get("net_profit") is not None]
    positive_periods = sum(1 for p in profits if p > 0)
    earnings_consistency_pct = (
        round((positive_periods / len(profits)) * 100.0, 1) if profits else None
    )
    loss_periods = sum(1 for p in profits if p < 0)

    bvps = (
        (equity / shares)
        if equity is not None and shares is not None and shares > 0
        else None
    )
    pe_ratio = (
        round(current_price / eps, 2)
        if current_price is not None and current_price > 0 and eps is not None and eps > 0
        else None
    )
    pb_ratio = (
        round(current_price / bvps, 2)
        if current_price is not None and current_price > 0 and bvps is not None and bvps > 0
        else None
    )
    div_yield_pct = (
        round((dps / current_price) * 100.0, 2)
        if current_price is not None and current_price > 0 and dps is not None and dps >= 0
        else None
    )
    gross_margin_pct = (
        round((latest["gross_profit"] / latest["sales"]) * 100.0, 2)
        if (not is_fin) and latest.get("gross_profit") is not None and latest.get("sales") and latest["sales"] > 0
        else None
    )

    return {
        "symbol": sym,
        "has_data": True,
        "is_financial_firm": is_fin,
        "latest_period": latest["period"],
        "latest_period_type": latest["period_type"],
        "latest_published_date": latest["published_date"],
        "current_price": current_price,
        "metrics": {
            "roe_pct": roe,
            "roa_pct": roa_pct,
            "gross_margin_pct": gross_margin_pct,
            "cash_conversion_pct": cash_conversion,
            "earnings_consistency_pct": earnings_consistency_pct,
            "positive_periods": positive_periods,
            "loss_periods": loss_periods,
            "periods_analyzed": len(profits),
            "leverage_debt_to_equity": leverage,
            "equity_to_assets_pct": equity_to_assets_pct,
            "deposits_to_equity": deposits_to_equity,
            "bvps": round(bvps, 2) if bvps is not None else None,
            "negative_equity": negative_equity,
            "pe_ratio": pe_ratio,
            "pb_ratio": pb_ratio,
            "dividend_yield_pct": div_yield_pct,
            "net_profit": net_profit,
            "operating_cash_flow": ocf,
            "equity": equity,
        },
        "annual_statements": annual,
        "quarterly_statements": quarterly,
        "versions_count": len(all_versions),
    }
