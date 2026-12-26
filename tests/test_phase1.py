from __future__ import annotations

from pathlib import Path

import pandas as pd
import pytest

from pakistan_stock.corporate_actions import (
    apply_corporate_action_to_portfolio,
    create_corporate_action,
    detect_potential_splits,
    get_adjusted_prices,
    undo_corporate_action_application,
    update_corporate_action_status,
)
from pakistan_stock.database import create_portfolio, initialize, insert_trade, save_prices, save_universe
from pakistan_stock.reconciliation import import_statement_csv, reconcile_portfolio
from pakistan_stock.tax import compute_tax_report, get_tax_config, upsert_tax_config
from pakistan_stock.trading import get_portfolio_detail


def _seed_base_db(db_path: Path) -> int:
    initialize(db_path)
    save_universe(
        pd.DataFrame(
            [
                {"symbol": "ACME", "name": "ACME Corp", "sector": "CHEMICAL", "is_etf": False, "is_debt": False, "is_gem": False},
                {"symbol": "BETA", "name": "Beta Ltd", "sector": "CEMENT", "is_etf": False, "is_debt": False, "is_gem": False},
            ]
        ),
        db_path,
    )
    # 10-for-1 forward split on 2026-06-10 (price drops 1000 -> 100)
    save_prices(
        "ACME",
        pd.DataFrame(
            [
                {"date": "2026-06-08", "open": 990.0, "high": 1010.0, "low": 985.0, "close": 1000.0, "volume": 10000},
                {"date": "2026-06-09", "open": 1000.0, "high": 1005.0, "low": 995.0, "close": 1000.0, "volume": 12000},
                {"date": "2026-06-10", "open": 100.0, "high": 102.0, "low": 99.0, "close": 100.0, "volume": 120000},
                {"date": "2026-06-11", "open": 100.0, "high": 105.0, "low": 100.0, "close": 100.0, "volume": 110000},
            ]
        ),
        db_path,
    )
    p = create_portfolio(name="TestBook", mode="live", initial_cash=200_000.0, db_path=db_path)
    return int(p["id"])


def test_split_preserves_value_and_cost_no_false_crash_and_supports_undo(tmp_path: Path) -> None:
    db_path = tmp_path / "split.sqlite3"
    pid = _seed_base_db(db_path)
    insert_trade(
        portfolio_id=pid, symbol="ACME", trade_type="BUY", trade_date="2026-06-08",
        quantity=100.0, price=1000.0, fees=0.0, db_path=db_path,
    )

    # Auto-detection must NOT auto-apply
    detected = detect_potential_splits(db_path=db_path, jump_threshold=0.35, lookback_days=365)
    assert len(detected) == 1
    assert detected[0]["status"] == "detected"
    assert detected[0]["symbol"] == "ACME"

    with pytest.raises(ValueError, match="Approve"):
        apply_corporate_action_to_portfolio(detected[0]["id"], pid, db_path=db_path)

    # Approve and apply 10-for-1 split (1 old -> 10 new)
    update_corporate_action_status(detected[0]["id"], "approved", db_path=db_path)
    app = apply_corporate_action_to_portfolio(detected[0]["id"], pid, db_path=db_path)

    detail = get_portfolio_detail(pid, db_path)
    pos = detail["positions"][0]
    assert pos["quantity"] == 1000.0
    assert pos["avg_cost"] == 100.0
    assert pos["cost_basis"] == 100_000.0
    assert pos["market_value"] == 100_000.0
    assert pos["unrealized_pnl"] == 0.0

    # Adjusted prices show NO false -90% crash, while raw prices stay untouched
    adj = get_adjusted_prices("ACME", db_path)
    closes_raw = [r["close"] for r in adj["rows"]]
    closes_adj = [round(r["adj_close"], 2) for r in adj["rows"]]
    assert closes_raw == [1000.0, 1000.0, 100.0, 100.0]
    assert closes_adj == [100.0, 100.0, 100.0, 100.0]

    # Applying twice must fail
    with pytest.raises(ValueError, match="already applied"):
        apply_corporate_action_to_portfolio(detected[0]["id"], pid, db_path=db_path)

    # Undo restores original 100 @ 1000
    undo_corporate_action_application(app["id"], db_path=db_path)
    after_undo = get_portfolio_detail(pid, db_path)
    assert after_undo["positions"][0]["quantity"] == 100.0
    assert after_undo["positions"][0]["avg_cost"] == 1000.0


def test_fractional_bonus_and_rights_subscribed_or_ignored(tmp_path: Path) -> None:
    db_path = tmp_path / "bonus_rights.sqlite3"
    pid = _seed_base_db(db_path)
    insert_trade(
        portfolio_id=pid, symbol="BETA", trade_type="BUY", trade_date="2026-06-01",
        quantity=105.0, price=100.0, fees=0.0, db_path=db_path,
    )

    # 10% bonus on 105 shares = 10.5 -> 10 whole shares, 0.5 frac with cash-in-lieu PKR 100/frac = PKR 50
    bonus = create_corporate_action(
        symbol="BETA", action_type="BONUS", ex_date="2026-06-15", ratio_pct=10.0,
        status="approved", source="psx.filing", db_path=db_path,
    )
    apply_corporate_action_to_portfolio(
        bonus["id"], pid, cash_in_lieu_per_fraction=100.0, db_path=db_path
    )
    d1 = get_portfolio_detail(pid, db_path)
    beta_pos = next(p for p in d1["positions"] if p["symbol"] == "BETA")
    assert beta_pos["quantity"] == 115.0
    assert beta_pos["cost_basis"] == 10_500.0
    assert d1["summary"]["net_deposits"] == 50.0  # cash-in-lieu

    # Rights 20% ignored -> no change
    r_ignored = create_corporate_action(
        symbol="BETA", action_type="RIGHTS", ex_date="2026-07-01",
        ratio_pct=20.0, subscription_price=80.0, status="approved", db_path=db_path,
    )
    apply_corporate_action_to_portfolio(r_ignored["id"], pid, subscribed=False, db_path=db_path)
    d2 = get_portfolio_detail(pid, db_path)
    assert next(p for p in d2["positions"] if p["symbol"] == "BETA")["quantity"] == 115.0

    # Rights 10% subscribed -> floor(11.5) = 11 shares @ 50 = 550 added to cost
    r_sub = create_corporate_action(
        symbol="BETA", action_type="RIGHTS", ex_date="2026-08-01",
        ratio_pct=10.0, subscription_price=50.0, status="approved", db_path=db_path,
    )
    apply_corporate_action_to_portfolio(r_sub["id"], pid, subscribed=True, db_path=db_path)
    d3 = get_portfolio_detail(pid, db_path)
    beta_after = next(p for p in d3["positions"] if p["symbol"] == "BETA")
    assert beta_after["quantity"] == 126.0
    assert beta_after["cost_basis"] == 11_050.0


def test_tax_lots_fifo_same_day_sliding_scale_and_3yr_loss_carry_forward(tmp_path: Path) -> None:
    db_path = tmp_path / "tax.sqlite3"
    pid = _seed_base_db(db_path)

    # Lot 1: bought 2023-01-10 (inside 2022-07-01..2024-06-30 sliding scale!) 100 @ 100 = 10,000
    insert_trade(portfolio_id=pid, symbol="ACME", trade_type="BUY", trade_date="2023-01-10", quantity=100, price=100, db_path=db_path)
    # Lot 2: bought 2024-08-01 (post-2024 flat 15% regime) 100 @ 150 = 15,000
    insert_trade(portfolio_id=pid, symbol="ACME", trade_type="BUY", trade_date="2024-08-01", quantity=100, price=150, db_path=db_path)

    # TY2025 (2024-08-01..2025-06-30): Sell 150 on 2025-02-01 @ 80 (LOSS!)
    # FIFO: 100 from Lot 1 (cost 10,000, proc 8,000 -> -2,000), 50 from Lot 2 (cost 7,500, proc 4,000 -> -3,500) => net -5,500
    insert_trade(portfolio_id=pid, symbol="ACME", trade_type="SELL", trade_date="2025-02-01", quantity=150, price=80, db_path=db_path)

    # TY2026: Same-day trade on 2025-09-10: buy 20 @ 200 and sell 20 @ 250 -> SAME_DAY_AVG gain = +1,000
    insert_trade(portfolio_id=pid, symbol="ACME", trade_type="BUY", trade_date="2025-09-10", quantity=20, price=200, db_path=db_path)
    insert_trade(portfolio_id=pid, symbol="ACME", trade_type="SELL", trade_date="2025-09-10", quantity=20, price=250, db_path=db_path)
    # TY2026 also sell remaining 50 from Lot 2 @ 300 -> gain = 50*(300-150) = +7,500
    # Total TY2026 gain = +8,500; TY2025 loss of 5,500 carried forward -> taxable gain = 3,000!
    insert_trade(portfolio_id=pid, symbol="ACME", trade_type="SELL", trade_date="2025-10-01", quantity=50, price=300, db_path=db_path)

    rep_filer = compute_tax_report(pid, filer=True, db_path=db_path)
    by_ty = {y["tax_year"]: y for y in rep_filer["yearly_summary"]}
    assert by_ty["TY2025"]["net_before_carry_forward"] == -5500.0
    assert by_ty["TY2025"]["taxable_gain_iris"] == 0.0
    assert by_ty["TY2025"]["carry_forward_balance"] == 5500.0
    assert by_ty["TY2026"]["gross_gains"] == 8500.0
    assert by_ty["TY2026"]["prior_loss_applied"] == 5500.0
    assert by_ty["TY2026"]["taxable_gain_iris"] == 3000.0
    assert by_ty["TY2026"]["estimated_cgt"] == 450.0  # 3000 * 15%
    assert any(d["match_method"] == "SAME_DAY_AVG" for d in rep_filer["disposals"])

    # Non-filer gets NO carry-forward loss relief and 30% rate
    rep_non = compute_tax_report(pid, filer=False, db_path=db_path)
    non_ty26 = next(y for y in rep_non["yearly_summary"] if y["tax_year"] == "TY2026")
    assert non_ty26["prior_loss_applied"] == 0.0
    assert non_ty26["taxable_gain_iris"] == 8500.0
    assert non_ty26["estimated_cgt"] == 2550.0  # 8500 * 30%

    # Editable config works
    cfg = get_tax_config(db_path=db_path)
    updated = upsert_tax_config(
        name=cfg["name"], effective_from="2024-07-01",
        filer_dividend_wht_pct=15.0, non_filer_dividend_wht_pct=35.0,
        cgt_brackets=cfg["cgt_brackets"], config_id=cfg["id"], db_path=db_path,
    )
    assert updated["non_filer_dividend_wht_pct"] == 35.0


def test_reconciliation_detects_mismatches_and_deduplicates_reimports(tmp_path: Path) -> None:
    db_path = tmp_path / "recon.sqlite3"
    pid = _seed_base_db(db_path)
    insert_trade(
        portfolio_id=pid, symbol="ACME", trade_type="BUY", trade_date="2026-06-08",
        quantity=100, price=100, fees=15.0, db_path=db_path,
    )

    broker_csv = "\n".join(
        [
            "Date,Symbol,Type,Qty,Rate,Commission,Tax,Net",
            "2026-06-08,ACME,BUY,105,100,20,0,-10520",
            "2026-06-15,ACME,DIVIDEND,100,5,0,75,425",
        ]
    )
    imp1 = import_statement_csv(pid, source_type="broker_csv", filename="broker_jun.csv", csv_text=broker_csv, db_path=db_path)
    assert imp1["inserted_rows"] == 2
    assert imp1["duplicate_file"] is False

    # Re-importing same file must NOT duplicate
    imp2 = import_statement_csv(pid, source_type="broker_csv", filename="broker_jun.csv", csv_text=broker_csv, db_path=db_path)
    assert imp2["duplicate_file"] is True
    assert imp2["inserted_rows"] == 0

    recon = reconcile_portfolio(pid, db_path=db_path)
    assert recon["reconciled"] is False
    assert recon["share_mismatch_count"] == 1
    assert recon["share_comparison"][0]["diff"] == 5.0  # 105 stmt vs 100 book
    assert recon["totals"]["fees_diff"] == 5.0
    assert recon["totals"]["dividend_diff"] == 500.0
