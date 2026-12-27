from __future__ import annotations

import hashlib
import os
import re
import smtplib
from datetime import date, datetime, timezone
from email.message import EmailMessage
from pathlib import Path
from typing import Any

import requests

from pakistan_stock.database import DEFAULT_DB_PATH, connect
from pakistan_stock.trading import get_portfolio_detail


def ensure_monitoring_tables(db_path: str | Path = DEFAULT_DB_PATH) -> None:
    with connect(db_path) as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS watchlist (
                symbol TEXT PRIMARY KEY COLLATE NOCASE,
                notes TEXT NOT NULL DEFAULT '',
                added_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS announcements (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                symbol TEXT NOT NULL COLLATE NOCASE,
                category TEXT NOT NULL CHECK (category IN ('results', 'material_information', 'board_meeting', 'insider_trade', 'corporate_action', 'general')),
                title TEXT NOT NULL,
                body TEXT NOT NULL DEFAULT '',
                published_date TEXT NOT NULL,
                source TEXT NOT NULL DEFAULT 'manual',
                source_url TEXT NOT NULL DEFAULT '',
                fetched_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                dedupe_hash TEXT NOT NULL UNIQUE
            );
            CREATE INDEX IF NOT EXISTS idx_ann_sym_date ON announcements(symbol, published_date DESC);

            CREATE TABLE IF NOT EXISTS alert_rules (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                rule_type TEXT NOT NULL CHECK (rule_type IN ('price_above', 'price_below', 'stop_loss', 'volume_spike', 'new_filing', 'book_closure', 'stale_sync')),
                symbol TEXT,
                threshold REAL,
                channel TEXT NOT NULL DEFAULT 'log' CHECK (channel IN ('log', 'telegram', 'email')),
                enabled INTEGER NOT NULL DEFAULT 1,
                notes TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS alert_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                rule_id INTEGER,
                dedupe_key TEXT NOT NULL UNIQUE,
                rule_type TEXT NOT NULL,
                symbol TEXT,
                message TEXT NOT NULL,
                delivery_channel TEXT NOT NULL DEFAULT 'log',
                delivery_status TEXT NOT NULL DEFAULT 'logged_only' CHECK (delivery_status IN ('pending', 'sent', 'failed', 'logged_only')),
                attempts INTEGER NOT NULL DEFAULT 0,
                last_error TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                delivered_at TEXT,
                FOREIGN KEY (rule_id) REFERENCES alert_rules(id) ON DELETE SET NULL
            );

            CREATE TABLE IF NOT EXISTS risk_rule_settings (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                max_stock_weight_pct REAL NOT NULL DEFAULT 35.0,
                max_sector_weight_pct REAL NOT NULL DEFAULT 45.0,
                max_risk_per_trade_pct REAL NOT NULL DEFAULT 2.0,
                max_days_to_exit REAL NOT NULL DEFAULT 5.0,
                participation_rate_pct REAL NOT NULL DEFAULT 20.0,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            INSERT OR IGNORE INTO risk_rule_settings(id) VALUES (1);

            CREATE TABLE IF NOT EXISTS trade_theses (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                portfolio_id INTEGER,
                symbol TEXT NOT NULL COLLATE NOCASE,
                reason TEXT NOT NULL,
                target_price REAL,
                stop_loss_price REAL,
                invalidation_condition TEXT NOT NULL DEFAULT '',
                review_date TEXT,
                status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'achieved', 'invalidated', 'closed')),
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS idx_thesis_sym ON trade_theses(symbol, status);

            CREATE TABLE IF NOT EXISTS stock_notes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                symbol TEXT NOT NULL COLLATE NOCASE,
                title TEXT NOT NULL DEFAULT '',
                content TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS idx_stock_notes_sym ON stock_notes(symbol, updated_at DESC);
            """
        )


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def classify_announcement(title: str, body: str = "") -> str:
    txt = f"{title} {body}".lower()
    if any(k in txt for k in ("financial result", "quarterly result", "annual result", "earnings", "profit after tax", "eps", "half year")):
        return "results"
    if any(k in txt for k in ("dividend", "bonus", "right share", "rights", "split", "book closure", "entitlement")):
        return "corporate_action"
    if any(k in txt for k in ("director", "executive", "substantial shareholder", "bought", "sold", "dispos", "insider", "trading in shares")):
        return "insider_trade"
    if any(k in txt for k in ("board meeting", "bm ", "notice of board")):
        return "board_meeting"
    if any(k in txt for k in ("material information", "disclosure of", "unusual movement", "unusual price", "agreement", "discovery", "acquisition", "shutdown", "litigation")):
        return "material_information"
    return "general"


def add_announcement(
    *,
    symbol: str,
    title: str,
    published_date: str,
    body: str = "",
    category: str | None = None,
    source: str = "manual",
    source_url: str = "",
    db_path: str | Path = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    ensure_monitoring_tables(db_path)
    sym = symbol.strip().upper()
    if not sym or not title.strip() or not published_date.strip():
        raise ValueError("symbol, title, and published_date are required.")
    cat = category.strip().lower() if category else classify_announcement(title, body)
    if cat not in ("results", "material_information", "board_meeting", "insider_trade", "corporate_action", "general"):
        cat = classify_announcement(title, body)
    dedupe = hashlib.sha256(f"{sym}|{published_date.strip()}|{title.strip().lower()}|{source_url.strip()}".encode("utf-8")).hexdigest()
    with connect(db_path) as conn:
        existing = conn.execute("SELECT * FROM announcements WHERE dedupe_hash=?", (dedupe,)).fetchone()
        if existing:
            return {**dict(existing), "duplicate": True}
        cur = conn.execute(
            """
            INSERT INTO announcements(symbol, category, title, body, published_date, source, source_url, fetched_at, dedupe_hash)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (sym, cat, title.strip(), body.strip(), published_date.strip(), source.strip() or "manual", source_url.strip(), _now_iso(), dedupe),
        )
        row = conn.execute("SELECT * FROM announcements WHERE id=?", (int(cur.lastrowid),)).fetchone()
    return {**dict(row), "duplicate": False}


def parse_psx_announcements_html(html: str, *, symbol: str = "", source_url: str = "https://dps.psx.com.pk/announcements") -> list[dict[str, Any]]:
    """Parse saved PSX DPS announcement table rows without hitting the network."""
    results: list[dict[str, Any]] = []
    # Match simple <tr> rows containing dates and PDF/document links
    for row_html in re.findall(r"<tr[^>]*>(.*?)</tr>", html, flags=re.IGNORECASE | re.DOTALL):
        href_match = re.search(r'href=["\']([^"\']+\.pdf[^"\']*)["\']', row_html, flags=re.IGNORECASE)
        date_match = re.search(r"(\d{4}-\d{2}-\d{2}|\d{2}[-/]\d{2}[-/]\d{4})", row_html)
        text = re.sub(r"<[^>]+>", " ", row_html)
        text = re.sub(r"\s+", " ", text).strip()
        if not text or not date_match:
            continue
        link = href_match.group(1) if href_match else source_url
        if link.startswith("/"):
            link = f"https://dps.psx.com.pk{link}"
        results.append(
            {
                "symbol": symbol.strip().upper(),
                "published_date": date_match.group(1),
                "title": text[:280],
                "category": classify_announcement(text),
                "source_url": link,
                "source": "psx.dps_html",
            }
        )
    return results


def list_announcements(
    *, symbol: str = "", category: str = "", limit: int = 100, db_path: str | Path = DEFAULT_DB_PATH
) -> list[dict[str, Any]]:
    ensure_monitoring_tables(db_path)
    clauses: list[str] = []
    params: list[object] = []
    if symbol.strip():
        clauses.append("UPPER(symbol)=?")
        params.append(symbol.strip().upper())
    if category.strip():
        clauses.append("category=?")
        params.append(category.strip().lower())
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    params.append(int(limit))
    with connect(db_path) as conn:
        rows = conn.execute(
            f"SELECT * FROM announcements {where} ORDER BY published_date DESC, id DESC LIMIT ?",
            params,
        ).fetchall()
    return [dict(r) for r in rows]


def add_watchlist_symbol(symbol: str, notes: str = "", db_path: str | Path = DEFAULT_DB_PATH) -> dict[str, Any]:
    ensure_monitoring_tables(db_path)
    sym = symbol.strip().upper()
    if not sym:
        raise ValueError("Symbol cannot be empty.")
    with connect(db_path) as conn:
        conn.execute(
            "INSERT INTO watchlist(symbol, notes) VALUES (?, ?) ON CONFLICT(symbol) DO UPDATE SET notes=excluded.notes",
            (sym, notes.strip()),
        )
        row = conn.execute("SELECT * FROM watchlist WHERE UPPER(symbol)=?", (sym,)).fetchone()
    return dict(row)


def list_watchlist(db_path: str | Path = DEFAULT_DB_PATH) -> list[dict[str, Any]]:
    ensure_monitoring_tables(db_path)
    with connect(db_path) as conn:
        rows = conn.execute("SELECT * FROM watchlist ORDER BY symbol ASC").fetchall()
    return [dict(r) for r in rows]


def delete_watchlist_symbol(symbol: str, db_path: str | Path = DEFAULT_DB_PATH) -> bool:
    ensure_monitoring_tables(db_path)
    with connect(db_path) as conn:
        cur = conn.execute("DELETE FROM watchlist WHERE UPPER(symbol)=?", (symbol.strip().upper(),))
    return cur.rowcount > 0


# ---- Stock Notes (rich Markdown notes per monitored/favorited symbol) ----

def list_stock_notes(symbol: str = "", db_path: str | Path = DEFAULT_DB_PATH) -> list[dict[str, Any]]:
    ensure_monitoring_tables(db_path)
    sym = symbol.strip().upper()
    with connect(db_path) as conn:
        if sym:
            rows = conn.execute(
                "SELECT * FROM stock_notes WHERE UPPER(symbol)=? ORDER BY updated_at DESC, id DESC",
                (sym,),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM stock_notes ORDER BY updated_at DESC, id DESC"
            ).fetchall()
    return [dict(r) for r in rows]


def create_stock_note(
    symbol: str,
    title: str = "",
    content: str = "",
    db_path: str | Path = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    ensure_monitoring_tables(db_path)
    sym = symbol.strip().upper()
    if not sym:
        raise ValueError("Symbol cannot be empty.")
    clean_title = title.strip()
    clean_content = content
    if not clean_title and not clean_content.strip():
        raise ValueError("Note title or content is required.")
    now = _now_iso()
    with connect(db_path) as conn:
        # Ensure the symbol is also in watchlist/favorites when adding a note.
        conn.execute("INSERT OR IGNORE INTO watchlist(symbol, notes) VALUES (?, '')", (sym,))
        cur = conn.execute(
            "INSERT INTO stock_notes(symbol, title, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
            (sym, clean_title, clean_content, now, now),
        )
        row = conn.execute("SELECT * FROM stock_notes WHERE id=?", (cur.lastrowid,)).fetchone()
    return dict(row)


def update_stock_note(
    note_id: int,
    title: str | None = None,
    content: str | None = None,
    db_path: str | Path = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    ensure_monitoring_tables(db_path)
    now = _now_iso()
    with connect(db_path) as conn:
        existing = conn.execute("SELECT * FROM stock_notes WHERE id=?", (note_id,)).fetchone()
        if existing is None:
            raise KeyError(f"Note {note_id} not found.")
        next_title = existing["title"] if title is None else title.strip()
        next_content = existing["content"] if content is None else content
        if not next_title and not next_content.strip():
            raise ValueError("Note title or content is required.")
        conn.execute(
            "UPDATE stock_notes SET title=?, content=?, updated_at=? WHERE id=?",
            (next_title, next_content, now, note_id),
        )
        row = conn.execute("SELECT * FROM stock_notes WHERE id=?", (note_id,)).fetchone()
    return dict(row)


def delete_stock_note(note_id: int, db_path: str | Path = DEFAULT_DB_PATH) -> bool:
    ensure_monitoring_tables(db_path)
    with connect(db_path) as conn:
        cur = conn.execute("DELETE FROM stock_notes WHERE id=?", (note_id,))
    return cur.rowcount > 0


# ---- Alerts ----

def create_alert_rule(
    *,
    rule_type: str,
    symbol: str | None = None,
    threshold: float | None = None,
    channel: str = "log",
    notes: str = "",
    db_path: str | Path = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    ensure_monitoring_tables(db_path)
    sym = symbol.strip().upper() if symbol and symbol.strip() else None
    with connect(db_path) as conn:
        cur = conn.execute(
            "INSERT INTO alert_rules(rule_type, symbol, threshold, channel, notes) VALUES (?, ?, ?, ?, ?)",
            (rule_type, sym, float(threshold) if threshold is not None else None, channel, notes.strip()),
        )
        row = conn.execute("SELECT * FROM alert_rules WHERE id=?", (int(cur.lastrowid),)).fetchone()
    return dict(row)


def list_alert_rules(db_path: str | Path = DEFAULT_DB_PATH) -> list[dict[str, Any]]:
    ensure_monitoring_tables(db_path)
    with connect(db_path) as conn:
        rows = conn.execute("SELECT * FROM alert_rules ORDER BY id DESC").fetchall()
    return [dict(r) for r in rows]


def list_alert_events(limit: int = 100, db_path: str | Path = DEFAULT_DB_PATH) -> list[dict[str, Any]]:
    ensure_monitoring_tables(db_path)
    with connect(db_path) as conn:
        rows = conn.execute("SELECT * FROM alert_events ORDER BY id DESC LIMIT ?", (int(limit),)).fetchall()
    return [dict(r) for r in rows]


def _deliver_alert(channel: str, message: str, subject: str = "PSX Market Explorer Alert") -> tuple[str, str]:
    """Send via Telegram or SMTP using env secrets only; returns (status, error)."""
    if channel == "log":
        return "logged_only", ""
    if channel == "telegram":
        token = os.getenv("PSX_TELEGRAM_BOT_TOKEN", "").strip()
        chat_id = os.getenv("PSX_TELEGRAM_CHAT_ID", "").strip()
        if not token or not chat_id:
            return "failed", "Telegram credentials not configured in .env."
        try:
            resp = requests.post(
                f"https://api.telegram.org/bot{token}/sendMessage",
                json={"chat_id": chat_id, "text": message},
                timeout=10,
            )
            if resp.status_code == 200:
                return "sent", ""
            return "failed", f"Telegram HTTP {resp.status_code}"
        except Exception as exc:
            return "failed", f"Telegram error: {type(exc).__name__}"
    if channel == "email":
        host = os.getenv("PSX_SMTP_HOST", "").strip()
        port = int(os.getenv("PSX_SMTP_PORT", "587"))
        user = os.getenv("PSX_SMTP_USER", "").strip()
        pwd = os.getenv("PSX_SMTP_PASSWORD", "").strip()
        to_addr = os.getenv("PSX_ALERT_EMAIL_TO", "").strip()
        from_addr = os.getenv("PSX_ALERT_EMAIL_FROM", user).strip()
        if not host or not to_addr:
            return "failed", "SMTP host/recipient not configured in .env."
        try:
            msg = EmailMessage()
            msg["Subject"] = subject
            msg["From"] = from_addr
            msg["To"] = to_addr
            msg.set_content(message)
            with smtplib.SMTP(host, port, timeout=10) as smtp:
                smtp.starttls()
                if user and pwd:
                    smtp.login(user, pwd)
                smtp.send_message(msg)
            return "sent", ""
        except Exception as exc:
            return "failed", f"SMTP error: {type(exc).__name__}"
    return "failed", f"Unknown channel '{channel}'."


def evaluate_alerts(
    *, db_path: str | Path = DEFAULT_DB_PATH, deliver: bool = True
) -> dict[str, Any]:
    """Evaluate all enabled alert rules deterministically with deduplication and retry tracking."""
    ensure_monitoring_tables(db_path)
    today = date.today().isoformat()
    triggered: list[dict[str, Any]] = []

    with connect(db_path) as conn:
        rules = [dict(r) for r in conn.execute("SELECT * FROM alert_rules WHERE enabled=1").fetchall()]
        latest_snap_at = conn.execute("SELECT MAX(observed_at) FROM market_snapshot_rows").fetchone()[0]

        for rule in rules:
            rtype = rule["rule_type"]
            sym = str(rule["symbol"] or "").upper() if rule.get("symbol") else None
            thresh = float(rule["threshold"]) if rule.get("threshold") is not None else None
            msg: str | None = None
            dedupe_key: str | None = None

            if rtype in ("price_above", "price_below", "stop_loss") and sym and thresh is not None:
                pr = conn.execute(
                    "SELECT date, close FROM prices WHERE UPPER(symbol)=? AND close > 0 ORDER BY date DESC LIMIT 1",
                    (sym,),
                ).fetchone()
                if pr:
                    px, d = float(pr["close"]), str(pr["date"])
                    if rtype == "price_above" and px >= thresh:
                        msg = f"{sym} hit PKR {px:.2f} >= target PKR {thresh:.2f} ({d})."
                        dedupe_key = f"rule:{rule['id']}:{sym}:{d}:above:{thresh}"
                    elif rtype in ("price_below", "stop_loss") and px <= thresh:
                        label = "STOP-LOSS" if rtype == "stop_loss" else "below"
                        msg = f"{sym} {label}: PKR {px:.2f} <= PKR {thresh:.2f} ({d})."
                        dedupe_key = f"rule:{rule['id']}:{sym}:{d}:below:{thresh}"

            elif rtype == "volume_spike" and sym and thresh is not None:
                vrows = conn.execute(
                    "SELECT date, volume FROM prices WHERE UPPER(symbol)=? AND volume > 0 ORDER BY date DESC LIMIT 21",
                    (sym,),
                ).fetchall()
                if len(vrows) >= 5:
                    latest_vol = float(vrows[0]["volume"])
                    avg_vol = sum(float(v["volume"]) for v in vrows[1:]) / (len(vrows) - 1)
                    ratio = latest_vol / avg_vol if avg_vol > 0 else 0.0
                    if ratio >= thresh:
                        msg = f"{sym} volume spike {ratio:.2f}x 20d avg ({latest_vol:,.0f} vs {avg_vol:,.0f}) on {vrows[0]['date']}."
                        dedupe_key = f"rule:{rule['id']}:{sym}:{vrows[0]['date']}:vol"

            elif rtype == "new_filing":
                if sym:
                    ann = conn.execute(
                        "SELECT id, title, published_date FROM announcements WHERE UPPER(symbol)=? ORDER BY id DESC LIMIT 1",
                        (sym,),
                    ).fetchone()
                else:
                    ann = conn.execute(
                        "SELECT id, symbol, title, published_date FROM announcements ORDER BY id DESC LIMIT 1"
                    ).fetchone()
                if ann:
                    msg = f"New filing ({ann['published_date']}): {ann['title']}"
                    dedupe_key = f"rule:{rule['id']}:ann:{ann['id']}"

            elif rtype == "book_closure":
                has_ca = conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='corporate_actions'").fetchone()
                if has_ca:
                    if sym:
                        ca = conn.execute(
                            "SELECT id, symbol, ex_date FROM corporate_actions WHERE UPPER(symbol)=? AND ex_date >= ? ORDER BY ex_date ASC LIMIT 1",
                            (sym, today),
                        ).fetchone()
                    else:
                        ca = conn.execute(
                            "SELECT id, symbol, ex_date FROM corporate_actions WHERE ex_date >= ? ORDER BY ex_date ASC LIMIT 1",
                            (today,),
                        ).fetchone()
                    if ca:
                        msg = f"Upcoming book closure / ex-date for {ca['symbol']} on {ca['ex_date']}."
                        dedupe_key = f"rule:{rule['id']}:ca:{ca['id']}"

            elif rtype == "stale_sync":
                max_hours = thresh if thresh is not None else 24.0
                if latest_snap_at:
                    dt = datetime.fromisoformat(str(latest_snap_at).replace("Z", "+00:00"))
                    if dt.tzinfo is None:
                        dt = dt.replace(tzinfo=timezone.utc)
                    age_h = (datetime.now(timezone.utc) - dt).total_seconds() / 3600.0
                    if age_h >= max_hours:
                        msg = f"Sync snapshot is stale: {age_h:.1f}h old (threshold {max_hours:.1f}h)."
                        dedupe_key = f"rule:{rule['id']}:stale:{today}"

            if msg and dedupe_key:
                exists = conn.execute("SELECT 1 FROM alert_events WHERE dedupe_key=?", (dedupe_key,)).fetchone()
                if exists:
                    continue
                status = "pending"
                err = ""
                delivered_at = None
                attempts = 0
                if deliver:
                    attempts = 1
                    status, err = _deliver_alert(rule["channel"], msg)
                    if status == "sent":
                        delivered_at = _now_iso()
                else:
                    status = "logged_only"
                conn.execute(
                    """
                    INSERT INTO alert_events(rule_id, dedupe_key, rule_type, symbol, message, delivery_channel, delivery_status, attempts, last_error, delivered_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (rule["id"], dedupe_key, rtype, sym, msg, rule["channel"], status, attempts, err, delivered_at),
                )
                triggered.append({"dedupe_key": dedupe_key, "message": msg, "status": status, "error": err})

    return {"triggered_count": len(triggered), "triggered": triggered}


def retry_failed_alerts(db_path: str | Path = DEFAULT_DB_PATH) -> dict[str, Any]:
    ensure_monitoring_tables(db_path)
    retried = 0
    sent = 0
    with connect(db_path) as conn:
        rows = conn.execute("SELECT * FROM alert_events WHERE delivery_status='failed' ORDER BY id ASC").fetchall()
        for row in rows:
            retried += 1
            status, err = _deliver_alert(row["delivery_channel"], row["message"])
            delivered_at = _now_iso() if status == "sent" else None
            if status == "sent":
                sent += 1
            conn.execute(
                "UPDATE alert_events SET delivery_status=?, attempts=attempts+1, last_error=?, delivered_at=? WHERE id=?",
                (status, err, delivered_at, int(row["id"])),
            )
    return {"retried": retried, "sent": sent}


# ---- Risk rules ----

def get_risk_settings(db_path: str | Path = DEFAULT_DB_PATH) -> dict[str, Any]:
    ensure_monitoring_tables(db_path)
    with connect(db_path) as conn:
        row = conn.execute("SELECT * FROM risk_rule_settings WHERE id=1").fetchone()
    return dict(row)


def update_risk_settings(
    *,
    max_stock_weight_pct: float | None = None,
    max_sector_weight_pct: float | None = None,
    max_risk_per_trade_pct: float | None = None,
    max_days_to_exit: float | None = None,
    participation_rate_pct: float | None = None,
    db_path: str | Path = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    curr = get_risk_settings(db_path)
    with connect(db_path) as conn:
        conn.execute(
            """
            UPDATE risk_rule_settings
            SET max_stock_weight_pct=?, max_sector_weight_pct=?, max_risk_per_trade_pct=?,
                max_days_to_exit=?, participation_rate_pct=?, updated_at=?
            WHERE id=1
            """,
            (
                float(max_stock_weight_pct if max_stock_weight_pct is not None else curr["max_stock_weight_pct"]),
                float(max_sector_weight_pct if max_sector_weight_pct is not None else curr["max_sector_weight_pct"]),
                float(max_risk_per_trade_pct if max_risk_per_trade_pct is not None else curr["max_risk_per_trade_pct"]),
                float(max_days_to_exit if max_days_to_exit is not None else curr["max_days_to_exit"]),
                float(participation_rate_pct if participation_rate_pct is not None else curr["participation_rate_pct"]),
                _now_iso(),
            ),
        )
    return get_risk_settings(db_path)


def evaluate_pre_trade_risk(
    portfolio_id: int,
    *,
    symbol: str,
    quantity: float,
    price: float,
    stop_price: float | None = None,
    db_path: str | Path = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    """Warn before a trade is logged without blocking real fills."""
    settings = get_risk_settings(db_path)
    detail = get_portfolio_detail(portfolio_id, db_path)
    if not detail:
        raise KeyError(f"Portfolio #{portfolio_id} not found.")
    sym = symbol.strip().upper()
    trade_val = max(0.0, float(quantity) * float(price))
    equity = max(float(detail["summary"]["total_equity"] or 0.0), trade_val)

    # Resolve sector & 30d avg volume
    with connect(db_path) as conn:
        inst = conn.execute("SELECT sector FROM instruments WHERE UPPER(symbol)=?", (sym,)).fetchone()
        sector = str(inst["sector"]) if inst else "Unclassified"
        vrows = conn.execute(
            "SELECT volume FROM prices WHERE UPPER(symbol)=? AND volume > 0 ORDER BY date DESC LIMIT 30",
            (sym,),
        ).fetchall()
    avg_vol_30d = (sum(float(v["volume"]) for v in vrows) / len(vrows)) if vrows else None

    existing_pos = next((p for p in detail["positions"] if p["symbol"] == sym), None)
    new_stock_val = float(existing_pos["market_value"] if existing_pos else 0.0) + trade_val
    new_stock_qty = float(existing_pos["quantity"] if existing_pos else 0.0) + float(quantity)
    new_stock_weight_pct = (new_stock_val / equity * 100.0) if equity > 0 else 0.0

    existing_sec = next((s for s in detail["sector_allocation"] if s["sector"] == sector), None)
    new_sec_val = float(existing_sec["market_value"] if existing_sec else 0.0) + trade_val
    new_sec_weight_pct = (new_sec_val / equity * 100.0) if equity > 0 else 0.0

    days_to_exit: float | None = None
    if avg_vol_30d and avg_vol_30d > 0:
        daily_cap = avg_vol_30d * (float(settings["participation_rate_pct"]) / 100.0)
        days_to_exit = round(new_stock_qty / daily_cap, 2) if daily_cap > 0 else None

    suggested_shares: int | None = None
    trade_risk_pct: float | None = None
    if stop_price is not None and 0 < stop_price < price:
        risk_per_share = price - stop_price
        max_risk_pkr = equity * (float(settings["max_risk_per_trade_pct"]) / 100.0)
        suggested_shares = int(max_risk_pkr // risk_per_share)
        trade_risk_pct = round(((risk_per_share * float(quantity)) / equity) * 100.0, 2) if equity > 0 else None

    warnings: list[str] = []
    if new_stock_weight_pct > float(settings["max_stock_weight_pct"]):
        warnings.append(
            f"{sym} concentration would reach {new_stock_weight_pct:.1f}% (limit {settings['max_stock_weight_pct']:.1f}%)."
        )
    if new_sec_weight_pct > float(settings["max_sector_weight_pct"]):
        warnings.append(
            f"{sector} sector weight would reach {new_sec_weight_pct:.1f}% (limit {settings['max_sector_weight_pct']:.1f}%)."
        )
    if days_to_exit is not None and days_to_exit > float(settings["max_days_to_exit"]):
        warnings.append(
            f"Estimated {days_to_exit:.1f} days to exit at {settings['participation_rate_pct']:.0f}% avg volume (limit {settings['max_days_to_exit']:.1f}d)."
        )
    if trade_risk_pct is not None and trade_risk_pct > float(settings["max_risk_per_trade_pct"]):
        warnings.append(
            f"Stop-distance risk is {trade_risk_pct:.2f}% of equity (limit {settings['max_risk_per_trade_pct']:.2f}%). Suggested max: {suggested_shares} shares."
        )

    return {
        "symbol": sym,
        "sector": sector,
        "projected_stock_weight_pct": round(new_stock_weight_pct, 2),
        "projected_sector_weight_pct": round(new_sec_weight_pct, 2),
        "avg_volume_30d": round(avg_vol_30d, 0) if avg_vol_30d is not None else None,
        "estimated_days_to_exit": days_to_exit,
        "suggested_max_shares_from_stop": suggested_shares,
        "trade_risk_pct": trade_risk_pct,
        "warnings": warnings,
        "blocked": False,  # Never block a real fill
        "settings": settings,
    }


# ---- Thesis journal ----

def save_thesis(
    *,
    symbol: str,
    reason: str,
    portfolio_id: int | None = None,
    target_price: float | None = None,
    stop_loss_price: float | None = None,
    invalidation_condition: str = "",
    review_date: str | None = None,
    status: str = "active",
    thesis_id: int | None = None,
    db_path: str | Path = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    ensure_monitoring_tables(db_path)
    sym = symbol.strip().upper()
    if not sym or not reason.strip():
        raise ValueError("symbol and reason are required.")
    now = _now_iso()
    target_id: int
    with connect(db_path) as conn:
        if thesis_id is not None:
            conn.execute(
                """
                UPDATE trade_theses
                SET portfolio_id=?, symbol=?, reason=?, target_price=?, stop_loss_price=?,
                    invalidation_condition=?, review_date=?, status=?, updated_at=?
                WHERE id=?
                """,
                (portfolio_id, sym, reason.strip(), target_price, stop_loss_price, invalidation_condition.strip(), review_date, status, now, int(thesis_id)),
            )
            target_id = int(thesis_id)
        else:
            cur = conn.execute(
                """
                INSERT INTO trade_theses(portfolio_id, symbol, reason, target_price, stop_loss_price, invalidation_condition, review_date, status, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (portfolio_id, sym, reason.strip(), target_price, stop_loss_price, invalidation_condition.strip(), review_date, status, now, now),
            )
            target_id = int(cur.lastrowid)
        row = conn.execute("SELECT * FROM trade_theses WHERE id=?", (target_id,)).fetchone()
    return dict(row)


def list_theses(db_path: str | Path = DEFAULT_DB_PATH) -> list[dict[str, Any]]:
    ensure_monitoring_tables(db_path)
    today = date.today().isoformat()
    with connect(db_path) as conn:
        rows = [dict(r) for r in conn.execute("SELECT * FROM trade_theses ORDER BY updated_at DESC, id DESC").fetchall()]
        for row in rows:
            reasons: list[str] = []
            if row["status"] == "active" and row.get("review_date") and str(row["review_date"]) <= today:
                reasons.append(f"Scheduled review date {row['review_date']} reached.")
            res_ann = conn.execute(
                """
                SELECT published_date, title FROM announcements
                WHERE UPPER(symbol)=? AND category='results' AND published_date >= ?
                ORDER BY published_date DESC LIMIT 1
                """,
                (str(row["symbol"]).upper(), str(row["updated_at"])[:10]),
            ).fetchone()
            if row["status"] == "active" and res_ann:
                reasons.append(f"New results filing on {res_ann['published_date']}: {res_ann['title']}")
            row["needs_review"] = bool(reasons)
            row["review_reasons"] = reasons
    return rows
