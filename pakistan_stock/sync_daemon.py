from __future__ import annotations

import argparse
import fcntl
import logging
import os
import signal
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

from pakistan_stock.database import (
    DEFAULT_DB_PATH,
    finish_sync_run,
    initialize,
    interrupt_running_syncs,
    record_sync_progress,
    save_debt_market_snapshot,
    save_index_prices,
    save_market_snapshot,
    save_prices,
    save_universe,
    start_sync_run,
)
from pakistan_stock.market_data import PSXDataProvider

logger = logging.getLogger("pakistan_stock.sync")


def snapshot_refresh_request_path(db_path: str | Path = DEFAULT_DB_PATH) -> Path:
    return Path(db_path).parent / ".psx-snapshot-refresh.request"


def request_market_snapshot_refresh(db_path: str | Path = DEFAULT_DB_PATH) -> str:
    requested_at = time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime())
    request_path = snapshot_refresh_request_path(db_path)
    request_path.parent.mkdir(parents=True, exist_ok=True)
    request_path.write_text(f"{requested_at}\n", encoding="utf-8")
    return requested_at


@contextmanager
def acquire_sync_lock(db_path: str | Path = DEFAULT_DB_PATH) -> Iterator[None]:
    lock_path = Path(db_path).parent / ".psx-sync.lock"
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    with lock_path.open("a") as lock_file:
        try:
            fcntl.flock(lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise RuntimeError("Another PSX sync worker is already running.") from error
        try:
            yield
        finally:
            fcntl.flock(lock_file, fcntl.LOCK_UN)


class SyncWorker:
    def __init__(
        self,
        provider: PSXDataProvider | None = None,
        db_path: str | Path = DEFAULT_DB_PATH,
        min_request_interval: float = 1.0,
        snapshot_interval: float = 15 * 60,
        history_interval: float = 24 * 60 * 60,
        rate_limit_cooldown: float = 5 * 60,
        stop_event: threading.Event | None = None,
    ) -> None:
        if min_request_interval < 1.0:
            raise ValueError("min_request_interval must be at least one second")
        if snapshot_interval < 300 or history_interval < 3600 or rate_limit_cooldown < 300:
            raise ValueError(
                "snapshot interval must be >=300s, history interval >=3600s, "
                "and rate-limit cooldown >=300s"
            )
        self.provider = provider or PSXDataProvider()
        self.db_path = db_path
        self.min_request_interval = min_request_interval
        self.snapshot_interval = snapshot_interval
        self.history_interval = history_interval
        self.rate_limit_cooldown = rate_limit_cooldown
        self.stop_event = stop_event or threading.Event()
        self._last_request: float | None = None
        self._next_snapshot = 0.0

    def run(self, once: bool = False) -> None:
        initialize(self.db_path)
        with acquire_sync_lock(self.db_path):
            pid_path = Path(self.db_path).parent / "psx-sync.pid"
            pid_path.write_text(f"{os.getpid()}\n")
            try:
                recovered = interrupt_running_syncs(self.db_path)
                if recovered:
                    logger.warning("Marked %d abandoned sync run(s) interrupted", recovered)
                while not self.stop_event.is_set():
                    rate_limited = False
                    try:
                        rate_limited = self.sync_history_cycle()
                    except Exception:
                        logger.exception("Sync cycle failed before completion")
                        if once:
                            raise
                        rate_limited = True

                    if once or self.stop_event.is_set():
                        break

                    delay = self.rate_limit_cooldown if rate_limited else self.history_interval
                    next_history = time.monotonic() + delay
                    logger.info(
                        "Next history refresh in %.0f seconds; current snapshots every %.0f seconds",
                        delay,
                        self.snapshot_interval,
                    )
                    while not self.stop_event.is_set():
                        now = time.monotonic()
                        if self._service_snapshot_refresh_request():
                            continue
                        if now >= self._next_snapshot:
                            try:
                                self.refresh_snapshot()
                            except Exception as error:
                                logger.warning("Periodic market snapshot failed: %s", error)
                            self._next_snapshot = time.monotonic() + self.snapshot_interval
                        remaining = min(
                            next_history - time.monotonic(),
                            self._next_snapshot - time.monotonic(),
                        )
                        if remaining <= 0:
                            break
                        self.stop_event.wait(min(remaining, 60.0))
            finally:
                if pid_path.exists() and pid_path.read_text().strip() == str(os.getpid()):
                    pid_path.unlink()

        logger.info("PSX sync worker stopped")

    def sync_history_cycle(self) -> bool:
        if not self._wait_for_request_slot():
            return False
        universe = self.provider.symbols()
        save_universe(universe, self.db_path)
        history_universe = self.provider.price_history_universe(universe)
        expected = len(history_universe)
        if expected == 0:
            raise RuntimeError("The PSX directory contains no non-debt symbols to backfill.")
        run_id = start_sync_run(expected, self.db_path)
        failures: dict[str, str] = {}
        completed = 0
        snapshot_rows = 0
        rate_limited = False
        cooldown_requested = False
        consecutive_failures = 0

        try:
            snapshot_rows = self.refresh_snapshot()
        except Exception as error:
            failures["__MARKET_SNAPSHOT__"] = str(error)
            logger.warning("Market snapshot failed: %s", error)
            rate_limited = type(error).__name__ in {"PSXRateLimitError", "RateLimited"}
            cooldown_requested = rate_limited
            record_sync_progress(run_id, completed, len(failures), snapshot_rows,
                                 ("__MARKET_SNAPSHOT__", str(error)), self.db_path)
        if not cooldown_requested:
            try:
                debt_rows = self.refresh_debt_market()
                snapshot_rows += debt_rows
            except Exception as error:
                failures["__DEBT_MARKET__"] = str(error)
                logger.warning("Debt-market snapshot failed: %s", error)
                failure = ("__DEBT_MARKET__", str(error))
                rate_limited = type(error).__name__ in {"PSXRateLimitError", "RateLimited"}
                cooldown_requested = rate_limited
                record_sync_progress(
                    run_id, completed, len(failures), snapshot_rows, failure, self.db_path
                )
        if not cooldown_requested:
            self.refresh_indices()
        self._next_snapshot = time.monotonic() + self.snapshot_interval

        for index, row in enumerate(history_universe.to_dict("records"), start=1):
            if self.stop_event.is_set() or cooldown_requested:
                break
            self._service_snapshot_refresh_request()
            if not self._wait_for_request_slot():
                break

            symbol = str(row["symbol"]).strip().upper()
            failure: tuple[str, str] | None = None
            try:
                history = self.provider.history(symbol)
                count = save_prices(symbol, history, self.db_path)
                if count == 0:
                    raise ValueError("No price records were returned.")
                completed += 1
                consecutive_failures = 0
            except Exception as error:
                message = str(error)
                failures[symbol] = message
                failure = (symbol, message)
                rate_limited = type(error).__name__ in {"PSXRateLimitError", "RateLimited"}
                consecutive_failures += 1
                logger.warning("History failed for %s: %s", symbol, message)
                if rate_limited:
                    cooldown_requested = True
                elif consecutive_failures >= 5:
                    cooldown_requested = True
                    logger.error("Five consecutive history errors; stopping this cycle to cool down.")

            if not cooldown_requested and self._next_snapshot <= time.monotonic():
                try:
                    snapshot_rows = self.refresh_snapshot()
                except Exception as error:
                    failures["__MARKET_SNAPSHOT__"] = str(error)
                    failure = ("__MARKET_SNAPSHOT__", str(error))
                    rate_limited = type(error).__name__ in {"PSXRateLimitError", "RateLimited"}
                    cooldown_requested = rate_limited
                    logger.warning("Market snapshot failed: %s", error)
                self._next_snapshot = time.monotonic() + self.snapshot_interval

            record_sync_progress(
                run_id,
                completed,
                len(failures),
                snapshot_rows,
                failure,
                self.db_path,
            )
            if index % 25 == 0 or index == expected:
                logger.info(
                    "Backfill progress %d/%d; saved=%d failed=%d",
                    index,
                    expected,
                    completed,
                    len(failures),
                )
            if cooldown_requested:
                break

        interrupted = self.stop_event.is_set() and completed < expected and not rate_limited
        status = (
            "interrupted" if interrupted else
            "rate_limited" if rate_limited else
            "partial" if failures else
            "complete"
        )
        finish_sync_run(
            run_id,
            completed,
            list(failures.items()),
            snapshot_rows,
            self.db_path,
            status=status,
        )
        logger.info(
            "History cycle %s: saved %d/%d symbols, %d issue(s), %d snapshot rows",
            status,
            completed,
            expected,
            len(failures),
            snapshot_rows,
        )
        return cooldown_requested

    def refresh_snapshot(self) -> int:
        if not self._wait_for_request_slot():
            raise InterruptedError("Worker is stopping.")
        frame = self.provider.market_snapshot()
        count = save_market_snapshot(frame, db_path=self.db_path)
        logger.info("Saved PSX screener snapshot with %d rows", count)
        return count

    def refresh_debt_market(self) -> int:
        if not self._wait_for_request_slot():
            raise InterruptedError("Worker is stopping.")
        tables = self.provider.debt_market_snapshot()
        count = save_debt_market_snapshot(tables, db_path=self.db_path)
        logger.info("Saved PSX debt-market tables with %d rows", count)
        return count

    def refresh_indices(self) -> int:
        if not hasattr(self.provider, "index_history"):
            return 0
        total = 0
        indices = getattr(self.provider, "BENCHMARK_INDICES", ("KSE100", "ALLSHR", "KSE30", "KMI30"))
        for index_symbol in indices:
            if self.stop_event.is_set() or not self._wait_for_request_slot():
                break
            try:
                frame = self.provider.index_history(index_symbol)
                total += save_index_prices(index_symbol, frame, db_path=self.db_path)
            except Exception as error:
                logger.warning("Index history sync failed for %s: %s", index_symbol, error)
        if total:
            logger.info("Saved PSX benchmark index history (%d rows)", total)
        return total

    def _service_snapshot_refresh_request(self) -> bool:
        request_path = snapshot_refresh_request_path(self.db_path)
        try:
            requested_at = request_path.read_text(encoding="utf-8").strip()
            request_path.unlink()
        except FileNotFoundError:
            return False
        except OSError:
            logger.exception("Could not read the dashboard's market snapshot refresh request")
            return False
        logger.info("Processing dashboard snapshot request from %s", requested_at)
        try:
            count = self.refresh_snapshot()
            logger.info("Dashboard snapshot request complete: %d rows", count)
        except Exception:
            logger.exception("Dashboard-requested PSX screener refresh failed")
        self._next_snapshot = time.monotonic() + self.snapshot_interval
        return True

    def _wait_for_request_slot(self) -> bool:
        if self.stop_event.is_set():
            return False
        if self._last_request is None:
            self._last_request = time.monotonic()
            return True
        remaining = self.min_request_interval - (time.monotonic() - self._last_request)
        if remaining > 0:
            if self.stop_event.wait(remaining):
                return False
        self._last_request = time.monotonic()
        return True


def main() -> None:
    parser = argparse.ArgumentParser(description="Rate-limited PSX history backfill and snapshot worker")
    parser.add_argument("--once", action="store_true", help="Run one full-universe backfill, then exit")
    parser.add_argument("--min-request-interval", type=float, default=1.0)
    parser.add_argument("--snapshot-interval", type=float, default=900.0)
    parser.add_argument("--history-interval", type=float, default=86400.0)
    parser.add_argument("--rate-limit-cooldown", type=float, default=300.0)
    args = parser.parse_args()
    if args.min_request_interval < 1.0:
        parser.error("min-request-interval must be at least one second")
    if args.snapshot_interval < 300 or args.history_interval < 3600 or args.rate_limit_cooldown < 300:
        parser.error("snapshot interval must be >=300s, history interval >=3600s, and rate-limit cooldown >=300s")

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    worker = SyncWorker(
        min_request_interval=args.min_request_interval,
        snapshot_interval=args.snapshot_interval,
        history_interval=args.history_interval,
        rate_limit_cooldown=args.rate_limit_cooldown,
    )
    signal.signal(signal.SIGTERM, lambda *_: worker.stop_event.set())
    signal.signal(signal.SIGINT, lambda *_: worker.stop_event.set())
    worker.run(once=args.once)


if __name__ == "__main__":
    main()
