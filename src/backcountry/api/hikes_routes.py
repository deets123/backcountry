"""Hike log routes (contract section 2): log what someone hiked, list it with totals, delete it. Private: only the
person who logged a hike can read, change or delete it; anyone else gets the same 404 as a missing hike."""

import logging
import uuid

from fastapi import APIRouter, Request

from backcountry.api import beta
from backcountry.api.hikes import Unreadable
from backcountry.api.store import NotFound
from backcountry.hikes import HikeError, answer, check_dates, check_walk, snapshot, totals
from backcountry.planning import RequestError

router = APIRouter(prefix="/api")
log = logging.getLogger("backcountry.api")
LOCAL = "local"  # beta mode off: one person


def _me(request: Request) -> str:
    return beta.user_of(request) or LOCAL


def _hike_id(value: str) -> str | None:
    """The phone's UUID, in its canonical form, or None."""
    try:
        parsed = uuid.UUID(value)
    except (ValueError, TypeError, AttributeError):
        return None
    return str(parsed) if str(parsed) == value.lower() else None


def _region_name(request: Request, region_id: str) -> str:
    try:
        return request.app.state.regions._region(region_id).name
    except NotFound:
        return region_id


def _available(request: Request) -> callable:
    """Whether a hike's trip is still there for the caller: the run exists and is theirs."""
    runs, settings, user = request.app.state.runs, request.app.state.settings, beta.user_of(request)
    index = runs._index() if runs else {}

    seen: dict[str, bool] = {}

    def check(run_id: str) -> bool:
        if not isinstance(run_id, str):
            return False
        if run_id in seen:
            return seen[run_id]
        meta = index.get(run_id)
        if not runs or not (runs.runs_dir / f"{run_id}.json").exists():
            ok = False
        elif meta is not None:
            ok = user is None or beta.owner_of(settings, meta) == beta.normalize_login(user)
        else:  # the index lost it: the run file itself says whose it is
            try:
                ok = beta.can_see(settings, user, runs.load(run_id))
            except (NotFound, ValueError, OSError):
                ok = False
        seen[run_id] = ok
        return ok

    return check


@router.put("/hikes/{hike_id}")
def put_hike(hike_id: str, request: Request, body: dict):
    from backcountry.api.endpoints import _run_for

    hid = _hike_id(hike_id)
    if hid is None:
        raise RequestError("hike_id", "hike_id must be a UUID.")
    store, me = request.app.state.hikes, _me(request)
    old = store.get(me, hid)
    run_id, n = body.get("run_id"), body.get("candidate")
    try:
        if run_id is None and old is not None and n not in (None, old["candidate"]):
            raise HikeError("run_id", "Changing the trip's option needs its run_id too.")
        if old is not None and (run_id is None or (run_id == old["run_id"] and n in (None, old["candidate"]))):
            snap, run_id, n = old["snap"], old["run_id"], old["candidate"]  # the stored copy: works after the run is gone
        else:
            if not isinstance(run_id, str) or not run_id:
                raise HikeError("run_id", "A new hike needs the trip's run_id.")
            if n is None:
                raise HikeError("candidate", "A new hike needs the trip's candidate number.")
            run = _run_for(request, run_id)  # someone else's run is a 404, exactly like a missing one
            snap = snapshot(run, n, _region_name(request, run.get("region")))
        started, finished = check_dates(body.get("started_on"), body.get("finished_on"))
        walked, ends = check_walk(snap, body.get("walked_m"), body.get("day_ends_m"))
    except HikeError as e:
        raise RequestError(e.field, str(e)) from None
    rec = store.put(me, hid, {"run_id": run_id, "candidate": n, "started_on": started, "finished_on": finished,
                              "walked_m": walked, "day_ends_m": ends, "snap": snap})
    return answer(hid, rec, _available(request)(run_id))


@router.get("/hikes")
def list_hikes(request: Request):
    store = request.app.state.hikes
    mine = store.of(_me(request))
    available = _available(request)
    order = sorted(mine.items(), key=lambda kv: (str(kv[1]["started_on"]), str(kv[1]["finished_on"]),
                                                 str(kv[1].get("saved_at", ""))), reverse=True)
    hikes = []
    for hid, rec in order:
        try:
            hikes.append(answer(hid, rec, available(rec["run_id"])))
        except (KeyError, TypeError, ValueError, AttributeError):  # edited by hand: skipped, never a 500 for the list
            continue
    skipped = store.stored(_me(request)) - len(hikes)
    if skipped:  # never silently: a whole history that can't be read is a 503, not an empty log
        log.warning("%d hike record%s couldn't be read", skipped, "s" if skipped != 1 else "")
        if not hikes:
            raise Unreadable("no hike record could be read")
    return {"hikes": hikes, "totals": totals(hikes)}


@router.delete("/hikes/{hike_id}")
def delete_hike(hike_id: str, request: Request):
    hid = _hike_id(hike_id)
    if hid is None or not request.app.state.hikes.delete(_me(request), hid):
        raise NotFound("No such hike.")
    return {"ok": True}
