from __future__ import annotations

import asyncio
import logging

from telethon import TelegramClient
from telethon.errors import FloodWaitError
from telethon.sessions import StringSession

from .settings import Settings

log = logging.getLogger("selfbot.telegram")


def build_client(settings: Settings, session: str | None = None) -> TelegramClient:
    """کلاینت Telethon روی نشست رمزنگاری‌شدهٔ همان حساب مالک."""
    return TelegramClient(
        StringSession(session or ""),
        settings.api_id,
        settings.api_hash,
        connection_retries=5,
        retry_delay=3,
        auto_reconnect=True,
        request_retries=3,
    )


async def send_text(client, chat, text: str) -> None:
    """ارسال متن ساده؛ متن هرگز به HTML یا مارک‌داون تفسیر نمی‌شود."""
    try:
        await client.send_message(chat, text, parse_mode=None, link_preview=False)
    except FloodWaitError as error:
        # دور زدن محدودیت تلگرام درست نیست؛ فقط صبر می‌کنیم.
        wait = min(max(int(getattr(error, "seconds", 0)), 1), 900)
        log.warning("تلگرام %s ثانیه صبر خواست؛ به‌جای تلاش دوباره صبر می‌کنیم.", wait)
        await asyncio.sleep(wait)
        await client.send_message(chat, text, parse_mode=None, link_preview=False)
