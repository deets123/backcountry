"""Synthetic Overpass-shaped fixtures.

Geometry here is made up and laid out in UTM 17N meters around an arbitrary
origin so lengths are exact. It does not describe any real trail or place.
"""

import pytest
from pyproj import Transformer

CRS = "EPSG:32617"
_TO_WGS84 = Transformer.from_crs(CRS, "EPSG:4326", always_xy=True)
X0, Y0 = 500_000.0, 4_000_000.0
RETRIEVED_AT = "2026-01-01T00:00:00Z"


class RawBuilder:
    def __init__(self):
        self.ids: dict[str, int] = {}
        self.coords: dict[int, tuple[float, float]] = {}  # id -> (lon, lat)
        self.xy: dict[str, tuple[float, float]] = {}
        self.elements: list[dict] = []

    def node(self, name: str, x: float, y: float) -> int:
        nid = 1000 + len(self.ids)
        lon, lat = _TO_WGS84.transform(X0 + x, Y0 + y)
        self.ids[name] = nid
        self.coords[nid] = (lon, lat)
        self.xy[name] = (x, y)
        return nid

    def way(self, way_id: int, names: list[str], **tags) -> None:
        nodes = [self.ids[n] for n in names]
        self.elements.append(
            {
                "type": "way",
                "id": way_id,
                "nodes": nodes,
                "geometry": [{"lat": self.coords[n][1], "lon": self.coords[n][0]} for n in nodes],
                "tags": tags,
            }
        )

    def poi(self, node_id: int, x: float, y: float, **tags) -> None:
        lon, lat = _TO_WGS84.transform(X0 + x, Y0 + y)
        self.elements.append({"type": "node", "id": node_id, "lat": lat, "lon": lon, "tags": tags})

    def doc(self) -> dict:
        return {
            "region": "synthetic",
            "retrieved_at": RETRIEVED_AT,
            "source": "synthetic fixture",
            "response": {"elements": self.elements},
        }


def build_network() -> RawBuilder:
    """Small network exercising every graph/QA case.

        L1                    D ~T         E -------- F -- (residential up)
        |                     |            |
        |                     b1           c1
        |          t2         |            |
        A ------- m1 ------- B -- m2 ---- C - S          G
        |          t1         I                          H
        L2                    J
    """
    b = RawBuilder()
    for name, x, y in [
        ("A", 0, 0), ("m1", 500, 0), ("B", 1000, 0), ("m2", 1500, 0), ("C", 2000, 0),
        ("b1", 1000, 400), ("D", 1000, 800),
        ("c1", 2000, 500), ("E", 2000, 1000),
        ("d1", 1500, 800),
        ("F", 2500, 1000), ("f1", 2500, 1500),
        ("t1", 500, -300), ("t2", 500, 300),
        ("G", 5000, 0), ("H", 5000, 300),
        ("S", 2010, 0),
        ("I", 990, -15), ("J", 990, -500),
        ("L1", -500, 500), ("L2", -500, -500),
        ("P1", 2520, 1020), ("P2", 2580, 1020), ("P3", 2580, 1080), ("P4", 2520, 1080),
    ]:
        b.node(name, x, y)

    b.way(1, ["A", "m1", "B", "m2", "C"], highway="path", name="Main Trail")
    b.way(2, ["B", "b1", "D"], highway="path", name="Spur")
    b.way(3, ["C", "c1", "E"], highway="unclassified", name="FR 1")
    b.way(4, ["D", "d1", "E"], highway="path", access="private", name="Private Path")
    b.way(5, ["E", "F"], highway="path", access="no", foot="designated", name="Override Trail")
    b.way(6, ["F", "f1"], highway="residential", name="State Rd")
    b.way(7, ["G", "H"], highway="path", name="Island Trail")
    b.way(8, ["C", "S"], highway="path", name="Stub")
    b.way(9, ["I", "J"], highway="path", name="Near Miss Trail")
    b.way(10, ["A", "L1", "L2", "A"], highway="path", name="Loop Trail")
    b.way(11, ["t1", "m1", "t2"], highway="residential", name="Cross Rd")
    b.way(12, ["P1", "P2", "P3", "P4", "P1"], amenity="parking", name="Test Lot")
    b.poi(9001, 1000, 820, highway="trailhead", name="Test TH")
    return b


@pytest.fixture
def network() -> RawBuilder:
    return build_network()


# --- synthetic USFS (ArcGIS GeoJSON-shaped) features ---------------------------


def lonlat(x: float, y: float) -> tuple[float, float]:
    return _TO_WGS84.transform(X0 + x, Y0 + y)


def usfs_line(coords: list[tuple[float, float]], **props) -> dict:
    return {"type": "Feature", "properties": props,
            "geometry": {"type": "LineString", "coordinates": [list(lonlat(x, y)) for x, y in coords]}}


def usfs_point(x: float, y: float, **props) -> dict:
    return {"type": "Feature", "properties": props, "geometry": {"type": "Point", "coordinates": list(lonlat(x, y))}}


def usfs_polygon(coords: list[tuple[float, float]], **props) -> dict:
    ring = [list(lonlat(x, y)) for x, y in coords + coords[:1]]
    return {"type": "Feature", "properties": props, "geometry": {"type": "Polygon", "coordinates": [ring]}}


def bbox_xy(xmin: float, ymin: float, xmax: float, ymax: float):
    from backcountry.region import BBox

    (w, s), (e, n) = lonlat(xmin, ymin), lonlat(xmax, ymax)
    return BBox(south=s, west=w, north=n, east=e)


def usfs_doc(layers: dict[str, list[dict]]) -> dict:
    return {
        "region": "synthetic",
        "retrieved_at": "2026-01-02T00:00:00Z",
        "source": "synthetic USFS fixture",
        "layers": {name: {"url": f"synthetic://{name}", "geojson": {"type": "FeatureCollection", "features": feats}}
                   for name, feats in layers.items()},
    }


# --- synthetic DEMs --------------------------------------------------------------


def plane_dem(fx: float, fy: float, c: float, crs: str = CRS, cell: float = 10.0,
              xmin: float = -1500, ymin: float = -1500, xmax: float = 7500, ymax: float = 2500):
    """DEM whose pixel-center values lie on z = fx*x + fy*y + c (x, y in fixture meters).

    Bilinear interpolation of a plane is exact, so sampled values are known exactly.
    """
    import numpy as np
    from rasterio.transform import from_origin

    from backcountry.elevation import DEM

    cols, rows = int((xmax - xmin) / cell), int((ymax - ymin) / cell)
    xs = xmin + cell * (np.arange(cols) + 0.5)
    ys = ymax - cell * (np.arange(rows) + 0.5)
    z = fx * xs[None, :] + fy * ys[:, None] + c
    return DEM(array=z.astype("float64"), transform=from_origin(X0 + xmin, Y0 + ymax, cell, cell), crs=crs,
               source={"title": "synthetic plane"})


# --- grid network for loop search ------------------------------------------------


def build_grid() -> RawBuilder:
    """3x3 grid of junctions 1000 m apart, plus a trailhead spur and a dead-end spur.

        g02 ---- g12 ---- g22
         |        |        |
        g01 -m-- g11 ---- g21     (m: a pass-through node; g20-g21 is a road)
         |        |        ¦
    T -- g00 ---- g10 ---- g20
                  |
                  D
    """
    b = RawBuilder()
    for i in range(3):
        for j in range(3):
            b.node(f"g{i}{j}", 1000 * i, 1000 * j)
    b.node("T", -500, 0)
    b.node("D", 1000, -500)
    b.node("m", 500, 1000)
    b.way(100, ["g00", "g10", "g20"], highway="path", name="Row 0")
    b.way(101, ["g01", "m"], highway="path", name="Row 1")
    b.way(102, ["m", "g11", "g21"], highway="path", name="Row 1")
    b.way(103, ["g02", "g12", "g22"], highway="path", name="Row 2")
    b.way(110, ["g00", "g01", "g02"], highway="path", name="Col 0")
    b.way(111, ["g10", "g11", "g12"], highway="path", name="Col 1")
    b.way(112, ["g20", "g21"], highway="unclassified", name="Grid Road")
    b.way(113, ["g21", "g22"], highway="path", name="Col 2")
    b.way(120, ["T", "g00"], highway="path", name="Spur Trail")
    b.way(121, ["g10", "D"], highway="path", name="Dead Spur")
    return b


@pytest.fixture
def grid() -> RawBuilder:
    return build_grid()


# --- a tiny local OSM index (tests/fixtures/mini.osm: made-up places in open ocean) -------------

FIXTURES = __import__("pathlib").Path(__file__).parent / "fixtures"
MINI_DATE = "2026-10-20"
PARK_BBOX = (-149.95, 10.1, -149.6, 10.5)  # Testpark National Park's outer ring
LONE_PEAK = (-149.8, 10.3)


@pytest.fixture(scope="session")
def index_path(tmp_path_factory):
    from backcountry import osm_index

    out = tmp_path_factory.mktemp("osm") / f"us-{MINI_DATE}.sqlite"
    osm_index.build_index(FIXTURES / "mini.osm", out, MINI_DATE)
    return out


@pytest.fixture
def index(index_path):
    from backcountry import osm_index

    con = osm_index.open_index(index_path)
    yield con
    con.close()


@pytest.fixture
def area_env(tmp_path, index):
    """Testpark National Park prepared as a generated area (no DEM), plus API settings that see it."""
    from backcountry import areas
    from backcountry.api.store import Settings

    raw_dir, areas_dir = tmp_path / "raw", tmp_path / "areas"
    spec = areas.area_from_ref(index, "relation/3003")
    areas.prepare_area(spec, index, raw_dir=raw_dir, areas_dir=areas_dir, dem_fetch=lambda *a, **k: None)
    settings = Settings(raw_dir=raw_dir, runs_dir=tmp_path / "runs", regions_dir=None, areas_dir=areas_dir)
    return settings, spec


def add_cut(settings, area_id: str, date: str, mutate=None) -> None:
    """Copy an area's cut under a later extract date, as a refresh would leave it; `mutate(elements)` edits it."""
    import json as _json

    d = settings.raw_dir / area_id
    doc = _json.loads(sorted(d.glob("extract_*.json"))[-1].read_text())
    doc["retrieved_at"], doc["osm_base"] = f"{date}T00:00:00Z", date
    if mutate:
        mutate(doc["response"]["elements"])
    (d / f"extract_{date.replace('-', '')}T000000Z.json").write_text(_json.dumps(doc))


# --- private beta: an app as friends reach it through `tailscale serve` -----------------------------------------

BETA_OWNER, BETA_HOST = "me@x.com", "box.ts.net"


class BetaClient:
    """A TestClient at https://box.ts.net that sends the Tailscale login `tailscale serve` would add."""

    def __init__(self, settings, dem_fetch=None):
        from fastapi.testclient import TestClient

        from backcountry.api.app import create_app

        self.settings = settings
        self.app = create_app(settings, web_dist=settings.runs_dir / "no-web", dem_fetch=dem_fetch)
        self.c = TestClient(self.app, base_url=f"https://{BETA_HOST}", raise_server_exceptions=False)

    def call(self, method: str, path: str, as_: str | None = None, headers: dict | None = None, **kw):
        h = ({"Tailscale-User-Login": as_} if as_ else {}) | (headers or {})
        return self.c.request(method.upper(), path, headers=h, **kw)

    def get(self, path, as_=None, **kw):
        return self.call("get", path, as_, **kw)

    def post(self, path, body=None, as_=None, **kw):
        return self.call("post", path, as_, json=body, **kw)

    def plan(self, as_: str, grid, **extra) -> dict:
        """A saved run on the synthetic grid, made by `as_`."""
        r = self.post("/api/regions/dolly_sods/generate", {"trailhead": str(grid.ids["g00"]), "total": "2.4-5.1"} | extra, as_=as_)
        assert r.status_code == 200, r.text
        return r.json()


@pytest.fixture
def beta_settings(tmp_path, grid):
    """Beta settings over the synthetic grid cached as 'dolly_sods'; friends a@x.com and b@x.com."""
    import json as _json

    from backcountry.api.store import Settings

    raw_dir = tmp_path / "raw" / "dolly_sods"
    raw_dir.mkdir(parents=True)
    (raw_dir / "overpass_20260101T000000Z.json").write_text(_json.dumps(grid.doc()))
    return Settings(raw_dir=tmp_path / "raw", runs_dir=tmp_path / "runs", regions_dir=None, beta=True, owner=BETA_OWNER,
                    users=frozenset({"a@x.com", "b@x.com"}), host=BETA_HOST, beta_dir=tmp_path / "beta",
                    logs_dir=tmp_path / "logs")


@pytest.fixture
def beta(beta_settings):
    return BetaClient(beta_settings)
