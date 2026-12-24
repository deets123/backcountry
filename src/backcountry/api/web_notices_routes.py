"""Web notices routes (contract section 3): quoted, dated, linked sentences about an area's permits, closures, rules
and fees. Answers at once from the cache; a check runs in the background and never delays opening an area or
planning."""

from fastapi import APIRouter, Request

from backcountry.planning import RequestError
from backcountry.web_notices import MONTH_RE

router = APIRouter(prefix="/api")


def _area(request: Request, region_id: str) -> tuple[str, str | None]:
    """The area's name and state (404 for an area that doesn't exist)."""
    region = request.app.state.regions._region(region_id)
    return region.name, (region.area or {}).get("state")


def _month(raw, svc) -> str:
    if raw is None:
        return svc.this_month()
    if not isinstance(raw, str) or not MONTH_RE.fullmatch(raw):
        raise RequestError("month", "month must look like 2026-12.")
    if not svc.month_ok(raw):
        raise RequestError("month", "month must be this month or up to a year ahead.")
    return raw


@router.get("/regions/{region_id}/web-notices")
def web_notices(region_id: str, request: Request, month: str | None = None):
    svc = request.app.state.web_notices
    name, state = _area(request, region_id)
    return svc.get(region_id, name, state, _month(month, svc))


@router.post("/regions/{region_id}/web-notices/refresh")
def refresh_web_notices(region_id: str, request: Request, body: dict | None = None):
    svc = request.app.state.web_notices
    name, state = _area(request, region_id)
    return svc.refresh(region_id, name, state, _month((body or {}).get("month"), svc))
