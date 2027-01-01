from __future__ import annotations

import hashlib
import html as html_lib
import json
import re
import xml.etree.ElementTree as ET
from datetime import date, datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Any

import requests

from pakistan_stock.database import DEFAULT_DB_PATH, connect, load_latest_market_snapshot

# Verified live public Pakistani financial & market RSS feeds (inspected 2027-01-01)
PSX_NEWS_FEEDS: list[dict[str, str]] = [
    {
        "key": "brecorder_markets",
        "label": "Business Recorder · Markets",
        "url": "https://www.brecorder.com/feeds/markets",
    },
    {
        "key": "brecorder_business",
        "label": "Business Recorder · Business",
        "url": "https://www.brecorder.com/feeds/business",
    },
    {
        "key": "dawn_business",
        "label": "Dawn · Business",
        "url": "https://www.dawn.com/feeds/business",
    },
    {
        "key": "tribune_business",
        "label": "Express Tribune · Business",
        "url": "https://tribune.com.pk/feed/business",
    },
]

_TAG_STRIP_RE = re.compile(r"<[^>]+>")
_WS_RE = re.compile(r"\s+")

# High-signal company aliases commonly used in Pakistani business headlines
_COMPANY_ALIASES: dict[str, str] = {
    "meezan bank": "MEBL",
    "pakistan oilfields": "POL",
    "oil & gas development": "OGDC",
    "oil and gas development": "OGDC",
    "ogdcl": "OGDC",
    "pakistan petroleum": "PPL",
    "mari petroleum": "MARI",
    "mari energies": "MARI",
    "fauji fertilizer": "FFC",
    "engro fertilizers": "EFERT",
    "engro corp": "ENGRO",
    "engro holdings": "ENGROH",
    "lucky cement": "LUCK",
    "dg khan cement": "DGKC",
    "maple leaf cement": "MLCF",
    "bestway cement": "BWCL",
    "hub power": "HUBC",
    "hubco": "HUBC",
    "pakistan state oil": "PSO",
    "attock petroleum": "APL",
    "sui northern": "SNGP",
    "sui southern": "SSGC",
    "habib bank": "HBL",
    "united bank": "UBL",
    "mcb bank": "MCB",
    "bank alfalah": "BAFL",
    "bank al habib": "BAHL",
    "national bank": "NBP",
    "faysal bank": "FABL",
    "systems limited": "SYS",
    "interloop": "ILP",
    "nishat mills": "NML",
    "indus motor": "INDU",
    "honda atlas": "HCAR",
    "pak suzuki": "PSMC",
    "millat tractors": "MTL",
    "sazgar": "SAZEW",
    "searle": "SEARL",
    "glaxo": "GLAXO",
    "haleon": "HALEON",
    "highnoon": "HINOON",
    "k-electric": "KEL",
    "kelectric": "KEL",
    "ptcl": "PTC",
    "airlink": "AIRLINK",
    "pakistan tobacco": "PAKT",
    "nestle pakistan": "NESTLE",
    "colgate": "COLG",
    "tariq glass": "TGL",
    "international steels": "ISL",
}

# Common English words that happen to collide with 3-4 letter PSX symbols
_AMBIGUOUS_TICKERS = {
    "ALL", "AND", "ARE", "ART", "ASK", "ATP", "BAN", "BIG", "CAN", "CAP", "CAR",
    "CAT", "CEO", "CFO", "CPI", "CUT", "DAY", "END", "FED", "FOR", "GAS", "GDP",
    "HAS", "HER", "HIS", "HOW", "ICE", "IMF", "INC", "ITS", "KEY", "LAW", "LOW",
    "MAY", "MEN", "MID", "NET", "NEW", "NOT", "NOW", "OFF", "OIL", "OLD", "ONE",
    "OUR", "OUT", "OWN", "PAY", "PER", "PET", "PKR", "POWER", "PRO", "PSX", "PUT",
    "RAW", "RED", "RUN", "SBP", "SAY", "SEA", "SEC", "SEE", "SET", "SHE", "TAX",
    "TEN", "THE", "TOP", "TRY", "TWO", "USA", "USD", "USE", "WAR", "WAS", "WAY",
    "WHO", "WHY", "WIN", "YES", "YET", "YOU",
}

_SECTOR_KEYWORD_RULES: list[tuple[tuple[str, ...], str]] = [
    (("sbp", "policy rate", "monetary policy", "mpc", "bank deposits", "kibor", "t-bill", "pib", "banking sector"), "COMMERCIAL BANKS"),
    (("brent", "crude oil", "oil surges", "oil prices", "wellhead", "hydrocarbon", "e&p", "gas discovery", "circular debt"), "OIL & GAS EXPLORATION COMPANIES"),
    (("petrol", "diesel", "petroleum", "omc", "fuel price", "ocac", "refinery"), "OIL & GAS MARKETING COMPANIES"),
    (("power sector", "disco", "nepra", "ipp", "electricity tariff", "k-electric", "circular debt"), "POWER GENERATION & DISTRIBUTION"),
    (("cement", "apcma", "despatches", "clinker", "coal price", "psdp"), "CEMENT"),
    (("urea", "dap", "fertilizer", "nfdc", "feedstock gas"), "FERTILIZER"),
    (("textile", "cotton", "garment", "knitwear", "aptma"), "TEXTILE COMPOSITE"),
    (("auto sales", "pama", "car sales", "tractor", "ckd", "ev policy"), "AUTOMOBILE ASSEMBLER"),
    (("pharma", "drap", "medicine", "drug price"), "PHARMACEUTICALS"),
    (("it exports", "software export", "tech sector", "pasha", "telecom", "5g"), "TECHNOLOGY & COMMUNICATION"),
    (("steel", "rebar", "crc", "hrc"), "ENGINEERING"),
]

_HIGH_IMPACT_KEYWORDS = (
    "psx", "kse-100", "kse100", "kse-30", "sbp", "state bank", "policy rate", "monetary policy",
    "imf", "fbr", "revenue", "budget", "tax", "inflation", "cpi", "rupee", "pkr", "forex",
    "reserves", "remittances", "current account", "circular debt", "dividend", "profit",
    "earnings", "eps", "oil", "brent", "petrol", "diesel", "gas tariff", "nepra", "secp",
    "cpec", "pakistan", "karachi", "islamabad", "export", "import", "bank", "cement", "urea",
)

_MACRO_KEYWORDS = (
    "sbp", "state bank", "policy rate", "monetary policy", "mpc", "imf", "fbr", "inflation",
    "cpi", "rupee", "usd/pkr", "forex", "reserves", "remittances", "current account", "gdp",
    "budget", "fiscal", "t-bill", "pib", "circular debt", "oil", "brent", "petrol", "diesel",
)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def ensure_news_tables(db_path: str | Path = DEFAULT_DB_PATH) -> None:
    with connect(db_path) as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS news_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                url_hash TEXT NOT NULL UNIQUE,
                source TEXT NOT NULL,
                source_label TEXT NOT NULL,
                source_url TEXT NOT NULL,
                title TEXT NOT NULL,
                summary TEXT NOT NULL DEFAULT '',
                published_at TEXT NOT NULL,
                fetched_at TEXT NOT NULL,
                category TEXT NOT NULL DEFAULT 'market',
                impact TEXT NOT NULL DEFAULT 'medium',
                matched_symbols_json TEXT NOT NULL DEFAULT '[]',
                matched_sectors_json TEXT NOT NULL DEFAULT '[]',
                is_manual INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_news_published ON news_items(published_at DESC);
            CREATE INDEX IF NOT EXISTS idx_news_impact ON news_items(impact, published_at DESC);
            """
        )


def _clean_text(raw: str) -> str:
    txt = html_lib.unescape(_TAG_STRIP_RE.sub(" ", raw or ""))
    return _WS_RE.sub(" ", txt).strip()


def _parse_pub_date(raw: str) -> str:
    txt = (raw or "").strip()
    if not txt:
        return _now_iso()
    try:
        dt = parsedate_to_datetime(txt)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc).isoformat(timespec="seconds")
    except Exception:
        pass
    # Handle 2-digit year RFC822 variant like "Thu, 31 Dec 26 18:09:26 +0500"
    m = re.search(r"(\d{1,2})\s+([A-Za-z]{3})\s+(\d{2,4})\s+(\d{2}:\d{2}:\d{2})", txt)
    if m:
        day_s, mon_s, yr_s, time_s = m.groups()
        yr = f"20{yr_s}" if len(yr_s) == 2 else yr_s
        try:
            dt = datetime.strptime(f"{day_s} {mon_s} {yr} {time_s}", "%d %b %Y %H:%M:%S").replace(tzinfo=timezone.utc)
            return dt.isoformat(timespec="seconds")
        except ValueError:
            pass
    return _now_iso()


def _load_symbol_lookup(db_path: str | Path) -> dict[str, str]:
    """Return {SYMBOL: company_name} for active non-debt equities."""
    lookup: dict[str, str] = {}
    with connect(db_path) as conn:
        has_inst = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='instruments'"
        ).fetchone()
        if has_inst:
            rows = conn.execute(
                "SELECT UPPER(symbol) AS symbol, COALESCE(name, '') AS name FROM instruments WHERE is_debt=0"
            ).fetchall()
            for r in rows:
                lookup[str(r["symbol"])] = str(r["name"])
    return lookup


def tag_news_item(
    title: str,
    summary: str = "",
    *,
    symbol_lookup: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Deterministically tag PSX symbols, sectors, category, and impact from headline + summary."""
    combined = f"{title} {summary}".strip()
    low = combined.lower()
    lookup = symbol_lookup or {}

    matched_syms: set[str] = set()
    # 1. Alias matching (reliable company names)
    for alias, sym in _COMPANY_ALIASES.items():
        if alias in low:
            matched_syms.add(sym)

    # 2. Exact uppercase PSX ticker matching (avoid ambiguous English words)
    upper_tokens = set(re.findall(r"\b[A-Z]{3,7}\b", title + " " + summary[:300]))
    for tok in upper_tokens:
        if tok in _AMBIGUOUS_TICKERS:
            continue
        if tok in lookup:
            matched_syms.add(tok)

    # 3. Sector matching
    matched_sectors: set[str] = set()
    for keywords, sector in _SECTOR_KEYWORD_RULES:
        if any(kw in low for kw in keywords):
            matched_sectors.add(sector)

    # 4. Category classification
    if any(k in low for k in ("dividend", "payout", "book closure", "bonus share", "right issue")):
        category = "dividend"
    elif any(k in low for k in ("earnings", "profit", "eps", "quarterly result", "annual result", "net income", "loss of rs")):
        category = "earnings"
    elif any(k in low for k in ("secp", "psx notice", "non-compliant", "defaulter", "insider", "5.6.4", "regulatory")):
        category = "regulatory"
    elif any(k in low for k in ("psx", "kse-100", "kse100", "kse-30", "bourse", "stocks rally", "stocks gain", "stocks fall")):
        category = "market"
    elif any(k in low for k in _MACRO_KEYWORDS):
        category = "macro"
    elif matched_syms or matched_sectors:
        category = "sector"
    else:
        category = "global"

    # 5. Impact / PSX relevance score
    has_pk_signal = any(k in low for k in _HIGH_IMPACT_KEYWORDS)
    if matched_syms or category in {"market", "dividend", "earnings", "regulatory"} or (category == "macro" and has_pk_signal):
        impact = "high"
    elif matched_sectors or has_pk_signal:
        impact = "medium"
    else:
        impact = "low"

    return {
        "category": category,
        "impact": impact,
        "matched_symbols": sorted(matched_syms),
        "matched_sectors": sorted(matched_sectors),
    }


def parse_rss_xml(
    xml_bytes: bytes | str,
    *,
    source_key: str,
    source_label: str,
    symbol_lookup: dict[str, str] | None = None,
) -> list[dict[str, Any]]:
    """Parse an RSS 2.0 XML payload into normalized news items with full provenance."""
    raw_bytes = xml_bytes.encode("utf-8") if isinstance(xml_bytes, str) else xml_bytes
    root = ET.fromstring(raw_bytes)
    fetched_at = _now_iso()
    items: list[dict[str, Any]] = []
    for node in root.findall(".//item"):
        title = _clean_text(node.findtext("title") or "")
        link = (node.findtext("link") or "").strip()
        summary = _clean_text(node.findtext("description") or "")[:360]
        pub_raw = node.findtext("pubDate") or ""
        if not title or not link:
            continue
        tags = tag_news_item(title, summary, symbol_lookup=symbol_lookup)
        url_hash = hashlib.sha256(link.encode("utf-8")).hexdigest()[:24]
        items.append(
            {
                "url_hash": url_hash,
                "source": source_key,
                "source_label": source_label,
                "source_url": link,
                "title": title,
                "summary": summary,
                "published_at": _parse_pub_date(pub_raw),
                "fetched_at": fetched_at,
                "category": tags["category"],
                "impact": tags["impact"],
                "matched_symbols": tags["matched_symbols"],
                "matched_sectors": tags["matched_sectors"],
            }
        )
    return items


def _save_news_items(items: list[dict[str, Any]], db_path: str | Path) -> int:
    if not items:
        return 0
    ensure_news_tables(db_path)
    inserted = 0
    with connect(db_path) as conn:
        for it in items:
            cur = conn.execute(
                """
                INSERT OR IGNORE INTO news_items(
                    url_hash, source, source_label, source_url, title, summary,
                    published_at, fetched_at, category, impact,
                    matched_symbols_json, matched_sectors_json, is_manual
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    it["url_hash"],
                    it["source"],
                    it["source_label"],
                    it["source_url"],
                    it["title"],
                    it.get("summary", ""),
                    it["published_at"],
                    it["fetched_at"],
                    it["category"],
                    it["impact"],
                    json.dumps(it.get("matched_symbols") or []),
                    json.dumps(it.get("matched_sectors") or []),
                    int(it.get("is_manual", 0)),
                ),
            )
            if cur.rowcount > 0:
                inserted += 1
    return inserted


def refresh_news_feeds(
    db_path: str | Path = DEFAULT_DB_PATH,
    *,
    force: bool = False,
    cooldown_minutes: int = 15,
    feeds: list[dict[str, str]] | None = None,
) -> dict[str, Any]:
    """Fetch verified public Pakistani business RSS feeds with polite caching & offline safety."""
    ensure_news_tables(db_path)
    if not force:
        with connect(db_path) as conn:
            last_row = conn.execute(
                "SELECT MAX(fetched_at) AS last_fetch FROM news_items WHERE is_manual=0"
            ).fetchone()
        if last_row and last_row["last_fetch"]:
            try:
                last_dt = datetime.fromisoformat(str(last_row["last_fetch"]).replace("Z", "+00:00"))
                if datetime.now(timezone.utc) - last_dt < timedelta(minutes=cooldown_minutes):
                    return {
                        "refreshed": False,
                        "reason": "cached",
                        "last_fetched_at": last_row["last_fetch"],
                        "inserted": 0,
                        "errors": [],
                    }
            except ValueError:
                pass

    lookup = _load_symbol_lookup(db_path)
    target_feeds = feeds or PSX_NEWS_FEEDS
    headers = {"User-Agent": "PakistanStockExplorer/1.0 (local research tool)"}

    total_inserted = 0
    total_parsed = 0
    errors: list[str] = []
    source_counts: dict[str, int] = {}

    for feed in target_feeds:
        try:
            resp = requests.get(feed["url"], headers=headers, timeout=10)
            resp.raise_for_status()
            parsed = parse_rss_xml(
                resp.content,
                source_key=feed["key"],
                source_label=feed["label"],
                symbol_lookup=lookup,
            )
            total_parsed += len(parsed)
            added = _save_news_items(parsed, db_path)
            total_inserted += added
            source_counts[feed["key"]] = len(parsed)
        except Exception as exc:
            errors.append(f"{feed['key']}: {exc}")

    return {
        "refreshed": True,
        "fetched_at": _now_iso(),
        "parsed": total_parsed,
        "inserted": total_inserted,
        "sources": source_counts,
        "errors": errors,
    }


def add_manual_news_item(
    *,
    title: str,
    source: str = "manual",
    source_url: str = "",
    summary: str = "",
    published_at: str | None = None,
    symbols: list[str] | None = None,
    db_path: str | Path = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    ensure_news_tables(db_path)
    clean_title = title.strip()
    if not clean_title:
        raise ValueError("News title is required.")
    lookup = _load_symbol_lookup(db_path)
    tags = tag_news_item(clean_title, summary, symbol_lookup=lookup)
    merged_syms = sorted(set(tags["matched_symbols"]) | {s.strip().upper() for s in (symbols or []) if s.strip()})
    url = source_url.strip() or f"manual://{hashlib.sha256(clean_title.encode('utf-8')).hexdigest()[:16]}"
    item = {
        "url_hash": hashlib.sha256(f"{url}|{clean_title}".encode("utf-8")).hexdigest()[:24],
        "source": source.strip() or "manual",
        "source_label": source.strip() or "Manual Note",
        "source_url": url,
        "title": clean_title,
        "summary": summary.strip(),
        "published_at": published_at or _now_iso(),
        "fetched_at": _now_iso(),
        "category": tags["category"],
        "impact": "high" if merged_syms else tags["impact"],
        "matched_symbols": merged_syms,
        "matched_sectors": tags["matched_sectors"],
        "is_manual": 1,
    }
    _save_news_items([item], db_path)
    return item


def _held_and_watched_symbols(db_path: str | Path) -> tuple[set[str], set[str]]:
    held: set[str] = set()
    watched: set[str] = set()
    with connect(db_path) as conn:
        tables = {str(r[0]) for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
        if "trades" in tables:
            rows = conn.execute(
                """
                SELECT UPPER(symbol) AS sym,
                       SUM(CASE WHEN UPPER(trade_type)='BUY' THEN quantity
                                WHEN UPPER(trade_type)='SELL' THEN -quantity ELSE 0 END) AS net_qty
                FROM trades
                WHERE symbol IS NOT NULL AND TRIM(symbol) != ''
                GROUP BY UPPER(symbol)
                HAVING net_qty > 0.0001
                """
            ).fetchall()
            held = {str(r["sym"]) for r in rows}
        if "watchlist" in tables:
            rows = conn.execute("SELECT UPPER(symbol) AS sym FROM watchlist").fetchall()
            watched = {str(r["sym"]) for r in rows}
    return held, watched


def list_news(
    db_path: str | Path = DEFAULT_DB_PATH,
    *,
    symbol: str | None = None,
    category: str | None = None,
    impact: str | None = None,
    holdings_only: bool = False,
    relevant_only: bool = True,
    limit: int = 40,
) -> dict[str, Any]:
    ensure_news_tables(db_path)
    held, watched = _held_and_watched_symbols(db_path)
    focus = held | watched
    sym_filter = symbol.strip().upper() if symbol else None

    with connect(db_path) as conn:
        last_fetch_row = conn.execute("SELECT MAX(fetched_at) AS last_fetch FROM news_items").fetchone()
        rows = conn.execute(
            "SELECT * FROM news_items ORDER BY published_at DESC, id DESC LIMIT 300"
        ).fetchall()

    items: list[dict[str, Any]] = []
    for r in rows:
        d = dict(r)
        syms = json.loads(d.pop("matched_symbols_json", "[]") or "[]")
        secs = json.loads(d.pop("matched_sectors_json", "[]") or "[]")
        d["matched_symbols"] = syms
        d["matched_sectors"] = secs
        d["touches_portfolio"] = bool(set(syms) & held)
        d["touches_watchlist"] = bool(set(syms) & watched)

        if relevant_only and d["impact"] == "low" and not d["touches_portfolio"] and not d["touches_watchlist"]:
            continue
        if sym_filter and sym_filter not in syms:
            continue
        if category and category != "all" and d["category"] != category:
            continue
        if impact and impact != "all" and d["impact"] != impact:
            continue
        if holdings_only and not (set(syms) & focus):
            continue
        items.append(d)

    # Sort: items touching holdings/watchlist first when equally recent, otherwise newest first
    items.sort(
        key=lambda x: (
            1 if (x["touches_portfolio"] or x["touches_watchlist"]) else 0,
            1 if x["impact"] == "high" else 0,
            x["published_at"],
        ),
        reverse=True,
    )
    return {
        "last_fetched_at": last_fetch_row["last_fetch"] if last_fetch_row else None,
        "count": len(items[:limit]),
        "total_matching": len(items),
        "held_symbols": sorted(held),
        "watched_symbols": sorted(watched),
        "items": items[:limit],
    }


def build_worth_noticing_radar(
    db_path: str | Path = DEFAULT_DB_PATH,
    *,
    auto_refresh_news: bool = False,
) -> dict[str, Any]:
    """Unified 'Things Worth Noticing' dashboard feed: market anomalies, setups, CAs, filings, and news."""
    ensure_news_tables(db_path)
    refresh_info = None
    if auto_refresh_news:
        refresh_info = refresh_news_feeds(db_path=db_path, force=False, cooldown_minutes=15)

    held, watched = _held_and_watched_symbols(db_path)
    focus = held | watched
    notices: list[dict[str, Any]] = []

    # 1. Market tape anomalies (PSX circuit locks ±9.2%, unusual volume spikes >= 2.2x 30D avg)
    snap = load_latest_market_snapshot(db_path)
    if not snap.empty:
        for row in snap.to_dict("records"):
            sym = str(row.get("symbol") or "").upper()
            if not sym:
                continue
            price = float(row.get("price") or 0)
            chg = row.get("change_pct")
            vol_today = row.get("volume")
            vol_30d = row.get("volume_avg_30d")
            badge = str(row.get("badge") or "").upper()
            in_focus = sym in focus

            if price < 5.0 or badge == "NC":
                continue

            if chg is not None:
                try:
                    chg_f = float(chg)
                    if abs(chg_f) >= 9.2:
                        direction = "Upper lock" if chg_f > 0 else "Lower lock"
                        notices.append(
                            {
                                "kind": "circuit_lock",
                                "severity": "high" if in_focus else "medium",
                                "symbol": sym,
                                "title": f"{sym} near PSX {direction} ({chg_f:+.2f}%)",
                                "detail": f"PKR {price:,.2f} · PSX Reg 19.3 band is ±10%/Re.1. Verify whether news-driven or operator lock.",
                                "in_focus": in_focus,
                            }
                        )
                except (TypeError, ValueError):
                    pass

            if vol_today and vol_30d:
                try:
                    vt, v30 = float(vol_today), float(vol_30d)
                    if v30 >= 25_000 and vt >= v30 * 2.2:
                        ratio = vt / v30
                        chg_s = f"{float(chg):+.2f}%" if chg is not None else "—"
                        notices.append(
                            {
                                "kind": "volume_spike",
                                "severity": "high" if in_focus else "medium",
                                "symbol": sym,
                                "title": f"{sym} unusual volume ({ratio:.1f}x 30D avg)",
                                "detail": f"{vt:,.0f} shares vs {v30:,.0f} avg · move {chg_s} at PKR {price:,.2f}.",
                                "in_focus": in_focus,
                            }
                        )
                except (TypeError, ValueError):
                    pass

    # 2. Actionable winner setups from upgraded PSX rankings
    try:
        from pakistan_stock.rankings import compute_investment_picks

        picks_res = compute_investment_picks(db_path=db_path, strategy="overall")
        for p in (picks_res.get("picks") or [])[:25]:
            setup = p.get("entry_setup")
            rr = p.get("reward_to_risk")
            if p.get("verdict") in {"High Conviction", "Accumulate"} and setup in {
                "Pullback to Support",
                "Base Breakout",
                "Value Rebound",
            }:
                notices.append(
                    {
                        "kind": "entry_setup",
                        "severity": "high" if p["rank"] <= 10 else "medium",
                        "symbol": p["symbol"],
                        "title": f"#{p['rank']} {p['symbol']} — {setup} (Score {p['conviction_score']:.1f})",
                        "detail": (
                            f"Price PKR {p['price']} · Zone {p.get('entry_zone_low')}–{p.get('entry_zone_high')} · "
                            f"Stop {p.get('stop_loss_ref')} · R:R {rr}x" if rr else f"Price PKR {p['price']} · RSI {p.get('rsi_14')}"
                        ),
                        "in_focus": p["symbol"] in focus,
                    }
                )
    except Exception:
        pass

    # 3. Pending corporate actions & approaching ex-dates (next 30 days)
    today_iso = date.today().isoformat()
    soon_iso = (date.today() + timedelta(days=30)).isoformat()
    with connect(db_path) as conn:
        tables = {str(r[0]) for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
        if "corporate_actions" in tables:
            pending_ca = conn.execute(
                "SELECT id, symbol, action_type, ex_date, dividend_per_share, status FROM corporate_actions WHERE status='detected' ORDER BY ex_date DESC LIMIT 8"
            ).fetchall()
            for r in pending_ca:
                sym = str(r["symbol"]).upper()
                notices.append(
                    {
                        "kind": "pending_ca",
                        "severity": "high" if sym in focus else "medium",
                        "symbol": sym,
                        "title": f"{sym} {r['action_type']} awaiting approval ({r['ex_date']})",
                        "detail": "Detected automatically — review and approve in /ops → Corp Actions before applying.",
                        "in_focus": sym in focus,
                    }
                )
            upcoming_ca = conn.execute(
                """
                SELECT symbol, action_type, ex_date, dividend_per_share
                FROM corporate_actions
                WHERE status IN ('approved', 'applied') AND ex_date >= ? AND ex_date <= ?
                ORDER BY ex_date ASC LIMIT 8
                """,
                (today_iso, soon_iso),
            ).fetchall()
            for r in upcoming_ca:
                sym = str(r["symbol"]).upper()
                dps = f" · PKR {r['dividend_per_share']}/sh" if r["dividend_per_share"] else ""
                notices.append(
                    {
                        "kind": "upcoming_ex_date",
                        "severity": "high" if sym in focus else "medium",
                        "symbol": sym,
                        "title": f"{sym} upcoming {r['action_type']} ex-date {r['ex_date']}{dps}",
                        "detail": "Remember T+1 settlement: hold prior to ex-date for entitlement.",
                        "in_focus": sym in focus,
                    }
                )

        if "announcements" in tables:
            ann_rows = conn.execute(
                "SELECT symbol, category, title, published_date, source_url FROM announcements ORDER BY published_date DESC, id DESC LIMIT 10"
            ).fetchall()
            for r in ann_rows:
                sym = str(r["symbol"]).upper()
                if sym in focus or str(r["category"]) in {"results", "insider_trade", "corporate_action"}:
                    notices.append(
                        {
                            "kind": "filing",
                            "severity": "high" if sym in focus else "medium",
                            "symbol": sym,
                            "title": f"{sym} filing [{r['category']}]: {r['title']}",
                            "detail": f"Published {r['published_date']}",
                            "source_url": r["source_url"] or "",
                            "in_focus": sym in focus,
                        }
                    )

        if "alert_events" in tables:
            ev_rows = conn.execute(
                "SELECT rule_type, symbol, message, triggered_at FROM alert_events ORDER BY id DESC LIMIT 6"
            ).fetchall()
            for r in ev_rows:
                sym = str(r["symbol"] or "").upper() or None
                notices.append(
                    {
                        "kind": "alert",
                        "severity": "high",
                        "symbol": sym,
                        "title": f"Alert ({r['rule_type']}): {r['message']}",
                        "detail": f"Triggered {r['triggered_at']}",
                        "in_focus": bool(sym and sym in focus),
                    }
                )

    sev_rank = {"high": 0, "medium": 1, "low": 2}
    notices.sort(key=lambda x: (0 if x.get("in_focus") else 1, sev_rank.get(x.get("severity", "medium"), 2)))

    news_payload = list_news(db_path=db_path, relevant_only=True, limit=30)

    return {
        "generated_at": _now_iso(),
        "refresh": refresh_info,
        "held_symbols": sorted(held),
        "watched_symbols": sorted(watched),
        "notices": notices[:30],
        "news": news_payload["items"],
        "news_last_fetched_at": news_payload["last_fetched_at"],
    }
