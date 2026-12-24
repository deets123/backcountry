import json
import re
import time
from pathlib import Path

import pytest
import yaml
from fastapi.testclient import TestClient

from backcountry.api.app import create_app
from backcountry.api.store import LoadedRegion, Settings


@pytest.fixture
def env(tmp_path, grid):
    """Synthetic grid cached as region 'dolly_sods' (the yaml is real; its trailheads aren't in this graph)."""
    raw_dir = tmp_path / "raw" / "dolly_sods"
    raw_dir.mkdir(parents=True)
    (raw_dir / "overpass_20260101T000000Z.json").write_text(json.dumps(grid.doc()))
    settings = Settings(raw_dir=tmp_path / "raw", runs_dir=tmp_path / "runs", regions_dir=None)
    return settings


@pytest.fixture
def client(env):
    return TestClient(create_app(env, web_dist=env.runs_dir / "no-web"))  # a built web/dist must not change test results


def test_regions_lists_what_is_cached(client):
    body = client.get("/api/regions").json()
    ids = {r["id"]: r for r in body["regions"]}
    assert ids["dolly_sods"]["osm_retrieved_at"] == "2026-01-01T00:00:00Z"
    assert ids["dolly_sods"]["dem"] is False and ids["dolly_sods"]["name"]
    assert ids["pemi"]["osm_retrieved_at"] is None  # yaml exists, nothing cached in this temp dir


def test_trailheads_include_yaml_entries_even_when_not_in_graph(client, grid):
    body = client.get("/api/regions/dolly_sods/trailheads").json()
    yaml_entries = [t for t in body["trailheads"] if t["source"] == "yaml"]
    assert yaml_entries and all(t["in_graph"] is False for t in yaml_entries)  # grid graph != real Dolly Sods
    from_data = [t for t in body["trailheads"] if t["source"] == "data"]
    assert any(t["node"] == grid.ids["g20"] for t in from_data)  # Row 0 meets Grid Road: a trail/road junction
    assert all("lat" in t and "lon" in t and t["verified"] in (True, False) for t in body["trailheads"])


def test_unknown_region_and_uncached_region_are_404(client):
    assert client.get("/api/regions/mars/trailheads").status_code == 404
    r = client.get("/api/regions/pemi/trailheads")
    assert r.status_code == 404 and "backcountry ingest" in r.json()["error"]


def test_region_graph_is_built_once(env):
    LoadedRegion.builds = 0
    c = TestClient(create_app(env, web_dist=env.runs_dir / "no-web"))
    c.get("/api/regions/dolly_sods/trailheads")
    c.get("/api/regions/dolly_sods/trailheads")
    assert LoadedRegion.builds == 1


def grid_edge_count(grid):
    from backcountry.graph import build_graph
    from conftest import CRS

    return build_graph(grid.doc(), crs=CRS).graph.number_of_edges()


def test_trails_geojson_has_provenance(client, grid):
    fc = client.get("/api/regions/dolly_sods/trails").json()
    assert fc["type"] == "FeatureCollection" and "OpenStreetMap" in fc["attribution"]
    f = fc["features"][0]
    assert f["properties"]["source"].startswith("osm:way/") and "component" in f["properties"]
    assert "profile" not in f["properties"] and len(fc["features"]) == grid_edge_count(grid)


def test_features_in_bbox_with_evidence(client, grid):
    from conftest import lonlat

    lon, lat = lonlat(1200, 80)
    grid.poi(9100, 1200, 80, tourism="camp_site", backcountry="yes")
    grid.elements[-1].update(timestamp="2024-05-02T00:00:00Z", version=3)
    raw_dir = client.app.state.settings.raw_dir / "dolly_sods"
    (raw_dir / "overpass_20260101T000000Z.json").write_text(json.dumps(grid.doc()))
    w, s, e, n = lon - 0.01, lat - 0.01, lon + 0.01, lat + 0.01
    body = client.get(f"/api/regions/dolly_sods/features?bbox={w},{s},{e},{n}").json()
    site = next(c for c in body["camp_sites"] if c["source"] == "osm:node/9100")
    assert site["tags"]["backcountry"] == "yes" and site["meta"]["version"] == 3
    assert site["url"] == "https://www.openstreetmap.org/node/9100"
    assert body["water_points"] == [] and body["streams"] == []


def test_features_rejects_bad_bbox(client):
    r = client.get("/api/regions/dolly_sods/features?bbox=1,2,3")
    assert r.status_code == 400 and r.json()["field"] == "bbox"


# --- generate and runs ---------------------------------------------------------------

from conftest import plane_dem  # noqa: E402


def test_generate_returns_a_run_and_saves_it(client, grid):
    body = {"trailhead": str(grid.ids["g00"]), "total": "2.4-5.1", "nights": 1, "daily": "0.5-4", "type": "loop"}
    r = client.post("/api/regions/dolly_sods/generate", json=body)
    assert r.status_code == 200, r.text
    run = r.json()
    assert run["region"] == "dolly_sods" and len(run["candidates"]) == 3
    assert run["candidates"][0]["plan"]["days"] and run["candidates"][0]["gain_ft"] is None
    assert any("elevation unknown" in n for n in run["candidates"][0]["notes"])
    assert run["known_gaps"] and run["data_sources"][0]["retrieved_at"] == "2026-01-01T00:00:00Z"
    assert run["diff"] is None
    again = client.get(f"/api/runs/{run['run_id']}").json()
    assert again == run


def test_second_generate_for_same_trailhead_carries_a_diff(client, grid):
    body = {"trailhead": str(grid.ids["g00"]), "total": "2.4-5.1", "type": "loop"}
    client.post("/api/regions/dolly_sods/generate", json=body)
    run = client.post("/api/regions/dolly_sods/generate", json=body | {"avoid": ["Grid Road"]}).json()
    assert run["diff"] and "Grid Road" in run["diff"] and "## Candidates" in run["diff"]


@pytest.mark.parametrize("body, field, status", [
    ({"trailhead": "1000", "total": "5-2"}, "total", 400),
    ({"trailhead": "nowhere", "total": "2-5"}, "trailhead", 400),
    ({"trailhead": "1000", "total": "2-5", "avoid": ["Nope"]}, "avoid", 400),
    ({"trailhead": "1000", "total": "2-5", "nights": 1}, "daily", 400),
])
def test_generate_bad_requests_name_the_field(client, body, field, status):
    r = client.post("/api/regions/dolly_sods/generate", json=body)
    assert r.status_code == status and r.json()["field"] == field


def test_generate_uses_the_cached_dem(env, grid, tmp_path):
    from backcountry import ingest
    from backcountry.region import load_region

    dem = plane_dem(0.0, 0.05, 1000)
    ingest.fetch_dem(load_region("dolly_sods"), (-180, -90, 180, 90), raw_dir=env.raw_dir,
                     searcher=lambda ds, b: [{"title": "USGS 1/3 Arc Second n40w080 20260101", "publicationDate": "2026-01-01",
                                               "downloadURL": "x"}],
                     reader=lambda urls, b: (dem.array.astype("float32"), dem.transform, dem.crs))
    c = TestClient(create_app(env, web_dist=env.runs_dir / "no-web"))
    run = c.post("/api/regions/dolly_sods/generate", json={"trailhead": str(grid.ids["g00"]), "total": "2.4-5.1"}).json()
    assert run["candidates"][0]["gain_ft"] is not None and run["candidates"][0]["gain_ft"] > 0
    assert run["data_sources"][1]["name"].startswith("National Elevation Dataset")


def test_unknown_run_is_404(client):
    assert client.get("/api/runs/nope").status_code == 404


# --- downloads --------------------------------------------------------------------------

import subprocess  # noqa: E402

from backcountry import cli  # noqa: E402


def test_gpx_download_matches_cli_bytes(client, grid, tmp_path, monkeypatch):
    body = {"trailhead": str(grid.ids["g00"]), "total": "2.4-5.1", "nights": 1, "daily": "0.5-4", "type": "loop"}
    run = client.post("/api/regions/dolly_sods/generate", json=body).json()
    gpx = client.get(f"/api/runs/{run['run_id']}/candidates/1.gpx")
    assert gpx.status_code == 200 and gpx.headers["content-type"].startswith("application/gpx+xml")
    assert 'filename="' in gpx.headers["content-disposition"]

    # The CLI, on the same cache and request, writes the same bytes.
    from typer.testing import CliRunner

    monkeypatch.setattr(cli.ingest, "RAW_DIR", client.app.state.settings.raw_dir)
    monkeypatch.setattr(cli, "OUT_DIR", tmp_path / "out")
    monkeypatch.setattr(cli, "PROCESSED_DIR", tmp_path / "processed")
    result = CliRunner().invoke(cli.app, ["generate", "--region", "dolly_sods", "--trailhead", str(grid.ids["g00"]),
                                          "--total", "2.4-5.1", "--nights", "1", "--daily", "0.5-4", "--type", "loop"])
    assert result.exit_code == 0, result.output
    out = tmp_path / "out" / "loops" / f"{grid.ids['g00']}_2.4-5.1mi" / "candidate_1"
    assert gpx.text == (out / "route.gpx").read_text()
    day = client.get(f"/api/runs/{run['run_id']}/candidates/1.gpx?day=2")
    assert day.text == (out / "day_2.gpx").read_text()


def test_gpx_validates_against_schema(client, grid, tmp_path):
    import shutil

    if not shutil.which("xmllint"):
        pytest.skip("xmllint not installed")
    xsd = tmp_path.parent / "gpx.xsd"
    if not xsd.exists():
        r = subprocess.run(["curl", "-s", "--max-time", "20", "-o", str(xsd), "https://www.topografix.com/GPX/1/1/gpx.xsd"])
        if r.returncode != 0 or not xsd.exists():
            pytest.skip("could not download the GPX schema")
    run = client.post("/api/regions/dolly_sods/generate", json={"trailhead": str(grid.ids["g00"]), "total": "2.4-5.1"}).json()
    path = tmp_path / "c1.gpx"
    path.write_text(client.get(f"/api/runs/{run['run_id']}/candidates/1.gpx").text)
    assert subprocess.run(["xmllint", "--noout", "--schema", str(xsd), str(path)], capture_output=True).returncode == 0


def test_geojson_download(client, grid):
    run = client.post("/api/regions/dolly_sods/generate", json={"trailhead": str(grid.ids["g00"]), "total": "2.4-5.1",
                                                              "nights": 1, "daily": "0.5-4", "type": "loop"}).json()
    fc = client.get(f"/api/runs/{run['run_id']}/candidates/1.geojson").json()
    lines = [f for f in fc["features"] if f["geometry"]["type"] == "LineString"]
    assert [f["properties"]["name"] for f in lines] == ["Day 1", "Day 2"]
    assert any(f["properties"]["name"] == "Camp 1" for f in fc["features"] if f["geometry"]["type"] == "Point")


@pytest.mark.parametrize("path", ["/api/runs/nope/candidates/1.gpx", "/api/runs/{run}/candidates/0.gpx",
                                  "/api/runs/{run}/candidates/9.gpx", "/api/runs/{run}/candidates/1.gpx?day=7"])
def test_download_404s(client, grid, path):
    run = client.post("/api/regions/dolly_sods/generate", json={"trailhead": str(grid.ids["g00"]), "total": "2.4-5.1",
                                                              "nights": 1, "daily": "0.5-4", "type": "loop"}).json()
    r = client.get(path.format(run=run["run_id"]))
    assert r.status_code == 404 and "error" in r.json()


# --- static web app ---------------------------------------------------------------------


def test_static_web_app_is_served_when_built(env, tmp_path):
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<html><body>app</body></html>")
    c = TestClient(create_app(env, web_dist=dist))
    assert c.get("/").text.startswith("<html>") and c.get("/api/regions").status_code == 200


def test_without_a_built_web_app_root_explains(env, tmp_path):
    c = TestClient(create_app(env, web_dist=tmp_path / "missing"))
    r = c.get("/")
    assert r.status_code == 200 and "web app" in r.text.lower() and "/api/regions" in r.text


# --- review fixes -------------------------------------------------------------------------


def test_only_store_misses_become_404_other_keyerrors_are_500(env):
    app = create_app(env, web_dist=env.runs_dir / "no-web")

    @app.get("/api/boom")
    def boom():
        return {}["missing"]

    c = TestClient(app, raise_server_exceptions=False)
    assert c.get("/api/boom").status_code == 500
    assert c.get("/api/runs/nope").status_code == 404


def test_yaml_trailhead_with_verified_latlon_and_no_node_is_listed(tmp_path, grid):
    import yaml

    from conftest import lonlat

    regions_dir = tmp_path / "regions"
    regions_dir.mkdir()
    lon, lat = lonlat(1000, 830)
    (regions_dir / "synth.yaml").write_text(yaml.safe_dump({
        "id": "synth", "name": "Synth", "crs": "EPSG:32617",
        "bbox": {"south": 36.0, "west": -81.1, "north": 36.2, "east": -80.9},
        "trailheads": [{"id": "near_d", "name": "Near D", "lat": lat, "lon": lon, "verified": True}],
    }))
    raw_dir = tmp_path / "raw" / "synth"
    raw_dir.mkdir(parents=True)
    (raw_dir / "overpass_20260101T000000Z.json").write_text(json.dumps(grid.doc()))
    c = TestClient(create_app(Settings(raw_dir=tmp_path / "raw", runs_dir=tmp_path / "runs", regions_dir=regions_dir)))
    r = c.get("/api/regions/synth/trailheads")
    assert r.status_code == 200, r.text
    th = next(t for t in r.json()["trailheads"] if t["id"] == "near_d")
    assert th["in_graph"] is True and th["node"] == grid.ids["g11"]  # snapped to the nearest graph node (170 m)


def test_concurrent_first_requests_build_the_graph_once(env):
    import threading

    LoadedRegion.builds = 0
    c = TestClient(create_app(env, web_dist=env.runs_dir / "no-web"))
    threads = [threading.Thread(target=lambda: c.get("/api/regions/dolly_sods/trailheads")) for _ in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert LoadedRegion.builds == 1


def test_generate_does_not_leak_other_caches_into_a_custom_raw_dir(client, grid):
    run = client.post("/api/regions/dolly_sods/generate", json={"trailhead": str(grid.ids["g00"]), "total": "2.4-5.1"}).json()
    kinds = {f["kind"] for c in run["candidates"] for f in c["features"]}
    assert not any(k.startswith("usfs") for k in kinds)  # the repo's real USFS cache must not be read


# --- final review fixes ------------------------------------------------------------------


def test_every_error_is_json_with_an_error_key(env, grid):
    app = create_app(env, web_dist=env.runs_dir / "no-web")

    @app.get("/api/explode")
    def explode():
        raise RuntimeError("engine fell over")

    c = TestClient(app, raise_server_exceptions=False)
    r = c.post("/api/regions/dolly_sods/generate", content="hello", headers={"content-type": "application/json"})
    assert r.status_code == 400 and "error" in r.json()
    r = c.post("/api/regions/dolly_sods/generate", json=[1, 2])
    assert r.status_code == 400 and "error" in r.json()
    r = c.get("/api/regions/dolly_sods/features")
    assert r.status_code == 400 and r.json()["field"] == "bbox"
    r = c.get("/api/runs/x/candidates/abc.gpx")
    assert r.status_code == 400 and r.json()["field"] == "n"
    r = c.get("/api/explode")
    assert r.status_code == 500 and r.headers["content-type"].startswith("application/json")
    assert "engine fell over" not in r.json()["error"]  # details (often paths) stay in the server log
    assert re.fullmatch(r"Something went wrong on the server \(error [0-9a-f]{8}\)\. Try again\.", r.json()["error"])


def test_a_corrupt_run_file_does_not_break_generate(client, grid):
    runs_dir = client.app.state.settings.runs_dir
    runs_dir.mkdir(parents=True, exist_ok=True)
    (runs_dir / "20200101T000000Z-dead.json").write_text("{")
    body = {"trailhead": str(grid.ids["g00"]), "total": "2.4-5.1", "type": "loop"}
    assert client.post("/api/regions/dolly_sods/generate", json=body).status_code == 200
    run = client.post("/api/regions/dolly_sods/generate", json=body | {"avoid": ["Grid Road"]}).json()
    assert run["diff"] and "Grid Road" in run["diff"]  # the previous good run was still found


def test_run_save_is_atomic_and_indexed(env, tmp_path):
    from backcountry.api.store import RunStore

    store = RunStore(tmp_path / "runs")
    run = {"run_id": "20260101T000000Z-aaaa", "region": "r", "request": {"trailhead": "t"}, "candidates": []}
    store.save(run)
    assert not list((tmp_path / "runs").glob("*.tmp"))
    assert store.latest("r", "t")["run_id"] == "20260101T000000Z-aaaa"
    index = json.loads((tmp_path / "runs" / "index.json").read_text())
    assert index["20260101T000000Z-aaaa"] == {"region": "r", "trailhead": "t", "cut": None}
    assert store.latest("r", "other") is None


# --- POST /api/difficulty: re-rate a saved trip ---------------------------------------


def _tagged_client(tmp_path, grid, with_dem=True):
    from backcountry import ingest
    from backcountry.region import load_region

    for e in grid.elements:
        if e.get("id") == 110:  # Col 0
            e["tags"]["sac_scale"] = "alpine_hiking"
    raw_dir = tmp_path / "raw" / "dolly_sods"
    raw_dir.mkdir(parents=True)
    (raw_dir / "overpass_20260101T000000Z.json").write_text(json.dumps(grid.doc()))
    settings = Settings(raw_dir=tmp_path / "raw", runs_dir=tmp_path / "runs", regions_dir=None)
    if with_dem:
        dem = plane_dem(0.08, 0.05, 1000)
        ingest.fetch_dem(load_region("dolly_sods"), (-180, -90, 180, 90), raw_dir=settings.raw_dir,
                         searcher=lambda ds, b: [{"title": "USGS 1/3 Arc Second n40w080 20260101",
                                                   "publicationDate": "2026-01-01", "downloadURL": "x"}],
                         reader=lambda urls, b: (dem.array.astype("float32"), dem.transform, dem.crs))
    return TestClient(create_app(settings, web_dist=settings.runs_dir / "no-web"))


def _saved(c):
    return {"region": "dolly_sods", "nights": 1, "profile": c["profile"], "segments": c["segments"]}


def test_difficulty_rerates_a_saved_candidate(tmp_path, grid):
    import numpy as np

    from backcountry.difficulty import RULES, rate_stretch
    from backcountry.elevation import FT_PER_M, cumulative_gain_loss, smooth

    client = _tagged_client(tmp_path, grid)
    run = client.post("/api/regions/dolly_sods/generate", json={"trailhead": str(grid.ids["g00"]), "total": "2.4-5.1",
                                                                 "nights": 1, "daily": "0.5-4", "type": "loop"}).json()
    c = run["candidates"][0]
    end = c["profile"]["d_m"][-1]
    camp = round(end * 0.3, 1)  # moved on the phone
    r = client.post("/api/difficulty", json=_saved(c) | {"camps_m": [camp]})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["terrain"] == c["terrain"]  # rebuilt from the graph by way ids: same as the run's
    assert body["difficulty_rules"] == RULES
    d, z = c["profile"]["d_m"], c["profile"]["z_m"]
    G, _ = cumulative_gain_loss(smooth(np.array(z, dtype=float)))
    at = lambda m: float(np.interp(m, d, G)) * FT_PER_M  # noqa: E731
    for (a, b), day in zip([(0.0, camp), (camp, end)], body["days"]):
        want = rate_stretch(d, z, c["terrain"], a, b, at(b) - at(a), "backpacking")
        assert day["rating"]["level"] == want.level and day["rating"]["effort"] == pytest.approx(want.effort)
        assert (day["start_m"], day["end_m"]) == (a, b)
    order = ["easy", "moderate", "hard", "strenuous"]
    assert body["level"] == max((x["rating"]["level"] for x in body["days"]), key=order.index)
    assert body["rating"] is None


def test_difficulty_day_hike_rates_the_whole_route(tmp_path, grid):
    client = _tagged_client(tmp_path, grid)
    run = client.post("/api/regions/dolly_sods/generate", json={"trailhead": str(grid.ids["g00"]), "total": "2.4-5.1",
                                                                 "type": "loop"}).json()
    c = run["candidates"][0]
    body = client.post("/api/difficulty", json=_saved(c) | {"nights": None, "camps_m": None}).json()
    assert body["days"] == [] and body["rating"] == c["rating"] and body["level"] == c["level"]


def test_difficulty_mixed_segment_adds_no_terrain(tmp_path, grid):
    client = _tagged_client(tmp_path, grid, with_dem=False)
    prof = {"d_m": [0.0, 1000.0, 2000.0], "z_m": [None, None, None]}
    seg = {"label": "x", "highway": "path", "is_road": False, "last_resort": False, "length_m": 2000.0}
    mixed = client.post("/api/difficulty", json={"region": "dolly_sods", "nights": None, "camps_m": None, "profile": prof,
                                                  "segments": [seg | {"sources": ["osm:way/110", "osm:way/100"]}]}).json()
    assert mixed["terrain"] == [] and mixed["rating"]["untagged_share"] == 1.0
    assert mixed["rating"]["level"] is None  # no elevation: unknown, never guessed
    uniform = client.post("/api/difficulty", json={"region": "dolly_sods", "nights": None, "camps_m": None, "profile": prof,
                                                    "segments": [seg | {"sources": ["osm:way/110"]}]}).json()
    assert [t["reason"] for t in uniform["terrain"]] == ["scramble (tagged)"]


@pytest.mark.parametrize("change, field", [
    ({"profile": {"d_m": [0, 1], "z_m": [1]}}, "profile"),
    ({"profile": "x"}, "profile"),
    ({"segments": [{"length_m": "far", "sources": []}]}, "segments"),
    ({"camps_m": [5000.0]}, "camps_m"),
    ({"camps_m": [100.0, 200.0]}, "camps_m"),
    ({"nights": 0}, "nights"),
])
def test_difficulty_bad_input_is_400(client, change, field):
    body = {"region": "dolly_sods", "nights": 1, "camps_m": [500.0],
            "profile": {"d_m": [0.0, 1000.0], "z_m": [1.0, 2.0]},
            "segments": [{"label": "x", "is_road": False, "length_m": 1000.0, "sources": ["osm:way/100"]}]}
    r = client.post("/api/difficulty", json=body | change)
    assert r.status_code == 400 and r.json()["field"] == field


def test_difficulty_unknown_region_is_404(client):
    r = client.post("/api/difficulty", json={"region": "mars", "nights": None, "camps_m": None,
                                             "profile": {"d_m": [0.0, 1.0], "z_m": [None, None]}, "segments": []})
    assert r.status_code == 404


def test_difficulty_places_tags_inside_a_mixed_segment_by_the_route_line(tmp_path, grid):
    # "Row 1" is two ways (g01-m, m-g11-g21); only g01-m is tagged: the saved route's own line says where it is
    for e in grid.elements:
        if e.get("id") == 101:
            e["tags"]["sac_scale"] = "alpine_hiking"
    client = _tagged_client(tmp_path, grid)
    run = client.post("/api/regions/dolly_sods/generate", json={"trailhead": str(grid.ids["g00"]), "total": "2.4-5.1",
                                                                 "type": "loop"}).json()
    mixed = [c for c in run["candidates"]
             if any(len(s["sources"]) > 1 and "osm:way/101" in s["sources"] for s in c["segments"])]
    assert mixed  # a loop over the whole of Row 1: the mixed segment this test is about
    c = mixed[0]
    body = _saved(c) | {"nights": None, "camps_m": None}
    without_line = client.post("/api/difficulty", json=body).json()
    row1 = next(t for t in c["terrain"] if "osm:way/101" in t["sources"])
    assert not any("osm:way/101" in t["sources"] for t in without_line["terrain"])  # no line: the mixed segment adds nothing
    with_line = client.post("/api/difficulty", json=body | {"geometry": c["geometry"]["coordinates"]}).json()
    assert [(round(t["start_m"]), round(t["end_m"]), t["reason"]) for t in with_line["terrain"]] == \
        [(round(t["start_m"]), round(t["end_m"]), t["reason"]) for t in c["terrain"]]
    assert with_line["rating"]["level"] == c["rating"]["level"] and row1["reason"] == "scramble (tagged)"


# --- plan jobs (first trips early) -------------------------------------------------------


def test_plan_job_returns_the_final_run_and_saves_it(env, grid):
    env.area_thread = False
    client = TestClient(create_app(env, web_dist=env.runs_dir / "no-web"))
    body = {"trailhead": str(grid.ids["g00"]), "total": "2.4-5.1", "nights": 1, "daily": "0.5-4", "type": "loop"}
    r = client.post("/api/regions/dolly_sods/plans", json=body)
    assert r.status_code == 200, r.text
    job = client.get(f"/api/plans/{r.json()['job_id']}").json()
    assert job["status"] == "done" and job["run"]["partial"] is False and len(job["run"]["candidates"]) == 3
    assert client.get(f"/api/runs/{job['run']['run_id']}").json() == job["run"]


def test_plan_job_bad_settings_are_a_400(client, grid):
    r = client.post("/api/regions/dolly_sods/plans", json={"trailhead": str(grid.ids["g00"]), "total": "26-18"})
    assert r.status_code == 400 and r.json()["field"] == "total"


def test_plan_job_id_is_validated(client):
    assert client.get("/api/plans/..%2F..%2Fetc").status_code in (400, 404)
    assert client.get("/api/plans/0123456789abcdef").status_code == 404


def test_finishes_endpoint(client, grid):
    r = client.get("/api/regions/dolly_sods/finishes", params={"trailhead": str(grid.ids["T"]), "total": "0.5-4"})
    assert r.status_code == 200, r.text
    finishes = r.json()["finishes"]
    assert 1 <= len(finishes) <= 5
    for f in finishes:
        assert {"id", "name", "length_m", "gain_ft", "loss_ft", "straight_line_m"} <= set(f) and f["node"] != grid.ids["T"]
    assert client.get("/api/regions/dolly_sods/finishes", params={"trailhead": "nowhere", "total": "1-4"}).status_code == 400
    assert client.get("/api/regions/dolly_sods/finishes", params={"trailhead": str(grid.ids["T"]), "total": "4-1"}).status_code == 400


def test_cancel_endpoint(client):
    assert client.delete("/api/plans/0123456789abcdef").status_code == 404
    assert client.delete("/api/plans/..%2Fx").status_code in (400, 404)


def test_generate_and_update_count_against_the_plan_cap(env, grid, monkeypatch):
    import threading

    from backcountry.api import endpoints

    env.plan_jobs = 1
    client = TestClient(create_app(env, web_dist=env.runs_dir / "no-web"))
    body = {"trailhead": str(grid.ids["g00"]), "total": "2.4-5.1", "type": "loop"}
    run = client.post("/api/regions/dolly_sods/generate", json=body).json()  # fine on its own: the slot was free
    release, started = threading.Event(), threading.Event()
    real = endpoints.plan_trip

    def slow(*a, **k):
        started.set()
        release.wait(5)
        return real(*a, **k)
    monkeypatch.setattr(endpoints, "plan_trip", slow)
    job = client.post("/api/regions/dolly_sods/plans", json=body).json()["job_id"]
    started.wait(5)
    try:
        assert client.post("/api/regions/dolly_sods/generate", json=body).status_code == 429
        assert run["run_id"]  # (the saved-trip update takes the same slot; it needs newer data to run at all)
    finally:
        release.set()
    for _ in range(200):
        if client.get(f"/api/plans/{job}").json()["status"] == "done":
            break
        threading.Event().wait(0.02)
    assert client.get(f"/api/plans/{job}").json()["status"] == "done"


# --- request limits and run ids ---------------------------------------------------------------------


def test_bodies_over_a_megabyte_are_refused(client):
    big = "[" + ",".join(["1"] * 600_000) + "]"  # about 1.2 MB
    r = client.post("/api/difficulty", content=big, headers={"content-type": "application/json"})
    assert r.status_code == 413 and "error" in r.json()


@pytest.mark.parametrize("bad", ["index", "..%2Findex", "20261027T000000Z-zzzz", "%00x", "a" * 200])
def test_run_ids_are_validated(client, bad):
    assert client.get(f"/api/runs/{bad}").status_code == 404
    assert client.get(f"/api/runs/{bad}/candidates/1.gpx").status_code in (400, 404)


# --- work done once per loaded area, not per request --------------------------------------------------


def test_trails_are_encoded_once_per_loaded_area_and_gzipped(client, monkeypatch):
    from backcountry.api import endpoints

    calls = []
    real = endpoints.edges_features
    monkeypatch.setattr(endpoints, "edges_features", lambda *a, **k: calls.append(1) or real(*a, **k))
    a = client.get("/api/regions/dolly_sods/trails")
    b = client.get("/api/regions/dolly_sods/trails", headers={"accept-encoding": "gzip"})
    assert a.status_code == b.status_code == 200 and a.json() == b.json() and len(calls) == 1
    assert b.headers.get("content-encoding") == "gzip" and a.headers["content-type"].startswith("application/json")


def test_features_lists_are_built_once_per_loaded_area(client, monkeypatch):
    from backcountry import ingest

    calls = []
    real = ingest.camp_sites
    monkeypatch.setattr(ingest, "camp_sites", lambda raw: calls.append(1) or real(raw))
    for _ in range(3):
        assert client.get("/api/regions/dolly_sods/features", params={"bbox": "-81.1,36,-80.9,36.2"}).status_code == 200
    assert len(calls) == 1


def test_region_summaries_read_each_cache_once(client, monkeypatch):
    from backcountry.api import store as store_mod

    calls = []
    real = store_mod.json.loads
    monkeypatch.setattr(store_mod.json, "loads", lambda text, *a, **k: calls.append(text) or real(text, *a, **k))
    client.get("/api/regions"), client.get("/api/regions")
    assert sum(1 for t in calls if '"response"' in t) <= 1  # the Overpass cache (big) is parsed at most once


# --- park notices (permits, closures) ---------------------------------------------------------------------

FIX = Path(__file__).parent / "fixtures" / "nps"


def _nps_pages():
    return {"/parks?": (FIX / "parks_small.json").read_bytes(), "/alerts?": (FIX / "zion_alerts.json").read_bytes(),
            "/thingstodo?": (FIX / "zion_things.json").read_bytes()}


def _fake_fetch(pages, calls):
    def fetch(url, headers):
        calls.append((url, headers))
        for k, v in pages.items():
            if k in url:
                return v
        raise AssertionError(url)
    return fetch


@pytest.fixture
def zion_env(tmp_path, grid):
    """A hand-made region whose box holds Zion's NPS point, with the synthetic grid as its trails (the grid's coordinates
    are elsewhere; only the bbox matters for park_for), and a key set. NPS refreshes run inline (area_thread False)."""
    regions = tmp_path / "regions"
    regions.mkdir()
    (regions / "zion_box.yaml").write_text(yaml.safe_dump({"id": "zion_box", "name": "Zion box", "crs": "EPSG:32617",
        "bbox": {"south": 37.0, "west": -113.3, "north": 37.6, "east": -112.8}, "trailheads": []}))
    raw_dir = tmp_path / "raw" / "zion_box"
    raw_dir.mkdir(parents=True)
    (raw_dir / "overpass_20260101T000000Z.json").write_text(json.dumps(grid.doc()))
    return Settings(raw_dir=tmp_path / "raw", runs_dir=tmp_path / "runs", regions_dir=regions, nps_key="k-secret",
                    nps_dir=tmp_path / "nps", area_thread=False)


def test_region_notices_without_a_key_say_so(client):
    r = client.get("/api/regions/dolly_sods/notices")
    assert r.status_code == 200 and r.json()["configured"] is False and r.json()["park"] is None
    assert r.json()["notices"][0]["text"] == "Park notices from the National Park Service aren't set up on this server."
    assert not any(n["kind"] == "unknown" for n in r.json()["notices"])


def test_region_notices_with_a_key_map_the_park_and_hide_the_key(zion_env):
    calls = []
    env = zion_env
    c = TestClient(create_app(env, web_dist=env.runs_dir / "no-web", nps_fetch=_fake_fetch(_nps_pages(), calls)))
    r = c.get("/api/regions/zion_box/notices")
    assert r.status_code == 200, r.text
    assert r.json()["configured"] is True and r.json()["park"] == {"code": "zion", "name": "Zion National Park"}
    assert r.json()["pending"] is False and r.json()["checked_at"]
    assert any(n["kind"] == "fee" for n in r.json()["notices"]) and any("Watchman" in n["text"] for n in r.json()["notices"])
    assert "k-secret" not in r.text and all("k-secret" not in u for u, _ in calls) and calls


def test_plan_does_not_wait_for_the_nps_fetch(zion_env, grid):
    import threading

    gate = threading.Event()
    pages = _nps_pages()

    def slow_fetch(url, headers):
        gate.wait(5.0)  # the plan must return before this
        return pages[next(k for k in pages if k in url)]
    env = zion_env
    env.area_thread = True
    c = TestClient(create_app(env, web_dist=env.runs_dir / "no-web", nps_fetch=slow_fetch))
    t0 = time.perf_counter()
    r = c.post("/api/regions/zion_box/generate", json={"trailhead": str(grid.ids["g00"]), "total": "2-8", "type": "loop"})
    assert r.status_code == 200, r.text
    assert time.perf_counter() - t0 < 4.0
    assert r.json()["search"]["notices_pending"] is True
    assert not any(n["text"] == "No official notice feed for this area." for n in r.json()["candidates"][0]["notices"])
    gate.set()


def test_run_notices_rematch_a_stored_run_and_fill_in_after_the_fetch(zion_env, grid):
    env = zion_env
    c = TestClient(create_app(env, web_dist=env.runs_dir / "no-web", nps_fetch=_fake_fetch(_nps_pages(), [])))
    c.get("/api/regions/zion_box/notices")  # maps the park and, inline, fills the cache
    run = c.post("/api/regions/zion_box/generate", json={"trailhead": str(grid.ids["g00"]), "total": "2-8", "type": "loop"}).json()
    assert run["search"]["notices_pending"] is False
    r = c.get(f"/api/runs/{run['run_id']}/notices", params={"candidate": 1})
    assert r.status_code == 200 and r.json()["pending"] is False and r.json()["notices"][-1]["kind"] == "unknown"
    assert any(n["kind"] == "fee" for n in r.json()["notices"]) and r.json()["checked_at"]
    assert c.get(f"/api/runs/{run['run_id']}/notices", params={"candidate": 9}).status_code == 404


def test_run_notices_for_a_run_saved_before_notices_existed(env, client, grid):
    run = client.post("/api/regions/dolly_sods/generate", json={"trailhead": str(grid.ids["g00"]), "total": "2-8", "type": "loop"}).json()
    path = env.runs_dir / f"{run['run_id']}.json"
    doc = json.loads(path.read_text())
    for cand in doc["candidates"]:
        cand.pop("notices")
    path.write_text(json.dumps(doc))
    r = client.get(f"/api/runs/{run['run_id']}/notices", params={"candidate": 1})
    assert r.status_code == 200 and r.json()["notices"][-1]["kind"] == "unknown" and r.json()["pending"] is False


def test_startup_summary_reports_park_notices(env):
    from backcountry.api.area_worker import status_summary

    app = create_app(env, web_dist=env.runs_dir / "no-web")
    assert status_summary(env, app.state.areas, app.state.nps)["nps"] == {"configured": False, "cache_kb": 0}


def test_settings_read_the_env_file_like_the_chat_does(tmp_path, monkeypatch):
    """The README says to put BACKCOUNTRY_NPS_API_KEY in .env; the server must read it from there, with the real
    environment winning."""
    from backcountry.api import store

    (tmp_path / ".env").write_text("BACKCOUNTRY_NPS_API_KEY=from-file\nBACKCOUNTRY_PLAN_JOBS=3\n")
    monkeypatch.setattr(store, "ENV_FILE", tmp_path / ".env")
    monkeypatch.delenv("BACKCOUNTRY_NPS_API_KEY", raising=False)
    monkeypatch.delenv("BACKCOUNTRY_PLAN_JOBS", raising=False)
    s = Settings.default()
    assert s.nps_key == "from-file" and s.plan_jobs == 3
    monkeypatch.setenv("BACKCOUNTRY_NPS_API_KEY", "from-env")
    assert Settings.default().nps_key == "from-env"


# --- Recreation.gov ----------------------------------------------------------------------------------------

RIDB_FIX = Path(__file__).parent / "fixtures" / "ridb"


def _ridb_fetch(calls=None):
    pages = {"recareas?": (RIDB_FIX / "recareas_zion.json").read_bytes(),
             "recareas/2994/facilities": (RIDB_FIX / "zion_facilities.json").read_bytes()}

    def fetch(url, headers):
        if calls is not None:
            calls.append(url)
        for k, v in pages.items():
            if k in url:
                return v
        return b'{"RECDATA": [], "METADATA": {"RESULTS": {"TOTAL_COUNT": 0}}}'
    return fetch


def test_sources_report_independently(zion_env, grid):
    env = zion_env
    env.ridb_key, env.ridb_dir = None, env.nps_dir.parent / "ridb"
    c = TestClient(create_app(env, web_dist=env.runs_dir / "no-web", nps_fetch=_fake_fetch(_nps_pages(), []), ridb_fetch=_ridb_fetch()))
    texts = [n["text"] for n in c.get("/api/regions/zion_box/notices").json()["notices"]]
    assert "Permit listings from Recreation.gov aren't set up on this server." in texts and any("Watchman" in t for t in texts)
    env.nps_key, env.ridb_key = None, "r-key"
    c = TestClient(create_app(env, web_dist=env.runs_dir / "no-web", ridb_fetch=_ridb_fetch()))
    run = c.post("/api/regions/zion_box/generate", json={"trailhead": str(grid.ids["g00"]), "total": "2-8", "type": "loop"}).json()
    texts = [n["text"] for n in run["candidates"][0]["notices"]]
    assert "Park notices from the National Park Service aren't set up on this server." in texts
    assert any(t.startswith("Angels Landing (Recreation.gov): permits by season") for t in texts)
    assert not any("Recreation.gov aren't set up" in t for t in texts)


def test_run_notices_include_recreation_gov(zion_env, grid):
    env = zion_env
    env.ridb_key, env.ridb_dir = "r-key", env.nps_dir.parent / "ridb"
    c = TestClient(create_app(env, web_dist=env.runs_dir / "no-web", nps_fetch=_fake_fetch(_nps_pages(), []), ridb_fetch=_ridb_fetch()))
    run = c.post("/api/regions/zion_box/generate", json={"trailhead": str(grid.ids["g00"]), "total": "2-8", "type": "loop"}).json()
    path = env.runs_dir / f"{run['run_id']}.json"
    doc = json.loads(path.read_text())
    for cand in doc["candidates"]:
        cand.pop("notices")  # as if saved before this piece
    path.write_text(json.dumps(doc))
    r = c.get(f"/api/runs/{run['run_id']}/notices", params={"candidate": 1}).json()
    assert any(n["source"] and n["source"]["name"] == "Recreation.gov" for n in r["notices"])


def test_region_notices_count_recreation_gov(zion_env):
    env = zion_env
    env.ridb_key, env.ridb_dir = "r-key", env.nps_dir.parent / "ridb"
    c = TestClient(create_app(env, web_dist=env.runs_dir / "no-web", nps_fetch=_fake_fetch(_nps_pages(), []), ridb_fetch=_ridb_fetch()))
    r = c.get("/api/regions/zion_box/notices").json()
    assert r["rec"]["configured"] is True and r["rec"]["pending"] is False and r["rec"]["count"] >= 5 and r["rec"]["checked_at"]
    assert "r-key" not in json.dumps(r)


def test_plan_does_not_wait_for_ridb(zion_env, grid):
    import threading

    gate = threading.Event()

    def slow(url, headers):
        gate.wait(5.0)
        return b'{"RECDATA": [], "METADATA": {"RESULTS": {"TOTAL_COUNT": 0}}}'
    env = zion_env
    env.area_thread, env.nps_key, env.ridb_key, env.ridb_dir = True, None, "r-key", env.nps_dir.parent / "ridb"
    c = TestClient(create_app(env, web_dist=env.runs_dir / "no-web", ridb_fetch=slow))
    t0 = time.perf_counter()
    r = c.post("/api/regions/zion_box/generate", json={"trailhead": str(grid.ids["g00"]), "total": "2-8", "type": "loop"})
    assert r.status_code == 200 and time.perf_counter() - t0 < 4.0 and r.json()["search"]["notices_pending"] is True
    gate.set()


def test_settings_read_the_ridb_key_from_env_file(tmp_path, monkeypatch):
    from backcountry.api import store

    (tmp_path / ".env").write_text("BACKCOUNTRY_RIDB_API_KEY=from-file\n")
    monkeypatch.setattr(store, "ENV_FILE", tmp_path / ".env")
    monkeypatch.delenv("BACKCOUNTRY_RIDB_API_KEY", raising=False)
    s = Settings.default()
    assert s.ridb_key == "from-file" and s.ridb_dir.name == "ridb"


def test_trail_links_reach_plans_and_saved_trip_refreshes(zion_env, grid):
    row0 = next(e for e in grid.elements if e["type"] == "way" and e["id"] == 100)  # "Row 0", walked by the grid loops
    row0["tags"] |= {"website": "https://www.recreation.gov/permits/4675310"}
    (zion_env.raw_dir / "zion_box" / "overpass_20260101T000000Z.json").write_text(json.dumps(grid.doc()))
    env = zion_env
    env.ridb_key, env.ridb_dir = "r-key", env.nps_dir.parent / "ridb"
    c = TestClient(create_app(env, web_dist=env.runs_dir / "no-web", nps_fetch=_fake_fetch(_nps_pages(), []), ridb_fetch=_ridb_fetch()))
    run = c.post("/api/regions/zion_box/generate", json={"trailhead": str(grid.ids["g00"]), "total": "2-8", "type": "loop", "count": 10}).json()
    i = next(k for k, cand in enumerate(run["candidates"], 1) if any(s["label"] == "Row 0" for s in cand["segments"]))
    angels = lambda notices: next(n for n in notices if n["text"].startswith("Angels Landing (Recreation.gov)"))  # noqa: E731
    assert angels(run["candidates"][i - 1]["notices"])["applies_to"] == "trail: Row 0"
    r = c.get(f"/api/runs/{run['run_id']}/notices", params={"candidate": i}).json()
    assert angels(r["notices"])["applies_to"] == "trail: Row 0"


def test_run_notices_checked_at_covers_recreation_gov(zion_env, grid):
    env = zion_env
    env.nps_key, env.ridb_key, env.ridb_dir = None, "r-key", env.nps_dir.parent / "ridb"
    c = TestClient(create_app(env, web_dist=env.runs_dir / "no-web", ridb_fetch=_ridb_fetch()))
    run = c.post("/api/regions/zion_box/generate", json={"trailhead": str(grid.ids["g00"]), "total": "2-8", "type": "loop"}).json()
    assert c.get(f"/api/runs/{run['run_id']}/notices", params={"candidate": 1}).json()["checked_at"]


def test_planned_candidates_get_a_name(client, grid):
    body = {"trailhead": str(grid.ids["g00"]), "total": "2.4-5.1", "type": "loop"}
    run = client.post("/api/regions/dolly_sods/generate", json=body).json()
    names = [c["name"] for c in run["candidates"]]
    assert all(n.endswith(" loop") for n in names), names
    assert all("Road" not in n and "Trail" not in n for n in names)  # Grid Road is a road; "Trail" is dropped
