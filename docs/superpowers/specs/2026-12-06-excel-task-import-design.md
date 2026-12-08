# Excel task import + editable task grid — design

Date: 2026-12-06 · Branch: `feat/task-drafts` · Status: draft for approval (all open questions answered)

## Intent

Supervisors/managers plan work in Excel. Today every task has to be typed into the
TaskSheet one by one. They want to drop an Excel file into Remo and get the rows as
**private drafts**, fix them **directly in the task table** without opening each task,
save everything in one go, and then publish the selected drafts to Jira.

Success = a 30-row sheet becomes 30 drafts, the user fixes the flagged cells in the
grid, ticks the rows, presses **Publish to Jira**, and they land in Jira with epic,
assignee, estimate and due date set.

## Goals

1. Reusable file input component: drag & drop + browse.
2. Server-side `.xlsx` import that creates draft tasks.
3. New `epic` field on tasks, pushed to (and pulled from) Jira's Epic Link.
4. Task table becomes an editable grid: more columns, inline cell editing, dirty cells
   highlighted, one **Save** that sends all changes together (drafts stay drafts).
5. Row checkboxes + bulk actions on ticked rows: Publish to Jira, Discard drafts.
6. A downloadable template `.xlsx`.

## Non-goals

- Updating existing tasks via Excel (import only creates).
- CSV / `.xls` (old binary format) — `.xlsx` only.
- Creating epics in Jira; the epic must already exist and is referenced by key.
- A separate preview step before drafts are created — the grid of drafts *is* the preview.

## Anti-goals

- A failed row silently disappearing. Every skipped row is reported with row number and reason.
- Anything reaching Jira before the user explicitly publishes.
- Losing unsaved grid edits by navigating away without a warning.

## Excel format (decided with the user)

One sheet (first sheet is read). Row 1 = headers, matched case-insensitively, spaces/underscores ignored, with aliases.

| Column | Aliases | Maps to | Required |
|---|---|---|---|
| `summary` | `task summary`, `title` | `title` (≤255) | **yes** |
| `description` | — | `description` | **yes** |
| `assignee` | — | `task_assignees` | **yes** |
| `epic` | `epic key`, `epic link` | **new** `epic_key` | **yes** |
| `estimate` | — | `estimate_minutes` | **yes** |
| `due_date` | `due`, `due date` | `due_date` | **yes** |
| `priority` | — | `priority` (highest/high/medium/low/lowest; Jira names also accepted) | no, default `medium` |
| `type` | `task type` | `task_type` (sprint/urgent) | no, default `sprint` |
| `labels` | — | existing labels by title, comma-separated | no |
| `parent` | `parent key` | `parent_task_id` via task key (e.g. `REMO-12`) | no |
| `repo` | `repo name` | `repo_name` | no |
| `reproduction_steps` | `repro` | `reproduction_steps` | no |

Value parsing:
- `estimate`: `2h 30m`, `1d`, `90m`, or a bare number = minutes. Reuse `jira_estimate_to_minutes` (8h day, 5d week).
- `due_date`: real Excel date cell, or text `YYYY-MM-DD`.
- `assignee`: one or more, comma-separated. Lookup order: Remo `username` → `JiraUserMap.jira_username` → exact `full_name`. Several people → one task per person (existing "meeting rule"). Must be in the importer's assignable set (`_assert_assignees` rules; a MEMBER may only import tasks for themselves).
- `epic`: Jira issue key, uppercased, must match `[A-Z][A-Z0-9]+-\d+`. Existence in Jira is **not** checked at import (Jira may be unreachable); a bad key surfaces as a sync error on publish.
- `labels` / `parent`: unknown values are dropped and reported as row warnings (not blocking).
- `parent` *(my call)*: must be an existing **published** task, matched by `local_key` or
  `jira_issue_key`. A draft parent (including another row of the same file) or an unknown key
  is dropped with a warning — the existing guard that a draft can't be a parent stays.
- Assignee not resolvable *(my call)*: unknown name, a real user outside the importer's
  assignable set, or (for a MEMBER) anyone but themselves → the draft is still created with
  no assignee, the raw text in `unmapped_assignee`, and `assignee` in `missing_fields`.
  Multi-assignee cell with some bad names → one task per valid person, plus one flagged draft
  per bad name.

### What "required" means

- Row with empty `summary` → **skipped**, reported (nothing to show in the grid).
- Any other required value missing or unparsable → the draft **is still created**, the
  offending field is left empty (assignee: raw text kept in `unmapped_assignee`), and the
  field is listed in the task's `missing_fields`. The grid paints those cells red.
- **Publish is blocked** while `missing_fields` is non-empty. This is the real enforcement.

### Publish rule scope (decided by the user)

The required-field check on publish applies **only to drafts created by the Excel import**
(marked with `import_source = "excel"`). Drafts made in the TaskSheet keep today's
behaviour — e.g. a supervisor can still publish an unassigned inbox draft. Exception kept
from today's urgent template: `type = urgent` does not require `estimate`, `due_date`, `epic`.
Non-draft tasks are untouched by this rule.

## Approaches considered

1. **Server-side parsing (chosen by the user).** Upload `.xlsx` → backend reads it with
   `openpyxl`, creates drafts, returns a report. One place for validation, user lookup,
   estimate parsing; adds one backend dependency.
2. Browser-side parsing (SheetJS) sending JSON rows. Gives a pre-creation preview, but
   splits the parsing/lookup logic across two codebases; rejected since the draft grid
   already serves as the preview.

## Backend design

### Data model (migration `016_task_epic_import.py`)

- `tasks.epic_key: String(64) NULL`.
- `tasks.import_source: String(16) NULL` — `"excel"` for imported tasks; kept after publish
  (harmless), only read while the task is a draft.
- `jira_connections.epic_link_field_id: String(64) NULL` (e.g. `customfield_10008`).
- `requirements.txt`: add `openpyxl`.

### Epic ↔ Jira (Server/DC)

- Discover the Epic Link field id via `GET /rest/api/2/field`, matching `name == "Epic Link"`
  (or `schema.custom == "com.pyxis.greenhopper.jira:gh-epic-link"`). Run on connection
  save and lazily on first push if still null; store in `epic_link_field_id`.
- `_fields()` in `jira/sync.py`: when `task.epic_key` and the field id are known, set
  `fields[field_id] = task.epic_key`. Not part of `_minimal_create_fields` (fallback create
  stays minimal). If the field id can't be found, push without epic and add a task event
  `epic_skipped`.
- Pull/webhook: read the same field back into `epic_key`; include `epic` in `task_fingerprint`.
- Expose `epic_key` on `TaskCreate`, `TaskUpdate`, `TaskRead`.

### Draft validation

`TaskCreate.sprint_requires_estimate_and_due` stays as it is, so TaskSheet drafts behave
exactly as today. The import path builds its drafts without that validator (internal
create helper with `draft=True, import_source="excel"`), and relies on `missing_fields`
+ the publish check instead.

### `missing_fields`

Computed in `_present_many` for drafts with `import_source = "excel"` only (every other task → `[]`): list of `title|description|assignee|epic|estimate|due_date`
that are empty (assignee counts as missing when there are no assignees, even if
`unmapped_assignee` has text). Urgent drafts skip `epic|estimate|due_date`. Child tasks (`parent_task_id` set) skip `epic` — in Jira
Server/DC sub-tasks inherit the epic, so `_fields()` also never sends Epic Link for children *(my call)*.
Non-drafts → `[]`.

### Endpoints

| Method | Path | Body | Result |
|---|---|---|---|
| `GET` | `/tasks/import/template` | — | `.xlsx` file: `Tasks` sheet with headers + 1 example row, `Guide` sheet listing columns, required flag, allowed values |
| `POST` | `/tasks/import` | multipart `file` (`.xlsx`, ≤ 5 MB, ≤ 500 data rows) | `{ created: TaskRead[], skipped: [{row, reason}], warnings: [{row, field, message}] }` |
| `PATCH` | `/tasks/bulk` | `{ items: [{ id, ...TaskUpdate }] }` (≤ 500) | `{ updated: TaskRead[], errors: [{ id, message }] }` |
| `POST` | `/tasks/bulk/publish` | `{ ids: [] }` | `{ published: TaskRead[], errors: [{ id, message, missing_fields? }] }` |
| `POST` | `/tasks/bulk/discard` | `{ ids: [] }` drafts only | `{ discarded: ids, errors: [...] }` |

- Import is all-or-nothing at the file level (bad file / wrong headers → 422 with which
  required headers are missing) but per-row tolerant inside a valid file. All created rows
  commit in one transaction.
- Bulk endpoints are per-item: each item goes through the existing `update_task` /
  `publish` / draft-discard service methods, so permissions, events and Jira push stay
  identical to the single-task path. A failing item doesn't roll back the others.
- Editing a published task through `/tasks/bulk` behaves exactly like today's PATCH
  (pushes an update to Jira). Drafts stay drafts.
- Clearing a cell *(my call)*: `/tasks/bulk` items distinguish "not sent" from "sent as
  null" via pydantic `model_fields_set`, so a grid cell can be emptied (epic, due date,
  estimate, description). The single-task PATCH keeps its current behaviour.

## Frontend design

### `FileDropzone` (`components/ui/FileDropzone.tsx`)

Props: `accept`, `maxSizeMb`, `onFile(file)`, `disabled`, `hint`. Click or Enter/Space
opens the browser picker; drag-over highlights; wrong type/size shows an inline error
before upload. Generic — later usable for attachments.

### Import flow (tasks page)

- Toolbar gets **Import Excel** (next to New task) → modal with `FileDropzone`, a
  **Download template** link, and after upload the report (created count, skipped rows,
  warnings).
- On success: switch filters to `drafts=1`, mark the imported ids so their rows are
  briefly highlighted.

### Editable grid (`TaskTable`)

Columns: ☐ · key · summary · description · assignee · epic · estimate · due · priority ·
type · labels · status · Jira sync.

- Cells are editable when `task.can_edit`; otherwise read-only (same as today).
  Editors: text (summary, epic), textarea popover (description), user select from
  `/tasks/assignable-users` (single — one person per task), estimate text (`2h 30m`,
  parsed client-side to minutes, shown back formatted), date, priority/type selects,
  label multi-select.
- Status and Jira sync stay read-only (transitions keep their existing UI).
- Local dirty map `{taskId: {field: value}}`. Dirty cells get an amber background;
  `missing_fields` cells a red outline; a cell that is both shows amber + red outline.
- Sticky save bar when anything is dirty: "N changes · **Save** · Discard changes".
  Save → `PATCH /tasks/bulk`; per-item errors stay dirty and show the message on the row.
- `beforeunload` + in-app navigation guard while dirty.
- The key/summary link still opens the task detail page.

### Selection + bulk actions

- Checkbox per row + header "select all visible". Bulk bar shows when ≥1 ticked:
  **Publish to Jira** (only drafts the user authored; others in the selection are reported
  as skipped), **Discard drafts** (confirm dialog), **Clear selection**.
- If there are unsaved edits on ticked rows, Publish first saves, then publishes. Rows
  whose save failed are left out of the publish and keep their error *(my call)*.
- Rows blocked by `missing_fields` come back as errors and are highlighted.

### i18n

All new strings through `useT`, in both existing locales.

## Testing

Backend pytest: parser (headers/aliases, estimate, dates, assignee lookup incl. JiraUserMap
and multi-assignee), import endpoint (skips, warnings, member restriction, size/row limits),
bulk update/publish/discard per-item semantics, publish blocked by `missing_fields`, epic in
`_fields()` with and without the field id, epic pulled back from Jira.
Frontend: `npm run build` + lint, and a manual run in the browser with a sample file.

## Left to the builder

- Exact component split inside the grid (cell editor components, hooks).
- Styling within the existing `remo-*` classes / Tailwind tokens.
- Whether discovery of the Epic Link field runs on connection save, lazily, or both
  (both is fine).
