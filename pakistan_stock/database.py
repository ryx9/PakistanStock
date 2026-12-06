from __future__ import annotations

import json
import os
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd
from dotenv import load_dotenv


load_dotenv()
DEFAULT_DB_PATH = Path(os.getenv("PSX_DB_PATH", "data/market.sqlite3"))


def connect(db_path: str | Path = DEFAULT_DB_PATH) -> sqlite3.Connection:
    path = Path(db_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(path, timeout=30.0)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA busy_timeout = 15000")
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


def initialize(db_path: str | Path = DEFAULT_DB_PATH) -> None:
    with connect(db_path) as connection:
        connection.execute("PRAGMA journal_mode = WAL")
        connection.execute("PRAGMA synchronous = NORMAL")
        connection.executescript(
            """
            CREATE TABLE IF NOT EXISTS instruments (
                symbol TEXT PRIMARY KEY COLLATE NOCASE,
                name TEXT NOT NULL,
                sector TEXT NOT NULL DEFAULT 'Unclassified',
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS prices (
                symbol TEXT NOT NULL COLLATE NOCASE,
                date TEXT NOT NULL,
                open REAL,
                high REAL,
                low REAL,
                close REAL NOT NULL,
                adj_close REAL,
                volume REAL,
                is_anomaly INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (symbol, date),
                FOREIGN KEY (symbol) REFERENCES instruments(symbol) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_prices_date ON prices(date);
            CREATE TABLE IF NOT EXISTS quote_snapshots (
                symbol TEXT NOT NULL COLLATE NOCASE,
                observed_at TEXT NOT NULL,
                price REAL NOT NULL,
                currency TEXT,
                PRIMARY KEY (symbol, observed_at),
                FOREIGN KEY (symbol) REFERENCES instruments(symbol) ON DELETE CASCADE
            );
            CREATE TABLE IF NOT EXISTS market_snapshot_rows (
                observed_at TEXT NOT NULL,
                source TEXT NOT NULL DEFAULT 'psxdata.screener',
                symbol TEXT NOT NULL COLLATE NOCASE,
                payload_json TEXT NOT NULL,
                PRIMARY KEY (observed_at, symbol),
                FOREIGN KEY (symbol) REFERENCES instruments(symbol) ON DELETE CASCADE
            );
            CREATE TABLE IF NOT EXISTS debt_market_rows (
                observed_at TEXT NOT NULL,
                category TEXT NOT NULL,
                row_number INTEGER NOT NULL,
                payload_json TEXT NOT NULL,
                PRIMARY KEY (observed_at, category, row_number)
            );
            CREATE TABLE IF NOT EXISTS sync_runs (
                id INTEGER PRIMARY KEY,
                source TEXT NOT NULL,
                started_at TEXT NOT NULL,
                completed_at TEXT,
                expected_symbols INTEGER NOT NULL,
                completed_symbols INTEGER NOT NULL DEFAULT 0,
                failed_symbols INTEGER NOT NULL DEFAULT 0,
                snapshot_rows INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sync_failures (
                run_id INTEGER NOT NULL,
                symbol TEXT NOT NULL,
                error TEXT NOT NULL,
                PRIMARY KEY (run_id, symbol),
                FOREIGN KEY (run_id) REFERENCES sync_runs(id) ON DELETE CASCADE
            );
            CREATE TABLE IF NOT EXISTS index_prices (
                symbol TEXT NOT NULL COLLATE NOCASE,
                date TEXT NOT NULL,
                open REAL,
                high REAL,
                low REAL,
                close REAL NOT NULL,
                volume REAL,
                is_anomaly INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (symbol, date)
            );
            CREATE INDEX IF NOT EXISTS idx_index_prices_date ON index_prices(date);
            """
        )
        _ensure_column(connection, "instruments", "is_etf", "INTEGER NOT NULL DEFAULT 0")
        _ensure_column(connection, "instruments", "is_debt", "INTEGER NOT NULL DEFAULT 0")
        _ensure_column(connection, "instruments", "is_gem", "INTEGER NOT NULL DEFAULT 0")
        _ensure_column(connection, "prices", "is_anomaly", "INTEGER NOT NULL DEFAULT 0")
        _ensure_column(connection, "market_snapshot_rows", "source", "TEXT NOT NULL DEFAULT 'psxdata.screener'")


def upsert_instrument(
    symbol: str,
    name: str | None = None,
    sector: str = "Unclassified",
    db_path: str | Path = DEFAULT_DB_PATH,
) -> None:
    normalized = symbol.strip().upper()
    if not normalized:
        raise ValueError("Symbol cannot be empty")
    with connect(db_path) as connection:
        _upsert_instrument(connection, normalized, name, sector)


def save_universe(frame: pd.DataFrame, db_path: str | Path = DEFAULT_DB_PATH) -> int:
    if frame.empty or "symbol" not in frame.columns:
        raise ValueError("The PSX instrument directory is empty or missing symbols.")
    count = 0
    with connect(db_path) as connection:
        for item in frame.to_dict("records"):
            symbol = _text(item.get("symbol")).upper()
            if not symbol:
                continue
            name = _text(item.get("name")) or symbol
            sector = _text(item.get("sector")) or "Unclassified"
            _upsert_instrument(connection, symbol, name, sector)
            connection.execute(
                """
                UPDATE instruments SET is_etf=?, is_debt=?, is_gem=? WHERE symbol=?
                """,
                (
                    int(_boolean(item.get("is_etf", False))),
                    int(_boolean(item.get("is_debt", False))),
                    int(_boolean(item.get("is_gem", False))),
                    symbol,
                ),
            )
            count += 1
    if count == 0:
        raise ValueError("The PSX instrument directory contained no usable symbols.")
    return count


def save_prices(symbol: str, frame: pd.DataFrame, db_path: str | Path = DEFAULT_DB_PATH) -> int:
    if frame.empty:
        return 0
    normalized = symbol.strip().upper()
    required = {"date", "close"}
    if not required.issubset(frame.columns):
        raise ValueError("Price data must include date and close columns")
    rows = []
    for row in frame.to_dict("records"):
        day = pd.Timestamp(row["date"]).date().isoformat()
        close = row.get("close")
        if pd.isna(close):
            continue
        rows.append(
            (
                normalized,
                day,
                _number(row.get("open")),
                _number(row.get("high")),
                _number(row.get("low")),
                float(close),
                _number(row.get("adj_close")),
                _number(row.get("volume")),
                int(_boolean(row.get("is_anomaly", False))),
            )
        )
    with connect(db_path) as connection:
        _upsert_instrument(connection, normalized, None, "Unclassified")
        connection.executemany(
            """
            INSERT INTO prices(symbol, date, open, high, low, close, adj_close, volume, is_anomaly)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(symbol, date) DO UPDATE SET
                open=excluded.open, high=excluded.high, low=excluded.low,
                close=excluded.close, adj_close=excluded.adj_close, volume=excluded.volume,
                is_anomaly=excluded.is_anomaly
            """,
            rows,
        )
    return len(rows)


def save_quote(
    symbol: str,
    observed_at: str,
    price: float,
    currency: str | None = None,
    db_path: str | Path = DEFAULT_DB_PATH,
) -> None:
    normalized = symbol.strip().upper()
    with connect(db_path) as connection:
        _upsert_instrument(connection, normalized, None, "Unclassified")
        connection.execute(
            """
            INSERT OR REPLACE INTO quote_snapshots(symbol, observed_at, price, currency)
            VALUES (?, ?, ?, ?)
            """,
            (normalized, observed_at, float(price), currency),
        )


def save_market_snapshot(
    frame: pd.DataFrame,
    observed_at: str | None = None,
    db_path: str | Path = DEFAULT_DB_PATH,
) -> int:
    if frame.empty or "symbol" not in frame.columns:
        raise ValueError("The PSX market snapshot is empty or missing symbols.")
    timestamp = (
        observed_at
        or frame.attrs.get("observed_at")
        or datetime.now(timezone.utc).isoformat(timespec="seconds")
    )
    source = _text(frame.attrs.get("source")) or "psxdata.screener"
    rows = []
    for item in frame.to_dict("records"):
        symbol = _text(item.get("symbol")).upper()
        if not symbol:
            continue
        rows.append((timestamp, source, symbol, json.dumps(_json_safe(item), allow_nan=False)))
    if not rows:
        raise ValueError("The PSX market snapshot contained no usable symbols.")
    with connect(db_path) as connection:
        for _, _, symbol, _ in rows:
            _upsert_instrument(connection, symbol, None, "Unclassified")
        connection.executemany(
            """
            INSERT OR REPLACE INTO market_snapshot_rows(observed_at, source, symbol, payload_json)
            VALUES (?, ?, ?, ?)
            """,
            rows,
        )
    return len(rows)


def save_debt_market_snapshot(
    tables: dict[str, pd.DataFrame],
    observed_at: str | None = None,
    db_path: str | Path = DEFAULT_DB_PATH,
) -> int:
    timestamp = observed_at or datetime.now(timezone.utc).isoformat(timespec="seconds")
    rows = []
    for category, frame in tables.items():
        for index, item in enumerate(frame.to_dict("records")):
            rows.append(
                (timestamp, category, index, json.dumps(_json_safe(item), allow_nan=False))
            )
    if not rows:
        raise ValueError("The PSX debt-market response contained no instrument rows.")
    with connect(db_path) as connection:
        connection.executemany(
            """
            INSERT OR REPLACE INTO debt_market_rows(observed_at, category, row_number, payload_json)
            VALUES (?, ?, ?, ?)
            """,
            rows,
        )
    return len(rows)


def start_sync_run(expected_symbols: int, db_path: str | Path = DEFAULT_DB_PATH) -> int:
    with connect(db_path) as connection:
        cursor = connection.execute(
            """
            INSERT INTO sync_runs(source, started_at, expected_symbols, status)
            VALUES (?, ?, ?, ?)
            """,
            ("psxdata", datetime.now(timezone.utc).isoformat(timespec="seconds"), expected_symbols, "running"),
        )
        return int(cursor.lastrowid)


def record_sync_progress(
    run_id: int,
    completed_symbols: int,
    failed_symbols: int,
    snapshot_rows: int,
    failure: tuple[str, str] | None = None,
    db_path: str | Path = DEFAULT_DB_PATH,
) -> None:
    with connect(db_path) as connection:
        if failure is not None:
            connection.execute(
                "INSERT OR REPLACE INTO sync_failures(run_id, symbol, error) VALUES (?, ?, ?)",
                (run_id, failure[0], failure[1][:1000]),
            )
        connection.execute(
            """
            UPDATE sync_runs SET completed_symbols=?, failed_symbols=?, snapshot_rows=?
            WHERE id=? AND status='running'
            """,
            (completed_symbols, failed_symbols, snapshot_rows, run_id),
        )


def finish_sync_run(
    run_id: int,
    completed_symbols: int,
    failures: list[tuple[str, str]],
    snapshot_rows: int,
    db_path: str | Path = DEFAULT_DB_PATH,
    status: str | None = None,
) -> None:
    with connect(db_path) as connection:
        connection.executemany(
            "INSERT OR REPLACE INTO sync_failures(run_id, symbol, error) VALUES (?, ?, ?)",
            [(run_id, symbol, error[:1000]) for symbol, error in failures],
        )
        connection.execute(
            """
            UPDATE sync_runs SET completed_at=?, completed_symbols=?, failed_symbols=?,
                snapshot_rows=?, status=? WHERE id=?
            """,
            (
                datetime.now(timezone.utc).isoformat(timespec="seconds"),
                completed_symbols,
                len(failures),
                snapshot_rows,
                status or ("complete" if not failures else "partial"),
                run_id,
            ),
        )


def interrupt_running_syncs(db_path: str | Path = DEFAULT_DB_PATH) -> int:
    with connect(db_path) as connection:
        cursor = connection.execute(
            """
            UPDATE sync_runs SET status='interrupted', completed_at=?
            WHERE status='running'
            """,
            (datetime.now(timezone.utc).isoformat(timespec="seconds"),),
        )
        return cursor.rowcount


def search_instruments(query: str = "", db_path: str | Path = DEFAULT_DB_PATH) -> pd.DataFrame:
    pattern = f"%{query.strip()}%"
    with connect(db_path) as connection:
        return pd.read_sql_query(
            """
            SELECT i.symbol, i.name, i.sector, COUNT(p.date) AS sessions,
                   MAX(p.date) AS latest_date, MAX(p.close) FILTER (WHERE p.date = (
                       SELECT MAX(p2.date) FROM prices p2 WHERE p2.symbol = i.symbol
                   )) AS latest_close
            FROM instruments i LEFT JOIN prices p ON p.symbol = i.symbol
            WHERE i.symbol LIKE ? OR i.name LIKE ? OR i.sector LIKE ?
            GROUP BY i.symbol, i.name, i.sector ORDER BY i.symbol
            """,
            connection,
            params=(pattern, pattern, pattern),
        )


def load_prices(
    symbols: list[str], start: str | None = None, end: str | None = None,
    db_path: str | Path = DEFAULT_DB_PATH,
) -> pd.DataFrame:
    if not symbols:
        return pd.DataFrame(columns=["symbol", "date", "open", "high", "low", "close", "adj_close", "volume", "is_anomaly"])
    placeholders = ",".join("?" for _ in symbols)
    conditions = [f"symbol IN ({placeholders})"]
    params: list[object] = [symbol.upper() for symbol in symbols]
    if start:
        conditions.append("date >= ?")
        params.append(start)
    if end:
        conditions.append("date <= ?")
        params.append(end)
    with connect(db_path) as connection:
        return pd.read_sql_query(
            f"SELECT symbol, date, open, high, low, close, adj_close, volume, is_anomaly FROM prices WHERE {' AND '.join(conditions)} ORDER BY date",
            connection,
            params=params,
            parse_dates=["date"],
        )


def load_market_breadth(
    symbols: list[str],
    start: str,
    end: str,
    db_path: str | Path = DEFAULT_DB_PATH,
) -> pd.DataFrame:
    columns = ["date", "advancers", "decliners", "unchanged", "up_volume", "down_volume"]
    if not symbols:
        return pd.DataFrame(columns=columns)
    placeholders = ",".join("?" for _ in symbols)
    with connect(db_path) as connection:
        frame = pd.read_sql_query(
            f"""
            WITH changes AS (
                SELECT symbol, date, close, volume,
                       LAG(close) OVER (PARTITION BY symbol ORDER BY date) AS previous_close
                FROM prices
                WHERE symbol IN ({placeholders}) AND date <= ?
            )
            SELECT date,
                   SUM(CASE WHEN close > previous_close THEN 1 ELSE 0 END) AS advancers,
                   SUM(CASE WHEN close < previous_close THEN 1 ELSE 0 END) AS decliners,
                   SUM(CASE WHEN close = previous_close THEN 1 ELSE 0 END) AS unchanged,
                   SUM(CASE WHEN close > previous_close THEN COALESCE(volume, 0) ELSE 0 END) AS up_volume,
                   SUM(CASE WHEN close < previous_close THEN COALESCE(volume, 0) ELSE 0 END) AS down_volume
            FROM changes
            WHERE date >= ? AND previous_close IS NOT NULL
            GROUP BY date
            ORDER BY date
            """,
            connection,
            params=(*[symbol.upper() for symbol in symbols], end, start),
            parse_dates=["date"],
        )
    return frame.reindex(columns=columns)


def save_index_prices(symbol: str, frame: pd.DataFrame, db_path: str | Path = DEFAULT_DB_PATH) -> int:
    if frame.empty:
        return 0
    normalized = symbol.strip().upper()
    if not {"date", "close"}.issubset(frame.columns):
        raise ValueError("Index price data must include date and close columns")
    rows = []
    for row in frame.to_dict("records"):
        day = pd.Timestamp(row["date"]).date().isoformat()
        close = row.get("close")
        if pd.isna(close):
            continue
        rows.append(
            (
                normalized,
                day,
                _number(row.get("open")),
                _number(row.get("high")),
                _number(row.get("low")),
                float(close),
                _number(row.get("volume")),
                int(_boolean(row.get("is_anomaly", False))),
            )
        )
    if not rows:
        return 0
    with connect(db_path) as connection:
        connection.executemany(
            """
            INSERT INTO index_prices(symbol, date, open, high, low, close, volume, is_anomaly)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(symbol, date) DO UPDATE SET
                open=excluded.open, high=excluded.high, low=excluded.low,
                close=excluded.close, volume=excluded.volume,
                is_anomaly=excluded.is_anomaly
            """,
            rows,
        )
    return len(rows)


def load_index_prices(
    symbols: list[str],
    start: str | None = None,
    end: str | None = None,
    db_path: str | Path = DEFAULT_DB_PATH,
) -> pd.DataFrame:
    cols = ["symbol", "date", "open", "high", "low", "close", "volume", "is_anomaly"]
    if not symbols:
        return pd.DataFrame(columns=cols)
    placeholders = ",".join("?" for _ in symbols)
    conditions = [f"symbol IN ({placeholders})"]
    params: list[object] = [symbol.upper() for symbol in symbols]
    if start:
        conditions.append("date >= ?")
        params.append(start)
    if end:
        conditions.append("date <= ?")
        params.append(end)
    with connect(db_path) as connection:
        return pd.read_sql_query(
            f"SELECT symbol, date, open, high, low, close, volume, is_anomaly FROM index_prices WHERE {' AND '.join(conditions)} ORDER BY date",
            connection,
            params=params,
            parse_dates=["date"],
        )


def load_index_range_performance(
    symbols: list[str],
    start: str,
    end: str,
    db_path: str | Path = DEFAULT_DB_PATH,
) -> pd.DataFrame:
    columns = ["symbol", "first_close", "last_close", "first_date", "last_date", "sessions", "change_pct"]
    if not symbols:
        return pd.DataFrame(columns=columns)
    norm_symbols = [symbol.upper() for symbol in symbols]
    placeholders = ",".join("?" for _ in norm_symbols)
    with connect(db_path) as connection:
        frame = pd.read_sql_query(
            f"""
            WITH windowed AS (
                SELECT symbol, date, close,
                       ROW_NUMBER() OVER (PARTITION BY symbol ORDER BY date) AS first_row,
                       ROW_NUMBER() OVER (PARTITION BY symbol ORDER BY date DESC) AS last_row,
                       COUNT(*) OVER (PARTITION BY symbol) AS sessions
                FROM index_prices
                WHERE symbol IN ({placeholders}) AND date >= ? AND date <= ?
            )
            SELECT symbol,
                   MAX(CASE WHEN first_row = 1 THEN close END) AS win_first_close,
                   MAX(CASE WHEN first_row = 1 THEN date END) AS win_first_date,
                   MAX(CASE WHEN last_row = 1 THEN close END) AS last_close,
                   MAX(CASE WHEN last_row = 1 THEN date END) AS last_date,
                   MAX(sessions) AS sessions
            FROM windowed
            GROUP BY symbol
            """,
            connection,
            params=(*norm_symbols, start, end),
        )
        prior = pd.read_sql_query(
            f"""
            SELECT p.symbol, p.date AS prior_date, p.close AS prior_close
            FROM index_prices p
            JOIN (
                SELECT symbol, MAX(date) AS max_date
                FROM index_prices
                WHERE symbol IN ({placeholders}) AND date < ?
                GROUP BY symbol
            ) latest
              ON p.symbol = latest.symbol AND p.date = latest.max_date
            """,
            connection,
            params=(*norm_symbols, start),
        )
    if frame.empty:
        return pd.DataFrame(columns=columns)
    if not prior.empty:
        frame = frame.merge(prior, on="symbol", how="left")
    else:
        frame["prior_date"] = pd.NA
        frame["prior_close"] = pd.NA
    has_prior = frame["prior_close"].notna() & (pd.to_numeric(frame["prior_close"], errors="coerce") > 0)
    frame["first_close"] = frame["win_first_close"].where(~has_prior, frame["prior_close"])
    frame["first_date"] = frame["win_first_date"].where(~has_prior, frame["prior_date"])
    denom = pd.to_numeric(frame["first_close"], errors="coerce").where(
        pd.to_numeric(frame["first_close"], errors="coerce") != 0
    )
    frame["change_pct"] = (pd.to_numeric(frame["last_close"], errors="coerce") / denom - 1.0) * 100.0
    return frame.reindex(columns=columns)


def load_symbol_range_performance(
    symbols: list[str],
    start: str,
    end: str,
    db_path: str | Path = DEFAULT_DB_PATH,
) -> pd.DataFrame:
    columns = [
        "symbol",
        "first_close",
        "last_close",
        "first_date",
        "last_date",
        "sessions",
        "max_day_jump",
        "change_pct",
    ]
    if not symbols:
        return pd.DataFrame(columns=columns)
    norm_symbols = [symbol.upper() for symbol in symbols]
    placeholders = ",".join("?" for _ in norm_symbols)
    with connect(db_path) as connection:
        frame = pd.read_sql_query(
            f"""
            WITH windowed AS (
                SELECT symbol, date, close,
                       LAG(close) OVER (PARTITION BY symbol ORDER BY date) AS prev_close,
                       ROW_NUMBER() OVER (PARTITION BY symbol ORDER BY date) AS first_row,
                       ROW_NUMBER() OVER (PARTITION BY symbol ORDER BY date DESC) AS last_row,
                       COUNT(*) OVER (PARTITION BY symbol) AS sessions
                FROM prices
                WHERE symbol IN ({placeholders}) AND date >= ? AND date <= ?
            )
            SELECT symbol,
                   MAX(CASE WHEN first_row = 1 THEN close END) AS win_first_close,
                   MAX(CASE WHEN first_row = 1 THEN date END) AS win_first_date,
                   MAX(CASE WHEN last_row = 1 THEN close END) AS last_close,
                   MAX(CASE WHEN last_row = 1 THEN date END) AS last_date,
                   MAX(sessions) AS sessions,
                   MAX(CASE WHEN prev_close > 0 THEN ABS(close / prev_close - 1.0) ELSE 0.0 END) AS win_max_jump
            FROM windowed
            GROUP BY symbol
            """,
            connection,
            params=(*norm_symbols, start, end),
        )
        prior = pd.read_sql_query(
            f"""
            SELECT p.symbol, p.date AS prior_date, p.close AS prior_close
            FROM prices p
            JOIN (
                SELECT symbol, MAX(date) AS max_date
                FROM prices
                WHERE symbol IN ({placeholders}) AND date < ?
                GROUP BY symbol
            ) latest
              ON p.symbol = latest.symbol AND p.date = latest.max_date
            """,
            connection,
            params=(*norm_symbols, start),
        )
    if frame.empty:
        return pd.DataFrame(columns=columns)
    if not prior.empty:
        frame = frame.merge(prior, on="symbol", how="left")
    else:
        frame["prior_date"] = pd.NA
        frame["prior_close"] = pd.NA

    has_prior = frame["prior_close"].notna() & (pd.to_numeric(frame["prior_close"], errors="coerce") > 0)
    frame["first_close"] = frame["win_first_close"].where(~has_prior, frame["prior_close"])
    frame["first_date"] = frame["win_first_date"].where(~has_prior, frame["prior_date"])

    prior_num = pd.to_numeric(frame["prior_close"], errors="coerce")
    win_first_num = pd.to_numeric(frame["win_first_close"], errors="coerce")
    boundary_jump = (
        (win_first_num / prior_num.where(prior_num > 0) - 1.0).abs().fillna(0.0)
    )
    frame["max_day_jump"] = frame[["win_max_jump"]].assign(boundary=boundary_jump).max(axis=1)

    denominator = pd.to_numeric(frame["first_close"], errors="coerce").where(
        pd.to_numeric(frame["first_close"], errors="coerce") != 0
    )
    frame["change_pct"] = (pd.to_numeric(frame["last_close"], errors="coerce") / denominator - 1.0) * 100.0
    return frame.reindex(columns=columns)


def load_latest_quotes(db_path: str | Path = DEFAULT_DB_PATH) -> pd.DataFrame:
    with connect(db_path) as connection:
        return pd.read_sql_query(
            """
            SELECT q.symbol, q.observed_at, q.price, q.currency
            FROM quote_snapshots q
            JOIN (SELECT symbol, MAX(observed_at) AS observed_at FROM quote_snapshots GROUP BY symbol) latest
              ON q.symbol = latest.symbol AND q.observed_at = latest.observed_at
            ORDER BY q.symbol
            """,
            connection,
        )


def load_latest_market_snapshot(db_path: str | Path = DEFAULT_DB_PATH) -> pd.DataFrame:
    with connect(db_path) as connection:
        latest = connection.execute(
            "SELECT MAX(observed_at) FROM market_snapshot_rows"
        ).fetchone()[0]
        if latest is None:
            return pd.DataFrame()
        rows = connection.execute(
            """
            SELECT source, symbol, payload_json FROM market_snapshot_rows
            WHERE observed_at=? ORDER BY symbol
            """,
            (latest,),
        ).fetchall()
    frame = pd.DataFrame([json.loads(row["payload_json"]) for row in rows])
    if not frame.empty:
        frame["_retrieved_at"] = latest
        frame["_source"] = rows[0]["source"]
    return frame


def load_latest_debt_market_snapshot(
    db_path: str | Path = DEFAULT_DB_PATH,
) -> dict[str, pd.DataFrame]:
    with connect(db_path) as connection:
        latest = connection.execute("SELECT MAX(observed_at) FROM debt_market_rows").fetchone()[0]
        if latest is None:
            return {}
        rows = connection.execute(
            """
            SELECT category, payload_json FROM debt_market_rows
            WHERE observed_at=? ORDER BY category, row_number
            """,
            (latest,),
        ).fetchall()
    grouped: dict[str, list[dict[str, object]]] = {}
    for row in rows:
        grouped.setdefault(row["category"], []).append(json.loads(row["payload_json"]))
    return {category: pd.DataFrame(items) for category, items in grouped.items()}


def load_instruments(db_path: str | Path = DEFAULT_DB_PATH) -> pd.DataFrame:
    with connect(db_path) as connection:
        return pd.read_sql_query(
            """
            SELECT symbol, name, sector, is_etf, is_debt, is_gem
            FROM instruments
            ORDER BY symbol
            """,
            connection,
        )


def load_price_date_bounds(db_path: str | Path = DEFAULT_DB_PATH) -> tuple[str | None, str | None]:
    with connect(db_path) as connection:
        row = connection.execute("SELECT MIN(date), MAX(date) FROM prices").fetchone()
    if not row:
        return None, None
    return row[0], row[1]


def load_coverage(db_path: str | Path = DEFAULT_DB_PATH) -> pd.DataFrame:
    with connect(db_path) as connection:
        return pd.read_sql_query(
            """
            SELECT i.symbol, i.name, i.sector, i.is_etf, i.is_debt, i.is_gem,
                   COUNT(p.date) AS sessions, MIN(p.date) AS first_date,
                   MAX(p.date) AS latest_date, COALESCE(SUM(p.is_anomaly), 0) AS anomaly_rows
            FROM instruments i LEFT JOIN prices p ON p.symbol=i.symbol
            GROUP BY i.symbol, i.name, i.sector, i.is_etf, i.is_debt, i.is_gem
            ORDER BY i.symbol
            """,
            connection,
        )


def load_sync_runs(db_path: str | Path = DEFAULT_DB_PATH) -> pd.DataFrame:
    with connect(db_path) as connection:
        return pd.read_sql_query("SELECT * FROM sync_runs ORDER BY id DESC", connection)


def load_sync_failures(
    run_id: int | None = None, db_path: str | Path = DEFAULT_DB_PATH
) -> pd.DataFrame:
    query = "SELECT run_id, symbol, error FROM sync_failures"
    params: tuple[object, ...] = ()
    if run_id is not None:
        query += " WHERE run_id=?"
        params = (run_id,)
    query += " ORDER BY run_id DESC, symbol"
    with connect(db_path) as connection:
        return pd.read_sql_query(query, connection, params=params)


def _number(value: object) -> float | None:
    return None if value is None or pd.isna(value) else float(value)


def _text(value: object) -> str:
    return "" if value is None or pd.isna(value) else str(value).strip()


def _boolean(value: object) -> bool:
    return False if value is None or pd.isna(value) else bool(value)


def _json_safe(value: object) -> object:
    if isinstance(value, dict):
        return {str(key): _json_safe(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_safe(item) for item in value]
    if value is None or value is pd.NA:
        return None
    try:
        if pd.isna(value):
            return None
    except (TypeError, ValueError):
        pass
    if isinstance(value, pd.Timestamp):
        return value.isoformat()
    if hasattr(value, "item"):
        value = value.item()
    if isinstance(value, float) and pd.isna(value):
        return None
    return value


def _ensure_column(
    connection: sqlite3.Connection, table: str, column: str, definition: str
) -> None:
    columns = {row["name"] for row in connection.execute(f"PRAGMA table_info({table})")}
    if column not in columns:
        connection.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")


def _upsert_instrument(
    connection: sqlite3.Connection, symbol: str, name: str | None, sector: str
) -> None:
    connection.execute(
        """
        INSERT INTO instruments(symbol, name, sector) VALUES (?, ?, ?)
        ON CONFLICT(symbol) DO UPDATE SET
            name = CASE WHEN excluded.name = excluded.symbol THEN instruments.name ELSE excluded.name END,
            sector = CASE WHEN excluded.sector = 'Unclassified' THEN instruments.sector ELSE excluded.sector END,
            updated_at = CURRENT_TIMESTAMP
        """,
        (symbol, (name or symbol).strip(), (sector or "Unclassified").strip()),
    )
