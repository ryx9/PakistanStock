from __future__ import annotations

from pathlib import Path

import pandas as pd

from pakistan_stock.backtest import run_strategy_backtest
from pakistan_stock.database import initialize, save_index_prices, save_market_snapshot, save_prices, save_universe
from pakistan_stock.fundamentals import compute_fundamental_metrics, save_financial_statement
from pakistan_stock.red_flags import evaluate_red_flags, update_red_flag_rule


def test_fundamentals_restatements_banks_negative_equity_and_missing(tmp_path: Path) -> None:
    db_path = tmp_path / "fund.sqlite3"
    initialize(db_path)
    save_universe(
        pd.DataFrame(
            [
                {"symbol": "IND", "name": "Industrial Co", "sector": "CEMENT", "is_etf": False, "is_debt": False, "is_gem": False},
                {"symbol": "BNK", "name": "Islamic Bank", "sector": "COMMERCIAL BANKS", "is_etf": False, "is_debt": False, "is_gem": False},
                {"symbol": "NEG", "name": "Distressed Co", "sector": "TEXTILE", "is_etf": False, "is_debt": False, "is_gem": False},
            ]
        ),
        db_path,
    )

    # Industrial v1 + v2 restatement
    v1 = save_financial_statement(
        symbol="IND", period="FY25", period_type="annual", period_end_date="2025-06-30",
        published_date="2025-09-15", sales=1000, gross_profit=300, net_profit=100, eps=10.0,
        operating_cash_flow=120, total_debt=50, equity=500, shares_outstanding=10,
        dividend_per_share=5.0, db_path=db_path,
    )
    v2 = save_financial_statement(
        symbol="IND", period="FY25", period_type="annual", period_end_date="2025-06-30",
        published_date="2026-01-10", sales=1000, gross_profit=300, net_profit=80, eps=8.0,
        operating_cash_flow=120, total_debt=50, equity=500, shares_outstanding=10,
        dividend_per_share=5.0, db_path=db_path,
    )
    assert v1["version"] == 1
    assert v2["version"] == 2
    assert v2["is_restated"] == 1

    # Point-in-time query BEFORE restatement sees v1 (net_profit=100), AFTER sees v2 (80)
    m_before = compute_fundamental_metrics("IND", current_price=100.0, as_of_date="2025-12-01", db_path=db_path)
    m_after = compute_fundamental_metrics("IND", current_price=100.0, as_of_date="2026-02-01", db_path=db_path)
    assert m_before["versions_count"] == 1
    assert m_before["metrics"]["pe_ratio"] == 10.0
    assert m_after["versions_count"] == 2
    assert m_after["metrics"]["pe_ratio"] == 12.5
    assert m_after["metrics"]["cash_conversion_pct"] == 150.0  # 120 / 80
    assert m_after["metrics"]["leverage_debt_to_equity"] == 0.1

    # Bank firm handled separately (industrial debt/equity & cash conversion omitted)
    save_financial_statement(
        symbol="BNK", period="CY25", period_type="annual", period_end_date="2025-12-31",
        published_date="2026-02-20", net_profit=200, equity=1000, total_assets=20000,
        deposits=15000, total_debt=500, operating_cash_flow=999, shares_outstanding=100,
        db_path=db_path,
    )
    mb = compute_fundamental_metrics("BNK", current_price=50.0, db_path=db_path)
    assert mb["is_financial_firm"] is True
    assert mb["metrics"]["leverage_debt_to_equity"] is None
    assert mb["metrics"]["cash_conversion_pct"] is None
    assert mb["metrics"]["deposits_to_equity"] == 15.0
    assert mb["metrics"]["roe_pct"] == 20.0

    # Negative equity must show None P/B and flag negative_equity
    save_financial_statement(
        symbol="NEG", period="FY24", period_type="annual", period_end_date="2024-06-30",
        published_date="2024-09-20", net_profit=-50, equity=-100, shares_outstanding=10, db_path=db_path,
    )
    save_financial_statement(
        symbol="NEG", period="FY25", period_type="annual", period_end_date="2025-06-30",
        published_date="2025-09-20", net_profit=-80, equity=-180, shares_outstanding=10, db_path=db_path,
    )
    mn = compute_fundamental_metrics("NEG", current_price=20.0, db_path=db_path)
    assert mn["metrics"]["negative_equity"] is True
    assert mn["metrics"]["pb_ratio"] is None

    # Red flags with NC badge, repeated losses, negative equity, and configurable exclude action
    save_market_snapshot(
        pd.DataFrame([{"symbol": "NEG", "badge": "NC", "free_float": 2_000_000, "price": 20.0}]),
        "2026-12-20T10:00:00+00:00",
        db_path,
    )
    update_red_flag_rule("repeated_losses", threshold=2, action="warn", db_path=db_path)
    rf = evaluate_red_flags("NEG", db_path=db_path)
    keys = {f["flag_key"] for f in rf["flags"]}
    assert {"regulatory_non_compliance", "low_free_float", "repeated_losses", "extreme_pb"}.issubset(keys)
    assert rf["excluded"] is True  # NC defaults to exclude

    # Missing data stays missing (not zero)
    assert compute_fundamental_metrics("MISSING", db_path=db_path)["has_data"] is False


def test_backtest_runs_with_fees_tax_circuit_breaker_and_oos_split(tmp_path: Path) -> None:
    db_path = tmp_path / "bt.sqlite3"
    initialize(db_path)
    dates = pd.bdate_range("2025-01-01", periods=140).strftime("%Y-%m-%d").tolist()
    save_universe(
        pd.DataFrame(
            [
                {"symbol": "AAA", "name": "Alpha", "sector": "OIL", "is_etf": False, "is_debt": False, "is_gem": False},
                {"symbol": "BBB", "name": "Beta", "sector": "BANK", "is_etf": False, "is_debt": False, "is_gem": False},
            ]
        ),
        db_path,
    )
    save_prices("AAA", pd.DataFrame([{"date": d, "open": 100 + i * 0.5, "high": 101 + i * 0.5, "low": 99 + i * 0.5, "close": 100 + i * 0.5, "volume": 100000} for i, d in enumerate(dates)]), db_path)
    save_prices("BBB", pd.DataFrame([{"date": d, "open": 100 - i * 0.1, "high": 101 - i * 0.1, "low": 99 - i * 0.1, "close": 100 - i * 0.1, "volume": 100000} for i, d in enumerate(dates)]), db_path)
    save_index_prices("KSE100", pd.DataFrame([{"date": d, "open": 100000 + i * 50, "high": 100100 + i * 50, "low": 99900 + i * 50, "close": 100000 + i * 50, "volume": 1000000} for i, d in enumerate(dates)]), db_path)

    res = run_strategy_backtest("overall", start_date=dates[0], end_date=dates[-1], top_n=1, rebalance_days=10, db_path=db_path)
    assert res["empty"] is False
    assert res["total_fees"] > 0
    assert res["full"]["return_pct"] > 0
    assert "out_of_sample" in res and "in_sample" in res
    assert "survivorship bias" in res["survivorship_caveat"].lower()
