"""Prepares new areas in the background, one at a time, within global limits (no accounts yet).

A request names an area by a search result's OSM ref, a box or a point; the spec comes from the local index,
never from the client. Limits: a short queue, a cap on new areas per hour, and a disk budget. When over budget,
the least-recently-opened generated areas that no saved run uses are removed first; hand-made regions and
anything a saved trip needs are never touched.
"""

import logging
import queue
import shutil
import threading
import time
from collections import deque
from pathlib import Path

from backcountry import areas, ingest, osm_index, usdata
from backcountry.region import load_region

DEFAULT_LIMITS = {"max_queue": 3, "per_hour": 20, "disk_gb": 40.0, "min_free_gb": 3.0}
FAILED = "Couldn't get the trail data ready for this area. Try again later."
ELEVATION = "Adding elevation…"
YOURS_PREPARING = "You already have an area being set up. It'll be ready in about a minute; then you can open another."
ACTIVE = ("queued", "preparing", "trails")
log = logging.getLogger("backcountry.api")


class Busy(RuntimeError):
    """Too many new areas right now (HTTP 429)."""


class NoRoom(RuntimeError):
    """The disk budget is used by areas saved trips need (HTTP 507)."""


class NoIndex(RuntimeError):
    """This server has no US index built (HTTP 503)."""


class Preparing(RuntimeError):
    """A saved trip's area was removed to make room and is being set up again (HTTP 503)."""


def _dir_bytes(path: Path) -> int:
    return sum(p.stat().st_size for p in path.rglob("*") if p.is_file()) if path.exists() else 0


class AreaWorker:
    def __init__(self, settings, store, runs, dem_fetch=None):
        self.settings, self.store, self.runs = settings, store, runs
        self.dem_fetch = dem_fetch or ingest.fetch_dem
        self.limits = DEFAULT_LIMITS | (settings.area_limits or {})
        self.status: dict[str, dict] = {}
        self._queue: queue.Queue = queue.Queue()
        self._started: deque = deque()  # monotonic times of accepted new preparations
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._index_path: Path | None = None
        self.in_use = lambda: set()  # areas with a plan being worked on (the app wires the plan jobs in)
        self.pins = lambda meta: True  # does this saved run keep its area on disk? (beta: only the owner's runs)
        self.protected = lambda: set()  # areas never evicted (beta: the owner's, opened in the last week)
        self._inflight: dict[str, str] = {}  # friend -> the new area they have being set up (one at a time)

    # --- the index ------------------------------------------------------------------------------------------

    def index(self):
        """A fresh read-only connection to the newest index (one per caller: sqlite connections aren't shared)."""
        path = usdata.current_index(self.settings.osm_dir) if self.settings.osm_dir else None
        if path is None:
            raise NoIndex("Search isn't set up on this server yet.")
        return osm_index.open_index(path)

    # --- requests -------------------------------------------------------------------------------------------

    def spec_for(self, body: dict) -> areas.AreaSpec:
        """The area a request names; ValueError (shown to the user) for anything else."""
        keys = [k for k in ("ref", "refs", "box", "point") if k in body]
        if len(keys) != 1 or len(body) != 1:
            raise ValueError("Send one of: a search result, a map box, or a point.")
        con = self.index()
        try:
            if keys[0] == "ref":
                return areas.area_from_ref(con, body["ref"])
            if keys[0] == "refs":
                return areas.area_from_refs(con, body["refs"])
            value = body[keys[0]]
            if keys[0] == "box":
                return areas.area_from_box(con, value)
            if not isinstance(value, (list, tuple)) or len(value) != 2:
                raise ValueError("A point must be a longitude and latitude in degrees.")
            return areas.area_from_point(con, *value)
        finally:
            con.close()

    def _cuts(self, area_id: str) -> list[str]:
        try:
            region = load_region(area_id, Path("/nonexistent"), self.settings.areas)
        except FileNotFoundError:
            return []
        return ingest.cuts(region, self.settings.raw_dir)

    def _ready(self, area_id: str) -> bool:
        """Its newest cut has elevation (an area with trails but no elevation yet isn't ready)."""
        cuts = self._cuts(area_id)
        if not cuts:
            return False
        try:
            region = load_region(area_id, Path("/nonexistent"), self.settings.areas)
        except FileNotFoundError:  # removed between the listing and now
            return False
        return areas.elevation_done(region, self.settings.raw_dir, cuts[-1])

    def _index_date(self) -> str | None:
        try:
            con = self.index()
        except NoIndex:
            return None
        try:
            return osm_index.index_meta(con)["extract_date"]
        finally:
            con.close()

    def _busy_for(self, user: str | None, area_id: str) -> bool:
        mine = self._inflight.get(user) if user else None
        if mine is None or mine == area_id:
            return False
        if self.status.get(mine, {}).get("status") in ACTIVE:
            return True
        del self._inflight[user]
        return False

    def request(self, spec: areas.AreaSpec, user: str | None = None) -> dict:
        """Ready if the area has a cut of the current index with its elevation. Trails without elevation (the
        server stopped mid-way) get only their elevation. An area opened before a refresh gets a new cut (quick:
        its elevation is cached; not counted against the hourly cap), or opens on its older cut when the queue
        is full. A new area is queued within the limits. `user` (a friend in beta mode) may have one area being
        set up at a time; areas already ready never count."""
        with self._lock:
            current = self.status.get(spec.id)
            if current and current["status"] in ACTIVE:
                return current
            cuts, date = self._cuts(spec.id), self._index_date()
            if cuts and (date is None or date in cuts):
                if self._ready(spec.id):
                    return self._set(spec, "ready")
                if self._busy_for(user, spec.id):
                    raise Busy(YOURS_PREPARING)
                st = self._set(spec, "trails", ELEVATION)
            else:
                now = time.monotonic()
                while self._started and now - self._started[0] > 3600:
                    self._started.popleft()
                if self._queue.qsize() >= self.limits["max_queue"]:
                    if cuts:
                        return self._set(spec, "ready")  # usable on its older data; refreshed on a later open
                    raise Busy("The server is busy setting up other areas. Try again in a few minutes.")
                if self._busy_for(user, spec.id):
                    raise Busy(YOURS_PREPARING)
                if not cuts:
                    if len(self._started) >= self.limits["per_hour"]:
                        raise Busy("Lots of new areas were opened in the last hour. Try again later, or pick one opened recently.")
                    self._make_room()
                    if usdata.disk_free_gb(self.settings.raw_dir or ingest.RAW_DIR) < self.limits["min_free_gb"]:
                        raise NoRoom("The server's disk is nearly full, so no new areas can be set up right now.")
                    self._started.append(now)
                st = self._set(spec, "queued")
            if user:
                self._inflight[user] = spec.id
            self._queue.put(spec)
        self._ensure_thread()
        return st

    def newer_data(self, area_id: str) -> str | None:
        """The current index's date if this generated area has no cut of it yet (a refresh happened since it was
        opened); that cut is then queued quietly, so an update can follow. None otherwise."""
        cuts, date = self._cuts(area_id), self._index_date()
        if date is None or not cuts or date in cuts:
            return None
        self.request(self.spec_of(area_id))  # a known area: never Busy, at worst left for a later open
        return date

    def spec_of(self, area_id: str) -> areas.AreaSpec:
        """The spec of an area already on disk (its yaml), to set it up again."""
        region = load_region(area_id, Path("/nonexistent"), self.settings.areas)
        a = region.area or {}
        return areas.AreaSpec(id=region.id, name=a.get("name") or region.name, type_label=a.get("type_label") or "Area",
                              state=a.get("state"), bbox=region.bbox, osm=a.get("osm"), capped=bool(a.get("capped")),
                              members=tuple(tuple(m) for m in a.get("members") or ()))

    def evicted(self, area_id: str) -> bool:
        """An area whose trail data was removed to make room (its yaml kept, for the saved trips that use it)."""
        return (self.settings.areas / f"{area_id}.yaml").exists() and not self._cuts(area_id)

    def _set(self, spec, status: str, message: str | None = None) -> dict:
        st = {"area_id": spec.id, "name": spec.display_name, "status": status,
              "message": message or f"Finding trails in {spec.display_name}…", "bbox": vars(spec.bbox)}
        self.status[spec.id] = st
        return st

    def status_of(self, area_id: str) -> dict:
        st = self.status.get(area_id)
        if st is None:
            if not self._ready(area_id):
                return {"status": "unknown", "message": None}
            try:
                region = load_region(area_id, Path("/nonexistent"), self.settings.areas)
            except FileNotFoundError:
                return {"status": "unknown", "message": None}
            return {"status": "ready", "message": None, "name": region.name, "bbox": vars(region.bbox)}
        if st["status"] == "failed":
            return {"status": "failed", "message": st["message"], "name": st["name"]}
        return {k: st[k] for k in ("status", "message", "name", "bbox")}

    # --- disk budget ----------------------------------------------------------------------------------------

    def _referenced(self, pinning_only: bool = True) -> set[str]:
        """Areas saved runs use; `pinning_only`: only runs that keep their area on disk (`pins`)."""
        return {meta.get("region") for meta in (self.runs._index().values() if self.runs else [])
                if not pinning_only or self.pins(meta)}

    def _referenced_cuts(self) -> dict[str, set[str]]:
        """Region -> the extract dates saved trips were planned on (those cuts must stay)."""
        out: dict[str, set[str]] = {}
        for meta in (self.runs._index().values() if self.runs else []):
            if meta.get("region") and meta.get("cut"):
                out.setdefault(meta["region"], set()).add(meta["cut"])
        return out

    def _area_ids(self) -> list[Path]:
        return sorted(self.settings.areas.glob("*.yaml"), key=lambda p: p.stat().st_mtime)  # oldest first

    def _usage(self) -> int:
        """Bytes used by areas people opened (prepared-ahead areas have their own share)."""
        raw, prepared = self.settings.raw_dir or ingest.RAW_DIR, areas.prepared_ids(self.settings.areas)
        return sum(_dir_bytes(raw / p.stem) for p in self._area_ids() if p.stem not in prepared)

    def _budget(self) -> float:
        raw = self.settings.raw_dir or ingest.RAW_DIR
        prepared = sum(_dir_bytes(raw / a) for a in areas.prepared_ids(self.settings.areas))
        return self.limits["disk_gb"] * 1e9 - min(prepared, self.settings.prepared_gb * 1e9)

    def _make_room(self) -> None:
        budget = self._budget()
        if self._usage() <= budget:
            return
        # first the cheap room: cuts and elevation from before a refresh that no saved trip was planned on
        raw, keep_cuts = self.settings.raw_dir or ingest.RAW_DIR, self._referenced_cuts()
        for p in self._area_ids():
            areas.prune_area(p.stem, raw, keep_cuts.get(p.stem, set()))
        if self._usage() <= budget:
            return
        keep = (self._referenced() | areas.prepared_ids(self.settings.areas) | self.store.loaded_ids() | self.in_use()
                | self.protected() | {k for k, st in self.status.items() if st["status"] in ACTIVE})
        used_by_others = self._referenced(pinning_only=False) - keep  # e.g. friends' trips: set up again if reopened
        raw = self.settings.raw_dir or ingest.RAW_DIR
        for p in self._area_ids():
            if p.stem in keep or (p.stem in used_by_others and not (raw / p.stem).exists()):
                continue
            shutil.rmtree(raw / p.stem, ignore_errors=True)
            if p.stem not in used_by_others:
                p.unlink(missing_ok=True)
            self.status.pop(p.stem, None)
            self.store.forget(p.stem)
            log.info("removed %s area %s to stay within the disk budget",
                     "the trail data of" if p.stem in used_by_others else "unused", p.stem)
            if self._usage() <= budget:
                return
        if self._usage() > budget:
            raise NoRoom("The server is out of room for new areas right now.")

    # --- the worker -----------------------------------------------------------------------------------------

    def _ensure_thread(self) -> None:
        if not self.settings.area_thread:
            return  # tests call run_pending()
        with self._lock:
            if self._thread is None or not self._thread.is_alive():
                self._thread = threading.Thread(target=self._loop, name="area-worker", daemon=True)
                self._thread.start()

    def _loop(self) -> None:
        while True:
            self._prepare(self._queue.get())

    def run_pending(self) -> None:
        while not self._queue.empty():
            self._prepare(self._queue.get())

    def _prepare(self, spec: areas.AreaSpec) -> None:
        if self.status.get(spec.id, {}).get("status") != "trails":
            self._set(spec, "preparing")
        try:
            con = self.index()
            try:
                out = areas.prepare_area(spec, con, raw_dir=self.settings.raw_dir, areas_dir=self.settings.areas,
                                         dem_fetch=self.dem_fetch, on_trails=lambda: self._set(spec, "trails", ELEVATION))
            finally:
                con.close()
            log.info("area %s ready: %s", spec.id, out)
            self.store.forget(spec.id)  # loaded while elevation was coming: reload with it
            self._set(spec, "ready", "")
        except ValueError as e:  # our own plain messages (e.g. no trails there)
            self._set(spec, "failed", str(e))
        except Exception:
            log.exception("preparing area %s failed", spec.id)  # details stay in the server log
            self._set(spec, "failed", FAILED)


def status_summary(settings, worker: AreaWorker, nps=None, ridb=None) -> dict:
    """What the operator wants to see at start: the index in use, areas on disk and their size, free disk, limits,
    and whether park notices (the National Park Service feed) are on."""
    raw = settings.raw_dir or ingest.RAW_DIR
    area_dirs = [p.stem for p in worker._area_ids()]
    used = sum(_dir_bytes(raw / a) for a in area_dirs)
    nps_dir = getattr(settings, "nps_dir", None)
    cache_kb = round(_dir_bytes(nps_dir) / 1000) if nps_dir and Path(nps_dir).exists() else 0
    return {"index_date": worker._index_date(), "areas": len(area_dirs), "prepared": len(areas.prepared_ids(settings.areas)),
            "used_gb": round(used / 1e9, 2), "free_gb": round(usdata.disk_free_gb(raw), 1), "limits": dict(worker.limits),
            "prepared_gb": settings.prepared_gb, "plan_jobs": getattr(settings, "plan_jobs", 2),
            "nps": {"configured": bool(nps is not None and nps.configured), "cache_kb": cache_kb},
            "ridb": {"configured": bool(ridb is not None and ridb.configured)}}
