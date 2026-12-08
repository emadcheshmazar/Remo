# TaskMaker ↔ Remo: integration review and required changes

**Audience:** TaskMaker (AI) team.  
**Ops / server handoff (Persian checklist):** [`docs/side-ai-ops-handoff.md`](./side-ai-ops-handoff.md) — Docker network `remo-ai`, resources, auth, deploy checklist.
**Input reviewed:** `BACKEND_INTEGRATION.md` (TaskMaker, MediaTaskDraft 1.0), `voice-to-task-ai.md`, and the Remo voice-to-task flow as built.
**Status:** the data contract and stream model match Remo's needs. Four items must change before go-live, and three backward-compatible additions are requested. The rest of this document gives the exact behavior and the acceptance tests for each.

Remo's flow, for reference:

1. The user records a voice note in the browser. Remo records it as `audio/webm;codecs=opus` (Chrome, Firefox) or `audio/mp4` (Safari), mono, at most 2 minutes.
2. The browser sends it to the Remo backend. The Remo backend calls TaskMaker **server to server** and reads the SSE stream.
3. The user sees one loading state ("processing…", then "response arrived"). Remo does not show `delta` text.
4. On `result`, Remo pre-fills the task form. The user reviews it and saves.

---

## 1. What already matches (no action)

| Area | TaskMaker | Remo need | Status |
| --- | --- | --- | --- |
| Caller | Server to server only | Remo backend proxies, browser never sees TaskMaker | ✅ |
| Transport | `POST` multipart, SSE response | SSE loading, then fill | ✅ |
| Event model | `started` → `delta*` → `result`/`error` → `done` | Wait, then one final draft | ✅ |
| Heartbeat | `: ping` every 15 s | Keep proxies open | ✅ |
| Schema | `MediaTaskDraft` 1.0 | Same contract | ✅ |
| Browser audio | webm/mp4 Opus/AAC converted by the service | Remo sends raw browser recordings | ✅ |
| `ambiguities` language | `locale` language | Shown to Persian users | ✅ |
| `"me"` assignee | Special value | Remo maps it to the acting user | ✅ |
| `missing_required` | Computed by code | Remo highlights those fields | ✅ |
| Name normalization | Only with exactly one match | Remo re-verifies every hint | ✅ |
| Errors | HTTP error before stream, `error` event inside | Both handled | ✅ |
| Correlation | `X-Request-ID`, `request_id` | Remo logs it | ✅ |

---

## 2. Required before go-live

### R1. Built-in shared-secret authentication

**Why:** the doc says "there is no authentication" and suggests a gateway. Remo and TaskMaker run as separate containers, and the call crosses a network boundary. Any process that can reach the port can spend OpenRouter credits. We need the check inside the service, so that a deployment without a gateway is still safe.

**Spec**

- New env variable `API_KEYS`: a comma-separated list of accepted keys (allows key rotation). If it is empty, the service refuses to start, unless `AUTH_DISABLED=true` is set explicitly (for local development only).
- The caller sends `Authorization: Bearer <key>`.
- Compare keys in constant time (`hmac.compare_digest`). Never log the key or the header.
- A missing or wrong key returns **before the stream opens**:

  ```http
  HTTP/1.1 401 Unauthorized
  Content-Type: application/json

  {"error": {"code": "unauthorized", "message": "Missing or invalid API key", "retryable": false}}
  ```

- `GET /health` stays unauthenticated. `GET /docs` should require the key, or be disabled in production (`DOCS_ENABLED=false`).
- The check runs before the body is read, so an unauthenticated caller cannot make the service buffer 15 MB.

**Acceptance**

- [ ] No header → 401 `unauthorized`. No OpenRouter call happens (check the logs).
- [ ] Wrong key → 401. Correct key → 200 stream.
- [ ] Two keys in `API_KEYS` → both work.
- [ ] `/health` → 200 without a key.

---

### R2. A non-retryable error when the input contains no task

**Why:** silence, noise, or an unrelated recording ("hello, testing") produce no title. Today that is `invalid_model_output` with `retryable: true`, so Remo would retry and pay again for an input that can never succeed. The user should instead hear "we couldn't hear a task, please record again".

**Spec**

- New in-stream error code `no_task_content`, `retryable: false`. Use it when the transcript is empty, or when the model reports that the input describes no task.
- Keep `invalid_model_output` (retryable) for genuine model failures on an input that does contain a task.
- Event sequence: `started` → `error {code: "no_task_content", retryable: false}` → `done {status: "failed"}`.
- `empty_audio` stays as it is (a zero-byte file, before the stream opens).

**Acceptance**

- [ ] 5 seconds of silence (webm/opus) → `error.code = "no_task_content"`, `retryable = false`.
- [ ] "سلام، تست میکروفون" → `no_task_content`.
- [ ] A normal task voice note → `result`, as today.

---

### R3. Clarify and test Jalali date handling

**Why:** the doc contradicts itself. Section 1 says the service "resolves … Jalali dates (Persian months) into Gregorian". Section 7 says "a Jalali or invalid date becomes `null`". For Remo, Persian month names are the main way users say dates, so they must be converted.

**Required behavior**

- A Jalali date **spoken or written** (for example "۲۵ آذر", "آخر آذر", "اول دی") is converted to Gregorian `YYYY-MM-DD`, relative to `reference_date`. If the date has already passed this year, use the next occurrence and add an ambiguity note.
- Only a model output that is not a valid Gregorian date (for example the literal string `1405-09-25`) is rejected to `null`. In that case add an ambiguity note; never null it silently.
- Please reword section 7 to say exactly this.

**Acceptance** (`reference_date = 2026-11-20`, `timezone = Asia/Tehran`)

| Said | Expected `due_date` / `recurrence_until` |
| --- | --- |
| «تا ۲۵ آذر» | `2026-12-16` |
| «هر هفته تا آخر آذر» | `recurrence = weekly`, `recurrence_until = 2026-12-21` |
| «تا اول دی» | `2026-12-22` |
| «تا سه‌شنبه» | `2026-11-24` |
| «تا ۱۵ آبان» (already passed) | `2027-11-06`, plus an ambiguity note |

---

### R4. Deployment handoff

Remo needs these from the TaskMaker team to connect:

| Item | Needed |
| --- | --- |
| Image | Registry path and an immutable tag (not `latest`) |
| Network | Join an external Docker network `remo-ai`. Remo's backend reaches the service at `http://taskmaker:8000`. Do not publish the port on the host in staging or production. |
| Secrets | One API key per environment (dev, staging, prod), delivered out of band. Not in git and not in chat. |
| Limits | Confirm the production values of `MAX_CONCURRENT_GENERATIONS`, `GENERATION_TIMEOUT_SECONDS` and `MAX_AUDIO_SIZE_MB`. |
| Staging URL | A reachable instance with a test OpenRouter key for joint testing. |

Compose snippet that Remo will use on its side:

```yaml
services:
  backend:
    environment:
      VOICE_AI_PROVIDER: http
      VOICE_AI_URL: http://taskmaker:8000/api/v1/tasks/generate
      VOICE_AI_TOKEN: ${TASKMAKER_API_KEY}
    networks: [default, remo-ai]
networks:
  remo-ai:
    external: true
```

---

## 3. Requested additions (schema 1.1, backward compatible)

Remo will keep reading 1.0. Please bump `schema_version` to `"1.1"` only when these ship. Remo will accept both `"1.0"` and `"1.1"`.

### S1. Typed text input

The product also wants "type the task in one sentence" next to voice.

- New optional multipart field `text`: a UTF-8 string, at most 4000 characters.
- Validation becomes: at least one of `audio`, `image`, `text`. Otherwise 400 `missing_input`.
- `text` over the limit → 413 `text_too_large`. Empty or whitespace only → 422 `empty_text`.
- `transcript` order when several inputs are present: audio, image, then text, separated by a blank line.
- `started.inputs` can include `"text"`.

### S2. Epic hint

Remo tasks have an optional Jira epic key (`epic_key`, for example `PROJ-5`).

- New field `hints.epic`: a string or null. An upper-case Jira key matching `^[A-Z][A-Z0-9]+-\d+$`, set only when the user names an epic explicitly ("زیر اپیک PROJ-5").
- Anything that does not match the pattern → `null`, plus an ambiguity note.

### S3. `result.request_id`

To store the draft against the call without parsing `done`, please add `request_id` as a top-level field of the `result` object. Optional; Remo also reads it from the `X-Request-ID` header.

---

## 4. Exactly what Remo will send and expect (for your tests)

### Request

```http
POST /api/v1/tasks/generate HTTP/1.1
Host: taskmaker:8000
Authorization: Bearer <TASKMAKER_API_KEY>
Accept: text/event-stream
Content-Type: multipart/form-data; boundary=...

--...
Content-Disposition: form-data; name="audio"; filename="voice-2026-12-07T10-15-02.webm"
Content-Type: audio/webm

<binary, ≤ 10 MB, ≤ 2 min>
--...
Content-Disposition: form-data; name="context"

{"reference_date":"2026-12-07","timezone":"Asia/Tehran","locale":"fa","actor_role":"SUPERVISOR",
 "known_assignees":["علی محمدی","سارا احمدی"],"known_labels":["bug","frontend"],"known_repos":[]}
--...--
```

- `reference_date` and `timezone` are set by the Remo server (Tehran date), never by the browser.
- `known_assignees` holds only the people the acting user is allowed to assign (usually under 100). `known_repos` is empty for now.

### Remo's client behavior

| Setting | Value |
| --- | --- |
| Connect timeout | 10 s |
| Idle (read) timeout | 45 s (resets on every event or `: ping`) |
| Total timeout | 210 s |
| Retries | At most 1 retry, only when `retryable: true` (2 s delay). For `429 server_busy`: 1 s, then 3 s, then give up. |
| Success | Exactly: `result`, then `done.status == "completed"` |
| `delta` | Ignored (no live text in the UI) |
| Unknown event names | Ignored |
| `schema_version` not `1.0`/`1.1` | Treated as failure (`unsupported_schema`) |
| Logged per call | `X-Request-ID`, the error `code`, `done.usage` |
| Shown to the user | A generic message per code group. `message` is never shown. |

### Error codes Remo maps to UI text

| Code(s) | What the user sees |
| --- | --- |
| `no_task_content` (R2) | «چیزی شنیده نشد؛ دوباره ضبط کنید» |
| `audio_too_large`, `request_too_large`, `unsupported_audio_format`, `invalid_audio`, `empty_audio` | «فایل صوتی قابل پردازش نیست» |
| `server_busy`, `upstream_rate_limited`, `upstream_unavailable`, `upstream_timeout`, `generation_timeout` | «سرویس شلوغ است؛ کمی بعد دوباره تلاش کنید» |
| `upstream_auth_failed`, `upstream_insufficient_credits`, `unauthorized` | Generic error to the user, plus an ops alert on the Remo side |
| anything else | «پردازش ویس ناموفق بود» |

Please keep these codes stable. New codes are fine; renaming existing ones is a breaking change.

---

## 5. Joint acceptance run (staging)

Run these after R1–R4 are done. Remo will provide the audio samples.

| # | Input | Expected |
| --- | --- | --- |
| 1 | Full sprint task (title, 2 h, «تا سه‌شنبه», «بده به علی», high) | `result` with all fields. `hints.assignees = ["علی محمدی"]` |
| 2 | Urgent production bug, no estimate | `task_type = urgent`, `missing_required = []` |
| 3 | Two people named «علی» in `known_assignees` | Name kept as spoken, plus an ambiguity note |
| 4 | Silence, 5 s | `error no_task_content`, `retryable = false` |
| 5 | Safari `audio/mp4` recording | Same quality as webm |
| 6 | No `Authorization` header | 401 `unauthorized` |
| 7 | 21 parallel requests | One gets `429 server_busy`, the others succeed |
| 8 | Jalali dates (R3 table) | Exactly the dates in the table |
| 9 | Kill the stream mid-way (client disconnect) | Upstream call cancelled (visible in the logs) |
| 10 | Proxy between the two services | Events arrive incrementally, not all at the end |
