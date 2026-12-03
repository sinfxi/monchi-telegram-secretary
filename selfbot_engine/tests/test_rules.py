from selfbot_engine.rules import parse_rules


def rule(**overrides):
    base = {
        "id": 1,
        "name": "قاعده",
        "match_type": "keyword",
        "pattern": "سلام",
        "chat_scope": "all",
        "action": "reply",
        "response": "سلام!",
        "cooldown_seconds": 0,
        "max_per_hour": 10,
    }
    base.update(overrides)
    return base


def test_keyword_matches_case_and_whitespace_insensitive():
    (parsed,) = parse_rules([rule(pattern="Hello   World")])
    assert parsed.matches("hello world")
    assert not parsed.matches("hello there")


def test_keyword_matches_persian_text():
    (parsed,) = parse_rules([rule(pattern="سفارش")])
    assert parsed.matches("برای سفارش جدید پیام دادم")
    assert not parsed.matches("سلام")


def test_scope_filter_private_vs_group():
    (parsed,) = parse_rules([rule(chat_scope="private")])
    assert parsed.allows_scope("private")
    assert not parsed.allows_scope("group")


def test_scope_all_allows_every_chat_type():
    (parsed,) = parse_rules([rule(chat_scope="all")])
    for chat_type in ("private", "group", "channel", "bot"):
        assert parsed.allows_scope(chat_type)


def test_any_rule_matches_every_message():
    (parsed,) = parse_rules([rule(match_type="any", pattern="")])
    assert parsed.matches("")
    assert parsed.matches("هر چیزی")


def test_regex_rule():
    (parsed,) = parse_rules([rule(match_type="regex", pattern=r"^سفارش \d+$")])
    assert parsed.matches("سفارش 12")
    assert not parsed.matches("سفارش")


def test_invalid_rules_are_skipped_without_crashing():
    skipped = []
    rules = parse_rules(
        [
            rule(match_type="regex", pattern="(["),
            rule(id=2, pattern=""),
            rule(id=3, match_type="keyword", pattern="سلام"),
        ],
        log=lambda level, event, detail: skipped.append(event),
    )
    assert [item.id for item in rules] == [3]
    assert skipped == ["rule.skip", "rule.skip"]


def test_forward_rule_requires_and_keeps_its_target():
    assert parse_rules([rule(action="forward")]) == []
    (parsed,) = parse_rules([rule(action="forward", forward_to="@archive")])
    assert parsed.action == "forward"
    assert parsed.forward_to == "@archive"


def test_unknown_action_is_rejected():
    assert parse_rules([rule(action="hack")]) == []


def test_limits_are_clamped():
    (parsed,) = parse_rules([rule(cooldown_seconds=-5, max_per_hour=0)])
    assert parsed.cooldown_seconds == 0
    assert parsed.max_per_hour == 1
