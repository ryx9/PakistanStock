from __future__ import annotations

import csv
import io
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from pakistan_stock.database import DEFAULT_DB_PATH, connect

BENCHMARKS = ("KSE100", "KMI30", "KSE30")


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def ensure_hygiene_tables(db_path: str | Path = DEFAULT_DB_PATH) -> None:
    """Create survivorship (delisted symbols) and benchmark daily close tables."""
    with connect(db_path) as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS delisted_symbols (
                symbol TEXT PRIMARY KEY COLLATE NOCASE,
                name TEXT NOT NULL DEFAULT '',
                sector TEXT NOT NULL DEFAULT '',
                last_seen_date TEXT,
                delisted_date TEXT,
                reason TEXT NOT NULL DEFAULT 'removed_from_universe',
                source TEXT NOT NULL DEFAULT 'manual',
                recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS benchmark_prices (
                index_code TEXT NOT NULL COLLATE NOCASE,
                date TEXT NOT NULL,
                close REAL NOT NULL,
                source TEXT NOT NULL DEFAULT 'manual',
                fetched_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (index_code, date)
            );
            CREATE INDEX IF NOT EXISTS idx_benchmark_date ON benchmark_prices(index_code, date DESC);
            """
        )


def mark_symbol_delisted(
    symbol: str,
    *,
    name: str = "",
    sector: str = "",
    delisted_date: str | None = None,
    last_seen_date: str | None = None,
    reason: str = "manual",
    source: str = "manual",
    db_path: str | Path = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    ensure_hygiene_tables(db_path)
    sym = symbol.strip().upper()
    if not sym:
        raise ValueError("Symbol cannot be empty.")
    with connect(db_path) as conn:
        if not last_seen_date:
            p = conn.execute("SELECT MAX(date) AS d FROM prices WHERE UPPER(symbol)=?", (sym,)).fetchone()
            last_seen_date = str(p["d"]) if p and p["d"] else None
        if not name or not sector:
            inst = conn.execute("SELECT name, sector FROM instruments WHERE UPPER(symbol)=?", (sym,)).fetchone()
            if inst:
                name = name or str(inst["name"] or "")
                sector = sector or str(inst["sector"] or "")
        conn.execute(
            """
            INSERT INTO delisted_symbols(symbol, name, sector, last_seen_date, delisted_date, reason, source, recorded_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(symbol) DO UPDATE SET
                name=COALESCE(NULLIF(excluded.name, ''), delisted_symbols.name),
                sector=COALESCE(NULLIF(excluded.sector, ''), delisted_symbols.sector),
                last_seen_date=COALESCE(excluded.last_seen_date, delisted_symbols.last_seen_date),
                delisted_date=COALESCE(excluded.delisted_date, delisted_symbols.delisted_date),
                reason=excluded.reason,
                source=excluded.source,
                recorded_at=excluded.recorded_at
            """,
            (sym, name.strip(), sector.strip(), last_seen_date, delisted_date or last_seen_date, reason, source, _now_iso()),
        )
        row = conn.execute("SELECT * FROM delisted_symbols WHERE UPPER(symbol)=?", (sym,)).fetchone()
    return dict(row)


def list_delisted_symbols(db_path: str | Path = DEFAULT_DB_PATH) -> list[dict[str, Any]]:
    ensure_hygiene_tables(db_path)
    with connect(db_path) as conn:
        rows = conn.execute(
            """
            SELECT d.*,
                   (SELECT COUNT(*) FROM prices p WHERE UPPER(p.symbol)=UPPER(d.symbol)) AS saved_sessions
            FROM delisted_symbols d
            ORDER BY COALESCE(d.delisted_date, d.last_seen_date) DESC, d.symbol ASC
            """
        ).fetchall()
    return [dict(r) for r in rows]


def detect_delisted_candidates(db_path: str | Path = DEFAULT_DB_PATH) -> list[dict[str, Any]]:
    """Find symbols that have historical prices but are missing from the current instruments directory."""
    ensure_hygiene_tables(db_path)
    with connect(db_path) as conn:
        rows = conn.execute(
            """
            SELECT UPPER(p.symbol) AS symbol, MAX(p.date) AS last_seen_date, COUNT(*) AS saved_sessions
            FROM prices p
            LEFT JOIN instruments i ON UPPER(i.symbol) = UPPER(p.symbol)
            LEFT JOIN delisted_symbols d ON UPPER(d.symbol) = UPPER(p.symbol)
            WHERE i.symbol IS NULL AND d.symbol IS NULL
            GROUP BY UPPER(p.symbol)
            ORDER BY last_seen_date DESC, symbol ASC
            """
        ).fetchall()
    return [dict(r) for r in rows]


def save_benchmark_price(
    index_code: str,
    date_str: str,
    close: float,
    *,
    source: str = "manual",
    db_path: str | Path = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    ensure_hygiene_tables(db_path)
    code = index_code.strip().upper()
    if not code:
        raise ValueError("index_code is required.")
    val = float(close)
    if val <= 0:
        raise ValueError("Benchmark close must be positive.")
    d = date_str.strip()[:10]
    with connect(db_path) as conn:
        conn.execute(
            """
            INSERT INTO benchmark_prices(index_code, date, close, source, fetched_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(index_code, date) DO UPDATE SET
                close=excluded.close,
                source=excluded.source,
                fetched_at=excluded.fetched_at
            """,
            (code, d, val, source, _now_iso()),
        )
    return {"index_code": code, "date": d, "close": val, "source": source}


def import_benchmark_csv(
    csv_text: str,
    *,
    index_code: str = "KSE100",
    source: str = "csv_import",
    db_path: str | Path = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    """Import daily benchmark closes from CSV (columns: date, close, optional index_code)."""
    ensure_hygiene_tables(db_path)
    reader = csv.DictReader(io.StringIO(csv_text.lstrip("\ufeff")))
    inserted = 0
    errors: list[str] = []
    for idx, raw in enumerate(reader, start=1):
        try:
            code = str(raw.get("index_code") or index_code).strip().upper()
            d = str(raw.get("date") or raw.get("Date") or "").strip()
            c_raw = str(raw.get("close") or raw.get("Close") or "").replace(",", "").strip()
            save_benchmark_price(code, d, float(c_raw), source=source, db_path=db_path)
            inserted += 1
        except Exception as exc:
            errors.append(f"Row {idx}: {exc}")
    return {"inserted": inserted, "errors": errors}


def get_hygiene_summary(db_path: str | Path = DEFAULT_DB_PATH) -> dict[str, Any]:
    """Summarize survivorship-bias tracking and stored benchmark index series."""
    ensure_hygiene_tables(db_path)
    with connect(db_path) as conn:
        delisted = conn.execute("SELECT COUNT(*) FROM delisted_symbols").fetchone()[0]
        bench_rows = conn.execute(
            """
            SELECT UPPER(index_code) AS index_code, COUNT(*) AS sessions,
                   MIN(date) AS first_date, MAX(date) AS latest_date
            FROM benchmark_prices
            GROUP BY UPPER(index_code)
            ORDER BY index_code ASC
            """
        ).fetchall()
    return {
        "delisted_count": int(delisted),
        "candidates": detect_delisted_candidates(db_path=db_path),
        "benchmarks": [dict(r) for r in bench_rows],
    }
