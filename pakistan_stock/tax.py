from __future__ import annotations

import json
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

from pakistan_stock.database import DEFAULT_DB_PATH, connect, get_portfolio, list_trades

# Verified official citations (Rule 5):
# - Income Tax Ordinance, 2001, Section 37A (Capital Gains on Listed Securities)
# - First Schedule, Part I, Division VII (CGT rates) & Division III (Dividend WHT)
# - Tenth Schedule (non-ATL / non-filer enhanced rates)
# - NCCPL CGT Rules (FIFO lot matching, same-day average cost, 3-year loss carry-forward for ATL filers)
DEFAULT_CGT_BRACKETS: list[dict[str, Any]] = [
    {
        "label": "Acquired before 2013-07-01 (exempt)",
        "acquired_from": "1900-01-01",
        "acquired_to": "2013-06-30",
        "holding_tiers": [
            {"min_days": 0, "max_days": None, "filer_rate_pct": 0.0, "non_filer_rate_pct": 0.0}
        ],
    },
    {
        "label": "Acquired 2013-07-01 to 2022-06-30 (flat 12.5% ATL)",
        "acquired_from": "2013-07-01",
        "acquired_to": "2022-06-30",
        "holding_tiers": [
            {"min_days": 0, "max_days": None, "filer_rate_pct": 12.5, "non_filer_rate_pct": 25.0}
        ],
    },
    {
        "label": "Acquired 2022-07-01 to 2024-06-30 (holding-period sliding scale)",
        "acquired_from": "2022-07-01",
        "acquired_to": "2024-06-30",
        "holding_tiers": [
            {"min_days": 0, "max_days": 364, "filer_rate_pct": 15.0, "non_filer_rate_pct": 30.0},
            {"min_days": 365, "max_days": 729, "filer_rate_pct": 12.5, "non_filer_rate_pct": 25.0},
            {"min_days": 730, "max_days": 1094, "filer_rate_pct": 10.0, "non_filer_rate_pct": 20.0},
            {"min_days": 1095, "max_days": 1459, "filer_rate_pct": 7.5, "non_filer_rate_pct": 15.0},
            {"min_days": 1460, "max_days": 1824, "filer_rate_pct": 5.0, "non_filer_rate_pct": 10.0},
            {"min_days": 1825, "max_days": 2189, "filer_rate_pct": 2.5, "non_filer_rate_pct": 5.0},
            {"min_days": 2190, "max_days": None, "filer_rate_pct": 0.0, "non_filer_rate_pct": 0.0},
        ],
    },
    {
        "label": "Acquired on/after 2024-07-01 (flat 15% ATL; non-ATL editable)",
        "acquired_from": "2024-07-01",
        "acquired_to": None,
        "holding_tiers": [
            {"min_days": 0, "max_days": None, "filer_rate_pct": 15.0, "non_filer_rate_pct": 30.0}
        ],
    },
]

DEFAULT_CITATION = (
    "FBR Income Tax Ordinance 2001 Sec. 37A, First Schedule Part I Div. VII (CGT) & "
    "Div. III (Dividend WHT), Tenth Schedule (non-ATL); NCCPL CGT Rules (FIFO matching, "
    "same-day average cost, 3-tax-year loss carry-forward for ATL filers). "
    "Note: Non-ATL progressive slab ceiling can reach higher rates under Finance Acts; edit config to match your NCCPL certificate."
)
DEFAULT_SOURCE_URL = "https://www.fbr.gov.pk/"


def ensure_tax_tables(db_path: str | Path = DEFAULT_DB_PATH) -> None:
    with connect(db_path) as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS tax_rule_configs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL UNIQUE,
                effective_from TEXT NOT NULL,
                effective_to TEXT,
                lot_matching_method TEXT NOT NULL DEFAULT 'FIFO' CHECK (lot_matching_method IN ('FIFO')),
                same_day_average INTEGER NOT NULL DEFAULT 1,
                loss_carry_forward_years INTEGER NOT NULL DEFAULT 3,
                filer_dividend_wht_pct REAL NOT NULL DEFAULT 15.0,
                non_filer_dividend_wht_pct REAL NOT NULL DEFAULT 30.0,
                cgt_brackets_json TEXT NOT NULL,
                source_citation TEXT NOT NULL DEFAULT '',
                source_url TEXT NOT NULL DEFAULT '',
                is_active INTEGER NOT NULL DEFAULT 1,
                notes TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            """
        )
        cnt = conn.execute("SELECT COUNT(*) FROM tax_rule_configs").fetchone()[0]
        if cnt == 0:
            conn.execute(
                """
                INSERT INTO tax_rule_configs(
                    name, effective_from, effective_to, lot_matching_method,
                    same_day_average, loss_carry_forward_years,
                    filer_dividend_wht_pct, non_filer_dividend_wht_pct,
                    cgt_brackets_json, source_citation, source_url, is_active, notes
                )
                VALUES (?, ?, ?, 'FIFO', 1, 3, 15.0, 30.0, ?, ?, ?, 1, ?)
                """,
                (
                    "Pakistan FBR/NCCPL Sec. 37A (Default 2024–2026)",
                    "2024-07-01",
                    None,
                    json.dumps(DEFAULT_CGT_BRACKETS),
                    DEFAULT_CITATION,
                    DEFAULT_SOURCE_URL,
                    "Editable baseline. Always reconcile final liability against your official NCCPL Annual CGT Certificate.",
                ),
            )


def get_tax_config(
    config_id: int | None = None, db_path: str | Path = DEFAULT_DB_PATH
) -> dict[str, Any]:
    ensure_tax_tables(db_path)
    with connect(db_path) as conn:
        if config_id is not None:
            row = conn.execute("SELECT * FROM tax_rule_configs WHERE id=?", (int(config_id),)).fetchone()
        else:
            row = conn.execute(
                "SELECT * FROM tax_rule_configs WHERE is_active=1 ORDER BY effective_from DESC, id DESC LIMIT 1"
            ).fetchone()
    if not row:
        raise KeyError("No active tax rule configuration found.")
    data = dict(row)
    data["same_day_average"] = bool(data["same_day_average"])
    data["is_active"] = bool(data["is_active"])
    data["cgt_brackets"] = json.loads(data.pop("cgt_brackets_json"))
    return data


def list_tax_configs(db_path: str | Path = DEFAULT_DB_PATH) -> list[dict[str, Any]]:
    ensure_tax_tables(db_path)
    with connect(db_path) as conn:
        rows = conn.execute(
            "SELECT * FROM tax_rule_configs ORDER BY is_active DESC, effective_from DESC, id DESC"
        ).fetchall()
    out: list[dict[str, Any]] = []
    for row in rows:
        d = dict(row)
        d["same_day_average"] = bool(d["same_day_average"])
        d["is_active"] = bool(d["is_active"])
        d["cgt_brackets"] = json.loads(d.pop("cgt_brackets_json"))
        out.append(d)
    return out


def upsert_tax_config(
    *,
    name: str,
    effective_from: str,
    effective_to: str | None = None,
    same_day_average: bool = True,
    loss_carry_forward_years: int = 3,
    filer_dividend_wht_pct: float = 15.0,
    non_filer_dividend_wht_pct: float = 30.0,
    cgt_brackets: list[dict[str, Any]] | None = None,
    source_citation: str = DEFAULT_CITATION,
    source_url: str = DEFAULT_SOURCE_URL,
    is_active: bool = True,
    notes: str = "",
    config_id: int | None = None,
    db_path: str | Path = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    ensure_tax_tables(db_path)
    brackets_json = json.dumps(cgt_brackets if cgt_brackets is not None else DEFAULT_CGT_BRACKETS)
    now_iso = datetime.now(timezone.utc).isoformat(timespec="seconds")
    target_id: int
    with connect(db_path) as conn:
        if config_id is not None:
            conn.execute(
                """
                UPDATE tax_rule_configs
                SET name=?, effective_from=?, effective_to=?, same_day_average=?,
                    loss_carry_forward_years=?, filer_dividend_wht_pct=?,
                    non_filer_dividend_wht_pct=?, cgt_brackets_json=?,
                    source_citation=?, source_url=?, is_active=?, notes=?, updated_at=?
                WHERE id=?
                """,
                (
                    name.strip(),
                    effective_from.strip(),
                    effective_to,
                    int(bool(same_day_average)),
                    int(loss_carry_forward_years),
                    float(filer_dividend_wht_pct),
                    float(non_filer_dividend_wht_pct),
                    brackets_json,
                    source_citation.strip(),
                    source_url.strip(),
                    int(bool(is_active)),
                    notes.strip(),
                    now_iso,
                    int(config_id),
                ),
            )
            target_id = int(config_id)
        else:
            cur = conn.execute(
                """
                INSERT INTO tax_rule_configs(
                    name, effective_from, effective_to, lot_matching_method,
                    same_day_average, loss_carry_forward_years,
                    filer_dividend_wht_pct, non_filer_dividend_wht_pct,
                    cgt_brackets_json, source_citation, source_url, is_active, notes, updated_at
                )
                VALUES (?, ?, ?, 'FIFO', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    name.strip(),
                    effective_from.strip(),
                    effective_to,
                    int(bool(same_day_average)),
                    int(loss_carry_forward_years),
                    float(filer_dividend_wht_pct),
                    float(non_filer_dividend_wht_pct),
                    brackets_json,
                    source_citation.strip(),
                    source_url.strip(),
                    int(bool(is_active)),
                    notes.strip(),
                    now_iso,
                ),
            )
            target_id = int(cur.lastrowid)
    return get_tax_config(target_id, db_path)


def pakistan_tax_year(iso_date: str) -> str:
    """Return FBR tax year label (July 1 – June 30). E.g. 2026-12-22 -> TY2027."""
    d = date.fromisoformat(iso_date)
    ty = d.year + 1 if d.month >= 7 else d.year
    return f"TY{ty}"


def lookup_cgt_rate(
    *,
    acq_date: str,
    sell_date: str,
    filer: bool,
    config: dict[str, Any],
) -> tuple[float, int, str]:
    holding_days = max(0, (date.fromisoformat(sell_date) - date.fromisoformat(acq_date)).days)
    for bracket in config["cgt_brackets"]:
        b_from = bracket.get("acquired_from") or "1900-01-01"
        b_to = bracket.get("acquired_to")
        if acq_date >= b_from and (b_to is None or acq_date <= b_to):
            for tier in bracket.get("holding_tiers", []):
                min_d = int(tier.get("min_days") or 0)
                max_d = tier.get("max_days")
                if holding_days >= min_d and (max_d is None or holding_days <= int(max_d)):
                    rate = float(tier["filer_rate_pct"] if filer else tier["non_filer_rate_pct"])
                    return rate, holding_days, str(bracket.get("label") or "")
    # Fallback to last bracket if no match
    fallback_rate = 15.0 if filer else 30.0
    return fallback_rate, holding_days, "fallback"


def compute_tax_report(
    portfolio_id: int,
    *,
    filer: bool = True,
    config_id: int | None = None,
    db_path: str | Path = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    """Compute NCCPL-style FIFO + same-day average CGT lots, yearly loss set-off & 3-year carry-forward."""
    portfolio = get_portfolio(portfolio_id, db_path)
    if not portfolio:
        raise KeyError(f"Portfolio #{portfolio_id} not found.")
    config = get_tax_config(config_id, db_path)
    trades = list_trades(portfolio_id, db_path)
    ordered = sorted(trades, key=lambda t: (str(t["trade_date"]), int(t.get("id") or 0)))

    same_day_avg = bool(config["same_day_average"])
    carry_years = int(config["loss_carry_forward_years"])

    # Group by trade_date for same-day average-cost matching (NCCPL rule)
    open_lots: dict[str, list[dict[str, Any]]] = {}
    disposals: list[dict[str, Any]] = []
    actual_tax_by_year: dict[str, float] = {}
    dividends_by_year: dict[str, dict[str, float]] = {}

    dates = sorted({str(t["trade_date"]) for t in ordered})
    for d in dates:
        day_trades = [t for t in ordered if str(t["trade_date"]) == d]
        ty = pakistan_tax_year(d)

        # Record dividends separately
        for tr in day_trades:
            if tr["trade_type"] == "DIVIDEND":
                gross = float(tr["quantity"]) * float(tr["price"])
                tax_paid = float(tr["tax"])
                b = dividends_by_year.setdefault(ty, {"gross": 0.0, "wht_logged": 0.0})
                b["gross"] += gross
                b["wht_logged"] += tax_paid

        # Separate buys and sells per symbol on day d
        buys_by_sym: dict[str, list[dict[str, Any]]] = {}
        sells_by_sym: dict[str, list[dict[str, Any]]] = {}
        for tr in day_trades:
            sym = str(tr.get("symbol") or "").upper()
            if not sym:
                continue
            if tr["trade_type"] == "BUY":
                buys_by_sym.setdefault(sym, []).append(tr)
            elif tr["trade_type"] == "SELL":
                sells_by_sym.setdefault(sym, []).append(tr)
                actual_tax_by_year[ty] = actual_tax_by_year.get(ty, 0.0) + float(tr["tax"])

        all_syms = sorted(set(buys_by_sym) | set(sells_by_sym))
        for sym in all_syms:
            day_buys = buys_by_sym.get(sym, [])
            day_sells = sells_by_sym.get(sym, [])
            sym_lots = open_lots.setdefault(sym, [])

            total_buy_qty = sum(float(b["quantity"]) for b in day_buys)
            total_buy_cost = sum(float(b["quantity"]) * float(b["price"]) + float(b["fees"]) for b in day_buys)
            day_avg_buy_cost = (total_buy_cost / total_buy_qty) if total_buy_qty > 0 else 0.0

            remaining_buy_qty = total_buy_qty
            # Process sells: same-day average matching first (if enabled), then FIFO from prior lots
            for s in day_sells:
                sell_qty = float(s["quantity"])
                sell_gross = sell_qty * float(s["price"])
                sell_fees = float(s["fees"])
                net_proceeds_per_share = (sell_gross - sell_fees) / sell_qty if sell_qty > 0 else 0.0
                rem_sell = sell_qty

                # 1. Same-day average match
                if same_day_avg and remaining_buy_qty > 1e-9 and rem_sell > 1e-9:
                    matched = min(rem_sell, remaining_buy_qty)
                    cost_basis = matched * day_avg_buy_cost
                    proceeds = matched * net_proceeds_per_share
                    gain = proceeds - cost_basis
                    rate, hdays, regime = lookup_cgt_rate(
                        acq_date=d, sell_date=d, filer=filer, config=config
                    )
                    disposals.append(
                        {
                            "tax_year": ty,
                            "symbol": sym,
                            "match_method": "SAME_DAY_AVG",
                            "acq_date": d,
                            "sell_date": d,
                            "holding_days": hdays,
                            "quantity": round(matched, 4),
                            "unit_cost": round(day_avg_buy_cost, 4),
                            "unit_proceeds": round(net_proceeds_per_share, 4),
                            "cost_basis": round(cost_basis, 2),
                            "proceeds": round(proceeds, 2),
                            "gain_loss": round(gain, 2),
                            "cgt_rate_pct": rate,
                            "regime": regime,
                        }
                    )
                    remaining_buy_qty -= matched
                    rem_sell -= matched

                # 2. FIFO match against existing lots (including un-matched same-day if disabled)
                if not same_day_avg and remaining_buy_qty > 1e-9:
                    for b in day_buys:
                        bq = float(b["quantity"])
                        bc = bq * float(b["price"]) + float(b["fees"])
                        sym_lots.append(
                            {"acq_date": d, "qty": bq, "unit_cost": bc / bq if bq > 0 else 0.0, "trade_id": b["id"]}
                        )
                    remaining_buy_qty = 0.0

                while rem_sell > 1e-9 and sym_lots:
                    lot = sym_lots[0]
                    matched = min(rem_sell, lot["qty"])
                    cost_basis = matched * lot["unit_cost"]
                    proceeds = matched * net_proceeds_per_share
                    gain = proceeds - cost_basis
                    rate, hdays, regime = lookup_cgt_rate(
                        acq_date=lot["acq_date"], sell_date=d, filer=filer, config=config
                    )
                    disposals.append(
                        {
                            "tax_year": ty,
                            "symbol": sym,
                            "match_method": "FIFO",
                            "acq_date": lot["acq_date"],
                            "sell_date": d,
                            "holding_days": hdays,
                            "quantity": round(matched, 4),
                            "unit_cost": round(lot["unit_cost"], 4),
                            "unit_proceeds": round(net_proceeds_per_share, 4),
                            "cost_basis": round(cost_basis, 2),
                            "proceeds": round(proceeds, 2),
                            "gain_loss": round(gain, 2),
                            "cgt_rate_pct": rate,
                            "regime": regime,
                        }
                    )
                    lot["qty"] -= matched
                    rem_sell -= matched
                    if lot["qty"] <= 1e-9:
                        sym_lots.pop(0)

            # Push leftover same-day buys into FIFO open lots
            if remaining_buy_qty > 1e-9:
                sym_lots.append(
                    {
                        "acq_date": d,
                        "qty": remaining_buy_qty,
                        "unit_cost": day_avg_buy_cost,
                        "trade_id": day_buys[-1]["id"],
                    }
                )

    # Aggregate tax years & apply FIFO loss carry-forward (up to `carry_years` succeeding TY for ATL filers)
    all_tys = sorted({*[d["tax_year"] for d in disposals], *dividends_by_year.keys()})
    # Queue of (origin_ty_num, remaining_loss_abs)
    loss_pool: list[list[float]] = []
    yearly_summary: list[dict[str, Any]] = []

    for ty in all_tys:
        ty_num = int(ty.replace("TY", ""))
        ty_disposals = [d for d in disposals if d["tax_year"] == ty]
        # Expire losses older than carry_years succeeding tax years
        expired_loss = 0.0
        fresh_pool: list[list[float]] = []
        for entry in loss_pool:
            origin_ty, amt = int(entry[0]), float(entry[1])
            if ty_num - origin_ty > carry_years:
                expired_loss += amt
            elif amt > 1e-6:
                fresh_pool.append([origin_ty, amt])
        loss_pool = fresh_pool

        gross_gains = sum(d["gain_loss"] for d in ty_disposals if d["gain_loss"] > 0)
        gross_losses = sum(d["gain_loss"] for d in ty_disposals if d["gain_loss"] < 0)  # negative
        net_before_cf = gross_gains + gross_losses

        # Weighted average effective CGT rate on positive gains in this tax year
        weighted_tax_on_gains = sum(
            d["gain_loss"] * (d["cgt_rate_pct"] / 100.0) for d in ty_disposals if d["gain_loss"] > 0
        )
        eff_rate_pct = (weighted_tax_on_gains / gross_gains * 100.0) if gross_gains > 1e-9 else 0.0

        prior_loss_applied = 0.0
        taxable_gain = 0.0
        if net_before_cf > 0:
            rem_gain = net_before_cf
            if filer:
                for entry in loss_pool:
                    if rem_gain <= 1e-9:
                        break
                    use = min(rem_gain, float(entry[1]))
                    entry[1] = float(entry[1]) - use
                    rem_gain -= use
                    prior_loss_applied += use
                loss_pool = [e for e in loss_pool if float(e[1]) > 1e-6]
            taxable_gain = rem_gain
        elif net_before_cf < 0 and filer:
            loss_pool.append([ty_num, abs(net_before_cf)])

        est_cgt = round(taxable_gain * (eff_rate_pct / 100.0), 2)
        logged_cgt = round(actual_tax_by_year.get(ty, 0.0), 2)
        div_info = dividends_by_year.get(ty, {"gross": 0.0, "wht_logged": 0.0})
        div_wht_rate = float(config["filer_dividend_wht_pct"] if filer else config["non_filer_dividend_wht_pct"])
        est_div_wht = round(div_info["gross"] * (div_wht_rate / 100.0), 2)

        yearly_summary.append(
            {
                "tax_year": ty,
                "disposal_count": len(ty_disposals),
                "gross_gains": round(gross_gains, 2),
                "gross_losses": round(gross_losses, 2),
                "net_before_carry_forward": round(net_before_cf, 2),
                "prior_loss_applied": round(prior_loss_applied, 2),
                "expired_loss": round(expired_loss, 2),
                "taxable_gain_iris": round(taxable_gain, 2),
                "effective_cgt_rate_pct": round(eff_rate_pct, 2),
                "estimated_cgt": est_cgt,
                "logged_cgt": logged_cgt,
                "cgt_variance": round(est_cgt - logged_cgt, 2),
                "carry_forward_balance": round(sum(float(e[1]) for e in loss_pool), 2),
                "dividend_gross": round(div_info["gross"], 2),
                "dividend_wht_estimated": est_div_wht,
                "dividend_wht_logged": round(div_info["wht_logged"], 2),
            }
        )

    open_lot_rows: list[dict[str, Any]] = []
    for sym, lots in sorted(open_lots.items()):
        for idx, lot in enumerate(lots, start=1):
            if lot["qty"] > 1e-9:
                open_lot_rows.append(
                    {
                        "symbol": sym,
                        "lot_no": idx,
                        "acq_date": lot["acq_date"],
                        "quantity": round(lot["qty"], 4),
                        "unit_cost": round(lot["unit_cost"], 4),
                        "cost_basis": round(lot["qty"] * lot["unit_cost"], 2),
                        "tax_year_acquired": pakistan_tax_year(lot["acq_date"]),
                    }
                )

    return {
        "portfolio": {"id": int(portfolio["id"]), "name": str(portfolio["name"]), "mode": str(portfolio["mode"])},
        "filer": bool(filer),
        "config": config,
        "yearly_summary": yearly_summary,
        "disposals": disposals,
        "open_lots": open_lot_rows,
        "unexpired_loss_pool": [
            {"origin_tax_year": f"TY{int(e[0])}", "expires_after": f"TY{int(e[0]) + carry_years}", "amount": round(float(e[1]), 2)}
            for e in loss_pool
        ],
    }
