"""The area feed's pure pieces: trip names, card lines and profiles, misses, the request, pages."""

import pytest

from backcountry.feed import trip_name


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
