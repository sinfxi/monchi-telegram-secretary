from selfbot_engine.limits import RateLimiter


def test_cooldown_blocks_a_second_reply():
    now = [100.0]
    limiter = RateLimiter(clock=lambda: now[0])
    assert limiter.allow(("rule", 1), 30, 10)
    now[0] += 10
    assert not limiter.allow(("rule", 1), 30, 10)
    now[0] += 21
    assert limiter.allow(("rule", 1), 30, 10)


def test_hourly_cap_resets_after_an_hour():
    now = [0.0]
    limiter = RateLimiter(clock=lambda: now[0])
    for _ in range(3):
        assert limiter.allow(("rule", 2), 0, 3)
        now[0] += 1
    assert not limiter.allow(("rule", 2), 0, 3)
    now[0] += 3601
    assert limiter.allow(("rule", 2), 0, 3)


def test_keys_are_independent():
    limiter = RateLimiter(clock=lambda: 5.0)
    assert limiter.allow(("rule", 1), 60, 1)
    assert not limiter.allow(("rule", 1), 60, 1)
    assert limiter.allow(("rule", 2), 60, 1)


def test_forget_clears_a_key():
    limiter = RateLimiter(clock=lambda: 5.0)
    assert limiter.allow(("rule", 1), 60, 1)
    limiter.forget(("rule", 1))
    assert limiter.allow(("rule", 1), 60, 1)
