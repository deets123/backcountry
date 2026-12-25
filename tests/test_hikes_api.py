"""The hike log over HTTP (contract section 2). The answers in the contract are the fixtures: a renamed field fails."""

import json
import uuid
from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient

from backcountry.api.app import create_app
from backcountry.api.store import Settings
from conftest import BetaClient

HIKE_KEYS = {"hike_id", "name", "region", "region_name", "kind", "level", "started_on", "finished_on", "nights",
             "complete", "length_m", "gain_ft", "days", "walked_m", "day_ends_m", "trip"}
DAY_KEYS = {"index", "length_m", "gain_ft", "profile"}
TOTAL_KEYS = {"hikes", "length_m", "gain_ft", "gain_unknown", "nights", "areas", "longest_day_m", "hardest"}
FT = 3.28084


def ramp_candidate(index=1, level="hard", known=True):
    """A 30 km, 3-day loop climbing 300 m over its first 15 km, then flat. The plan's own day climbing is set apart
    from what the profile gives, so a test can tell which one an answer used."""
    d = [i * 30.0 for i in range(1001)]
    z = [1000.0 + min(x, 15000.0) / 50.0 + (1.5 if i % 2 else -1.5) for i, x in enumerate(d)]  # with sensor noise
    if not known:
        z[500] = None
    days = [{"index": i + 1, "start_m": i * 10000.0, "end_m": (i + 1) * 10000.0, "length_m": 10000.0,
             "gain_ft": g if known else None, "loss_ft": 0.0, "start_label": "", "end_label": "", "rating": None}
            for i, g in enumerate([600.0, 384.0, 0.0])]
    return {"index": index, "name": "Red Creek and Big Stonecoal loop", "title": "Bear Rocks to Bear Rocks (loop)",
            "kind": "loop", "level": level if known else None, "length_m": 30000.0,
            "gain_ft": 984.0 if known else None, "loss_ft": 984.0 if known else None,
            "profile": {"d_m": d, "z_m": z}, "plan": {"nights": 2, "days": days}}


def rated(cand, spans, scale=None):
    """The engine's level for these days of a candidate (its own rules, as for camps moved on a saved trip)."""
    import numpy as np

    from backcountry.difficulty import rate_stretch, trip_level
    from backcountry.elevation import FT_PER_M, cumulative_gain_loss, smooth

    d, z = cand["profile"]["d_m"], cand["profile"]["z_m"]
    g = cumulative_gain_loss(smooth(np.array(z, dtype=float)))[0] * FT_PER_M
    scale = scale or ("day_hike" if len(spans) == 1 else "backpacking")
    return trip_level([rate_stretch(d, z, cand.get("terrain") or [], a, b,
                                    float(np.interp(b, d, g) - np.interp(a, d, g)), scale) for a, b in spans])


def save_run(app, owner=None, candidates=None):
    runs = app.state.runs
    run = {"run_id": runs.new_id(), "region": "dolly_sods", "candidates": candidates or [ramp_candidate()],
           "request": {"trailhead": "bear_rocks"}, "start": {}}
    if owner:
        run["owner"] = owner
    runs.save(run)
    return run["run_id"]


def body(run_id, **kw):
    return {"run_id": run_id, "candidate": 1, "started_on": "2026-10-09", "finished_on": "2026-10-11",
            "walked_m": None, "day_ends_m": None} | kw


@pytest.fixture
def settings(tmp_path, grid):
    raw_dir = tmp_path / "raw" / "dolly_sods"
    raw_dir.mkdir(parents=True)
    (raw_dir / "overpass_20260101T000000Z.json").write_text(json.dumps(grid.doc()))
    return Settings(raw_dir=tmp_path / "raw", runs_dir=tmp_path / "data" / "runs", regions_dir=None,
                    area_thread=False)


@pytest.fixture
def app(settings):
    return create_app(settings, web_dist=settings.runs_dir / "no-web")


@pytest.fixture
def client(app):
    return TestClient(app)


def put(client, hike_id, b):
    return client.put(f"/api/hikes/{hike_id}", json=b)


def new_id():
    return str(uuid.uuid4())


def test_the_answer_has_the_contracts_shape(app, client):
    run = save_run(app)
    hid = new_id()
    r = put(client, hid, body(run, candidate=1))
    assert r.status_code == 200, r.text
    h = r.json()
    assert set(h) == HIKE_KEYS and all(set(d) == DAY_KEYS for d in h["days"])
    assert h["hike_id"] == hid and h["name"] == "Red Creek and Big Stonecoal loop" and h["region"] == "dolly_sods"
    assert h["region_name"] and h["kind"] == "loop" and h["level"] == "hard" and h["complete"] is True
    assert h["nights"] == 2 and h["length_m"] == 30000.0 and h["gain_ft"] == 984.0
    assert [d["gain_ft"] for d in h["days"]] == [600.0, 384.0, 0.0]  # as planned: the plan's own figures
    assert h["trip"] == {"run_id": run, "candidate": 1, "available": True, "length_m": 30000.0}
    assert h["walked_m"] is None and h["day_ends_m"] is None
    assert abs(h["days"][0]["profile"][0][1] - 1000 * FT) < 6
    listed = client.get("/api/hikes").json()
    assert set(listed) == {"hikes", "totals"} and set(listed["totals"]) == TOTAL_KEYS and listed["hikes"] == [h]


def test_nights_come_from_the_dates_not_the_plan(app, client):
    h = put(client, new_id(), body(save_run(app), started_on="2026-10-09", finished_on="2026-10-09")).json()
    assert h["nights"] == 0


def test_the_same_put_twice_counts_once(app, client):
    run, hid = save_run(app), new_id()
    put(client, hid, body(run))
    put(client, hid, body(run))
    totals = client.get("/api/hikes").json()["totals"]
    assert totals["hikes"] == 1 and totals["length_m"] == 30000.0 and totals["nights"] == 2


def test_deleting_the_run_leaves_the_hike_and_totals_alone(app, client, settings):
    run, hid = save_run(app), new_id()
    put(client, hid, body(run))
    before = client.get("/api/hikes").json()
    (settings.runs_dir / f"{run}.json").unlink()
    after = client.get("/api/hikes").json()
    assert after["totals"] == before["totals"] and after["hikes"][0]["trip"]["available"] is False
    later = put(client, hid, {"started_on": "2026-10-10", "finished_on": "2026-10-11", "walked_m": None,
                              "day_ends_m": None})
    assert later.status_code == 200 and later.json()["nights"] == 1  # updating still works without the run
    again = put(client, hid, body(run, started_on="2026-10-10", finished_on="2026-10-11"))
    assert again.status_code == 200  # a retry repeating the same run still works


def test_stopping_early_counts_only_what_was_walked(app, client):
    h = put(client, new_id(), body(save_run(app), walked_m=15000.0)).json()
    assert h["complete"] is False and h["length_m"] == 15000.0
    assert h["level"] == rated(ramp_candidate(), [(0, 10000), (10000, 15000)])  # the days as walked, rated again
    assert [d["length_m"] for d in h["days"]] == [10000.0, 5000.0]
    assert abs(h["gain_ft"] - 300 * FT) < 15 and h["days"][-1]["profile"][-1][0] == 15000
    assert client.get("/api/hikes").json()["totals"]["length_m"] == 15000.0


def test_walking_all_of_it_is_complete(app, client):
    h = put(client, new_id(), body(save_run(app), walked_m=30000.0)).json()
    assert h["complete"] is True and h["level"] == "hard" and h["gain_ft"] == 984.0


def test_moved_camps_use_the_engines_climbing_not_the_thinned_profile(app, client):
    h = put(client, new_id(), body(save_run(app), day_ends_m=[5000.0, 20000.0])).json()
    assert [d["length_m"] for d in h["days"]] == [5000.0, 15000.0, 10000.0]
    gains = [d["gain_ft"] for d in h["days"]]
    assert abs(gains[0] - 100 * FT) < 15 and abs(gains[1] - 200 * FT) < 15 and abs(gains[2]) < 1
    assert h["gain_ft"] == 984.0 and h["complete"] is True


def test_unknown_climbing_is_null_and_counted_apart(app, client):
    known = put(client, new_id(), body(save_run(app))).json()
    unknown = put(client, new_id(), body(save_run(app, candidates=[ramp_candidate(known=False)]),
                                         walked_m=12000.0)).json()
    assert unknown["gain_ft"] is None and all(d["gain_ft"] is None for d in unknown["days"])
    totals = client.get("/api/hikes").json()["totals"]
    assert totals["gain_ft"] == known["gain_ft"] and totals["gain_unknown"] == 1


def test_totals(app, client):
    a = put(client, new_id(), body(save_run(app), started_on="2026-09-01", finished_on="2026-09-03")).json()
    flat = {"d_m": [i * 30.0 for i in range(1001)], "z_m": [1000.0] * 1001}
    easy = ramp_candidate(level="easy") | {"gain_ft": 2000.0, "profile": flat}  # re-rated with its camp moved: easy
    b = put(client, new_id(), body(save_run(app, candidates=[easy]), started_on="2026-10-01",
                                   finished_on="2026-10-02", day_ends_m=[25000.0])).json()
    listed = client.get("/api/hikes").json()
    assert [h["hike_id"] for h in listed["hikes"]] == [b["hike_id"], a["hike_id"]]  # newest first
    t = listed["totals"]
    assert t["hikes"] == 2 and t["length_m"] == 60000.0 and t["nights"] == 3 and t["areas"] == 1
    assert t["longest_day_m"] == 25000.0 and t["hardest"] == {"hike_id": a["hike_id"], "level": "hard"}
    assert t["gain_ft"] == 984.0 + 2000.0 and t["gain_unknown"] == 0


def test_between_equal_levels_the_one_with_more_climbing_is_hardest(app, client):
    put(client, new_id(), body(save_run(app)))
    big = put(client, new_id(), body(save_run(app, candidates=[ramp_candidate() | {"gain_ft": 3000.0}]))).json()
    assert client.get("/api/hikes").json()["totals"]["hardest"] == {"hike_id": big["hike_id"], "level": "hard"}


def test_empty_totals(client):
    assert client.get("/api/hikes").json() == {
        "hikes": [], "totals": {"hikes": 0, "length_m": 0, "gain_ft": 0, "gain_unknown": 0, "nights": 0, "areas": 0,
                                "longest_day_m": None, "hardest": None}}


@pytest.mark.parametrize("change, field", [
    ({"finished_on": "2026-10-08"}, "finished_on"),
    ({"started_on": "10/09/2026"}, "started_on"),
    ({"started_on": (date.today() + timedelta(days=3)).isoformat(),
      "finished_on": (date.today() + timedelta(days=4)).isoformat()}, "started_on"),
    ({"walked_m": 0}, "walked_m"),
    ({"walked_m": 30001}, "walked_m"),
    ({"walked_m": "far"}, "walked_m"),
    ({"day_ends_m": [20000.0, 5000.0]}, "day_ends_m"),
    ({"day_ends_m": [30000.0]}, "day_ends_m"),
    ({"walked_m": 10000.0, "day_ends_m": [12000.0]}, "day_ends_m"),
    ({"candidate": 2}, "candidate"),
    ({"candidate": "1"}, "candidate"),
])
def test_bad_settings_are_400_on_their_field(app, client, change, field):
    r = put(client, new_id(), body(save_run(app)) | change)
    assert r.status_code == 400 and r.json()["field"] == field, r.text


def test_a_new_hike_needs_a_run_and_a_uuid(app, client):
    r = put(client, new_id(), {"started_on": "2026-10-09", "finished_on": "2026-10-09"})
    assert r.status_code == 400 and r.json()["field"] == "run_id"
    r = put(client, "not-a-uuid", body(save_run(app)))
    assert r.status_code == 400 and r.json()["field"] == "hike_id"
    assert put(client, new_id(), body("20261202T023354Z-c1ef")).status_code == 404  # no such run
    assert client.delete("/api/hikes/not-a-uuid").status_code == 404


def test_today_and_tomorrow_are_allowed(app, client):
    tomorrow = (date.today() + timedelta(days=1)).isoformat()
    assert put(client, new_id(), body(save_run(app), started_on=tomorrow, finished_on=tomorrow)).status_code == 200


def test_delete(app, client):
    hid = new_id()
    put(client, hid, body(save_run(app)))
    assert client.delete(f"/api/hikes/{hid}").json() == {"ok": True}
    assert client.delete(f"/api/hikes/{hid}").status_code == 404
    assert client.get("/api/hikes").json()["totals"]["hikes"] == 0


def test_at_most_1000_hikes(app, client, monkeypatch):
    from backcountry.api import hikes

    monkeypatch.setattr(hikes, "MAX_HIKES", 2)
    run = save_run(app)
    ids = [new_id() for _ in range(3)]
    assert put(client, ids[0], body(run)).status_code == 200
    assert put(client, ids[1], body(run)).status_code == 200
    assert put(client, ids[2], body(run)).status_code == 400
    assert put(client, ids[1], body(run, finished_on="2026-10-12")).status_code == 200  # an update still works


def test_beta_off_stores_under_local_in_data_hikes(app, client, settings):
    put(client, new_id(), body(save_run(app)))
    stored = json.loads((settings.runs_dir.parent / "hikes.json").read_text())
    assert list(stored) == ["local"]


def test_one_person_cant_read_change_or_delete_anothers_hikes(beta_settings):
    beta = BetaClient(beta_settings)
    run = save_run(beta.app, owner="a@x.com")
    hid = new_id()
    r = beta.call("put", f"/api/hikes/{hid}", as_="a@x.com", json=body(run))
    assert r.status_code == 200
    assert beta.get("/api/hikes", as_="b@x.com").json()["hikes"] == []
    assert beta.call("delete", f"/api/hikes/{hid}", as_="b@x.com").status_code == 404
    # b sending a's hike id makes b's own hike (b can't use a's run), and never touches a's
    assert beta.call("put", f"/api/hikes/{hid}", as_="b@x.com", json=body(run)).status_code == 404
    edit = {"started_on": "2026-10-01", "finished_on": "2026-10-01"}
    assert beta.call("put", f"/api/hikes/{hid}", as_="b@x.com", json=edit).status_code == 400
    mine = beta.get("/api/hikes", as_="a@x.com").json()["hikes"]
    assert len(mine) == 1 and mine[0]["started_on"] == "2026-10-09"
    assert (beta_settings.beta_dir / "hikes.json").exists()


def test_no_friends_route_returns_hikes(beta_settings):
    beta = BetaClient(beta_settings)
    run = save_run(beta.app, owner="a@x.com")
    beta.call("put", f"/api/hikes/{new_id()}", as_="a@x.com", json=body(run))
    assert beta.post("/api/friends/requests", {"login": "b@x.com"}, as_="a@x.com").status_code == 200
    assert beta.post("/api/friends/requests/a@x.com/accept", {}, as_="b@x.com").status_code == 200
    for route in beta.app.routes:
        path = getattr(route, "path", "")
        if path.startswith("/api/friends") and "GET" in getattr(route, "methods", set()) and "{" not in path:
            assert "Red Creek" not in beta.get(path, as_="b@x.com").text


def test_a_real_planned_run_can_be_logged(app, client, grid):
    r = client.post("/api/regions/dolly_sods/generate", json={"trailhead": str(grid.ids["g00"]), "total": "2.4-5.1"})
    run = r.json()
    h = put(client, new_id(), body(run["run_id"], started_on="2026-10-09", finished_on="2026-10-09")).json()
    c = run["candidates"][0]
    assert h["name"] == c["name"] and h["length_m"] == c["length_m"] and h["gain_ft"] is None  # the grid has no DEM
    assert h["days"][0]["profile"][0][1] is None
    half = put(client, new_id(), body(run["run_id"], walked_m=c["length_m"] / 2, started_on="2026-10-09",
                                      finished_on="2026-10-09")).json()
    assert half["gain_ft"] is None and half["complete"] is False


# --- review fixes ----------------------------------------------------------------


@pytest.mark.parametrize("change", [{"walked_m": 10 ** 20}, {"day_ends_m": [10 ** 20]}])
def test_a_huge_number_is_a_400_not_a_500(app, change):
    c = TestClient(app, raise_server_exceptions=False)
    r = put(c, new_id(), body(save_run(app)) | change)
    assert r.status_code == 400 and r.json()["field"] == next(iter(change))


def test_an_unreadable_hike_file_is_never_written_over(app, settings):
    c = TestClient(app, raise_server_exceptions=False)
    path = settings.runs_dir.parent / "hikes.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text('{"local": {"x": ')  # cut short, as a crash mid-write could leave it
    assert put(c, new_id(), body(save_run(app))).status_code >= 500
    assert c.delete(f"/api/hikes/{new_id()}").status_code >= 500
    assert path.read_text() == '{"local": {"x": '  # everyone's history is still there to recover


def test_changing_the_option_without_the_run_is_a_400(app, client):
    run, hid = save_run(app, candidates=[ramp_candidate(1), ramp_candidate(2)]), new_id()
    put(client, hid, body(run))
    r = put(client, hid, {"candidate": 2, "started_on": "2026-10-09", "finished_on": "2026-10-11"})
    assert r.status_code == 400 and r.json()["field"] == "run_id"
    assert put(client, hid, body(run, candidate=2)).json()["trip"]["candidate"] == 2


# --- PR 21 review fixes ------------------------------------------------------------


def test_a_damaged_file_is_a_plain_5xx_not_an_empty_history(app, settings):
    c = TestClient(app, raise_server_exceptions=False)
    run, hid = save_run(app), new_id()
    put(c, hid, body(run))
    path = settings.runs_dir.parent / "hikes.json"
    path.write_text(path.read_text()[:-20])  # the end cut off
    r = c.get("/api/hikes")
    assert r.status_code == 503 and "can't be read" in r.json()["error"]
    r = put(c, hid, {"started_on": "2026-10-10", "finished_on": "2026-10-11"})  # a queued edit: retried, not dropped
    assert r.status_code == 503


def test_logging_the_planned_camps_gives_the_plans_climbing_back(app, client):
    import math

    import numpy as np

    from backcountry.elevation import FT_PER_M, cumulative_gain_loss, smooth

    d = [i * 30.0 for i in range(1001)]
    z = [1000.0 + 100.0 * math.sin(x / 1500.0) for x in d]  # rolling hills: thinning would bend the climbing
    g = cumulative_gain_loss(smooth(np.array(z)))[0] * FT_PER_M
    ends = [337, 661]  # camps on profile points, as the day splitter puts them
    spans = list(zip([0] + ends, ends + [1000]))
    cand = ramp_candidate() | {"profile": {"d_m": d, "z_m": z}, "gain_ft": float(g[-1]), "plan": {"nights": 2, "days": [
        {"index": i + 1, "start_m": d[a], "end_m": d[b], "length_m": d[b] - d[a], "gain_ft": float(g[b] - g[a])}
        for i, (a, b) in enumerate(spans)]}}
    h = put(client, new_id(), body(save_run(app, candidates=[cand]), day_ends_m=[d[e] for e in ends])).json()
    planned = [float(g[b] - g[a]) for a, b in spans]
    assert [round(x["gain_ft"], 1) for x in h["days"]] == [round(p, 1) for p in planned]


def test_a_changed_trip_is_rated_as_it_was_walked(app, client):
    hills = ramp_candidate() | {"terrain": [{"start_m": 2000.0, "end_m": 2600.0, "reason": "scramble"}]}
    run = save_run(app, candidates=[hills])
    one_day = put(client, new_id(), body(run, day_ends_m=[])).json()  # all 3 planned days in one
    assert one_day["level"] == rated(hills, [(0, 30000)]) and one_day["level"] is not None
    moved = put(client, new_id(), body(run, day_ends_m=[1000.0, 20000.0])).json()
    assert moved["level"] == rated(hills, [(0, 1000), (1000, 20000), (20000, 30000)])
    assert moved["level"] in ("hard", "strenuous")  # the scramble is in day 2: tagged terrain is at least hard
    early = put(client, new_id(), body(run, walked_m=1500.0)).json()  # turned back before the scramble
    assert early["level"] == rated(hills, [(0, 1500)])
    planned = put(client, new_id(), body(run)).json()
    assert planned["level"] == "hard"  # walked as planned: the trip's own level


def test_an_unknown_climb_has_no_level_when_changed(app, client):
    run = save_run(app, candidates=[ramp_candidate(known=False)])
    assert put(client, new_id(), body(run, walked_m=12000.0)).json()["level"] is None
    assert put(client, new_id(), body(run, day_ends_m=[12000.0])).json()["level"] is None


def test_a_backpacking_trip_stopped_on_day_1_stays_on_the_backpacking_scale(app, client):
    """Second review of PR 21: one day walked with a full pack is still a backpacking day."""
    h = put(client, new_id(), body(save_run(app), walked_m=6000.0)).json()
    assert h["level"] == rated(ramp_candidate(), [(0, 6000)], "backpacking") == "moderate"
    assert rated(ramp_candidate(), [(0, 6000)], "day_hike") == "easy"  # the day-hike scale would have said easy
    day = put(client, new_id(), body(save_run(app), day_ends_m=[])).json()  # all of it as one day, no camp
    assert day["level"] == rated(ramp_candidate(), [(0, 30000)], "day_hike")


# --- deferred minors (2026-12-24) ------------------------------------------------------------------------------


def test_a_malformed_record_is_skipped_not_a_500(app, client, settings):
    put(client, new_id(), body(save_run(app)))
    path = settings.runs_dir.parent / "hikes.json"
    data = json.loads(path.read_text())
    data["local"]["bad"] = {"started_on": "2026-10-01"}  # edited by hand: no trip copy
    path.write_text(json.dumps(data))
    r = client.get("/api/hikes")
    assert r.status_code == 200 and len(r.json()["hikes"]) == 1


def test_stopping_just_past_a_camp_doesnt_make_a_tiny_day(app, client):
    h = put(client, new_id(), body(save_run(app), walked_m=10030.0)).json()  # 30 m past camp 1
    assert [d["length_m"] for d in h["days"]] == [10030.0] and h["length_m"] == 10030.0
    far = put(client, new_id(), body(save_run(app), walked_m=10500.0)).json()
    assert len(far["days"]) == 2


def test_a_trip_is_available_when_its_run_exists_even_if_the_index_lost_it(app, client, settings):
    run, hid = save_run(app), new_id()
    put(client, hid, body(run))
    (settings.runs_dir / "index.json").write_text("{}")  # the index lost it; the run file is still there
    assert client.get("/api/hikes").json()["hikes"][0]["trip"]["available"] is True


@pytest.mark.parametrize("damage", [lambda r: r["snap"].pop("gain_ft"), lambda r: r["snap"].__setitem__("days", [1]),
                                    lambda r: r.__setitem__("started_on", "x"),
                                    lambda r: r.__setitem__("started_on", None),
                                    lambda r: r.__setitem__("run_id", [])])
def test_other_hand_damage_is_skipped_too(app, client, settings, damage):
    put(client, new_id(), body(save_run(app)))
    put(client, new_id(), body(save_run(app)))
    path = settings.runs_dir.parent / "hikes.json"
    data = json.loads(path.read_text())
    damage(next(iter(data["local"].values())))
    path.write_text(json.dumps(data))
    r = client.get("/api/hikes")
    assert r.status_code == 200 and len(r.json()["hikes"]) == 1


def test_a_log_where_no_record_can_be_read_is_a_503_not_empty(app, client, settings, caplog):
    for _ in range(3):
        put(client, new_id(), body(save_run(app)))
    path = settings.runs_dir.parent / "hikes.json"
    data = json.loads(path.read_text())
    for rec in data["local"].values():
        rec["snap"].pop("gain_ft")
    path.write_text(json.dumps(data))
    c = TestClient(app, raise_server_exceptions=False)
    r = c.get("/api/hikes")
    assert r.status_code == 503 and "can't be read" in r.json()["error"]
    assert "3 hike records couldn't be read" in caplog.text


def test_one_unreadable_record_among_good_ones_is_skipped_and_logged(app, client, settings, caplog):
    put(client, new_id(), body(save_run(app)))
    put(client, new_id(), body(save_run(app)))
    path = settings.runs_dir.parent / "hikes.json"
    data = json.loads(path.read_text())
    next(iter(data["local"].values()))["snap"].pop("gain_ft")
    path.write_text(json.dumps(data))
    assert len(client.get("/api/hikes").json()["hikes"]) == 1 and "1 hike record couldn't be read" in caplog.text


# --- what was walked, so a hike can be edited from another device (milestone 5, Stats) --------------------------


@pytest.mark.parametrize("gone", [False, True])
@pytest.mark.parametrize("walk", [{}, {"day_ends_m": [5000.0, 20000.0]}, {"walked_m": 15000.0}, {"walked_m": 10050.0},
                                  {"walked_m": 15000.0, "day_ends_m": [4000.0]}, {"day_ends_m": []}])
def test_sending_a_listed_hike_back_with_other_dates_changes_only_the_dates(app, client, settings, walk, gone):
    run, hid = save_run(app), new_id()
    put(client, hid, body(run) | walk)
    if gone:
        (settings.runs_dir / f"{run}.json").unlink()
    was = client.get("/api/hikes").json()["hikes"][0]
    assert was["walked_m"] == walk.get("walked_m") and was["day_ends_m"] == walk.get("day_ends_m")
    r = put(client, hid, {"run_id": was["trip"]["run_id"], "candidate": was["trip"]["candidate"], "walked_m": was["walked_m"],
                          "day_ends_m": was["day_ends_m"], "started_on": "2026-09-01", "finished_on": "2026-09-05"})
    assert r.status_code == 200, r.text
    assert r.json() == was | {"started_on": "2026-09-01", "finished_on": "2026-09-05", "nights": 4}


def test_a_hike_that_stopped_early_still_says_how_long_the_trip_is(app, client):
    h = put(client, new_id(), body(save_run(app), walked_m=12000.0)).json()
    assert h["length_m"] == 12000.0 and h["trip"]["length_m"] == 30000.0


def test_the_web_apps_fixture_matches_what_the_server_answers(client, grid):
    from hikelog_fixture import FIXTURE, KEEP, build
    from test_resplit_fixture import _rounded

    assert FIXTURE.exists(), "run `uv run python tests/hikelog_fixture.py`"
    stored = json.loads(FIXTURE.read_text())
    now = json.loads(json.dumps(build(stored["run"])))
    assert _rounded(stored) == _rounded(now)
    planned = client.post("/api/regions/dolly_sods/generate", json={"trailhead": str(grid.ids["g00"]), "total": "2.4-5.1"})
    assert set(KEEP) <= set(planned.json()["candidates"][0])  # trips still look like the ones in the file
    cases = {c["name"]: c["answer"] for c in now["cases"]}
    assert len(cases) == 6 and cases["no elevation"]["gain_ft"] is None and cases["as planned"]["gain_ft"] > 300
    assert len(cases["camps moved"]["days"]) == 3 and len(cases["stopped 50 m past a camp"]["days"]) == 1
    assert len(cases["day hike"]["days"]) == 1 and cases["stopped early"]["complete"] is False
    assert len({c["level"] for c in cases.values()}) >= 3  # more than one level, and unknown
