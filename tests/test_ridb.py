"""The Recreation.gov client (ridb.py): name rule, place rule, OSM links, budget, backoff; on recorded responses."""

import json
import logging
import time
import urllib.error
from pathlib import Path
from types import SimpleNamespace

import networkx as nx
import pytest

from backcountry import ridb
from backcountry.region import BBox

FIX = Path(__file__).parent / "fixtures" / "ridb"
EMPTY = json.dumps({"RECDATA": [], "METADATA": {"RESULTS": {"TOTAL_COUNT": 0}}}).encode()


class FakeFetch:
    def __init__(self, pages: dict[str, bytes], fail: dict[str, Exception] | None = None):
        self.pages, self.fail, self.calls = pages, fail or {}, []

    def __call__(self, url, headers):
        self.calls.append((url, dict(headers)))
        for key, exc in self.fail.items():
            if key in url:
                raise exc
        for key, body in self.pages.items():
            if key in url:
                return body
        return EMPTY


def _pages(**extra):
    return {"recareas?": (FIX / "recareas_zion.json").read_bytes(), "recareas/2994/facilities": (FIX / "zion_facilities.json").read_bytes(),
            "facilities?latitude": (FIX / "alpine_lakes_near.json").read_bytes(),
            "facilities/445863": (FIX / "facility_445863.json").read_bytes()} | extra


def _loaded(region_id="zion-x", name="Zion National Park", bbox=BBox(37.1, -113.3, 37.5, -112.8), links=()):
    g = nx.MultiGraph()
    for i, link in enumerate(links):
        g.add_edge(i, i + 1, key=f"{i}:0", tags={"operator": link}, name="Linked Trail")
    region = SimpleNamespace(id=region_id, name=name, area={"name": name, "osm": None}, bbox=bbox)
    return SimpleNamespace(region=region, tg=SimpleNamespace(graph=g))


def _client(tmp_path, fetch, clock=lambda: 1_000.0, key="r-secret"):
    return ridb.RidbClient(tmp_path / "ridb", key, fetch=fetch, clock=clock, thread=False)


def _ids(result, rule=None):
    return {f["FacilityID"] for f in result["facilities"] if rule is None or f["rule"] == rule}


def test_key_only_in_the_header(tmp_path, caplog):
    fetch = FakeFetch(_pages())
    c = _client(tmp_path, fetch)
    with caplog.at_level(logging.DEBUG, logger="backcountry.ridb"):
        c.attach(_loaded())
    assert fetch.calls and all("r-secret" not in u for u, _ in fetch.calls) and all(h["apikey"] == "r-secret" for _, h in fetch.calls)
    assert "r-secret" not in caplog.text and "r-secret" not in json.dumps(c.rec_of(_loaded()))


def test_name_rule_takes_all_permits_of_a_same_named_recreation_area(tmp_path):
    result = _client(tmp_path, FakeFetch(_pages())).facilities_for(_loaded())
    assert "4675310" in _ids(result, "name") and "10088450" not in _ids(result)
    assert not any(f["FacilityTypeDescription"] == "Campground" for f in result["facilities"])


def test_place_rule_keeps_only_facilities_inside_the_box(tmp_path):
    inside = _loaded("alpine", "Alpine Lakes Wilderness", BBox(47.2, -121.6, 47.8, -120.6))
    result = _client(tmp_path, FakeFetch(_pages())).facilities_for(inside)
    assert {"445863", "233273"} <= _ids(result, "place")
    outside = _loaded("elsewhere", "Somewhere Else", BBox(47.6, -121.6, 47.8, -121.3))
    assert not {"445863", "233273"} & _ids(_client(tmp_path, FakeFetch(_pages())).facilities_for(outside))


def test_place_rule_ignores_zero_coordinates(tmp_path):
    zero = json.dumps({"RECDATA": [{"FacilityID": "9", "FacilityName": "Nowhere Permit", "FacilityTypeDescription": "Permit",
                                    "FacilityLatitude": 0, "FacilityLongitude": 0, "LastUpdatedDate": "2026-01-01",
                                    "FacilityDescription": "", "ParentRecAreaID": "1"}],
                       "METADATA": {"RESULTS": {"TOTAL_COUNT": 1}}}).encode()
    at_origin = _loaded("origin", "Origin Box", BBox(-1.0, -1.0, 1.0, 1.0))
    assert "9" not in _ids(_client(tmp_path, FakeFetch({"facilities?latitude": zero})).facilities_for(at_origin))


def test_osm_links_fetch_unlisted_facilities_by_id(tmp_path):
    lone = _loaded("lone", "Lone Area", BBox(10.0, -150.0, 10.1, -149.9), links=["https://www.recreation.gov/permits/445863"])
    fetch = FakeFetch({"facilities/445863": (FIX / "facility_445863.json").read_bytes()})
    result = _client(tmp_path, fetch).facilities_for(lone)
    assert _ids(result, "link") == {"445863"}


def test_non_numeric_ids_are_refused(tmp_path):
    odd = _loaded("odd", "Odd Area", BBox(10.0, -150.0, 10.1, -149.9), links=["https://www.recreation.gov/permits/AP26546",
                                                                          "https://www.recreation.gov/permits/../../etc"])
    fetch = FakeFetch({})
    _client(tmp_path, fetch).facilities_for(odd)
    assert not any("AP26546" in u or ".." in u for u, _ in fetch.calls)
    assert not any(".." in str(p) for p in (tmp_path / "ridb").rglob("*"))
    with pytest.raises(ValueError):
        _client(tmp_path, fetch).rec_of(_loaded("../etc"))


def test_budget_caps_pages_and_marks_truncated(tmp_path):
    big = json.loads((FIX / "alpine_lakes_near.json").read_text())
    big["METADATA"]["RESULTS"]["TOTAL_COUNT"] = 900
    fetch = FakeFetch({"facilities?latitude": json.dumps(big).encode()})
    result = _client(tmp_path, fetch).facilities_for(_loaded("alpine", "Alpine Lakes Wilderness", BBox(47.2, -121.6, 47.8, -120.6)))
    assert sum(1 for u, _ in fetch.calls if "facilities?latitude" in u) == ridb.MAX_PAGES and result["truncated"] is True


def test_429_pauses_all_fetching_and_rec_of_reports_it(tmp_path):
    now = [1_000.0]
    fetch = FakeFetch({}, fail={"recareas?": urllib.error.HTTPError("u", 429, "Too Many", {}, None)})
    c = _client(tmp_path, fetch, clock=lambda: now[0])
    c.attach(_loaded())
    rec = c.rec_of(_loaded())
    assert rec["data"] is None and rec["pending"] is False and "429" in rec["error"] and rec["tried_at"]
    n = len(fetch.calls)
    c.attach(_loaded("another", "Another Park"))
    assert len(fetch.calls) == n  # paused for every area
    now[0] += ridb.RATE_LIMIT_WAIT_S + 1
    c.attach(_loaded("another", "Another Park"))
    assert len(fetch.calls) > n


def test_failed_refresh_keeps_cache_and_marks_stale(tmp_path):
    now = [1_000.0]
    c = _client(tmp_path, FakeFetch(_pages()), clock=lambda: now[0])
    c.attach(_loaded())
    first = c.rec_of(_loaded())["data"]["facilities"]
    now[0] += ridb.FACILITY_TTL_S + 1
    c.fetch = FakeFetch({}, fail={"recareas?": urllib.error.HTTPError("u", 503, "Unavailable", {}, None)})
    c.attach(_loaded())
    rec = c.rec_of(_loaded())
    assert rec["data"]["facilities"] == first and rec["data"]["stale"] is True and "503" in rec["data"]["error"]


def test_cache_reused_within_ttl(tmp_path):
    fetch = FakeFetch(_pages())
    c = _client(tmp_path, fetch)
    c.attach(_loaded())
    n = len(fetch.calls)
    c.attach(_loaded())
    assert len(fetch.calls) == n and c.rec_of(_loaded())["data"]["stale"] is False


def test_rec_of_never_fetches_and_not_configured_without_a_key(tmp_path):
    def slow(url, headers):
        time.sleep(1.5)
        return EMPTY
    c = ridb.RidbClient(tmp_path / "ridb", "k", fetch=slow, clock=time.time, thread=True)
    t0 = time.perf_counter()
    rec = c.rec_of(_loaded())
    assert time.perf_counter() - t0 < 0.5 and rec["pending"] is True and rec["data"] is None
    keyless = ridb.RidbClient(tmp_path / "ridb2", None, fetch=FakeFetch({}), thread=False)
    keyless.attach(_loaded())
    assert keyless.rec_of(_loaded()) == {"configured": False, "data": None, "pending": False, "error": None, "tried_at": None}


def test_a_park_name_learned_after_the_first_mapping_triggers_a_remap(tmp_path):
    """Review: in production the NPS park is mapped on a thread, so the first Recreation.gov mapping runs without the
    park's name and its week-long cache must not keep that result."""
    fetch = FakeFetch(_pages())
    c = _client(tmp_path, fetch)
    box = _loaded("zion-box", "Zion box")
    c.attach(box)  # no park name yet
    assert "4675310" not in _ids(c.rec_of(box, kick=False)["data"])
    c.rec_of(box, ("Zion National Park",))  # the park is known now
    assert "4675310" in _ids(c.rec_of(box, ("Zion National Park",), kick=False)["data"])
    n = len(fetch.calls)
    c.rec_of(box, ("Zion National Park",))
    assert len(fetch.calls) == n  # and then the cache holds


def test_a_bad_osm_link_is_skipped_not_fatal(tmp_path):
    links = ["https://www.recreation.gov/permits/111", "https://www.recreation.gov/permits/445863"]
    area = _loaded("linky", "Zion National Park", links=links)
    fetch = FakeFetch(_pages(), fail={"facilities/111": urllib.error.HTTPError("u", 404, "Not Found", {}, None)})
    result = _client(tmp_path, fetch).facilities_for(area)
    assert "4675310" in _ids(result, "name") and "445863" in _ids(result, "link") and result["unresolved_links"] == 1


def test_link_fetches_are_capped(tmp_path):
    links = [f"https://www.recreation.gov/permits/{i}" for i in range(1000, 1050)]
    fetch = FakeFetch({})
    _client(tmp_path, fetch).facilities_for(_loaded("many", "Many Links", BBox(10.0, -150.0, 10.1, -149.9), links=links))
    assert sum(1 for u, _ in fetch.calls if "/facilities/" in u and "?" not in u) == ridb.MAX_LINKS


def test_a_rate_limit_pause_reports_unreachable_not_pending(tmp_path):
    now = [1_000.0]
    c = _client(tmp_path, FakeFetch({}, fail={"recareas?": urllib.error.HTTPError("u", 429, "Too Many", {}, None)}), clock=lambda: now[0])
    c.attach(_loaded("first", "First Park"))
    rec = c.rec_of(_loaded("second", "Second Park"))  # never tried, but the pause holds it
    assert rec["pending"] is False and "429" in rec["error"]


ZION = ("Zion National Park",)


def test_a_remap_that_ends_while_the_cache_is_read_is_asked_for_again(tmp_path):
    """The old listing was read, then the re-map finished: said to be final, the phone would never see the new one."""
    c = _client(tmp_path, FakeFetch(_pages()))
    box = _loaded("zion-box", "Zion box")
    c.attach(box)
    c._busy.add("zion-box")  # a re-map with the park's name is under way
    read = c._read

    def ends_after(area_id):
        doc = read(area_id)
        c._read = read
        c._write(area_id, c.facilities_for(box, ZION))
        c._busy.discard(area_id)
        return doc
    c._read = ends_after
    rec = c.rec_of(box, ZION, kick=False)
    assert "4675310" not in _ids(rec["data"]) and rec["pending"] is True
    rec = c.rec_of(box, ZION)
    assert "4675310" in _ids(rec["data"]) and rec["pending"] is False


def test_a_name_learned_as_the_first_mapping_ends_is_still_searched(tmp_path):
    """The first mapping was still running, so nothing was started for the new name; then it ended."""
    c = _client(tmp_path, FakeFetch(_pages()))
    box = _loaded("zion-box", "Zion box")
    c.attach(box)
    c._busy.add("zion-box")  # the first mapping has written its listing and is about to end
    attach = c.attach

    def ends_after(*args):
        attach(*args)
        c._busy.discard("zion-box")
    c.attach = ends_after
    assert c.rec_of(box, ZION)["pending"] is True
    c.attach = attach
    c._busy.discard("zion-box")
    rec = c.rec_of(box, ZION)
    assert "4675310" in _ids(rec["data"]) and rec["pending"] is False


def test_a_remap_in_progress_keeps_the_area_pending(tmp_path):
    """Codex on #13: while a name-enriched re-map runs, rec_of must say pending, or the phone stops polling."""
    import threading

    c = ridb.RidbClient(tmp_path / "ridb", "k", fetch=FakeFetch(_pages()), clock=time.time, thread=True)
    box = _loaded("zion-box", "Zion box")
    c.attach(box)
    for _ in range(100):
        rec = c.rec_of(box, kick=False)
        if rec["data"] is not None and not rec["pending"]:  # written, and its thread is done
            break
        time.sleep(0.02)
    gate = threading.Event()
    fast = FakeFetch(_pages())

    def slow(url, headers):
        gate.wait(5.0)
        return fast(url, headers)
    c.fetch = slow
    rec = c.rec_of(box, ("Zion National Park",))
    assert rec["pending"] is True and rec["data"] is not None  # the old listing shows meanwhile
    gate.set()
    for _ in range(200):
        rec = c.rec_of(box, ("Zion National Park",))
        if not rec["pending"]:
            break
        time.sleep(0.02)
    assert rec["pending"] is False and "4675310" in _ids(rec["data"])
