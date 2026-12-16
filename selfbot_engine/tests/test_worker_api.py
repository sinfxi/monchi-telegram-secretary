import json

import httpx
import pytest

from selfbot_engine.worker_api import WorkerApi, WorkerError, pair_engine


def api_with(handler, **kwargs):
    client = httpx.Client(transport=httpx.MockTransport(handler))
    return WorkerApi("https://panel.test", "token-value-123", client=client, **kwargs)


def test_heartbeat_sends_the_engine_token_and_account():
    seen = {}

    def handler(request):
        seen["token"] = request.headers.get("x-engine-token")
        seen["body"] = json.loads(request.content)
        seen["path"] = request.url.path
        return httpx.Response(200, json={"ok": True})

    api = api_with(handler)
    api.heartbeat({"id": "42", "username": "owner"}, "1.0.0")
    assert seen["token"] == "token-value-123"
    assert seen["path"] == "/api/selfbot/engine/heartbeat"
    assert seen["body"]["account"]["id"] == "42"
    assert seen["body"]["version"] == "1.0.0"


def test_next_job_returns_none_when_queue_is_empty():
    api = api_with(lambda request: httpx.Response(200, json={"ok": True, "job": None}))
    assert api.next_job() is None


def test_next_job_returns_the_job():
    job = {"id": 3, "kind": "send_message", "payload": {"chat_id": "1", "text": "hi"}}
    api = api_with(lambda request: httpx.Response(200, json={"ok": True, "job": job}))
    assert api.next_job() == job


def test_report_posts_the_result():
    seen = {}

    def handler(request):
        seen["path"] = request.url.path
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, json={"ok": True})

    api = api_with(handler)
    api.report(7, False, "x" * 3000)
    assert seen["path"] == "/api/selfbot/engine/jobs/7/result"
    assert seen["body"]["ok"] is False
    assert len(seen["body"]["detail"]) == 2000


def test_rejected_token_does_not_retry():
    calls = []

    def handler(request):
        calls.append(1)
        return httpx.Response(401, json={"error": "unauthorized"})

    api = api_with(handler, sleep=lambda seconds: None)
    with pytest.raises(WorkerError):
        api.rules()
    assert len(calls) == 1


def test_temporary_failure_is_retried():
    calls = []
    sleeps = []

    def handler(request):
        calls.append(1)
        if len(calls) == 1:
            return httpx.Response(503, json={})
        return httpx.Response(200, json={"ok": True, "rules": []})

    api = api_with(handler, sleep=sleeps.append)
    assert api.rules() == []
    assert len(calls) == 2
    assert sleeps == [1.0]


def test_retries_are_bounded():
    calls = []

    def handler(request):
        calls.append(1)
        return httpx.Response(500, json={})

    api = api_with(handler, sleep=lambda seconds: None)
    with pytest.raises(WorkerError):
        api.rules()
    assert len(calls) == 4


def test_engine_token_is_required_up_front():
    with pytest.raises(WorkerError):
        WorkerApi("https://panel.test", "")


def test_pair_exchanges_the_one_time_code_for_a_token():
    seen = {}

    def handler(request):
        seen["path"] = request.url.path
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, json={"ok": True, "token": "t" * 64})

    client = httpx.Client(transport=httpx.MockTransport(handler))
    data = pair_engine("https://panel.test/", "ABCD-EFGH", client=client)
    assert seen["path"] == "/api/selfbot/engine/pair"
    assert seen["body"]["code"] == "ABCD-EFGH"
    assert data["token"] == "t" * 64


def test_pair_reports_an_expired_or_wrong_code():
    def handler(request):
        return httpx.Response(400, json={"message": "رمز اتصال نامعتبر یا منقضی است."})

    client = httpx.Client(transport=httpx.MockTransport(handler))
    with pytest.raises(WorkerError) as error:
        pair_engine("https://panel.test", "WRONG", client=client)
    assert "نامعتبر" in str(error.value)
