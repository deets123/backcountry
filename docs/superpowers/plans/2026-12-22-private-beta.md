# Private Beta Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a few untrusted friends use the app through Tailscale. Each request is tied to the friend's Tailscale
login, each person's runs, plans and chat are private to them, limits apply per person, and the server stays up on
the owner's laptop.

**Architecture:**
- A new module `api/beta.py` holds:
  - the allowlist, re-read from `.env`;
  - login decoding;
  - the one access rule `can_see(user, run)`;
  - per-person counters;
  - the HTTP middleware (identity, host and origin checks, security headers, rate limit, access log).
- The existing stores and workers gain a `user` argument and keep their behavior when it's `None` (beta off).
- A `backcountry beta` command group installs a LaunchAgent that runs a separate `.worktrees/server` checkout,
  which reads data and `.env` from the main checkout through `BACKCOUNTRY_HOME`.

**Tech Stack:** Python 3.11, FastAPI/Starlette middleware, pytest with TestClient, TypeScript web app with vitest,
macOS launchctl.

**Spec:** `docs/superpowers/specs/2026-12-22-private-beta-design.md`

## Global Constraints

- Beta mode is off unless `BACKCOUNTRY_BETA=1` (in `.env` or the environment) or `serve --beta` is given. With it off,
  every existing test and behavior is unchanged.
- No new dependencies. Use `email.header.decode_header` for RFC 2047, and `logging.handlers.RotatingFileHandler`
  (5 MB, 5 kept) for the log.
- Never commit `.env`, `data/logs/*`, `data/beta/*` or runs. Never put a key in a URL, log, error or fixture.
- In beta mode, a request with no `Tailscale-User-Login` gets 401. A login not on the allowlist gets 403. There are
  no exceptions, including the owner and loopback.
- Someone else's run or plan job is a 404 with the same wording as a missing one: `No run '<id>'` and
  `No such plan.`
- User-facing copy is fixed by the spec:
  - 401: "Open this app through Tailscale."
  - 403: "You're signed in to Tailscale as <login>, but this app hasn't been shared with that account. Ask the
    person who runs it to add you." It must never name the owner.
- Limits:
  - friends: 1 plan job at a time; chat 1 at a time and 150 messages a day; 120 requests a minute; 1 new area
    building or queued at a time;
  - global: new areas 20 an hour (was 6), queue 3, 2 plan jobs, 2 chat slots;
  - the owner is held only by the global limits.
- `com.keel.caffeinate` and every other LaunchAgent are never read, written or unloaded. The only label touched is
  `com.backcountry.server`.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Push normally (never `--no-verify`).

## Review Focus

1. **A run reached by a route other than `_run_for`.** Every route that takes a `run_id` (get, notices, update GET
   and POST, GPX, GeoJSON, keep, chat) must 404 for a non-owner. Task 3 has one parametrised test over all eight.
2. **A login with different case or padding** (`Alice@Example.com `) must match the allowlist and own the same runs
   as `alice@example.com`. Task 1 tests the normalisation, and Task 3 tests ownership across case.
3. **A cross-site POST in text/plain, or with a foreign `Origin`,** carrying a valid identity must be refused before
   it reaches a route. A same-origin POST must still work. Tested in Task 2.
4. **Removing a friend while their plan is running:** the next request is refused, and the job is cancelled. Tested
   in Task 4.
5. **A friend's area evicted, then their old trip opened:** the answer is "being set up again" (503), never a 500 or
   a silent rebuild that skips the queue. Tested in Task 5.

---

### Task 1: Settings, `BACKCOUNTRY_HOME`, logins and the allowlist

**Files:**
- Modify: `src/backcountry/region.py:10-13` (add `HOME_ROOT`)
- Modify: `src/backcountry/ingest.py:29`
- Modify: `src/backcountry/usdata.py:25`
- Modify: `src/backcountry/chat/models.py:152`
- Modify: `src/backcountry/api/store.py:20,28-66`
- Create: `src/backcountry/api/beta.py`
- Test: `tests/test_beta.py`

**Interfaces:**
- Produces:
  - `region.HOME_ROOT: Path`, which is `Path(os.environ["BACKCOUNTRY_HOME"])` when set, else `REPO_ROOT`. Every data
    path (`data/raw`, `data/areas`, `data/osm`, `data/runs`, `data/nps`, `data/ridb`, `data/logs`, `data/beta`) and
    `.env` resolve under it. `regions/` and `web/dist` stay under `REPO_ROOT`.
  - New `Settings` fields:
    - `beta: bool = False`
    - `owner: str | None = None`
    - `users_file: Path | None = None` (the `.env` to re-read)
    - `users: frozenset[str] = frozenset()` (the fixed list, for tests)
    - `host: str | None = None` (`BACKCOUNTRY_HOST`, the ts.net name)
    - `beta_dir: Path | None = None` (`data/beta`)
    - `logs_dir: Path | None = None` (`data/logs`)
  - `Settings.default()` reads `BACKCOUNTRY_BETA`, `BACKCOUNTRY_OWNER`, `BACKCOUNTRY_HOST` and `BACKCOUNTRY_USERS`.
  - `beta.normalize_login(raw: str | None) -> str | None`: RFC 2047 decoded, stripped and lowercased. Empty becomes
    `None`.
  - `beta.Allowlist(settings, clock=time.monotonic)`, with `.allowed(login) -> bool` and `.members() -> frozenset[str]`
    (owner included). It re-reads `settings.users_file` at most once a second when its mtime changed. Only the
    file's `BACKCOUNTRY_USERS` and `BACKCOUNTRY_OWNER` are used, so an edit takes effect. With no `users_file` it
    uses `settings.users | {owner}`.
  - `beta.is_owner(settings, login) -> bool`

- [ ] **Step 1: Write the failing tests**

```python
def test_normalize_login_decodes_trims_and_lowercases():
    assert beta.normalize_login(" Alice@Example.com ") == "alice@example.com"
    assert beta.normalize_login("=?utf-8?q?J=C3=BCrgen@example.com?=") == "jürgen@example.com"
    assert beta.normalize_login("") is None and beta.normalize_login(None) is None

def test_allowlist_rereads_the_env_file(tmp_path):
    env = tmp_path / ".env"
    env.write_text("BACKCOUNTRY_OWNER=me@x.com\nBACKCOUNTRY_USERS=a@x.com, B@x.com\n")
    t = [0.0]
    al = beta.Allowlist(Settings(beta=True, users_file=env), clock=lambda: t[0])
    assert al.members() == {"me@x.com", "a@x.com", "b@x.com"}
    env.write_text("BACKCOUNTRY_OWNER=me@x.com\nBACKCOUNTRY_USERS=b@x.com\n")
    os.utime(env, (time.time() + 5, time.time() + 5))
    t[0] = 0.5
    assert al.allowed("a@x.com")          # checked at most once a second
    t[0] = 1.6
    assert not al.allowed("a@x.com") and al.allowed("B@X.com")

def test_home_root_moves_data_and_env(tmp_path, monkeypatch):
    # reload region/ingest/usdata/store with BACKCOUNTRY_HOME=tmp_path
    assert Settings.default().runs_dir == tmp_path / "data" / "runs" and store.ENV_FILE == tmp_path / ".env"

def test_default_settings_read_beta_values(tmp_path, monkeypatch):
    # BACKCOUNTRY_BETA=1, BACKCOUNTRY_OWNER, BACKCOUNTRY_HOST in env
    s = Settings.default()
    assert s.beta and s.owner == "me@x.com" and s.host == "box.tail1234.ts.net"
```

- [ ] **Step 2: Run them to verify they fail**

Run: `uv run pytest tests/test_beta.py -v`
Expected: FAIL (ImportError: `backcountry.api.beta`)

- [ ] **Step 3: Implement**

Add `HOME_ROOT` and point the paths listed above at it. Add the new `Settings` fields and the
`Settings.default()` reads. Write `beta.py` with `normalize_login`, `Allowlist` and `is_owner`. The `Allowlist`
reads the file with `read_env`.

- [ ] **Step 4: Run the tests and the suite**

Run: `uv run pytest tests/test_beta.py -v && uv run pytest -q -x`
Expected: all PASS

- [ ] **Step 5: Commit**: `beta: settings, BACKCOUNTRY_HOME, login normalisation and an allowlist re-read from .env`

---

### Task 2: The edge: identity, host and origin checks, security headers, `/api/me`, `serve --beta`

**Files:**
- Modify: `src/backcountry/api/beta.py`
- Modify: `src/backcountry/api/app.py:30-133`
- Modify: `src/backcountry/api/endpoints.py` (add `/me`)
- Modify: `src/backcountry/cli.py:470-544`
- Test: `tests/test_beta.py`

**Interfaces:**
- Consumes: Task 1's `Allowlist`, `normalize_login` and `Settings` fields.
- Produces:
  - `beta.user_of(request) -> str | None`. It returns `request.state.user`, which is `None` when beta is off.
  - `app.state.allowlist` (an `Allowlist`, or `None` when beta is off).
  - `GET /api/me` returns `{"beta": bool, "login": str | None, "name": str | None}`. The name is the decoded
    `Tailscale-User-Name`.
  - `beta.CSP`, a `str`, exactly:
    `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://basemap.nationalmap.gov; connect-src 'self' https://basemap.nationalmap.gov; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`
- Order of checks in beta mode:
  1. `Host`: allowed are `settings.host`, `127.0.0.1:<port>` and `localhost:<port>`. Anything else gets 400
     "Wrong address for this app."
  2. Identity: a missing login gets 401, and a login not allowed gets 403.
  3. Non-GET/HEAD methods: a content type other than `application/json`, or an `Origin` present and not equal to
     `https://<settings.host>`, gets 403 "That request didn't come from this app."
- The 401 and 403 answers are JSON `{"error": ...}` under `/api/`, and plain HTML otherwise.
- Every response gets the CSP, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` and
  `X-Frame-Options: DENY`. That includes non-beta responses: the headers are harmless locally.
- With beta on, `create_app` passes `docs_url=None, redoc_url=None, openapi_url=None`.

- [ ] **Step 1: Write the failing tests**

Use a helper `beta_client(env, users={"a@x.com"}, owner="me@x.com", host="box.ts.net")` that returns a TestClient
whose `base_url` is `https://box.ts.net`, plus `H(login)`, which returns the header dict.

```python
def test_no_identity_is_401_even_from_loopback(env):
    r = beta_client(env).get("/api/regions")
    assert r.status_code == 401 and r.json()["error"] == "Open this app through Tailscale."

def test_unknown_login_is_403_and_never_names_the_owner(env):
    r = beta_client(env).get("/api/regions", headers=H("stranger@x.com"))
    assert r.status_code == 403 and "stranger@x.com" in r.json()["error"] and "me@x.com" not in r.text

def test_html_pages_for_non_api_paths(env):
    r = beta_client(env).get("/")
    assert r.status_code == 401 and r.headers["content-type"].startswith("text/html")

def test_allowed_login_case_insensitive_and_me(env):
    r = beta_client(env).get("/api/me", headers=H(" A@X.com"))
    assert r.json() == {"beta": True, "login": "a@x.com", "name": None}

def test_wrong_host_is_400(env):
    assert beta_client(env).get("/api/me", headers=H("a@x.com") | {"host": "evil.example"}).status_code == 400

def test_cross_site_posts_refused_same_origin_allowed(env):
    c = beta_client(env)
    assert c.post("/api/difficulty", content="{}", headers=H("a@x.com") | {"content-type": "text/plain"}).status_code == 403
    assert c.post("/api/difficulty", json={}, headers=H("a@x.com") | {"origin": "https://evil.example"}).status_code == 403
    assert c.post("/api/difficulty", json={}, headers=H("a@x.com") | {"origin": "https://box.ts.net"}).status_code == 400  # reached the route

def test_security_headers_and_no_docs(env):
    c = beta_client(env)
    r = c.get("/api/me", headers=H("a@x.com"))
    assert r.headers["content-security-policy"] == beta.CSP and r.headers["x-content-type-options"] == "nosniff"
    assert c.get("/docs", headers=H("a@x.com")).status_code == 404
    assert c.get("/openapi.json", headers=H("a@x.com")).status_code == 404

def test_beta_off_unchanged(client):
    assert client.get("/api/me").json() == {"beta": False, "login": None, "name": None}

def test_serve_beta_refuses_other_hosts():
    r = CliRunner().invoke(cli.app, ["serve", "--beta", "--host", "0.0.0.0"])
    assert r.exit_code != 0 and "127.0.0.1" in r.output
```

- [ ] **Step 2: Run them to verify they fail**

Run: `uv run pytest tests/test_beta.py -v -k "identity or login or host or cross_site or security or beta_off or serve_beta or html"`
Expected: FAIL

- [ ] **Step 3: Implement** the middleware in `beta.py` as an `install(app, settings)` function that `create_app` calls when
  `settings.beta` is set. Pass `beta` into `Settings` from `serve --beta` (`dataclasses.replace(Settings.default(),
  beta=True)`), and refuse a host other than `127.0.0.1` before anything starts. Add the security headers
  middleware for every response.

- [ ] **Step 4: Run the tests and the suite**

Run: `uv run pytest tests/test_beta.py -v && uv run pytest -q -x`
Expected: all PASS

- [ ] **Step 5: Commit**: `beta: identity from Tailscale, host and origin checks, security headers, /api/me, serve --beta`

---

### Task 3: Run ownership, in one place

**Files:**
- Modify: `src/backcountry/api/store.py:268-359` (RunStore)
- Modify: `src/backcountry/api/endpoints.py` (`get_run`, `_candidate`, `keep_run`, `_plan`, `update_trip`)
- Modify: `src/backcountry/api/beta.py`
- Test: `tests/test_beta_runs.py`

**Interfaces:**
- Consumes: `beta.user_of`, `beta.is_owner` and `Settings.owner`.
- Produces:
  - `beta.owner_of(settings, run_or_meta: dict) -> str | None`: the `owner` field, or `settings.owner` when it's
    missing (old runs).
  - `beta.can_see(settings, user: str | None, run: dict) -> bool`: `True` when `user is None` (beta off), else
    `owner_of(...) == user`. Every run-access decision goes through this one function; the friends piece will
    change only it.
  - `endpoints._run_for(request, run_id) -> dict`: load the run, and raise `NotFound(f"No run {run_id!r}")` unless
    `can_see`. `get_run`, `_candidate` and `keep_run` use only this.
  - `RunStore.new_id()` returns `f"{stamp}-{secrets.token_urlsafe(9)}"` (12 characters).
    `_RUN_ID = r"^\d{8}T\d{6}Z-(?:[0-9a-f]{4}|[A-Za-z0-9_-]{12})$"`.
  - `RunStore.save(run, pending=False)` writes `"owner": run.get("owner")` into the index entry.
  - `RunStore.latest(region_id, trailhead, user=None, default_owner=None)` considers only entries whose owner (with
    missing meaning `default_owner`) equals `user`. With `user is None` it behaves as today.
  - `_plan` and `update_trip` set `run["owner"] = user_of(request)` before saving, when beta is on.

- [ ] **Step 1: Write the failing tests**

```python
ROUTES = [("get", "/api/runs/{id}"), ("get", "/api/runs/{id}/notices"), ("get", "/api/runs/{id}/update"),
          ("post", "/api/runs/{id}/update"), ("get", "/api/runs/{id}/candidates/1.gpx"),
          ("get", "/api/runs/{id}/candidates/1.geojson"), ("post", "/api/runs/{id}/keep"), ("post", "/api/chat")]

@pytest.mark.parametrize("method,path", ROUTES)
def test_someone_elses_run_is_not_found_everywhere(beta_env, method, path):
    rid = plan_as(beta_env, "a@x.com")                     # a saved run owned by a
    r = call(beta_env, method, path, rid, as_="b@x.com")   # chat body: {"run_id": rid, "candidate": 1, "message": "hi"}
    assert r.status_code == 404 and r.json()["error"] == f"No run {rid!r}"

def test_owner_sees_own_run_across_login_case(beta_env):
    rid = plan_as(beta_env, "a@x.com")
    assert call(beta_env, "get", "/api/runs/{id}", rid, as_="A@X.COM").status_code == 200

def test_old_runs_belong_to_the_owner(beta_env):
    rid = save_legacy_run(beta_env)                         # no "owner" field, 4-hex id
    assert call(beta_env, "get", "/api/runs/{id}", rid, as_="me@x.com").status_code == 200
    assert call(beta_env, "get", "/api/runs/{id}", rid, as_="a@x.com").status_code == 404

def test_new_run_ids_are_unguessable():
    rid = RunStore(Path("/tmp/x")).new_id()
    assert re.fullmatch(r"\d{8}T\d{6}Z-[A-Za-z0-9_-]{12}", rid)

def test_diff_never_compares_with_someone_elses_run(beta_env):
    plan_as(beta_env, "a@x.com")
    run = plan_as(beta_env, "b@x.com", full=True)          # same region and trailhead
    assert run["diff"] is None
```

- [ ] **Step 2: Run them to verify they fail**

Run: `uv run pytest tests/test_beta_runs.py -v`
Expected: FAIL (8 parametrised cases return 200)

- [ ] **Step 3: Implement** `owner_of`, `can_see`, `_run_for`, the new ids, the owner in the index and the
  `latest` filter. Route `get_run`, `_candidate` and `keep_run` through `_run_for`.

- [ ] **Step 4: Run the tests and the suite**

Run: `uv run pytest tests/test_beta_runs.py tests/test_api.py tests/test_chat_api.py -v && uv run pytest -q -x`
Expected: all PASS

- [ ] **Step 5: Commit**: `beta: runs belong to their owner; one access rule; unguessable run ids`

---

### Task 4: Per-person limits on plans, chat and requests; removal cancels jobs

**Files:**
- Modify: `src/backcountry/api/plan_jobs.py`
- Modify: `src/backcountry/api/endpoints.py` (`generate`, `start_plan`, `plan_status`, `cancel_plan`, `update_trip`,
  `chat`)
- Modify: `src/backcountry/api/beta.py`
- Test: `tests/test_beta_limits.py`

**Interfaces:**
- Consumes: `user_of`, `is_owner` and `Allowlist.members`.
- Produces:
  - `PlanJobs.start(work, region=None, user=None)` and `PlanJobs.slot(user=None)`. A friend with one job or inline
    plan running gets `Busy("You already have a trip being planned. Wait for it to finish, or cancel it.")`.
  - `PlanJobs.get(job_id, user=None)` and `PlanJobs.cancel(job_id, user=None)` raise `NotFound("No such plan.")`
    for another person's job.
  - `PlanJobs.cancel_user(user) -> int` cancels every searching job of that user.
  - `beta.Counters(clock=time.monotonic, wall=time.time)`:
    - `.hit(user, kind, limit, window_s) -> bool` (sliding window);
    - `.acquire_chat(user) -> bool` and `.release_chat(user)`.
  - Chat for a friend:
    - 1 concurrent: `Busy("You already have a question being answered.")`;
    - 150 per rolling 24 h: `Busy("You've asked 150 questions today. The count resets 24 hours after your first.")`.
  - Requests: 120 per 60 s per friend, else 429 `{"error": "Too many requests. Wait a minute and try again."}`. This
    is checked in the middleware.
  - The middleware sees an allowlist member who has been removed since the last check and calls
    `app.state.plans.cancel_user(login)` once.

- [ ] **Step 1: Write the failing tests**

```python
def test_friend_gets_one_plan_at_a_time_owner_does_not(beta_env):
    jobs = PlanJobs(Settings(plan_jobs=5, area_thread=False))
    hold = threading.Event()  # use area_thread=True with a work fn that waits on `hold`
    ...
    assert raises Busy for second start(user="a@x.com"); a start(user="b@x.com") succeeds; owner may start two

def test_someone_elses_plan_is_not_found(beta_env):
    jid = start_as(beta_env, "a@x.com")
    assert get(beta_env, f"/api/plans/{jid}", as_="b@x.com").status_code == 404
    assert delete(beta_env, f"/api/plans/{jid}", as_="b@x.com").status_code == 404

def test_chat_daily_cap_for_friends():
    c = Counters(clock=lambda: 0.0, wall=lambda: 0.0)
    assert all(c.hit("a@x.com", "chat", 150, 86400) for _ in range(150))
    assert not c.hit("a@x.com", "chat", 150, 86400)

def test_request_rate_limit_429_for_friends_not_owner(beta_env):
    codes = [get(beta_env, "/api/me", as_="a@x.com").status_code for _ in range(121)]
    assert codes[-1] == 429 and codes[-2] == 200
    assert all(get(beta_env, "/api/me", as_="me@x.com").status_code == 200 for _ in range(121))

def test_removed_friend_is_refused_and_their_job_cancelled(beta_env_file):
    jid = start_as(beta_env_file, "a@x.com")     # threaded work waiting on an event
    remove_from_env(beta_env_file, "a@x.com"); advance_clock(2)
    assert get(beta_env_file, "/api/me", as_="a@x.com").status_code == 403
    assert beta_env_file.app.state.plans._jobs[jid]["status"] == "cancelled"
```

- [ ] **Step 2: Run them to verify they fail**

Run: `uv run pytest tests/test_beta_limits.py -v`
Expected: FAIL

- [ ] **Step 3: Implement** the per-user job bookkeeping (store `user` on each job; count live jobs plus inline
  slots per user) and `Counters`. Wire `user_of(request)` into each route. The owner, and `None`, bypass the
  per-person checks.

- [ ] **Step 4: Run the tests and the suite**

Run: `uv run pytest tests/test_beta_limits.py tests/test_plan_jobs.py tests/test_chat_api.py -v && uv run pytest -q -x`
Expected: all PASS

- [ ] **Step 5: Commit**: `beta: per-person limits on plans, chat and requests; removing someone cancels their plans`

---

### Task 5: Areas: a fair queue, 20 an hour, per-person recent lists, and disk safety

**Files:**
- Modify: `src/backcountry/api/area_worker.py`
- Modify: `src/backcountry/api/store.py` (`recent_areas(limit, only=None)`)
- Modify: `src/backcountry/api/endpoints.py` (`regions`, `open_area`, and a new `_run_region` used by `run_notices`,
  `update_check`, `update_trip` and `_chat`)
- Modify: `src/backcountry/api/beta.py` (`RecentAreas`)
- Modify: `src/backcountry/api/app.py`
- Test: `tests/test_beta_areas.py`

**Interfaces:**
- Consumes: `user_of`, `is_owner`, `owner_of`, `Settings.beta_dir`.
- Produces:
  - `DEFAULT_LIMITS["per_hour"] = 20`.
  - `AreaWorker.request(spec, user=None)`: a friend who already has an area queued, preparing or in `trails` gets
    `Busy("You already have an area being set up. It'll be ready in about a minute; then you can open another.")`.
    Areas that are already ready never count.
  - `AreaWorker.spec_of(area_id) -> AreaSpec`, extracted from `newer_data`.
  - `AreaWorker.pins: Callable[[dict], bool]` (default `lambda meta: True`). The app sets it to
    `lambda meta: owner_of(settings, meta) == settings.owner` in beta mode. `_referenced()` counts only pinning
    index entries.
  - `AreaWorker.protected: Callable[[], set[str]]` (default empty). The app sets it to the areas the owner opened in
    the last 7 days. `_make_room` never evicts these.
  - In `_make_room`: an area still referenced by any run, but not pinned, has its raw data removed and its
    `data/areas/<id>.yaml` kept. That way the run's area is known and can be rebuilt.
  - `beta.RecentAreas(path)`, with `.record(user, area_id)`, `.ids(user) -> set[str]` and
    `.opened_since(user, seconds) -> set[str]`, stored as JSON at `data/beta/recent.json` (written atomically).
    Recorded on `POST /api/areas` and on plan starts.
  - `GET /api/regions` in beta mode returns `recent_areas` filtered to `RecentAreas.ids(user)`.
  - `endpoints._run_region(request, run)` returns the loaded region. When the area has a yaml but no cut, it calls
    `areas.request(areas.spec_of(id), user=...)` and raises `Preparing("This trip's area is being set up again. Try
    again in a minute or two.")`, which maps to HTTP 503. A `Busy` from that request passes through as 429.

- [ ] **Step 1: Write the failing tests**

```python
def test_friend_one_area_at_a_time_ready_areas_free(worker_env):
    w.request(spec("a1"), user="a@x.com")
    with pytest.raises(Busy, match="already have an area"):
        w.request(spec("a2"), user="a@x.com")
    w.request(spec("a2"), user="b@x.com")                 # another friend takes their turn
    w.run_pending(); w.request(spec("a3"), user="a@x.com") # a1 done: free again

def test_global_hourly_cap_is_20():
    assert DEFAULT_LIMITS["per_hour"] == 20

def test_friend_runs_do_not_pin_areas_owner_runs_do(worker_env):
    # over budget; area F referenced only by a@x.com's run, area O by an owner run
    w._make_room()
    assert not raw("F").exists() and yaml("F").exists() and raw("O").exists()

def test_owner_recent_areas_are_never_evicted(worker_env):
    w.protected = lambda: {"P"}; w._make_room()
    assert raw("P").exists()

def test_recent_areas_are_per_person(beta_env):
    open_area_as(beta_env, "a@x.com", "acadia")
    assert ids(get(beta_env, "/api/regions", as_="b@x.com").json()["recent_areas"]) == []
    assert ids(get(beta_env, "/api/regions", as_="a@x.com").json()["recent_areas"]) == ["acadia..."]

def test_evicted_friend_area_is_set_up_again_on_reopen(beta_env):
    rid = plan_as(beta_env, "a@x.com"); evict_raw(beta_env, region_of(rid))
    r = get(beta_env, f"/api/runs/{rid}/notices", as_="a@x.com")
    assert r.status_code == 503 and "being set up again" in r.json()["error"]
    assert beta_env.app.state.areas.status[region_of(rid)]["status"] == "queued"
```

- [ ] **Step 2: Run them to verify they fail**

Run: `uv run pytest tests/test_beta_areas.py -v`
Expected: FAIL

- [ ] **Step 3: Implement** as above. Track each user's in-flight area in `AreaWorker` (a dict from login to area
  id, cleared when the status leaves queued, preparing and trails). Add the `Preparing` exception handler, giving
  503, in `app.py`.

- [ ] **Step 4: Run the tests and the suite**

Run: `uv run pytest tests/test_beta_areas.py tests/test_api_areas.py tests/test_api_cuts.py -v && uv run pytest -q -x`
Expected: all PASS. If an existing test pins `per_hour == 6`, update it, because the spec raised the cap. Record
the update as a ruling.

- [ ] **Step 5: Commit**: `beta: a fair area queue (one each, 20 an hour), per-person recent areas, friends can't fill the disk`

---

### Task 6: The access log

**Files:**
- Modify: `src/backcountry/api/beta.py`
- Modify: `.gitignore`, and create `data/logs/.gitkeep` and `data/beta/.gitkeep`
- Test: `tests/test_beta.py`

**Interfaces:**
- Produces: `beta.access_logger(logs_dir) -> logging.Logger`, named `backcountry.access` and writing to
  `logs_dir/access.log` with `RotatingFileHandler(maxBytes=5_000_000, backupCount=5)`. Each line is
  `<iso time> <login or -> <METHOD> <route template> <status> <ms>ms`, plus ` refused=<reason>` for 400, 401, 403
  and 429 answers from the middleware. `<route template>` comes from `request.scope["route"].path` when a route
  matched, else `"(static)"` for the web app or `"(none)"`.
- Logged only in beta mode.

- [ ] **Step 1: Write the failing test**

```python
def test_access_log_has_who_what_status_and_nothing_else(beta_env_logs):
    rid = plan_as(beta_env_logs, "a@x.com")
    get(beta_env_logs, f"/api/runs/{rid}/candidates/1.gpx?day=1", as_="a@x.com")
    post(beta_env_logs, "/api/chat", {"run_id": rid, "candidate": 1, "message": "secret words"}, as_="a@x.com")
    get(beta_env_logs, "/api/regions", as_="stranger@x.com")
    text = (logs_dir / "access.log").read_text()
    assert "a@x.com GET /api/runs/{run_id}/candidates/{n}.gpx 200" in text
    assert rid not in text and "day=1" not in text and "secret words" not in text
    assert "stranger@x.com GET /api/regions 403" in text and "refused=not-allowed" in text
    assert "NPS" not in text and "RIDB" not in text
```

- [ ] **Step 2: Run it to verify it fails**

Run: `uv run pytest tests/test_beta.py::test_access_log_has_who_what_status_and_nothing_else -v`
Expected: FAIL

- [ ] **Step 3: Implement** the logger and wire it into the beta middleware. Add the `.gitignore` entries
  `data/logs/*`, `!data/logs/.gitkeep`, `data/beta/*` and `!data/beta/.gitkeep`.

- [ ] **Step 4: Run the tests and the suite**

Run: `uv run pytest tests/test_beta.py -v && uv run pytest -q -x`
Expected: all PASS

- [ ] **Step 5: Commit**: `beta: an access log of who did what, without bodies, ids or keys`

---

### Task 7: The web app: who's signed in, refusals, and the CSP checked in a real browser

**Files:**
- Modify: `web/src/api.ts` (add `getMe()`; map 401 and 403 to the server's wording)
- Modify: `web/src/types.ts` (`Me`)
- Modify: `web/src/store.ts`, `web/src/app.ts`, `web/src/panels/plan.ts` (a `Signed in as <name or login>
  (Tailscale)` note at the bottom of the plan panel, only when `beta` is true)
- Test: `web/src/api.test.ts`, `web/src/panels/plan.test.ts`

**Interfaces:**
- Consumes: `GET /api/me` → `{beta, login, name}` (Task 2).
- Produces: `getMe(): Promise<Me>`. A failure leaves the note hidden; it never blocks the app.

- [ ] **Step 1: Write the failing tests**

```ts
test("getMe returns the server's answer", async () => { /* stub fetch → {beta:true,login:"a@x.com",name:"Ann"} */ });
test("401 keeps the server's wording", async () => { /* stub 401 {error:"Open this app through Tailscale."} → ApiError with that message, status 401 */ });
test("plan panel shows who is signed in only in beta", () => {
  expect(renderPlan({ ...state, me: { beta: true, login: "a@x.com", name: "Ann" } })).toContain("Signed in as Ann (Tailscale)");
  expect(renderPlan({ ...state, me: { beta: false, login: null, name: null } })).not.toContain("Signed in as");
});
test("the signed-in name is escaped", () => { /* name "<b>x" → "&lt;b&gt;x" */ });
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd web && npx vitest run src/api.test.ts src/panels/plan.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement** `getMe` (called once at start), `me` in the store, and the note.

- [ ] **Step 4: Run the tests, the build and a CSP check in a browser**

Run: `cd web && npm test && npm run build`
Expected: all PASS, and the build succeeds.

Then, in the scratchpad (never in the repo):
1. Write a `.env` for a throwaway `BACKCOUNTRY_HOME`: `BACKCOUNTRY_BETA=1`, `BACKCOUNTRY_OWNER=me@x.com` and
   `BACKCOUNTRY_HOST=127.0.0.1:8765`. Symlink that home's `data/areas`, `data/raw` and `data/osm` to the main
   checkout's, and keep `data/runs` empty.
2. Start `uv run backcountry serve --beta --port 8765`.
3. Run a Playwright script with `extraHTTPHeaders: {"Tailscale-User-Login": "me@x.com"}`. It should open the app,
   search "Acadia", open it, and plan a day hike.

Expected: no `securitypolicyviolation` events or CSP console errors, the map tiles load, and the plan finishes. Fix
the CSP in `beta.CSP` and its test if the browser shows something it blocks; ledger it as a ruling. Stop the server
afterwards.

- [ ] **Step 5: Commit**: `web: show who's signed in (beta); refusals keep the server's wording`

---

### Task 8: `backcountry beta`: install, uninstall, update, status

**Files:**
- Create: `src/backcountry/beta_ops.py`
- Modify: `src/backcountry/cli.py` (add a `beta_app` Typer group)
- Test: `tests/test_beta_ops.py`

**Interfaces:**
- Produces:
  - `LABEL = "com.backcountry.server"`.
  - `plist_text(server_dir: Path, home: Path, uv: Path) -> str`, with:
    - `ProgramArguments` `[uv, "run", "backcountry", "serve", "--beta"]`;
    - `WorkingDirectory` set to `server_dir`;
    - `EnvironmentVariables` `{"BACKCOUNTRY_HOME": str(home), "BACKCOUNTRY_BETA": "1", "PATH": ...}`;
    - `RunAtLoad` true, `KeepAlive` true and `ThrottleInterval` 10;
    - stdout and stderr to `home/data/logs/server.out.log` and `server.err.log`.
  - `install(home, run=subprocess.run, la_dir=~/Library/LaunchAgents) -> list[str]`. It makes the
    `home/.worktrees/server` worktree detached at `origin/main` after `git fetch` (or reuses it), then runs
    `npm ci && npm run build` in its `web/`, then `uv sync`. It writes `la_dir/com.backcountry.server.plist`, then
    runs `launchctl bootout` (ignoring failure) followed by `launchctl bootstrap gui/<uid> <plist>`. It returns the
    lines it printed.
  - `uninstall(...)`: bootout and remove that one plist. The worktree is kept, and it says so.
  - `update(...)`: `git fetch`, `git checkout --detach origin/main` in the server worktree, rebuild web, then
    `launchctl kickstart -k gui/<uid>/com.backcountry.server`.
  - `status(home, settings, run=...) -> list[str]`: whether the agent is loaded (`launchctl print`), whether
    `http://127.0.0.1:8000/api/me` answers (401 counts as up), `tailscale serve status`, whether Ollama answers at
    its URL, the allowlist size, and the last 10 `refused=` lines from the access log.
  - Every external call goes through `run`, so tests inject a fake and nothing real is touched.

- [ ] **Step 1: Write the failing tests**

```python
def test_plist_runs_the_server_copy_with_home_and_beta(tmp_path):
    d = plistlib.loads(plist_text(tmp_path / "srv", tmp_path, Path("/opt/homebrew/bin/uv")).encode())
    assert d["Label"] == "com.backcountry.server" and d["ProgramArguments"][-2:] == ["serve", "--beta"]
    assert d["WorkingDirectory"] == str(tmp_path / "srv") and d["EnvironmentVariables"]["BACKCOUNTRY_HOME"] == str(tmp_path)
    assert d["KeepAlive"] is True and d["RunAtLoad"] is True

def test_install_only_touches_its_own_agent(tmp_path):
    la = tmp_path / "LaunchAgents"; la.mkdir(); (la / "com.keel.caffeinate.plist").write_text("keel")
    calls = []; install(tmp_path, run=fake(calls), la_dir=la)
    assert (la / "com.keel.caffeinate.plist").read_text() == "keel"
    assert all("keel" not in " ".join(c) for c in calls)
    assert any(c[:2] == ["launchctl", "bootstrap"] and c[-1].endswith("com.backcountry.server.plist") for c in calls)

def test_uninstall_removes_only_its_plist(tmp_path): ...
def test_status_reports_refusals_from_the_log(tmp_path): ...
```

- [ ] **Step 2: Run them to verify they fail**

Run: `uv run pytest tests/test_beta_ops.py -v`
Expected: FAIL

- [ ] **Step 3: Implement** `beta_ops.py` and the CLI group (`backcountry beta install|uninstall|update|status`).
  The CLI passes `home=REPO_ROOT` of the checkout it runs from, which is the main checkout when the owner runs it.

- [ ] **Step 4: Run the tests and the suite**

Run: `uv run pytest tests/test_beta_ops.py -v && uv run pytest -q -x`
Expected: all PASS. Don't run the real `install` here. It's the owner's step, per the runbook.

- [ ] **Step 5: Commit**: `beta: backcountry beta install/uninstall/update/status (its own LaunchAgent only)`

---

### Task 9: Runbook and docs

**Files:**
- Create: `docs/beta.md`
- Modify: `.env.example` (`BACKCOUNTRY_BETA`, `BACKCOUNTRY_OWNER`, `BACKCOUNTRY_USERS`, `BACKCOUNTRY_HOST`, left
  blank, each with a one-line comment)
- Modify: `README.md` (a "Sharing with friends (private beta)" section pointing to `docs/beta.md`)
- Modify: `PROGRESS.md` (the milestone, what's known to be wrong, open questions)
- Modify: `docs/ROADMAP.md` (mark the beta done; add friends as the next piece)

`docs/beta.md` covers each of the spec's §9 items as numbered steps, with exact commands:
- one-time setup:
  - MagicDNS and HTTPS;
  - a non-identifying machine name, with the warning about the public certificate log;
  - keeping the laptop untagged;
  - the access rule JSON, and deleting any `"src": ["*"]` rule;
  - `tailscale serve --bg 8000`;
  - the `.env` values;
  - `backcountry beta install`;
  - `sudo pmset -c sleep 0`;
  - `brew services start ollama`;
  - Tailscale set to open at login;
- adding a friend (a single-use share invite, plus `BACKCOUNTRY_USERS`);
- removing a friend (both places);
- `backcountry beta status` and reading the log;
- `backcountry beta update` after a merge;
- refreshing the US index every few months;
- what happens when the laptop is off;
- the 6-user free plan note.

- [ ] **Step 1: Write the docs**
- [ ] **Step 2: Check them**

Run: `git diff --stat && grep -n "BACKCOUNTRY_" .env.example && uv run pytest -q`
Expected: no key values in `.env.example`, and the suite passes.

- [ ] **Step 3: Commit**: `docs: private beta runbook; README, PROGRESS and ROADMAP`
