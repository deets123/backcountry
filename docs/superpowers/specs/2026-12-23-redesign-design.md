# App redesign: a feed, trip pages, Start hike, chat and stats

Date: 2026-12-23. Status: approved by the owner on 2026-12-23. The server side is specified separately in
`2026-12-23-redesign-backend-contract.md`, which can be handed to another agent as is.

## Intent

The owner asked for "something designed like AllTrails": scroll through trips picked for your settings and area, tap
one to open its own page, change it in "a friendly looking chat, not weird looking text boxes", save it, and have pages
for saved trips and stats. Today the app is one bottom sheet over a map: a long form, three results called
"Candidate 1–3", and a report-style trip panel. In October the owner called it "a little primitive" and said the
campsites-and-water table feels weird in an app.

Success: on a phone, someone picks Dolly Sods and Backpacking, scrolls real trips, opens one, reads it day by day, saves
it, and follows it on the trail, without meeting an engine word or a text box asking for "one per line".

## Decided by the owner

- The **Aerial** look, from three mockups.
- Search asks **Day hike or Backpacking** first.
- The feed is **paged**: 10 trips, then a second page with more.
- The **server builds the feed** (option A under Approaches).
- Stats count **hiked** trips, not planned ones. The page is built here, the tracker by the backend agent.
- **Each day is its own button** on the trip page.
- A **Start** button that shows where you are on the trail and which day it is.
- Permit information as current as possible, found on the web, with **no paid language model** for now.

The mockups were approved ("looks good"). They're in `.superpowers/brainstorm/37567-1798059820/content/aerial-v2.html`
(git-ignored, on the owner's laptop).

## Non-goals

- Hiker photos, reviews, ratings, comments or public profiles.
- Tracking with the phone locked. A web page only gets GPS while it is open with the screen on; that needs a native app.
- Turn-by-turn directions, or alerts for leaving the route.
- Trip temperatures, gear and viewpoints (the wishlist). They each get their own design.
- Any change to how the engine searches for or scores a trip.

## Anti-goals (a failure even if it works)

- Losing something the app does today. The table under "Where today's features go" is the checklist.
- A picture that suggests it is a photo of the trail when it isn't. Cards show aerial imagery, credited to USGS.
- "Safe", "no permit needed", or any wording that turns missing data into good news.
- Padding a page with near-copies of the same trip so that it reaches 10.
- Stats that look like a GPS recording. They come from the planned route, and the page says so.

## Approaches

**How the feed is filled**
1. **The server searches many trailheads in the background (chosen).** It can rank trips together and have page 2 ready
   early. It costs a new backend piece.
2. **The phone plans one trailhead after another.** No backend work, but trips arrive in trailhead order, page 1 can take
   over a minute, and friends may only run one plan at a time.
3. **Pick a trailhead first, then page through its trips.** The smallest change, but you must know the trailhead first.

**How the web app is built (my call)**
1. **Keep plain TypeScript and split the screens into pages (chosen).** Offline saving, GPS, GPX, friends and the chat
   logic, and most of their tests, carry over. No new dependency.
2. **Move to a framework such as React.** Nicer for large apps, but it means rewriting and retesting working offline and
   GPS code with nothing the user would see.

**Where permit facts come from**
1. **Claude with web search.** The least work and the strongest reader, but paid. The owner declined for now.
2. **A free search service plus the local model (chosen).** The server searches, the model only points at sentences, and
   code checks that each sentence really is on the page.
3. **Links only, no model.** Kept as the fallback if the trial in the contract goes badly.

## Look

| Token | Value | Use |
|---|---|---|
| Spruce ink | `#14251F` | Text, selected filters |
| Trail green | `#14513F` | Main buttons, the current tab, your own chat bubbles |
| Lichen | `#EDF2EF` | Quiet buttons, the app's chat bubbles |
| Paper | `#FFFFFF` | Page |
| Day 1, 2, 3 | `#F5BD16`, `#F0703A`, `#2F9FD8` | Route line, elevation, day buttons |

- Four more day colors are needed for longer trips (builder's choice, checked for color blindness); after seven they
  repeat. Color is never the only signal: every day is also labeled.
- **Type:** National Park, a typeface modeled on the lettering routed into park signs. It is self-hosted because the
  beta's security policy only allows fonts from the app itself. Check its license file is included.
- **The one memorable thing:** a day has the same color on the map, on the elevation strip and on its button. Everything
  else stays plain: white page, no shadows, no decoration.
- Route lines get a dark casing so that they read on any imagery. Text meets WCAG AA contrast. Yellow never carries text.
- Motion only answers a tap (the map moving to a day, a page opening) and is off when the phone asks for less motion.
- Easy, Moderate, Hard and Strenuous are written as words, not colored chips, so they don't compete with day colors.

## Pages

Four tabs: **Explore, Saved, Stats, Friends**. Each page has its own address, so the phone's back button works and a
reload keeps your place. With beta mode off there is no Friends tab, as today.

**Search.** Where to (the existing area search and recent areas), then Day hike or Backpacking.
- Backpacking: nights, and miles per day (under 6, 6 to 11, over 11).
- Day hike: total miles (under 5, 5 to 10, over 10).
- Both: difficulty (several allowed) and shape (any, loop, out and back, one way).
- More filters: most climbing in a day, no roads, avoid trails that need a permit, camp only at mapped campsites, trails
  to include, trails to avoid. Trails are picked from the area's trail names and show as removable tags.
- "Plan from a trailhead" opens the exact planner (below).

**Explore.** The feed. A card has the aerial map with the route, the elevation strip in day colors, the trip's name,
miles, climbing, nights, difficulty and start. Save is on the card. Cards appear as trips are found. Page buttons sit at
the end, and when there are no more trips the page says so and offers the filter most likely to help. A trip that misses
one of the settings says which ("Day 2 is 11.8 mi"). Card maps are plain tile images that load as they scroll into view.

**Trip page.**
- Map, name, start, miles, climbing and difficulty, then the buttons All, Day 1, Day 2 and so on.
- A day zooms the map to it, dims the rest and lists its stops by mile. Campsites within half a mile of each other become
  one line. "All" shows every day's elevation without stops.
- Stops keep today's honesty: campsites are "mapped", a camp "chosen for mileage" says so, water is "unknown". Tapping a
  stop shows its details and OpenStreetMap link.
- Tapping the difficulty opens what's behind it.
- A row leads to Before you go. Data sources and known gaps stay at the end of the page.
- Start hike, Chat and GPX stay at the bottom of the screen.

**Before you go.** In order: permit, closures, rules and fees from official feeds (today's notices), then "Found on the
web", then what is still unknown. Web lines are the page's own words in quotation marks, with the site, a link, and the
page's date or "date unknown". News is headed "Local news, not official". It always ends by saying what is unknown.
(The mockup paraphrased these lines. Exact quotes are my change: they can be checked by code.)

**Start hike.**
- A full-screen map follows you. It shows the day, miles and climbing left to the next camp, the day's elevation with
  your position, and the next stop.
- Works offline. If the trip isn't saved yet, Start saves it first.
- The day comes from where you are on the route, using the existing `gps.ts`. Off the route (over 0.25 mi) it says how
  far the nearest point is instead of a day. A rough GPS fix says so.
- The screen is kept awake while the page is open, and it can be turned off to save battery. The page says that location
  stops when the phone locks.
- A started hike is kept on the phone: closing the app and coming back resumes it. Only one hike runs at a time.
- "Camp here tonight" moves that night's camp, as "Camp here" does now.
- "End hike" asks whether you finished or stopped early, then records it with its dates.

**Chat.** A page opened from a trip. Bubbles, a few suggested questions, one message bar. A suggested change lists what
would change with "Find this trip" and "Keep mine"; the result comes back as a trip card. Replies keep today's checks and
"withheld" notes. Offline it says it needs a connection.

**Saved.** All, To hike, Hiked, Friends. Small map, name, miles, nights. "I hiked this" asks for the start date and fills
in the end date from the nights. Offline status, newer trail data, sharing with friends and delete are on each trip.

**Stats.** Miles hiked, then the skyline: the elevation of every hiked trip end to end, in day colors, scrolling sideways
as it grows. Then climbing, nights out, areas visited, longest day, hardest trip, and the list of hikes, which can be
edited or removed. Before the first hike it explains how to add one. Offline it shows the last copy plus hikes waiting to
be sent.

**Friends.** Requests, friends and their trips as cards, with everything it does today.

**Plan from a trailhead.** Today's exact planner, restyled: start from the list or the map, finish for a one-way trip,
exact miles, targets for each day, pinned camps, direction. Its results use the feed's cards.

**Wide screens.** From 900 px the list or page sits on the left and the map stays on the right.

## Where today's features go

| Today | After |
|---|---|
| Area search, recent areas, going to a searched place | Search |
| Trailhead list, tapping the map to start, one-way finishes, per-day targets, pinned camps, direction | Plan from a trailhead |
| Must visit, avoid, no roads, avoid permits, camps at sites, max gain | Search, More filters |
| Comparing candidates | Explore cards; planner results |
| Days, camps, dragging a camp, resetting camps | Trip page, inside each day |
| Campsites-and-water table | Stops inside each day |
| Elevation profile | Card, each day, Start hike |
| Notices and "new since saved" | Before you go |
| Shuttle links | Trip page, one-way trips |
| GPS line, Camp here | Start hike |
| GPX (whole trip, each day), GeoJSON | GPX button on the trip page |
| Base map choice, trail junctions, map coverage notes | Map button on the trip page and Start hike |
| Save for offline, progress, incomplete saves, save again | Save on cards and the trip page; Saved |
| Newer trail data offer, levels for old trips | Saved and the trip page |
| Friends, sharing, save a copy, signed in as | Friends |
| App update banner, offline banner | Every page |

## How it is built

- `web/src/app.ts` (663 lines) is split into a small router and one file per page. `gps`, `resplit`, `offline/*`,
  `elevation`, `friends` and `notices` logic is kept.
- One live MapLibre map is shared by the trip page, Start hike and the planner. Cards never create one.
- Aerial means USGS's plain aerial imagery everywhere, saved with each trip next to Topo. (Corrected while building: the
  "Imagery + Topo" layer first planned here was retired by USGS on November 16, 2026.)
- Old saved trips keep opening. They have no server-made name, so the phone makes one by the contract's naming rule.
- Until the server pieces land, pages run on sample answers in the contract's exact shape, built from real saved plans.

**Milestones** (each stops for the owner to check, with `PROGRESS.md` updated):
1. Look, tabs, addresses, and the trip page with day buttons and Before you go, on today's server.
2. Start hike.
3. Chat, Saved and Friends.
4. Search, Explore and the planner, on sample feed answers.
5. Stats, on sample answers.
6. Connect the server pieces as they land; check on the owner's phone with real areas.

Milestones 1 to 3 need nothing new from the server.

**Tests:** every row of the table above still works; the day shown matches the position, including where a loop crosses
itself; a hike survives closing the app; a stop never says water is there; nothing on Before you go appears without a
source; pages work at 320 px wide and with large text. Browser tests cover search to trip to save to hike, online and
offline.

## My calls, easy to change

- Plain TypeScript stays; no framework.
- "Plan from a trailhead" is kept as its own page, because the feed can't do one-way finishes or per-day targets.
- One-way isn't in the feed at first; choosing it opens the planner.
- Web lines are exact quotes rather than summaries.
- Permit web search uses Tavily: 1,000 free credits a month with no card, by its documentation.
- `CLAUDE.md` rule 2 says a fact that isn't in a sourced dataset is "unknown". Quoted web pages need one added sentence:
  "A dated, linked quote from a web page may be shown as that page's words, never as this app's own claim." Approving this
  design approves that sentence.
