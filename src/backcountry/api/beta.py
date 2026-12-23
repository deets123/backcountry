"""Private beta: friends reach the app through `tailscale serve`, which tells us who each request is from.

Tailscale adds Tailscale-User-Login to every request it proxies (people the laptop is shared with included) and
removes any such header a client sends, so the login can be trusted as long as the server listens only on
127.0.0.1. On top of Tailscale's share, the app keeps its own allowlist (BACKCOUNTRY_USERS in .env), re-read when
the file changes, so removing someone takes effect without a restart. See docs/beta.md.
"""

import time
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
