"""Private beta: areas stay searchable for everyone, built fairly (one each at a time), and friends can't fill the
disk or see where each other plan."""

import pytest

from backcountry.api.area_worker import DEFAULT_LIMITS
from backcountry.api.beta import RecentAreas
from backcountry.api.store import Settings
from conftest import BETA_HOST, BETA_OWNER, BetaClient


class FakeDem:
    def __call__(self, region, bounds, **kw):
        pass


@pytest.fixture
def areas_beta(tmp_path, index_path):
    s = Settings(raw_dir=tmp_path / "raw", runs_dir=tmp_path / "runs", areas_dir=tmp_path / "areas",
                 osm_dir=index_path.parent, area_thread=False, area_limits={"max_queue": 3, "per_hour": 20, "disk_gb": 40.0},
                 beta=True, owner=BETA_OWNER, users=frozenset({"a@x.com", "b@x.com"}), host=BETA_HOST,
                 beta_dir=tmp_path / "beta", logs_dir=tmp_path / "logs")
    return BetaClient(s, dem_fetch=FakeDem())


def _open(c, ref, as_):
    body = {"box": ref} if isinstance(ref, list) else {"ref": ref}
    return c.post("/api/areas", body, as_=as_)


BOX = [-149.75, 10.75, -149.65, 10.85]


def test_global_hourly_cap_is_20():
    assert DEFAULT_LIMITS["per_hour"] == 20


def test_friend_one_area_at_a_time_ready_areas_free(areas_beta):
    c = areas_beta
    assert _open(c, "relation/3003", "a@x.com").json()["status"] == "queued"
    assert _open(c, "relation/3003", "a@x.com").status_code == 200  # the same one again: just its status
    busy = _open(c, "relation/3004", "a@x.com")
    assert busy.status_code == 429 and busy.json()["error"].startswith("You already have an area being set up.")
    assert _open(c, "relation/3004", "b@x.com").status_code == 200  # another friend takes their turn
    c.app.state.areas.run_pending()
    assert _open(c, BOX, "a@x.com").json()["status"] == "queued"  # theirs is ready: free again
    assert _open(c, "relation/3004", "a@x.com").json()["status"] == "ready"  # ready areas never count


def test_owner_is_not_held_to_one_at_a_time(areas_beta):
    c = areas_beta
    assert _open(c, "relation/3003", "me@x.com").status_code == 200
    assert _open(c, "relation/3004", "me@x.com").status_code == 200


def _plan_in(c, area_id, as_):
    ths = c.get(f"/api/regions/{area_id}/trailheads", as_=as_).json()["trailheads"]
    th = next(t for t in ths if "osm_trailhead" in (t.get("kinds") or []))
    r = c.post(f"/api/regions/{area_id}/generate", {"trailhead": th["id"], "total": "20-32", "nights": 1, "daily": "8-20",
                                                     "type": "loop"}, as_=as_)
    assert r.status_code == 200, r.text
    return r.json()["run_id"]


def test_friend_runs_do_not_pin_areas_owner_runs_do(areas_beta, tmp_path):
    c = areas_beta
    friends = _open(c, "relation/3003", "a@x.com").json()["area_id"]
    owners = _open(c, "relation/3004", "me@x.com").json()["area_id"]
    c.app.state.areas.run_pending()
    _plan_in(c, friends, "a@x.com")
    c.app.state.areas.status.clear()
    c.app.state.regions.forget(friends)
    c.app.state.regions.forget(owners)
    w = c.app.state.areas
    w.protected = lambda: set()
    w.limits["disk_gb"] = 0.0
    try:
        w._make_room()
    except Exception:
        pass  # still over budget: the owner's area stays
    assert not (tmp_path / "raw" / friends).exists() and (tmp_path / "areas" / f"{friends}.yaml").exists()
    # the owner's area has no run here; protect it the way an owner's recent open does
    assert w.pins({"owner": None}) and not w.pins({"owner": "a@x.com"})


def test_owner_recent_areas_are_never_evicted(areas_beta, tmp_path):
    c = areas_beta
    owners = _open(c, "relation/3004", "me@x.com").json()["area_id"]
    c.app.state.areas.run_pending()
    c.app.state.areas.status.clear()
    c.app.state.regions.forget(owners)
    w = c.app.state.areas
    assert owners in w.protected()  # opened by the owner just now
    w.limits["disk_gb"] = 0.0
    try:
        w._make_room()
    except Exception:
        pass
    assert (tmp_path / "raw" / owners).exists()


def test_recent_areas_are_per_person(areas_beta):
    c = areas_beta
    area = _open(c, "relation/3003", "a@x.com").json()["area_id"]
    c.app.state.areas.run_pending()
    assert [x["id"] for x in c.get("/api/regions", as_="b@x.com").json()["recent_areas"]] == []
    assert [x["id"] for x in c.get("/api/regions", as_="a@x.com").json()["recent_areas"]] == [area]
    assert [x["id"] for x in c.get("/api/regions", as_="me@x.com").json()["recent_areas"]] == [area]  # the owner's server


def test_evicted_friend_area_is_set_up_again_on_reopen(areas_beta, tmp_path):
    c = areas_beta
    area = _open(c, "relation/3003", "a@x.com").json()["area_id"]
    c.app.state.areas.run_pending()
    rid = _plan_in(c, area, "a@x.com")
    w = c.app.state.areas
    w.status.clear()
    c.app.state.regions.forget(area)
    w.limits["disk_gb"] = 0.0
    try:
        w._make_room()
    except Exception:
        pass
    assert not (tmp_path / "raw" / area).exists()
    w.limits["disk_gb"] = 40.0
    r = c.get(f"/api/runs/{rid}/notices", as_="a@x.com")
    assert r.status_code == 503 and r.json()["error"] == "This trip's area is being set up again. Try again in a minute or two."
    assert w.status[area]["status"] == "queued"
    w.run_pending()
    assert c.get(f"/api/runs/{rid}/notices", as_="a@x.com").status_code == 200


def test_recent_record_round_trips(tmp_path):
    t = [1000.0]
    r = RecentAreas(tmp_path / "recent.json", wall=lambda: t[0])
    r.record("a@x.com", "x")
    t[0] = 1000.0 + 8 * 86400
    r.record("a@x.com", "y")
    again = RecentAreas(tmp_path / "recent.json", wall=lambda: t[0])
    assert again.ids("a@x.com") == {"x", "y"} and again.opened_since("a@x.com", 7 * 86400) == {"y"}
    assert again.ids("b@x.com") == set()


def test_a_rebuilt_area_without_the_trips_old_data_says_to_update(areas_beta, tmp_path):
    import json

    c = areas_beta
    area = _open(c, "relation/3003", "a@x.com").json()["area_id"]
    c.app.state.areas.run_pending()
    rid = _plan_in(c, area, "a@x.com")
    path = c.settings.runs_dir / f"{rid}.json"
    run = json.loads(path.read_text())
    run["data_cut"] = "2026-09-01"  # planned before the index was refreshed
    path.write_text(json.dumps(run))
    w = c.app.state.areas
    w.status.clear()
    c.app.state.regions.forget(area)
    w.limits["disk_gb"] = 0.0
    try:
        w._make_room()
    except Exception:
        pass
    w.limits["disk_gb"] = 40.0
    body = {"run_id": rid, "candidate": 1, "message": "hi"}
    assert c.post("/api/chat", body, as_="a@x.com").status_code == 503  # being set up again
    w.run_pending()
    r = c.post("/api/chat", body, as_="a@x.com")
    assert r.status_code == 409
    assert r.json()["error"] == ("This trip was planned on trail data from 2026-09-01, which is no longer on the server. "
                                 "Update the trip to the newer trail data to keep using it here.")


def test_opening_an_area_from_the_recent_list_counts_as_a_visit(areas_beta):
    c = areas_beta
    area = _open(c, "relation/3004", "a@x.com").json()["area_id"]
    c.app.state.areas.run_pending()
    assert area not in c.app.state.areas.protected()
    assert c.get(f"/api/regions/{area}/trailheads", as_="me@x.com").status_code == 200  # what pickRegion asks first
    assert area in c.app.state.areas.protected()
    assert c.get("/api/regions/no-such-area/trailheads", as_="me@x.com").status_code == 404
    assert "no-such-area" not in c.app.state.recent.ids("me@x.com")
