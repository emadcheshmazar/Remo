import json

import httpx
import pytest

from app.core.config import settings
from app.modules.tasks import voice_ai
from app.modules.tasks.voice_ai import MediaTaskDraft, finalize
from tests.conftest import _auth

AUDIO = ("voice.webm", b"\x1aE\xdf\xa3fake-webm-bytes", "audio/webm")
URL = "/api/v1/task-voice-drafts"

RAW_DRAFT = {
    "schema_version": "1.0",
    "transcript": "fix login timeout, tomorrow",
    "confidence": 1.7,
    "task": {
        "title": "  Fix login timeout ",
        "task_type": "sprint",
        "priority": "urgent!!",       # unknown enum -> dropped
        "estimate_minutes": "0",      # invalid -> dropped
        "due_date": "next tuesday",   # not ISO -> dropped
        "screenshot_url": "ftp://x",  # not http(s) -> dropped
    },
    "hints": {"assignees": ["Ali"]},
    "missing_required": [],
}


def _events(body: str) -> list[dict]:
    return [json.loads(line[6:]) for line in body.splitlines() if line.startswith("data: ")]


@pytest.fixture
def mock_ai(monkeypatch):
    monkeypatch.setattr(settings, "VOICE_AI_PROVIDER", "mock")
    monkeypatch.setattr(settings, "VOICE_AI_MOCK_DELAY_SECONDS", 0)


@pytest.fixture
def ai_app(monkeypatch):
    """Route the http provider to an in-process fake AI app."""
    seen: dict = {}
    real_client = httpx.AsyncClient
    monkeypatch.setattr(voice_ai, "RETRY_DELAY_SECONDS", 0)
    monkeypatch.setattr(voice_ai, "BUSY_RETRY_DELAYS", (0, 0))

    def install(handler):
        seen["calls"] = 0

        def wrapped(request: httpx.Request) -> httpx.Response:
            seen["calls"] += 1
            seen["auth"] = request.headers.get("authorization")
            seen["body"] = request.content
            return handler(request)

        monkeypatch.setattr(settings, "VOICE_AI_PROVIDER", "http")
        monkeypatch.setattr(settings, "VOICE_AI_URL", "http://taskmaker.test/api/v1/tasks/generate")
        monkeypatch.setattr(settings, "VOICE_AI_TOKEN", "secret")
        monkeypatch.setattr(
            voice_ai.httpx, "AsyncClient",
            lambda **kw: real_client(transport=httpx.MockTransport(wrapped), **kw),
        )
        return seen

    return install


async def test_mock_stream_is_accepted_then_result(client, manager_token, mock_ai):
    response = await client.post(
        URL,
        files={"file": AUDIO},
        data={"context": json.dumps({"locale": "en", "known_assignees": ["Ali"]})},
        headers=_auth(manager_token),
    )
    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("text/event-stream")
    events = _events(response.text)
    assert [e["type"] for e in events] == ["accepted", "result"]
    draft = events[1]["draft"]
    assert draft["schema_version"] == "1.0"
    assert draft["task"]["title"]
    assert draft["missing_required"] == []


async def test_disabled_provider_reports_error(client, manager_token, monkeypatch):
    monkeypatch.setattr(settings, "VOICE_AI_PROVIDER", "disabled")
    response = await client.post(URL, files={"file": AUDIO}, headers=_auth(manager_token))
    events = _events(response.text)
    assert [e["type"] for e in events] == ["accepted", "error"]
    assert events[-1]["code"] == "not_configured"


async def test_rejects_non_audio(client, manager_token, mock_ai):
    response = await client.post(
        URL, files={"file": ("notes.txt", b"hello", "text/plain")}, headers=_auth(manager_token),
    )
    assert response.status_code == 415


async def test_requires_auth(client, mock_ai):
    response = await client.post(URL, files={"file": AUDIO})
    assert response.status_code in (401, 403)


def _ev(name: str, data) -> str:
    return f"event: {name}\ndata: {json.dumps(data)}\n\n"


def _stream(*frames: str) -> httpx.Response:
    return httpx.Response(200, content="".join(frames).encode(), headers={
        "content-type": "text/event-stream", "x-request-id": "req-1",
    })


STARTED = _ev("started", {"request_id": "req-1", "inputs": ["audio"]})
DONE_OK = _ev("done", {"status": "completed", "usage": {"total_tokens": 10}})
DONE_FAILED = _ev("done", {"status": "failed"})


def _api_error(status: int, code: str, retryable: bool = False) -> httpx.Response:
    return httpx.Response(status, json={"error": {"code": code, "message": code, "retryable": retryable}})


async def _post(client, token, **kw):
    response = await client.post(URL, files={"file": AUDIO}, headers=_auth(token), **kw)
    return _events(response.text)


async def test_taskmaker_success_stream(client, manager_token, ai_app):
    seen = ai_app(lambda r: _stream(
        STARTED, ": ping\n\n", _ev("delta", {"text": "{\"ta"}), ": ping\n\n",
        _ev("result", RAW_DRAFT), DONE_OK,
    ))
    events = await _post(client, manager_token, data={
        "context": json.dumps({"known_assignees": ["Ali Mohammadi"], "reference_date": "1999-01-01"}),
    })
    assert [e["type"] for e in events] == ["accepted", "result"]
    draft = events[1]["draft"]

    assert seen["auth"] == "Bearer secret"
    assert b'name="audio"' in seen["body"]  # TaskMaker's field name
    assert b"Ali Mohammadi" in seen["body"]
    assert b"1999-01-01" not in seen["body"]  # server owns reference_date
    assert seen["calls"] == 1
    assert draft["task"]["title"] == "Fix login timeout"
    assert draft["task"]["priority"] is None
    assert draft["task"]["estimate_minutes"] is None
    assert draft["task"]["due_date"] is None
    assert draft["task"]["screenshot_url"] is None
    assert draft["confidence"] == 1.0
    assert draft["missing_required"] == ["estimate_minutes", "due_date"]


async def test_taskmaker_schema_1_1_epic(client, manager_token, ai_app):
    good = {**RAW_DRAFT, "schema_version": "1.1", "hints": {"assignees": [], "epic": "PROJ-5"}}
    ai_app(lambda r: _stream(STARTED, _ev("result", good), DONE_OK))
    events = await _post(client, manager_token)
    assert events[-1]["draft"]["hints"]["epic"] == "PROJ-5"

    bad = {**good, "hints": {"epic": "proj 5"}}
    ai_app(lambda r: _stream(STARTED, _ev("result", bad), DONE_OK))
    events = await _post(client, manager_token)
    assert events[-1]["draft"]["hints"]["epic"] is None


async def test_taskmaker_unsupported_schema(client, manager_token, ai_app):
    ai_app(lambda r: _stream(STARTED, _ev("result", {**RAW_DRAFT, "schema_version": "2.0"}), DONE_OK))
    events = await _post(client, manager_token)
    assert events[-1]["code"] == "unsupported_schema"


async def test_taskmaker_non_retryable_error(client, manager_token, ai_app):
    seen = ai_app(lambda r: _stream(
        STARTED,
        _ev("error", {"request_id": "req-1", "code": "no_task_content", "message": "x", "retryable": False}),
        DONE_FAILED,
    ))
    events = await _post(client, manager_token)
    assert events[-1] == {"type": "error", "code": "no_task_content", "message": "x"}
    assert seen["calls"] == 1


async def test_taskmaker_retryable_error_retries_once(client, manager_token, ai_app):
    def handler(request):
        if seen["calls"] == 1:
            return _stream(STARTED, _ev("error", {"code": "invalid_model_output", "retryable": True}), DONE_FAILED)
        return _stream(STARTED, _ev("result", RAW_DRAFT), DONE_OK)

    seen = ai_app(handler)
    events = await _post(client, manager_token)
    assert events[-1]["type"] == "result"
    assert seen["calls"] == 2

    seen = ai_app(lambda r: _stream(STARTED, _ev("error", {"code": "upstream_timeout", "retryable": True}), DONE_FAILED))
    events = await _post(client, manager_token)
    assert events[-1]["code"] == "upstream_timeout"
    assert seen["calls"] == 2  # one retry, then give up


async def test_taskmaker_busy_backoff(client, manager_token, ai_app):
    seen = ai_app(lambda r: _api_error(429, "server_busy", True))
    events = await _post(client, manager_token)
    assert events[-1]["code"] == "server_busy"
    assert seen["calls"] == 3  # first try, then 1 s and 3 s


async def test_taskmaker_http_error_body(client, manager_token, ai_app):
    seen = ai_app(lambda r: _api_error(401, "unauthorized"))
    events = await _post(client, manager_token)
    assert events[-1]["code"] == "unauthorized"
    assert seen["calls"] == 1

    ai_app(lambda r: httpx.Response(502, text="bad gateway"))
    events = await _post(client, manager_token)
    assert events[-1]["code"] == "upstream_error"


async def test_taskmaker_stream_closed_before_done(client, manager_token, ai_app):
    seen = ai_app(lambda r: _stream(STARTED, _ev("result", RAW_DRAFT)))
    events = await _post(client, manager_token)
    assert events[-1]["code"] == "stream_interrupted"
    assert seen["calls"] == 2


async def test_taskmaker_done_without_result(client, manager_token, ai_app):
    ai_app(lambda r: _stream(STARTED, DONE_OK))
    events = await _post(client, manager_token)
    assert events[-1]["code"] == "invalid_response"


async def test_taskmaker_invalid_draft(client, manager_token, ai_app):
    ai_app(lambda r: _stream(STARTED, _ev("result", {"schema_version": "1.0", "task": {"title": " "}}), DONE_OK))
    events = await _post(client, manager_token)
    assert events[-1]["code"] == "invalid_response"


async def test_rejects_audio_over_limit(client, manager_token, mock_ai, monkeypatch):
    monkeypatch.setattr(settings, "VOICE_AI_MAX_AUDIO_MB", 0)
    response = await client.post(URL, files={"file": AUDIO}, headers=_auth(manager_token))
    assert response.status_code == 413


def test_urgent_needs_no_estimate_or_due():
    draft = MediaTaskDraft.model_validate({"task": {"title": "Prod down", "task_type": "urgent"}})
    assert finalize(draft).missing_required == []


def test_empty_title_is_invalid():
    with pytest.raises(ValueError):
        MediaTaskDraft.model_validate({"task": {"title": "   "}})
