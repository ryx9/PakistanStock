import json
from datetime import date, timedelta
from pathlib import Path

import pandas as pd
from fastapi.testclient import TestClient

from pakistan_stock import api as api_module
from pakistan_stock import llm as llm_module
from pakistan_stock.agent import execute_psx_tool, run_psx_agent
from pakistan_stock.database import connect, create_portfolio, initialize, save_market_snapshot
from pakistan_stock.news import add_manual_news_item
from pakistan_stock.trading import validate_and_create_trade


def _seed_agent_db(db_path: Path) -> int:
    initialize(db_path)
    start = date(2026, 9, 1)
    days = [start + timedelta(days=i) for i in range(60) if (start + timedelta(days=i)).weekday() < 5]
    with connect(db_path) as conn:
        conn.execute(
            "INSERT INTO instruments(symbol, name, sector, is_debt) VALUES (?, ?, ?, 0)",
            ("POL", "Pakistan Oilfields Ltd", "OIL & GAS EXPLORATION COMPANIES"),
        )
        p = 650.0
        for d in days:
            p *= 1.0015
            conn.execute(
                "INSERT INTO prices(symbol, date, open, high, low, close, volume) VALUES (?, ?, ?, ?, ?, ?, ?)",
                ("POL", d.isoformat(), p * 0.995, p * 1.01, p * 0.99, p, 140000),
            )
    save_market_snapshot(
        pd.DataFrame(
            [
                {
                    "symbol": "POL",
                    "name": "Pakistan Oilfields Ltd",
                    "sector_name": "OIL & GAS EXPLORATION COMPANIES",
                    "price": round(p, 2),
                    "change_pct": 1.1,
                    "market_cap": 200_000_000_000.0,
                    "volume_avg_30d": 140_000.0,
                    "pe_ratio": 5.9,
                    "dividend_yield": 12.8,
                    "free_float": 130_000_000.0,
                    "listed_in": "KSE100,KSE30",
                    "badge": "",
                }
            ]
        ),
        observed_at=f"{days[-1].isoformat()}T15:30:00+05:00",
        db_path=db_path,
    )
    book = create_portfolio(name="Paper 4L", mode="paper", initial_cash=400_000.0, db_path=db_path)
    validate_and_create_trade(
        book["id"], symbol="POL", trade_type="BUY", trade_date=days[-1].isoformat(), quantity=100, price=700.0, db_path=db_path
    )
    add_manual_news_item(title="POL reports higher Tal block production", symbols=["POL"], db_path=db_path)
    return int(book["id"])


class _FakeResp:
    def __init__(self, status_code: int, payload: dict):
        self.status_code = status_code
        self._payload = payload
        self.ok = 200 <= status_code < 300
        self.reason = "OK" if self.ok else "ERR"

    def json(self):
        return self._payload


def test_agent_executes_psx_tools_and_returns_trace(tmp_path: Path, monkeypatch) -> None:
    db_path = tmp_path / "agent.sqlite3"
    pid = _seed_agent_db(db_path)

    # Direct tool checks
    dd = execute_psx_tool("get_stock_deep_dive", {"symbol": "POL"}, db_path=db_path)
    assert dd["symbol"] == "POL"
    assert len(dd["recent_news"]) == 1

    port = execute_psx_tool("get_portfolio_summary", {}, db_path=db_path)
    assert len(port["portfolios"]) == 1
    assert port["portfolios"][0]["positions"][0]["symbol"] == "POL"

    risk = execute_psx_tool(
        "check_trade_risk",
        {"portfolio_id": pid, "symbol": "POL", "quantity": 100, "price": 700.0, "stop_price": 650.0},
        db_path=db_path,
    )
    assert risk["blocked"] is False
    assert risk["projected_stock_weight_pct"] > 0

    # Mock Groq multi-turn tool call loop (Round 1 asks for 2 tools -> Round 2 gives final answer)
    monkeypatch.setenv("GROQ_KEY_1", "gsk_test_agent_key")
    monkeypatch.setattr(llm_module.GroqAnalyzer, "list_chat_models", lambda self, force_refresh=False: ["openai/gpt-oss-20b"])

    calls: list[dict] = []

    def fake_post(url, headers=None, json=None, timeout=None):
        calls.append(json)
        if len(calls) == 1:
            return _FakeResp(
                200,
                {
                    "model": "openai/gpt-oss-20b",
                    "usage": {"prompt_tokens": 200, "completion_tokens": 40},
                    "choices": [
                        {
                            "message": {
                                "role": "assistant",
                                "content": "",
                                "tool_calls": [
                                    {
                                        "id": "call_1",
                                        "type": "function",
                                        "function": {"name": "get_stock_deep_dive", "arguments": '{"symbol":"POL"}'},
                                    },
                                    {
                                        "id": "call_2",
                                        "type": "function",
                                        "function": {"name": "get_portfolio_summary", "arguments": "{}"},
                                    },
                                ],
                            }
                        }
                    ],
                },
            )
        return _FakeResp(
            200,
            {
                "model": "openai/gpt-oss-20b",
                "usage": {"prompt_tokens": 450, "completion_tokens": 110},
                "choices": [
                    {
                        "message": {
                            "role": "assistant",
                            "content": "## POL Brief\nPOL trades at 5.9x P/E with 12.8% dividend yield and 100 shares held.",
                        }
                    }
                ],
            },
        )

    monkeypatch.setattr(llm_module.requests, "post", fake_post)

    res = run_psx_agent(
        messages=[{"role": "user", "content": "Review my POL position and recent news."}],
        context_data={"scope": "market"},
        context_label="Market",
        db_path=db_path,
    )
    assert len(calls) == 2
    assert "POL" in res["answer"]
    assert len(res["tool_trace"]) == 2
    assert [t["tool"] for t in res["tool_trace"]] == ["get_stock_deep_dive", "get_portfolio_summary"]
    assert res["usage"]["total_tokens"] == 800

    # Verify API route surfaces tool_trace
    monkeypatch.setattr(api_module, "_db_path", lambda: db_path)
    calls.clear()
    client = TestClient(api_module.app)
    api_res = client.post(
        "/api/ai/analyze",
        json={"scope": "market", "messages": [{"role": "user", "content": "Check POL"}]},
    )
    assert api_res.status_code == 200
    body = api_res.json()
    assert len(body["tool_trace"]) == 2
    assert "POL" in body["answer"]
