from __future__ import annotations

import html
import os
from datetime import date, datetime, timedelta, timezone

import numpy as np
import pandas as pd
import plotly.express as px
import plotly.graph_objects as go
import streamlit as st
from plotly.subplots import make_subplots

from pakistan_stock.analysis import add_indicators, summarize
from pakistan_stock.database import (
    DEFAULT_DB_PATH,
    initialize,
    load_coverage,
    load_latest_debt_market_snapshot,
    load_latest_market_snapshot,
    load_market_breadth,
    load_prices,
    load_sync_failures,
    load_sync_runs,
    load_symbol_range_performance,
    save_market_snapshot,
    search_instruments,
)
from pakistan_stock.llm import GroqAnalyzer
from pakistan_stock.market_data import PSXDataProvider
from pakistan_stock.reports import (
    build_market_breadth,
    build_weighted_index,
    correlation_matrix,
)
from pakistan_stock.sync_daemon import (
    acquire_sync_lock,
    request_market_snapshot_refresh,
)


PAGE_OPTIONS = [
    "Market Overview",
    "Market Map",
    "Sectors",
    "Stock View",
    "Compare",
    "Screener",
    "Data & Coverage",
]
RANGE_OPTIONS = ["1D", "5D", "1M", "3M", "6M", "YTD", "1Y", "3Y", "5Y", "Max", "Custom"]
RANGE_DAYS = {"1M": 30, "3M": 91, "6M": 183, "1Y": 365, "3Y": 1095, "5Y": 1826}
PAGE_DEFAULT_RANGE = {
    "Market Overview": "1D",
    "Market Map": "1D",
    "Sectors": "1Y",
    "Stock View": "1Y",
    "Compare": "1Y",
    "Screener": "1D",
    "Data & Coverage": "1Y",
}

st.set_page_config(
    page_title="PSX Ultimate Market Analyzer",
    page_icon="📈",
    layout="wide",
    initial_sidebar_state="expanded",
)
st.markdown(
    """
    <style>
    :root { --ink:#e7f0f3; --muted:#91a6b0; --line:rgba(165,195,205,.14); }
    .stApp {
        background:
          radial-gradient(ellipse at 86% -8%, rgba(32,113,107,.16), transparent 34%),
          linear-gradient(180deg,#09141c 0%,#081119 100%);
        color:var(--ink);
    }
    [data-testid="stHeader"] { background:rgba(8,18,26,.76); }
    [data-testid="stSidebar"] { background:#0d1922; border-right:1px solid var(--line); }
    .block-container { max-width:1580px; padding-top:1.2rem; padding-bottom:3rem; }
    [data-testid="stMetric"] {
      background:linear-gradient(145deg,#12242e,#0e1c25);
      border:1px solid var(--line); border-radius:14px; padding:15px 17px;
    }
    div[data-testid="stPlotlyChart"],div[data-testid="stDataFrame"] {
      border:1px solid var(--line); border-radius:13px; overflow:hidden;
    }
    h1,h2,h3 { letter-spacing:-.03em; }
    .muted { color:#91a6b0; font-size:.82rem; }
    .pill {
      display:inline-block; padding:4px 9px; margin-right:4px;
      border:1px solid rgba(100,190,170,.28); border-radius:99px;
      color:#8ee5ca; font-size:.73rem;
    }
    </style>
    """,
    unsafe_allow_html=True,
)


def _finite(value: object) -> float | None:
    try:
        numeric = float(value)
    except (TypeError, ValueError):
        return None
    return numeric if pd.notna(numeric) else None


def _number(value: object, decimals: int = 2) -> str:
    numeric = _finite(value)
    return "—" if numeric is None else f"{numeric:,.{decimals}f}"


def _percent(value: object) -> str:
    numeric = _finite(value)
    return "—" if numeric is None else f"{numeric:+.2f}%"


def _weighted_snapshot_return(frame: pd.DataFrame) -> float | None:
    if frame.empty or not {"change_pct", "market_cap"}.issubset(frame.columns):
        return None
    changes = pd.to_numeric(frame["change_pct"], errors="coerce")
    weights = pd.to_numeric(frame["market_cap"], errors="coerce").clip(lower=0)
    valid = changes.notna() & weights.notna()
    if not valid.any():
        return None
    if weights[valid].sum() <= 0:
        return float(changes[valid].mean())
    return float(np.average(changes[valid], weights=weights[valid]))


def _snapshot_timestamp(frame: pd.DataFrame) -> pd.Timestamp | None:
    if frame.empty or "_retrieved_at" not in frame:
        return None
    try:
        return pd.to_datetime(frame["_retrieved_at"].iloc[0], utc=True)
    except (TypeError, ValueError):
        return None


def _freshness(frame: pd.DataFrame) -> str:
    observed = _snapshot_timestamp(frame)
    if observed is None:
        return "No market snapshot"
    local = observed.tz_convert("Asia/Karachi")
    age = max(0, int((pd.Timestamp.now(tz="UTC") - observed).total_seconds() // 60))
    today = "today" if local.date() == pd.Timestamp.now(tz="Asia/Karachi").date() else "last available"
    return f"{today} · {local:%Y-%m-%d %H:%M} PKT · {age}m ago"


def _section(title: str, hint: str = "") -> None:
    if hint:
        st.markdown(f"### {title} <span class='muted'>{html.escape(hint)}</span>", unsafe_allow_html=True)
    else:
        st.markdown(f"### {title}")


@st.cache_data(ttl=45, max_entries=96, show_spinner="Loading saved price history…")
def _cached_prices(symbols: tuple[str, ...], start: str | None, end: str | None) -> pd.DataFrame:
    return load_prices(list(symbols), start, end)


def _prices(symbols: list[str], start: str | None, end: str | None) -> pd.DataFrame:
    return _cached_prices(tuple(sorted(set(symbols))), start, end)


@st.cache_data(ttl=45, max_entries=96, show_spinner="Calculating market breadth…")
def _cached_market_breadth(symbols: tuple[str, ...], start: str, end: str) -> pd.DataFrame:
    return load_market_breadth(list(symbols), start, end)


@st.cache_data(ttl=45, max_entries=96, show_spinner="Calculating range returns…")
def _cached_range_performance(symbols: tuple[str, ...], start: str, end: str) -> pd.DataFrame:
    return load_symbol_range_performance(list(symbols), start, end)


def _range_performance(symbols: list[str], start: str, end: str) -> pd.DataFrame:
    return _cached_range_performance(tuple(sorted(set(symbols))), start, end)


def _worker_alive() -> bool:
    pid_file = DEFAULT_DB_PATH.parent / "psx-sync.pid"
    try:
        os.kill(int(pid_file.read_text(encoding="utf-8").strip()), 0)
    except (OSError, ValueError):
        return False
    return True


def _queue_refresh() -> None:
    requested_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
    st.session_state["snapshot_requested_at"] = requested_at
    try:
        if _worker_alive():
            request_market_snapshot_refresh()
            st.session_state["snapshot_refresh_state"] = "queued"
        else:
            with acquire_sync_lock():
                count = save_market_snapshot(PSXDataProvider().market_snapshot())
            st.session_state["snapshot_refresh_state"] = f"complete:{count}"
    except RuntimeError as error:
        if "already running" in str(error):
            request_market_snapshot_refresh()
            st.session_state["snapshot_refresh_state"] = "queued"
        else:
            st.session_state["snapshot_refresh_state"] = f"error:{error}"
    except Exception as error:
        st.session_state["snapshot_refresh_state"] = f"error:{error}"


def _ensure_startup_refresh() -> None:
    if st.session_state.get("startup_refresh_checked"):
        return
    st.session_state["startup_refresh_checked"] = True
    _queue_refresh()


@st.fragment(run_every="2s")
def _watch_snapshot_refresh() -> None:
    if st.session_state.get("snapshot_refresh_state") != "queued":
        return
    snapshot = load_latest_market_snapshot()
    latest = _snapshot_timestamp(snapshot)
    requested = pd.to_datetime(st.session_state["snapshot_requested_at"], utc=True)
    if latest is not None and latest >= requested:
        st.session_state["snapshot_refresh_state"] = "complete"
        st.rerun(scope="app")
    if (pd.Timestamp.now(tz="UTC") - requested).total_seconds() > 60:
        st.session_state["snapshot_refresh_state"] = "timeout"
        st.rerun(scope="app")


def _range_bounds(
    preset: str, custom: tuple[date, date] | date, first_date: str | None
) -> tuple[str, str]:
    today = date.today()
    if preset == "Max":
        return first_date or "1990-01-01", today.isoformat()
    if preset == "YTD":
        return date(today.year, 1, 1).isoformat(), today.isoformat()
    if preset == "Custom":
        if isinstance(custom, tuple) and len(custom) == 2:
            left, right = custom
            return min(left, right).isoformat(), max(left, right).isoformat()
        return today.isoformat(), today.isoformat()
    if preset == "1D":
        return today.isoformat(), today.isoformat()
    if preset == "5D":
        return (today - timedelta(days=7)).isoformat(), today.isoformat()
    return (today - timedelta(days=RANGE_DAYS[preset])).isoformat(), today.isoformat()


def _chart_style(fig: go.Figure, height: int = 360) -> go.Figure:
    fig.update_layout(
        height=height,
        paper_bgcolor="rgba(0,0,0,0)",
        plot_bgcolor="rgba(0,0,0,0)",
        font={"color": "#c7d5db", "family": "Inter, sans-serif", "size": 11},
        margin={"l": 12, "r": 14, "t": 46, "b": 12},
        hoverlabel={"bgcolor": "#132630", "font": {"color": "#f0f5f6"}},
        legend={"orientation": "h", "y": 1.1, "x": 0},
    )
    fig.update_xaxes(showgrid=False, zeroline=False, linecolor="rgba(165,195,205,.15)")
    fig.update_yaxes(showgrid=True, gridcolor="rgba(160,190,200,.12)", zeroline=False)
    return fig


def _plot(fig: go.Figure, key: str, selectable: bool = False, height: int | None = None):
    config = {
        "displaylogo": False,
        "scrollZoom": True,
        "toImageButtonOptions": {"format": "png", "filename": key, "scale": 2},
    }
    if selectable:
        event = st.plotly_chart(
            fig,
            key=key,
            on_select="rerun",
            selection_mode="points",
            config=config,
            width="stretch",
            height=height or "content",
        )
        return list(event.selection.points)
    st.plotly_chart(
        fig,
        key=key,
        config=config,
        width="stretch",
        height=height or "content",
    )
    return []


def _csv_bytes(frame: pd.DataFrame) -> bytes:
    safe = frame.copy()
    for column in safe.select_dtypes(include=["object", "string"]).columns:
        safe[column] = safe[column].map(
            lambda value: "'" + value if isinstance(value, str) and value.lstrip().startswith(("=", "+", "-", "@"))
            else value
        )
    return safe.to_csv(index=False).encode("utf-8-sig")


def _add_to_compare(kind: str, value: str) -> None:
    token = f"{kind}:{value}"
    tray = list(st.session_state.get("compare_tray", []))
    if token not in tray:
        tray.append(token)
    st.session_state["compare_tray"] = tray


def _page_to(page: str, symbol: str | None = None, sector: str | None = None) -> None:
    if page in PAGE_OPTIONS:
        st.session_state["_pending_navigation"] = {
            "page": page,
            "symbol": symbol,
            "sector": sector,
        }


def _clear_table_filters(key: str) -> None:
    st.session_state[f"{key}_search"] = ""
    st.session_state[f"{key}_filter_column"] = "No column filter"
    st.session_state[f"{key}_filter_text_value"] = ""
    st.session_state[f"{key}_filter_numeric_value"] = 0.0
    st.session_state[f"{key}_filter_operator"] = "≥"
    st.session_state[f"{key}_page"] = 1


def _table(
    frame: pd.DataFrame,
    key: str,
    title: str | None = None,
    top_n: int = 25,
    allow_company: bool = True,
):
    if title:
        st.subheader(title)
    if frame.empty:
        st.info("No rows match this selection.")
        return frame

    columns_key = f"{key}_columns"
    if columns_key in st.session_state:
        st.session_state[columns_key] = [
            column for column in st.session_state[columns_key] if column in frame.columns
        ]
    filter_options = ["No column filter", *frame.columns]
    filter_key = f"{key}_filter_column"
    if st.session_state.get(filter_key) not in filter_options:
        st.session_state[filter_key] = filter_options[0]
    sort_options = ["Keep current order", *frame.columns]
    sort_key = f"{key}_sort_by"
    if st.session_state.get(sort_key) not in sort_options:
        st.session_state[sort_key] = sort_options[0]
    page_size_options = [10, 25, 50, 100]
    default_page_size = top_n if top_n in page_size_options else 25
    page_size_key = f"{key}_page_size"
    if page_size_key not in st.session_state:
        st.session_state[page_size_key] = default_page_size
    sort_direction_key = f"{key}_sort_direction"
    if sort_direction_key not in st.session_state:
        st.session_state[sort_direction_key] = "Descending"
    if columns_key not in st.session_state:
        st.session_state[columns_key] = list(frame.columns)

    filtered = frame.copy()
    with st.container(border=True):
        controls = st.columns([2.4, 0.8, 1.25, 1.1, 0.8])
        query = controls[0].text_input(
            "Search this table",
            key=f"{key}_search",
            placeholder="Search any value",
        )
        page_size = controls[1].selectbox(
            "Rows / page",
            page_size_options,
            key=page_size_key,
        )
        sort_column = controls[2].selectbox(
            "Sort by",
            sort_options,
            key=sort_key,
        )
        sort_direction = controls[3].selectbox(
            "Direction",
            ["Descending", "Ascending"],
            key=sort_direction_key,
        )
        if query:
            searchable = filtered.astype(str).apply(
                lambda column: column.str.contains(query, case=False, na=False, regex=False)
            )
            filtered = filtered[searchable.any(axis=1)]
        active_filter = st.session_state[filter_key] != "No column filter"
        with controls[4].popover(
            "Filter · active" if active_filter else "Filter",
            use_container_width=True,
        ):
            filter_column = st.selectbox(
                "Choose a column",
                filter_options,
                key=filter_key,
            )
            if filter_column != "No column filter":
                if pd.api.types.is_numeric_dtype(frame[filter_column]):
                    operator = st.selectbox(
                        "Condition",
                        ["≥", ">", "=", "<", "≤"],
                        key=f"{key}_filter_operator",
                    )
                    numeric_filter_key = f"{key}_filter_numeric_value"
                    if numeric_filter_key not in st.session_state:
                        st.session_state[numeric_filter_key] = 0.0
                    target = st.number_input(
                        "Value",
                        key=numeric_filter_key,
                    )
                    numeric = pd.to_numeric(filtered[filter_column], errors="coerce")
                    comparisons = {
                        "≥": numeric >= target,
                        ">": numeric > target,
                        "=": numeric == target,
                        "<": numeric < target,
                        "≤": numeric <= target,
                    }
                    filtered = filtered[comparisons[operator].fillna(False)]
                else:
                    filter_value = st.text_input(
                        "Contains",
                        key=f"{key}_filter_text_value",
                        placeholder=f"Filter {filter_column}",
                    )
                    if filter_value:
                        filtered = filtered[
                            filtered[filter_column].astype(str).str.contains(
                                filter_value, case=False, na=False, regex=False
                            )
                        ]
            st.button(
                "Clear search and filters",
                key=f"{key}_clear_filters",
                on_click=_clear_table_filters,
                args=(key,),
                use_container_width=True,
            )
        if sort_column != "Keep current order":
            filtered = filtered.sort_values(
                sort_column,
                ascending=sort_direction == "Ascending",
                na_position="last",
                kind="stable",
            )

        page_count = max(1, (len(filtered) + page_size - 1) // page_size)
        page_key = f"{key}_page"
        st.session_state[page_key] = min(
            max(1, int(st.session_state.get(page_key, 1))), page_count
        )
        summary, page_control, column_control, export_control = st.columns([2.1, 0.8, 1.1, 1])
        if page_count > 1:
            page = page_control.number_input(
                "Page",
                min_value=1,
                max_value=page_count,
                step=1,
                key=page_key,
            )
        else:
            page = 1
            page_control.caption("Page 1 of 1")
        first_row = (int(page) - 1) * page_size
        last_row = min(first_row + page_size, len(filtered))
        if filtered.empty:
            summary.caption("**0 matches**")
        else:
            summary.caption(
                f"**{len(filtered):,} matches** · showing "
                f"{first_row + 1:,}–{last_row:,}"
            )
        with column_control:
            with st.popover("Columns", use_container_width=True):
                columns = st.multiselect(
                    "Visible columns",
                    list(frame.columns),
                    key=columns_key,
                    label_visibility="collapsed",
                )
        export_columns = columns or list(frame.columns)
        export_control.download_button(
            "Download CSV",
            data=_csv_bytes(filtered[export_columns]),
            file_name=f"{key.replace('_', '-')}.csv",
            mime="text/csv",
            key=f"{key}_csv",
            use_container_width=True,
            disabled=filtered.empty,
        )

    if not columns:
        st.warning("Choose at least one column to display.")
        return filtered
    if filtered.empty:
        st.info("No rows match these search and filter conditions.")
        return filtered
    visible = filtered.iloc[first_row:last_row].reset_index(drop=True)

    state = st.dataframe(
        visible[columns],
        width="stretch",
        hide_index=True,
        height=min(570, max(180, 38 * min(len(visible), 14) + 42)),
        key=key,
        on_select="rerun",
        selection_mode="multi-row",
    )
    selected_rows = [index for index in state.selection.rows if index < len(visible)]
    if selected_rows:
        selected = visible.iloc[selected_rows]
        with st.container(border=True):
            st.caption(f"**{len(selected)} selected** · choose an action")
            actions = st.columns(2)
            if "symbol" in selected and len(selected) == 1 and allow_company:
                symbol = str(selected.iloc[0]["symbol"])
                if actions[0].button(f"Open {symbol} Stock View", key=f"{key}_open"):
                    _page_to("Stock View", symbol=symbol)
                    st.rerun()
            kind_column = "sector_name" if "sector_name" in selected else (
                "sector" if "sector" in selected else None
            )
            if "symbol" not in selected and kind_column and len(selected) == 1:
                sector = str(selected.iloc[0][kind_column])
                if actions[0].button(f"Open {sector} sector report", key=f"{key}_open_sector"):
                    _page_to("Sectors", sector=sector)
                    st.rerun()
            entity_column = "symbol" if "symbol" in selected else kind_column
            if entity_column:
                label = "stocks" if entity_column == "symbol" else "sectors"
                if actions[1].button(f"＋ Add {len(selected)} {label} to Compare", key=f"{key}_compare"):
                    kind = "stock" if entity_column == "symbol" else "sector"
                    for item in selected[entity_column].dropna().astype(str):
                        _add_to_compare(kind, item)
                    st.rerun()
    return visible


def _breadcrumbs(items: list[tuple[str, str]]) -> None:
    if not items:
        return
    cols = st.columns([max(1, len(label)) for label, _ in items])
    for column, (label, target) in zip(cols, items):
        with column:
            if target == "current":
                st.caption(f"**{label}**")
            elif st.button(label, key=f"breadcrumb_{target}_{label}"):
                _page_to(target)
                st.rerun()


def _header(
    title: str,
    market: pd.DataFrame,
    page: str,
    crumbs: list[tuple[str, str]] | None = None,
) -> None:
    if crumbs:
        _breadcrumbs(crumbs)
    left, right = st.columns([4, 1])
    left.title(title)
    with right:
        st.caption(f"As of<br>**{html.escape(_freshness(market))}**", unsafe_allow_html=True)
        if st.button("↻ Refresh snapshot", key=f"refresh_{page}", width="stretch"):
            _queue_refresh()
            st.rerun()


def _read_plot_point(points: list[dict]) -> dict | None:
    return points[-1] if points else None


def _universe_symbols(
    market: pd.DataFrame, coverage: pd.DataFrame, universe: str = "All PSX equities"
) -> list[str]:
    if market.empty:
        return []
    board = market
    if universe == "Active today" and "traded_today" in board:
        board = board[board["traded_today"].fillna(False).astype(bool)]
    equity_symbols = set(
        coverage.loc[coverage["is_debt"] == 0, "symbol"].astype(str)
    ) if not coverage.empty else set(board["symbol"].astype(str))
    if universe == "Compare tray":
        tray = [token.split(":", 1)[1] for token in st.session_state.get("compare_tray", [])
                if token.startswith("stock:")]
        equity_symbols.intersection_update(tray)
    return [symbol for symbol in board["symbol"].astype(str).tolist() if symbol in equity_symbols]


def _period_performance(
    market: pd.DataFrame,
    symbols: list[str],
    preset: str,
    start: str,
    end: str,
) -> pd.DataFrame:
    if not symbols:
        return pd.DataFrame(columns=["symbol", "period_return_pct"])
    if preset == "1D":
        values = market.loc[market["symbol"].astype(str).isin(symbols), ["symbol", "change_pct"]].copy()
        values["period_return_pct"] = pd.to_numeric(values["change_pct"], errors="coerce")
        return values[["symbol", "period_return_pct"]]
    return _range_performance(symbols, start, end)[["symbol", "change_pct"]].rename(
        columns={"change_pct": "period_return_pct"}
    )


def _performance_board(
    market: pd.DataFrame,
    symbols: list[str],
    preset: str,
    start: str,
    end: str,
) -> pd.DataFrame:
    if market.empty:
        return market.copy()
    board = market[market["symbol"].astype(str).isin(symbols)].copy()
    period = _period_performance(market, symbols, preset, start, end)
    return board.merge(period, on="symbol", how="left")


def _price_ranges(symbols: list[str], end: str) -> pd.DataFrame:
    if not symbols:
        return pd.DataFrame(columns=["symbol", "52w_high", "52w_low", "distance_from_high_pct"])
    begin = (date.fromisoformat(end) - timedelta(days=450)).isoformat()
    history = _prices(symbols, begin, end)
    if history.empty:
        return pd.DataFrame(columns=["symbol", "52w_high", "52w_low", "distance_from_high_pct"])
    history = history.sort_values(["symbol", "date"]).groupby("symbol", group_keys=False).tail(252)
    high_col = "high" if "high" in history else "close"
    low_col = "low" if "low" in history else "close"
    result = (
        history.groupby("symbol", as_index=False)
        .agg(latest_close=("close", "last"), **{"52w_high": (high_col, "max"), "52w_low": (low_col, "min")})
    )
    result["distance_from_high_pct"] = (result["latest_close"] / result["52w_high"] - 1) * 100
    result["distance_from_low_pct"] = (result["latest_close"] / result["52w_low"] - 1) * 100
    return result


def _sector_names(market: pd.DataFrame) -> list[str]:
    if market.empty or "sector_name" not in market:
        return []
    return sorted(market["sector_name"].dropna().astype(str).unique())


def _sector_symbols(market: pd.DataFrame, sector: str) -> list[str]:
    if market.empty or "sector_name" not in market:
        return []
    return market.loc[market["sector_name"].astype(str) == sector, "symbol"].astype(str).tolist()


def _add_sector_period_returns(
    frame: pd.DataFrame,
    market: pd.DataFrame,
    symbols: list[str],
    preset: str,
    start: str,
    end: str,
) -> pd.DataFrame:
    perf = _period_performance(market, symbols, preset, start, end)
    return frame.merge(perf, on="symbol", how="left")


def _entity_index(
    kind: str,
    value: str,
    market: pd.DataFrame,
    preset: str,
    start: str,
    end: str,
    weighting: str = "equal",
    cap_symbols: list[str] | None = None,
) -> pd.DataFrame:
    symbols = [value] if kind == "stock" else _sector_symbols(market, value)
    if kind == "market":
        symbols = cap_symbols or market["symbol"].astype(str).tolist()
    if not symbols:
        return pd.DataFrame(columns=["date", "index", "daily_return_pct", "return_pct"])
    prices = _prices(symbols, start, end)
    caps = market.set_index("symbol")["market_cap"].to_dict() if "market_cap" in market else {}
    return build_weighted_index(prices, caps, weighting)


def _return_since_index(index: pd.DataFrame, cutoff: date) -> float | None:
    if index.empty:
        return None
    available = index[index["date"].dt.date >= cutoff]
    if len(available) < 2:
        return None
    first = _finite(available.iloc[0]["index"])
    last = _finite(available.iloc[-1]["index"])
    if first is None or last is None or first == 0:
        return None
    return (last / first - 1) * 100


def _price_return_since(prices: pd.DataFrame, cutoff: date) -> float | None:
    if prices.empty:
        return None
    available = prices[prices["date"].dt.date >= cutoff].sort_values("date")
    if len(available) < 2:
        return None
    first = _finite(available.iloc[0]["close"])
    last = _finite(available.iloc[-1]["close"])
    if first is None or last is None or first == 0:
        return None
    return (last / first - 1) * 100


def _on_chart_selection(points: list[dict], symbols: set[str], sectors: set[str]) -> str | None:
    point = _read_plot_point(points)
    if not point:
        return None
    label = str(point.get("label") or point.get("y") or point.get("x") or "")
    if label in symbols:
        return f"stock:{label}"
    if label in sectors:
        return f"sector:{label}"
    custom = point.get("customdata")
    if isinstance(custom, (list, tuple)) and custom:
        value = str(custom[0])
        if value in symbols:
            return f"stock:{value}"
        if value in sectors:
            return f"sector:{value}"
    return None


def _market_overview(
    market: pd.DataFrame,
    coverage: pd.DataFrame,
    preset: str,
    start: str,
    end: str,
) -> None:
    _header("Market Overview", market, "overview", [("Market", "current")])
    _show_refresh_state()
    if market.empty:
        st.warning("No current PSX snapshot is available yet.")
        return
    universe = st.selectbox(
        "Market universe",
        ["All PSX equities", "Active today", "Compare tray"],
        key="overview_universe",
    )
    symbols = _universe_symbols(market, coverage, universe)
    if not symbols:
        st.info("The selected universe has no symbols; choose another market universe or add stocks to Compare.")
        return
    board = _performance_board(market, symbols, preset, start, end)
    board["period_return_pct"] = pd.to_numeric(board["period_return_pct"], errors="coerce")
    selected_date = st.session_state.get("overview_selected_day")
    if preset != "1D" and selected_date:
        selected_day = date.fromisoformat(str(selected_date)[:10])
        selected_start = (selected_day - timedelta(days=10)).isoformat()
        selected_prices = _prices(symbols, selected_start, selected_day.isoformat())
        if not selected_prices.empty:
            selected_prices = selected_prices.sort_values(["symbol", "date"])
            selected_prices["period_return_pct"] = (
                selected_prices.groupby("symbol")["close"].pct_change() * 100
            )
            day_returns = selected_prices[
                selected_prices["date"].dt.date == selected_day
            ][["symbol", "period_return_pct"]]
            board = board.drop(columns=["period_return_pct"]).merge(
                day_returns, on="symbol", how="left"
            )
        selected_caption, clear_column = st.columns([4, 1])
        selected_caption.caption(f"All report widgets are filtered to the selected session: {selected_day}")
        if clear_column.button("Clear date filter", key="overview_clear_date"):
            st.session_state.pop("overview_selected_day", None)
            st.rerun()
    if preset == "1D" and "traded_today" in board:
        active = board[board["traded_today"].fillna(False).astype(bool)].copy()
    else:
        active = board.copy()
    active = active[active["period_return_pct"].notna()].copy()
    if active.empty:
        st.info("No market price history is available for this range yet.")
        return

    sectors = _sector_names(market)
    breadth_filter = st.selectbox(
        "Breadth filter for the report",
        ["All stocks", "Advancers", "Decliners", "Unchanged"],
        key="overview_breadth_filter",
    )
    filtered = active
    if breadth_filter == "Advancers":
        filtered = active[active["period_return_pct"] > 0]
    elif breadth_filter == "Decliners":
        filtered = active[active["period_return_pct"] < 0]
    elif breadth_filter == "Unchanged":
        filtered = active[active["period_return_pct"] == 0]

    up = int((active["period_return_pct"] > 0).sum())
    down = int((active["period_return_pct"] < 0).sum())
    flat = int((active["period_return_pct"] == 0).sum())
    tracked = int((coverage["is_debt"] == 0).sum()) if not coverage.empty else 0
    has_history = int(((coverage["is_debt"] == 0) & (coverage["sessions"] > 0)).sum()) if not coverage.empty else 0
    stats = st.columns(5)
    stats[0].metric("Board symbols", f"{len(symbols):,}")
    stats[1].metric("Advancers", f"{up:,}", _percent(up / len(active) * 100 if len(active) else None))
    stats[2].metric("Decliners", f"{down:,}", _percent(down / len(active) * 100 if len(active) else None))
    stats[3].metric("Net breadth", f"{up - down:+,}", f"{flat:,} unchanged")
    stats[4].metric("History coverage", f"{has_history:,}/{tracked:,}")

    left, right = st.columns([0.85, 1.65], gap="large")
    with left:
        st.subheader("Market breadth")
        if preset == "1D":
            fig = go.Figure(
                go.Pie(
                    labels=["Advancers", "Decliners", "Unchanged"],
                    values=[up, down, flat],
                    hole=.73,
                    marker={"colors": ["#56d8ae", "#ff7875", "#617985"]},
                    textinfo="label+value",
                    hovertemplate="%{label}: %{value:,}<extra></extra>",
                )
            )
            fig.add_annotation(text=f"<b>{up - down:+}</b><br><span style='font-size:10px'>NET</span>",
                               x=.5, y=.5, showarrow=False, font={"color": "#e9f2f5", "size": 19})
            _chart_style(fig, 360)
            fig.update_layout(showlegend=False)
            _plot(fig, "market_breadth_donut")
        else:
            history = _cached_market_breadth(tuple(sorted(set(symbols))), start, end)
            if history.empty:
                st.info("Daily breadth history is not available for this range.")
            else:
                history["cumulative_ad"] = history["advance_decline"].cumsum()
                fig = make_subplots(rows=2, cols=1, shared_xaxes=True,
                                    vertical_spacing=.09, row_heights=[.65, .35],
                                    subplot_titles=("Cumulative advances − declines", "Up / down share-volume ratio"))
                fig.add_trace(go.Scatter(x=history["date"], y=history["cumulative_ad"],
                                         name="Cumulative A/D", line={"color": "#58dfb7", "width": 2}),
                              row=1, col=1)
                fig.add_trace(go.Scatter(x=history["date"], y=history["up_down_volume_ratio"],
                                         name="Up/down volume", line={"color": "#91a8ff", "width": 1.6}),
                              row=2, col=1)
                fig.update_xaxes(rangeslider_visible=True, row=2, col=1)
                points = _plot(_chart_style(fig, 475), "market_breadth_trend", selectable=True)
                point = _read_plot_point(points)
                if point:
                    st.session_state["overview_selected_day"] = str(point.get("x", ""))[:10]
                    st.caption(f"Selected breadth date: {st.session_state['overview_selected_day']}")

    with right:
        st.subheader("Sector performance")
        metric = st.selectbox(
            "Sector metric",
            ["Average return (%)", "Market capitalization", "Advancing share (%)",
             "30-day average volume", "Estimated traded value (PKR)"],
            key="overview_sector_metric",
        )
        sector_frame = filtered.copy()
        if "sector_name" not in sector_frame:
            sector_frame["sector_name"] = "Unclassified"
        if metric == "Market capitalization":
            sector_frame["metric_value"] = pd.to_numeric(sector_frame["market_cap"], errors="coerce")
            title = "Market cap · current snapshot (PKR)"
        elif metric == "30-day average volume":
            sector_frame["metric_value"] = pd.to_numeric(sector_frame["volume_avg_30d"], errors="coerce")
            title = "Average daily shares · latest screener"
        elif metric == "Estimated traded value (PKR)":
            sector_frame["metric_value"] = (
                pd.to_numeric(sector_frame["price"], errors="coerce")
                * pd.to_numeric(sector_frame["volume_avg_30d"], errors="coerce")
            )
            title = "Estimated daily value · price × 30-day average shares"
        elif metric == "Advancing share (%)":
            sector_frame["is_up"] = sector_frame["period_return_pct"] > 0
            sector_frame = sector_frame.groupby("sector_name", as_index=False).agg(
                metric_value=("is_up", "mean"), constituents=("symbol", "nunique")
            )
            sector_frame["metric_value"] *= 100
            title = "Advancing constituents (%)"
        else:
            sector_frame = sector_frame.groupby("sector_name", as_index=False).agg(
                metric_value=("period_return_pct", "mean"), constituents=("symbol", "nunique")
            )
            title = "Equal-weighted constituent return (%)"
        if metric in {"Market capitalization", "30-day average volume", "Estimated traded value (PKR)"}:
            sector_frame = sector_frame.groupby("sector_name", as_index=False).agg(
                metric_value=("metric_value", "sum"), constituents=("symbol", "nunique")
            )
        if not sector_frame.empty:
            sector_frame = sector_frame.sort_values("metric_value", ascending=True)
            fig = px.bar(
                sector_frame,
                x="metric_value",
                y="sector_name",
                orientation="h",
                color="metric_value",
                color_continuous_scale=["#ff7775", "#253a44", "#56d8ae"],
                color_continuous_midpoint=0 if "return" in title.lower() else None,
                custom_data=["constituents"] if "constituents" in sector_frame else None,
                title=title,
            )
            fig.update_layout(coloraxis_showscale=False, yaxis_title="")
            points = _plot(_chart_style(fig, max(350, len(sector_frame) * 22)),
                           "overview_sector_chart", selectable=True)
            selected = _on_chart_selection(points, set(symbols), set(sectors))
            if selected and selected.startswith("sector:"):
                _page_to("Sectors", sector=selected.split(":", 1)[1])
                st.rerun()

    st.subheader("Market-map preview")
    map_frame = active.copy()
    map_frame["sector_name"] = map_frame["sector_name"].fillna("Unclassified").astype(str)
    map_frame["market_cap"] = pd.to_numeric(map_frame["market_cap"], errors="coerce").fillna(0)
    map_frame["map_return"] = map_frame["period_return_pct"]
    map_frame = map_frame[map_frame["market_cap"] > 0]
    if not map_frame.empty:
        fig = px.treemap(
            map_frame,
            path=["sector_name", "symbol"],
            values="market_cap",
            color="map_return",
            color_continuous_scale=["#ed7373", "#233b45", "#48d5ad"],
            color_continuous_midpoint=0,
            custom_data=["symbol", "sector_name", "price", "map_return"],
        )
        fig.update_traces(
            texttemplate="%{label}<br>%{customdata[3]:+.1f}%",
            hovertemplate="<b>%{customdata[0]}</b><br>%{customdata[1]}"
                          "<br>PKR %{customdata[2]:,.2f}<br>Return %{customdata[3]:+.2f}%<extra></extra>",
        )
        points = _plot(_chart_style(fig, 440), "overview_market_map", selectable=True)
        selected_entity = _on_chart_selection(points, set(symbols), set(sectors))
        if selected_entity:
            left, right = st.columns(2)
            kind, value = selected_entity.split(":", 1)
            if left.button(f"Open {value}", key="overview_map_open"):
                if kind == "stock":
                    _page_to("Stock View", symbol=value)
                else:
                    _page_to("Sectors", sector=value)
                st.rerun()
            if right.button(f"＋ Add {value} to Compare", key="overview_map_add"):
                _add_to_compare(kind, value)
                st.rerun()
    else:
        st.info("Market-cap values are missing from the current snapshot.")

    st.subheader("Market internals")
    if preset == "1D":
        caps = pd.to_numeric(active["market_cap"], errors="coerce").fillna(0)
        returns = active["period_return_pct"].fillna(0)
        cap_return = float(np.average(returns, weights=caps)) if caps.sum() else float(returns.mean())
        equal_return = float(returns.mean())
        index_cols = st.columns(2)
        index_cols[0].metric("Synthetic cap-weighted market", _percent(cap_return),
                             "Not an official PSX index")
        index_cols[1].metric("Synthetic equal-weighted market", _percent(equal_return),
                             "Not an official PSX index")
        st.caption("Intraday historical market-internals are not published by the connected public source.")
    else:
        index_symbols = (
            market.sort_values("market_cap", ascending=False)["symbol"].astype(str).head(80).tolist()
        )
        index_prices = _prices(index_symbols, start, end)
        cap_map = market.set_index("symbol")["market_cap"].to_dict()
        equal = build_weighted_index(index_prices, weighting="equal")
        cap = build_weighted_index(index_prices, cap_map, weighting="cap")
        if not equal.empty:
            index_fig = go.Figure()
            index_fig.add_trace(go.Scatter(x=equal["date"], y=equal["return_pct"],
                                           name="Equal-weighted top 80", line={"color": "#58dfb7"}))
            index_fig.add_trace(go.Scatter(x=cap["date"], y=cap["return_pct"],
                                           name="Cap-weighted top 80", line={"color": "#9eb0ff"}))
            index_fig.update_layout(title="Synthetic market proxies · indexed return (%)",
                                    hovermode="x unified", yaxis_title="Return (%)")
            _plot(_chart_style(index_fig, 340), "overview_synthetic_indices")
            st.caption("Synthetic constituent-based references, not official PSX index histories.")
        else:
            st.info("Not enough stored history to draw synthetic index lines for this range.")

    st.subheader("Movers")
    controls = st.columns(7)
    top_n = controls[0].selectbox("Top N", [5, 10, 25, 50], index=1, key="overview_top_n")
    chosen_sector = controls[1].selectbox("Sector filter", ["All sectors", *sectors], key="overview_mover_sector")
    price_values = pd.to_numeric(active["price"], errors="coerce").dropna()
    cap_values = pd.to_numeric(active["market_cap"], errors="coerce").dropna()
    price_ceiling = float(price_values.max()) if not price_values.empty else 0.0
    cap_ceiling = float(cap_values.max()) if not cap_values.empty else 0.0
    min_price = controls[2].number_input("Min price", min_value=0.0, value=0.0, key="overview_min_price")
    max_price = controls[3].number_input("Max price", min_value=0.0, value=price_ceiling,
                                         key="overview_max_price")
    min_cap = controls[4].number_input("Min cap", min_value=0.0, value=0.0, key="overview_min_cap")
    max_cap = controls[5].number_input("Max cap", min_value=0.0, value=cap_ceiling,
                                       key="overview_max_cap")
    min_volume = controls[6].number_input("Min 30d avg volume", min_value=0.0, value=0.0,
                                          key="overview_min_volume")
    mover_rows = filtered.copy()
    if chosen_sector != "All sectors":
        mover_rows = mover_rows[mover_rows["sector_name"] == chosen_sector]
    mover_rows = mover_rows[
        (pd.to_numeric(mover_rows["price"], errors="coerce") >= min_price)
        & (pd.to_numeric(mover_rows["price"], errors="coerce") <= max_price)
        & (pd.to_numeric(mover_rows["market_cap"], errors="coerce") >= min_cap)
        & (pd.to_numeric(mover_rows["market_cap"], errors="coerce") <= max_cap)
        & (pd.to_numeric(mover_rows["volume_avg_30d"], errors="coerce") >= min_volume)
    ]
    winners, losers = st.columns(2, gap="large")
    columns = [column for column in ["symbol", "name", "sector_name", "price", "period_return_pct",
                                     "volume_avg_30d", "market_cap"] if column in mover_rows]
    with winners:
        _table(mover_rows.sort_values("period_return_pct", ascending=False).head(top_n)[columns],
               "overview_gainers", "Top gainers", top_n=top_n)
    with losers:
        _table(mover_rows.sort_values("period_return_pct").head(top_n)[columns],
               "overview_decliners", "Top decliners", top_n=top_n)

    with st.expander("Most active and highest volatility"):
        calculate_advanced = st.checkbox("Calculate advanced activity and volatility tables",
                                         key="overview_calculate_advanced")
        if calculate_advanced:
            active["estimated_value_30d"] = (
                pd.to_numeric(active["price"], errors="coerce")
                * pd.to_numeric(active["volume_avg_30d"], errors="coerce")
            )
            active_top = active.sort_values("estimated_value_30d", ascending=False).head(50)
            _table(active_top[[c for c in ["symbol", "name", "sector_name", "price",
                                          "volume_avg_30d", "estimated_value_30d"] if c in active_top]],
                   "overview_active", "Estimated value traded (price × 30-day avg volume)", top_n=25)
            vol_symbols = active["symbol"].astype(str).tolist()
            vol_start = (date.fromisoformat(end) - timedelta(days=370)).isoformat()
            vol_prices = _prices(vol_symbols, vol_start, end)
            if not vol_prices.empty:
                volatility = (
                    vol_prices.sort_values(["symbol", "date"]).groupby("symbol")["close"]
                    .pct_change().groupby(vol_prices.sort_values(["symbol", "date"])["symbol"])
                    .std().mul(np.sqrt(252) * 100)
                    .rename("annualized_volatility_pct").reset_index()
                )
                vol_table = active.merge(volatility, on="symbol", how="left").sort_values(
                    "annualized_volatility_pct", ascending=False
                )
                _table(vol_table.head(25)[[c for c in ["symbol", "name", "sector_name", "price",
                                                       "annualized_volatility_pct", "market_cap"] if c in vol_table]],
                       "overview_volatility", "Highest realized volatility", top_n=25)

    with st.expander("52-week extremes"):
        calculate_52w = st.checkbox("Calculate highs and lows from saved daily history",
                                    key="overview_calculate_52w")
        if calculate_52w:
            ranges = _price_ranges(symbols, end)
            if ranges.empty:
                st.info("Not enough saved price history to calculate 52-week ranges.")
            else:
                with_ranges = active.merge(ranges, on="symbol", how="left")
                highs = with_ranges[with_ranges["distance_from_high_pct"] >= -0.5].sort_values(
                    "distance_from_high_pct", ascending=False
                )
                lows = with_ranges[with_ranges["distance_from_low_pct"] <= 0.5].sort_values(
                    "distance_from_low_pct"
                )
                a, b = st.columns(2)
                with a:
                    _table(highs, "overview_52w_highs", "Near 52-week highs", top_n=10)
                with b:
                    _table(lows, "overview_52w_lows", "Near 52-week lows", top_n=10)

    st.subheader("Full market snapshot")
    _table(board, "overview_full_market", top_n=50)


def _market_map(
    market: pd.DataFrame,
    coverage: pd.DataFrame,
    preset: str,
    start: str,
    end: str,
) -> None:
    _header("Market Map", market, "market_map",
            [("Market", "Market Overview"), ("Market Map", "current")])
    _show_refresh_state()
    if market.empty:
        st.info("A current PSX snapshot is required to build the map.")
        return
    controls = st.columns(5)
    universe = controls[0].selectbox("Universe", ["All PSX equities", "Active today", "Compare tray"],
                                     key="map_universe")
    size_by = controls[1].selectbox(
        "Size blocks by",
        ["Market cap", "Estimated daily value", "30-day average volume", "Free float"],
                                    key="map_size")
    color_by = controls[2].selectbox(
        "Color blocks by",
        ["Period return", "Daily change", "Volatility (1Y)", "RSI (14)",
         "Distance from SMA 50", "P/E", "Dividend yield"],
                                     key="map_color")
    grouping = controls[3].selectbox("Group blocks", ["Sector → stock", "All stocks"],
                                     key="map_grouping")
    search = controls[4].text_input("Highlight ticker / sector", key="map_search")
    symbols = _universe_symbols(market, coverage, universe)
    frame = market[market["symbol"].astype(str).isin(symbols)].copy()
    if universe == "Compare tray" and not symbols:
        st.info("Add stocks to the Compare tray first, or select another universe.")
        return
    performance = _period_performance(market, symbols, preset, start, end)
    frame = frame.merge(performance, on="symbol", how="left")
    size_column = {
        "Market cap": "market_cap",
        "30-day average volume": "volume_avg_30d",
        "Free float": "free_float",
    }.get(size_by)
    color_column = {
        "Period return": "period_return_pct",
        "Daily change": "change_pct",
        "Volatility (1Y)": "volatility_1y",
        "RSI (14)": "rsi_14",
        "Distance from SMA 50": "distance_sma50_pct",
        "P/E": "pe_ratio",
        "Dividend yield": "dividend_yield",
    }[color_by]
    if color_by in {"Volatility (1Y)", "RSI (14)", "Distance from SMA 50"}:
        technical_start = (date.fromisoformat(end) - timedelta(days=450)).isoformat()
        technical = _prices(symbols, technical_start, end)
        if not technical.empty:
            calculated = []
            for symbol, bars in technical.groupby("symbol", sort=False):
                bars = add_indicators(bars)
                latest_bar = bars.iloc[-1]
                metric_value = (
                    bars["close"].pct_change().std() * np.sqrt(252) * 100
                    if color_by == "Volatility (1Y)"
                    else latest_bar["rsi_14"]
                    if color_by == "RSI (14)"
                    else (latest_bar["close"] / latest_bar["sma_50"] - 1) * 100
                )
                calculated.append({"symbol": symbol, color_column: metric_value})
            frame = frame.merge(pd.DataFrame(calculated), on="symbol", how="left")
    frame["sector_name"] = frame["sector_name"].fillna("Unclassified").astype(str)
    if size_by == "Estimated daily value":
        frame["map_size"] = (
            pd.to_numeric(frame["price"], errors="coerce")
            * pd.to_numeric(frame["volume_avg_30d"], errors="coerce")
        )
    else:
        frame["map_size"] = pd.to_numeric(frame[size_column], errors="coerce")
    frame["map_size"] = frame["map_size"].fillna(0).clip(lower=0)
    frame["map_color"] = pd.to_numeric(frame.get(color_column), errors="coerce")
    return_scale_limit = 0.0
    if color_by in {"Period return", "Daily change", "Distance from SMA 50"}:
        return_scale_limit = st.slider("Color scale threshold (%)", 1.0, 30.0, 10.0, key="map_color_threshold")
    if search:
        matched = (
            frame["symbol"].astype(str).str.contains(search, case=False, na=False)
            | frame["sector_name"].astype(str).str.contains(search, case=False, na=False)
        )
        frame.loc[~matched, "map_color"] = np.nan
    frame = frame[frame["map_size"] > 0]
    if frame.empty:
        st.info("There are no positive size values for the chosen map metric.")
        return
    path = ["sector_name", "symbol"] if grouping == "Sector → stock" else ["symbol"]
    fig = px.treemap(
        frame,
        path=path,
        values="map_size",
        color="map_color",
        color_continuous_scale=["#ed7373", "#223942", "#48d5ad"] if "return" in color_by.lower() or "change" in color_by.lower() or "distance" in color_by.lower()
        else "Blues",
        color_continuous_midpoint=0 if "return" in color_by.lower() or "change" in color_by.lower() or "distance" in color_by.lower() else None,
        custom_data=["symbol", "sector_name", "price", "period_return_pct", "market_cap"],
    )
    fig.update_traces(
        texttemplate="%{label}",
        hovertemplate="<b>%{customdata[0]}</b><br>%{customdata[1]}"
                      "<br>Price: PKR %{customdata[2]:,.2f}"
                      "<br>Range return: %{customdata[3]:+.2f}%"
                      "<br>Market cap: PKR %{customdata[4]:,.0f}<extra></extra>",
        marker={"line": {"color": "#0a141c", "width": 1}},
    )
    if return_scale_limit:
        fig.update_layout(coloraxis={"cmin": -return_scale_limit, "cmax": return_scale_limit, "cmid": 0})
    st.caption(f"Tile size: {size_by} · color: {color_by} · {_freshness(market)}")
    points = _plot(_chart_style(fig, 650), "market_map_treemap", selectable=True)
    selected_entity = _on_chart_selection(points, set(symbols), set(_sector_names(market)))
    if selected_entity:
        kind, value = selected_entity.split(":", 1)
        st.info(f"Selected {kind}: **{value}**")
        left, right = st.columns(2)
        if left.button(f"Open {value}", key="map_open"):
            if kind == "stock":
                _page_to("Stock View", symbol=value)
            else:
                _page_to("Sectors", sector=value)
            st.rerun()
        if right.button(f"＋ Add {value} to Compare", key="map_add"):
            _add_to_compare(kind, value)
            st.rerun()
    table = frame[[c for c in ["symbol", "name", "sector_name", "price", "period_return_pct",
                               "market_cap", "volume_avg_30d", "pe_ratio", "dividend_yield"] if c in frame]]
    _table(table, "map_constituents", "Map constituents", top_n=50)
    st.info("The public source does not expose a consistent industry hierarchy, so the map groups by sector and stock.")


def _sector_rollup(
    market: pd.DataFrame,
    symbols: list[str],
    preset: str,
    start: str,
    end: str,
) -> pd.DataFrame:
    frame = market[market["symbol"].astype(str).isin(symbols)].copy()
    if frame.empty:
        return pd.DataFrame(columns=["sector_name", "period_return_pct", "symbols", "market_cap"])
    frame = _add_sector_period_returns(frame, market, symbols, preset, start, end)
    frame["period_return_pct"] = pd.to_numeric(frame["period_return_pct"], errors="coerce")
    frame["market_cap"] = pd.to_numeric(frame["market_cap"], errors="coerce")
    frame["volume_avg_30d"] = pd.to_numeric(frame["volume_avg_30d"], errors="coerce")
    frame["is_advancing"] = frame["period_return_pct"] > 0
    return (
        frame.groupby("sector_name", dropna=False, as_index=False)
        .agg(
            period_return_pct=("period_return_pct", "mean"),
            market_cap=("market_cap", "sum"),
            avg_volume_30d=("volume_avg_30d", "sum"),
            advancing_share=("is_advancing", "mean"),
            symbols=("symbol", "nunique"),
        )
        .sort_values("period_return_pct", ascending=False)
    )


def _sector_detail(
    sector: str,
    market: pd.DataFrame,
    coverage: pd.DataFrame,
    preset: str,
    start: str,
    end: str,
) -> None:
    symbols = _sector_symbols(market, sector)
    members = market[market["symbol"].astype(str).isin(symbols)].copy()
    if members.empty:
        st.warning("No current constituents are available for this sector.")
        return
    members["market_cap"] = pd.to_numeric(members["market_cap"], errors="coerce")
    members["price"] = pd.to_numeric(members["price"], errors="coerce")
    members["change_pct"] = pd.to_numeric(members["change_pct"], errors="coerce")
    members["pe_ratio"] = pd.to_numeric(members["pe_ratio"], errors="coerce")
    members["dividend_yield"] = pd.to_numeric(members["dividend_yield"], errors="coerce")
    members["volume_avg_30d"] = pd.to_numeric(members["volume_avg_30d"], errors="coerce")
    perf = _period_performance(market, symbols, preset, start, end)
    members = members.merge(perf, on="symbol", how="left")
    members["period_return_pct"] = members["period_return_pct"].fillna(members["change_pct"])
    active = members[members.get("traded_today", pd.Series(True, index=members.index)).fillna(False).astype(bool)]
    advances = int((active["period_return_pct"] > 0).sum())
    declines = int((active["period_return_pct"] < 0).sum())
    up_share = advances / len(active) * 100 if len(active) else 0
    cap_total = members["market_cap"].sum(min_count=1)
    avg_pe = members["pe_ratio"].mean()
    avg_dividend = members["dividend_yield"].mean()
    avg_volume = members["volume_avg_30d"].sum(min_count=1)
    metrics = st.columns(6)
    metrics[0].metric("Constituents", f"{len(members):,}")
    metrics[1].metric("Range return", _percent(members["period_return_pct"].mean()))
    metrics[2].metric("Aggregate market cap", f"PKR {_number(cap_total, 0)}")
    metrics[3].metric("Average P/E", _number(avg_pe))
    metrics[4].metric("Average dividend yield", _percent(avg_dividend))
    metrics[5].metric("Advancing share", _percent(up_share), f"{advances} up / {declines} down")

    chart_start = start
    if preset == "1D":
        chart_start = (date.fromisoformat(end) - timedelta(days=180)).isoformat()
    history = _prices(symbols, chart_start, end)
    if history.empty:
        st.info("The sector's historical price series is being backfilled.")
    else:
        weighting = st.radio("Synthetic sector index weighting", ["Equal weight", "Market-cap weight"],
                             horizontal=True, key="sector_weighting")
        index = build_weighted_index(
            history,
            members.set_index("symbol")["market_cap"].to_dict(),
            "cap" if weighting == "Market-cap weight" else "equal",
        )
        bench_options = ["None", "Synthetic market", *[name for name in _sector_names(market) if name != sector]]
        benchmark = st.selectbox("Compare sector with", bench_options, key="sector_benchmark")
        fig = go.Figure()
        fig.add_trace(go.Scatter(x=index["date"], y=index["return_pct"], name=f"{sector} · {weighting}",
                                 line={"color": "#58dfb7", "width": 2}))
        if benchmark == "Synthetic market":
            peers = market["symbol"].astype(str).tolist()
            benchmark_prices = _prices(peers, chart_start, end)
            benchmark_index = build_weighted_index(
                benchmark_prices,
                market.set_index("symbol")["market_cap"].to_dict(),
                "cap" if weighting == "Market-cap weight" else "equal",
            )
            bench_label = "PSX synthetic market"
        elif benchmark != "None":
            peer_symbols = _sector_symbols(market, benchmark)
            benchmark_prices = _prices(peer_symbols, chart_start, end)
            benchmark_index = build_weighted_index(
                benchmark_prices,
                market.set_index("symbol")["market_cap"].to_dict(),
                "cap" if weighting == "Market-cap weight" else "equal",
            )
            bench_label = benchmark
        else:
            benchmark_index = pd.DataFrame()
            bench_label = ""
        if not benchmark_index.empty:
            fig.add_trace(go.Scatter(x=benchmark_index["date"], y=benchmark_index["return_pct"],
                                     name=bench_label, line={"color": "#9caeff", "width": 1.7}))
        fig.update_layout(title="Synthetic sector index · rebased return", yaxis_title="Return (%)",
                          hovermode="x unified")
        _plot(_chart_style(fig, 410), "sector_index_chart")
        st.caption("Synthetic index uses current membership; cap weights use the latest reported market cap.")

    _section("Sector breadth", "Technical breadth uses each constituent's latest stored daily bar")
    lookback_start = (date.fromisoformat(end) - timedelta(days=450)).isoformat()
    technical = _prices(symbols, lookback_start, end)
    if not technical.empty:
        technical = pd.concat(
            [add_indicators(one) for _, one in technical.groupby("symbol", sort=False)],
            ignore_index=True,
        )
        latest = technical.sort_values("date").groupby("symbol").tail(1)
        above50 = int((latest["close"] >= latest["sma_50"]).sum())
        above200 = int((latest["close"] >= latest["sma_200"]).sum())
        extremes = _price_ranges(symbols, end)
        near_high = int((extremes["distance_from_high_pct"] >= -0.5).sum()) if not extremes.empty else 0
        near_low = int((extremes["distance_from_low_pct"] <= 0.5).sum()) if not extremes.empty else 0
        breadth_cols = st.columns(5)
        breadth_cols[0].metric("Above 50-day avg", f"{above50}/{len(latest)}")
        breadth_cols[1].metric("Above 200-day avg", f"{above200}/{len(latest)}")
        breadth_cols[2].metric("Near 52-week highs", f"{near_high}")
        breadth_cols[3].metric("Near 52-week lows", f"{near_low}")
        breadth_cols[4].metric("Estimated 30d volume", f"{_number(avg_volume, 0)} shares")
    else:
        st.info("Moving-average breadth appears as historical bars are collected.")

    st.subheader("Industry breakdown")
    st.info("The connected PSX public directory provides sector labels but no reliable industry hierarchy.")

    st.subheader("Constituent correlation")
    correlation_count = st.selectbox("Largest constituents to compare", [10, 20, 50], index=0,
                                     key="sector_corr_count")
    top_symbols = members.sort_values("market_cap", ascending=False)["symbol"].astype(str).head(correlation_count).tolist()
    corr_start = (date.fromisoformat(end) - timedelta(days=370)).isoformat()
    corr_prices = _prices(top_symbols, corr_start, end)
    corr = correlation_matrix(corr_prices)
    if not corr.empty:
        heat = go.Figure(go.Heatmap(
            z=corr.values, x=corr.columns, y=corr.index, zmin=-1, zmax=1, zmid=0,
            colorscale=[[0, "#e97172"], [0.5, "#152833"], [1, "#48d5ad"]],
            colorbar={"title": "Correlation"},
            hovertemplate="%{x} × %{y}<br>Correlation: %{z:.2f}<extra></extra>",
        ))
        _plot(_chart_style(heat, max(390, len(corr) * 24)), "sector_correlation")
    else:
        st.info("Correlation requires at least six shared daily returns for each pair.")

    st.subheader("Constituents")
    ranges = _price_ranges(symbols, end)
    if not ranges.empty:
        members = members.merge(
            ranges[["symbol", "52w_high", "52w_low", "distance_from_high_pct", "distance_from_low_pct"]],
            on="symbol",
            how="left",
        )
    member_columns = [c for c in ["symbol", "name", "price", "period_return_pct", "volume_avg_30d",
                                   "market_cap", "pe_ratio", "dividend_yield", "52w_high", "52w_low",
                                   "distance_from_high_pct", "distance_from_low_pct"] if c in members]
    _table(members[member_columns].sort_values("market_cap", ascending=False),
           "sector_constituents", "Full constituent table", top_n=50)
    up_table = members.sort_values("period_return_pct", ascending=False)
    down_table = members.sort_values("period_return_pct")
    a, b = st.columns(2)
    with a:
        _table(up_table[member_columns], "sector_gainers", "Sector leaders", top_n=5)
    with b:
        _table(down_table[member_columns], "sector_losers", "Sector laggards", top_n=5)
    sector_tray = st.columns([1, 1, 2])
    if sector_tray[0].button("＋ Add this sector to Compare", key="add_sector_compare"):
        _add_to_compare("sector", sector)
        st.rerun()


def _sectors_page(
    market: pd.DataFrame,
    coverage: pd.DataFrame,
    preset: str,
    start: str,
    end: str,
) -> None:
    sector = st.session_state.get("selected_sector", "")
    _header(
        "Sectors",
        market,
        "sectors",
        [("Market", "Market Overview"), ("Sectors", "current"), (sector, "current")] if sector else
        [("Market", "Market Overview"), ("Sectors", "current")],
    )
    _show_refresh_state()
    names = _sector_names(market)
    if not names:
        st.info("Sector labels will appear after the first market snapshot.")
        return
    options = ["All sectors", *names]
    preferred = sector if sector in names else options[0]
    selection = st.selectbox("Select a sector", options, index=options.index(preferred), key="selected_sector")
    if selection == "All sectors":
        symbols = _universe_symbols(market, coverage)
        rollup = _sector_rollup(market, symbols, preset, start, end)
        _table(rollup, "sector_list", "Sector ranking", top_n=50, allow_company=False)
        cols = st.columns(3)
        for i, row in rollup.head(3).reset_index(drop=True).iterrows():
            with cols[i]:
                st.metric(str(row["sector_name"]), _percent(row["period_return_pct"]),
                          f"{int(row['symbols'])} constituents")
        if st.button("Open a sector", key="open_sector_hint"):
            st.info("Choose a sector from the selector above to open its full report.")
        st.info("Select any sector above for its synthetic index, fundamentals, breadth, correlation, and constituents.")
    else:
        _sector_detail(selection, market, coverage, preset, start, end)


def _company_chart(
    history: pd.DataFrame,
    symbol: str,
    chart_type: str,
    overlays: list[str],
    scale: str,
    show_rsi: bool,
    show_macd: bool,
    show_stochastic: bool,
    view_start: str,
) -> None:
    frame = add_indicators(history)
    frame["ema_20"] = frame["close"].ewm(span=20, adjust=False).mean()
    frame["bb_mid"] = frame["close"].rolling(20, min_periods=1).mean()
    bb_std = frame["close"].rolling(20, min_periods=1).std().fillna(0)
    frame["bb_high"] = frame["bb_mid"] + 2 * bb_std
    frame["bb_low"] = frame["bb_mid"] - 2 * bb_std
    low14 = frame["low"].rolling(14, min_periods=1).min() if "low" in frame else frame["close"].rolling(14, min_periods=1).min()
    high14 = frame["high"].rolling(14, min_periods=1).max() if "high" in frame else frame["close"].rolling(14, min_periods=1).max()
    frame["stochastic"] = (frame["close"] - low14).div((high14 - low14).replace(0, np.nan)).mul(100)
    frame["volume_avg20"] = frame.get("volume", pd.Series(index=frame.index, dtype=float)).rolling(20, min_periods=1).mean()
    frame = frame[frame["date"] >= pd.Timestamp(view_start)]
    indicator_panels = [flag for flag, on in [("RSI", show_rsi), ("MACD", show_macd), ("Stochastic", show_stochastic)] if on]
    rows = 2 + len(indicator_panels)
    row_heights = [.62, .18] + [(.20 / max(1, len(indicator_panels)))] * len(indicator_panels)
    fig = make_subplots(rows=rows, cols=1, shared_xaxes=True, vertical_spacing=.035,
                        row_heights=row_heights,
                        subplot_titles=("Price · PKR", "Volume", *indicator_panels))
    if chart_type == "Candlestick" and {"open", "high", "low"}.issubset(frame.columns):
        fig.add_trace(go.Candlestick(
            x=frame["date"], open=frame["open"], high=frame["high"], low=frame["low"],
            close=frame["close"], name=symbol,
            increasing_line_color="#58dfb7", decreasing_line_color="#ff7875",
        ), row=1, col=1)
    elif chart_type == "Daily bars":
        fig.add_trace(go.Bar(x=frame["date"], y=frame["close"], name="Close", marker_color="#56d8ae"),
                      row=1, col=1)
    else:
        fig.add_trace(go.Scatter(x=frame["date"], y=frame["close"], name="Close",
                                 line={"color": "#58dfb7", "width": 2}), row=1, col=1)
    line_colors = {"SMA 20": "#f3c976", "SMA 50": "#91a8ff", "SMA 200": "#db9eff",
                   "EMA 20": "#ff9f70"}
    overlay_columns = {"SMA 20": "sma_20", "SMA 50": "sma_50", "SMA 200": "sma_200",
                       "EMA 20": "ema_20"}
    for overlay in overlays:
        if overlay in overlay_columns:
            column = overlay_columns[overlay]
            fig.add_trace(go.Scatter(x=frame["date"], y=frame[column], name=overlay,
                                     line={"color": line_colors[overlay], "width": 1.2}), row=1, col=1)
    if "Bollinger Bands" in overlays:
        for column, name in [("bb_high", "BB high"), ("bb_mid", "BB mid"), ("bb_low", "BB low")]:
            fig.add_trace(go.Scatter(x=frame["date"], y=frame[column], name=name,
                                     line={"color": "#7f9b9f", "width": 1, "dash": "dot"}), row=1, col=1)
    anomaly = frame[frame.get("is_anomaly", pd.Series(False, index=frame.index)).fillna(False).astype(bool)]
    if not anomaly.empty:
        fig.add_trace(go.Scatter(x=anomaly["date"], y=anomaly["close"], mode="markers",
                                 name="Flagged bar", marker={"color": "#ff9f70", "symbol": "x", "size": 8}),
                      row=1, col=1)
    up_colors = ["#58dfb7" if close >= opened else "#ff7875"
                 for close, opened in zip(frame["close"], frame.get("open", frame["close"]))]
    fig.add_trace(go.Bar(x=frame["date"], y=frame.get("volume", 0), name="Volume",
                         marker_color=up_colors, opacity=.68), row=2, col=1)
    fig.add_trace(go.Scatter(x=frame["date"], y=frame["volume_avg20"], name="20-day volume avg",
                             line={"color": "#f3c976", "width": 1.2}), row=2, col=1)
    current_row = 3
    if show_rsi:
        fig.add_trace(go.Scatter(x=frame["date"], y=frame["rsi_14"], name="RSI 14",
                                 line={"color": "#c29aff"}), row=current_row, col=1)
        fig.add_hline(y=70, line_dash="dot", line_color="#ff7875", row=current_row, col=1)
        fig.add_hline(y=30, line_dash="dot", line_color="#58dfb7", row=current_row, col=1)
        current_row += 1
    if show_macd:
        colors = ["#58dfb7" if value >= 0 else "#ff7875" for value in frame["macd_histogram"]]
        fig.add_trace(go.Bar(x=frame["date"], y=frame["macd_histogram"], name="MACD histogram",
                             marker_color=colors, opacity=.56), row=current_row, col=1)
        fig.add_trace(go.Scatter(x=frame["date"], y=frame["macd"], name="MACD",
                                 line={"color": "#67baff"}), row=current_row, col=1)
        fig.add_trace(go.Scatter(x=frame["date"], y=frame["macd_signal"], name="Signal",
                                 line={"color": "#f3c976"}), row=current_row, col=1)
        current_row += 1
    if show_stochastic:
        fig.add_trace(go.Scatter(x=frame["date"], y=frame["stochastic"], name="Stochastic",
                                 line={"color": "#a89bff"}), row=current_row, col=1)
        fig.add_hline(y=80, line_dash="dot", line_color="#ff7875", row=current_row, col=1)
        fig.add_hline(y=20, line_dash="dot", line_color="#58dfb7", row=current_row, col=1)
    fig.update_xaxes(rangeslider_visible=True, row=rows, col=1)
    fig.update_yaxes(type="log" if scale == "Log" else "linear", row=1, col=1, title_text="PKR")
    fig.update_layout(title=f"{symbol} · {chart_type} with selectable overlays",
                      hovermode="x unified", dragmode="pan")
    _plot(_chart_style(fig, 670 + 105 * len(indicator_panels)), "company_price_chart")


def _company_page(
    catalog: pd.DataFrame,
    market: pd.DataFrame,
    preset: str,
    start: str,
    end: str,
) -> None:
    symbol = st.session_state.get("selected_symbol")
    if not symbol and not catalog.empty:
        symbol = "OGDC" if "OGDC" in catalog["symbol"].astype(str).tolist() else str(catalog.iloc[0]["symbol"])
        st.session_state["selected_symbol"] = symbol
    row = catalog[catalog["symbol"].astype(str) == str(symbol)] if symbol else pd.DataFrame()
    name = str(row.iloc[0]["name"]) if not row.empty else str(symbol or "")
    sector = str(row.iloc[0]["sector"]) if not row.empty else "Unclassified"
    _header(
        f"Stock View · {symbol or 'Select a ticker'}",
        market,
        "company",
        [("Market", "Market Overview"), (sector, "Sectors"), (str(symbol), "current")],
    )
    _show_refresh_state()
    if not symbol:
        st.info("Search for a listed stock in the sidebar.")
        return
    if st.button(f"＋ Add {symbol} to Compare", key="company_add_to_compare"):
        _add_to_compare("stock", str(symbol))
        st.rerun()
    st.caption(f"{name} · {sector}")
    full_history = _prices([str(symbol)], None, end)
    if full_history.empty:
        st.warning("No daily price history is saved for this instrument yet.")
        return
    start_with_indicators = (
        (date.fromisoformat(start) - timedelta(days=420)).isoformat()
        if start > "1990-01-01" else start
    )
    history = _prices([str(symbol)], start_with_indicators, end)
    chart_types = ["Candlestick", "Line", "Daily bars"]
    query_chart_type = str(st.query_params.get("chart", "Candlestick"))
    settings = st.columns(5)
    chart_type = settings[0].selectbox(
        "Chart type",
        chart_types,
        index=chart_types.index(query_chart_type) if query_chart_type in chart_types else 0,
        key="company_chart_type",
    )
    scale = settings[1].selectbox("Price scale", ["Linear", "Log"], key="company_scale")
    overlays = settings[2].multiselect(
        "Price overlays",
        ["SMA 20", "SMA 50", "SMA 200", "EMA 20", "Bollinger Bands"],
        default=[
            item for item in str(st.query_params.get("overlays", "SMA 20,SMA 50")).split(",")
            if item in ["SMA 20", "SMA 50", "SMA 200", "EMA 20", "Bollinger Bands"]
        ],
        key="company_overlays",
    )
    show_rsi = settings[3].checkbox("RSI panel", value=True, key="company_show_rsi")
    show_macd = settings[4].checkbox("MACD panel", value=False, key="company_show_macd")
    show_stochastic = st.checkbox("Stochastic panel", value=False, key="company_show_stochastic")

    visible = history[history["date"] >= pd.Timestamp(start)] if start > "1990-01-01" else history
    if preset == "1D" and visible.empty:
        visible = history.tail(1)
    if visible.empty:
        st.warning("No stored bars in this time range.")
        return
    price_board = market[market["symbol"].astype(str) == str(symbol)] if not market.empty else pd.DataFrame()
    quote = price_board.iloc[0] if not price_board.empty else pd.Series(dtype=object)
    enriched = add_indicators(history)
    last = enriched.iloc[-1]
    summary = summarize(visible)
    selected_range_return = (
        _finite(quote.get("change_pct")) if preset == "1D" else summary["change_pct"]
    )
    close = _finite(quote.get("price")) or float(last["close"])
    last52 = history.sort_values("date").tail(252)
    range_high = float(last52["high"].max()) if "high" in last52 else float(last52["close"].max())
    range_low = float(last52["low"].min()) if "low" in last52 else float(last52["close"].min())
    stats = st.columns(7)
    stats[0].metric("Last price", f"PKR {_number(close)}", _percent(quote.get("change_pct")))
    stats[1].metric("Selected-range return", _percent(selected_range_return))
    stats[2].metric("Market cap", f"PKR {_number(quote.get('market_cap'), 0)}")
    stats[3].metric("P/E", _number(quote.get("pe_ratio")))
    stats[4].metric("Dividend yield", _percent(quote.get("dividend_yield")))
    stats[5].metric("52-week range", f"{_number(range_low)} – {_number(range_high)}")
    stats[6].metric("Volume avg 30d", _number(quote.get("volume_avg_30d"), 0))
    range_fig = go.Figure()
    range_fig.add_trace(go.Bar(
        y=["52-week low → high"],
        x=[range_high - range_low],
        base=range_low,
        orientation="h",
        marker={"color": "#2a4651"},
        hovertemplate="Range: PKR %{base:,.2f} – %{x:,.2f}<extra></extra>",
        showlegend=False,
    ))
    range_fig.add_trace(go.Scatter(
        x=[close],
        y=["52-week low → high"],
        mode="markers+text",
        text=[f"Last {_number(close)}"],
        textposition="top center",
        marker={"color": "#58dfb7", "size": 12, "symbol": "diamond"},
        name="Latest price",
        hovertemplate="Latest price: PKR %{x:,.2f}<extra></extra>",
    ))
    range_fig.update_layout(title="Current price within the latest 252 saved sessions",
                            xaxis={"range": [range_low, range_high], "title": "PKR"},
                            yaxis={"visible": False}, showlegend=False)
    _plot(_chart_style(range_fig, 180), "company_52_week_range")
    _company_chart(history, str(symbol), chart_type, overlays, scale, show_rsi, show_macd,
                   show_stochastic, str(visible["date"].min().date()))

    peer_symbols = _sector_symbols(market, sector)
    compare_candidates = [candidate for candidate in peer_symbols if candidate != symbol]
    if compare_candidates:
        overlay_symbol = st.selectbox("Add a peer comparison overlay",
                                      ["None", *compare_candidates[:100]], key="company_peer_overlay")
        if overlay_symbol != "None":
            combined = _prices([str(symbol), overlay_symbol], start, end)
            if not combined.empty:
                combined["indexed"] = combined.groupby("symbol")["close"].transform(
                    lambda values: values / values.iloc[0] * 100
                )
                compare_fig = px.line(combined, x="date", y="indexed", color="symbol",
                                      title="Relative performance · first available close = 100")
                compare_fig.update_layout(yaxis_title="Indexed close")
                _plot(_chart_style(compare_fig, 320), "company_peer_overlay")
            _add_compare_col = st.columns([1, 4])
            if _add_compare_col[0].button(f"＋ Compare {overlay_symbol}", key="company_add_peer"):
                _add_to_compare("stock", overlay_symbol)
                st.rerun()
    returns = st.columns([1.1, 1.4], gap="large")
    with returns[0]:
        st.subheader("Returns vs sector and market")
        today = date.today()
        five_year_start = (today - timedelta(days=1826)).isoformat()
        sector_history = _prices(peer_symbols, five_year_start, end) if peer_symbols else pd.DataFrame()
        market_symbols = (
            market.sort_values("market_cap", ascending=False)["symbol"].astype(str).head(80).tolist()
            if not market.empty else []
        )
        market_history = _prices(market_symbols, five_year_start, end) if market_symbols else pd.DataFrame()
        caps = market.set_index("symbol")["market_cap"].to_dict() if "market_cap" in market else {}
        sector_index = build_weighted_index(sector_history, caps, "cap") if not sector_history.empty else pd.DataFrame()
        market_index = build_weighted_index(market_history, caps, "cap") if not market_history.empty else pd.DataFrame()
        sector_quotes = market[market["symbol"].astype(str).isin(peer_symbols)] if not market.empty else pd.DataFrame()
        daily_sector = _weighted_snapshot_return(sector_quotes)
        daily_market = _weighted_snapshot_return(market)
        windows = [
            ("1D", today),
            ("1W", today - timedelta(days=10)),
            ("1M", today - timedelta(days=30)),
            ("3M", today - timedelta(days=91)),
            ("6M", today - timedelta(days=183)),
            ("YTD", date(today.year, 1, 1)),
            ("1Y", today - timedelta(days=365)),
            ("3Y", today - timedelta(days=1095)),
            ("5Y", today - timedelta(days=1826)),
        ]
        return_rows = []
        for label, cutoff in windows:
            if label == "1D":
                stock_return = _finite(quote.get("change_pct"))
                sector_return = _finite(daily_sector)
                market_return = _finite(daily_market)
            else:
                stock_return = _price_return_since(full_history, cutoff)
                sector_return = _return_since_index(sector_index, cutoff)
                market_return = _return_since_index(market_index, cutoff)
            return_rows.append(
                {
                    "Period": label,
                    str(symbol): stock_return,
                    f"{sector} · synthetic": sector_return,
                    "PSX top-80 synthetic": market_return,
                }
            )
        if preset not in {"1D", "1W", "1M", "3M", "6M", "YTD", "1Y", "3Y", "5Y"}:
            return_rows.append(
                {
                    "Period": f"Selected ({preset})",
                    str(symbol): selected_range_return,
                    f"{sector} · synthetic": _return_since_index(
                        sector_index, date.fromisoformat(start)
                    ),
                    "PSX top-80 synthetic": _return_since_index(
                        market_index, date.fromisoformat(start)
                    ),
                }
            )
        st.dataframe(pd.DataFrame(return_rows), width="stretch", hide_index=True)
        st.caption("Sector is cap-weighted; PSX reference is a synthetic cap-weighted top-80 basket, not an official index.")
    with returns[1]:
        st.subheader("Peer leaders")
        if peer_symbols:
            peers = _performance_board(market, peer_symbols, preset, start, end)
            _table(peers.sort_values("period_return_pct", ascending=False)[
                [c for c in ["symbol", "name", "price", "period_return_pct", "market_cap"] if c in peers]
            ], "company_peers", top_n=10)

    with st.expander("Seasonality · monthly return heatmap"):
        monthly = history.copy().sort_values("date")
        monthly["month"] = monthly["date"].dt.month
        monthly["year"] = monthly["date"].dt.year
        monthly = monthly.groupby(["year", "month"], as_index=False).agg(
            first=("close", "first"), last=("close", "last")
        )
        monthly["return_pct"] = (monthly["last"] / monthly["first"] - 1) * 100
        if not monthly.empty:
            matrix = monthly.pivot(index="year", columns="month", values="return_pct").reindex(columns=range(1, 13))
            heat = go.Figure(go.Heatmap(z=matrix.values, x=[str(x) for x in matrix.columns],
                                        y=matrix.index.astype(str), zmid=0,
                                        colorscale=[[0, "#ed7373"], [.5, "#172a33"], [1, "#48d5ad"]],
                                        colorbar={"title": "Return %"}))
            _plot(_chart_style(heat, max(300, len(matrix) * 24)), "company_seasonality")
    with st.expander("Daily OHLCV history"):
        _table(visible.sort_values("date", ascending=False), "company_history", top_n=50)
    with st.expander("Optional AI analysis"):
        st.caption("This runs only when submitted and sends a compact summary for the selected stock.")
        with st.form("company_ai_form"):
            question = st.text_area("Question", "Summarize trend, momentum, and notable caveats.")
            submitted = st.form_submit_button("Generate analysis")
        if submitted:
            compact = {
                "symbol": symbol,
                "range": preset,
                "close": float(last["close"]),
                "range_return_pct": selected_range_return,
                "volatility_pct": summary["volatility_pct"],
                "sma_20": float(last["sma_20"]),
                "sma_50": float(last["sma_50"]),
                "sma_200": float(last["sma_200"]),
                "rsi_14": float(last["rsi_14"]),
                "macd": float(last["macd"]),
            }
            try:
                with st.spinner("Generating analysis…"):
                    answer = GroqAnalyzer().analyze(f"Question: {question}\nData: {compact}")
                st.markdown(answer)
                st.caption("Descriptive analysis only — not investment advice.")
            except Exception as error:
                st.error(f"AI analysis failed: {error}")


def _compare_page(market: pd.DataFrame, preset: str, start: str, end: str) -> None:
    _header("Compare", market, "compare", [("Market", "Market Overview"), ("Compare", "current")])
    _show_refresh_state()
    tray = st.session_state.get("compare_tray", [])
    stock_symbols = market["symbol"].astype(str).tolist() if not market.empty else []
    sectors = _sector_names(market)
    valid = []
    for token in tray:
        kind, _, value = token.partition(":")
        if (kind == "stock" and value in stock_symbols) or (kind == "sector" and value in sectors):
            valid.append(token)
    st.session_state["compare_tray"] = valid
    additional = st.multiselect("Add to this comparison", [f"stock:{s}" for s in stock_symbols] +
                                [f"sector:{s}" for s in sectors], key="compare_add_picker")
    if st.button("Add selected entities", key="compare_add_entities"):
        for token in additional:
            kind, value = token.split(":", 1)
            _add_to_compare(kind, value)
        st.rerun()
    tray = st.session_state.get("compare_tray", [])
    if not tray:
        st.info("The Compare tray is empty. Select stocks or sectors in another report and add them with ＋.")
        return
    weighting = st.selectbox("Sector weighting", ["Equal weight", "Market-cap weight"],
                             key="compare_weighting")
    if preset == "1D":
        rows = []
        for token in tray:
            kind, value = token.split(":", 1)
            if kind == "stock":
                quote = market[market["symbol"].astype(str) == value]
                change = _finite(quote.iloc[0].get("change_pct")) if not quote.empty else None
            else:
                symbols = _sector_symbols(market, value)
                quote = market[market["symbol"].astype(str).isin(symbols)]
                change = pd.to_numeric(quote.get("change_pct"), errors="coerce").mean() if not quote.empty else None
            rows.append({"Entity": f"{kind.title()} · {value}", "Daily return (%)": change})
        comparison = pd.DataFrame(rows).dropna(subset=["Daily return (%)"])
        if comparison.empty:
            st.info("No daily returns are available for the selected entities.")
            return
        fig = px.bar(comparison, x="Daily return (%)", y="Entity", orientation="h",
                     color="Daily return (%)", color_continuous_scale=["#ed7373", "#223942", "#48d5ad"],
                     color_continuous_midpoint=0, title="Selected-session comparison")
        fig.update_layout(coloraxis_showscale=False)
        _plot(_chart_style(fig, max(320, len(comparison) * 55)), "compare_daily")
        st.dataframe(comparison.sort_values("Daily return (%)", ascending=False),
                     width="stretch", hide_index=True)
        return
    labels = []
    series = []
    for token in tray:
        kind, value = token.split(":", 1)
        values = _entity_index(
            kind,
            value,
            market,
            preset,
            start,
            end,
            weighting="cap" if weighting == "Market-cap weight" else "equal",
            cap_symbols=stock_symbols,
        )
        if values.empty:
            continue
        values = values[["date", "return_pct"]].copy()
        values["entity"] = f"{kind.title()} · {value}"
        series.append(values)
        labels.append(value)
    if series:
        combined = pd.concat(series, ignore_index=True)
        fig = px.line(combined, x="date", y="return_pct", color="entity",
                      title="Relative return · each series starts at 0%")
        fig.update_layout(yaxis_title="Return (%)", hovermode="x unified")
        _plot(_chart_style(fig, 470), "compare_returns")
        latest = combined.sort_values("date").groupby("entity").tail(1).sort_values("return_pct", ascending=False)
        _table(latest, "compare_summary", "Comparison summary", top_n=50, allow_company=False)
    else:
        st.warning("The selected symbols/sectors have no historical prices in this range.")
    st.subheader("Compare tray")
    for index, token in enumerate(list(st.session_state.get("compare_tray", []))):
        kind, value = token.split(":", 1)
        a, b = st.columns([4, 1])
        a.markdown(f"`{kind.title()}` · **{value}**")
        if b.button("Remove", key=f"compare_remove_{index}"):
            st.session_state["compare_tray"].remove(token)
            st.rerun()


def _screener_page(
    market: pd.DataFrame,
    coverage: pd.DataFrame,
    preset: str,
    start: str,
    end: str,
) -> None:
    _header("Screener", market, "screener", [("Market", "Market Overview"), ("Screener", "current")])
    _show_refresh_state()
    if market.empty:
        st.info("A current market snapshot is required to screen instruments.")
        return
    symbols = _universe_symbols(market, coverage)
    frame = _performance_board(market, symbols, preset, start, end)
    frame["period_return_pct"] = pd.to_numeric(frame["period_return_pct"], errors="coerce")
    cols = st.columns(6)
    sectors = _sector_names(market)
    selected_sectors = cols[0].multiselect("Sectors", sectors, key="screener_sectors")
    active_only = cols[1].checkbox("Traded today only", value=False, key="screener_active")
    show_52w = cols[2].checkbox("Add 52-week metrics", value=False, key="screener_52w")
    sort_by = cols[3].selectbox("Sort by", ["period_return_pct", "market_cap", "volume_avg_30d",
                                             "pe_ratio", "dividend_yield", "price"], key="screener_sort")
    ascending = cols[4].checkbox("Ascending", value=False, key="screener_ascending")
    top_n = cols[5].selectbox("Results", [10, 25, 50, 100, "All"], index=2, key="screener_limit")
    if selected_sectors:
        frame = frame[frame["sector_name"].isin(selected_sectors)]
    if active_only and "traded_today" in frame:
        frame = frame[frame["traded_today"].fillna(False).astype(bool)]

    with st.expander("Fundamental and liquidity filters", expanded=True):
        f1, f2, f3, f4 = st.columns(4)
        price_min = f1.number_input("Minimum price (PKR)", min_value=0.0, value=0.0, key="screener_price_min")
        cap_min = f2.number_input("Minimum market cap", min_value=0.0, value=0.0, key="screener_cap_min")
        volume_min = f3.number_input("Minimum 30-day avg volume", min_value=0.0, value=0.0, key="screener_volume_min")
        pe_max = f4.number_input("Maximum P/E (0 = ignore)", min_value=0.0, value=0.0, key="screener_pe_max")
        f5, f6, f7 = st.columns(3)
        dividend_min = f5.number_input("Minimum dividend yield (%)", min_value=0.0, value=0.0,
                                       key="screener_dividend_min")
        return_min = f6.number_input("Minimum range return (%)", value=-100.0, key="screener_return_min")
        return_max = f7.number_input("Maximum range return (%)", value=1000.0, key="screener_return_max")
    for column in ["price", "market_cap", "volume_avg_30d", "pe_ratio", "dividend_yield"]:
        if column in frame:
            frame[column] = pd.to_numeric(frame[column], errors="coerce")
    frame = frame[
        (frame["price"] >= price_min)
        & (frame["market_cap"] >= cap_min)
        & (frame["volume_avg_30d"] >= volume_min)
        & (frame["period_return_pct"].fillna(-999) >= return_min)
        & (frame["period_return_pct"].fillna(999) <= return_max)
    ]
    if pe_max > 0:
        frame = frame[frame["pe_ratio"].isna() | (frame["pe_ratio"] <= pe_max)]
    if dividend_min > 0:
        frame = frame[frame["dividend_yield"].fillna(0) >= dividend_min]
    if show_52w:
        ranges = _price_ranges(frame["symbol"].astype(str).tolist(), end)
        frame = frame.merge(ranges, on="symbol", how="left")
    if sort_by in frame:
        frame = frame.sort_values(sort_by, ascending=ascending, na_position="last")
    st.caption(f"{len(frame):,} instruments match · {_freshness(market)}")
    shown = frame if top_n == "All" else frame.head(int(top_n))
    _table(shown, "screener_results", top_n=50)
    if st.button("Send current results to Market Map", key="screener_to_map"):
        st.session_state["map_universe"] = "Compare tray"
        for item in shown["symbol"].astype(str):
            _add_to_compare("stock", item)
        _page_to("Market Map")
        st.rerun()


def _data_coverage_page(
    coverage: pd.DataFrame,
    market: pd.DataFrame,
    runs: pd.DataFrame,
    debt_tables: dict[str, pd.DataFrame],
) -> None:
    _header("Data & Coverage", market, "coverage",
            [("Market", "Market Overview"), ("Data & Coverage", "current")])
    _show_refresh_state()
    if coverage.empty:
        st.warning("No instrument directory has been collected.")
        return
    equities = coverage[coverage["is_debt"] == 0]
    debts = coverage[coverage["is_debt"] == 1]
    history_count = int((equities["sessions"] > 0).sum())
    missing_count = int((equities["sessions"] == 0).sum())
    totals = st.columns(5)
    totals[0].metric("Directory instruments", f"{len(coverage):,}")
    totals[1].metric("Equities with history", f"{history_count:,}/{len(equities):,}")
    totals[2].metric("No bars yet", f"{missing_count:,}")
    totals[3].metric("Debt listings", f"{len(debts):,}")
    totals[4].metric("Flagged bars", f"{int(coverage['anomaly_rows'].sum()):,}")
    st.progress(history_count / len(equities) if len(equities) else 0,
                text=f"History coverage · {history_count:,} of {len(equities):,} non-debt symbols")
    if not runs.empty:
        run = runs.iloc[0]
        completed = int(run["completed_symbols"] or 0)
        expected = int(run["expected_symbols"] or 0)
        st.subheader("Backfill progress")
        st.write(
            f"**Run #{int(run['id'])} · {run['status']}** · {completed:,}/{expected:,} histories · "
            f"{int(run['failed_symbols'] or 0):,} issues · {int(run['snapshot_rows'] or 0):,} snapshot rows"
        )
        if expected:
            st.progress(min(completed / expected, 1), text="Current run completion")
        progress = runs.sort_values("id").tail(20).copy()
        progress["progress_pct"] = progress["completed_symbols"].div(
            progress["expected_symbols"].replace(0, np.nan)
        ).fillna(0).mul(100)
        chart = px.bar(progress, x="id", y="progress_pct", color="status",
                       title="History saved per sync run")
        chart.update_yaxes(title="Completed symbols (%)", range=[0, 100])
        _plot(_chart_style(chart, 320), "coverage_run_history")
        failures = load_sync_failures(int(run["id"]))
        if not failures.empty:
            _table(failures, "coverage_latest_failures", "Latest run issues", top_n=50,
                   allow_company=False)
        with st.expander("Recent sync runs"):
            _table(runs.head(20), "coverage_runs", top_n=20, allow_company=False)
    else:
        st.info("No backfill runs recorded yet.")
    st.subheader("Instrument directory")
    filters = st.columns(3)
    query = filters[0].text_input("Find symbol, company or sector", key="coverage_search")
    only_missing = filters[1].checkbox("No saved history", key="coverage_missing")
    only_anomalies = filters[2].checkbox("Has flagged bars", key="coverage_anomalies")
    filtered = coverage.copy()
    if query:
        mask = (
            filtered["symbol"].astype(str).str.contains(query, case=False, na=False)
            | filtered["name"].astype(str).str.contains(query, case=False, na=False)
            | filtered["sector"].astype(str).str.contains(query, case=False, na=False)
        )
        filtered = filtered[mask]
    if only_missing:
        filtered = filtered[(filtered["is_debt"] == 0) & (filtered["sessions"] == 0)]
    if only_anomalies:
        filtered = filtered[filtered["anomaly_rows"] > 0]
    _table(filtered, "coverage_directory", top_n=50)
    if debt_tables:
        with st.expander("Debt-market schedules"):
            for name, table in debt_tables.items():
                _table(table, f"debt_{name}", name, top_n=25, allow_company=False)
    st.info(
        "The public portal can omit records or quotes. Coverage and anomalies are visible here; "
        "a successful download cannot prove that the upstream archive itself is complete."
    )


def _show_refresh_state() -> None:
    state = st.session_state.get("snapshot_refresh_state", "")
    if state == "queued":
        st.info("Fresh market snapshot requested; waiting for the rate-limited worker.")
    elif state == "timeout":
        st.warning("The refresh has not completed within one minute; showing the latest saved data.")
    elif isinstance(state, str) and state.startswith("error:"):
        st.warning(f"Could not refresh market data: {state[6:]}")
    elif state == "complete":
        st.success("The latest market snapshot was refreshed.")
    elif isinstance(state, str) and state.startswith("complete:"):
        st.success(f"Fresh market snapshot saved ({state.split(':', 1)[1]} rows).")


def _sync_url_state(
    page: str,
    preset: str,
    custom_range: tuple[date, date] | date,
) -> None:
    st.query_params["page"] = page.lower().replace(" ", "-").replace("&", "and")
    st.query_params["range"] = preset
    tray = st.session_state.get("compare_tray", [])
    if tray:
        st.query_params["compare"] = ",".join(tray)
    elif "compare" in st.query_params:
        del st.query_params["compare"]
    symbol = st.session_state.get("selected_symbol")
    if symbol:
        st.query_params["symbol"] = symbol
    sector = st.session_state.get("selected_sector")
    if sector:
        st.query_params["sector"] = sector
    if preset == "Custom" and isinstance(custom_range, tuple) and len(custom_range) == 2:
        st.query_params["from"] = min(custom_range).isoformat()
        st.query_params["to"] = max(custom_range).isoformat()
    else:
        for key in ("from", "to"):
            if key in st.query_params:
                del st.query_params[key]
    if st.session_state.get("company_chart_type"):
        st.query_params["chart"] = st.session_state["company_chart_type"]
    if st.session_state.get("company_overlays"):
        st.query_params["overlays"] = ",".join(st.session_state["company_overlays"])
    if st.session_state.get("global_search"):
        st.query_params["q"] = st.session_state["global_search"]
    elif "q" in st.query_params:
        del st.query_params["q"]


initialize()
provider = PSXDataProvider()
catalog = search_instruments()
coverage = load_coverage()
if not catalog.empty and not coverage.empty:
    catalog = catalog.merge(coverage[["symbol", "is_debt"]], on="symbol", how="left")
    catalog["is_debt"] = catalog["is_debt"].fillna(0).astype(int)
else:
    catalog["is_debt"] = pd.Series(dtype=int)
equity_catalog = catalog[catalog["is_debt"] == 0].copy() if not catalog.empty else catalog
market = load_latest_market_snapshot()
sync_runs = load_sync_runs()
debt_tables = load_latest_debt_market_snapshot()
available_symbols = set(catalog["symbol"].astype(str)) if not catalog.empty else set()
available_sectors = set(_sector_names(market))

if "compare_tray" not in st.session_state:
    raw_compare = st.query_params.get("compare", "")
    candidates = [item for item in str(raw_compare).split(",") if item]
    st.session_state["compare_tray"] = [
        item for item in candidates
        if (item.startswith("stock:") and item.split(":", 1)[1] in available_symbols)
        or (item.startswith("sector:") and item.split(":", 1)[1] in available_sectors)
    ]
page_lookup = {option.lower().replace(" ", "-").replace("&", "and"): option for option in PAGE_OPTIONS}
page_lookup["company"] = "Stock View"
pending_navigation = st.session_state.pop("_pending_navigation", None)
if pending_navigation:
    st.session_state["workspace"] = pending_navigation["page"]
    if pending_navigation.get("symbol"):
        st.session_state["selected_symbol"] = pending_navigation["symbol"]
    if pending_navigation.get("sector"):
        st.session_state["selected_sector"] = pending_navigation["sector"]
if "workspace" in st.session_state:
    if st.session_state["workspace"] == "Company":
        st.session_state["workspace"] = "Stock View"
    elif st.session_state["workspace"] not in PAGE_OPTIONS:
        st.session_state["workspace"] = "Market Overview"
if "workspace" not in st.session_state:
    query_page = page_lookup.get(str(st.query_params.get("page", "")))
    st.session_state["workspace"] = query_page or "Market Overview"
with st.sidebar:
    st.markdown("## PSX Analyzer")
    st.caption("Market · sectors · companies · comparison")
    st.radio("Workspace", PAGE_OPTIONS, key="workspace")
    page = st.session_state["workspace"]
    st.divider()
    st.caption("GLOBAL SEARCH")
    if "global_search" not in st.session_state:
        st.session_state["global_search"] = str(st.query_params.get("q", ""))
    global_query = st.text_input("Ticker or company", key="global_search", placeholder="Search listed instruments")
    if global_query and not equity_catalog.empty:
        results = equity_catalog[
            equity_catalog["symbol"].astype(str).str.contains(global_query, case=False, na=False)
            | equity_catalog["name"].astype(str).str.contains(global_query, case=False, na=False)
            | equity_catalog["sector"].astype(str).str.contains(global_query, case=False, na=False)
        ].head(20)
        if not results.empty:
            result_symbols = results["symbol"].astype(str).tolist()
            chosen = st.selectbox(
                "Search results",
                result_symbols,
                key="global_search_result",
                format_func=lambda value: (
                    f"{value} · {results.loc[results['symbol'] == value, 'name'].iloc[0]}"
                ),
            )
            if st.button("Open Stock View", key="global_search_open", width="stretch"):
                _page_to("Stock View", symbol=str(chosen))
                st.rerun()
        else:
            st.caption("No matching instruments.")
    st.divider()
    st.caption("DATE RANGE · THIS PAGE")
    range_key = "range_" + page.lower().replace(" ", "_").replace("&", "and")
    query_range = str(st.query_params.get("range", ""))
    if range_key not in st.session_state:
        st.session_state[range_key] = query_range if query_range in RANGE_OPTIONS else PAGE_DEFAULT_RANGE[page]
    preset = st.selectbox("Quick range", RANGE_OPTIONS, key=range_key)
    default_custom = (date.today() - timedelta(days=90), date.today())
    try:
        query_start = date.fromisoformat(str(st.query_params.get("from", "")))
        query_end = date.fromisoformat(str(st.query_params.get("to", "")))
        default_custom = (query_start, query_end)
    except ValueError:
        pass
    custom_range: tuple[date, date] | date = default_custom
    if preset == "Custom":
        custom_range = st.date_input(
            "Custom dates",
            value=default_custom,
            min_value=date(1990, 1, 1),
            max_value=date.today(),
            key=f"custom_{range_key}",
        )
    sync_ranges = st.checkbox("Sync ranges across pages", key="sync_ranges")
    if sync_ranges:
        for option in PAGE_OPTIONS:
            if option != page:
                other_key = "range_" + option.lower().replace(" ", "_").replace("&", "and")
                st.session_state[other_key] = preset
    earliest = coverage["first_date"].dropna().min() if not coverage.empty else None
    range_start, range_end = _range_bounds(preset, custom_range, earliest)
    st.caption(f"{range_start} → {range_end}")
    st.divider()
    st.caption("COMPARE TRAY")
    tray = list(st.session_state["compare_tray"])
    if not tray:
        st.caption("Empty — use ＋ on a table, chart, stock or sector.")
    for index, token in enumerate(tray):
        kind, value = token.split(":", 1)
        left, right = st.columns([4, 1])
        left.markdown(f"`{kind}` · {value}")
        if right.button("×", key=f"tray_remove_{index}", help="Remove from comparison"):
            st.session_state["compare_tray"].remove(token)
            st.rerun()
    if st.button(f"Open Compare ({len(tray)})", key="open_compare", width="stretch"):
        _page_to("Compare")
        st.rerun()
    st.divider()
    st.caption(f"Market data · {_freshness(market)}")
    if st.button("Refresh market snapshot", key="sidebar_refresh", width="stretch"):
        _queue_refresh()
        st.rerun()
    st.caption("Daily snapshots and available EOD history. Synthetic indexes are labeled.")

if "selected_symbol" not in st.session_state:
    url_symbol = str(st.query_params.get("symbol", ""))
    st.session_state["selected_symbol"] = url_symbol if url_symbol in available_symbols else (
        "OGDC" if "OGDC" in available_symbols else next(iter(sorted(available_symbols)), "")
    )
if "selected_sector" not in st.session_state:
    url_sector = str(st.query_params.get("sector", ""))
    st.session_state["selected_sector"] = url_sector if url_sector in available_sectors else ""

_ensure_startup_refresh()
_watch_snapshot_refresh()
_show_refresh_state()
market = load_latest_market_snapshot()
coverage = load_coverage()
sync_runs = load_sync_runs()
debt_tables = load_latest_debt_market_snapshot()
_sync_url_state(page, preset, custom_range)

if page == "Market Overview":
    _market_overview(market, coverage, preset, range_start, range_end)
elif page == "Market Map":
    _market_map(market, coverage, preset, range_start, range_end)
elif page == "Sectors":
    _sectors_page(market, coverage, preset, range_start, range_end)
elif page == "Stock View":
    _company_page(equity_catalog, market, preset, range_start, range_end)
elif page == "Compare":
    _compare_page(market, preset, range_start, range_end)
elif page == "Screener":
    _screener_page(market, coverage, preset, range_start, range_end)
else:
    _data_coverage_page(coverage, market, sync_runs, debt_tables)
