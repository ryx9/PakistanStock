# Pakistan Stock Exchange Market Explorer

A local-first Streamlit application for PSX market data collection, persistence, screening, analysis, comparison, and visualization. It provides Market Overview, Market Map, Sectors, Stock View, Compare, Screener, and Data & Coverage workspaces. For a plain-language explanation of what the pages show and how to use them, see the [user guide](docs/README.md).

## Setup

Requires Python 3.11+ and [uv](https://docs.astral.sh/uv/).

```bash
uv sync
cp .env.example .env
uv run streamlit run app.py
```

On each new dashboard session, the app requests a fresh PSX screener snapshot. If the backfill worker is running, the request is queued for it and processed with its normal request spacing; the dashboard waits for the updated snapshot and then refreshes the report. If the worker is stopped, the app fetches the snapshot directly. The worker continues its rate-limited daily history backfill independently.

The data adapter uses [`psxdata`](https://github.com/psxdata/psxdata), which reads the PSX public Data Portal and provides its symbol directory, available historical OHLCV rows, and current screener snapshot. Its source revision is pinned in `pyproject.toml` because the upstream's current 1.5.0 release is not published on PyPI. The provider has internal caching, retries, rate limiting, and OHLC validation.

Start the persistent worker below to save the directory, retrieve current screener and debt-market tables, and backfill every non-debt instrument's available daily price history. The **Data & coverage** report displays run progress, per-symbol gaps, and fetch failures. Debt listings have a current-instrument snapshot but are not treated as missing equity price histories. The quote snapshot contains rows the PSX screener makes available at retrieval time, not necessarily every listed instrument or an exchange-timestamped tick feed.

**Completeness boundary:** this uses PSX's public web data, not a licensed service-level-guaranteed feed. No free public endpoint can guarantee that PSX publishes every historical record, every listing has history, or every live quote is present. If your non-negotiable means guaranteed completeness/availability, that requires a direct PSX licensed feed or another contracted provider. This application exposes gaps and does not claim a guarantee it cannot verify. PSX/`psxdata` currently provides daily history and current snapshots, not a historical intraday archive.

The SQLite database defaults to `data/market.sqlite3`; the `psxdata` cache is kept beside it under `data/psxdata-cache`. Set `PSX_DB_PATH` to use another local path. Data stays on your machine.

## Keep the backfill and refresh worker running

```bash
mkdir -p data
uv run python -m pakistan_stock.sync_daemon >> data/psx-sync.log 2>&1
```

The worker backfills every non-debt directory symbol on startup, saves the current debt-market tables, enforces at least one second between history requests (the upstream client also has its own rate limiter and retry/backoff), refreshes the PSX screener snapshot every 15 minutes, and revisits full daily history every 24 hours. A PSX 429 stops the current history cycle and waits five minutes before retrying; five consecutive history errors also trigger a cooldown. Each symbol is saved as it completes. Use `--once` to run a single backfill and exit. The running process ID is written to `data/psx-sync.pid`; the command above records logs in `data/psx-sync.log`. Stop it by sending SIGTERM to that PID, or use Ctrl+C when running in a foreground terminal.

Do not run multiple workers: the SQLite-local lock prevents overlapping syncs. Dashboard-open snapshot requests are passed to the existing worker through a local request file and share its one-second minimum request spacing.

## Optional Groq analysis

The dashboard never calls an LLM automatically. To enable the analysis button, put your own Groq API credentials in the ignored `.env` file:

```dotenv
GROQ_KEY_1=your_key
GROQ_KEY_2=optional_fallback
GROQ_KEY_3=optional_fallback
```

Keys are tried in a rotated order and only retried for rate limiting, server, or connection failures. They are not written to SQLite or application logs. **Credentials pasted into chat or other shared systems should be revoked and replaced before use.** The LLM only receives the explicit question and a compact summary of selected instruments' latest technical indicators, not the local database.

## Architecture

- `app.py` implements the Streamlit interface, workspace state, shared table/chart controls, filters, exports, and navigation.
- `pakistan_stock/market_data.py` adapts the upstream `psxdata` client and validates symbol, history, quote, screener, and debt-market responses.
- `pakistan_stock/database.py` owns the SQLite schema, persistence, search, data loading, and sync-coverage queries.
- `pakistan_stock/analysis.py` calculates daily-price indicators and descriptive summaries.
- `pakistan_stock/reports.py` calculates historical breadth, synthetic weighted indices, and return correlations.
- `pakistan_stock/sync_daemon.py` runs the rate-limited persistent backfill and snapshot-refresh worker.
- `pakistan_stock/llm.py` provides optional Groq commentary with environment-key rotation and failover.
- `tests/` contains database, worker, indicator, and report tests.

The app and worker share a SQLite database. On a new dashboard session the app requests a fresh PSX screener snapshot; if the worker is active, it queues that request and waits for the worker to save it. Historical ranges and other calculations are loaded from the locally stored daily bars when requested. Table CSV export and Plotly chart PNG export are provided by the interface.

The available range presets and custom date inputs drive time-based reports. Selected page, range, stock/sector, company chart, and comparison state are stored in query parameters where supported; not every table filter is URL-encoded. The persistent Compare tray accumulates stocks and sectors across workspaces.

### Analysis methods

The analysis layer includes 20/50/200-session simple moving averages, EMA-20, Bollinger Bands, RSI-14, MACD, Stochastic, ATR-14, realized volatility, and drawdown. Historical returns use the first and last saved closes within the requested date bounds. The market/sector series are calculated from available constituent returns; market-cap weighting uses the latest snapshot. These are synthetic references, not official PSX indices. Details of the visible reports and controls are in the [user guide](docs/README.md).

## Data source and coverage

- [psxdata](https://github.com/psxdata/psxdata): PSX public portal symbol directory, all available daily OHLCV history, screener and sector data. The current directory and snapshot sizes are discovered at runtime, not hard-coded.
- The coverage table shows per-symbol first/last dates and session counts. The latest sync report lists every symbol that failed or returned no history.
- PSX data-quality anomaly flags are retained on each daily bar and counted per instrument; records are not silently discarded when the source flags an OHLC/date anomaly.
- The public source can change or be unavailable. Run a full sync and inspect its coverage/failure report before relying on any analysis. A clean fetch run is not proof that the upstream itself contains a complete archive.
- No historical intraday archive, dependable industry hierarchy, official historical index series, or reliable earnings/dividend event calendar is available through the current public adapter. Missing information is not fabricated.
- The database and upstream cache are local. AI commentary is never automatic; only an explicit Stock View request sends a compact price/indicator summary and the user's question to Groq.

## Documentation and checks

- [User guide](docs/README.md): non-technical explanation of each workspace, buttons, charts, table controls, available reports, and data caveats.
- Tests: `uv run pytest`
