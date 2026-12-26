from __future__ import annotations

import pandas as pd
from fastapi.testclient import TestClient

from pakistan_stock import api as api_module
from pakistan_stock.database import (
    finish_sync_run,
    initialize,
    save_debt_market_snapshot,
    save_index_prices,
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
    assert res.json()["data_summary"]["technicals_latest"]["rsi_14"] is not None


def test_ai_status_and_multiscope_analyze_endpoints(tmp_path, monkeypatch):
    db_path = _seed_db(tmp_path)
    monkeypatch.setenv("PSX_DB_PATH", str(db_path))
    monkeypatch.setenv("GROQ_KEY_1", "gsk_test_dummy_key_1")
    monkeypatch.delenv("GROQ_KEY_2", raising=False)
    monkeypatch.delenv("GROQ_KEY_3", raising=False)
    monkeypatch.delenv("GROQ_API_KEY", raising=False)

    monkeypatch.setattr(
        api_module.GroqAnalyzer,
        "list_chat_models",
        lambda self, force_refresh=False: ["openai/gpt-oss-20b", "qwen/qwen3.8-27b"],
    )

    captured: list[dict] = []

    def fake_chat(self, messages, model=None, system_prompt=None, temperature=0.25, max_tokens=700):
        captured.append({"messages": messages, "model": model, "system_prompt": system_prompt})
        return {
            "answer": "## Analysis\nGrounded reply.",
            "model": model or "openai/gpt-oss-20b",
            "usage": {"total_tokens": 128},
        }

    monkeypatch.setattr(api_module.GroqAnalyzer, "chat", fake_chat)

    client = TestClient(api_module.app)

    status = client.get("/api/ai/status")
    assert status.status_code == 200
    status_body = status.json()
    assert status_body["configured"] is True
    assert status_body["key_count"] >= 1
    assert "openai/gpt-oss-20b" in status_body["models"]
    assert status_body["default_model"] == "openai/gpt-oss-20b"
    assert "gsk_test_dummy_key_1" not in status.text

    stock_res = client.post(
        "/api/ai/analyze",
        json={
            "scope": "stock",
            "symbol": "OGDC",
            "range": "1Y",
            "model": "qwen/qwen3.8-27b",
            "messages": [
                {"role": "user", "content": "Summarize trend."},
                {"role": "assistant", "content": "Prior reply."},
                {"role": "user", "content": "What about peers?"},
            ],
        },
    )
    assert stock_res.status_code == 200
    s_body = stock_res.json()
    assert s_body["model"] == "qwen/qwen3.8-27b"
    assert s_body["context_summary"]["symbol"] == "OGDC"
    assert len(s_body["context_summary"]["recent_5_bars"]) == 5
    assert len(s_body["context_summary"]["top_sector_peers"]) == 1
    assert len(captured[-1]["messages"]) == 3

    sector_res = client.post(
        "/api/ai/analyze",
        json={
            "scope": "sector",
            "sector": "OIL & GAS EXPLORATION COMPANIES",
            "range": "1Y",
            "messages": [{"role": "user", "content": "Review sector breadth."}],
        },
    )
    assert sector_res.status_code == 200
    assert sector_res.json()["context_summary"]["summary"]["constituents"] == 2

    compare_res = client.post(
        "/api/ai/analyze",
        json={
            "scope": "compare",
            "entities": ["stock:OGDC", "sector:CEMENT"],
            "range": "1Y",
            "messages": [{"role": "user", "content": "Rank these."}],
        },
    )
    assert compare_res.status_code == 200
    assert len(compare_res.json()["context_summary"]["compared"]) == 2

    market_res = client.post(
        "/api/ai/analyze",
        json={
            "scope": "market",
            "range": "1D",
            "messages": [{"role": "user", "content": "Market breadth?"}],
        },
    )
    assert market_res.status_code == 200
    assert market_res.json()["context_summary"]["breadth"]["active_count"] == 3


def test_groq_analyzer_rotates_keys_and_falls_back_on_404(monkeypatch):
    from pakistan_stock import llm as llm_module

    monkeypatch.setenv("GROQ_KEY_1", "gsk_dummy_1")
    monkeypatch.setenv("GROQ_KEY_2", "gsk_dummy_2")
    monkeypatch.delenv("GROQ_KEY_3", raising=False)
    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    llm_module._MODELS_CACHE["expires_at"] = 0.0
    llm_module._MODELS_CACHE["models"] = []

    class DummyResp:
        def __init__(self, status_code: int, payload: dict, reason: str = ""):
            self.status_code = status_code
            self._payload = payload
            self.reason = reason

        @property
        def ok(self) -> bool:
            return 200 <= self.status_code < 300

        def json(self) -> dict:
            return self._payload

    calls: list[tuple[str, str, dict]] = []

    def fake_get(url, headers, timeout):
        return DummyResp(
            200,
            {
                "data": [
                    {"id": "whisper-large-v3", "active": True},
                    {"id": "openai/gpt-oss-120b", "active": True},
                    {"id": "openai/gpt-oss-20b", "active": True},
                    {"id": "qwen/qwen3.8-27b", "active": True},
                ]
            },
        )

    def fake_post(url, headers, json, timeout):
        calls.append((json["model"], headers["Authorization"], json))
        if json["model"] == "dead-model":
            return DummyResp(
                404,
                {"error": {"code": "model_not_found", "message": "The model dead-model does not exist"}},
                "Not Found",
            )
        if len(calls) == 2:
            return DummyResp(429, {"error": {"message": "Rate limit"}}, "Too Many Requests")
        return DummyResp(
            200,
            {
                "model": json["model"],
                "choices": [{"message": {"content": "Recovered via fallback."}}],
                "usage": {"total_tokens": 42},
            },
        )

    monkeypatch.setattr(llm_module.requests, "get", fake_get)
    monkeypatch.setattr(llm_module.requests, "post", fake_post)

    analyzer = llm_module.GroqAnalyzer()
    models = analyzer.list_chat_models(force_refresh=True)
    assert "whisper-large-v3" not in models
    assert "openai/gpt-oss-120b" not in models
    assert models == ["openai/gpt-oss-20b", "qwen/qwen3.8-27b"]

    result = analyzer.chat(
        messages=[{"role": "user", "content": "Analyze"}],
        model="dead-model",
    )
    assert result["answer"] == "Recovered via fallback."
    assert result["model"] == "openai/gpt-oss-20b"
    assert calls[0][0] == "dead-model"
    assert calls[1][0] == "openai/gpt-oss-20b"
    assert calls[2][0] == "openai/gpt-oss-20b"
    assert calls[1][2].get("reasoning_effort") == "low"
    assert calls[1][2].get("max_tokens") == 700
    assert calls[1][1] != calls[2][1]


def test_groq_analyzer_enforces_token_budget_and_retries_413(monkeypatch):
    from pakistan_stock import llm as llm_module

    monkeypatch.setenv("GROQ_KEY_1", "gsk_dummy_budget")
    monkeypatch.delenv("GROQ_KEY_2", raising=False)
    monkeypatch.delenv("GROQ_KEY_3", raising=False)
    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    llm_module._MODELS_CACHE["expires_at"] = 0.0
    llm_module._MODELS_CACHE["models"] = []

    class DummyResp:
        def __init__(self, status_code: int, payload: dict, reason: str = ""):
            self.status_code = status_code
            self._payload = payload
            self.reason = reason

        @property
        def ok(self) -> bool:
            return 200 <= self.status_code < 300

        def json(self) -> dict:
            return self._payload

    monkeypatch.setattr(
        llm_module.requests,
        "get",
        lambda url, headers, timeout: DummyResp(200, {"data": [{"id": "openai/gpt-oss-20b", "active": True}]}),
    )

    sent_payloads: list[dict] = []

    def fake_post(url, headers, json, timeout):
        sent_payloads.append(json)
        if len(sent_payloads) == 1:
            return DummyResp(413, {"error": {"message": "Request too large for TPM limit"}}, "Payload Too Large")
        return DummyResp(
            200,
            {
                "model": json["model"],
                "choices": [{"message": {"content": "Compact reply."}}],
                "usage": {"total_tokens": 90},
            },
        )

    monkeypatch.setattr(llm_module.requests, "post", fake_post)

    long_history = [
        {"role": "user" if i % 2 == 0 else "assistant", "content": ("word " * 600).strip()}
        for i in range(10)
    ]
    res = llm_module.GroqAnalyzer().chat(
        messages=long_history,
        system_prompt="SYS " + ("x" * 6000),
    )
    assert res["answer"] == "Compact reply."
    assert len(sent_payloads) == 2
    first_chars = sum(len(m["content"]) for m in sent_payloads[0]["messages"])
    second_chars = sum(len(m["content"]) for m in sent_payloads[1]["messages"])
    assert first_chars <= llm_module._MAX_TOTAL_PROMPT_CHARS + 50
    assert second_chars < first_chars
    assert len(sent_payloads[1]["messages"]) == 2
    assert sent_payloads[1]["max_tokens"] <= 450


def test_stat_anomaly_sanitization_and_sector_metrics(tmp_path, monkeypatch):
    db_path = tmp_path / "anomaly.sqlite3"
    initialize(db_path)

    universe = pd.DataFrame(
        [
            {"symbol": "GOOD1", "name": "Good One", "sector": "LEASING COMPANIES"},
            {"symbol": "GOOD2", "name": "Good Two", "sector": "LEASING COMPANIES"},
            {"symbol": "NOHIST", "name": "No History", "sector": "LEASING COMPANIES"},
            {"symbol": "OUTLIER", "name": "Outlier Corp", "sector": "POWER"},
            {"symbol": "NORMAL", "name": "Normal Power", "sector": "POWER"},
            {"symbol": "SHORT", "name": "Short Rights", "sector": "POWER"},
        ]
    )
    save_universe(universe, db_path)

    dates_30 = pd.date_range("2026-10-01", periods=30, freq="B")
    for sym, start_px in [("GOOD1", 50.0), ("GOOD2", 80.0), ("NORMAL", 100.0), ("OUTLIER", 20.0)]:
        lows = [start_px + i - 1.0 for i in range(len(dates_30))]
        highs = [start_px + i + 2.0 for i in range(len(dates_30))]
        opens = [start_px + i for i in range(len(dates_30))]
        if sym == "GOOD1":
            # Corrupt thin-bar zeros from PSX feed
            opens[5] = 0.0
            highs[5] = 0.0
            lows[5] = 0.0
        frame = pd.DataFrame(
            {
                "date": dates_30,
                "open": opens,
                "high": highs,
                "low": lows,
                "close": [start_px + i + 0.5 for i in range(len(dates_30))],
                "volume": [10_000 for _ in range(len(dates_30))],
                "is_anomaly": [False for _ in range(len(dates_30))],
            }
        )
        save_prices(sym, frame, db_path)

    # Ultra-short 5-session listing should be excluded from 1Y return & 52W extremes when peers have 30 sessions
    short_dates = pd.date_range("2026-11-20", periods=5, freq="B")
    save_prices(
        "SHORT",
        pd.DataFrame(
            {
                "date": short_dates,
                "open": [1.0, 2.0, 3.0, 4.0, 5.0],
                "high": [1.5, 2.5, 3.5, 4.5, 5.5],
                "low": [0.9, 1.9, 2.9, 3.9, 4.9],
                "close": [1.0, 2.0, 3.0, 4.0, 5.0],
                "volume": [5_000] * 5,
                "is_anomaly": [False] * 5,
            }
        ),
        db_path,
    )

    snapshot = pd.DataFrame(
        [
            {
                "symbol": "GOOD1",
                "sector_name": "LEASING COMPANIES",
                "price": 79.5,
                "change_pct": 1.0,
                "market_cap": 200_000_000.0,
                "volume_avg_30d": 10_000.0,
                "pe_ratio": 6.0,
                "dividend_yield": 5.0,
                "free_float": 50_000_000.0,
                "traded_today": True,
            },
            {
                "symbol": "GOOD2",
                "sector_name": "LEASING COMPANIES",
                "price": 109.5,
                "change_pct": 0.5,
                "market_cap": 100_000_000.0,
                "volume_avg_30d": 8_000.0,
                "pe_ratio": 8.0,
                "dividend_yield": 4.0,
                "free_float": 25_000_000.0,
                "traded_today": True,
            },
            {
                "symbol": "NOHIST",
                "sector_name": "LEASING COMPANIES",
                "price": 10.0,
                "change_pct": -2.0,
                "market_cap": 10_000_000.0,
                "volume_avg_30d": 0.0,
                "pe_ratio": None,
                "dividend_yield": None,
                "free_float": 1_000_000.0,
                "traded_today": False,
            },
            {
                "symbol": "NORMAL",
                "sector_name": "POWER",
                "price": 129.5,
                "change_pct": 1.2,
                "market_cap": 900_000_000.0,
                "volume_avg_30d": 50_000.0,
                "pe_ratio": 7.5,
                "dividend_yield": 8.0,
                "free_float": 200_000_000.0,
                "traded_today": True,
            },
            {
                "symbol": "OUTLIER",
                "sector_name": "POWER",
                "price": 49.5,
                "change_pct": 0.2,
                "market_cap": 50_000_000.0,
                "volume_avg_30d": 5_000.0,
                "pe_ratio": 1572.14,
                "dividend_yield": 1324.17,
                "free_float": 10_000_000.0,
                "traded_today": True,
            },
            {
                "symbol": "SHORT",
                "sector_name": "POWER",
                "price": 5.0,
                "change_pct": 25.0,
                "market_cap": 5_000_000.0,
                "volume_avg_30d": 5_000.0,
                "pe_ratio": None,
                "dividend_yield": None,
                "free_float": 1_000_000.0,
                "traded_today": True,
            },
        ]
    )
    save_market_snapshot(snapshot, "2026-12-01T10:00:00+00:00", db_path)

    monkeypatch.setenv("PSX_DB_PATH", str(db_path))
    client = TestClient(api_module.app)

    # 1) Zero OHLC low must not pull 52W low down to 0.0
    st = client.get("/api/stocks/GOOD1?range=1Y").json()
    assert st["metrics"]["range_52w_low"] > 40.0
    assert all(b["low"] > 0 for b in st["bars"])

    # 2) Sector rollup advancing_share_pct ignores NOHIST (2/2 covered up -> 100%, not 66.7%)
    sectors = client.get("/api/sectors?range=1Y").json()["sectors"]
    leasing_row = next(s for s in sectors if s["sector_name"] == "LEASING COMPANIES")
    assert leasing_row["advancing_share_pct"] == 100.0

    # 3) Sector detail excludes outlier P/E & Div Yield and does not mix 1D change into 1Y returns
    leasing_detail = client.get("/api/sectors/LEASING%20COMPANIES?range=1Y").json()
    assert leasing_detail["summary"]["advances"] == 2
    assert leasing_detail["summary"]["declines"] == 0
    assert leasing_detail["summary"]["advancing_share_pct"] == 100.0

    power_detail = client.get("/api/sectors/POWER?range=1Y").json()
    assert power_detail["summary"]["avg_pe"] == 7.5
    assert power_detail["summary"]["avg_dividend_yield"] == 8.0
    short_member = next(m for m in power_detail["constituents"] if m["symbol"] == "SHORT")
    assert short_member["period_return_pct"] is None
    assert short_member["52w_high"] is None


def test_market_map_supports_volume_percentile_magnitude_and_equal_weight(tmp_path, monkeypatch):
    db_path = _seed_db(tmp_path)
    monkeypatch.setenv("PSX_DB_PATH", str(db_path))
    client = TestClient(api_module.app)

    pct_map = client.get("/api/map?range=1Y&size_by=Return%20percentile&color_by=Return%20percentile")
    assert pct_map.status_code == 200
    pct_nodes = pct_map.json()["nodes"]
    assert len(pct_nodes) == 3
    percentiles = sorted(n["return_percentile"] for n in pct_nodes)
    assert all(0 < p <= 100 for p in percentiles)
    assert all(n["map_size"] == n["return_percentile"] for n in pct_nodes)
    assert all(n["map_color"] == n["return_percentile"] for n in pct_nodes)

    vol_map = client.get("/api/map?range=5D&size_by=30-day%20average%20volume&color_by=Period%20return")
    assert vol_map.status_code == 200
    vol_nodes = {n["symbol"]: n for n in vol_map.json()["nodes"]}
    assert vol_nodes["OGDC"]["map_size"] == 120_000.0
    assert vol_nodes["PPL"]["map_size"] == 95_000.0

    mag_map = client.get("/api/map?range=1Y&size_by=Return%20magnitude%20(%25)&color_by=Period%20return")
    assert mag_map.status_code == 200
    assert all(n["map_size"] >= 0.05 for n in mag_map.json()["nodes"])

    eq_map = client.get("/api/map?range=1D&size_by=Equal%20weight&color_by=Daily%20change")
    assert eq_map.status_code == 200
    assert all(n["map_size"] == 1.0 for n in eq_map.json()["nodes"])


def test_stale_history_reconciliation_and_market_benchmark_grounding(tmp_path, monkeypatch):
    from pakistan_stock.database import initialize, save_index_prices, save_market_snapshot, save_prices, save_universe

    db_path = tmp_path / "grounding.sqlite3"
    initialize(db_path)
    save_universe(
        pd.DataFrame(
            [
                {"symbol": "FCIBL", "name": "First Credit", "sector": "INV. BANKS"},
                {"symbol": "BML", "name": "Bank Makramah", "sector": "COMMERCIAL BANKS"},
                {"symbol": "OGDC", "name": "Oil & Gas", "sector": "ENERGY"},
                {"symbol": "LUCK", "name": "Lucky Cement", "sector": "CEMENT"},
            ]
        ),
        db_path,
    )

    dates = pd.date_range("2025-12-26", "2026-12-01", freq="B")
    # FCIBL: 2025-12-31 = 15.0, smooth climb to 97.89, then 88.10 on 2026-12-01 (stale before drop to 64.22)
    fcibl_closes = []
    for d in dates:
        if d <= pd.Timestamp("2025-12-31"):
            fcibl_closes.append(15.0)
        else:
            frac = min(1.0, (d - pd.Timestamp("2025-12-31")).days / 330.0)
            fcibl_closes.append(round(15.0 + frac * (97.89 - 15.0), 2))
    fcibl_closes[-1] = 88.10
    save_prices(
        "FCIBL",
        pd.DataFrame({"date": dates, "open": fcibl_closes, "high": fcibl_closes, "low": fcibl_closes, "close": fcibl_closes, "volume": [10_000] * len(dates)}),
        db_path,
    )

    # BML: unadjusted 10x reverse split jump in Feb 2026 (5.0 -> 80.0)
    bml_closes = [5.0 if d < pd.Timestamp("2026-02-02") else 80.0 for d in dates]
    save_prices(
        "BML",
        pd.DataFrame({"date": dates, "open": bml_closes, "high": bml_closes, "low": bml_closes, "close": bml_closes, "volume": [50_000] * len(dates)}),
        db_path,
    )

    # OGDC: 2025-12-31 = 100.0, 2026-01-01 = 105.0, 2026-12-01 = 102.0
    ogdc_closes = [100.0 if d < pd.Timestamp("2026-01-01") else (105.0 if d == pd.Timestamp("2026-01-01") else 102.0) for d in dates]
    save_prices(
        "OGDC",
        pd.DataFrame({"date": dates, "open": ogdc_closes, "high": ogdc_closes, "low": ogdc_closes, "close": ogdc_closes, "volume": [100_000] * len(dates)}),
        db_path,
    )

    # LUCK: 2025-12-31 = 200.0, 2026-12-01 = 190.0 (-5% YTD)
    luck_closes = [200.0 if d < pd.Timestamp("2026-01-01") else 190.0 for d in dates]
    save_prices(
        "LUCK",
        pd.DataFrame({"date": dates, "open": luck_closes, "high": luck_closes, "low": luck_closes, "close": luck_closes, "volume": [80_000] * len(dates)}),
        db_path,
    )

    save_market_snapshot(
        pd.DataFrame(
            [
                {"symbol": "FCIBL", "sector_name": "INV. BANKS", "price": 64.22, "change_pct": -10.01, "change_1y_pct": 347.21, "pe_ratio": 85.63, "market_cap": 4_000_000_000.0, "volume_avg_30d": 50_000.0, "traded_today": True},
                {"symbol": "BML", "sector_name": "COMMERCIAL BANKS", "price": 80.0, "change_pct": 0.0, "change_1y_pct": -39.14, "pe_ratio": 10.0, "market_cap": 60_000_000_000.0, "volume_avg_30d": 400_000.0, "traded_today": True},
                {"symbol": "OGDC", "sector_name": "ENERGY", "price": 102.0, "change_pct": 0.0, "change_1y_pct": 2.0, "pe_ratio": 5.0, "market_cap": 500_000_000_000.0, "volume_avg_30d": 1_000_000.0, "traded_today": True},
                {"symbol": "LUCK", "sector_name": "CEMENT", "price": 190.0, "change_pct": 0.0, "change_1y_pct": -5.0, "pe_ratio": 8.0, "market_cap": 300_000_000_000.0, "volume_avg_30d": 200_000.0, "traded_today": True},
            ]
        ),
        "2026-12-06T12:00:00+00:00",
        db_path,
    )

    save_index_prices(
        "KSE100",
        pd.DataFrame(
            [
                {"date": "2025-12-31", "close": 174_000.0, "volume": 100_000_000.0},
                {"date": "2026-01-01", "close": 176_000.0, "volume": 110_000_000.0},
                {"date": "2026-12-04", "close": 177_480.0, "volume": 120_000_000.0},
            ]
        ),
        db_path,
    )

    monkeypatch.setenv("PSX_DB_PATH", str(db_path))

    # Stock AI context should reconcile FCIBL to live price 64.22 (328.13% vs 15.0, NOT 487.33% vs 88.10)
    stock_ctx, _ = api_module._build_stock_ai_context("FCIBL", "YTD", None, None)
    assert stock_ctx["stale_history_reconciled_with_snapshot"] is True
    assert stock_ctx["prices_latest_date"] == "2026-12-01"
    assert stock_ctx["performance"]["latest_close"] == 64.22
    assert stock_ctx["performance"]["selected_range_return_pct"] == 328.13
    assert stock_ctx["performance"]["psx_screener_1y_return_pct"] == 347.21

    # OGDC YTD anchors to 2025-12-31 close (100.0 -> 102.0 = +2.0%, not 105.0 -> 102.0 = -2.86%)
    ogdc_ctx, _ = api_module._build_stock_ai_context("OGDC", "YTD", None, None)
    assert ogdc_ctx["performance"]["selected_range_return_pct"] == 2.0

    # Market AI context should include KSE100 benchmark (+2.0% YTD), exclude BML (+1500% jump) from clean stats
    mkt_ctx, _ = api_module._build_market_ai_context("YTD", None, None)
    kse100 = next(b for b in mkt_ctx["benchmark_indices"] if b["symbol"] == "KSE100")
    assert kse100["period_return_pct"] == 2.0
    assert mkt_ctx["breadth"]["unadjusted_corp_action_excluded_count"] == 1
    assert mkt_ctx["unadjusted_corporate_action_outliers"][0]["symbol"] == "BML"
    assert mkt_ctx["breadth"]["cap_weighted_return_pct"] < 2.0


def test_investment_picks_endpoint_ranks_clean_equities_and_filters_traps(tmp_path, monkeypatch):
    db_path = tmp_path / "market.sqlite3"
    initialize(db_path)

    universe = pd.DataFrame(
        [
            {"symbol": "POL", "name": "Pakistan Oilfields", "sector": "OIL & GAS EXPLORATION COMPANIES"},
            {"symbol": "MEBL", "name": "Meezan Bank", "sector": "COMMERCIAL BANKS"},
            {"symbol": "LUCK", "name": "Lucky Cement", "sector": "CEMENT"},
            {"symbol": "TRAPNC", "name": "Defaulter Corp", "sector": "TEXTILE SPINNING"},
            {"symbol": "SPLIT", "name": "Unadjusted Split Co", "sector": "CHEMICAL"},
            {"symbol": "RIGHTR", "name": "Sample (Right)", "sector": "CEMENT"},
            {"symbol": "TFC9", "name": "Sample Debt", "sector": "DEBT", "is_debt": 1},
        ]
    )
    save_universe(universe, db_path)

    dates = pd.date_range("2025-11-01", "2026-12-01", freq="B")
    # POL: steady compounder +28% over window, low drawdown
    pol_closes = [100.0 + 0.10 * i for i in range(len(dates))]
    # MEBL: strong +35% steady uptrend
    mebl_closes = [150.0 + 0.18 * i for i in range(len(dates))]
    # LUCK: flat/weak -8% trend
    luck_closes = [220.0 - 0.06 * i for i in range(len(dates))]
    # TRAPNC: NC badge should be excluded regardless of price action
    nc_closes = [10.0 + 0.05 * i for i in range(len(dates))]
    # SPLIT: >40% single-day jump should be excluded
    split_closes = [10.0 if i < len(dates) // 2 else 90.0 for i in range(len(dates))]

    for sym, closes in [
        ("POL", pol_closes),
        ("MEBL", mebl_closes),
        ("LUCK", luck_closes),
        ("TRAPNC", nc_closes),
        ("SPLIT", split_closes),
        ("RIGHTR", pol_closes),
    ]:
        save_prices(
            sym,
            pd.DataFrame(
                {
                    "date": dates,
                    "open": closes,
                    "high": [c * 1.01 for c in closes],
                    "low": [c * 0.99 for c in closes],
                    "close": closes,
                    "volume": [150_000.0] * len(dates),
                }
            ),
            db_path,
        )

    save_index_prices(
        "KSE100",
        pd.DataFrame(
            [
                {"date": "2025-12-01", "close": 100_000.0, "volume": 100_000_000.0},
                {"date": "2026-12-01", "close": 110_000.0, "volume": 110_000_000.0},
            ]
        ),
        db_path,
    )

    save_market_snapshot(
        pd.DataFrame(
            [
                {
                    "symbol": "POL",
                    "sector_name": "OIL & GAS EXPLORATION COMPANIES",
                    "listed_in": "ALLSHR,KSE100,KMI30,PSXDIV20",
                    "price": pol_closes[-1],
                    "change_pct": 1.1,
                    "market_cap": 180_000_000_000.0,
                    "volume_avg_30d": 400_000.0,
                    "pe_ratio": 5.5,
                    "dividend_yield": 12.0,
                    "free_float": 50_000_000.0,
                    "traded_today": True,
                },
                {
                    "symbol": "MEBL",
                    "sector_name": "COMMERCIAL BANKS",
                    "listed_in": "ALLSHR,KSE100,KSE30,KMI30",
                    "price": mebl_closes[-1],
                    "change_pct": 0.9,
                    "market_cap": 350_000_000_000.0,
                    "volume_avg_30d": 900_000.0,
                    "pe_ratio": 7.5,
                    "dividend_yield": 6.0,
                    "free_float": 120_000_000.0,
                    "traded_today": True,
                },
                {
                    "symbol": "LUCK",
                    "sector_name": "CEMENT",
                    "listed_in": "ALLSHR,KSE100",
                    "price": luck_closes[-1],
                    "change_pct": -0.5,
                    "market_cap": 200_000_000_000.0,
                    "volume_avg_30d": 300_000.0,
                    "pe_ratio": 24.0,
                    "dividend_yield": 0.0,
                    "free_float": 80_000_000.0,
                    "traded_today": True,
                },
                {
                    "symbol": "TRAPNC",
                    "sector_name": "TEXTILE SPINNING",
                    "listed_in": "ALLSHR",
                    "badge": "NC",
                    "price": nc_closes[-1],
                    "change_pct": 3.0,
                    "market_cap": 2_000_000_000.0,
                    "volume_avg_30d": 500_000.0,
                    "pe_ratio": 3.0,
                    "dividend_yield": 0.0,
                    "free_float": 20_000_000.0,
                    "traded_today": True,
                },
                {
                    "symbol": "SPLIT",
                    "sector_name": "CHEMICAL",
                    "listed_in": "ALLSHR",
                    "price": 90.0,
                    "change_pct": 0.0,
                    "market_cap": 15_000_000_000.0,
                    "volume_avg_30d": 200_000.0,
                    "pe_ratio": 4.0,
                    "dividend_yield": 5.0,
                    "free_float": 30_000_000.0,
                    "traded_today": True,
                },
                {
                    "symbol": "RIGHTR",
                    "sector_name": "CEMENT",
                    "listed_in": "",
                    "price": 50.0,
                    "change_pct": 0.0,
                    "market_cap": 1_000_000_000.0,
                    "volume_avg_30d": 100_000.0,
                    "traded_today": True,
                },
            ]
        ),
        "2026-12-01T10:00:00+00:00",
        db_path,
    )

    monkeypatch.setenv("PSX_DB_PATH", str(db_path))
    api_module._PICKS_CACHE.clear()
    client = TestClient(api_module.app)

    res = client.get("/api/picks?strategy=overall")
    assert res.status_code == 200
    body = res.json()
    assert body["empty"] is False
    ranked_symbols = [p["symbol"] for p in body["picks"]]
    assert set(ranked_symbols) == {"POL", "MEBL", "LUCK"}
    assert "TRAPNC" not in ranked_symbols
    assert "SPLIT" not in ranked_symbols
    assert "RIGHTR" not in ranked_symbols
    assert body["screen_summary"]["excluded_non_compliant"] == 1
    assert body["screen_summary"]["excluded_corp_action"] == 1
    assert body["benchmarks"]["KSE100"]["ret_1y_pct"] == 10.0

    # Weak downtrend LUCK with 0% dividend and 24x P/E must rank below POL & MEBL
    assert ranked_symbols[-1] == "LUCK"
    top_pick = body["picks"][0]
    assert top_pick["conviction_score"] > body["picks"][-1]["conviction_score"]
    assert len(top_pick["reasons"]) >= 1
    assert len(top_pick["cautions"]) >= 1

    # Shariah filter should keep POL and MEBL and filter out non-KMI LUCK
    shariah = client.get("/api/picks?strategy=income_value&shariah_only=true")
    assert shariah.status_code == 200
    shariah_picks = shariah.json()["picks"]
    assert {p["symbol"] for p in shariah_picks} == {"POL", "MEBL"}
    by_sym = {p["symbol"]: p for p in shariah_picks}
    assert by_sym["POL"]["value_income_score"] > by_sym["MEBL"]["value_income_score"]


def test_paper_and_live_trading_accounting_losses_and_validation(tmp_path: Path, monkeypatch) -> None:
    db_path = tmp_path / "trading_test.sqlite3"
    initialize(db_path)

    save_universe(
        pd.DataFrame(
            [
                {"symbol": "POL", "name": "Pakistan Oilfields", "sector": "OIL & GAS EXPLORATION", "is_etf": False, "is_debt": False, "is_gem": False},
                {"symbol": "ILP", "name": "Interloop Limited", "sector": "TEXTILE COMPOSITE", "is_etf": False, "is_debt": False, "is_gem": False},
            ]
        ),
        db_path,
    )
    save_prices(
        "POL",
        pd.DataFrame(
            [
                {"date": "2026-12-01", "open": 600.0, "high": 605.0, "low": 598.0, "close": 600.0, "volume": 100000},
                {"date": "2026-12-02", "open": 600.0, "high": 630.0, "low": 599.0, "close": 620.0, "volume": 120000},
                {"date": "2026-12-03", "open": 620.0, "high": 650.0, "low": 618.0, "close": 640.0, "volume": 130000},
            ]
        ),
        db_path,
    )
    save_prices(
        "ILP",
        pd.DataFrame(
            [
                {"date": "2026-12-01", "open": 100.0, "high": 101.0, "low": 99.0, "close": 100.0, "volume": 200000},
                {"date": "2026-12-02", "open": 100.0, "high": 100.0, "low": 90.0, "close": 90.0, "volume": 250000},
                {"date": "2026-12-03", "open": 90.0, "high": 92.0, "low": 88.0, "close": 90.0, "volume": 180000},
            ]
        ),
        db_path,
    )
    save_index_prices(
        "KSE100",
        pd.DataFrame(
            [
                {"date": "2026-12-01", "open": 100000.0, "high": 100500.0, "low": 99500.0, "close": 100000.0, "volume": 1000000},
                {"date": "2026-12-02", "open": 100000.0, "high": 101000.0, "low": 99800.0, "close": 100500.0, "volume": 1000000},
                {"date": "2026-12-03", "open": 100500.0, "high": 101500.0, "low": 100200.0, "close": 101000.0, "volume": 1000000},
            ]
        ),
        db_path,
    )
    save_market_snapshot(
        pd.DataFrame(
            [
                {"symbol": "POL", "sector_name": "OIL & GAS EXPLORATION", "price": 640.0, "change_pct": 3.23, "dividend_yield": 12.0, "pe_ratio": 5.5},
                {"symbol": "ILP", "sector_name": "TEXTILE COMPOSITE", "price": 90.0, "change_pct": 0.0, "dividend_yield": 4.0, "pe_ratio": 9.5},
            ]
        ),
        "2026-12-03T12:00:00+00:00",
        db_path,
    )

    monkeypatch.setenv("PSX_DB_PATH", str(db_path))
    client = TestClient(api_module.app)

    # Default paper & live books auto-created
    listed = client.get("/api/portfolios")
    assert listed.status_code == 200
    portfolios = listed.json()["portfolios"]
    assert len(portfolios) == 2
    paper = next(p for p in portfolios if p["mode"] == "paper")
    live = next(p for p in portfolios if p["mode"] == "live")

    # Quote lookup
    q = client.get("/api/trading/quote/pol")
    assert q.status_code == 200
    assert q.json()["price"] == 640.0

    # Paper mode rejects buy exceeding available cash
    over_buy = client.post(
        f"/api/portfolios/{paper['id']}/trades",
        json={"symbol": "POL", "trade_type": "BUY", "trade_date": "2026-12-01", "quantity": 1000, "price": 600.0},
    )
    assert over_buy.status_code == 400
    assert "Insufficient cash" in over_buy.json()["detail"]

    # Buy POL (100 @ 600, fee 100 -> basis 60,100) and ILP (500 @ 100, fee 100 -> basis 50,100)
    b1 = client.post(
        f"/api/portfolios/{paper['id']}/trades",
        json={"symbol": "POL", "trade_type": "BUY", "trade_date": "2026-12-01", "quantity": 100, "price": 600.0, "fees": 100.0, "notes": "core"},
    )
    assert b1.status_code == 201
    pol_buy_id = b1.json()["trade"]["id"]

    b2 = client.post(
        f"/api/portfolios/{paper['id']}/trades",
        json={"symbol": "ILP", "trade_type": "BUY", "trade_date": "2026-12-01", "quantity": 500, "price": 100.0, "fees": 100.0},
    )
    assert b2.status_code == 201

    # Reject selling more than held
    bad_sell = client.post(
        f"/api/portfolios/{paper['id']}/trades",
        json={"symbol": "ILP", "trade_type": "SELL", "trade_date": "2026-12-02", "quantity": 999, "price": 90.0},
    )
    assert bad_sell.status_code == 400

    # Sell 200 ILP at a LOSS (90.0, fee 50): cost removed = 200 * (50100/500) = 20,040; proceeds = 17,950 -> realized = -2,090
    s1 = client.post(
        f"/api/portfolios/{paper['id']}/trades",
        json={"symbol": "ILP", "trade_type": "SELL", "trade_date": "2026-12-02", "quantity": 200, "price": 90.0, "fees": 50.0, "notes": "cut partial"},
    )
    assert s1.status_code == 201

    # Sell 50 POL at a PROFIT (640.0, fee 50): cost removed = 50 * 601 = 30,050; proceeds = 31,950 -> realized = +1,900
    s2 = client.post(
        f"/api/portfolios/{paper['id']}/trades",
        json={"symbol": "POL", "trade_type": "SELL", "trade_date": "2026-12-03", "quantity": 50, "price": 640.0, "fees": 50.0},
    )
    assert s2.status_code == 201

    # Dividend on remaining 50 POL (10 PKR/sh gross = 500, WHT 75 -> net 425)
    div = client.post(
        f"/api/portfolios/{paper['id']}/trades",
        json={"symbol": "POL", "trade_type": "DIVIDEND", "trade_date": "2026-12-03", "quantity": 50, "price": 10.0, "tax": 75.0},
    )
    assert div.status_code == 201
    detail = div.json()

    assert detail["summary"]["realized_pnl"] == -190.0  # -2090 + 1900
    assert detail["summary"]["dividends_received"] == 425.0
    assert detail["summary"]["total_fees_paid"] == 300.0
    assert detail["summary"]["total_tax_paid"] == 75.0
    # Open positions: 50 POL (cost 30,050, mv 32,000, unrl +1,950), 300 ILP (cost 30,060, mv 27,000, unrl -3,060)
    assert detail["summary"]["unrealized_pnl"] == -1110.0
    # Net P&L = -1110 + (-190) + 425 = -875.0
    assert detail["summary"]["net_pnl"] == -875.0
    assert detail["summary"]["open_winners_count"] == 1
    assert detail["summary"]["open_losers_count"] == 1
    assert detail["risk_metrics"]["closed_trade_count"] == 2
    assert detail["risk_metrics"]["winning_trades"] == 1
    assert detail["risk_metrics"]["losing_trades"] == 1
    assert detail["risk_metrics"]["win_rate_pct"] == 50.0
    assert detail["risk_metrics"]["avg_win_pkr"] == 1900.0
    assert detail["risk_metrics"]["avg_loss_pkr"] == -2090.0
    assert detail["risk_metrics"]["max_drawdown_pct"] < 0
    assert detail["summary"]["kse100_return_pct"] == 1.0
    assert len(detail["equity_curve"]) == 3

    # Cannot delete POL buy because 50 POL were subsequently sold
    bad_del = client.delete(f"/api/portfolios/{paper['id']}/trades/{pol_buy_id}")
    assert bad_del.status_code == 400

    # Live tracker allows recording a real buy without pre-funding and flags negative cash
    live_buy = client.post(
        f"/api/portfolios/{live['id']}/trades",
        json={"symbol": "POL", "trade_type": "BUY", "trade_date": "2026-12-01", "quantity": 10, "price": 600.0, "fees": 9.0},
    )
    assert live_buy.status_code == 201
    assert live_buy.json()["summary"]["cash_negative"] is True
    assert live_buy.json()["summary"]["cash_balance"] == -6009.0

    # Cannot reset live portfolio
    bad_reset = client.post(f"/api/portfolios/{live['id']}/reset", json={"reseed_recommended": False})
    assert bad_reset.status_code == 400

    # Deposit fixes negative cash on live book
    dep = client.post(
        f"/api/portfolios/{live['id']}/trades",
        json={"trade_type": "DEPOSIT", "trade_date": "2026-12-01", "quantity": 1, "price": 10000.0},
    )
    assert dep.status_code == 201
    assert dep.json()["summary"]["cash_negative"] is False
    assert dep.json()["summary"]["cash_balance"] == 3991.0

    # Reset paper book to empty
    rst = client.post(f"/api/portfolios/{paper['id']}/reset", json={"reseed_recommended": False})
    assert rst.status_code == 200
    assert rst.json()["summary"]["trade_count"] == 0
    assert rst.json()["summary"]["cash_balance"] == 400000.0




