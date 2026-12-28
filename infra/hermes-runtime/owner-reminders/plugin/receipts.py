"""Save results after network delivery. Never contact a provider here."""
import asyncio
import logging
import sqlite3

_LOG = logging.getLogger(__name__)


async def settle(store, claim, outcome, receipt, clock, seconds=60, logger=_LOG):
    """Retry only the token-fenced ledger write. This code has no send capability."""
    delay = 0.25
    timeout = asyncio.timeout(seconds)
    try:
        async with timeout:
            while True:
                try:
                    return await asyncio.to_thread(store.finish, claim, clock(), outcome, receipt)
                except sqlite3.OperationalError as exc:
                    # SQLite extended result codes keep the primary code in the low byte.
                    code = getattr(exc, "sqlite_errorcode", 0) & 255
                    if code not in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
                        raise
                await asyncio.sleep(delay)
                delay = min(delay * 2, 2)
    except TimeoutError:
        if not timeout.expired():
            raise
        # The durable 'sending' row stays fenced even if the last SQLite worker
        # completes after our wait. It cannot be claimed while awaiting recovery.
        logger.error("Hết thời gian ghi kết quả giao nhắc việc.")
        return False
