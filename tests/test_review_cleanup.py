"""Leftovers from the permits (#11) and Recreation.gov (#13) reviews, each pinned by a test."""

import json
import logging
import urllib.error
from pathlib import Path
from types import SimpleNamespace

import pytest

from backcountry import notices as N
from backcountry import nps, ridb
from backcountry.region import BBox

NPS_FIX = Path(__file__).parent / "fixtures" / "nps"
RIDB_FIX = Path(__file__).parent / "fixtures" / "ridb"
EMPTY = json.dumps({"RECDATA": [], "METADATA": {"RESULTS": {"TOTAL_COUNT": 0}}}).encode()


def _route_fetch(pages, calls=None, fail=None):
    def fetch(url, headers):
        if calls is not None:
            calls.append(url)
        for k, e in (fail or {}).items():
            if k in url:
                raise e
        for k, v in pages.items():
            if k in url:
                return v() if callable(v) else v
        return EMPTY
    return fetch


# --- NPS -------------------------------------------------------------------------------------------------------


def test_a_first_refresh_in_progress_is_pending_not_stale(tmp_path):
    """While a park's three pieces are still landing, the trip must say checking, not 'couldn't refresh'."""
    c = nps.NpsClient(tmp_path / "nps", "k", fetch=_route_fetch({"/parks?": (NPS_FIX / "parks_small.json").read_bytes()}),
                      clock=lambda: 1_000.0, thread=False)
    c._write(c._path("zion", "alerts"), json.loads((NPS_FIX / "zion_alerts.json").read_text())["data"])  # one piece landed
    with c._lock:
        c._busy.add("zion")  # the refresh is still running
    loaded = SimpleNamespace(region=SimpleNamespace(id="z", name="Zion National Park", area={"name": "Zion National Park", "osm": None},
                                                    bbox=None), park_code="zion", park_mapped=True)
    park = c.park_of(loaded)
    assert park["pending"] is True and not (park["data"] or {}).get("stale")


def test_park_codes_from_the_data_are_validated(tmp_path):
    parks = json.loads((NPS_FIX / "parks_small.json").read_text())
    parks["data"][0] = dict(parks["data"][0], parkCode="../x", fullName="Bad Code Park")
    c = nps.NpsClient(tmp_path / "nps", "k", fetch=_route_fetch({"/parks?": json.dumps(parks).encode()}), clock=lambda: 1.0, thread=False)
    region = SimpleNamespace(name="Bad Code Park", area={"name": "Bad Code Park", "osm": None}, bbox=None)
    assert c.park_for(region) is None  # never a code that would fail the cache-path check in a request


def test_entrance_fees_drop_empty_cents():
    park = {"fullName": "Zion National Park", "url": "https://www.nps.gov/zion/index.htm",
            "entranceFees": [{"title": "Entrance - Private Vehicle", "cost": "35.00"}, {"title": "Entrance - Per Person", "cost": "20.50"}]}
    fee = next(n for n in N.nps_notices({"park": park, "alerts": [], "things": [], "fetched_at": None}, []) if n["kind"] == "fee")
    assert "Private Vehicle $35;" in fee["text"] and "Per Person $20.50" in fee["text"]


def test_review_changes_keeps_destination_matching(grid):
    from backcountry.graph import build_graph
    from backcountry.planning import GenerateRequest, plan_route, plan_trip
    from backcountry.region import Region
    from conftest import CRS

    region = Region(id="synthetic", name="Synthetic", crs=CRS, bbox=BBox(36.0, -81.1, 36.2, -80.9))
    raw = grid.doc()
    tg = build_graph(raw, CRS)
    req = GenerateRequest.from_dict({"trailhead": str(grid.ids["g00"]), "total": "2-8", "type": "loop"})
    c = plan_trip(region, raw, tg, req, dem=None).report["candidates"][0]
    alert = {"title": "Ticket Required to Hike Spur Peak", "description": "Tickets March to November.", "category": "Information",
             "lastIndexedDate": "2026-01-01", "url": ""}
    park = {"code": "x", "configured": True, "data": {"park": None, "alerts": [alert], "things": [], "fetched_at": "2026-01-01T00:00:00Z",
                                                      "stale": False, "error": None}}
    r = plan_route(region, raw, tg, req, c.route, c.kind, dem=None, park=park, dest_name="Spur Peak")
    t = next(n for n in r.report["candidates"][0].notices if n["text"].startswith("Ticket Required"))
    assert t["matched"] and t["applies_to"] == "destination: Spur Peak"


# --- Recreation.gov -------------------------------------------------------------------------------------------


def _loaded(region_id, name, bbox, osm=None):
    import networkx as nx

    return SimpleNamespace(region=SimpleNamespace(id=region_id, name=name, area={"name": name, "osm": osm}, bbox=bbox),
                           tg=SimpleNamespace(graph=nx.MultiGraph()))


def test_the_radius_cap_marks_the_result_truncated(tmp_path):
    long_box = BBox(40.0, -120.0, 42.0, -116.0)  # ~250 mi across: the 60-mile search can't cover its corners
    c = ridb.RidbClient(tmp_path / "ridb", "k", fetch=_route_fetch({}), thread=False)
    assert c.facilities_for(_loaded("long", "Long Box", long_box))["truncated"] is True
    small = BBox(47.4, -120.9, 47.6, -120.6)
    assert c.facilities_for(_loaded("small", "Small Box", small))["truncated"] is False


def test_the_place_rule_uses_the_outline_when_there_is_one(tmp_path):
    from shapely.geometry import box

    near = (RIDB_FIX / "alpine_lakes_near.json").read_bytes()
    bbox = BBox(47.2, -121.6, 47.8, -120.6)  # holds the Enchantments (47.487, -120.787)
    west_half = box(-121.6, 47.2, -121.0, 47.8)  # an outline that doesn't
    c = ridb.RidbClient(tmp_path / "ridb", "k", fetch=_route_fetch({"facilities?latitude": near}), thread=False,
                        outline=lambda loaded: west_half)
    ids = {f["FacilityID"] for f in c.facilities_for(_loaded("alp", "Alpine Lakes Wilderness", bbox))["facilities"]}
    assert "445863" not in ids


def test_name_queries_are_capped(tmp_path):
    calls = []
    c = ridb.RidbClient(tmp_path / "ridb", "k", fetch=_route_fetch({}, calls), thread=False)
    many = _loaded("grp", "Group", BBox(10.0, -150.0, 10.1, -149.9))
    many.region.area["members"] = [[f"relation/{i}", f"Member {i} Wilderness"] for i in range(12)]
    c.facilities_for(many)
    assert sum(1 for u in calls if "recareas?" in u) == ridb.MAX_NAME_QUERIES


def test_same_named_listings_keep_every_booking_link():
    f = lambda fid: {"FacilityID": fid, "FacilityName": "Backcountry Permits", "FacilityTypeDescription": "Permit",  # noqa: E731
                     "FacilityDescription": "", "FacilityLatitude": 1, "FacilityLongitude": 1, "LastUpdatedDate": "2026-01-01",
                     "ParentRecAreaID": "1", "rule": "name"}
    rec = {"facilities": [f("101"), f("102")], "fetched_at": None, "stale": False, "error": None, "truncated": False}
    block, _ = N.assemble([], {"code": None, "configured": True, "data": None, "pending": False,
                               "rec": {"configured": True, "data": rec, "pending": False}}, [])
    lines = [n for n in block if n["text"] == "Backcountry Permits (Recreation.gov)."]
    assert len(lines) == 1 and lines[0]["links"] == ["https://www.recreation.gov/permits/101", "https://www.recreation.gov/permits/102"]


def test_the_fake_and_test_filter_logs_what_it_drops(caplog):
    f = {"FacilityID": "9994251918", "FacilityName": "Fake Day Use Lottery Permit", "FacilityTypeDescription": "Permit",
         "FacilityDescription": "", "FacilityLatitude": 1, "FacilityLongitude": 1, "LastUpdatedDate": "2026-01-01", "ParentRecAreaID": "1"}
    with caplog.at_level(logging.INFO, logger="backcountry.notices"):
        assert N.ridb_notices({"facilities": [f], "fetched_at": None}, [], {}) == []
    assert "Fake Day Use Lottery Permit" in caplog.text


def test_the_park_name_is_always_searched_so_the_cache_settles(tmp_path):
    """Codex on #14: with many group members the cap cut the park's name, so the cache stayed due forever."""
    calls = []
    c = ridb.RidbClient(tmp_path / "ridb", "k", fetch=_route_fetch({}, calls), clock=lambda: 1_000.0, thread=False)
    many = _loaded("grp", "Group", BBox(10.0, -150.0, 10.1, -149.9))
    many.region.area["members"] = [[f"relation/{i}", f"Member {i} Wilderness"] for i in range(12)]
    c.attach(many, ("Zion National Park",))
    assert any("Zion+National+Park" in u for u in calls)
    n = len(calls)
    c.rec_of(many, ("Zion National Park",))
    assert len(calls) == n  # settled: no re-map on the next request


def test_skipped_names_mark_the_result_incomplete_and_never_retrigger(tmp_path):
    """Codex on #14: names cut by the cap must say not everything was checked, and must not keep the cache due."""
    calls = []
    c = ridb.RidbClient(tmp_path / "ridb", "k", fetch=_route_fetch({}, calls), clock=lambda: 1_000.0, thread=False)
    many = _loaded("grp2", "Group", BBox(10.0, -150.0, 10.1, -149.9))
    many.region.area["members"] = [[f"relation/{i}", f"Member {i} Wilderness"] for i in range(12)]
    extras = ("Park A", "Park B", "Park C", "Park D", "Park E")  # more names than the cap, extras included
    c.attach(many, extras)
    data = c.rec_of(many, extras, kick=False)["data"]
    assert data["truncated"] is True
    n = len(calls)
    c.rec_of(many, extras)
    assert len(calls) == n


def test_a_skipped_member_promoted_to_park_name_is_searched(tmp_path):
    """Codex on #14: a member skipped by the cap that later arrives as the NPS park's name must be searched then."""
    calls = []
    c = ridb.RidbClient(tmp_path / "ridb", "k", fetch=_route_fetch({}, calls), clock=lambda: 1_000.0, thread=False)
    many = _loaded("grp3", "Group", BBox(10.0, -150.0, 10.1, -149.9))
    many.region.area["members"] = [[f"relation/{i}", f"Member {i} Wilderness"] for i in range(12)]
    c.attach(many)  # Member 11 is past the cap: skipped
    assert not any("Member+11" in u for u in calls)
    c.rec_of(many, ("Member 11 Wilderness",))  # now it's the park's name: searched
    assert any("Member+11" in u for u in calls)
    n = len(calls)
    c.rec_of(many, ("Member 11 Wilderness",))
    assert len(calls) == n  # and settled
