# How to Use the PSX Analyzer

This guide explains what you can see and do in the app, in plain language. It is for exploring market activity, comparing companies and sectors, and understanding what information is available—not for making guaranteed predictions or investment recommendations. For installation, configuration, and software design, see the [project README](../README.md).

## Getting around

The app is organized as seven workspaces in the left sidebar. They share the same collected market information, and most selections let you move from a broad market view toward an individual sector or stock.

### Sidebar controls

- **Workspace** switches between Market Overview, Market Map, Sectors, Stock View, Compare, Screener, and Data & Coverage.
- **Ticker or company** is available from every workspace. Search by ticker, company name, or sector, choose a result, and press **Open Stock View** to open that stock's report. Stocks selected in tables and maps also open in the same Stock View.
- **Quick range** selects `1D`, `5D`, `1M`, `3M`, `6M`, `YTD`, `1Y`, `3Y`, `5Y`, `Max`, or `Custom`. Custom dates are selected with the calendar control. Each page has its own range selection; **Sync ranges across pages** makes the other page ranges follow the current selection.
- **Compare tray** lists stocks and sectors added with a `＋` action. Remove an item with `×`; press **Open Compare (n)** to see the full comparison workspace. The tray is reflected in the URL so it can survive navigation or a copied link.
- **Refresh market snapshot** requests a current PSX screener snapshot. Each data-driven workspace also shows an **As of** timestamp and has its own **Refresh snapshot** button. If the background worker is active, the request is queued so it can respect its request spacing.

The URL records the current page and range, custom dates, selected company or sector, Compare tray, global search, and selected company chart type/price overlays when those values are present. Not every table filter or widget choice is encoded in the URL.

## Workspaces

### 1. Market Overview

Use this as the starting point for a market-wide read or a selected historical period.

- **Market universe** changes the rows included: all PSX equities, instruments traded today, or stocks currently in the Compare tray.
- **Breadth filter for the report** focuses market tables and sector summaries on all stocks, advancers, decliners, or unchanged stocks.
- **Market breadth** shows an advancer/decliner/unchanged donut for `1D`. For longer ranges it shows cumulative advances minus declines and an up/down share-volume ratio over time. Selecting a date on the historical chart applies that session to the other report widgets; **Clear date filter** removes that selection.
- **Sector performance** can rank sectors by average constituent return, latest-snapshot market capitalization, share of advancing constituents, 30-day average volume, or estimated traded value. Selecting a sector opens its detailed report.
- **Market-map preview** sizes stock tiles by market cap and colors them by selected-range return. Select a tile, then choose **Open** or **＋ Add … to Compare**.
- **Market internals** shows daily synthetic equal- and cap-weighted market return cards for `1D`. For a multi-day range it plots synthetic market-proxy return lines using up to 80 of the largest current snapshot symbols.
- **Movers** provides gainers and decliners tables. Set **Top N**, sector, price, market-cap, and minimum 30-day average-volume filters to narrow them.
- **Most active and highest volatility** is an optional, explicitly enabled calculation. It ranks estimated value traded (latest price multiplied by 30-day average shares) and annualized realized volatility from saved daily closes.
- **52-week extremes** is also opt-in because it reads saved daily history. It lists shares at or near their saved 52-week high and low.
- **Full market snapshot** shows the currently available screener rows and is useful for searching, sorting, filtering, and exporting the snapshot.

### 2. Market Map

The Market Map is a treemap of stocks grouped by sector, or a flat treemap without sector grouping. Use it to scan concentration and performance, then select a tile to open the corresponding stock or sector.

- **Universe** filters to all equities, today's active instruments, or Compare-tray stocks.
- **Size blocks by** offers market cap, estimated daily value, 30-day average volume, or free float.
- **Color blocks by** offers selected-range return, daily change, 1-year volatility, RSI-14, distance from SMA-50, P/E, or dividend yield. Metrics that require history are calculated from locally saved daily prices.
- **Group blocks** switches between `Sector → stock` and `All stocks`.
- **Highlight ticker / sector** dims non-matching tiles while keeping them in the map.
- **Color scale threshold** controls the positive/negative return scale for return-like metrics.
- Select a tile, then use **Open …** to navigate or **＋ Add … to Compare** to keep it in the tray.
- **Map constituents** provides the data behind the treemap as a table.

The public source does not supply a consistent industry hierarchy, so an industry layer is not available.

### 3. Sectors

Start at **Select a sector** to see a sortable sector ranking with range return, market capitalization, advancing share, average volume, and constituent count. Choose a specific sector to open its report.

A sector report includes:

- **Summary cards** for constituent count, average constituent return over the selected range, aggregate current market cap, average P/E, average dividend yield, and advancing share.
- **Synthetic sector index** plotting an equal-weighted or current-market-cap-weighted series. The benchmark selector can overlay the synthetic market or another sector. These are computed comparisons, not official PSX index histories.
- **Sector breadth** with counts above the 50- and 200-session moving averages and near 52-week highs/lows, when enough daily history is saved.
- **Industry breakdown** explains that no reliable industry hierarchy is available from the connected source.
- **Constituent correlation** displays a return-correlation heatmap for the largest 10, 20, or 50 constituents that have sufficient shared history.
- **Constituents**, **Sector leaders**, and **Sector laggards** tables include available prices, range returns, average volume, market cap, P/E, dividend yield, and saved 52-week levels/distances.
- **＋ Add this sector to Compare** places the sector in the persistent tray.

Constituents are based on the latest sector labels. Sector history is therefore a synthetic series using current membership; it is not a point-in-time historical membership reconstruction.

### 4. Stock View

Choose a stock through the global search, a selected table row's **Open Stock View** action, or a map tile. The page shows the current snapshot values where available and saved daily price history.

- **＋ Add … to Compare** adds this stock to the tray.
- **Chart type** switches between candlestick, line, and daily bars when the required OHLC fields exist.
- **Price scale** switches between linear and logarithmic.
- **Price overlays** independently adds SMA-20, SMA-50, SMA-200, EMA-20, and Bollinger Bands.
- **RSI panel**, **MACD panel**, and **Stochastic panel** show or hide technical panels below price and volume.
- The price chart and volume chart share the timeline; use the chart toolbar and range slider to zoom or pan. The Plotly camera button exports a PNG. Clicking a legend item hides or restores that series.
- **Add a peer comparison overlay** compares a same-sector stock after rebasing closes to a common starting value. Its `＋ Compare …` button adds that peer to the tray.
- **Returns vs sector and market** compares 1D through 5Y stock performance with a calculated sector series and a market reference built from a basket of large stocks.
- **Peer leaders** lists same-sector names over the selected range.
- **Seasonality · monthly return heatmap** compares historical monthly returns by year and month.
- **Daily OHLCV history** shows the selected-range daily bars.
- **Optional AI analysis** only runs after **Generate analysis** is pressed. It uses a short summary of this stock's observed price and chart indicators together with the question you enter. It is not a forecast or investment recommendation.

The source does not currently provide dependable earnings or dividend calendars, so event markers are not shown. Company details that are not available in the source are left blank rather than guessed. This page is focused on the selected stock; its charts, history, statistics, and AI summary concern that stock only.

### 5. Compare

The Compare page combines stocks and sectors collected from any workspace.

- **Add to this comparison** selects ticker or sector tokens; **Add selected entities** puts them into the tray.
- **Sector weighting** controls whether each sector series is equally or market-cap weighted.
- With `1D`, the page compares available snapshot returns as a bar chart. With a historical range, it plots each selected entity's synthetic/stock return series from a 0% baseline.
- **Comparison summary** lists the latest available return for each plotted series.
- **Remove** deletes a specific item from the tray.

Entities with no price history for the selected range cannot be drawn. Sector lines inherit the current-membership limitation described above.

### 6. Screener

Use Screener to narrow the latest available market snapshot by source-provided fields and selected-range performance.

- **Sectors** and **Traded today only** narrow the universe.
- **Add 52-week metrics** calculates high/low data from saved daily prices.
- **Sort by**, **Ascending**, and **Results** control ordering and result count.
- **Fundamental and liquidity filters** include minimum price, market cap, 30-day average volume, minimum dividend yield, range-return bounds, and an optional maximum P/E. Missing P/E values are retained when a maximum P/E is set, because a missing value is not evidence that the instrument violates the limit.
- Use the table's search, column filter, header sorting, column chooser, and **Download CSV** actions to inspect or export results.
- **Send current results to Market Map** adds the displayed result symbols to the Compare tray and opens the Market Map with its universe set to those tray stocks.

This is a snapshot-based screener; it cannot screen against historical fundamentals that PSX did not publish or that the app did not collect.

### 7. Data & Coverage

This workspace answers what the app has collected and where gaps remain.

- The top cards and **History coverage** bar summarize the directory, equities with daily bars, equities without bars, debt listings, and anomaly-flagged bars.
- **Backfill progress** shows the latest sync run's status, completed/expected symbols, issues, and snapshot rows. A chart compares recent sync runs.
- **Latest run issues** lists any symbol or data request that failed; **Recent sync runs** expands to earlier run details.
- **Instrument directory** can be searched by symbol, company, or sector and filtered to no-history or anomaly-flagged instruments.
- **Debt-market schedules** displays the latest saved debt-market tables when present.

The coverage report is a transparency tool, not proof of completeness: an upstream response can omit records even when a request succeeds.

## Tables, charts, and navigation

### Tables

Shared tables support text search across their data, a selected-column filter (text match or numeric comparison), sorting by a chosen column and direction, adjustable rows per page, page navigation, a **Columns** chooser, and **Download CSV**. The **Filter · active** label shows when a filter is in use, and **Clear search and filters** resets the table. The result count shows how many rows match. CSV export includes all rows matching the current search and filter, across pages, using the visible columns. Select one or more rows to reveal actions such as **Open Stock View** or **Add … to Compare**. Selecting a row does not navigate until you press its action button.

### Charts and breadcrumbs

Charts use Plotly controls for hover details, zoom/pan, legend toggling, and PNG export. Some time-series charts include a range slider; not every chart has a time axis. A chart selection may reveal **Open** and **＋ Add to Compare** actions. Breadcrumbs lead back to the market or sector parent where available.

Refreshing a snapshot updates the current snapshot data; it does not fill every historical gap immediately. Historical bars are loaded by the background backfill worker and can appear as that work progresses.

## Reports you can create

The app supports on-screen, date-range reports and CSV exports from its tables:

1. **Market breadth report** — daily advancers/decliners/unchanged or historical cumulative A/D and up/down volume ratio.
2. **Sector ranking report** — selected-range return and snapshot-level size, activity, or advancing share by sector.
3. **Market movers report** — filtered gainers/decliners plus optional activity, volatility, and 52-week extremes.
4. **Market map report** — treemap concentration/performance with selectable size/color metrics and a corresponding constituents table.
5. **Sector report** — synthetic weighted trend and benchmark, breadth, correlation, constituent fundamentals, leaders, and laggards.
6. **Stock report** — price/volume, technical indicators, returns versus calculated references, peer comparison, monthly seasonality, and daily OHLCV.
7. **Cross-entity comparison** — stock and sector returns on the same view for the selected range.
8. **Screening report** — filtered snapshot results with export.
9. **Data-quality and coverage report** — directory coverage, sync progress, gaps, issues, and flagged bars.
10. **Optional AI commentary** — an explicitly requested descriptive summary for a stock; it is not automatically generated.

These are interactive views, not a document publisher. Export the visible table data as CSV for offline analysis; charts can be saved as PNG from the chart toolbar.

## What the charts mean

- **Price and volume charts** show how a stock's closing price and daily trading activity changed over time. Candlesticks show the day's opening, high, low, and close together.
- **Moving-average lines** smooth the price path over different time windows. They help compare a stock's recent direction with its longer-term movement; they do not predict what happens next.
- **Bollinger Bands** add a changing upper and lower range around a recent average. They provide context for how far price has moved relative to its recent behavior.
- **RSI and Stochastic panels** summarize recent momentum on bounded scales. Their values are context, not automatic buy or sell signals.
- **MACD** compares two smoothed price trends and shows when their relationship changes.
- **Volatility** describes how widely prices have moved; **drawdown** shows how far a price has fallen from a previous high.
- **Breadth** counts how many tracked stocks rose, fell, or stayed unchanged. A rising market index alongside weak breadth can mean a small number of large stocks are carrying the market.
- **Correlation** describes how similarly two stocks' historical returns moved. A high correlation does not mean one stock caused the other's movement.

Returns use the first and last saved prices available inside a selected period, so missing sessions can affect the comparison. A `1D` view uses the latest snapshot's daily move when available.

## What the information can and cannot tell you

The app uses information made available through the PSX public portal. Its history is daily rather than intraday, and the public source does not provide a dependable industry breakdown, official historical index series, or complete company event calendars. A calculated sector or market reference is only a way to compare available stocks; it is not an official PSX index.

The number of stocks, sector assignments, and company details in a snapshot can change. Some historical prices may be missing or flagged for unusual values. Data & Coverage makes known gaps visible, but a successful update cannot prove the public source itself contains every record.

AI commentary is optional and appears only after you ask for it. It is a short description of the selected stock and the available data—not personalized advice, a guarantee, or a recommendation.

Use the views as a way to ask better questions of the available data. Check dates, compare more than one measure, and treat incomplete history or missing company details as uncertainty rather than as evidence.
