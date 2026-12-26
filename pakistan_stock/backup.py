from __future__ import annotations

import argparse
import hashlib
import json
import logging
import os
import shutil
import sqlite3
import subprocess
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from dotenv import load_dotenv

from pakistan_stock.database import DEFAULT_DB_PATH, connect

load_dotenv()
logger = logging.getLogger("pakistan_stock.backup")

DEFAULT_BACKUP_DIR = Path(os.getenv("PSX_BACKUP_DIR", "data/backups"))
DEFAULT_SECONDARY_DIR = os.getenv("PSX_BACKUP_SECONDARY_DIR", "").strip()
DEFAULT_KEEP_COUNT = int(os.getenv("PSX_BACKUP_KEEP_COUNT", "14"))
PBKDF2_ITERATIONS = 200_000


def _openssl_bin() -> str:
    found = shutil.which("openssl")
    if not found:
        raise RuntimeError(
            "OpenSSL binary not found in PATH. Install openssl to create/restore encrypted backups."
        )
    return found


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def collect_db_stats(db_path: str | Path) -> dict[str, Any]:
    path = Path(db_path)
    if not path.exists():
        raise FileNotFoundError(f"Database file not found: {path}")
    table_counts: dict[str, int] = {}
    portfolio_balances: list[dict[str, Any]] = []
    with connect(path) as conn:
        integrity = conn.execute("PRAGMA quick_check").fetchone()[0]
        tables = [
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
            ).fetchall()
        ]
        for tbl in tables:
            count = int(conn.execute(f'SELECT COUNT(*) FROM "{tbl}"').fetchone()[0])
            table_counts[tbl] = count
        if "portfolios" in table_counts and "trades" in table_counts:
            rows = conn.execute(
                """
                SELECT p.id, p.name, p.mode, p.initial_cash,
                       COUNT(t.id) AS trade_count
                FROM portfolios p
                LEFT JOIN trades t ON t.portfolio_id = p.id
                GROUP BY p.id, p.name, p.mode, p.initial_cash
                ORDER BY p.id
                """
            ).fetchall()
            portfolio_balances = [dict(r) for r in rows]
    return {
        "integrity": integrity,
        "table_counts": table_counts,
        "portfolio_balances": portfolio_balances,
        "size_bytes": path.stat().st_size,
    }


def _encrypt_file(src: Path, dest: Path, passphrase: str) -> None:
    if not passphrase or not passphrase.strip():
        raise ValueError(
            "Backup passphrase is required (pass passphrase= or set PSX_BACKUP_PASSPHRASE in .env)."
        )
    env = os.environ.copy()
    env["_PSX_BKP_KEY"] = passphrase
    proc = subprocess.run(
        [
            _openssl_bin(),
            "enc",
            "-aes-256-cbc",
            "-salt",
            "-pbkdf2",
            "-iter",
            str(PBKDF2_ITERATIONS),
            "-md",
            "sha256",
            "-in",
            str(src),
            "-out",
            str(dest),
            "-pass",
            "env:_PSX_BKP_KEY",
        ],
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        if dest.exists():
            dest.unlink(missing_ok=True)
        raise RuntimeError(f"OpenSSL encryption failed (code {proc.returncode}).")


def _decrypt_file(src: Path, dest: Path, passphrase: str) -> None:
    if not passphrase or not passphrase.strip():
        raise ValueError(
            "Backup passphrase is required (pass passphrase= or set PSX_BACKUP_PASSPHRASE in .env)."
        )
    if not src.exists():
        raise FileNotFoundError(f"Encrypted backup file not found: {src}")
    env = os.environ.copy()
    env["_PSX_BKP_KEY"] = passphrase
    proc = subprocess.run(
        [
            _openssl_bin(),
            "enc",
            "-d",
            "-aes-256-cbc",
            "-pbkdf2",
            "-iter",
            str(PBKDF2_ITERATIONS),
            "-md",
            "sha256",
            "-in",
            str(src),
            "-out",
            str(dest),
            "-pass",
            "env:_PSX_BKP_KEY",
        ],
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        if dest.exists():
            dest.unlink(missing_ok=True)
        raise ValueError("Decryption failed: wrong passphrase or corrupted backup file.")


def prune_backups(backup_dir: str | Path, keep_count: int = DEFAULT_KEEP_COUNT) -> list[str]:
    """Delete oldest *.sqlite3.enc (and matching .meta.json) beyond keep_count."""
    if keep_count < 1:
        raise ValueError("keep_count must be at least 1.")
    directory = Path(backup_dir)
    if not directory.exists():
        return []
    files = sorted(directory.glob("psx-backup-*.sqlite3.enc"), key=lambda p: p.name, reverse=True)
    removed: list[str] = []
    for old_file in files[keep_count:]:
        meta_file = old_file.with_suffix(".enc.meta.json")
        old_file.unlink(missing_ok=True)
        meta_file.unlink(missing_ok=True)
        # Also handle alt meta suffix if present
        alt_meta = Path(f"{old_file}.meta.json")
        alt_meta.unlink(missing_ok=True)
        removed.append(old_file.name)
    return removed


def create_encrypted_backup(
    db_path: str | Path = DEFAULT_DB_PATH,
    *,
    backup_dir: str | Path = DEFAULT_BACKUP_DIR,
    secondary_dir: str | Path | None = None,
    passphrase: str | None = None,
    keep_count: int = DEFAULT_KEEP_COUNT,
    label: str = "manual",
) -> dict[str, Any]:
    """Create an online SQLite backup, encrypt with AES-256-CBC/PBKDF2, write manifest, copy & prune."""
    src_path = Path(db_path)
    if not src_path.exists():
        raise FileNotFoundError(f"Database file not found: {src_path}")
    secret = passphrase if passphrase is not None else os.getenv("PSX_BACKUP_PASSPHRASE", "")
    if not secret or not secret.strip():
        raise ValueError(
            "PSX_BACKUP_PASSPHRASE is not set. Add it to .env or pass a passphrase."
        )
    sec_dir_str = (
        str(secondary_dir).strip()
        if secondary_dir is not None
        else DEFAULT_SECONDARY_DIR
    )
    primary_dir = Path(backup_dir)
    primary_dir.mkdir(parents=True, exist_ok=True)

    ts = datetime.now(timezone.utc)
    stamp = ts.strftime("%Y%m%dT%H%M%S_%fZ")
    safe_label = "".join(ch for ch in label.lower().strip() if ch.isalnum() or ch in ("-", "_"))[:24] or "backup"
    enc_name = f"psx-backup-{stamp}-{safe_label}.sqlite3.enc"
    enc_path = primary_dir / enc_name
    meta_path = Path(f"{enc_path}.meta.json")

    with tempfile.TemporaryDirectory(prefix="psx-bkp-") as tmp:
        raw_copy = Path(tmp) / "snapshot.sqlite3"
        # Use SQLite online backup API so live WAL writers stay safe
        src_conn = sqlite3.connect(src_path, timeout=30.0)
        dst_conn = sqlite3.connect(raw_copy)
        try:
            src_conn.backup(dst_conn)
            dst_conn.commit()
        finally:
            dst_conn.close()
            src_conn.close()

        stats = collect_db_stats(raw_copy)
        if stats["integrity"] != "ok":
            raise RuntimeError(f"Backup snapshot failed integrity check: {stats['integrity']}")

        _encrypt_file(raw_copy, enc_path, secret)

    ciphertext_sha256 = _sha256_file(enc_path)
    manifest: dict[str, Any] = {
        "filename": enc_name,
        "created_at": ts.isoformat(timespec="seconds"),
        "label": safe_label,
        "cipher": "aes-256-cbc-pbkdf2-sha256",
        "pbkdf2_iterations": PBKDF2_ITERATIONS,
        "encrypted_size_bytes": enc_path.stat().st_size,
        "ciphertext_sha256": ciphertext_sha256,
        "plaintext_size_bytes": stats["size_bytes"],
        "table_counts": stats["table_counts"],
        "portfolio_balances": stats["portfolio_balances"],
        "secondary_copy": None,
        "pruned_primary": [],
        "pruned_secondary": [],
    }

    if sec_dir_str:
        sec_dir = Path(sec_dir_str)
        sec_dir.mkdir(parents=True, exist_ok=True)
        sec_enc = sec_dir / enc_name
        sec_meta = Path(f"{sec_enc}.meta.json")
        shutil.copy2(enc_path, sec_enc)
        manifest["secondary_copy"] = str(sec_enc)
        manifest["pruned_secondary"] = prune_backups(sec_dir, keep_count=keep_count)
        sec_meta.write_text(json.dumps(manifest, indent=2), encoding="utf-8")

    manifest["pruned_primary"] = prune_backups(primary_dir, keep_count=keep_count)
    meta_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    # Update secondary manifest with primary prune list for parity
    if sec_dir_str:
        Path(sec_dir_str, f"{enc_name}.meta.json").write_text(
            json.dumps(manifest, indent=2), encoding="utf-8"
        )

    logger.info(
        "Created encrypted backup %s (%d bytes, %d tables)",
        enc_name,
        manifest["encrypted_size_bytes"],
        len(stats["table_counts"]),
    )
    return manifest


def list_backups(backup_dir: str | Path = DEFAULT_BACKUP_DIR) -> list[dict[str, Any]]:
    directory = Path(backup_dir)
    if not directory.exists():
        return []
    items: list[dict[str, Any]] = []
    for enc_file in sorted(directory.glob("psx-backup-*.sqlite3.enc"), key=lambda p: p.name, reverse=True):
        meta_path = Path(f"{enc_file}.meta.json")
        if meta_path.exists():
            try:
                data = json.loads(meta_path.read_text(encoding="utf-8"))
                data["path"] = str(enc_file)
                items.append(data)
                continue
            except json.JSONDecodeError:
                pass
        items.append(
            {
                "filename": enc_file.name,
                "path": str(enc_file),
                "encrypted_size_bytes": enc_file.stat().st_size,
                "created_at": datetime.fromtimestamp(enc_file.stat().st_mtime, tz=timezone.utc).isoformat(timespec="seconds"),
                "table_counts": {},
            }
        )
    return items


def verify_backup(
    backup_file: str | Path,
    *,
    passphrase: str | None = None,
) -> dict[str, Any]:
    enc_path = Path(backup_file)
    secret = passphrase if passphrase is not None else os.getenv("PSX_BACKUP_PASSPHRASE", "")
    if not secret or not secret.strip():
        raise ValueError("PSX_BACKUP_PASSPHRASE is required to verify backup.")

    meta_path = Path(f"{enc_path}.meta.json")
    manifest: dict[str, Any] = {}
    if meta_path.exists():
        manifest = json.loads(meta_path.read_text(encoding="utf-8"))
        expected_sha = manifest.get("ciphertext_sha256")
        if expected_sha:
            actual_sha = _sha256_file(enc_path)
            if actual_sha != expected_sha:
                raise ValueError(
                    f"Backup checksum mismatch! Expected {expected_sha}, got {actual_sha}."
                )

    with tempfile.TemporaryDirectory(prefix="psx-verify-") as tmp:
        decrypted = Path(tmp) / "restored.sqlite3"
        _decrypt_file(enc_path, decrypted, secret)
        stats = collect_db_stats(decrypted)
        if stats["integrity"] != "ok":
            raise ValueError(f"Decrypted database failed SQLite quick_check: {stats['integrity']}")
        expected_counts = manifest.get("table_counts") or {}
        mismatches: dict[str, dict[str, int | None]] = {}
        for tbl, exp_cnt in expected_counts.items():
            act_cnt = stats["table_counts"].get(tbl)
            if act_cnt != exp_cnt:
                mismatches[tbl] = {"expected": exp_cnt, "actual": act_cnt}
        if mismatches:
            raise ValueError(f"Row count mismatch after decryption: {mismatches}")

    return {
        "ok": True,
        "backup": str(enc_path),
        "checksum_verified": bool(manifest.get("ciphertext_sha256")),
        "table_counts": stats["table_counts"],
        "portfolio_balances": stats["portfolio_balances"],
    }


def restore_backup(
    backup_file: str | Path,
    target_db: str | Path = DEFAULT_DB_PATH,
    *,
    passphrase: str | None = None,
    overwrite: bool = True,
) -> dict[str, Any]:
    """Decrypt, integrity-check, row-count-verify, and restore a SQLite backup."""
    enc_path = Path(backup_file)
    dest_path = Path(target_db)
    if dest_path.exists() and not overwrite:
        raise FileExistsError(f"Target database already exists: {dest_path}")

    secret = passphrase if passphrase is not None else os.getenv("PSX_BACKUP_PASSPHRASE", "")
    verification = verify_backup(enc_path, passphrase=secret)

    dest_path.parent.mkdir(parents=True, exist_ok=True)
    safety_copy: str | None = None
    if dest_path.exists():
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        safety_path = dest_path.parent / f"{dest_path.name}.pre-restore-{stamp}"
        src_conn = sqlite3.connect(dest_path, timeout=30.0)
        safe_conn = sqlite3.connect(safety_path)
        try:
            src_conn.backup(safe_conn)
            safe_conn.commit()
        finally:
            safe_conn.close()
            src_conn.close()
        safety_copy = str(safety_path)

    with tempfile.TemporaryDirectory(prefix="psx-restore-") as tmp:
        decrypted = Path(tmp) / "restored.sqlite3"
        _decrypt_file(enc_path, decrypted, secret)
        # Clean stale WAL/SHM files next to target before atomic replace
        for suffix in ("-wal", "-shm"):
            Path(f"{dest_path}{suffix}").unlink(missing_ok=True)
        shutil.copy2(decrypted, dest_path)

    restored_stats = collect_db_stats(dest_path)
    return {
        "restored_to": str(dest_path),
        "safety_copy": safety_copy,
        "verified": verification["ok"],
        "table_counts": restored_stats["table_counts"],
        "portfolio_balances": restored_stats["portfolio_balances"],
    }


def backup_before_migration(
    db_path: str | Path = DEFAULT_DB_PATH, *, label: str = "pre-migration"
) -> dict[str, Any]:
    """Create a local online SQLite safety copy before schema migrations.

    Uses encrypted backup if PSX_BACKUP_PASSPHRASE is configured; otherwise stores
    a local unencrypted .pre-migration snapshot inside data/backups/migration-safety/
    so Rule 6 (always back up before every migration) is guaranteed.
    """
    src_path = Path(db_path)
    if not src_path.exists():
        return {"skipped": True, "reason": "database does not exist yet"}
    secret = os.getenv("PSX_BACKUP_PASSPHRASE", "").strip()
    if secret:
        return create_encrypted_backup(
            src_path,
            backup_dir=DEFAULT_BACKUP_DIR,
            passphrase=secret,
            label=label,
        )
    safety_dir = src_path.parent / "backups" / "migration-safety"
    safety_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S_%fZ")
    dest = safety_dir / f"{src_path.name}.{label}-{stamp}"
    src_conn = sqlite3.connect(src_path, timeout=30.0)
    dst_conn = sqlite3.connect(dest)
    try:
        src_conn.backup(dst_conn)
        dst_conn.commit()
    finally:
        dst_conn.close()
        src_conn.close()
    stats = collect_db_stats(dest)
    return {
        "encrypted": False,
        "path": str(dest),
        "table_counts": stats["table_counts"],
        "note": "Set PSX_BACKUP_PASSPHRASE in .env for encrypted migration backups.",
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Encrypted SQLite backup & restore for PSX Market Explorer.")
    sub = parser.add_subparsers(dest="command", required=True)

    p_bkp = sub.add_parser("backup", help="Create an encrypted online backup")
    p_bkp.add_argument("--db", default=str(DEFAULT_DB_PATH))
    p_bkp.add_argument("--dir", default=str(DEFAULT_BACKUP_DIR))
    p_bkp.add_argument("--secondary-dir", default=None)
    p_bkp.add_argument("--keep", type=int, default=DEFAULT_KEEP_COUNT)
    p_bkp.add_argument("--label", default="scheduled")

    p_list = sub.add_parser("list", help="List encrypted backups")
    p_list.add_argument("--dir", default=str(DEFAULT_BACKUP_DIR))

    p_ver = sub.add_parser("verify", help="Verify checksum, decrypt, and check row counts")
    p_ver.add_argument("backup_file")

    p_res = sub.add_parser("restore", help="Restore an encrypted backup to target database")
    p_res.add_argument("backup_file")
    p_res.add_argument("--target", default=str(DEFAULT_DB_PATH))
    p_res.add_argument("--no-overwrite", action="store_true")

    args = parser.parse_args(argv)
    if args.command == "backup":
        out = create_encrypted_backup(
            args.db,
            backup_dir=args.dir,
            secondary_dir=args.secondary_dir,
            keep_count=args.keep,
            label=args.label,
        )
    elif args.command == "list":
        out = {"backups": list_backups(args.dir)}
    elif args.command == "verify":
        out = verify_backup(args.backup_file)
    else:
        out = restore_backup(
            args.backup_file,
            args.target,
            overwrite=not args.no_overwrite,
        )
    print(json.dumps(out, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
