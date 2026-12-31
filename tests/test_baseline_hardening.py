from pathlib import Path

from fastapi.testclient import TestClient

from pakistan_stock import api as api_module
from pakistan_stock.corporate_actions import (
    import_corporate_actions_csv,
    list_corporate_actions,
    parse_corporate_action_from_announcement,
    scan_announcements_for_corporate_actions,
)
from pakistan_stock.database import connect, create_portfolio, initialize
from pakistan_stock.fundamentals import get_fundamentals_coverage, save_financial_statement
from pakistan_stock.hygiene import (
    get_hygiene_summary,
    import_benchmark_csv,
    mark_symbol_delisted,
)
from pakistan_stock.monitoring import add_announcement
from pakistan_stock.reconciliation import import_statement_csv, list_statement_presets
from pakistan_stock.scheduler import list_scheduled_runs, run_daily_pipeline
from pakistan_stock.trading import validate_and_create_trade


def _seed_minimal_market(db_path: Path) -> None:
    initialize(db_path)
    with connect(db_path) as conn:
        conn.execute(
            "INSERT INTO instruments(symbol, name, sector, is_debt) VALUES (?, ?, ?, 0)",
            ("POL", "Pakistan Oilfields Ltd", "OIL & GAS EXPLORATION COMPANIES"),
        )
        conn.execute(
            "INSERT INTO instruments(symbol, name, sector, is_debt) VALUES (?, ?, ?, 0)",
            ("MEBL", "Meezan Bank Ltd", "COMMERCIAL BANKS"),
        )
        for day, price, vol in [
            ("2026-12-20", 690.0, 120000),
            ("2026-12-21", 695.0, 150000),
            ("2026-12-22", 700.0, 180000),
        ]:
            conn.execute(
                "INSERT INTO prices(symbol, date, open, high, low, close, volume) VALUES (?, ?, ?, ?, ?, ?, ?)",
                ("POL", day, price, price + 2, price - 2, price, vol),
            )
            conn.execute(
                "INSERT INTO prices(symbol, date, open, high, low, close, volume) VALUES (?, ?, ?, ?, ?, ?, ?)",
                ("MEBL", day, 240.0, 242.0, 238.0, 240.0, 200000),
            )
        # Symbol removed from instruments directory while keeping historical prices -> delisted candidate
    import sqlite3 as _sq
    raw_conn = _sq.connect(db_path)
    raw_conn.execute(
        "INSERT INTO prices(symbol, date, open, high, low, close, volume) VALUES (?, ?, ?, ?, ?, ?, ?)",
        ("OLDCO", "2024-01-10", 50.0, 51.0, 49.0, 50.0, 10000),
    )
    raw_conn.commit()
    raw_conn.close()


def test_corporate_action_announcement_scan_and_csv(tmp_path: Path) -> None:
    db_path = tmp_path / "ca.sqlite3"
    _seed_minimal_market(db_path)

    parsed_div = parse_corporate_action_from_announcement(
        symbol="POL",
        title="Final Cash Dividend of Rs. 25.00 per share (250%)",
        published_date="2026-09-01",
    )
    assert parsed_div is not None
    assert parsed_div["action_type"] == "DIVIDEND"
    assert parsed_div["dividend_per_share"] == 25.0

    parsed_bonus = parse_corporate_action_from_announcement(
        symbol="MEBL",
        title="Issue of 10% Bonus Shares",
        published_date="2026-09-02",
    )
    assert parsed_bonus is not None
    assert parsed_bonus["action_type"] == "BONUS"
    assert parsed_bonus["ratio_pct"] == 10.0

    add_announcement(
        symbol="POL",
        title="Final Cash Dividend of Rs. 25 per share",
        published_date="2026-09-01",
        source="psx_dps",
        source_url="https://dps.psx.com.pk/example",
        db_path=db_path,
    )
    scan = scan_announcements_for_corporate_actions(db_path=db_path)
    assert scan["detected_count"] == 1

    # Re-scan must not duplicate
    scan_again = scan_announcements_for_corporate_actions(db_path=db_path)
    assert scan_again["detected_count"] == 0

    csv_text = "symbol,action_type,ex_date,dividend_per_share\nMEBL,DIVIDEND,2026-10-15,7.0\n"
    imp = import_corporate_actions_csv(csv_text, db_path=db_path)
    assert imp["inserted"] == 1

    actions = list_corporate_actions(db_path=db_path)
    assert len(actions) == 2
    assert all(a["status"] == "detected" for a in actions)


def test_reconcile_presets_and_date_normalization(tmp_path: Path) -> None:
    db_path = tmp_path / "rec.sqlite3"
    _seed_minimal_market(db_path)
    portfolio = create_portfolio(name="Test Book", mode="live", initial_cash=100_000, db_path=db_path)

    presets = list_statement_presets()
    assert "akd" in presets and "ktrade" in presets and "cdc" in presets

    akd_csv = "Trade Date,Scrip,B/S,Volume,Price,Brokerage,WHT,Net Amount\n22/12/2026,POL,B,10,700,10.5,0,-7010.5\n"
    r1 = import_statement_csv(
        portfolio["id"],
        csv_text=akd_csv,
        source_type="broker_csv",
        filename="akd.csv",
        preset="akd",
        db_path=db_path,
    )
    assert r1["inserted_rows"] == 1
    assert r1["skipped_duplicates"] == 0

    # Re-importing identical file must skip duplicates
    r2 = import_statement_csv(
        portfolio["id"],
        csv_text=akd_csv,
        source_type="broker_csv",
        filename="akd.csv",
        preset="akd",
        db_path=db_path,
    )
    assert r2["inserted_rows"] == 0
    assert r2["skipped_duplicates"] == 1


def test_fundamentals_coverage_keeps_missing_list(tmp_path: Path) -> None:
    db_path = tmp_path / "fund.sqlite3"
    _seed_minimal_market(db_path)

    save_financial_statement(
        symbol="POL",
        period="FY26",
        period_type="annual",
        period_end_date="2026-06-30",
        published_date="2026-09-01",
        net_profit=30_000_000_000,
        eps=105.6,
        equity=80_000_000_000,
        source="manual",
        db_path=db_path,
    )
    cov = get_fundamentals_coverage(index_tag="KSE100", db_path=db_path)
    assert cov["total_universe"] == 2
    assert cov["covered_count"] == 1
    assert cov["missing_symbols"] == ["MEBL"]
    assert "POL" in cov["covered_symbols"]
    assert "symbol,period" in cov["csv_template"]


def test_hygiene_delisted_and_benchmarks(tmp_path: Path) -> None:
    db_path = tmp_path / "hyg.sqlite3"
    _seed_minimal_market(db_path)

    summary_before = get_hygiene_summary(db_path=db_path)
    assert any(c["symbol"] == "OLDCO" for c in summary_before["candidates"])

    mark_symbol_delisted("OLDCO", delisted_date="2024-02-01", reason="voluntary_delisting", db_path=db_path)
    summary_after = get_hygiene_summary(db_path=db_path)
    assert summary_after["delisted_count"] == 1
    assert not any(c["symbol"] == "OLDCO" for c in summary_after["candidates"])

    imp = import_benchmark_csv(
        "date,close\n2026-12-21,115200.5\n2026-12-22,116100.25\n",
        index_code="KSE100",
        db_path=db_path,
    )
    assert imp["inserted"] == 2
    assert imp["errors"] == []

    summary_bench = get_hygiene_summary(db_path=db_path)
    assert summary_bench["benchmarks"][0]["index_code"] == "KSE100"
    assert summary_bench["benchmarks"][0]["sessions"] == 2


def test_pre_trade_risk_and_scheduler_endpoints(tmp_path: Path, monkeypatch) -> None:
    db_path = tmp_path / "api.sqlite3"
    _seed_minimal_market(db_path)
    portfolio = create_portfolio(name="Risk Test", mode="paper", initial_cash=100_000, db_path=db_path)
    validate_and_create_trade(
        portfolio["id"],
        trade_type="BUY",
        symbol="POL",
        trade_date="2026-12-22",
        quantity=50,
        price=700.0,
        db_path=db_path,
    )

    monkeypatch.setattr(api_module, "_db_path", lambda: db_path)
    client = TestClient(api_module.app)

    res_risk = client.post(
        "/api/risk/check",
        json={
            "portfolio_id": portfolio["id"],
            "symbol": "POL",
            "quantity": 60,
            "price": 700.0,
            "stop_price": 620.0,
        },
    )
    assert res_risk.status_code == 200
    body = res_risk.json()
    assert body["blocked"] is False
    assert body["projected_stock_weight_pct"] > 50.0
    assert len(body["warnings"]) >= 1

    run = run_daily_pipeline(db_path=db_path, run_backup=False, deliver_alerts=False)
    assert run["status"] == "ok"
    assert run["steps"]["backup"]["status"] == "skipped"
    assert len(list_scheduled_runs(db_path=db_path)) == 1

    res_sched = client.get("/api/scheduler/status")
    assert res_sched.status_code == 200
    assert len(res_sched.json()["runs"]) == 1

    res_presets = client.get("/api/reconcile/presets")
    assert res_presets.status_code == 200
    assert "akd" in res_presets.json()["presets"]
