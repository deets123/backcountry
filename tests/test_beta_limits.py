"""Private beta: per-person limits (plans, chat, requests), and removing someone cancels their plans."""

import os
import threading
import time
from dataclasses import replace

import pytest

from backcountry.api.area_worker import Busy
from backcountry.api.beta import Counters
from backcountry.api.plan_jobs import PlanJobs
from backcountry.api.store import NotFound, Settings
from conftest import BetaClient


def _waiting(hold):
    def work(on_snapshot, stop):
        while not hold.is_set() and not stop():
            time.sleep(0.01)
        return {"run_id": "x"}
    return work


def test_friend_gets_one_plan_at_a_time_owner_does_not():
    jobs, hold = PlanJobs(Settings(plan_jobs=5)), threading.Event()
    try:
        jobs.start(_waiting(hold), user="a@x.com", limited=True)
        with pytest.raises(Busy, match="You already have a trip being planned"):
            jobs.start(_waiting(hold), user="a@x.com", limited=True)
        with pytest.raises(Busy, match="You already have a trip being planned"):
            with jobs.slot(user="a@x.com"):
                pass
        jobs.start(_waiting(hold), user="b@x.com", limited=True)  # another friend
        jobs.start(_waiting(hold), user="me@x.com")  # the owner: global cap only
        jobs.start(_waiting(hold), user="me@x.com")
    finally:
        hold.set()


def test_someone_elses_plan_is_not_found():
    jobs, hold = PlanJobs(Settings(plan_jobs=5)), threading.Event()
    try:
        jid = jobs.start(_waiting(hold), user="a@x.com", limited=True)
        with pytest.raises(NotFound, match="No such plan."):
            jobs.get(jid, user="b@x.com")
        with pytest.raises(NotFound, match="No such plan."):
            jobs.cancel(jid, user="b@x.com")
        assert jobs.get(jid, user="a@x.com")["status"] == "searching"
        assert jobs.get(jid)["status"] == "searching"  # beta off: no users
    finally:
        hold.set()


def test_someone_elses_plan_is_not_found_over_http(beta, grid):
    jid = beta.post("/api/regions/dolly_sods/plans", {"trailhead": str(grid.ids["g00"]), "total": "2.4-5.1"},
                    as_="a@x.com").json()["job_id"]
    assert beta.get(f"/api/plans/{jid}", as_="b@x.com").status_code == 404
    assert beta.call("delete", f"/api/plans/{jid}", "b@x.com").status_code == 404
    assert beta.get(f"/api/plans/{jid}", as_="a@x.com").status_code == 200


def test_cancel_user_cancels_only_their_searching_jobs():
    jobs, hold = PlanJobs(Settings(plan_jobs=5)), threading.Event()
    try:
        a = jobs.start(_waiting(hold), user="a@x.com", limited=True)
        b = jobs.start(_waiting(hold), user="b@x.com", limited=True)
        assert jobs.cancel_user("a@x.com") == 1
        assert jobs.get(a)["status"] == "cancelled" and jobs.get(b)["status"] == "searching"
    finally:
        hold.set()


def test_counters_sliding_window():
    t = [0.0]
    c = Counters(clock=lambda: t[0])
    assert all(c.hit("a@x.com", "chat", 150, 86400) for _ in range(150))
    assert not c.hit("a@x.com", "chat", 150, 86400) and c.hit("b@x.com", "chat", 150, 86400)
    t[0] = 86401
    assert c.hit("a@x.com", "chat", 150, 86400)


def test_one_chat_at_a_time_per_friend():
    c = Counters()
    assert c.acquire_chat("a@x.com") and not c.acquire_chat("a@x.com") and c.acquire_chat("b@x.com")
    c.release_chat("a@x.com")
    assert c.acquire_chat("a@x.com")


def test_chat_limits_over_http(beta, grid, monkeypatch):
    rid = beta.plan("a@x.com", grid)["run_id"]
    counters = beta.app.state.counters
    counters.acquire_chat("a@x.com")
    r = beta.post("/api/chat", {"run_id": rid, "candidate": 1, "message": "hi"}, as_="a@x.com")
    assert r.status_code == 429 and r.json()["error"] == "You already have a question being answered."
    counters.release_chat("a@x.com")
    for _ in range(150):
        counters.hit("a@x.com", "chat", 150, 86400)
    r = beta.post("/api/chat", {"run_id": rid, "candidate": 1, "message": "hi"}, as_="a@x.com")
    assert r.status_code == 429 and "150 questions today" in r.json()["error"]


def test_request_rate_limit_429_for_friends_not_owner(beta):
    codes = [beta.get("/api/me", as_="a@x.com").status_code for _ in range(121)]
    assert codes[-2] == 200 and codes[-1] == 429
    assert beta.get("/api/me", as_="a@x.com").json()["error"] == "Too many requests. Wait a minute and try again."
    assert all(beta.get("/api/me", as_="me@x.com").status_code == 200 for _ in range(130))


def test_removed_friend_is_refused_and_their_job_cancelled(beta_settings, tmp_path):
    env = tmp_path / ".env"
    env.write_text("BACKCOUNTRY_USERS=a@x.com,b@x.com\n")
    client = BetaClient(replace(beta_settings, users_file=env))
    hold = threading.Event()
    try:
        jid = client.app.state.plans.start(_waiting(hold), user="a@x.com", limited=True)
        assert client.get("/api/me", as_="a@x.com").status_code == 200
        env.write_text("BACKCOUNTRY_USERS=b@x.com\n")
        later = time.time() + 5
        os.utime(env, (later, later))
        client.app.state.allowlist._checked = None  # skip the once-a-second wait
        assert client.get("/api/me", as_="b@x.com").status_code == 200  # any request notices the change
        assert client.app.state.plans.get(jid)["status"] == "cancelled"
        assert client.get("/api/me", as_="a@x.com").status_code == 403
    finally:
        hold.set()
