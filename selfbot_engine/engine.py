from __future__ import annotations

import asyncio
import logging
import time

from .limits import RateLimiter
from .rules import Rule, parse_rules
from .settings import Settings
from .telegram_client import send_text
from .worker_api import WorkerApi, WorkerError

log = logging.getLogger("selfbot.engine")

LEVELS = {"info": logging.INFO, "warn": logging.WARNING, "error": logging.ERROR}


def _log_rule(level: str, event: str, detail: str) -> None:
    log.log(LEVELS.get(level, logging.INFO), "%s %s", event, detail)


def _peer(target: str):
    """آیدی عددی را int می‌کند تا Telethon آن را به‌عنوان شناسه بگیرد."""
    text = str(target or "").strip()
    if text.lstrip("-").isdigit():
        return int(text)
    return text.lstrip("@")


class SelfBotEngine:
    def __init__(
        self,
        settings: Settings,
        api: WorkerApi,
        client,
        *,
        version: str = "1.0.0",
        clock=time.monotonic,
    ):
        self.settings = settings
        self.api = api
        self.client = client
        self.version = version
        self._clock = clock
        self._rules: list[Rule] = []
        self._rules_at = 0.0
        self._limiter = RateLimiter(clock)
        self._running = True

    # ---------------------------------------------------------------- #
    # lifecycle                                                         #
    # ---------------------------------------------------------------- #

    async def run(self) -> None:
        tasks = [
            asyncio.create_task(self._heartbeat_loop()),
            asyncio.create_task(self._job_loop()),
        ]
        try:
            await asyncio.gather(*tasks)
        finally:
            self._running = False
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)

    def stop(self) -> None:
        self._running = False

    async def account(self) -> dict:
        me = await self.client.get_me()
        name = " ".join(
            part for part in (getattr(me, "first_name", ""), getattr(me, "last_name", "")) if part
        )
        return {
            "id": str(getattr(me, "id", "")),
            "username": getattr(me, "username", "") or "",
            "name": name,
        }

    async def _heartbeat_loop(self) -> None:
        while self._running:
            try:
                account = await self.account()
                await asyncio.to_thread(self.api.heartbeat, account, self.version)
            except WorkerError as error:
                log.warning("ضربان موتور نرسید: %s", error)
            except Exception as error:  # noqa: BLE001 - شبکه/تلگرام هر خطایی می‌دهد
                log.warning("ضربان موتور ناموفق بود: %s", error)
            await asyncio.sleep(self.settings.heartbeat_interval)

    # ---------------------------------------------------------------- #
    # jobs from the panel                                               #
    # ---------------------------------------------------------------- #

    async def _job_loop(self) -> None:
        while self._running:
            try:
                job = await asyncio.to_thread(self.api.next_job)
            except WorkerError as error:
                log.warning("دریافت کار ناموفق بود: %s", error)
                job = None
            if job:
                await self.handle_job(job)
                continue
            await asyncio.sleep(self.settings.poll_interval)

    async def handle_job(self, job: dict) -> None:
        job_id = int(job.get("id") or 0)
        kind = str(job.get("kind") or "")
        payload = job.get("payload") or {}
        try:
            if kind != "send_message":
                raise ValueError(f"نوع کار ناشناس: {kind}")
            chat = str(payload.get("chat_id") or "").strip()
            text = str(payload.get("text") or "").strip()
            if not chat or not text:
                raise ValueError("کار بدون گیرنده یا متن است.")
            if self.settings.dry_run:
                log.info("[dry-run] ارسال به %s: %s", chat, text)
            else:
                await send_text(self.client, chat, text)
        except Exception as error:  # noqa: BLE001 - هر شکستی باید گزارش شود
            await self._report(job_id, False, str(error))
            return
        await self._report(job_id, True, "sent")

    async def _report(self, job_id: int, ok: bool, detail: str) -> None:
        try:
            await asyncio.to_thread(self.api.report, job_id, ok, detail)
        except WorkerError as error:
            log.warning("گزارش نتیجهٔ کار نرسید: %s", error)

    # ---------------------------------------------------------------- #
    # incoming messages                                                 #
    # ---------------------------------------------------------------- #

    async def _current_rules(self) -> list[Rule]:
        now = self._clock()
        if self._rules and now - self._rules_at < self.settings.rules_refresh_interval:
            return self._rules
        try:
            raw = await asyncio.to_thread(self.api.rules)
        except WorkerError as error:
            log.warning("قواعد تازه نشد: %s", error)
            return self._rules
        self._rules = parse_rules(raw, log=_log_rule)
        self._rules_at = now
        return self._rules

    @staticmethod
    def _chat_type(event) -> str:
        if getattr(event, "is_private", False):
            return "private"
        if getattr(event, "is_channel", False):
            return "channel"
        if getattr(event, "is_group", False):
            return "group"
        return "private"

    async def on_incoming(self, event) -> bool:
        """یک قاعده را اجرا می‌کند؛ True یعنی کاری انجام شد."""
        text = str(getattr(event, "raw_text", "") or "")[:4096]
        if not text:
            return False
        chat_id = getattr(event, "chat_id", None)
        chat_type = self._chat_type(event)
        for rule in await self._current_rules():
            if not rule.allows_scope(chat_type) or not rule.matches(text):
                continue
            if not self._limiter.allow(
                (rule.id, chat_id), rule.cooldown_seconds, rule.max_per_hour
            ):
                continue
            if not self._limiter.allow(
                ("global",), 0, self.settings.max_messages_per_hour
            ):
                log.warning("سقف ساعتی کل موتور پر شده؛ پاسخ داده نشد.")
                return False
            await self._apply(rule, event)
            return True
        return False

    async def _apply(self, rule: Rule, event) -> None:
        try:
            if rule.action == "reply":
                await event.reply(rule.response, parse_mode=None, link_preview=False)
            elif rule.action == "mark_read":
                await event.mark_read()
            elif rule.action == "delete":
                await event.delete()
            elif rule.action == "forward":
                await event.forward_to(_peer(rule.forward_to))
            elif rule.action == "notify":
                log.info("اعلان قاعدهٔ «%s» برای گفتگوی %s", rule.name, event.chat_id)
        except Exception as error:  # noqa: BLE001 - هر خطای تلگرام باید لاگ شود
            log.warning("اجرای قاعدهٔ «%s» ناموفق بود: %s", rule.name, error)
