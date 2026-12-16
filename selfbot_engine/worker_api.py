from __future__ import annotations

import time

import httpx


class WorkerError(RuntimeError):
    """ارتباط با پنل برقرار نشد یا پنل درخواست را رد کرد."""


def pair_engine(
    base_url: str,
    code: str,
    *,
    client: httpx.Client | None = None,
    timeout: float = 30.0,
) -> dict:
    """رمز یکبارمصرف پنل (۲ دقیقه اعتبار) را به توکن موتور تبدیل می‌کند."""
    own_client = client is None
    if client is None:
        client = httpx.Client(timeout=timeout)
    try:
        response = client.post(
            f"{base_url.rstrip('/')}/api/selfbot/engine/pair",
            json={"code": str(code or "").strip()},
        )
        try:
            data = response.json()
        except ValueError:
            data = {}
        if response.status_code != 200 or not str(data.get("token") or "").strip():
            message = str(data.get("message") or "").strip()
            if response.status_code == 400:
                raise WorkerError(message or "رمز اتصال نامعتبر یا منقضی است.")
            raise WorkerError(message or f"پنل خطای {response.status_code} داد.")
        return data
    except httpx.HTTPError as error:
        raise WorkerError("اتصال به پنل برقرار نشد.") from error
    finally:
        if own_client:
            client.close()


class WorkerApi:
    """کلاینت کوچک و هم‌زمانِ API پنل؛ موتور آن را در ترد جدا صدا می‌زند."""

    def __init__(
        self,
        base_url: str,
        token: str,
        *,
        client: httpx.Client | None = None,
        timeout: float = 30.0,
        retries: int = 3,
        sleep=time.sleep,
    ):
        if not token:
            raise WorkerError("ENGINE_TOKEN خالی است.")
        self.base_url = base_url.rstrip("/")
        self._token = token
        self._client = client or httpx.Client(timeout=timeout)
        self._retries = max(0, int(retries))
        self._sleep = sleep

    def close(self) -> None:
        self._client.close()

    def _request(self, method: str, path: str, payload=None) -> dict:
        url = f"{self.base_url}{path}"
        delay = 1.0
        last_error: Exception | None = None
        for attempt in range(self._retries + 1):
            try:
                response = self._client.request(
                    method,
                    url,
                    headers={"x-engine-token": self._token},
                    json=payload,
                )
            except httpx.HTTPError as error:
                last_error = error
            else:
                if response.status_code == 401:
                    raise WorkerError("توکن موتور رد شد؛ ENGINE_TOKEN را بررسی کنید.")
                if response.status_code < 500:
                    if response.status_code >= 400:
                        message = ""
                        try:
                            message = str(response.json().get("message") or "")
                        except ValueError:
                            message = ""
                        raise WorkerError(message or f"پنل خطای {response.status_code} داد.")
                    return response.json()
                last_error = WorkerError(f"پنل خطای {response.status_code} داد.")
            if attempt < self._retries:
                self._sleep(delay)
                delay *= 2
        raise WorkerError("اتصال به پنل برقرار نشد.") from last_error

    def heartbeat(self, account: dict, version: str) -> dict:
        return self._request(
            "POST",
            "/api/selfbot/engine/heartbeat",
            {"account": account, "version": version},
        )

    def next_job(self) -> dict | None:
        data = self._request("POST", "/api/selfbot/engine/jobs/next", {})
        job = data.get("job")
        return job if isinstance(job, dict) else None

    def report(self, job_id: int, ok: bool, detail: str = "") -> None:
        self._request(
            "POST",
            f"/api/selfbot/engine/jobs/{int(job_id)}/result",
            {"ok": bool(ok), "detail": str(detail)[:2000]},
        )

    def rules(self) -> list[dict]:
        data = self._request("GET", "/api/selfbot/engine/rules")
        rules = data.get("rules")
        return rules if isinstance(rules, list) else []
