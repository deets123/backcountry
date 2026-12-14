# Recreation.gov permits and tickets (design)

Status: discussed in conversation 2026-12-13. Builds on park rules, permits and closures (PRs #11, #12). The user
chose this piece "if it solves gaps" after the NPS feed shipped, and chose approach 1 + 3 below.

## Intent

The "Before you go" block knows permits from OpenStreetMap tags and the National Park Service feed. Two gaps remain:

1. **Where to get the permit.** The NPS says "All hikers need a permit to hike Angels Landing" but the trip doesn't
   name the lottery or link to its booking page by season. Old Rag's day-use ticket has a booking page the trip never
   shows.
2. **Lands the NPS doesn't run.** Forest Service and BLM permits (the Enchantments lottery in the Alpine Lakes
   Wilderness, Mount Whitney, Coyote Buttes) have no NPS feed, so those trips say "No official notice feed".

Recreation.gov is where federal permits and tickets are booked. Its data service (RIDB) lists them as "facilities".
This piece adds them to the block: what the permit or ticket is called, its booking link, a line of its own
description, and the date Recreation.gov last updated it. Still quoted and dated, never interpreted.

## What the data holds (checked 2026-12-13 with the user's key)

- `GET https://ridb.recreation.gov/api/v1/...`, key in the `apikey` header. Facilities carry `FacilityID`,
  `FacilityName`, `FacilityTypeDescription` (Permit, Ticket Facility, Campground, Visitor Center, Activity Pass,
  Facility), `FacilityDescription` (HTML, sometimes empty), `FacilityLatitude`/`Longitude` (sometimes `0,0`),
  `Reservable`, `LastUpdatedDate`, `ParentRecAreaID`. No fees, entrances or links are filled for the permits checked;
  no availability at all.
- Zion (recreation area 2994): 12 Permit facilities, including four seasonal Angels Landing lotteries ("Angels Landing:
  Spring (Hikes on March 1 -- May 31)", id 4675310, the id OSM's `operator` tag on the trail links to), overnight
  wilderness, Narrows, Subway and canyoneering permits, plus "Zion Commercial Use Permits" (for businesses).
- Shenandoah (2933): "Old Rag Mountain Tickets" (Ticket Facility 10088450, coordinates `0,0`, a good description),
  backcountry permits.
- The Enchantments: "Enchantment Permit Area Daily Lottery" (445863, at 47.487,-120.787) sits under the
  Okanogan-Wenatchee National Forest (16822), not under any recreation area named "Alpine Lakes Wilderness".
- Dolly Sods: within 31 mi of its centre there is one recreation area (Canaan Valley National Wildlife Refuge) and
  11 facilities, none a Permit or Ticket Facility.
- A recreation-area search near the Alpine Lakes Wilderness (31 mi) returns three reservoir sites, not the national
  forest: a forest's recreation area has one point, often its headquarters. A **facility** search near the same
  point returns both Enchantment lotteries ("Enchantment Permit Area Daily Lottery" 445863 and "… Advanced Lottery"
  233273). The API has no facility-type filter; the 31-mile facility search near Alpine Lakes holds 50+ facilities
  (campgrounds mostly), Okanogan-Wenatchee NF 194 in all.
- Zion's 13 Permit and Ticket Facility names: only the four Angels Landing seasons share a prefix before ": ".
- Booking pages: `https://www.recreation.gov/permits/{id}` and `https://www.recreation.gov/ticket/facility/{id}` both
  resolve.

## Goals

1. Recreation.gov permits and tickets for an area appear in "Before you go" as `permit` or `ticket` notices with
   source "Recreation.gov", the facility's `LastUpdatedDate` as its date, the booking link, and the first sentence of
   its description when there is one.
2. **Found through recreation areas** (approach 1), two rules:
   - **By name:** recreation areas whose normalised name equals the area's name, a group member's name, or its NPS
     park's full name. All their Permit and Ticket Facility facilities belong to the area, wherever (or whether) they
     are located. This is how Old Rag's tickets, stored at `0,0`, are found.
   - **By place:** facilities (not recreation areas, whose single point is often a distant headquarters) within a
     radius of the area's centre that covers its box (half the box diagonal plus 5 mi, at most 60 mi); of those, the
     Permit and Ticket Facility ones located inside the area's outline (its box when it has no outline). This is how
     both Enchantment lotteries are found for the Alpine Lakes Wilderness, and how a Forest Service permit inside a
     drawn box is found.
3. **OSM links as the precise step** (approach 3): when a route's trail carries an `operator` or `website` tag pointing
   at `recreation.gov/permits/{id}` or `recreation.gov/ticket/facility/{id}`, that facility attaches to that trail
   ("Attached to: trail: Angels Landing Trail") even when name matching wouldn't. A linked facility not found by the
   area rules is fetched by id.
4. Matching to the route otherwise follows the existing rule, on the facility's name only: the text before its first
   colon or parenthesis ("Angels Landing", "Old Rag Mountain Tickets"). Unmatched permits are listed park-wide.
5. **Seasonal variants collapse:** facilities whose names share the text before ": " become one notice: "Angels
   Landing (Recreation.gov): permits by season: Spring (Hikes on March 1 -- May 31); Summer (…); Fall (…); Winter (…)."
   with one link per season.
6. Everything else as the NPS feed works: cached on disk (`data/ridb/`, git-ignored), fetched when an area loads,
   never in a plan's path; saved trips re-match through `GET /api/runs/{id}/notices`; the region endpoint lists them
   on the plan screen; failures say "Couldn't reach Recreation.gov; last tried hh:mm." and a 429 pauses fetching.

## Non-goals

- Availability, lottery dates, quotas, prices beyond what the description quotes. Links only.
- Campground reservations (the block is about permits and tickets; campgrounds are a different feature).
- Activity Passes (in the data they are dump-station fees and regional passes, not trail permits).
- "Commercial Use" permits (for outfitters, not hikers): left out by name.
- Interpreting seasons against the trip's dates.

## Anti-goals

- A Recreation.gov listing read as "this trail needs no permit" when absent. Silence still ends in the unknown line.
- A permit from a neighbouring forest shown as if it applied here (the by-place rule needs the facility inside the
  area).
- The key in a URL, log, error or payload; redirects followed.
- Slower opens or plans.

## Approaches considered

1. **Through recreation areas** (chosen, with 3): finds facilities stored without coordinates and Forest Service
   lands with no NPS feed. Costs a mapping step like the NPS one.
2. **By location only:** simpler; misses Old Rag's tickets (`0,0`) and anything placed at a visitor centre outside a
   drawn box. Rejected.
3. **OSM links only:** exact, tiny; covers only trails tagged with a recreation.gov link (Angels Landing yes, Old Rag
   no). Kept as the precision step of 1.

## Design

### Client (`ridb.py`)

Modelled on `nps.py` and sharing its shape: standard library only; host fixed to `https://ridb.recreation.gov/api/v1`;
key from `BACKCOUNTRY_RIDB_API_KEY` (environment or `.env`, as `Settings.default()` already reads), sent only in the
`apikey` header; no redirects followed; responses capped at 5 MB and read as JSON; errors scrubbed of the key and
query strings; atomic cache writes under `data/ridb/` (`recareas/<id>.json` for a recreation area's facilities,
`facilities/<id>.json` for one fetched by id, `near/<area id>.json` for an area's nearby recreation areas); facility
lists refresh after 7 days; a failed fetch keeps the cache and is reported; a 429 pauses all fetching for 5 minutes
(RIDB's budget is per minute). IDs must be digits before they name a file.

### Mapping an area to its facilities

Computed once per loaded area on the background thread that already maps NPS parks: name-rule recreation areas
(`/recareas?query=<name>`, exact normalised match only) and their facilities (`/recareas/{id}/facilities`, paged),
then place-rule facilities (`/facilities?latitude=&longitude=&radius=`, paged). **Request budget:** at most 3
name-matched recreation areas and 10 pages of 50 per list, so a first open costs about 5 to 15 requests; when a cap is
reached the result is kept and the block adds "Recreation.gov lists more facilities here than were checked." (quoted
as a limit of this app, not of the land). The result, the area's facility list with which rule found each, is kept
with the loaded area and in the cache (`area/<area id>.json`, replacing `near/`).

### Notices

- `notices.ridb_notices(facilities, items, linked)`: one notice per facility or seasonal group; `kind` "ticket" for
  Ticket Facility, else "permit"; text `"{name} (Recreation.gov): {first sentence}"` (description HTML stripped, cut
  at the usual 400 characters); `source` "Recreation.gov", `ref` the facility id, `as_of` `LastUpdatedDate`,
  `checked_at` the fetch time; links the booking page. `linked` maps a facility id to the trail whose OSM tag named it.
- `notices.assemble()` takes the Recreation.gov data alongside the park's, with its own configured, pending and
  unreachable states and lines: "Permit listings from Recreation.gov aren't set up on this server." when there is no
  key; nothing when the area has no listed permits (the unknown line covers it).
- The plan screen's park line counts Recreation.gov notices too and says "National Park Service and Recreation.gov"
  when both answered.

### Where it shows

Unchanged surfaces: trip block, compare chips, region and run endpoints, summaries, chat facts (a `Notice (permit,
…)` line restates like any other). The web needs no new component; source names already render.

### Acceptance (real data, both keys)

1. **Angels Landing** day hike from the Grotto: one "Angels Landing (Recreation.gov): permits by season: …" notice,
   attached to the Angels Landing Trail (via the OSM `operator` link and the name), with four booking links.
2. **Old Rag** day hike: "Old Rag Mountain Tickets (Recreation.gov): …" attached to the destination, with its booking
   link, alongside the NPS ticket alert.
3. **Alpine Lakes Wilderness** (open by search; plan from the Snow Lakes or Stuart Lake trailhead into the
   Enchantments): "Enchantment Permit Area Daily Lottery (Recreation.gov)" listed, though the NPS has no feed there.
4. **Dolly Sods**: no Recreation.gov notice (the refuge nearby lists none inside the area); the block still ends in
   the unknown line.
5. **No RIDB key**: the not-set-up line; everything else as today. **429**: the cache is used, the pause holds.
6. Zion's "Commercial Use Permits" never appears.

### Fixtures

The builder records the real responses with the user's key once (Zion's and Shenandoah's facility lists, the
facility search near the Alpine Lakes Wilderness and near Dolly Sods, the four Angels Landing facilities by id),
trims them to the fields the code reads, and checks no key is in them. Tests never call the API.

### Left to the builder

Module layout beside `nps.py` (a shared base is fine if it stays small); fixture recordings trimmed from real
responses (no key in them); exact first-sentence splitting; how the plan screen line words the two sources.
