import pandas as pd

from pakistan_stock.analysis import add_indicators, summarize
from pakistan_stock.database import (
    finish_sync_run,
    initialize,
    load_coverage,
    load_market_breadth,
    load_latest_debt_market_snapshot,
    load_latest_market_snapshot,
    load_prices,
    load_sync_failures,
    load_sync_runs,
    load_symbol_range_performance,
    save_market_snapshot,
    save_debt_market_snapshot,
    save_prices,
    save_universe,
    search_instruments,
    start_sync_run,
    upsert_instrument,
)
from pakistan_stock.market_data import PSXDataProvider
from pakistan_stock.sync_daemon import (
    SyncWorker,
    request_market_snapshot_refresh,
    snapshot_refresh_request_path,
)


def test_prices_are_upserted_and_searchable(tmp_path):
    db_path = tmp_path / "market.sqlite3"
    initialize(db_path)
    upsert_instrument("OGDC", "Oil & Gas Development", "Energy", db_path)
    prices = pd.DataFrame(
        {
            "date": pd.to_datetime(["2024-01-01", "2024-01-02"]),
            "close": [100.0, 110.0],
            "open": [99.0, 100.0],
            "is_anomaly": [False, True],
        }
    )

    assert save_prices("OGDC", prices, db_path) == 2
    prices.loc[1, "close"] = 111.0
    assert save_prices("OGDC", prices, db_path) == 2
    assert search_instruments("energy", db_path).iloc[0]["latest_close"] == 111.0
    assert load_coverage(db_path).iloc[0]["anomaly_rows"] == 1
    assert len(load_prices(["ogdc"], db_path=db_path)) == 2


def test_indicators_and_summary_cover_single_and_multiple_sessions():
    prices = pd.DataFrame(
        {"date": pd.date_range("2024-01-01", periods=3), "close": [100.0, 110.0, 121.0]}
    )
    result = add_indicators(prices)
    metrics = summarize(result)

    assert result["sma_20"].iloc[:2].tolist() == [100.0, 105.0]
    assert round(result["sma_20"].iloc[2], 2) == 110.33
    assert round(metrics["change_pct"], 2) == 21.0
    assert metrics["sessions"] == 3
    assert summarize(prices.iloc[:1])["change_pct"] is None


def test_momentum_indicators_handle_persistent_uptrend():
    prices = pd.DataFrame(
        {"date": pd.date_range("2024-01-01", periods=35), "close": [100 + 2 * i for i in range(35)]}
    )

    result = add_indicators(prices)

    assert result["rsi_14"].iloc[-1] == 100
    assert result["macd"].iloc[-1] > result["macd_signal"].iloc[-1]
    assert result["macd_histogram"].iloc[-1] > 0


def test_full_catalog_snapshot_and_sync_gaps_are_persisted(tmp_path):
    db_path = tmp_path / "market.sqlite3"
    initialize(db_path)
    symbols = pd.DataFrame(
        [
            {"symbol": "OGDC", "name": "Oil & Gas Development", "sector": "Energy"},
            {"symbol": "LUCK", "name": "Lucky Cement", "sector": "Cement", "is_gem": True},
        ]
    )
    assert save_universe(symbols, db_path) == 2
    snapshot = pd.DataFrame(
        [{"symbol": "OGDC", "price": 300.0, "change_pct": float("nan"), "traded_today": True}]
    )
    assert save_market_snapshot(snapshot, "2026-12-01T10:00:00+05:00", db_path) == 1
    run_id = start_sync_run(2, db_path)
    finish_sync_run(run_id, 1, [("LUCK", "No history returned")], 1, db_path)

    latest_snapshot = load_latest_market_snapshot(db_path)
    assert latest_snapshot.iloc[0]["price"] == 300.0
    assert latest_snapshot.iloc[0]["change_pct"] is None
    assert latest_snapshot.iloc[0]["_source"] == "psxdata.screener"
    assert latest_snapshot.iloc[0]["_retrieved_at"] == "2026-12-01T10:00:00+05:00"
    assert load_coverage(db_path)["symbol"].tolist() == ["LUCK", "OGDC"]
    assert load_sync_failures(run_id, db_path).iloc[0]["error"] == "No history returned"


def test_debt_market_tables_are_saved_as_json_safe_snapshots(tmp_path):
    db_path = tmp_path / "market.sqlite3"
    initialize(db_path)
    rows = save_debt_market_snapshot(
        {"table_0": pd.DataFrame([{"symbol": "TFC1", "coupon_rate": float("nan")}])},
        "2026-12-01T10:00:00+05:00",
        db_path,
    )
    saved = load_latest_debt_market_snapshot(db_path)
    assert rows == 1
    assert saved["table_0"].iloc[0]["coupon_rate"] is None


def test_psx_provider_normalizes_history_and_directory_without_network():
    class FakeClient:
        def symbols(self, cache=False):
            return pd.DataFrame([{"symbol": "OGDC", "sector_name": "Energy"}])

        def stocks(self, symbol, start=None, end=None):
            return pd.DataFrame(
                [{"date": pd.Timestamp("2024-01-01"), "open": 1, "high": 2, "low": 1, "close": 2, "volume": 10}]
            )

    provider = PSXDataProvider(client=FakeClient())
    assert provider.symbols().iloc[0]["sector"] == "Energy"
    assert provider.history("ogdc").columns.tolist() == [
        "date", "open", "high", "low", "close", "volume"
    ]


def test_sync_worker_backfills_and_marks_run_complete(tmp_path):
    class FakeProvider:
        price_history_universe = staticmethod(PSXDataProvider.price_history_universe)

        def symbols(self):
            return pd.DataFrame([{"symbol": "OGDC", "name": "Oil & Gas", "sector": "Energy"}])

        def history(self, symbol):
            return pd.DataFrame(
                [{"date": pd.Timestamp("2024-01-01"), "close": 100.0, "volume": 10}]
            )

        def market_snapshot(self):
            return pd.DataFrame([{"symbol": "OGDC", "price": 100.0}])

        def debt_market_snapshot(self):
            return {"table_0": pd.DataFrame([{"symbol": "TFC1", "face_value": 1000.0}])}

    db_path = tmp_path / "market.sqlite3"
    initialize(db_path)
    worker = SyncWorker(
        provider=FakeProvider(),
        db_path=db_path,
        min_request_interval=1.0,
        snapshot_interval=900,
    )

    assert worker.sync_history_cycle() is False
    run = load_sync_runs(db_path).iloc[0]
    assert run["status"] == "complete"
    assert run["completed_symbols"] == 1
    assert run["snapshot_rows"] == 2
    assert len(load_latest_debt_market_snapshot(db_path)["table_0"]) == 1


def test_dashboard_snapshot_request_is_serviced_by_worker(tmp_path):
    class FakeProvider:
        def market_snapshot(self):
            return pd.DataFrame([{"symbol": "OGDC", "price": 305.0, "change_pct": 1.2}])

    db_path = tmp_path / "market.sqlite3"
    initialize(db_path)
    worker = SyncWorker(provider=FakeProvider(), db_path=db_path)

    requested_at = request_market_snapshot_refresh(db_path)
    request_path = snapshot_refresh_request_path(db_path)
    assert request_path.exists()
    assert request_path.read_text(encoding="utf-8").strip() == requested_at

    assert worker._service_snapshot_refresh_request() is True
    assert not request_path.exists()
    snapshot = load_latest_market_snapshot(db_path)
    assert snapshot.iloc[0]["symbol"] == "OGDC"
    assert snapshot.iloc[0]["price"] == 305.0
    assert worker._service_snapshot_refresh_request() is False


def test_range_reports_calculate_market_breadth_and_symbol_returns(tmp_path):
    db_path = tmp_path / "market.sqlite3"
    initialize(db_path)
    prices = pd.DataFrame(
        [
            {"symbol": "AAA", "date": day, "close": close, "volume": volume}
            for day, close, volume in [
                ("2024-01-01", 10.0, 100),
                ("2024-01-02", 11.0, 120),
                ("2024-01-03", 11.0, 130),
            ]
        ]
        + [
            {"symbol": "BBB", "date": day, "close": close, "volume": volume}
            for day, close, volume in [
                ("2024-01-01", 20.0, 200),
                ("2024-01-02", 18.0, 180),
                ("2024-01-03", 19.0, 190),
            ]
        ]
    )
    for symbol in ("AAA", "BBB"):
        save_prices(symbol, prices[prices["symbol"] == symbol], db_path)

    breadth = load_market_breadth(
        ["AAA", "BBB"], "2024-01-02", "2024-01-03", db_path
    ).set_index("date")
    performance = load_symbol_range_performance(
        ["AAA", "BBB"], "2024-01-01", "2024-01-03", db_path
    ).set_index("symbol")

    assert breadth.loc[pd.Timestamp("2024-01-02"), "advancers"] == 1
    assert breadth.loc[pd.Timestamp("2024-01-02"), "decliners"] == 1
    assert breadth.loc[pd.Timestamp("2024-01-03"), "unchanged"] == 1
    assert round(performance.loc["AAA", "change_pct"], 2) == 10.0
    assert performance.loc["BBB", "sessions"] == 3
