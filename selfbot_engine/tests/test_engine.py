import asyncio
from pathlib import Path
from types import SimpleNamespace

from selfbot_engine.engine import SelfBotEngine
from selfbot_engine.settings import Settings


class FakeClient:
    def __init__(self):
        self.sent = []

    async def send_message(self, chat, text, parse_mode=None, link_preview=False):
        self.sent.append((chat, text))

    async def get_me(self):
        return SimpleNamespace(id=7, username="owner", first_name="Sina", last_name="")


class FakeApi:
    def __init__(self, rules=None):
        self.rules_data = rules or []
        self.reports = []
        self.heartbeats = []

    def heartbeat(self, account, version):
        self.heartbeats.append((account, version))

    def next_job(self):
        return None

    def report(self, job_id, ok, detail=""):
        self.reports.append((job_id, ok, detail))

    def rules(self):
        return self.rules_data


class FakeEvent:
    def __init__(self, text, chat_id=5, private=True, group=False, channel=False):
        self.raw_text = text
        self.chat_id = chat_id
        self.is_private = private
        self.is_group = group
        self.is_channel = channel
        self.replied = []
        self.forwarded = []

    async def reply(self, text, parse_mode=None, link_preview=False):
        self.replied.append(text)

    async def mark_read(self):
        self.marked = True

    async def delete(self):
        self.deleted = True

    async def forward_to(self, peer):
        self.forwarded.append(peer)


def settings(**overrides):
    base = {
        "worker_url": "https://panel.test",
        "engine_token": "token-value-123",
        "api_id": 1,
        "api_hash": "hash",
        "owner_id": 7,
        "session_key": "k" * 20,
        "session_path": Path("unused"),
        "max_messages_per_hour": 2,
    }
    base.update(overrides)
    return Settings(**base)


def make_engine(preset=None, api=None, client=None):
    return SelfBotEngine(preset or settings(), api or FakeApi(), client or FakeClient())


def test_handle_job_sends_and_reports_ok():
    client = FakeClient()
    api = FakeApi()
    asyncio.run(
        make_engine(api=api, client=client).handle_job(
            {"id": 4, "kind": "send_message", "payload": {"chat_id": "123", "text": "سلام"}}
        )
    )
    assert client.sent == [("123", "سلام")]
    assert api.reports == [(4, True, "sent")]


def test_handle_job_scheduled_payload_sends():
    client = FakeClient()
    api = FakeApi()
    asyncio.run(
        make_engine(api=api, client=client).handle_job(
            {
                "id": 8,
                "kind": "send_message",
                "payload": {"chat_id": "@owner", "text": "یادآوری", "run_at": 1_800_000_000_000},
            }
        )
    )
    assert client.sent == [("@owner", "یادآوری")]
    assert api.reports == [(8, True, "sent")]


def test_handle_job_failure_is_reported():
    api = FakeApi()
    asyncio.run(make_engine(api=api).handle_job({"id": 5, "kind": "unknown"}))
    assert api.reports[0][0] == 5
    assert api.reports[0][1] is False
    assert "نوع کار" in api.reports[0][2]


def test_dry_run_never_sends():
    client = FakeClient()
    api = FakeApi()
    asyncio.run(
        make_engine(preset=settings(dry_run=True), api=api, client=client).handle_job(
            {"id": 6, "kind": "send_message", "payload": {"chat_id": "1", "text": "hi"}}
        )
    )
    assert client.sent == []
    assert api.reports == [(6, True, "sent")]


def test_incoming_reply_and_cooldown():
    rules = [
        {
            "id": 1,
            "name": "پاسخ سلام",
            "match_type": "keyword",
            "pattern": "سلام",
            "chat_scope": "all",
            "action": "reply",
            "response": "سلام! در خدمتم.",
            "cooldown_seconds": 600,
            "max_per_hour": 5,
        }
    ]
    bot = make_engine(api=FakeApi(rules=rules))
    first = FakeEvent("سلام دوست من")
    assert asyncio.run(bot.on_incoming(first)) is True
    assert first.replied == ["سلام! در خدمتم."]
    second = FakeEvent("سلام دوباره")
    assert asyncio.run(bot.on_incoming(second)) is False
    assert second.replied == []


def test_incoming_scope_and_global_cap():
    rules = [
        {
            "id": 2,
            "name": "فقط خصوصی",
            "match_type": "keyword",
            "pattern": "قیمت",
            "chat_scope": "private",
            "action": "reply",
            "response": "لیست قیمت را می‌فرستم.",
            "cooldown_seconds": 0,
            "max_per_hour": 10,
        }
    ]
    bot = make_engine(api=FakeApi(rules=rules))
    group_event = FakeEvent("قیمت", chat_id=9, private=False, group=True)
    assert asyncio.run(bot.on_incoming(group_event)) is False

    first = FakeEvent("قیمت", chat_id=10)
    second = FakeEvent("قیمت", chat_id=11)
    third = FakeEvent("قیمت", chat_id=12)
    assert asyncio.run(bot.on_incoming(first)) is True
    assert asyncio.run(bot.on_incoming(second)) is True
    # سقف کل موتور ۲ است؛ پیام سوم پاسخ نمی‌گیرد.
    assert asyncio.run(bot.on_incoming(third)) is False


def test_forward_action_uses_the_rule_target():
    rules = [
        {
            "id": 4,
            "name": "بازفرست فاکتور",
            "match_type": "keyword",
            "pattern": "فاکتور",
            "chat_scope": "all",
            "action": "forward",
            "response": "",
            "forward_to": "123456",
            "cooldown_seconds": 0,
            "max_per_hour": 10,
        }
    ]
    bot = make_engine(api=FakeApi(rules=rules))
    event = FakeEvent("فاکتور را بفرست")
    assert asyncio.run(bot.on_incoming(event)) is True
    assert event.forwarded == [123456]


def test_mark_read_action():
    rules = [
        {
            "id": 3,
            "name": "خوانده شود",
            "match_type": "any",
            "pattern": "",
            "chat_scope": "all",
            "action": "mark_read",
            "response": "",
            "cooldown_seconds": 0,
            "max_per_hour": 10,
        }
    ]
    bot = make_engine(api=FakeApi(rules=rules))
    event = FakeEvent("هر پیامی")
    assert asyncio.run(bot.on_incoming(event)) is True
    assert getattr(event, "marked", False) is True
