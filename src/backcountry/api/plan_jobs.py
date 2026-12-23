"""Plans that run in the background, so the phone can show the first trips while the search goes on.

POST /regions/{id}/plans starts one and returns its id; GET /plans/{id} returns the trips found so far
("searching", not saved) or the final run ("done", saved like /generate saves it). At most Settings.plan_jobs
(default MAX_PLAN_JOBS) run at a time for everyone (no accounts yet); finished jobs are forgotten JOB_TTL_S after
they finish.
"""

import logging
import re
from contextlib import contextmanager
import secrets
import threading
import time

from backcountry.api.area_worker import Busy
from backcountry.api.store import NotFound
from backcountry.planning import RequestError

MAX_PLAN_JOBS = 2
YOURS_RUNNING = "You already have a trip being planned. Wait for it to finish, or cancel it."
JOB_TTL_S = 600.0
FAILED = "Couldn't plan this trip. Try again."
_JOB_ID = re.compile(r"^[0-9a-f]{16}$")
log = logging.getLogger("backcountry.api")


class PlanJobs:
    def __init__(self, settings, clock=time.monotonic):
        self.settings, self.clock = settings, clock
        self._jobs: dict[str, dict] = {}
        self._inline = 0
        self._inline_by: dict[str, int] = {}  # friends planning inline right now
        self._lock = threading.RLock()

    def _expire(self) -> None:
        now = self.clock()
        for job_id in [j for j, job in self._jobs.items() if job["finished"] is not None and now - job["finished"] > JOB_TTL_S]:
            del self._jobs[job_id]

    @property
    def cap(self) -> int:
        return getattr(self.settings, "plan_jobs", MAX_PLAN_JOBS)

    def running(self) -> int:
        """Plans being worked on right now: job threads still alive (a cancelled one counts until its search has
        actually stopped) plus requests planning inline (`slot`)."""
        with self._lock:
            live = sum(1 for j in self._jobs.values() if j.get("thread") is not None and j["thread"].is_alive())
            return live + self._inline

    def running_for(self, user: str) -> int:
        """Plans this person has being worked on (job threads alive, or searching, plus inline plans)."""
        with self._lock:
            live = sum(1 for j in self._jobs.values() if j.get("user") == user and (
                (j.get("thread") is not None and j["thread"].is_alive()) or j["status"] == "searching"))
            return live + self._inline_by.get(user, 0)

    def regions_in_use(self) -> set[str]:
        with self._lock:
            return {j["region"] for j in self._jobs.values()
                    if j.get("region") and j.get("thread") is not None and j["thread"].is_alive()}

    @contextmanager
    def slot(self, user: str | None = None):
        """A planning slot for a request that plans inline (the old generate and the saved-trip update). With
        `user` (a friend in beta mode), one plan at a time for them as well."""
        with self._lock:
            if user is not None and self.running_for(user) >= 1:
                raise Busy(YOURS_RUNNING)
            if self.running() >= self.cap:
                raise Busy("The server is busy planning other trips. Try again in a minute.")
            self._inline += 1
            if user is not None:
                self._inline_by[user] = self._inline_by.get(user, 0) + 1
        try:
            yield
        finally:
            with self._lock:
                self._inline -= 1
                if user is not None:
                    self._inline_by[user] -= 1
                    if not self._inline_by[user]:
                        del self._inline_by[user]

    def start(self, work, region: str | None = None, user: str | None = None, limited: bool = False) -> str:
        """Run `work(on_snapshot, stop) -> run` and keep what it hands over; `stop()` turns true when the phone
        gave up, and the work is expected to end soon after. Raises Busy when too many are running. `user` owns
        the job (beta mode); `limited`: that user may have only one at a time (friends, not the owner)."""
        with self._lock:
            self._expire()
            if limited and user is not None and self.running_for(user) >= 1:
                raise Busy(YOURS_RUNNING)
            if self.running() >= self.cap:
                raise Busy("The server is busy planning other trips. Try again in a minute.")
            job_id = secrets.token_hex(8)
            self._jobs[job_id] = {"status": "searching", "run": None, "message": None, "field": None, "finished": None,
                                  "cancelled": False, "thread": None, "region": region, "user": user}
        if self.settings.area_thread:
            t = threading.Thread(target=self._run, args=(job_id, work), daemon=True)
            with self._lock:
                self._jobs[job_id]["thread"] = t
            t.start()
        else:
            self._run(job_id, work)  # tests: synchronous
        return job_id

    def _set(self, job_id: str, **fields) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if job is not None and job["status"] != "cancelled":  # a late result of a cancelled job is dropped
                job.update(fields)

    def cancel(self, job_id: str, user: str | None = None) -> None:
        """The phone gave up on this plan: the search is told to stop; its slot is free once it has."""
        if not isinstance(job_id, str) or not _JOB_ID.match(job_id):
            raise NotFound("No such plan.")
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None:
                raise NotFound("No such plan (it may have expired).")
            if user is not None and job.get("user") != user:
                raise NotFound("No such plan.")
            if job["status"] == "searching":
                job.update(status="cancelled", run=None, finished=self.clock(), cancelled=True)

    def cancel_user(self, user: str) -> int:
        """Stop every plan this person has searching (they were removed from the beta); returns how many."""
        n = 0
        with self._lock:
            for job in self._jobs.values():
                if job.get("user") == user and job["status"] == "searching":
                    job.update(status="cancelled", run=None, finished=self.clock(), cancelled=True)
                    n += 1
        return n

    def _stopped(self, job_id: str) -> bool:
        job = self._jobs.get(job_id)
        return job is None or job["cancelled"]

    def _run(self, job_id: str, work) -> None:
        try:
            run = work(lambda partial: self._set(job_id, run=partial), lambda: self._stopped(job_id))
            self._set(job_id, status="done", run=run, finished=self.clock())
        except RequestError as e:
            self._set(job_id, status="failed", message=str(e), field=e.field, finished=self.clock())
        except NotFound as e:
            self._set(job_id, status="failed", message=str(e), finished=self.clock())
        except Exception:
            log.exception("plan job %s failed", job_id)  # details stay in the server log
            self._set(job_id, status="failed", message=FAILED, finished=self.clock())

    def get(self, job_id: str, user: str | None = None) -> dict:
        if not isinstance(job_id, str) or not _JOB_ID.match(job_id):
            raise NotFound("No such plan.")
        with self._lock:
            self._expire()
            job = self._jobs.get(job_id)
            if job is None:
                raise NotFound("No such plan (it may have expired).")
            if user is not None and job.get("user") != user:
                raise NotFound("No such plan.")
            return {k: job[k] for k in ("status", "run", "message", "field")}
