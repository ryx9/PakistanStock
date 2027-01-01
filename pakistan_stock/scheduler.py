from __future__ import annotations

import argparse
import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from pakistan_stock.backup import create_encrypted_backup
from pakistan_stock.corporate_actions import (
    detect_potential_splits,
    scan_announcements_for_corporate_actions,
)
from pakistan_stock.database import DEFAULT_DB_PATH, connect
from pakistan_stock.hygiene import detect_delisted_candidates
from pakistan_stock.monitoring import evaluate_alerts, retry_failed_alerts


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def ensure_scheduler_tables(db_path: str | Path = DEFAULT_DB_PATH) -> None:
    with connect(db_path) as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS scheduled_runs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                started_at TEXT NOT NULL,
                completed_at TEXT NOT NULL,
                status TEXT NOT NULL CHECK (status IN ('ok', 'partial', 'error')),
                summary_json TEXT NOT NULL DEFAULT '{}'
            );
            """
        )


def run_daily_pipeline(
    *,
    db_path: str | Path = DEFAULT_DB_PATH,
    run_backup: bool = True,
    deliver_alerts: bool = True,
    refresh_news: bool = False,
) -> dict[str, Any]:
    """Run the daily baseline maintenance pipeline.

    Steps:
      1. Encrypted SQLite backup (if passphrase configured & run_backup=True)
      2. Corporate-action scans (price jumps + announcements -> always 'detected')
      3. Survivorship check (symbols with prices missing from directory)
      4. Alert evaluation + retry failed deliveries
    """
    ensure_scheduler_tables(db_path)
    started = _now_iso()
    steps: dict[str, Any] = {}
    errors: list[str] = []

    # 1. Encrypted backup
    if run_backup:
        if os.environ.get("PSX_BACKUP_PASSPHRASE"):
            try:
                res = create_encrypted_backup(db_path=db_path, label="daily")
                steps["backup"] = {"status": "ok", "filename": res.get("filename")}
            except Exception as exc:
                steps["backup"] = {"status": "error", "error": str(exc)}
                errors.append(f"backup: {exc}")
        else:
            steps["backup"] = {"status": "skipped", "reason": "PSX_BACKUP_PASSPHRASE not set"}
    else:
        steps["backup"] = {"status": "skipped", "reason": "disabled"}

    # 2. Corporate-action scans (proposal-only, never auto-applied)
    try:
        split_res = detect_potential_splits(db_path=db_path)
        split_count = len(split_res) if isinstance(split_res, list) else int(split_res.get("detected_count", 0))
        ann_res = scan_announcements_for_corporate_actions(db_path=db_path)
        ann_count = len(ann_res) if isinstance(ann_res, list) else int(ann_res.get("detected_count", 0))
        steps["corporate_actions"] = {
            "status": "ok",
            "price_jump_detected": split_count,
            "announcement_detected": ann_count,
        }
    except Exception as exc:
        steps["corporate_actions"] = {"status": "error", "error": str(exc)}
        errors.append(f"corporate_actions: {exc}")

    # 3. Survivorship check
    try:
        cands = detect_delisted_candidates(db_path=db_path)
        steps["survivorship"] = {"status": "ok", "untracked_delisted_candidates": len(cands)}
    except Exception as exc:
        steps["survivorship"] = {"status": "error", "error": str(exc)}
        errors.append(f"survivorship: {exc}")

    # 4. Alert evaluation + retry failed deliveries
    try:
        eval_res = evaluate_alerts(db_path=db_path, deliver=deliver_alerts)
        retry_res = retry_failed_alerts(db_path=db_path) if deliver_alerts else {"retried": 0, "sent": 0}
        steps["alerts"] = {
            "status": "ok",
            "triggered_count": eval_res.get("triggered_count", 0),
            "retried": retry_res.get("retried", 0),
            "sent": retry_res.get("sent", 0),
        }
    except Exception as exc:
        steps["alerts"] = {"status": "error", "error": str(exc)}
        errors.append(f"alerts: {exc}")

    # 5. Optional Pakistani financial news RSS refresh
    if refresh_news:
        try:
            from pakistan_stock.news import refresh_news_feeds

            n_res = refresh_news_feeds(db_path=db_path, force=False)
            steps["news"] = {"status": "ok", "inserted": n_res.get("inserted", 0), "errors": len(n_res.get("errors") or [])}
        except Exception as exc:
            steps["news"] = {"status": "error", "error": str(exc)}
            errors.append(f"news: {exc}")

    completed = _now_iso()
    status = "ok" if not errors else ("partial" if len(errors) < 4 else "error")
    summary = {"status": status, "started_at": started, "completed_at": completed, "steps": steps, "errors": errors}

    with connect(db_path) as conn:
        conn.execute(
            "INSERT INTO scheduled_runs(started_at, completed_at, status, summary_json) VALUES (?, ?, ?, ?)",
            (started, completed, status, json.dumps(summary)),
        )
    return summary


def list_scheduled_runs(limit: int = 20, db_path: str | Path = DEFAULT_DB_PATH) -> list[dict[str, Any]]:
    ensure_scheduler_tables(db_path)
    with connect(db_path) as conn:
        rows = conn.execute(
            "SELECT * FROM scheduled_runs ORDER BY id DESC LIMIT ?", (max(1, min(200, limit)),)
        ).fetchall()
    out: list[dict[str, Any]] = []
    for r in rows:
        item = dict(r)
        try:
            item["summary"] = json.loads(item.get("summary_json") or "{}")
        except json.JSONDecodeError:
            item["summary"] = {}
        out.append(item)
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description="PSX daily maintenance runner (backup, scans, alerts)")
    parser.add_argument("--no-backup", action="store_true", help="Skip encrypted backup step")
    parser.add_argument("--no-deliver", action="store_true", help="Evaluate alerts without delivering")
    parser.add_argument("--no-news", action="store_true", help="Skip Pakistani financial RSS news refresh")
    args = parser.parse_args()
    result = run_daily_pipeline(
        run_backup=not args.no_backup,
        deliver_alerts=not args.no_deliver,
        refresh_news=not args.no_news,
    )
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
