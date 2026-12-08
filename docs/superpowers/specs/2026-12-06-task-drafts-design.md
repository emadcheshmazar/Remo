# Task drafts — design

## Intent
Let a user save a task as a private draft in the app DB without sending it to Jira, then publish it later. Every task shows whether it is a draft or synced.

## Decisions (approved)
- Drafts are visible **only to their author** (reporter).
- Approach: `is_draft` column on `tasks` (rejected: separate `task_drafts` table — duplicates label/attachment logic and needs a copy step on publish).
- New sync status `draft`.

## Behaviour
- **Create:** `TaskCreate.draft: bool = False`. When true, tasks are stored with `is_draft=true`, `jira_sync_status="draft"`, and no `schedule_push`. Multi-assignee still fans out to one draft per person.
- **Visibility:** list/get filter `NOT is_draft OR reporter_id = actor`. Drafts never appear in inbox or others' lists.
- **While draft:** edit + attachments allowed; approval, transition, cancel, retry-sync rejected (422 "Publish the draft first"). `schedule_push` is a no-op for drafts (safety net).
- **Publish:** `POST /tasks/{id}/publish`, author only. Clears `is_draft`, applies the normal create rules (member → auto-approved; supervisor/manager unassigned → inbox), logs a `published` event, then `push_create` (→ `not_configured` when Jira is not connected).
- **UI:** "Save as draft" + "Publish" in the create sheet; grey Draft badge via `SyncBadge`; "Drafts" filter on the tasks page; "Publish to Jira" button on the task detail page.
- **Tests:** draft not pushed, hidden from others, rejected for approval; publish creates a sync job.

## Left to the builder
Exact button placement/colours, translation strings.
