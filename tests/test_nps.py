"""The National Park Service client (nps.py): a per-park disk cache with TTLs; the key only ever travels in a header."""

import json
import logging
import urllib.error
from pathlib import Path

import pytest

from backcountry import nps
from backcountry.region import BBox, load_region

FIX = Path(__file__).parent / "fixtures" / "nps"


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
        raise AssertionError(f"unexpected url {url}")


def _pages():
    return {"/parks?": (FIX / "parks_small.json").read_bytes(), "/alerts?": (FIX / "shen_alerts.json").read_bytes(),
            "/thingstodo?": (FIX / "shen_things.json").read_bytes()}


def _client(tmp_path, fetch, clock, key="k-secret"):
    return nps.NpsClient(tmp_path / "nps", key, fetch=fetch, clock=clock, thread=False)


def test_key_travels_in_the_header_never_in_the_url_or_the_log(tmp_path, caplog):
    fetch = FakeFetch(_pages())
    c = _client(tmp_path, fetch, lambda: 1_000.0)
    with caplog.at_level(logging.DEBUG, logger="backcountry.nps"):
        data = c.refresh("shen")
    assert fetch.calls and all("k-secret" not in url for url, _ in fetch.calls)
    assert all(h.get("X-Api-Key") == "k-secret" for _, h in fetch.calls)
    assert "k-secret" not in caplog.text and "k-secret" not in json.dumps(data)
    assert data["alerts"] and data["things"] and data["fetched_at"] and data["stale"] is False
    assert data["park"]["parkCode"] == "shen"


def test_cache_is_reused_within_ttl_and_refetched_after(tmp_path):
    now = [1_000.0]
    fetch = FakeFetch(_pages())
    c = _client(tmp_path, fetch, lambda: now[0])
    c.refresh("shen")
    n = len(fetch.calls)
    assert c.due("shen") is False and c.refresh("shen") is not None and len(fetch.calls) == n
    now[0] += nps.ALERTS_TTL_S + 1
    assert c.due("shen") is True
    c.refresh("shen")
    new = [u for u, _ in fetch.calls[n:]]
    assert new and all("/alerts?" in u for u in new)  # only the alerts were due


def test_failed_refresh_keeps_the_cache_and_marks_it_stale(tmp_path):
    now = [1_000.0]
    c = _client(tmp_path, FakeFetch(_pages()), lambda: now[0])
    first = c.refresh("shen")
    now[0] += nps.ALERTS_TTL_S + 1
    c.fetch = FakeFetch({}, fail={"/alerts?": urllib.error.HTTPError("u", 429, "Too Many", {}, None)})
    data = c.refresh("shen")
    assert data["alerts"] == first["alerts"] and data["stale"] is True and "429" in data["error"]
    c.fetch = FakeFetch({"/alerts?": b"<html>not json</html>"})
    assert c.refresh("shen")["stale"] is True


def test_oversize_responses_and_bad_park_codes_are_refused(tmp_path):
    def big(url, headers):
        if "/alerts?" in url:
            raise ValueError("response too big")  # what the default fetch raises past MAX_BYTES
        pages = {"/parks?": (FIX / "parks_small.json").read_bytes(), "/thingstodo?": (FIX / "shen_things.json").read_bytes()}
        return pages[next(k for k in pages if k in url)]
    c = _client(tmp_path, big, lambda: 1.0)
    with pytest.raises(ValueError):
        c.cached("../etc")
    d = c.refresh("shen")
    assert d["stale"] is True and d["alerts"] == [] and "too big" in d["error"] and d["things"]
    assert sorted(p.name for p in (tmp_path / "nps").iterdir()) == ["shen"]  # nothing for "../etc"; the park entry is per park


def test_unconfigured_client_reads_the_cache_and_never_fetches(tmp_path):
    fetch = FakeFetch({})
    c = nps.NpsClient(tmp_path / "nps", None, fetch=fetch, clock=lambda: 1.0, thread=False)
    assert c.configured is False and c.cached("shen") is None and c.refresh("shen") is None and fetch.calls == []


def test_pagination_follows_total(tmp_path):
    page1 = json.dumps({"total": "60", "limit": "50", "start": "0", "data": [{"id": str(i)} for i in range(50)]}).encode()
    page2 = json.dumps({"total": "60", "limit": "50", "start": "50", "data": [{"id": str(i)} for i in range(50, 60)]}).encode()
    fetch = FakeFetch({"/parks?": (FIX / "parks_small.json").read_bytes(), "start=50": page2, "/thingstodo?": page1,
                       "/alerts?": b'{"total":"0","data":[]}'})
    c = _client(tmp_path, fetch, lambda: 1.0)
    assert len(c.refresh("shen")["things"]) == 60


def _region(name, area, bbox=None):
    return type("R", (), {"name": name, "area": area, "bbox": bbox})()


def test_park_for_matches_by_name_and_group_members(tmp_path):
    c = _client(tmp_path, FakeFetch({"/parks?": (FIX / "parks_small.json").read_bytes()}), lambda: 1.0, key="k")
    assert c.park_for(_region("Zion National Park", {"name": "Zion National Park", "osm": None})) == "zion"
    group = _region("Zion (park and nearby wilderness)",
                    {"name": "Zion", "osm": None, "members": [["relation/1", "Zion Wilderness"], ["relation/2", "Zion National Park"]]})
    assert c.park_for(group) == "zion"
    assert c.park_for(_region("Pine Hill Wilderness", {"name": "Pine Hill Wilderness", "osm": None})) is None


def test_park_for_a_hand_made_region_uses_its_bbox(tmp_path):
    c = _client(tmp_path, FakeFetch({"/parks?": (FIX / "parks_small.json").read_bytes()}), lambda: 1.0)
    assert c.park_for(load_region("dolly_sods")) is None  # no NPS unit point inside Dolly Sods' box
    fake = _region("Somewhere", None, BBox(south=37.0, west=-113.3, north=37.6, east=-112.8))
    assert c.park_for(fake) == "zion"  # Zion's point is inside


def test_park_name_and_park_of_never_wait_on_the_network(tmp_path):
    """The parks list is fetched in the background, never in a request: with no cache and a slow network, park_name is
    None at once and park_of says pending at once (the fetch it kicks off runs on its own thread)."""
    import threading
    import time as _time

    started = threading.Event()

    def slow_fetch(url, headers):
        started.set()
        _time.sleep(1.5)
        raise ValueError("slow network")
    c = nps.NpsClient(tmp_path / "nps", "k", fetch=slow_fetch, clock=_time.time, thread=True)
    loaded = type("L", (), {"region": _region("Zion National Park", {"name": "Zion National Park", "osm": None}), "park_code": None,
                            "park_mapped": False})()
    t0 = _time.perf_counter()
    assert c.park_name("zion") is None
    assert c.park_of(loaded) == {"code": None, "configured": True, "data": None, "pending": True}
    assert _time.perf_counter() - t0 < 0.5
    assert started.wait(2.0)  # the fetch did start, off the request thread


def test_a_failed_parks_fetch_leaves_the_area_unmapped_until_it_succeeds(tmp_path):
    """The first attach fails to get the parks list (a rate limit): the area stays pending, not 'no feed', and a
    later attach maps it once the list arrives."""
    import urllib.error

    now = [1_000.0]
    fetch = FakeFetch({}, fail={"/parks?": urllib.error.HTTPError("u", 503, "Unavailable", {}, None)})
    c = _client(tmp_path, fetch, lambda: now[0])
    loaded = type("L", (), {"region": _region("Zion National Park", {"name": "Zion National Park", "osm": None}), "park_code": None,
                            "park_mapped": False})()
    c.attach(loaded)
    park = c.park_of(loaded)
    assert loaded.park_mapped is False and park["pending"] is False and "503" in park["error"]  # unreachable, said so, not "no feed"
    now[0] += nps.PARKS_RETRY_S + 1
    c.fetch = FakeFetch({"/parks?": (FIX / "parks_small.json").read_bytes(), "/alerts?": (FIX / "zion_alerts.json").read_bytes(),
                         "/thingstodo?": (FIX / "zion_things.json").read_bytes()})
    c.attach(loaded)
    assert loaded.park_mapped is True and loaded.park_code == "zion"
    assert c.park_of(loaded)["pending"] is False and c.park_of(loaded)["data"]["alerts"]


def test_a_failed_refresh_is_visible_from_the_cache_and_not_retried_at_once(tmp_path):
    now = [1_000.0]
    c = _client(tmp_path, FakeFetch(_pages()), lambda: now[0])
    c.refresh("shen")
    now[0] += nps.ALERTS_TTL_S + 1
    c.fetch = FakeFetch({}, fail={"/alerts?": urllib.error.HTTPError("u", 503, "Unavailable", {}, None)})
    c.refresh("shen")
    cached = c.cached("shen")
    assert cached["stale"] is True and "503" in cached["error"] and cached["alerts"]  # the old alerts stay, dated
    assert c.due("shen") is False  # a failure a moment ago: no retry on the next request
    now[0] += nps.PARKS_RETRY_S + 1
    assert c.due("shen") is True
    c.fetch = FakeFetch(_pages())
    c.refresh("shen")
    assert c.cached("shen")["stale"] is False and c.cached("shen")["error"] is None


def test_park_of_reports_an_unreachable_service_instead_of_pending_forever(tmp_path):
    now = [1_000.0]
    c = _client(tmp_path, FakeFetch({}, fail={"/parks?": urllib.error.HTTPError("u", 429, "Too Many", {}, None)}), lambda: now[0])
    loaded = type("L", (), {"region": _region("Zion National Park", {"name": "Zion National Park", "osm": None}), "park_code": None,
                            "park_mapped": False})()
    c.attach(loaded)
    park = c.park_of(loaded)
    assert park["pending"] is False and park["code"] is None and "429" in park["error"] and park["tried_at"]
    block, pending = nps_notices_block(c, loaded)
    assert pending is False and block[0]["text"].startswith("Couldn't reach the National Park Service")


def nps_notices_block(client, loaded):
    from backcountry.notices import assemble

    return assemble([], client.park_of(loaded), [])


def test_default_fetch_does_not_follow_redirects(tmp_path):
    """A redirect off developer.nps.gov would carry the key to another host: 3xx is a failure, not a follow."""
    import http.server
    import threading

    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path.startswith("/go"):
                self.send_response(302)
                self.send_header("Location", f"http://127.0.0.1:{self.server.server_port}/leak")
                self.end_headers()
            else:
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b'{"leaked": true}')

        def log_message(self, *a):
            pass
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        with pytest.raises(urllib.error.HTTPError):
            nps.default_fetch(f"http://127.0.0.1:{srv.server_port}/go", {"X-Api-Key": "k"})
    finally:
        srv.shutdown()


def test_a_rate_limit_blocks_every_fetch_for_a_while_and_is_reported(tmp_path):
    """A 429 means the whole key is over its budget: no fetch for RATE_LIMIT_WAIT_S, for any park, and the trip says
    the service couldn't be reached instead of pending."""
    now = [1_000.0]
    fetch = FakeFetch({"/parks?": (FIX / "parks_small.json").read_bytes()},
                      fail={"/alerts?": urllib.error.HTTPError("u", 429, "Too Many", {}, None)})
    c = _client(tmp_path, fetch, lambda: now[0])
    loaded = type("L", (), {"region": _region("Zion National Park", {"name": "Zion National Park", "osm": None}), "park_code": None,
                            "park_mapped": False})()
    c.attach(loaded)  # maps zion, then the alerts fetch is refused
    n = len(fetch.calls)
    park = c.park_of(loaded)
    assert loaded.park_code == "zion" and park["pending"] is False and "429" in park["error"] and park["tried_at"]
    assert c.due("zion") is False and c.due("shen") is False  # the budget is shared: nothing is tried for any park
    for _ in range(5):
        c.park_of(loaded)
    assert len(fetch.calls) == n  # no retry while blocked
    now[0] += nps.RATE_LIMIT_WAIT_S + 1
    assert c.due("zion") is True


def test_a_known_park_with_nothing_cached_after_a_failure_is_unreachable_not_pending(tmp_path):
    now = [1_000.0]
    c = _client(tmp_path, FakeFetch({"/parks?": (FIX / "parks_small.json").read_bytes()},
                                    fail={"parkCode=zion": ValueError("boom")}), lambda: now[0])  # every per-park piece fails
    loaded = type("L", (), {"region": _region("Zion National Park", {"name": "Zion National Park", "osm": None}), "park_code": None,
                            "park_mapped": False})()
    c.attach(loaded)
    park = c.park_of(loaded)
    assert park["code"] == "zion" and park["pending"] is False and "boom" in park["error"]
    from backcountry.notices import assemble

    block, pending = assemble([], park, [])
    assert pending is False and block[0]["text"].startswith("Couldn't reach the National Park Service; last tried")


def test_a_rate_limit_on_the_parks_list_pauses_the_parks_list_too(tmp_path):
    """Codex finding on #12: after a 429 on the parks list, attach() retried it after a minute and every refused
    request reset the pause. While blocked, parks() returns the cache (or nothing) and attach() does not fetch."""
    now = [1_000.0]
    fetch = FakeFetch({}, fail={"/parks?": urllib.error.HTTPError("u", 429, "Too Many", {}, None)})
    c = _client(tmp_path, fetch, lambda: now[0])
    loaded = type("L", (), {"region": _region("Zion National Park", {"name": "Zion National Park", "osm": None}), "park_code": None,
                            "park_mapped": False})()
    c.attach(loaded)
    n = len(fetch.calls)
    now[0] += nps.PARKS_RETRY_S + 1
    park = c.park_of(loaded)  # would re-attach after a transient failure; not while the key is over budget
    c.attach(loaded)
    assert len(fetch.calls) == n and park["pending"] is False and "429" in park["error"]
    now[0] += nps.RATE_LIMIT_WAIT_S
    c.attach(loaded)
    assert len(fetch.calls) > n


def test_the_shared_rate_limit_error_does_not_reach_areas_without_a_park(tmp_path):
    """Codex finding on #12: Dolly Sods (mapped to no park) must keep 'No official notice feed', not 'Couldn't reach'."""
    now = [1_000.0]
    fetch = FakeFetch({"/parks?": (FIX / "parks_small.json").read_bytes()},
                      fail={"/alerts?": urllib.error.HTTPError("u", 429, "Too Many", {}, None)})
    c = _client(tmp_path, fetch, lambda: now[0])
    zion = type("L", (), {"region": _region("Zion National Park", {"name": "Zion National Park", "osm": None}), "park_code": None,
                          "park_mapped": False})()
    c.attach(zion)  # maps, then the alerts 429 blocks the key
    assert c.blocked
    sods = type("L", (), {"region": load_region("dolly_sods"), "park_code": None, "park_mapped": False})()
    c.attach(sods)
    park = c.park_of(sods)
    assert park["code"] is None and park["pending"] is False and park["error"] is None
    from backcountry.notices import assemble

    block, _ = assemble([], park, [])
    assert block[0]["text"] == "No official notice feed for this area."


def test_a_rate_limit_elsewhere_does_not_mark_fresh_park_data_stale(tmp_path):
    """Codex finding on #12: a 429 on one park must not make another park's complete, in-date cache say
    'couldn't refresh'; the shared block only matters where a fetch is actually due."""
    now = [1_000.0]
    c = _client(tmp_path, FakeFetch(_pages()), lambda: now[0])
    c.refresh("shen")  # complete and fresh
    shen = type("L", (), {"region": _region("Shenandoah National Park", {"name": "Shenandoah National Park", "osm": None}),
                          "park_code": "shen", "park_mapped": True})()
    c.fetch = FakeFetch({"/parks?": (FIX / "parks_small.json").read_bytes()},
                        fail={"parkCode=zion": urllib.error.HTTPError("u", 429, "Too Many", {}, None)})
    zion = type("L", (), {"region": _region("Zion National Park", {"name": "Zion National Park", "osm": None}), "park_code": None,
                          "park_mapped": False})()
    c.attach(zion)
    assert c.blocked and c.park_of(zion)["error"]
    park = c.park_of(shen)
    assert park["error"] is None and park["data"]["stale"] is False and park["data"]["error"] is None
    now[0] += nps.ALERTS_TTL_S + 1  # shen's alerts are due; the first block has lapsed, so provoke another 429
    c.kick("zion")
    assert c.blocked
    park = c.park_of(shen)  # now the block does stop a fetch this park needs: say so, keep the old alerts
    assert park["data"]["stale"] is True and "429" in park["error"] and park["data"]["alerts"]


def test_a_refresh_that_ends_while_the_cache_is_read_is_asked_for_again(tmp_path):
    """Part of the park's data was read, then the rest landed: said to be final, the phone would never see the rest."""
    c = _client(tmp_path, FakeFetch(_pages()), lambda: 1_000.0)
    loaded = type("L", (), {"region": None, "park_code": "shen", "park_mapped": True})()
    c.refresh("shen")
    c._path("shen", "things").unlink()  # still on its way
    c._busy.add("shen")
    cached = c.cached

    def ends_after(code):
        data = cached(code)
        c.cached = cached
        c.refresh(code)
        c._busy.discard(code)
        return data
    c.cached = ends_after
    park = c.park_of(loaded)
    assert not park["data"]["things"] and park["pending"] is True
    park = c.park_of(loaded)
    assert park["data"]["things"] and park["pending"] is False
