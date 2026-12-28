"""A local index of US OpenStreetMap data, so any area can be cut out in seconds without Overpass.

`backcountry usdata build` reads the Geofabrik US extract (a .osm.pbf) once and keeps only what the engine
reads: every `highway` way, trailheads, parking, camp sites, water, protected-area boundaries, and named
places for search. An area is then cut out of this index into the same raw JSON shape an Overpass query
returns (see ingest.fetch), so graph building, trailheads, planning and export run unchanged.

Geometry is OSM's own, kept at OSM's precision (1e-7 degree integers); nothing is simplified or invented.
OSM data (c) OpenStreetMap contributors, available under the ODbL.
"""

import json
import os
import re
import sqlite3
import time
import zlib
from array import array
from datetime import datetime, timezone
from pathlib import Path

import shapely
from pyproj import Transformer
from shapely import wkb
from shapely.geometry import Point, box
from shapely.ops import transform as shp_transform

from backcountry.ingest import OSM_ATTRIBUTION

SOURCE = "OpenStreetMap via Geofabrik US extract"
SCALE = 10_000_000  # OSM stores coordinates as 1e-7 degree integers
MAX_QUERY_CHARS = 100
AREA_CANDIDATES = 500  # name matches looked at per search; areas and places separately
PLACE_CANDIDATES = 200
CLOSE_CANDIDATES = 100  # areas looked at when only some words match

FEATURE_NODE_TAGS = {"highway": ("trailhead",), "amenity": ("parking", "drinking_water"),
                     "tourism": ("camp_site", "camp_pitch"), "natural": ("spring", "water")}
FEATURE_WAY_TAGS = {"amenity": ("parking",), "tourism": ("camp_site", "camp_pitch"), "natural": ("water",),
                    "waterway": ("stream", "river")}
PLACE_NODE_TAGS = {"natural": ("peak", "saddle", "arch", "valley", "cliff"), "place": ("locality", "hamlet"),
                   "tourism": ("viewpoint",)}
PLACE_LABELS = {"peak": "Peak", "saddle": "Saddle", "arch": "Arch", "valley": "Valley", "cliff": "Cliff",
                "locality": "Place", "hamlet": "Place", "viewpoint": "Viewpoint"}
TRAIL_HIGHWAYS = ("path", "footway")
FILTER_KEYS = ("highway", "amenity", "tourism", "natural", "waterway", "place", "boundary", "leisure")

_TO_ALBERS = Transformer.from_crs("EPSG:4326", "EPSG:5070", always_xy=True)  # equal-area, for area_km2

SCHEMA = """
CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE elements(id INTEGER PRIMARY KEY, otype TEXT, oid INTEGER, tags TEXT, nodes BLOB, coords BLOB,
                      lon REAL, lat REAL, ts TEXT, ver INTEGER);
CREATE VIRTUAL TABLE elements_rt USING rtree(id, minlon, maxlon, minlat, maxlat);
CREATE TABLE areas(id INTEGER PRIMARY KEY, osm TEXT, name TEXT, type_label TEXT, park INTEGER, is_state INTEGER,
                   tags TEXT, wkb BLOB, area_km2 REAL, ts TEXT, ver INTEGER);
CREATE VIRTUAL TABLE areas_rt USING rtree(id, minlon, maxlon, minlat, maxlat);
CREATE TABLE places(id INTEGER PRIMARY KEY, osm TEXT, name TEXT, type_label TEXT, lon REAL, lat REAL,
                    minlon REAL, minlat REAL, maxlon REAL, maxlat REAL);
CREATE INDEX places_lon ON places(lon);
CREATE VIRTUAL TABLE names USING fts5(name, ref UNINDEXED);
"""


# --- encoding -------------------------------------------------------------------------------------------


def _pack(values: list[int]) -> bytes:
    deltas, prev = array("q"), 0
    for v in values:
        deltas.append(v - prev)
        prev = v
    return zlib.compress(deltas.tobytes())


def _unpack(blob: bytes) -> list[int]:
    deltas = array("q")
    deltas.frombytes(zlib.decompress(blob))
    out, acc = [], 0
    for d in deltas:
        acc += d
        out.append(acc)
    return out


def _iso(ts) -> str | None:
    return ts.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") if ts else None


def _matches(tags: dict, table: dict) -> bool:
    return any(tags.get(k) in vals for k, vals in table.items())


# --- labels ---------------------------------------------------------------------------------------------


def _area_kind(tags: dict) -> tuple[str, bool, bool] | None:
    """(type_label, park, is_state) for a boundary worth keeping, else None."""
    name = tags.get("name") or ""
    if not name:
        return None
    if tags.get("boundary") == "administrative" and tags.get("admin_level") == "4":
        return "State", False, True
    title = (tags.get("protection_title") or "").strip()
    if tags.get("boundary") in ("national_park", "protected_area") or tags.get("protect_class") == "2":
        # OSM's own title first: boundary=national_park is used loosely (monuments, forests, recreation areas).
        # Without one, only IUCN class 2 or the name itself says "National Park".
        if not title:
            title = ("National Park" if tags.get("protect_class") == "2" or "National Park" in name
                     else "Protected Area")
        return title, "Park" in title, False
    if tags.get("leisure") == "nature_reserve":
        return "Nature Reserve", False, False
    if tags.get("leisure") == "park" and name.endswith("State Park"):
        return "State Park", True, False
    return None


# --- build ----------------------------------------------------------------------------------------------


STAGES = {"node": "Reading nodes", "way": "Reading ways", "area": "Building areas"}  # in file order


def _mins(s: float) -> str:
    return "under a minute" if s < 60 else f"{s / 60:.0f} min"


class Progress:
    """Progress lines for the operator while building. A total is never guessed: it comes from the previous
    build's own counts and stage times, so a first build shows counts and time only, later builds also a
    percentage and time left. Stages only move forward (areas from closed ways arrive mixed in with the ways)."""

    def __init__(self, report, previous: dict | None = None, every_s: float = 30.0, clock=time.monotonic):
        self.report, self.every_s, self.clock = report, every_s, clock
        self.prev_seen = (previous or {}).get("seen") or {}
        self.prev_s = (previous or {}).get("stage_s") or {}
        self.seen = {k: 0 for k in STAGES}
        self.stage_s = {k: 0.0 for k in STAGES}
        self.start = self.stage_start = self.last = clock()
        self.stage = None

    def tick(self, kind: str) -> None:
        order = list(STAGES)
        now = self.clock()
        if self.stage is None or order.index(kind) > order.index(self.stage):
            self._end_stage(now)
            self.stage, self.stage_start = kind, now
            self.seen[kind] += 1
            return self._line(now)
        self.seen[self.stage] += 1
        if now - self.last >= self.every_s:
            self._line(now)

    def saving(self) -> None:
        now = self.clock()
        self._end_stage(now)
        self.stage = None
        self.report(f"Saving the index · {_mins(now - self.start)} so far")

    def totals(self) -> dict:
        return {"seen": dict(self.seen), "stage_s": dict(self.stage_s)}

    def _end_stage(self, now: float) -> None:
        if self.stage:
            self.stage_s[self.stage] += now - self.stage_start

    def _fraction(self) -> float | None:
        total = sum(self.prev_s.get(k, 0.0) for k in STAGES)
        if not total or not self.prev_seen.get(self.stage):
            return None
        order = list(STAGES)
        done = sum(self.prev_s.get(k, 0.0) for k in order[:order.index(self.stage)])
        done += min(1.0, self.seen[self.stage] / self.prev_seen[self.stage]) * self.prev_s.get(self.stage, 0.0)
        return min(0.99, done / total)

    def _line(self, now: float) -> None:
        self.last = now
        n, elapsed, f = self.seen[self.stage], now - self.start, self._fraction()
        if f is None:
            return self.report(f"{STAGES[self.stage]}: {n:,} so far · {_mins(elapsed)} so far")
        left = elapsed * (1 - f) / f if f > 0 else None
        self.report(f"{STAGES[self.stage]}: {n:,} of about {self.prev_seen[self.stage]:,} · {f:.0%} overall"
                    + (f", about {_mins(left)} left" if left is not None else ""))


def build_index(pbf: Path, out: Path, extract_date: str, source_url: str | None = None,
                locations: str = "flex_mem", progress=None, previous: dict | None = None,
                every_s: float = 30.0) -> dict:
    """Filter an OSM extract into a SQLite index at `out` (written to a temp file, then renamed).

    `progress` (optional) gets plain progress lines; `previous` is an earlier index's meta["progress"]."""
    import osmium

    prog = Progress(progress or (lambda line: None), previous, every_s)

    tmp = out.with_name(out.name + ".tmp")
    tmp.unlink(missing_ok=True)
    con = sqlite3.connect(tmp)
    con.executescript(SCHEMA)
    counts = {"ways": 0, "points": 0, "areas": 0, "names": 0, "skipped_ways": 0}
    wkbf = osmium.geom.WKBFactory()

    def add_element(otype, oid, tags, nodes, xs, ys, ts, ver, lon=None, lat=None):
        cur = con.execute("INSERT INTO elements(otype, oid, tags, nodes, coords, lon, lat, ts, ver) VALUES (?,?,?,?,?,?,?,?,?)",
                          (otype, oid, json.dumps(tags), _pack(nodes) if nodes else None,
                           _pack([v for xy in zip(xs, ys) for v in xy]) if xs else None, lon, lat, ts, ver))
        if xs:
            bb = (min(xs) / SCALE, max(xs) / SCALE, min(ys) / SCALE, max(ys) / SCALE)
        else:
            bb = (lon, lon, lat, lat)
        con.execute("INSERT INTO elements_rt VALUES (?,?,?,?,?)", (cur.lastrowid, *bb))

    def add_place(osm, name, label, lon, lat, bb):
        cur = con.execute("INSERT INTO places(osm, name, type_label, lon, lat, minlon, minlat, maxlon, maxlat) "
                          "VALUES (?,?,?,?,?,?,?,?,?)", (osm, name, label, lon, lat, *bb))
        con.execute("INSERT INTO names(name, ref) VALUES (?, ?)", (name, f"p:{cur.lastrowid}"))
        counts["names"] += 1

    fp = (osmium.FileProcessor(str(pbf)).with_locations(locations)
          .with_areas(osmium.filter.KeyFilter("boundary", "leisure"))
          .with_filter(osmium.filter.KeyFilter(*FILTER_KEYS)))
    for obj in fp:
        prog.tick("node" if obj.is_node() else "way" if obj.is_way() else "area")
        tags = dict(obj.tags)
        if obj.is_node():
            feature, place = _matches(tags, FEATURE_NODE_TAGS), _matches(tags, PLACE_NODE_TAGS) and tags.get("name")
            if not (feature or place):
                continue
            x, y = obj.location.x, obj.location.y
            lon, lat = x / SCALE, y / SCALE
            if feature:
                add_element("node", obj.id, tags, None, None, None, _iso(obj.timestamp), obj.version, lon, lat)
                counts["points"] += 1
            if place:
                kind = next(tags[k] for k in PLACE_NODE_TAGS if tags.get(k) in PLACE_NODE_TAGS[k])
                add_place(f"node/{obj.id}", tags["name"], PLACE_LABELS[kind], lon, lat, (lon, lat, lon, lat))
        elif obj.is_way():
            if "highway" not in tags and not _matches(tags, FEATURE_WAY_TAGS):
                continue
            try:
                nodes = [n.ref for n in obj.nodes]
                xs = [n.location.x for n in obj.nodes]
                ys = [n.location.y for n in obj.nodes]
                if not all(n.location.valid() for n in obj.nodes):
                    raise osmium.InvalidLocationError("missing node")
            except osmium.InvalidLocationError:
                counts["skipped_ways"] += 1  # a node outside the extract: never guessed
                continue
            add_element("way", obj.id, tags, nodes, xs, ys, _iso(obj.timestamp), obj.version)
            counts["ways"] += 1
            if tags.get("highway") in TRAIL_HIGHWAYS and tags.get("name"):
                mid = len(xs) // 2
                add_place(f"way/{obj.id}", tags["name"], "Trail", xs[mid] / SCALE, ys[mid] / SCALE,
                          (min(xs) / SCALE, min(ys) / SCALE, max(xs) / SCALE, max(ys) / SCALE))
        elif obj.is_area():
            kind = _area_kind(tags)
            if kind is None:
                continue
            try:
                geom = wkb.loads(wkbf.create_multipolygon(obj), hex=True)
            except RuntimeError:
                continue  # an incomplete multipolygon (e.g. cut by the extract's edge)
            label, park, is_state = kind
            osm = f"{'way' if obj.from_way() else 'relation'}/{obj.orig_id()}"
            km2 = shp_transform(_TO_ALBERS.transform, geom).area / 1e6
            cur = con.execute("INSERT INTO areas(osm, name, type_label, park, is_state, tags, wkb, area_km2, ts, ver) "
                              "VALUES (?,?,?,?,?,?,?,?,?,?)", (osm, tags["name"], label, int(park), int(is_state),
                                                               json.dumps(tags), geom.wkb, km2,
                                                               _iso(obj.timestamp), obj.version))
            w, s, e, n = geom.bounds
            con.execute("INSERT INTO areas_rt VALUES (?,?,?,?,?)", (cur.lastrowid, w, e, s, n))
            if not is_state:
                con.execute("INSERT INTO names(name, ref) VALUES (?, ?)", (tags["name"], f"a:{cur.lastrowid}"))
                counts["names"] += 1
            counts["areas"] += 1

    prog.saving()
    built_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    con.executemany("INSERT INTO meta VALUES (?, ?)", [("extract_date", extract_date), ("built_at", built_at),
                                                       ("source_url", source_url or ""), ("counts", json.dumps(counts)),
                                                       ("progress", json.dumps(prog.totals()))])
    con.commit()
    con.close()
    os.chmod(tmp, 0o644)
    os.replace(tmp, out)
    return counts


# --- read -----------------------------------------------------------------------------------------------


def open_index(path: Path) -> sqlite3.Connection:
    """Read-only: the API can query the index but never change it."""
    con = sqlite3.connect(f"file:{Path(path).resolve()}?mode=ro", uri=True, check_same_thread=False)
    con.row_factory = sqlite3.Row
    return con


def index_meta(con) -> dict:
    meta = {r["key"]: r["value"] for r in con.execute("SELECT key, value FROM meta")}
    return {"extract_date": meta.get("extract_date"), "built_at": meta.get("built_at"),
            "source_url": meta.get("source_url") or None, "counts": json.loads(meta.get("counts") or "{}"),
            "progress": json.loads(meta.get("progress") or "{}")}


def _areas_at(con, lon: float, lat: float, states: bool) -> list[sqlite3.Row]:
    rows = con.execute("SELECT a.* FROM areas a JOIN areas_rt r ON a.id = r.id WHERE r.minlon <= ? AND r.maxlon >= ? "
                       "AND r.minlat <= ? AND r.maxlat >= ? AND a.is_state = ?", (lon, lon, lat, lat, int(states)))
    pt = Point(lon, lat)
    return [r for r in rows if wkb.loads(r["wkb"]).covers(pt)]


_STATES: dict[tuple, tuple[list[str], list, object]] = {}  # index file -> (names, outlines, tree)


def _index_key(con) -> tuple:
    """The database this connection reads, as (path, built_at), read through the connection itself: a rebuild
    replacing the file at the same path is a new key, and a connection opened before it keeps the old one."""
    path = con.execute("PRAGMA database_list").fetchone()[2]
    row = con.execute("SELECT value FROM meta WHERE key = 'built_at'").fetchone()
    return (path, row[0] if row else None)


def _cached(cache: dict, key: tuple, build):
    hit = cache.get(key)
    if hit is None:
        hit = build()
        for old in [k for k in cache if k[0] == key[0]]:  # an older file at this path
            cache.pop(old, None)
        cache[key] = hit
    return hit


def _states(con):
    """Every state outline, decoded once per index file and kept with a spatial tree."""
    return _cached(_STATES, _index_key(con), lambda: _build_states(con))


def _build_states(con):
    from shapely import STRtree

    rows = con.execute("SELECT name, wkb FROM areas WHERE is_state = 1 ORDER BY id").fetchall()
    names, geoms = [r["name"] for r in rows], [wkb.loads(r["wkb"]) for r in rows]
    return (names, geoms, STRtree(geoms) if geoms else None)


def state_at(con, lon: float, lat: float) -> str | None:
    """The US state boundary containing this point, or None (outside the US, as far as the index knows)."""
    return _state_in(_states(con), lon, lat)


def _states_of(states, lons: list[float], lats: list[float]) -> list[str | None]:
    """state_at for many points in one shape query (the first state outline covering each, as state_at)."""
    names, geoms, tree = states
    out = [None] * len(lons)
    if tree is None or not lons:
        return out
    pts, (where, idx) = shapely.points(lons, lats), (None, None)
    where, idx = tree.query(pts, predicate="covered_by")
    for i, j in sorted(zip(where.tolist(), idx.tolist())):
        if out[i] is None:
            out[i] = names[j]
    return out


def _state_in(states, lon: float, lat: float) -> str | None:
    names, geoms, tree = states
    if tree is None:
        return None
    pt = Point(lon, lat)
    for i in sorted(int(i) for i in tree.query(pt)):
        if geoms[i].covers(pt):
            return names[i]
    return None


def touches_us(con, bbox: tuple) -> bool:
    """Whether any part of bbox (west, south, east, north) lies inside a US state boundary in the index."""
    w, s, e, n = bbox
    rows = con.execute("SELECT a.wkb FROM areas a JOIN areas_rt r ON a.id = r.id WHERE a.is_state = 1 "
                       "AND r.maxlon >= ? AND r.minlon <= ? AND r.maxlat >= ? AND r.minlat <= ?", (w, e, s, n))
    b = box(w, s, e, n)
    return any(wkb.loads(r["wkb"]).intersects(b) for r in rows)


def nearest_place(con, bbox: tuple, lon: float, lat: float) -> str | None:
    """Name of the indexed place inside bbox nearest (lon, lat), preferring peaks and places over trails."""
    w, s, e, n = bbox
    row = con.execute("SELECT name FROM places WHERE lon BETWEEN ? AND ? AND lat BETWEEN ? AND ? "
                      "ORDER BY type_label = 'Trail', (lon - ?) * (lon - ?) + (lat - ?) * (lat - ?) LIMIT 1",
                      (w, e, s, n, lon, lon, lat, lat)).fetchone()
    return row["name"] if row else None


def _area_record(r: sqlite3.Row) -> dict:
    geom = wkb.loads(r["wkb"])
    label, park, _ = _area_kind(json.loads(r["tags"]))  # from the stored tags, so older indexes get today's labels
    return {"kind": "area", "osm": r["osm"], "name": r["name"], "type_label": label, "park": park,
            "area_km2": r["area_km2"], "bbox": list(geom.bounds), "center": [round(c, 7) for c in geom.centroid.coords[0]]}


def containing_areas(con, lon: float, lat: float) -> list[dict]:
    """Protected areas and parks holding this point, smallest first. States are not included."""
    return sorted((_area_record(r) for r in _areas_at(con, lon, lat, states=False)), key=lambda a: a["area_km2"])


POPULAR_ORDER = ("National Park", "National Monument", "National Recreation Area")


def popular_areas(con, max_km2: float = 5000.0) -> list[dict]:
    """Areas worth preparing ahead, in order: national parks (largest first), then national monuments and
    recreation areas, then wilderness areas (as found; `areas.prepare_popular` ranks those by trail miles).
    Only areas small enough to open whole, inside a US state."""
    rows = con.execute("SELECT * FROM areas WHERE is_state = 0 AND area_km2 <= ? AND (name LIKE '%National%' "
                       "OR name LIKE '%Wilderness%' OR tags LIKE '%protection_title%')", (max_km2,))
    tiers: dict[int, list[dict]] = {}  # 0 national parks, 1 monuments and recreation areas, 2 wilderness
    for r in rows:
        a = _area_record(r)
        label = a["type_label"] or ""
        tier = (0 if label == "National Park" else 1 if label in POPULAR_ORDER
                else 2 if "Wilderness" in label or "Wilderness" in a["name"] else None)
        if tier is not None:
            tiers.setdefault(tier, []).append(a)
    out = []
    for tier in sorted(tiers):
        group = sorted(tiers[tier], key=lambda a: (-a["area_km2"], a["name"]))
        out += [a for a in group if state_at(con, *wkb.loads(con.execute(
            "SELECT wkb FROM areas WHERE osm = ?", (a["osm"],)).fetchone()[0]).representative_point().coords[0])]
    return out


def area_shape(con, osm: str):
    """An area's outline (lon/lat shapely geometry), or None."""
    r = con.execute("SELECT wkb FROM areas WHERE osm = ?", (osm,)).fetchone()
    return wkb.loads(r[0]) if r else None


def area_by_osm(con, osm: str) -> dict | None:
    r = con.execute("SELECT * FROM areas WHERE osm = ? AND is_state = 0", (osm,)).fetchone()
    return _area_record(r) | {"state": state_at(con, *wkb.loads(r["wkb"]).representative_point().coords[0])} if r else None


def places_in(con, bbox: tuple, labels: tuple[str, ...]) -> list[dict]:
    """Places of these kinds (type labels) inside a lon/lat box, in one statement."""
    w, s, e, n = bbox
    rows = con.execute(f"SELECT * FROM places WHERE lon BETWEEN ? AND ? AND lat BETWEEN ? AND ? AND type_label IN "
                       f"({','.join('?' * len(labels))}) ORDER BY id", (w, e, s, n, *labels)).fetchall()
    states = _states(con)
    return [_place_record(con, r, states) for r in rows]


def place_by_osm(con, osm: str) -> dict | None:
    r = con.execute("SELECT * FROM places WHERE osm = ?", (osm,)).fetchone()
    return _place_record(con, r) if r else None


def _place_record(con, r: sqlite3.Row, states=None) -> dict:
    return {"kind": "place", "osm": r["osm"], "name": r["name"], "type_label": r["type_label"],
            "bbox": [r["minlon"], r["minlat"], r["maxlon"], r["maxlat"]], "center": [r["lon"], r["lat"]],
            "state": _state_in(states or _states(con), r["lon"], r["lat"])}


def _fts_query(text: str, any_word: bool = False) -> str | None:
    """Every word (any_word: at least one), each quoted, so the text is only ever data."""
    tokens = re.findall(r"\w+", text[:MAX_QUERY_CHARS])
    if not tokens:
        return None
    quoted = ['"' + t.replace('"', '""') + '"' for t in tokens]
    quoted[-1] += "*"  # the last word may still be being typed
    return (" OR " if any_word else " ").join(quoted)


ABBREVIATIONS = {"np": "National Park", "nf": "National Forest", "nm": "National Monument",
                 "nra": "National Recreation Area", "sp": "State Park", "w": "Wilderness", "wa": "Wilderness"}


# words names are written both ways: "Mt" is kept in many ("Mt. Sanitas Trail"), so each finds the other
FORMS = {"mt": ("mt", "mount"), "mount": ("mount", "mt"), "mtn": ("mtn", "mountain"), "mountain": ("mountain", "mtn")}


def _forms(w: str) -> tuple[str, ...]:
    return FORMS.get(w, (w,))


def expand_abbreviations(text: str) -> str:
    """"Zion NP" -> "Zion National Park": whole words only, any case; the first word is never expanded."""
    words = text.split()
    return " ".join(w if i == 0 else ABBREVIATIONS.get(w.lower(), w) for i, w in enumerate(words))


GROUP_TOUCH_DEG = 0.001  # about 100 m: areas this close count as touching
MAX_GROUP = 6


def name_group(con, text: str, max_km2: float = 5000.0) -> dict | None:
    """A short name several touching areas share ("Zion": the park and the Zion Wilderness), as one group:
    {"name", "areas"} with the best-ranked area first. None for a full area name, or when fewer than two
    touching areas share it, or when together they're too big to open at once."""
    want = expand_abbreviations(text.strip())
    if not want:
        return None
    hits = [a for a in search(con, want, limit=50) if a["kind"] == "area"]
    if any(a["name"].lower() == want.lower() for a in hits):
        return None
    prefix = want.lower() + " "
    named = [a for a in hits if a["name"].lower().startswith(prefix)]
    if len(named) < 2:
        return None
    best, d = named[0], GROUP_TOUCH_DEG
    w, s, e, n = best["bbox"]
    # an outline is read only when its box touches the best one's: most areas sharing a word are far apart
    boxed = [a for a in named[1:] if a["bbox"][0] <= e + d and a["bbox"][2] >= w - d
             and a["bbox"][1] <= n + d and a["bbox"][3] >= s - d]
    if not boxed:
        return None
    near = area_shape(con, best["osm"]).buffer(d)
    group = [best] + [a for a in boxed if near.intersects(area_shape(con, a["osm"]))][:MAX_GROUP - 1]
    if len(group) < 2 or sum(a["area_km2"] for a in group) > max_km2:
        return None
    return {"name": group_name(want, group), "areas": group}


def group_name(short: str, group: list[dict]) -> str:
    parks = [a for a in group if a.get("park")]
    wild = [a for a in group if "Wilderness" in (a["type_label"] or "") or "Wilderness" in a["name"]]
    title = " ".join(w[:1].upper() + w[1:] for w in short.split())
    if len(parks) == 1 and len(parks) + len(wild) == len(group):
        return f"{title} (park and nearby wilderness)"
    return f"{title} (nearby areas)"


def search(con, text: str, limit: int = 10) -> list[dict]:
    """US areas and places whose names match every word of `text`: parks and other protected areas first (parks
    first, then exact names, then larger), then places (exact names first). Typing "Zion" is asking for the park,
    not one of the dozens of towns and churches named Zion, so areas are looked up on their own and never crowded
    out by place matches. Results outside every US state are left out (they can't be opened)."""
    return _search(con, text, limit, any_word=False)


# words that name a kind of place, so "alum cave bluffs" counts "bluffs" for Alum Cave, a cliff
KIND_WORDS = {"Cliff": ("cliff", "bluff", "ledge"), "Peak": ("peak", "mount", "mountain", "summit"),
              "Viewpoint": ("viewpoint", "overlook", "view", "vista", "lookout"), "Arch": ("arch",),
              "Saddle": ("saddle", "gap", "pass"), "Valley": ("valley", "hollow"), "Trail": ("trail", "path")}
WHERE_AREAS = 200  # a word in more area names than this doesn't say where a place is


def _words(text: str) -> list[str]:
    return re.findall(r"\w+", expand_abbreviations(text[:MAX_QUERY_CHARS]).lower())


def _one(w: str) -> str:
    return w[:-1] if len(w) > 3 and w.endswith("s") and not w.endswith("ss") else w


def _same(w: str, name_word: str) -> bool:
    """A typed word matches a name word: as its start ("lone pe"), or the same but for a plural ("caves")."""
    return any(name_word.startswith(f) or _one(f) == _one(name_word) for f in _forms(w))


def search_with_close(con, text: str, limit: int = 10) -> tuple[list[dict], bool]:
    """search(), or when nothing matches every word, the closest names. (results, close): close is True when the
    results are only close. A word that is in no name is read as the nearest word that is (one letter off:
    "allum" is "alum"). Then a name comes close when all words but one are in it, or name its kind ("bluffs" for a
    cliff) or where it is (its state, or a park or wilderness it is in: "alum cave bluffs smoky mountains").
    Most words first, then most words in the name itself, then fewest words left over."""
    found = _search(con, text, limit, any_word=False)
    if found:
        return found, False
    words = _words(text)
    fixed = _corrected(con, words)
    if fixed != words:
        found = _search(con, " ".join(fixed), limit, any_word=False)
        if found:
            return found, True
    if len(fixed) < 2:
        return [], False
    words = fixed
    asked = " ".join(dict.fromkeys(words + [_one(w) for w in words]))  # "caves" also looks up "cave"

    def score(r, where=()) -> tuple[int, int, int]:
        name = re.findall(r"\w+", r["name"].lower())
        kind = KIND_WORDS.get(r["type_label"], ()) + tuple(re.findall(r"\w+", (r["type_label"] or "").lower()))
        place = re.findall(r"\w+", (r["state"] or "").lower()) + list(where)
        in_name = sum(1 for w in words if any(_same(w, n) for n in name))
        other = sum(1 for w in words if not any(_same(w, n) for n in name)
                    and any(_same(w, k) for k in (*kind, *place)))
        return in_name + other, in_name, len(name) - in_name

    pool = _search(con, asked, None, any_word=True)
    where = _where_words(con, pool, words)
    scored = [(score(r, where.get(i, ())), r) for i, r in enumerate(pool)]
    close = [(s, r) for s, r in scored if s[1] >= 1 and s[0] >= len(words) - 1]
    close.sort(key=lambda x: (-x[0][0], -x[0][1], x[0][2]))  # stable: the usual order among equals
    if not close or close[0][0][0] < len(words):  # a word still matches nothing: was it typed for another?
        found = _respelled(con, words, limit)
        if found:
            return found, True
    return _close_order(close)[:limit], bool(close)


def _where_words(con, recs: list[dict], words: list[str]) -> dict[int, list[str]]:
    """For each record (by position), the words of the areas it lies in that name one of `words` ("zion" for The
    Narrows in Zion National Park). In a few statements however many records: the areas named by a word, their
    boxes, then the outlines of only those boxes holding a record. A word in more than WHERE_AREAS area names
    ("national") doesn't say where."""
    index, ids = _area_words(con), set()
    for w in set(words) | {_one(w) for w in words}:
        hit = index.get(w, set())
        if len(hit) <= WHERE_AREAS:
            ids |= hit
    if not ids or not recs:
        return {}
    ids = sorted(ids)
    boxes = con.execute(f"SELECT id, minlon, maxlon, minlat, maxlat FROM areas_rt WHERE id IN "
                        f"({','.join('?' * len(ids))})", ids).fetchall()
    pts = [r["center"] for r in recs]
    inside = {b["id"]: [i for i, (x, y) in enumerate(pts) if b["minlon"] <= x <= b["maxlon"] and b["minlat"] <= y <= b["maxlat"]]
              for b in boxes}
    inside = {a: i for a, i in inside.items() if i}
    out: dict[int, list[str]] = {}
    for a, r in _rows_by_id(con, "areas", sorted(inside)).items():
        held = shapely.covers(wkb.loads(r["wkb"]), shapely.points([pts[i] for i in inside[a]]))
        for i, yes in zip(inside[a], held):
            if yes:
                out.setdefault(i, []).extend(_tokens(r["name"] or ""))
    return out


RESPELL_TRIES = 6  # full searches tried with one word respelled


def _respelled(con, words: list[str], limit: int) -> list[dict]:
    """Names matching every word once one word is read as a commoner word one letter away ("angles landing" is
    "angels landing"): the first respelling that finds any, trying each word's three most used near words."""
    con.execute("CREATE VIRTUAL TABLE IF NOT EXISTS temp.names_vocab USING fts5vocab(main, names, row)")
    tries = 0
    for i, w in enumerate(words):
        if len(w) < 4 or not w.isalpha():
            continue
        near = sorted(_edits(w) - {w, _one(w), w + "s"})
        for alt in con.execute(f"SELECT term FROM temp.names_vocab WHERE term IN ({','.join('?' * len(near))}) "
                               "ORDER BY doc DESC, term LIMIT 3", near).fetchall():
            found = _search(con, " ".join(words[:i] + [alt["term"]] + words[i + 1:]), limit, any_word=False)
            tries += 1
            if found:
                return found
            if tries >= RESPELL_TRIES:
                return []
    return []


def _known(con, word: str, prefix: bool) -> bool:
    if prefix:
        return con.execute("SELECT 1 FROM temp.names_vocab WHERE term >= ? AND term < ? LIMIT 1",
                           (word, word + "\U0010ffff")).fetchone() is not None
    return con.execute("SELECT 1 FROM temp.names_vocab WHERE term = ?", (word,)).fetchone() is not None


def _edits(word: str) -> set[str]:
    letters = "abcdefghijklmnopqrstuvwxyz"
    parts = [(word[:i], word[i:]) for i in range(len(word) + 1)]
    return ({a + b[1:] for a, b in parts if b} | {a + b[1] + b[0] + b[2:] for a, b in parts if len(b) > 1}
            | {a + c + b[1:] for a, b in parts if b for c in letters} | {a + c + b for a, b in parts for c in letters})


def _corrected(con, words: list[str]) -> list[str]:
    """Each word of three letters or more that is in no name, as the most used name word one letter away (a
    letter missing, extra, wrong, or two swapped); kept as typed when there is none."""
    con.execute("CREATE VIRTUAL TABLE IF NOT EXISTS temp.names_vocab USING fts5vocab(main, names, row)")
    out = []
    for i, w in enumerate(words):
        if len(w) < 3 or not w.isalpha() or _known(con, w, prefix=i == len(words) - 1):
            out.append(w)
            continue
        near = sorted(_edits(w) - {w})
        best = con.execute(f"SELECT term FROM temp.names_vocab WHERE term IN ({','.join('?' * len(near))}) "
                           "ORDER BY doc DESC, term LIMIT 1", near).fetchone()
        out.append(best["term"] if best else w)
    return out


def _search(con, text: str, limit: int | None, any_word: bool) -> list[dict]:
    text = expand_abbreviations(text[:MAX_QUERY_CHARS])
    query = _fts_query(text, any_word)
    if query is None:
        return []
    want = " ".join(re.findall(r"\w+", text[:MAX_QUERY_CHARS])).lower()
    words = _tokens(text)
    # areas are matched in memory; the name index is asked for places only. Close names (any_word) look at fewer
    # areas, the ones matching most words: "park" alone matches thousands
    refs = [f"a:{i}" for i in _area_hits(con, words, any_word)]
    refs += _place_refs(con, words, any_word)
    # a few statements in all, never one per name: each sqlite call can wait behind a planning thread
    rows = {"a": _rows_by_id(con, "areas", [int(r[2:]) for r in refs if r[0] == "a"]),
            "p": _rows_by_id(con, "places", [int(r[2:]) for r in refs if r[0] == "p"])}
    found = [(ref[0], rows[ref[0]][int(ref[2:])]) for ref in refs if int(ref[2:]) in rows[ref[0]]]
    exact = lambda name: " ".join(re.findall(r"\w+", name)).lower() == want  # noqa: E731

    def order(item):
        kind, r = item
        return _result_order(kind, park=kind == "a" and _area_kind(json.loads(r["tags"]))[1], exact=exact(r["name"]),
                             km2=r["area_km2"] if kind == "a" else 0.0, name=r["name"],
                             label=None if kind == "a" else r["type_label"])

    # each shape step is one call over every name, too, for the same reason
    found.sort(key=order)  # stable: the index's own order among equals
    areas = [r for kind, r in found if kind == "a"]
    geoms = shapely.from_wkb([r["wkb"] for r in areas])
    inside = shapely.get_coordinates(shapely.point_on_surface(geoms)) if areas else []
    bounds = shapely.bounds(geoms) if areas else []
    centers = shapely.get_coordinates(shapely.centroid(geoms)) if areas else []
    places = [r for kind, r in found if kind == "p"]
    states = _states_of(_states(con), [float(x) for x, _ in inside] + [r["lon"] for r in places],
                        [float(y) for _, y in inside] + [r["lat"] for r in places])
    recs = []
    for i, r in enumerate(areas):
        label, park, _ = _area_kind(json.loads(r["tags"]))
        recs.append({"kind": "area", "osm": r["osm"], "name": r["name"], "type_label": label, "park": park,
                     "area_km2": r["area_km2"], "bbox": [float(v) for v in bounds[i]],
                     "center": [round(float(c), 7) for c in centers[i]], "state": states[i]})
    for i, r in enumerate(places):
        recs.append({"kind": "place", "osm": r["osm"], "name": r["name"], "type_label": r["type_label"],
                     "bbox": [r["minlon"], r["minlat"], r["maxlon"], r["maxlat"]], "center": [r["lon"], r["lat"]],
                     "state": states[len(areas) + i]})
    by_row = {id(r): rec for r, rec in zip(areas + places, recs)}
    out, seen = [], set()
    for _, r in found:
        rec = by_row[id(r)]
        if rec["state"] is None:
            continue  # outside the US (the extract reaches a little over the borders)
        key = (rec["kind"], rec["name"].lower(), rec["type_label"], rec["state"]) if rec["kind"] == "place" else rec["osm"]
        if key in seen:
            continue  # a trail split into many ways is one result
        seen.add(key)
        out.append(rec)
        if limit is not None and len(out) == limit:
            break
    return out


RANK_MAX_DOCS = 5000  # a word in more names than this isn't ranked: ranking scores every name that has it first
_AREA_WORDS: dict[tuple, dict] = {}  # index file -> {word: area ids}


def _tokens(text: str) -> list[str]:
    """Words the way the name index splits them: lower case, accents dropped ("Haleakalā" is "haleakala")."""
    import unicodedata

    plain = "".join(c for c in unicodedata.normalize("NFKD", text[:MAX_QUERY_CHARS]) if not unicodedata.combining(c))
    return re.findall(r"\w+", plain.lower())


def _area_words(con) -> dict:
    """Every area name's words (states left out, as from the name index), read once per index file."""
    def build():
        out = {}
        for r in con.execute("SELECT id, name FROM areas WHERE is_state = 0").fetchall():
            for w in set(_tokens(r["name"] or "")):
                out.setdefault(w, set()).add(r["id"])
        return out
    return _cached(_AREA_WORDS, _index_key(con), build)


def _area_hits(con, words: list[str], any_word: bool) -> list[int]:
    """Area ids whose names have every word (any_word: the CLOSE_CANDIDATES with the most), the last word as the
    start of a word, as the name index matches them."""
    if not words:
        return []
    index = _area_words(con)
    sets = [set().union(*(index.get(f, set()) for f in _forms(w))) for w in words[:-1]]
    last = _forms(words[-1])
    sets.append(set().union(*(ids for w, ids in index.items() if w.startswith(last))))
    if not any_word:
        return sorted(set.intersection(*sets))[:AREA_CANDIDATES]
    count: dict[int, int] = {}
    for ids in sets:
        for i in ids:
            count[i] = count.get(i, 0) + 1
    return sorted(count, key=lambda i: (-count[i], i))[:CLOSE_CANDIDATES]


def _docs(con, word: str, prefix: bool) -> int:
    con.execute("CREATE VIRTUAL TABLE IF NOT EXISTS temp.names_vocab USING fts5vocab(main, names, row)")
    if prefix:
        row = con.execute("SELECT sum(doc) FROM temp.names_vocab WHERE term >= ? AND term < ?",
                          (word, word + "\U0010ffff")).fetchone()
    else:
        row = con.execute("SELECT doc FROM temp.names_vocab WHERE term = ?", (word,)).fetchone()
    return (row[0] or 0) if row else 0


def _place_refs(con, words: list[str], any_word: bool) -> list[str]:
    """The name index query for places: ranked when its words are in few names. Close names (any_word) are looked
    up by their less common words ("alum", not "mountains"), or the three rarest when every word is common."""
    if not words:
        return []
    last = len(words) - 1

    def term(i: int) -> str:  # each form quoted, so the text is only ever data; the last word may be a start
        forms = ['"' + f.replace('"', '""') + '"' + ("*" if i == last else "") for f in _forms(words[i])]
        return forms[0] if len(forms) == 1 else "(" + " OR ".join(forms) + ")"

    if any_word:  # each word on its own, so a rare one's names aren't crowded out by a commoner one's
        docs = {i: sum(_docs(con, f, prefix=i == last) for f in _forms(w)) for i, w in enumerate(words)}
        seen = list({w: i for i, w in reversed(list(enumerate(words)))}.values())  # one index per word
        rare = sorted((i for i in seen if 0 < docs[i] <= RANK_MAX_DOCS), key=lambda i: docs[i])[:3]
        use = rare or sorted((i for i in seen if docs[i]), key=lambda i: docs[i])[:3]
        queries = [(term(i), bool(rare)) for i in use]
    else:  # ranked when few names have every word, however common each word is ("bear creek trail")
        query = " AND ".join(term(i) for i in range(len(words)))
        many = con.execute("SELECT count(*) FROM (SELECT 1 FROM names WHERE names MATCH ? LIMIT ?)",
                           (query, RANK_MAX_DOCS + 1)).fetchone()[0]
        queries = [(query, many <= RANK_MAX_DOCS)]
    refs = []
    for query, ranked in queries:
        refs += [r["ref"] for r in con.execute("SELECT ref FROM names WHERE names MATCH ? AND ref LIKE 'p:%'"
                                               + (" ORDER BY rank" if ranked else "") + " LIMIT ?",
                                               (query, PLACE_CANDIDATES))]
    return list(dict.fromkeys(refs))


def _result_order(kind: str, park: bool, exact: bool, km2: float, name: str, label: str | None) -> tuple:
    """Parks first, then a trail, peak or other feature with exactly the name typed ("alum cave" is the cliff, not
    Alum Cave Hollow Nature Preserve), then other areas, larger first, then other places (exact names first: a town
    named "Zion" comes after the park and its wilderness)."""
    feature = kind == "p" and exact and label != "Place"
    tier = 0 if park else 1 if feature else 2 if kind == "a" else 3
    return (tier, not exact, -km2, name)


def _close_order(scored: list) -> list[dict]:
    """Close names, most words matched first, then most in the name; among those tied, the ones within NEAR_BEST_DEG
    of the best match first ("alum cave bluffs": Alum Cave Trail, beside Alum Cave, before Alum Bluff in Oklahoma),
    then fewest words left over."""
    if not scored:
        return []
    ranked = sorted(scored, key=lambda x: (-x[0][0], -x[0][1], x[0][2]))  # stable: the usual order among equals
    bx, by = ranked[0][1]["center"]
    far = lambda r: abs(r["center"][0] - bx) > NEAR_BEST_DEG or abs(r["center"][1] - by) > NEAR_BEST_DEG  # noqa: E731
    return [r for _, r in sorted(ranked, key=lambda x: (-x[0][0], -x[0][1], far(x[1]), x[0][2]))]


NEAR_BEST_DEG = 0.2  # about 20 km


def _rows_by_id(con, table: str, ids: list[int]) -> dict:
    out = {}
    for i in range(0, len(ids), 500):
        chunk = ids[i:i + 500]
        out |= {r["id"]: r for r in con.execute(f"SELECT * FROM {table} WHERE id IN ({','.join('?' * len(chunk))})",
                                                chunk)}
    return out


def _way_element(r: sqlite3.Row) -> dict:
    flat = _unpack(r["coords"])
    geometry = [{"lat": flat[i + 1] / SCALE, "lon": flat[i] / SCALE} for i in range(0, len(flat), 2)]
    lats, lons = [g["lat"] for g in geometry], [g["lon"] for g in geometry]
    return {"type": "way", "id": r["oid"], "tags": json.loads(r["tags"]), "nodes": _unpack(r["nodes"]),
            "geometry": geometry, "bounds": {"minlat": min(lats), "minlon": min(lons), "maxlat": max(lats), "maxlon": max(lons)},
            "timestamp": r["ts"], "version": r["ver"]}


def _boundary_element(r: sqlite3.Row) -> dict:
    geom = wkb.loads(r["wkb"])
    w, s, e, n = geom.bounds
    otype, oid = r["osm"].split("/")
    rings = [list(p.exterior.coords) for p in getattr(geom, "geoms", [geom])]
    el = {"type": otype, "id": int(oid), "tags": json.loads(r["tags"]), "timestamp": r["ts"], "version": r["ver"],
          "bounds": {"minlat": s, "minlon": w, "maxlat": n, "maxlon": e}}
    as_geom = lambda ring: [{"lat": lat, "lon": lon} for lon, lat in ring]  # noqa: E731
    if otype == "way":
        el["geometry"] = as_geom(rings[0])
    else:
        el["members"] = [{"type": "way", "role": "outer", "geometry": as_geom(ring)} for ring in rings]
    return el


def cut(con, bbox: tuple, extract_date: str) -> dict:
    """Every indexed element touching bbox (west, south, east, north), in the raw shape ingest.fetch caches."""
    w, s, e, n = bbox
    elements = []
    q = ("SELECT x.* FROM {t} x JOIN {t}_rt r ON x.id = r.id "
         "WHERE r.maxlon >= ? AND r.minlon <= ? AND r.maxlat >= ? AND r.minlat <= ?{extra} ORDER BY x.id")
    for r in con.execute(q.format(t="elements", extra=""), (w, e, s, n)):
        if r["otype"] == "way":
            elements.append(_way_element(r))
        else:
            elements.append({"type": "node", "id": r["oid"], "lat": r["lat"], "lon": r["lon"], "tags": json.loads(r["tags"]),
                             "timestamp": r["ts"], "version": r["ver"]})
    area_box = box(w, s, e, n)
    for r in con.execute(q.format(t="areas", extra=" AND x.is_state = 0"), (w, e, s, n)):
        if wkb.loads(r["wkb"]).intersects(area_box):
            elements.append(_boundary_element(r))
    meta = index_meta(con)
    return {
        "retrieved_at": f"{extract_date}T00:00:00Z",
        "source": SOURCE,
        "endpoint": meta["source_url"],
        "attribution": OSM_ATTRIBUTION,
        "osm_base": extract_date,
        "bbox": {"south": s, "west": w, "north": n, "east": e},
        "query": f"local index (extract {extract_date}), bbox {w},{s},{e},{n}",
        "response": {"elements": elements},
    }
