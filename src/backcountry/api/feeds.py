"""Area feeds: trips from many trailheads in one area, ranked together, 10 to a page (contract section 1).

One worker searches one start at a time with the engine's own `plan_trip`, for one feed at a time, and waits between
starts while anyone is planning a trip. A feed searches until one page past the furthest page asked for is ready,
then pauses; asking for a later page resumes it. A feed nobody has read for two minutes pauses too, and reading it
resumes it. A finished feed lets go of its area and keeps each trip's run compressed. Feeds live in memory and expire an hour after they were last read.
Finished feeds are cached (re-ranked as a whole) by area, data version, settings and engine version, holding nothing
about who asked.
"""

import json
import logging
import secrets
import threading
import time
import zlib
from collections import OrderedDict
from types import SimpleNamespace
from datetime import datetime, timezone

from backcountry.api.store import NotFound
from backcountry.feed import PAGE_SIZE, FeedRequest, Pages, card_line, card_profile, misses
from backcountry.planning import PlanResult, candidate_level
from backcountry.scoring import overlap
from backcountry.serialize import named_start, run_payload

log = logging.getLogger("backcountry.api")

FEED_TTL_S = 3600.0  # a feed expires an hour after it was last read
IDLE_S = 120.0  # a feed nobody has read for this long stops searching until it is read again
MAX_TRIPS = 50
MIN_STARTS = 5  # fewer trailheads and parking places than this: road junctions are searched too
START_SECONDS = 6.0  # the engine's search budget for one start; a start that hits it counts as searched
MAX_OVERLAP = 0.5  # a trip sharing half its length with a better one is dropped (the engine's overlap)
ENGINE_VERSION = "2026-12-27"  # change it when search or scoring changes, so cached feeds are built again
CACHE_SIZE = 16
WAIT_S = 0.5  # how often the worker looks again while someone is planning
NO_ELEVATION = "Levels are unknown here (no elevation data)."
NO_STARTS = "No trailheads to start from were found in this area."
FAILED = "Couldn't search this area. Try again."
LOCAL = "local"  # beta mode off: one person
NEARBY_M = 5 * 1609.344  # a feed to a place also has trips from starts this close to it in a straight line
SPOT_STARTS = 3  # the nearest starts searched for each named place on a picked trail


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def usable_starts(loaded) -> list[dict]:
    """The area's trailheads that are on the trail graph: listed ones first, then those found in the data (mapped
    trailheads, then parking by a trail). Places where a trail meets a road are used only when an area has fewer
    than MIN_STARTS of those: in a big area they are thousands, and most aren't anywhere one would start."""
    seen, out, junctions = set(), [], []
    for th in loaded.trailheads():
        if th.get("in_graph") and th.get("node") is not None and th["node"] not in seen:
            seen.add(th["node"])
            (junctions if (th.get("kinds") or [None])[0] == "trail_road_junction" else out).append(th)
    return out if len(out) >= MIN_STARTS else out + junctions


def starts_to(tg, starts: list[dict], dest, hi_m: float) -> list[dict]:
    """The starts a trip to `dest` can be from: those whose way there and back by trail fits in `hi_m`, nearest
    first. A trail counts from its nearest point; anything else from the node the trip goes to."""
    import networkx as nx

    from backcountry.destination import _trail_nodes

    sources = _trail_nodes(tg, dest.trail_name) if dest.kind == "trail" else {dest.node} - {None}
    if not sources:
        return []
    dist = nx.multi_source_dijkstra_path_length(tg.graph, sources, weight="length_m", cutoff=hi_m / 2)
    return sorted((s for s in starts if s["node"] in dist), key=lambda s: dist[s["node"]])


def shortest_return_m(tg, starts: list[dict], dest) -> float | None:
    """There and back by trail from the nearest start to the place (a trail: its nearest point); None when no start
    reaches it."""
    import networkx as nx

    from backcountry.destination import _trail_nodes

    sources = _trail_nodes(tg, dest.trail_name) if dest.kind == "trail" else {dest.node} - {None}
    if not sources:
        return None
    dist = nx.multi_source_dijkstra_path_length(tg.graph, sources, weight="length_m")
    reach = [dist[s["node"]] for s in starts if s["node"] in dist]
    return 2 * min(reach) if reach else None


def starts_near(tg, starts: list[dict], dest, radius_m: float = NEARBY_M) -> list[dict]:
    """The starts within `radius_m` of the place in a straight line, nearest first."""
    import math

    G, (cx, cy) = tg.graph, dest.center_utm
    far = {s["id"]: math.hypot(G.nodes[s["node"]]["x"] - cx, G.nodes[s["node"]]["y"] - cy) for s in starts}
    return sorted((s for s in starts if far[s["id"]] <= radius_m), key=lambda s: far[s["id"]])


def make_trip(c, result: PlanResult, loaded, freq: FeedRequest, start_id: str, nearby: bool = False) -> dict | None:
    """A feed trip for one engine candidate: the card (contract shape, without its id), how it ranks, what it
    overlaps, and the run it opens as. None when its level isn't one asked for (unknown counts as not asked for),
    or when a trip to the place doesn't fit the miles asked for (the engine's shortest-way-there fallback)."""
    level = candidate_level(c)
    if freq.levels and level not in freq.levels:
        return None
    if freq.destination is not None and not nearby:
        lo, hi = freq.total
        if not lo * 1609.344 - 1 <= c.length_m <= hi * 1609.344 + 1:
            return None
    report = dict(result.report, candidates=[c])
    run = run_payload("unsaved", loaded.region, PlanResult(report=report, start=result.start, request=result.request),
                      loaded.raw, loaded.tg, _now(), diff=None) | {"partial": False}
    cand = run["candidates"][0]
    spans = [(d.start_m, d.end_m) for d in c.plan.days] if c.plan else [(0.0, c.route.line_utm.length)]
    lines = card_line(c.route.line_utm, c.route.crs, spans)
    profiles = card_profile(c.route.profile, spans)
    if c.plan:
        days = [{"index": d.index, "length_m": d.length_m, "gain_ft": d.gain_ft, "loss_ft": d.loss_ft,
                 "level": (d.rating or {}).get("level")} for d in c.plan.days]
    else:
        days = [{"index": 1, "length_m": c.length_m, "gain_ft": c.route.gain_ft, "loss_ft": c.route.loss_ft,
                 "level": level}]
    for day, line, prof in zip(days, lines, profiles):
        day["line"], day["profile"] = line, prof
    node = loaded.tg.graph.nodes[result.start["node"]]
    missed = misses(list(c.plan.violations) if c.plan else [], c.length_m, freq.total, c.route.gain_ft,
                    freq.max_gain_day, day_hike=freq.day_hike)
    card = {"name": cand["name"], "kind": c.kind, "length_m": c.length_m, "gain_ft": c.route.gain_ft,
            "loss_ft": c.route.loss_ft, "nights": c.plan.nights if c.plan else 0, "level": level,
            "start": {"name": named_start(result.start), "lat": node["lat"], "lon": node["lon"]},
            "days": days, "misses": missed, "nearby": nearby}
    # every trip to the place ranks before every nearby one
    return {"card": card, "run": zlib.compress(json.dumps(run).encode()), "start": start_id,
            "rank": (nearby, len(missed), c.penalty), "keys": set(c.keys),
            "lengths": dict(c.lengths)}


class Feed:
    def __init__(self, feed_id: str, user: str, loaded, freq: FeedRequest, key: tuple, clock, dest=None):
        self.id, self.user, self.loaded, self.freq, self.key = feed_id, user, loaded, freq, key
        self.region, self.region_name = loaded.region.id, loaded.region.name
        self.no_elevation = loaded.dem is None
        self.status, self.message = "searching", None
        self.dest = dest
        starts = usable_starts(loaded)
        if dest is None:
            self.starts, self.to_place = starts, 0
        else:  # first the trips to the place, from the starts that can reach it; then trips from the starts near it
            hi = freq.total[1] * 1609.344
            to = []
            for spot in dest.spots:  # a picked trail: out and back to each named place on it first, so a trip
                # turning there is named for it ("to Arch Rock"), not only for the trail
                at = SimpleNamespace(kind="point", node=spot["node"], trail_name=None)
                to += [dict(s, to=spot["ref"]) for s in starts_to(dest.graph, starts, at, hi)[:SPOT_STARTS]]
            to += starts_to(dest.graph, starts, dest, hi)
            self.starts = to + [dict(s, nearby=True) for s in starts_near(dest.graph, starts, dest)]
            self.to_place = len(to)
        self.return_m = None if dest is None else shortest_return_m(dest.graph, starts, dest)
        self.found_m: list[float] = []  # trips to the place the search found outside the miles asked for
        self.flushed = False  # the trips to the place that waited for a page are placed before any nearby trip
        self.to_unfinished = 0  # starts that could reach the place whose search failed or ran out of time
        self.searched = 0
        self.failed_starts = 0
        self.timed_out = 0  # starts whose search ran out of time before finding a trip
        self.counted: dict[str, set] = {}  # which starts each of those counts has counted
        self.pages = Pages()
        self.kept: list[dict] = []  # every trip kept so far (placed, waiting or held back): what a new one must not copy
        self.held: list[dict] = []  # better near-copies of published trips: they take those trips' place in the cache
        self.furthest = 1
        self.last_read = clock()
        self.opened: dict[str, str] = {}  # trip id -> run id

    def count(self, what: str, start_id: str) -> int:
        """1 the first time this start is counted for `what`, then 0: one trailhead, however many searches."""
        seen = self.counted.setdefault(what, set())
        if start_id in seen:
            return 0
        seen.add(start_id)
        return 1

    def target_ready(self) -> bool:
        return self.pages.full_pages() >= self.furthest + 1

    def live(self) -> list[dict]:
        """The trips this feed ends with: published ones not beaten by a near-copy, and those near-copies."""
        return [t for t in self.pages.published() + self.held if not t.get("beaten")]

    def notes(self) -> list[str]:
        out = []
        if not self.starts and self.dest is None:
            out.append(NO_STARTS)
        if self.dest is not None and self.searched >= self.to_place and not any(
                not t["card"].get("nearby") for t in self.live()):
            from backcountry.feed import _mi

            lo, hi = self.freq.total
            n = self.to_unfinished
            if n:  # a search that didn't finish doesn't show there is none
                out.append(f"No trip to {self.dest.name} within {_mi(lo)}–{_mi(hi)} mi was found: the search didn't "
                           f"finish at {n} start{'s' if n != 1 else ''} near it.")
            else:  # true even when a level, type or avoided trail left out a trip that does reach it
                out.append(f"No trip to {self.dest.name} that fits your settings was found within {_mi(lo)}–{_mi(hi)} mi.")
            longer = [m for m in self.found_m if m > hi * 1609.344]
            shorter = [m for m in self.found_m if m < lo * 1609.344]
            if longer:  # what does exist: a trip the search did find
                out.append(f"The shortest trip to {self.dest.name} the search found is {_mi(min(longer) / 1609.344)} mi.")
            elif shorter:
                out.append(f"The longest trip to {self.dest.name} the search found is {_mi(max(shorter) / 1609.344)} mi.")
            elif self.return_m is not None and self.return_m > hi * 1609.344:
                out.append(f"The shortest way there and back from a trailhead is {_mi(self.return_m / 1609.344)} mi.")
            elif self.return_m is None:
                out.append(f"No trailhead in this area reaches {self.dest.name} on mapped trails.")
        if self.no_elevation:
            out.append(NO_ELEVATION)
        if self.timed_out:
            n = self.timed_out
            out.append(f"{n} trailhead{'s' if n != 1 else ''} ran out of search time before finding a trip.")
        if self.failed_starts:
            n = self.failed_starts
            out.append(f"{n} trailhead{'s' if n != 1 else ''} couldn't be searched.")
        return out


class FeedService:
    def __init__(self, app, clock=time.monotonic, plan=None):
        self.app, self.clock = app, clock
        self._plan = plan or self._plan_start
        self._feeds: dict[str, Feed] = {}
        self._by_user: dict[str, str] = {}
        self._cache: OrderedDict[tuple, list[list[dict]]] = OrderedDict()
        self._lock = threading.RLock()
        self._wake = threading.Condition(self._lock)
        self._thread: threading.Thread | None = None

    # --- the engine, one start ---

    def _plan_start(self, feed: Feed, start: dict) -> PlanResult:
        from backcountry.api.endpoints import _index_for, _park
        from backcountry.planning import plan_trip

        app, loaded = self.app, feed.loaded
        req = feed.freq.for_start(str(start["id"]), destination=not start.get("nearby"), to=start.get("to"))
        raw_dir = app.state.settings.raw_dir
        with _index_for(app, req.destination) as con:
            # a feed to a place plans every start on the graph split at it, so a nearby trip that walks there too
            # shares its edges with the trips to it, and is caught as their near-copy
            tg = feed.dest.graph if feed.dest is not None else loaded.tg
            return plan_trip(loaded.region, loaded.raw, tg, req, dem=loaded.dem, raw_dir=raw_dir, index=con,
                             feature_index=loaded.feature_index(raw_dir), names=loaded.names(),
                             park=_park(app, loaded), max_seconds=START_SECONDS)

    # --- feeds ---

    def _expire(self) -> None:
        now = self.clock()
        for feed_id in [f for f, feed in self._feeds.items() if now - feed.last_read > FEED_TTL_S]:
            self._drop(feed_id)

    def _drop(self, feed_id: str) -> None:
        feed = self._feeds.pop(feed_id, None)
        if feed is not None and self._by_user.get(feed.user) == feed_id:
            del self._by_user[feed.user]

    def _destination(self, loaded, freq: FeedRequest):
        """The feed's place, resolved on the area's graph split at it (its `graph`); None without one."""
        if freq.destination is None:
            return None
        from backcountry.api.endpoints import _index_for
        from backcountry.destination import resolve, trail_spots, with_stop

        with _index_for(self.app, freq.destination) as con:
            tg = with_stop(loaded.tg, con, freq.destination)
            dest = resolve(con, tg, freq.destination)
            spots = trail_spots(tg, con, dest)
            for spot in spots:
                spot["node"] = resolve(con, tg, spot["ref"]).node
        dest.graph, dest.spots = tg, [s for s in spots if s["node"] is not None]
        return dest

    def create(self, user: str | None, loaded, freq: FeedRequest, data_version: str) -> dict:
        user = user or LOCAL
        key = (loaded.region.id, data_version, freq.key(), ENGINE_VERSION)
        dest = self._destination(loaded, freq)  # outside the lock: it reads the index
        with self._lock:
            self._expire()
            old = self._by_user.get(user)
            if old is not None:
                self._drop(old)  # one active feed per person: a new one replaces the old
            feed = Feed(secrets.token_hex(16), user, loaded, freq, key, self.clock, dest=dest)
            cached = self._cache.get(key)
            if cached is not None:
                self._cache.move_to_end(key)
                feed.pages.pages = [list(page) for page in cached["pages"]]
                feed.pages.done = True
                feed.kept = feed.pages.published()
                feed.searched, feed.status, feed.loaded = cached["searched"], "done", None
                if feed.dest is not None:
                    feed.dest.graph = None
                feed.timed_out = cached.get("timed_out", 0)
                feed.to_unfinished = cached.get("to_unfinished", 0)
                feed.found_m = list(cached.get("found_m", []))
            self._feeds[feed.id] = feed
            self._by_user[user] = feed.id
        if feed.status == "searching":
            self._kick(feed)
        return self.page(feed.id, user, 1)

    def _get(self, feed_id: str, user: str | None) -> Feed:
        feed = self._feeds.get(feed_id) if isinstance(feed_id, str) else None
        if feed is None or feed.user != (user or LOCAL):
            raise NotFound("No such feed (it may have expired).")
        return feed

    def page(self, feed_id: str, user: str | None, page: int) -> dict:
        with self._lock:
            self._expire()
            feed = self._get(feed_id, user)
            feed.last_read = self.clock()
            feed.furthest = max(feed.furthest, page)
            if feed.status == "paused" and not feed.target_ready():  # asked for more, or read again after idling
                feed.status = "searching"
        if feed.status == "searching":
            self._kick(feed)
        with self._lock:
            return self._view(feed, page)

    def _view(self, feed: Feed, page: int) -> dict:
        pages = [p for p in feed.pages.pages if p]
        trips = pages[page - 1] if 0 < page <= len(pages) else []
        if len(pages) > page:
            more = "yes"
        elif feed.status in ("done", "failed"):
            more = "no"
        else:
            more = "maybe"
        names: dict[str, int] = {}
        for trip in feed.pages.published():
            names[trip["card"]["name"]] = names.get(trip["card"]["name"], 0) + 1
        return {"feed_id": feed.id, "region": feed.region, "region_name": feed.region_name,
                "status": feed.status, "page": page, "trips": [self._card(t, names) for t in trips],
                "pages_ready": feed.pages.full_pages(), "more": more,
                "starts": {"searched": feed.searched, "total": len(feed.starts)}, "notes": feed.notes(),
                "message": feed.message,
                "destination": None if feed.dest is None else {
                    "name": feed.dest.name, "kind": feed.dest.kind, "center": list(feed.dest.center),
                    "bbox": list(feed.dest.bbox)}}

    @staticmethod
    def _card(trip: dict, names: dict) -> dict:
        card = trip["card"]
        name = card["name"]
        if names.get(name, 0) > 1:  # two trips with the same name get their miles added
            from backcountry.feed import M_PER_MI, _mi

            name = f"{name}, {_mi(card['length_m'] / M_PER_MI)} mi"
        return {"trip_id": trip["id"]} | card | {"name": name}

    def open(self, feed_id: str, trip_id: str, user: str | None) -> dict:
        """The trip as an ordinary saved run, owned by the caller. Opening twice returns the same run."""
        runs = self.app.state.runs
        with self._lock:
            feed = self._get(feed_id, user)
            feed.last_read = self.clock()
            trip = next((t for t in feed.pages.published() if t["id"] == trip_id), None)
            if trip is None:
                raise NotFound("No such trip in this feed.")
            if trip_id in feed.opened:
                try:
                    return runs.load(feed.opened[trip_id])
                except NotFound:  # its run was deleted since: save the trip again
                    del feed.opened[trip_id]
            run = json.loads(zlib.decompress(trip["run"]))
            run["run_id"] = runs.new_id()
            if user is not None:
                run["owner"] = user
            runs.save(run)
            feed.opened[trip_id] = run["run_id"]
            return run

    def regions_in_use(self) -> set[str]:
        with self._lock:
            self._expire()  # a feed nobody read for an hour no longer holds its area
            return {f.region for f in self._feeds.values() if f.status in ("searching", "paused")}

    # --- the worker ---

    def _kick(self, feed: Feed) -> None:
        if not self.app.state.settings.area_thread:
            self._drain(feed)  # tests: synchronous
            return
        with self._lock:
            if self._thread is None or not self._thread.is_alive():
                self._thread = threading.Thread(target=self._work, daemon=True, name="feeds")
                self._thread.start()
            self._wake.notify_all()

    def _drain(self, feed: Feed) -> None:
        while self._step(feed):
            pass

    def _next(self) -> Feed | None:
        searching = [f for f in self._feeds.values() if f.status == "searching"]
        return max(searching, key=lambda f: f.last_read, default=None)  # the feed someone is reading goes first

    def _work(self) -> None:
        while True:
            with self._lock:
                self._expire()
                feed = self._next()
                if feed is None:
                    self._wake.wait(timeout=60)
                    continue
            if self.app.state.plans.running() > 0:  # someone is planning a trip: they go first
                time.sleep(WAIT_S)
                continue
            try:
                self._step(feed)
            except Exception:  # never let one feed stop the worker
                log.exception("feed worker failed")
                with self._lock:
                    feed.status, feed.message = "failed", FAILED

    def _step(self, feed: Feed) -> bool:
        """Search the feed's next start and place its trips. True while there is more to do right now."""
        with self._lock:
            self._expire()
            if feed.status != "searching" or self._feeds.get(feed.id) is not feed:
                return False
            if self.clock() - feed.last_read > IDLE_S:
                feed.status = "paused"  # nobody is reading it: reading it again resumes the search
                return False
            if feed.searched >= len(feed.starts):
                self._finish(feed)
                return False
            start = feed.starts[feed.searched]
            if start.get("nearby") and not feed.flushed:
                feed.pages.flush()  # the trips to the place that waited go on pages before the first nearby trip
                feed.flushed = True
        start_id = str(start["id"])
        try:
            result = self._plan(feed, start)
        except Exception:
            log.warning("feed start failed in %s", feed.region, exc_info=True)  # no person, start or settings here
            result = None
        batch = None if result is None else self._trips(feed, result, start_id)  # outside the lock: it takes a while
        with self._lock:
            if self._feeds.get(feed.id) is not feed:
                return False  # replaced or expired while it searched
            feed.searched += 1
            # a trailhead searched for several spots and the trail is counted once in these notes
            if not start.get("nearby") and (batch is None or (not batch and result.report.get("truncated"))):
                feed.to_unfinished += feed.count("to_unfinished", start_id)
            if not start.get("nearby") and result is not None and feed.dest is not None:
                lo, hi = feed.freq.total
                feed.found_m += [c.length_m for c in result.report["candidates"]
                                 if not lo * 1609.344 - 1 <= c.length_m <= hi * 1609.344 + 1]
            if batch is None:
                feed.failed_starts += feed.count("failed_starts", start_id)
            else:
                if not batch and result.report.get("truncated"):
                    feed.timed_out += feed.count("timed_out", start_id)
                self._place(feed, batch)
            # published trips count too: one a held-back trip beat is still on its page. Stopping here, in the step
            # that reached 50, means the trim in _finish only takes trips nobody has been shown yet.
            if (feed.searched >= len(feed.starts) or len(feed.live()) >= MAX_TRIPS
                    or len(feed.pages.published()) >= MAX_TRIPS):
                self._finish(feed)
                return False
            if feed.target_ready():
                feed.status = "paused"
                return False
            return True

    @staticmethod
    def _trips(feed: Feed, result: PlanResult, start_id: str) -> list[dict]:
        """The start's candidates as feed trips. One that can't be built is left out, not the whole start. Searched
        without the feed's place: nearby trips."""
        start_nearby = feed.freq.destination is not None and result.request.destination is None
        # a named place on the picked trail: trips to different places on one trail are never copies
        spot = result.request.destination if result.request.destination != feed.freq.destination else None
        at = next((s["node"] for s in (feed.dest.spots if feed.dest is not None else []) if s["ref"] == spot), None)
        out = []
        for c in result.report["candidates"]:
            try:
                trip = make_trip(c, result, feed.loaded, feed.freq, start_id, nearby=bool(start_nearby))
            except Exception:
                log.warning("feed trip couldn't be built in %s", feed.region, exc_info=True)
                continue
            if trip is not None:
                # only a trip turning around at the spot is one to it; one going on past it is a trail trip
                out.append(dict(trip, to=spot if at is not None and getattr(c, "turnaround", None) == at else None))
        return out

    def _place(self, feed: Feed, batch: list[dict]) -> None:
        """Keep each trip unless a trip it shares half its length with is at least as good. A worse near-copy nobody
        has seen yet (waiting or held back) is replaced; one already published stays on its page, and the better
        trip is held back to take its place when the feed is cached."""
        for trip in sorted(batch, key=lambda t: t["rank"]):
            published = {id(t) for t in feed.pages.published()}
            # a trip to a named place on the picked trail is weighed only against trips to that place: a shorter
            # one to Arch Rock lies inside the one to Alum Cave. A trip on the trail is weighed against all
            copies = [k for k in feed.kept if (not trip.get("to") or k.get("to") == trip["to"])
                      and overlap(trip["keys"], k["keys"], trip["lengths"] | k["lengths"]) >= MAX_OVERLAP]
            if any(k["rank"] <= trip["rank"] for k in copies):
                continue
            seen = False
            for k in copies:
                if id(k) in published:
                    k["beaten"], seen = True, True
                    continue
                feed.kept.remove(k)
                if k in feed.pages.waiting:
                    feed.pages.waiting.remove(k)
                if k in feed.held:
                    feed.held.remove(k)
            trip["id"] = secrets.token_hex(8)
            feed.kept.append(trip)
            if seen:
                feed.held.append(trip)
            else:
                feed.pages.add(trip)

    def _finish(self, feed: Feed) -> None:
        feed.pages.finish(limit=MAX_TRIPS)
        feed.status, feed.loaded = "done", None  # let go of the area: the area store's limits can evict it now
        if feed.dest is not None:
            feed.dest.graph = None  # ...and of its copy split at the place
        if feed.failed_starts:
            return  # a gap isn't kept for the next person: they get a fresh search
        ranked = Pages()
        for trip in sorted(feed.live(), key=lambda t: t["rank"]):
            if trip["card"].get("nearby") and not ranked.flushed:
                ranked.flush()  # still every trip to the place first
            ranked.add(dict(trip, beaten=False))
        ranked.finish(limit=MAX_TRIPS)
        # the next person gets the whole feed ranked, with the starts really searched; this one keeps its order
        self._cache[feed.key] = {"pages": ranked.pages, "searched": feed.searched, "timed_out": feed.timed_out,
                                 "to_unfinished": feed.to_unfinished, "found_m": list(feed.found_m)}
        self._cache.move_to_end(feed.key)
        while len(self._cache) > CACHE_SIZE:
            self._cache.popitem(last=False)
