import uuid
from datetime import date
from io import BytesIO

from openpyxl import Workbook

from tests.conftest import _auth


def _body(**overrides):
    body = {"title": "Imported thing", "estimate_minutes": 60, "due_date": "2026-11-30"}
    body.update(overrides)
    return body


async def test_epic_key_roundtrip(client, manager_token):
    created = await client.post("/api/v1/tasks", json=_body(epic_key=" proj-5 "), headers=_auth(manager_token))
    assert created.status_code == 201, created.text
    task = created.json()["tasks"][0]
    assert task["epic_key"] == "PROJ-5"
    assert task["import_source"] is None
    assert task["missing_fields"] == []

    patched = await client.patch(f"/api/v1/tasks/{task['id']}", json={"epic_key": "PROJ-9"}, headers=_auth(manager_token))
    assert patched.status_code == 200, patched.text
    assert patched.json()["epic_key"] == "PROJ-9"

    cleared = await client.patch(f"/api/v1/tasks/{task['id']}", json={"epic_key": ""}, headers=_auth(manager_token))
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["epic_key"] is None


async def test_epic_key_rejected(client, manager_token):
    response = await client.post("/api/v1/tasks", json=_body(epic_key="not an epic"), headers=_auth(manager_token))
    assert response.status_code == 422


async def test_epic_key_rejects_spec_violations(client, manager_token):
    for bad in ("A-1", "MY_PROJ-5"):
        response = await client.post("/api/v1/tasks", json=_body(epic_key=bad), headers=_auth(manager_token))
        assert response.status_code == 422, bad


async def test_epic_key_patch_rejected(client, manager_token):
    created = await client.post("/api/v1/tasks", json=_body(), headers=_auth(manager_token))
    task_id = created.json()["tasks"][0]["id"]
    response = await client.patch(f"/api/v1/tasks/{task_id}", json={"epic_key": "not an epic"}, headers=_auth(manager_token))
    assert response.status_code == 422


# ---------------------------------------------------------------------------
# Import endpoint, missing_fields, publish gate
# ---------------------------------------------------------------------------

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
HEADERS = ["summary", "description", "assignee", "epic", "estimate", "due_date", "priority", "type", "labels", "parent"]


def _xlsx(rows, headers=HEADERS) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.append(headers)
    for row in rows:
        ws.append([row.get(h) for h in headers])
    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _full(summary, assignee, **extra):
    row = {
        "summary": summary,
        "description": "Do it",
        "assignee": assignee,
        "epic": "PROJ-1",
        "estimate": "2h",
        "due_date": date(2026, 12, 31),
    }
    row.update(extra)
    return row


async def _import(client, token, data: bytes, filename="tasks.xlsx"):
    return await client.post(
        "/api/v1/tasks/import",
        files={"file": (filename, data, XLSX)},
        headers=_auth(token),
    )


async def _user(client, creator_token, role, full_name=None):
    username = f"{role.lower()}_{uuid.uuid4().hex[:8]}"
    response = await client.post(
        "/api/v1/users",
        json={"username": username, "password": "pass123", "full_name": full_name or role.title(), "role": role},
        headers=_auth(creator_token),
    )
    assert response.status_code == 201, response.text
    login = await client.post("/api/v1/auth/login", json={"username": username, "password": "pass123"})
    assert login.status_code == 200, login.text
    return response.json()["id"], login.json()["access_token"], username


def _by_title(created, title):
    return [task for task in created if task["title"] == title]


async def test_import_creates_excel_drafts(client, manager_token):
    _, sup_token, _ = await _user(client, manager_token, "SUPERVISOR")
    member_id, _, member_name = await _user(client, sup_token, "MEMBER")
    data = _xlsx([
        _full("Full row", member_name),
        _full("Ghost row", "ghost"),
        _full(None, member_name),
    ])
    response = await _import(client, sup_token, data)
    assert response.status_code == 201, response.text
    body = response.json()
    assert len(body["created"]) == 2
    assert len(body["skipped"]) == 1 and body["skipped"][0]["row"] == 4 and body["skipped"][0]["reason"]
    for task in body["created"]:
        assert task["is_draft"] is True
        assert task["import_source"] == "excel"
        assert task["jira_sync_status"] == "draft"
    full = _by_title(body["created"], "Full row")[0]
    assert full["missing_fields"] == []
    assert [a["id"] for a in full["assignees"]] == [member_id]
    assert full["epic_key"] == "PROJ-1"
    assert full["estimate_minutes"] == 120
    assert full["due_date"] == "2026-12-31"
    assert full["priority"] == "medium"
    assert full["task_type"] == "sprint"
    ghost = _by_title(body["created"], "Ghost row")[0]
    assert ghost["assignees"] == []
    assert ghost["unmapped_assignee"] == "ghost"
    assert "assignee" in ghost["missing_fields"]

    # Drafts stay private and still report missing_fields on reads.
    listed = await client.get("/api/v1/tasks", params={"drafts": True}, headers=_auth(sup_token))
    assert listed.status_code == 200
    ghost_listed = [t for t in listed.json() if t["id"] == ghost["id"]][0]
    assert ghost_listed["missing_fields"] == ["assignee"]


async def test_import_missing_and_problem_fields(client, manager_token):
    _, sup_token, _ = await _user(client, manager_token, "SUPERVISOR")
    long_title = "x" * 300
    data = _xlsx([
        {"summary": "Bare row"},
        {"summary": "Bad values", "estimate": "soon", "due_date": "tomorrow", "epic": "nope", "priority": "urgent!"},
        {"summary": "Urgent row", "type": "urgent", "description": "d"},
        {"summary": long_title},
    ])
    response = await _import(client, sup_token, data)
    assert response.status_code == 201, response.text
    body = response.json()
    bare = _by_title(body["created"], "Bare row")[0]
    assert bare["missing_fields"] == ["description", "assignee", "epic", "estimate", "due_date"]
    bad = _by_title(body["created"], "Bad values")[0]
    assert bad["estimate_minutes"] is None and bad["due_date"] is None and bad["epic_key"] is None
    assert bad["priority"] == "medium"
    warned = {(w["row"], w["field"]) for w in body["warnings"]}
    assert {(3, "estimate"), (3, "due_date"), (3, "epic"), (3, "priority")} <= warned
    urgent = _by_title(body["created"], "Urgent row")[0]
    assert urgent["missing_fields"] == ["assignee"]
    truncated = [t for t in body["created"] if t["title"].startswith("xxx")][0]
    assert len(truncated["title"]) == 255
    assert (5, "summary") in warned


async def test_import_assignee_lookup(client, manager_token):
    _, sup_token, _ = await _user(client, manager_token, "SUPERVISOR")
    m1_id, _, m1_name = await _user(client, sup_token, "MEMBER")
    m2_id, _, _ = await _user(client, sup_token, "MEMBER")
    full_name = f"Unique Person {uuid.uuid4().hex[:6]}"
    m3_id, _, _ = await _user(client, sup_token, "MEMBER", full_name=full_name)
    jira_name = f"jira_{uuid.uuid4().hex[:6]}"
    mapped = await client.put(
        "/api/v1/jira/user-map",
        json={"items": [{"jira_username": jira_name, "remo_user_id": m2_id}]},
        headers=_auth(manager_token),
    )
    assert mapped.status_code == 200, mapped.text

    data = _xlsx([
        _full("By username", m1_name.upper()),
        _full("By jira", jira_name),
        _full("By full name", full_name),
        _full("Two people", f"{m1_name}, {jira_name}"),
        _full("One bad", f"{m1_name}, nobody"),
    ])
    response = await _import(client, sup_token, data)
    assert response.status_code == 201, response.text
    created = response.json()["created"]

    def ids(task):
        return [a["id"] for a in task["assignees"]]

    assert ids(_by_title(created, "By username")[0]) == [m1_id]
    assert ids(_by_title(created, "By jira")[0]) == [m2_id]
    assert ids(_by_title(created, "By full name")[0]) == [m3_id]
    two = _by_title(created, "Two people")
    assert sorted(ids(t)[0] for t in two) == sorted([m1_id, m2_id])
    assert all(t["missing_fields"] == [] for t in two)
    one_bad = _by_title(created, "One bad")
    assert len(one_bad) == 2
    good = [t for t in one_bad if t["assignees"]]
    flagged = [t for t in one_bad if not t["assignees"]]
    assert ids(good[0]) == [m1_id] and good[0]["missing_fields"] == []
    assert flagged[0]["unmapped_assignee"] == "nobody"
    assert "assignee" in flagged[0]["missing_fields"]


async def test_import_outside_team_is_unresolved(client, manager_token):
    _, sup_a, _ = await _user(client, manager_token, "SUPERVISOR")
    _, sup_b, _ = await _user(client, manager_token, "SUPERVISOR")
    _, _, other_member = await _user(client, sup_b, "MEMBER")
    response = await _import(client, sup_a, _xlsx([_full("Not mine", other_member)]))
    assert response.status_code == 201, response.text
    task = response.json()["created"][0]
    assert task["assignees"] == []
    assert task["unmapped_assignee"] == other_member
    assert "assignee" in task["missing_fields"]


async def test_member_import_only_self(client, member_token, manager, member):
    data = _xlsx([_full("Someone else", manager.username), _full("Myself", member.username)])
    response = await _import(client, member_token, data)
    assert response.status_code == 201, response.text
    created = response.json()["created"]
    other = _by_title(created, "Someone else")[0]
    assert other["is_draft"] is True
    assert other["assignees"] == []
    assert "assignee" in other["missing_fields"]
    mine = _by_title(created, "Myself")[0]
    assert [a["id"] for a in mine["assignees"]] == [str(member.id)]
    assert mine["missing_fields"] == []


async def test_import_parent_rules(client, manager_token):
    _, sup_token, _ = await _user(client, manager_token, "SUPERVISOR")
    _, _, member_name = await _user(client, sup_token, "MEMBER")
    published = await client.post("/api/v1/tasks", json=_body(title="Parent"), headers=_auth(sup_token))
    assert published.status_code == 201, published.text
    parent = published.json()["tasks"][0]
    draft = await client.post("/api/v1/tasks", json=_body(title="Draft parent", draft=True), headers=_auth(sup_token))
    assert draft.status_code == 201, draft.text
    draft_parent = draft.json()["tasks"][0]
    label = await client.post(
        "/api/v1/task-labels", json={"title": f"bug{uuid.uuid4().hex[:4]}"}, headers=_auth(sup_token)
    )
    assert label.status_code == 201, label.text
    label_title = label.json()["title"]

    data = _xlsx([
        _full("Child", member_name, epic=None, parent=parent["local_key"].lower()),
        _full("Child of draft", member_name, parent=draft_parent["local_key"]),
        _full("Labelled", member_name, labels=f"{label_title}, nosuchlabel"),
        _full("Unknown parent", member_name, parent="NOPE-999"),
    ])
    response = await _import(client, sup_token, data)
    assert response.status_code == 201, response.text
    body = response.json()
    child = _by_title(body["created"], "Child")[0]
    assert child["parent_task_id"] == parent["id"]
    assert "epic" not in child["missing_fields"]
    assert child["missing_fields"] == []
    child_of_draft = _by_title(body["created"], "Child of draft")[0]
    assert child_of_draft["parent_task_id"] is None
    labelled = _by_title(body["created"], "Labelled")[0]
    assert [lbl["title"] for lbl in labelled["labels"]] == [label_title]
    unknown = _by_title(body["created"], "Unknown parent")[0]
    assert unknown["parent_task_id"] is None
    warnings = body["warnings"]
    assert any(w["row"] == 3 and w["field"] == "parent" for w in warnings)
    assert any(w["row"] == 5 and w["field"] == "parent" for w in warnings)
    label_warn = [w for w in warnings if w["field"] == "labels"]
    assert len(label_warn) == 1 and label_warn[0]["row"] == 4 and "nosuchlabel" in label_warn[0]["message"]


async def test_import_rejects_bad_files(client, manager_token):
    csv = await _import(client, manager_token, b"summary,description\nA,B\n", filename="tasks.csv")
    assert csv.status_code == 422
    not_xlsx = await _import(client, manager_token, b"summary,description\nA,B\n", filename="tasks.xlsx")
    assert not_xlsx.status_code == 422
    missing = await _import(client, manager_token, _xlsx([{"summary": "a"}], headers=["summary"]))
    assert missing.status_code == 422
    assert "description" in missing.json()["detail"]
    huge = await _import(client, manager_token, b"0" * (5 * 1024 * 1024 + 1))
    assert huge.status_code in (413, 422)


async def test_import_rejects_admin(client, admin_token):
    response = await _import(client, admin_token, _xlsx([_full("x", "y")]))
    assert response.status_code == 403


async def test_publish_blocked_for_incomplete_excel_draft(client, manager_token):
    _, sup_token, _ = await _user(client, manager_token, "SUPERVISOR")
    member_id, _, _ = await _user(client, sup_token, "MEMBER")
    response = await _import(client, sup_token, _xlsx([{"summary": "Incomplete"}]))
    assert response.status_code == 201, response.text
    task = response.json()["created"][0]

    blocked = await client.post(f"/api/v1/tasks/{task['id']}/publish", headers=_auth(sup_token))
    assert blocked.status_code == 422, blocked.text
    assert blocked.json()["detail"] == {
        "message": "Missing required fields",
        "missing_fields": ["description", "assignee", "epic", "estimate", "due_date"],
    }

    patched = await client.patch(
        f"/api/v1/tasks/{task['id']}",
        json={
            "description": "Now described",
            "assignee_ids": [member_id],
            "epic_key": "PROJ-7",
            "estimate_minutes": 30,
            "due_date": "2026-12-20",
        },
        headers=_auth(sup_token),
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["missing_fields"] == []
    published = await client.post(f"/api/v1/tasks/{task['id']}/publish", headers=_auth(sup_token))
    assert published.status_code == 200, published.text
    assert published.json()["is_draft"] is False
    assert published.json()["missing_fields"] == []

    sheet = await client.post("/api/v1/tasks", json=_body(title="Sheet draft", draft=True), headers=_auth(sup_token))
    assert sheet.status_code == 201, sheet.text
    sheet_task = sheet.json()["tasks"][0]
    assert sheet_task["missing_fields"] == []
    sheet_pub = await client.post(f"/api/v1/tasks/{sheet_task['id']}/publish", headers=_auth(sup_token))
    assert sheet_pub.status_code == 200, sheet_pub.text


async def test_template_download(client, manager_token):
    response = await client.get("/api/v1/tasks/import/template", headers=_auth(manager_token))
    assert response.status_code == 200
    assert response.headers["content-type"] == XLSX
    assert 'filename="remo-task-template.xlsx"' in response.headers["content-disposition"]
    from app.modules.tasks.excel import parse_workbook

    rows = parse_workbook(response.content)
    assert len(rows) == 1


# ---------------------------------------------------------------------------
# Bulk save, publish, discard
# ---------------------------------------------------------------------------


async def _sheet_draft(client, token, **overrides):
    response = await client.post("/api/v1/tasks", json=_body(draft=True, **overrides), headers=_auth(token))
    assert response.status_code == 201, response.text
    return response.json()["tasks"][0]


async def test_bulk_routes_not_shadowed(client, manager_token):
    draft = await _sheet_draft(client, manager_token)
    patched = await client.patch(
        "/api/v1/tasks/bulk", json={"items": [{"id": draft["id"], "title": "Renamed"}]}, headers=_auth(manager_token)
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["updated"][0]["title"] == "Renamed"
    published = await client.post("/api/v1/tasks/bulk/publish", json={"ids": []}, headers=_auth(manager_token))
    assert published.status_code == 200, published.text
    assert published.json() == {"published": [], "errors": []}
    discarded = await client.post("/api/v1/tasks/bulk/discard", json={"ids": []}, headers=_auth(manager_token))
    assert discarded.status_code == 200, discarded.text
    assert discarded.json() == {"discarded": [], "errors": []}


async def test_bulk_rejects_too_many_items(client, manager_token):
    ids = [str(uuid.uuid4()) for _ in range(501)]
    response = await client.post("/api/v1/tasks/bulk/publish", json={"ids": ids}, headers=_auth(manager_token))
    assert response.status_code == 422


async def test_bulk_update_mixed(client, manager_token):
    _, sup_a, _ = await _user(client, manager_token, "SUPERVISOR")
    _, sup_b, _ = await _user(client, manager_token, "SUPERVISOR")
    one = await _sheet_draft(client, sup_a, title="One")
    two = await _sheet_draft(client, sup_a, title="Two")
    foreign = await _sheet_draft(client, sup_b, title="Foreign")
    response = await client.patch(
        "/api/v1/tasks/bulk",
        json={
            "items": [
                {"id": one["id"], "title": "One edited", "estimate_minutes": 45},
                {"id": foreign["id"], "title": "Hijacked"},
                {"id": two["id"], "description": "Now described"},
            ]
        },
        headers=_auth(sup_a),
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert len(body["updated"]) == 2
    by_id = {task["id"]: task for task in body["updated"]}
    assert by_id[one["id"]]["title"] == "One edited"
    assert by_id[one["id"]]["estimate_minutes"] == 45
    assert by_id[two["id"]]["description"] == "Now described"
    assert all(task["is_draft"] is True for task in body["updated"])
    assert all(task["jira_sync_status"] == "draft" for task in body["updated"])
    assert len(body["errors"]) == 1
    assert body["errors"][0]["id"] == foreign["id"]
    assert body["errors"][0]["message"] == "Task not found"
    assert body["errors"][0]["missing_fields"] == []
    still = await client.get(f"/api/v1/tasks/{foreign['id']}", headers=_auth(sup_b))
    assert still.json()["title"] == "Foreign"


async def test_bulk_update_failure_does_not_leak(client, manager_token, member):
    _, sup_token, _ = await _user(client, manager_token, "SUPERVISOR")
    draft = await _sheet_draft(client, sup_token, title="Stays")
    # The title is applied before the assignee check fails, so it must be rolled back.
    response = await client.patch(
        "/api/v1/tasks/bulk",
        json={"items": [{"id": draft["id"], "title": "Changed", "assignee_ids": [str(member.id)]}]},
        headers=_auth(sup_token),
    )
    assert response.status_code == 200, response.text
    assert response.json()["updated"] == []
    assert response.json()["errors"][0]["message"] == "Assignee is outside your team"
    fresh = await client.get(f"/api/v1/tasks/{draft['id']}", headers=_auth(sup_token))
    assert fresh.json()["title"] == "Stays"


async def test_bulk_update_clears_field(client, manager_token):
    _, sup_token, _ = await _user(client, manager_token, "SUPERVISOR")
    row = {"summary": "Clear me", "epic": "PROJ-3", "estimate": "1h", "description": "d", "due_date": date(2026, 12, 30)}
    imported = await _import(client, sup_token, _xlsx([row]))
    task = imported.json()["created"][0]
    assert task["epic_key"] == "PROJ-3"

    kept = await client.patch(
        "/api/v1/tasks/bulk", json={"items": [{"id": task["id"], "title": "New"}]}, headers=_auth(sup_token)
    )
    assert kept.status_code == 200, kept.text
    updated = kept.json()["updated"][0]
    assert updated["title"] == "New"
    assert updated["epic_key"] == "PROJ-3"
    assert updated["estimate_minutes"] == 60

    cleared = await client.patch(
        "/api/v1/tasks/bulk",
        json={
            "items": [
                {"id": task["id"], "epic_key": None, "estimate_minutes": None, "due_date": None, "description": None}
            ]
        },
        headers=_auth(sup_token),
    )
    assert cleared.status_code == 200, cleared.text
    updated = cleared.json()["updated"][0]
    assert updated["epic_key"] is None
    assert updated["estimate_minutes"] is None
    assert updated["due_date"] is None
    assert updated["description"] is None
    assert {"description", "epic", "estimate", "due_date"} <= set(updated["missing_fields"])
    assert updated["title"] == "New"


async def test_single_patch_keeps_null_semantics(client, manager_token):
    created = await client.post("/api/v1/tasks", json=_body(), headers=_auth(manager_token))
    task = created.json()["tasks"][0]
    response = await client.patch(
        f"/api/v1/tasks/{task['id']}", json={"estimate_minutes": None}, headers=_auth(manager_token)
    )
    assert response.status_code == 200, response.text
    assert response.json()["estimate_minutes"] == 60


async def test_bulk_publish_mixed(client, manager_token):
    _, sup_token, _ = await _user(client, manager_token, "SUPERVISOR")
    _, _, member_name = await _user(client, sup_token, "MEMBER")
    imported = await _import(client, sup_token, _xlsx([_full("Complete", member_name), {"summary": "Incomplete"}]))
    created = imported.json()["created"]
    complete = _by_title(created, "Complete")[0]
    incomplete = _by_title(created, "Incomplete")[0]
    response = await client.post(
        "/api/v1/tasks/bulk/publish", json={"ids": [complete["id"], incomplete["id"]]}, headers=_auth(sup_token)
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert [task["id"] for task in body["published"]] == [complete["id"]]
    assert body["published"][0]["is_draft"] is False
    assert body["published"][0]["jira_sync_status"] != "draft"
    assert len(body["errors"]) == 1
    error = body["errors"][0]
    assert error["id"] == incomplete["id"]
    assert error["message"] == "Missing required fields"
    assert error["missing_fields"] == ["description", "assignee", "epic", "estimate", "due_date"]
    still = await client.get(f"/api/v1/tasks/{incomplete['id']}", headers=_auth(sup_token))
    assert still.json()["is_draft"] is True


async def test_bulk_discard(client, manager_token):
    draft = await _sheet_draft(client, manager_token, title="Throw away")
    created = await client.post("/api/v1/tasks", json=_body(title="Published"), headers=_auth(manager_token))
    published = created.json()["tasks"][0]
    missing = str(uuid.uuid4())
    response = await client.post(
        "/api/v1/tasks/bulk/discard",
        json={"ids": [draft["id"], published["id"], missing]},
        headers=_auth(manager_token),
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["discarded"] == [draft["id"]]
    errors = {error["id"]: error["message"] for error in body["errors"]}
    assert errors == {published["id"]: "Not a draft", missing: "Task not found"}
    gone = await client.get(f"/api/v1/tasks/{draft['id']}", headers=_auth(manager_token))
    assert gone.json()["status"] == "cancelled"
    kept = await client.get(f"/api/v1/tasks/{published['id']}", headers=_auth(manager_token))
    assert kept.json()["status"] == "todo"
