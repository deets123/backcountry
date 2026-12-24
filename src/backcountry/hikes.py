"""The hike log's numbers (contract section 2): a copy of one planned trip, and what someone actually walked of it.

A hike keeps its own copy of the trip (`snapshot`), so deleting the trip never changes anyone's history. Climbing
always comes from the engine's own figures: the plan's day climbing and the trip's total when it was walked as
planned, otherwise the engine's running climbing (`cumulative_gain_loss(smooth(z))`, as `split.py` uses) read at
the two ends of a stretch. It is never a sum over the thinned profile. Unknown elevation stays null.
"""
from __future__ import annotations

import math
import re
from datetime import date, datetime, timedelta, timezone

import numpy as np

from backcountry.difficulty import LEVELS
from backcountry.elevation import FT_PER_M, cumulative_gain_loss, smooth
from backcountry.feed import card_profile

KEEP_POINTS = 240  # the profile copy a hike keeps: enough for its strip and for reading climbing at any point
MAX_DAY_ENDS = 30
_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


class HikeError(ValueError):
    """A setting that can't be used (HTTP 400 on `field`)."""

    def __init__(self, field: str, message: str):
        super().__init__(message)
        self.field = field


def snapshot(run: dict, n: int, region_name: str) -> dict:
    """What a hike keeps of candidate `n` (1-based) of a saved run."""
    cands = run.get("candidates") or []
    if not isinstance(n, int) or isinstance(n, bool) or not 1 <= n <= len(cands):
        raise HikeError("candidate", f"This trip has no option {n!r}.")
    c = cands[n - 1]
    prof = c.get("profile") or {}
    d = [float(x) for x in prof.get("d_m") or []]
    z = list(prof.get("z_m") or [])
    known = bool(d) and len(z) == len(d) and None not in z and c.get("gain_ft") is not None
    g = list(cumulative_gain_loss(smooth(np.array(z, dtype=float)))[0] * FT_PER_M) if known else None
    keep = sorted(set(np.linspace(0, len(d) - 1, min(len(d), KEEP_POINTS)).round().astype(int).tolist())) if d else []
    plan = c.get("plan") or {}
    days = [{"start_m": float(day["start_m"]), "end_m": float(day["end_m"]), "length_m": day["length_m"],
             "gain_ft": day.get("gain_ft")} for day in plan.get("days") or []]
    return {"name": c.get("name") or c.get("title") or "Unnamed trip", "region": run.get("region"),
            "region_name": region_name, "kind": c.get("kind"), "level": c.get("level"),
            "length_m": c.get("length_m"), "gain_ft": c.get("gain_ft"), "days": days,
            "d_m": [round(d[i]) for i in keep],
            "z_m": [None if z[i] is None else round(float(z[i]), 1) for i in keep] if len(z) == len(d) else [None] * len(keep),
            "g_ft": [round(g[i], 1) for i in keep] if g is not None else None}


def _number(raw, field: str) -> float:
    bad = HikeError(field, f"{field} must be a number of meters.")
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        raise bad
    try:
        value = float(raw)  # a 21-digit integer from JSON doesn't fit a float
    except OverflowError:
        raise bad from None
    if not math.isfinite(value):
        raise bad
    return value


def check_dates(started, finished, today: date | None = None) -> tuple[str, str]:
    today = today or datetime.now(timezone.utc).date()
    out = []
    for field, raw in (("started_on", started), ("finished_on", finished)):
        try:
            if not isinstance(raw, str) or not _DATE.match(raw):
                raise ValueError
            out.append(date.fromisoformat(raw))
        except ValueError:
            raise HikeError(field, f"{field} must be a date like 2026-10-09.") from None
    start, finish = out
    if start > today + timedelta(days=1):
        raise HikeError("started_on", "The start can't be more than a day from now.")
    if finish < start:
        raise HikeError("finished_on", "The finish can't be before the start.")
    return start.isoformat(), finish.isoformat()


def check_walk(snap: dict, walked_m, day_ends_m) -> tuple[float | None, list[float] | None]:
    """`walked_m` and `day_ends_m` checked against the trip. Walking all of it counts as complete (None)."""
    full = float(snap["length_m"])
    walked = None
    if walked_m is not None:
        walked = _number(walked_m, "walked_m")
        if not 0 < walked <= full + 0.5:
            raise HikeError("walked_m", f"walked_m must be more than 0 and at most the trip's {full:.0f} m.")
        if walked >= full - 0.5:
            walked = None
    ends = None
    if day_ends_m is not None:
        if not isinstance(day_ends_m, list) or len(day_ends_m) > MAX_DAY_ENDS:
            raise HikeError("day_ends_m", f"day_ends_m must be a list of at most {MAX_DAY_ENDS} distances.")
        ends = [_number(x, "day_ends_m") for x in day_ends_m]
        end = walked if walked is not None else full
        if any(b <= a for a, b in zip([0.0] + ends, ends + [end])):
            raise HikeError("day_ends_m", "Each day must end after the one before, and before the end of the walk.")
    return walked, ends


def answer(hike_id: str, rec: dict, available: bool) -> dict:
    """The contract's hike answer from a stored record."""
    snap = rec["snap"]
    full = float(snap["length_m"])
    walked, ends = rec.get("walked_m"), rec.get("day_ends_m")
    end = walked if walked is not None else full
    d, g = snap["d_m"], snap["g_ft"]

    def climb(a: float, b: float):
        return None if g is None else round(float(np.interp(b, d, g) - np.interp(a, d, g)), 1)

    days = []  # (start, end, length, climbing)
    if ends is not None:
        for a, b in zip([0.0] + ends, ends + [end]):
            days.append((a, b, b - a, climb(a, b)))
    elif snap["days"]:
        for day in snap["days"]:
            a, b = day["start_m"], day["end_m"]
            if a >= end:
                break
            if b <= end + 0.5:  # walked as planned: the plan's own figures
                days.append((a, b, day["length_m"], day["gain_ft"] if g is not None else None))
            else:
                days.append((a, end, end - a, climb(a, end)))
    else:
        days.append((0.0, end, end, snap["gain_ft"] if walked is None else climb(0.0, end)))
    profiles = card_profile({"d_m": d, "z_m": snap["z_m"]} if d else None, [(a, b) for a, b, _, _ in days])
    start, finish = date.fromisoformat(rec["started_on"]), date.fromisoformat(rec["finished_on"])
    return {"hike_id": hike_id, "name": snap["name"], "region": snap["region"], "region_name": snap["region_name"],
            "kind": snap["kind"], "level": snap["level"] if walked is None else None,
            "started_on": rec["started_on"], "finished_on": rec["finished_on"], "nights": (finish - start).days,
            "complete": walked is None, "length_m": end,
            "gain_ft": snap["gain_ft"] if walked is None else climb(0.0, end),
            "days": [{"index": i + 1, "length_m": length, "gain_ft": gain, "profile": prof}
                     for i, ((_, _, length, gain), prof) in enumerate(zip(days, profiles))],
            "trip": {"run_id": rec["run_id"], "candidate": rec["candidate"], "available": available}}


def totals(hikes: list[dict]) -> dict:
    known = [h for h in hikes if h["gain_ft"] is not None]
    day_lengths = [day["length_m"] for h in hikes for day in h["days"]]
    rated = [h for h in hikes if h["level"] in LEVELS]
    hardest = max(rated, key=lambda h: (LEVELS.index(h["level"]), h["gain_ft"] if h["gain_ft"] is not None else -1),
                  default=None)
    return {"hikes": len(hikes), "length_m": sum(h["length_m"] for h in hikes),
            "gain_ft": sum(h["gain_ft"] for h in known), "gain_unknown": len(hikes) - len(known),
            "nights": sum(h["nights"] for h in hikes), "areas": len({h["region"] for h in hikes}),
            "longest_day_m": max(day_lengths, default=None),
            "hardest": {"hike_id": hardest["hike_id"], "level": hardest["level"]} if hardest else None}
