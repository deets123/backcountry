"""The hike log's file: {login: {hike_id: record}}, written whole under a lock like trips.json. Private to each person:
no friends route reads it."""
from __future__ import annotations

from backcountry.api.beta import normalize_login
from backcountry.api.friends import LimitError, _JsonFile, _now

MAX_HIKES = 1000


class HikeStore(_JsonFile):
    def put(self, user: str, hike_id: str, record: dict) -> dict:
        user = normalize_login(user)
        with self._lock:
            data = self._read()
            mine = data.setdefault(user, {})
            if hike_id not in mine and len(mine) >= MAX_HIKES:
                raise LimitError(f"You can log at most {MAX_HIKES} hikes. Delete one to log another.")
            mine[hike_id] = record | {"saved_at": _now()}
            self._write(data)
            return dict(mine[hike_id])

    def get(self, user: str, hike_id: str) -> dict | None:
        rec = self.of(user).get(hike_id)
        return rec if isinstance(rec, dict) else None

    def of(self, user: str) -> dict[str, dict]:
        mine = self._read().get(normalize_login(user) or "", {})
        return {k: v for k, v in mine.items() if isinstance(v, dict)} if isinstance(mine, dict) else {}

    def delete(self, user: str, hike_id: str) -> bool:
        user = normalize_login(user)
        with self._lock:
            data = self._read()
            if hike_id not in data.get(user, {}):
                return False
            del data[user][hike_id]
            self._write(data)
            return True
