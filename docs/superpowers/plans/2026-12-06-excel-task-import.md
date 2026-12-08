# Excel Task Import + Editable Task Grid Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upload an `.xlsx` of tasks → get editable private drafts in an inline-editable task grid → save all edits at once → publish ticked drafts to Jira (with Epic Link).

**Architecture:** Backend parses the workbook with `openpyxl` in a pure module (`tasks/excel.py`), the service turns parsed rows into drafts flagged `import_source="excel"`, and `missing_fields` (computed on read) both paints the grid and blocks publish. Bulk endpoints loop over the existing single-task service methods. Frontend adds a reusable `FileDropzone`, an import dialog, and turns `TaskTable` into a grid with a dirty map, a save bar and a selection bar.

**Tech Stack:** FastAPI, SQLModel, Alembic, PostgreSQL, openpyxl, pytest (async); Next.js 15, React 19, TanStack Query 5, Tailwind.

**Spec:** `docs/superpowers/specs/2026-12-06-excel-task-import-design.md`

## Global Constraints

- Required import columns: `summary`, `description`, `assignee`, `epic`, `estimate`, `due_date`. Optional: `priority`, `type`, `labels`, `parent`, `repo`, `reproduction_steps`.
- Header aliases: `task summary`/`title`→summary; `epic key`/`epic link`→epic; `due`/`due date`→due_date; `task type`→type; `parent key`→parent; `repo name`→repo; `repro`→reproduction_steps. Matching is case-insensitive, spaces/underscores/hyphens ignored.
- `.xlsx` only, ≤ 5 MB, ≤ 500 data rows; first sheet only; row 1 = headers.
- Epic key regex: `^[A-Z][A-Z0-9]+-\d+$` (uppercase input first).
- Estimate parsing reuses `jira_estimate_to_minutes` (8h day, 5d week); a bare number = minutes.
- Empty `summary` → row skipped. Every other problem → draft still created, field listed in `missing_fields`.
- `missing_fields` only for drafts with `import_source == "excel"`; urgent drafts skip `epic|estimate|due_date`; child drafts (`parent_task_id` set) skip `epic`.
- Publish of an excel draft with non-empty `missing_fields` → 422. TaskSheet drafts unchanged (sprint validator still applies to `TaskCreate`).
- Parent: only an existing **non-draft** task matched by `local_key` or `jira_issue_key`; otherwise dropped + warning.
- Epic Link is never sent for child tasks and never in `_minimal_create_fields`.
- Drafts stay drafts after bulk save. No Jira traffic before explicit publish.
- All UI strings via `useT` in every locale in `frontend/src/utils/translations.ts`.
- Backend tests: `docker compose exec backend pytest -v` (or `cd backend && pytest -v`).

## Review Focus

1. **Route shadowing:** `PATCH /tasks/bulk` and `POST /tasks/bulk/publish` collide with `/tasks/{task_id}` and `/tasks/{task_id}/publish` (UUID parse → 422). Expect them to work → register bulk routes before the `{task_id}` routes. Test in Task 4.
2. **Blank and formatted-but-empty rows** at the bottom of real Excel files. Expect them ignored, not skipped-with-error and not counted toward 500. Test in Task 2.
3. **Cell types:** estimate typed as number `90` (openpyxl gives `int`/`float 90.0`), due date as a real date cell (`datetime`), Persian text in summary/description. Expect all to parse. Test in Task 2.
4. **Not really an xlsx** (a `.csv` renamed, a corrupt file, missing required headers). Expect 422 with a clear message, never 500. Test in Task 3.
5. **Unsaved grid edits vs. background refetch:** the tasks query refetches every 30s/3s. Expect dirty cells to keep the user's value after a refetch. Pinned in Task 7 (dirty map keyed by task id, separate from server data).

---

### Task 1: Epic + import marker in the data model

**Files:**
- Create: `backend/alembic/versions/016_task_epic_import.py`
- Modify: `backend/app/modules/tasks/model.py` (Task), `backend/app/modules/jira/model.py` (JiraConnection), `backend/app/modules/tasks/schema.py` (TaskCreate, TaskUpdate, TaskRead), `backend/app/modules/tasks/service.py` (`_create_one`, `update_task`, `_present_many`), `backend/requirements.txt`
- Test: `backend/tests/test_task_import.py` (new file, shared by Tasks 1–4)

**Interfaces:**
- Produces: `Task.epic_key: str | None` (String 64), `Task.import_source: str | None` (String 16), `JiraConnection.epic_link_field_id: str | None` (String 64); `TaskCreate.epic_key`, `TaskUpdate.epic_key`, `TaskRead.epic_key: str | None`, `TaskRead.import_source: str | None`, `TaskRead.missing_fields: list[str] = []` (filled in Task 3); `normalize_epic_key(value: str | None) -> str | None` in `schema.py` (strip, upper, empty→None, regex fail → `ValueError("Invalid epic key")`).

- [ ] **Step 1: Write failing tests** in `test_task_import.py`
  - `test_epic_key_roundtrip`: create sprint task with `"epic_key": " proj-5 "` → 201, `epic_key == "PROJ-5"`; PATCH `{"epic_key": "PROJ-9"}` → `epic_key == "PROJ-9"`.
  - `test_epic_key_rejected`: create with `"epic_key": "not an epic"` → 422.
- [ ] **Step 2:** Run `pytest tests/test_task_import.py -v` → FAIL (unknown field / no `epic_key` in response).
- [ ] **Step 3:** Migration `016` (down_revision = `015`'s revision id) adding the three nullable columns; model fields; schema fields + `normalize_epic_key` as `field_validator` on both TaskCreate and TaskUpdate; `_create_one` sets `epic_key`; `update_task` applies `epic_key` and logs change like other fields; `_present_many` passes `epic_key`, `import_source`. Add `openpyxl==3.1.5` to `requirements.txt` and rebuild the backend image.
- [ ] **Step 4:** Run tests → PASS; run full `pytest -v` → no regressions.
- [ ] **Step 5:** Commit `feat(tasks): epic key and import marker on tasks`.

### Task 2: Pure Excel parser and template builder

**Files:**
- Create: `backend/app/modules/tasks/excel.py`
- Test: `backend/tests/test_task_excel.py`

**Interfaces:**
- Produces:
  ```python
  REQUIRED = ("summary", "description", "assignee", "epic", "estimate", "due_date")
  OPTIONAL = ("priority", "type", "labels", "parent", "repo", "reproduction_steps")

  class ExcelFormatError(ValueError): ...   # message is user-facing

  @dataclass
  class ParsedRow:
      row: int                       # 1-based Excel row number
      summary: str | None
      description: str | None
      assignees: list[str]           # split on "," / "،", stripped, empty dropped
      epic_key: str | None           # normalized; None if empty or invalid
      estimate_minutes: int | None
      due_date: date | None
      priority: str | None           # remo value or None
      task_type: str | None          # "sprint" | "urgent" | None
      labels: list[str]
      parent_key: str | None
      repo_name: str | None
      reproduction_steps: str | None
      problems: dict[str, str]       # field -> message, for unparsable values

  def parse_workbook(data: bytes, max_rows: int = 500) -> list[ParsedRow]
  def build_template() -> bytes
  ```
- `parse_workbook` raises `ExcelFormatError` for: not a readable xlsx (catch openpyxl/zipfile errors), missing required headers (message lists them), more than `max_rows` non-empty data rows.

- [ ] **Step 1: Write failing tests** (build input workbooks with openpyxl in a helper `_xlsx(headers, rows) -> bytes`):
  - `test_headers_aliases_and_case`: headers `["Task Summary","DESCRIPTION","Assignee","Epic Link","Estimate","Due Date","Task-Type"]` parse; `rows[0].task_type == "urgent"` for value `"Urgent"`.
  - `test_values_parse`: estimate `"2h 30m"`→150, `"1d"`→480, `90`→90, `90.0`→90; due `datetime(2026,12,20)`→`date(2026,12,20)`, `"2026-12-20"`→same; epic `" proj-5 "`→`"PROJ-5"`; assignees `"ali, sara،reza"`→`["ali","sara","reza"]`; priority `"High"`→`"high"`; summary `"رفع باگ ورود"` kept as-is.
  - `test_bad_values_become_problems`: estimate `"soon"` → `estimate_minutes is None` and `"estimate" in problems`; epic `"abc"` → `epic_key is None`, `"epic" in problems`; due `"next week"` → `"due_date" in problems`.
  - `test_blank_rows_ignored`: 2 data rows + 5 rows of `None`/`""` cells → `len(rows) == 2`; and 500 real rows + 10 blank rows does not raise.
  - `test_errors`: missing `epic` header → `ExcelFormatError` with `"epic"` in message; `b"a,b\n1,2"` → `ExcelFormatError`; 501 rows → `ExcelFormatError`.
  - `test_template_roundtrip`: `parse_workbook(build_template())` returns exactly 1 row with no problems; template has sheets `["Tasks","Guide"]`.
- [ ] **Step 2:** Run `pytest tests/test_task_excel.py -v` → FAIL (module missing).
- [ ] **Step 3:** Implement with `openpyxl.load_workbook(BytesIO(data), read_only=True, data_only=True)`; header key = `re.sub(r"[\s_\-]", "", text.lower())` looked up in an alias table. Rows whose every mapped cell is empty are ignored. Priority accepts remo values and Jira names via `jira_priority_to_remo` only when the lowercased value is a known name (unknown → problem). `build_template` writes headers in REQUIRED+OPTIONAL order, one example row, and a `Guide` sheet (column, required yes/no, allowed values/format).
- [ ] **Step 4:** Run tests → PASS.
- [ ] **Step 5:** Commit `feat(tasks): excel parser and template`.

### Task 3: Import endpoint, `missing_fields`, publish gate

**Files:**
- Modify: `backend/app/modules/tasks/service.py`, `backend/app/modules/tasks/router.py`, `backend/app/modules/tasks/schema.py`
- Test: `backend/tests/test_task_import.py`

**Interfaces:**
- Consumes: `parse_workbook`, `build_template`, `ExcelFormatError`, `ParsedRow` (Task 2).
- Produces:
  - Schemas: `ImportSkipped(row: int, reason: str)`, `ImportWarning(row: int, field: str, message: str)`, `ImportResult(created: list[TaskRead], skipped: list[ImportSkipped], warnings: list[ImportWarning])`.
  - `TaskService.import_excel(data: bytes, actor_id, actor_role) -> ImportResult`
  - `TaskService._missing_fields(task: Task, assignee_count: int) -> list[str]` (rules from Global Constraints; order `title, description, assignee, epic, estimate, due_date`).
  - Routes: `GET /api/v1/tasks/import/template` → `.xlsx` (`Content-Disposition: attachment; filename="remo-task-template.xlsx"`); `POST /api/v1/tasks/import` (multipart `file`) → `ImportResult`, 201.

- [ ] **Step 1: Write failing tests:**
  - `test_import_creates_excel_drafts`: supervisor imports 3 rows (one full, one with assignee `"ghost"`, one with empty summary) → `len(created) == 2`, `skipped == [{"row": 4, "reason": ...}]`; all created `is_draft`, `import_source == "excel"`, `jira_sync_status == "draft"`; full row `missing_fields == []`; ghost row `assignees == []`, `unmapped_assignee == "ghost"`, `"assignee" in missing_fields`.
  - `test_import_assignee_lookup`: assignee by username, by `JiraUserMap.jira_username`, by exact full name all resolve; `"a, b"` with two valid users → 2 tasks; valid + unknown → 2 tasks, one flagged.
  - `test_member_import_only_self`: MEMBER row naming another user → draft created, `"assignee" in missing_fields`.
  - `test_import_parent_rules`: parent = published task's `local_key` → `parent_task_id` set and `"epic"` not in its `missing_fields` even without epic; parent = a draft key → warning with field `"parent"`, no parent set; labels `"bug, nosuchlabel"` with an existing `bug` label → task has `bug`, warning with field `"labels"` names `nosuchlabel`.
  - `test_import_rejects_bad_files`: `.csv` bytes → 422; missing headers → 422 whose `detail` names the header; file > 5 MB → 413 or 422.
  - `test_publish_blocked_for_incomplete_excel_draft`: publish flagged draft → 422 with `missing_fields` in detail; after PATCH fills the fields → publish 200. A TaskSheet draft without description/epic still publishes (200).
  - `test_template_download`: 200, content-type `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. `import_excel` builds `Task` rows via `_create_one` with `draft=True` but **without** going through the `TaskCreate` sprint validator (use `TaskCreate.model_construct(...)` or an internal kwargs path — keep `_create_one` the single place that builds a Task), sets `import_source="excel"`, `unmapped_assignee` for failed names, resolves labels by title in the org, parent per rules; one commit for the whole file. Parse problems → `ImportWarning`. Map `ExcelFormatError` → 422. `_present_many` fills `missing_fields`. `publish` raises `HTTPException(422, detail={"message": "Missing required fields", "missing_fields": [...]})` for excel drafts with missing fields. Router: read upload with a 5 MB cap.
- [ ] **Step 4:** Run tests → PASS; full suite → PASS.
- [ ] **Step 5:** Commit `feat(tasks): import tasks from excel as drafts`.

### Task 4: Bulk save, publish, discard

**Files:**
- Modify: `backend/app/modules/tasks/schema.py`, `service.py`, `router.py`
- Test: `backend/tests/test_task_import.py`

**Interfaces:**
- Produces:
  - `BulkUpdateItem(TaskUpdate)` with `id: uuid.UUID`; `BulkUpdateRequest(items: list[BulkUpdateItem])` (max 500).
  - `BulkIdsRequest(ids: list[uuid.UUID])` (max 500).
  - `BulkError(id: uuid.UUID, message: str, missing_fields: list[str] = [])`.
  - `BulkUpdateResult(updated: list[TaskRead], errors: list[BulkError])`, `BulkPublishResult(published: list[TaskRead], errors: list[BulkError])`, `BulkDiscardResult(discarded: list[uuid.UUID], errors: list[BulkError])`.
  - `TaskService.update_task(..., clear: frozenset[str] = frozenset())` — fields in `clear` are set to `None` (allowed: `description, epic_key, estimate_minutes, due_date, repo_name, reproduction_steps`).
  - `TaskService.bulk_update / bulk_publish / bulk_discard`; routes `PATCH /tasks/bulk`, `POST /tasks/bulk/publish`, `POST /tasks/bulk/discard` — **declared above every `/tasks/{task_id}` route in `router.py`**.
- `clear` for a bulk item = `{f for f in item.model_fields_set if getattr(item, f) is None and f in CLEARABLE}`.
- Per-item: catch `HTTPException` → `BulkError(message=detail or detail["message"], missing_fields=detail.get("missing_fields", []))`; roll back the session for that item only (each service call commits on its own).
- `bulk_discard` only accepts drafts (non-draft → error "Not a draft"); uses `cancel`.

- [ ] **Step 1: Write failing tests:**
  - `test_bulk_update_routes_not_shadowed`: `PATCH /api/v1/tasks/bulk` and `POST /api/v1/tasks/bulk/publish` with valid bodies don't return 422 for path parsing.
  - `test_bulk_update_mixed`: two own drafts + one foreign task id → `len(updated) == 2`, one error; drafts still `is_draft`.
  - `test_bulk_update_clears_field`: `{"id": x, "epic_key": null}` → `epic_key is None`; `{"id": x, "title": "New"}` leaves `epic_key` untouched.
  - `test_bulk_publish_mixed`: one complete excel draft + one incomplete → one published (`jira_sync_status` not `"draft"`), one error carrying `missing_fields`.
  - `test_bulk_discard`: draft → in `discarded`; published task → error.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement as specified.
- [ ] **Step 4:** Run tests → PASS; full suite → PASS.
- [ ] **Step 5:** Commit `feat(tasks): bulk save, publish and discard`.

### Task 5: Epic Link sync with Jira

**Files:**
- Modify: `backend/app/modules/jira/client.py`, `backend/app/modules/jira/sync.py`, `backend/app/modules/jira/mapper.py`, `backend/app/modules/jira/service.py` (connection save)
- Test: `backend/tests/test_jira.py`

**Interfaces:**
- Produces: `JiraClient.fields() -> list[dict]` (`GET /rest/api/2/field`); `find_epic_link_field(fields: list[dict]) -> str | None` in `mapper.py` (match `schema.custom == "com.pyxis.greenhopper.jira:gh-epic-link"` first, then `name.lower() == "epic link"`); `async def ensure_epic_field(session, conn, client) -> str | None` in `sync.py` (returns cached `conn.epic_link_field_id` or discovers + stores it; swallows `JiraError` → None); `task_fingerprint(..., epic_key: str | None = None)`.

- [ ] **Step 1: Write failing tests:**
  - `test_find_epic_link_field`: list with `{"id":"customfield_10008","name":"Epic Link","schema":{"custom":"com.pyxis.greenhopper.jira:gh-epic-link"}}` → `"customfield_10008"`; no match → None.
  - `test_push_sends_epic_link`: extend `_FakeJira` to answer `GET .../field`; push a task with `epic_key="RWMS-1"` → create payload has `fields["customfield_10008"] == "RWMS-1"`; child task (parent set) → key absent; field list without Epic Link → payload has no epic, task has event `epic_skipped`.
  - `test_pull_reads_epic`: `apply_issue` with `fields["customfield_10008"] = "RWMS-2"` and `conn.epic_link_field_id` set → `task.epic_key == "RWMS-2"`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. `_fields` gets the field id from `ensure_epic_field` (called in the push path where the client is open, passed into `_fields` as a new `epic_field_id: str | None` param). Add `epic` to fingerprint inputs on both sides (`_fingerprint`, `_incoming_fingerprint`). Call discovery on connection save in `jira/service.py` too (best effort).
- [ ] **Step 4:** Run `pytest tests/test_jira.py -v` and full suite → PASS.
- [ ] **Step 5:** Commit `feat(jira): sync epic link`.

### Task 6: Frontend — types, service, FileDropzone, import dialog

**Files:**
- Create: `frontend/src/components/ui/FileDropzone.tsx`, `frontend/src/components/tasks/TaskImportDialog.tsx`
- Modify: `frontend/src/types/index.ts` (or wherever `TaskItem` lives), `frontend/src/services/tasks.service.ts`, `frontend/src/components/tasks/TaskToolbar.tsx`, `frontend/src/app/tasks/page.tsx`, `frontend/src/utils/translations.ts`

**Interfaces:**
- Produces:
  - `TaskItem` gains `epic_key: string | null`, `import_source: string | null`, `missing_fields: string[]`; `TaskWriteBody` gains `epic_key?: string | null`.
  - Types `ImportResult`, `BulkError`, `BulkUpdateItem = { id: string } & Partial<TaskWriteBody>`, `BulkUpdateResult`, `BulkPublishResult`, `BulkDiscardResult` mirroring Task 3/4 schemas.
  - `tasksService.importExcel(file: File)` (FormData, `file`), `downloadTemplate()` (`responseType: 'blob'`, then save as `remo-task-template.xlsx`), `bulkUpdate(items)`, `bulkPublish(ids)`, `bulkDiscard(ids)`.
  - `<FileDropzone accept=".xlsx" maxSizeMb={5} onFile={(f: File) => void} disabled? hint? />` — `role="button"`, `tabIndex=0`, Enter/Space opens picker, drag-over style, inline error for wrong extension/size (file not passed on).
  - `<TaskImportDialog open onClose onImported={(ids: string[]) => void} />` — dropzone + template link; after upload shows created count, skipped rows and warnings; "Show drafts" button calls `onImported`.
  - Tasks page: toolbar **Import Excel** button opens dialog; `onImported` sets `filters.drafts = true` and stores `highlightIds` passed to `TaskTable` (Task 7).

- [ ] **Step 1:** Implement types, service, `FileDropzone`, dialog, toolbar button, translations.
- [ ] **Step 2:** Run `cd frontend && npm run lint && npm run build` → both succeed with no type errors.
- [ ] **Step 3:** Manual check in the browser: drag the template file in → report shows 1 created; drop a `.txt` → inline error, no request sent.
- [ ] **Step 4:** Commit `feat(tasks-ui): excel import dialog and file dropzone`.

### Task 7: Frontend — editable grid, save bar, selection + bulk actions

**Files:**
- Create: `frontend/src/components/tasks/grid/EditableCell.tsx`, `frontend/src/components/tasks/grid/useTaskGridEdits.ts`, `frontend/src/components/tasks/grid/GridActionBars.tsx`
- Modify: `frontend/src/components/tasks/TaskTable.tsx`, `frontend/src/app/tasks/page.tsx`, `frontend/src/components/tasks/taskUi.ts` (add `parseEstimate(text: string): number | null`), `frontend/src/utils/translations.ts`

**Interfaces:**
- Consumes: Task 6 service/types; `/tasks/assignable-users` for the assignee select; label list query already used by the toolbar.
- Produces:
  - `useTaskGridEdits()` → `{ edits: Record<string, Partial<TaskWriteBody>>, setCell(taskId, field, value), valueOf(task, field), isDirty(taskId, field), dirtyCount, clear(taskIds?: string[]), toItems(taskIds?: string[]): BulkUpdateItem[] }`. Edits live in this hook's state keyed by task id, never merged into query data — a refetch can't overwrite them (Review Focus 5). Setting a cell back to the server value removes the edit. Emptying a clearable cell sends `null`.
  - `TaskTable` props: `tasks`, `onApprove?`, `edits` (the hook object), `selected: Set<string>`, `onToggle(id)`, `onToggleAll(ids)`, `highlightIds?: Set<string>`, `rowErrors: Record<string, string>`.
  - Columns per spec: ☐, key, summary, description, assignee, epic, estimate, due, priority, type, labels, status, Jira sync, actions. Editable only when `task.can_edit`; status/sync read-only.
  - Cell styling: dirty → amber background; field in `task.missing_fields` (map `title`→summary column) and not fixed by a dirty value → red outline; both → amber + red outline.
  - `GridActionBars`: save bar when `dirtyCount > 0` ("N changes · Save · Discard changes"); selection bar when `selected.size > 0` (Publish to Jira · Discard drafts (confirm) · Clear selection).
  - Save → `bulkUpdate(toItems())`; successful ids cleared from edits; errors into `rowErrors`; invalidate `['tasks']`.
  - Publish → save edits of selected rows first; ids whose save failed are dropped from the publish; then `bulkPublish`; errors into `rowErrors` (show `missing_fields`).
  - `beforeunload` listener while `dirtyCount > 0`.

- [ ] **Step 1:** Add `parseEstimate` (`"2h 30m"`→150, `"1d"`→480, `"90"`→90, junk→null) and implement the hook, cell, bars, table, page wiring, translations.
- [ ] **Step 2:** Run `npm run lint && npm run build` → success.
- [ ] **Step 3:** Manual browser check (`run` skill / preview): import template → edit summary + estimate on two rows → cells amber → wait 35 s (refetch) → values still there → Save → amber gone, values persisted, rows still drafts. Clear the epic of a flagged row → red outline. Tick 2 rows → Publish → incomplete one shows its missing fields, complete one leaves draft state.
- [ ] **Step 4:** Commit `feat(tasks-ui): editable task grid with bulk actions`.

### Task 8: Final verification

- [ ] **Step 1:** `docker compose exec backend alembic upgrade head` on a fresh DB → succeeds; `alembic downgrade -1` then `upgrade head` → succeeds.
- [ ] **Step 2:** `docker compose exec backend pytest -v` → all pass.
- [ ] **Step 3:** `cd frontend && npm run lint && npm run build` → success.
- [ ] **Step 4:** End-to-end in the browser with a real 20-row sheet including Persian text, a blank trailing area, one bad estimate and one unknown assignee; confirm report, red cells, fix, save, publish with Jira connected (or `not_configured` status without Jira).
