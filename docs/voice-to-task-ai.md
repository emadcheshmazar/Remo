# قرارداد تحویل: ورودی چندرسانه‌ای → JSON تسک Remo

این سند فقط مشخص می‌کند **چه ورودی‌هایی به سرویس AI داده می‌شود** و **چه JSONی باید برگردانده شود**.  
روش STT، OCR، مدل، پرامپت و معماری داخلی با تیم AI است و اینجا آموزش داده نمی‌شود.

---

## 1) ورودی‌هایی که ما می‌دهیم

حداقل یکی از این‌ها (گاهی ترکیبی):

| نوع                | توضیح                                                 | فراوانی |
| ------------------ | ----------------------------------------------------- | ------- |
| **صوت**            | فایل ویس کاربر (مثلاً `webm` / `ogg` / `m4a` / `wav`) | اصلی    |
| **تصویر دست‌نویس** | عکس برگه / وایت‌بورد / نوت دست‌نویس                   | کمتر    |

همراه هر درخواست، context ثابت اپ هم می‌آید:

```json
{
  "reference_date": "2026-11-20",
  "timezone": "Asia/Tehran",
  "locale": "fa",
  "actor_role": "SUPERVISOR",
  "known_assignees": ["علی محمدی", "سارا احمدی", "رضا کریمی"],
  "known_labels": ["bug", "frontend", "backend", "hotfix"],
  "known_repos": ["org/checkout-service", "org/auth-api"]
}
```

- `reference_date` / `timezone`: مبنا برای تبدیل تاریخ‌های نسبی به `YYYY-MM-DD`
- لیست‌های `known_*`: برای نرمال‌کردن نام‌ها در hint؛ **UUID برنگردان**

---

## 2) خروجی‌ای که باید تحویل بگیری

فقط یک JSON با schema زیر. بدون متن اضافه دور JSON.

```ts
type TaskPriority = "highest" | "high" | "medium" | "low" | "lowest";
type TaskType = "sprint" | "urgent";
type TaskRecurrence = "none" | "daily" | "weekly" | "monthly";

interface MediaTaskDraft {
  schema_version: "1.0";

  /** متن استخراج‌شده از صوت و/یا دست‌نویس (برای audit در اپ) */
  transcript: string;

  /** ۰ تا ۱ */
  confidence: number;

  task: {
    /** اجباری در خروجی نهایی */
    title: string;

    description?: string | null;
    task_type?: TaskType | null;
    priority?: TaskPriority | null;
    estimate_minutes?: number | null; // عدد صحیح دقیقه، >= 1 در صورت پر بودن
    due_date?: string | null; // فقط YYYY-MM-DD
    reproduction_steps?: string | null;
    screenshot_url?: string | null;
    repo_name?: string | null;
    recurrence?: TaskRecurrence | null;
    recurrence_until?: string | null; // YYYY-MM-DD
    auto_approve?: boolean | null;
  };

  /** فقط متن؛ هرگز UUID نده */
  hints: {
    assignees?: string[]; // مثال: ["علی", "me"]
    labels?: string[]; // مثال: ["bug", "frontend"]
    parent?: string | null; // مثال: "REMO-12" یا عنوان تسک
  };

  /**
   * اگر task_type اسپرینت است (یا مشخص نشده و اسپرینت فرض شود)
   * و estimate_minutes یا due_date نباشد → اینجا اعلام کن
   */
  missing_required: string[];

  /** ابهام‌هایی که UI باید از کاربر بپرسد */
  ambiguities?: string[];
}
```

### وضعیت فیلدها نسبت به API ساخت تسک Remo

| فیلد در `task` / `hints`          | در create تسک             | یادداشت                               |
| --------------------------------- | ------------------------- | ------------------------------------- |
| `title`                           | **اجباری**                | همیشه پر شود                          |
| `estimate_minutes`                | اجباری اگر sprint         | در غیر این صورت در `missing_required` |
| `due_date`                        | اجباری اگر sprint         | در غیر این صورت در `missing_required` |
| `task_type`                       | اختیاری (default: sprint) | `urgent` فقط وقتی صریح/واضح است       |
| `priority`                        | اختیاری                   | یکی از enum بالا                      |
| `description`                     | اختیاری                   |                                       |
| `reproduction_steps`              | اختیاری                   |                                       |
| `screenshot_url`                  | اختیاری                   | فقط URL کامل                          |
| `repo_name`                       | اختیاری                   |                                       |
| `recurrence` / `recurrence_until` | اختیاری                   | Remo-only                             |
| `auto_approve`                    | اختیاری                   |                                       |
| `hints.assignees`                 | → بعداً `assignee_ids`    | فقط نام                               |
| `hints.labels`                    | → بعداً `label_ids`       | فقط عنوان                             |
| `hints.parent`                    | → بعداً `parent_task_id`  | کلید یا عنوان                         |

کار resolve به UUID و `POST /api/v1/tasks` با اپ/بک‌اند است؛ جزو تحویل AI نیست.

---

## 3) محدودیت‌های خروجی (قرارداد)

1. JSON معتبر و مطابق `schema_version: "1.0"`.
2. هیچ `*_id` و هیچ UUID ساختگی.
3. تاریخ فقط میلادی `YYYY-MM-DD`.
4. زمان فقط `estimate_minutes` (دقیقه).
5. مقدار نامشخص → `null` یا حذف؛ حدس بی‌پایه نزن.
6. فایل ورودی (ویس/عکس) را در JSON برنگردان؛ اپ خودش بعداً ویس را به‌عنوان attachment می‌فرستد.
7. چند نفر در ویس/دست‌نویس → چند آیتم در `hints.assignees` (اپ چند تسک می‌سازد).

---

## 4) نمونه‌های خروجی مورد انتظار

تاریخ مرجع نمونه‌ها: `2026-11-20`.

### نمونه A — صوت اسپرینت کامل

ورودی: ویس  
محتوا (پس از استخراج متن):  
«تسک درست کردن تایم‌اوت لاگین، دو ساعت، تا سه‌شنبه، بده به علی، اولویت بالا.»

```json
{
  "schema_version": "1.0",
  "transcript": "تسک درست کردن تایم‌اوت لاگین، دو ساعت، تا سه‌شنبه، بده به علی، اولویت بالا.",
  "confidence": 0.92,
  "task": {
    "title": "درست کردن تایم‌اوت لاگین",
    "description": null,
    "task_type": "sprint",
    "priority": "high",
    "estimate_minutes": 120,
    "due_date": "2026-11-24",
    "reproduction_steps": null,
    "screenshot_url": null,
    "repo_name": null,
    "recurrence": "none",
    "recurrence_until": null,
    "auto_approve": null
  },
  "hints": {
    "assignees": ["علی"],
    "labels": [],
    "parent": null
  },
  "missing_required": [],
  "ambiguities": []
}
```

### نمونه B — صوت فوری

ورودی: ویس  
«هات پروداکشن: API پرداخت ۵۰۰. سارا. ریپو checkout-service.»

```json
{
  "schema_version": "1.0",
  "transcript": "هات پروداکشن: API پرداخت ۵۰۰. سارا. ریپو checkout-service.",
  "confidence": 0.9,
  "task": {
    "title": "API پرداخت در پروداکشن ۵۰۰ برمی‌گرداند",
    "description": "خطا در محیط production روی API پرداخت.",
    "task_type": "urgent",
    "priority": "highest",
    "estimate_minutes": null,
    "due_date": null,
    "reproduction_steps": null,
    "screenshot_url": null,
    "repo_name": "org/checkout-service",
    "recurrence": "none",
    "recurrence_until": null,
    "auto_approve": null
  },
  "hints": {
    "assignees": ["سارا"],
    "labels": ["hotfix"],
    "parent": null
  },
  "missing_required": [],
  "ambiguities": []
}
```

### نمونه C — صوت باگ + مراحل + URL

ورودی: ویس  
«باگ فرانت سافاری بعد پرداخت کرش می‌کنه. مراحل: ۱ سبد ۲ اپل‌پی ۳ برگشت. اسکرین https://cdn.example.com/a.png. نود دقیقه، فردا، لیبل bug و frontend، رضا.»

```json
{
  "schema_version": "1.0",
  "transcript": "باگ فرانت سافاری بعد پرداخت کرش می‌کنه. مراحل: ۱ سبد ۲ اپل‌پی ۳ برگشت. اسکرین https://cdn.example.com/a.png. نود دقیقه، فردا، لیبل bug و frontend، رضا.",
  "confidence": 0.94,
  "task": {
    "title": "کرش چک‌اوت در Safari بعد از پرداخت",
    "description": "بعد از بازگشت از درگاه، صفحه چک‌اوت در Safari کرش می‌کند.",
    "task_type": "sprint",
    "priority": "high",
    "estimate_minutes": 90,
    "due_date": "2026-11-21",
    "reproduction_steps": "1) سبد را باز کن\n2) Apple Pay را بزن\n3) به سایت برگرد",
    "screenshot_url": "https://cdn.example.com/a.png",
    "repo_name": null,
    "recurrence": "none",
    "recurrence_until": null,
    "auto_approve": null
  },
  "hints": {
    "assignees": ["رضا"],
    "labels": ["bug", "frontend"],
    "parent": null
  },
  "missing_required": [],
  "ambiguities": []
}
```

### نمونه D — صوت چند نفر + auto_approve

ورودی: ویس  
«برای علی و سارا: تست e2e لاگین. هر کدام سه ساعت. تا یکشنبه. مستقیم تأیید شود.»

```json
{
  "schema_version": "1.0",
  "transcript": "برای علی و سارا: تست e2e لاگین. هر کدام سه ساعت. تا یکشنبه. مستقیم تأیید شود.",
  "confidence": 0.88,
  "task": {
    "title": "نوشتن تست e2e لاگین",
    "description": null,
    "task_type": "sprint",
    "priority": "medium",
    "estimate_minutes": 180,
    "due_date": "2026-11-22",
    "reproduction_steps": null,
    "screenshot_url": null,
    "repo_name": null,
    "recurrence": "none",
    "recurrence_until": null,
    "auto_approve": true
  },
  "hints": {
    "assignees": ["علی", "سارا"],
    "labels": [],
    "parent": null
  },
  "missing_required": [],
  "ambiguities": []
}
```

### نمونه E — صوت ناقص (باید missing اعلام شود)

ورودی: ویس  
«یه چیزی برای بهبود داشبورد بذار.»

```json
{
  "schema_version": "1.0",
  "transcript": "یه چیزی برای بهبود داشبورد بذار.",
  "confidence": 0.55,
  "task": {
    "title": "بهبود داشبورد",
    "description": null,
    "task_type": "sprint",
    "priority": null,
    "estimate_minutes": null,
    "due_date": null,
    "reproduction_steps": null,
    "screenshot_url": null,
    "repo_name": null,
    "recurrence": "none",
    "recurrence_until": null,
    "auto_approve": null
  },
  "hints": {
    "assignees": [],
    "labels": [],
    "parent": null
  },
  "missing_required": ["estimate_minutes", "due_date"],
  "ambiguities": ["title/scope vague", "no assignee"]
}
```

### نمونه F — تصویر دست‌نویس

ورودی: عکس برگه با متن تقریبی:  
«ساب‌تسک REMO-12 / گزارش هفتگی اسپرینت / هر هفته تا آخر آذر / اولویت کم / برای خودم»

```json
{
  "schema_version": "1.0",
  "transcript": "ساب‌تسک REMO-12 / گزارش هفتگی اسپرینت / هر هفته تا آخر آذر / اولویت کم / برای خودم",
  "confidence": 0.78,
  "task": {
    "title": "گزارش هفتگی وضعیت اسپرینت",
    "description": null,
    "task_type": "sprint",
    "priority": "low",
    "estimate_minutes": null,
    "due_date": null,
    "reproduction_steps": null,
    "screenshot_url": null,
    "repo_name": null,
    "recurrence": "weekly",
    "recurrence_until": "2026-12-21",
    "auto_approve": null
  },
  "hints": {
    "assignees": ["me"],
    "labels": [],
    "parent": "REMO-12"
  },
  "missing_required": ["estimate_minutes", "due_date"],
  "ambiguities": ["recurrence_until from 'آخر آذر' — confirm"]
}
```

### نمونه G — انگلیسی (صوت)

ورودی: ویس  
"Sprint task: migrate Redis cache keys. One day. Due next Wednesday. Reza. Label backend."

```json
{
  "schema_version": "1.0",
  "transcript": "Sprint task: migrate Redis cache keys. One day. Due next Wednesday. Reza. Label backend.",
  "confidence": 0.91,
  "task": {
    "title": "Migrate Redis cache keys",
    "description": null,
    "task_type": "sprint",
    "priority": "medium",
    "estimate_minutes": 480,
    "due_date": "2026-11-25",
    "reproduction_steps": null,
    "screenshot_url": null,
    "repo_name": null,
    "recurrence": "none",
    "recurrence_until": null,
    "auto_approve": null
  },
  "hints": {
    "assignees": ["Reza"],
    "labels": ["backend"],
    "parent": null
  },
  "missing_required": [],
  "ambiguities": ["one day = 480 minutes (8h day)"]
}
```

---

## 5) معیار قبول تحویل

- [ ] برای ورودی صوت و تصویر دست‌نویس، همان schema برمی‌گردد
- [ ] JSON همیشه parse می‌شود و `schema_version` برابر `1.0` است
- [ ] `title` خالی نیست
- [ ] هیچ UUID در خروجی نیست
- [ ] `due_date` / `recurrence_until` در صورت وجود، `YYYY-MM-DD` هستند
- [ ] sprint بدون estimate یا due → در `missing_required` آمده
- [ ] urgent می‌تواند بدون estimate/due باشد و `missing_required` خالی بماند
- [ ] نمونه‌های A–G از نظر شکل با این قرارداد هم‌خوان‌اند

---

## 6) ارجاع API نهایی (خارج از scope AI)

بعد از resolve در اپ:

- `POST /api/v1/tasks` با body معادل `TaskCreate` / `TaskWriteBody`
- آپلود فایل ویس: `POST /api/v1/tasks/{id}/attachments`
