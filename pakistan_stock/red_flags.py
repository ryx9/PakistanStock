from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from pakistan_stock.database import DEFAULT_DB_PATH, connect
from pakistan_stock.fundamentals import compute_fundamental_metrics

DEFAULT_RED_FLAG_RULES: list[dict[str, Any]] = [
    {"flag_key": "regulatory_non_compliance", "label": "Regulatory Non-Compliance (NC badge)", "threshold": 1.0, "action": "exclude", "description": "PSX Non-Compliant / Defaulter segment badge."},
    {"flag_key": "repeated_losses", "label": "Repeated Losses (periods)", "threshold": 2.0, "action": "warn", "description": "Number of loss-making reported periods."},
    {"flag_key": "extreme_pb", "label": "Extreme P/B or Negative Equity", "threshold": 8.0, "action": "warn", "description": "P/B ratio above threshold or negative book equity."},
    {"flag_key": "low_free_float", "label": "Low Free Float (shares)", "threshold": 10_000_000.0, "action": "warn", "description": "Low free float increases squeeze/manipulation risk."},
    {"flag_key": "repeated_upper_locks", "label": "Repeated Upper-Limit Closes (20d)", "threshold": 3.0, "action": "warn", "description": "Closes >= +7.2% over the past 20 trading sessions."},
    {"flag_key": "insider_selling", "label": "Recent Insider Selling Filing", "threshold": 1.0, "action": "warn", "description": "Insider trade announcement indicating selling/disposal."},
    {"flag_key": "auditor_qualification", "label": "Auditor Qualification / Emphasis", "threshold": 1.0, "action": "warn", "description": "Qualified/adverse auditor opinion or material notice."},
    {"flag_key": "unusual_movement_notice", "label": "Unusual Price/Volume Notice", "threshold": 1.0, "action": "warn", "description": "PSX unusual-movement notice filing."},
]


def ensure_red_flag_tables(db_path: str | Path = DEFAULT_DB_PATH) -> None:
    with connect(db_path) as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS red_flag_rules (
                flag_key TEXT PRIMARY KEY,
                label TEXT NOT NULL,
                threshold REAL NOT NULL DEFAULT 1.0,
                action TEXT NOT NULL DEFAULT 'warn' CHECK (action IN ('warn', 'exclude', 'off')),
                description TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            """
        )
        for rule in DEFAULT_RED_FLAG_RULES:
            conn.execute(
                """
                INSERT OR IGNORE INTO red_flag_rules(flag_key, label, threshold, action, description)
                VALUES (?, ?, ?, ?, ?)
                """,
                (rule["flag_key"], rule["label"], rule["threshold"], rule["action"], rule["description"]),
            )


def list_red_flag_rules(db_path: str | Path = DEFAULT_DB_PATH) -> list[dict[str, Any]]:
    ensure_red_flag_tables(db_path)
    with connect(db_path) as conn:
        rows = conn.execute("SELECT * FROM red_flag_rules ORDER BY flag_key").fetchall()
    return [dict(r) for r in rows]


def update_red_flag_rule(
    flag_key: str, *, threshold: float | None = None, action: str | None = None, db_path: str | Path = DEFAULT_DB_PATH
) -> dict[str, Any]:
    ensure_red_flag_tables(db_path)
    if action is not None and action not in ("warn", "exclude", "off"):
        raise ValueError("action must be 'warn', 'exclude', or 'off'.")
    with connect(db_path) as conn:
        existing = conn.execute("SELECT * FROM red_flag_rules WHERE flag_key=?", (flag_key,)).fetchone()
        if not existing:
            raise KeyError(f"Unknown red flag rule '{flag_key}'.")
        new_thresh = float(threshold) if threshold is not None else float(existing["threshold"])
        new_action = action if action is not None else str(existing["action"])
        conn.execute(
            "UPDATE red_flag_rules SET threshold=?, action=?, updated_at=? WHERE flag_key=?",
            (new_thresh, new_action, datetime.now(timezone.utc).isoformat(timespec="seconds"), flag_key),
        )
        updated = conn.execute("SELECT * FROM red_flag_rules WHERE flag_key=?", (flag_key,)).fetchone()
    return dict(updated)


def evaluate_red_flags(
    symbol: str, *, db_path: str | Path = DEFAULT_DB_PATH
) -> dict[str, Any]:
    """Deterministically evaluate all red flags with concrete evidence for one symbol."""
    ensure_red_flag_tables(db_path)
    sym = symbol.strip().upper()
    rules = {r["flag_key"]: r for r in list_red_flag_rules(db_path)}
    flags: list[dict[str, Any]] = []

    def _emit(key: str, evidence: str, value: float | str | None) -> None:
        rule = rules.get(key)
        if not rule or rule["action"] == "off":
            return
        flags.append(
            {
                "flag_key": key,
                "label": rule["label"],
                "action": rule["action"],
                "threshold": rule["threshold"],
                "value": value,
                "evidence": evidence,
            }
        )

    # 1. Snapshot checks (NC badge, free float)
    with connect(db_path) as conn:
        latest_snap = conn.execute("SELECT MAX(observed_at) FROM market_snapshot_rows").fetchone()[0]
        snap_payload: dict[str, Any] = {}
        if latest_snap:
            row = conn.execute(
                "SELECT payload_json FROM market_snapshot_rows WHERE observed_at=? AND UPPER(symbol)=?",
                (latest_snap, sym),
            ).fetchone()
            if row:
                snap_payload = json.loads(row["payload_json"])

        badge = str(snap_payload.get("badge") or "").strip().upper()
        if badge == "NC":
            _emit("regulatory_non_compliance", f"Snapshot {latest_snap} reports badge=NC.", "NC")

        free_float = snap_payload.get("free_float")
        ff_rule = rules.get("low_free_float")
        if free_float is not None and ff_rule and float(free_float) < float(ff_rule["threshold"]):
            _emit(
                "low_free_float",
                f"Free float {float(free_float):,.0f} shares < threshold {float(ff_rule['threshold']):,.0f}.",
                float(free_float),
            )

        # 2. Repeated upper-limit closes in last 20 sessions
        price_rows = conn.execute(
            "SELECT date, close FROM prices WHERE UPPER(symbol)=? AND close > 0 ORDER BY date DESC LIMIT 21",
            (sym,),
        ).fetchall()
        upper_dates: list[str] = []
        if len(price_rows) >= 2:
            ordered = list(reversed(price_rows))
            for i in range(1, len(ordered)):
                prev_c = float(ordered[i - 1]["close"])
                curr_c = float(ordered[i]["close"])
                if prev_c > 0 and ((curr_c - prev_c) / prev_c) >= 0.072:
                    upper_dates.append(str(ordered[i]["date"]))
        ul_rule = rules.get("repeated_upper_locks")
        if ul_rule and len(upper_dates) >= int(ul_rule["threshold"]):
            _emit(
                "repeated_upper_locks",
                f"{len(upper_dates)} sessions >= +7.2% in last 20 trading days ({', '.join(upper_dates[-5:])}).",
                len(upper_dates),
            )

        # 3. Announcements-based flags (if table exists)
        has_ann = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='announcements'"
        ).fetchone()
        if has_ann:
            ann_rows = conn.execute(
                """
                SELECT category, title, published_date, source_url
                FROM announcements
                WHERE UPPER(symbol)=?
                ORDER BY published_date DESC LIMIT 50
                """,
                (sym,),
            ).fetchall()
            for a in ann_rows:
                title_low = str(a["title"] or "").lower()
                cat = str(a["category"] or "").lower()
                if cat == "insider_trade" and any(k in title_low for k in ("sell", "sold", "dispos")):
                    _emit("insider_selling", f"{a['published_date']}: {a['title']}", str(a["published_date"]))
                    break
            for a in ann_rows:
                title_low = str(a["title"] or "").lower()
                if any(k in title_low for k in ("qualified opinion", "auditor", "adverse opinion", "emphasis of matter")):
                    _emit("auditor_qualification", f"{a['published_date']}: {a['title']}", str(a["published_date"]))
                    break
            for a in ann_rows:
                title_low = str(a["title"] or "").lower()
                if any(k in title_low for k in ("unusual movement", "unusual price", "unusual volume")):
                    _emit("unusual_movement_notice", f"{a['published_date']}: {a['title']}", str(a["published_date"]))
                    break

    # 4. Fundamentals-based flags (repeated losses, extreme P/B, negative equity)
    f_data = compute_fundamental_metrics(sym, db_path=db_path)
    if f_data.get("has_data") and f_data.get("metrics"):
        m = f_data["metrics"]
        rl_rule = rules.get("repeated_losses")
        if rl_rule and int(m["loss_periods"] or 0) >= int(rl_rule["threshold"]):
            _emit(
                "repeated_losses",
                f"{m['loss_periods']} of {m['periods_analyzed']} reported periods show negative net profit.",
                int(m["loss_periods"]),
            )
        pb_rule = rules.get("extreme_pb")
        if pb_rule:
            if m.get("negative_equity"):
                _emit("extreme_pb", f"Negative book equity reported ({m.get('equity')}).", "NEGATIVE_EQUITY")
            elif m.get("pb_ratio") is not None and float(m["pb_ratio"]) > float(pb_rule["threshold"]):
                _emit(
                    "extreme_pb",
                    f"P/B ratio {m['pb_ratio']:.2f}x exceeds threshold {float(pb_rule['threshold']):.2f}x.",
                    float(m["pb_ratio"]),
                )

    excluded = any(f["action"] == "exclude" for f in flags)
    return {
        "symbol": sym,
        "excluded": excluded,
        "flag_count": len(flags),
        "flags": flags,
    }
