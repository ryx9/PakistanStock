from __future__ import annotations

import pandas as pd
from fastapi.testclient import TestClient

from pakistan_stock import api as api_module
from pakistan_stock.database import (
    finish_sync_run,
    initialize,
    save_debt_market_snapshot,
    save_market_snapshot,
    save_prices,
    save_universe,
    start_sync_run,
)


def _seed_db(tmp_path):
    db_path = tmp_path / "market.sqlite3"
    initialize(db_path)
    universe = pd.DataFrame(
        [
            {"symbol": "OGDC", "name": "Oil & Gas Development", "sector": "OIL & GAS EXPLORATION COMPANIES"},
            {"symbol": "PPL", "name": "Pakistan Petroleum", "sector": "OIL & GAS EXPLORATION COMPANIES"},
            {"symbol": "LUCK", "name": "Lucky Cement", "sector": "CEMENT"},
        ]
    )
    save_universe(universe, db_path)

    dates = pd.date_range("2026-10-01", periods=30, freq="B")
    for idx, symbol in enumerate(["OGDC", "PPL", "LUCK"]):
        base = 100.0 + idx * 50.0
        frame = pd.DataFrame(
            {
                "date": dates,
                "open": [base + i for i in range(len(dates))],
                "high": [base + i + 2 for i in range(len(dates))],
                "low": [base + i - 1 for i in range(len(dates))],
                "close": [base + i + 0.5 for i in range(len(dates))],
                "volume": [100_000 + i * 1_000 for i in range(len(dates))],
                "is_anomaly": [i == 0 for i in range(len(dates))],
            }
        )
        save_prices(symbol, frame, db_path)

    snapshot = pd.DataFrame(
        [
            {
                "symbol": "OGDC",
                "sector_name": "OIL & GAS EXPLORATION COMPANIES",
                "price": 130.5,
                "change_pct": 1.5,
                "market_cap": 500_000_000.0,
                "volume_avg_30d": 120_000.0,
                "pe_ratio": 5.2,
                "dividend_yield": 6.1,
                "free_float": 100_000_000.0,
                "traded_today": True,
            },
            {
                "symbol": "PPL",
                "sector_name": "OIL & GAS EXPLORATION COMPANIES",
                "price": 179.5,
                "change_pct": -0.8,
                "market_cap": 400_000_000.0,
                "volume_avg_30d": 95_000.0,
                "pe_ratio": 4.8,
                "dividend_yield": 4.2,
                "free_float": 80_000_000.0,
                "traded_today": True,
            },
            {
                "symbol": "LUCK",
                "sector_name": "CEMENT",
                "price": 230.0,
                "change_pct": 2.1,
                "market_cap": 300_000_000.0,
                "volume_avg_30d": 65_000.0,
                "pe_ratio": 8.4,
                "dividend_yield": 2.0,
                "free_float": 50_000_000.0,
                "traded_today": True,
            },
        ]
    )
    save_market_snapshot(snapshot, "2026-12-01T10:00:00+00:00", db_path)
    save_debt_market_snapshot(
        {"table_0": pd.DataFrame([{"symbol": "TFC1", "coupon": 12.5}])},
        "2026-12-01T10:00:00+00:00",
        db_path,
    )
    run_id = start_sync_run(3, db_path)
    finish_sync_run(run_id, 3, [], 3, db_path)
    return db_path


def test_api_endpoints_serve_overview_map_sectors_stock_compare_screener_coverage(tmp_path, monkeypatch):
    db_path = _seed_db(tmp_path)
    monkeypatch.setenv("PSX_DB_PATH", str(db_path))

    client = TestClient(api_module.app)

    health = client.get("/api/health")
    assert health.status_code == 200
    assert health.json()["ok"] is True
    assert health.json()["instrument_count"] == 3

    catalog = client.get("/api/catalog?q=ogdc")
    assert catalog.status_code == 200
    assert catalog.json()["items"][0]["symbol"] == "OGDC"

    overview_1d = client.get("/api/overview?range=1D&include_advanced=true&include_52w=true")
    assert overview_1d.status_code == 200
    ov = overview_1d.json()
    assert ov["empty"] is False
    assert ov["stats"]["up"] == 2
    assert ov["stats"]["down"] == 1
    assert len(ov["advanced"]["most_active"]) == 3

    overview_1y = client.get("/api/overview?range=1Y")
    assert overview_1y.status_code == 200
    assert len(overview_1y.json()["breadth_history"]) > 0

    mmap = client.get("/api/map?range=1Y&color_by=RSI%20(14)")
    assert mmap.status_code == 200
    assert len(mmap.json()["nodes"]) == 3

    sectors = client.get("/api/sectors?range=1Y")
    assert sectors.status_code == 200
    assert len(sectors.json()["sectors"]) == 2

    sector_detail = client.get("/api/sectors/CEMENT?range=1Y")
    assert sector_detail.status_code == 200
    assert sector_detail.json()["summary"]["constituents"] == 1

    stock = client.get("/api/stocks/OGDC?range=1Y&peer=PPL")
    assert stock.status_code == 200
    st = stock.json()
    assert st["has_history"] is True
    assert len(st["bars"]) > 0
    assert "rsi_14" in st["bars"][-1]
    assert len(st["peer_overlay"]) > 0

    compare_1d = client.get("/api/compare?entities=stock:OGDC,sector:CEMENT&range=1D")
    assert compare_1d.status_code == 200
    assert len(compare_1d.json()["items"]) == 2

    compare_1y = client.get("/api/compare?entities=stock:OGDC,sector:CEMENT&range=1Y")
    assert compare_1y.status_code == 200
    assert len(compare_1y.json()["series"]) == 2

    screener = client.get("/api/screener?range=1D&pe_max=6.0")
    assert screener.status_code == 200
    assert screener.json()["total_matches"] == 2

    coverage = client.get("/api/coverage")
    assert coverage.status_code == 200
    cov = coverage.json()
    assert cov["totals"]["equities_with_history"] == 3
    assert "table_0" in cov["debt_tables"]


def test_stock_ai_analysis_endpoint_uses_groq_only_when_called(tmp_path, monkeypatch):
    db_path = _seed_db(tmp_path)
    monkeypatch.setenv("PSX_DB_PATH", str(db_path))
    monkeypatch.setattr(api_module.GroqAnalyzer, "analyze", lambda self, prompt: "Trend is upward.")

    client = TestClient(api_module.app)
    res = client.post("/api/stocks/OGDC/analyze", json={"question": "Check trend", "range": "1Y"})
    assert res.status_code == 200
    assert res.json()["answer"] == "Trend is upward."
