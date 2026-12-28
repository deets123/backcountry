"""The area feed's pure pieces (contract: docs/superpowers/specs/2026-12-23-redesign-backend-contract.md, section 1).

Trip names, the simplified card line and profile, misses in plain words, the feed's request, and how trips are placed
on pages. Nothing here searches or scores; the engine's `plan_trip` does that, one start at a time.
"""

import json
import re
from dataclasses import asdict, dataclass

KIND_WORDS = {"loop": "loop", "lollipop": "lollipop", "out_and_back": "out and back", "one_way": "one way"}
_TRAIL_WORD = re.compile(r"\s*\bTrail\b\s*", re.IGNORECASE)


def _short(name: str) -> str:
    """A trail's name without the word "Trail": "Red Creek Trail" -> "Red Creek"."""
    return re.sub(r"\s+", " ", _TRAIL_WORD.sub(" ", name)).strip() or name.strip()


def trip_name(kind: str, edges: list[dict], start_name: str | None, destination_name: str | None) -> str:
    """The contract's naming rule: the destination; else the two longest named trails that aren't roads (lengths of
    the same trail added); else "Loop from <start>", or "Unnamed loop" when the start has no name."""
    word = KIND_WORDS.get(kind, kind.replace("_", " "))
    if destination_name:
        return f"{destination_name} {word}"
    lengths: dict[str, float] = {}
    for d in edges:
        if d.get("is_road") or not (d.get("name") or "").strip():
            continue
        short = _short(d["name"])
        lengths[short] = lengths.get(short, 0.0) + float(d.get("length_m") or 0.0)
    named = sorted(lengths, key=lambda n: (-lengths[n], n))[:2]
    if named:
        return f"{' and '.join(named)} {word}"
    if start_name:
        return f"{word[0].upper()}{word[1:]} from {start_name}"
    return f"Unnamed {word}"


# --- the card: a simplified line and profile -----------------------------------------------------

MAX_LINE_POINTS = 200  # the whole trip's line on a card
LINE_TOLERANCE_M = 15.0
MAX_PROFILE_POINTS = 120  # the whole trip's elevation strip


def _piece(line, a: float, b: float) -> list[tuple[float, float]]:
    """The route's own vertices between a and b meters, with the two cut points (the engine's day ends) added."""
    from shapely.ops import substring

    part = substring(line, a, b)
    coords = list(part.coords)
    return coords if len(coords) >= 2 else coords * 2


def card_line(line_utm, crs: str, spans: list[tuple[float, float]]) -> list[list[list[float]]]:
    """Each day's line as [lon, lat] points: Douglas-Peucker on the route's own vertices, so every point is one of
    them (or a day end) and the line stays within 15 m of the route. If the whole trip still has more than 200
    points the tolerance grows until it fits; that is the only time it is looser than 15 m."""
    from pyproj import Transformer
    from shapely.geometry import LineString

    pieces = [_piece(line_utm, a, b) for a, b in spans]
    tol = LINE_TOLERANCE_M
    while True:
        thinned = [list(LineString(p).simplify(tol, preserve_topology=False).coords) if p[0] != p[-1] or len(p) > 2
                   else p for p in pieces]
        thinned = [t if len(t) >= 2 else [p[0], p[-1]] for t, p in zip(thinned, pieces)]
        if sum(len(t) for t in thinned) <= MAX_LINE_POINTS or tol > 5000:
            break
        tol *= 1.5
    to_ll = Transformer.from_crs(crs, "EPSG:4326", always_xy=True)
    return [[[round(c, 6) for c in to_ll.transform(x, y)] for x, y in t] for t in thinned]


def card_profile(profile: dict | None, spans: list[tuple[float, float]]) -> list[list[list]]:
    """Each day's elevation as [meters from the trip's start, feet], at most 120 points for the trip. Each day keeps
    its two ends; the rest are shared out by length. Feet are null where the engine has no elevation."""
    import numpy as np

    from backcountry.elevation import FT_PER_M

    total = sum(b - a for a, b in spans) or 1.0
    spare = max(0, MAX_PROFILE_POINTS - 2 * len(spans))
    d = np.asarray(profile["d_m"], dtype=float) if profile else None
    z = list(profile["z_m"]) if profile else None
    known = z is not None and len(z) > 0 and None not in z
    za = np.asarray(z, dtype=float) if known else None  # once, not for every point

    def feet(at: float):
        if d is None or not len(d):
            return None
        if known:
            return round(float(np.interp(at, d, za)) * FT_PER_M)
        near = z[int(np.argmin(np.abs(d - at)))]
        return None if near is None else round(near * FT_PER_M)

    out = []
    nothing = z is None or all(v is None for v in z)
    for a, b in spans:
        n = 2 if nothing else 2 + int(spare * (b - a) / total)
        out.append([[round(float(at)), feet(float(at))] for at in np.linspace(a, b, n)])
    return out


# --- misses: the plan's violations in plain words -------------------------------------------------

M_PER_MI = 1609.344
_DAY_MILES = re.compile(r"^Day (\d+): ([\d.]+) mi is (over|under) (?:your|the) ([\d.]+) mi .*$")
_DAY_GAIN = re.compile(r"^Day (\d+): ([\d,]+) ft of climbing is over (?:your|the) ([\d,]+) ft .*$")


def _mi(x: float) -> str:
    text = f"{x:.1f}"
    return text[:-2] if text.endswith(".0") else text


def _apart(x: float, limit: float) -> str:
    """x in miles, with a second decimal when one would read the same as the limit ("5.96", not "6")."""
    return f"{x:.2f}" if _mi(x) == _mi(limit) else _mi(x)


def misses(violations: list[str], length_m: float, total_mi: tuple[float, float], gain_ft: float | None,
           max_gain_day: float | None, day_hike: bool = True) -> list[str]:
    """What doesn't fit the settings, in plain words: the day plan's violations reworded, then a day hike's miles
    when the search had to widen and its climbing over the cap. Unknown climbing is never a miss."""
    out = []
    for v in violations:
        m = _DAY_MILES.match(v)
        g = _DAY_GAIN.match(v)
        if m:
            out.append(f"Day {m[1]} is {_apart(float(m[2]), float(m[4]))} mi, {m[3]} your {_mi(float(m[4]))} mi")
        elif g:
            out.append(f"Day {g[1]} climbs {g[2]} ft, over your {g[3]} ft")
        else:
            out.append(v)
    miles = length_m / M_PER_MI
    lo, hi = total_mi
    if day_hike and miles > hi + 0.005:  # a backpacking total is daily x days, not typed: its days say it
        out.append(f"It's {_apart(miles, hi)} mi, over your {_mi(hi)} mi")
    elif day_hike and miles < lo - 0.005:
        out.append(f"It's {_apart(miles, lo)} mi, under your {_mi(lo)} mi")
    if day_hike and gain_ft is not None and max_gain_day is not None and gain_ft > max_gain_day:
        out.append(f"It climbs {gain_ft:,.0f} ft, over your {max_gain_day:,.0f} ft")
    return out


# --- the feed's request -------------------------------------------------------------------------

FEED_KINDS = ("day_hike", "backpacking")
FEED_TYPES = ("any", "loop", "lollipop", "out_and_back")
PER_START = 4  # trips asked of each start; at most 2 of them reach one page


@dataclass(frozen=True)
class FeedRequest:
    """The feed's settings, checked. `for_start` makes the engine's request for one trailhead."""
    kind: str
    total: tuple[float, float]
    nights: int | None
    daily: tuple[float, float] | None
    levels: tuple[str, ...]
    type: str
    max_gain_day: float | None
    no_roads: bool
    avoid_permit: bool
    camps_at_sites: bool
    must_visit: tuple[str, ...]
    avoid: tuple[str, ...]
    destination: str | None

    @classmethod
    def from_dict(cls, data) -> "FeedRequest":
        from backcountry.planning import LEVELS, RequestError, _flag, _is_int, _number, _strings, parse_range

        if not isinstance(data, dict):
            raise RequestError("kind", "The feed's settings must be a JSON object.")
        kind = data.get("kind")
        if kind not in FEED_KINDS:
            raise RequestError("kind", "kind must be day_hike or backpacking")
        if kind == "backpacking":
            nights = data.get("nights")
            if not _is_int(nights) or nights < 1:
                raise RequestError("nights", "Backpacking needs nights: a whole number of at least 1.")
            if data.get("daily") is None:
                raise RequestError("daily", "Backpacking needs miles per day, e.g. [6, 11].")
            daily = parse_range(data["daily"], "daily")
            total = (daily[0] * (nights + 1), daily[1] * (nights + 1))
        else:
            if data.get("total") is None:
                raise RequestError("total", "A day hike needs total miles, e.g. [5, 10].")
            nights, daily, total = None, None, parse_range(data["total"], "total")
        levels = data.get("levels") or []
        if not isinstance(levels, list) or any(lv not in LEVELS for lv in levels):
            raise RequestError("levels", "levels must be a list of easy, moderate, hard or strenuous")
        type_ = data.get("type") or "any"
        if type_ == "one_way":
            raise RequestError("type", "One-way trips need a finish: plan them from a trailhead.")
        if type_ not in FEED_TYPES:
            raise RequestError("type", "type must be any, loop, lollipop or out_and_back")
        destination = data.get("destination")
        if destination is not None:
            from backcountry.destination import check_ref

            destination = check_ref(destination)
        return cls(kind=kind, total=total, nights=nights, daily=daily, levels=tuple(sorted(set(levels), key=LEVELS.index)),
                   type=type_, max_gain_day=_number(data, "max_gain_day", None), no_roads=_flag(data, "no_roads"),
                   avoid_permit=_flag(data, "avoid_permit"), camps_at_sites=_flag(data, "camps_at_sites"),
                   must_visit=tuple(_strings(data, "must_visit")), avoid=tuple(_strings(data, "avoid")),
                   destination=destination)

    @property
    def day_hike(self) -> bool:
        return self.kind == "day_hike"

    def for_start(self, trailhead: str, destination: bool = True, to: str | None = None):
        """The engine's request for one start: the same settings, a few trips to choose from. destination=False:
        a nearby trip, which doesn't have to reach the place; `to`: a named place on the picked trail instead."""
        from backcountry.planning import GenerateRequest

        body = {"trailhead": trailhead, "total": list(self.total), "nights": self.nights,
                "daily": list(self.daily) if self.daily else None, "max_gain_day": self.max_gain_day, "type": self.type,
                "count": PER_START, "no_roads": self.no_roads, "avoid_permit": self.avoid_permit,
                "camps_at_sites": self.camps_at_sites, "must_visit": list(self.must_visit), "avoid": list(self.avoid),
                "destination": (to or self.destination) if destination else None}
        return GenerateRequest.from_dict(body)

    def key(self) -> str:
        """The same settings give the same text (the cache key's settings part)."""
        return json.dumps(asdict(self), sort_keys=True)


# --- pages -------------------------------------------------------------------------------------

PAGE_SIZE = 10
PER_PAGE_START = 2


class Pages:
    """Trips placed on pages as they are found. A placed trip never moves: new trips go on the last page or a new one.
    A page holds at most `per_start` trips from one start; a trip that doesn't fit waits (best first) for the next
    page. Trips are dicts with "start" and "rank"."""

    def __init__(self, size: int = PAGE_SIZE, per_start: int = PER_PAGE_START):
        self.size, self.per_start = size, per_start
        self.pages: list[list[dict]] = []
        self.waiting: list[dict] = []
        self.done = False
        self.flushed = False

    def _fits(self, page: list[dict], trip: dict) -> bool:
        return len(page) < self.size and sum(1 for x in page if x["start"] == trip["start"]) < self.per_start

    def _fill(self, page: list[dict]) -> int:
        placed = 0
        for trip in list(self.waiting):
            if self._fits(page, trip):
                page.append(trip)
                self.waiting.remove(trip)
                placed += 1
        return placed

    def _open(self) -> list[dict]:
        page: list[dict] = []
        self.pages.append(page)
        self._fill(page)
        return page

    def _wait(self, trip: dict) -> None:
        at = next((i for i, w in enumerate(self.waiting) if w["rank"] > trip["rank"]), len(self.waiting))
        self.waiting.insert(at, trip)

    def add(self, trip: dict) -> None:
        page = self.pages[-1] if self.pages else self._open()
        while len(page) >= self.size:
            page = self._open()
        if self._fits(page, trip):
            page.append(trip)
        else:
            self._wait(trip)

    def flush(self) -> None:
        """Place every trip that waited, on new pages as needed (still at most `per_start` from one start on a
        page), so that every trip added after it comes after them."""
        while self.waiting:
            if self.pages and self._fill(self.pages[-1]):
                continue
            if not self._open():
                break
        self.waiting = []
        self.flushed = True

    def finish(self, limit: int | None = None) -> None:
        """No more trips are coming: place what waited (see flush)."""
        self.flush()
        if limit is not None:
            keep = limit
            for page in self.pages:
                del page[keep:]
                keep = max(0, keep - len(page))
        self.pages = [p for p in self.pages if p]
        self.done = True

    def published(self) -> list[dict]:
        return [trip for page in self.pages for trip in page]

    def full_pages(self) -> int:
        """Pages ready to read: full ones, or every page once the search is done."""
        return len([p for p in self.pages if p]) if self.done else sum(1 for p in self.pages if len(p) >= self.size)
