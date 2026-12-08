import asyncio
import json
import uuid
from typing import Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, Response, StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session
from app.core.uploads import MAX_UPLOAD_BYTES, absolute_path, classify_kind, safe_filename
from app.core.config import settings
from app.modules.tasks.excel import build_template
from app.modules.tasks.schema import (
    ApprovalRequest,
    AttachmentRead,
    BulkDiscardResult,
    BulkIdsRequest,
    BulkPublishResult,
    BulkUpdateRequest,
    BulkUpdateResult,
    ImportResult,
    LabelCreate,
    LabelRead,
    LabelUpdate,
    TaskCreate,
    TaskCreateResult,
    TaskDetail,
    TaskRead,
    TaskUpdate,
    TransitionRequest,
    UserBrief,
)
from app.modules.tasks.service import TaskService
from app.modules.tasks.voice_ai import build_context, process_voice, sse
from app.shared.dependencies import get_current_user

router = APIRouter(tags=["tasks"])

XLSX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
MAX_IMPORT_BYTES = 5 * 1024 * 1024


def _svc(session: AsyncSession = Depends(get_session)) -> TaskService:
    return TaskService(session)


def _actor(current_user: dict) -> tuple[uuid.UUID, str]:
    return uuid.UUID(current_user["sub"]), current_user["role"]


@router.get("/tasks", response_model=list[TaskRead])
async def list_tasks(
    scope: Literal["mine", "team", "inbox"] = "team",
    status: str | None = None,
    priority: str | None = None,
    task_type: Literal["sprint", "urgent"] | None = None,
    due: Literal["overdue", "week", "ets", "today", "hot"] | None = None,
    pipeline: Literal["backlog", "approved"] | None = None,
    label_id: uuid.UUID | None = None,
    unsynced: bool = False,
    needs_assignment: bool | None = None,
    parent_task_id: uuid.UUID | None = None,
    roots_only: bool = True,
    assignee_id: uuid.UUID | None = None,
    q: str | None = None,
    drafts: bool = False,
    page: int = Query(1, ge=1),
    page_size: int = Query(25, ge=1, le=200),
    response: Response = None,
    current_user: dict = Depends(get_current_user),
    svc: TaskService = Depends(_svc),
):
    actor_id, role = _actor(current_user)
    items, total = await svc.list_tasks(
        actor_id,
        role,
        scope=scope,
        status_filter=status,
        priority=priority,
        task_type=task_type,
        due=due,
        pipeline=pipeline,
        label_id=label_id,
        unsynced=unsynced,
        needs_assignment=needs_assignment,
        parent_task_id=parent_task_id,
        roots_only=roots_only and parent_task_id is None,
        assignee_id=assignee_id,
        q=q,
        drafts=drafts,
        page=page,
        page_size=page_size,
    )
    if response is not None:
        response.headers['X-Total-Count'] = str(total)
    return items


@router.get("/tasks/assignable-users", response_model=list[UserBrief])
async def assignable_users(
    current_user: dict = Depends(get_current_user),
    svc: TaskService = Depends(_svc),
):
    actor_id, role = _actor(current_user)
    return await svc.briefs(actor_id, role)


@router.get("/tasks/import/template")
async def import_template(current_user: dict = Depends(get_current_user)):
    return Response(
        content=build_template(),
        media_type=XLSX_MEDIA_TYPE,
        headers={"Content-Disposition": 'attachment; filename="remo-task-template.xlsx"'},
    )


@router.post("/tasks/import", response_model=ImportResult, status_code=201)
async def import_tasks(
    file: UploadFile = File(...),
    current_user: dict = Depends(get_current_user),
    svc: TaskService = Depends(_svc),
):
    actor_id, role = _actor(current_user)
    if not (file.filename or "").lower().endswith(".xlsx"):
        raise HTTPException(status_code=422, detail="Only .xlsx files are supported")
    data = await file.read(MAX_IMPORT_BYTES + 1)
    if len(data) > MAX_IMPORT_BYTES:
        raise HTTPException(status_code=413, detail="File is larger than 5 MB")
    return await svc.import_excel(data, actor_id, role)


# Bulk routes must stay above every `/tasks/{task_id}` route, or "bulk" is
# parsed as a task id (422).
@router.patch("/tasks/bulk", response_model=BulkUpdateResult)
async def bulk_update_tasks(
    body: BulkUpdateRequest,
    current_user: dict = Depends(get_current_user),
    svc: TaskService = Depends(_svc),
):
    actor_id, role = _actor(current_user)
    return await svc.bulk_update(body.items, actor_id, role)


@router.post("/tasks/bulk/publish", response_model=BulkPublishResult)
async def bulk_publish_tasks(
    body: BulkIdsRequest,
    current_user: dict = Depends(get_current_user),
    svc: TaskService = Depends(_svc),
):
    actor_id, role = _actor(current_user)
    return await svc.bulk_publish(body.ids, actor_id, role)


@router.post("/tasks/bulk/discard", response_model=BulkDiscardResult)
async def bulk_discard_tasks(
    body: BulkIdsRequest,
    current_user: dict = Depends(get_current_user),
    svc: TaskService = Depends(_svc),
):
    actor_id, role = _actor(current_user)
    return await svc.bulk_discard(body.ids, actor_id, role)


@router.post("/tasks", response_model=TaskCreateResult, status_code=201)
async def create_task(
    body: TaskCreate,
    current_user: dict = Depends(get_current_user),
    svc: TaskService = Depends(_svc),
):
    actor_id, role = _actor(current_user)
    return await svc.create_task(body, actor_id, role)


@router.get("/tasks/attachments/{attachment_id}/file")
async def download_attachment(
    attachment_id: uuid.UUID,
    current_user: dict = Depends(get_current_user),
    svc: TaskService = Depends(_svc),
):
    actor_id, role = _actor(current_user)
    row = await svc.get_attachment_file(attachment_id, actor_id, role)
    path = absolute_path(row.storage_path)
    return FileResponse(path, media_type=row.content_type or "application/octet-stream", filename=row.filename)


@router.delete("/tasks/attachments/{attachment_id}", status_code=204)
async def remove_attachment(
    attachment_id: uuid.UUID,
    current_user: dict = Depends(get_current_user),
    svc: TaskService = Depends(_svc),
):
    actor_id, role = _actor(current_user)
    await svc.delete_attachment(attachment_id, actor_id, role)


@router.get("/tasks/{task_id}", response_model=TaskDetail)
async def get_task(
    task_id: uuid.UUID,
    current_user: dict = Depends(get_current_user),
    svc: TaskService = Depends(_svc),
):
    actor_id, role = _actor(current_user)
    return await svc.get_task(task_id, actor_id, role)


@router.patch("/tasks/{task_id}", response_model=TaskDetail)
async def update_task(
    task_id: uuid.UUID,
    body: TaskUpdate,
    current_user: dict = Depends(get_current_user),
    svc: TaskService = Depends(_svc),
):
    actor_id, role = _actor(current_user)
    return await svc.update_task(task_id, body, actor_id, role)


@router.post("/tasks/{task_id}/transition", response_model=TaskDetail)
async def transition_task(
    task_id: uuid.UUID,
    body: TransitionRequest,
    current_user: dict = Depends(get_current_user),
    svc: TaskService = Depends(_svc),
):
    actor_id, role = _actor(current_user)
    return await svc.transition(task_id, body.status, actor_id, role)


@router.post("/tasks/{task_id}/approve", response_model=TaskDetail)
async def approve_task(
    task_id: uuid.UUID,
    body: ApprovalRequest | None = None,
    current_user: dict = Depends(get_current_user),
    svc: TaskService = Depends(_svc),
):
    actor_id, role = _actor(current_user)
    approve = True if body is None else body.approve
    return await svc.set_approval(task_id, approve, actor_id, role)


@router.post("/tasks/{task_id}/sync/retry", response_model=TaskDetail)
async def retry_sync(
    task_id: uuid.UUID,
    current_user: dict = Depends(get_current_user),
    svc: TaskService = Depends(_svc),
):
    actor_id, role = _actor(current_user)
    return await svc.retry_sync(task_id, actor_id, role)


@router.post("/tasks/{task_id}/publish", response_model=TaskDetail)
async def publish_task(
    task_id: uuid.UUID,
    current_user: dict = Depends(get_current_user),
    svc: TaskService = Depends(_svc),
):
    actor_id, role = _actor(current_user)
    return await svc.publish(task_id, actor_id, role)


@router.delete("/tasks/{task_id}", response_model=TaskDetail)
async def cancel_task(
    task_id: uuid.UUID,
    current_user: dict = Depends(get_current_user),
    svc: TaskService = Depends(_svc),
):
    actor_id, role = _actor(current_user)
    return await svc.cancel(task_id, actor_id, role)


@router.post("/tasks/{task_id}/attachments", response_model=AttachmentRead, status_code=201)
async def upload_attachment(
    task_id: uuid.UUID,
    file: UploadFile = File(...),
    current_user: dict = Depends(get_current_user),
    svc: TaskService = Depends(_svc),
):
    actor_id, role = _actor(current_user)
    return await svc.add_attachment(task_id, file, actor_id, role)


@router.get("/task-labels", response_model=list[LabelRead])
async def list_labels(
    current_user: dict = Depends(get_current_user),
    svc: TaskService = Depends(_svc),
):
    actor_id, role = _actor(current_user)
    return await svc.list_labels(actor_id, role)


@router.post("/task-labels", response_model=LabelRead, status_code=201)
async def create_label(
    body: LabelCreate,
    current_user: dict = Depends(get_current_user),
    svc: TaskService = Depends(_svc),
):
    actor_id, role = _actor(current_user)
    return await svc.create_label(body, actor_id, role)


@router.patch("/task-labels/{label_id}", response_model=LabelRead)
async def update_label(
    label_id: uuid.UUID,
    body: LabelUpdate,
    current_user: dict = Depends(get_current_user),
    svc: TaskService = Depends(_svc),
):
    actor_id, role = _actor(current_user)
    return await svc.update_label(label_id, body, actor_id, role)


@router.delete("/task-labels/{label_id}", status_code=204)
async def delete_label(
    label_id: uuid.UUID,
    current_user: dict = Depends(get_current_user),
    svc: TaskService = Depends(_svc),
):
    actor_id, role = _actor(current_user)
    await svc.delete_label(label_id, actor_id, role)


@router.post("/task-voice-drafts")
async def voice_draft(
    request: Request,
    file: UploadFile = File(...),
    context: str = Form(default="{}"),
    current_user: dict = Depends(get_current_user),
):
    """Turn a voice note into a task draft, streaming progress as SSE.

    Nothing is saved: the client pre-fills its form from the `draft` event and
    attaches the audio itself when the task is created.
    """
    _, role = _actor(current_user)
    audio = await file.read()
    if not audio:
        raise HTTPException(status_code=400, detail="Empty file")
    max_mb = settings.VOICE_AI_MAX_AUDIO_MB  # TaskMaker's own limit
    if len(audio) > max_mb * 1024 * 1024:
        raise HTTPException(status_code=413, detail=f"File is too large (max {max_mb}MB)")
    filename = safe_filename(file.filename or "voice.webm")
    if classify_kind(file.content_type, filename) != "audio":
        raise HTTPException(status_code=415, detail="Not an audio file")
    try:
        client_context = json.loads(context or "{}")
    except json.JSONDecodeError:
        client_context = {}
    ctx = build_context(role, client_context if isinstance(client_context, dict) else {})
    content_type = file.content_type or "audio/webm"

    async def stream():
        # Pump provider events through a queue so we can send keepalives while
        # the AI call is in flight (proxies drop idle connections).
        queue: asyncio.Queue[dict | None] = asyncio.Queue()

        async def pump():
            try:
                async for event in process_voice(audio, filename, content_type, ctx):
                    await queue.put(event)
            finally:
                await queue.put(None)

        worker = asyncio.create_task(pump())
        try:
            while True:
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=10)
                except asyncio.TimeoutError:
                    if await request.is_disconnected():
                        break
                    yield ": keepalive\n\n"
                    continue
                if event is None:
                    break
                yield sse(event)
        finally:
            worker.cancel()

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
