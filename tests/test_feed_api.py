"""The area feed over HTTP (contract section 1). The answers in the contract are the fixtures: a renamed field fails."""

import json
import threading

import pytest
from fastapi.testclient import TestClient
from pyproj import Transformer
from shapely.geometry import Point, shape
from shapely.ops import transform

from backcountry.api.app import create_app
from backcountry.api.feeds import FEED_TTL_S
from backcountry.api.store import Settings
from backcountry.scoring import overlap
from conftest import CRS, BetaClient

FEED_KEYS = {"feed_id", "region", "region_name", "status", "page", "trips", "pages_ready", "more", "starts", "notes",
             "message", "destination"}
TRIP_KEYS = {"trip_id", "name", "kind", "length_m", "gain_ft", "loss_ft", "nights", "level", "start", "days", "misses", "nearby"}
DAY_KEYS = {"index", "length_m", "gain_ft", "loss_ft", "level", "line", "profile"}
BODY = {"kind": "backpacking", "nights": 1, "daily": [0.5, 4], "total": None, "levels": [], "type": "any",
        "max_gain_day": None, "no_roads": False, "avoid_permit": False, "camps_at_sites": False, "must_visit": [],
        "avoid": [], "destination": None}


class Clock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


@pytest.fixture
def settings(tmp_path, grid):
    raw_dir = tmp_path / "raw" / "dolly_sods"
    raw_dir.mkdir(parents=True)
    (raw_dir / "overpass_20260101T000000Z.json").write_text(json.dumps(grid.doc()))
    return Settings(raw_dir=tmp_path / "raw", runs_dir=tmp_path / "runs", regions_dir=None, area_thread=False)


@pytest.fixture
def app(settings):
    return create_app(settings, web_dist=settings.runs_dir / "no-web")


@pytest.fixture
def client(app):
    return TestClient(app)


def start(client, body=None):
    r = client.post("/api/regions/dolly_sods/feeds", json=BODY | (body or {}))
    assert r.status_code == 200, r.text
    return r.json()


def all_trips(client, feed):
    out, page = [], 1
    while True:
        body = client.get(f"/api/feeds/{feed['feed_id']}", params={"page": page}).json()
        out += body["trips"]
        if body["more"] != "yes":
            return out
        page += 1


def test_the_answer_has_the_contracts_shape(client):
    feed = start(client)
    assert set(feed) == FEED_KEYS and feed["region"] == "dolly_sods" and feed["region_name"]
    assert feed["status"] == "done" and feed["page"] == 1 and set(feed["starts"]) == {"searched", "total"}
    assert feed["notes"] == ["Levels are unknown here (no elevation data)."]
    trip = feed["trips"][0]
    assert set(trip) == TRIP_KEYS and set(trip["start"]) == {"name", "lat", "lon"} and trip["nights"] == 1
    assert all(set(d) == DAY_KEYS for d in trip["days"]) and [d["index"] for d in trip["days"]] == [1, 2]
    assert trip["level"] is None and trip["days"][0]["gain_ft"] is None  # no elevation here: unknown, never 0
    assert all(ft is None for d in trip["days"] for _, ft in d["profile"])


def test_every_line_point_lies_on_the_route(client):
    feed = start(client)
    to_utm = Transformer.from_crs("EPSG:4326", CRS, always_xy=True).transform
    for trip in all_trips(client, feed):
        run = client.post(f"/api/feeds/{feed['feed_id']}/trips/{trip['trip_id']}/open").json()
        route = transform(to_utm, shape(run["candidates"][0]["geometry"]))
        for day in trip["days"]:
            for lon, lat in day["line"]:
                assert route.distance(Point(*to_utm(lon, lat))) < 0.5
        for a, b in zip(trip["days"], trip["days"][1:]):
            assert a["line"][-1] == b["line"][0]  # neighboring days share their camp point


def test_near_copies_never_both_appear(app, client):
    feed = start(client)
    kept = app.state.feeds._feeds[feed["feed_id"]].pages.published()
    for i, a in enumerate(kept):
        for b in kept[i + 1:]:
            assert overlap(a["keys"], b["keys"], a["lengths"] | b["lengths"]) < 0.5


def test_settings_are_kept_or_listed_in_misses(client):
    feed = start(client, {"daily": [0.5, 2.5]})
    trips = all_trips(client, feed)
    assert trips
    for trip in trips:
        for day in trip["days"]:
            mi = day["length_m"] / 1609.344
            if not 0.5 - 0.01 <= mi <= 2.5 + 0.01:
                assert any(m.startswith(f"Day {day['index']} is ") for m in trip["misses"]), trip


def test_levels_leave_out_unknown_trips_only_when_asked(client):
    assert start(client, {"levels": []})["trips"]
    hard = start(client, {"levels": ["hard"]})
    assert hard["trips"] == [] and hard["more"] == "no" and "Levels are unknown" in hard["notes"][0]


def test_a_day_hike_has_one_day_and_no_nights(client):
    feed = start(client, {"kind": "day_hike", "nights": None, "daily": None, "total": [1, 4]})
    trip = feed["trips"][0]
    assert trip["nights"] == 0 and len(trip["days"]) == 1 and trip["days"][0]["length_m"] == trip["length_m"]


def test_one_way_is_refused_on_type(client):
    r = client.post("/api/regions/dolly_sods/feeds", json=BODY | {"type": "one_way"})
    assert r.status_code == 400 and r.json()["field"] == "type"
    r = client.post("/api/regions/dolly_sods/feeds", json=BODY | {"must_visit": ["No Such Trail"]})
    assert r.status_code == 400 and r.json()["field"] == "must_visit"
    assert client.post("/api/regions/mars/feeds", json=BODY).status_code == 404


def test_a_page_that_doesnt_exist_is_empty(client):
    feed = start(client)
    body = client.get(f"/api/feeds/{feed['feed_id']}", params={"page": 5}).json()
    assert body["trips"] == [] and body["more"] == "no" and body["page"] == 5
    assert client.get(f"/api/feeds/{feed['feed_id']}", params={"page": 0}).status_code == 400
    assert client.get("/api/feeds/nothex").status_code == 404


def test_opening_a_trip_saves_one_run_once(client, settings):
    feed = start(client)
    trip = feed["trips"][0]
    url = f"/api/feeds/{feed['feed_id']}/trips/{trip['trip_id']}/open"
    run = client.post(url).json()
    assert len(run["candidates"]) == 1 and run["candidates"][0]["index"] == 1 and run["partial"] is False
    assert run["candidates"][0]["name"] == trip["name"].split(", ")[0]
    assert run["request"]["nights"] == 1 and run["request"]["daily"] == [0.5, 4.0]
    assert client.get(f"/api/runs/{run['run_id']}").json() == run
    assert client.post(url).json()["run_id"] == run["run_id"]  # twice: the same run
    saved = [p for p in settings.runs_dir.glob("*.json") if p.name != "index.json"]
    assert len(saved) == 1  # runs are written only for trips someone opened


def test_a_new_feed_replaces_the_old_one(client):
    old = start(client)
    start(client, {"nights": 2})
    assert client.get(f"/api/feeds/{old['feed_id']}").status_code == 404


def test_a_feed_expires_an_hour_after_it_was_last_read(settings):
    from backcountry.api.feeds import FeedService

    app = create_app(settings, web_dist=settings.runs_dir / "no-web")
    clock = Clock()
    app.state.feeds = FeedService(app, clock=clock)
    c = TestClient(app)
    feed = start(c)
    clock.t += FEED_TTL_S - 1
    assert c.get(f"/api/feeds/{feed['feed_id']}").status_code == 200  # reading it keeps it
    clock.t += FEED_TTL_S - 1
    assert c.get(f"/api/feeds/{feed['feed_id']}").status_code == 200
    clock.t += FEED_TTL_S + 1
    assert c.get(f"/api/feeds/{feed['feed_id']}").status_code == 404


def test_a_finished_feed_is_cached_without_who_asked(beta_settings):
    beta_settings.area_thread = False
    beta = BetaClient(beta_settings)
    calls = []
    real = beta.app.state.feeds._plan
    beta.app.state.feeds._plan = lambda feed, s: calls.append(s) or real(feed, s)
    a = beta.post("/api/regions/dolly_sods/feeds", BODY, as_="a@x.com").json()
    searched = len(calls)
    b = beta.post("/api/regions/dolly_sods/feeds", BODY, as_="b@x.com").json()
    assert len(calls) == searched  # the second person's feed came from the cache
    assert b["status"] == "done" and b["feed_id"] != a["feed_id"]
    assert [t["name"] for t in b["trips"]] and "a@x.com" not in repr(beta.app.state.feeds._cache)


def test_one_person_cant_read_or_open_anothers_feed(beta_settings):
    beta_settings.area_thread = False
    beta = BetaClient(beta_settings)
    feed = beta.post("/api/regions/dolly_sods/feeds", BODY, as_="a@x.com").json()
    trip = feed["trips"][0]["trip_id"]
    assert beta.get(f"/api/feeds/{feed['feed_id']}", as_="b@x.com").status_code == 404
    r = beta.post(f"/api/feeds/{feed['feed_id']}/trips/{trip}/open", {}, as_="b@x.com")
    assert r.status_code == 404
    mine = beta.post(f"/api/feeds/{feed['feed_id']}/trips/{trip}/open", {}, as_="a@x.com").json()
    assert mine["owner"] == "a@x.com"
    assert beta.get(f"/api/runs/{mine['run_id']}", as_="b@x.com").status_code == 404


def test_pages_never_repeat_or_reorder_while_the_search_goes_on(settings):
    """Pause after page 2, read page 1, resume by asking for page 3: page 1 is the same, nothing repeats."""
    from backcountry.api import feeds as feeds_mod

    app = create_app(settings, web_dist=settings.runs_dir / "no-web")
    c = TestClient(app)
    old = feeds_mod.PAGE_SIZE, feeds_mod.Pages.__init__.__defaults__
    feeds_mod.Pages.__init__.__defaults__ = (1, 2)  # one trip a page, so the grid's few trips make several pages
    try:
        feed = start(c)
        first = [t["trip_id"] for t in feed["trips"]]
        assert feed["status"] == "paused" and feed["pages_ready"] >= 2  # pauses after the start that filled page 2
        later = c.get(f"/api/feeds/{feed['feed_id']}", params={"page": 3}).json()
        again = c.get(f"/api/feeds/{feed['feed_id']}", params={"page": 1}).json()
        assert [t["trip_id"] for t in again["trips"]] == first
        seen = []
        for p in range(1, 9):
            seen += [t["trip_id"] for t in c.get(f"/api/feeds/{feed['feed_id']}", params={"page": p}).json()["trips"]]
        assert len(seen) == len(set(seen)) and later["page"] == 3
    finally:
        feeds_mod.Pages.__init__.__defaults__ = old[1]


def test_planning_isnt_refused_while_a_feed_searches(settings, grid):
    settings.area_thread = True
    app = create_app(settings, web_dist=settings.runs_dir / "no-web")
    c = TestClient(app)
    entered, release = threading.Event(), threading.Event()
    real = app.state.feeds._plan

    def slow(feed, s):
        entered.set()
        release.wait(10)
        return real(feed, s)

    app.state.feeds._plan = slow
    feed = start(c)
    assert entered.wait(10) and feed["status"] == "searching"
    r = c.post("/api/regions/dolly_sods/generate", json={"trailhead": str(grid.ids["g00"]), "total": "2.4-5.1"})
    assert r.status_code == 200 and app.state.plans.running() == 0
    release.set()


def test_the_feed_waits_while_someone_plans(settings):
    from backcountry.api.feeds import FeedService

    settings.area_thread = True
    app = create_app(settings, web_dist=settings.runs_dir / "no-web")
    calls, busy = [], [1]
    app.state.plans.running = lambda: busy[0]
    real = app.state.feeds._plan
    app.state.feeds = svc = FeedService(app, plan=lambda f, s: calls.append(s) or real(f, s))
    c = TestClient(app)
    feed = start(c)
    import time

    time.sleep(1.2)
    assert calls == [] and c.get(f"/api/feeds/{feed['feed_id']}").json()["starts"]["searched"] == 0
    busy[0] = 0
    for _ in range(100):
        if svc._feeds[feed["feed_id"]].status != "searching":
            break
        time.sleep(0.1)
    assert calls and c.get(f"/api/feeds/{feed['feed_id']}").json()["status"] in ("done", "paused")


def test_a_later_starts_copy_of_a_kept_trip_is_dropped(app, client):
    feed = start(client)
    svc = app.state.feeds
    f = svc._feeds[feed["feed_id"]]
    before = list(f.kept)
    f.loaded = app.state.regions.get("dolly_sods")
    result = svc._plan(f, f.starts[0])  # the same trips again, as if a second start had found them
    svc._place(f, svc._trips(f, result, "another-start"))
    assert f.kept == before


def test_the_plans_violations_reach_misses(app, client):
    svc = app.state.feeds
    real = svc._plan

    def violating(feed, s):
        result = real(feed, s)
        for c in result.report["candidates"]:
            c.plan.violations = ["Day 2: 11.84 mi is over your 11.00 mi target"]
        return result

    svc._plan = violating
    trips = all_trips(client, start(client))
    assert trips and all(t["misses"] == ["Day 2 is 11.8 mi, over your 11 mi"] for t in trips)


# --- review fixes ----------------------------------------------------------------


def test_a_destination_that_cant_be_found_is_a_400_not_an_empty_feed(client):
    r = client.post("/api/regions/dolly_sods/feeds", json=BODY | {"destination": "node/99999"})  # well formed, not in any index
    assert r.status_code == 400 and r.json()["field"] == "destination"


def test_a_feed_with_failed_starts_isnt_cached(app, client):
    svc = app.state.feeds
    real = svc._plan
    broken = [True]

    calls = []

    def flaky(feed, s):
        calls.append(s)
        if broken[0] and s is feed.starts[0]:
            raise TimeoutError("index locked")
        return real(feed, s)

    svc._plan = flaky
    first = start(client)
    assert "1 trailhead couldn't be searched." in first["notes"]
    broken[0] = False
    n = len(calls)
    again = start(client)
    assert len(calls) > n  # searched again, not served from the cache
    assert again["notes"] == ["Levels are unknown here (no elevation data)."]  # searched again, not the gap cached
    assert again["starts"]["searched"] == again["starts"]["total"]


def test_the_feed_someone_is_reading_goes_first(app):
    from backcountry.api.feeds import Feed

    svc = app.state.feeds
    loaded = app.state.regions.get("dolly_sods")
    from backcountry.feed import FeedRequest

    clock = [0.0]
    old = Feed("a" * 32, "x", loaded, FeedRequest.from_dict(BODY), (), lambda: clock[0])
    clock[0] = 50.0
    new = Feed("b" * 32, "y", loaded, FeedRequest.from_dict(BODY), (), lambda: clock[0])
    svc._feeds = {old.id: old, new.id: new}
    assert svc._next() is new  # the abandoned feed doesn't hold up the one being read


def test_one_trailheads_leftovers_go_on_later_pages():
    from backcountry.feed import Pages

    p = Pages(size=10, per_start=2)
    for i in range(4):
        p.add({"start": "only", "rank": (0, i), "id": i})
    p.finish()
    assert [[t["id"] for t in page] for page in p.pages] == [[0, 1], [2, 3]]


def test_starts_are_trailheads_and_parking_before_road_junctions():
    from backcountry.api.feeds import MIN_STARTS, usable_starts

    class Loaded:
        def __init__(self, ths):
            self.ths = ths

        def trailheads(self):
            return self.ths

    def th(i, kind):
        return {"id": str(i), "node": i, "in_graph": True, "source": "data", "kinds": [kind]}

    listed = {"id": "bear_rocks", "node": 100, "in_graph": True, "source": "yaml"}
    many = [listed] + [th(i, "parking_nearby") for i in range(MIN_STARTS)] + [th(50 + i, "trail_road_junction") for i in range(9)]
    assert [s["id"] for s in usable_starts(Loaded(many))] == ["bear_rocks"] + [str(i) for i in range(MIN_STARTS)]
    few = [th(1, "osm_trailhead"), th(2, "trail_road_junction"), {"id": "x", "node": 3, "in_graph": False, "source": "yaml"}]
    assert [s["id"] for s in usable_starts(Loaded(few))] == ["1", "2"]  # too few trailheads: junctions too


# --- PR 18 review fixes ------------------------------------------------------------


def _trip(start_id, rank, keys, name="T"):
    return {"card": {"name": name, "length_m": 1000.0 * len(keys)}, "run": None, "start": start_id,
            "rank": rank, "keys": set(keys), "lengths": {k: 1000.0 for k in keys}}


def _bare_feed(app, clock=lambda: 0.0):
    from backcountry.api.feeds import Feed
    from backcountry.feed import FeedRequest

    loaded = app.state.regions.get("dolly_sods")
    feed = Feed("c" * 32, "x", loaded, FeedRequest.from_dict(BODY), ("k",), clock)
    app.state.feeds._feeds = {feed.id: feed}
    return feed


def test_an_unread_feed_stops_searching_and_resumes_when_read(settings):
    from backcountry.api.feeds import IDLE_S, FeedService

    app = create_app(settings, web_dist=settings.runs_dir / "no-web")
    clock = Clock()
    app.state.feeds = svc = FeedService(app, clock=clock)
    feed = _bare_feed(app, clock)
    clock.t += IDLE_S + 1  # nobody has read the feed for a while
    assert svc._step(feed) is False and feed.status == "paused" and feed.searched == 0
    body = svc.page(feed.id, "x", 1)  # reading it again resumes the search
    assert body["starts"]["searched"] > 0 and feed.status == "done"


def test_an_expired_feed_isnt_searched(settings):
    from backcountry.api.feeds import FeedService

    app = create_app(settings, web_dist=settings.runs_dir / "no-web")
    clock = Clock()
    app.state.feeds = svc = FeedService(app, clock=clock)
    feed = _bare_feed(app, clock)
    clock.t += FEED_TTL_S + 1
    assert svc._step(feed) is False and feed.searched == 0 and feed.id not in svc._feeds


def test_a_better_near_copy_replaces_a_worse_one_nobody_has_seen(app):
    svc = app.state.feeds
    feed = _bare_feed(app)
    svc._place(feed, [_trip("A", (0, 1.0), [1, 2, 3]), _trip("A", (0, 2.0), [4, 5, 6])])
    worse = _trip("A", (0, 9.0), [7, 8, 9], "worse")
    svc._place(feed, [worse])
    assert worse in feed.pages.waiting  # 2 from A are already on the page
    better = _trip("B", (0, 3.0), [7, 8, 9], "better")
    svc._place(feed, [better])
    assert worse not in feed.pages.waiting and worse not in feed.kept
    assert better in feed.pages.published()


def test_a_better_near_copy_of_a_published_trip_is_cached_in_its_place(app):
    svc = app.state.feeds
    feed = _bare_feed(app)
    worse = _trip("A", (0, 9.0), [7, 8, 9], "worse")
    svc._place(feed, [worse])
    better = _trip("B", (0, 3.0), [7, 8, 9], "better")
    svc._place(feed, [better])
    assert [t["card"]["name"] for t in feed.pages.published()] == ["worse"]  # a published trip never moves
    svc._finish(feed)
    cached = [t["card"]["name"] for page in svc._cache[("k",)]["pages"] for t in page]
    assert cached == ["better"]


def test_a_worse_near_copy_is_still_dropped(app):
    svc = app.state.feeds
    feed = _bare_feed(app)
    svc._place(feed, [_trip("A", (0, 1.0), [7, 8, 9], "good")])
    svc._place(feed, [_trip("B", (0, 5.0), [7, 8, 9], "copy")])
    assert [t["card"]["name"] for t in feed.kept] == ["good"]


def test_one_bad_candidate_doesnt_fail_the_feed(app, client, monkeypatch):
    from backcountry.api import feeds as feeds_mod

    real, broke = feeds_mod.make_trip, []

    def once(*a, **k):
        if not broke:
            broke.append(1)
            raise ValueError("bad geometry")
        return real(*a, **k)

    monkeypatch.setattr(feeds_mod, "make_trip", once)
    feed = start(client)
    assert broke and feed["status"] == "done" and feed["message"] is None and feed["trips"]


def test_more_is_maybe_while_the_search_goes_on_even_past_five_pages(app):
    svc = app.state.feeds
    feed = _bare_feed(app)
    feed.pages.pages = [[_trip(str(i), (0, 0), [i * 100 + j]) | {"id": f"{i}{j}"} for j in range(10)]
                        for i in range(5)]
    assert svc._view(feed, 5)["more"] == "maybe"


def test_a_cached_feed_counts_only_the_starts_really_searched(beta_settings, monkeypatch):
    from backcountry.api import feeds as feeds_mod

    monkeypatch.setattr(feeds_mod, "MAX_TRIPS", 1)
    beta_settings.area_thread = False
    beta = BetaClient(beta_settings)
    a = beta.post("/api/regions/dolly_sods/feeds", BODY, as_="a@x.com").json()
    assert a["starts"]["searched"] < a["starts"]["total"]
    b = beta.post("/api/regions/dolly_sods/feeds", BODY, as_="b@x.com").json()
    assert b["starts"] == a["starts"]


def test_a_finished_feed_lets_go_of_its_area(app, client):
    feed = start(client)
    f = app.state.feeds._feeds[feed["feed_id"]]
    assert feed["status"] == "done" and f.loaded is None
    again = start(client, {"nights": 1})  # from the cache
    g = app.state.feeds._feeds[again["feed_id"]]
    assert g.loaded is None and again["region_name"] == feed["region_name"] and again["notes"] == feed["notes"]
    assert all(isinstance(t["run"], bytes) for t in g.pages.published())  # runs are kept compressed


def test_no_more_than_50_trips_are_published_and_none_seen_is_taken_back(app):
    """Codex on PR 18: a held-back trip beating several published ones made the live count smaller than the
    published one, so the feed published past 50 and then trimmed trips people had already seen."""
    from backcountry.api.feeds import MAX_TRIPS, FeedService

    svc = FeedService(app, clock=lambda: 0.0, plan=lambda f, s: object())
    app.state.feeds = svc
    feed = _bare_feed(app)
    feed.pages = __import__("backcountry.feed", fromlist=["Pages"]).Pages(size=10, per_start=10)
    pairs = [[100, 101], [101, 102], [100, 102]]  # each shares 2/3 of its length with [100, 101, 102]
    svc._place(feed, [_trip(f"s{i}", (0, 10.0 + i), pairs[i] if i < 3 else [i]) for i in range(MAX_TRIPS - 1)])
    svc._place(feed, [_trip("x", (0, 1.0), [100, 101, 102])])  # beats those 3 published trips: held back
    assert len(feed.pages.published()) == MAX_TRIPS - 1 and len(feed.live()) == MAX_TRIPS - 3
    seen = [t["id"] for t in feed.pages.published()]
    svc._trips = lambda f, r, sid: [_trip(sid, (0, 50.0), [1000 + len(f.kept)]),
                                    _trip(sid + "b", (0, 51.0), [2000 + len(f.kept)])]
    svc._step(feed)
    ids = [t["id"] for t in feed.pages.published()]
    assert len(ids) <= MAX_TRIPS and ids[:len(seen)] == seen and feed.status == "done"


# --- deferred minors (2026-12-24) ------------------------------------------------------------------------------


def test_an_expired_feed_doesnt_keep_its_area_in_use(settings):
    from backcountry.api.feeds import FeedService

    app = create_app(settings, web_dist=settings.runs_dir / "no-web")
    clock = Clock()
    app.state.feeds = svc = FeedService(app, clock=clock)
    feed = _bare_feed(app, clock)
    feed.status = "paused"
    assert svc.regions_in_use() == {"dolly_sods"}
    clock.t += FEED_TTL_S + 1
    assert svc.regions_in_use() == set()  # nobody read it for an hour: the area may be evicted


def test_an_area_with_no_trailheads_says_so(app):
    feed = _bare_feed(app)
    feed.starts = []
    assert "No trailheads to start from were found in this area." in feed.notes()


def test_opening_a_trip_whose_run_was_deleted_saves_it_again(client, settings):
    feed = start(client)
    url = f"/api/feeds/{feed['feed_id']}/trips/{feed['trips'][0]['trip_id']}/open"
    first = client.post(url).json()
    (settings.runs_dir / f"{first['run_id']}.json").unlink()
    again = client.post(url)
    assert again.status_code == 200 and again.json()["candidates"][0]["name"] == first["candidates"][0]["name"]
    assert client.get(f"/api/runs/{again.json()['run_id']}").status_code == 200


def test_a_start_with_several_names_in_the_data_is_called_by_the_first():
    from backcountry.serialize import named_start

    assert named_start({"name": "Doyles River Falls | Doyles River Parking | Browns Gap"}) == "Doyles River Falls"
    assert named_start({"name": "Bear Rocks Trailhead"}) == "Bear Rocks Trailhead"
    assert named_start({"name": "an unnamed start point"}) is None


def test_trailheads_that_ran_out_of_time_are_noted(app, client):
    svc = app.state.feeds
    real = svc._plan

    def slow(feed, s):
        result = real(feed, s)
        result.report["truncated"], result.report["candidates"] = True, []  # the clock stopped it, nothing found
        return result

    svc._plan = slow
    feed = start(client)
    n = feed["starts"]["total"]
    assert f"{n} trailhead{'s' if n != 1 else ''} ran out of search time before finding a trip." in feed["notes"]
