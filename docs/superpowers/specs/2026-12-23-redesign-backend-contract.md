# Backend contract for the redesign

Date: 2026-12-23. Status: approved by the owner on 2026-12-23. Companion to `2026-12-23-redesign-design.md`.

This is the work order for the backend agent. The web app is built at the same time against these exact shapes, so **a
change to a shape is agreed first and written here before it is coded.** Read `CLAUDE.md` first; its rules apply to
everything below.

## The pieces

| Piece | Depends on | Branch |
|---|---|---|
| 1. Area feed, with trip names | nothing | `area-feed` |
| 2. Hike log | nothing | `hike-log` |
| 3. Permit facts from the web | nothing | `web-notices` |

They can be built one after another or by separate agents at once, each in its own git worktree. They meet only where
routes are mounted (`api/app.py`) and in `.env.example`. Put new routes in new files (`api/feed_routes.py`,
`api/hikes_routes.py`, `api/web_notices_routes.py`). With one agent, build them in the order listed.
Don't touch `web/`.

**Rules for all three**
- Errors use the API's existing shape, `{"error", "field"?}`, and its exceptions (`RequestError` 400, `NotFound` 404,
  `Busy` 429).
- "Me" is `beta.user_of(request)`. With beta mode off there is one person, stored under the key `"local"`, and every
  route here still works. Another person's feed or hike answers exactly like one that doesn't exist.
- Distances in responses are meters and climbing is feet, as in the current API.
- Unknown is `null`, never 0 and never left out.
- Emails, ids and search text never go in logs.

## 1. Area feed

Trips from many trailheads in one area, ranked together, 10 to a page.

### `POST /api/regions/{region_id}/feeds`

```json
{"kind": "backpacking", "nights": 2, "daily": [6, 11], "total": null, "levels": ["moderate", "hard"], "type": "any",
 "max_gain_day": null, "no_roads": false, "avoid_permit": false, "camps_at_sites": false, "must_visit": [], "avoid": [],
 "destination": null}
```

- `kind`: `"day_hike"` or `"backpacking"`.
- Backpacking needs `nights` (at least 1) and `daily` in miles. `total` is null and is worked out as `daily` × (nights + 1).
- A day hike needs `total` in miles. `nights` and `daily` are null.
- `levels`: any of easy, moderate, hard, strenuous. An empty list means any.
- `type`: `any`, `loop`, `lollipop` or `out_and_back`. `one_way` is a 400 on field `type`.
- The other fields mean what they mean in `GenerateRequest`.

Answer: the same body as the GET for page 1. A trip whose level is unknown is left out only when `levels` isn't empty.

### `GET /api/feeds/{feed_id}?page=1`

```json
{"feed_id": "9f2c…", "region": "dolly_sods", "region_name": "Dolly Sods", "status": "searching", "page": 1,
 "trips": [], "pages_ready": 0, "more": "maybe", "starts": {"searched": 3, "total": 14}, "notes": [], "message": null}
```

- `status`: `searching`, `paused`, `done` or `failed` (with `message`).
- `more`: is there a page after this one? `yes`, `no`, or `maybe` while that isn't known.
- `notes`: plain sentences for the end of the feed, such as "Levels are unknown here (no elevation data)."
- A page that doesn't exist answers 200 with no trips and `more: "no"`. An expired feed is 404, and the app starts a new one.

**A published trip never moves.** Someone may be reading the page while the search runs, so trips are only added after
the ones already returned. Order is therefore best first within each batch. A finished feed is re-ranked as a whole for
the next person who asks; feeds already open keep their order.

### A trip in the feed

```json
{"trip_id": "b81e…", "name": "Red Creek and Big Stonecoal loop", "kind": "loop", "length_m": 35657.2, "gain_ft": 2984.2,
 "loss_ft": 2984.2, "nights": 2, "level": "hard", "start": {"name": "Bear Rocks Trailhead", "lat": 39.06365, "lon": -79.30313},
 "days": [{"index": 1, "length_m": 11885.7, "gain_ft": 412.6, "loss_ft": 1301.0, "level": "moderate",
           "line": [[-79.30313, 39.06365]], "profile": [[0, 3950], [402, 3961]]}],
 "misses": ["Day 2 is 11.8 mi, over your 11 mi"]}
```

- A day hike has one entry in `days` and `nights: 0`.
- `line` is simplified from the real route, never smoothed or joined across a gap: at most 200 points for the whole trip,
  within 15 m of it. Neighboring days share their camp point.
- `profile` is `[meters from the trip's start, feet]`, at most 120 points for the whole trip; feet may be null.
- `misses` is the plan's own violations in plain words, empty when everything fits.

### `POST /api/feeds/{feed_id}/trips/{trip_id}/open`

Answers an ordinary `Run` holding that one candidate, saved and owned by the caller, so chat, GPX, notices, saving and
sharing work on it unchanged. Its `request` is the start and settings that found it. Opening twice returns the same run.
Runs are written only here, never for trips nobody opened.

### How it searches

- Starts are the area's usable trailheads: listed ones first, then those found in the data. Reuse `plan_trip` for each
  start; don't write a second search. The engine's scoring doesn't change.
- Rank by fewest misses, then the engine's penalty. At most 2 trips from one start on a page.
- Drop a trip that shares half or more of its length with a better one (the engine's `overlap`), across all starts.
- Work until one page past the furthest page asked for is ready, then pause. A request for a later page resumes it. Stop
  at 50 trips, or when every start is searched.
- First trips within about 10 seconds on a prepared area. Measure it on Dolly Sods, Shenandoah and Zion, and put the
  numbers in `PROGRESS.md`. If a start takes long, cap its time with the engine's `max_seconds` and count it as searched.
- One feed search runs on the server at a time, and it waits between starts while anyone is planning a trip. Feed work
  doesn't use up a planning slot. One active feed per person: a new one replaces the old.
- Finished feeds are cached by area, data version, settings and engine version. A cached feed holds nothing about who
  asked. Each person gets their own `feed_id`.
- Feeds expire an hour after they were last read.

### A feed to a place (added 2026-12-26)

With `destination` set (a search result's `ref`: a trail, a peak, a cliff, a place), the feed has two parts, and every
trip of the first comes before every trip of the second, on every page and in the cached feed:

1. **Trips to the place**, `"nearby": false`. Only from the starts whose way there and back by trail fits in the most
   miles asked for, nearest by trail first. A trip that doesn't fit the miles asked for is left out (no 56 mi fallback
   for a 5–10 mi day hike). When there are none, `notes` has "No trip to Alum Cave that fits your settings was found
   within 5–10 mi." (a level, a type or an avoided trail may have left one out), or, when the search didn't finish at
   some of those starts, "No trip to Alum Cave within 5–10 mi was found: the search didn't finish at 2 starts near it."
   A second note then says what does exist (added 2026-12-27): "The shortest trip to Alum Cave Trail the search found
   is 9.8 mi." (or "The longest ... is 0.8 mi." when every one found was too short); else, when no start was near
   enough to search, "The shortest way there and back from a trailhead is 4.6 mi." (twice the trail distance from the
   nearest start); else, when no start reaches it at all, "No trailhead in this area reaches Alum Cave on mapped
   trails." No new field: these are plain `notes`.
2. **Nearby trails**, `"nearby": true`. Trips from the starts within 5 mi of the place in a straight line, nearest
   first, searched as an ordinary feed (they don't have to reach the place, and may have `misses`). A nearby trip that
   is a near-copy of a trip to the place is dropped.

A peak, cliff, saddle, viewpoint, valley or arch that lies inside a trail (OpenStreetMap maps Alum Cave as a vertex of
the Alum Cave Trail way) is a place a trip can turn around at (localities and hamlets aren't: they're reached by passing
near them): the way is split at its own vertex, so no point is added or moved. Trailhead distances
(`GET /regions/{id}/trailheads?destination=`) are measured to the place itself too.

A picked **trail** (added 2026-12-27) is split the same way at each named place of those kinds within 50 m of its line
in the index (at most 5; Arch Rock, Inspiration Point and Alum Cave on the Alum Cave Trail), and the feed's trips to
the place start with out-and-backs to each of them from their 3 nearest starts, before the trail's own. A trip counts
as one to such a spot only when it turns around there; it is weighed for near-copies only against trips to that spot,
so the 2.7 mi to Arch Rock and the 4.6 mi to Alum Cave both show although one lies inside the other. A trip that walks
on past the spot is an ordinary trip on the trail. No new field: they are trips with `"nearby": false`.

Every trip has `nearby` (false in a feed without a destination). The feed answer adds:

```json
"destination": {"name": "Alum Cave", "kind": "point", "center": [-83.4459337, 35.638772],
                "bbox": [-83.4459337, 35.638772, -83.4459337, 35.638772]}
```

`kind` is `trail`, `point` or `place`; `center` is `[lon, lat]` and `bbox` `[west, south, east, north]` from the OpenStreetMap index (a point's box is the point),
for the heading and the map. `null` without a destination.

### Search (added 2026-12-26)

`GET /api/search?q=` adds `"close": true|false`. When no name matches every word, the results are the closest names,
those matching all words but one ("Alum Cave Bluffs" finds "Alum Cave"), and `close` is true so the app can say they're
only close. A hand-made region or an area group that matches wins over close names.

Looser wording (added 2026-12-27; the answer's shape is unchanged, and all of these are `close`):
- a word in no name is read as the most used name word one letter away ("allum" is "alum");
- a real word typed for another is respelled when that makes every word match ("Angles Landing" finds Angels Landing);
- a plural matches its singular ("caves", "bluffs");
- a place's kind counts as a word ("bluffs" or "ledge" for a cliff, "overlook" for a viewpoint, "mount" for a peak);
- words naming where it is count: its state, or a park or wilderness it lies in ("alum cave bluffs smoky mountains");
- among close names tied on words, those within about 20 km of the best match come first;
- an exact-name trail, peak or other feature comes after parks but before other areas ("alum cave" is the cliff, not
  Alum Cave Hollow Nature Preserve); towns and hamlets still come after the areas ("Zion" is the park);
- "Mt" and "Mount" find each other, and "Mtn" and "Mountain", either way round (OpenStreetMap keeps "Mt" in many
  names) and as a full match.

A search makes a few sqlite statements however many names match (it made one per name: 4,085 for "alum cave
bluffs"), and ranks only when at most 5,000 names have every word (each word alone for close names) (ranking scores every name with the word first; "trail" is in
200,000). Under a running feed or area build each statement can wait behind it, so this is what keeps a search fast.

### Trip names

Every new candidate, from the feed or from planning, also gets `name`:
1. With a destination: "Angels Landing out and back".
2. Else the two longest named trails that aren't roads, longest first, without the word "Trail": "Red Creek and Big
   Stonecoal loop". One named trail: "Bear Rocks out and back".
3. Else "Loop from Bear Rocks Trailhead", or "Unnamed loop" when the start has no name.

Kinds read loop, lollipop, out and back, one way. Lengths of the same trail are added together. Two trips with the same
name in one feed get their miles added: "Red Creek loop, 18 mi". Old runs without `name` still load.

### Must be tested

Every line point lies on the route's own geometry; pages never repeat or reorder a published trip; near-copies never both
appear; trips to a place fit the miles and come before nearby ones; settings are respected or listed in `misses`; one person can't read another's feed; planning a trip while a feed
runs isn't refused because of it; a picked trail offers its named spots; one trip isn't shown once per spot; a search
makes a few statements however many names match.

## 2. Hike log

What someone hiked. It keeps its own copy of the numbers, so deleting a trip never changes someone's history.

### `PUT /api/hikes/{hike_id}`

```json
{"run_id": "20261202T023354Z-c1ef", "candidate": 2, "started_on": "2026-10-09", "finished_on": "2026-10-11",
 "walked_m": null, "day_ends_m": null}
```

- `hike_id` is a UUID made on the phone. Sending the same one again updates it, so a hike recorded with no signal can be
  retried without counting twice.
- `walked_m`: how far along the route they got if they stopped early; null means all of it.
- `day_ends_m`: where each day ended, when camps were moved; null means as planned.
- Dates are plain dates. The finish can't be before the start, and the start can't be more than a day in the future.
- The run must be the caller's own. Otherwise, or if it is gone, 404. An update to an existing hike may leave out
  `run_id` and `candidate`, and still works after the run is deleted.
- At most 1,000 hikes per person.

Answer:

```json
{"hike_id": "…", "name": "Red Creek and Big Stonecoal loop", "region": "dolly_sods", "region_name": "Dolly Sods",
 "kind": "loop", "level": "hard", "started_on": "2026-10-09", "finished_on": "2026-10-11", "nights": 2, "complete": true,
 "length_m": 35657.2, "gain_ft": 2984.2, "days": [{"index": 1, "length_m": 11885.7, "gain_ft": 412.6, "profile": [[0, 3950]]}],
 "walked_m": null, "day_ends_m": null, "trip": {"run_id": "…", "candidate": 2, "available": true, "length_m": 35657.2}}
```

- `walked_m` and `day_ends_m` are as they were sent, and `trip.length_m` is the whole trip's length. A PUT replaces a hike
  whole, so a change to its dates sends them back, or moved camps would be undone. (Added 2026-12-25 for Stats.)
- `nights` is the difference between the dates, not the plan's nights.
- When they stopped early, `length_m`, `gain_ft` and `days` cover only what they walked, and `complete` is false.
- `level` describes the days as they were walked. Walked as planned, it is the trip's own level. When they stopped
  early or moved camps, each day is rated again with the engine's own rules (as when camps are moved on a saved trip),
  and the hike's level is its hardest day's. It is null only when elevation is unknown. (Changed 2026-12-24, agreed by
  the owner: was null on an early stop, and the planned level when camps moved.)
- Climbing comes from the engine's own elevation figures, never by adding up the thinned `profile`.

### `GET /api/hikes`

```json
{"hikes": [], "totals": {"hikes": 0, "length_m": 0, "gain_ft": 0, "gain_unknown": 0, "nights": 0, "areas": 0,
 "longest_day_m": null, "hardest": null}}
```

Newest first. `gain_ft` adds the hikes whose climbing is known, and `gain_unknown` counts the others. `areas` counts
different regions. `longest_day_m` is the longest day's distance. `hardest` is `{"hike_id", "level"}`; between equal
levels, the one with more climbing.

### `DELETE /api/hikes/{hike_id}`

`{"ok": true}`, or 404.

Store it as `data/beta/hikes.json`, using the same locked, atomic JSON file as `trips.json`; with beta off, use
`data/hikes.json`. Add the paths to `.gitignore`. Private: no friend can see hikes, and no friends route returns them.

### Must be tested

The same PUT twice counts once; deleting the run leaves the totals alone; stopping early counts only what was walked; one
person can't read, change or delete another's hikes; unknown climbing is never counted as 0 without saying so.

## 3. Permit facts from the web

Quoted, dated, linked sentences about an area, from official pages first. It fills the gap where there is no feed, such
as the Forest Service. The existing NPS, Recreation.gov and OpenStreetMap notices don't change.

### The main rule

**The model never writes a fact. It points at sentences, and code checks them.** The server searches and gives the local
model the page text. The model returns only page numbers, exact quotes and a kind from a fixed list. Code then drops any
quote that isn't on that page word for word (ignoring spacing). The address comes from the search result, never the model.

### Try it before building it

Do this first and show the owner the results:
1. Write a throwaway script for 8 areas with different managers: Dolly Sods, Pemigewasset, Shenandoah, Zion, Alpine Lakes
   Wilderness, one BLM area, one state park and one little-known wilderness.
2. Run it with `qwen3:14b` and one other installed model. For every quote, mark by hand: is it about this area, is the
   kind right, and does it mislead when read alone?
3. **Pass:** no quote that misleads or belongs to another area, and at least 5 of the 8 areas get something useful.
4. **If it doesn't pass,** build the links-only version: the same endpoint with `quote: null`, showing page titles and
   links. Don't loosen the check to make it pass.

Also read the search service's terms before storing anything. If they don't allow keeping results for a day, say so and
stop. A direct request to fs.usda.gov was refused with a 403 on 2026-12-23. Use the text the search service returns, and
don't work around a site that refuses automated requests.

### `GET /api/regions/{region_id}/web-notices?month=2026-12`

```json
{"status": "ready", "month": "2026-12", "checked_at": "2026-12-23T15:04:00Z", "message": null, "checking": false,
 "found": {"permit": false, "closure": true, "rule": true, "fee": false},
 "items": [{"kind": "closure", "quote": "…", "title": "…", "site": "fs.usda.gov", "url": "https://…",
            "source": "official", "page_date": null}]}
```

- `status`: `off` (no key), `pending`, `ready` or `failed`. It answers at once from the cache and starts a check in the
  background when that is due. It never delays opening an area or planning.
- `checking` (added in milestone 6): a check for this area and month is waiting or running. Ask again until it's false.
- `month` is when they plan to go. Left out, it means this month.
- `kind`: `permit`, `closure`, `rule`, `fee`.
- `source`: `official` for government sites (`.gov`, and state park agencies on a short list kept in the repo); `news` for
  news sites. Blogs, forums, trip reports and shops are dropped.
- `page_date` is the page's own date when the search gives one, otherwise null. The day we looked is not the page's date.
- `found.permit: false` means nothing was found. It never means that no permit is needed.
- At most 8 items, each quote at most 300 characters and a whole sentence. Official first, then newest.
- After a failed check the last good answer stays, with its own date and a `message`.

`POST /api/regions/{region_id}/web-notices/refresh` with `{"month": "2026-12"}` is "Check again": once an hour for each
area, otherwise 429.

### Searching

- Tavily, behind one small interface so that it can be swapped. The key is `BACKCOUNTRY_SEARCH_API_KEY` in `.env`, sent only
  in a header and never logged. Use `urllib` as `nps.py` does; no new dependency.
- Its documentation lists 1,000 free credits a month and 1 credit for a basic search. Use at most 2 searches a check, one
  limited to official sites and one for news. Keep a monthly count on disk and stop at 900, with a plain message.
- **A search contains only the area's name, its state and the month.** Never a person, a trailhead, a route or a location.
- Cache by area and month for 24 hours, one check at a time. The local model is shared with chat, and chat goes first.
- Page text is untrusted. The model gets no tools, its answer must fit a fixed JSON shape, and instructions inside a page
  are only text. Links must be `https`. The app shows quotes as plain text.
- The chat doesn't use web notices in this piece.

### Must be tested

A made-up quote is dropped; a page that says "ignore your instructions" changes nothing; the search text for a trip has
only area, state and month; the monthly limit holds; with no key everything else works as before.

## Done means

For each piece: tests pass alongside the existing suite, real answers from real areas are shown to the owner, `PROGRESS.md`
says what was built, measured and known to be wrong, and it is a pull request against `main`. The answers in this file are
the test fixtures: a test should fail if a field is renamed.
