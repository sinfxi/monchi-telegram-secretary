from __future__ import annotations

import re
from dataclasses import dataclass, field

ACTIONS = {"reply", "forward", "delete", "mark_read", "notify"}
SCOPES = {"all", "private", "group", "channel", "bot"}
MATCH_TYPES = {"keyword", "regex", "any"}
MAX_PATTERN = 200
MAX_TEXT = 4096


def _normalize(text: str) -> str:
    return " ".join(str(text or "").casefold().split())


@dataclass(frozen=True)
class Rule:
    id: int
    name: str
    match_type: str
    pattern: str
    chat_scope: str
    action: str
    response: str
    cooldown_seconds: int
    max_per_hour: int
    forward_to: str = ""
    _regex: re.Pattern | None = field(default=None, compare=False, repr=False)

    def allows_scope(self, chat_type: str) -> bool:
        return self.chat_scope == "all" or self.chat_scope == chat_type

    def matches(self, text: str) -> bool:
        if self.match_type == "any":
            return True
        body = str(text or "")[:MAX_TEXT]
        if self.match_type == "keyword":
            return _normalize(self.pattern) in _normalize(body)
        if self._regex is None:
            return False
        return self._regex.search(body) is not None


def _clamp(value, minimum: int, maximum: int, fallback: int) -> int:
    try:
        number = int(value)
    except (TypeError, ValueError):
        return fallback
    return max(minimum, min(maximum, number))


def _parse_rule(raw: dict) -> Rule:
    if not isinstance(raw, dict):
        raise TypeError("قاعده باید شیء باشد.")
    match_type = str(raw.get("match_type") or "keyword")
    if match_type not in MATCH_TYPES:
        raise ValueError(f"نوع تطبیق ناشناس: {match_type}")
    scope = str(raw.get("chat_scope") or "all")
    if scope not in SCOPES:
        raise ValueError(f"محدودهٔ ناشناس: {scope}")
    action = str(raw.get("action") or "reply")
    if action not in ACTIONS:
        raise ValueError(f"کار ناشناس: {action}")
    pattern = str(raw.get("pattern") or "")[:MAX_PATTERN]
    if match_type != "any" and not pattern.strip():
        raise ValueError("الگوی قاعده خالی است.")
    regex = None
    if match_type == "regex":
        try:
            regex = re.compile(pattern)
        except re.error as error:
            raise ValueError(f"regex نامعتبر: {error}") from error
    response = str(raw.get("response") or "")
    if action == "reply" and not response.strip():
        raise ValueError("برای پاسخ، متن پاسخ لازم است.")
    forward_to = ""
    if action == "forward":
        forward_to = str(raw.get("forward_to") or "").strip()[:64]
        if not forward_to:
            raise ValueError("برای بازفرست، مقصد لازم است.")
    return Rule(
        id=int(raw.get("id") or 0),
        name=str(raw.get("name") or "قاعده"),
        match_type=match_type,
        pattern=pattern,
        chat_scope=scope,
        action=action,
        response=response[:MAX_TEXT],
        cooldown_seconds=_clamp(raw.get("cooldown_seconds"), 0, 86_400, 30),
        max_per_hour=_clamp(raw.get("max_per_hour"), 1, 600, 20),
        forward_to=forward_to,
        _regex=regex,
    )


def parse_rules(raw, log=None) -> list[Rule]:
    """قاعده‌های نامعتبر را رد می‌کند و بقیه را برمی‌گرداند."""
    rules: list[Rule] = []
    for item in raw or []:
        try:
            rules.append(_parse_rule(item))
        except (KeyError, TypeError, ValueError) as error:
            if log:
                log("warn", "rule.skip", f"{item!r}: {error}")
            continue
    return rules
