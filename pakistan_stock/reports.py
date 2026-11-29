from __future__ import annotations

import pandas as pd


def build_market_breadth(prices: pd.DataFrame) -> pd.DataFrame:
    columns = [
        "date",
        "advancers",
        "decliners",
        "unchanged",
        "up_volume",
        "down_volume",
        "advance_decline",
        "up_down_volume_ratio",
    ]
    if prices.empty:
        return pd.DataFrame(columns=columns)
    frame = prices.sort_values(["symbol", "date"]).copy()
    frame["previous_close"] = frame.groupby("symbol", sort=False)["close"].shift()
    frame = frame.dropna(subset=["previous_close"])
    if frame.empty:
        return pd.DataFrame(columns=columns)
    frame["advancers"] = frame["close"] > frame["previous_close"]
    frame["decliners"] = frame["close"] < frame["previous_close"]
    frame["unchanged"] = frame["close"] == frame["previous_close"]
    volume = (
        pd.to_numeric(frame["volume"], errors="coerce")
        if "volume" in frame
        else pd.Series(0.0, index=frame.index)
    )
    frame["up_volume"] = volume.where(frame["advancers"], 0).fillna(0)
    frame["down_volume"] = volume.where(frame["decliners"], 0).fillna(0)
    result = (
        frame.groupby("date", as_index=False)
        .agg(
            advancers=("advancers", "sum"),
            decliners=("decliners", "sum"),
            unchanged=("unchanged", "sum"),
            up_volume=("up_volume", "sum"),
            down_volume=("down_volume", "sum"),
        )
        .sort_values("date")
    )
    result["advance_decline"] = result["advancers"] - result["decliners"]
    result["up_down_volume_ratio"] = result["up_volume"].div(
        result["down_volume"].replace(0, pd.NA)
    )
    return result.reindex(columns=columns)


def build_weighted_index(
    prices: pd.DataFrame,
    market_caps: pd.Series | dict[str, float] | None = None,
    weighting: str = "equal",
) -> pd.DataFrame:
    if prices.empty:
        return pd.DataFrame(columns=["date", "index", "daily_return_pct", "return_pct"])
    close = (
        prices.pivot(index="date", columns="symbol", values="close")
        .sort_index()
        .apply(pd.to_numeric, errors="coerce")
    )
    returns = close.pct_change(fill_method=None)
    if weighting == "cap" and market_caps is not None:
        weights = pd.Series(market_caps, dtype=float).reindex(close.columns).fillna(0).clip(lower=0)
        if weights.sum() == 0:
            weights = pd.Series(1.0, index=close.columns)
    elif weighting == "equal":
        weights = pd.Series(1.0, index=close.columns)
    else:
        raise ValueError("weighting must be 'equal' or 'cap'")
    weighted_returns = returns.mul(weights, axis="columns")
    available_weights = returns.notna().mul(weights, axis="columns").sum(axis="columns")
    daily_returns = weighted_returns.sum(axis="columns", min_count=1).div(
        available_weights.replace(0, pd.NA)
    )
    daily_returns = daily_returns.fillna(0)
    index_values = (1 + daily_returns).cumprod() * 100
    result = pd.DataFrame(
        {
            "date": index_values.index,
            "index": index_values.values,
            "daily_return_pct": daily_returns.values * 100,
            "return_pct": (index_values.values / 100 - 1) * 100,
        }
    )
    return result


def correlation_matrix(prices: pd.DataFrame) -> pd.DataFrame:
    if prices.empty:
        return pd.DataFrame()
    close = prices.pivot(index="date", columns="symbol", values="close").sort_index()
    return close.pct_change(fill_method=None).corr(min_periods=5)
