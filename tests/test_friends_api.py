"""Friends API (beta mode only): requests, My trips, friends' trips, their GPX and copies."""
import dataclasses
import os
import time

import pytest

from conftest import BetaClient

A, B, OWNER = "a@x.com", "b@x.com", "me@x.com"


def _save(beta, grid, who=A, name="Loop", n=1):
    run = beta.plan(who, grid)
    tid = f"{run['run_id']}-{n}"
    r = beta.call("put", f"/api/trips/{tid}", who, json={"name": name})
    assert r.status_code == 200, r.text
    return run, tid


def _befriend(beta, x=A, y=B):
    assert beta.post("/api/friends/requests", {"login": y}, as_=x).json() == {"ok": True}
    assert beta.post(f"/api/friends/requests/{x}/accept", {}, as_=y).status_code == 200


def test_routes_404_when_beta_off(tmp_path):
    from fastapi.testclient import TestClient

    from backcountry.api.app import create_app
    from backcountry.api.store import Settings

    client = TestClient(create_app(Settings(raw_dir=tmp_path / "raw", runs_dir=tmp_path / "runs"), web_dist=tmp_path / "no"))
    assert client.get("/api/friends").status_code == 404
    assert client.get("/api/trips").status_code == 404


def test_request_accept_and_see_trips(beta, grid):
    run, tid = _save(beta, grid)
    _befriend(beta)
    items = beta.get("/api/friends/trips", as_=B).json()
    assert [(i["owner"]["login"], i["name"], i["trip_id"]) for i in items] == [(A, "Loop", tid)]
    assert items[0]["summary"]["length_m"] > 0
    r = beta.get(f"/api/friends/trips/{A}/{tid}", as_=B)
    assert r.status_code == 200
    body = r.json()
    assert body["candidate"]["pieces"] and body["name"] == "Loop" and body["owner"]["login"] == A
    assert "request" not in body and "search" not in body and "suggestion" not in body["candidate"]
    assert beta.get(f"/api/runs/{run['run_id']}", as_=B).status_code == 404  # the run itself stays private
    mine = beta.get("/api/trips", as_=A).json()
    assert [(t["trip_id"], t["visible"], t["n"]) for t in mine] == [(tid, True, 1)]
    friends = beta.get("/api/friends", as_=B).json()
    assert [f["login"] for f in friends["friends"]] == [A] and friends["incoming"] == friends["outgoing"] == []


def test_decline_and_stranger_look_pending(beta):
    assert beta.post("/api/friends/requests", {"login": "z@x.com"}, as_=A).json() == {"ok": True}
    assert beta.post("/api/friends/requests", {"login": "B@x.com"}, as_=A).json() == {"ok": True}
    assert [i["login"] for i in beta.get("/api/friends", as_=B).json()["incoming"]] == [A]
    assert beta.post(f"/api/friends/requests/{A}/decline", {}, as_=B).status_code == 200
    assert beta.get("/api/friends", as_=B).json()["incoming"] == []
    assert [o["login"] for o in beta.get("/api/friends", as_=A).json()["outgoing"]] == [B, "z@x.com"]
    assert beta.post("/api/friends/requests", {"login": A}, as_=A).status_code == 400
    assert beta.post("/api/friends/requests", {"login": "not-an-email"}, as_=A).status_code == 400
    assert beta.post("/api/friends/requests", {}, as_=A).status_code == 400
    assert beta.post(f"/api/friends/requests/{A}/accept", {}, as_=B).status_code == 404  # declined: nothing to accept
    assert beta.call("delete", "/api/friends/requests/z@x.com", A).status_code == 200
    assert beta.call("delete", "/api/friends/requests/z@x.com", A).status_code == 404


def test_private_and_unfriended_trips_404(beta, grid):
    run, tid = _save(beta, grid)
    _befriend(beta)
    paths = [f"/api/friends/trips/{A}/{tid}", f"/api/friends/trips/{A}/{tid}.gpx"]
    assert beta.call("patch", f"/api/trips/{tid}", A, json={"visible": False}).status_code == 200
    for p in paths:
        r = beta.get(p, as_=B)
        assert r.status_code == 404 and r.json()["error"].startswith("No trip")
    assert beta.post(f"/api/friends/trips/{A}/{tid}/copy", {}, as_=B).status_code == 404
    assert beta.get("/api/friends/trips", as_=B).json() == []
    assert beta.get(f"/api/friends/trips/{A}/{tid}", as_=A).status_code == 200  # your own, even private
    beta.call("patch", f"/api/trips/{tid}", A, json={"visible": True})
    assert beta.get(paths[0], as_=B).status_code == 200
    assert beta.call("delete", f"/api/friends/{A}", B).status_code == 200
    assert beta.get(paths[0], as_=B).status_code == 404
    assert beta.get("/api/friends/trips", as_=B).json() == []
    assert beta.call("delete", f"/api/friends/{A}", B).status_code == 404


def test_stranger_trip_404(beta, grid):
    run, tid = _save(beta, grid)
    assert beta.get(f"/api/friends/trips/{A}/{tid}", as_=B).status_code == 404
    assert beta.get(f"/api/friends/trips/{A}/{tid}", as_=OWNER).status_code == 404  # the owner gets no peek


def _set_users(client, env, users):
    env.write_text(f"BACKCOUNTRY_USERS={users}\n")
    later = time.time() + 5
    os.utime(env, (later, later))
    client.app.state.allowlist._checked = None


def test_removed_friend_vanishes(beta_settings, grid, tmp_path):
    env = tmp_path / ".env"
    env.write_text("BACKCOUNTRY_USERS=a@x.com,b@x.com\n")
    beta = BetaClient(dataclasses.replace(beta_settings, users=frozenset(), users_file=env))
    run, tid = _save(beta, grid)
    _befriend(beta)
    _set_users(beta, env, "b@x.com")
    assert beta.get("/api/friends", as_=B).json()["friends"] == []
    assert beta.get("/api/friends/trips", as_=B).json() == []
    assert beta.get(f"/api/friends/trips/{A}/{tid}", as_=B).status_code == 404
    _set_users(beta, env, "a@x.com,b@x.com")
    assert [f["login"] for f in beta.get("/api/friends", as_=B).json()["friends"]] == [A]


def test_missing_run_hidden_from_friends(beta, grid):
    run, tid = _save(beta, grid)
    _befriend(beta)
    (beta.settings.runs_dir / f"{run['run_id']}.json").unlink()
    mine = beta.get("/api/trips", as_=A).json()
    assert mine[0]["trip_id"] == tid and mine[0]["summary"] is None
    assert beta.get("/api/friends/trips", as_=B).json() == []
    assert beta.get(f"/api/friends/trips/{A}/{tid}", as_=B).status_code == 404


def test_put_needs_own_run_and_candidate(beta, grid):
    run = beta.plan(A, grid)
    rid = run["run_id"]
    assert beta.call("put", f"/api/trips/{rid}-1", B, json={"name": "x"}).status_code == 404
    assert beta.call("put", f"/api/trips/{rid}-9", A, json={"name": "x"}).status_code == 404
    assert beta.call("put", "/api/trips/..%2Fx", A, json={"name": "x"}).status_code == 404
    assert beta.call("put", "/api/trips/20260101T000000Z-abcd-1", A, json={"name": "x"}).status_code == 404
    assert beta.call("put", f"/api/trips/{rid}-1", A, json={"name": 5}).status_code == 400
    r = beta.call("put", f"/api/trips/{rid}-1", A, json={"name": "x", "visible": False})
    assert r.status_code == 200 and r.json()["visible"] is False
    assert beta.call("patch", f"/api/trips/{rid}-1", A, json={"visible": "yes"}).status_code == 400
    assert beta.call("patch", f"/api/trips/{rid}-2", A, json={"visible": True}).status_code == 404
    assert beta.call("delete", f"/api/trips/{rid}-1", A).status_code == 200
    assert beta.call("delete", f"/api/trips/{rid}-1", A).status_code == 404


def test_friend_gpx_and_copy(beta, grid):
    run, tid = _save(beta, grid, name="Loop: Bear/Rocks")
    _befriend(beta)
    r = beta.get(f"/api/friends/trips/{A}/{tid}.gpx", as_=B)
    assert r.status_code == 200 and r.headers["content-type"].startswith("application/gpx+xml")
    disp = r.headers["content-disposition"]
    assert run["run_id"] not in disp and "Loop" in disp and "/" not in disp.split("filename=")[1]
    own = beta.get(f"/api/runs/{run['run_id']}/candidates/1.gpx?day=1", as_=A).status_code  # same days as the run's
    assert beta.get(f"/api/friends/trips/{A}/{tid}.gpx?day=1", as_=B).status_code == own
    assert beta.get(f"/api/friends/trips/{A}/{tid}.gpx?day=9", as_=B).status_code == 404
    r = beta.post(f"/api/friends/trips/{A}/{tid}/copy", {}, as_=B)
    assert r.status_code == 200
    new = r.json()["run_id"]
    copy = beta.get(f"/api/runs/{new}", as_=B)
    assert copy.status_code == 200
    body = copy.json()
    assert body["copied_from"] == {"name": A} and len(body["candidates"]) == 1
    assert beta.get(f"/api/runs/{new}", as_=A).status_code == 404
    assert beta.get(f"/api/runs/{new}/candidates/1.gpx", as_=B).status_code == 200


def test_names_recorded_from_tailscale(beta):
    beta.call("get", "/api/me", A, headers={"Tailscale-User-Name": "Sam"})
    _befriend(beta)
    friends = beta.get("/api/friends", as_=B).json()["friends"]
    assert friends == [{"login": A, "name": "Sam"}]


def test_access_log_uses_templates(beta, grid):
    run, tid = _save(beta, grid)
    _befriend(beta)
    beta.get(f"/api/friends/trips/{A}/{tid}", as_=B)
    beta.get(f"/api/friends/trips/{A}/{tid}", as_="c@x.com")  # refused: still logged by template
    text = (beta.settings.logs_dir / "access.log").read_text()
    assert "/api/friends/trips/{owner}/{trip_id}" in text
    assert "a@x.com/" not in text and tid not in text


@pytest.mark.parametrize("method,path", [("post", "/api/friends/requests"), ("put", "/api/trips/x-1"),
                                         ("patch", "/api/trips/x-1"), ("delete", "/api/friends/a@x.com")])
def test_writes_need_the_apps_origin(beta, method, path):
    r = beta.call(method, path, B, headers={"Origin": "https://evil.example"}, json={})
    assert r.status_code == 403


def test_private_if_new_keeps_an_existing_trips_setting(beta, grid):
    run = beta.plan(A, grid)
    tid = f"{run['run_id']}-1"
    r = beta.call("put", f"/api/trips/{tid}", A, json={"name": "Old", "visible_if_new": False})
    assert r.status_code == 200 and r.json()["visible"] is False  # a trip uploaded once from a phone: private
    beta.call("patch", f"/api/trips/{tid}", A, json={"visible": True})
    r = beta.call("put", f"/api/trips/{tid}", A, json={"name": "Old", "visible_if_new": False})  # the second phone
    assert r.json()["visible"] is True
    assert beta.call("put", f"/api/trips/{tid}", A, json={"name": "x", "visible_if_new": "no"}).status_code == 400
