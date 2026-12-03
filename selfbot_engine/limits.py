from __future__ import annotations

import time
from collections import defaultdict, deque


class RateLimiter:
    """پنجرهٔ لغزان: فاصلهٔ حداقل بین پاسخ‌ها و سقف ساعتی، برای هر قاعده/گفتگو."""

    def __init__(self, clock=time.monotonic):
        self._clock = clock
        self._hits: dict[tuple, deque] = defaultdict(deque)
        self._last: dict[tuple, float] = {}

    def allow(self, key: tuple, cooldown_seconds: int, per_hour: int) -> bool:
        now = self._clock()
        hits = self._hits[key]
        while hits and now - hits[0] > 3600:
            hits.popleft()
        last = self._last.get(key)
        if cooldown_seconds and last is not None and now - last < cooldown_seconds:
            return False
        if per_hour and len(hits) >= per_hour:
            return False
        hits.append(now)
        self._last[key] = now
        return True

    def forget(self, key: tuple) -> None:
        self._hits.pop(key, None)
        self._last.pop(key, None)
