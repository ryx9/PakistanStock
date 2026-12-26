from __future__ import annotations

from pathlib import Path

import pandas as pd

from pakistan_stock.context import (
    compute_dividend_calendar,
    compute_valuation_context,
    list_macro_series,
    save_macro_point,
)
from pakistan_stock.corporate_actions import create_corporate_action
from pakistan_stock.database import create_portfolio, initialize, insert_trade, save_market_snapshot, save_prices, save_universe


def test_valuation_macro_and_dividend_calendar(tmp_path: Path) -> None:
    db_path = tmp_path / "ctx.sqlite3"
    initialize(db_path)
    save_universe(
        pd.DataFrame(
            [
                {"symbol": "POL", "name": "POL", "sector": "OIL", "is_etf": False, "is_debt": False, "is_gem": False},
                {"symbol": "OGDC", "name": "OGDC", "sector": "OIL", "is_etf": False, "is_debt": False, "is_gem": False},
                {"symbol": "PPL", "name": "PPL", "sector": "OIL", "is_etf": False, "is_debt": False, "is_gem": False},
            ]
        ),
        db_path,
    )
    save_prices("POL", pd.DataFrame([{"date": f"2026-12-{10+i:02d}", "open": 650, "high": 680, "low": 640, "close": 650.0 + i * 10, "volume": 10000} for i in range(5)]), db_path)
    save_market_snapshot(
        pd.DataFrame(
            [
                {"symbol": "POL", "sector_name": "OIL", "price": 690.0, "pe_ratio": 5.5, "dividend_yield": 13.0, "market_cap": 190e9},
                {"symbol": "OGDC", "sector_name": "OIL", "price": 200.0, "pe_ratio": 7.0, "dividend_yield": 8.0, "market_cap": 860e9},
                {"symbol": "PPL", "sector_name": "OIL", "price": 180.0, "pe_ratio": 9.0, "dividend_yield": 6.0, "market_cap": 490e9},
            ]
        ),
        "2026-12-20T10:00:00+00:00",
        db_path,
    )

    val = compute_valuation_context("POL", db_path=db_path)
    assert val["empty"] is False
    assert val["sector_median_pe"] == 7.0
    assert val["sector_median_div_yield"] == 8.0
    assert val["peer_count"] == 3

    save_macro_point(series_key="policy_rate", period_date="2026-12-14", value=12.0, source="SBP", source_url="https://www.sbp.org.pk/", db_path=db_path)
    save_macro_point(series_key="usd_pkr", period_date="2026-12-22", value=276.15, source="SBP", source_url="https://www.sbp.org.pk/", db_path=db_path)
    macro = list_macro_series(db_path=db_path)
    assert macro["latest"]["policy_rate"]["value"] == 12.0
    assert macro["latest"]["inflation_cpi"] is None  # missing stays None, not zero

    p = create_portfolio(name="Paper", mode="paper", initial_cash=400_000.0, db_path=db_path)
    insert_trade(portfolio_id=int(p["id"]), symbol="POL", trade_type="BUY", trade_date="2026-12-01", quantity=100, price=650, db_path=db_path)
    create_corporate_action(symbol="POL", action_type="DIVIDEND", ex_date="2027-03-05", dividend_per_share=27.5, source="manual", status="approved", db_path=db_path)

    cal_filer = compute_dividend_calendar(portfolio_id=int(p["id"]), filer=True, db_path=db_path)
    cal_non = compute_dividend_calendar(portfolio_id=int(p["id"]), filer=False, db_path=db_path)
    assert cal_filer["totals"]["expected_gross"] == 2750.0
    assert cal_filer["totals"]["expected_tax"] == 412.5  # 15%
    assert cal_filer["totals"]["expected_net"] == 2337.5
    assert cal_non["totals"]["expected_tax"] == 825.0  # 30%
