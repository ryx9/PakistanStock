from __future__ import annotations

import csv
import io
import json
import math
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pandas as pd

from pakistan_stock.database import connect, DEFAULT_DB_PATH, get_portfolio, insert_trade, list_trades


def ensure_corporate_action_tables(db_path: str | Path = DEFAULT_DB_PATH) -> None:
    with connect(db_path) as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS corporate_actions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                symbol TEXT NOT NULL COLLATE NOCASE,
                action_type TEXT NOT NULL CHECK (action_type IN ('SPLIT', 'BONUS', 'RIGHTS', 'DIVIDEND', 'BOOK_CLOSURE')),
                ex_date TEXT NOT NULL,
                record_date TEXT,
                payment_date TEXT,
                book_closure_from TEXT,
                book_closure_to TEXT,
                ratio_from REAL NOT NULL DEFAULT 1.0,
                ratio_to REAL NOT NULL DEFAULT 1.0,
                ratio_pct REAL,
                subscription_price REAL,
                dividend_per_share REAL,
                source TEXT NOT NULL DEFAULT 'manual',
                source_url TEXT NOT NULL DEFAULT '',
                period TEXT NOT NULL DEFAULT '',
                published_date TEXT,
                fetched_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                status TEXT NOT NULL DEFAULT 'detected' CHECK (status IN ('detected', 'approved', 'applied', 'ignored', 'reverted')),
                notes TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS idx_corp_actions_symbol ON corporate_actions(symbol, ex_date);
            CREATE INDEX IF NOT EXISTS idx_corp_actions_status ON corporate_actions(status);

            CREATE TABLE IF NOT EXISTS corporate_action_applications (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                action_id INTEGER NOT NULL,
                portfolio_id INTEGER NOT NULL,
                subscribed INTEGER,
                cash_in_lieu REAL NOT NULL DEFAULT 0.0,
                fractional_shares REAL NOT NULL DEFAULT 0.0,
                applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                reverted_at TEXT,
                before_json TEXT NOT NULL DEFAULT '{}',
                after_json TEXT NOT NULL DEFAULT '{}',
                created_trade_ids_json TEXT NOT NULL DEFAULT '[]',
                FOREIGN KEY (action_id) REFERENCES corporate_actions(id) ON DELETE CASCADE,
                FOREIGN KEY (portfolio_id) REFERENCES portfolios(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_ca_apps_action ON corporate_action_applications(action_id, portfolio_id);
            """
        )


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def create_corporate_action(
    *,
    symbol: str,
    action_type: str,
    ex_date: str,
    record_date: str | None = None,
    payment_date: str | None = None,
    book_closure_from: str | None = None,
    book_closure_to: str | None = None,
    ratio_from: float = 1.0,
    ratio_to: float = 1.0,
    ratio_pct: float | None = None,
    subscription_price: float | None = None,
    dividend_per_share: float | None = None,
    source: str = "manual",
    source_url: str = "",
    period: str = "",
    published_date: str | None = None,
    status: str = "approved",
    notes: str = "",
    db_path: str | Path = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    ensure_corporate_action_tables(db_path)
    sym = symbol.strip().upper()
    if not sym:
        raise ValueError("Symbol is required.")
    a_type = action_type.strip().upper()
    if a_type not in ("SPLIT", "BONUS", "RIGHTS", "DIVIDEND", "BOOK_CLOSURE"):
        raise ValueError(f"Unsupported action_type: {action_type}")
    if status not in ("detected", "approved", "ignored"):
        raise ValueError("Initial status must be detected, approved, or ignored.")
    if a_type == "SPLIT":
        if ratio_from <= 0 or ratio_to <= 0:
            raise ValueError("Split ratio_from and ratio_to must be positive.")
    if a_type == "BONUS":
        if ratio_pct is None or ratio_pct <= 0:
            raise ValueError("Bonus ratio_pct must be positive (e.g., 10 for 10% bonus).")
        ratio_from = 100.0
        ratio_to = 100.0 + float(ratio_pct)
    if a_type == "RIGHTS":
        if ratio_pct is None or ratio_pct <= 0:
            raise ValueError("Rights ratio_pct must be positive (e.g., 20 for 20% rights).")
        if subscription_price is None or subscription_price < 0:
            raise ValueError("Rights subscription_price must be non-negative.")
    if a_type == "DIVIDEND":
        if dividend_per_share is None or dividend_per_share <= 0:
            raise ValueError("dividend_per_share must be positive.")

    with connect(db_path) as conn:
        cur = conn.execute(
            """
            INSERT INTO corporate_actions(
                symbol, action_type, ex_date, record_date, payment_date,
                book_closure_from, book_closure_to, ratio_from, ratio_to,
                ratio_pct, subscription_price, dividend_per_share,
                source, source_url, period, published_date, fetched_at, status, notes
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                sym,
                a_type,
                ex_date.strip(),
                record_date,
                payment_date,
                book_closure_from,
                book_closure_to,
                float(ratio_from),
                float(ratio_to),
                float(ratio_pct) if ratio_pct is not None else None,
                float(subscription_price) if subscription_price is not None else None,
                float(dividend_per_share) if dividend_per_share is not None else None,
                source.strip() or "manual",
                source_url.strip(),
                period.strip(),
                published_date,
                _now_iso(),
                status,
                notes.strip(),
            ),
        )
        row = conn.execute(
            "SELECT * FROM corporate_actions WHERE id=?", (int(cur.lastrowid),)
        ).fetchone()
    return dict(row)


def list_corporate_actions(
    *,
    symbol: str = "",
    status: str = "",
    action_type: str = "",
    db_path: str | Path = DEFAULT_DB_PATH,
) -> list[dict[str, Any]]:
    ensure_corporate_action_tables(db_path)
    clauses: list[str] = []
    params: list[object] = []
    if symbol.strip():
        clauses.append("UPPER(ca.symbol)=?")
        params.append(symbol.strip().upper())
    if status.strip():
        clauses.append("ca.status=?")
        params.append(status.strip().lower())
    if action_type.strip():
        clauses.append("ca.action_type=?")
        params.append(action_type.strip().upper())
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with connect(db_path) as conn:
        rows = conn.execute(
            f"""
            SELECT ca.*,
                   (SELECT COUNT(*) FROM corporate_action_applications a
                    WHERE a.action_id = ca.id AND a.reverted_at IS NULL) AS active_applications
            FROM corporate_actions ca
            {where}
            ORDER BY ca.ex_date DESC, ca.id DESC
            """,
            params,
        ).fetchall()
    return [dict(r) for r in rows]


def update_corporate_action_status(
    action_id: int, status: str, db_path: str | Path = DEFAULT_DB_PATH
) -> dict[str, Any]:
    ensure_corporate_action_tables(db_path)
    if status not in ("detected", "approved", "ignored"):
        raise ValueError("Status must be detected, approved, or ignored.")
    with connect(db_path) as conn:
        cur = conn.execute(
            "UPDATE corporate_actions SET status=? WHERE id=?", (status, int(action_id))
        )
        if cur.rowcount == 0:
            raise KeyError(f"Corporate action #{action_id} not found.")
        row = conn.execute("SELECT * FROM corporate_actions WHERE id=?", (int(action_id),)).fetchone()
    return dict(row)


def detect_potential_splits(
    db_path: str | Path = DEFAULT_DB_PATH,
    *,
    jump_threshold: float = 0.35,
    lookback_days: int = 180,
) -> list[dict[str, Any]]:
    """Scan local raw prices for large overnight jumps and record them as `detected` proposals.

    Never auto-applies anything: user must review and approve/ignore.
    """
    ensure_corporate_action_tables(db_path)
    created: list[dict[str, Any]] = []
    with connect(db_path) as conn:
        max_date = conn.execute("SELECT MAX(date) FROM prices").fetchone()[0]
        if not max_date:
            return []
        cutoff = (pd.Timestamp(max_date) - pd.Timedelta(days=lookback_days)).date().isoformat()
        rows = conn.execute(
            """
            SELECT UPPER(symbol) AS sym, date, close
            FROM prices
            WHERE date >= ? AND close IS NOT NULL AND close > 0
            ORDER BY UPPER(symbol), date ASC
            """,
            (cutoff,),
        ).fetchall()
        existing = {
            (str(r["sym"]).upper(), str(r["ex_date"]))
            for r in conn.execute(
                "SELECT UPPER(symbol) AS sym, ex_date FROM corporate_actions WHERE action_type='SPLIT'"
            ).fetchall()
        }

    prev_sym: str | None = None
    prev_close: float | None = None
    candidates: list[tuple[str, str, float, float, float]] = []
    for row in rows:
        sym = str(row["sym"])
        d = str(row["date"])
        c = float(row["close"])
        if sym == prev_sym and prev_close and prev_close > 0:
            ratio = c / prev_close
            chg = abs(ratio - 1.0)
            if chg >= jump_threshold and (sym, d) not in existing:
                candidates.append((sym, d, prev_close, c, ratio))
        prev_sym = sym
        prev_close = c

    for sym, d, prev_c, curr_c, ratio in candidates:
        # Suggest nearest clean integer ratio only as a proposal note
        if ratio < 1.0:
            approx = max(2, round(1.0 / ratio))
            rf, rt = 1.0, float(approx)
        else:
            approx = max(2, round(ratio))
            rf, rt = float(approx), 1.0
        rec = create_corporate_action(
            symbol=sym,
            action_type="SPLIT",
            ex_date=d,
            ratio_from=rf,
            ratio_to=rt,
            source="detector.price_jump",
            period=d,
            published_date=None,
            status="detected",
            notes=(
                f"Auto-detected {((curr_c - prev_c) / prev_c) * 100:+.1f}% raw close jump "
                f"({prev_c:.2f} -> {curr_c:.2f}). Review official PSX filing before approving."
            ),
            db_path=db_path,
        )
        created.append(rec)
    return created


def _split_bonus_events(symbol: str, db_path: str | Path) -> list[dict[str, Any]]:
    ensure_corporate_action_tables(db_path)
    with connect(db_path) as conn:
        rows = conn.execute(
            """
            SELECT ex_date, action_type, ratio_from, ratio_to, ratio_pct
            FROM corporate_actions
            WHERE UPPER(symbol)=?
              AND action_type IN ('SPLIT', 'BONUS')
              AND status IN ('approved', 'applied')
            ORDER BY ex_date ASC, id ASC
            """,
            (symbol.strip().upper(),),
        ).fetchall()
    return [dict(r) for r in rows]


def apply_split_adjustments_to_frame(
    symbol: str, frame: pd.DataFrame, db_path: str | Path = DEFAULT_DB_PATH
) -> pd.DataFrame:
    """Compute backward-adjusted OHLCV columns without modifying raw DB prices.

    For a 10-for-1 forward split (ratio_from=1, ratio_to=10), prices BEFORE ex_date
    are divided by 10 and volume multiplied by 10.
    For a 1-for-10 reverse split (ratio_from=10, ratio_to=1), prices BEFORE ex_date
    are multiplied by 10 and volume divided by 10.
    """
    if frame.empty:
        return frame.copy()
    events = _split_bonus_events(symbol, db_path)
    out = frame.copy()
    for col in ("open", "high", "low", "close"):
        if col in out.columns:
            out[f"adj_{col}"] = pd.to_numeric(out[col], errors="coerce")
    if "volume" in out.columns:
        out["adj_volume"] = pd.to_numeric(out["volume"], errors="coerce")
    out["adjustment_factor"] = 1.0

    if not events:
        return out

    dates = pd.to_datetime(out["date"]).dt.strftime("%Y-%m-%d")
    for ev in events:
        ex_date = str(ev["ex_date"])
        factor = float(ev["ratio_to"]) / float(ev["ratio_from"]) if float(ev["ratio_from"]) > 0 else 1.0
        if factor <= 0 or abs(factor - 1.0) < 1e-12:
            continue
        mask = dates < ex_date
        if not mask.any():
            continue
        out.loc[mask, "adjustment_factor"] = out.loc[mask, "adjustment_factor"] / factor
        for col in ("open", "high", "low", "close"):
            adj_col = f"adj_{col}"
            if adj_col in out.columns:
                out.loc[mask, adj_col] = out.loc[mask, adj_col] / factor
        if "adj_volume" in out.columns:
            out.loc[mask, "adj_volume"] = out.loc[mask, "adj_volume"] * factor
    return out


def get_adjusted_prices(
    symbol: str, db_path: str | Path = DEFAULT_DB_PATH
) -> dict[str, Any]:
    sym = symbol.strip().upper()
    with connect(db_path) as conn:
        rows = conn.execute(
            """
            SELECT date, open, high, low, close, volume, is_anomaly
            FROM prices
            WHERE UPPER(symbol)=?
            ORDER BY date ASC
            """,
            (sym,),
        ).fetchall()
    frame = pd.DataFrame([dict(r) for r in rows])
    adjusted = apply_split_adjustments_to_frame(sym, frame, db_path)
    return {
        "symbol": sym,
        "events": _split_bonus_events(sym, db_path),
        "rows": adjusted.to_dict("records") if not adjusted.empty else [],
    }


def apply_corporate_action_to_portfolio(
    action_id: int,
    portfolio_id: int,
    *,
    subscribed: bool = False,
    wht_pct: float = 15.0,
    cash_in_lieu_per_fraction: float = 0.0,
    db_path: str | Path = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    """Apply an approved corporate action ONCE to a portfolio with full audit trail.

    - SPLIT: scales pre-ex-date BUY/SELL trade prices/quantities in an auditable reversible
      way by saving the original `trades` rows in `before_json`. Position value and total
      cost basis remain unchanged.
    - BONUS: inserts a zero-cost BUY for whole bonus shares (floor), recording fractional
      shares and optional cash-in-lieu deposit.
    - RIGHTS: if subscribed=True, inserts BUY at subscription_price for whole entitled shares;
      if subscribed=False, records audit entry with no share/cash change.
    - DIVIDEND: inserts DIVIDEND entry based on shares held strictly before ex_date,
      applying WHT %.
    """
    ensure_corporate_action_tables(db_path)
    portfolio = get_portfolio(portfolio_id, db_path)
    if not portfolio:
        raise KeyError(f"Portfolio #{portfolio_id} not found.")

    with connect(db_path) as conn:
        action_row = conn.execute(
            "SELECT * FROM corporate_actions WHERE id=?", (int(action_id),)
        ).fetchone()
        if not action_row:
            raise KeyError(f"Corporate action #{action_id} not found.")
        action = dict(action_row)
        if action["status"] == "detected":
            raise ValueError("Approve this detected corporate action before applying it.")
        if action["status"] == "ignored":
            raise ValueError("Ignored corporate action cannot be applied.")
        already = conn.execute(
            """
            SELECT id FROM corporate_action_applications
            WHERE action_id=? AND portfolio_id=? AND reverted_at IS NULL
            """,
            (int(action_id), int(portfolio_id)),
        ).fetchone()
        if already:
            raise ValueError(
                f"Corporate action #{action_id} is already applied to portfolio #{portfolio_id}."
            )

    sym = str(action["symbol"]).upper()
    ex_date = str(action["ex_date"])
    a_type = str(action["action_type"]).upper()
    trades = list_trades(portfolio_id, db_path)

    # Calculate shares held before ex_date
    held_before = 0.0
    for tr in trades:
        if str(tr.get("symbol") or "").upper() != sym:
            continue
        if str(tr["trade_date"]) >= ex_date:
            continue
        if tr["trade_type"] == "BUY":
            held_before += float(tr["quantity"])
        elif tr["trade_type"] == "SELL":
            held_before -= float(tr["quantity"])
    held_before = max(0.0, held_before)

    before_snapshot: dict[str, Any] = {"held_before": held_before, "trades": []}
    after_snapshot: dict[str, Any] = {}
    created_trade_ids: list[int] = []
    fractional = 0.0
    cash_in_lieu = 0.0

    if a_type == "SPLIT":
        factor = float(action["ratio_to"]) / float(action["ratio_from"])
        if factor <= 0:
            raise ValueError("Invalid split factor.")
        affected = [
            tr
            for tr in trades
            if str(tr.get("symbol") or "").upper() == sym
            and tr["trade_type"] in ("BUY", "SELL")
            and str(tr["trade_date"]) < ex_date
        ]
        before_snapshot["trades"] = affected
        with connect(db_path) as conn:
            for tr in affected:
                new_qty = float(tr["quantity"]) * factor
                new_px = float(tr["price"]) / factor
                conn.execute(
                    "UPDATE trades SET quantity=?, price=? WHERE id=?",
                    (new_qty, new_px, int(tr["id"])),
                )
        after_snapshot = {"factor": factor, "adjusted_trade_count": len(affected), "held_after": held_before * factor}

    elif a_type == "BONUS":
        pct = float(action["ratio_pct"] or 0.0)
        raw_bonus = held_before * (pct / 100.0)
        whole_shares = math.floor(raw_bonus + 1e-9)
        fractional = max(0.0, raw_bonus - whole_shares)
        if whole_shares > 0:
            t = insert_trade(
                portfolio_id=portfolio_id,
                symbol=sym,
                trade_type="BUY",
                trade_date=ex_date,
                quantity=float(whole_shares),
                price=0.0,
                fees=0.0,
                tax=0.0,
                notes=f"Corporate action #{action_id}: {pct:g}% bonus shares ({fractional:.4f} frac).",
                db_path=db_path,
            )
            created_trade_ids.append(int(t["id"]))
        if fractional > 1e-6 and cash_in_lieu_per_fraction > 0:
            cash_in_lieu = round(fractional * cash_in_lieu_per_fraction, 2)
            dep = insert_trade(
                portfolio_id=portfolio_id,
                symbol=None,
                trade_type="DEPOSIT",
                trade_date=ex_date,
                quantity=1.0,
                price=cash_in_lieu,
                notes=f"Corporate action #{action_id}: cash-in-lieu for {fractional:.4f} fractional {sym} bonus shares.",
                db_path=db_path,
            )
            created_trade_ids.append(int(dep["id"]))
        after_snapshot = {
            "raw_bonus": raw_bonus,
            "whole_shares": whole_shares,
            "fractional": round(fractional, 6),
            "cash_in_lieu": cash_in_lieu,
        }

    elif a_type == "RIGHTS":
        pct = float(action["ratio_pct"] or 0.0)
        sub_px = float(action["subscription_price"] or 0.0)
        entitled = held_before * (pct / 100.0)
        whole_rights = math.floor(entitled + 1e-9)
        fractional = max(0.0, entitled - whole_rights)
        if subscribed and whole_rights > 0:
            t = insert_trade(
                portfolio_id=portfolio_id,
                symbol=sym,
                trade_type="BUY",
                trade_date=ex_date,
                quantity=float(whole_rights),
                price=sub_px,
                fees=0.0,
                tax=0.0,
                notes=f"Corporate action #{action_id}: subscribed {whole_rights} {sym} rights @ PKR {sub_px:.2f}.",
                db_path=db_path,
            )
            created_trade_ids.append(int(t["id"]))
        after_snapshot = {
            "subscribed": bool(subscribed),
            "entitled": entitled,
            "whole_rights": whole_rights,
            "subscription_price": sub_px,
            "fractional": round(fractional, 6),
        }

    elif a_type == "DIVIDEND":
        dps = float(action["dividend_per_share"] or 0.0)
        if held_before > 0 and dps > 0:
            gross = held_before * dps
            tax_amt = round(gross * (max(0.0, wht_pct) / 100.0), 2)
            t = insert_trade(
                portfolio_id=portfolio_id,
                symbol=sym,
                trade_type="DIVIDEND",
                trade_date=str(action.get("payment_date") or ex_date),
                quantity=held_before,
                price=dps,
                fees=0.0,
                tax=tax_amt,
                notes=f"Corporate action #{action_id}: dividend PKR {dps:.2f}/sh (WHT {wht_pct:g}%).",
                db_path=db_path,
            )
            created_trade_ids.append(int(t["id"]))
            after_snapshot = {"gross": gross, "tax": tax_amt, "net": gross - tax_amt, "held_before": held_before}
        else:
            after_snapshot = {"gross": 0.0, "tax": 0.0, "net": 0.0, "held_before": held_before}
    else:  # BOOK_CLOSURE
        after_snapshot = {"held_before": held_before, "note": "Book closure recorded for calendar/alerts."}

    with connect(db_path) as conn:
        cur = conn.execute(
            """
            INSERT INTO corporate_action_applications(
                action_id, portfolio_id, subscribed, cash_in_lieu, fractional_shares,
                applied_at, before_json, after_json, created_trade_ids_json
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                int(action_id),
                int(portfolio_id),
                int(bool(subscribed)) if a_type == "RIGHTS" else None,
                float(cash_in_lieu),
                float(fractional),
                _now_iso(),
                json.dumps(before_snapshot),
                json.dumps(after_snapshot),
                json.dumps(created_trade_ids),
            ),
        )
        conn.execute(
            "UPDATE corporate_actions SET status='applied' WHERE id=?", (int(action_id),)
        )
        app_row = conn.execute(
            "SELECT * FROM corporate_action_applications WHERE id=?", (int(cur.lastrowid),)
        ).fetchone()
    return dict(app_row)


def undo_corporate_action_application(
    application_id: int, db_path: str | Path = DEFAULT_DB_PATH
) -> dict[str, Any]:
    ensure_corporate_action_tables(db_path)
    with connect(db_path) as conn:
        app_row = conn.execute(
            "SELECT * FROM corporate_action_applications WHERE id=?", (int(application_id),)
        ).fetchone()
        if not app_row:
            raise KeyError(f"Application #{application_id} not found.")
        if app_row["reverted_at"] is not None:
            raise ValueError("This corporate action application has already been reverted.")
        action_id = int(app_row["action_id"])
        before = json.loads(app_row["before_json"] or "{}")
        created_ids = json.loads(app_row["created_trade_ids_json"] or "[]")

        # Restore modified trades (e.g., SPLIT)
        for tr in before.get("trades", []):
            conn.execute(
                "UPDATE trades SET quantity=?, price=? WHERE id=?",
                (float(tr["quantity"]), float(tr["price"]), int(tr["id"])),
            )
        # Remove created trades (e.g., BONUS / RIGHTS / DIVIDEND)
        for tid in created_ids:
            conn.execute("DELETE FROM trades WHERE id=?", (int(tid),))

        conn.execute(
            "UPDATE corporate_action_applications SET reverted_at=? WHERE id=?",
            (_now_iso(), int(application_id)),
        )
        remaining = conn.execute(
            "SELECT COUNT(*) FROM corporate_action_applications WHERE action_id=? AND reverted_at IS NULL",
            (action_id,),
        ).fetchone()[0]
        if remaining == 0:
            conn.execute(
                "UPDATE corporate_actions SET status='reverted' WHERE id=?", (action_id,)
            )
        updated = conn.execute(
            "SELECT * FROM corporate_action_applications WHERE id=?", (int(application_id),)
        ).fetchone()
    return dict(updated)


def list_applications(
    portfolio_id: int | None = None, db_path: str | Path = DEFAULT_DB_PATH
) -> list[dict[str, Any]]:
    ensure_corporate_action_tables(db_path)
    where = "WHERE a.portfolio_id=?" if portfolio_id is not None else ""
    params = (int(portfolio_id),) if portfolio_id is not None else ()
    with connect(db_path) as conn:
        rows = conn.execute(
            f"""
            SELECT a.*, ca.symbol, ca.action_type, ca.ex_date
            FROM corporate_action_applications a
            JOIN corporate_actions ca ON ca.id = a.action_id
            {where}
            ORDER BY a.id DESC
            """,
            params,
        ).fetchall()
    return [dict(r) for r in rows]


_RE_PCT = re.compile(r"(\d+(?:\.\d+)?)\s*%")
_RE_PER_SHARE = re.compile(r"(?:rs\.?|pkr)\s*(\d+(?:\.\d+)?)\s*(?:/|per)\s*(?:share|sh)", re.IGNORECASE)
_RE_RIGHTS_PRICE = re.compile(r"(?:at|@)\s*(?:rs\.?|pkr)\s*(\d+(?:\.\d+)?)", re.IGNORECASE)
_RE_ISO_DATE = re.compile(r"\b(\d{4}-\d{2}-\d{2})\b")
_RE_SPLIT_PAR = re.compile(r"rs\.?\s*(\d+(?:\.\d+)?)\s*(?:to|into)\s*rs\.?\s*(\d+(?:\.\d+)?)", re.IGNORECASE)


def parse_corporate_action_from_announcement(
    *,
    symbol: str,
    title: str,
    body: str = "",
    published_date: str = "",
    source: str = "psx_announcement",
    source_url: str = "",
    par_value: float = 10.0,
) -> dict[str, Any] | None:
    """Best-effort extraction of a corporate action proposal from a PSX notice.

    Always returned with status='detected' so the user must approve before anything
    touches holdings or adjusted series.
    """
    text = f"{title} {body}".strip()
    low = text.lower()
    sym = symbol.strip().upper()
    if not sym or not text:
        return None
    dates = _RE_ISO_DATE.findall(text)
    ex_date = dates[0] if dates else (published_date[:10] if published_date else "")
    if not ex_date:
        return None

    base = {
        "symbol": sym,
        "ex_date": ex_date,
        "source": source,
        "source_url": source_url,
        "published_date": published_date[:10] if published_date else None,
        "status": "detected",
        "notes": title[:240],
    }

    if any(k in low for k in ("cash dividend", "interim dividend", "final dividend", "dividend")):
        m_ps = _RE_PER_SHARE.search(text)
        m_pct = _RE_PCT.search(text)
        dps: float | None = None
        if m_ps:
            dps = float(m_ps.group(1))
        elif m_pct:
            dps = round((float(m_pct.group(1)) / 100.0) * par_value, 4)
        if dps and dps > 0:
            return {**base, "action_type": "DIVIDEND", "dividend_per_share": dps}

    if "bonus" in low:
        m_pct = _RE_PCT.search(text)
        if m_pct and float(m_pct.group(1)) > 0:
            return {**base, "action_type": "BONUS", "ratio_pct": float(m_pct.group(1))}

    if "right share" in low or "rights issue" in low or "right issue" in low:
        m_pct = _RE_PCT.search(text)
        m_price = _RE_RIGHTS_PRICE.search(text)
        if m_pct and float(m_pct.group(1)) > 0:
            return {
                **base,
                "action_type": "RIGHTS",
                "ratio_pct": float(m_pct.group(1)),
                "subscription_price": float(m_price.group(1)) if m_price else par_value,
            }

    if "sub-division" in low or "subdivision" in low or "stock split" in low:
        m_par = _RE_SPLIT_PAR.search(text)
        if m_par:
            old_par = float(m_par.group(1))
            new_par = float(m_par.group(2))
            if old_par > 0 and new_par > 0 and old_par != new_par:
                return {**base, "action_type": "SPLIT", "ratio_from": 1.0, "ratio_to": old_par / new_par}

    if "book closure" in low:
        return {
            **base,
            "action_type": "BOOK_CLOSURE",
            "book_closure_from": dates[0] if len(dates) >= 1 else ex_date,
            "book_closure_to": dates[1] if len(dates) >= 2 else (dates[0] if dates else ex_date),
        }

    return None


def scan_announcements_for_corporate_actions(db_path: str | Path = DEFAULT_DB_PATH) -> dict[str, Any]:
    """Scan stored announcements and queue new corporate-action candidates as 'detected'."""
    ensure_corporate_action_tables(db_path)
    created: list[dict[str, Any]] = []
    skipped = 0
    with connect(db_path) as conn:
        has_ann = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='announcements'"
        ).fetchone()
        if not has_ann:
            return {"detected_count": 0, "skipped_duplicates": 0, "actions": []}
        ann_rows = conn.execute(
            "SELECT symbol, title, body, published_date, source, source_url FROM announcements ORDER BY published_date DESC"
        ).fetchall()
        existing = {
            (str(r["symbol"]).upper(), str(r["action_type"]).upper(), str(r["ex_date"]))
            for r in conn.execute("SELECT symbol, action_type, ex_date FROM corporate_actions").fetchall()
        }

    for row in ann_rows:
        parsed = parse_corporate_action_from_announcement(
            symbol=str(row["symbol"] or ""),
            title=str(row["title"] or ""),
            body=str(row["body"] or ""),
            published_date=str(row["published_date"] or ""),
            source=str(row["source"] or "psx_announcement"),
            source_url=str(row["source_url"] or ""),
        )
        if not parsed:
            continue
        sig = (parsed["symbol"], parsed["action_type"], parsed["ex_date"])
        if sig in existing:
            skipped += 1
            continue
        try:
            item = create_corporate_action(**parsed, db_path=db_path)
            existing.add(sig)
            created.append(item)
        except ValueError:
            skipped += 1

    return {"detected_count": len(created), "skipped_duplicates": skipped, "actions": created}


def import_corporate_actions_csv(
    csv_text: str,
    *,
    source: str = "csv_import",
    status: str = "detected",
    db_path: str | Path = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    """Import corporate actions from CSV (columns: symbol, action_type, ex_date, ...)."""
    ensure_corporate_action_tables(db_path)
    reader = csv.DictReader(io.StringIO(csv_text.lstrip("\ufeff")))
    inserted = 0
    errors: list[str] = []

    def _f(v: Any) -> float | None:
        if v is None or str(v).strip() == "":
            return None
        try:
            return float(str(v).replace(",", "").strip())
        except ValueError:
            return None

    for idx, raw in enumerate(reader, start=1):
        try:
            a_type = str(raw.get("action_type") or "").strip().upper()
            create_corporate_action(
                symbol=str(raw.get("symbol") or ""),
                action_type=a_type,
                ex_date=str(raw.get("ex_date") or "").strip(),
                record_date=(str(raw.get("record_date") or "").strip() or None),
                payment_date=(str(raw.get("payment_date") or "").strip() or None),
                book_closure_from=(str(raw.get("book_closure_from") or "").strip() or None),
                book_closure_to=(str(raw.get("book_closure_to") or "").strip() or None),
                ratio_from=_f(raw.get("ratio_from")) or 1.0,
                ratio_to=_f(raw.get("ratio_to")) or 1.0,
                ratio_pct=_f(raw.get("ratio_pct")),
                subscription_price=_f(raw.get("subscription_price")),
                dividend_per_share=_f(raw.get("dividend_per_share")),
                source=str(raw.get("source") or source).strip() or source,
                source_url=str(raw.get("source_url") or "").strip(),
                period=str(raw.get("period") or "").strip(),
                published_date=(str(raw.get("published_date") or "").strip() or None),
                status=status if status in ("detected", "approved", "ignored") else "detected",
                notes=str(raw.get("notes") or "").strip(),
                db_path=db_path,
            )
            inserted += 1
        except Exception as exc:
            errors.append(f"Row {idx}: {exc}")
    return {"inserted": inserted, "errors": errors}
