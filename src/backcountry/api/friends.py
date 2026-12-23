"""Friends (beta mode): who is friends with whom, each person's saved trips, and the display names Tailscale sent.

Three small JSON files in data/beta, readable by hand:
- friends.json: {"friends": [[a, b], ...], "requests": [{"from", "to", "at", "declined"?}, ...]}
- trips.json:   {login: {trip_id: {"run_id", "n", "name", "visible", "saved_at"}}}
- names.json:   {login: display name}

The rules for what a friend may see live here too, so every route asks the same functions:
- `friends_of`: accepted friends who are still allowed on the beta (a removal takes effect at once);
- `can_view_trip`: your own trips, or a visible trip of a current friend;
- `shareable_candidate`: the one route option a friend sees, downloads or copies (never more than that);
- `copied_run`: a friend's trip made into an ordinary run of the copier's, carrying only what's on its map.
"""
from __future__ import annotations

import json
import logging
import os
import re
import threading
from datetime import datetime, timezone
from pathlib import Path

from backcountry.api.beta import normalize_login
from backcountry.planning import KINDS
from backcountry.scoring import M_PER_MI

MAX_FRIENDS = 20
MAX_OUTGOING = 20
MAX_TRIPS = 200
MAX_NAME = 120

TRIP_ID = re.compile(r"^\d{8}T\d{6}Z-(?:[0-9a-f]{4}|[A-Za-z0-9_-]{12})-\d{1,2}$")
_EMAIL = re.compile(r"^[^@\s/]+@[^@\s/]+\.[^@\s/]+$")
log = logging.getLogger("backcountry.api")


class LimitError(ValueError):
    """Over one of the limits above (HTTP 400, the message says which)."""


def valid_email(raw) -> str | None:
    """A login someone typed, normalised, or None when it doesn't look like an email."""
    if not isinstance(raw, str):
        return None
    login = normalize_login(raw)
    if not login or len(login) > 254 or not _EMAIL.match(login):
        return None
    return login


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class _JsonFile:
    """One JSON object on disk, written whole (tmp file then rename) under a lock. Unreadable means empty."""

    def __init__(self, path: Path):
        self.path = Path(path)
        self._lock = threading.Lock()

    def _read(self) -> dict:
        try:
            data = json.loads(self.path.read_text())
        except FileNotFoundError:
            return {}
        except (ValueError, OSError):
            log.warning("%s unreadable; treating it as empty", self.path.name)
            return {}
        return data if isinstance(data, dict) else {}

    def _write(self, data: dict) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, indent=1, sort_keys=True))
        os.replace(tmp, self.path)


class FriendStore(_JsonFile):
    """Friend requests and friendships. A declined request stays in the sender's list as pending (so nobody can tell
    a "no" from a stranger), and disappears for the person who declined it."""

    def _load(self) -> tuple[list, list]:
        data = self._read()
        pairs = [p for p in data.get("friends", []) if isinstance(p, list) and len(p) == 2]
        reqs = [r for r in data.get("requests", []) if isinstance(r, dict) and r.get("from") and r.get("to")]
        return pairs, reqs

    def _save(self, pairs: list, reqs: list) -> None:
        self._write({"friends": pairs, "requests": reqs})

    @staticmethod
    def _pair(a: str, b: str) -> list:
        return sorted([a, b])

    def _friends(self, pairs: list, me: str) -> set[str]:
        return {p[1] if p[0] == me else p[0] for p in pairs if me in p}

    def _befriend(self, pairs: list, reqs: list, a: str, b: str) -> list:
        """Make a and b friends; returns the requests left (none between them)."""
        if self._pair(a, b) not in pairs:
            for who in (a, b):
                if len(self._friends(pairs, who)) >= MAX_FRIENDS:
                    raise LimitError(f"You can have at most {MAX_FRIENDS} friends." if who == a
                                     else "That person already has the most friends allowed.")
            pairs.append(self._pair(a, b))
        return [r for r in reqs if {r["from"], r["to"]} != {a, b}]

    def request(self, frm: str, to: str) -> None:
        frm, to = normalize_login(frm), normalize_login(to)
        with self._lock:
            pairs, reqs = self._load()
            if self._pair(frm, to) in pairs:
                return
            if any(r["from"] == frm and r["to"] == to for r in reqs):
                return  # already pending (or declined, which looks the same to the sender)
            back = next((r for r in reqs if r["from"] == to and r["to"] == frm), None)
            if back is not None:  # they already asked: that's a yes from both
                reqs = self._befriend(pairs, reqs, frm, to)
            else:
                if sum(1 for r in reqs if r["from"] == frm) >= MAX_OUTGOING:
                    raise LimitError(f"You have {MAX_OUTGOING} requests waiting. Cancel one to send another.")
                reqs.append({"from": frm, "to": to, "at": _now()})
            self._save(pairs, reqs)

    def _incoming_req(self, reqs: list, me: str, frm: str):
        return next((r for r in reqs if r["from"] == frm and r["to"] == me and not r.get("declined")), None)

    def accept(self, me: str, frm: str) -> bool:
        me, frm = normalize_login(me), normalize_login(frm)
        with self._lock:
            pairs, reqs = self._load()
            if self._incoming_req(reqs, me, frm) is None:
                return False
            reqs = self._befriend(pairs, reqs, me, frm)
            self._save(pairs, reqs)
            return True

    def decline(self, me: str, frm: str) -> bool:
        me, frm = normalize_login(me), normalize_login(frm)
        with self._lock:
            pairs, reqs = self._load()
            r = self._incoming_req(reqs, me, frm)
            if r is None:
                return False
            r["declined"] = True
            self._save(pairs, reqs)
            return True

    def cancel(self, me: str, to: str) -> bool:
        me, to = normalize_login(me), normalize_login(to)
        with self._lock:
            pairs, reqs = self._load()
            left = [r for r in reqs if not (r["from"] == me and r["to"] == to)]
            if len(left) == len(reqs):
                return False
            self._save(pairs, left)
            return True

    def unfriend(self, me: str, other: str) -> bool:
        me, other = normalize_login(me), normalize_login(other)
        with self._lock:
            pairs, reqs = self._load()
            if self._pair(me, other) not in pairs:
                return False
            pairs.remove(self._pair(me, other))
            self._save(pairs, reqs)
            return True

    def friends(self, me: str) -> set[str]:
        return self._friends(self._load()[0], normalize_login(me))

    def incoming(self, me: str) -> list[str]:
        me = normalize_login(me)
        return sorted(r["from"] for r in self._load()[1] if r["to"] == me and not r.get("declined"))

    def outgoing(self, me: str) -> list[str]:
        me = normalize_login(me)
        return sorted(r["to"] for r in self._load()[1] if r["from"] == me)


class TripStore(_JsonFile):
    """Each person's saved trips (the server's "My trips"). The run itself lives in the run store."""

    def put(self, user: str, trip_id: str, run_id: str, n: int, name: str, visible: bool | None,
            if_new: bool = True) -> dict:
        """Record a trip. `visible` None keeps what's there, or `if_new` for a new trip (True by default; a phone
        uploading a trip saved before friends existed asks for False, without hiding one already shared)."""
        user = normalize_login(user)
        name = (name or "").strip()[:MAX_NAME].strip()
        with self._lock:
            data = self._read()
            mine = data.setdefault(user, {})
            old = mine.get(trip_id)
            if old is None and len(mine) >= MAX_TRIPS:
                raise LimitError(f"You can keep at most {MAX_TRIPS} trips. Delete one to save another.")
            entry = {"run_id": run_id, "n": n, "name": name,
                     "visible": (old["visible"] if old else bool(if_new)) if visible is None else bool(visible),
                     "saved_at": _now()}
            mine[trip_id] = entry
            self._write(data)
            return dict(entry)

    def set_visible(self, user: str, trip_id: str, visible: bool) -> bool:
        user = normalize_login(user)
        with self._lock:
            data = self._read()
            entry = data.get(user, {}).get(trip_id)
            if entry is None:
                return False
            entry["visible"] = bool(visible)
            self._write(data)
            return True

    def delete(self, user: str, trip_id: str) -> bool:
        user = normalize_login(user)
        with self._lock:
            data = self._read()
            if trip_id not in data.get(user, {}):
                return False
            del data[user][trip_id]
            self._write(data)
            return True

    def of(self, user: str) -> dict[str, dict]:
        mine = self._read().get(normalize_login(user) or "", {})
        return {k: v for k, v in mine.items() if isinstance(v, dict)}

    def get(self, user: str, trip_id: str) -> dict | None:
        return self.of(user).get(trip_id)


class NameBook(_JsonFile):
    """The display name Tailscale last sent for each login (shown to their friends)."""

    def see(self, login: str | None, name: str | None) -> None:
        login = normalize_login(login)
        name = (name or "").strip()[:MAX_NAME]
        if not login or not name:
            return
        with self._lock:
            data = self._read()
            if data.get(login) != name:
                data[login] = name
                self._write(data)

    def name(self, login: str | None) -> str | None:
        value = self._read().get(normalize_login(login) or "")
        return value if isinstance(value, str) else None


def friends_of(store: FriendStore, allowlist, me: str) -> set[str]:
    """Accepted friends who are still allowed on the beta (a removed person vanishes at once, and comes back if
    re-added: the friendship itself is kept)."""
    me = normalize_login(me)
    return {f for f in store.friends(me) if f != me and allowlist.allowed(f)}


def can_view_trip(store: FriendStore, allowlist, viewer: str, owner: str, entry: dict) -> bool:
    viewer, owner = normalize_login(viewer), normalize_login(owner)
    if viewer == owner:
        return True
    return bool(entry.get("visible")) and allowlist.allowed(viewer) and owner in friends_of(store, allowlist, viewer)


def _days(c: dict) -> list[dict]:
    return [d for d in ((c.get("plan") or {}).get("days") or []) if isinstance(d, dict)]


def shareable_candidate(c: dict) -> dict:
    """The route option as a friend sees, downloads and copies it: everything except what was phrased against the
    planner's own request: the suggestion; the plan's day targets, constraint misses and notes about them (only the
    "elevation unknown" note stays); and its daily limits, which become the trip's actual shortest and longest
    day and its biggest climb."""
    out = {k: v for k, v in c.items() if k != "suggestion"}
    # scores measured against the planner's range, weights and day targets
    if "penalty" in out:
        out["penalty"] = 0
    if isinstance(c.get("record"), dict):
        out["record"] = dict(c["record"]) | {"penalty": 0, "days_ok": None}
    if isinstance(c.get("plan"), dict):
        plan = dict(c["plan"])
        days = _days(c)
        lengths = [d["length_m"] for d in days if isinstance(d.get("length_m"), (int, float))]
        gains = [d["gain_ft"] for d in days if isinstance(d.get("gain_ft"), (int, float))]
        plan["daily_min_m"] = min(lengths) if lengths else None
        plan["daily_max_m"] = max(lengths) if lengths else None
        plan["max_gain_ft"] = max(gains) if gains else None
        # the planner's day targets, and everything said about them, stay theirs
        plan["violations"], plan["targets"] = [], []
        plan["ok"], plan["penalty"] = True, 0
        # where the planner pinned camps or asked for known sites is theirs too
        plan["camps"] = [dict(cp) | {"pinned": False, "site": None} for cp in plan.get("camps") or [] if isinstance(cp, dict)]
        plan["notes"] = [n for n in plan.get("notes") or [] if isinstance(n, str) and n.startswith("elevation unknown")]
        out["plan"] = plan
    return out


def summary(run: dict, n: int) -> dict:
    c = run["candidates"][n - 1]
    return {"region": run.get("region"), "kind": c.get("kind"), "length_m": c.get("length_m"),
            "gain_ft": c.get("gain_ft"), "days": len(_days(c)) or 1}


def _range(lo_m: float, hi_m: float) -> list[float]:
    """Miles around a trip's own distances, as a request range (low < high, both above zero)."""
    lo, hi = lo_m / M_PER_MI, hi_m / M_PER_MI
    return [max(0.1, round(lo * 0.9, 1)), round(hi * 1.1, 1) + 0.1]


def copied_run(run: dict, n: int, new_id: str, owner: str, from_name: str) -> dict:
    """A friend's trip as an ordinary run of `owner`'s. Its request is rebuilt from the route itself (where it
    starts, its length, days and climbing, and a turnaround or finish that's on its map); the friend's own
    ranges, limits, camps, places to visit or avoid and search statistics never travel."""
    c = shareable_candidate(run["candidates"][n - 1])
    src_req = run.get("request") or {}
    src_search = run.get("search") or {}
    days = _days(c)
    lengths = [d["length_m"] for d in days if isinstance(d.get("length_m"), (int, float))]
    gains = [d["gain_ft"] for d in days if isinstance(d.get("gain_ft"), (int, float))]
    nights = (c.get("plan") or {}).get("nights") or None
    kind = c.get("kind") if c.get("kind") in KINDS else "any"
    has_finish, has_turn = bool(c.get("finish")), bool(c.get("turnaround"))
    request = {
        "trailhead": src_req.get("trailhead"),
        "total": _range(c.get("length_m") or 0.0, c.get("length_m") or 0.0),
        "nights": nights,
        "daily": _range(min(lengths), max(lengths)) if nights and lengths else None,
        "max_gain_day": max(gains) if gains else None,
        "type": kind, "count": 3, "no_roads": False, "road_weight": 1.0, "repeat_weight": 0.5,
        "camps": [], "camps_at_sites": False, "must_visit": [], "avoid": [], "direction": None, "days": [],
        "level": None,
        "destination": src_req.get("destination") if has_turn else None,
        "finish": src_req.get("finish") if has_finish and kind == "one_way" else None,
        "avoid_permit": False,
    }
    search = {"loops_found": 0, "lollipops_found": 0, "stems_tried": 0, "via_pairs_tried": 0, "scored": 0,
              "seconds": 0.0, "widened": False, "truncated": False, "avoided_edges": 0, "notes": [],
              "must_visit_notes": [], "copied": True}
    if has_turn and src_search.get("destination"):
        search["destination"] = src_search["destination"]
    if has_finish and src_search.get("finish"):
        search["finish"] = src_search["finish"]
    return {
        "run_id": new_id, "region": run["region"], "owner": normalize_login(owner),
        "generated_at": _now(), "request": request, "start": run.get("start"), "search": search,
        "candidates": [c | {"index": 1} | ({"record": c["record"] | {"index": 1}} if isinstance(c.get("record"), dict) else {})],
        "data_sources": run.get("data_sources", []), "data_cut": run.get("data_cut"),
        "known_gaps": run.get("known_gaps", []), "diff": None,
        "copied_from": {"name": from_name},
        # the app's level table (not the planner's): lets moved camps on the copy be rated at once
        **({"difficulty_rules": run["difficulty_rules"]} if run.get("difficulty_rules") else {}),
    }
