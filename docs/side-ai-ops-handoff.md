# راهنمای عملیاتی Side AI (TaskMaker) برای اتصال به Remo

**مخاطب:** تیم Side AI / TaskMaker  
**ریپو شما:** `https://gitrnd.dariarnd.ir/jira/smartization/v2p`  
**وضعیت سمت Remo:** کلاینت، شبکه Docker و متغیرهای محیطی آماده است. منتظر دیپلوی و کلید مشترک شما هستیم.

جزئیات قرارداد JSON/SSE در `docs/taskmaker-integration-requirements.md` و `docs/voice-to-task-ai.md` است. این سند فقط **نیازمندی‌های سرور، شبکه، امنیت و چک‌لیست go-live** است.

---

## ۱) Remo از شما چه می‌خواهد (خلاصه)

| مورد | مقدار / انتظار |
|------|----------------|
| نام سرویس در Docker | دقیقاً `taskmaker` (DNS داخل شبکه) |
| شبکه Docker مشترک | نام دقیق: `remo-ai` (برای **هر دو** پروژه `external: true`) |
| Endpoint اصلی | `POST /api/v1/tasks/generate` |
| Health | `GET /health` → `{"status":"ok"}` |
| URL داخلی که Remo صدا می‌زند | `http://taskmaker:8000/api/v1/tasks/generate` |
| پورت روی host در staging/prod | **منتشر نشود** (بدون `-p` به LAN/اینترنت) |
| احراز هویت | Bearer API key (الزامی برای go-live — بخش ۳) |
| مدل / کلید | `OPENROUTER_API_KEY` روی سرور شما؛ هرگز در git یا چت |

---

## ۲) نیازمندی‌های سرور و منابع

### حداقل پیشنهادی (یک instance)

| منبع | حداقل | توصیه staging/prod |
|------|--------|---------------------|
| CPU | 2 vCPU | 4 vCPU |
| RAM | 2 GB | 4 GB (تبدیل ffmpeg + چند درخواست همزمان حافظه می‌گیرد) |
| دیسک | 5 GB برای image | + فضای لاگ |
| Docker | Engine 24+ / Compose v2 | همان میزبان Remo یا میزبان هم‌LAN با دسترسی به شبکه `remo-ai` |
| خروجی اینترنت | دسترسی به `https://openrouter.ai` | بدون پروکسی شکسته؛ در غیر این صورت `upstream_*` می‌گیرید |
| OS | Linux (سرور دیپلوی Remo: مثلاً `192.168.0.90`) | —

### هم‌مکان بودن با Remo

- **ترجیح:** همان Docker host که Remo روی آن است → فقط به شبکه `remo-ai` وصل شوید.
- اگر روی host دیگر هستید: یا overlay/swarm مشترک، یا موقتاً پورت فقط روی LAN داخلی (نه اینترنت) و به Remo آدرس IP بدهید — حالت ترجیحی نیست.

### محدودیت‌های عملیاتی که باید اعلام کنید

قبل از go-live این مقادیر production را برای تیم Remo بنویسید:

- `MAX_CONCURRENT_GENERATIONS` (پیش‌فرض شما: ۲۰)
- `GENERATION_TIMEOUT_SECONDS` (پیش‌فرض: ۱۸۰)
- `MAX_AUDIO_SIZE_MB` / `MAX_IMAGE_SIZE_MB` (۱۰ / ۵)
- مدل واقعی (`OPENROUTER_MODEL`)

Remo سمت خودش timeout کل ≈ ۲۱۰s و idle read ≈ ۴۵s دارد (با در نظر گرفتن ping هر ۱۵s).

---

## ۳) امنیت (الزام قبل از go-live)

الان در `BACKEND_INTEGRATION.md` نوشته شده سرویس **بدون authentication** است. برای اتصال واقعی این‌ها لازم است:

1. **`API_KEYS`** (لیست comma-separated) — اگر خالی است سرویس استارت نشود مگر `AUTH_DISABLED=true` فقط برای لپ‌تاپ توسعه‌دهنده.
2. درخواست بدون/با کلید غلط → **قبل از باز شدن stream**:
   ```http
   HTTP/1.1 401 Unauthorized
   Content-Type: application/json

   {"error":{"code":"unauthorized","message":"Missing or invalid API key","retryable":false}}
   ```
3. Remo هدر می‌فرستد: `Authorization: Bearer <VOICE_AI_TOKEN>`
4. `GET /health` بدون کلید بماند.
5. `/docs` در production خاموش یا پشت همان کلید.
6. کلید را **out-of-band** به تیم Remo بدهید (یک کلید per محیط: develop / production). در git نگذارید.

تا وقتی auth نیست، پورت را روی `0.0.0.0` منتشر نکنید.

جزئیات بیشتر: بخش R1 در `docs/taskmaker-integration-requirements.md`.

---

## ۴) شبکه Docker — کار شما

Remo شبکهٔ نام‌دار `remo-ai` را می‌سازد. سرویس backend Remo روی آن است و این آدرس را صدا می‌زند:

`http://taskmaker:8000/api/v1/tasks/generate`

### نمونه `docker-compose` برای شما

```yaml
services:
  taskmaker:
    image: <REGISTRY>/<NAMESPACE>/taskmaker:<IMMUTABLE_TAG>   # latest ممنوع در prod
    container_name: taskmaker
    # hostname داخل شبکه باید taskmaker باشد (نام سرویس کافی است)
    restart: unless-stopped
    init: true
    env_file: .env
    environment:
      OPENROUTER_API_KEY: ${OPENROUTER_API_KEY:?}
      API_KEYS: ${API_KEYS:?}          # بعد از پیاده‌سازی R1
      # پورت داخل کانتینر 8000 بماند؛ روی host پابلیش نکنید
      BIND_ADDRESS: 0.0.0.0
      PORT: "8000"
    # ports:   ← در staging/prod حذف شود
    networks:
      - remo-ai
    read_only: true
    tmpfs:
      - /tmp:size=512m
    healthcheck:
      test: ["CMD-SHELL", "python -c \"import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health')\""]
      interval: 10s
      timeout: 5s
      retries: 6
      start_period: 20s

networks:
  remo-ai:
    external: true
    name: remo-ai
```

### ترتیب بالا آوردن

1. یک‌بار روی سرور (اگر وجود ندارد):
   ```bash
   docker network create remo-ai
   ```
   دیپلوی Remo هم قبل از `compose up` همین شبکه را در صورت نبود می‌سازد.
2. Remo و TaskMaker هر دو با `external: true` / `name: remo-ai` به شبکه وصل شوند.
3. TaskMaker:
   ```bash
   docker compose up -d --build
   ```
4. تست از داخل شبکه:
   ```bash
   docker run --rm --network remo-ai curlimages/curl:8.5.0 \
     -sS http://taskmaker:8000/health
   # انتظار: {"status":"ok"}
   ```


### اگر مجبور به publish موقت روی LAN شدید (فقط dev)

- فقط `127.0.0.1:8000` یا IP داخلی سرور، نه اینترنت.
- به تیم Remo بگویید موقتاً `VOICE_AI_URL` را روی همان آدرس بگذارند (مثلاً `http://192.168.0.90:8xxx/...`) تا شبکه مشترک آماده شود.

---

## ۵) رجیستری و تحویل image

به تیم Remo تحویل دهید:

| آیتم | مثال |
|------|------|
| مسیر image | `registry.example.com/ai/taskmaker` |
| تگ immutable | `1.0.0` یا `sha-a608ceb` — نه `latest` |
| محیط‌ها | develop و production جدا (کلید OpenRouter و API_KEYS جدا) |

---

## ۶) قرارداد فراخوانی که Remo همین الان پیاده کرده

- فقط **server-to-server** (مرورگر TaskMaker را نمی‌بیند).
- `POST` multipart: فیلد `audio` (+ اختیاری بعداً `image` / `text`) و `context` به‌صورت JSON متنی.
- پاسخ: SSE با ترتیب موفق `result` سپس `done{status:completed}`.
- Remo رویدادهای `delta` را برای UI نشان نمی‌دهد؛ فقط منتظر نتیجه است.
- خطاهای HTTP قبل از stream و `error` داخل stream هر دو پشتیبانی می‌شوند.
- یک retry برای خطاهای retryable؛ برای `429 server_busy` صبر ۱s سپس ۳s.
- `schema_version`های پذیرفته‌شده: `1.0` و `1.1`.

قبل از go-live لطفاً این‌ها را هم ببندید (جزئیات در `taskmaker-integration-requirements.md`):

- **R2** کد خطای `no_task_content` (غیرقابل retry)
- **R3** تبدیل تاریخ جلالی گفتاری به Gregorian
- **R1** احراز هویت Bearer

---

## ۷) مانیتورینگ و عملیات

| موضوع | انتظار |
|------|--------|
| Liveness | مانیتور `GET /health` (بدون هزینه OpenRouter) |
| Alert | روی لاگ/متریک `upstream_auth_failed` و `upstream_insufficient_credits` |
| Correlation | هدر/فیلد `X-Request-ID` / `request_id` را نگه دارید |
| Deploy | streamهای باز ممکن است قطع شوند؛ Remo آن را به‌عنوان قطع زودهنگام handle می‌کند |
| CORS | خاموش بماند (مرورگر مستقیم صدا نمی‌زند) |
| لاگ | محتوای صوت/تصویر و کلیدها را لاگ نکنید |

---

## ۸) چک‌لیست تحویل (شما تیک بزنید)

### سرور / دیپلوی

- [ ] Image با تگ immutable در رجیستری
- [ ] روی همان host (یا شبکه مشترک) با `external: remo-ai` بالا است
- [ ] نام سرویس/DNS: `taskmaker`
- [ ] پورت host در staging/prod پابلیش نشده
- [ ] `OPENROUTER_API_KEY` فقط در secret سرور
- [ ] از داخل `remo-ai`: `curl http://taskmaker:8000/health` → ۲۰۰

### امنیت

- [ ] `API_KEYS` پیاده و اجباری است
- [ ] بدون کلید → ۴۰۱ `unauthorized` قبل از stream
- [ ] کلید develop و production جدا به Remo داده شده (out-of-band)

### قرارداد

- [ ] یک ویس نمونه فارسی → SSE با `result` + `done completed`
- [ ] سکوت / «تست میکروفون» → `no_task_content` (غیرقابل retry)
- [ ] تاریخ جلالی گفتاری طبق جدول acceptance در سند نیازمندی‌ها
- [ ] مقادیر concurrency/timeout/limits برای prod اعلام شده

### هماهنگی با Remo

- [ ] تیم Remo متغیرها را ست کند:
  - `VOICE_AI_PROVIDER=http`
  - `VOICE_AI_URL=http://taskmaker:8000/api/v1/tasks/generate`
  - `VOICE_AI_TOKEN=<کلید شما>`
- [ ] تست مشترک: ضبط ویس در UI Remo → پر شدن فرم تسک

---

## ۹) کارهایی که سمت Remo انجام شده (نیازی به تکرار شما نیست)

- کلاینت HTTP/SSE در بک‌اند (`VOICE_AI_PROVIDER=http`)
- UI ویس‌به‌تسک و پر کردن فرم
- عضویت backend در شبکه Docker خارجی `remo-ai`
- ساخت خودکار شبکه در دیپلوی سرور در صورت نبود
- قالب env / CI برای `VOICE_AI_*`
- تا وقتی شما آماده نیستید، Remo روی `mock` / `disabled` می‌ماند تا UI نشکند

بعد از پاس شدن چک‌لیست بالا، یک پیام کوتاه با **تگ image + تأیید health روی remo-ai + کلید محیط develop** کافی است تا Remo پرچم را روی `http` بگذارد.
