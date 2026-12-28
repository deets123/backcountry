"""Trips to a searched place: the trail stops at the place itself, the area feed searches the starts near it, and a
search with one word too many still finds the place. Rim Bluff (tests/fixtures/mini.osm) is a made-up cliff that is a
vertex in the middle of the Rim Trail way, the way OSM maps Alum Cave on the Alum Cave Trail."""

import dataclasses

import pytest
from fastapi.testclient import TestClient

from backcountry import areas, ingest, osm_index
from backcountry.graph import build_graph
from backcountry.planning import GenerateRequest, plan_trip
from backcountry.region import load_region

M_PER_MI = 1609.344
RIM_BLUFF = "node/1025"
RIM_TRAIL = 2005


@pytest.fixture(scope="module")
def park(index_path, tmp_path_factory):
    d = tmp_path_factory.mktemp("place")
    dirs = {"raw_dir": d / "raw", "areas_dir": d / "areas"}
    con = osm_index.open_index(index_path)
    spec = areas.area_from_ref(con, "relation/3003")
    areas.prepare_area(spec, con, dem_fetch=lambda *a, **k: None, **dirs)
    con.close()
    region = load_region(spec.id, regions_dir=d / "none", areas_dir=dirs["areas_dir"])
    raw = ingest.load_raw(region, dirs["raw_dir"])
    return region, raw, build_graph(raw, region.crs)


# --- the trail stops at the place ------------------------------------------------------------------


def test_a_place_on_a_trail_is_reached_where_the_trail_passes_it(index, park):
    from backcountry.destination import resolve, with_stop

    tg = park[2]
    assert 1025 not in tg.graph  # a vertex of Rim Trail, not a junction
    stopped = with_stop(tg, index, RIM_BLUFF)
    dest = resolve(index, stopped, RIM_BLUFF)
    assert dest.node == 1025 and dest.offset_m < 1 and dest.note is None
    assert 1025 not in tg.graph  # the area's own graph is left as it was


def test_the_stop_splits_the_way_at_its_own_vertex(index, park):
    from backcountry.destination import with_stop

    tg = park[2]
    before = [d for *_, d in tg.graph.edges(data=True) if d["way_id"] == RIM_TRAIL]
    after = [d for *_, d in with_stop(tg, index, RIM_BLUFF).graph.edges(data=True) if d["way_id"] == RIM_TRAIL]
    assert len(before) == 1 and len(after) == 2
    assert sum(d["length_m"] for d in after) == pytest.approx(before[0]["length_m"])
    assert sorted(d["osm_nodes"] for d in after) == [[1021, 1025], [1025, 1022]]
    assert all(d["source"] == f"osm:way/{RIM_TRAIL}" for d in after)
    coords = [list(d["geom_wgs84"].coords) for d in after]
    assert all(c in list(before[0]["geom_wgs84"].coords) for line in coords for c in line)  # no new points


def test_a_place_at_a_junction_or_on_no_trail_leaves_the_graph_alone(index, park):
    from backcountry.destination import with_stop

    tg = park[2]
    assert with_stop(tg, index, "node/1060") is tg  # Spur Top: its nearest junction is nearer than any vertex
    assert with_stop(tg, index, "node/1017") is tg  # Lone Peak: on no trail


def test_the_stop_is_built_once_per_place(index, park):
    from backcountry.destination import with_stop

    tg = park[2]
    assert with_stop(tg, index, RIM_BLUFF) is with_stop(tg, index, RIM_BLUFF)


def plan(index, park, **body):
    region, raw, tg = park
    req = GenerateRequest.from_dict({"trailhead": "10.2495,-149.8505"} | body)  # Rim Trailhead
    return plan_trip(region, raw, tg, req, dem=None, index=index)


def test_an_out_and_back_turns_around_at_the_place(index, park):
    r = plan(index, park, total="5-8", type="out_and_back", destination=RIM_BLUFF)
    cands = r.report["candidates"]
    assert cands and all(c.turnaround == 1025 for c in cands)
    assert all(c.route.edges[0]["source"] == f"osm:way/{RIM_TRAIL}" for c in cands)
    assert not any("no mapped trail reaches it" in n for n in r.report["notes"])
    assert 5 * M_PER_MI <= cands[0].length_m <= 8 * M_PER_MI


# --- the area feed --------------------------------------------------------------------------------


FEED = {"kind": "day_hike", "nights": None, "daily": None, "total": [5, 8], "levels": [], "type": "any",
        "max_gain_day": None, "no_roads": False, "avoid_permit": False, "camps_at_sites": False, "must_visit": [],
        "avoid": [], "destination": RIM_BLUFF}


@pytest.fixture
def client(area_env, index_path):
    from backcountry.api.app import create_app

    settings, spec = area_env
    settings = dataclasses.replace(settings, osm_dir=index_path.parent, area_thread=False)
    return TestClient(create_app(settings, web_dist=settings.runs_dir / "no-web")), spec.id


def feed(client, **body):
    c, area = client
    r = c.post(f"/api/regions/{area}/feeds", json=FEED | body)
    assert r.status_code == 200, r.text
    out, page = r.json(), 1
    trips = list(out["trips"])
    while out["more"] == "yes":
        page += 1
        out = c.get(f"/api/feeds/{out['feed_id']}", params={"page": page}).json()
        trips += out["trips"]
    return out, trips


def test_a_feed_to_a_place_says_where_the_place_is(client):
    out, _ = feed(client)
    dest = out["destination"]
    assert dest["name"] == "Rim Bluff" and dest["kind"] == "point"
    assert dest["center"] == [pytest.approx(-149.8), pytest.approx(10.251)] and len(dest["bbox"]) == 4


def test_a_feed_without_a_place_has_no_destination(client):
    out, trips = feed(client, destination=None)
    assert out["destination"] is None and trips and not any(t["nearby"] for t in trips)


def test_trips_to_the_place_fit_the_miles_and_come_first(client):
    _, trips = feed(client)
    to_it = [t for t in trips if not t["nearby"]]
    assert to_it and all(5 * M_PER_MI <= t["length_m"] <= 8 * M_PER_MI for t in to_it)
    flags = [t["nearby"] for t in trips]
    assert flags == sorted(flags)  # every trip to the place before any nearby one


def test_no_trip_to_the_place_outside_the_miles(client):
    out, trips = feed(client, total=[1, 3])  # the bluff is 6.8 mi there and back: nothing fits
    assert not [t for t in trips if not t["nearby"]]
    assert "No trip to Rim Bluff that fits your settings was found within 1–3 mi." in out["notes"]


def test_a_nearby_trip_doesnt_have_to_reach_the_place(client):
    from backcountry.api.feeds import NEARBY_M

    _, trips = feed(client)
    near = [t for t in trips if t["nearby"]]
    assert near and not any("Rim Bluff" in t["name"] for t in near)  # the Park Road, which doesn't go there
    assert NEARBY_M == pytest.approx(5 * M_PER_MI)


def test_starts_are_the_ones_that_can_reach_the_place_nearest_first(park):
    from backcountry.api.feeds import starts_to
    from backcountry.destination import Destination

    tg = park[2]
    G = tg.graph
    near, far = sorted(G.nodes)[:2]
    starts = [{"id": "far", "node": far}, {"id": "near", "node": near}]
    dest = Destination(ref="node/1", name="x", kind="point", node=near, center=(0.0, 0.0), bbox=(0, 0, 0, 0),
                       offset_m=0.0)
    got = starts_to(tg, starts, dest, hi_m=1e9)
    assert [s["id"] for s in got][0] == "near"
    assert starts_to(tg, starts, dest, hi_m=0.0) == [starts[1]]  # 0 m away: still a start


# --- search ---------------------------------------------------------------------------------------


def test_a_search_with_an_extra_word_finds_the_closest_names(index):
    found, close = osm_index.search_with_close(index, "Rim Bluff Overlook")
    assert close and found[0]["name"] == "Rim Bluff"


def test_a_search_that_matches_every_word_isnt_close(index):
    found, close = osm_index.search_with_close(index, "Rim Bluff")
    assert not close and found[0]["name"] == "Rim Bluff"


def test_the_search_answer_says_when_names_are_only_close(client):
    c, _ = client
    body = c.get("/api/search", params={"q": "Rim Bluff Overlook"}).json()
    assert body["close"] is True and body["results"][0]["name"] == "Rim Bluff"
    assert c.get("/api/search", params={"q": "Rim Bluff"}).json()["close"] is False


def test_one_word_that_matches_nothing_finds_nothing(index):
    assert osm_index.search_with_close(index, "Zzyzx") == ([], False)


# --- a trip's ways, when its edges were split at a place ------------------------------------------


def test_a_trips_ways_are_found_by_way_not_by_split_edge(index, park):
    from backcountry.api.endpoints import route_ways
    from backcountry.destination import with_stop

    tg = park[2]
    split = [k for *_, k, d in with_stop(tg, index, RIM_BLUFF).graph.edges(keys=True, data=True) if d["way_id"] == RIM_TRAIL]
    assert [d["name"] for d in route_ways(tg, split)] == ["Rim Trail"]


def test_trailheads_are_measured_to_the_place_not_its_nearest_junction(client):
    c, area = client
    ths = c.get(f"/api/regions/{area}/trailheads", params={"destination": RIM_BLUFF}).json()["trailheads"]
    rim = next(t for t in ths if t["name"].startswith("Rim Trailhead"))
    assert rim["to_destination_m"] == pytest.approx(5480, abs=60)  # along Rim Trail to the bluff, not 0


def test_one_way_finishes_can_go_through_the_place(client):
    c, area = client
    r = c.get(f"/api/regions/{area}/finishes", params={"trailhead": "10.2495,-149.8505", "total": "5-30",
                                                        "destination": RIM_BLUFF})
    assert r.status_code == 200, r.text


def test_nearby_trips_are_planned_on_the_same_graph_as_trips_to_the_place(client, monkeypatch):
    """Else a nearby trip that walks to the place too has other edge keys, and isn't caught as a near-copy."""
    import backcountry.planning as planning

    graphs, real = [], planning.plan_trip
    monkeypatch.setattr(planning, "plan_trip", lambda region, raw, tg, req, **kw: graphs.append((req.destination, tg))
                        or real(region, raw, tg, req, **kw))
    feed(client)
    near = [tg for ref, tg in graphs if ref is None]
    assert near and all(1025 in tg.graph for tg in near)


# --- review fixes -----------------------------------------------------------------------------------


def test_a_saved_trip_to_a_place_inside_a_trail_updates_on_newer_data(client, area_env):
    from conftest import add_cut

    c, area = client
    body = {"trailhead": "10.2495,-149.8505", "total": "5-8", "type": "out_and_back", "destination": RIM_BLUFF}
    run = c.post(f"/api/regions/{area}/generate", json=body).json()
    assert run["candidates"] and 1025 in run["candidates"][0]["route"]["nodes"]
    add_cut(area_env[0], area, "2026-11-20")
    r = c.post(f"/api/runs/{run['run_id']}/update", json={"candidate": 1}).json()
    assert r["ok"], r.get("message")
    assert r["run"]["candidates"][0]["length_m"] == pytest.approx(run["candidates"][0]["length_m"])


def test_a_finished_feed_lets_go_of_the_split_graph(client):
    c, _ = client
    feed(client)
    feeds = c.app.state.feeds
    f = next(iter(feeds._feeds.values()))
    assert f.status == "done" and f.dest.graph is None and f.dest.name == "Rim Bluff"


def test_a_place_that_isnt_in_the_index_isnt_kept_as_a_stop(index, park):
    from backcountry.destination import with_stop

    tg = park[2]
    with_stop(tg, index, RIM_BLUFF)
    for n in range(1, 10):
        assert with_stop(tg, index, f"node/{900000 + n}") is tg
    assert RIM_BLUFF in tg.stops  # junk refs don't push out a real stop


def test_stops_are_safe_to_ask_for_from_many_threads(index_path, park):
    import threading

    from backcountry.destination import with_stop

    tg, errors = park[2], []
    refs = [RIM_BLUFF, "node/1060", "node/1061", "node/1062", "node/1065", "node/1017"]

    def ask():
        con = osm_index.open_index(index_path)
        try:
            for _ in range(30):
                for ref in refs:
                    with_stop(tg, con, ref)
        except Exception as e:  # noqa: BLE001
            errors.append(e)
        finally:
            con.close()

    threads = [threading.Thread(target=ask) for _ in range(6)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert not errors


def test_a_saved_trip_updates_when_newer_data_no_longer_names_the_place(client, area_env):
    """The saved route's own nodes say where it turned around; the place's search record may change."""
    from conftest import add_cut

    c, area = client
    body = {"trailhead": "10.2495,-149.8505", "total": "5-8", "type": "out_and_back", "destination": RIM_BLUFF}
    run = c.post(f"/api/regions/{area}/generate", json=body).json()

    def untag(elements):
        for e in elements:
            if e.get("id") == 1025:
                e.pop("tags", None)

    add_cut(area_env[0], area, "2026-11-20", mutate=untag)
    from backcountry.api.area_worker import NoIndex

    def no_index():
        raise NoIndex("no index now")

    c.app.state.areas.index = no_index  # nothing to look the place up in
    r = c.post(f"/api/runs/{run['run_id']}/update", json={"candidate": 1}).json()
    assert r["ok"], r.get("message")


def test_an_unfinished_search_doesnt_say_no_trip_reaches_the_place(client):
    c, _ = client
    svc = c.app.state.feeds
    real = svc._plan

    def failing(feed, s):
        if not s.get("nearby"):
            raise RuntimeError("search failed")
        return real(feed, s)

    svc._plan = failing
    out, _ = feed(client)
    assert not any("reaches it" in n for n in out["notes"])
    assert "No trip to Rim Bluff within 5–8 mi was found: the search didn't finish at 1 start near it." in out["notes"]


def test_a_filtered_feed_doesnt_say_no_trip_reaches_the_place(client):
    """Levels are unknown here (no elevation), so asking for easy leaves out the 6.8 mi trip that does reach it."""
    out, trips = feed(client, levels=["easy"])
    assert not [t for t in trips if not t["nearby"]]
    assert not any("reaches it" in n for n in out["notes"])
    assert "No trip to Rim Bluff that fits your settings was found within 5–8 mi." in out["notes"]


# --- a picked trail turns around at the named places on it -----------------------------------------


def test_a_trails_spots_are_the_named_places_on_it(index, park):
    from backcountry.destination import resolve, trail_spots

    tg = park[2]
    spots = trail_spots(tg, index, resolve(index, tg, "way/2005"))
    assert [(s["ref"], s["name"]) for s in spots] == [(RIM_BLUFF, "Rim Bluff"), ("node/1026", "Rim Overlook")]
    assert "Lone Peak" not in [s["name"] for s in spots]  # off the trail
    assert trail_spots(tg, index, resolve(index, tg, "way/2007")) == []  # nothing named on the Canyon Trail


def test_a_picked_trail_is_split_at_its_spots(index, park):
    from backcountry.destination import with_stop

    tg = park[2]
    split = with_stop(tg, index, "way/2005")
    assert 1025 in split.graph and 1025 not in tg.graph
    assert with_stop(tg, index, "way/2005") is split  # kept, like a single place's


def test_a_feed_to_a_trail_has_trips_turning_at_its_spots(client):
    out, trips = feed(client, destination="way/2005", total=[5, 8])
    to_it = [t for t in trips if not t["nearby"]]
    assert any("Rim Bluff" in t["name"] for t in to_it)
    assert all(5 * M_PER_MI <= t["length_m"] <= 8 * M_PER_MI for t in to_it)
    assert out["destination"]["name"] == "Rim Trail"


# --- when nothing fits, say what does exist -----------------------------------------------------------


def test_no_trip_note_says_the_shortest_way_there_and_back(client):
    out, _ = feed(client, total=[1, 3])  # no start is within 1.5 mi of the bluff, so none is searched
    assert "No trip to Rim Bluff that fits your settings was found within 1–3 mi." in out["notes"]
    assert "The shortest way there and back from a trailhead is 6.8 mi." in out["notes"]


def test_no_trip_note_says_the_shortest_trip_the_search_found(client, monkeypatch):
    from backcountry.api import feeds

    monkeypatch.setattr(feeds, "starts_to", lambda tg, starts, dest, hi_m: starts[:1])  # searched, but too long
    out, _ = feed(client, total=[1, 3])
    assert "The shortest trip to Rim Bluff the search found is 6.8 mi." in out["notes"]


def test_a_shorter_trip_to_one_spot_isnt_a_copy_of_a_longer_one_to_another(client):
    # Arch Rock's 2.6 mi is all inside Alum Cave's 4.6 mi on the same trail: both are offered
    _, trips = feed(client, destination="way/2005", total=[5, 22])  # the overlook is 20 mi there and back
    names = [t["name"] for t in trips if not t["nearby"]]
    assert any("Rim Bluff" in n for n in names) and any("Rim Overlook" in n for n in names)


def test_a_trip_that_goes_past_a_spot_isnt_kept_once_per_spot(client):
    """5-10 mi on the Alum Cave Trail: every spot is too near, so each one's search walked on to the same 9.8 mi
    turnaround, and that one trip showed three times under three names. A trip counts as one to a spot only when it
    turns around there; otherwise it is a trip on the trail, and copies of it are dropped as usual."""
    c, _ = client
    out, _ = feed(client, destination="way/2005", total=[8, 22])  # the bluff (6.8 mi) is too near: 13.6 mi
    kept = c.app.state.feeds._feeds[out["feed_id"]].kept
    bluff = [t for t in kept if "Rim Bluff" in t["card"]["name"]]
    assert bluff and all(t["to"] is None for t in bluff)
    assert any(t["to"] == "node/1026" for t in kept)  # the overlook's 20.5 mi does turn there


def test_a_trailhead_searched_for_several_spots_is_counted_once(client):
    c, _ = client
    c.app.state.feeds._plan = lambda feed, s: (_ for _ in ()).throw(RuntimeError("search failed"))
    out, _ = feed(client, destination="way/2005", total=[5, 22])  # Rim Trailhead: for 2 spots, the trail, nearby
    assert "1 trailhead couldn't be searched." in out["notes"]
    assert "No trip to Rim Trail within 5–22 mi was found: the search didn't finish at 1 start near it." in out["notes"]


def test_a_split_graph_answers_its_own_places_without_looking_again(index, park, monkeypatch):
    from backcountry.destination import with_stop

    split = with_stop(park[2], index, "way/2005")
    monkeypatch.setattr(osm_index, "places_in", lambda *a, **k: (_ for _ in ()).throw(AssertionError("again")))
    monkeypatch.setattr(osm_index, "place_by_osm", lambda *a, **k: (_ for _ in ()).throw(AssertionError("again")))
    assert with_stop(split, index, "way/2005") is split  # each start of a feed to the trail plans on it
    assert with_stop(split, index, RIM_BLUFF) is split
