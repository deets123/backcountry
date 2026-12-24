"""Recreation.gov's data service (RIDB, ridb.recreation.gov): the permits and tickets booked there, per area.

An area's facilities come from three rules: recreation areas whose name equals the area's (all their permits and
tickets, wherever they are stored: Old Rag's tickets have no coordinates); facilities located inside the area's box
(a national forest's recreation area has one point, often a distant headquarters, so the facility search is what finds
the Enchantments lottery for the Alpine Lakes Wilderness); and facilities named by recreation.gov links in the area's
own OpenStreetMap tags. Nothing here interprets them: notices.ridb_notices quotes and dates them.

The key travels only in the `apikey` header. Responses are capped and read as JSON, redirects are not followed
(nps.default_fetch), errors are scrubbed. Fetches run when an area is loaded, never in a plan's path; a 429 pauses all
fetching for RATE_LIMIT_WAIT_S; a failed refresh keeps the cache and says so.
"""

import json
import logging
import math
import os
import re
import threading
import time
import urllib.error
import urllib.parse
from pathlib import Path

from backcountry.notices import REC_TYPES, recgov_ids
from backcountry.nps import _iso, _norm, default_fetch

HOST = "https://ridb.recreation.gov/api/v1"
FACILITY_TTL_S, RETRY_S, RATE_LIMIT_WAIT_S = 7 * 86400, 60, 5 * 60
MAX_NAMED_AREAS, MAX_PAGES, PAGE = 3, 10, 50
MAX_LINKS = 10  # facilities fetched by id from OSM links, per area
MAX_NAME_QUERIES = 5  # recreation-area name searches per area (group members can be many)
MAX_RADIUS_MI, RADIUS_PAD_MI = 60.0, 5.0
_AREA_ID = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_.-]{0,119}$")
KEEP = ("FacilityID", "FacilityName", "FacilityTypeDescription", "FacilityDescription", "FacilityLatitude", "FacilityLongitude",
        "LastUpdatedDate", "ParentRecAreaID")

log = logging.getLogger("backcountry.ridb")


def _miles(lat1, lon1, lat2, lon2) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 3958.8 * 2 * math.asin(math.sqrt(a))


def _inside(f: dict, bbox) -> bool:
    try:
        lat, lon = float(f.get("FacilityLatitude")), float(f.get("FacilityLongitude"))
    except (TypeError, ValueError):
        return False
    if lat == 0 and lon == 0:
        return False  # "no location" in this data, never a place
    return bbox.south <= lat <= bbox.north and bbox.west <= lon <= bbox.east


def _inside_shape(f: dict, shape) -> bool:
    from shapely.geometry import Point

    try:
        return shape.covers(Point(float(f["FacilityLongitude"]), float(f["FacilityLatitude"])))
    except (TypeError, ValueError, KeyError):
        return False


class RidbClient:
    """Per-area cache of Recreation.gov permits and tickets under `cache_dir/area/`. `fetch(url, headers) -> bytes`
    and `clock` are swappable (tests); `thread=False` runs the mapping inline."""

    def __init__(self, cache_dir, key: str | None, fetch=None, clock=time.time, thread: bool = True, outline=None):
        self.cache_dir = Path(cache_dir) if cache_dir else None
        self.outline = outline  # loaded -> shapely geometry (the area's outline) or None; the box when absent
        self.key = key or None
        self.fetch = fetch or default_fetch
        self.clock = clock
        self.thread = thread
        self._lock = threading.Lock()
        self._busy: set[str] = set()
        self._failed: dict[str, tuple[float, str]] = {}  # area id -> (when, why) of the last failed mapping
        self._blocked_until = float("-inf")
        self._blocked_error: str | None = None

    @property
    def configured(self) -> bool:
        return bool(self.key and self.cache_dir)

    @property
    def blocked(self) -> bool:
        return self.clock() < self._blocked_until

    # --- cache ---------------------------------------------------------------------------------------------

    @staticmethod
    def _check(area_id: str) -> str:
        if not isinstance(area_id, str) or not _AREA_ID.match(area_id) or ".." in area_id:
            raise ValueError("not an area id")
        return area_id

    def _path(self, area_id: str) -> Path:
        return self.cache_dir / "area" / f"{self._check(area_id)}.json"

    def _read(self, area_id: str) -> dict | None:
        path = self._path(area_id) if self.cache_dir else None
        if path is None or not path.exists():
            return None
        try:
            doc = json.loads(path.read_text())
            return doc if isinstance(doc, dict) and "data" in doc and "ts" in doc else None
        except (OSError, json.JSONDecodeError):
            return None

    def _write(self, area_id: str, data: dict) -> None:
        now = self.clock()
        path = self._path(area_id)
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"ts": now, "fetched_at": _iso(now), "data": data}))
        os.replace(tmp, path)

    # --- fetching --------------------------------------------------------------------------------------------

    def _safe(self, e: Exception) -> str:
        text = re.sub(r"\?\S*", "", str(e) or e.__class__.__name__)
        return text.replace(self.key, "…") if self.key else text

    def _get(self, endpoint: str, params: dict | None = None):
        if self.blocked:
            raise RuntimeError(self._blocked_error or "Recreation.gov asked us to slow down")
        url = f"{HOST}/{endpoint}" + (f"?{urllib.parse.urlencode(params)}" if params else "")
        try:
            body = self.fetch(url, {"apikey": self.key, "Accept": "application/json"})
        except urllib.error.HTTPError as e:
            if e.code == 429:
                self._blocked_until = self.clock() + RATE_LIMIT_WAIT_S
                self._blocked_error = self._safe(e)
            raise
        doc = json.loads(body)
        if not isinstance(doc, dict):
            raise ValueError("unexpected answer")
        return doc

    def _pages(self, endpoint: str, params: dict) -> tuple[list, bool]:
        """Up to MAX_PAGES pages of RECDATA, and whether more were left."""
        out, offset = [], 0
        for _ in range(MAX_PAGES):
            doc = self._get(endpoint, {**params, "limit": PAGE, "offset": offset})
            items = doc.get("RECDATA") or []
            out += items
            try:
                total = int(((doc.get("METADATA") or {}).get("RESULTS") or {}).get("TOTAL_COUNT") or 0)
            except (TypeError, ValueError):
                total = 0
            offset += PAGE
            if not items or offset >= total:
                return out, False
        return out, True

    @staticmethod
    def _names(loaded, extra_names) -> list[str]:
        area = getattr(loaded.region, "area", None) or {}
        # the park's name comes right after the area's own: with many group members the search cap must never cut it
        names = [area.get("name"), *extra_names, loaded.region.name, *[m[1] for m in area.get("members") or [] if len(m) > 1]]
        out, seen = [], set()
        for n in names:
            if n and _norm(n) and _norm(n) not in seen:
                seen.add(_norm(n))
                out.append(n)
        return out

    @staticmethod
    def _linked_ids(loaded) -> set[str]:
        tg = getattr(loaded, "tg", None)
        if tg is None:
            return set()
        links = [d.get("tags", {}).get(k) for *_, d in tg.graph.edges(data=True) for k in ("operator", "website")]
        return recgov_ids([link for link in links if link])

    def facilities_for(self, loaded, extra_names=()) -> dict:
        """The area's permits and tickets by the three rules (network calls; attach runs this off the request thread)."""
        found: dict[str, dict] = {}
        truncated = False

        def add(f: dict, rule: str):
            fid = str(f.get("FacilityID"))
            if fid.isdigit() and f.get("FacilityTypeDescription") in REC_TYPES and fid not in found:
                found[fid] = {k: f.get(k) for k in KEEP} | {"FacilityID": fid, "rule": rule}

        named = []
        considered = self._names(loaded, extra_names)
        names = considered[:MAX_NAME_QUERIES]
        truncated |= len(considered) > len(names)  # names the cap skipped: say not everything was checked
        for name in names:
            for r in (self._get("recareas", {"query": name, "limit": PAGE}).get("RECDATA") or []):
                rid = str(r.get("RecAreaID"))
                if rid.isdigit() and _norm(r.get("RecAreaName")) == _norm(name) and rid not in named:
                    named.append(rid)
            if len(named) >= MAX_NAMED_AREAS:
                break
        for rid in named[:MAX_NAMED_AREAS]:
            items, more = self._pages(f"recareas/{rid}/facilities", {})
            truncated |= more
            for f in items:
                add(f, "name")
        b = loaded.region.bbox
        if b is not None:
            lat, lon = (b.south + b.north) / 2, (b.west + b.east) / 2
            wanted = _miles(b.south, b.west, b.north, b.east) / 2 + RADIUS_PAD_MI
            truncated |= wanted > MAX_RADIUS_MI  # the corners of a big box are past the search circle: say so
            radius = min(MAX_RADIUS_MI, wanted)
            shape = None
            if self.outline is not None:
                try:
                    shape = self.outline(loaded)
                except Exception:  # noqa: BLE001 - no outline: the box decides
                    shape = None
            items, more = self._pages("facilities", {"latitude": round(lat, 5), "longitude": round(lon, 5), "radius": round(radius, 1)})
            truncated |= more
            for f in items:
                if _inside(f, b) and (shape is None or _inside_shape(f, shape)):
                    add(f, "place")
        unresolved = 0
        for fid in sorted(self._linked_ids(loaded) - set(found), key=int)[:MAX_LINKS]:
            try:
                add(self._get(f"facilities/{fid}"), "link")
            except urllib.error.HTTPError as e:
                if e.code == 429:
                    raise  # the budget is gone: stop the whole mapping
                unresolved += 1  # a stale or mistyped link in the map data: skip it, keep the rest
            except (ValueError, json.JSONDecodeError):
                unresolved += 1
        return {"facilities": list(found.values()), "truncated": truncated, "unresolved_links": unresolved,
                "queried": [_norm(n) for n in names]}  # the names actually searched: a refresh is due when that set would change

    # --- what callers use --------------------------------------------------------------------------------------

    def _due(self, area_id: str, wanted=()) -> bool:
        """A refresh would fetch: nothing cached, the cache is old, or the names that would be searched now (the capped,
        prioritised set, `wanted`) differ from those searched last time."""
        if not self.configured or self.blocked:
            return False
        failed = self._failed.get(area_id)
        if failed is not None and self.clock() - failed[0] <= RETRY_S:
            return False
        doc = self._read(area_id)
        if doc is None or self.clock() - float(doc["ts"]) > FACILITY_TTL_S:
            return True
        # a name learned since (the NPS park, mapped on its own thread after this area loaded): map again with it
        searched = set(doc["data"].get("queried") or doc["data"].get("names") or [])
        return any(_norm(n) not in searched for n in wanted)

    def attach(self, loaded, extra_names=()) -> None:
        """Map a loaded area to its permits and tickets when due, off the request thread when `thread`."""
        area_id = self._check(loaded.region.id)
        if not self._due(area_id, self._names(loaded, extra_names)[:MAX_NAME_QUERIES]):
            return
        with self._lock:
            if area_id in self._busy:
                return
            self._busy.add(area_id)

        def run():
            try:
                data = self.facilities_for(loaded, extra_names)
                self._write(area_id, data)
                self._failed.pop(area_id, None)
            except Exception as e:  # noqa: BLE001 - kept and reported, never raised into a load
                self._failed[area_id] = (self.clock(), self._safe(e))
                log.warning("area %s: Recreation.gov listings could not be fetched (%s)", area_id, self._safe(e))
            finally:
                with self._lock:
                    self._busy.discard(area_id)

        if self.thread:
            threading.Thread(target=run, name=f"ridb-{area_id}", daemon=True).start()
        else:
            run()

    def _mapping(self, area_id: str) -> bool:
        with self._lock:
            return area_id in self._busy

    def rec_of(self, loaded, extra_names=(), kick: bool = True) -> dict:
        """What notices.assemble needs, from the cache only: {"configured","data","pending","error","tried_at"}."""
        area_id = self._check(loaded.region.id)
        if not self.configured:
            return {"configured": False, "data": None, "pending": False, "error": None, "tried_at": None}
        # Whether a mapping is under way is asked before the cache is read: one that ends in between then costs one more
        # ask, where the other order would pass the old listing off as final. While one runs, none is started.
        remapping = self._mapping(area_id)
        if kick and not remapping:
            self.attach(loaded, extra_names)  # kicks a background refresh when due; never waits for it
            remapping = self._mapping(area_id)
        doc = self._read(area_id)
        failed = self._failed.get(area_id)
        error = failed[1] if failed else None
        tried_at = _iso(failed[0]) if failed else None
        if doc is None and error is None and self.blocked:  # never tried, but the rate-limit pause holds it: say so
            error, tried_at = self._blocked_error, _iso(self._blocked_until - RATE_LIMIT_WAIT_S)
        if doc is None:
            return {"configured": True, "data": None, "pending": error is None, "error": error, "tried_at": tried_at}
        data = dict(doc["data"], fetched_at=doc["fetched_at"], stale=error is not None, error=error)
        return {"configured": True, "data": data, "pending": remapping, "error": None, "tried_at": None}
