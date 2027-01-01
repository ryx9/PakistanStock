from datetime import date, timedelta
from pathlib import Path

import pandas as pd
from fastapi.testclient import TestClient

from pakistan_stock import api as api_module
from pakistan_stock.corporate_actions import create_corporate_action
from pakistan_stock.database import connect, initialize, save_market_snapshot
from pakistan_stock.fundamentals import save_financial_statement
from pakistan_stock.monitoring import add_announcement
from pakistan_stock.rankings import compute_investment_picks, compute_sector_rotation
from pakistan_stock.red_flags import update_red_flag_rule


def _seed_psx_board(db_path: Path) -> None:
    initialize(db_path)
    start = date(2026, 8, 1)
    days = [start + timedelta(days=i) for i in range(95) if (start + timedelta(days=i)).weekday() < 5]

    stocks = [
        ("POL", "Pakistan Oilfields Ltd", "OIL & GAS EXPLORATION COMPANIES", 600.0, 0.0025, 6.2, 11.5),
        ("SPLITCO", "Split Compounder Ltd", "CEMENT", 200.0, 0.002, 8.5, 6.0),
        ("BADCO", "Operator Trap Ltd", "TEXTILE COMPOSITE", 40.0, 0.001, 14.0, 0.0),
        ("MEBL", "Meezan Bank Ltd", "COMMERCIAL BANKS", 220.0, 0.0018, 4.8, 10.2),
    ]

    with connect(db_path) as conn:
        for sym, name, sec, _, _, _, _ in stocks:
            conn.execute(
                "INSERT INTO instruments(symbol, name, sector, is_debt) VALUES (?, ?, ?, 0)",
                (sym, name, sec),
            )
        # Benchmark KSE100
        k_val = 100000.0
        for d in days:
            k_val *= 1.001
            conn.execute(
                "INSERT INTO index_prices(symbol, date, open, high, low, close, volume) VALUES (?, ?, ?, ?, ?, ?, ?)",
                ("KSE100", d.isoformat(), k_val, k_val * 1.005, k_val * 0.995, k_val, 100000000),
            )

        # Price histories
        split_idx = len(days) // 2
        split_ex_date = days[split_idx].isoformat()
        for sym, _, _, p0, drift, _, _ in stocks:
            p = p0
            for idx, d in enumerate(days):
                if sym == "SPLITCO" and idx == split_idx:
                    # True 10-for-1 forward split: raw price drops 90% on ex-date
                    p = p / 10.0
                elif sym == "BADCO" and idx >= len(days) - 5:
                    # Repeated PSX upper-lock jumps (+9.8% each day)
                    p = p * 1.098
                else:
                    p = p * (1.0 + drift)
                conn.execute(
                    "INSERT INTO prices(symbol, date, open, high, low, close, volume) VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (sym, d.isoformat(), p * 0.995, p * 1.01, p * 0.99, p, 150000),
                )

    # Approve SPLITCO's 10-for-1 split so adjusted series stays smooth and is NOT dropped!
    create_corporate_action(
        symbol="SPLITCO",
        action_type="SPLIT",
        ex_date=split_ex_date,
        ratio_from=1.0,
        ratio_to=10.0,
        source="psx_dps",
        status="approved",
        db_path=db_path,
    )

    # Add snapshot rows using final prices
    with connect(db_path) as conn:
        snap_rows = []
        for sym, name, sec, _, _, pe, dy in stocks:
            last_close = float(
                conn.execute("SELECT close FROM prices WHERE symbol=? ORDER BY date DESC LIMIT 1", (sym,)).fetchone()[0]
            )
            snap_rows.append(
                {
                    "symbol": sym,
                    "name": name,
                    "sector_name": sec,
                    "price": last_close,
                    "change_pct": 0.5,
                    "market_cap": 50_000_000_000.0,
                    "volume_avg_30d": 150_000.0,
                    "pe_ratio": pe,
                    "dividend_yield": dy,
                    "free_float": 50_000_000.0,
                    "listed_in": "KSE100,KMI30",
                    "badge": "",
                }
            )
    save_market_snapshot(pd.DataFrame(snap_rows), observed_at=f"{days[-1].isoformat()}T15:30:00+05:00", db_path=db_path)

    # Save strong fundamentals for POL (high ROE + strong cash conversion)
    save_financial_statement(
        symbol="POL",
        period="FY26",
        period_type="annual",
        period_end_date="2026-06-30",
        published_date="2026-09-01",
        sales=65_000_000_000,
        net_profit=30_000_000_000,
        eps=105.0,
        operating_cash_flow=28_500_000_000,
        total_debt=0.0,
        equity=85_000_000_000,
        shares_outstanding=283_855_104,
        source="psx_filing",
        db_path=db_path,
    )

    # Add PSX Reg 5.6.4 insider buy for POL
    add_announcement(
        symbol="POL",
        title="Disclosure of Interest under PSX Reg 5.6.4 - Director purchased 5,000 shares",
        published_date=days[-2].isoformat(),
        source="psx_dps",
        db_path=db_path,
    )


def test_psx_rules_split_survival_red_flag_gating_and_setups(tmp_path: Path, monkeypatch) -> None:
    db_path = tmp_path / "psx_rules.sqlite3"
    _seed_psx_board(db_path)

    # Set repeated_upper_locks to exclude so BADCO is gated out
    update_red_flag_rule("repeated_upper_locks", threshold=3, action="exclude", db_path=db_path)

    res = compute_investment_picks(db_path=db_path, strategy="overall")
    assert res["empty"] is False
    syms = [p["symbol"] for p in res["picks"]]

    # SPLITCO survived because approved 10-for-1 split was backward-adjusted!
    assert "SPLITCO" in syms
    split_pick = next(p for p in res["picks"] if p["symbol"] == "SPLITCO")
    assert split_pick["is_split_adjusted"] is True

    # BADCO excluded due to repeated upper-lock operator-pump red flag
    assert "BADCO" not in syms
    assert res["screen_summary"]["excluded_red_flags"] == 1

    # POL has fundamental quality, cash conversion, and computed entry setup levels
    pol = next(p for p in res["picks"] if p["symbol"] == "POL")
    assert pol["fundamental_quality_score"] is not None and pol["fundamental_quality_score"] > 70.0
    assert pol["cash_conversion_pct"] is not None and pol["cash_conversion_pct"] > 90.0
    assert pol["entry_setup"] in {
        "Pullback to Support",
        "Base Breakout",
        "Value Rebound",
        "Constructive",
        "Extended / Wait",
        "Weak / Below Trend",
    }
    assert pol["stop_loss_ref"] is not None and pol["stop_loss_ref"] < pol["price"]
    assert pol["target_ref"] is not None and pol["target_ref"] > pol["price"]
    assert pol["reward_to_risk"] is not None and pol["reward_to_risk"] > 0

    # Sector rotation endpoint works and returns quadrants
    monkeypatch.setattr(api_module, "_db_path", lambda: db_path)
    client = TestClient(api_module.app)
    rot = client.get("/api/sector-rotation")
    assert rot.status_code == 200
    body = rot.json()
    assert body["empty"] is False
    assert len(body["sectors"]) >= 3
    assert all(s["quadrant"] in {"Leading", "Improving", "Weakening", "Lagging"} for s in body["sectors"])
