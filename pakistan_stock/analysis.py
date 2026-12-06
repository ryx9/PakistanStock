from __future__ import annotations

import pandas as pd


def sanitize_ohlc(prices: pd.DataFrame) -> pd.DataFrame:
    """Clean non-positive OHLC artifacts (e.g. open/high/low == 0 on thin EOD bars) using close."""
    if prices.empty or "close" not in prices:
        return prices.copy()
    frame = prices.copy()
    close = pd.to_numeric(frame["close"], errors="coerce")
    frame["close"] = close
    for col in ("open", "high", "low"):
        if col in frame:
            vals = pd.to_numeric(frame[col], errors="coerce")
            vals = vals.where(vals > 0, close)
            frame[col] = vals
    if "high" in frame:
        frame["high"] = frame[["high", "close"]].max(axis=1)
    if "low" in frame:
        frame["low"] = frame[["low", "close"]].min(axis=1)
    return frame


def add_indicators(prices: pd.DataFrame) -> pd.DataFrame:
    if prices.empty:
        return prices.copy()
    result = sanitize_ohlc(prices.sort_values("date"))
    result["daily_return_pct"] = result["close"].pct_change() * 100
    result["sma_20"] = result["close"].rolling(20, min_periods=1).mean()
    result["sma_50"] = result["close"].rolling(50, min_periods=1).mean()
    result["sma_200"] = result["close"].rolling(200, min_periods=1).mean()
    result["drawdown_pct"] = (result["close"] / result["close"].cummax() - 1) * 100
    previous_close = result["close"].shift()
    true_range = pd.concat(
        [
            result["high"] - result["low"] if "high" in result else pd.Series(index=result.index, dtype=float),
            (result["high"] - previous_close).abs() if "high" in result else pd.Series(index=result.index, dtype=float),
            (result["low"] - previous_close).abs() if "low" in result else pd.Series(index=result.index, dtype=float),
        ],
        axis=1,
    ).max(axis=1)
    result["atr_14"] = true_range.rolling(14, min_periods=1).mean()
    change = result["close"].diff()
    gains = change.clip(lower=0).ewm(alpha=1 / 14, min_periods=14, adjust=False).mean()
    losses = -change.clip(upper=0).ewm(alpha=1 / 14, min_periods=14, adjust=False).mean()
    relative_strength = gains.div(losses.where(losses != 0))
    rsi = 100 - 100 / (1 + relative_strength)
    rsi = rsi.mask((losses == 0) & (gains > 0), 100)
    result["rsi_14"] = rsi.fillna(50)
    fast = result["close"].ewm(span=12, adjust=False).mean()
    slow = result["close"].ewm(span=26, adjust=False).mean()
    result["macd"] = fast - slow
    result["macd_signal"] = result["macd"].ewm(span=9, adjust=False).mean()
    result["macd_histogram"] = result["macd"] - result["macd_signal"]
    return result


def summarize(prices: pd.DataFrame) -> dict[str, float | int | None]:
    if prices.empty:
        return {"sessions": 0, "latest_close": None, "change_pct": None, "volatility_pct": None}
    close = prices.sort_values("date")["close"].dropna()
    returns = close.pct_change().dropna()
    clean_returns = returns[returns.abs() <= 0.5]
    vol_source = clean_returns if len(clean_returns) > 1 else returns
    change = (close.iloc[-1] / close.iloc[0] - 1) * 100 if len(close) > 1 else None
    volatility = vol_source.std() * (252**0.5) * 100 if len(vol_source) > 1 else None
    return {
        "sessions": int(len(close)),
        "latest_close": float(close.iloc[-1]),
        "change_pct": float(change) if change is not None else None,
        "volatility_pct": float(volatility) if volatility is not None else None,
    }


def sector_performance(prices: pd.DataFrame, instruments: pd.DataFrame) -> pd.DataFrame:
    if prices.empty or instruments.empty:
        return pd.DataFrame(columns=["sector", "change_pct", "symbols"])
    changes = (
        prices.sort_values("date")
        .groupby("symbol", as_index=False)
        .agg(first=("close", "first"), last=("close", "last"))
    )
    changes["change_pct"] = (changes["last"] / changes["first"] - 1) * 100
    merged = changes.merge(instruments[["symbol", "sector"]], on="symbol", how="left")
    return (
        merged.groupby("sector", as_index=False)
        .agg(change_pct=("change_pct", "mean"), symbols=("symbol", "count"))
        .sort_values("change_pct", ascending=False)
    )
