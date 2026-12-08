"""Voice note -> task draft.

Speech-to-text and extraction run in the AI team's app (contract:
docs/voice-to-task-ai.md). This module only:
  * forwards the audio + app context to that app (server to server),
  * validates what comes back against the contract,
  * relays a minimal event stream to the browser.

The AI app does not report intermediate steps, so the stream has three events:
  {"type": "accepted"}                                  request taken
  {"type": "result", "draft": MediaTaskDraft}           final draft
  {"type": "error", "code": str, "message": str}        failure (stream ends)

Providers (settings.VOICE_AI_PROVIDER):
  * ``http``     - TaskMaker: POST multipart (audio, context JSON) to
                   VOICE_AI_URL (/api/v1/tasks/generate) with a bearer API key.
                   Named SSE events: started, delta*, result | error, done.
                   Success is exactly `result` then `done{status: completed}`.
                   Retryable errors get one retry; 429 server_busy waits 1 s,
                   then 3 s. See docs/taskmaker-integration-requirements.md.
  * ``mock``     - local stand-in for development; returns a fixed draft.
  * ``disabled`` - every request fails with ``not_configured``.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
from datetime import date, datetime, timedelta
from typing import Any, AsyncIterator, Literal
from zoneinfo import ZoneInfo

import httpx
from pydantic import BaseModel, Field, ValidationError, field_validator

from app.core.config import settings

logger = logging.getLogger(__name__)

# --------------------------------------------------------------------------
# Contract (schema_version 1.0)
# --------------------------------------------------------------------------

def _iso_or_none(value: Any) -> str | None:
    if value in (None, ""):
        return None
    try:
        return date.fromisoformat(str(value)).isoformat()
    except ValueError:
        return None


class DraftTask(BaseModel):
    title: str
    description: str | None = None
    task_type: Literal["sprint", "urgent"] | None = None
    priority: Literal["highest", "high", "medium", "low", "lowest"] | None = None
    estimate_minutes: int | None = None
    due_date: str | None = None
    reproduction_steps: str | None = None
    screenshot_url: str | None = None
    repo_name: str | None = None
    recurrence: Literal["none", "daily", "weekly", "monthly"] | None = None
    recurrence_until: str | None = None
    auto_approve: bool | None = None

    model_config = {"extra": "ignore"}

    @field_validator("title")
    @classmethod
    def title_present(cls, value: str) -> str:
        value = (value or "").strip()
        if not value:
            raise ValueError("title is empty")
        return value[:300]

    @field_validator("due_date", "recurrence_until", mode="before")
    @classmethod
    def iso_date(cls, value: Any) -> str | None:
        return _iso_or_none(value)

    @field_validator("estimate_minutes", mode="before")
    @classmethod
    def positive_minutes(cls, value: Any) -> int | None:
        try:
            minutes = int(value)
        except (TypeError, ValueError):
            return None
        return minutes if minutes >= 1 else None

    @field_validator("screenshot_url", mode="before")
    @classmethod
    def full_url(cls, value: Any) -> str | None:
        text = str(value or "").strip()
        return text if text.startswith(("http://", "https://")) else None

    # Unknown enum values from the model degrade to "not provided".
    @field_validator("task_type", "priority", "recurrence", mode="wrap")
    @classmethod
    def lenient_enum(cls, value: Any, handler):
        try:
            return handler(value)
        except ValidationError:
            return None


_EPIC_RE = re.compile(r"[A-Z][A-Z0-9]+-\d+")
SUPPORTED_SCHEMAS = ("1.0", "1.1")


class DraftHints(BaseModel):
    assignees: list[str] = Field(default_factory=list)
    labels: list[str] = Field(default_factory=list)
    parent: str | None = None
    epic: str | None = None  # schema 1.1

    model_config = {"extra": "ignore"}

    @field_validator("epic", mode="before")
    @classmethod
    def jira_key(cls, value: Any) -> str | None:
        if isinstance(value, str) and _EPIC_RE.fullmatch(value.strip()):
            return value.strip()
        return None


class MediaTaskDraft(BaseModel):
    schema_version: Literal["1.0", "1.1"] = "1.0"
    transcript: str = ""
    confidence: float = 0.0
    task: DraftTask
    hints: DraftHints = Field(default_factory=DraftHints)
    missing_required: list[str] = Field(default_factory=list)
    ambiguities: list[str] = Field(default_factory=list)

    model_config = {"extra": "ignore"}

    @field_validator("confidence", mode="before")
    @classmethod
    def clamp(cls, value: Any) -> float:
        try:
            return max(0.0, min(1.0, float(value)))
        except (TypeError, ValueError):
            return 0.0


class VoiceContext(BaseModel):
    """App context sent alongside the audio (section 1 of the contract)."""
    reference_date: str
    timezone: str
    locale: str = "fa"
    actor_role: str
    known_assignees: list[str] = Field(default_factory=list)
    known_labels: list[str] = Field(default_factory=list)
    known_repos: list[str] = Field(default_factory=list)


def build_context(actor_role: str, client_context: dict[str, Any] | None) -> VoiceContext:
    """Server-owned fields (date, tz, role) override anything the client sent."""
    client_context = client_context or {}
    today = datetime.now(ZoneInfo(settings.APP_TIMEZONE)).date()

    def names(key: str) -> list[str]:
        raw = client_context.get(key) or []
        if not isinstance(raw, list):
            return []
        return [str(x).strip()[:120] for x in raw if str(x).strip()][:200]

    locale = client_context.get("locale")
    return VoiceContext(
        reference_date=today.isoformat(),
        timezone=settings.APP_TIMEZONE,
        locale=locale if locale in ("fa", "en") else "fa",
        actor_role=actor_role,
        known_assignees=names("known_assignees"),
        known_labels=names("known_labels"),
        known_repos=names("known_repos"),
    )


def finalize(draft: MediaTaskDraft) -> MediaTaskDraft:
    """Re-derive `missing_required` so the UI can trust it (sprint needs estimate + due)."""
    task = draft.task
    missing: list[str] = []
    if (task.task_type or "sprint") == "sprint":
        if not task.estimate_minutes:
            missing.append("estimate_minutes")
        if not task.due_date:
            missing.append("due_date")
    draft.missing_required = missing
    return draft


class VoiceAIError(Exception):
    def __init__(self, code: str, message: str, retryable: bool = False):
        super().__init__(message)
        self.code = code
        self.message = message
        self.retryable = retryable


# --------------------------------------------------------------------------
# Providers: each yields raw upstream events (result / error) or raises
# VoiceAIError.
# --------------------------------------------------------------------------

# Retry delays (seconds); module-level so tests can shorten them.
RETRY_DELAY_SECONDS = 2.0
BUSY_RETRY_DELAYS = (1.0, 3.0)


async def _iter_sse(response: httpx.Response) -> AsyncIterator[tuple[str, Any]]:
    """Yield (event_name, parsed_data) per SSE frame. Comments (`: ping`) are skipped."""
    name, data_lines = "message", []

    def flush() -> tuple[str, Any] | None:
        if not data_lines:
            return None
        raw = "\n".join(data_lines)
        try:
            return name, json.loads(raw)
        except json.JSONDecodeError as exc:
            raise VoiceAIError("invalid_response", "AI sent a malformed event") from exc

    async for line in response.aiter_lines():
        if line == "":
            frame = flush()
            name, data_lines = "message", []
            if frame is not None:
                yield frame
            continue
        if line.startswith(":"):
            continue
        field, _, value = line.partition(":")
        value = value[1:] if value.startswith(" ") else value
        if field == "event":
            name = value or "message"
        elif field == "data":
            data_lines.append(value)
    frame = flush()
    if frame is not None:
        yield frame


def _http_error(status: int, body: bytes) -> VoiceAIError:
    """Map TaskMaker's `{"error": {code, message, retryable}}` (sent before the stream)."""
    code, message, retryable = "upstream_error", f"AI service error ({status})", status >= 500
    try:
        err = json.loads(body).get("error") or {}
        if isinstance(err, dict):
            code = str(err.get("code") or code)[:64]
            message = str(err.get("message") or message)[:300]
            retryable = bool(err.get("retryable", retryable))
    except (json.JSONDecodeError, AttributeError):
        pass
    if status == 429:
        retryable = True
    return VoiceAIError(code, message, retryable)


async def _taskmaker_attempt(
    audio: bytes, filename: str, content_type: str, context: VoiceContext,
) -> dict:
    """One call to TaskMaker. Returns the raw draft or raises VoiceAIError."""
    headers = {"Accept": "text/event-stream"}
    if settings.VOICE_AI_TOKEN:
        headers["Authorization"] = f"Bearer {settings.VOICE_AI_TOKEN}"
    # read = idle timeout: it resets on every line, including `: ping`.
    timeout = httpx.Timeout(
        connect=10.0, read=settings.VOICE_AI_READ_TIMEOUT_SECONDS, write=30.0, pool=10.0,
    )
    async with httpx.AsyncClient(timeout=timeout) as client:
        async with client.stream(
            "POST",
            settings.VOICE_AI_URL,
            headers=headers,
            files={"audio": (filename, audio, content_type)},
            data={"context": context.model_dump_json()},
        ) as response:
            request_id = response.headers.get("x-request-id", "-")
            if response.status_code >= 400:
                err = _http_error(response.status_code, (await response.aread())[:2000])
                logger.warning("voice AI %s: HTTP %s %s", request_id, response.status_code, err.code)
                raise err
            if "text/event-stream" not in response.headers.get("content-type", ""):
                raise VoiceAIError("invalid_response", "AI did not return an event stream")

            draft: dict | None = None
            async for name, data in _iter_sse(response):
                if not isinstance(data, dict):
                    continue
                if name == "result":
                    draft = data
                elif name == "error":
                    code = str(data.get("code") or "upstream_error")[:64]
                    logger.warning("voice AI %s: error %s", request_id, code)
                    raise VoiceAIError(
                        code,
                        str(data.get("message") or "AI could not process the voice note")[:300],
                        bool(data.get("retryable", False)),
                    )
                elif name == "done":
                    status = data.get("status")
                    logger.info("voice AI %s: done %s usage=%s", request_id, status, data.get("usage"))
                    if status == "completed" and draft is not None:
                        return draft
                    raise VoiceAIError("invalid_response", f"AI finished without a result ({status})")
                # started / delta / unknown events are ignored.
            raise VoiceAIError("stream_interrupted", "AI stream closed early", retryable=True)


async def _http_provider(
    audio: bytes, filename: str, content_type: str, context: VoiceContext,
) -> AsyncIterator[dict]:
    if not settings.VOICE_AI_URL:
        raise VoiceAIError("not_configured", "VOICE_AI_URL is not set")
    busy_delays = list(BUSY_RETRY_DELAYS)
    retried = False
    try:
        # Total cap: pings must not let a stuck request run forever.
        async with asyncio.timeout(settings.VOICE_AI_TIMEOUT_SECONDS):
            while True:
                try:
                    draft = await _taskmaker_attempt(audio, filename, content_type, context)
                except httpx.TimeoutException as exc:
                    err = VoiceAIError("timeout", "AI service timed out", retryable=True)
                    err.__cause__ = exc
                except httpx.HTTPError as exc:
                    err = VoiceAIError("unreachable", "AI service is unreachable", retryable=True)
                    err.__cause__ = exc
                except VoiceAIError as exc:
                    err = exc
                else:
                    yield {"type": "result", "draft": draft}
                    return

                if err.code == "server_busy" and busy_delays:
                    await asyncio.sleep(busy_delays.pop(0))
                    continue
                if err.retryable and not retried and err.code != "server_busy":
                    retried = True
                    await asyncio.sleep(RETRY_DELAY_SECONDS)
                    continue
                raise err
    except TimeoutError as exc:
        raise VoiceAIError("timeout", "AI service timed out") from exc


async def _mock_provider(
    audio: bytes, filename: str, content_type: str, context: VoiceContext,
) -> AsyncIterator[dict]:
    yield {"type": "accepted"}
    await asyncio.sleep(settings.VOICE_AI_MOCK_DELAY_SECONDS)
    fa = context.locale == "fa"
    transcript = (
        "یه تسک برای بررسی خطای لاگین بساز، دو ساعت، تا فردا، برای خودم، اولویت بالا."
        if fa else
        "Create a task to look into the login error, two hours, due tomorrow, for me, high priority."
    )
    tomorrow = date.fromisoformat(context.reference_date) + timedelta(days=1)
    yield {"type": "result", "draft": {
        "schema_version": "1.0",
        "transcript": transcript,
        "confidence": 0.9,
        "task": {
            "title": "بررسی خطای لاگین" if fa else "Look into the login error",
            "description": ("(پیش‌نویس آزمایشی — سرویس AI هنوز وصل نیست)" if fa
                            else "(mock draft — AI service not connected yet)"),
            "task_type": "sprint",
            "priority": "high",
            "estimate_minutes": 120,
            "due_date": tomorrow.isoformat(),
            "recurrence": "none",
        },
        "hints": {"assignees": ["me"], "labels": []},
        "missing_required": [],
        "ambiguities": [],
    }}


_PROVIDERS = {"http": _http_provider, "mock": _mock_provider}


async def process_voice(
    audio: bytes, filename: str, content_type: str, context: VoiceContext,
) -> AsyncIterator[dict]:
    """Run the configured provider and normalise its output.

    Always yields ``accepted`` first and ends with exactly one ``result`` or
    ``error``. Never raises.
    """
    yield {"type": "accepted"}
    provider = _PROVIDERS.get(settings.VOICE_AI_PROVIDER)
    if provider is None:
        yield {"type": "error", "code": "not_configured", "message": "Voice AI is not enabled"}
        return
    try:
        async for event in provider(audio, filename, content_type, context):
            kind = event.get("type")
            if kind == "result":
                raw = event.get("draft")
                version = raw.get("schema_version") if isinstance(raw, dict) else None
                if version not in SUPPORTED_SCHEMAS:
                    logger.warning("voice AI returned schema_version %r", version)
                    raise VoiceAIError("unsupported_schema", "AI returned an unsupported schema")
                try:
                    draft = finalize(MediaTaskDraft.model_validate(raw))
                except ValidationError as exc:
                    logger.warning("voice AI returned an invalid draft: %s", exc)
                    raise VoiceAIError("invalid_response", "AI returned an invalid draft") from exc
                yield {"type": "result", "draft": draft.model_dump()}
                return
            if kind == "error":
                yield {
                    "type": "error",
                    "code": str(event.get("code") or "upstream_error")[:64],
                    "message": str(event.get("message") or "AI could not process the voice note")[:300],
                }
                return
            # Upstream "accepted" is already covered above; unknown types are ignored.
    except VoiceAIError as exc:
        yield {"type": "error", "code": exc.code, "message": exc.message}
        return
    except Exception:  # noqa: BLE001 - surface as an event, never break the stream
        logger.exception("voice AI failed")
        yield {"type": "error", "code": "internal", "message": "Voice processing failed"}
        return
    yield {"type": "error", "code": "invalid_response", "message": "AI ended without a result"}


def sse(event: dict) -> str:
    return f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
