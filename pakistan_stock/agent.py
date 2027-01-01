from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from pakistan_stock.context import compute_dividend_calendar, compute_valuation_context, list_macro_series
from pakistan_stock.corporate_actions import list_corporate_actions
from pakistan_stock.database import DEFAULT_DB_PATH
from pakistan_stock.fundamentals import compute_fundamental_metrics
from pakistan_stock.llm import GroqAnalyzer
from pakistan_stock.monitoring import (
    evaluate_pre_trade_risk,
    list_announcements,
    list_stock_notes,
    list_theses,
)
from pakistan_stock.news import build_worth_noticing_radar, list_news
from pakistan_stock.rankings import compute_investment_picks, compute_sector_rotation
from pakistan_stock.red_flags import evaluate_red_flags
from pakistan_stock.tax import compute_tax_report
from pakistan_stock.trading import get_portfolio_detail, get_symbol_quote, list_portfolios_summary

AGENT_SYSTEM_PROMPT = (
    "You are an expert, quantitative Pakistan Stock Exchange (PSX) research agent connected to the user's live local SQLite database. "
    "Use your tools to inspect real PSX prices, rankings, entry setups, fundamentals, red flags, portfolios, news, filings, macro data, and risk rules BEFORE answering. "
    "NEVER invent numbers, prices, EPS, or news — cite only values returned by tools or context. If data is missing, state it is missing. "
    "Always express currency in PKR / Rs. (never ₹). "
    "Apply PSX market rules strictly: "
    "(1) Check PSX Reg 19.3 circuit-breaker/upper-lock & low free-float manipulation risks and Reg 5.11.1 Non-Compliant exclusions. "
    "(2) Respect T+1 settlement for dividends/ex-dates and liquidity exit days. "
    "(3) Distinguish Commercial Banks/Insurance from non-financials (do not penalize banks on OCF or Debt/Equity; for E&P/Power/OMCs, always check cash conversion OCF/Net Profit for Pakistan circular-debt risk). "
    "(4) Judge valuation relative to sector peers (banks trade at 3-5x P/E vs higher multiples in Pharma/Tech/Cement). "
    "(5) Distinguish great companies from good entries: check RSI, entry_setup (Pullback to Support, Base Breakout, Extended / Wait), entry zone, swing-low/ATR stop reference, and reward-to-risk before suggesting deployment. "
    "(6) Factor in Pakistan macro drivers (SBP policy rate, CPI, USD/PKR, Brent oil, IMF/FBR, circular debt) and the user's actual portfolio concentration/cash when asked about deploying capital. "
    "Format responses cleanly and concisely: tight bullets, crisp markdown tables for comparisons, clear risks/caveats, zero fluff."
)

PSX_AGENT_TOOLS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "get_stock_deep_dive",
            "description": "Fetch full local PSX dossier for one ticker: latest quote, fundamentals (ROE, cash conversion, leverage), valuation vs sector & own history, red flags with evidence, recent announcements, corporate actions, and the user's saved notes & trade thesis.",
            "parameters": {
                "type": "object",
                "properties": {
                    "symbol": {"type": "string", "description": "PSX ticker symbol, e.g. POL, MEBL, FFC, OGDC, LUCK"}
                },
                "required": ["symbol"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_top_picks",
            "description": "Run the deterministic PSX multi-factor ranking engine (with split-adjusted series, red-flag gating, sector-relative valuation, and entry setups/stops/R:R).",
            "parameters": {
                "type": "object",
                "properties": {
                    "strategy": {
                        "type": "string",
                        "enum": ["overall", "compounders", "income_value", "momentum", "bluechip"],
                        "description": "Ranking strategy profile",
                    },
                    "shariah_only": {"type": "boolean"},
                    "kse100_only": {"type": "boolean"},
                    "exclude_overbought": {"type": "boolean"},
                    "sector": {"type": "string", "description": "Optional exact PSX sector name"},
                    "limit": {"type": "integer", "description": "Max picks to return (default 8, max 15)"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_sector_rotation_and_macro",
            "description": "Get RRG-style PSX sector rotation quadrants (Leading, Improving, Weakening, Lagging) vs KSE-100 plus stored Pakistan macro series (SBP policy rate, CPI, USD/PKR, Brent oil, FIPI flows).",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_portfolio_summary",
            "description": "Inspect the user's Paper and Actual (Live) PSX portfolios: cash balance, total equity, net/unrealized/realized P&L, current holdings with weights, and sector allocation.",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "check_trade_risk",
            "description": "Run the deterministic pre-trade risk & position-sizing check for a candidate BUY order (stock weight %, sector weight %, days to exit from 30D volume, stop-distance risk %, suggested max shares).",
            "parameters": {
                "type": "object",
                "properties": {
                    "portfolio_id": {"type": "integer", "description": "Portfolio ID (default 1)"},
                    "symbol": {"type": "string"},
                    "quantity": {"type": "number"},
                    "price": {"type": "number"},
                    "stop_price": {"type": "number", "description": "Optional stop-loss price in PKR"},
                },
                "required": ["symbol", "quantity", "price"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_news_and_radar",
            "description": "Fetch stored Pakistani financial news (Business Recorder, Dawn, Express Tribune) tagged by PSX symbol/sector AND the 'Worth Noticing' market radar (volume spikes, circuit locks, actionable setups, pending corporate actions, filings).",
            "parameters": {
                "type": "object",
                "properties": {
                    "symbol": {"type": "string", "description": "Optional ticker filter"},
                    "category": {"type": "string", "description": "Optional category: macro, market, earnings, dividend, regulatory, sector"},
                    "holdings_only": {"type": "boolean"},
                    "limit": {"type": "integer", "description": "Max news items (default 10)"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "screen_market",
            "description": "Screen qualified PSX equities dynamically by max P/E, min dividend yield, min 3M return, max RSI, entry setup, sector, KSE-100, or Shariah status.",
            "parameters": {
                "type": "object",
                "properties": {
                    "sector": {"type": "string"},
                    "max_pe": {"type": "number"},
                    "min_div_yield": {"type": "number"},
                    "min_ret_3m": {"type": "number"},
                    "max_rsi": {"type": "number"},
                    "entry_setup": {"type": "string", "description": "Optional setup filter e.g. 'Pullback to Support', 'Base Breakout', 'Value Rebound'"},
                    "kse100_only": {"type": "boolean"},
                    "shariah_only": {"type": "boolean"},
                    "limit": {"type": "integer"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_dividends_and_tax",
            "description": "Inspect upcoming expected dividend calendar (after WHT) and FBR/NCCPL yearly capital gains tax summary for a portfolio.",
            "parameters": {
                "type": "object",
                "properties": {
                    "portfolio_id": {"type": "integer", "description": "Portfolio ID (default 1)"},
                    "filer": {"type": "boolean", "description": "ATL Filer status (default true)"},
                },
            },
        },
    },
]


def execute_psx_tool(name: str, args: dict[str, Any], *, db_path: str | Path = DEFAULT_DB_PATH) -> dict[str, Any]:
    """Execute one read-only deterministic PSX tool against local SQLite."""
    if name == "get_stock_deep_dive":
        sym = str(args.get("symbol") or "").strip().upper()
        if not sym:
            return {"error": "symbol is required"}
        quote = None
        try:
            quote = get_symbol_quote(sym, db_path=db_path)
        except Exception as exc:
            quote = {"error": str(exc)}
        fundamentals = compute_fundamental_metrics(sym, db_path=db_path)
        valuation = compute_valuation_context(sym, db_path=db_path)
        red_flags = evaluate_red_flags(sym, db_path=db_path)
        anns = list_announcements(symbol=sym, limit=6, db_path=db_path)
        cas = list_corporate_actions(symbol=sym, db_path=db_path)[:6]
        notes = list_stock_notes(symbol=sym, db_path=db_path)[:5]
        theses = [t for t in list_theses(db_path=db_path) if str(t.get("symbol") or "").upper() == sym][:3]
        news = list_news(db_path=db_path, symbol=sym, relevant_only=False, limit=5)["items"]
        return {
            "symbol": sym,
            "quote": quote,
            "valuation": valuation,
            "fundamentals": {
                "has_data": fundamentals.get("has_data"),
                "is_financial_firm": fundamentals.get("is_financial_firm"),
                "metrics": fundamentals.get("metrics"),
                "versions_count": fundamentals.get("versions_count"),
            },
            "red_flags": {
                "excluded": red_flags.get("excluded"),
                "flag_count": red_flags.get("flag_count"),
                "flags": red_flags.get("flags", [])[:5],
            },
            "corporate_actions": [
                {"ex_date": c["ex_date"], "type": c["action_type"], "status": c["status"], "dps": c.get("dividend_per_share")}
                for c in cas
            ],
            "recent_announcements": [
                {"date": a["published_date"], "category": a["category"], "title": a["title"]} for a in anns
            ],
            "user_notes": [{"title": n["title"], "content": n["content"][:220]} for n in notes],
            "user_theses": [
                {"reason": t["reason"], "target": t.get("target_price"), "stop": t.get("stop_loss_price"), "needs_review": t.get("needs_review")}
                for t in theses
            ],
            "recent_news": [{"date": n["published_at"][:10], "source": n["source_label"], "title": n["title"]} for n in news],
        }

    if name == "get_top_picks":
        limit = max(1, min(15, int(args.get("limit") or 8)))
        res = compute_investment_picks(
            db_path=db_path,
            strategy=str(args.get("strategy") or "overall"),
            sector=str(args.get("sector") or ""),
            shariah_only=bool(args.get("shariah_only", False)),
            kse100_only=bool(args.get("kse100_only", False)),
            exclude_overbought=bool(args.get("exclude_overbought", False)),
        )
        compact_picks = [
            {
                "rank": p["rank"],
                "symbol": p["symbol"],
                "sector": p["sector_name"],
                "score": p["conviction_score"],
                "verdict": p["verdict"],
                "price": p["price"],
                "ret_3m": p["ret_3m_pct"],
                "ret_1y": p["ret_1y_pct"],
                "alpha_1y": p["alpha_1y_pct"],
                "pe": p["pe_ratio"],
                "div_y": p["dividend_yield"],
                "max_dd": p["max_drawdown_1y_pct"],
                "rsi": p["rsi_14"],
                "setup": p.get("entry_setup"),
                "entry_zone": [p.get("entry_zone_low"), p.get("entry_zone_high")],
                "stop_ref": p.get("stop_loss_ref"),
                "target_ref": p.get("target_ref"),
                "rr": p.get("reward_to_risk"),
                "roe": p.get("roe_pct"),
                "cash_conv": p.get("cash_conversion_pct"),
                "red_flags": [rf["label"] for rf in (p.get("red_flags") or [])],
            }
            for p in (res.get("picks") or [])[:limit]
        ]
        return {
            "strategy": res.get("strategy"),
            "as_of_date": res.get("as_of_date"),
            "kse100": (res.get("benchmarks") or {}).get("KSE100"),
            "screen_summary": res.get("screen_summary"),
            "picks": compact_picks,
        }

    if name == "get_sector_rotation_and_macro":
        rot = compute_sector_rotation(db_path=db_path)
        macro = list_macro_series(db_path=db_path)
        return {
            "as_of_date": rot.get("as_of_date"),
            "benchmark_kse100": rot.get("benchmark_kse100"),
            "macro_direction": rot.get("macro_direction"),
            "macro_latest": {
                k: {"value": v.get("value"), "date": v.get("period_date"), "source": v.get("source")}
                for k, v in (macro.get("latest") or {}).items()
                if v
            },
            "sectors": (rot.get("sectors") or [])[:16],
        }

    if name == "get_portfolio_summary":
        summaries = list_portfolios_summary(db_path=db_path)
        out = []
        for s in summaries:
            det = get_portfolio_detail(s["id"], db_path=db_path)
            if not det:
                continue
            out.append(
                {
                    "id": s["id"],
                    "name": s["name"],
                    "mode": s["mode"],
                    "summary": {
                        "total_equity": det["summary"].get("total_equity"),
                        "cash_balance": det["summary"].get("cash_balance"),
                        "net_pnl": det["summary"].get("net_pnl"),
                        "net_pnl_pct": det["summary"].get("net_pnl_pct"),
                        "max_drawdown_pct": det["summary"].get("max_drawdown_pct"),
                        "alpha_vs_kse100_pct": det["summary"].get("alpha_vs_kse100_pct"),
                    },
                    "positions": [
                        {
                            "symbol": pos.get("symbol"),
                            "qty": pos.get("quantity"),
                            "avg_cost": pos.get("avg_cost"),
                            "price": pos.get("current_price"),
                            "unrealized_pnl": pos.get("unrealized_pnl"),
                            "unrealized_pct": pos.get("unrealized_pnl_pct"),
                            "weight_pct": pos.get("weight_pct"),
                        }
                        for pos in (det.get("positions") or [])
                    ],
                    "sector_allocation": det.get("sector_allocation") or [],
                }
            )
        return {"portfolios": out}

    if name == "check_trade_risk":
        pid = int(args.get("portfolio_id") or 1)
        sym = str(args.get("symbol") or "").strip().upper()
        qty = float(args.get("quantity") or 0)
        price = float(args.get("price") or 0)
        stop = float(args["stop_price"]) if args.get("stop_price") is not None else None
        return evaluate_pre_trade_risk(pid, symbol=sym, quantity=qty, price=price, stop_price=stop, db_path=db_path)

    if name == "get_news_and_radar":
        limit = max(1, min(20, int(args.get("limit") or 10)))
        news_res = list_news(
            db_path=db_path,
            symbol=args.get("symbol"),
            category=args.get("category"),
            holdings_only=bool(args.get("holdings_only", False)),
            relevant_only=True,
            limit=limit,
        )
        radar = build_worth_noticing_radar(db_path=db_path, auto_refresh_news=False)
        return {
            "held_symbols": radar.get("held_symbols"),
            "watched_symbols": radar.get("watched_symbols"),
            "notices": (radar.get("notices") or [])[:12],
            "news": [
                {
                    "date": it["published_at"][:10],
                    "source": it["source_label"],
                    "category": it["category"],
                    "impact": it["impact"],
                    "symbols": it["matched_symbols"],
                    "title": it["title"],
                    "touches_portfolio": it["touches_portfolio"],
                }
                for it in news_res["items"]
            ],
        }

    if name == "screen_market":
        limit = max(1, min(15, int(args.get("limit") or 10)))
        res = compute_investment_picks(
            db_path=db_path,
            strategy="overall",
            sector=str(args.get("sector") or ""),
            shariah_only=bool(args.get("shariah_only", False)),
            kse100_only=bool(args.get("kse100_only", False)),
        )
        matches = []
        max_pe = args.get("max_pe")
        min_dy = args.get("min_div_yield")
        min_r3 = args.get("min_ret_3m")
        max_rsi = args.get("max_rsi")
        setup_f = str(args.get("entry_setup") or "").strip().lower()
        for p in res.get("picks") or []:
            if max_pe is not None and (p["pe_ratio"] is None or p["pe_ratio"] <= 0 or p["pe_ratio"] > float(max_pe)):
                continue
            if min_dy is not None and (p["dividend_yield"] is None or p["dividend_yield"] < float(min_dy)):
                continue
            if min_r3 is not None and (p["ret_3m_pct"] is None or p["ret_3m_pct"] < float(min_r3)):
                continue
            if max_rsi is not None and (p["rsi_14"] is not None and p["rsi_14"] > float(max_rsi)):
                continue
            if setup_f and setup_f not in str(p.get("entry_setup") or "").lower():
                continue
            matches.append(
                {
                    "rank": p["rank"],
                    "symbol": p["symbol"],
                    "sector": p["sector_name"],
                    "score": p["conviction_score"],
                    "price": p["price"],
                    "pe": p["pe_ratio"],
                    "div_y": p["dividend_yield"],
                    "ret_3m": p["ret_3m_pct"],
                    "rsi": p["rsi_14"],
                    "setup": p.get("entry_setup"),
                    "stop_ref": p.get("stop_loss_ref"),
                    "rr": p.get("reward_to_risk"),
                }
            )
            if len(matches) >= limit:
                break
        return {"matches": matches, "count": len(matches)}

    if name == "get_dividends_and_tax":
        pid = int(args.get("portfolio_id") or 1)
        filer = bool(args.get("filer", True))
        cal = compute_dividend_calendar(portfolio_id=pid, filer=filer, db_path=db_path)
        tax = compute_tax_report(pid, filer=filer, db_path=db_path)
        return {
            "portfolio_id": pid,
            "filer": filer,
            "dividend_totals": cal.get("totals"),
            "upcoming_dividends": (cal.get("events") or [])[:8],
            "tax_yearly_summary": tax.get("yearly_summary") or [],
        }

    return {"error": f"Unknown tool: {name}"}


def run_psx_agent(
    *,
    messages: list[dict[str, str]],
    context_data: dict[str, Any],
    context_label: str,
    db_path: str | Path = DEFAULT_DB_PATH,
    model: str | None = None,
    analyzer: GroqAnalyzer | None = None,
) -> dict[str, Any]:
    """Run the tool-calling PSX research agent over live local SQLite data."""
    client = analyzer or GroqAnalyzer()
    context_json = json.dumps(context_data, separators=(",", ":"), ensure_ascii=False)
    system_prompt = (
        f"{AGENT_SYSTEM_PROMPT}\n\n"
        f"Active PSX workspace context ({context_label}):\n"
        f"{context_json}"
    )
    return client.chat_with_tools(
        messages=messages,
        tools=PSX_AGENT_TOOLS,
        tool_executor=lambda fn, args: execute_psx_tool(fn, args, db_path=db_path),
        model=model,
        system_prompt=system_prompt,
    )
