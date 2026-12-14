"""Recreation.gov permits and tickets as notices (notices.ridb_notices and assemble), on recorded real responses."""

import json
import re
from pathlib import Path

from backcountry import notices as N

FIX = Path(__file__).parent / "fixtures" / "ridb"


def _facilities(name, rule="name"):
    return [dict(r, rule=rule) for r in json.loads((FIX / name).read_text())["RECDATA"]]


def _rec(facilities, **over):
    return {"facilities": facilities, "fetched_at": "2026-12-13T10:00:00Z", "stale": False, "error": None, "truncated": False} | over


def test_angels_landing_seasons_collapse_into_one_linked_notice():
    items = N.route_items(["Angels Landing Trail", "West Rim Trail"], "Grotto Trailhead", None, None, [])
    out = N.ridb_notices(_rec(_facilities("zion_facilities.json")), items, {"4675310": "Angels Landing Trail"})
    angels = [n for n in out if n["text"].startswith("Angels Landing")]
    assert len(angels) == 1
    a = angels[0]
    assert a["text"].startswith("Angels Landing (Recreation.gov): permits by season: ") and "Spring" in a["text"] and "Winter" in a["text"]
    assert a["kind"] == "permit" and a["matched"] and a["applies_to"] == "trail: Angels Landing Trail"
    assert len(a["links"]) == 4 and all(re.fullmatch(r"https://www\.recreation\.gov/permits/\d+", u) for u in a["links"])
    assert a["source"]["name"] == "Recreation.gov" and a["source"]["as_of"] == "2026-02-25"
    assert a["source"]["checked_at"] == "2026-12-13T10:00:00Z"


def test_commercial_use_and_non_permit_types_are_left_out():
    out = N.ridb_notices(_rec(_facilities("zion_facilities.json")), [], {})
    text = " ".join(n["text"] for n in out)
    assert "Commercial Use" not in text and "Dump Station" not in text and "Campground" not in text and "Visitor Center" not in text
    assert any("Shuttle Tickets" in n["text"] and n["kind"] == "ticket" for n in out)


def test_old_rag_tickets_match_the_destination_by_name():
    items = N.route_items(["Ridge Trail", "Saddle Trail"], "Old Rag Lower Lot", None, "Old Rag Mountain", [])
    out = N.ridb_notices(_rec(_facilities("shen_facilities.json")), items, {})
    t = next(n for n in out if n["text"].startswith("Old Rag Mountain Tickets"))
    assert t["kind"] == "ticket" and t["matched"] and t["applies_to"] == "destination: Old Rag Mountain"
    assert t["text"] == ("Old Rag Mountain Tickets (Recreation.gov): Welcome to Old Rag Mountain, one of Shenandoah National "
                         "Park’s most popular hikes.")
    assert t["links"] == ["https://www.recreation.gov/ticket/facility/10088450"]


def test_unmatched_permits_are_park_wide():
    items = N.route_items(["West Rim Trail"], "West Rim Trailhead North", "Grotto Trailhead", None, [])
    out = N.ridb_notices(_rec(_facilities("zion_facilities.json")), items, {})
    w = next(n for n in out if n["text"].startswith("Zion National Park Overnight Wilderness Permits (Recreation.gov)"))
    assert not w["matched"] and w["applies_to"] == "park"


def test_empty_and_html_only_descriptions():
    base = {"FacilityTypeDescription": "Permit", "FacilityLatitude": 0, "FacilityLongitude": 0, "LastUpdatedDate": "2026-01-02",
            "ParentRecAreaID": "1", "rule": "name"}
    facs = [base | {"FacilityID": "11", "FacilityName": "Quiet Permit", "FacilityDescription": ""},
            base | {"FacilityID": "12", "FacilityName": "Linky Permit", "FacilityDescription": "<p><a href='https://x.example'></a></p>"}]
    texts = sorted(n["text"] for n in N.ridb_notices(_rec(facs), [], {}))
    assert texts == ["Linky Permit (Recreation.gov).", "Quiet Permit (Recreation.gov)."]


def _park(**rec):
    return {"code": None, "configured": True, "data": None, "pending": False, "rec": rec}


def test_assemble_with_rec_states():
    texts = lambda block: [n["text"] for n in block]  # noqa: E731
    block, pending = N.assemble([], _park(configured=False, data=None), [])
    assert texts(block).count(N.REC_NOT_SET_UP) == 1 and not pending
    block, _ = N.assemble([], _park(configured=True, data=None, error="HTTP Error 503", tried_at="2026-12-13T10:04:00Z"), [])
    assert "Couldn't reach Recreation.gov; last tried 2026-12-13 10:04." in texts(block)
    block, pending = N.assemble([], _park(configured=True, data=None, pending=True), [])
    assert pending and not any("Recreation.gov" in t for t in texts(block))
    block, _ = N.assemble([], _park(configured=True, data=_rec([], truncated=True)), [])
    assert N.REC_TRUNCATED in texts(block)
    block, _ = N.assemble([], {"code": None, "configured": True, "data": None, "pending": False}, [])
    assert not any("Recreation.gov" in t for t in texts(block))  # callers without rec data are unchanged


def test_osm_links_attach_a_facility_to_its_trail():
    osm = [N.notice("permit", "Permit to hike Scout Trail, 0.4 mi of this trip.", applies_to="trail: Scout Trail", matched=True,
                    source="OpenStreetMap", links=["https://www.recreation.gov/permits/4675310"])]
    items = N.route_items(["Scout Trail"], "Grotto Trailhead", None, None, [])
    block, _ = N.assemble(osm, _park(configured=True, data=_rec(_facilities("zion_facilities.json"))), items)
    angels = next(n for n in block if n["text"].startswith("Angels Landing (Recreation.gov)"))
    assert angels["matched"] and angels["applies_to"] == "trail: Scout Trail"


def test_recgov_ids_and_booking_urls():
    assert N.recgov_ids(["https://www.recreation.gov/permits/4675310", "https://www.recreation.gov/ticket/facility/10088450",
                         "https://www.recreation.gov/permits/AP26546", "https://example.com/permits/1"]) == {"4675310", "10088450"}
    assert N.booking_url({"FacilityID": "1", "FacilityTypeDescription": "Ticket Facility"}) == "https://www.recreation.gov/ticket/facility/1"


def test_test_records_are_left_out():
    """Recreation.gov's live Zion list holds "Fake Day Use Lottery Permit" (id 9994251918, enabled, reservable)."""
    base = {"FacilityTypeDescription": "Permit", "FacilityDescription": "", "FacilityLatitude": 37.2, "FacilityLongitude": -113.0,
            "LastUpdatedDate": "2026-02-25", "ParentRecAreaID": "2994", "rule": "name"}
    facs = [base | {"FacilityID": "9994251918", "FacilityName": "Fake Day Use Lottery Permit"},
            base | {"FacilityID": "77", "FacilityName": "Test Permit Do Not Use"},
            base | {"FacilityID": "78", "FacilityName": "Testament Canyon Permit"}]
    assert [n["text"] for n in N.ridb_notices(_rec(facs), [], {})] == ["Testament Canyon Permit (Recreation.gov)."]


def _f(fid, name, desc=""):
    return {"FacilityID": fid, "FacilityName": name, "FacilityTypeDescription": "Permit", "FacilityDescription": desc,
            "FacilityLatitude": 1, "FacilityLongitude": 1, "LastUpdatedDate": "2026-02-25", "ParentRecAreaID": "1", "rule": "name"}


def test_shared_prefixes_say_by_season_only_when_they_are_seasons():
    out = N.ridb_notices(_rec([_f("1", "Coyote Buttes: North (Wave)"), _f("2", "Coyote Buttes: South")]), [], {})
    assert [n["text"] for n in out] == ["Coyote Buttes (Recreation.gov): permits: North (Wave); South."]
    out = N.ridb_notices(_rec([_f("3", "Mount Whitney: Day Use (May 1 - Nov 1)"), _f("4", "Mount Whitney: Winter")]), [], {})
    assert out[0]["text"].startswith("Mount Whitney (Recreation.gov): permits by season: ")


def test_first_sentence_survives_abbreviations():
    out = N.ridb_notices(_rec([_f("5", "Whitney Zone", "<p>Mt. Whitney permits are required for the U.S. Forest Service zone. Apply early.</p>")]), [], {})
    assert out[0]["text"] == "Whitney Zone (Recreation.gov): Mt. Whitney permits are required for the U.S. Forest Service zone."


def test_assemble_keeps_rec_pending_with_cached_data():
    block, pending = N.assemble([], _park(configured=True, data=_rec([]), pending=True), [])
    assert pending is True


def test_trail_links_attach_without_a_permit_notice():
    """Codex on #13: a trail tagged website=recreation.gov/permits/<id> but not access=permit still links its facility."""
    edges = [{"name": "Scout Trail", "tags": {"website": "https://www.recreation.gov/permits/4675310"}, "is_road": False,
              "length_m": 500.0, "source": "osm:way/1", "permit": False}]
    links = N.route_links(edges)
    assert links == {"4675310": "Scout Trail"}
    items = N.route_items(["Scout Trail"], "Grotto Trailhead", None, None, [])
    block, _ = N.assemble([], _park(configured=True, data=_rec(_facilities("zion_facilities.json"))), items, links=links)
    angels = next(n for n in block if n["text"].startswith("Angels Landing (Recreation.gov)"))
    assert angels["matched"] and angels["applies_to"] == "trail: Scout Trail"
