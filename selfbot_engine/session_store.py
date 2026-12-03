from __future__ import annotations

import base64
import hashlib
import os
from pathlib import Path

from cryptography.fernet import Fernet, InvalidToken


class SessionError(RuntimeError):
    """نشست خوانده/ذخیره نشد."""


class SessionStore:
    """StringSession را رمزنگاری‌شده و بیرون از مخزن نگه می‌دارد.

    کلید از ``SELFBOT_SESSION_KEY`` مشتق می‌شود؛ بدون آن فایل نشست قابل خواندن
    نیست. فایل با دسترسی 0600 و با نوشتن اتمیک ذخیره می‌شود.
    """

    def __init__(self, path: Path, key: str):
        if not key or len(key) < 16:
            raise SessionError("SELFBOT_SESSION_KEY باید حداقل ۱۶ کاراکتر باشد.")
        self.path = Path(path)
        self._key = key
        digest = hashlib.sha256(key.encode("utf-8")).digest()
        self._fernet = Fernet(base64.urlsafe_b64encode(digest))

    def exists(self) -> bool:
        return self.path.exists()

    def load(self) -> str | None:
        if not self.path.exists():
            return None
        try:
            token = self.path.read_bytes()
            session = self._fernet.decrypt(token).decode("utf-8")
        except (InvalidToken, UnicodeDecodeError, OSError) as error:
            raise SessionError("فایل نشست خوانده نشد؛ کلید یا فایل را بررسی کنید.") from error
        if not session.strip():
            raise SessionError("فایل نشست خالی است؛ دوباره login کنید.")
        return session

    def save(self, session: str) -> None:
        text = (session or "").strip()
        if not text:
            raise SessionError("نشست خالی را نمی‌توان ذخیره کرد.")
        payload = self._fernet.encrypt(text.encode("utf-8"))
        self.path.parent.mkdir(parents=True, exist_ok=True)
        temp = self.path.with_name(self.path.name + ".tmp")
        handle = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(handle, "wb") as file:
            file.write(payload)
        os.replace(temp, self.path)
        try:
            os.chmod(self.path, 0o600)
        except OSError:
            # ویندوز دسترسی یونیکسی را کامل پشتیبانی نمی‌کند.
            pass

    def clear(self) -> None:
        try:
            self.path.unlink()
        except FileNotFoundError:
            pass
