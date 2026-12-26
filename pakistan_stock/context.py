from __future__ import annotations

import csv
import io
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np

from pakistan_stock.corporate_actions import ensure_corporate_action_tables
from pakistan_stock.database import DEFAULT_DB_PATH, connect
from pakistan_stock.tax import get_tax_config
from pakistan_stock.trading import get_portfolio_detail

MACRO_SERIES_META: dict[str, dict[str, str]] = {
    "policy_rate": {"label": "SBP Policy Rate", "unit": "%"},
    "inflation_cpi": {"label": "Headline Inflation (CPI YoY)", "unit": "%"},
    "usd_pkr": {"label": "USD / PKR Interbank", "unit": "PKR"},
    "brent_oil": {"label": "Brent Crude Oil", "unit": "USD/bbl"},
    "foreign_flows": {"label": "Foreign Investor Flows (FIPI)", "unit": "USD M"},
}


def ensure_context_tables(db_path: str | Path = DEFAULT_DB_PATH) -> None:
    with connect(db_path) as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS macro_series (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                series_key TEXT NOT NULL CHECK (series_key IN ('policy_rate', 'inflation_cpi', 'usd_pkr', 'brent_oil', 'foreign_flows')),
                period_date TEXT NOT NULL,
                value REAL NOT NULL,
                unit TEXT NOT NULL DEFAULT '',
                source TEXT NOT NULL DEFAULT 'manual',
                source_url TEXT NOT NULL DEFAULT '',
                published_date TEXT,
                fetched_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                notes TEXT NOT NULL DEFAULT '',
                UNIQUE(series_key, period_date, source)
            );
            CREATE INDEX IF NOT EXISTS idx_macro_key_date ON macro_series(series_key, period_date DESC);
            """
        )


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def save_macro_point(
    *,
    series_key: str,
    period_date: str,
    value: float,
    source: str = "manual",
    source_url: str = "",
    published_date: str | None = None,
    notes: str = "",
    db_path: str | Path = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    ensure_context_tables(db_path)
    key = series_key.strip().lower()
    if key not in MACRO_SERIES_META:
        raise ValueError(f"Unsupported macro series '{series_key}'. Must be one of {list(MACRO_SERIES_META)}.")
    unit = MACRO_SERIES_META[key]["unit"]
    with connect(db_path) as conn:
        conn.execute(
            """
            INSERT INTO macro_series(series_key, period_date, value, unit, source, source_url, published_date, fetched_at, notes)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(series_key, period_date, source) DO UPDATE SET
                value=excluded.value, source_url=excluded.source_url,
                published_date=excluded.published_date, fetched_at=excluded.fetched_at, notes=excluded.notes
            """,
            (key, period_date.strip(), float(value), unit, source.strip() or "manual", source_url.strip(), published_date, _now_iso(), notes.strip()),
        )
        row = conn.execute(
            "SELECT * FROM macro_series WHERE series_key=? AND period_date=? AND source=?",
            (key, period_date.strip(), source.strip() or "manual"),
        ).fetchone()
    return dict(row)


def import_macro_csv(csv_text: str, *, source: str = "csv_import", source_url: str = "", db_path: str | Path = DEFAULT_DB_PATH) -> dict[str, Any]:
    ensure_context_tables(db_path)
    reader = csv.DictReader(io.StringIO(csv_text.lstrip("\ufeff")))
    saved = 0
    errors: list[str] = []
    for idx, raw in enumerate(reader, start=1):
        try:
            save_macro_point(
                series_key=str(raw.get("series_key") or ""),
                period_date=str(raw.get("period_date") or ""),
                value=float(str(raw.get("value") or "").replace(",", "").strip()),
                source=str(raw.get("source") or source),
                source_url=str(raw.get("source_url") or source_url),
                published_date=raw.get("published_date") or None,
                notes=str(raw.get("notes") or ""),
                db_path=db_path,
            )
            saved += 1
        except Exception as exc:
            errors.append(f"Row {idx}: {exc}")
    return {"saved": saved, "errors": errors}


def list_macro_series(series_key: str = "", db_path: str | Path = DEFAULT_DB_PATH) -> dict[str, Any]:
    ensure_context_tables(db_path)
    with connect(db_path) as conn:
        if series_key.strip():
            rows = conn.execute(
                "SELECT * FROM macro_series WHERE series_key=? ORDER BY period_date ASC",
                (series_key.strip().lower(),),
            ).fetchall()
        else:
            rows = conn.execute("SELECT * FROM macro_series ORDER BY series_key, period_date ASC").fetchall()
    grouped: dict[str, list[dict[str, Any]]] = {k: [] for k in MACRO_SERIES_META}
    for r in rows:
        grouped.setdefault(r["series_key"], []).append(dict(r))
    return {
        "meta": MACRO_SERIES_META,
        "series": grouped,
        "latest": {k: (v[-1] if v else None) for k, v in grouped.items()},
    }


def compute_valuation_context(symbol: str, db_path: str | Path = DEFAULT_DB_PATH) -> dict[str, Any]:
    sym = symbol.strip().upper()
    with connect(db_path) as conn:
        latest_snap = conn.execute("SELECT MAX(observed_at) FROM market_snapshot_rows").fetchone()[0]
        if not latest_snap:
            return {"symbol": sym, "empty": True}
        rows = conn.execute(
            "SELECT UPPER(symbol) AS sym, payload_json FROM market_snapshot_rows WHERE observed_at=?",
            (latest_snap,),
        ).fetchall()
        all_items = []
        target: dict[str, Any] | None = None
        for r in rows:
            d = json.loads(r["payload_json"])
            d["symbol"] = r["sym"]
            all_items.append(d)
            if r["sym"] == sym:
                target = d
        if not target:
            return {"symbol": sym, "empty": True, "message": f"{sym} not found in latest snapshot."}

        sector = str(target.get("sector_name") or "").strip()
        peers = [
            it
            for it in all_items
            if str(it.get("sector_name") or "").strip() == sector
            and str(it.get("badge") or "").strip().upper() != "NC"
        ]

        peer_pes = [float(p["pe_ratio"]) for p in peers if p.get("pe_ratio") is not None and 0 < float(p["pe_ratio"]) < 200]
        peer_dys = [float(p["dividend_yield"]) for p in peers if p.get("dividend_yield") is not None and 0 <= float(p["dividend_yield"]) < 100]

        def _pct_rank(vals: list[float], x: float | None) -> float | None:
            if x is None or not vals:
                return None
            return round(sum(1 for v in vals if v <= x) / len(vals) * 100.0, 1)

        t_pe = float(target["pe_ratio"]) if target.get("pe_ratio") is not None else None
        t_dy = float(target["dividend_yield"]) if target.get("dividend_yield") is not None else None
        t_px = float(target["price"]) if target.get("price") is not None else None

        # Own-history price percentile across last 252 & 756 sessions
        price_rows = conn.execute(
            "SELECT date, close FROM prices WHERE UPPER(symbol)=? AND close > 0 ORDER BY date DESC LIMIT 756",
            (sym,),
        ).fetchall()
        closes_1y = [float(r["close"]) for r in price_rows[:252]]
        closes_3y = [float(r["close"]) for r in price_rows]

        # Own-history snapshot P/E observations (if multiple snapshots stored)
        snap_hist_rows = conn.execute(
            """
            SELECT observed_at, payload_json FROM market_snapshot_rows
            WHERE UPPER(symbol)=?
            ORDER BY observed_at DESC LIMIT 120
            """,
            (sym,),
        ).fetchall()
        hist_pes: list[float] = []
        hist_dys: list[float] = []
        for sr in snap_hist_rows:
            pl = json.loads(sr["payload_json"])
            if pl.get("pe_ratio") is not None and 0 < float(pl["pe_ratio"]) < 200:
                hist_pes.append(float(pl["pe_ratio"]))
            if pl.get("dividend_yield") is not None and 0 <= float(pl["dividend_yield"]) < 100:
                hist_dys.append(float(pl["dividend_yield"]))

    return {
        "symbol": sym,
        "empty": False,
        "observed_at": latest_snap,
        "sector_name": sector,
        "peer_count": len(peers),
        "price": t_px,
        "pe_ratio": t_pe,
        "dividend_yield": t_dy,
        "sector_median_pe": round(float(np.median(peer_pes)), 2) if peer_pes else None,
        "sector_pe_percentile": _pct_rank(peer_pes, t_pe),
        "sector_median_div_yield": round(float(np.median(peer_dys)), 2) if peer_dys else None,
        "sector_div_yield_percentile": _pct_rank(peer_dys, t_dy),
        "own_history_pe_median": round(float(np.median(hist_pes)), 2) if hist_pes else None,
        "own_history_pe_samples": len(hist_pes),
        "own_history_div_yield_median": round(float(np.median(hist_dys)), 2) if hist_dys else None,
        "price_1y_percentile": _pct_rank(closes_1y, t_px),
        "price_3y_percentile": _pct_rank(closes_3y, t_px),
        "price_1y_low": round(min(closes_1y), 2) if closes_1y else None,
        "price_1y_high": round(max(closes_1y), 2) if closes_1y else None,
        "top_peers": sorted(
            [
                {
                    "symbol": p["symbol"],
                    "price": p.get("price"),
                    "pe_ratio": p.get("pe_ratio"),
                    "dividend_yield": p.get("dividend_yield"),
                    "market_cap": p.get("market_cap"),
                }
                for p in peers
            ],
            key=lambda x: float(x.get("market_cap") or 0.0),
            reverse=True,
        )[:12],
    }


def compute_dividend_calendar(
    *,
    portfolio_id: int | None = None,
    filer: bool = True,
    db_path: str | Path = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    ensure_corporate_action_tables(db_path)
    tax_cfg = get_tax_config(db_path=db_path)
    wht_pct = float(tax_cfg["filer_dividend_wht_pct"] if filer else tax_cfg["non_filer_dividend_wht_pct"])

    held_qty: dict[str, float] = {}
    if portfolio_id is not None:
        detail = get_portfolio_detail(portfolio_id, db_path)
        if detail:
            held_qty = {p["symbol"]: float(p["quantity"]) for p in detail["positions"]}

    with connect(db_path) as conn:
        rows = conn.execute(
            """
            SELECT * FROM corporate_actions
            WHERE action_type IN ('DIVIDEND', 'BOOK_CLOSURE')
              AND status != 'ignored'
            ORDER BY ex_date ASC, id DESC
            """
        ).fetchall()

    events: list[dict[str, Any]] = []
    total_gross = 0.0
    total_tax = 0.0
    total_net = 0.0
    for r in rows:
        sym = str(r["symbol"]).upper()
        qty = held_qty.get(sym, 0.0)
        dps = float(r["dividend_per_share"]) if r["dividend_per_share"] is not None else None
        gross = round(qty * dps, 2) if (dps is not None and qty > 0) else None
        tax = round(gross * (wht_pct / 100.0), 2) if gross is not None else None
        net = round(gross - tax, 2) if (gross is not None and tax is not None) else None
        if gross is not None and tax is not None and net is not None:
            total_gross += gross
            total_tax += tax
            total_net += net
        events.append(
            {
                "id": int(r["id"]),
                "symbol": sym,
                "action_type": r["action_type"],
                "ex_date": r["ex_date"],
                "record_date": r["record_date"],
                "payment_date": r["payment_date"],
                "book_closure_from": r["book_closure_from"],
                "book_closure_to": r["book_closure_to"],
                "dividend_per_share": dps,
                "held_quantity": qty,
                "expected_gross": gross,
                "wht_pct": wht_pct,
                "expected_tax": tax,
                "expected_net": net,
                "source": r["source"],
                "source_url": r["source_url"],
            }
        )

    return {
        "filer": bool(filer),
        "wht_pct": wht_pct,
        "tax_config_name": tax_cfg["name"],
        "events": events,
        "totals": {
            "expected_gross": round(total_gross, 2),
            "expected_tax": round(total_tax, 2),
            "expected_net": round(total_net, 2),
        },
    }
