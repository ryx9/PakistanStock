from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path

import pandas as pd
from psxdata import PSXClient

from pakistan_stock.database import DEFAULT_DB_PATH


class PSXDataProvider:
    """PSX site-backed catalog, full EOD history, and live screener snapshots."""

    BENCHMARK_INDICES: tuple[str, ...] = ("KSE100", "ALLSHR", "KSE30", "KMI30")

    def __init__(self, client: PSXClient | None = None) -> None:
        cache_dir = Path(DEFAULT_DB_PATH).parent / "psxdata-cache"
        self.client = client or PSXClient(cache_dir=str(cache_dir))

    def symbols(self) -> pd.DataFrame:
        frame = self.client.symbols(cache=False)
        if frame.empty or "symbol" not in frame.columns:
            raise RuntimeError("PSX returned an empty or malformed symbol directory.")
        symbols = frame["symbol"].astype("string").str.strip()
        if symbols.isna().any() or symbols.eq("").any() or symbols.duplicated().any():
            raise RuntimeError("PSX returned blank or duplicate symbols; refusing an incomplete sync.")
        return frame.assign(symbol=symbols).rename(columns={"sector_name": "sector"}).copy()

    @staticmethod
    def price_history_universe(symbols: pd.DataFrame) -> pd.DataFrame:
        if "is_debt" not in symbols.columns:
            return symbols.copy()
        return symbols.loc[~symbols["is_debt"].fillna(False).astype(bool)].copy()

    def history(
        self, symbol: str, start: str | None = None, end: str | None = None
    ) -> pd.DataFrame:
        frame = self.client.stocks(symbol.strip().upper(), start=start, end=end)
        if frame.empty:
            raise ValueError(f"PSX returned no historical prices for {symbol}.")
        required = {"date", "open", "high", "low", "close", "volume"}
        missing = required - set(frame.columns)
        if missing:
            raise RuntimeError(f"PSX history for {symbol} is missing fields: {sorted(missing)}")
        columns = ["date", "open", "high", "low", "close", "volume"]
        if "is_anomaly" in frame.columns:
            columns.append("is_anomaly")
        return frame[columns].copy()

    def index_history(
        self, index_symbol: str, start: str | None = None, end: str | None = None
    ) -> pd.DataFrame:
        return self.history(index_symbol, start=start, end=end)

    def quote(self, symbol: str) -> dict[str, object] | None:
        frame = self.client.quote(symbol.strip().upper())
        if frame.empty:
            return None
        result = frame.iloc[0].to_dict()
        result["observed_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        result["price"] = result.get("price")
        return result

    def market_snapshot(self) -> pd.DataFrame:
        frame = self.client.screener(cache=False)
        if frame.empty or "symbol" not in frame.columns:
            raise RuntimeError("PSX returned an empty or malformed market snapshot.")
        symbols = frame["symbol"].astype("string").str.strip()
        if symbols.isna().any() or symbols.eq("").any() or symbols.duplicated().any():
            raise RuntimeError("PSX returned blank or duplicate snapshot symbols.")
        snapshot = frame.assign(symbol=symbols).copy()
        snapshot.attrs["source"] = "psxdata.screener"
        snapshot.attrs["observed_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        return snapshot

    def debt_market_snapshot(self) -> dict[str, pd.DataFrame]:
        tables = self.client.debt_market(cache=False)
        if not tables or not any(not frame.empty for frame in tables.values()):
            raise RuntimeError("PSX returned no current debt-market instrument data.")
        return tables
