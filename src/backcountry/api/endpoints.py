"""HTTP endpoints. Each one serializes engine results; none computes geometry."""

import json
import re
import time
from contextlib import contextmanager
from datetime import datetime, timezone

from fastapi import APIRouter, Request
from fastapi.responses import Response

from backcountry import ingest
from backcountry import osm_index
from backcountry.api import beta
from backcountry.api.area_worker import Busy, NoIndex, Preparing
from backcountry.api.store import NotFound
from backcountry.chat.service import chat_turn, start_names, trail_names
from backcountry.destination import check_ref, trail_distances, with_stop
from backcountry.destination import resolve as resolve_destination
from backcountry.difficulty import rate_saved, segments_terrain
from backcountry.export import diff_markdown, edges_features
from backcountry.ingest import OSM_ATTRIBUTION
from backcountry.notices import assemble, payload_items, route_links
from backcountry.planning import GenerateRequest, RequestError, parse_range, plan_route, plan_trip, suggest_finishes
from backcountry.scoring import M_PER_MI
from backcountry.retrace import changes as trip_changes
from backcountry.retrace import retrace
from backcountry.region import load_region
from backcountry.route import resolve_point
from backcountry.serialize import build_gpx, day_gpx, run_payload
from backcountry.trailheads import find_candidates

router = APIRouter(prefix="/api")
_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _regions(request: Request):
    return request.app.state.regions


@router.get("/me")
def me(request: Request):
    """Who is signed in (beta mode: their Tailscale login and name); the app shows it in the menu."""
    login = beta.user_of(request)
    name = beta.decode_value(request.headers.get("tailscale-user-name")) if login else None
    return {"beta": bool(request.app.state.settings.beta), "login": login, "name": name}


@router.get("/regions")
def regions(request: Request):
    user, recent = beta.user_of(request), request.app.state.recent
    only = None if user is None or recent is None or beta.is_owner(request.app.state.settings, user) else recent.ids(user)
    return {"regions": _regions(request).summaries(), "recent_areas": _regions(request).recent_areas(only=only)}


def _opened(request: Request, area_id: str) -> None:
    """Beta mode: remember who opened which area (their recent list; the owner's are kept on disk)."""
    if request.app.state.recent is not None:
        request.app.state.recent.record(beta.user_of(request), area_id)


class OldData(RuntimeError):
    """A saved trip's trail data (its cut) is gone and only newer data is on the server (HTTP 409)."""


AREA_AGAIN = "This trip's area is being set up again. Try again in a minute or two."


def _run_region(request: Request, run: dict, cut: str | None = None):
    """A saved trip's area. If its trail data was removed to make room (a friend's trip), it is queued to be set
    up again, fairly, and the answer says so (503) instead of failing."""
    try:
        return _regions(request).get(run["region"], cut)
    except NotFound:
        worker = request.app.state.areas
        if worker.evicted(run["region"]):
            worker.request(worker.spec_of(run["region"]), user=beta.limited(request))
            raise Preparing(AREA_AGAIN)
        if cut and (request.app.state.settings.areas / f"{run['region']}.yaml").exists():
            # set up again on the current index: the older trail data this trip was planned on is gone
            raise OldData(f"This trip was planned on trail data from {cut}, which is no longer on the server. "
                          "Update the trip to the newer trail data to keep using it here.")
        raise


@contextmanager
def _index_for(app, req_destination):
    """An index connection when a destination needs looking up, else None."""
    if req_destination is None:
        yield None
        return
    try:
        con = app.state.areas.index()
    except NoIndex as e:
        raise RequestError("destination", "Destinations need the trail index on this server.") from e
    try:
        yield con
    finally:
        con.close()


@router.get("/regions/{region_id}/trailheads")
def trailheads(region_id: str, request: Request, destination: str | None = None):
    """Trailheads; with `destination` (a search result's ref), each gets its trail distance to it, nearest first."""
    if destination is not None:
        check_ref(destination)
    loaded = _regions(request).get(region_id)
    _opened(request, region_id)  # picking an area (from the recent list too) is a visit
    out = [dict(t) for t in loaded.trailheads()]  # a copy: the list is kept with the loaded area
    if destination is not None:
        with _index_for(request.app, destination) as con:
            tg = with_stop(loaded.tg, con, destination)  # a place inside a trail is measured to itself
            dist = trail_distances(tg, resolve_destination(con, tg, destination))
        for t in out:
            d = dist.get(t["node"]) if t["in_graph"] else None
            t["to_destination_m"] = round(d, 1) if d is not None else None
        out.sort(key=lambda t: (t["to_destination_m"] is None, t["to_destination_m"] or 0.0))
    return {"region": region_id, "trailheads": out}


@router.get("/regions/{region_id}/finishes")
def finishes(region_id: str, request: Request, trailhead: str, total: str, destination: str | None = None):
    """Trailheads a one-way trip from `trailhead` can finish at within `total` miles (via `destination`)."""
    lo, hi = parse_range(total, "total")
    if destination is not None:
        check_ref(destination)
    loaded = _regions(request).get(region_id)
    try:
        start = resolve_point(loaded.tg, loaded.region, trailhead)["node"]
    except ValueError as e:
        raise RequestError("trailhead", str(e)) from e
    through, tg = None, loaded.tg
    if destination is not None:
        with _index_for(request.app, destination) as con:
            tg = with_stop(loaded.tg, con, destination)
            through = resolve_destination(con, tg, destination).node
    return {"finishes": suggest_finishes(tg, loaded.trailheads(), start, lo * M_PER_MI, hi * M_PER_MI,
                                         through=through, dem=loaded.dem)}


# --- search and areas ------------------------------------------------------------------------


_AREA_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,79}$")


@router.get("/search")
def search(request: Request, q: str = ""):
    """Hand-made regions first, then any US area or place in the local index."""
    text = q.strip()
    if not 1 <= len(text) <= 100:
        raise RequestError("q", "Type 1 to 100 characters to search.")
    store, worker = _regions(request), request.app.state.areas
    regions = [load_region(rid, store.settings.regions_dir) for rid in store.ids()]
    out = [{"kind": "region", "id": r.id, "name": r.name, "type_label": "Region", "state": None}
           for r in regions if text.lower() in r.name.lower()]
    try:
        con = worker.index()
    except NoIndex:
        return {"results": out, "index": False, "close": False}
    try:
        found, close = osm_index.search_with_close(con, text)
        group = osm_index.name_group(con, text)
    finally:
        con.close()
    if close and (out or group):  # a name that matches every word wins over names that only come close
        found, close = [], False
    curated = [re.compile(r.boundary_name_regex, re.I) for r in regions if r.boundary_name_regex]
    if group and not any(c.search(a["name"]) for c in curated for a in group["areas"]):
        g = group["areas"]
        bbox = [min(a["bbox"][0] for a in g), min(a["bbox"][1] for a in g), max(a["bbox"][2] for a in g),
                max(a["bbox"][3] for a in g)]
        out.append({"kind": "group", "refs": [a["osm"] for a in g], "name": group["name"], "type_label": "Areas",
                    "state": g[0]["state"], "bbox": bbox, "center": g[0]["center"]})
    for f in found:
        if f["kind"] == "area" and any(c.search(f["name"]) for c in curated):
            continue  # a hand-made region covers it (with its curated trailheads)
        out.append({"kind": f["kind"], "ref": f["osm"], "name": f["name"], "type_label": f["type_label"],
                    "state": f["state"], "bbox": f["bbox"], "center": f["center"]})
    return {"results": out, "index": True, "close": close}


@router.post("/areas")
def open_area(request: Request, body: dict):
    """Start preparing an area (or find it ready). Returns its id and status; poll /areas/{id}/status."""
    worker = request.app.state.areas
    try:
        spec = worker.spec_for(body)
    except ValueError as e:
        raise RequestError("area", str(e)) from e
    st = worker.request(spec, user=beta.limited(request))
    _opened(request, st["area_id"])
    return {k: st[k] for k in ("area_id", "name", "status", "message", "bbox")}


@router.get("/areas/{area_id}/status")
def area_status(area_id: str, request: Request):
    if not _AREA_ID.match(area_id):
        raise RequestError("area_id", "Not an area id.")
    return request.app.state.areas.status_of(area_id)


# --- trails and features ------------------------------------------------------------


def _trails_doc(loaded) -> dict:
    return {"type": "FeatureCollection", "attribution": OSM_ATTRIBUTION,
            "features": edges_features(loaded.tg, loaded.node_component)}


@router.get("/regions/{region_id}/trails")
def trails(region_id: str, request: Request):
    loaded = _regions(request).get(region_id)
    return Response(loaded.trails_json(_trails_doc), media_type="application/json")  # encoded once per loaded area


def _parse_bbox(text: str) -> tuple[float, float, float, float]:
    try:
        w, s, e, n = (float(x) for x in text.split(","))
        if not (w < e and s < n):
            raise ValueError
    except (ValueError, AttributeError):
        raise RequestError("bbox", "bbox must be west,south,east,north in degrees")
    return w, s, e, n


@router.get("/regions/{region_id}/features")
def features(region_id: str, request: Request, bbox: str):
    loaded = _regions(request).get(region_id)
    w, s, e, n = _parse_bbox(bbox)

    def inside(lat, lon):
        return s <= lat <= n and w <= lon <= e

    lists = loaded.lists()
    water = lists["water"]
    return {
        "camp_sites": [c for c in lists["camp_sites"] if inside(c["lat"], c["lon"])],
        "water_points": [p for p in water["points"] if inside(p["lat"], p["lon"])],
        "streams": [l for l in water["lines"] if any(inside(lat, lon) for lon, lat in l["coords"])],
    }


# --- generate and runs ---------------------------------------------------------------


def _record(run: dict) -> dict:
    return {"generated": run["generated_at"], "request": run["request"],
            "candidates": [c["record"] for c in run["candidates"]]}


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _still_allowed(app, user: str | None) -> None:
    """Removed from the beta while their plan ran: nothing is saved or returned for them."""
    allowlist = app.state.allowlist
    if user is not None and allowlist is not None and not allowlist.allowed(user):
        raise beta.Removed(beta.not_shared(user))


def _plan(app, region_id: str, req: GenerateRequest, on_snapshot=None, stop=None, user: str | None = None) -> dict:
    """Plan and save a run. `on_snapshot(run)` gets the first trips found (not saved) while the search goes on;
    `stop()` true (the phone gave up) ends the search at its next check: the clock jumps past the deadline."""
    loaded = app.state.regions.get(region_id)

    def snapshot(result):
        run = run_payload("partial", loaded.region, result, loaded.raw, loaded.tg, _now(), diff=None)
        on_snapshot(run | {"partial": True})

    search_kw = {"clock": (lambda: time.time() + (1e9 if stop() else 0.0))} if stop else {}
    with _index_for(app, req.destination) as con:
        result = plan_trip(loaded.region, loaded.raw, loaded.tg, req, dem=loaded.dem, raw_dir=app.state.settings.raw_dir,
                           on_snapshot=snapshot if on_snapshot else None, index=con,
                           feature_index=loaded.feature_index(app.state.settings.raw_dir), names=loaded.names(),
                           park=_park(app, loaded), **search_kw)
    if stop and stop():
        return {"run_id": "cancelled", "partial": True, "candidates": []}
    _still_allowed(app, user)
    runs = app.state.runs
    previous = runs.latest(region_id, req.trailhead, user, app.state.settings.owner) if runs else None
    run = run_payload(runs.new_id() if runs else "unsaved", loaded.region, result, loaded.raw, loaded.tg, _now(),
                      diff=None) | {"partial": False}
    if user is not None:
        run["owner"] = user
    if previous:
        run["diff"] = diff_markdown(_record(previous), _record(run))
    if runs:
        runs.save(run)
    return run


@router.post("/regions/{region_id}/generate")
def generate(region_id: str, request: Request, body: dict):
    req = GenerateRequest.from_dict(body)
    _regions(request)._region(region_id)  # a region that exists (404 otherwise), before anything is recorded
    _opened(request, region_id)
    with request.app.state.plans.slot(beta.limited(request)):
        return _plan(request.app, region_id, req, user=beta.user_of(request))


@router.post("/regions/{region_id}/plans")
def start_plan(region_id: str, request: Request, body: dict):
    """Start planning in the background (settings are checked first); poll /plans/{job_id}."""
    req = GenerateRequest.from_dict(body)
    _regions(request)._region(region_id)  # a region that exists (404 otherwise), before anything is recorded
    _opened(request, region_id)
    app, user = request.app, beta.user_of(request)
    return {"job_id": app.state.plans.start(lambda on_snapshot, stop: _plan(app, region_id, req, on_snapshot, stop, user),
                                            region=region_id, user=user, limited=beta.limited(request) is not None)}


@router.get("/plans/{job_id}")
def plan_status(job_id: str, request: Request):
    return request.app.state.plans.get(job_id, beta.user_of(request))


@router.delete("/plans/{job_id}")
def cancel_plan(job_id: str, request: Request):
    request.app.state.plans.cancel(job_id, beta.user_of(request))
    return {"ok": True}


def _is_number(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


@router.post("/difficulty")
def difficulty(request: Request, body: dict):
    """Re-rate a saved trip's days from its stored route (camps moved on the phone included), with the
    terrain rebuilt from this region's graph. For trips saved before levels existed, and after rule changes."""
    cut = body.get("cut")
    if cut is not None and (not isinstance(cut, str) or not _DATE.match(cut)):
        raise RequestError("cut", "cut must be an extract date like 2026-10-20, or null")
    loaded = _regions(request).get(str(body.get("region")), cut)
    prof = body.get("profile")
    if (not isinstance(prof, dict) or not isinstance(prof.get("d_m"), list) or not isinstance(prof.get("z_m"), list)
            or len(prof["d_m"]) != len(prof["z_m"]) or len(prof["d_m"]) < 2
            or not all(_is_number(x) for x in prof["d_m"]) or any(b <= a for a, b in zip(prof["d_m"], prof["d_m"][1:]))
            or not all(v is None or _is_number(v) for v in prof["z_m"])):
        raise RequestError("profile", "profile must be {d_m, z_m}: equal-length lists, d_m increasing")
    segs = body.get("segments")
    if not isinstance(segs, list) or not all(
            isinstance(s, dict) and _is_number(s.get("length_m")) and isinstance(s.get("sources"), list) for s in segs):
        raise RequestError("segments", "segments must be a list of {length_m, sources}")
    nights, camps = body.get("nights"), body.get("camps_m")
    if nights is not None and (not isinstance(nights, int) or isinstance(nights, bool) or nights < 1):
        raise RequestError("nights", "nights must be a whole number of at least 1, or null for a day hike")
    if nights:
        end = prof["d_m"][-1]
        if (not isinstance(camps, list) or len(camps) != nights or not all(_is_number(m) and 0 < m < end for m in camps)
                or camps != sorted(camps)):
            raise RequestError("camps_m", f"camps_m must be {nights} distance(s) in order along the route (0 to {end:.0f} m)")
    geometry = body.get("geometry")
    if geometry is not None and (not isinstance(geometry, list) or not all(
            isinstance(c, list) and len(c) >= 2 and all(_is_number(x) for x in c[:2]) for c in geometry)):
        raise RequestError("geometry", "geometry must be the route's [lon, lat] points")
    terrain = segments_terrain(loaded.tg, segs, geometry)
    return rate_saved(prof, terrain, nights, [float(m) for m in camps] if nights else None)


def _run_for(request: Request, run_id: str) -> dict:
    """A saved run the person asking may see. Someone else's run is "not found", exactly like a missing one."""
    run = request.app.state.runs.load(run_id)
    if not beta.can_see(request.app.state.settings, beta.user_of(request), run):
        raise NotFound(f"No run {run_id!r}")
    return run


@router.get("/runs/{run_id}")
def get_run(run_id: str, request: Request):
    return _run_for(request, run_id)


# --- park notices (permits, fees, closures, rules) ----------------------------------------------------


def park_names(app, loaded) -> tuple:
    """The NPS park's full name, when the area is mapped to one: Recreation.gov lists its permits under that name."""
    code = getattr(loaded, "park_code", None)
    name = app.state.nps.park_name(code) if code else None
    return (name,) if name else ()


def _park(app, loaded) -> dict:
    """Everything notices.assemble needs for a loaded area: the NPS park's data, with Recreation.gov's as "rec"."""
    return app.state.nps.park_of(loaded) | {"rec": app.state.ridb.rec_of(loaded, park_names(app, loaded))}


@router.get("/regions/{region_id}/notices")
def region_notices(region_id: str, request: Request):
    """The park's current notices, park-wide (the plan screen): closures, permits, the fee, cautions. Dated; from
    the cache the server holds, refreshed in the background."""
    loaded = _regions(request).get(region_id)
    nps = request.app.state.nps
    park = _park(request.app, loaded)
    block, pending = assemble([], park, [])
    data = park.get("data") or {}
    rec = park["rec"]
    rec_data = rec.get("data") or {}
    return {"configured": park["configured"], "park": {"code": park["code"], "name": nps.park_name(park["code"])} if park["code"] else None,
            "pending": pending, "stale": bool(data.get("stale")) or bool(park.get("error")), "error": data.get("error") or park.get("error"),
            "checked_at": data.get("fetched_at") or park.get("tried_at"),
            "rec": {"configured": rec["configured"], "pending": bool(rec.get("pending")), "error": rec.get("error") or rec_data.get("error"),
                    "checked_at": rec_data.get("fetched_at") or rec.get("tried_at"),
                    "count": sum(1 for n in block if (n.get("source") or {}).get("name") == "Recreation.gov" and n["kind"] != "info")},
            "notices": [n for n in block if n["kind"] != "unknown"]}


def route_ways(tg, keys) -> list[dict]:
    """{"name", "tags"} of each OSM way a route's edge keys ("<way id>:<piece>") walk, once each. By way, not by
    edge: a trip to a place inside a trail walked that way's edge split in two (destination.with_stop)."""
    ways = {int(str(k).split(":")[0]) for k in keys if str(k).split(":")[0].isdigit()}
    out, seen = [], set()
    for *_, d in tg.graph.edges(data=True):
        if d["way_id"] in ways and d["way_id"] not in seen:
            seen.add(d["way_id"])
            out.append({"name": d.get("name"), "tags": d.get("tags") or {}})
    return out


@router.get("/runs/{run_id}/notices")
def run_notices(run_id: str, request: Request, candidate: int = 1):
    """A stored trip's "Before you go" re-matched against the park's current data: its own OpenStreetMap notices are
    kept as planned; the park's are matched again to its trails, start, finish, destination and camps."""
    run, c = _candidate(request, run_id, candidate)
    loaded = _run_region(request, run)
    park = _park(request.app, loaded)
    osm = [n for n in c.get("notices") or [] if (n.get("source") or {}).get("name") == "OpenStreetMap"]
    edges = route_ways(loaded.tg, (c.get("route") or {}).get("keys") or [])  # the trip's own ways, when the area still has them
    block, pending = assemble(osm, park, payload_items(run, c), links=route_links(edges))
    times = [t for t in ((park.get("data") or {}).get("fetched_at"), ((park.get("rec") or {}).get("data") or {}).get("fetched_at")) if t]
    return {"notices": block, "pending": pending, "checked_at": min(times) if times else None}  # the older of the two checks


# --- saved trips and newer data ---------------------------------------------------------------


def _latest_of(loaded) -> str:
    """The data version a region would plan on now: an area's extract date, or a hand-made region's retrieval time."""
    return loaded.cut or loaded.raw["retrieved_at"]


def _version_of(run: dict) -> str | None:
    return run.get("data_cut") or (run.get("data_sources") or [{}])[0].get("retrieved_at")


def _candidate_n(value) -> int:
    if not isinstance(value, int) or isinstance(value, bool):
        raise RequestError("candidate", "candidate must be a whole number")
    return value


@router.get("/runs/{run_id}/update")
def update_check(run_id: str, request: Request, candidate: int = 1):
    """Is there newer trail data for this saved trip's area? Changes nothing."""
    run, c = _candidate(request, run_id, candidate)
    loaded = _run_region(request, run)
    have, latest = _version_of(run), _latest_of(loaded)
    pending = request.app.state.areas.newer_data(run["region"]) if loaded.region.generated else None
    latest = max(latest, pending or latest)  # a refreshed index: its cut is being made now
    return {"newer": bool(have and latest > have), "cut": have, "latest": latest,
            "approx_bytes": len(json.dumps(c))}


@router.post("/runs/{run_id}/update")
def update_trip(run_id: str, request: Request, body: dict):
    """Follow the saved route on the newest data and plan it the same way; returns the new run and what changed.
    The old run is never modified; the phone keeps the old trip unless the user accepts."""
    run, c = _candidate(request, run_id, _candidate_n(body.get("candidate")))
    loaded = _run_region(request, run)
    pending = request.app.state.areas.newer_data(run["region"]) if loaded.region.generated else None
    if pending and pending > _latest_of(loaded):
        return {"ok": False, "message": "The newer trail data for this area is still being set up. Try again in a minute. "
                                        "Your trip is unchanged."}
    if not (_version_of(run) and _latest_of(loaded) > _version_of(run)):
        raise RequestError("update", "This trip already uses the newest trail data.")
    tg, dest_ref = loaded.tg, (run.get("request") or {}).get("destination")
    if dest_ref:  # a trip to a place inside a trail walked that trail split at the place: follow it the same way
        try:
            with _index_for(request.app, dest_ref) as con:
                tg = with_stop(loaded.tg, con, dest_ref)
        except RequestError:
            pass  # no index here now: follow it on the area's own graph
    followed = retrace(tg, c)
    if not followed["ok"]:
        if followed.get("reason"):
            return {"ok": False, "message": "This trip was saved before routes were recorded, so it can't be followed "
                                            "on newer data. Plan it again to use the newer data. Your trip is unchanged."}
        names = ", ".join(m["name"] or "an unnamed trail" for m in followed["missing"])
        return {"ok": False, "message": f"The route no longer follows the same trails in the newer data (missing: {names}). "
                                        "Your trip is unchanged."}
    req = GenerateRequest.from_dict(run["request"])
    with request.app.state.plans.slot(beta.limited(request)):
        result = plan_route(loaded.region, loaded.raw, tg, req, followed["route"], c["kind"],
                            (c.get("route") or {}).get("stem_keys") or (), dem=loaded.dem,
                            raw_dir=request.app.state.settings.raw_dir,
                            feature_index=loaded.feature_index(request.app.state.settings.raw_dir), names=loaded.names(),
                            park=_park(request.app, loaded),
                            dest_name=((run.get("search") or {}).get("destination") or {}).get("name"))
    result.start = run["start"]
    if (run.get("search") or {}).get("finish") and "finish" in result.report:  # keep how the finish was named
        result.report["finish"] = run["search"]["finish"] | {"node": result.report["finish"]["node"]}
    runs = request.app.state.runs
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    _still_allowed(request.app, beta.user_of(request))
    new = run_payload(runs.new_id(), loaded.region, result, loaded.raw, loaded.tg, now, diff=None)
    if beta.user_of(request) is not None:
        new["owner"] = beta.user_of(request)
    runs.save(new, pending=True)  # kept only if the user accepts it (POST /runs/{id}/keep)
    return {"ok": True, "run": new, "changes": trip_changes(c, new["candidates"][0])}


# --- downloads --------------------------------------------------------------------------


def _candidate(request: Request, run_id: str, n: int) -> tuple[dict, dict]:
    run = _run_for(request, run_id)
    if not 1 <= n <= len(run["candidates"]):
        raise NotFound(f"Run {run_id} has {len(run['candidates'])} candidates; there is no candidate {n}")
    return run, run["candidates"][n - 1]


@router.get("/runs/{run_id}/candidates/{n}.gpx")
def candidate_gpx(run_id: str, n: int, request: Request, day: int | None = None):
    run, c = _candidate(request, run_id, n)
    pieces = [{**p, "points": [tuple(pt) for pt in p["points"]]} for p in c["pieces"]]
    if day is None:
        text, name = build_gpx(c["title"], c["description"], pieces, c["waypoints"]), f"{run_id}_candidate_{n}.gpx"
    else:
        piece = next((p for p in pieces if p["day"] == day), None)
        if piece is None:
            raise NotFound(f"Candidate {n} has no day {day}")
        text, name = day_gpx(c["title"], c["description"], piece, c["waypoints"]), f"{run_id}_candidate_{n}_day_{day}.gpx"
    return Response(content=text, media_type="application/gpx+xml",
                    headers={"Content-Disposition": f'attachment; filename="{name}"'})


@router.get("/runs/{run_id}/candidates/{n}.geojson")
def candidate_geojson(run_id: str, n: int, request: Request):
    run, c = _candidate(request, run_id, n)
    feats = [{"type": "Feature", "geometry": {"type": "LineString", "coordinates": [[lon, lat] for lon, lat, _ in p["points"]]},
              "properties": {"name": p["name"].split(":")[0], "day": p["day"], "length_m": p["length_m"],
                             "gain_ft": p["gain_ft"], "loss_ft": p["loss_ft"]}} for p in c["pieces"]]
    feats += [{"type": "Feature", "geometry": {"type": "Point", "coordinates": [w["lon"], w["lat"]]},
               "properties": {"name": w["name"], "kind": w["kind"], "description": w["desc"], "dist_m": w["dist_m"]}}
              for w in c["waypoints"]]
    return {"type": "FeatureCollection", "attribution": run["data_sources"][0]["attribution"], "features": feats}


# --- chat ---------------------------------------------------------------------------------


@router.post("/runs/{run_id}/keep")
def keep_run(run_id: str, request: Request):
    """The user accepted a reviewed update: its run stays (pending ones are cleaned up after a day)."""
    _run_for(request, run_id)
    request.app.state.runs.keep(run_id)
    return {"ok": True}


@router.post("/chat")
def chat(request: Request, body: dict):
    friend, counters = beta.limited(request), getattr(request.app.state, "counters", None)
    if friend is not None and counters is not None:
        if not counters.acquire_chat(friend):
            raise Busy(beta.CHAT_BUSY)
        if not counters.hit(friend, "chat", beta.CHATS_PER_DAY, 86400.0):
            counters.release_chat(friend)
            raise Busy(beta.CHAT_DAY)
    try:
        slots = request.app.state.chat_slots
        if not slots.acquire(blocking=False):
            raise Busy("The chat is answering other questions right now. Try again in a moment.")
        try:
            return _chat(request, body)
        finally:
            slots.release()
    finally:
        if friend is not None and counters is not None:
            counters.release_chat(friend)


def _chat(request: Request, body: dict):
    run_id, n = body.get("run_id"), body.get("candidate")
    message = body.get("message") if isinstance(body.get("message"), str) else ""
    message = message.strip()
    history = body.get("history") or []
    if not isinstance(run_id, str) or not run_id:
        raise RequestError("run_id", "run_id is required")
    if not isinstance(n, int) or isinstance(n, bool):
        raise RequestError("candidate", "candidate must be a whole number")
    if not message:
        raise RequestError("message", "Type a message first.")
    if len(message) > 1000:
        raise RequestError("message", "Keep messages under 1,000 characters.")
    if not isinstance(history, list):
        raise RequestError("history", "history must be a list of messages")
    run, _ = _candidate(request, run_id, n)
    loaded = _run_region(request, run, run.get("data_cut"))
    return chat_turn(request.app.state.chat_model(), run, n, message, history, trail_names(loaded.tg), start_names(loaded.region))
