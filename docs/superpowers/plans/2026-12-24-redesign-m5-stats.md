# Redesign Milestone 5: Stats

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Stats tab with the miles you've hiked, every hiked trip drawn end to end as one skyline, the totals, and a list of hikes you can fix or remove, with or without a signal.

**Architecture:**
- The hike log is already on the server (PR 21), so this uses the real one. The spec's sample answers are only test fixtures.
- `hikelog.ts` joins two lists: what the server has, and what this phone hasn't sent yet. Every total on the page is added up from that one list, so the
  totals and the list can't disagree.
- Edits and removals go through the phone's own record and `hikesync.ts`, as finished hikes already do, so they work offline.

**Tech Stack:** TypeScript, Vite, vitest (jsdom), Playwright; one small change in Python. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-23-redesign-design.md` ("Stats", "Anti-goals"); the hike log in `2026-12-23-redesign-backend-contract.md`, section 2.

## What the owner will see

```
 Stats, with hikes                    Stats, before the first hike
+----------------------------+       +----------------------------+
| 57.5 miles hiked           |       | No hikes yet               |
| 3 hikes, end to end        |       | Tap Start hike on a trip   |
|        ▃▅▇▆▃      ▂▃▅▆▇▅▂  |       | when you set off, or I     |
| ▂▄▆▅▃▂▅▇█▇▅▃▂▄▅▆▇▇▆▅▄▃▂▁▂▃ |       | hiked this on a saved trip |
| 2025        2026           |       | you've already done.       |
| 1,076 to 7,478 ft          |       | [ See saved trips ]        |
| Climbing         9,512 ft  |       +----------------------------+
| Nights out              5  |
| Areas visited           2  |        Edit, under a hike
| Longest day       11.2 mi  |       +----------------------------+
| Hardest trip   West Rim  > |       | Started   [2026-10-09]     |
|              Strenuous     |       | Finished  [2026-10-11]     |
| Your hikes                 |       | (o) All of it              |
| Red Creek loop             |       | ( ) Stopped early at [  ]mi|
| Oct 9 to Oct 11, 2026      |       | [ Save changes ]  Cancel   |
| 22.2 mi, 2,984 ft up, …    |       +----------------------------+
| Dolly Sods    Edit  Remove |
| Miles and climbing come    |
| from the planned routes,   |
| not a GPS recording.       |
+----------------------------+
```

## Measured while planning (2026-12-24, laptop, 9 real planned trips through the hike log's own code)

- One hike is 2.2 kB, with 118 to 120 elevation points. Twenty hikes are 44 kB; the most one person can have (1,000) are 2.2 MB. That is too much for
  `localStorage`, which also holds the hike under way.
- **Editing only the dates loses moved camps.** Days of 8.2, 12.2 and 10.2 km became three of 10.2 km. A `PUT` replaces the whole hike, and the server's
  answer doesn't say where the days ended. Task 1.
- Trips planned before the redesign are named like "trailhead bear_rocks (Bear Rocks Trailhead) to trailhead bear_rocks (Bear Rocks Trailhead) (loop)".
- Five of the nine have no difficulty. All have climbing.
- The owner's log is still empty, so the first thing they'll see is the page without hikes.

## Global Constraints

- Work in `.worktrees/stats`, branch `stats`, from `main`. Outside `web/`, only Task 1's files, `PROGRESS.md` and this plan change.
- Unknown is said, never counted as 0: `Climbing unknown`, `Difficulty unknown`, `9,512 ft, and 1 hike with unknown climbing`.
- The page always ends with `Miles and climbing come from the planned routes, not a GPS recording.`
- The app never says "safe". Hikes are private: nothing on Friends shows or counts them.
- Miles to one decimal, feet whole. Dates are plain dates: no time zone may move one.
- The skyline draws only elevations from the hike. Nothing is drawn between two hikes or where the feet are unknown.
- Day colors come from `dayColor`. Difficulty is a word, not a color.
- Everything from the server goes through `esc()`.
- An answer that arrives never empties a box being typed in, nor moves what they're reading.
- Touch targets at least 44 px, inputs at least 16 px, works at 320 px wide with four tabs and with large text.
- After each task: `cd web && npx tsc --noEmit && npm test`. Commits start with `web:` and end with the attribution line in use.

## Review Focus

1. **A hike is changed while the list is on its way.** Expected: a removed hike never comes back and an edit is never shown undone, whichever answer lands first. (Task 3)
2. **No signal on the drive home.** Expected: the last copy, today's hike counted from the phone's own numbers and marked `Not sent yet`; editing and removing work, and are sent later. (Tasks 2, 3 and 5)
3. **Fixing the dates of a hike whose camps were moved, or that stopped early, from another device.** Expected: only the dates change. (Tasks 1 and 5)
4. **Someone else signs in on this phone.** Expected: they never see the other person's hikes, not even for a moment or offline. (Task 3)
5. **Years of hikes.** Expected: 300 hikes open and scroll without a pause, newest in view. (Tasks 4 and 6)

## Files

| File | Job |
|---|---|
| `src/backcountry/hikes.py`, `tests/test_hikes_api.py`, the contract | The answer says what was walked (Task 1) |
| `web/src/hikelog.ts` (new) | One list of hikes from the server's and the phone's, and its totals |
| `web/src/offline/logcopy.ts` (new) | The last copy of the log, one for each person |
| `web/src/panels/stats.ts` (new) | The page |
| `web/src/panels/skyline.ts` (new) | Every hike's elevation, end to end |
| `web/src/{types,api,store,nav,app,hike,tripname}.ts`, `panels/{tabs,saved,trip}.ts`, `styles.css` | Wiring; Saved and Stats agree |
| `tests/hikelog_fixture.py`, `web/src/fixtures/hikelog.json` (new) | Real answers from the server's own code, for the web tests |
| `web/e2e/stats.spec.ts` (new) | The page in a browser |

### Task 1: The server says what was walked

The one server change. It adds fields and changes none, so nothing that reads the log today is affected.

**Files:** modify `src/backcountry/hikes.py` (`answer`), `tests/test_hikes_api.py`, `docs/superpowers/specs/2026-12-23-redesign-backend-contract.md`; create `tests/hikelog_fixture.py`, `web/src/fixtures/hikelog.json`.

**Interfaces:**
- Every hike in an answer gains `"walked_m": float | null` and `"day_ends_m": [float] | null`, exactly as stored, and `trip` gains `"length_m": float`, the whole trip's length.
- `hikelog.json`: `{ "run": …, "cases": [{ "body": …, "answer": … }], "list": … }`, written by `hikelog_fixture.py` from the synthetic grid the tests use, as `resplit_fixture.py` does. Cases: as planned, camps moved, stopped early, stopped 50 m past a camp, unknown elevation, a day hike.

- [ ] **Step 1: Failing tests:** sending a listed hike's own `walked_m` and `day_ends_m` back with other dates changes only the dates and `nights`, for each case, also after the run is deleted; `trip.length_m` is the whole trip for a hike that stopped early; the fixture file matches what the code gives now.
- [ ] **Step 2:** `uv run pytest -q tests/test_hikes_api.py` → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `hike log: an answer says what was walked, so an edit can keep it`.

### Task 2: One list, and its totals

**Files:** create `web/src/hikelog.ts`, `web/src/hikelog.test.ts`; modify `web/src/{types,api,tripname}.ts`, their tests.

**Interfaces:**
- `types.ts`: `LoggedHike` and `HikeLogAnswer`, field for field as in the contract. `api.ts`: `getHikes(signal?): Promise<HikeLogAnswer>`.
- `interface StatHike extends LoggedHike { tripId: string; counted: boolean; note: string }` (`note`: `Not sent yet.`, `Your change isn't sent yet.`, the server's refusal, or empty).
- `fromPhone(r: HikeRecord, t: SavedTrip | undefined): StatHike`; `hikesOf(log: LoggedHike[] | null, records: HikeRecord[], saved: SavedTrip[]): StatHike[]`, newest first.
- `totalsOf(hikes: StatHike[]): { hikes: number; lengthM: number; gainFt: number; gainUnknown: number; nights: number; areas: number; longestDayM: number | null; hardest: StatHike | null; notCounted: number }`.

**Behavior (decided):**
- The server's version of a hike wins once it has it. A record with `sent: false` for a hike the server also lists is an edit on its way: its dates show at once with `Your change isn't sent yet.`
- A hike the phone hasn't sent is worked out from the saved trip with the server's rules (`resplitDays`, `cumulativeFeet`, `rateStretch`), including the 100 m rule for stopping just past a camp. If the trip isn't on this phone any more, the dates show, `counted` is false, and the page says `1 hike waiting to be sent isn't counted yet.`
- `sent: "refused"` stays listed and counted, with the reason it has today.
- `totalsOf` follows the server's rules: unknown climbing is counted apart; the hardest is the hardest level, then the most climbing; areas are different regions.
- `tidyName` also turns the old form into `Loop from Bear Rocks Trailhead`, `One way from … to …`. For a trip saved on this phone its own name is used.

- [ ] **Step 1: Failing tests:** `totalsOf(list.hikes)` equals `list.totals` in the fixture; `fromPhone` gives each case's own answer (miles and days to 1 m, climbing to 1 ft, level equal); an edit on its way; two devices' hikes joined with none twice; no hikes at all (`hardest` and `longestDayM` null); a hike with unknown climbing; the three measured old names.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `web: one list of hikes, from the server and the phone`.

### Task 3: Fetching it, and the last copy

**Files:** create `web/src/offline/logcopy.ts`, `logcopy.test.ts`; modify `web/src/{hikelog,store,app}.ts`, `web/src/hikelog.test.ts`.

**Interfaces:**
- `State` gains `log: { login: string | null; hikes: LoggedHike[]; at: string } | null` and `logState: "loading" | "failed" | null`, `logProblem: string | null`.
- `logcopy.ts`: `readLog(login): Promise<State["log"]>`, `keepLog(log): Promise<void>`, in its own IndexedDB database `backcountry-log`, so the saved trips' database isn't touched.
- `createLog(d: LogDeps)` returning `{ load(): Promise<void>; changed(): void }`. `LogDeps`: `get`, `set`, `getHikes`, `login()`, `pendingDeletes(login)`, `read`, `keep`, `now`.

**Behavior (decided):**
- `load()` runs when Stats or Saved opens, after hikes were sent, and when the phone is back online. One at a time. It shows the last copy first, then the answer.
- `changed()` is called for every edit, removal and send. An answer asked for before the last `changed()` is thrown away and asked for again. Hikes still waiting to be removed on the server are left out of any answer.
- The copy belongs to a login. Another login, or none known yet, drops the list at once and reads only its own.
- A failed ask keeps the list and says `Can't reach the server. This is from Dec 24.` A 503 shows the server's words. Neither is ever shown as an empty log.
- A phone that can't keep a copy still shows the page.

- [ ] **Step 1: Failing tests:** a removal while the list is on its way, landing before and after; an edit likewise; sign-in as someone else mid-ask, and offline; a failed ask with and without a copy; a 503; a damaged copy is ignored; two calls make one request.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `web: the hike log, kept on the phone for each person`.

### Task 4: The page

**Files:** create `web/src/panels/stats.ts`, `stats.test.ts`, `web/e2e/stats.spec.ts`; modify `web/src/{nav,store,app,selectors}.ts`, `web/src/panels/tabs.ts`, their tests, `web/src/styles.css`, `web/e2e/helpers.ts`.

**Interfaces:**
- `View` and `Tab` gain `"stats"`; the address is `#/stats`; tabs in the order Explore, Saved, Stats, Friends, with beta off too.
- `renderStats(s: State): string`, `patchStats(root, s): boolean` (with `patchParts`; each hike is its own part), `bindStats(root, get, actions)`.
- `actions.showStats()`, `openLogged(hikeId)`.
- `helpers.ts`: `ownHikes(page)`: real answers from `/api/hikes`, cut to the hikes this page made, because every browser test is the same person.

**Behavior (decided):**
- As drawn above. `1 hike` or `3 hikes, end to end`. Before the log is known: `Getting your hikes.` Never `0 miles` while it isn't known.
- Totals: Climbing, Nights out, Areas visited, Longest day, Hardest trip. Hardest trip leads to that hike in the list. A total nobody can know says `unknown`.
- A hike: name, dates, `22.2 mi, 2,984 ft up, 2 nights, hard`, area, its note, and `Stopped early, 9.3 of 22.2 mi`. Tapping the name opens the trip: the copy on this phone, else the server's. With neither it isn't a button, and says `Its trip is no longer on the server.`
- Offline without a copy: `Stats need a connection the first time.` followed by hikes waiting on this phone.
- After End hike: `Your hike is recorded. See it in Stats.`

- [ ] **Step 1: Failing tests:** every state above in words; `1 hike` and `1 night`; `#/stats` round-trips and Back works; HTML in a name; `patchStats` keeps the same elements when nothing about them changed; four tabs.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5: Browser tests:** no hikes, then `I hiked this` in Saved, then Stats with that trip's numbers; a hike ended on Start hike; opened with no signal; reload and Back; 320 px and large text.
- [ ] **Step 6:** Commit `web: Stats, what you've hiked`.

### Task 5: Fix or remove a hike

**Files:** modify `web/src/{hike,store,app}.ts`, `web/src/panels/{stats,saved,trip}.ts`, `web/src/selectors.ts`, their tests, `web/e2e/stats.spec.ts`.

**Interfaces:**
- `State` gains `editHike: string | null`.
- `editRecord(h: StatHike, had: HikeRecord | undefined, e: { startedOn; finishedOn; walkedM: number | null }, today?): HikeRecord | { error: string }`; it shares its date and distance checks with `finishHike`.
- `actions.editHike(id | null)`, `saveHike(id, e)`; `removeHike(id)` as today.
- `selectors.ts`: `hikesOfTrip(s, tripId): StatHike[]`.

**Behavior (decided):**
- Edit opens the form under that hike. Moving the start moves the finish by the same number of days, until the finish is set by hand (as `I hiked this` does).
- Saving writes a record with the hike's own `run_id`, `candidate` and `day_ends_m`, `sent: false`, and sends it. Camps past the new end are left out. A trip gone from the server doesn't stop an edit.
- Remove asks first, then it's gone from the list and the totals at once, also offline. It is the same `removeHike` the trip page uses.
- **Saved and Stats agree:** Saved and the trip page show hikes from `hikesOfTrip`: the log when it's known, plus what isn't sent yet. A trip hiked on another device is under Hiked, and one removed there isn't. The phone's own record is never deleted because the server's list lacks it.

- [ ] **Step 1: Failing tests:** the form for each fixture case; the same errors `finishHike` gives; dates only, on a hike with moved camps, gives a body that differs in dates alone; stopping early drops later camps; an edit offline, then another before it's sent; a hike from another device edited and removed; Saved after each of these; a trip updated to newer data keeps its hikes.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5: Browser tests:** change the dates and see them in Saved; remove offline, come back online, reload: still gone; typing in the form while the list arrives.
- [ ] **Step 6:** Commit `web: fix or remove a hike`.

### Task 6: The skyline

**Files:** create `web/src/panels/skyline.ts`, `skyline.test.ts`; modify `web/src/panels/stats.ts`, `web/src/styles.css`, `web/e2e/stats.spec.ts`.

**Interfaces:**
- `skyline(hikes: StatHike[], widthPx: number): string` (hikes that are counted, oldest on the left); `PX_PER_MI = 8`.

**Behavior (decided):**
- Fills the page's width, and scrolls sideways once the hikes need more than 8 px a mile (43 miles on a phone). It opens at the newest. An update keeps the place it was scrolled to.
- One height scale for all, from the lowest point to the highest, with both written under it. A small gap between hikes. The year stands under the first hike of each year.
- One `<svg>` for each hike, so a long history isn't one huge picture. A hike with unknown elevation leaves a gap as wide as its miles, and the text says `1 hike with unknown elevation`.
- Tapping a hike shows it in the list. It is a shortcut only: the picture is one image to a screen reader, and the list has everything.

- [ ] **Step 1: Failing tests:** widths add up to the miles; the highest and lowest points sit at the top and bottom; days in their own colors, meeting at the camp; no line where the feet are null; a flat hike isn't stretched into mountains; two years; a single 4.7 mi day hike; none at all.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5: Browser tests:** opens at the newest and keeps its place when a hike is edited; the page itself never scrolls sideways; 300 hikes: record how long the page takes to open.
- [ ] **Step 6:** Commit `web: every hike's elevation, end to end`.

### Task 7: Real trips, and finish the milestone

- [ ] **Step 1:** On a throwaway server with copies of real runs: log six hikes (two areas, camps moved, stopped early, an old trip, one without a difficulty). Check each number on the page against its trip page by hand. Look at it at 390 and 1280 px.
- [ ] **Step 2:** Two people on a throwaway beta server: neither sees the other's hikes, on their own phone or after changing who is signed in; nothing on Friends mentions hikes.
- [ ] **Step 3:** All suites, side by side: `tsc`, `npm test`, `npm run test:e2e`, `uv run pytest -q`. Update `PROGRESS.md` with what was measured and what's known to be wrong.
- [ ] **Step 4:** Commit `Redesign milestone 5: Stats`, then one fresh review of the whole branch, fixes, and stop for the owner to check.

## Not in this milestone

- "Found on the web" in Before you go, and the check on a real phone (milestone 6).
- Adding a hike that was never planned here. The log only takes trips from this app.
- Charts by month or year, goals, streaks, sharing stats with friends. None is in the design.
