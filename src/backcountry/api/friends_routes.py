"""Friends routes (mounted only in beta mode): friend requests, My trips, friends' trips, their GPX and copies.

Anything the caller may not see is "No trip …" (404), exactly like a trip that doesn't exist. A friend reaches only
the one route option that was shared (`friends.shareable_candidate`), never the run behind it: every /api/runs route
keeps its owner-only rule.
"""
from __future__ import annotations

import re

from fastapi import APIRouter, Request
from fastapi.responses import Response

from backcountry.api import beta
from backcountry.api import friends as fr
from backcountry.api.store import NotFound
from backcountry.planning import RequestError
from backcountry.serialize import build_gpx, day_gpx

router = APIRouter(prefix="/api")


def _me(request: Request) -> str:
    return beta.user_of(request)


def _who(request: Request, login: str) -> dict:
    name = request.app.state.names.name(login)
    return {"login": login} | ({"name": name} if name else {})


def _login(raw) -> str:
    login = fr.valid_email(raw)
    if login is None:
        raise RequestError("login", "That doesn't look like an email address.")
    return login


def _no_trip(trip_id) -> NotFound:
    return NotFound(f"No trip {trip_id!r}")


def _trip_parts(trip_id: str) -> tuple[str, int]:
    if not isinstance(trip_id, str) or not fr.TRIP_ID.match(trip_id):
        raise _no_trip(trip_id)
    run_id, n = trip_id.rsplit("-", 1)
    return run_id, int(n)


def _load(request: Request, run_id: str):
    try:
        return request.app.state.runs.load(run_id)
    except (NotFound, FileNotFoundError, ValueError):
        return None


def _summary(request: Request, entry: dict, owner: str):
    """The trip's summary, or None when its run is gone or isn't the owner's."""
    run = _load(request, entry.get("run_id"))
    n = entry.get("n")
    if run is None or not isinstance(n, int) or not 1 <= n <= len(run.get("candidates", [])):
        return None
    if beta.owner_of(request.app.state.settings, run) != owner:
        return None
    return fr.summary(run, n)


# --- friends ----------------------------------------------------------------------------------------------------------


@router.get("/friends")
def list_friends(request: Request):
    me, st = _me(request), request.app.state
    allow = st.allowlist
    return {"friends": [_who(request, f) for f in sorted(fr.friends_of(st.friends, allow, me))],
            "incoming": [_who(request, f) for f in st.friends.incoming(me) if allow.allowed(f)],
            # a request to someone not on the beta looks exactly like any other pending one
            "outgoing": [{"login": f} for f in st.friends.outgoing(me)]}


@router.post("/friends/requests")
def send_request(request: Request, body: dict):
    me, to = _me(request), _login(body.get("login"))
    if to == me:
        raise RequestError("login", "That's your own email.")
    request.app.state.friends.request(me, to)
    return {"ok": True}


@router.post("/friends/requests/{login}/accept")
def accept_request(login: str, request: Request):
    who = fr.valid_email(login)
    if who is None or not request.app.state.allowlist.allowed(who) or not request.app.state.friends.accept(_me(request), who):
        raise NotFound(f"No request from {login!r}")
    return {"ok": True}


@router.post("/friends/requests/{login}/decline")
def decline_request(login: str, request: Request):
    who = fr.valid_email(login)
    if who is None or not request.app.state.friends.decline(_me(request), who):
        raise NotFound(f"No request from {login!r}")
    return {"ok": True}


@router.delete("/friends/requests/{login}")
def cancel_request(login: str, request: Request):
    who = fr.valid_email(login)
    if who is None or not request.app.state.friends.cancel(_me(request), who):
        raise NotFound(f"No request to {login!r}")
    return {"ok": True}


@router.delete("/friends/{login}")
def unfriend(login: str, request: Request):
    who = fr.valid_email(login)
    if who is None or not request.app.state.friends.unfriend(_me(request), who):
        raise NotFound(f"No friend {login!r}")
    return {"ok": True}


# --- my trips ---------------------------------------------------------------------------------------------------------


def _mine(request: Request, me: str, trip_id: str, entry: dict) -> dict:
    return {"trip_id": trip_id, "run_id": entry["run_id"], "n": entry["n"], "name": entry["name"],
            "visible": entry["visible"], "saved_at": entry["saved_at"], "summary": _summary(request, entry, me)}


@router.get("/trips")
def my_trips(request: Request):
    me = _me(request)
    items = [_mine(request, me, tid, e) for tid, e in request.app.state.trips.of(me).items()]
    return sorted(items, key=lambda t: t["saved_at"], reverse=True)


@router.put("/trips/{trip_id}")
def put_trip(trip_id: str, request: Request, body: dict):
    me = _me(request)
    run_id, n = _trip_parts(trip_id)
    name, visible = body.get("name"), body.get("visible")
    if not isinstance(name, str):
        raise RequestError("name", "name must be text")
    if visible is not None and not isinstance(visible, bool):
        raise RequestError("visible", "visible must be true or false")
    if_new = body.get("visible_if_new", True)
    if not isinstance(if_new, bool):
        raise RequestError("visible_if_new", "visible_if_new must be true or false")
    run = _load(request, run_id)
    if run is None or not beta.can_see(request.app.state.settings, me, run) or not 1 <= n <= len(run["candidates"]):
        raise _no_trip(trip_id)
    entry = request.app.state.trips.put(me, trip_id, run_id, n, name, visible, if_new)
    return _mine(request, me, trip_id, entry)


@router.patch("/trips/{trip_id}")
def set_visible(trip_id: str, request: Request, body: dict):
    _trip_parts(trip_id)
    visible = body.get("visible")
    if not isinstance(visible, bool):
        raise RequestError("visible", "visible must be true or false")
    if not request.app.state.trips.set_visible(_me(request), trip_id, visible):
        raise _no_trip(trip_id)
    return {"ok": True}


@router.delete("/trips/{trip_id}")
def delete_trip(trip_id: str, request: Request):
    _trip_parts(trip_id)
    if not request.app.state.trips.delete(_me(request), trip_id):
        raise _no_trip(trip_id)
    return {"ok": True}


# --- friends' trips ---------------------------------------------------------------------------------------------------


@router.get("/friends/trips")
def friends_trips(request: Request):
    me, st = _me(request), request.app.state
    out = []
    for f in sorted(fr.friends_of(st.friends, st.allowlist, me)):
        for tid, e in st.trips.of(f).items():
            if not e.get("visible"):
                continue
            s = _summary(request, e, f)
            if s is not None:
                out.append({"trip_id": tid, "owner": _who(request, f), "name": e["name"], "saved_at": e["saved_at"],
                            "summary": s})
    return sorted(out, key=lambda t: t["saved_at"], reverse=True)


def _shared(request: Request, owner: str, trip_id: str) -> tuple[str, dict, dict, int]:
    """(owner, entry, run, n) for a trip the caller may view, else "No trip"."""
    st = request.app.state
    who = fr.valid_email(owner)
    if who is None:
        raise _no_trip(trip_id)
    run_id, n = _trip_parts(trip_id)
    entry = st.trips.get(who, trip_id)
    if entry is None or not fr.can_view_trip(st.friends, st.allowlist, _me(request), who, entry):
        raise _no_trip(trip_id)
    run = _load(request, run_id)
    if run is None or beta.owner_of(st.settings, run) != who or not 1 <= n <= len(run["candidates"]):
        raise _no_trip(trip_id)
    return who, entry, run, n


def _filename(name: str) -> str:
    safe = re.sub(r"[^A-Za-z0-9 _-]+", "", name).strip().replace(" ", "_")[:60]
    return safe or "trip"


# The .gpx route comes first: the plain one would otherwise take "<id>.gpx" as a trip id (and 404 it).
@router.get("/friends/trips/{owner}/{trip_id}.gpx")
def friend_trip_gpx(owner: str, trip_id: str, request: Request, day: int | None = None):
    who, entry, run, n = _shared(request, owner, trip_id)
    c = fr.shareable_candidate(run["candidates"][n - 1])
    pieces = [{**p, "points": [tuple(pt) for pt in p["points"]]} for p in c["pieces"]]
    base = _filename(entry["name"])
    if day is None:
        text, name = build_gpx(c["title"], c["description"], pieces, c["waypoints"]), f"{base}.gpx"
    else:
        piece = next((p for p in pieces if p["day"] == day), None)
        if piece is None:
            raise NotFound(f"This trip has no day {day}")
        text, name = day_gpx(c["title"], c["description"], piece, c["waypoints"]), f"{base}_day_{day}.gpx"
    return Response(content=text, media_type="application/gpx+xml",
                    headers={"Content-Disposition": f'attachment; filename="{name}"'})


@router.get("/friends/trips/{owner}/{trip_id}")
def friend_trip(owner: str, trip_id: str, request: Request):
    who, entry, run, n = _shared(request, owner, trip_id)
    return {"trip_id": trip_id, "owner": _who(request, who), "name": entry["name"], "region": run["region"],
            "data_cut": run.get("data_cut"), "data_sources": run.get("data_sources", []),
            "known_gaps": run.get("known_gaps", []), "candidate": fr.shareable_candidate(run["candidates"][n - 1])}


@router.post("/friends/trips/{owner}/{trip_id}/copy")
def copy_friend_trip(owner: str, trip_id: str, request: Request):
    who, entry, run, n = _shared(request, owner, trip_id)
    st = request.app.state
    new = fr.copied_run(run, n, st.runs.new_id(), _me(request), st.names.name(who) or who)
    st.runs.save(new)
    return {"run_id": new["run_id"]}
