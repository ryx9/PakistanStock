import pandas as pd

from pakistan_stock.reports import build_market_breadth, build_weighted_index, correlation_matrix


def _sample_prices():
    return pd.DataFrame(
        [
            {"symbol": "AAA", "date": day, "close": close, "volume": volume}
            for day, close, volume in [
                ("2024-01-01", 100.0, 100),
                ("2024-01-02", 110.0, 120),
                ("2024-01-03", 110.0, 130),
                ("2024-01-04", 121.0, 140),
                ("2024-01-05", 121.0, 150),
                ("2024-01-06", 133.1, 160),
            ]
        ]
        + [
            {"symbol": "BBB", "date": day, "close": close, "volume": volume}
            for day, close, volume in [
                ("2024-01-01", 100.0, 100),
                ("2024-01-02", 90.0, 110),
                ("2024-01-03", 99.0, 120),
                ("2024-01-04", 89.1, 130),
                ("2024-01-05", 98.01, 140),
                ("2024-01-06", 88.209, 150),
            ]
        ]
    )


def test_synthetic_sector_index_supports_equal_and_market_cap_weighting():
    prices = _sample_prices()

    equal = build_weighted_index(prices, weighting="equal")
    cap_weighted = build_weighted_index(
        prices, market_caps={"AAA": 3.0, "BBB": 1.0}, weighting="cap"
    )

    assert equal.iloc[0]["index"] == 100
    assert round(equal.iloc[1]["daily_return_pct"], 2) == 0
    assert round(cap_weighted.iloc[1]["daily_return_pct"], 2) == 5
    assert round(cap_weighted.iloc[-1]["return_pct"], 2) > 0


def test_breadth_and_correlation_reports_are_well_formed():
    prices = _sample_prices()

    breadth = build_market_breadth(prices)
    correlation = correlation_matrix(prices)

    assert len(breadth) == 5
    assert breadth.iloc[0]["advancers"] == 1
    assert breadth.iloc[0]["decliners"] == 1
    assert list(correlation.index) == ["AAA", "BBB"]
    assert correlation.loc["AAA", "AAA"] == 1
