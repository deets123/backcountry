"""The area feed's pure pieces: trip names, card lines and profiles, misses, the request, pages."""

import pytest

import math

from pyproj import Transformer
from shapely.geometry import LineString, Point

from backcountry.feed import (MAX_LINE_POINTS, MAX_PROFILE_POINTS, FeedRequest, Pages, card_line, card_profile, misses,
                              trip_name)
from backcountry.planning import RequestError

CRS = "EPSG:32617"


def e(name, length, road=False):
    return {"name": name, "length_m": length, "is_road": road}


def test_name_uses_the_destination_first():
    edges = [e("Red Creek Trail", 9000)]
    assert trip_name("out_and_back", edges, "Grotto Trailhead", "Angels Landing") == "Angels Landing out and back"


def test_name_is_the_two_longest_named_trails_without_the_word_trail():
    edges = [e("Big Stonecoal Trail", 4000), e("Red Creek Trail", 5000), e("Red Creek Trail", 3000),
             e("Dunkenbarger Trail", 6000)]
    # Red Creek's two pieces add up to 8000 m, the longest
    assert trip_name("loop", edges, "Bear Rocks Trailhead", None) == "Red Creek and Dunkenbarger loop"


def test_name_skips_roads_and_unnamed_ways():
    edges = [e("Forest Road 75", 20000, road=True), e(None, 9000), e("Bear Rocks Trail", 3000)]
    assert trip_name("out_and_back", edges, "Bear Rocks Trailhead", None) == "Bear Rocks out and back"


def test_name_falls_back_to_the_start_then_to_unnamed():
    roads = [e("Forest Road 75", 20000, road=True), e(None, 900)]
    assert trip_name("loop", roads, "Bear Rocks Trailhead", None) == "Loop from Bear Rocks Trailhead"
    assert trip_name("lollipop", roads, None, None) == "Unnamed lollipop"
    assert trip_name("out_and_back", roads, None, None) == "Unnamed out and back"
    assert trip_name("one_way", roads, "Gap", None) == "One way from Gap"


def test_trail_is_dropped_only_as_a_word():
    edges = [e("Trailside Path", 5000), e("Lost Trail Ridge", 4000)]
    assert trip_name("loop", edges, None, None) == "Trailside Path and Lost Ridge loop"


# --- card lines and profiles -------------------------------------------------


def wiggly(n=6000, step=6.0):
    """A long switchbacking line in UTM 17N: every vertex a little off the straight line."""
    return LineString([(500000 + i * step, 4300000 + 40 * math.sin(i / 7) + (i % 3)) for i in range(n)])


def to_utm(lon, lat):
    return Transformer.from_crs("EPSG:4326", CRS, always_xy=True).transform(lon, lat)


def test_card_line_stays_on_the_route_and_within_the_caps():
    line = wiggly()
    spans = [(0.0, line.length / 3), (line.length / 3, 2 * line.length / 3), (2 * line.length / 3, line.length)]
    days = card_line(line, CRS, spans)
    assert len(days) == 3 and sum(len(d) for d in days) <= MAX_LINE_POINTS
    for day in days:
        for lon, lat in day:
            assert line.distance(Point(*to_utm(lon, lat))) < 0.5  # on the route itself, never a made-up point
    for a, b in zip(days, days[1:]):
        assert a[-1] == b[0]  # neighboring days share their camp point
    ll = [p for d in days for p in d]
    utm = LineString([to_utm(*p) for p in ll])
    if max(utm.distance(Point(c)) for c in line.coords[::25]) > 15.5:  # only when 15 m can't fit in 200 points
        assert len(line.simplify(15.0, preserve_topology=False).coords) > MAX_LINE_POINTS


def test_card_line_keeps_a_short_route_within_15_m():
    line = wiggly(n=400)
    (day,) = card_line(line, CRS, [(0.0, line.length)])
    utm = LineString([to_utm(*p) for p in day])
    assert len(day) <= MAX_LINE_POINTS and max(utm.distance(Point(c)) for c in line.coords) <= 15.5


def test_card_profile_is_thinned_and_keeps_unknown_feet():
    d = [i * 10.0 for i in range(3000)]
    prof = {"d_m": d, "z_m": [1000 + (x % 300) for x in d]}
    spans = [(0.0, 12000.0), (12000.0, d[-1])]
    days = card_profile(prof, spans)
    assert sum(len(p) for p in days) <= MAX_PROFILE_POINTS
    assert days[0][0] == [0, round(1000 * 3.28084)] and days[1][-1][0] == round(d[-1])
    assert days[0][-1][0] == days[1][0][0] == 12000  # a day starts where the last ended, in trip meters
    unknown = card_profile({"d_m": d, "z_m": [None] * len(d)}, spans)
    assert unknown == [[[0, None], [12000, None]], [[12000, None], [29990, None]]]  # no elevation: just the ends
    assert card_profile(None, [(0.0, 500.0)]) == [[[0, None], [500, None]]]


# --- misses ------------------------------------------------------------------


def test_misses_are_the_plans_violations_in_plain_words():
    v = ["Day 2: 11.84 mi is over your 11.00 mi target", "Day 1: 4.10 mi is under the 6.00 mi daily minimum",
         "Day 3: 2,712 ft of climbing is over the 2,500 ft daily gain cap", "Day 1 came out hard, not moderate"]
    assert misses(v, 30000.0, (18, 33), None, None) == [
        "Day 2 is 11.8 mi, over your 11 mi", "Day 1 is 4.1 mi, under your 6 mi",
        "Day 3 climbs 2,712 ft, over your 2,500 ft", "Day 1 came out hard, not moderate"]


def test_misses_say_when_the_whole_trip_is_out_of_range():
    assert misses([], 9.0 * 1609.344, (5, 8), None, None) == ["It's 9 mi, over your 8 mi"]
    assert misses([], 4.0 * 1609.344, (5, 8), None, None) == ["It's 4 mi, under your 5 mi"]
    assert misses([], 6.0 * 1609.344, (5, 8), 2700.4, 2500.0) == ["It climbs 2,700 ft, over your 2,500 ft"]
    assert misses([], 6.0 * 1609.344, (5, 8), None, 2500.0) == []  # unknown climbing isn't a miss


# --- the feed's request ------------------------------------------------------

BACKPACKING = {"kind": "backpacking", "nights": 2, "daily": [6, 11], "total": None, "levels": ["moderate", "hard"],
               "type": "any", "max_gain_day": None, "no_roads": False, "avoid_permit": False, "camps_at_sites": False,
               "must_visit": [], "avoid": [], "destination": None}
DAY_HIKE = BACKPACKING | {"kind": "day_hike", "nights": None, "daily": None, "total": [5, 10], "levels": []}


def test_backpacking_total_is_daily_times_days():
    f = FeedRequest.from_dict(BACKPACKING)
    req = f.for_start("1234")
    assert req.total == (18.0, 33.0) and req.nights == 2 and req.daily == (6.0, 11.0) and req.trailhead == "1234"
    assert req.type == "any" and req.level is None and f.levels == ("moderate", "hard")


def test_day_hike_needs_total_and_has_no_nights():
    req = FeedRequest.from_dict(DAY_HIKE).for_start("9")
    assert req.total == (5.0, 10.0) and req.nights is None and req.daily is None
    with pytest.raises(RequestError) as e:
        FeedRequest.from_dict(DAY_HIKE | {"total": None})
    assert e.value.field == "total"


@pytest.mark.parametrize("change,field", [
    ({"type": "one_way"}, "type"), ({"type": "zigzag"}, "type"), ({"kind": "canoe"}, "kind"),
    ({"nights": 0}, "nights"), ({"nights": None}, "nights"), ({"daily": None}, "daily"),
    ({"levels": ["epic"]}, "levels"), ({"levels": "hard"}, "levels"), ({"max_gain_day": "lots"}, "max_gain_day"),
    ({"no_roads": "yes"}, "no_roads"), ({"must_visit": "Red Creek"}, "must_visit"),
])
def test_bad_feed_settings_name_the_field(change, field):
    with pytest.raises(RequestError) as e:
        FeedRequest.from_dict(BACKPACKING | change)
    assert e.value.field == field


def test_same_settings_make_the_same_cache_key():
    a = FeedRequest.from_dict(BACKPACKING)
    b = FeedRequest.from_dict(dict(reversed(list(BACKPACKING.items()))) | {"levels": ["hard", "moderate"]})
    assert a.key() == b.key() and a.key() != FeedRequest.from_dict(BACKPACKING | {"nights": 3}).key()


# --- pages ---------------------------------------------------------------------


def t(start, rank):
    return {"start": start, "rank": (0, rank), "id": f"{start}{rank}"}


def ids(pages):
    return [[x["id"] for x in p] for p in pages.pages]


def test_at_most_two_trips_from_one_start_on_a_page():
    p = Pages(size=4, per_start=2)
    for tr in [t("a", 1), t("a", 2), t("a", 3), t("b", 1), t("c", 1), t("b", 2), t("c", 2)]:
        p.add(tr)
    assert ids(p) == [["a1", "a2", "b1", "c1"], ["a3", "b2", "c2"]]  # a3 waited for the next page


def test_published_trips_never_move():
    p = Pages(size=3, per_start=2)
    seen = []
    for tr in [t("a", 5), t("b", 9), t("a", 1), t("c", 0), t("d", 2), t("a", 0)]:
        p.add(tr)
        now = [x["id"] for x in p.published()]
        assert now[:len(seen)] == seen  # only ever added after what was already there
        seen = now


def test_finish_places_what_waited_on_later_pages():
    p = Pages(size=4, per_start=2)
    for tr in [t("a", 1), t("a", 2), t("a", 3), t("a", 4), t("a", 5), t("b", 1)]:
        p.add(tr)
    p.finish()
    assert ids(p) == [["a1", "a2", "b1"], ["a3", "a4"], ["a5"]]  # still at most 2 from one start a page


def test_finish_opens_a_page_when_two_starts_wait():
    p = Pages(size=3, per_start=1)
    for tr in [t("a", 1), t("a", 2), t("b", 1), t("b", 2), t("c", 1)]:
        p.add(tr)
    p.finish()
    assert ids(p) == [["a1", "b1", "c1"], ["a2", "b2"]]


def test_full_pages_and_the_cap():
    p = Pages(size=2, per_start=2)
    for i in range(5):
        p.add(t(f"s{i}", 0))
    assert p.full_pages() == 2 and len(p.published()) == 5
    p.finish(limit=3)
    assert len(p.published()) == 3 and p.full_pages() == 2  # done: the short last page counts


def test_misses_never_round_away_the_difference():
    v = ["Day 1: 5.96 mi is under your 6.00 mi target", "Day 2: 11.04 mi is over the 11.00 mi daily max"]
    assert misses(v, 30000.0, (18, 33), None, None) == ["Day 1 is 5.96 mi, under your 6 mi",
                                                         "Day 2 is 11.04 mi, over your 11 mi"]
    assert misses([], 8.04 * 1609.344, (5, 8), None, None) == ["It's 8.04 mi, over your 8 mi"]


def test_a_backpacking_trip_isnt_missed_against_a_total_nobody_entered():
    """PR 18 review: the total is daily x days, which the person didn't type; the day misses already say it."""
    v = ["Day 1: 5.00 mi is under your 6.00 mi target"]
    assert misses(v, 17.0 * 1609.344, (18, 33), None, None, day_hike=False) == ["Day 1 is 5 mi, under your 6 mi"]
