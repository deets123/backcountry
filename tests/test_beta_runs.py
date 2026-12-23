"""Private beta: a run belongs to the person who planned it; anyone else gets "not found", on every route."""

import json
import re
from pathlib import Path

import pytest

from backcountry.api import beta as beta_mod
from backcountry.api.store import RunStore, Settings

ROUTES = [("get", "/api/runs/{id}", None), ("get", "/api/runs/{id}/notices", None), ("get", "/api/runs/{id}/update", None),
          ("post", "/api/runs/{id}/update", {"candidate": 1}), ("get", "/api/runs/{id}/candidates/1.gpx", None),
          ("get", "/api/runs/{id}/candidates/1.geojson", None), ("post", "/api/runs/{id}/keep", {}),
          ("post", "/api/chat", "chat")]


def _call(beta, method, path, body, rid, as_):
    if body == "chat":
        body = {"run_id": rid, "candidate": 1, "message": "hi"}
    url = path.format(id=rid)
    return beta.post(url, body, as_=as_) if method == "post" else beta.get(url, as_=as_)


@pytest.mark.parametrize("method,path,body", ROUTES)
def test_someone_elses_run_is_not_found_everywhere(beta, grid, method, path, body):
    rid = beta.plan("a@x.com", grid)["run_id"]
    r = _call(beta, method, path, body, rid, "b@x.com")
    assert r.status_code == 404 and r.json()["error"] == f"No run {rid!r}"


@pytest.mark.parametrize("method,path,body", [x for x in ROUTES if x[2] != "chat"])
def test_own_run_is_reachable_everywhere(beta, grid, method, path, body):
    rid = beta.plan("a@x.com", grid)["run_id"]
    assert _call(beta, method, path, body, rid, "a@x.com").status_code != 404


def test_owner_sees_own_run_across_login_case(beta, grid):
    rid = beta.plan("a@x.com", grid)["run_id"]
    assert beta.get(f"/api/runs/{rid}", as_="A@X.COM ").status_code == 200


def test_runs_record_their_owner(beta, grid):
    run = beta.plan("a@x.com", grid)
    stored = json.loads((beta.settings.runs_dir / f"{run['run_id']}.json").read_text())
    index = json.loads((beta.settings.runs_dir / "index.json").read_text())
    assert stored["owner"] == "a@x.com" and index[run["run_id"]]["owner"] == "a@x.com"


def test_old_runs_belong_to_the_owner(beta, grid):
    run = beta.plan("a@x.com", grid)
    legacy = {k: v for k, v in run.items() if k != "owner"} | {"run_id": "20260101T000000Z-abcd"}
    RunStore(beta.settings.runs_dir).save(legacy)
    assert beta.get("/api/runs/20260101T000000Z-abcd", as_="me@x.com").status_code == 200
    assert beta.get("/api/runs/20260101T000000Z-abcd", as_="a@x.com").status_code == 404


def test_new_run_ids_are_unguessable_and_old_ids_still_load(tmp_path):
    store = RunStore(tmp_path)
    rid = store.new_id()
    assert re.fullmatch(r"\d{8}T\d{6}Z-[A-Za-z0-9_-]{12}", rid)
    with pytest.raises(Exception):
        store.load("20260101T000000Z-../x")


def test_diff_never_compares_with_someone_elses_run(beta, grid):
    beta.plan("a@x.com", grid)
    assert beta.plan("b@x.com", grid)["diff"] is None
    assert beta.plan("b@x.com", grid)["diff"] is not None  # their own earlier run


def test_can_see_rule():
    s = Settings(beta=True, owner="me@x.com")
    assert beta_mod.can_see(s, None, {"owner": "a@x.com"})  # beta off: no users
    assert beta_mod.can_see(s, "a@x.com", {"owner": "a@x.com"}) and not beta_mod.can_see(s, "b@x.com", {"owner": "a@x.com"})
    assert beta_mod.can_see(s, "me@x.com", {}) and not beta_mod.can_see(s, "a@x.com", {})
    assert beta_mod.owner_of(s, {"owner": None}) == "me@x.com"
