"""FastAPI app factory. `backcountry serve` runs it; tests build it with temp settings."""

from pathlib import Path

import logging
import secrets
import threading

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.gzip import GZipMiddleware

from backcountry.api import beta
from backcountry.api.area_worker import AreaWorker, Busy, NoIndex, NoRoom, Preparing
from backcountry.api import friends
from backcountry.api.endpoints import OldData, park_names, router
from backcountry.api.feed_routes import router as feed_router
from backcountry.api.feeds import FeedService
from backcountry.api.hikes import HikeStore, Unreadable
from backcountry.api.hikes_routes import router as hikes_router
from backcountry.api.web_notices_routes import router as web_notices_router
from backcountry.web_notices import Busy as WebNoticesBusy
from backcountry.api.friends_routes import router as friends_router
from backcountry.api.plan_jobs import PlanJobs
from backcountry.api.store import NotFound, RegionStore, RunStore, Settings
from backcountry.chat.models import ChatModel, ModelBadOutput, ModelTimeout, ModelUnavailable, model_from_env
from backcountry.nps import NpsClient
from backcountry.ridb import RidbClient
from backcountry.planning import RequestError
from backcountry.region import REPO_ROOT


MAX_BODY_BYTES = 1_000_000
CHAT_SLOTS = 2


def create_app(settings: Settings | None = None, web_dist: Path | None = None, chat_model: ChatModel | None = None,
               dem_fetch=None, nps_fetch=None, ridb_fetch=None) -> FastAPI:
    """The API, plus the built web app at / when web/dist exists (so a phone gets both from one address).
    `dem_fetch`, `nps_fetch` and `ridb_fetch` replace the USGS, National Park Service and Recreation.gov downloads (tests)."""
    settings = settings or Settings.default()
    docs = {"docs_url": None, "redoc_url": None, "openapi_url": None} if settings.beta else {}
    app = FastAPI(title="Backcountry route engine", version="0.2", **docs)
    app.state.allowlist = app.state.counters = None  # beta mode sets these (api.beta.install)
    app.state.settings = settings
    app.state.regions = RegionStore(settings)
    app.state.runs = RunStore(settings.runs_dir) if settings.runs_dir else None
    app.state.areas = AreaWorker(settings, app.state.regions, app.state.runs, dem_fetch=dem_fetch)
    app.state.plans = PlanJobs(settings)
    app.state.feeds = FeedService(app)
    # the hike log: data/beta/hikes.json in beta mode, data/hikes.json with it off
    hikes_dir = (settings.beta_dir or Path("data/beta")) if settings.beta else (
        settings.runs_dir.parent if settings.runs_dir else Path("data"))
    app.state.hikes = HikeStore(hikes_dir / "hikes.json")
    # never evict an area with a plan or a feed under way
    app.state.areas.in_use = lambda: app.state.plans.regions_in_use() | app.state.feeds.regions_in_use()
    # park notices: each loaded area is mapped to its NPS unit and refreshed in the background, never in a plan's path
    app.state.nps = NpsClient(settings.nps_dir, settings.nps_key, fetch=nps_fetch, index_opener=app.state.areas.index,
                              thread=settings.area_thread)
    app.state.ridb = RidbClient(settings.ridb_dir, settings.ridb_key, fetch=ridb_fetch, thread=settings.area_thread,
                                outline=lambda loaded: app.state.nps.outline(loaded.region))

    def on_loaded(loaded):
        app.state.nps.attach(loaded)  # maps the park first (inline in tests), so Recreation.gov can use its name too
        app.state.ridb.attach(loaded, park_names(app, loaded))

    app.state.regions.on_loaded = on_loaded
    cached: list = [chat_model]

    def get_chat_model() -> ChatModel:
        if cached[0] is None:  # built from .env on first use, so the API starts even if the chat isn't set up
            try:
                cached[0] = model_from_env()
            except ValueError as e:
                raise ModelUnavailable(str(e)) from e
        return cached[0]

    app.state.chat_model = get_chat_model
    app.state.chat_slots = threading.BoundedSemaphore(CHAT_SLOTS)  # a local model answers a few at a time
    app.state.web_notices = _web_notices(settings, app)
    if app.state.runs:
        app.state.runs.clean_pending()  # review runs nobody kept within a day
    app.include_router(router)
    app.include_router(feed_router)
    app.include_router(hikes_router)
    app.include_router(web_notices_router)
    app.add_middleware(GZipMiddleware, minimum_size=1000)

    @app.middleware("http")
    async def body_limit(request: Request, call_next):
        length = request.headers.get("content-length")
        if (length and length.isdigit() and int(length) > MAX_BODY_BYTES) or (
                not length and "chunked" in request.headers.get("transfer-encoding", "").lower()):
            return JSONResponse(status_code=413, content={"error": "That request is too big (over 1 MB)."})
        return await call_next(request)

    app.state.recent = None
    if settings.beta:
        beta_dir = settings.beta_dir or Path("data/beta")
        recent = app.state.recent = beta.RecentAreas(beta_dir / "recent.json")
        app.state.friends = friends.FriendStore(beta_dir / "friends.json")
        app.state.trips = friends.TripStore(beta_dir / "trips.json")
        app.state.names = friends.NameBook(beta_dir / "names.json")
        app.include_router(friends_router)  # friends exist only in beta mode: with it off these routes are 404
        app.state.areas.pins = lambda meta: beta.owner_of(settings, meta) == beta.normalize_login(settings.owner)
        app.state.areas.protected = lambda: recent.opened_since(beta.normalize_login(settings.owner), 7 * 86400)
        beta.install(app, settings)  # runs before the body limit: strangers are turned away first
        beta.install_headers(app)  # outermost: every response gets the security headers (beta only: the local
        # API docs load scripts from a CDN, which the policy would block)

    @app.exception_handler(RequestError)
    def bad_request(request: Request, exc: RequestError):
        return JSONResponse(status_code=400, content={"error": str(exc), "field": exc.field})

    @app.exception_handler(NotFound)
    def not_found(request: Request, exc: NotFound):
        return JSONResponse(status_code=404, content={"error": exc.args[0] if exc.args else "not found"})

    @app.exception_handler(RequestValidationError)
    def invalid(request: Request, exc: RequestValidationError):
        # FastAPI's own 422s (non-JSON body, missing query param, non-integer path part), in the API's own shape.
        first = exc.errors()[0] if exc.errors() else {}
        loc = [str(x) for x in first.get("loc", []) if x not in ("body", "query", "path")]
        return JSONResponse(status_code=400, content={"error": f"{'.'.join(loc) or 'request'}: {first.get('msg', 'invalid')}",
                                                      "field": loc[-1] if loc else "request"})

    @app.exception_handler(Busy)
    def busy(request: Request, exc: Busy):
        return JSONResponse(status_code=429, content={"error": str(exc)})

    @app.exception_handler(NoRoom)
    def no_room(request: Request, exc: NoRoom):
        return JSONResponse(status_code=507, content={"error": str(exc)})

    @app.exception_handler(beta.Removed)
    def removed(request: Request, exc: beta.Removed):
        return JSONResponse(status_code=403, content={"error": str(exc)})

    @app.exception_handler(WebNoticesBusy)
    def web_notices_busy(request: Request, exc: WebNoticesBusy):
        return JSONResponse(status_code=429, content={"error": str(exc)})

    @app.exception_handler(Unreadable)
    def hikes_unreadable(request: Request, exc: Unreadable):
        logging.getLogger("backcountry.api").error("%s", exc)  # the file's name only
        return JSONResponse(status_code=503, content={"error": Unreadable.MESSAGE})

    @app.exception_handler(friends.LimitError)
    def over_limit(request: Request, exc: friends.LimitError):
        return JSONResponse(status_code=400, content={"error": str(exc)})

    @app.exception_handler(OldData)
    def old_data(request: Request, exc: OldData):
        return JSONResponse(status_code=409, content={"error": str(exc)})

    @app.exception_handler(Preparing)
    def preparing(request: Request, exc: Preparing):
        return JSONResponse(status_code=503, content={"error": str(exc)})

    @app.exception_handler(NoIndex)
    def no_index(request: Request, exc: NoIndex):
        return JSONResponse(status_code=503, content={"error": str(exc)})

    @app.exception_handler(ModelUnavailable)
    def model_unavailable(request: Request, exc: ModelUnavailable):
        return JSONResponse(status_code=503, content={"error": str(exc)})

    @app.exception_handler(ModelTimeout)
    def model_timeout(request: Request, exc: ModelTimeout):
        return JSONResponse(status_code=504, content={"error": str(exc)})

    @app.exception_handler(ModelBadOutput)
    def model_bad_output(request: Request, exc: ModelBadOutput):
        return JSONResponse(status_code=502, content={"error": str(exc)})

    @app.exception_handler(Exception)
    def failed(request: Request, exc: Exception):
        error_id = secrets.token_hex(4)  # the traceback (which may name files) stays in the server log, under this id
        logging.getLogger("backcountry.api").exception("request failed (error %s)", error_id)
        return JSONResponse(status_code=500, content={"error": f"Something went wrong on the server (error {error_id}). Try again."})

    web_dist = REPO_ROOT / "web" / "dist" if web_dist is None else web_dist
    app.state.web_mounted = web_dist.exists()
    if web_dist.exists():
        app.mount("/", StaticFiles(directory=str(web_dist), html=True), name="web")  # after the API routes
    else:
        @app.get("/", response_class=HTMLResponse)
        def root():
            return ("<html><body><p>Backcountry API is running. The web app isn't built yet "
                    "(run <code>npm run build</code> in <code>web/</code>). Try <a href='/api/regions'>/api/regions</a>."
                    "</p></body></html>")
    return app


def _web_notices(settings, app):
    """Web notices: Tavily with the search key (off without one), and the notices model from BACKCOUNTRY_NOTICES_LLM,
    else the chat's own model. The chat goes first: a check waits while it is answering."""
    from backcountry.chat.models import ModelUnavailable, model_from_spec, read_env
    from backcountry.search import Tavily
    from backcountry.web_notices import OFFICIAL_SITES, WebNotices

    cached = [None]

    def model():
        if not settings.notices_llm:
            return app.state.chat_model()
        if cached[0] is None:
            try:
                cached[0] = model_from_spec(settings.notices_llm, read_env())
            except ValueError as e:
                raise ModelUnavailable(str(e)) from e
        return cached[0]

    def chat_busy() -> bool:
        slots = app.state.chat_slots
        return getattr(slots, "_value", CHAT_SLOTS) < CHAT_SLOTS  # a slot is taken: someone is chatting

    def trail_names(region_id: str) -> set[str] | None:
        """The area's trail names from its own map, when it is loaded (opening an area loads it); else None."""
        loaded = app.state.regions.loaded(region_id)
        if loaded is None:
            return None
        names = {d["name"].lower() for *_, d in loaded.tg.graph.edges(data=True) if d.get("name")}
        return names | {t["name"].lower() for t in loaded.trailheads() if t.get("name")}  # "X Trailhead" too

    search = Tavily(settings.search_key, OFFICIAL_SITES) if settings.search_key else None
    svc = WebNotices(settings.web_notices_dir, settings.search_key, search, model, thread=settings.area_thread,
                     chat_busy=chat_busy)
    def around(region_id: str) -> list[str]:
        """The protected areas holding the area's centre in the OSM index: its national forest and the like, whose
        notices apply there too. [] when the area or the index isn't there."""
        from backcountry import osm_index
        from backcountry.api.store import NotFound

        try:
            region = app.state.regions._region(region_id)
            con = app.state.areas.index()
        except (NotFound, NoIndex):
            return []
        try:
            point = _inside_point(region, con)
            return [a["name"] for a in osm_index.containing_areas(con, *point)] if point else []
        finally:
            con.close()

    svc.trail_names = trail_names
    svc.around = around
    return svc


def _inside_point(region, con) -> tuple[float, float] | None:
    """A point inside the area: inside its own outline when the index has it (a thin park's box centre can lie
    outside it), or its first member's for a group; a hand-made region's box centre; None for a map box or spot,
    which holds no area of its own whose surroundings could vouch for a notice."""
    from backcountry import osm_index

    area = getattr(region, "area", None)
    osm = None
    if area:
        members = area.get("members") or []
        osm = area.get("osm") or (members[0][0] if members else None)
        if osm is None:
            return None
    shape = osm_index.area_shape(con, osm) if osm else None
    if shape is not None and not shape.is_empty:
        p = shape.representative_point()
        return p.x, p.y
    b = region.bbox
    return (b.west + b.east) / 2, (b.south + b.north) / 2
