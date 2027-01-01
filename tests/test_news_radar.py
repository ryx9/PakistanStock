from pathlib import Path

import pandas as pd
from fastapi.testclient import TestClient

from pakistan_stock import api as api_module
from pakistan_stock.database import connect, create_portfolio, initialize, save_market_snapshot
from pakistan_stock.news import (
    _save_news_items,
    add_manual_news_item,
    build_worth_noticing_radar,
    list_news,
    parse_rss_xml,
    tag_news_item,
)
from pakistan_stock.trading import validate_and_create_trade

SAMPLE_RSS = b"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Pakistan Markets</title>
    <item>
      <title>SBP cuts policy rate by 100 bps as inflation cools; Lucky Cement and Meezan Bank in focus</title>
      <link>https://www.brecorder.com/news/1001/sbp-cuts-policy-rate</link>
      <description>State Bank of Pakistan lowered interest rates while POL and OGDC rallied on higher Brent oil.</description>
      <pubDate>Fri, 01 Jan 2027 07:30:00 +0500</pubDate>
    </item>
    <item>
      <title>Fauji Fertilizer announces Rs 10 per share interim cash dividend</title>
      <link>https://www.dawn.com/news/2002/ffc-dividend</link>
      <description>Strong urea offtake lifted quarterly earnings and cash payout.</description>
      <pubDate>Thu, 31 Dec 26 18:10:00 +0500</pubDate>
    </item>
    <item>
      <title>Celebrity chef opens new cafe in Paris</title>
      <link>https://example.com/news/offtopic</link>
      <description>A lifestyle story unrelated to markets.</description>
      <pubDate>Thu, 31 Dec 2026 12:00:00 +0000</pubDate>
    </item>
  </channel>
</rss>
"""


def test_rss_parsing_entity_tagging_and_radar(tmp_path: Path, monkeypatch) -> None:
    db_path = tmp_path / "news.sqlite3"
    initialize(db_path)
    with connect(db_path) as conn:
        for sym, name, sec in [
            ("POL", "Pakistan Oilfields Ltd", "OIL & GAS EXPLORATION COMPANIES"),
            ("OGDC", "Oil & Gas Development Co", "OIL & GAS EXPLORATION COMPANIES"),
            ("LUCK", "Lucky Cement Ltd", "CEMENT"),
            ("MEBL", "Meezan Bank Ltd", "COMMERCIAL BANKS"),
            ("FFC", "Fauji Fertilizer Co", "FERTILIZER"),
        ]:
            conn.execute(
                "INSERT INTO instruments(symbol, name, sector, is_debt) VALUES (?, ?, ?, 0)",
                (sym, name, sec),
            )
            conn.execute(
                "INSERT INTO prices(symbol, date, open, high, low, close, volume) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (sym, "2026-12-31", 100.0, 102.0, 99.0, 100.0, 100000),
            )

    # Hold POL in portfolio so POL news & tape anomalies get prioritized
    p = create_portfolio(name="Core", mode="paper", initial_cash=100_000, db_path=db_path)
    validate_and_create_trade(
        p["id"], symbol="POL", trade_type="BUY", trade_date="2026-12-31", quantity=100, price=100.0, db_path=db_path
    )

    # Snapshot with POL volume spike (3x) and OGDC near PSX upper lock (+9.8%)
    save_market_snapshot(
        pd.DataFrame(
            [
                {"symbol": "POL", "name": "Pakistan Oilfields", "sector_name": "OIL & GAS EXPLORATION COMPANIES", "price": 105.0, "change_pct": 4.2, "volume": 350_000, "volume_avg_30d": 100_000, "market_cap": 50_000_000_000, "badge": ""},
                {"symbol": "OGDC", "name": "OGDC", "sector_name": "OIL & GAS EXPLORATION COMPANIES", "price": 210.0, "change_pct": 9.8, "volume": 500_000, "volume_avg_30d": 400_000, "market_cap": 90_000_000_000, "badge": ""},
            ]
        ),
        observed_at="2026-12-31T15:30:00+05:00",
        db_path=db_path,
    )

    lookup = {"POL": "Pakistan Oilfields", "OGDC": "OGDC", "LUCK": "Lucky Cement", "MEBL": "Meezan Bank", "FFC": "Fauji Fertilizer"}
    parsed = parse_rss_xml(SAMPLE_RSS, source_key="brecorder_markets", source_label="Business Recorder", symbol_lookup=lookup)
    assert len(parsed) == 3

    sbp_item = parsed[0]
    assert set(["LUCK", "MEBL", "POL", "OGDC"]).issubset(set(sbp_item["matched_symbols"]))
    assert sbp_item["impact"] == "high"
    assert "COMMERCIAL BANKS" in sbp_item["matched_sectors"]

    ffc_item = parsed[1]
    assert "FFC" in ffc_item["matched_symbols"]
    assert ffc_item["category"] == "dividend"

    offtopic = parsed[2]
    assert offtopic["impact"] == "low"

    inserted = _save_news_items(parsed, db_path)
    assert inserted == 3
    # Deduped on re-save
    assert _save_news_items(parsed, db_path) == 0

    # Relevant-only list drops low-impact off-topic item and marks POL as touches_portfolio
    listed = list_news(db_path=db_path, relevant_only=True)
    assert listed["count"] == 2
    assert listed["items"][0]["touches_portfolio"] is True

    # Manual add works
    manual = add_manual_news_item(title="POL discovers new gas well in Tal block", symbols=["POL"], db_path=db_path)
    assert "POL" in manual["matched_symbols"]

    # Radar API returns tape anomalies (volume spike + circuit lock) + news
    monkeypatch.setattr(api_module, "_db_path", lambda: db_path)
    client = TestClient(api_module.app)
    r_radar = client.get("/api/radar?refresh_news=false")
    assert r_radar.status_code == 200
    body = r_radar.json()
    kinds = {n["kind"] for n in body["notices"]}
    assert "volume_spike" in kinds
    assert "circuit_lock" in kinds
    assert len(body["news"]) >= 2

    # Symbol filter works on /api/news
    r_pol = client.get("/api/news?symbol=POL")
    assert r_pol.status_code == 200
    assert all("POL" in it["matched_symbols"] for it in r_pol.json()["items"])

    # Sanity check ambiguous English word doesn't tag as ticker
    tag = tag_news_item("Oil prices rise on ALL markets", symbol_lookup={"ALL": "Fake", "OIL": "Fake"})
    assert tag["matched_symbols"] == []
