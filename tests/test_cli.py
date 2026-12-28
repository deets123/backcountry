import json

from typer.testing import CliRunner

from backcountry import cli, ingest
from backcountry.cli import app

runner = CliRunner()


def test_help_lists_commands():
    result = runner.invoke(app, ["--help"])
    assert result.exit_code == 0
    for command in ("ingest", "qa", "trailheads"):
        assert command in result.output



def _cache(tmp_path, monkeypatch, doc=None):
    monkeypatch.setattr(ingest, "RAW_DIR", tmp_path / "raw")
    monkeypatch.setattr(cli, "OUT_DIR", tmp_path / "out")
    monkeypatch.setattr(cli, "PROCESSED_DIR", tmp_path / "processed")
    if doc is not None:
        d = tmp_path / "raw" / "dolly_sods"
        d.mkdir(parents=True)
        (d / "overpass_20260101T000000Z.json").write_text(json.dumps(doc))


def test_qa_command_writes_report_and_map(tmp_path, monkeypatch, network):
    _cache(tmp_path, monkeypatch, network.doc())
    result = runner.invoke(app, ["qa", "--region", "dolly_sods"])
    assert result.exit_code == 0, result.output
    assert (tmp_path / "out" / "qa" / "dolly_sods" / "qa_map.html").exists()
    assert (tmp_path / "out" / "qa" / "dolly_sods" / "qa_report.md").exists()
    assert (tmp_path / "processed" / "dolly_sods" / "edges.geojson").exists()
    assert "C0" in result.output


def test_trailheads_command_lists_source_candidates(tmp_path, monkeypatch, network):
    _cache(tmp_path, monkeypatch, network.doc())
    result = runner.invoke(app, ["trailheads", "--region", "dolly_sods"])
    assert result.exit_code == 0, result.output
    assert "Test TH" in result.output
    assert str(network.ids["D"]) in result.output


def test_qa_without_cache_says_to_ingest(tmp_path, monkeypatch):
    _cache(tmp_path, monkeypatch)
    result = runner.invoke(app, ["qa", "--region", "dolly_sods"])
    assert result.exit_code != 0
    assert "backcountry ingest" in result.output


def test_verify_command_uses_cached_usfs(tmp_path, monkeypatch, network):
    from conftest import usfs_doc, usfs_line

    _cache(tmp_path, monkeypatch, network.doc())
    (tmp_path / "raw" / "dolly_sods" / "usfs_20260101T000000Z.json").write_text(json.dumps(usfs_doc({
        "trails": [usfs_line([(0, 5), (2000, 5)], trail_no="1", trail_name="MAIN TRAIL")],
    })))
    result = runner.invoke(app, ["verify", "--region", "dolly_sods"])
    assert result.exit_code == 0, result.output
    assert (tmp_path / "out" / "qa" / "dolly_sods" / "verify_report.md").exists()
    assert (tmp_path / "out" / "qa" / "dolly_sods" / "qa_map.html").exists()


def test_qa_uses_cached_dem(tmp_path, monkeypatch, network):
    from conftest import plane_dem

    _cache(tmp_path, monkeypatch, network.doc())
    dem = plane_dem(0.1, 0.0, 1000)
    region = cli.load_region("dolly_sods")
    ingest.fetch_dem(region, (-180, -90, 180, 90), raw_dir=tmp_path / "raw",
                     searcher=lambda ds, b: [{"title": "USGS 1/3 Arc Second n40w080 20260101", "publicationDate": "2026-01-01",
                                               "downloadURL": "x"}],
                     reader=lambda urls, b: (dem.array.astype("float32"), dem.transform, dem.crs))
    result = runner.invoke(app, ["qa", "--region", "dolly_sods"])
    assert result.exit_code == 0, result.output
    assert "## Elevation" in (tmp_path / "out" / "qa" / "dolly_sods" / "qa_report.md").read_text()
    assert (tmp_path / "processed" / "dolly_sods" / "profiles.json").exists()


def test_reference_command_writes_gpx_and_caltopo_stub(tmp_path, monkeypatch, network):
    import yaml

    _cache(tmp_path, monkeypatch, network.doc())
    out = tmp_path / "reference"
    result = runner.invoke(app, ["reference", "--region", "dolly_sods", "--trail", "Main Trail",
                                 "--out-dir", str(out), "--no-lidar"])
    assert result.exit_code == 0, result.output
    assert (out / "main_trail.gpx").exists()
    stub = yaml.safe_load((out / "main_trail.yaml").read_text())
    assert stub["region"] == "dolly_sods" and stub["gpx"] == "main_trail.gpx"
    assert stub["caltopo"] == {"distance_mi": None, "gain_ft": None, "loss_ft": None}
    assert "1.24 mi" in result.output  # 2000 m

    # Re-running must not wipe numbers already copied from CalTopo.
    stub["caltopo"]["gain_ft"] = 123
    (out / "main_trail.yaml").write_text(yaml.safe_dump(stub))
    runner.invoke(app, ["reference", "--region", "dolly_sods", "--trail", "Main Trail", "--out-dir", str(out), "--no-lidar"])
    assert yaml.safe_load((out / "main_trail.yaml").read_text())["caltopo"]["gain_ft"] == 123


def test_verify_keeps_elevation_in_rewritten_qa_outputs(tmp_path, monkeypatch, network):
    from conftest import plane_dem, usfs_doc, usfs_line

    _cache(tmp_path, monkeypatch, network.doc())
    dem = plane_dem(0.1, 0.0, 1000)
    region = cli.load_region("dolly_sods")
    ingest.fetch_dem(region, (-180, -90, 180, 90), raw_dir=tmp_path / "raw",
                     searcher=lambda ds, b: [{"title": "USGS 1/3 Arc Second n40w080 20260101", "publicationDate": "2026-01-01",
                                               "downloadURL": "x"}],
                     reader=lambda urls, b: (dem.array.astype("float32"), dem.transform, dem.crs))
    (tmp_path / "raw" / "dolly_sods" / "usfs_20260101T000000Z.json").write_text(json.dumps(usfs_doc({
        "trails": [usfs_line([(0, 5), (2000, 5)], trail_no="1", trail_name="MAIN TRAIL")],
    })))
    result = runner.invoke(app, ["verify", "--region", "dolly_sods"])
    assert result.exit_code == 0, result.output
    report = (tmp_path / "out" / "qa" / "dolly_sods" / "qa_report.md").read_text()
    assert "## Elevation" in report and "No DEM cached" not in report


def test_route_command(tmp_path, monkeypatch, network):
    _cache(tmp_path, monkeypatch, network.doc())
    a, f = network.ids["A"], network.ids["F"]
    result = runner.invoke(app, ["route", "--region", "dolly_sods", "--from", str(a), "--to", str(f)])
    assert result.exit_code == 0, result.output
    assert "2.17 mi" in result.output and "elevation unknown" in result.output.lower()
    out = tmp_path / "out" / "routes" / f"{a}-to-{f}"
    assert (out / "route.gpx").exists() and (out / "summary.md").exists()


def test_route_command_explains_bad_endpoints(tmp_path, monkeypatch, network):
    _cache(tmp_path, monkeypatch, network.doc())
    result = runner.invoke(app, ["route", "--region", "dolly_sods", "--from", "nowhere", "--to", "1000"])
    assert result.exit_code == 1 and "not a trailhead id" in result.output


def test_route_reference_flag_writes_caltopo_stub(tmp_path, monkeypatch, network):
    import yaml

    _cache(tmp_path, monkeypatch, network.doc())
    monkeypatch.setattr(cli, "REFERENCE_DIR", tmp_path / "reference")
    a, f = network.ids["A"], network.ids["F"]
    result = runner.invoke(app, ["route", "--region", "dolly_sods", "--from", str(a), "--to", str(f),
                                 "--reference", "a_to_f"])
    assert result.exit_code == 0, result.output
    assert (tmp_path / "reference" / "a_to_f.gpx").exists()
    stub = yaml.safe_load((tmp_path / "reference" / "a_to_f.yaml").read_text())
    assert stub["gpx"] == "a_to_f.gpx" and stub["caltopo"]["distance_mi"] is None


def test_generate_command(tmp_path, monkeypatch, grid):
    _cache(tmp_path, monkeypatch, grid.doc())
    g00 = grid.ids["g00"]
    result = runner.invoke(app, ["generate", "--region", "dolly_sods", "--trailhead", str(g00),
                                 "--total", "2.4-5.1", "--type", "loop"])
    assert result.exit_code == 0, result.output
    assert "3 candidates" in result.output
    out = tmp_path / "out" / "loops" / f"{g00}_2.4-5.1mi"
    assert (out / "candidates.md").exists() and (out / "candidate_1" / "route.gpx").exists()


def test_generate_rejects_bad_range(tmp_path, monkeypatch, grid):
    _cache(tmp_path, monkeypatch, grid.doc())
    result = runner.invoke(app, ["generate", "--region", "dolly_sods", "--trailhead", str(grid.ids["g00"]),
                                 "--total", "26-18"])
    assert result.exit_code == 1 and "--total" in result.output


def test_generate_with_nights_splits_days(tmp_path, monkeypatch, grid):
    _cache(tmp_path, monkeypatch, grid.doc())
    g00 = grid.ids["g00"]
    result = runner.invoke(app, ["generate", "--region", "dolly_sods", "--trailhead", str(g00), "--total", "2.4-5.1",
                                 "--nights", "1", "--daily", "1-2.6", "--max-gain-day", "2500"])
    assert result.exit_code == 0, result.output
    assert "Day 1" in result.output and "Camp 1" in result.output
    assert "elevation unknown" in result.output.lower()


def test_generate_nights_needs_daily(tmp_path, monkeypatch, grid):
    _cache(tmp_path, monkeypatch, grid.doc())
    result = runner.invoke(app, ["generate", "--region", "dolly_sods", "--trailhead", str(grid.ids["g00"]),
                                 "--total", "2.4-5.1", "--nights", "1"])
    assert result.exit_code == 1 and "--daily" in result.output


def test_generate_with_pinned_camp_and_sites_mode(tmp_path, monkeypatch, grid):
    _cache(tmp_path, monkeypatch, grid.doc())
    g00 = grid.ids["g00"]
    result = runner.invoke(app, ["generate", "--region", "dolly_sods", "--trailhead", str(g00), "--total", "2.4-5.1",
                                 "--nights", "1", "--daily", "0.5-4", "--camp", "1.2"])
    assert result.exit_code == 0, result.output
    assert "pinned" in result.output.lower()
    result = runner.invoke(app, ["generate", "--region", "dolly_sods", "--trailhead", str(g00), "--total", "2.4-5.1",
                                 "--nights", "1", "--daily", "0.5-4", "--camps-at-sites"])
    assert result.exit_code == 0, result.output
    assert "designated-site mode" in result.output.lower()


def test_generate_output_has_no_raw_osm_ids(tmp_path, monkeypatch, grid):
    _cache(tmp_path, monkeypatch, grid.doc())
    g00 = grid.ids["g00"]
    result = runner.invoke(app, ["generate", "--region", "dolly_sods", "--trailhead", str(g00), "--total", "2.4-5.1",
                                 "--nights", "1", "--daily", "0.5-4"])
    assert result.exit_code == 0, result.output
    assert "osm:node/" not in result.output.replace(f"osm:node/{g00}", "")  # the start you typed is echoed back; nothing else


def test_generate_constraints_flags(tmp_path, monkeypatch, grid):
    _cache(tmp_path, monkeypatch, grid.doc())
    g00, g22 = grid.ids["g00"], grid.ids["g22"]
    result = runner.invoke(app, ["generate", "--region", "dolly_sods", "--trailhead", str(g00), "--total", "2.4-5.1",
                                 "--must-visit", str(g22), "--avoid", "Grid Road", "--direction", "cw"])
    assert result.exit_code == 0, result.output
    assert "must-visit" in result.output and "avoid" in result.output.lower() and "cw" in result.output
    result = runner.invoke(app, ["generate", "--region", "dolly_sods", "--trailhead", str(g00), "--total", "2.4-5.1",
                                 "--must-visit", "Row 2"])
    assert result.exit_code == 0, result.output
    result = runner.invoke(app, ["generate", "--region", "dolly_sods", "--trailhead", str(g00), "--total", "2.4-5.1",
                                 "--avoid", "Nope Trail"])
    assert result.exit_code == 1 and "No trail or road" in result.output
    result = runner.invoke(app, ["generate", "--region", "dolly_sods", "--trailhead", str(g00), "--total", "2.4-5.1",
                                 "--direction", "sideways"])
    assert result.exit_code == 1 and "--direction" in result.output


def test_route_avoid_flag(tmp_path, monkeypatch, grid):
    _cache(tmp_path, monkeypatch, grid.doc())
    result = runner.invoke(app, ["route", "--region", "dolly_sods", "--from", str(grid.ids["g00"]), "--to", str(grid.ids["g21"]),
                                 "--avoid", "Grid Road"])
    assert result.exit_code == 0, result.output
    assert "Grid Road" not in (tmp_path / "out" / "routes" / f"{grid.ids['g00']}-to-{grid.ids['g21']}" / "summary.md").read_text().split("## Data sources")[0].split("## Segments")[1]


def test_serve_command_exists_and_delegates_to_uvicorn(monkeypatch):
    calls = []
    monkeypatch.setattr(cli, "_run_server", lambda host, port, beta=False: calls.append((host, port)))
    result = runner.invoke(app, ["serve", "--host", "0.0.0.0", "--port", "8123"])
    assert result.exit_code == 0, result.output
    assert calls == [("0.0.0.0", 8123)]


def test_generate_request_record_keeps_the_cli_format(tmp_path, monkeypatch, grid):
    _cache(tmp_path, monkeypatch, grid.doc())
    g00 = grid.ids["g00"]
    runner.invoke(app, ["generate", "--region", "dolly_sods", "--trailhead", str(g00), "--total", "2.4-5.1",
                        "--nights", "1", "--daily", "0.5-4", "--type", "loop"])
    md = (tmp_path / "out" / "loops" / f"{g00}_2.4-5.1mi" / "candidates.md").read_text()
    assert "Request: trailhead=" in md and "total=2.4-5.1" in md and "daily=0.5-4" in md and "[2.4" not in md
    record = json.loads((tmp_path / "out" / "loops" / f"{g00}_2.4-5.1mi" / "candidates.json").read_text())
    assert record["request"]["total"] == "2.4-5.1" and "camps" in record["request"]


def test_ingest_reads_regions_from_another_directory(tmp_path, monkeypatch, network):
    _cache(tmp_path, monkeypatch)
    regions = tmp_path / "calibration"
    regions.mkdir()
    (regions / "calib.yaml").write_text("id: calib\nname: Calib\ncrs: EPSG:32617\n"
                                        "bbox: {south: 36.0, west: -81.1, north: 36.2, east: -80.9}\n")
    d = tmp_path / "raw" / "calib"
    d.mkdir(parents=True)
    (d / "overpass_20260101T000000Z.json").write_text(json.dumps(network.doc()))
    result = runner.invoke(app, ["ingest", "--region", "calib", "--regions-dir", str(regions)])
    assert result.exit_code == 0, result.output
    assert "Using cached" in result.output


def test_cli_prepare_popular(index_path, tmp_path, monkeypatch):
    from typer.testing import CliRunner

    from backcountry import areas, ingest
    from backcountry.cli import app

    monkeypatch.setattr(ingest, "fetch_dem", lambda region, bounds, **kw: None)
    r = CliRunner().invoke(app, ["areas", "prepare-popular", "--budget-gb", "1", "--limit", "1", "--osm-dir", str(index_path.parent),
                                 "--raw-dir", str(tmp_path / "raw"), "--areas-dir", str(tmp_path / "areas")])
    assert r.exit_code == 0, r.output
    assert "Prepared 1" in r.output


def test_generate_accepts_avoid_permit(tmp_path, monkeypatch, grid):
    col2 = next(e for e in grid.elements if e["type"] == "way" and e["id"] == 113)
    col2["tags"] |= {"access": "permit", "foot": "permit"}
    _cache(tmp_path, monkeypatch, grid.doc())
    g00 = grid.ids["g00"]
    result = runner.invoke(app, ["generate", "--region", "dolly_sods", "--trailhead", str(g00), "--total", "2-8", "--type", "loop",
                                 "--count", "10", "--avoid-permit"])
    assert result.exit_code == 0, result.output
    out = tmp_path / "out" / "loops" / f"{g00}_2-8mi"
    assert "Col 2" not in (out / "candidates.md").read_text()
    assert (out / "candidate_1" / "summary.md").read_text().count("## Before you go") == 1
    assert json.loads((out / "candidates.json").read_text())["request"]["avoid_permit"] is True


def test_notices_command_without_a_key_prints_the_no_feed_line(tmp_path, monkeypatch, grid):
    from backcountry.api import store

    monkeypatch.delenv("BACKCOUNTRY_NPS_API_KEY", raising=False)
    monkeypatch.setattr(store, "ENV_FILE", tmp_path / "no.env")  # the developer's own .env must not reach the test
    _cache(tmp_path, monkeypatch, grid.doc())
    result = runner.invoke(app, ["notices", "--region", "dolly_sods"])
    assert result.exit_code == 0, result.output
    assert "No official notice feed for this area." in result.output
    assert "Park notices from the National Park Service aren't set up" in result.output


def test_notices_command_says_recreation_gov_is_not_set_up_without_a_key(tmp_path, monkeypatch, grid):
    from backcountry.api import store

    monkeypatch.delenv("BACKCOUNTRY_RIDB_API_KEY", raising=False)
    monkeypatch.delenv("BACKCOUNTRY_NPS_API_KEY", raising=False)
    monkeypatch.setattr(store, "ENV_FILE", tmp_path / "no.env")
    _cache(tmp_path, monkeypatch, grid.doc())
    result = runner.invoke(app, ["notices", "--region", "dolly_sods"])
    assert result.exit_code == 0 and "Permit listings from Recreation.gov aren't set up on this server." in result.output


def test_notices_command_says_the_parks_list_isnt_cached_yet(tmp_path, monkeypatch, grid):
    from backcountry.api import store

    monkeypatch.setenv("BACKCOUNTRY_NPS_API_KEY", "k")
    monkeypatch.delenv("BACKCOUNTRY_RIDB_API_KEY", raising=False)
    monkeypatch.setattr(store, "ENV_FILE", tmp_path / "no.env")
    monkeypatch.setattr(store, "HOME_ROOT", tmp_path)  # an empty data/nps: no parks list cached
    _cache(tmp_path, monkeypatch, grid.doc())
    result = runner.invoke(app, ["notices", "--region", "dolly_sods"])
    assert result.exit_code == 0, result.output
    assert "No official notice feed for this area." not in result.output
    assert "The parks list isn't cached yet; run with --refresh." in result.output


def test_server_keeps_no_uvicorn_access_log(monkeypatch):
    """uvicorn's own access log writes each request's query string (what people type in search) to the server's
    stdout log; the app's access log (beta.access_logger) records who/what/status only."""
    import types

    import uvicorn

    import backcountry.api.app as api_app
    import backcountry.api.area_worker as area_worker

    calls = []
    monkeypatch.setattr(uvicorn, "run", lambda app, **kw: calls.append(kw))
    state = types.SimpleNamespace(settings=None, areas=None, nps=None, ridb=None)
    monkeypatch.setattr(api_app, "create_app", lambda settings: types.SimpleNamespace(state=state))
    summary = {"index_date": None, "areas": 0, "used_gb": 0, "prepared": 0, "free_gb": 1,
               "limits": {"disk_gb": 1, "min_free_gb": 1}, "plan_jobs": 1, "nps": {"configured": False},
               "ridb": {"configured": False}}
    monkeypatch.setattr(area_worker, "status_summary", lambda *a: summary)
    monkeypatch.delenv("BACKCOUNTRY_BETA", raising=False)
    cli._run_server("127.0.0.1", 8123)
    assert calls and calls[0].get("access_log") is False
