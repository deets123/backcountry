import re

from backcountry import ingest, osm_index
from backcountry.graph import build_graph, qa_summary
from backcountry.trailheads import find_candidates
from conftest import LONE_PEAK, MINI_DATE, PARK_BBOX

CRS = "EPSG:32606"  # UTM 6N covers the fixture's lon -150..-149


def test_build_counts(index_path, index):
    meta = osm_index.index_meta(index)
    assert meta["extract_date"] == MINI_DATE and meta["built_at"]


def test_cut_matches_overpass_shape(index):
    raw = osm_index.cut(index, PARK_BBOX, MINI_DATE)
    tg = build_graph(raw, CRS)  # graph builds unchanged
    assert tg.graph.number_of_edges() > 0
    assert raw["source"].startswith("OpenStreetMap via Geofabrik")
    assert raw["attribution"] == ingest.OSM_ATTRIBUTION and raw["osm_base"] == MINI_DATE
    way = next(e for e in raw["response"]["elements"] if e["type"] == "way" and "highway" in e["tags"])
    assert len(way["geometry"]) == len(way["nodes"]) and {"timestamp", "version", "bounds"} <= way.keys()
    assert way["version"] == 3 and way["timestamp"] == "2026-01-15T00:00:00Z"


def test_cut_geometry_is_exact(index):
    raw = osm_index.cut(index, PARK_BBOX, MINI_DATE)
    rim = next(e for e in raw["response"]["elements"] if e["type"] == "way" and e["tags"].get("name") == "Rim Trail")
    assert rim["geometry"][0] == {"lat": 10.25, "lon": -149.85}  # the fixture's vertex, to OSM's 7 decimals


def test_cut_keeps_trailhead_spring_and_parking(index):
    raw = osm_index.cut(index, PARK_BBOX, MINI_DATE)
    tg = build_graph(raw, CRS)
    cands = find_candidates(tg, raw, qa_summary(tg)["node_component"])["candidates"]
    kinds = {k for c in cands for k in c["kinds"]}
    assert {"osm_trailhead", "trail_road_junction", "parking_nearby"} <= kinds
    assert [p["name"] for p in ingest.water_features(raw)["points"]] == ["Hidden Spring"]


def test_cut_includes_boundaries_with_bounds(index):
    raw = osm_index.cut(index, PARK_BBOX, MINI_DATE)
    names = {e["tags"].get("name") for e in raw["response"]["elements"] if "boundary" in e.get("tags", {}) and e.get("bounds")}
    assert {"Testpark National Park", "Testpark Wilderness"} <= names


def test_cut_outside_has_no_ways(index):
    raw = osm_index.cut(index, (-149.4, 10.6, -149.3, 10.7), MINI_DATE)
    assert not [e for e in raw["response"]["elements"] if e["type"] == "way" and "highway" in e.get("tags", {})]


def test_search_park_ranks_first(index):
    r = osm_index.search(index, "Testpark")  # a hamlet is named exactly "Testpark": the park still comes first
    assert [x["type_label"] for x in r[:2]] == ["National Park", "Protected Area"]
    assert any(x["kind"] == "place" and x["name"] == "Testpark" for x in r[2:])
    assert r[0]["state"] == "Statea" and r[0]["kind"] == "area" and r[0]["osm"] == "relation/3003"
    w, s, e, n = r[0]["bbox"]
    assert (round(w, 2), round(s, 2), round(e, 2), round(n, 2)) == PARK_BBOX


def test_search_place_and_trail(index):
    peak = osm_index.search(index, "Lone Peak")[0]
    assert peak["kind"] == "place" and peak["type_label"] == "Peak" and peak["center"] == list(LONE_PEAK)
    trail = osm_index.search(index, "Rim Trail")
    assert len(trail) == 1 and trail[0]["type_label"] == "Trail"  # two ways, one result


def test_search_finds_areas_among_many_place_matches(index, monkeypatch):
    monkeypatch.setattr(osm_index, "PLACE_CANDIDATES", 1)  # the US has hundreds of places named "Zion..."
    r = osm_index.search(index, "Testpark")
    assert [x["osm"] for x in r[:2]] == ["relation/3003", "relation/3004"]


def test_search_leaves_out_places_outside_the_us(index):
    assert not [x for x in osm_index.search(index, "Testpark") if x["name"] == "Testpark Bay"]


def test_area_labels_follow_protection_title_not_the_boundary_tag(index):
    # OSM uses boundary=national_park loosely (monuments, forests, recreation areas): never label those parks
    monument = osm_index.search(index, "Testrock")[0]
    assert (monument["type_label"], monument["park"]) == ("National Monument", False)
    forest = osm_index.search(index, "Testwood")[0]
    assert (forest["type_label"], forest["park"]) == ("Protected Area", False)
    assert osm_index.search(index, "Testpark National Park")[0]["type_label"] == "National Park"


def test_search_prefix(index):
    assert osm_index.search(index, "lone pe")[0]["name"] == "Lone Peak"


def test_search_same_name_two_states(index):
    r = osm_index.search(index, "Bear Creek")
    assert sorted(x["state"] for x in r) == ["Statea", "Stateb"]


def test_states_are_not_search_results(index):
    assert osm_index.search(index, "Statea") == []


def test_containing_areas_smallest_first(index):
    areas = osm_index.containing_areas(index, *LONE_PEAK)
    assert [a["name"] for a in areas] == ["Testpark Wilderness", "Testpark National Park"]  # states excluded
    assert [a["park"] for a in areas] == [False, True] and areas[0]["area_km2"] < areas[1]["area_km2"]


def test_state_at(index):
    assert osm_index.state_at(index, *LONE_PEAK) == "Statea"
    assert osm_index.state_at(index, -149.2, 10.5) == "Stateb"
    assert osm_index.state_at(index, 0.0, 0.0) is None


def test_search_text_is_data(index):
    for q in ['" OR 1=1 --', "'; DROP TABLE elements; --", "name:*", "NEAR(a b)", "\x00", "a" * 5000, "*", "   ", "(("]:
        assert isinstance(osm_index.search(index, q), list)  # no exception, no SQL error
    assert osm_index.search(index, "Testpark")  # tables still there


def test_index_is_read_only(index):
    import sqlite3

    import pytest

    with pytest.raises(sqlite3.OperationalError):
        index.execute("DELETE FROM areas")


# --- build progress ----------------------------------------------------------------------------------------


def _build(tmp_path, name, **kw):
    from conftest import FIXTURES

    lines = []
    osm_index.build_index(FIXTURES / "mini.osm", tmp_path / name, MINI_DATE, progress=lines.append, every_s=0, **kw)
    return lines


def test_first_build_reports_stages_without_a_guessed_total(tmp_path):
    lines = _build(tmp_path, "a.sqlite")
    for stage in ("Reading nodes", "Reading ways", "Building areas", "Saving"):
        assert any(line.startswith(stage) for line in lines), stage
    assert not any("%" in line for line in lines)  # no earlier build to compare with: counts only


def test_build_records_totals_for_the_next_build(tmp_path):
    _build(tmp_path, "a.sqlite")
    con = osm_index.open_index(tmp_path / "a.sqlite")
    seen = osm_index.index_meta(con)["progress"]["seen"]
    con.close()
    assert seen["node"] > 0 and seen["way"] > 0 and seen["area"] > 0


def test_later_build_shows_percent_from_the_previous_build(tmp_path):
    _build(tmp_path, "a.sqlite")
    con = osm_index.open_index(tmp_path / "a.sqlite")
    previous = osm_index.index_meta(con)["progress"]
    con.close()
    lines = _build(tmp_path, "b.sqlite", previous=previous)
    assert any(re.search(r"\d+% overall", line) for line in lines)


def test_progress_percent_weights_stages_by_previous_time():
    t = [0.0]
    lines = []
    p = osm_index.Progress(lines.append, previous={"seen": {"node": 100, "way": 100, "area": 0},
                                                   "stage_s": {"node": 10.0, "way": 30.0, "area": 0.0}},
                           every_s=0, clock=lambda: t[0])
    for _ in range(50):
        p.tick("node")
    t[0] = 5.0
    p.tick("node")
    assert "13% overall" in lines[-1]  # 51 of 100 nodes = 5.1 of 40 previous seconds
    assert "of about 100" in lines[-1]


# --- short names and abbreviations ------------------------------------------------------------


def test_abbreviations_expand_whole_words():
    from backcountry.osm_index import expand_abbreviations

    assert expand_abbreviations("zion np") == "zion National Park"
    assert expand_abbreviations("Pisgah NF") == "Pisgah National Forest"
    assert expand_abbreviations("Lake Mead NRA") == "Lake Mead National Recreation Area"
    assert expand_abbreviations("Bears Ears NM") == "Bears Ears National Monument"
    assert expand_abbreviations("Custer SP") == "Custer State Park"
    assert expand_abbreviations("Linville Gorge WA") == "Linville Gorge Wilderness"
    assert expand_abbreviations("snp") == "snp" and expand_abbreviations("NPS trail") == "NPS trail"


def test_abbreviated_search_finds_the_park(index):
    assert osm_index.search(index, "testpark np")[0]["name"] == "Testpark National Park"


def test_short_name_groups_touching_areas(index):
    group = osm_index.name_group(index, "Testpark")
    assert group is not None
    assert [a["osm"] for a in group["areas"]] == ["relation/3003", "relation/3004"]
    assert group["name"] == "Testpark (park and nearby wilderness)"


def test_full_name_opens_the_park_alone(index):
    assert osm_index.name_group(index, "Testpark National Park") is None
    assert osm_index.name_group(index, "testpark np") is None
    assert osm_index.name_group(index, "Testrock") is None  # one area only


def test_state_at_decodes_each_state_outline_once(index, monkeypatch):
    from backcountry import osm_index as oi

    calls = []
    real = oi.wkb.loads
    monkeypatch.setattr(oi.wkb, "loads", lambda b, *a, **k: calls.append(1) or real(b, *a, **k))
    assert osm_index.state_at(index, -149.8, 10.3) == "Statea"
    n = len(calls)
    for _ in range(5):
        osm_index.state_at(index, -149.8, 10.3)
    assert len(calls) == n  # the outlines are kept, not decoded again per point


def _statements(con, fn):
    n = [0]
    con.set_trace_callback(lambda s: s.startswith("--") or n.__setitem__(0, n[0] + 1))  # not fts5's own steps
    try:
        fn()
    finally:
        con.set_trace_callback(None)
    return n[0]


def test_search_takes_a_few_statements_however_many_names_match(index):
    """Each sqlite call lets a planning thread hold the interpreter for a while, so a search that made one call per
    matching name took seconds while a feed or an area build ran (4,085 calls for "alum cave bluffs")."""
    assert len(osm_index.search(index, "Testpark")) >= 3
    assert _statements(index, lambda: osm_index.search(index, "Testpark")) <= 8  # a word count per word, then rows
    # close names: the misspelling check per word, and the parks around the best few (WHERE_CANDIDATES)
    assert _statements(index, lambda: osm_index.search_with_close(index, "Testpark Lone Nothing")) <= 35


def _close(con, text):
    found, close = osm_index.search_with_close(con, text)
    return [x["name"] for x in found], close


def test_close_names_count_the_kind_of_place(index):
    # "cliff" names no word of "Rim Bluff", but Rim Bluff is a cliff; "bluffs" counts for a cliff too
    assert _close(index, "rim cliff ledges") == (["Rim Bluff"], True)
    assert _close(index, "rim bluffs ledge")[0][:1] == ["Rim Bluff"]


def test_close_names_count_where_the_place_is(index):
    # the wilderness and the park Lone Peak is in, and its state: "alum cave bluffs smoky mountains"
    names, close = _close(index, "Lone Peak Testpark Wilderness Statea")
    assert names[:1] == ["Lone Peak"] and close


def test_close_names_forgive_a_plural(index):
    assert _close(index, "lone peaks wilderness overlook")[0][:1] == ["Lone Peak"]


def test_a_misspelled_word_is_read_as_the_nearest_name_word(index):
    # both words wrong, so neither matches as typed: swapped, extra, missing and wrong letters
    for text in ("Lnoe Paek", "Lonne Peeak", "Lne Pak", "Lome Peax"):
        names, close = _close(index, text)
        assert names[:1] == ["Lone Peak"] and close, text
    assert _close(index, "Qqqqq Zzzzz") == ([], False)  # nothing near: still nothing


def test_names_that_match_every_word_are_not_close(index):
    assert _close(index, "Lone Peak") == (["Lone Peak"], False)


def _sql(con, fn):
    seen = []
    con.set_trace_callback(seen.append)
    try:
        fn()
    finally:
        con.set_trace_callback(None)
    return seen


def test_a_common_word_is_not_ranked_across_every_name(index, monkeypatch):
    """Ranking scores every name with the word first: "trail" is in 200,000 names (seconds when the index isn't in
    memory yet). A word in more than RANK_MAX_DOCS names is looked up unranked; the results are still the matches."""
    monkeypatch.setattr(osm_index, "RANK_MAX_DOCS", 0)
    sql = _sql(index, lambda: osm_index.search_with_close(index, "Bear Creek"))
    assert not [s for s in sql if "ORDER BY rank" in s]
    assert sorted(x["state"] for x in osm_index.search(index, "Bear Creek")) == ["Statea", "Stateb"]
    assert _close(index, "Lone Peak Testpark Wilderness Statea")[0][:1] == ["Lone Peak"]


def test_areas_are_matched_without_reading_every_name(index):
    # the areas' names are read once per index file; a search then asks the name index for places only
    osm_index.search(index, "Testpark")
    sql = _sql(index, lambda: osm_index.search(index, "Testpark"))
    assert not [s for s in sql if "LIKE 'a:%'" in s]
    assert [x["osm"] for x in osm_index.search(index, "Testpark")[:2]] == ["relation/3003", "relation/3004"]
    assert osm_index.search(index, "testp")[0]["osm"] == "relation/3003"  # the last word may still be being typed
    assert not [x for x in osm_index.search(index, "testp national") if x["kind"] == "area"]  # "testp" isn't a word


def test_name_groups_load_outlines_only_of_areas_whose_boxes_touch(index, monkeypatch):
    """"big" matched 40 areas named "Big ..." across the US, and every outline was read (1.4 s)."""
    loaded = []
    real_shape, real_search = osm_index.area_shape, osm_index.search
    far = {"kind": "area", "osm": "relation/999999", "name": "Testpark Far Lake", "type_label": "Protected Area",
           "park": False, "area_km2": 1.0, "bbox": [-120.0, 40.0, -119.9, 40.1], "center": [-119.95, 40.05],
           "state": "Statea"}
    monkeypatch.setattr(osm_index, "search", lambda con, text, limit=10: real_search(con, text, limit) + [far])
    monkeypatch.setattr(osm_index, "area_shape", lambda con, osm: loaded.append(osm) or real_shape(con, osm))
    group = osm_index.name_group(index, "Testpark")
    assert group is not None and [a["osm"] for a in group["areas"]] == ["relation/3003", "relation/3004"]
    assert "relation/999999" not in loaded


def test_close_names_look_up_each_rare_word_on_its_own(index, monkeypatch):
    # one ranked query for "alum OR cliff OR bluffs" filled its 200 with cliffs and bluffs, and lost Alum Cliffs
    monkeypatch.setattr(osm_index, "PLACE_CANDIDATES", 1)
    refs = osm_index._place_refs(index, ["lone", "bear"], any_word=True)
    names = {index.execute("SELECT name FROM places WHERE id = ?", (int(r[2:]),)).fetchone()[0] for r in refs}
    assert names == {"Lone Peak", "Bear Creek"}


def test_a_real_word_typed_for_another_is_respelled_when_that_matches_every_word(index):
    # "angles" is a word in the names ("Angles Corner"), but "Angels" makes every word match: "Angles Landing"
    assert _close(index, "angles overlook")[0][:1] == ["Overlook of Angels"]
    assert _close(index, "angles corner") == (["Angles Corner"], False)  # a full match is left alone


def test_where_the_place_is_counts_for_every_close_name(index, monkeypatch):
    # looked up for all the close names at once, not one statement per name for the first few
    monkeypatch.setattr(osm_index, "_areas_at", lambda *a, **k: (_ for _ in ()).throw(AssertionError("per name")))
    assert _close(index, "Lone Peak Testpark Wilderness Statea")[0][:1] == ["Lone Peak"]


def test_mt_finds_names_written_either_way(index):
    # OpenStreetMap keeps "Mt" in many names ("Mt. Sanitas Trail"): typing either finds them, as a full match
    assert _close(index, "Mt Testview") == (["Mt Testview"], False)
    assert _close(index, "Mount Testview") == (["Mt Testview"], False)
    assert _close(index, "mt") [0][:1] == ["Mt Testview"]


def test_caches_follow_an_index_rebuilt_at_the_same_path(index_path, tmp_path):
    """A rebuild replaces the file at the same path; a connection opened before it still reads the old database, so
    the cache key is the database the connection reads (its build stamp), not whatever file the path names now."""
    import os
    import shutil
    import sqlite3

    path, newer = tmp_path / index_path.name, tmp_path / "newer.sqlite"
    shutil.copy(index_path, path)
    shutil.copy(index_path, newer)
    with sqlite3.connect(newer) as w:
        w.execute("UPDATE meta SET value = '2099-01-01T00:00:00Z' WHERE key = 'built_at'")
    w.close()
    old = osm_index.open_index(path)
    before = osm_index._index_key(old)
    os.replace(newer, path)  # the rebuild, while `old` is still open
    new = osm_index.open_index(path)
    assert osm_index._index_key(old) == before  # still the old database
    assert osm_index._index_key(new) != before
    old.close()
    new.close()


def test_a_common_words_full_match_is_ranked_when_few_names_have_them_all(index, monkeypatch):
    # "bear creek trail": each word is in many names, but few have all three; those are still ranked
    monkeypatch.setattr(osm_index, "RANK_MAX_DOCS", 2)  # "creek" is in 3 names, but only Creek Trail has both
    sql = _sql(index, lambda: osm_index.search(index, "Creek Trail"))
    assert [s for s in sql if "ORDER BY rank" in s]


def test_close_names_tied_on_words_put_the_ones_near_the_best_first():
    # "alum cave bluffs": Alum Cave Trail, beside Alum Cave, came after Alum Bluff in Oklahoma and Florida
    rec = lambda name, lon, lat: {"name": name, "center": [lon, lat]}  # noqa: E731
    best, far1, far2, near = (rec("Alum Cave", -83.44, 35.63), rec("Alum Bluff", -95.0, 35.0),
                              rec("Cave Bluff", -84.9, 36.2), rec("Alum Cave Trail", -83.45, 35.63))
    scored = [((3, 2, 0), best), ((2, 2, 0), far1), ((2, 2, 0), far2), ((2, 2, 1), near)]
    assert [r["name"] for r in osm_index._close_order(scored)] == ["Alum Cave", "Alum Cave Trail", "Alum Bluff",
                                                                    "Cave Bluff"]


def test_an_exact_name_on_the_trail_beats_an_area_that_only_contains_it(index):
    # "alum cave": the cliff Alum Cave came after Alum Cave Hollow Nature Preserve. A park still comes first, and a
    # town or hamlet named exactly so still comes after the areas ("Zion")
    key = osm_index._result_order
    preserve = key("a", park=False, exact=False, km2=1.0, name="Alum Cave Hollow Nature Preserve", label="Nature Preserve")
    cliff = key("p", park=False, exact=True, km2=0.0, name="Alum Cave", label="Cliff")
    park = key("a", park=True, exact=False, km2=900.0, name="Alum Cave National Park", label="National Park")
    hamlet = key("p", park=False, exact=True, km2=0.0, name="Alum Cave", label="Place")
    assert sorted([preserve, cliff, park, hamlet]) == [park, cliff, preserve, hamlet]
    t = osm_index.search(index, "Testpark")
    assert [x["type_label"] for x in t[:2]] == ["National Park", "Protected Area"]
