from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path


class ConfigError(RuntimeError):
    """تنظیمات ناقص یا نامعتبر است."""


def default_session_path() -> Path:
    """نشست بیرون از مخزن و در پوشهٔ دادهٔ کاربر ذخیره می‌شود."""
    base = os.environ.get("APPDATA")
    if base:
        return Path(base) / "monchi-selfbot" / "telegram.session"
    return Path.home() / ".local" / "share" / "monchi-selfbot" / "telegram.session"


def _read(env, key: str) -> str:
    return str(env.get(key) or "").strip()


@dataclass(frozen=True)
class Settings:
    worker_url: str
    engine_token: str
    api_id: int
    api_hash: str
    owner_id: int
    session_key: str
    session_path: Path = field(default_factory=default_session_path)
    poll_interval: float = 2.0
    heartbeat_interval: float = 30.0
    rules_refresh_interval: float = 60.0
    max_messages_per_hour: int = 60
    dry_run: bool = False

    @classmethod
    def from_env(cls, env=None) -> "Settings":
        values = os.environ if env is None else env

        worker_url = _read(values, "WORKER_URL").rstrip("/")
        if not worker_url.startswith(("http://", "https://")):
            raise ConfigError("WORKER_URL باید با http:// یا https:// شروع شود.")

        engine_token = _read(values, "ENGINE_TOKEN")
        if len(engine_token) < 16:
            raise ConfigError("ENGINE_TOKEN باید حداقل ۱۶ کاراکتر باشد و با راز Worker یکی باشد.")

        api_hash = _read(values, "TELEGRAM_API_HASH")
        if not api_hash:
            raise ConfigError("TELEGRAM_API_HASH تنظیم نشده است (از my.telegram.org).")

        try:
            api_id = int(_read(values, "TELEGRAM_API_ID"))
        except ValueError as error:
            raise ConfigError("TELEGRAM_API_ID باید عدد باشد.") from error

        try:
            owner_id = int(_read(values, "OWNER_ID"))
        except ValueError as error:
            raise ConfigError("OWNER_ID باید عدد باشد (آیدی خودتان در تلگرام).") from error

        session_key = _read(values, "SELFBOT_SESSION_KEY")
        if len(session_key) < 16:
            raise ConfigError("SELFBOT_SESSION_KEY باید حداقل ۱۶ کاراکتر تصادفی باشد.")

        session_path = Path(_read(values, "SELFBOT_SESSION_PATH") or default_session_path()).expanduser()
        max_per_hour = _read(values, "MAX_MESSAGES_PER_HOUR")
        try:
            limit = int(max_per_hour) if max_per_hour else 60
        except ValueError as error:
            raise ConfigError("MAX_MESSAGES_PER_HOUR باید عدد باشد.") from error
        if limit < 1 or limit > 600:
            raise ConfigError("MAX_MESSAGES_PER_HOUR باید بین ۱ و ۶۰۰ باشد.")

        return cls(
            worker_url=worker_url,
            engine_token=engine_token,
            api_id=api_id,
            api_hash=api_hash,
            owner_id=owner_id,
            session_key=session_key,
            session_path=session_path,
            max_messages_per_hour=limit,
            dry_run=_read(values, "DRY_RUN") in {"1", "true", "yes"},
        )

    def redacted(self) -> dict:
        """برای دستور status: هیچ رازی چاپ نمی‌شود."""
        return {
            "worker_url": self.worker_url,
            "api_id": self.api_id,
            "owner_id": self.owner_id,
            "session_path": str(self.session_path),
            "engine_token": "set",
            "api_hash": "set",
            "session_key": "set",
            "max_messages_per_hour": self.max_messages_per_hour,
            "dry_run": self.dry_run,
        }
