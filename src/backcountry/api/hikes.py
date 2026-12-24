"""The hike log's file: {login: {hike_id: record}}, written whole under a lock like trips.json. Private to each person:
no friends route reads it."""
from __future__ import annotations

import json
import os

from backcountry.api.beta import normalize_login
from backcountry.api.friends import LimitError, _JsonFile, _now

MAX_HIKES = 1000


def _whole(rec) -> bool:
    """A record with everything an answer needs (one edited by hand may not have it: it is skipped, not a 500)."""
    snap = rec.get("snap") if isinstance(rec, dict) else None
    return (isinstance(snap, dict) and all(k in rec for k in ("run_id", "candidate", "started_on", "finished_on"))
            and isinstance(rec["run_id"], str)
            and isinstance(snap.get("length_m"), (int, float)) and isinstance(snap.get("days"), list))


class Unreadable(RuntimeError):
    """hikes.json exists but can't be read. Reads and writes both refuse it (HTTP 503, which a phone retries), so it
    is never shown as an empty history nor written over."""

    MESSAGE = "Your hike log can't be read right now. Nothing was changed."


class HikeStore(_JsonFile):
    def _read_for_write(self) -> dict:
        """The file as it is. Unlike the other stores, an unreadable file is refused, never treated as empty."""
        try:
            data = json.loads(self.path.read_text())
        except FileNotFoundError:
            return {}
        except (ValueError, OSError) as e:
            raise Unreadable(f"{self.path.name} can't be read; nothing was changed.") from e
        if not isinstance(data, dict):
            raise Unreadable(f"{self.path.name} isn't a hike log; nothing was changed.")
        return data

    def _write(self, data: dict) -> None:
        """Compact, flushed to disk before it replaces the old file."""
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        with open(tmp, "w") as f:
            json.dump(data, f, separators=(",", ":"), sort_keys=True)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, self.path)

    def put(self, user: str, hike_id: str, record: dict) -> dict:
        user = normalize_login(user)
        with self._lock:
            data = self._read_for_write()
            mine = data.get(user) if isinstance(data.get(user), dict) else {}
            data[user] = mine
            if hike_id not in mine and len(mine) >= MAX_HIKES:
                raise LimitError(f"You can log at most {MAX_HIKES} hikes. Delete one to log another.")
            mine[hike_id] = record | {"saved_at": _now()}
            self._write(data)
            return dict(mine[hike_id])

    def get(self, user: str, hike_id: str) -> dict | None:
        rec = self.of(user).get(hike_id)
        return rec if isinstance(rec, dict) else None

    def of(self, user: str) -> dict[str, dict]:
        mine = self._read_for_write().get(normalize_login(user) or "", {})
        return {k: v for k, v in mine.items() if _whole(v)} if isinstance(mine, dict) else {}

    def stored(self, user: str) -> int:
        """How many records this person has, readable or not."""
        mine = self._read_for_write().get(normalize_login(user) or "", {})
        return len(mine) if isinstance(mine, dict) else 0

    def delete(self, user: str, hike_id: str) -> bool:
        user = normalize_login(user)
        with self._lock:
            data = self._read_for_write()
            if not isinstance(data.get(user), dict) or hike_id not in data[user]:
                return False
            del data[user][hike_id]
            self._write(data)
            return True
