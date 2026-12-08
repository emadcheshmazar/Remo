from tests.conftest import _auth


async def test_get_my_status_default(client, member_token):
    r = await client.get("/api/v1/status/me", headers=_auth(member_token))
    assert r.status_code == 200
    # no status record yet → null
    assert r.json() is None


async def test_clearing_tag_means_available(client, member_token):
    # tag=null / omitted → AVAILABLE
    r = await client.patch("/api/v1/status/me", json={"tag": None}, headers=_auth(member_token))
    assert r.status_code == 200
    assert r.json()["status"] == "AVAILABLE"


async def test_status_persists(client, member_token):
    await client.patch("/api/v1/status/me", json={"tag": "FOCUS"}, headers=_auth(member_token))
    r = await client.get("/api/v1/status/me", headers=_auth(member_token))
    assert r.json()["status"] == "FOCUS"


async def test_invalid_status_rejected(client, member_token):
    r = await client.patch("/api/v1/status/me", json={"tag": "SLEEPING"}, headers=_auth(member_token))
    assert r.status_code == 422


async def test_get_all_statuses(client, member_token, supervisor_token):
    await client.patch("/api/v1/status/me", json={"tag": "MEETING"}, headers=_auth(member_token))
    r = await client.get("/api/v1/status", headers=_auth(supervisor_token))
    assert r.status_code == 200
    assert isinstance(r.json(), list)


async def test_status_log_created(client, member, member_token):
    await client.patch("/api/v1/status/me", json={"tag": "BREAK"}, headers=_auth(member_token))
    r = await client.get(f"/api/v1/status/{member.id}/log", headers=_auth(member_token))
    assert r.status_code == 200
    log = r.json()
    assert len(log) >= 1
    assert log[0]["status"] == "BREAK"
