# Redesign Milestone 4: Search, Explore and the planner

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pick an area and Day hike or Backpacking, scroll real trips ten to a page, open or save one, and still have today's exact planner as its own page.

**Architecture:**
- The feed is already on the server (PR 18), so this uses the real one. The spec's sample answers are only test fixtures.
- `filters.ts` turns what someone picked into the feed's request. `feed.ts` holds one open feed: starts it, asks for news while Explore
  is on screen, and picks it up again after a reload. Both are plain functions with their network calls passed in.
- Explore and Search are full pages like Saved. The planner keeps the map. Its results become the same cards as Explore.

**Tech Stack:** TypeScript, Vite, MapLibre, vitest (jsdom), Playwright. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-23-redesign-design.md` ("Search", "Explore", "Plan from a trailhead", "Where today's features go"); the feed in `2026-12-23-redesign-backend-contract.md`, section 1.

## What the owner will see

```
 Search                           Explore                          Plan from a trailhead
+----------------------------+   +----------------------------+   +----------------------------+
| Where to?                  |   | (o Dolly Sods              |   |  map: tap a start          |
| [ Park, place or trail   ] |   |    Backpacking, 2 nights ) |   |                            |
|  Dolly Sods  ✓             |   | (6 to 11 mi a day)(Hard)   |   +----------------------------+
| [Day hike] [Backpacking ✓] |   | +------------------------+ |   | Planning in Dolly Sods     |
| Nights            - 2 +    |   | | aerial map, route [Save]| |   | Start  [Bear Rocks     v]  |
| Miles per day              |   | +------------------------+ |   | Nights [2]  Miles [18-26]  |
| (Under 6)(6 to 11)(Over 11)|   | ▂▅▇▅▂▃▆▅▂  elevation       |   | Shape, direction, finish   |
| Difficulty  (Easy)(Hard)…  |   | Big Stonecoal and Rocky…   |   | Set days individually      |
| Shape  (Any)(Loop)…        |   | 19.0 mi  2,023 ft up       |   | Trails to include  [x]     |
| More filters            v  |   | 2 nights  Moderate         |   | Camp 1 at mile [  ]        |
| Plan from a trailhead    > |   | Starts at Bear Rocks       |   | [ Find trips ]             |
| [ Show backpacking trips ] |   |  …      (1)(2) [Next page] |   +----------------------------+
+----------------------------+   +----------------------------+
```

## Measured on the real feed while planning (2026-12-24, laptop)

- Dolly Sods, 2 nights: first trips at 9 s, 9 trips by 41 s. Day hike 5 to 10 mi, with the area already loaded: all ten in 1.5 s. Zion day hike: first at
  7 s, ten at 26 s. A page of ten is 33 to 60 kB. Opening a trip takes 0.05 s.
- **A trip's name can change** while someone reads: "Red Creek and Big Stonecoal loop" gained ", 22.4 mi" when a second one arrived.
- Strenuous day hikes in Dolly Sods: none, after all 25 starts. That page must be useful, not blank.
- Zion has names like "Lollipop from Barney's Trailhead | Barney's Trail @ Lava Point Road, 7.4 mi", and starts with no name.
- Shenandoah's trails didn't arrive within 100 s of asking (two test servers were competing). Nothing may look frozen meanwhile.

## Global Constraints

- Work in `.worktrees/search-feed`, branch `search-feed`, from `main`. Change only `web/`, `PROGRESS.md` and this plan.
- Miles picked become these ranges (my calls). Per day: under 6 is `[2, 6]`, 6 to 11 is `[6, 11]`, over 11 is `[11, 18]`. Day hike: under 5 is `[1, 5]`, 5 to 10 is
  `[5, 10]`, over 10 is `[10, 20]`. A miss against an end they never picked ("under your 2 mi" for Under 6) isn't shown. Every other miss is.
- Unknown is said: `Climbing unknown`, `Difficulty unknown`, `Elevation unknown`, `Start not named in the map data`. Never 0, never left out.
- The app never says "safe", never that a permit isn't needed, and never pads a page.
- A card's map is aerial tiles with the feed's own line, one color per day, never smoothed or joined. Tiles load only as the card nears
  the screen. At the end of the page: `Trails © OpenStreetMap contributors. Aerial imagery: USGS The National Map.`
- Everything from the server goes through `esc()`.
- Nothing the user didn't tap may move them to another page, move what they're reading, or empty a box they're typing in.
- Touch targets at least 44 px, inputs at least 16 px, works at 320 px wide, chips are buttons with `aria-pressed`.
- After each task: `cd web && npx tsc --noEmit && npm test`. Commits start with `web:` and end with the attribution line in use.

## Review Focus

1. **The app is open on the phone and the laptop.** The server keeps one feed per person, so each new one ends the other. Expected: the one
   that lost says so with a `Search again` button. It never restarts by itself, or the two would end each other for ever. (Tasks 2 and 4)
2. **Trips arrive while someone is scrolling or about to tap.** Expected: new cards go below, nothing moves, maps don't reload, and a
   changed name is swapped in place. (Task 4)
3. **The signal drops, or the phone sleeps, mid-search.** Expected: trips already there stay and can be read; it says it can't reach the
   server, and carries on when it can. (Tasks 2 and 4)
4. **Nothing fits, or the search ends with three trips.** Expected: it says how many starts were searched and offers one filter to drop. (Task 4)
5. **The area is changed after picking trails to include.** Expected: those trails and any searched place are cleared with it, never sent
   to an area that doesn't have them. (Task 5)

## Files

| File | Job |
|---|---|
| `web/src/filters.ts` (new) | What was picked, its request, its words, and which filter to drop |
| `web/src/feed.ts` (new) | One open feed: start, ask for news, resume, merge |
| `web/src/panels/feedcard.ts` (new) | The large card: map, elevation strip, facts, Save |
| `web/src/panels/explore.ts` (new) | The Explore page, updated in place |
| `web/src/panels/searchpage.ts` (new) | The Search page |
| `web/src/panels/trailpicker.ts` (new) | Trails as removable tags, for Search and the planner |
| `web/src/panels/{plan,compare}.ts` | The planner restyled; its results as cards |
| `web/src/{api,types,store,nav,selectors,app}.ts`, `panels/tabs.ts`, `styles.css` | Wiring |
| `web/e2e/helpers.ts`, `web/e2e/explore.spec.ts` (new) | Shared steps; the new pages |

### Task 1: What was picked

**Files:** create `web/src/filters.ts`, `web/src/filters.test.ts`; modify `web/src/{types,api}.ts`, `web/src/api.test.ts`.

**Interfaces:**
- `interface Filters { kind: "day_hike" | "backpacking"; nights: number; perDay: "under" | "mid" | "over"; total: "under" | "mid" | "over"; levels: Level[]; type: "any" | "loop" | "out_and_back" | "one_way"; maxGain: number | null; noRoads: boolean; avoidPermit: boolean; campsAtSites: boolean; mustVisit: string[]; avoid: string[] }`, and `DEFAULT_FILTERS` (backpacking, 2 nights, mid, mid, everything else off).
- `toFeedRequest(f: Filters, destination: string | null): FeedRequest | null` (null for one way: that's the planner's); `filtersKey(region: string, r: FeedRequest): string`.
- `summary(f: Filters): string` ("Backpacking, 2 nights"); `chips(f: Filters): string[]`; `shownMisses(misses: string[], f: Filters): string[]`.
- `filterToDrop(f: Filters): { label: string; next: Filters } | null`.
- `types.ts`: `FeedRequest`, `FeedPage`, `FeedTrip`, field for field as in the contract. `api.ts`: `startFeed(region, req, signal?)`, `getFeedPage(id, page, signal?)`, `openFeedTrip(id, tripId): Promise<Run>`.

**Behavior (decided):**
- A day hike sends `nights`, `daily` and `camps_at_sites` as null, null and false whatever was picked for backpacking, and the other way round for `total`.
- `filterToDrop` takes the first that is on: trails to include, difficulty, camps at mapped sites, shape, climbing, no roads, permits, trails to avoid. Task 7 checks that order on real areas. With none on it is null.

- [ ] **Step 1: Failing tests:** both kinds' exact request bodies; one way gives none; each mile choice's range; switching kind and back keeps the nights; `shownMisses` drops "Day 2 is 1.4 mi, under your 2 mi" for Under 6 and keeps "Day 2 is 6.3 mi, over your 6 mi"; both forms ("Day 2 is…", "It's…"); the drop order; a contract fixture typed as `FeedPage` without casts.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `web: search filters and the feed's requests`.

### Task 2: One open feed

**Files:** create `web/src/feed.ts`, `web/src/feed.test.ts`; modify `web/src/store.ts`, `web/src/store.test.ts`.

**Interfaces:**
- `State` gains `filters: Filters`, `searched: boolean` (kept on the phone with the filters) and `feed: Feed | null`.
- `interface Feed { id: string | null; key: string; region: string; regionName: string; page: number; pages: Record<number, FeedPage>; phase: "starting" | "live" | "lost" | "failed"; problem: string | null; opened: Record<string, string> }` (`opened`: trip id to run id).
- `createFeed(d: FeedDeps)` returning `{ start(region, name, f, destination), resume(), show(page), watch(on: boolean), open(tripId): Promise<Run> }`. `FeedDeps` holds the three API calls, `get`/`set` for `State["feed"]`, `storage`, `wait(ms)`.

**Behavior (decided):**
- `watch(true)` while Explore is on screen and the page is visible, else false. While watching it asks every 2 s, only when `status` is `searching`. After a failed ask it waits 5 s and shows `Can't reach the server. Trying again.`; the trips stay.
- The newest start wins; an older one's late answer changes nothing.
- The feed's id, key and page are kept in `localStorage`, so a reload picks it up with one request. If the filters or area no longer match, it starts a new one.
- **A 404 while watching** sets `lost`: `This list has ended. It was open too long, or you searched on another device.` with `Search again`. **A 404 after a tap or on opening the app** starts a new feed at page 1. Only those start one.
- Starting can take over a minute while the server loads a big area: `Getting the trails ready in Shenandoah…`. No answer at all is tried twice more; a 400 or 404 is shown in the server's words.
- A page's trips are only ever added to, by `trip_id`; a trip already listed takes the newer name.

- [ ] **Step 1: Failing tests:** each line above; two feeds that end each other make one request each and then stop; `paused` stops asking and `show(2)` starts again; a page beyond the last; two taps on one trip open one run; leaving mid-ask; a corrupt stored feed is ignored.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `web: one open feed, kept through a reload`.

### Task 3: The large card

**Files:** create `web/src/panels/feedcard.ts`, `web/src/panels/feedcard.test.ts`; modify `web/src/panels/tripcard.ts`, `web/src/tripname.ts`, their tests, `web/src/styles.css`.

**Interfaces:**
- `interface CardTrip { id: string; name: string; lengthM: number; gainFt: number | null; nights: number; level: Level | null; start: string | null; days: { index: number; line: [number, number][]; profile: [number, number | null][] }[]; notes: string[] }`.
- `ofFeed(t: FeedTrip, f: Filters): CardTrip`; `ofCandidate(run: Run, c: Candidate): CardTrip` (notes: the plan's violations, roads, walked twice).
- `feedMap(t: CardTrip): string`; `feedProfile(t: CardTrip): string`; `feedCard(t: CardTrip, o: { saved: boolean; saving: number | null; canOpen: boolean; chips?: string }): string`.
- `tripname.ts`: `tidyName(name: string): string`, used for feed names and by `tripName`.

**Behavior (decided):**
- The map is 3:2 and the full width. Tiles are `<img loading="lazy">` under an SVG line, at the lowest zoom from 12 to 15 whose tiles show at 200 px or less on a 350 px card. A route too big for that at 12 uses 12.
- The strip covers the whole trip on one height scale, in day colors, with a gap where the feet are null.
- `tidyName` cuts everything from " | " to the end or to the added miles: "Lollipop from Barney's Trailhead, 7.4 mi".
- Tapping the card opens the trip. The bookmark is its own 48 px button: `Save trip`, `Saving, 40%`, `Saved`.
- `cardMap` keeps its look and its zoom 12 tiles: Saved depends on them offline.

- [ ] **Step 1: Failing tests:** tiles cover the whole frame and are never more than 24, for the smallest and largest of the measured trips; every line point is one from the feed; neighboring days share their camp point; day 8 reuses day 1's color; null climbing, level, start and feet each say unknown; names with HTML are escaped; the two Zion names above.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `web: a large trip card with its map and elevation`.

### Task 4: Explore

**Files:** create `web/src/panels/explore.ts`, `web/src/panels/explore.test.ts`, `web/e2e/helpers.ts`, `web/e2e/explore.spec.ts`; modify `web/src/{app,nav,selectors,store}.ts`, `web/src/panels/tabs.ts`, their tests, `web/src/styles.css`, every `web/e2e/*.spec.ts` that plans a trip.

**Interfaces:**
- `View` gains `"explore" | "search"`. Routes: `#/explore` and `#/explore/<page>`, `#/search`, `#/plan` (today's form), `#/results`. Another page of the feed is a new entry, so Back goes to the page before.
- `renderExplore(s: State): string`, `patchExplore(root, prev, s): boolean`, `bindExplore(root, get, actions)`.
- `actions.showFeedPage(n)`, `openFeedTrip(id)`, `saveFeedTrip(id)`, `searchAgain()`, `dropFilter()`. `actions.save()` becomes `saveRun(run, n)` underneath, shared by the card and the trip page.
- `selectors.ts`: `onExplore` becomes `onPlanner` (`plan`, `compare`). `State` gains `planNote: { text: string; results: boolean } | null`, replacing `exploreNote`.

**Behavior (decided):**
- The Explore tab shows the feed. Before the first search it shows the Search page instead. An app opened again carries on with its last search.
- The bar at the top (area, "Backpacking, 2 nights") and the chips under it open Search.
- While searching: `Looking for trips. Searched 3 of 25 starts.` with cards as they come. The end of a page has the page numbers and `Next page`, which is offered as soon as the page has ten.
- No more trips: `That's every trip we found, from 25 starts.` Nothing at all: `No trips fit these settings in Dolly Sods. We searched from 25 starts.` Both offer `Search without "Strenuous"` when there is a filter to drop, else `Change the search`. The server's notes follow.
- Save asks for the trip's plan, then saves it as the trip page does. One save at a time; a second tap elsewhere says `One trip is being saved already.` Tapping `Saved` offers to delete, as Saved does.
- A planner search that ends while they're elsewhere shows as a row on Explore: `Your trips from a trailhead are ready` (or what went wrong), which opens the results.
- On a wide screen the list sits on the left and the area's trails stay on the map, as beside Saved.
- Offline: trips already listed stay. Otherwise `Explore needs a connection. Your saved trips work offline.` with a button to them.

- [ ] **Step 1:** Move the browser tests' planning steps into `helpers.ts` (`openPlanner`, `planGrid`, `openTrip`) with no change in what they check; run them all → PASS. Later changes then touch one file.
- [ ] **Step 2: Failing tests:** routes round-trip, `#/explore/0` and `#/explore/x` don't parse; every state above renders its words; `patchExplore` keeps the same `<img>` elements, swaps a changed name, adds below; an old phone's stored settings open Search, not a broken feed.
- [ ] **Step 3:** Run → FAIL. **Step 4:** Implement. **Step 5:** Run → PASS.
- [ ] **Step 6: Browser tests** in `explore.spec.ts`, one after another because the test server has one person: search, first cards, open one, Back to the same place in the list; page 2, Back, reload; save from a card, then open it offline; two tabs ending each other's feed; a tap during an update opens the card that was tapped; 320 px.
- [ ] **Step 7:** Commit `web: Explore, a feed of real trips`.

### Task 5: Search

**Files:** create `web/src/panels/searchpage.ts`, `searchpage.test.ts`, `trailpicker.ts`, `trailpicker.test.ts`; modify `web/src/panels/search.ts`, `web/src/{app,store}.ts`, `web/src/styles.css`, `web/e2e/explore.spec.ts`.

**Interfaces:**
- `State` gains `trailNames: { name: string; road: boolean }[]`, from the open area's trails, longest first.
- `trailPicker(o: { id: string; label: string; chosen: string[]; names: string[] }): string`; `bindTrailPicker(root, id, onChange: (chosen: string[]) => void)`.
- `pickRegion(id, bbox?, view?: View)` stays on the page it was called from.

**Behavior (decided):**
- Order: where, Day hike or Backpacking, nights (1 to 14) and miles per day or total miles, difficulty, shape, More filters, `Plan from a trailhead`, and a button that stays at the bottom: `Show day hikes` or `Show backpacking trips`.
- Before typing, the area list shows this server's own areas and the recent ones, each once. The chosen area is marked.
- Picking a place (Angels Landing) says `Every trip goes to Angels Landing`, with a way to remove it.
- Shape has Any, Loop, Out and back, One way. One way says `One-way trips need a finish, so you plan them from a trailhead.` and the button opens the planner with the same choices.
- More filters: most climbing in a day (Any, 1,500, 2,500 or 4,000 ft), no roads, avoid trails that need a permit, camp only at mapped campsites (backpacking only), trails to include, trails to avoid. How many are on shows when it's closed.
- The trail picker suggests names from this area as you type and adds only those. Trails to avoid also offers roads. Another area clears both lists and the place.
- An area still being prepared says so here, and the button waits for it. Going back leaves the last feed as it was.

- [ ] **Step 1: Failing tests:** each control changes only its own filter; one way leads to the planner with nights and miles carried over; the picker's suggestions, adding, removing, a name typed but not listed; the area change; an area's list drawn while someone is typing keeps the box and the keyboard.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5: Browser tests:** search for an area, day hike, one filter, show; nothing found, then the offered filter dropped; 320 px and large text.
- [ ] **Step 6:** Commit `web: Search asks day hike or backpacking first`.

### Task 6: Plan from a trailhead

**Files:** modify `web/src/panels/{plan,compare}.ts` and tests, `web/src/{request,app}.ts`, `web/src/styles.css`, `web/e2e/helpers.ts`, `web/e2e/{smoke,pages,review}.spec.ts`.

**Behavior (decided):**
- Everything the form does today stays: start from the list or the map, one-way finishes, exact miles, targets for each day, pinned camps, direction, trip level, a searched place.
- In sections: Start, Trip, Days, More filters. The area line has `Change area` (Search) and `Plan in this map area`.
- Trails to include and avoid use the trail picker; the first also offers the area's named trailheads. Pinned camps are one box for each night, `Camp 1 at mile`, blank meaning the app chooses. A `lat,lon` pin from an older trip still shows and still works.
- Results are the large cards, one below another, best first. Tapping one opens it, so the "Open this trip" step goes away. Still said: why it looked wider, misses, roads, walked twice, notices, what changed since last time. While it's still looking, cards can't be opened yet and say so.
- On a wide screen the map beside the results shows every route, and tapping a line opens that trip.
- `Change the settings` on any trip, from the feed too, opens this page filled in from that trip.

- [ ] **Step 1: Failing tests:** `toRequest` gives the same body as before for every existing case; pins for night 2 only; an old form with three pins and two nights; each of today's fields is still on the page; results with misses, none found, still looking.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** All browser tests, with `helpers.ts` changed for the new results page. Add: a map tap sets the start; a one-way trip from Search to its shuttle links.
- [ ] **Step 6:** Commit `web: the exact planner as its own page, with results as cards`.

### Task 7: Real areas, and finish the milestone

- [ ] **Step 1:** On a throwaway server with copies of real data (Dolly Sods, Zion, Shenandoah): both kinds in each. Look at the first two pages at 390 and 1280 px. Record first trips, a full page, and the megabytes of tiles for ten cards.
- [ ] **Step 2:** For Dolly Sods and Zion, count trips with each filter on alone, to check `filterToDrop`'s order. Change it if the numbers disagree.
- [ ] **Step 3:** Open 20 feed trips: name, miles, climbing and level match the trip page, and each card's line lies on the opened route.
- [ ] **Step 4:** Go through the spec's "Where today's features go" table row by row on the running app.
- [ ] **Step 5:** Two people on a throwaway beta server, each with a feed, without errors from the security policy.
- [ ] **Step 6:** All suites, side by side: `tsc`, `npm test`, `npm run test:e2e`, `uv run pytest -q`. Update `PROGRESS.md` with what was measured and what's known to be wrong.
- [ ] **Step 7:** Commit `Redesign milestone 4: Search, Explore and the planner`, then one fresh review of the whole branch, fixes, and stop for the owner to check.

## Not in this milestone

- Stats (milestone 5). "Found on the web" in Before you go (milestone 6, once PR 24 is merged).
- Any server change. Two are worth asking the backend agent for later: start names without " | ", and telling the app which filter removed the most trips.
- Recognizing on a card a trip saved from an earlier search. It shows as not saved, since the server gives it a new id.
