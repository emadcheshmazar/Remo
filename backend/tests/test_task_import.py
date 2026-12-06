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
