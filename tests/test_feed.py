"""The area feed's pure pieces: trip names, card lines and profiles, misses, the request, pages."""

import pytest

import math

from pyproj import Transformer
from shapely.geometry import LineString, Point

from backcountry.feed import MAX_LINE_POINTS, MAX_PROFILE_POINTS, card_line, card_profile, misses, trip_name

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
