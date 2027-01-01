# Pakistan Stock Exchange Market Explorer

A local-first **React + TypeScript + FastAPI** application for Pakistan Stock Exchange (PSX) market data collection, persistence, multi-factor stock ranking, paper trading, real-trade tracking, screening, comparison, and interactive financial visualization.

All data stays locally in SQLite (`data/market.sqlite3` in WAL mode). For a plain-language walkthrough of the original market workspaces, see the [user guide](docs/README.md).

---

## What You Can Do Right Now

### Workspaces (React SPA)

| Route | Workspace | Capabilities |
| :--- | :--- | :--- |
| `/` | **Overview** | Benchmark indices (`KSE100`, `ALLSHR`, etc.), **Market Pulse** (**Worth Noticing** radar for volume spikes/circuit locks/setups/pending CAs/filings, live Pakistani financial **PSX News** from Business Recorder/Dawn/Express Tribune with auto-tagged tickers, and **Sector Rotation** RRG quadrants), breadth filters, cap-weighted vs. median returns, sector heat/metric breakdowns, and daily movers. |
| `/picks` | **Top Picks** | **100% deterministic (no-AI)** PSX rule engine (see [PSX Rules](docs/PSX_RULES.md)) across 5 strategies (`overall`, `compounders`, `income_value`, `momentum`, `bluechip`), using split/bonus-adjusted prices, skip-month momentum (`12-1M` & `6-1M`) + 20D up/down volume, sector-relative valuation, stored ROE & OCF cash-conversion checks (circular-debt guard), PSX red-flag gating, and deterministic **Entry Setups** (`Pullback to Support`, `Base Breakout`, `Value Rebound`, `Extended / Wait`) with entry zone, stop reference, and R:R. |
| `/trading` | **Paper & Trades** | Complete **paper trading** simulation and separate **actual (live) trade tracker** with weighted-average-cost (WAC) accounting across `BUY`, `SELL`, `DIVIDEND`, `DEPOSIT`, and `WITHDRAW`. Shows net/unrealized/realized/today's P&L, after-exit-fee P&L, dividends (gross & net of WHT), fees/tax drag, win rate, avg win/loss, profit factor, largest gain & loss, unitized NAV equity curve vs. `KSE100`, underwater drawdown, diverging winners/losers chart, sector allocation donut, closed-trade loss ledger, editable trade journal, multiple named books, CSV export, live ticker quote lookup, and paper reset/re-seed. |
| `/map` | **Market Map** | Interactive treemap sized/colored by market cap, volume percentile, return magnitude, or equal weight across universes and date ranges. |
| `/sectors`, `/sectors/:sector` | **Sectors** | Sector performance comparison, synthetic equal- and cap-weighted sector indices, benchmark comparisons, and intra-sector correlation matrices. |
| `/stocks/:symbol` | **Stock View** | Candlestick/line charts with SMA-20/50/200, EMA-20, Bollinger Bands, volume/20d avg, RSI-14, MACD, Stochastic, ATR-14, realized volatility, drawdown, seasonality heatmap, anomaly bar markers, 52-week range, quick **Trade / Log** and **Compare** actions, and optional AI commentary. |
| `/compare` | **Compare** | Side-by-side multi-stock and multi-sector comparison accumulated via the persistent Compare tray drawer. |
| `/screener` | **Screener** | Filterable, sortable table across price, market cap, volume, P/E, dividend yield, period return, sector, active-today status, and 52-week ranges, with instant CSV export. |
| `/coverage` | **Data & Coverage** | Sync worker status, run history, per-symbol first/last dates, session counts, anomaly flags, missing histories, latest fetch failures, and debt-market snapshot tables. |

### Global Features
- **`⌘K` / `/` Command Palette**: jump straight to any ticker or sector.
- **Global Range Controls**: `1D`, `5D`, `1M`, `3M`, `6M`, `YTD`, `1Y`, `3Y`, `5Y`, `Max`, and `Custom` dates, with optional **Sync ranges** across workspaces.
- **Persistent Compare Tray Drawer**: collect stocks and sectors from any workspace (persisted in URL and `localStorage`).
- **On-Demand Snapshot Refresh**: top-bar **Refresh** queues a fresh PSX screener snapshot through the sync worker if running, or fetches directly if stopped.
- **Optional Tool-Using AI Research Agent**: explicitly triggered Q&A (`market`, `sector`, `stock`, or `compare`) powered by Groq with **8 live read-only SQLite tools** (deep dive, top picks, sector rotation/macro, portfolio summary, pre-trade risk check, news & radar, custom market screen, dividends & tax) and a visible tool trace — never runs automatically.
- **Exports**: client-side CSV export on tables/ledgers and high-DPI PNG export on every Apache ECharts chart.

---

### Deterministic Ranking Details (`/picks`)

Implemented in `pakistan_stock/rankings.py` with no LLM calls:

- **Strategies**:
  - **Best Overall Conviction (`overall`)** — balanced across all 5 pillars (25% momentum, 22% risk-adjusted, 23% value/income, 15% liquidity/scale, 15% trend).
  - **Risk-Adjusted Compounders (`compounders`)** — favors smooth returns and shallow 1Y drawdowns (35% risk-adjusted).
  - **Dividend & Value Fortress (`income_value`)** — low-P/E cash generators with trend/risk floors (45% value/income).
  - **Momentum & Alpha Leaders (`momentum`)** — strongest 1M–1Y `KSE100` outperformers near 52W highs (42% momentum, 20% trend).
  - **KSE-100 Core Blue-Chips (`bluechip`)** — restricts to `KSE100` benchmark constituents.
- **Filters & Trap Exclusion**: drops non-equity issues (debt/ETF/GEM/rights/preference), Non-Compliant (`NC`) counters, sub-PKR 5 penny stocks, illiquid names (`< 10k` avg volume or `< PKR 250k` daily turnover on full boards), insufficient history, and unadjusted corporate-action outliers (`> 40%` single-day jumps).

---

### Paper Trading & Live Trade Tracker (`/trading`)

Implemented in `pakistan_stock/trading.py` and persisted in `portfolios` and `trades` SQLite tables:

- **Default Books** (created automatically on startup for `data/market.sqlite3`):
  - **`Paper — 4 Lac Core`** (`paper`, `PKR 400,000` initial cash) — pre-seeded with the 4-stock Dec 22 core (`POL`, `MEBL`, `FFC`, `ILP`) including `0.15%` entry brokerage/CDC levies.
  - **`Actual Trades`** (`live`, starts empty) — tracks your real PSX executions separately from paper trades.
- **Accounting & Loss Visibility**:
  - Weighted-average cost basis (buy fees and taxes capitalized into average cost).
  - Live reconciliation to the latest PSX snapshot or EOD close (without stamping weekend/holiday snapshot dates onto unchanged Friday closes).
  - Rejects selling more shares than held, deleting a `BUY` that breaks a later `SELL`, and overspending cash in **paper** mode. **Live** mode lets you log fills before deposits and flags negative cash until funded.
  - Tracks **estimated exit fees**, **net P&L after exit fees**, **dividend WHT**, **underwater drawdown % & PKR**, **unitized NAV return %** (immune to deposit/withdrawal spikes), and **alpha vs. `KSE100`**.
  - Supports creating multiple custom paper/live books, editing default fee (`bps`) and dividend WHT (`%`), resetting paper books (empty or re-seeded), and exporting positions, closed trades, or journals to CSV.
  - Deep-link support: `/trading?symbol=POL&mode=paper` opens the trade ticket pre-filled with the ticker and latest quote.

---

## Setup & Running Locally

Requires **Python 3.11+**, [uv](https://docs.astral.sh/uv/), and **Node.js 20+** (to build or develop the frontend).

```bash
uv sync
cp .env.example .env

# Build the React frontend once (served directly by FastAPI)
cd frontend && npm install && npm run build && cd ..

# Start the web application (API + React SPA)
uv run uvicorn pakistan_stock.api:app --host 127.0.0.1 --port 8000
```

Open **http://127.0.0.1:8000** in your browser (or directly `/picks` and `/trading`).

### Development Mode (Hot Reload)

```bash
# Terminal 1 — FastAPI API
uv run uvicorn pakistan_stock.api:app --reload --port 8000

# Terminal 2 — Vite dev server
cd frontend && npm run dev
```

*(The legacy Streamlit entrypoint `uv run streamlit run app.py` remains in the repository.)*

---

## Background Sync & Snapshot Worker

The worker populates the instrument directory, saves debt-market tables, ingests benchmark indices (`index_prices`), backfills daily equity OHLCV history, and refreshes the PSX screener snapshot every 15 minutes (revisiting full history every 24 hours).

```bash
mkdir -p data
uv run python -m pakistan_stock.sync_daemon >> data/psx-sync.log 2>&1
```

- Use `--once` to run a single backfill cycle and exit.
- Enforces at least 1 second between history requests (in addition to `psxdata`'s internal limiter/retries); a PSX `429` or 5 consecutive history errors triggers a 5-minute cooldown.
- Uses a SQLite-local lock so overlapping workers cannot run. The active PID is stored in `data/psx-sync.pid`; stop with `SIGTERM` or `Ctrl+C`.

### Optional systemd User Service (Linux)

A unit file is included at `deploy/psx-sync.service`:

```bash
mkdir -p ~/.config/systemd/user
cp deploy/psx-sync.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now psx-sync.service
```

Check status or stop it with `systemctl --user status psx-sync.service` / `systemctl --user stop psx-sync.service`. *(Update paths in the unit file if the repo is cloned outside `/home/rixx/Projects/Personal/PakistanStock`.)*

### Scheduled Daily Maintenance Runner (Backup + Scans + Alerts)

A single daily pipeline (`pakistan_stock/scheduler.py`) runs encrypted SQLite backup → corporate-action scans (announcements & price jumps, queued as `detected`) → survivorship check → alert evaluation & delivery retries, recording each run in `scheduled_runs`:

```bash
uv run python -m pakistan_stock.scheduler
```

Optional systemd timer units are included at `deploy/psx-daily.service` and `deploy/psx-daily.timer` (weekday 18:30 post-close). You can also trigger or inspect runs from `/ops` → **Backups**.

---

## Configuration & Environment Variables

Put overrides in `.env` (git-ignored):

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `PSX_DB_PATH` | `data/market.sqlite3` | Path to the local SQLite database (`psxdata` cache sits beside it under `data/psxdata-cache`). |
| `GROQ_KEY_1` .. `GROQ_KEY_10` | *(unset)* | Optional Groq API keys for the AI Analyst (rotated with failover on rate-limit/server/connection errors). |
| `GROQ_API_KEY` | *(unset)* | Optional single-key fallback if numbered `GROQ_KEY_*` vars are not set. |
| `GROQ_MODEL` | `openai/gpt-oss-20b` | Optional model override (fallback preference: `qwen/qwen3.8-27b`). |

**AI privacy note:** The app never calls an LLM automatically. Only an explicit message in Stock View or the AI Analyst drawer sends a compact, token-budgeted context summary and your question to Groq. API keys are never written to SQLite or logs.

---

## REST API Reference

All endpoints are served by `pakistan_stock/api.py` (interactive OpenAPI docs at `http://127.0.0.1:8000/docs`):

- **Health, Catalog & Refresh**: `GET /api/health`, `GET /api/catalog`, `POST /api/snapshot/refresh`, `GET /api/snapshot/refresh-status`
- **Market Analytics**: `GET /api/overview`, `GET /api/map`, `GET /api/sectors`, `GET /api/sectors/{sector_name}`, `GET /api/stocks/{symbol}`, `GET /api/compare`, `GET /api/screener`, `GET /api/coverage`
- **Deterministic Picks & Market Pulse**: `GET /api/picks`, `GET /api/sector-rotation`, `GET /api/radar`, `GET /api/news`, `POST /api/news/refresh`, `POST /api/news`
- **Paper & Live Trading**:
  - `GET /api/trading/quote/{symbol}`
  - `GET /api/portfolios`, `POST /api/portfolios`, `GET /api/portfolios/{portfolio_id}`, `PATCH /api/portfolios/{portfolio_id}`, `DELETE /api/portfolios/{portfolio_id}`
  - `POST /api/portfolios/{portfolio_id}/trades`, `PUT /api/portfolios/{portfolio_id}/trades/{trade_id}`, `DELETE /api/portfolios/{portfolio_id}/trades/{trade_id}`
  - `POST /api/portfolios/{portfolio_id}/reset`, `POST /api/portfolios/{portfolio_id}/seed-recommended`
- **Optional AI Analyst**: `GET /api/ai/status`, `POST /api/ai/analyze`, `POST /api/stocks/{symbol}/analyze`

---

## Architecture

- `frontend/` — React 19, TypeScript, Vite, Tailwind CSS, TanStack Query, React Router, and Apache ECharts SPA (`Overview`, `Top Picks`, `Paper & Trades`, `Market Map`, `Sectors`, `Stock View`, `Compare`, `Screener`, `Data & Coverage`).
- `pakistan_stock/api.py` — FastAPI JSON API, resilient quote/history reconciliation, snapshot refresh coordination, and static serving for `frontend/dist/`.
- `pakistan_stock/database.py` — SQLite WAL-mode schema (`instruments`, `prices`, `index_prices`, `quote_snapshots`, `market_snapshot_rows`, `debt_market_rows`, `sync_runs`, `sync_failures`, `portfolios`, `trades`), search, loading, and CRUD helpers.
- `pakistan_stock/rankings.py` — deterministic multi-factor scoring and trap-filtering engine for `/picks`.
- `pakistan_stock/trading.py` — WAC paper/live portfolio accounting, trade validation, equity curve, drawdown, closed-trade stats, and quote lookup for `/trading`.
- `pakistan_stock/market_data.py` — adapter around pinned [`psxdata`](https://github.com/psxdata/psxdata) for the PSX public Data Portal directory, daily OHLCV history, indices, screener snapshots, and debt-market tables.
- `pakistan_stock/analysis.py` — technical indicators (SMA-20/50/200, EMA-20, Bollinger Bands, RSI-14, MACD, Stochastic, ATR-14, realized volatility, drawdown).
- `pakistan_stock/reports.py` — historical breadth, synthetic equal/cap-weighted indices, and return correlation matrices.
- `pakistan_stock/sync_daemon.py` — persistent rate-limited backfill and snapshot-refresh daemon.
- `pakistan_stock/llm.py` — optional Groq client with key rotation, model fallback, and prompt token-budget caps.
- `deploy/psx-sync.service` — sample systemd user unit for the sync worker.
- `app.py` — legacy Streamlit interface.
- `tests/` — pytest suite covering API endpoints, rankings, paper/live trading accounting, database, worker, indicators, and reports.

---

## Data Source & Completeness Caveats

- Data comes from PSX's public web portal via [`psxdata`](https://github.com/psxdata/psxdata) (pinned by commit in `pyproject.toml`), not a licensed SLA-backed exchange feed.
- Historical coverage is daily OHLCV plus current screener/debt snapshots — not a historical intraday tick archive or a guaranteed corporate-action/dividend event calendar.
- Stale history bars are reconciled against the latest live snapshot where needed, corporate-action jumps (`> 40%` single-day moves) are flagged/filtered in rankings, and anomaly flags from the source are preserved rather than silently deleted.
- Always inspect **Data & Coverage** (`/coverage`) before relying on any historical screen or ranking. Rankings and simulated portfolios are quantitative research tools, not licensed financial advice.

---

## Verification & Checks

```bash
# Backend unit & API tests
uv run pytest -v

# Frontend TypeScript check + production build
npm --prefix frontend run build
```
