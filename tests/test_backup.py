from __future__ import annotations

from pathlib import Path

import pandas as pd
import pytest

from pakistan_stock.backup import (
    collect_db_stats,
    create_encrypted_backup,
    list_backups,
    restore_backup,
    verify_backup,
)
from pakistan_stock.database import create_portfolio, initialize, insert_trade, save_prices, save_universe


def test_encrypted_backup_secondary_copy_retention_and_restore(tmp_path: Path) -> None:
    db_path = tmp_path / "market.sqlite3"
    primary_dir = tmp_path / "bkp-primary"
    secondary_dir = tmp_path / "bkp-secondary"
    restore_target = tmp_path / "restored.sqlite3"
    passphrase = "test-strong-passphrase-2026!"

    initialize(db_path)
    save_universe(
        pd.DataFrame(
            [{"symbol": "POL", "name": "Pakistan Oilfields", "sector": "OIL & GAS", "is_etf": False, "is_debt": False, "is_gem": False}]
        ),
        db_path,
    )
    save_prices(
        "POL",
        pd.DataFrame(
            [
                {"date": "2026-12-22", "open": 670.0, "high": 675.0, "low": 668.0, "close": 673.07, "volume": 100000},
                {"date": "2026-12-24", "open": 690.0, "high": 705.0, "low": 688.0, "close": 702.34, "volume": 140000},
            ]
        ),
        db_path,
    )
    p = create_portfolio(name="Paper", mode="paper", initial_cash=400_000.0, db_path=db_path)
    insert_trade(
        portfolio_id=int(p["id"]),
        symbol="POL",
        trade_type="BUY",
        trade_date="2026-12-22",
        quantity=178.0,
        price=673.07,
        fees=179.71,
        notes="core",
        db_path=db_path,
    )

    orig_stats = collect_db_stats(db_path)

    # Create 3 backups with retention=2
    m1 = create_encrypted_backup(db_path, backup_dir=primary_dir, secondary_dir=secondary_dir, passphrase=passphrase, keep_count=2, label="r1")
    m2 = create_encrypted_backup(db_path, backup_dir=primary_dir, secondary_dir=secondary_dir, passphrase=passphrase, keep_count=2, label="r2")
    m3 = create_encrypted_backup(db_path, backup_dir=primary_dir, secondary_dir=secondary_dir, passphrase=passphrase, keep_count=2, label="r3")

    assert len(list_backups(primary_dir)) == 2
    assert len(list_backups(secondary_dir)) == 2
    assert m1["filename"] in m3["pruned_primary"]
    assert m1["filename"] in m3["pruned_secondary"]

    enc_file = primary_dir / m3["filename"]
    assert enc_file.exists()
    # Must not be plaintext SQLite header
    assert not enc_file.read_bytes().startswith(b"SQLite format 3\x00")

    # Wrong passphrase fails loudly
    with pytest.raises(ValueError, match="Decryption failed"):
        verify_backup(enc_file, passphrase="wrong-passphrase")

    # Valid verify succeeds
    verified = verify_backup(enc_file, passphrase=passphrase)
    assert verified["ok"] is True
    assert verified["checksum_verified"] is True
    assert verified["table_counts"] == orig_stats["table_counts"]

    # Mutate live DB and restore into target, confirm exact match
    restored = restore_backup(enc_file, restore_target, passphrase=passphrase)
    assert restored["verified"] is True
    assert restored["table_counts"] == orig_stats["table_counts"]
    assert restored["portfolio_balances"] == orig_stats["portfolio_balances"]

    # Tampered ciphertext fails checksum check
    bad_bytes = bytearray(enc_file.read_bytes())
    bad_bytes[-1] ^= 0xFF
    enc_file.write_bytes(bytes(bad_bytes))
    with pytest.raises(ValueError, match="checksum mismatch"):
        verify_backup(enc_file, passphrase=passphrase)
    assert m2["filename"] in [b["filename"] for b in list_backups(primary_dir)]
