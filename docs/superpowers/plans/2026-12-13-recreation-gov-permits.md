# Recreation.gov permits and tickets Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Recreation.gov permits and tickets (found through recreation areas by name, by facility location inside the area, and through OSM recreation.gov links on the route's trails) appear in every trip's "Before you go" block, quoted, linked and dated.

**Architecture:** A new `ridb.py` client mirrors `nps.py` (header key, disk cache, background attach on area load, never in a plan's path) and yields per-area facility data. That data rides inside the existing `park` dict as `park["rec"]`, so `plan_trip`, `plan_route` and the endpoints need no new parameters; `notices.assemble` reads it and calls a new pure `ridb_notices`. Trail links come from the OSM permit notices' own recreation.gov links, so saved runs re-match without the graph.

**Tech Stack:** Python standard library (urllib, json), FastAPI, the existing TypeScript web app. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-13-recreation-gov-permits-design.md`

## Global Constraints

- CLAUDE.md rules 2, 4, 7: quote, date and source everything; "unknown" where silent; no raw ids in user text (facility ids appear only inside booking URLs).
- Host fixed to `https://ridb.recreation.gov/api/v1`; key from `BACKCOUNTRY_RIDB_API_KEY` (environment or `.env`), sent only as the `apikey` header; never in a URL, log, error, payload or fixture; redirects not followed; responses capped at 5 MB, read as JSON.
- Facility types kept: `Permit`, `Ticket Facility`. Names containing "Commercial Use" dropped.
- Booking links: `https://www.recreation.gov/permits/{id}` (Permit), `https://www.recreation.gov/ticket/facility/{id}` (Ticket Facility).
- Cache `data/ridb/` (git-ignored); facility lists refresh after 7 days; a 429 pauses all Recreation.gov fetching for 5 minutes; transient failures retry after 60 s.
- Request budget per area: at most 3 name-matched recreation areas, at most 10 pages of 50 per list.
- Exact copy: `"Permit listings from Recreation.gov aren't set up on this server."`, `"Couldn't reach Recreation.gov; last tried {hh:mm}."`, `"Recreation.gov lists more facilities here than were checked."`, notice text `"{name} (Recreation.gov): {first sentence}"`, seasonal `"{prefix} (Recreation.gov): permits by season: {season}; {season}."`.

## Review Focus

1. A facility at `0,0` or with no coordinates found by the place search: never treated as inside any area (Task 2 `test_place_rule_ignores_zero_coordinates`).
2. A description that is empty, HTML-only, or starts with a link: the notice is the name alone, no stray markup (Task 1 `test_empty_and_html_only_descriptions`).
3. RIDB returning a facility id with letters (activity passes look like `AP26546`) in an OSM link or a list: never names a cache file, never crashes (Task 2 `test_non_numeric_ids_are_refused`).
4. An area opened with no RIDB key but an NPS key (and the reverse): each source says only its own line (Task 3 `test_sources_report_independently`).
5. A saved trip from before this piece: re-matching works with no `rec` data stored (Task 3 `test_run_notices_include_recreation_gov`).

---

### Task 1: `ridb_notices` and assemble integration (pure)

**Files:** Modify `src/backcountry/notices.py`; create `tests/fixtures/ridb/` (recorded: `zion_facilities.json`, `shen_facilities.json`, `alpine_lakes_near.json`, `dolly_sods_near.json`, trimmed to `FacilityID, FacilityName, FacilityTypeDescription, FacilityDescription, FacilityLatitude, FacilityLongitude, LastUpdatedDate, ParentRecAreaID`; grep for the key before committing); Test `tests/test_ridb_notices.py`.

**Interfaces — Produces:**
- `RECGOV = "Recreation.gov"`; `REC_NOT_SET_UP`, `REC_TRUNCATED` (exact copy above).
- `booking_url(facility: dict) -> str`; `recgov_ids(links: list[str]) -> set[str]` (ids from either URL form, digits only).
- `ridb_notices(rec_data: dict, items: list[tuple[str, str]], linked: dict[str, str]) -> list[dict]` where `rec_data = {"facilities": [...], "fetched_at", "stale", "error", "truncated"}` and `linked` maps facility id → trail name.
- `assemble(osm, park, items)` additionally reads `park["rec"] = {"configured", "data", "pending", "error", "tried_at"}` (absent → treated as not configured but silent, so older callers and tests are unchanged); builds `linked` from OSM notices with `applies_to` "trail: …" whose links contain recreation.gov ids; returns pending true if either source is pending.

- [ ] **Step 1: Record the fixtures** with the user's key (`.env`), one request each: `/recareas/2994/facilities`, `/recareas/2933/facilities`, `/facilities?latitude=47.55&longitude=-121.20&radius=31`, `/facilities?latitude=39.03&longitude=-79.35&radius=31` (limit 50). Trim; confirm no key inside.
- [ ] **Step 2: Write failing tests** in `tests/test_ridb_notices.py`:
  - `test_angels_landing_seasons_collapse_into_one_linked_notice`: Zion facilities, items with trail "Angels Landing Trail", `linked={"4675310": "Angels Landing Trail"}` → exactly one notice whose text starts `"Angels Landing (Recreation.gov): permits by season: "`, contains "Spring" and "Winter", `kind == "permit"`, `matched`, `applies_to == "trail: Angels Landing Trail"`, four links each `https://www.recreation.gov/permits/<digits>`, `source["name"] == "Recreation.gov"`, `as_of == "2026-02-25"`.
  - `test_commercial_use_and_non_permit_types_are_left_out`: no notice text contains "Commercial Use", "Dump Station" or "Campground".
  - `test_old_rag_tickets_match_the_destination_by_name`: Shenandoah facilities, items destination "Old Rag Mountain" → a `ticket` notice starting `"Old Rag Mountain Tickets (Recreation.gov): "`, the first sentence of its description, link `https://www.recreation.gov/ticket/facility/10088450`, matched to the destination.
  - `test_unmatched_permits_are_park_wide`: Zion with items for the West Rim only → "Zion National Park Overnight Wilderness Permits (Recreation.gov)" present, `matched` false, `applies_to == "park"`.
  - `test_empty_and_html_only_descriptions`: a facility with `""` and one with `"<p><a href='https://x'></a></p>"` → text is exactly `"{name} (Recreation.gov)."`.
  - `test_assemble_with_rec_states`: rec not configured → `REC_NOT_SET_UP` once; rec unreachable (`error`, `tried_at`) → `"Couldn't reach Recreation.gov; last tried …"`; rec pending → `pending` true and no rec line; rec truncated → `REC_TRUNCATED`; no `rec` key at all → no Recreation.gov line (old callers unchanged).
  - `test_osm_links_attach_a_facility_to_its_trail`: assemble with an OSM permit notice on "trail: Scout Trail" linking `https://www.recreation.gov/permits/4675310` and items without that trail name in any facility title → the Angels Landing notice is matched to "trail: Scout Trail".
- [ ] **Step 3: Run** `uv run pytest tests/test_ridb_notices.py -q` → FAIL (names missing).
- [ ] **Step 4: Implement** in `notices.py`. Match key = name before the first ":" or "("; season groups = names sharing the text before ": " (two or more), season label = text after it; first sentence = HTML-stripped description up to and including the first ". " / "." (cut at `MAX_TEXT`); a group's `as_of` is the newest `LastUpdatedDate[:10]`, `ref` the lowest id. Linked facilities take precedence for `applies_to`; else `match_items(key, items)`; else park-wide. Notice ordering and dedupe are assemble's existing ones.
- [ ] **Step 5: Run** the file and `uv run pytest -q` → all pass.
- [ ] **Step 6: Commit** `notices: Recreation.gov permits and tickets, seasons collapsed, linked by OSM tags or name`.

### Task 2: `RidbClient`

**Files:** Create `src/backcountry/ridb.py`; Test `tests/test_ridb.py` (uses Task 1 fixtures through a `FakeFetch` like `tests/test_nps.py`).

**Interfaces — Produces:**
```python
HOST = "https://ridb.recreation.gov/api/v1"
FACILITY_TTL_S, RETRY_S, RATE_LIMIT_WAIT_S = 7 * 86400, 60, 5 * 60
MAX_NAMED_AREAS, MAX_PAGES, PAGE = 3, 10, 50
class RidbClient:
    def __init__(self, cache_dir, key, fetch=None, clock=time.time, thread=True)
    configured: bool
    def attach(self, loaded, extra_names=()) -> None   # background: maps and fetches; extra_names = NPS park full name
    def rec_of(self, loaded) -> dict                   # cache only: {"configured","data","pending","error","tried_at"}
    def facilities_for(self, loaded, extra_names=()) -> dict  # the synchronous work attach runs (tests call it)
```
`loaded` is the `LoadedRegion` (uses `region.id`, `region.name`, `region.area` incl. `members`, `region.bbox`, and `tg` edge tags for links). Cache: `data/ridb/area/<region id>.json` (`{"ts","fetched_at","data"}`), `data/ridb/facility/<id>.json`. Default fetch reuses `nps.default_fetch` (no redirects, size cap).

- [ ] **Step 1: Write failing tests:**
  - `test_key_only_in_the_header` (and not in logs, errors or the returned data).
  - `test_name_rule_takes_all_permits_of_a_same_named_recreation_area`: an area named "Zion National Park" → `/recareas?query=` returns the fixture's 2994 record → facilities include id 4675310 with `rule == "name"`.
  - `test_place_rule_keeps_only_facilities_inside_the_box`: an area whose bbox holds 47.487,-120.787 → both Enchantment lotteries with `rule == "place"`; one with a bbox not holding them → neither.
  - `test_place_rule_ignores_zero_coordinates`.
  - `test_osm_links_fetch_unlisted_facilities_by_id`: a loaded graph edge tagged `operator=https://www.recreation.gov/permits/445863` in an area that finds nothing else → that facility fetched by id, `rule == "link"`.
  - `test_non_numeric_ids_are_refused`: `AP26546` in a link or list never names a file.
  - `test_budget_caps_pages_and_marks_truncated`: a fake place search reporting 900 results → 10 pages fetched, `truncated` true.
  - `test_429_pauses_all_fetching_and_rec_of_reports_it`; `test_failed_fetch_keeps_cache_and_marks_stale`; `test_cache_reused_within_ttl`.
  - `test_rec_of_never_fetches`: with an empty cache and a slow fetch, `rec_of` returns at once with `pending` true.
- [ ] **Step 2: Run** → FAIL (module missing).
- [ ] **Step 3: Implement** `ridb.py`. Name rule: query each of the area's names (area name, group members, `extra_names`), keep results whose `_norm(RecAreaName)` equals the queried name, at most `MAX_NAMED_AREAS`. Place radius (miles) = min(60, half the bbox diagonal in miles + 5). "Inside": the bbox (areas carry bbox; outlines stay out of scope for this client). Keep types per Global Constraints.
- [ ] **Step 4: Run** `uv run pytest tests/test_ridb.py -q` and the suite → pass.
- [ ] **Step 5: Commit** `ridb: Recreation.gov client with recreation-area name rule, facility place rule, OSM links, budget and backoff`.

### Task 3: Wiring (settings, app, endpoints, plans, CLI, status)

**Files:** `src/backcountry/api/store.py` (`Settings.ridb_key`, `ridb_dir`; `LoadedRegion` unchanged), `api/app.py` (`create_app(..., ridb_fetch=None)`, `app.state.ridb`, `on_loaded` runs NPS attach then RIDB attach with the mapped park's full name), `api/endpoints.py` (a helper `_park(app, loaded) = nps.park_of(loaded) | {"rec": ridb.rec_of(loaded)}` used by `_plan`, `update_trip`, both notices endpoints; region endpoint adds `"rec": {"configured", "pending", "error", "checked_at", "count"}`), `api/area_worker.py` (`status_summary` adds `"ridb"`), `cli.py` (startup line; `notices` command prints Recreation.gov notices), `.gitignore` (`data/ridb/*`, `!data/ridb/.gitkeep`), `.env.example` (`BACKCOUNTRY_RIDB_API_KEY=` with where to get it); Test `tests/test_api.py`, `tests/test_cli.py`.

- [ ] **Step 1: Write failing tests:** `test_sources_report_independently` (NPS key only → the Recreation.gov not-set-up line and NPS data; RIDB key only → the NPS not-set-up line and Recreation.gov notices); `test_run_notices_include_recreation_gov` (a run saved before this piece, re-matched → Recreation.gov notices present); `test_region_notices_count_recreation_gov`; `test_plan_does_not_wait_for_ridb` (slow fetch, plan returns < 4 s); `test_settings_read_the_ridb_key_from_env_file`; CLI `test_notices_command_lists_recreation_gov`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** as listed.
- [ ] **Step 4: Run** the suite → pass.
- [ ] **Step 5: Commit** `api: Recreation.gov notices in plans, saved trips and the plan screen; settings, CLI and status`.

### Task 4: Web

**Files:** `web/src/types.ts` (`ParkNotices.rec?`), `web/src/panels/notices.ts` (`parkLineHtml` shows the line when either source has notices; wording "· National Park Service and Recreation.gov, checked hh:mm" when both answered, else the one that did); Test `web/src/panels/notices.test.ts`.

- [ ] **Step 1: Failing tests:** park line for an area with no NPS park but Recreation.gov notices shows "Park notices: … · Recreation.gov"; with both, names both.
- [ ] **Step 2–4:** run (fail), implement, `npx tsc --noEmit && npx vitest run` (pass).
- [ ] **Step 5: Commit** `web: the park line names Recreation.gov`.

### Task 5: Docs, acceptance, measurements

- [ ] **Step 1:** README "Permits, closures and park notices" gains a Recreation.gov paragraph and key setup; ROADMAP marks the piece built; PROGRESS gets a section.
- [ ] **Step 2: Acceptance** with both keys against a server on port 8011: the spec's checks 1–6 (Angels Landing seasonal notice linked to the trail; Old Rag tickets on the destination; Alpine Lakes Wilderness with both Enchantment lotteries; Dolly Sods with none; no-key line; Zion Commercial Use absent). Write actual output into PROGRESS.
- [ ] **Step 3:** `uv run pytest -q`, `scripts/heavy-tests`, web unit and e2e; `scripts/measure-speed` (opens unchanged).
- [ ] **Step 4: Commit** `docs: Recreation.gov permits; acceptance`. Then the whole-branch review, fixes with failing tests first, PR.
