"""Friends: the stores in data/beta (friendships, trips, names) and the rules for what a friend may see."""
import pytest

from backcountry.api import friends as fr
from backcountry.planning import GenerateRequest

A, B, C = "a@x.com", "b@x.com", "c@x.com"


@pytest.fixture
def fs(tmp_path):
    return fr.FriendStore(tmp_path / "friends.json")


@pytest.fixture
def ts(tmp_path):
    return fr.TripStore(tmp_path / "trips.json")


def test_request_then_accept_makes_friends(fs):
    fs.request(A, B)
    assert fs.outgoing(A) == [B] and fs.incoming(B) == [A]
    assert fs.friends(A) == set()
    assert fs.accept(B, A)
    assert fs.friends(A) == {B} and fs.friends(B) == {A}
    assert fs.outgoing(A) == [] and fs.incoming(B) == []


def test_crossed_requests_make_friends(fs):
    fs.request(A, B)
    fs.request(B, A)
    assert fs.friends(A) == {B}
    assert fs.outgoing(A) == fs.outgoing(B) == fs.incoming(A) == fs.incoming(B) == []


def test_decline_hidden_from_sender(fs):
    fs.request(A, B)
    assert fs.decline(B, A)
    assert fs.incoming(B) == []
    assert fs.outgoing(A) == [B]  # looks exactly like a request nobody answered
    fs.request(A, B)  # already pending: nothing changes
    assert fs.outgoing(A) == [B] and fs.incoming(B) == []
    fs.request(B, A)  # the one who declined can still ask
    assert fs.friends(A) == {B} and fs.outgoing(A) == []


def test_accept_decline_cancel_unfriend_unknown_are_false(fs):
    assert not fs.accept(B, A) and not fs.decline(B, A) and not fs.cancel(A, B) and not fs.unfriend(A, B)
    fs.request(A, B)
    assert fs.cancel(A, B) and fs.outgoing(A) == [] and fs.incoming(B) == []
    fs.request(A, B)
    fs.accept(B, A)
    assert fs.unfriend(B, A) and fs.friends(A) == set()


def test_limits(fs, ts):
    for i in range(fr.MAX_OUTGOING):
        fs.request(A, f"p{i}@x.com")
    with pytest.raises(fr.LimitError):
        fs.request(A, "one-more@x.com")
    for i in range(fr.MAX_TRIPS):
        ts.put(A, f"20260101T000000Z-{i:04d}-1", "r", 1, "x", None)
    with pytest.raises(fr.LimitError):
        ts.put(A, "20260101T000000Z-ffff-1", "r", 1, "x", None)


def test_friend_limit(fs):
    for i in range(fr.MAX_FRIENDS):
        fs.request(f"p{i}@x.com", A)
        fs.accept(A, f"p{i}@x.com")
    fs.request("late@x.com", A)
    with pytest.raises(fr.LimitError):
        fs.accept(A, "late@x.com")


def test_unreadable_file_is_empty(tmp_path):
    path = tmp_path / "friends.json"
    path.write_text("{")
    fs = fr.FriendStore(path)
    assert fs.friends(A) == set()
    fs.request(A, B)
    assert fs.outgoing(A) == [B]


def test_logins_are_normalised(fs):
    fs.request(" A@X.com ", "B@x.COM")
    assert fs.outgoing(A) == [B]


def test_trip_put_keeps_visible_on_resave(ts):
    tid = "20260101T000000Z-abcd-1"
    assert ts.put(A, tid, "20260101T000000Z-abcd", 1, "Loop", None)["visible"] is True
    assert ts.set_visible(A, tid, False)
    assert ts.put(A, tid, "20260101T000000Z-abcd", 1, "Loop 2", None)["visible"] is False
    assert ts.get(A, tid)["name"] == "Loop 2"
    assert ts.put(A, "20260101T000000Z-abcd-2", "20260101T000000Z-abcd", 2, "Other", False)["visible"] is False
    assert ts.delete(A, tid) and ts.get(A, tid) is None and not ts.delete(A, tid)
    assert not ts.set_visible(A, tid, True)


def test_trip_name_trimmed_and_capped(ts):
    e = ts.put(A, "20260101T000000Z-abcd-1", "20260101T000000Z-abcd", 1, "  " + "x" * 300 + " ", None)
    assert e["name"] == "x" * 120


def test_trip_id_pattern():
    assert fr.TRIP_ID.match("20260101T000000Z-abcd-1")
    assert fr.TRIP_ID.match("20260101T000000Z-Ab_-cdEFghIJ-12")
    for bad in ("../x", "20260101T000000Z-abcd", "20260101T000000Z-abcd-123", "x-1", "20260101T000000Z-abcd-1/"):
        assert not fr.TRIP_ID.match(bad)


def test_valid_email():
    assert fr.valid_email(" Sam@Example.com ") == "sam@example.com"
    for bad in ("", "no-at", "a@b", "a b@x.com", "a@x.com/..", "x" * 250 + "@x.com", None, 5):
        assert fr.valid_email(bad) is None


def test_names(tmp_path):
    nb = fr.NameBook(tmp_path / "names.json")
    assert nb.name(A) is None
    nb.see(A, "Sam")
    nb.see(A, None)  # no name sent: keep the last one
    assert nb.name("A@x.com") == "Sam"


class _Allow:
    def __init__(self, *people):
        self.people = set(people)

    def allowed(self, login):
        return login in self.people


def test_friends_of_drops_removed(fs):
    fs.request(A, B)
    fs.accept(B, A)
    fs.request(A, C)
    fs.accept(C, A)
    assert fr.friends_of(fs, _Allow(A, C), A) == {C}
    assert fr.friends_of(fs, _Allow(A, B, C), A) == {B, C}


def test_can_view_trip(fs):
    entry = {"visible": True}
    allow = _Allow(A, B, C)
    assert fr.can_view_trip(fs, allow, A, A, {"visible": False})  # your own, even private
    assert not fr.can_view_trip(fs, allow, B, A, entry)  # not friends
    fs.request(A, B)
    fs.accept(B, A)
    assert fr.can_view_trip(fs, allow, B, A, entry)
    assert not fr.can_view_trip(fs, allow, B, A, {"visible": False})
    assert not fr.can_view_trip(fs, _Allow(B), B, A, entry)  # A was removed


def _candidate(**extra):
    days = [{"index": 1, "length_m": 9000.0, "gain_ft": 800.0}, {"index": 2, "length_m": 12000.0, "gain_ft": 1500.0},
            {"index": 3, "length_m": 10000.0, "gain_ft": 900.0}]
    return {"index": 2, "kind": "loop", "length_m": 31000.0, "gain_ft": 3200.0, "loss_ft": 3200.0,
            "suggestion": "Try widening the daily range to 4-12.", "route": {"keys": [[1, 2, 0]]},
            "pieces": [{"day": 1, "points": [[-79.0, 39.0, 100.0]]}], "waypoints": [{"name": "Camp 1"}],
            "finish": None, "turnaround": None,
            "plan": {"nights": 2, "daily_min_m": 9656.064, "daily_max_m": 17702.784, "max_gain_ft": 2500.0,
                     "days": days}} | extra


def test_shareable_candidate_drops_suggestion_and_limits():
    out = fr.shareable_candidate(_candidate())
    assert "suggestion" not in out
    assert out["plan"]["daily_min_m"] == 9000.0 and out["plan"]["daily_max_m"] == 12000.0
    assert out["plan"]["max_gain_ft"] == 1500.0
    assert out["pieces"] and out["route"] and out["waypoints"]
    assert _candidate()["plan"]["daily_min_m"] == 9656.064  # the source isn't changed


def _run(cand):
    return {"run_id": "20260101T000000Z-abcd", "region": "dolly_sods", "owner": A, "generated_at": "2026-01-01T00:00:00Z",
            "request": {"trailhead": "bear_rocks", "total": [1, 99], "nights": 2, "daily": [1, 50], "max_gain_day": 4000,
                        "type": "any", "count": 3, "camps": ["x"], "avoid": ["y"], "must_visit": ["z"], "level": "hard",
                        "destination": "osm:node/1", "finish": None},
            "start": {"node": 5, "how": "trailhead bear_rocks", "snap_m": 0.0, "name": "Bear Rocks Trailhead"},
            "search": {"loops_found": 289, "via_pairs_tried": 14865, "destination": {"name": "Lion's Head"}},
            "candidates": [_candidate(index=1, length_m=5.0), cand],
            "data_sources": [{"name": "OpenStreetMap", "retrieved_at": "2026-01-01", "attribution": "© OSM"}],
            "data_cut": "2026-10-26", "known_gaps": ["gap"], "diff": None}


def test_copied_run_carries_only_visible_facts():
    run = _run(_candidate())
    out = fr.copied_run(run, 2, "20260102T000000Z-newnewnewnew", B, "Sam")
    req = out["request"]
    m = round(31000.0 / 1609.344, 1)
    assert req["camps"] == [] and req["avoid"] == [] and req["must_visit"] == [] and req["level"] is None
    assert req["total"][0] < m < req["total"][1] and req["total"][1] < 25
    assert req["nights"] == 2 and req["trailhead"] == "bear_rocks" and req["type"] == "loop"
    assert req["daily"][0] <= 9000 / 1609.344 and req["daily"][1] >= 12000 / 1609.344
    assert req["destination"] is None  # the candidate has no turnaround
    assert out["copied_from"] == {"name": "Sam"} and out["owner"] == B
    assert out["run_id"] == "20260102T000000Z-newnewnewnew"
    assert out["search"]["loops_found"] == 0 and "destination" not in out["search"]
    assert len(out["candidates"]) == 1 and out["candidates"][0]["index"] == 1
    assert "suggestion" not in out["candidates"][0]
    assert out["data_sources"] == run["data_sources"] and out["known_gaps"] == ["gap"]
    assert out["data_cut"] == "2026-10-26" and out["region"] == "dolly_sods"
    GenerateRequest.from_dict(req)  # an ordinary request: update and chat work on the copy


def test_copied_run_keeps_destination_when_on_the_map():
    run = _run(_candidate(turnaround={"name": "Lion's Head"}))
    out = fr.copied_run(run, 2, "20260102T000000Z-newnewnewnew", B, "Sam")
    assert out["request"]["destination"] == "osm:node/1"
    assert out["search"]["destination"] == {"name": "Lion's Head"}


def test_copied_day_hike():
    c = _candidate(plan={"nights": 0, "days": [{"index": 1, "length_m": 8000.0, "gain_ft": 500.0}]})
    out = fr.copied_run(_run(c), 2, "20260102T000000Z-newnewnewnew", B, "Sam")
    assert out["request"]["nights"] is None and out["request"]["daily"] is None
    GenerateRequest.from_dict(out["request"])


def test_summary():
    s = fr.summary(_run(_candidate()), 2)
    assert s == {"region": "dolly_sods", "kind": "loop", "length_m": 31000.0, "gain_ft": 3200.0, "days": 3}


def test_shareable_plan_drops_notes_about_the_planners_targets():
    plan = _candidate()["plan"] | {
        "violations": ["Day 2: 7.5 mi is over your 6.0 mi"], "targets": [{"miles": [4, 6]}],
        "notes": ["elevation unknown along this route, so days were split by distance only and gain is not checked",
                  "This route can't fit your day targets: it is 19.00 mi, and they need between 4 and 6",
                  "Designated-site mode: no known camp site (or too few) lies within 400 m"]}
    out = fr.shareable_candidate(_candidate(plan=plan))["plan"]
    assert out["violations"] == [] and out["targets"] == []
    assert out["notes"] == [plan["notes"][0]]


def test_shareable_candidate_drops_every_request_derived_score():
    camps = [{"index": 1, "pinned": True, "site": "osm:node/9", "dist_m": 9000.0}]
    c = _candidate(penalty=3.42, record={"index": 2, "penalty": 3.42, "days_ok": False, "length_m": 31000.0},
                   plan=_candidate()["plan"] | {"ok": False, "penalty": 1.5, "camps": camps})
    out = fr.shareable_candidate(c)
    assert out["penalty"] == 0 and out["record"]["penalty"] == 0 and out["record"]["days_ok"] is None
    assert out["record"]["length_m"] == 31000.0
    assert out["plan"]["ok"] is True and out["plan"]["penalty"] == 0
    assert out["plan"]["camps"][0]["pinned"] is False and out["plan"]["camps"][0]["site"] is None
    assert out["plan"]["camps"][0]["dist_m"] == 9000.0
    assert c["plan"]["camps"][0]["pinned"] is True  # the source isn't changed


def test_copied_record_index_is_one():
    c = _candidate(record={"index": 2, "penalty": 1.0})
    out = fr.copied_run(_run(c), 2, "20260102T000000Z-newnewnewnew", B, "Sam")
    assert out["candidates"][0]["record"]["index"] == 1


def test_copied_run_keeps_the_difficulty_rules():
    run = _run(_candidate()) | {"difficulty_rules": {"version": 3, "scales": {}}}
    out = fr.copied_run(run, 2, "20260102T000000Z-newnewnewnew", B, "Sam")
    assert out["difficulty_rules"] == {"version": 3, "scales": {}}
    assert "difficulty_rules" not in fr.copied_run(_run(_candidate()), 2, "20260102T000000Z-newnewnewnew", B, "Sam")


def test_trip_put_visible_if_new(ts):
    tid = "20260101T000000Z-abcd-1"
    assert ts.put(A, tid, "20260101T000000Z-abcd", 1, "x", None, if_new=False)["visible"] is False
    ts.set_visible(A, tid, True)
    assert ts.put(A, tid, "20260101T000000Z-abcd", 1, "x", None, if_new=False)["visible"] is True
