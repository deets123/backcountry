# Redesign Milestone 1: Look, Tabs, Addresses and the Trip Page

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The app gets the Aerial look, bottom tabs, a real address for every page, and a trip page with day buttons and a Before you go page, all on today's server.

**Architecture:**
- The one live MapLibre map stays behind everything. Each view is either a **map view** (map on top, content below) or a
  **page view** (content only). The existing store, panels and render loop stay.
- The trip panel is broken up: `tripname.ts` and `stops.ts` are pure, `panels/days.ts` draws days for your trips and
  friends' trips, and `panels/before.ts` is the new notices page.
- `nav.ts` keeps the address bar and the store's `view` in step, so the phone's back button works.

**Tech Stack:** TypeScript, Vite, MapLibre, vitest (jsdom), Playwright. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-23-redesign-design.md` (milestone 1), and the trip-name rule in `2026-12-23-redesign-backend-contract.md`.

## What milestone 1 leaves for later

Interim states, on purpose:
- **Tabs are Explore, Saved and Friends.** Stats appears in milestone 5; a tab that leads nowhere is worse than none.
  Explore opens today's planning form and results, restyled but not rebuilt (milestone 4).
- **No Start hike button yet** (milestone 2). "Show my location" and "Camp here" stay on the trip page until then.
- **Chat stays at the end of the trip and results pages** (milestone 3). The trip page's Chat button scrolls to it.
- Before you go shows today's notices only; web quotes come with the server piece (milestone 6).

## Global Constraints

- Work in a new worktree, `.worktrees/redesign-web`, on branch `redesign-web` made from `redesign`. Change only `web/`,
  `PROGRESS.md` and this plan. Never touch `.worktrees/server` or `.worktrees/area-feed`.
- Colors: ink `#14251F`, green `#14513F`, lichen `#EDF2EF`, paper `#FFFFFF`, line `#D5DED9`, soft text `#56665F`.
- Day colors, in order: `#F5BD16 #F0703A #2F9FD8 #7A3FB0 #8FD9C0 #A81E5E #C9C3F2`, repeating after seven. Color is never
  the only signal: a day is always also named.
- Font: National Park, self-hosted (the security policy allows fonts only from the app itself), with its OFL license file.
- Words the user never sees: "Candidate", "penalty", "waypoint pairs", `osm:way/…`, "safe".
- Difficulty is a word, never a colored chip, on the trip page.
- Campsites are "mapped". A camp is a point "chosen for mileage" unless it's at a known site. Water is always "unknown".
- Text from sources goes through `esc()`. Links only when they are http(s).
- Text contrast is at least 4.5:1, touch targets at least 44 px, form fields at least 16 px, works at 320 px wide.
  Motion only answers a tap, and is off under `prefers-reduced-motion`.
- Element ids the browser tests use keep their names unless a task says otherwise.
- After each task: `cd web && npx tsc --noEmit && npm test`. Commit messages start with `web:` and end with the
  attribution line in use.

## Review Focus

1. **A closure on this route is hidden behind a tap.** Expected: closures and permits matched to the route show on the trip
   page itself, not only on Before you go. (Task 4)
2. **A day hike or a trip with no day plan.** Expected: no day buttons; its stops, elevation and difficulty show directly.
   (Task 3)
3. **A saved trip opened from its address with no signal.** Expected: it opens from the phone, not an error about the
   server. (Task 6)
4. **Camps moved by the user.** Expected: stops, elevation and map colors all follow the moved camps. (Tasks 2 and 3)
5. **Back after opening a trip from the bottom of a long Saved list.** Expected: the same place in the list. (Task 6)

## Files

| File | Responsibility |
|---|---|
| `web/src/fonts/` (new) | Two woff2 files (Latin, Latin extended) and `OFL.txt` |
| `web/src/styles.css` | Rewritten around the color variables |
| `web/src/basemaps.ts` | `DAY_COLORS`, `dayColor` |
| `web/src/tripname.ts` (new) | A trip's name and its start's name |
| `web/src/stops.ts` (new) | A trip's days and the stops in each |
| `web/src/profile.ts` | Elevation for one day |
| `web/src/panels/days.ts` (new) | Day buttons and day sections, for your trips and friends' |
| `web/src/panels/before.ts` (new) | Before you go: page, summary row, notices on this route |
| `web/src/panels/trip.ts` | The trip page, using the four above |
| `web/src/panels/tabs.ts` (new) | The tab bar |
| `web/src/nav.ts` (new) | Addresses and the back button |
| `web/src/map.ts` | Route casing, one-day focus, room for the panel |
| `web/src/app.ts`, `store.ts`, `selectors.ts` | Wiring |

---

### Task 1: The look

**Files:** Create `web/src/fonts/*`. Modify `web/src/styles.css`, `web/src/basemaps.ts`, `web/src/store.ts`, `web/index.html`, `web/public/manifest.webmanifest`. Test `web/src/basemaps.test.ts`, `web/src/store.test.ts`.

**Interfaces — Produces:**
- `DAY_COLORS: readonly string[]` and `dayColor(day: number): string` (1-based, wraps after 7) in `basemaps.ts`.
  `candidateColor` stays for the results view.
- CSS variables `--ink --green --lichen --paper --line --soft --day-1 … --day-7`.
- `State.basemap` starts as `"hybrid"` (USGS Imagery + Topo, which saved trips already store).

- [ ] **Step 1: Write the failing tests**

```ts
// basemaps.test.ts
it("gives each day its own color and repeats after seven", () => {
  expect(DAY_COLORS).toEqual(["#F5BD16", "#F0703A", "#2F9FD8", "#7A3FB0", "#8FD9C0", "#A81E5E", "#C9C3F2"]);
  expect(dayColor(1)).toBe("#F5BD16"); expect(dayColor(8)).toBe("#F5BD16");
});
// store.test.ts: every phone has "topo" stored without anyone choosing it, so it's ignored once
it("starts on aerial, ignores a base map stored before the redesign, and keeps one chosen after it", () => {
  localStorage.setItem("backcountry.v1", JSON.stringify({ region: "dolly_sods", basemap: "topo" }));
  expect(createStore(loadPersisted()).get().basemap).toBe("hybrid");
  const s = createStore(); persist(s); s.set({ basemap: "topo" });
  expect(loadPersisted().basemap).toBe("topo");
});
```

- [ ] **Step 2:** Run `npx vitest run src/basemaps.test.ts src/store.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `persist` also writes `look: 2`; `loadPersisted` reads `basemap` only when `look === 2`.
- [ ] **Step 4: Add the font.** In a temporary folder, `npm pack @fontsource-variable/national-park@5.3.1`. Copy
  `files/national-park-latin-wght-normal.woff2`, `files/national-park-latin-ext-wght-normal.woff2` and `LICENSE` (as
  `OFL.txt`) into `web/src/fonts/`. Declare both with `@font-face`, `font-weight: 200 800`, `font-display: swap`, and the
  package's own `unicode-range` values (they're in its `index.css`). Latin extended is needed for names such as Kīlauea.
- [ ] **Step 5: Rewrite `styles.css`** around the variables. Body is `400 16px/1.45 "National Park", system-ui, sans-serif`;
  `h1` 28px/1.12 at 700, `h2` 19px/1.25 at 700. Main buttons are green pills at least 48px tall, quiet buttons lichen.
  Keep every class the other panels use. Focus is a visible 3px outline. `theme-color` in `index.html` and the manifest
  becomes `#14513F`.
- [ ] **Step 6: Check that the font is saved for offline use:** `npm run build && grep -o 'national-park-latin[^"]*woff2' dist/sw.js`.
  Expected: both files listed.
- [ ] **Step 7:** Run the full checks, then commit: `web: the Aerial look: National Park type, day colors, aerial map by default`.

### Task 2: Trip names and stops

**Files:** Create `web/src/tripname.ts`, `web/src/stops.ts` and their tests. Modify `web/src/types.ts` (`Candidate.name?: string | null`, which the server will send later).

**Interfaces — Produces:**

```ts
// tripname.ts
export function startName(run: Run, c: Candidate): string | null;
export function tripName(run: Run, c: Candidate): string;
// stops.ts
export interface TripDay { index: number; start_m: number; end_m: number; length_m: number; gain_ft: number | null; loss_ft: number | null;
  end_label: string; rating: Rating | null; planned: boolean }
export type Stop =
  | { kind: "campsites"; at_m: number; end_m: number; features: RouteFeature[] }
  | { kind: "feature"; at_m: number; features: [RouteFeature] }
  | { kind: "camp"; at_m: number; camp: Camp }
  | { kind: "end"; at_m: number; label: string };
export function tripDays(c: Candidate): TripDay[];           // no plan: one day covering the trip, planned: false
export function dayStops(c: Candidate, day: TripDay): Stop[]; // in walking order
export function stopText(s: Stop): string;
```

**Rules:**
- `tripName`: `c.name` if the server sent one; else the contract's rule. Add up lengths by trail label. Skip roads and
  labels starting with "unnamed". Take the longest two, drop a trailing " Trail", then add the shape.
- `startName`: the start waypoint's `desc` without a leading "Start: "; "trailhead id (Name)" gives Name; the part before
  " | "; " @ " becomes " at ". Null when nothing readable is left.
- Stops belong to a day by distance (`start_m <= dist_m < end_m`; the last day includes its end), never by the stored `day`.
- Unnamed `camp_site` and `camp_pitch` features join the open group when within 804.7 m of its last one, even with a
  crossing between them. Named campgrounds and all water features stay on their own lines; none is ever dropped.

- [ ] **Step 1: Write the failing tests.** Use small hand-built candidates (a `cand(over)` helper like the one in `trip.test.ts`).

```ts
it("names a trip after its two longest trails, roads and unnamed paths left out", () => {
  // Red Creek 2.4 + 2.2 + 0.9, Big Stonecoal 2.4, unnamed path 6, Dolly Sods Road 9 (road), loop
  expect(tripName(run, c)).toBe("Red Creek and Big Stonecoal loop");
});
it.each([
  [{ destination: "Angels Landing", kind: "out_and_back" }, "Angels Landing out and back"],
  [{ trails: ["Bear Rocks Trail"], kind: "out_and_back" }, "Bear Rocks out and back"],
  [{ trails: [], start: "Bear Rocks Trailhead", kind: "loop" }, "Loop from Bear Rocks Trailhead"],
  [{ trails: [], start: null, kind: "loop" }, "Unnamed loop"],
  [{ name: "From the server" }, "From the server"],
])("falls back in order: %o", (given, expected) => expect(tripName(...make(given))).toBe(expected));
it.each([
  ["Start: West Rim Trailhead North | West Rim Trail @ Lava Point Road", "West Rim Trailhead North"],
  ["trailhead bear_rocks (Bear Rocks Trailhead)", "Bear Rocks Trailhead"],
  ["Saddle Trail @ Old Rag Fire Road", "Saddle Trail at Old Rag Fire Road"],
])("start %s", (desc, expected) => expect(startName(...make({ startDesc: desc }))).toBe(expected));

it("groups campsites within half a mile and keeps every crossing", () => {
  // miles: camp 7.5, 7.6, 7.7; crossing "Red Creek" 7.7; camp 7.8; crossing "Red Creek" 7.9; camp 9.0
  expect(dayStops(c, day).map(stopText)).toEqual(["4 mapped campsites over the next 0.3 mi", "Red Creek crossing", "Red Creek crossing", "1 mapped campsite", "Camp 1"]);
});
it("follows moved camps", () => { /* a feature at mile 6 is in day 1 with camp 1 at mile 7, in day 2 after withCamps moves it to mile 5 */ });
it("treats a trip without a day plan as one day", () => {
  expect(tripDays(noPlan)).toMatchObject([{ index: 1, start_m: 0, end_m: noPlan.length_m, planned: false }]);
});
it("puts a feature exactly at the finish in the last day", () => { /* dist_m === length_m is listed once */ });
```

- [ ] **Step 2:** Run both test files. Expected: FAIL, modules not found.
- [ ] **Step 3: Implement.** Exact words: "1 mapped campsite", "3 mapped campsites" (group shorter than 0.15 mi),
  "4 mapped campsites over the next 0.3 mi", "Red Creek crossing", "Stream crossing" (unnamed), the feature's own name for
  a named campground, `kindLabel` for other kinds. The last day ends with "Back at {start}" for closed trips,
  "Finish at {name}" for one way, "Back at the start" when it has no name.
- [ ] **Step 4:** Run the tests. Expected: PASS. Commit: `web: trip names from their trails, and stops by day`.

### Task 3: Days on the trip page

**Files:** Create `web/src/panels/days.ts` and its test. Modify `web/src/profile.ts`, `web/src/panels/trip.ts`, `web/src/panels/friends.ts`, `web/src/store.ts`, `web/src/app.ts`, and their tests.

**Interfaces:**
- Consumes: Task 2's functions and `dayColor`.
- Produces:

```ts
// store.ts: State gains
day: number | null;   // the day picked on the trip page; null = All
// profile.ts
export function dayProfileSvg(c: Candidate, day: TripDay, markerM?: number | null): string;
// panels/days.ts
export function daysHtml(c: Candidate, day: number | null, opts: { editable: boolean; markerM: number | null }): string;
export function patchDayMarkers(root: HTMLElement, c: Candidate, markerM: number | null): void;
export function bindDays(root: HTMLElement, actions: { pickDay(day: number | null): void }): void;
```

**Behavior:**
- Buttons `<button data-day="all|1|2…" aria-pressed>`: All, Day 1, Day 2…, each with a bar in its day's color. They scroll
  sideways when they don't fit. One day, or no plan: no buttons, and its stops show.
- All: each day's heading, facts and elevation. One day: the same for that day, plus its stops.
- Facts: "7.4 mi, 1,403 ft up, 792 ft down"; "climbing unknown" when null. The elevation keeps one vertical scale across the
  trip, is filled in the day's color, and has a caption such as "2,640 to 3,980 ft".
- Difficulty is a `<details>`: "Hard: steep" opens today's `ratingDetails` (moved here unchanged).
- Each stop is a `<details>`: the summary is its mile and `stopText`; inside is `evidenceHtml` for each feature. A camp opens
  today's camp facts: coordinates, trail, how it was placed, known campsites near it, nearest water with "presence unknown".
- The plan's notes, "Constraint not met: …" lines, the suggestion, the "Camps are points on the route chosen for mileage…"
  note, the editing hint and Reset camps all stay.
- `day` returns to null whenever a different trip opens: `openTrip`, `openSaved`, `openMine`, `copyTrip`, `openFriendTrip`, new results.

- [ ] **Step 1: Write the failing tests**

```ts
// days.test.ts
it("All shows every day without stops; a day shows only its own", () => {
  const all = dom(daysHtml(c, null, opts)), two = dom(daysHtml(c, 2, opts));
  expect([...all.querySelectorAll("[data-day]")].map((b) => b.textContent!.trim())).toEqual(["All", "Day 1", "Day 2", "Day 3"]);
  expect(all.querySelectorAll("section.day")).toHaveLength(3); expect(all.querySelectorAll(".stops")).toHaveLength(0);
  expect(two.querySelectorAll("section.day")).toHaveLength(1); expect(two.querySelector(".stops")!.textContent).toContain("Camp 2");
  expect(two.querySelector('[data-day="2"]')!.getAttribute("aria-pressed")).toBe("true");
});
it("a day hike has no day buttons and shows its stops and difficulty", () => { /* plan: null, 2 features, rating hard */ });
it("a day number the trip doesn't have falls back to All", () => { /* day 4 of 3 */ });
it("never says water is there", () => { expect(two.textContent).toContain("presence unknown"); expect(two.textContent).not.toMatch(/\bsafe\b/i); });
it("escapes names from the data", () => { /* a feature named <img src=x> */ });
it("puts the position marker only on the day it's in", () => { /* markerM in day 2: one .you, inside section[data-index="2"] */ });
// profile.test.ts
it("says elevation is unknown when any height is missing", () => expect(dayProfileSvg(noHeights, day)).toContain("Elevation unknown"));
```

- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3: Implement `days.ts` and `dayProfileSvg`.** Remove `daysHtml`, `dayRow`, `featuresHtml` and the elevation section
  from `trip.ts`, and use `daysHtml` there and in `friends.ts` (`editable: false`, no marker).
- [ ] **Step 4: Rebuild `renderTrip`** in this order: Back; saved line, incomplete and update offers; `h1` `tripName`; "Loop from
  Bear Rocks Trailhead"; miles, climbing and difficulty; copied-from; route notes (road miles, walked twice, trail list, in a
  `<details>` "Route details"); days; Before you go (as now, until Task 4); shuttle; location and Camp here; status; junctions
  checkbox; `<details id="files">` "GPX files" with today's links; Change the settings; chat; data sources; known gaps. A bar fixed at the
  bottom of the page holds Save (`#save-offline`, with its size estimate), Chat (`#to-chat`) and GPX (`#to-files`, opens
  `#files`). Keep the ids `back-compare`, `back-saved`, `replan`, `save-offline`, `save-cancel`, `save-progress`, `locate`,
  `gps-line`, `camp-here`, `reset-camps`, `junctions`, `saved-line`, `incomplete`, `known-gaps`, `status`, `map-note`.
  `patchTrip` calls `patchDayMarkers` instead of redrawing the old profile.
- [ ] **Step 5: Update `trip.test.ts` and `friends.test.ts`** to the new markup. Every fact they check today must still be checked
  (levels and reasons, tagged stretches clipped to their day, violations word for word, unknowns, moved camps); only the
  expected markup changes. List any assertion you removed, and why, in the commit message.
- [ ] **Step 6:** Run the full checks. Expected: PASS. Commit: `web: the trip page by day, with a button for each`.

### Task 4: Before you go

**Files:** Create `web/src/panels/before.ts` and its test. Modify `web/src/store.ts` (`View` gains `"before"`), `web/src/selectors.ts`, `web/src/panels/trip.ts`, `web/src/panels/friends.ts`, `web/src/app.ts`.

**Interfaces — Produces:**

```ts
export function routeNoticesHtml(notices: Notice[] | undefined, newKeys?: Set<string>): string; // matched closure, permit and ticket only
export function beforeSummary(notices: Notice[] | undefined, pending: boolean): string;
export function renderBefore(s: State): string;
export function bindBefore(root: HTMLElement, actions: { closeBefore(): void }): void;
// selectors.ts
export function onTrip(view: View): boolean;  // "trip" or "before"
```

**Behavior:**
- The page's headings, in order: Permits (`permit`, `ticket`), Closures, Rules and fees (`rule`, `camp`, `fee`), Good to know
  (`caution`, `info`), Still unknown. Matched notices come first in each. Every line keeps its text, source, date, links and
  "new since you saved", as `noticesHtml` draws them now.
- **Permits is always there.** With none: "Unknown. The sources we check don't say whether this trip needs one."
- Still unknown shows the server's own `unknown` line. With no notices at all: "Permits and closures weren't checked when
  this trip was planned. Open it online to check."
- The row on the trip page (`#open-before`): "1 closure, 2 permits, 3 more", "Nothing listed; permits and closures unknown", or
  "Checking park notices…".
- `routeNoticesHtml` sits on the trip page above the day buttons.
- In `app.ts`, use `onTrip()` where code asks `view === "trip"` and means "a trip is open": the notices refresh loop, the map
  note, `openTripId`, `tripOnMap` and `syncMap`. In-place GPS patching stays for `"trip"` only.
- A friend's trip shows the same groups at the end of its page, without a separate page.

- [ ] **Step 1: Write the failing tests**

```ts
it("says the permit is unknown when nothing lists one", () => {
  expect(text(renderBefore(withNotices([rule])))).toContain("Unknown. The sources we check don't say whether this trip needs one.");
});
it("orders the groups and puts notices about this route first", () => { /* headings order; matched closure before park-wide closure */ });
it("shows a closure on this route on the trip page itself, but not a park-wide one", () => {
  const html = renderTrip(withNotices([matchedClosure, parkClosure]));
  expect(html).toContain(matchedClosure.text); expect(html).not.toContain(parkClosure.text);
});
it("sums up without good news", () => {
  expect(beforeSummary([closure, permit, permit2, fee, unknown], false)).toBe("1 closure, 2 permits, 1 more");
  expect(beforeSummary([unknown], false)).toBe("Nothing listed; permits and closures unknown");
  expect(beforeSummary(undefined, false)).toBe("Not checked");
});
it("never says no permit is needed, or safe", () => { expect(allRendered).not.toMatch(/no permit (is )?(needed|required)|\bsafe\b/i); });
```

- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement, then move the "Before you go" cases in `trip.test.ts` to `before.test.ts` with their facts unchanged.
- [ ] **Step 4:** Run the full checks. Expected: PASS. Commit: `web: Before you go is its own page; closures on the route stay in sight`.

### Task 5: Pages and tabs

**Files:** Create `web/src/panels/tabs.ts` and its test. Modify `web/index.html` (a `<nav id="tabs" aria-label="Main">`), `web/src/main.ts`, `web/src/app.ts`, `web/src/styles.css`, and the text of `web/src/panels/{plan,compare,saved,friends}.ts`.

**Interfaces — Produces:**

```ts
export type Tab = "explore" | "saved" | "friends";
export function layoutOf(view: View): "map" | "page";  // page: saved, friends, before
export function tabOf(view: View): Tab;                 // plan, compare → explore; friend-trip → friends; trip, before → explore, or saved when savedId is set
export function showTabs(view: View): boolean;          // false on trip, before, friend-trip
export function renderTabs(s: State): string;           // Friends only when s.me?.beta
```

**Behavior:**
- `<body>` gets `data-layout` and `data-view`. On phones, a map view keeps the map on top with the panel over its lower part; the
  handle still makes it bigger or smaller. A page view fills the screen above the tabs and hides the handle.
- From 900 px the panel stays docked on the left at 420 px, with the tabs at its foot, and the map fills the right.
- `startApp` takes the tabs element as a new argument after `handle`.
- One banner at the top of every page when offline (`#offline-note`): "Offline. Saved trips still work; planning needs the
  server." The one inside Saved goes.
- Results cards say the trip's name (`tripName`), miles, climbing, nights and difficulty. "Candidate N", penalty and "waypoint
  pairs" go; "days: NOT all limits met" becomes "Misses a setting". The button says "Open this trip".
- Links the tabs replace go: `#to-saved`, `#to-friends`, `#to-plan`, and Friends' `#back-saved`.
- Saved trips are titled with `tripName`, with the start under it. The camps-moved note, the sharing switch, trips from other devices
  and the storage notes stay.

- [ ] **Step 1: Write the failing tests** for `tabs.ts`: all 8 views in a table for `layoutOf`, `tabOf` and `showTabs`; the current tab has
  `aria-current="page"`; Friends is missing with beta off and before `me` is known. In `compare.test.ts`, `saved.test.ts` and
  `plan.test.ts`: `expect(html).not.toMatch(/candidate|penalty|waypoint pairs/i)`, checking visible text rather than ids.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement. Tab actions are the existing `toPlan`, `showSaved` and `showFriends`. `toPlan` offline shows the form with the
  banner and leaves Find trips disabled.
- [ ] **Step 4:** Run the full checks. Expected: PASS. Commit: `web: tabs, full pages, and trip names instead of candidates`.

### Task 6: Addresses and the back button

**Files:** Create `web/src/nav.ts` and its test. Modify `web/src/app.ts`.

**Interfaces — Produces:**

```ts
export type Route = { page: "explore" | "results" | "saved" | "friends" }
  | { page: "trip" | "before"; runId: string; n: number }
  | { page: "friend-trip"; owner: string; tripId: string };
export function parseRoute(hash: string): Route | null;       // null for anything malformed
export function routeOf(s: State): Route;
export function hashOf(r: Route): string;
export interface Nav { start(): Promise<void>; back(fallback: () => void): void }
export function createNav(win: Window, store: Store, open: (r: Route) => Promise<void>, scroller: HTMLElement): Nav;
```

Addresses: `#/explore`, `#/results`, `#/trip/{run_id}/{n}`, `#/trip/{run_id}/{n}/before`, `#/saved`, `#/friends`,
`#/friends/{owner}/{trip_id}`. Ids are encoded. A run id must match `^[A-Za-z0-9-]{1,64}$`, and n must be 1 to 99.

**Behavior:**
- A change of page adds a history entry. The same page with a new run (partial results becoming final) replaces it.
- The history state holds `{depth, scroll}`. Back restores the list's scroll; a tap to a new page starts at the top.
- `back()` uses the phone's history when we have an earlier entry, otherwise `fallback` (Saved for a saved trip, else results).
  The trip page's Back and Before you go's Back both use it, so the phone's back button never bounces between the two.
- `open(trip)`: the saved copy on this phone first (`openSaved("{runId}-{n}")`), then the run already in memory, then `getRun`.
  If that fails, show Explore with the server's own message. `open(results)` with no run shows Explore.
- `start()` runs at the end of `boot()`, so an address you open or reload wins over the default view, offline too.
- Owner emails stay in the address after `#`, which browsers never send to a server.

- [ ] **Step 1: Write the failing tests**

```ts
it.each(allRoutes)("round-trips %o", (r) => expect(parseRoute(hashOf(r))).toEqual(r));
it.each(["#/trip/../../etc/1", "#/trip/r1/0", "#/trip/r1/x", "#/nope", "#/friends/%E0%A4%A/1"])("rejects %s", (h) => expect(parseRoute(h)).toBeNull());
it("back returns to the list where it was", async () => { /* saved at scrollTop 640 → trip (0) → history.back() → 640 */ });
it("partial results becoming final add no history entry", () => { /* history.length unchanged */ });
it("opens a saved trip from its address without asking the server", async () => { /* getRun not called when the id is saved */ });
it("falls back when there's no earlier page of ours", () => { /* depth 0 → fallback called, history.back not called */ });
```

- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement. While `open` runs because of a history event, store changes must not add entries.
- [ ] **Step 4:** Run the full checks. Expected: PASS. Commit: `web: every page has an address, and Back works`.

### Task 7: The map follows the day

**Files:** Modify `web/src/map.ts`, `web/src/app.ts`, `web/src/styles.css`.

**Interfaces — Produces:** on `TripMap`:

```ts
setDay(day: number | null): void;        // null: every day in full color
setInset(bottomPx: number): void;        // the part of the map the panel covers; every fit leaves it clear
```

plus `dayBox(c: Candidate, day: number | null): Box | null` in `selectors.ts` (0.1 mi margin; null = the whole trip).

**Behavior:**
- The route gets a casing layer under it (`trip-casing`, `#10201A`, 3 px wider than the line). With a day picked, other days are
  `#B9C4BF`. The choice survives a redraw, such as a moved camp.
- Opening a trip fits the whole route into the visible part of the map. Picking a day fits that day, moving smoothly unless
  the phone asks for less motion. A GPS fix never moves the map.
- Map badges use the ink color. Camps stay draggable on saved trips.

- [ ] **Step 1: Write the failing test** in `selectors.test.ts`: `dayBox` holds every point of that day's piece, null gives the whole
  trip, a day that doesn't exist gives null, and a trip without a plan uses its whole line.
- [ ] **Step 2:** Run it (FAIL), implement `dayBox`, run it again (PASS).
- [ ] **Step 3:** Implement `setDay` and `setInset`; call them from `syncMap`, `pickDay` and on sheet changes. MapLibre doesn't run in
  jsdom, so Task 8's browser test covers these.
- [ ] **Step 4:** Run the full checks. Commit: `web: the map colors and follows the picked day`.

### Task 8: Browser tests, screenshots and handover

**Files:** Modify `web/e2e/{smoke,offline,chat}.spec.ts`. Create `web/e2e/pages.spec.ts`. Modify `PROGRESS.md`.

- [ ] **Step 1: Update the existing browser tests** for the new words and places, keeping what each one proves. Expected `h1` text comes
  from the trip's name in the store instead of "Candidate 1".
- [ ] **Step 2: Write `pages.spec.ts`,** with the USGS tiles stubbed as in `offline.spec.ts`:

```ts
test("day buttons change the stops and move the map to the day")   // read map.getBounds() through window.backcountry; it holds the day and is narrower than All
test("the route isn't hidden behind the panel")                    // every route point projects above the panel's top edge
test("back goes trip → results; before → trip → results")
test("a reload keeps the trip open, online, and offline when it's saved")
test("no page scrolls sideways at 320 px, and tap targets are at least 44 px")   // plan, compare, trip, before, saved
test("nothing on the trip page says candidate, penalty or safe")
```

- [ ] **Step 3: Run everything.** These don't depend on each other, so run them side by side: `npx tsc --noEmit`, `npm test`, `npm run test:e2e`,
  and `uv run pytest -q` from the repo root. Expected: all pass, with no change in the Python count.
- [ ] **Step 4: Look at it.** Run the real server on a spare port from the worktree with `BACKCOUNTRY_HOME` set to the main checkout and
  beta off. Open the three Dolly Sods trips, a Zion one-way and a Shenandoah day hike. Take screenshots at 390 and 1280 px, compare them
  with the approved mockup, and fix what differs.
- [ ] **Step 5: Update `PROGRESS.md`** with what was built, the counts from Step 3, what is known to be wrong and the interim states above.
  Commit: `Redesign milestone 1: progress and browser tests`.
- [ ] **Step 6: Stop.** Show the owner the screenshots and how to try it on their phone. The running beta doesn't change until they merge.
