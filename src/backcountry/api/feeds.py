"""Area feeds: trips from many trailheads in one area, ranked together, 10 to a page (contract section 1).

One worker searches one start at a time with the engine's own `plan_trip`, for one feed at a time, and waits between
starts while anyone is planning a trip. A feed searches until one page past the furthest page asked for is ready,
then pauses; asking for a later page resumes it. Feeds live in memory and expire an hour after they were last read.
Finished feeds are cached (re-ranked as a whole) by area, data version, settings and engine version, holding nothing
about who asked.
"""

import copy
import logging
import secrets
import threading
import time
from collections import OrderedDict
from datetime import datetime, timezone

from backcountry.api.store import NotFound
from backcountry.feed import PAGE_SIZE, FeedRequest, Pages, card_line, card_profile, misses
from backcountry.planning import PlanResult, candidate_level
from backcountry.scoring import overlap
from backcountry.serialize import named_start, run_payload

log = logging.getLogger("backcountry.api")

FEED_TTL_S = 3600.0  # a feed expires an hour after it was last read
MAX_TRIPS = 50
MIN_STARTS = 5  # fewer trailheads and parking places than this: road junctions are searched too
START_SECONDS = 6.0  # the engine's search budget for one start; a start that hits it counts as searched
MAX_OVERLAP = 0.5  # a trip sharing half its length with a better one is dropped (the engine's overlap)
ENGINE_VERSION = "2026-12-23"  # change it when search or scoring changes, so cached feeds are built again
CACHE_SIZE = 16
WAIT_S = 0.5  # how often the worker looks again while someone is planning
NO_ELEVATION = "Levels are unknown here (no elevation data)."
FAILED = "Couldn't search this area. Try again."
LOCAL = "local"  # beta mode off: one person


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


def make_trip(c, result: PlanResult, loaded, freq: FeedRequest, start_id: str) -> dict | None:
    """A feed trip for one engine candidate: the card (contract shape, without its id), how it ranks, what it
    overlaps, and the run it opens as. None when its level isn't one asked for (unknown counts as not asked for)."""
    level = candidate_level(c)
    if freq.levels and level not in freq.levels:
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
            "days": days, "misses": missed}
    return {"card": card, "run": run, "start": start_id, "rank": (len(missed), c.penalty), "keys": set(c.keys),
            "lengths": dict(c.lengths)}


class Feed:
    def __init__(self, feed_id: str, user: str, loaded, freq: FeedRequest, key: tuple, clock):
        self.id, self.user, self.loaded, self.freq, self.key = feed_id, user, loaded, freq, key
        self.region = loaded.region.id
        self.status, self.message = "searching", None
        self.starts = usable_starts(loaded)
        self.searched = 0
        self.failed_starts = 0
        self.pages = Pages()
        self.kept: list[dict] = []  # every trip kept so far (placed or waiting): what a new one must not copy
        self.furthest = 1
        self.last_read = clock()
        self.opened: dict[str, str] = {}  # trip id -> run id

    def target_ready(self) -> bool:
        return self.pages.full_pages() >= self.furthest + 1

    def notes(self) -> list[str]:
        out = []
        if self.loaded.dem is None:
            out.append(NO_ELEVATION)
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
        req = feed.freq.for_start(str(start["id"]))
        raw_dir = app.state.settings.raw_dir
        with _index_for(app, req.destination) as con:
            return plan_trip(loaded.region, loaded.raw, loaded.tg, req, dem=loaded.dem, raw_dir=raw_dir, index=con,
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

    def create(self, user: str | None, loaded, freq: FeedRequest, data_version: str) -> dict:
        user = user or LOCAL
        key = (loaded.region.id, data_version, freq.key(), ENGINE_VERSION)
        with self._lock:
            self._expire()
            old = self._by_user.get(user)
            if old is not None:
                self._drop(old)  # one active feed per person: a new one replaces the old
            feed = Feed(secrets.token_hex(16), user, loaded, freq, key, self.clock)
            cached = self._cache.get(key)
            if cached is not None:
                self._cache.move_to_end(key)
                feed.pages.pages = [list(page) for page in cached]
                feed.pages.done = True
                feed.kept = feed.pages.published()
                feed.searched, feed.status = len(feed.starts), "done"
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
            if page > feed.furthest:
                feed.furthest = page
                if feed.status == "paused" and not feed.target_ready():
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
        elif feed.status in ("done", "failed") or page * PAGE_SIZE >= MAX_TRIPS:
            more = "no"
        else:
            more = "maybe"
        names: dict[str, int] = {}
        for trip in feed.pages.published():
            names[trip["card"]["name"]] = names.get(trip["card"]["name"], 0) + 1
        return {"feed_id": feed.id, "region": feed.region, "region_name": feed.loaded.region.name,
                "status": feed.status, "page": page, "trips": [self._card(t, names) for t in trips],
                "pages_ready": feed.pages.full_pages(), "more": more,
                "starts": {"searched": feed.searched, "total": len(feed.starts)}, "notes": feed.notes(),
                "message": feed.message}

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
                return runs.load(feed.opened[trip_id])
            run = copy.deepcopy(trip["run"])
            run["run_id"] = runs.new_id()
            if user is not None:
                run["owner"] = user
            runs.save(run)
            feed.opened[trip_id] = run["run_id"]
            return run

    def regions_in_use(self) -> set[str]:
        with self._lock:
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
            if feed.status != "searching" or self._feeds.get(feed.id) is not feed:
                return False
            if feed.searched >= len(feed.starts):
                self._finish(feed)
                return False
            start = feed.starts[feed.searched]
        try:
            result = self._plan(feed, start)
        except Exception:
            log.warning("feed start failed in %s", feed.region, exc_info=True)  # no person, start or settings here
            result = None
        with self._lock:
            if self._feeds.get(feed.id) is not feed:
                return False  # replaced or expired while it searched
            feed.searched += 1
            if result is None:
                feed.failed_starts += 1
            else:
                self._place(feed, result, str(start["id"]))
            if feed.searched >= len(feed.starts) or len(feed.kept) >= MAX_TRIPS:
                self._finish(feed)
                return False
            if feed.target_ready():
                feed.status = "paused"
                return False
            return True

    def _place(self, feed: Feed, result: PlanResult, start_id: str) -> None:
        batch = [make_trip(c, result, feed.loaded, feed.freq, start_id) for c in result.report["candidates"]]
        for trip in sorted((t for t in batch if t is not None), key=lambda t: t["rank"]):
            if any(overlap(trip["keys"], k["keys"], trip["lengths"] | k["lengths"]) >= MAX_OVERLAP for k in feed.kept):
                continue  # a near-copy of a trip already kept (and so at least as good, or already published)
            trip["id"] = secrets.token_hex(8)
            feed.kept.append(trip)
            feed.pages.add(trip)

    def _finish(self, feed: Feed) -> None:
        feed.pages.finish(limit=MAX_TRIPS)
        feed.status = "done"
        if feed.failed_starts:
            return  # a gap isn't kept for the next person: they get a fresh search
        ranked = Pages()
        for trip in sorted(feed.pages.published(), key=lambda t: t["rank"]):
            ranked.add(trip)
        ranked.finish(limit=MAX_TRIPS)
        self._cache[feed.key] = ranked.pages  # the next person gets the whole feed ranked; this one keeps its order
        self._cache.move_to_end(feed.key)
        while len(self._cache) > CACHE_SIZE:
            self._cache.popitem(last=False)
