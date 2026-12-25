"""Real answers from the hike log, as a fixture for the web app's Stats page (web/src/hikelog.ts).

    uv run python tests/hikelog_fixture.py   # rewrites web/src/fixtures/hikelog.json

tests/test_hikes_api.py fails when the committed file no longer matches what the server answers, so the phone's own
numbers for a hike it hasn't sent yet can't drift apart from the server's silently. The trips are planned by the
engine on the tests' grid network, over a made-up rolling landscape. Nothing in here is a real place.
"""

import json
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import numpy as np  # noqa: E402
from conftest import build_grid, plane_dem  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from backcountry import ingest  # noqa: E402
from backcountry.api.app import create_app  # noqa: E402
from backcountry.api.store import Settings  # noqa: E402
from backcountry.region import load_region  # noqa: E402

FIXTURE = Path(__file__).resolve().parents[1] / "web" / "src" / "fixtures" / "hikelog.json"
RUN_ID = "20250901T000000Z-0005"
# What a phone needs of a trip to work out a hike's numbers by itself.
KEEP = ("index", "name", "title", "kind", "level", "length_m", "gain_ft", "plan", "profile", "terrain", "waypoints")


def _client(tmp: Path, elevation: bool) -> TestClient:
    raw = tmp / "raw" / "dolly_sods"
    raw.mkdir(parents=True)
    grid = build_grid()
    for e in grid.elements:
        if e.get("id") == 113:  # Col 2: a scramble, so a day's level depends on where it ends
            e["tags"]["sac_scale"] = "alpine_hiking"
    (raw / "overpass_20260101T000000Z.json").write_text(json.dumps(grid.doc()))
    if elevation:
        dem = plane_dem(0.02, 0.03, 1000)
        rows, cols = np.indices(dem.array.shape)  # 10 m cells
        hills = dem.array + 110 * np.sin(cols / 24) * np.cos(rows / 31) + 2 * np.sin(cols / 3)
        ingest.fetch_dem(load_region("dolly_sods"), (-180, -90, 180, 90), raw_dir=tmp / "raw",
                         searcher=lambda ds, b: [{"title": "USGS 1/3 Arc Second n40w080 20260101",
                                                  "publicationDate": "2026-01-01", "downloadURL": "x"}],
                         reader=lambda urls, b: (hills.astype("float32"), dem.transform, dem.crs))
    return TestClient(create_app(Settings(raw_dir=tmp / "raw", runs_dir=tmp / "data" / "runs", regions_dir=None,
                                          area_thread=False), web_dist=tmp / "no-web"))


def _plan(client: TestClient, **request) -> dict:
    r = client.post("/api/regions/dolly_sods/generate", json={"trailhead": str(build_grid().ids["g00"]), "type": "loop"} | request)
    assert r.status_code == 200, r.text
    return r.json()


def _cases(c: dict) -> list[tuple[str, int, dict, str, str]]:
    """(name, candidate, what was walked, started, finished), with distances from the trip's own camps."""
    camps = [d["end_m"] for d in c["plan"]["days"][:-1]]
    return [
        ("as planned", 1, {}, "2025-10-09", "2025-10-11"),
        ("camps moved", 1, {"day_ends_m": [round(camps[0] * 0.6, 1), round(camps[1] + 300, 1)]}, "2026-05-01", "2026-05-03"),
        ("stopped early", 1, {"walked_m": round(camps[0] + 700, 1)}, "2026-06-12", "2026-06-13"),
        ("stopped 50 m past a camp", 1, {"walked_m": round(camps[0] + 50, 1)}, "2026-07-04", "2026-07-04"),
        ("no elevation", 2, {}, "2026-08-20", "2026-08-22"),
        ("day hike", 3, {}, "2026-09-05", "2026-09-05"),
    ]


def plan_run() -> dict:
    """The trips. Only for writing the fixture: the grid has loops that are equally good, and which of them the search
    puts first differs between computers. The test starts from the trips in the file."""
    trip = {"total": "4-6", "nights": 2, "daily": "0.5-3"}
    with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
        client = _client(Path(a), elevation=True)
        run = _plan(client, **trip)
        found = [run["candidates"][0], _plan(_client(Path(b), elevation=False), **trip)["candidates"][0],
                 _plan(client, total="2.4-3")["candidates"][0]]
    return {"run_id": RUN_ID, "region": run["region"], "request": run["request"], "search": {},
            "difficulty_rules": run["difficulty_rules"],
            "candidates": [{k: c[k] for k in KEEP} | {"index": i + 1} for i, c in enumerate(found)]}


def build(run: dict) -> dict:
    """The fixture for these trips: what the server answers for a hike of each kind, and its whole list."""
    with tempfile.TemporaryDirectory() as tmp:
        client = _client(Path(tmp), elevation=False)  # the trips have their own elevation
        client.app.state.runs.save(run | {"start": {}})
        cases = []
        for i, (name, n, walk, started, finished) in enumerate(_cases(run["candidates"][0])):
            body = {"run_id": RUN_ID, "candidate": n, "started_on": started, "finished_on": finished,
                    "walked_m": None, "day_ends_m": None} | walk
            r = client.put(f"/api/hikes/00000000-0000-4000-8000-{i:012d}", json=body)
            assert r.status_code == 200, r.text
            cases.append({"name": name, "body": body, "answer": r.json()})
        listed = client.get("/api/hikes").json()
    return {"run": run, "cases": cases, "list": listed}


if __name__ == "__main__":
    FIXTURE.write_text(json.dumps(build(plan_run()), separators=(",", ":")) + "\n")
    print(f"wrote {FIXTURE} ({FIXTURE.stat().st_size // 1000} kB)")
