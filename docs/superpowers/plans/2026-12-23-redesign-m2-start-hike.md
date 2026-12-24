# Redesign Milestone 2: Start Hike

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Start hike button opens a full-screen map that follows you and says which day it is, how far and how much climbing is left to camp, and what comes next, with no signal, until you end the hike.

**Architecture:**
- `track.ts` (pure) turns a GPS fix plus where you were into a place on the route. `hike.ts` (pure, plus localStorage) holds
  the one hike under way and the finished ones. `wakelock.ts` keeps the screen on.
- `panels/hike.ts` draws a new `hike` view at `#/hike`. The live map, saved trips, offline tiles and camp moves are reused.
- GPS runs only on this page. The trip page's "On the trail" section moves here.

**Tech Stack:** TypeScript, Vite, MapLibre, vitest (jsdom), Playwright. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-23-redesign-design.md` ("Start hike", "Where today's features go"); finished hikes are kept in the body shape of `PUT /api/hikes/{hike_id}` in `2026-12-23-redesign-backend-contract.md`, section 2.

## What the owner will see

```
+-----------------------------+
| (Day 2 of 3)     [End hike] |
|                             |
|     map, following you      |
|                 [Recenter]  |  only after you move the map
+-----------------------------+
| 4.2 mi to Camp 2            |
| 1,130 ft of climbing left   |
| today. Mile 11.8 of 22.1.   |
| [day's elevation, you on it]|
| Next: Red Creek crossing    |
| in 0.8 mi                   |
| [ Camp here tonight ]       |
| [ ] Keep the screen on      |
| Location stops when the     |
| phone locks.                |
+-----------------------------+
```

## Found while planning

Today's location code follows an out and back the wrong way after the turnaround. In a simulated 12-mile walk it says "mile 2.3,
Day 1" at mile 9.8 on Day 2: both passes are the same place, and it always picks the one nearest the last reading. Task 1 fixes it.
A phone that was locked for hours can't know which pass you're on, so the page also asks.

## What milestone 2 leaves for later

- **Finished hikes stay on the phone.** The server's hike log isn't merged yet. They're sent in milestone 6. Until then the trip
  page shows "Hiked Oct 9 to 11, 2026" with Remove, so a record is visible and can be undone.
- "I hiked this" on Saved (milestone 3) and the Stats page (milestone 5) read the same records.

## Global Constraints

- Work in `.worktrees/start-hike`, branch `start-hike`, from `main`. Change only `web/`, `PROGRESS.md` and this plan.
- A web page gets GPS only while it's open with the screen on. The page says "Location stops when the phone locks."
- Off the route is more than 400 m (`OFF_ROUTE_M`); a rough fix is worse than 91.44 m (`ROUGH_M`). Both exist in `gps.ts`.
- Never "safe", never a direction to walk, never that water is there. A next stop that is water adds "whether water is there is unknown".
- Unknown climbing is "climbing unknown", never 0.
- Dates are the phone's own calendar dates (`YYYY-MM-DD`), never UTC's.
- Miles and feet on screen. Text at least 16 px here, the distance line at least 28 px, buttons at least 48 px high; works at 320 px wide.
- Source text goes through `esc()`. Colors, fonts and day colors as in milestone 1.
- After each task: `cd web && npx tsc --noEmit && npm test`. Commits start with `web:` and end with the attribution line in use.

## Review Focus

1. **The phone was locked from mile 2 to mile 8 of an out and back.** Expected: the page says the trail is walked twice and lets you
   pick which mile you're at, instead of being quietly wrong. (Tasks 1 and 4)
2. **Morning at camp.** Expected: "At Camp 1", then Day 2's distance and climbing, not "0.0 mi to Camp 1". (Task 1)
3. **The app is closed, or the phone restarts, with no signal.** Expected: opening the app goes straight back to the hike. (Tasks 2 and 5)
4. **The trip is deleted, or replaced by newer trail data, during its hike.** Expected: refused, with the reason. (Task 5)
5. **An old position shown as the current one.** Expected: after 2 minutes without a fix it says how old the position is. (Task 4)

## Files

| File | Responsibility |
|---|---|
| `web/src/routeline.ts` | also returns every pass near a point |
| `web/src/track.ts` (new) | which pass, which day, what's left, what's next |
| `web/src/hike.ts` (new) | the hike under way, finished hikes, their storage |
| `web/src/wakelock.ts` (new) | keeps the screen on |
| `web/src/panels/hike.ts` (new) | the page, updated in place on each fix |
| `web/src/map.ts` | follows a position |
| `web/src/{store,nav,selectors,app}.ts`, `panels/{tabs,trip,saved}.ts`, `styles.css` | the view, its address, the button, the banner |
| `web/e2e/hike.spec.ts` (new) | start, walk, lose signal, resume, end |

---

### Task 1: Where you are, on trails walked twice too

**Files:** modify `web/src/routeline.ts`; create `web/src/track.ts`, `web/src/track.test.ts`; add `outAndBack(miles, campMiles)` to `web/src/fixtures/trip.ts` (the shape now built inside `stops.test.ts`).

**Interfaces:**
- Produces: `RouteLine.passes(lon, lat): Snap[]` (one per pass within 15 m of the closest, by distance along; `nearest` uses it)
- `interface Progress { anchorM: number; furthestM: number }`
- `type Track = { on: false; offM: number; rough: boolean } | { on: true; alongM: number; day: number; days: number; atCamp: number | null; toEndM: number; endLabel: string; climbFt: number | null; next: { text: string; inM: number; water: boolean } | null; otherM: number | null; rough: boolean }`
- `track(c: Candidate, fix: Fix, p: Progress, line?: RouteLine): { track: Track; progress: Progress }`

**Rules (decided):**
- Pass picked: least cost, where cost is `x - anchor` ahead and `3 * (anchor - x)` behind.
- The anchor moves to the picked mile when it's ahead, or more than 400 m behind (you turned around). A smaller step back leaves it, so the turnaround isn't followed backwards.
- A rough or off-route fix changes neither number. `furthestM` is the largest anchor.
- `otherM`: the other pass when it's over 400 m along the route from the picked one, else null.
- Within 150 m along the route of a camp: `atCamp` is its number, and day, distance and climbing are the next day's.
- `next`: the first of `dayStops` for that day more than 30 m ahead that isn't the camp or the end.

- [ ] **Step 1: Write the failing tests** in `track.test.ts`. `walk(c, miles[])` feeds fixes through `track`, carrying progress.

```ts
it("follows an out and back both ways", () => {
  const c = outAndBack(12, [6]), seen = walk(c, range(0.05, 11.95, 0.05));
  seen.forEach(({ mile, track }) => { expect(track.on && Math.abs(track.alongM / MI - mile)).toBeLessThan(0.15); });
});
it("still turns around when no fix lands within 100 m of the far end", ...)      // fixes at 5.94 then 5.94, 5.89 … on the way back: right by mile 5.8
it("starts a loop at mile 0, not at its end", ...)                                 // first fix at the trailhead: alongM < 100
it("says there's another pass after a long gap", ...)                              // anchor mile 2, fix at mile 8's spot: alongM 2, otherM 8
it("is right once told which pass", ...)                                           // anchorM = 8 mi: alongM 8, day 2, otherM 2
it("at camp in the morning gives the next day", ...)                               // mile 6.0: atCamp 1, day 2, toEndM = 6 mi
it("real backtracking moves the mile back but not the furthest", ...)              // single-pass loop: 5 then 3 → alongM 3, furthestM 5
it("a rough or off-route fix changes no progress", ...)
it("gives the next stop, and flags water", ...)                                    // spring at 8, fix at 7.2 → { text: "Spring", inM ≈ 0.8 mi, water: true }
it("a day hike is day 1 of 1 and ends at the start; unknown elevation gives climbFt null", ...)
```

- [ ] **Step 2:** `npx vitest run src/track.test.ts` → FAIL, module not found.
- [ ] **Step 3:** Implement. `day` comes from `tripDays(c)`; `endLabel` is `Camp n` or the end stop's label from `dayStops`; climbing uses `cumulativeFeet` as `locate` does.
- [ ] **Step 4:** Run again → PASS; full suite green.
- [ ] **Step 5:** Commit `web: location follows trails walked twice, and knows a morning at camp`.

### Task 2: The hike under way, and finished hikes

**Files:** create `web/src/hike.ts`, `web/src/hike.test.ts`.

**Interfaces:**
- Consumes: `Progress`.
- Produces: `interface Hike { id: string; tripId: string; startedOn: string; progress: Progress; keepAwake: boolean }`
- `interface HikeRecord { hike_id: string; tripId: string; sent: false; body: { run_id: string; candidate: number; started_on: string; finished_on: string; walked_m: number | null; day_ends_m: number[] | null } }`
- `localDate(d: Date): string`; `startHike(tripId, now, uuid): Hike`, with `keepAwake: false` (the owner's choice: a lit screen drains the battery, and the place is worked out afresh on every look)
- `finishHike(h: Hike, rec: SavedTrip, end: { startedOn: string; finishedOn: string; walkedM: number | null }): HikeRecord | { error: string }`
- `hikeStore(storage): { current(): Hike | null; setCurrent(h: Hike | null): boolean; records(): HikeRecord[]; add(r: HikeRecord): boolean; remove(id: string): void }` on keys `backcountry.hike` and `backcountry.hikes`. The booleans say whether it was stored.

- [ ] **Step 1: Failing tests:** a hike survives a new `hikeStore` on the same storage; damaged JSON reads as no hike and doesn't throw; `localDate` at 23:30 local time is that day; finishing gives the contract's body with `walked_m: null` and `day_ends_m: null` when walked as planned; moved camps give `day_ends_m` equal to `campsM`; stopping at 9 mi with camps at 6 and 12 gives `day_ends_m` of 6 mi only, because the log refuses ends past the walk; a finish before the start is `{ error: "The finish can't be before the start." }`; walking 0 or more than the trip's length is an error; `add` returns false when storage throws.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `web: one hike at a time, kept on the phone`.

### Task 3: Screen on, and a map that follows

**Files:** create `web/src/wakelock.ts`, `web/src/wakelock.test.ts`; modify `web/src/map.ts`.

**Interfaces:**
- Produces: `createWakeLock(nav: Navigator, doc: Document, onState: (s: "on" | "off" | "unsupported") => void): { on(): Promise<void>; off(): Promise<void> }`
- `TripMap.follow(lon: number, lat: number): void`: centers on the point in the uncovered part of the map, at zoom 15 at least on the first call after a fit; does nothing once `movedByUser()`. `TripMap.recenter(lon, lat): void` clears that and follows again. `setPosition` stays.

- [ ] **Step 1: Failing tests** for the lock: it's asked for again when the page becomes visible (browsers drop it when hidden), not after `off()`; a refusal reports `"off"`; no `navigator.wakeLock` reports `"unsupported"`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement both. Following jumps instead of gliding under `prefers-reduced-motion`. The map part is covered by Task 6. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `web: the screen can be kept on, and the map can follow`.

### Task 4: The hike page

**Files:** create `web/src/panels/hike.ts`, `web/src/panels/hike.test.ts`; modify `web/src/styles.css`. The elevation is `dayProfileSvg`, unchanged.

**Interfaces:**
- Consumes: `Track`, `Hike`, `dayProfileSvg`, `State["gps"]`.
- Produces: `interface HikeView { c: Candidate; hike: Hike; gps: "waiting" | { error: string } | { track: Track; accuracyM: number; at: number }; now: number; awake: "on" | "off" | "unsupported"; following: boolean; ending: boolean; status: string; error: string | null }`
- `renderHike(v: HikeView): string`; `patchHike(root, v): void` (redraws only `#hike-now` and `#hike-day`, so a fix never replaces a button being tapped)
- `bindHike(root, actions)` with `campHere, thisPass(m), recenter, keepAwake(on), askEnd, cancelEnd, end(form), discard, back`.

**Copy (fixed):**
- Distance line: `4.2 mi to Camp 2`; last day `3.1 mi to the finish` for one way, else `3.1 mi back to the start`.
- `At Camp 1` goes above the distance line in the morning.
- Off route: `Off the route: the nearest point on it is 0.4 mi away.` No day, miles or arrow.
- Rough: `Your position is rough: within 450 ft.` Old: `Last position 12 minutes ago.`
- Twice: `The route comes through here twice.` with the button `I'm at mile 8.0 (Day 2)`.
- Waiting: `Finding your location…` Refused: `Location is off for this app. Turn it on in your phone's settings, then come back.`
- Screen lock missing: `This browser can't keep the screen on.`
- End: `Did you finish the trip?` with `Finished`, `Stopped early`, `Keep hiking`, `Don't record it`, two date fields, and for stopping early `How far you got, in miles`, filled from `furthestM`.

- [ ] **Step 1: Failing tests:** each line of copy above in its state; off route shows no day or mile; the water note appears only for water; unknown climbing says so; no "Camp here tonight" on the last day or a day hike; the end form's dates start as `startedOn` and today; a name holding `<img` is escaped; `patchHike` leaves the `#camp-tonight` element identical (`toBe`); nothing matches `/\bsafe\b/i`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `web: the hike page`.

### Task 5: Start, resume, end

**Files:** modify `web/src/{store,nav,selectors,app}.ts`, `web/src/panels/{tabs,trip,saved}.ts` and their tests; `web/e2e/offline.spec.ts` (its GPS and Camp here steps move to the hike page).

**Interfaces:**
- `View` gains `"hike"`, which `onTrip` includes; `Route` gains `{ page: "hike" }` at `#/hike`; `State` gains `hike: Hike | null` and `hikes: HikeRecord[]`.
- `OpenDeps.resumeHike(): Promise<boolean>`: opens the saved trip and the page; false sends `openRoute` to Explore.

**Behavior (decided):**
- **Start hike** is the first button in the trip page's bottom bar, next to Chat and GPX. "Show my location" and "Camp here" leave the trip page.
- A trip that isn't saved is saved first, with the existing progress and Cancel; then the hike starts. An incomplete save still starts, with its warning on the hike page. A save that fails or is cancelled doesn't start.
- Another hike under way: `You're on Red Creek loop. End that hike first.` with a button that opens it.
- Opening the app with no address while a hike is under way opens the hike. Every other page shows a bar, `On a hike: Red Creek loop`, that opens it.
- GPS and the screen lock run only on this page and stop on leaving it. Becoming visible again restarts the GPS watch.
- The hike is stored after a fix only when the anchor moved, and at once for a pass picked or a camp moved.
- Camp here tonight uses the existing `moveCamp` and `setCamps`, on the day shown, then confirms `Camp 2 is now at mile 11.8.`
- Deleting or updating the trip being hiked is refused: `You're hiking this trip. End the hike first.`
- Ending stores the record, clears the hike and opens the trip page, with `Recorded on this phone.` If the phone can't store it, the hike stays under way and says so.

- [ ] **Step 1: Failing unit tests:** `#/hike` round-trips in `nav.test.ts`; `openRoute` with no hike shows Explore; `renderTrip` has `#start-hike`, no `#locate`, and shows `Hiked Oct 9 to 11, 2026` with Remove for a record; `renderTabs` and the bar show and hide as above; Saved offers no Delete for the trip being hiked.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `web: Start hike, resume and end`.

### Task 6: Walk it in a browser, and finish the milestone

**Files:** create `web/e2e/hike.spec.ts`; modify `PROGRESS.md`.

- [ ] **Step 1: Browser tests,** with the phone's position set by Playwright along the trip's own points:
  1. Start on an unsaved trip saves it, then shows Day 1; walking past the camp shows Day 2; the position stays in the uncovered part of the map.
  2. Offline: close the page, open `/`, and the hike is there with the same day.
  3. Dragging the map stops following and shows Recenter, which brings it back.
  4. Camp here tonight moves the camp and survives a reload.
  5. Location refused shows the settings message, and End hike still works.
  6. Stopped early records the miles; the trip page shows it; Remove removes it.
  7. At 320 px wide and at 844x340 nothing scrolls sideways, every button can be reached, and at least 120 px of map shows.
- [ ] **Step 2:** Run every suite: `npx tsc --noEmit`, `npm test`, `npm run test:e2e`, and `uv run pytest -q`.
- [ ] **Step 3:** Walk real saved Dolly Sods, Zion and Shenandoah trips through `track`, including the out and backs and the lollipop, with 10 m of GPS noise. Expected: the right day at every point more than 200 m from a camp or turnaround. Report the numbers.
- [ ] **Step 4:** Take screenshots at 390 and 1280 px and look at them. Update `PROGRESS.md`: built, checked, known gaps, not tried on a real trail.
- [ ] **Step 5:** Commit `Redesign milestone 2: Start hike`, then one fresh review of the whole branch, fixes, and stop for the owner to check.
