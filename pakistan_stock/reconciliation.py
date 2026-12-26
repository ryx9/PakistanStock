from __future__ import annotations

import csv
import hashlib
import io
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from pakistan_stock.database import DEFAULT_DB_PATH, connect, get_portfolio, list_trades


def ensure_reconciliation_tables(db_path: str | Path = DEFAULT_DB_PATH) -> None:
    with connect(db_path) as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS statement_imports (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                portfolio_id INTEGER NOT NULL,
                source_type TEXT NOT NULL CHECK (source_type IN ('broker_csv', 'cdc_csv')),
                filename TEXT NOT NULL,
                content_sha256 TEXT NOT NULL,
                row_count INTEGER NOT NULL DEFAULT 0,
                inserted_rows INTEGER NOT NULL DEFAULT 0,
                skipped_duplicates INTEGER NOT NULL DEFAULT 0,
                notes TEXT NOT NULL DEFAULT '',
                imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(portfolio_id, source_type, content_sha256),
                FOREIGN KEY (portfolio_id) REFERENCES portfolios(id) ON DELETE CASCADE
            );
            CREATE TABLE IF NOT EXISTS statement_rows (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                import_id INTEGER NOT NULL,
                portfolio_id INTEGER NOT NULL,
                source_type TEXT NOT NULL,
                row_hash TEXT NOT NULL,
                trade_date TEXT NOT NULL,
                symbol TEXT,
                action TEXT NOT NULL,
                quantity REAL NOT NULL DEFAULT 0.0,
                price REAL NOT NULL DEFAULT 0.0,
                gross_amount REAL NOT NULL DEFAULT 0.0,
                fees REAL NOT NULL DEFAULT 0.0,
                tax REAL NOT NULL DEFAULT 0.0,
                net_amount REAL NOT NULL DEFAULT 0.0,
                raw_json TEXT NOT NULL DEFAULT '{}',
                UNIQUE(portfolio_id, source_type, row_hash),
                FOREIGN KEY (import_id) REFERENCES statement_imports(id) ON DELETE CASCADE,
                FOREIGN KEY (portfolio_id) REFERENCES portfolios(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_stmt_rows_portfolio ON statement_rows(portfolio_id, trade_date);
            """
        )


_COL_ALIASES: dict[str, tuple[str, ...]] = {
    "trade_date": ("date", "trade_date", "tradedate", "settlement_date", "tx_date", "txn_date"),
    "symbol": ("symbol", "scrip", "ticker", "stock", "company", "security"),
    "action": ("action", "type", "side", "trade_type", "transaction", "tx_type", "particulars"),
    "quantity": ("quantity", "qty", "shares", "volume", "units", "balance"),
    "price": ("price", "rate", "avg_rate", "execution_price", "trade_price"),
    "gross_amount": ("gross", "gross_amount", "value", "amount", "gross_value"),
    "fees": ("fees", "fee", "commission", "brokerage", "charges", "cdc_charges", "levies"),
    "tax": ("tax", "wht", "cgt", "sst", "fed", "withholding"),
    "net_amount": ("net", "net_amount", "net_value", "total", "cash_impact"),
}


def _norm_header(h: str) -> str:
    return h.strip().lower().replace(" ", "_").replace("-", "_").replace(".", "")


def _parse_num(raw: object) -> float:
    if raw is None:
        return 0.0
    txt = str(raw).strip().replace(",", "").replace("PKR", "").replace("Rs", "").replace("rs", "").strip()
    if not txt or txt in ("-", "—"):
        return 0.0
    if txt.startswith("(") and txt.endswith(")"):
        txt = "-" + txt[1:-1]
    try:
        return float(txt)
    except ValueError:
        return 0.0


def _norm_action(raw: str, source_type: str) -> str:
    txt = raw.strip().upper()
    if any(k in txt for k in ("BUY", "PURCHASE", "BOT")):
        return "BUY"
    if any(k in txt for k in ("SELL", "SALE", "SLD", "SOLD")):
        return "SELL"
    if any(k in txt for k in ("DIV", "PAYOUT", "CASH DIV")):
        return "DIVIDEND"
    if any(k in txt for k in ("DEP", "RECEIPT", "CREDIT", "FUND IN")):
        return "DEPOSIT"
    if any(k in txt for k in ("WITHD", "PAYOUT CASH", "DEBIT", "FUND OUT")):
        return "WITHDRAW"
    if source_type == "cdc_csv":
        return "HOLDING"
    return txt or "UNKNOWN"


def _detect_columns(headers: list[str]) -> dict[str, str]:
    normed = {_norm_header(h): h for h in headers}
    mapping: dict[str, str] = {}
    for canonical, aliases in _COL_ALIASES.items():
        for a in aliases:
            if a in normed:
                mapping[canonical] = normed[a]
                break
    return mapping


def import_statement_csv(
    portfolio_id: int,
    *,
    source_type: str,
    filename: str,
    csv_text: str,
    column_mapping: dict[str, str] | None = None,
    notes: str = "",
    db_path: str | Path = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    """Import a broker or CDC CSV statement idempotently (no duplicate files or rows)."""
    ensure_reconciliation_tables(db_path)
    portfolio = get_portfolio(portfolio_id, db_path)
    if not portfolio:
        raise KeyError(f"Portfolio #{portfolio_id} not found.")
    if source_type not in ("broker_csv", "cdc_csv"):
        raise ValueError("source_type must be 'broker_csv' or 'cdc_csv'.")
    if not csv_text or not csv_text.strip():
        raise ValueError("CSV content is empty.")

    content_sha = hashlib.sha256(csv_text.encode("utf-8")).hexdigest()
    reader = csv.DictReader(io.StringIO(csv_text.lstrip("\ufeff")))
    headers = list(reader.fieldnames or [])
    if not headers:
        raise ValueError("CSV is missing a header row.")

    col_map = _detect_columns(headers)
    if column_mapping:
        col_map.update({k: v for k, v in column_mapping.items() if v})

    parsed_rows: list[dict[str, Any]] = []
    for raw in reader:
        t_date = str(raw.get(col_map.get("trade_date", ""), "") or "").strip()
        if not t_date:
            # Allow CDC holding snapshots without dates
            t_date = datetime.now(timezone.utc).date().isoformat()
        sym_raw = str(raw.get(col_map.get("symbol", ""), "") or "").strip().upper()
        sym = sym_raw or None
        act_raw = str(raw.get(col_map.get("action", ""), "") or "")
        action = _norm_action(act_raw, source_type)
        qty = abs(_parse_num(raw.get(col_map.get("quantity", ""))))
        price = abs(_parse_num(raw.get(col_map.get("price", ""))))
        gross = _parse_num(raw.get(col_map.get("gross_amount", "")))
        if gross == 0.0 and qty > 0 and price > 0:
            gross = qty * price
        fees = abs(_parse_num(raw.get(col_map.get("fees", ""))))
        tax = abs(_parse_num(raw.get(col_map.get("tax", ""))))
        net = _parse_num(raw.get(col_map.get("net_amount", "")))
        if net == 0.0:
            if action == "BUY":
                net = -(abs(gross) + fees + tax)
            elif action in ("SELL", "DIVIDEND", "DEPOSIT"):
                net = abs(gross) - fees - tax
            elif action == "WITHDRAW":
                net = -(abs(gross) + fees + tax)
        row_sig = f"{t_date}|{sym or ''}|{action}|{qty:.4f}|{price:.4f}|{gross:.2f}|{fees:.2f}|{tax:.2f}|{net:.2f}"
        row_hash = hashlib.sha256(row_sig.encode("utf-8")).hexdigest()
        parsed_rows.append(
            {
                "row_hash": row_hash,
                "trade_date": t_date,
                "symbol": sym,
                "action": action,
                "quantity": qty,
                "price": price,
                "gross_amount": gross,
                "fees": fees,
                "tax": tax,
                "net_amount": net,
                "raw_json": json.dumps(raw),
            }
        )

    inserted = 0
    skipped = 0
    with connect(db_path) as conn:
        dup_file = conn.execute(
            """
            SELECT id, row_count, inserted_rows, skipped_duplicates, imported_at
            FROM statement_imports
            WHERE portfolio_id=? AND source_type=? AND content_sha256=?
            """,
            (int(portfolio_id), source_type, content_sha),
        ).fetchone()
        if dup_file:
            return {
                "duplicate_file": True,
                "import_id": int(dup_file["id"]),
                "row_count": int(dup_file["row_count"]),
                "inserted_rows": 0,
                "skipped_duplicates": int(dup_file["row_count"]),
                "message": "Identical file was already imported; no rows duplicated.",
            }

        cur = conn.execute(
            """
            INSERT INTO statement_imports(portfolio_id, source_type, filename, content_sha256, row_count, notes, imported_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                int(portfolio_id),
                source_type,
                filename.strip() or f"{source_type}.csv",
                content_sha,
                len(parsed_rows),
                notes.strip(),
                datetime.now(timezone.utc).isoformat(timespec="seconds"),
            ),
        )
        import_id = int(cur.lastrowid)
        for pr in parsed_rows:
            exists = conn.execute(
                """
                SELECT 1 FROM statement_rows
                WHERE portfolio_id=? AND source_type=? AND row_hash=?
                """,
                (int(portfolio_id), source_type, pr["row_hash"]),
            ).fetchone()
            if exists:
                skipped += 1
                continue
            conn.execute(
                """
                INSERT INTO statement_rows(
                    import_id, portfolio_id, source_type, row_hash,
                    trade_date, symbol, action, quantity, price,
                    gross_amount, fees, tax, net_amount, raw_json
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    import_id,
                    int(portfolio_id),
                    source_type,
                    pr["row_hash"],
                    pr["trade_date"],
                    pr["symbol"],
                    pr["action"],
                    pr["quantity"],
                    pr["price"],
                    pr["gross_amount"],
                    pr["fees"],
                    pr["tax"],
                    pr["net_amount"],
                    pr["raw_json"],
                ),
            )
            inserted += 1
        conn.execute(
            "UPDATE statement_imports SET inserted_rows=?, skipped_duplicates=? WHERE id=?",
            (inserted, skipped, import_id),
        )

    return {
        "duplicate_file": False,
        "import_id": import_id,
        "row_count": len(parsed_rows),
        "inserted_rows": inserted,
        "skipped_duplicates": skipped,
        "detected_columns": col_map,
    }


def reconcile_portfolio(
    portfolio_id: int,
    *,
    source_type: str | None = None,
    db_path: str | Path = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    """Compare imported broker/CDC statement rows against portfolio trades and surface every mismatch."""
    ensure_reconciliation_tables(db_path)
    portfolio = get_portfolio(portfolio_id, db_path)
    if not portfolio:
        raise KeyError(f"Portfolio #{portfolio_id} not found.")
    trades = list_trades(portfolio_id, db_path)

    with connect(db_path) as conn:
        if source_type:
            rows = conn.execute(
                "SELECT * FROM statement_rows WHERE portfolio_id=? AND source_type=? ORDER BY trade_date, id",
                (int(portfolio_id), source_type),
            ).fetchall()
            imports = conn.execute(
                "SELECT * FROM statement_imports WHERE portfolio_id=? AND source_type=? ORDER BY id DESC",
                (int(portfolio_id), source_type),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM statement_rows WHERE portfolio_id=? ORDER BY trade_date, id",
                (int(portfolio_id),),
            ).fetchall()
            imports = conn.execute(
                "SELECT * FROM statement_imports WHERE portfolio_id=? ORDER BY id DESC",
                (int(portfolio_id),),
            ).fetchall()
    stmt_rows = [dict(r) for r in rows]

    # Book aggregates
    book_shares: dict[str, float] = {}
    book_fees = 0.0
    book_tax = 0.0
    book_div_gross = 0.0
    book_cash = float(portfolio["initial_cash"])
    for tr in trades:
        t_type = str(tr["trade_type"]).upper()
        sym = str(tr.get("symbol") or "").upper()
        qty = float(tr["quantity"])
        px = float(tr["price"])
        fees = float(tr["fees"])
        tax = float(tr["tax"])
        book_fees += fees
        book_tax += tax
        gross = qty * px
        if t_type == "BUY":
            book_shares[sym] = book_shares.get(sym, 0.0) + qty
            book_cash -= gross + fees + tax
        elif t_type == "SELL":
            book_shares[sym] = book_shares.get(sym, 0.0) - qty
            book_cash += gross - fees - tax
        elif t_type == "DIVIDEND":
            book_div_gross += gross
            book_cash += gross - fees - tax
        elif t_type == "DEPOSIT":
            book_cash += gross - fees - tax
        elif t_type == "WITHDRAW":
            book_cash -= gross + fees + tax

    # Statement aggregates
    stmt_shares: dict[str, float] = {}
    cdc_holdings: dict[str, float] = {}
    stmt_fees = 0.0
    stmt_tax = 0.0
    stmt_div_gross = 0.0
    stmt_cash_delta = 0.0
    for sr in stmt_rows:
        act = str(sr["action"]).upper()
        sym = str(sr.get("symbol") or "").upper()
        qty = float(sr["quantity"])
        stmt_fees += float(sr["fees"])
        stmt_tax += float(sr["tax"])
        if act == "HOLDING" and sym:
            cdc_holdings[sym] = qty
        elif act == "BUY" and sym:
            stmt_shares[sym] = stmt_shares.get(sym, 0.0) + qty
            stmt_cash_delta += float(sr["net_amount"])
        elif act == "SELL" and sym:
            stmt_shares[sym] = stmt_shares.get(sym, 0.0) - qty
            stmt_cash_delta += float(sr["net_amount"])
        elif act == "DIVIDEND":
            stmt_div_gross += abs(float(sr["gross_amount"]))
            stmt_cash_delta += float(sr["net_amount"])
        elif act in ("DEPOSIT", "WITHDRAW"):
            stmt_cash_delta += float(sr["net_amount"])

    # Combine CDC holding snapshot if present, else net flow
    target_shares = cdc_holdings if cdc_holdings else stmt_shares
    all_syms = sorted(set(book_shares) | set(target_shares))
    share_diffs: list[dict[str, Any]] = []
    for sym in all_syms:
        if not sym:
            continue
        b_q = round(book_shares.get(sym, 0.0), 4)
        s_q = round(target_shares.get(sym, 0.0), 4)
        diff = round(s_q - b_q, 4)
        share_diffs.append(
            {
                "symbol": sym,
                "book_qty": b_q,
                "statement_qty": s_q,
                "diff": diff,
                "matched": abs(diff) < 1e-4,
            }
        )

    mismatches = [d for d in share_diffs if not d["matched"]]
    cash_diff = round(stmt_cash_delta - (book_cash - float(portfolio["initial_cash"])), 2) if stmt_rows else 0.0
    fees_diff = round(stmt_fees - book_fees, 2) if stmt_rows else 0.0
    tax_diff = round(stmt_tax - book_tax, 2) if stmt_rows else 0.0
    div_diff = round(stmt_div_gross - book_div_gross, 2) if stmt_rows else 0.0

    return {
        "portfolio_id": int(portfolio_id),
        "imports": [dict(i) for i in imports],
        "statement_row_count": len(stmt_rows),
        "share_comparison": share_diffs,
        "share_mismatch_count": len(mismatches),
        "totals": {
            "book_fees": round(book_fees, 2),
            "statement_fees": round(stmt_fees, 2),
            "fees_diff": fees_diff,
            "book_tax": round(book_tax, 2),
            "statement_tax": round(stmt_tax, 2),
            "tax_diff": tax_diff,
            "book_dividend_gross": round(book_div_gross, 2),
            "statement_dividend_gross": round(stmt_div_gross, 2),
            "dividend_diff": div_diff,
            "book_cash_flow": round(book_cash - float(portfolio["initial_cash"]), 2),
            "statement_cash_flow": round(stmt_cash_delta, 2),
            "cash_flow_diff": cash_diff,
        },
        "reconciled": bool(
            stmt_rows
            and len(mismatches) == 0
            and abs(fees_diff) < 0.05
            and abs(tax_diff) < 0.05
            and abs(div_diff) < 0.05
            and abs(cash_diff) < 0.5
        ),
    }
