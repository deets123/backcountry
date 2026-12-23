"""Area feed routes (contract section 1): start a feed, read its pages, open one of its trips as a saved run."""

import re

from fastapi import APIRouter, Request

from backcountry.api import beta
from backcountry.api.store import NotFound
from backcountry.feed import FeedRequest
from backcountry.loops import avoided_keys
from backcountry.planning import RequestError, must_spec

router = APIRouter(prefix="/api")
_ID = re.compile(r"^[0-9a-f]{16,32}$")


def _check_id(value: str, what: str) -> str:
    if not _ID.match(value or ""):
        raise NotFound(f"No such {what}.")
    return value


@router.post("/regions/{region_id}/feeds")
def start_feed(region_id: str, request: Request, body: dict):
    from backcountry.api.endpoints import _latest_of, _opened

    freq = FeedRequest.from_dict(body)
    regions = request.app.state.regions
    regions._region(region_id)  # a region that exists (404 otherwise), before anything is recorded
    loaded = regions.get(region_id)
    for text in freq.must_visit:  # trail names that aren't here are the person's to fix, once, not every start's
        must_spec(loaded.tg, loaded.region, text)
    if freq.avoid:
        try:
            avoided_keys(loaded.tg, list(freq.avoid))
        except ValueError as e:
            raise RequestError("avoid", str(e))
    if freq.destination is not None:  # a place that isn't in the index is the person's to fix, once
        from backcountry.api.endpoints import _index_for
        from backcountry.destination import resolve

        with _index_for(request.app, freq.destination) as con:
            resolve(con, loaded.tg, freq.destination)
    _opened(request, region_id)
    return request.app.state.feeds.create(beta.user_of(request), loaded, freq, _latest_of(loaded))


@router.get("/feeds/{feed_id}")
def feed_page(feed_id: str, request: Request, page: int = 1):
    if page < 1:
        raise RequestError("page", "page must be 1 or more")
    return request.app.state.feeds.page(_check_id(feed_id, "feed"), beta.user_of(request), page)


@router.post("/feeds/{feed_id}/trips/{trip_id}/open")
def open_trip(feed_id: str, trip_id: str, request: Request):
    return request.app.state.feeds.open(_check_id(feed_id, "feed"), _check_id(trip_id, "trip"), beta.user_of(request))
