"""Private beta: friends reach the app through `tailscale serve`, which tells us who each request is from.

Tailscale adds Tailscale-User-Login to every request it proxies (people the laptop is shared with included) and
removes any such header a client sends, so the login can be trusted as long as the server listens only on
127.0.0.1. On top of Tailscale's share, the app keeps its own allowlist (BACKCOUNTRY_USERS in .env), re-read when
the file changes, so removing someone takes effect without a restart. See docs/beta.md.
"""

import threading
import time
from collections import deque
from email.header import decode_header
from pathlib import Path

from backcountry.chat.models import read_env

RELOAD_S = 1.0  # the allowlist file is looked at no more than once a second


def normalize_login(raw: str | None) -> str | None:
    """A Tailscale login as we compare it: RFC 2047 decoded (Tailscale encodes non-ASCII), trimmed, lowercased."""
    if raw is None:
        return None
    text = raw.strip()
    if "=?" in text:
        try:
            text = "".join(part.decode(enc or "utf-8") if isinstance(part, bytes) else part
                           for part, enc in decode_header(text)).strip()
        except (LookupError, UnicodeDecodeError, ValueError):
            return None  # an unreadable login never matches anyone
    return text.lower() or None


def _logins(text: str | None) -> frozenset:
    return frozenset(x for x in (normalize_login(p) for p in (text or "").split(",")) if x)


def is_owner(settings, login: str | None) -> bool:
    login = normalize_login(login)
    return bool(login) and login == normalize_login(settings.owner)


class Allowlist:
    """Who may use the app: the owner plus BACKCOUNTRY_USERS. Read from `settings.users_file` (that file only, not
    the environment, so an edit takes effect), at most once a second when it has changed."""

    def __init__(self, settings, clock=time.monotonic):
        self.settings, self.clock = settings, clock
        self._checked: float | None = None
        self._mtime: int | None = None
        self._members = self._fixed()

    def _fixed(self) -> frozenset:
        owner = normalize_login(self.settings.owner)
        return frozenset(normalize_login(u) for u in self.settings.users if normalize_login(u)) | ({owner} if owner else set())

    def _refresh(self) -> None:
        path: Path | None = self.settings.users_file
        if path is None:
            return
        now = self.clock()
        if self._checked is not None and now - self._checked < RELOAD_S:
            return
        self._checked = now
        try:
            mtime = path.stat().st_mtime_ns
        except FileNotFoundError:
            mtime = -1
        if mtime == self._mtime:
            return
        self._mtime = mtime
        values = read_env(path, environ={}) if mtime != -1 else {}
        owner = normalize_login(values.get("BACKCOUNTRY_OWNER")) or normalize_login(self.settings.owner)
        self._members = _logins(values.get("BACKCOUNTRY_USERS")) | ({owner} if owner else set())

    def members(self) -> frozenset:
        self._refresh()
        return self._members

    def allowed(self, login: str | None) -> bool:
        login = normalize_login(login)
        return bool(login) and login in self.members()


def decode_value(raw: str | None) -> str | None:
    """A Tailscale header value as text (RFC 2047 decoded, trimmed), case kept: for display names."""
    if raw is None:
        return None
    text = raw.strip()
    if "=?" in text:
        try:
            text = "".join(part.decode(enc or "utf-8") if isinstance(part, bytes) else part
                           for part, enc in decode_header(text)).strip()
        except (LookupError, UnicodeDecodeError, ValueError):
            return None
    return text or None


# --- the edge: who is asking, and is the request really from this app ------------------------------------------

CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
       "img-src 'self' data: blob: https://basemap.nationalmap.gov; connect-src 'self' https://basemap.nationalmap.gov; "
       "worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
SECURITY_HEADERS = {"Content-Security-Policy": CSP, "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
                    "X-Frame-Options": "DENY"}
NO_IDENTITY = "Open this app through Tailscale."
NOT_FROM_APP = "That request didn't come from this app."
WRONG_HOST = "Wrong address for this app."
LOOPBACK = ("127.0.0.1", "localhost")


class Removed(PermissionError):
    """The person was removed from the allowlist while their request ran (HTTP 403)."""


def not_shared(login: str) -> str:
    return (f"You're signed in to Tailscale as {login}, but this app hasn't been shared with that account. "
            "Ask the person who runs it to add you.")


def user_of(request) -> str | None:
    """The signed-in login (beta mode), or None when beta mode is off."""
    return getattr(request.state, "user", None)


def _refusal(request, status: int, message: str, reason: str):
    from html import escape

    from starlette.responses import HTMLResponse, JSONResponse

    request.state.refused = reason
    if request.url.path.startswith("/api/"):
        return JSONResponse(status_code=status, content={"error": message})
    return HTMLResponse(status_code=status, content=(
        "<!DOCTYPE html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width'>"
        f"<title>Backcountry</title></head><body><p>{escape(message)}</p></body></html>"))


def _host_ok(settings, request) -> bool:
    host = (request.headers.get("host") or "").lower()
    name = host.rsplit(":", 1)[0] if not host.startswith("[") else host
    return name in LOOPBACK or (settings.host is not None and host == settings.host)


def _origin_ok(settings, request) -> bool:
    origin = request.headers.get("origin")
    if origin is None:
        return True
    own = f"{request.url.scheme}://{request.headers.get('host', '')}"  # same-origin (the host check vouched for it)
    allowed = {own.lower()} | ({f"https://{settings.host}".lower()} if settings.host else set())
    return origin.lower() in allowed


def check(settings, allowlist, request):
    """None when the request may go on (request.state.user set), else the refusal to send."""
    if not _host_ok(settings, request):
        return _refusal(request, 400, WRONG_HOST, "wrong-host")
    raw = request.headers.get("tailscale-user-login")
    login = normalize_login(raw)
    if login is None:
        return _refusal(request, 401, NO_IDENTITY, "no-identity")
    request.state.user = login
    if not allowlist.allowed(login):
        return _refusal(request, 403, not_shared(login), "not-allowed")
    site, mode = request.headers.get("sec-fetch-site"), request.headers.get("sec-fetch-mode")
    if site in ("cross-site", "same-site") and not (mode == "navigate" and not request.url.path.startswith("/api/")):
        # another website making the visitor's browser call the app (an <img>, a script, a form): Tailscale would
        # vouch for the visitor, so refuse it; a plain link into the app (a navigation) still opens it
        return _refusal(request, 403, NOT_FROM_APP, "cross-site")
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        ctype = (request.headers.get("content-type") or "").split(";")[0].strip().lower()
        if not _origin_ok(settings, request) or (request.method == "POST" and ctype != "application/json"):
            return _refusal(request, 403, NOT_FROM_APP, "cross-site")
    return None


# --- limits per person (friends; the owner is held only by the global limits) ------------------------------------

REQUESTS_PER_MIN = 120
CHATS_PER_DAY = 150
TOO_MANY = "Too many requests. Wait a minute and try again."
CHAT_BUSY = "You already have a question being answered."
CHAT_DAY = f"You've asked {CHATS_PER_DAY} questions today. The count resets 24 hours after your first."


class Counters:
    """Per-person sliding windows and chat slots, in memory (a restart resets them)."""

    def __init__(self, clock=time.monotonic):
        self.clock = clock
        self._hits: dict[tuple, deque] = {}
        self._chatting: set[str] = set()
        self._lock = threading.Lock()

    def hit(self, user: str, kind: str, limit: int, window_s: float) -> bool:
        """Count one; False (not counted) when `user` already has `limit` of `kind` within `window_s`."""
        now = self.clock()
        with self._lock:
            q = self._hits.setdefault((user, kind), deque())
            while q and now - q[0] >= window_s:
                q.popleft()
            if len(q) >= limit:
                return False
            q.append(now)
            return True

    def acquire_chat(self, user: str) -> bool:
        with self._lock:
            if user in self._chatting:
                return False
            self._chatting.add(user)
            return True

    def release_chat(self, user: str) -> None:
        with self._lock:
            self._chatting.discard(user)


def limited(request) -> str | None:
    """The login per-person limits apply to: a friend's, or None for the owner and when beta mode is off."""
    user = user_of(request)
    return None if user is None or is_owner(request.app.state.settings, user) else user


# --- the access log ------------------------------------------------------------------------------------------------

_loggers: dict = {}


def access_logger(logs_dir: Path):
    """logs_dir/access.log, rotated at 5 MB with 5 kept: one line per request, who/what/status only."""
    import logging
    from logging.handlers import RotatingFileHandler

    path = Path(logs_dir) / "access.log"
    if path not in _loggers:
        path.parent.mkdir(parents=True, exist_ok=True)
        logger = logging.getLogger(f"backcountry.access.{len(_loggers)}")
        logger.propagate, logger.level = False, logging.INFO
        handler = RotatingFileHandler(path, maxBytes=5_000_000, backupCount=5)
        handler.setFormatter(logging.Formatter("%(message)s"))
        logger.addHandler(handler)
        _loggers[path] = logger
    return _loggers[path]


def _route_of(request) -> str:
    """The matched route's template (/api/runs/{run_id}), never the path itself: ids and queries stay out. A refused
    request never reached the router, so its route is looked up the same way."""
    from starlette.routing import Match, Mount

    route = request.scope.get("route")
    if route is None:
        from backcountry.api.endpoints import router  # the API's own routes (FastAPI wraps them in the app)
        from backcountry.api.feed_routes import router as feed_router
        from backcountry.api.friends_routes import router as friends_router
        from backcountry.api.hikes_routes import router as hikes_router
        from backcountry.api.web_notices_routes import router as notices_router

        route = next((r for r in [*router.routes, *feed_router.routes, *hikes_router.routes, *notices_router.routes,
                                  *friends_router.routes] if r.matches(request.scope)[0] == Match.FULL),
                     None)
        if route is None and not request.url.path.startswith("/api/"):
            return "(static)" if request.app.state.web_mounted else "(none)"
    if route is None:
        return "(none)"
    if isinstance(route, Mount):
        return "(static)"
    return getattr(route, "path", "(none)")


def _log_line(request, status: int, started: float) -> str:
    from datetime import datetime, timezone

    when = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    who = getattr(request.state, "user", None) or "-"
    refused = getattr(request.state, "refused", None)
    route = _route_of(request)
    ms = round((time.monotonic() - started) * 1000)
    return f"{when} {who} {request.method} {route} {status} {ms}ms" + (f" refused={refused}" if refused else "")


def install(app, settings) -> None:
    """Beta mode's middleware: every request needs an allowed Tailscale login and, when it changes something, has
    to come from the app's own page. Friends get REQUESTS_PER_MIN. Someone removed from the allowlist has their
    plans cancelled as soon as any request notices the change."""
    allowlist = Allowlist(settings)
    counters = Counters()
    app.state.allowlist, app.state.counters = allowlist, counters
    known = [allowlist.members()]

    def removed() -> None:
        now = allowlist.members()
        for login in known[0] - now:
            plans = getattr(app.state, "plans", None)
            if plans is not None:
                plans.cancel_user(login)
        known[0] = now

    log = access_logger(settings.logs_dir or Path("data/logs"))

    @app.middleware("http")
    async def identity(request, call_next):
        started = time.monotonic()
        removed()
        refused = check(settings, allowlist, request)
        if refused is None and not is_owner(settings, request.state.user) and not counters.hit(
                request.state.user, "requests", REQUESTS_PER_MIN, 60.0):
            refused = _refusal(request, 429, TOO_MANY, "rate")
        if refused is None and getattr(app.state, "names", None) is not None:
            app.state.names.see(request.state.user, decode_value(request.headers.get("tailscale-user-name")))
        response = refused if refused is not None else await call_next(request)
        log.info(_log_line(request, response.status_code, started))
        return response


def install_headers(app) -> None:
    """Security headers on every response, refusals included (harmless when the app runs locally)."""

    @app.middleware("http")
    async def headers(request, call_next):
        response = await call_next(request)
        for k, v in SECURITY_HEADERS.items():
            response.headers.setdefault(k, v)
        return response


# --- who may see a run -------------------------------------------------------------------------------------------


def owner_of(settings, run_or_meta: dict) -> str | None:
    """A run's owner; runs saved before the beta have none and belong to the owner of this server."""
    return normalize_login(run_or_meta.get("owner")) or normalize_login(settings.owner)


def can_see(settings, user: str | None, run: dict) -> bool:
    """The one rule for run access. Beta off (no user): everyone. Beta on: only the run's owner.
    (Friends seeing each other's shared trips will change only this function.)"""
    if user is None:
        return True
    return owner_of(settings, run) == normalize_login(user)


# --- the areas each person opened ---------------------------------------------------------------------------------


class RecentAreas:
    """data/beta/recent.json: {login: {area_id: when}}. Each person's "recent areas" list shows only theirs, and
    the owner's areas opened in the last week are never evicted to make room for a friend's."""

    def __init__(self, path: Path, wall=time.time):
        self.path, self.wall = path, wall
        self._lock = threading.Lock()

    def _read(self) -> dict:
        import json

        try:
            data = json.loads(self.path.read_text())
            return data if isinstance(data, dict) else {}
        except (FileNotFoundError, ValueError):
            return {}

    def record(self, user: str | None, area_id: str) -> None:
        import json
        import os

        if not user:
            return
        with self._lock:
            data = self._read()
            data.setdefault(user, {})[area_id] = self.wall()
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(json.dumps(data))
            os.replace(tmp, self.path)

    def ids(self, user: str | None) -> set[str]:
        return set(self._read().get(user or "", {}))

    def opened_since(self, user: str | None, seconds: float) -> set[str]:
        now = self.wall()
        return {a for a, t in self._read().get(user or "", {}).items() if isinstance(t, (int, float)) and now - t <= seconds}
