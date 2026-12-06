# Task Drafts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tasks can be saved as author-private drafts (DB only) and later published, which pushes them to Jira; every task shows draft vs. sync status.

**Architecture:** `is_draft` boolean on `tasks` plus `jira_sync_status="draft"`. Draft-aware visibility in `TaskRepository._scope_clause`, guards in `TaskService`, a no-op guard in `schedule_push`, and a new `POST /tasks/{id}/publish`. Frontend adds a draft button, badge, filter and publish action.

**Tech Stack:** FastAPI, SQLModel/SQLAlchemy async, Alembic, pytest-asyncio; Next.js + React Query + Tailwind.

**Spec:** `docs/superpowers/specs/2026-12-06-task-drafts-design.md`

## Global Constraints
- Drafts visible only to `reporter_id == actor`.
- Draft tasks: `is_draft=true`, `jira_sync_status="draft"`, never enqueue a `JiraSyncJob`.
- Rejected actions on drafts return HTTP 422 with detail `"Publish the draft first"`.
- Publish is author-only (403 otherwise); publishing a non-draft returns 422 `"Task is not a draft"`.

## Review Focus
1. Manager with `include_org` must NOT see a subordinate's draft (org clause bypasses viewer clause) — test in Task 2.
2. Supervisor-created unassigned draft must not show in inbox for anyone (needs_assignment org clause) — test in Task 2.
3. Editing a draft (PATCH) must not create a sync job — test in Task 2.
4. Member publishing a draft gets auto-approved like a normal member create — test in Task 3.
5. Subtask whose parent is someone else's draft: `_assert_parent` already 404s because the parent is invisible — no extra code.

---

### Task 1: Data model + migration

**Files:**
- Modify: `backend/app/modules/tasks/model.py` (Task)
- Create: `backend/alembic/versions/015_task_drafts.py`
- Modify: `backend/app/modules/tasks/schema.py` (`TaskCreate`, `TaskRead`)

**Interfaces:**
- Produces: `Task.is_draft: bool` (server_default false, indexed); `TaskCreate.draft: bool = False`; `TaskRead.is_draft: bool`.

- [ ] Add column to model; migration `015_task_drafts` revises `014_people_approval_tree`, adds `is_draft` Boolean not null server_default false + index `ix_tasks_is_draft`; downgrade drops both.
- [ ] Add schema fields; populate `is_draft` in `TaskService._present_many`.
- [ ] Commit.

### Task 2: Draft create, visibility, guards

**Files:**
- Modify: `backend/app/modules/tasks/repository.py` (`_scope_clause`, `list_visible`, `visible_ids`)
- Modify: `backend/app/modules/tasks/service.py`
- Modify: `backend/app/modules/jira/sync.py` (`schedule_push`)
- Modify: `backend/app/modules/tasks/router.py` (`drafts: bool = False` query param)
- Test: `backend/tests/test_tasks.py`

**Interfaces:**
- `_scope_clause(viewer_ids, *, org_manager_id, include_org, actor_id)` → wraps the existing OR with `and_(or_(...), or_(Task.is_draft.is_(False), Task.reporter_id == actor_id))`. `visible_ids` gains `actor_id`.
- `list_visible(..., drafts: bool)` → when true, `Task.is_draft.is_(True)`.
- `TaskService._assert_not_draft(task)` raises 422 `"Publish the draft first"`; called in `set_approval`, `transition` (covers `cancel`), `retry_sync`.
- `schedule_push`: returns early (no status change) when `task.is_draft`.
- `_create_one(..., draft: bool)`: sets `is_draft`, `jira_sync_status="draft"`, and for drafts forces `auto_approve` off (approval decided at publish). `create_task` skips `schedule_push` when `data.draft`.

- [ ] Write failing test `test_drafts_are_private_and_not_synced`:
  - member creates `_task_body(draft=True)` → 201, `is_draft is True`, `jira_sync_status == "draft"`.
  - supervisor list (`scope=team`) and manager list don't contain its id; manager `GET /tasks/{id}` → 404.
  - supervisor creates unassigned draft → not in supervisor's own `scope=inbox`? It IS theirs; assert another supervisor/manager doesn't see it in `scope=inbox`.
  - member `GET /tasks?drafts=true` returns only drafts.
  - member PATCH title on draft → 200, still `jira_sync_status == "draft"`.
  - member `POST /tasks/{id}/transition {"status":"done"}` → 422.
  - with a Jira connection saved (reuse `_connection_body` from `test_jira.py`), creating a draft leaves zero `JiraSyncJob` rows for that task.
- [ ] Run `pytest tests/test_tasks.py -k drafts -v` → FAIL.
- [ ] Implement the interfaces above.
- [ ] Run full `pytest tests/test_tasks.py tests/test_jira.py -v` → PASS.
- [ ] Commit.

### Task 3: Publish endpoint

**Files:**
- Modify: `backend/app/modules/tasks/service.py`, `backend/app/modules/tasks/router.py`
- Test: `backend/tests/test_tasks.py`

**Interfaces:**
- `TaskService.publish(task_id, actor_id, actor_role) -> TaskDetail`: require visible; 403 unless `reporter_id == actor_id`; 422 if not draft. Clear `is_draft`; if actor is MEMBER apply auto-approve (pipeline/approval_status approved, approved_by/at); add event `"published"`; commit; `schedule_push(task.id, "push_create")`.
- `POST /tasks/{task_id}/publish` → `TaskDetail`.

- [ ] Write failing test `test_publish_draft`: member draft → publish → 200, `is_draft False`, `approval_status == "approved"`, `jira_sync_status == "not_configured"`; second publish → 422; supervisor publishing member's draft → 404 (invisible). With Jira connection + `JIRA_SYNC_INLINE` pattern from `test_jira.py`, publish ends `jira_sync_status == "synced"`.
- [ ] Run → FAIL. Implement. Run task + jira tests → PASS.
- [ ] Commit.

### Task 4: Frontend

**Files:**
- Modify: `frontend/src/types/index.ts` (`JiraSyncStatus` += `'draft'`, `TaskItem.is_draft: boolean`)
- Modify: `frontend/src/services/tasks.service.ts` (`TaskWriteBody.draft?: boolean`, `publish(id)`, list param `drafts`)
- Modify: `frontend/src/components/tasks/taskUi.ts` (`SYNC_KEY.draft = 'sync_draft'`, `SYNC_CLASS.draft` grey)
- Modify: `frontend/src/utils/translations.ts` (fa+en: `sync_draft`, `task_save_draft`, `task_publish`, `task_drafts`, `task_draft_saved`, `task_published`)
- Modify: `frontend/src/components/tasks/TaskSheet.tsx` (create mode: "Save as draft" secondary button → `draft: true`; edit of a draft: extra "Publish" button = save then `publish`)
- Modify: `frontend/src/components/tasks/TaskToolbar.tsx` + `frontend/src/app/tasks/page.tsx` (`drafts` checkbox filter → `drafts=true`)
- Modify: `frontend/src/app/tasks/[id]/page.tsx` ("Publish to Jira" button when `is_draft`; hide retry-sync/approve/transition controls for drafts)

- [ ] Implement; `npx tsc --noEmit` and `npm run lint` in `frontend` → clean.
- [ ] Commit.
