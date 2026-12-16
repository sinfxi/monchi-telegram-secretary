from __future__ import annotations

import argparse
import asyncio
import logging
import os
import sys
from pathlib import Path

from telethon import events

from . import __version__
from .engine import SelfBotEngine
from .session_store import SessionError, SessionStore
from .settings import ConfigError, Settings, default_token_path
from .telegram_client import build_client
from .worker_api import WorkerApi, WorkerError, pair_engine


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="selfbot_engine",
        description="موتور سلف‌بات تلگرام — فقط برای حساب خودتان.",
    )
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("login", help="ورود تعاملی و ذخیرهٔ نشست رمزنگاری‌شده")
    run = sub.add_parser("run", help="اجرای موتور: صف کارها و قواعد خودکار")
    run.add_argument("--dry-run", action="store_true", help="بدون ارسال واقعی، فقط لاگ")
    sub.add_parser("status", help="نمایش تنظیمات (بدون رازها) و وضعیت نشست")
    sub.add_parser("logout", help="پاک‌کردن نشست ذخیره‌شده")
    sub.add_parser("pair", help="اتصال به پنل با رمز یکبارمصرف ۲ دقیقه‌ای")
    return parser


def main(argv=None) -> int:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s — %(message)s",
    )
    args = build_parser().parse_args(argv)
    if args.command == "pair":
        return pair_command()
    try:
        settings = Settings.from_env()
    except ConfigError as error:
        print(f"تنظیمات ناقص: {error}", file=sys.stderr)
        return 2
    if getattr(args, "dry_run", False):
        settings = Settings(**{**settings.__dict__, "dry_run": True})

    try:
        store = SessionStore(settings.session_path, settings.session_key)
    except SessionError as error:
        print(f"نشست: {error}", file=sys.stderr)
        return 2

    if args.command == "status":
        for key, value in settings.redacted().items():
            print(f"{key}: {value}")
        print(f"session_file: {'exists' if store.exists() else 'missing'}")
        return 0

    if args.command == "logout":
        store.clear()
        print("نشست ذخیره‌شده پاک شد.")
        return 0

    if args.command == "login":
        return asyncio.run(login(settings, store))

    try:
        return asyncio.run(run_engine(settings, store))
    except KeyboardInterrupt:
        print("\nموتور متوقف شد.")
        return 0


def pair_command() -> int:
    worker_url = str(os.environ.get("WORKER_URL") or "").strip().rstrip("/")
    if not worker_url.startswith(("http://", "https://")):
        print("WORKER_URL باید با http:// یا https:// شروع شود.", file=sys.stderr)
        return 2
    code = input("رمز یکبارمصرف پنل (۲ دقیقه اعتبار): ").strip()
    if not code:
        print("رمز خالی است.", file=sys.stderr)
        return 2
    try:
        data = pair_engine(worker_url, code)
    except WorkerError as error:
        print(f"اتصال ناموفق: {error}", file=sys.stderr)
        return 2
    token = str(data.get("token") or "").strip()
    if not token:
        print("پنل توکن برنگرداند.", file=sys.stderr)
        return 2
    token_path = Path(
        str(os.environ.get("ENGINE_TOKEN_FILE") or default_token_path())
    ).expanduser()
    try:
        token_path.parent.mkdir(parents=True, exist_ok=True)
        token_path.write_text(token, encoding="utf-8")
        try:
            os.chmod(token_path, 0o600)
        except OSError:
            pass
    except OSError as error:
        print(f"توکن ذخیره نشد: {error}", file=sys.stderr)
        return 2
    print(f"اتصال برقرار شد؛ توکن موتور در {token_path} ذخیره شد.")
    print("اکنون `python -m selfbot_engine run` را اجرا کنید.")
    return 0


async def login(settings: Settings, store: SessionStore) -> int:
    existing = None
    try:
        existing = store.load()
    except SessionError as error:
        print(f"نشست قبلی خوانده نشد ({error})؛ نشست تازه ساخته می‌شود.", file=sys.stderr)
    client = build_client(settings, existing)
    await client.connect()
    try:
        if not await client.is_user_authorized():
            phone = input("شمارهٔ تلگرام با کد کشور (مثلاً +98912…): ").strip()
            if not phone:
                print("شماره خالی است.", file=sys.stderr)
                return 2
            await client.send_code_request(phone)
            code = input("کد تأیید تلگرام: ").strip()
            try:
                await client.sign_in(phone, code)
            except Exception as error:  # noqa: BLE001 - نوع خطای تلگرام متغیر است
                if error.__class__.__name__ != "SessionPasswordNeededError":
                    raise
                password = input("رمز دومرحله‌ای: ")
                await client.sign_in(password=password)
        me = await client.get_me()
        if int(getattr(me, "id", 0)) != settings.owner_id:
            print(
                f"این حساب ({getattr(me, 'id', '?')}) با OWNER_ID ({settings.owner_id}) یکی نیست؛ "
                "موتور فقط برای حساب خود مالک است.",
                file=sys.stderr,
            )
            return 3
        store.save(client.session.save())
        print(f"ورود موفق: @{getattr(me, 'username', '') or getattr(me, 'id', '')}")
        print(f"نشست رمزنگاری‌شده در {settings.session_path} ذخیره شد.")
        return 0
    finally:
        await client.disconnect()


async def run_engine(settings: Settings, store: SessionStore) -> int:
    try:
        session = store.load()
    except SessionError as error:
        print(f"نشست خوانده نشد: {error}", file=sys.stderr)
        return 2
    if not session:
        print("اول `python -m selfbot_engine login` را اجرا کنید.", file=sys.stderr)
        return 2

    api = WorkerApi(settings.worker_url, settings.engine_token)
    client = build_client(settings, session)
    await client.connect()
    try:
        if not await client.is_user_authorized():
            print("نشست منقضی شده؛ دوباره login کنید.", file=sys.stderr)
            return 3
        engine = SelfBotEngine(settings, api, client, version=__version__)

        @client.on(events.NewMessage(incoming=True))
        async def handle(event):  # noqa: ANN001 - امضای Telethon
            if getattr(event, "sender_id", None) == settings.owner_id:
                return
            await engine.on_incoming(event)

        print("موتور سلف‌بات اجرا شد؛ Ctrl+C برای توقف.")
        if settings.dry_run:
            print("حالت dry-run: هیچ پیامی واقعاً ارسال نمی‌شود.")
        await engine.run()
        return 0
    finally:
        await client.disconnect()
        api.close()
