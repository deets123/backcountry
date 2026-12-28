"""A searched place as the trip's destination: where it is comes from the local US index, never from the phone.

Three kinds, by the index's label:
  trail  a named trail (way): reached by walking some of it;
  point  a peak, viewpoint, saddle, arch, cliff or valley: reached at the trail node nearest to it. If that node
         is farther than NEAR_M, the trip says so; no line is drawn past the mapped trail;
  place  a named place (a meadow, a basin): reached by passing within NEAR_M of it, or inside its box.
"""

import math
import re
import threading
from dataclasses import dataclass, field

import networkx as nx
from pyproj import Transformer
from shapely.geometry import Point, box

from backcountry import osm_index

NEAR_M = 400.0  # a quarter mile
M_PER_MI = 1609.344
_REF = re.compile(r"^(node|way|relation)/\d{1,12}$")


def check_ref(value) -> str:
    from backcountry.planning import RequestError

    if not isinstance(value, str) or not _REF.match(value):
        raise RequestError("destination", "That isn't a place from the search.")
    return value


@dataclass
class Destination:
    ref: str
    name: str
    kind: str  # "trail", "point" or "place"
    node: int | None  # the trail node the trip goes to (None: not on this trail network)
    center: tuple[float, float]  # lon, lat from the index
    bbox: tuple[float, float, float, float]
    offset_m: float  # straight line from the place to `node`
    note: str | None = None
    trail_name: str | None = None
    center_utm: tuple[float, float] | None = None
    bbox_utm: tuple[float, float, float, float] | None = None
    graph: object = field(default=None, repr=False, compare=False)  # the graph it was resolved on (with_stop's)
    spots: list = field(default_factory=list, repr=False, compare=False)  # a trail's named places (feeds)

    def summary(self) -> dict:
        return {"name": self.name, "kind": self.kind, "center": list(self.center), "note": self.note,
                "offset_m": round(self.offset_m, 1)}


def _trail_nodes(tg, name: str | None = None):
    """Nodes on a trail (not a road), or on the trail with this name."""
    out = set()
    for u, v, d in tg.graph.edges(data=True):
        if name is not None:
            if (d["name"] or "").lower() == name.lower():
                out |= {u, v}
        elif not d["is_road"]:
            out |= {u, v}
    return out


MAX_STOPS = 2  # split copies kept per area graph (each copies the graph's edge records; geometry is shared)
_STOPS_LOCK = threading.Lock()  # tg.stops is shared by request threads, plan jobs and the feed worker


def _stop_vertex(tg, x: float, y: float):
    """(edge, vertex index, distance) of the trail vertex nearest (x, y) that lies inside an edge, within NEAR_M;
    None when there is none, or a junction or trail end is at least as near."""
    G, pt = tg.graph, Point(x, y)
    best = None
    for u, v, k, d in G.edges(keys=True, data=True):
        if d["is_road"]:
            continue
        minx, miny, maxx, maxy = d["geom_utm"].bounds
        if not (minx - NEAR_M <= x <= maxx + NEAR_M and miny - NEAR_M <= y <= maxy + NEAR_M):
            continue
        coords = list(d["geom_utm"].coords)
        for i in range(1, len(coords) - 1):
            dist = math.hypot(coords[i][0] - x, coords[i][1] - y)
            if dist <= NEAR_M and (best is None or dist < best[2]):
                best = ((u, v, k), i, dist)
    if best is None:
        return None
    nearest_node = min(math.hypot(G.nodes[n]["x"] - x, G.nodes[n]["y"] - y) for n in _trail_nodes(tg))
    return best if best[2] < nearest_node else None


def with_stop(tg, con, ref: str):
    """The area's graph with the trail split at a searched point (a cliff, a viewpoint) that lies inside a trail
    edge, so a trip can turn around at the place itself rather than at the nearest junction. The split is at one of
    the way's own OSM vertices: both halves keep the way's source, and no point is added or moved (CLAUDE.md rule 1).
    The area's own graph is never changed. Anything else (a trail, a place, a point at a junction): `tg` itself."""
    with _STOPS_LOCK:
        if ref in tg.stops:
            tg.stops[ref] = tg.stops.pop(ref)  # most recently used last
            return tg.stops[ref]
    place = osm_index.place_by_osm(con, check_ref(ref))
    if place is None or place["type_label"] == "Place":
        return tg
    spots = []
    if place["type_label"] == "Trail":  # split at each named place on it (Arch Rock on the Alum Cave Trail)
        spots = trail_spots(tg, con, resolve(con, tg, ref))
        hits = [h for h in (_stop_vertex(tg, *_utm(tg, s["center"])) for s in spots) if h is not None]
    else:
        hit = _stop_vertex(tg, *_utm(tg, place["center"]))
        hits = [hit] if hit is not None else []
    if not hits:
        return tg  # only real splits are kept: other refs can't push one out
    out = _split_all(tg, [h[:2] for h in hits])  # outside the lock: it copies the graph
    # the copy answers for its own places at once: every start of a feed to them plans on it
    out.stops.update({r: out for r in [ref] + [s["ref"] for s in spots]})
    with _STOPS_LOCK:
        if ref in tg.stops:  # another thread built it meanwhile
            return tg.stops[ref]
        while len(tg.stops) >= MAX_STOPS:
            tg.stops.pop(next(iter(tg.stops)))
        tg.stops[ref] = out
    return out


_TO_UTM = threading.local()  # per thread: a pyproj transformer isn't safe to share between threads


def _utm(tg, center) -> tuple[float, float]:
    """lon, lat to the graph's projected meters; one transformer per CRS and thread (building one takes ms)."""
    cache = _TO_UTM.__dict__.setdefault("by_crs", {})
    t = cache.get(tg.crs)
    if t is None:
        t = cache[tg.crs] = Transformer.from_crs("EPSG:4326", tg.crs, always_xy=True)
    return t.transform(*center)


def _split_all(tg, cuts):
    """A copy of `tg` with each (edge, i) cut in two at the edge's i-th vertex (an OSM node of the way). Cuts are
    found on `tg`, so after one cut the next is looked up by its OSM node in the edge's halves."""
    from dataclasses import replace

    G = tg.graph.copy()
    for (u, v, k), i in cuts:
        node = tg.graph.edges[u, v, k]["osm_nodes"][i]
        for a, b, key, d in list(G.edges(keys=True, data=True)):
            if d["way_id"] == tg.graph.edges[u, v, k]["way_id"] and node in d["osm_nodes"][1:-1]:
                _cut(G, (a, b, key), d["osm_nodes"].index(node))
                break
    return replace(tg, graph=G, stops={})


ON_TRAIL_M = 50.0  # a named place this close to a trail's line is on it
SPOT_LABELS = ("Cliff", "Viewpoint", "Arch", "Peak", "Saddle", "Valley")
MAX_SPOTS = 5


def trail_spots(tg, con, dest) -> list[dict]:
    """The named places (a cliff, a viewpoint, an arch) within ON_TRAIL_M of a picked trail's own line, from the
    index: places to turn around at short of the trail's first junction. At most MAX_SPOTS, one per name."""
    if dest.kind != "trail" or not dest.trail_name:
        return []
    lines = [d for _, _, d in tg.graph.edges(data=True) if (d["name"] or "").lower() == dest.trail_name.lower()]
    if not lines:
        return []
    from shapely.ops import unary_union

    utm = unary_union([d["geom_utm"] for d in lines])
    w, s, e, n = unary_union([d["geom_wgs84"] for d in lines]).bounds
    pad = 0.001  # about 100 m
    out, names = [], set()
    for p in osm_index.places_in(con, (w - pad, s - pad, e + pad, n + pad), SPOT_LABELS):
        if p["name"].lower() in names or utm.distance(Point(*_utm(tg, p["center"]))) > ON_TRAIL_M:
            continue
        names.add(p["name"].lower())
        out.append({"ref": p["osm"], "name": p["name"], "type_label": p["type_label"], "center": p["center"]})
    return out[:MAX_SPOTS]


def with_route_nodes(tg, nodes, keys):
    """A copy of `tg` split at each saved route node that is now inside an edge of the way the route walked there
    (a turnaround at a place inside a trail), so the saved trip can be followed on newer data even when the place's
    search record changed. `tg` itself when no node needs it."""
    from dataclasses import replace

    G, ways = tg.graph, {int(str(k).split(":")[0]) for k in keys if str(k).split(":")[0].isdigit()}
    missing = [n for n in dict.fromkeys(nodes) if n not in G]
    if not missing:
        return tg
    G = G.copy()
    for n in missing:
        for u, v, k, d in list(G.edges(keys=True, data=True)):
            if d["way_id"] in ways and n in d["osm_nodes"][1:-1]:
                _cut(G, (u, v, k), d["osm_nodes"].index(n))
                break
    return replace(tg, graph=G, stops={})


def _cut(G, edge, i: int) -> None:
    """Cut `edge` of G in two at its i-th vertex, in place."""
    from shapely.geometry import LineString

    u, v, k = edge
    d = G.edges[u, v, k]
    G.remove_edge(u, v, k)
    nodes, utm, wgs = d["osm_nodes"], list(d["geom_utm"].coords), list(d["geom_wgs84"].coords)
    mid = nodes[i]
    for part, sl in ((1, slice(0, i + 1)), (2, slice(i, None))):
        geom_utm = LineString(utm[sl])
        G.add_edge(nodes[sl][0], nodes[sl][-1], key=f"{k}.{part}",
                   **(d | {"osm_nodes": nodes[sl], "geom_utm": geom_utm, "geom_wgs84": LineString(wgs[sl]),
                           "length_m": geom_utm.length}))
    G.nodes[mid].update(lon=wgs[i][0], lat=wgs[i][1], x=utm[i][0], y=utm[i][1], other_highway_ways=[])


def resolve(con, tg, ref: str) -> Destination:
    """The destination a search result names, looked up again in the index (the phone's copy isn't trusted)."""
    from backcountry.planning import RequestError

    check_ref(ref)
    place = osm_index.place_by_osm(con, ref)
    if place is None:
        raise RequestError("destination", "That place isn't in the trail data.")
    label = place["type_label"]
    kind = "trail" if label == "Trail" else "place" if label == "Place" else "point"
    to_utm = Transformer.from_crs("EPSG:4326", tg.crs, always_xy=True)
    cx, cy = to_utm.transform(*place["center"])
    w, s, e, n = place["bbox"]
    (bw, bs), (be, bn) = to_utm.transform(w, s), to_utm.transform(e, n)
    G = tg.graph
    candidates = _trail_nodes(tg, place["name"] if kind == "trail" else None) or _trail_nodes(tg)
    node, offset = None, math.inf
    for v in candidates:
        dist = math.hypot(G.nodes[v]["x"] - cx, G.nodes[v]["y"] - cy)
        if dist < offset:
            node, offset = v, dist
    note = None
    if kind == "point" and offset > NEAR_M:
        note = (f"The nearest mapped trail point is {offset / M_PER_MI:.1f} mi from {place['name']}; "
                "no mapped trail reaches it.")
    return Destination(ref=ref, name=place["name"], kind=kind, node=node, center=tuple(place["center"]),
                       bbox=(w, s, e, n), offset_m=offset, note=note,
                       trail_name=place["name"] if kind == "trail" else None, center_utm=(cx, cy),
                       bbox_utm=(bw, bs, be, bn))


def reached(route, dest: Destination) -> bool:
    if dest.kind == "trail":
        return any((e["name"] or "").lower() == dest.trail_name.lower() for e in route.edges)
    if dest.kind == "point":
        return dest.node in route.nodes
    near = route.line_utm.distance(Point(*dest.center_utm)) <= NEAR_M
    bw, bs, be, bn = dest.bbox_utm
    return near or (be > bw and bn > bs and route.line_utm.intersects(box(bw, bs, be, bn)))


def reachable_from(tg, start: int, dest: Destination, no_roads: bool = False, exclude_keys=frozenset()) -> bool:
    """On the trails this trip may use (avoided trails and, with no_roads, roads left out)."""
    from backcountry.route import routing_graph

    R = routing_graph(tg, no_roads, exclude_keys=exclude_keys)
    return dest.node is not None and start in R and dest.node in nx.node_connected_component(R, start)


def spur_m(tg, node: int) -> float:
    """How far `node` is from the nearest junction that lies on a loop (0 if it does): a loop can only reach a
    spur's end by walking out and back this far."""
    G = nx.Graph(tg.graph)
    G.remove_edges_from(nx.selfloop_edges(G))
    core = set(nx.k_core(G, 2))
    if node in core:
        return 0.0
    if not core:
        return math.inf
    dist = nx.multi_source_dijkstra_path_length(tg.graph, core, weight="length_m")
    return dist.get(node, math.inf)


def trail_distances(tg, dest: Destination) -> dict[int, float]:
    """Shortest trail distance from the destination's node to every node (meters)."""
    if dest.node is None:
        return {}
    return nx.single_source_dijkstra_path_length(tg.graph, dest.node, weight="length_m")
