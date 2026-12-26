from __future__ import annotations

from pathlib import Path

import pandas as pd

from pakistan_stock.database import create_portfolio, initialize, insert_trade, save_prices, save_universe
from pakistan_stock.monitoring import (
    add_announcement,
    classify_announcement,
    create_alert_rule,
    evaluate_alerts,
    evaluate_pre_trade_risk,
    list_alert_events,
    list_theses,
    parse_psx_announcements_html,
    save_thesis,
)


def test_announcements_alerts_dedupe_risk_and_thesis(tmp_path: Path) -> None:
    db_path = tmp_path / "mon.sqlite3"
    initialize(db_path)
    save_universe(
        pd.DataFrame([{"symbol": "POL", "name": "Pakistan Oilfields", "sector": "OIL", "is_etf": False, "is_debt": False, "is_gem": False}]),
        db_path,
    )
    save_prices(
        "POL",
        pd.DataFrame(
            [{"date": f"2026-12-{10+i:02d}", "open": 680, "high": 690, "low": 670, "close": 680.0 - i * 10, "volume": 10000 if i < 5 else 50000} for i in range(6)]
        ),
        db_path,
    )

    assert classify_announcement("Financial Results for the Quarter Ended Sept 2026") == "results"
    assert classify_announcement("Notice of Board Meeting") == "board_meeting"
    assert classify_announcement("Director Sold 5000 Shares") == "insider_trade"
    assert classify_announcement("Final Cash Dividend 725% & Book Closure") == "corporate_action"

    # Saved HTML parser works offline
    sample_html = '<table><tr><td>2026-12-20</td><td>Financial Results FY26</td><td><a href="/download/document/12345.pdf">PDF</a></td></tr></table>'
    parsed = parse_psx_announcements_html(sample_html, symbol="POL")
    assert len(parsed) == 1
    assert parsed[0]["source_url"] == "https://dps.psx.com.pk/download/document/12345.pdf"

    # Stop-loss + volume spike + new filing alerts with deduplication
    create_alert_rule(rule_type="stop_loss", symbol="POL", threshold=650.0, channel="log", db_path=db_path)
    create_alert_rule(rule_type="volume_spike", symbol="POL", threshold=3.0, channel="log", db_path=db_path)
    thesis = save_thesis(
        symbol="POL", reason="Cash yield anchor", target_price=780.0, stop_loss_price=620.0,
        invalidation_condition="Brent stays below $65", review_date="2027-02-15", db_path=db_path,
    )
    assert thesis["symbol"] == "POL"

    # Trigger alerts twice -> second run must produce 0 duplicates!
    r1 = evaluate_alerts(db_path=db_path, deliver=True)
    r2 = evaluate_alerts(db_path=db_path, deliver=True)
    assert r1["triggered_count"] == 2
    assert r2["triggered_count"] == 0
    assert len(list_alert_events(db_path=db_path)) == 2

    # Adding a new results announcement triggers thesis review reminder
    add_announcement(symbol="POL", title="POL Quarterly Financial Results", published_date="2026-12-26", source="psx", source_url="https://dps.psx.com.pk/download/document/99.pdf", db_path=db_path)
    theses = list_theses(db_path=db_path)
    assert theses[0]["needs_review"] is True
    assert any("results filing" in msg.lower() for msg in theses[0]["review_reasons"])

    # Pre-trade risk warns on concentration & stop risk WITHOUT blocking
    p = create_portfolio(name="Live", mode="live", initial_cash=400_000.0, db_path=db_path)
    insert_trade(portfolio_id=int(p["id"]), symbol="POL", trade_type="BUY", trade_date="2026-12-10", quantity=100, price=650.0, db_path=db_path)
    risk = evaluate_pre_trade_risk(int(p["id"]), symbol="POL", quantity=300, price=650.0, stop_price=600.0, db_path=db_path)
    assert risk["blocked"] is False
    assert len(risk["warnings"]) >= 2
    assert risk["suggested_max_shares_from_stop"] is not None
