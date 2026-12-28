# Progress

## M0 — Project setup (done 2026-09-29)

**Done**
- `uv` project (`pyproject.toml`, Python 3.12 via `.python-version`, `requires-python >=3.11`),
  hatchling build, `backcountry` console script → `backcountry.cli:app`.
- Package skeleton per CLAUDE.md under `src/backcountry/`. Modules for later milestones
  (`elevation`, `loops`, `split`, `scoring`) are docstring-only stubs.
- Added `region.py` (not in the CLAUDE.md layout) to load/validate `regions/*.yaml`.
  It rejects inverted bboxes and any trailhead entry with coordinates that isn't `verified: true`.
- `regions/dolly_sods.yaml`: roadmap starting bbox (38.94–39.10, -79.42 to -79.26),
  `EPSG:32617`, empty `trailheads:`.
- `.gitignore` covers `data/raw`, `data/processed`, `out/`.
- Moved `ROADMAP.md` from the repo root to `docs/ROADMAP.md` to match CLAUDE.md.

**Acceptance:** `uv run pytest` → 5 passed. `uv run backcountry --help` lists `ingest`, `qa`, `trailheads`.

**Dependencies added:** folium, networkx, pyproj, shapely, typer (all in the CLAUDE.md stack),
plus `pyyaml` (not in the stack) to read `regions/*.yaml`. osmnx, geopandas, py3dep, gpxpy
are deferred until a milestone needs them.

**Known wrong / open questions**
- `docs/vision.md` doesn't exist yet. I haven't created it; that's your call.

## M1 — Ingest + graph + QA report (built 2026-09-29; awaiting your CalTopo review)

**Done**
- `backcountry ingest --region dolly_sods [--refresh]`: one Overpass query (all `highway=*` ways,
  `highway=trailhead` nodes, `amenity=parking`, and the boundary matched by `boundary_name_regex`).
  The raw JSON is cached at `data/raw/dolly_sods/overpass_<UTC stamp>.json` with `retrieved_at`,
  `osm_base`, the query, and ODbL attribution. No re-query unless you pass `--refresh`.
- `graph.py`: undirected `networkx.MultiGraph`. Each edge is a contiguous run of one OSM way's nodes
  between graph nodes, with `source=osm:way/<id>`, `retrieved_at`, `osm_nodes`, `length_m`
  (EPSG:32617), WGS84 + UTM geometry, kept tags, and `is_road`. Graph nodes are way endpoints,
  junctions, and nodes shared with non-routable highways (so road crossings are startable nodes).
- `backcountry qa --region dolly_sods` writes `out/qa/dolly_sods/{qa_report.md, qa_report.json, qa_map.html}`
  and `data/processed/dolly_sods/{edges,nodes}.geojson`. The report covers counts, miles by type,
  bbox coverage, components (with the gap to C0), a trail-only breakdown of C0, named ways by component,
  possible missing junctions, dead ends with notes, short edges, non-routable roads touching the network,
  excluded ways, and access overrides.
- `backcountry trailheads --region dolly_sods [--all]`: candidates from `highway=trailhead` nodes,
  parking within 656 ft of a trail node, and trail/road junctions. IDs are graph node IDs (OSM node IDs).
- 63 tests: synthetic-fixture invariants (provenance, geometry is a slice of the source way,
  way lengths preserved, access exclusion, splitting, self-loops, QA cases, trailheads, CLI, export)
  plus the same invariants on the real cached data.

**Acceptance output (data retrieved 2026-09-29T23:16:53Z)**
- 565 nodes, 628 edges, 51 components; 198.19 mi total (146.44 trail, 51.75 road).
- **C0 main: 166.42 mi** (125.85 trail, 40.58 road). Every named Dolly Sods trail in the data is in C0.
  The other 50 components are small (≤ 7.3 mi). Most are private/service-road fragments east of FR 75,
  plus North Fork Mountain Trail (C2) and an unnamed county track (C1, `ref=CR 28/2`).
- Without roads, C0's core wilderness trail system is one 91.2 mi piece (T0).
- OSM wilderness boundary (osm:relation/14568112) is inside the bbox (margins 0.76–2.18 mi). bbox unchanged.
- 200 dead ends (78 are trail ends in C0), 11 possible missing junctions, 53 short edges,
  151 excluded ways (150 `access=private`, mostly driveways), 2 foot-overrides-access ways.
- 9 OSM trailheads, all snapped at 0 ft (they sit on the network) and all in C0. 49 C0 candidates total.
- **Still open:** the "Done when" review against CalTopo is yours to do.

**Decisions that differ from the literal roadmap/stack (say if you want them reversed)**
1. **No osmnx.** Fetching is a plain Overpass POST (stdlib `urllib`), and the graph builder is ~60 lines.
   Reasons: one-way-per-edge provenance (osmnx simplification merges ways into list-valued edges),
   our own raw cache with `retrieved_at`, and an explicit excluded list instead of silent filtering.
2. **Added `certifi`** (new dependency). The python.org macOS build has no CA bundle, so urllib's TLS failed.
3. **Access:** also exclude `foot=private`. A specific `foot=yes|designated|permissive` overrides
   `access=no|private` (OSM semantics). Both overrides are listed in the report.
4. **Graph nodes include crossings with non-routable roads** (e.g. tertiary), so they can be trailheads.
5. **No clipping.** Ways crossing the bbox keep their full geometry (e.g. Cabin Mount Road runs north
   to ~39.18). Clipping would invent endpoints.
6. Added modules `region.py` and `trailheads.py` (not in the CLAUDE.md layout).

**Known wrong / caveats**
- `highway=track` counts as trail (per roadmap), so Roaring Plains Road, FR 479, Old Craig Road,
  Dayton Carr, Barger Hollow, and Pipeline Access Road (`access=destination`) count as trail miles.
  Their tags don't say whether they're open to vehicles or what shape they're in. 29.9 mi of track total.
- `tertiary` isn't routable, so parts of Dolly Sods Road (FR 75), Laneville Road, Jordan Run Road,
  and Timberline Road aren't in the graph. C0 is still connected through the unclassified parts.
  Dolly Lane (C7) sits 27 ft off an unclassified Dolly Sods Road segment.
- The bbox takes in trails west of the wilderness boundary (around Timberline Drive, Freeland Road,
  Blackwater View, Beall). They join C0 by roads, which inflates C0 and the trailhead list.
- The near-miss rule (dead end within 82 ft of an edge not reachable within 656 ft) is a heuristic.
- A parking-based candidate snaps to the nearest trail node, which may not be where the trail
  actually leaves the lot.

**Open questions** (answered in the USFS cross-check section below)
1. Should `highway=track` be `is_road=true` (penalized) instead of trail?
2. Should `tertiary` forest roads (FR 75's tertiary sections) be routable as `is_road`?
3. Trim the bbox's west edge to drop Canaan Valley, or keep it?
4. Which trailhead candidates do you want added to `regions/dolly_sods.yaml` as `verified: true`?

## M1 addendum — independent check against USFS data (2026-09-29)

CalTopo's default MapBuilder Topo layer takes its trails from OpenStreetMap (its last OSM import
was 2026-01-17), so matching it mostly re-checks OSM. The independent source is the USFS
Enterprise Data Warehouse: official NFS trails, roads (with maintenance level and a
"closed to motorized" layer), recreation sites, and wilderness boundaries. These are public domain.

**Done**
- `backcountry verify --region dolly_sods [--refresh]`: 5 USFS layer queries, cached at
  `data/raw/dolly_sods/usfs_<stamp>.json`. It writes `out/qa/dolly_sods/verify_report.{md,json}` and adds
  USFS layers to `qa_map.html`: official trails drawn over the OSM lines, trailhead badges, roads,
  wilderness boundary, and gaps. `qa` also adds the overlay whenever a USFS cache exists.
  USFS geometry is never routed on.
- 12 trailheads added to `regions/dolly_sods.yaml`, each pointing at a graph node (an OSM node id, so no
  hardcoded coordinates) and noting its USFS match. All are `verified: false` until you check them.
- Legend rebuilt: collapsible, grouped sections, real line/marker swatches, 13px text.
  The dead-end layer is now off by default.
- `region.py` validates trailhead entries (an integer `node`, or `lat`/`lon` only with `verified: true`;
  ids must be unique).

**Results (OSM retrieved 2026-09-29T23:16:53Z, USFS 2026-09-29T23:55:40Z)**
- USFS lists 22 official trails with 53.05 mi inside the bbox. Routable OSM lines are within 100 ft of
  **99.2%** of that mileage, within 250 ft of 99.9%. **0 gaps.** Every trail's median offset is 8–26 ft.
- 12 USFS trailheads, all within 141 ft of a graph node in C0. 8 match an OSM `highway=trailhead`.
- **Disagreement:** OSM puts Wilderness Way Trailhead (osm:node/402290253) 1.1 mi from USFS site 90570.
  The yaml entry uses the node nearest the USFS site and carries a warning note.
- 10 OSM trail groups (5.9 mi) lie mostly inside the USFS wilderness boundary with no USFS record:
  Old Craig Road (track, 1.84 mi), Alder Run, Pine Plantation, Screwdriver, Mine, 19 View, and
  pieces of Dobbin Slashings / Raven Ridge / Dobbin Grade / Little Stonecoal. Worth your review.
- Tracks per USFS: Roaring Plains Road = FR 70 and an unnamed track = FR 776, both open roads with
  maintenance level 2 (high-clearance vehicles). FR 479 and FR 782 are in the USFS "closed to motorized
  use" layer. The rest have no USFS record. None of the tracks is a USFS trail.
- USFS also shows part of Roaring Plains West Wilderness (boundary "Provisional") inside the bbox.

**Decisions**
- bbox: kept. It covers the whole wilderness, all 22 USFS trails, and all 12 USFS trailheads. The extra
  western trails are real and only connect to C0 by road.
- `tertiary`: recommend leaving it out. It's 16.4 mi of county roads (Jordan Run, Laneville, Timberline),
  of which only 0.12 mi is Dolly Sods Road. Adding it would merge 15 small components (mostly driveways)
  and add 23 mi of road to C0.

**Open**
- Tracks → `is_road`? (Recommended, since none are USFS trails. Waiting on your call.)
- Wilderness Way location, and the 5.9 mi of OSM-only wilderness trail: your call after checking.
- Flip `verified: true` on the trailheads you've checked.

## M1 follow-up — your decisions applied (2026-09-29)

**Decisions (from you)**
- Tracks are roads (`is_road`), usable when needed.
- `tertiary` is in the graph as a road flagged `last_resort=true`; M4 scoring will only use it when
  nothing else works. It's drawn dotted on the map.
- OSM is the source of truth for trails, including the 5.9 mi inside the wilderness that USFS doesn't
  list. USFS stays a cross-check. OSM already contains every USFS trail (0 gaps), so merging USFS
  geometry would add nothing.

**Fix**
- The map no longer requests OSM's volunteer tile servers. They blocked the page opened from disk
  ("Access blocked"), and CLAUDE.md rule 6 says to respect tile terms. Base maps are USGS Topo
  (default) and USGS Imagery + Topo, both public domain. The credit line keeps the OSM data attribution.

**New numbers (same OSM snapshot)**
- 580 nodes, 661 edges, 36 components (was 51); 214.6 mi total (116.6 trail, 98.1 road).
- C0: 189.2 mi. Tertiary roads merged 15 small components into it.
- C0 without roads: the core wilderness piece is now 69.5 mi (was 91.2). The Cabin Mountain /
  Canaan Valley trails (T1, 17.4 mi) connect to it only through a track, which is now a road.
- USFS check unchanged: 99.2% within 100 ft, 0 gaps. 184 dead ends, 8 possible missing junctions.

**Change to the M2 plan (needs your OK)**
- You don't have a CalTopo reference GPX. Proposed instead: validate elevation gain automatically
  against USGS 3DEP 1 m lidar where it covers Dolly Sods (an independent, higher-resolution source),
  plus a short optional CalTopo spot check. For that, I export one trail as GPX and you import it
  with step-by-step instructions.

## M2 — Elevation (done 2026-09-30)

**Done**
- `backcountry dem --region dolly_sods`: finds USGS 3DEP 1/3 arc-second (~10 m) tiles through the National Map
  API, keeping the newest version of each tile (n39w080 published 2023-08-16, n40w080 2026-05-12). It reads
  only the window covering every edge (the files are cloud-optimized) and caches it unmodified
  (EPSG:4269, 2418x3006 cells, 23 MB) with a sidecar JSON of sources and `retrieved_at`.
- `elevation.py`: sample every 33 ft (10 m) along each edge, bilinear interpolation, a 3-sample moving average,
  and gain/loss counted once past a 3.3 ft (1 m) threshold. Edges store `gain_ft_fwd`, `loss_ft_fwd`,
  `gain_ft_rev`, `loss_ft_rev`, `elev_min_ft`, `elev_max_ft`, plus a raw profile. Forward means the source
  way's direction (`osm_nodes[0]` onward). A missing DEM value makes the edge's elevation unknown (never filled).
- `qa` adds elevation when a DEM is cached: a report section (sources, method, range, missing edges, steepest
  edges), gain/loss in `edges.geojson`, `data/processed/<region>/profiles.json`, and map tooltips.
- `backcountry reference --region dolly_sods --trail NAME`: chains a named trail into one line from source
  vertices only (it refuses branches, loops, and gaps) and writes `tests/reference/<slug>.gpx`: exact OSM
  points, no elevations, so CalTopo uses its own terrain. It also writes a YAML stub for CalTopo's numbers, and
  computes our gain on both the 10 m DEM and USGS 1 m lidar (only that trail's corridor is downloaded).
- `tests/test_reference.py`: per reference, checks CalTopo numbers (distance ±5%, gain/loss ±15%) and
  1 m lidar (gain/loss ±15%). Each check skips until its data exists.

**Results**
- All 661 edges have elevation (0 missing). Network range 1,113–4,488 ft.
- Reference trail: **Blackbird Knob Trail** (TR 511), 5.44 mi, osm:way/15655078 + 15655225.
  - 10 m DEM: **794 ft gain, 696 ft loss** (in the GPX direction, from the FR 75 end).
  - 1 m lidar (WV_FEMAHQ_2018): 798 ft gain, 697 ft loss, a 0.5% difference.
  - Elevations along the trail differ by at most 6.6 ft (mean 0.8 ft) between the two.
  - Sensitivity: across smoothing of 1/3/5 samples and thresholds of 0–9.8 ft, gain ranges 752–863 ft.
    The chosen settings sit mid-range.
- Caveat: USGS may have built the 10 m DEM here from that same lidar, so their agreement shows our method
  is stable across resolution, not that it matches an outside tool. CalTopo is the outside check.

**Known wrong / caveats**
- Hysteresis restarts at each edge, so summing edge gains overstates a route's gain slightly.
  Routes (M3+) should recompute from joined profiles.
- Gain on very short edges is essentially their net change.

**Dependencies added:** rasterio and gpxpy (both in the CLAUDE.md stack), and numpy (already required by
rasterio/shapely; declared because the DEM math uses it directly).

**Acceptance (CalTopo, read by you on 2026-09-30 from the imported GPX's Profile box)**

| | CalTopo | ours (10 m DEM) | difference |
|---|---|---|---|
| distance | 5.44 mi | 5.44 mi | 0% |
| gain | 789 ft | 794 ft | +0.7% |
| loss | 687 ft | 696 ft | +1.3% |
| low / high | 3,661 / 4,085 ft | 3,656 / 4,088 ft | 5 ft / 3 ft |

`tests/test_reference.py` checks this (gain/loss ±15%, distance ±5%, low/high ±30 ft) and the lidar
comparison. Both pass. The 15% target was met with room to spare on one trail; more reference trails
would be cheap to add later with `backcountry reference`.

## M3 — Sanity routing (done 2026-10-04)

**Done**
- `backcountry route --region dolly_sods --from X --to Y [--no-roads] [--road-factor N] [--reference NAME]`.
  `X`/`Y` can be a trailhead id from the region yaml (`red_creek`), an OSM node id, or `lat,lon`, which
  snaps to the nearest graph node and is refused beyond 656 ft (200 m).
- `route.py`: shortest path by real distance on a simple weighted graph (lightest of any parallel edges).
  Last-resort (tertiary) roads cost 10x their length, so they're used only when nothing else connects.
  `--road-factor N` makes every road mile cost N trail miles; `--no-roads` drops roads entirely.
  Reported distance is always the real one.
- Route geometry is the edges' source vertices joined in walking order (edges reversed as needed).
  Gain/loss come from one profile of the joined line, not from summing edge values.
- Outputs in `out/routes/<from>-to-<to>/`: `route.gpx` (exact vertices, Start/End waypoints, no elevations),
  `route.geojson`, and `summary.md` (distance, gain/loss or "unknown", segments in order with OSM ways,
  road miles, data sources with retrieval dates, and a "Not checked by this tool" section).
- Real-data test: a trailhead-to-trailhead route uses only graph edges and OSM vertices, and its line length
  equals the sum of its edges.

**Sample results (real data)**
- fisher_spring_run → red_creek: 5.34 mi, +317 / −1,696 ft, all trail (Fisher Spring Run Trail, Red Creek Trail).
- red_creek → blackbird_knob: 7.44 mi, +1,831 / −565 ft, last 2.10 mi on Dolly Sods Road (shortest by distance).
- bear_rocks → blackbird_knob: 2.18 mi, entirely on Dolly Sods Road (they're both on FR 75).
- bear_rocks → red_creek: 9.62 mi, 4.28 mi of road. `--road-factor` shifts these onto trails.

**Acceptance (CalTopo, read by you on 2026-10-04 from the imported route's Profile box)**

| | CalTopo | ours, original settings | ours, new settings |
|---|---|---|---|
| distance | 5.34 mi | 5.34 mi (0%) | 5.34 mi (0%) |
| gain | 210 ft | 317 ft (+51%) | 209 ft (0%) |
| loss | 1,588 ft | 1,696 ft (+7%) | 1,587 ft (0%) |
| low / high | 2,625 / 4,003 ft | 2,625 / 4,004 ft | same |

Distance (the M3 target) was exact. Gain was not: on a mostly-downhill route the "gain" is only small
bumps, and our 33 ft sampling with a 3.3 ft threshold counted bumps CalTopo doesn't. CalTopo's profile
box says it samples every 100 ft. A sweep over sample spacing (33/66/100 ft), smoothing (1/3 samples)
and threshold (0–16 ft) against both references found two families that fit: 100 ft sampling with a
6.6 ft threshold (both references within 4%), or 33 ft sampling with a 16 ft threshold (within 11%).

**Decision:** elevation settings are now 100 ft sampling, 3-sample smoothing, 6.6 ft threshold
(`elevation.py`: SAMPLE_M 30.48, SMOOTH_SAMPLES 3, HYSTERESIS_M 2.0). This departs from the roadmap's
"~10–15 m" densify spacing on purpose: finer sampling over-counts relative to the tool you compare
against. Blackbird Knob now reads 758 / 660 ft (−4% vs CalTopo; lidar 759 / 659), Fisher Spring Run →
Red Creek 209 / 1,587 ft (0%). Two references isn't many; more cost one `backcountry route --reference`
run plus a CalTopo import each, and `tests/test_reference.py` keeps every one of them as a regression test.

**Notes**
- Red Creek Trail has a 0.04 mi unnamed connector (osm:way/1427983302) in the middle of it.
- Added module `route.py` (not in the CLAUDE.md layout); `loops.py` stays reserved for M4.

## M4 — Loop generation (done 2026-10-11)

**Done**
- `backcountry generate --region dolly_sods --trailhead bear_rocks --total 18-26 [--type loop|lollipop|any]
  [--count 3] [--no-roads] [--road-weight 1] [--repeat-weight 0.5]`.
- `loops.py`: a reduced loop graph (start's component, dead-end spurs pruned, pass-through nodes merged into
  super-edges that remember their real edges). Loops are built from waypoints: for one or two via junctions
  (a, b), shortest path out to a, shortest a→b avoiding used edges, shortest back avoiding both. No edge is
  walked twice. Lollipops (stem out, loop, stem back) are tried from the 8 nearest junctions when fewer than
  `count` plain loops exist or `--type lollipop` is asked for; only stem edges repeat.
- `scoring.py`: penalty = miles outside range ×10 + road miles ×1 + last-resort road miles ×5 + miles walked
  twice ×0.5 (per mile; configurable). Candidates are the lowest-penalty loops that overlap each other by
  less than 50% (length-weighted Jaccard on edge keys). If nothing fits the range, the search widens by 25%
  and reports the deviation in the penalty. A 90 s time budget is reported if hit.
- Outputs in `out/loops/<trailhead>_<range>mi/`: `candidates.md` (table + segments per candidate),
  `candidates_map.html` (all candidates, USGS base), `search.json`, and `candidate_<i>/` with `route.gpx`,
  `summary.md`, `route.geojson`.
- Tests on a synthetic grid (exact loop counts, road penalty ordering, `--no-roads`, lollipop stems, diversity,
  configurable weights) plus the roadmap acceptance on real data: 3 closed, connected, real-edge loops
  for each of 3 trailheads.

**Roadmap deviation: the DFS cycle enumeration was replaced.** The roadmap's approach (DFS over cycles
through the start, pruned by distance) was implemented first. On the real loop graph (212 junctions,
325 edges, median edge 0.14 mi) the number of simple cycles explodes: 3 under 6 mi, 93 under 10 mi,
45,004 under 12 mi, 395,000+ under 14 mi (timed out), so an 18–26 mi search could not finish in 10 minutes.
The waypoint construction above finds ~270 distinct in-range loops per trailhead in 4 s. It doesn't
enumerate every cycle; it builds the ones a hiker would plan (shortest connections between waypoints),
which is what "3 meaningfully different candidates" needs.

**Results (18–26 mi)**
- bear_rocks: 21.98 mi (+2,976 ft, 0.81 mi road), 19.05 mi (+2,013 ft, 0.81 mi road), 18.33 mi (+2,062 ft, 2.18 mi road)
- red_creek: 22.31 mi (3.18 mi road), 21.20 mi (3.71 mi road), 18.51 mi (5.26 mi road)
- blackbird_knob: 18.72 mi (1.37 mi road), 20.88 mi (1.51 mi road), 19.29 mi (2.10 mi road)
- Every loop's gain equals its loss, as a closed loop must.

**Acceptance:** you imported `out/loops/bear_rocks_18-26mi/candidate_1/route.gpx` into CalTopo on
2026-10-11 and confirmed it follows the trail lines throughout (Red Creek, Stonecoal Run, Breathed Mountain,
Blackbird Knob Trail, back to Bear Rocks). Note that CalTopo's trail layer is itself OSM-derived; the
independent geometry check remains the USFS comparison from M1.

**Known limits / open**
- Waypoint loops can cross themselves at a junction (edges never repeat, nodes may). Not seen in the
  results so far; say if you'd rather forbid it.
- Elevation enters scoring only in M5 (per-day gain cap after splitting).

## M5 — Day splitting (done 2026-10-12)

**Done**
- `generate ... --nights 2 --daily 6-11 --max-gain-day 2500`: every scored loop is split into nights+1 days and
  the day plan's cost joins the ranking (roadmap objective: elevation over cap applied after the split).
- `split.py`: dynamic programming over candidate camp points every ~0.1 mi along the route profile. Per-day
  cost = miles outside the daily range ×10 + thousands of ft over the gain cap ×5 + miles away from an equal
  split ×0.5 (weights in `scoring.Weights`). Day gain/loss come from running totals of the same hysteresis
  rule, so the days add up to the route exactly. If nothing fits, the least-bad split is returned and each
  violated constraint is named, plus a note when the total can't fit the day range at all.
- Camps are points on the route line, labeled `camp_location: unverified`, with the OSM way they're on.
  OSM `tourism=camp_site|camp_pitch` features within 1,640 ft (500 m) are listed with their source; otherwise
  "no OSM camp site within 1,640 ft". Nothing is said about legality or water.
- Outputs: `candidates.md` and each `candidate_<i>/summary.md` get a Days section; `route.gpx` gets a
  waypoint per camp. Per-day GPX tracks come in M6.
- OSM data refreshed 2026-10-12 so the raw cache includes camp sites (76 in the bbox, 1 named). The graph
  was unchanged by the refresh.

**Results, the roadmap's target request** (`--trailhead bear_rocks --nights 2 --total 18-26 --daily 6-11
--max-gain-day 2500 --type loop`, 11 s):
1. 19.02 mi, +2,023 ft: days 6.34 / 6.34 / 6.34 mi, +784 / +331 / +908 ft.
2. 22.16 mi, +2,984 ft: days 7.39 / 7.39 / 7.39 mi, +413 / +1,403 / +1,168 ft; camps near 11 and 6 OSM camp
   sites (Red Creek, Big Stonecoal).
3. 18.33 mi, +2,051 ft: days 6.06 / 6.15 / 6.12 mi, +474 / +800 / +777 ft.
All three plans satisfy every constraint. An impossible request (1 night, 6–8 mi days) returns the shortest
loops with "can't fit 2 days of 6.0–8.0 mi: it is 18.33 mi ..." and each over-limit day named.

**Ideas not built (say if you want them)**
- Prefer camps near known OSM camp sites (a soft bonus). Right now camps are placed purely for mileage.
- A per-day gain *minimum* or "big day first" preference.

## M5b — Customizable camps, camp sites and water along the route (done 2026-10-12, your request)

**Done**
- `--camp <spec>` (repeatable) pins camps: miles in (`6.5`), `lat,lon` (snapped to the route within 200 m),
  or a camp site id (`osm:node/402289780`). Pinned camps stay put; the planner places the rest. A day may not
  pass over a pin. A pin that a loop doesn't pass near is reported ("Pinned camp ... is 1.2 mi from this
  route") and costs that loop 100 penalty points, so loops that pass the pin win.
- `--camps-at-sites`: designated-site mode. Camps only at known OSM camp sites within 200 m of the route.
  If there aren't enough, it says so and falls back to mileage placement with `days ok = NO`.
- Camp sites and water along each route (`features.py`): OSM camp sites/pitches, springs, drinking-water taps
  and water bodies within 492 ft (150 m), USFS campgrounds within 500 m, and every stream/river crossing,
  each with mile marker, day, distance off route, and source. Each camp lists its nearest water feature.
  Every water mention carries: "Whether water is actually there, flowing, or drinkable is unknown."
- OSM refreshed 2026-10-12 with the new feature queries. In this bbox OSM has 52 streams/rivers (30 named),
  35 ponds/lakes, 76 camp sites, and **no springs or drinking-water taps tagged**.

**Results (Bear Rocks, 2 nights, 18–26 mi, 6–11 mi/day, 2,500 ft/day)**
- Default: candidate 1's mileage camps sit 0.8 and 1.6 mi from the nearest stream crossing, while the loop
  passes ~20 known sites along Stonecoal Run (miles 7.4–9.4) with three crossings.
- `--camps-at-sites`: 22.97 mi loop, days 7.66 / 7.66 / 7.66 mi, camps at osm:node/12284468382 (Rocky Point
  Trail, 5 sites nearby) and osm:node/12714841235 (Big Stonecoal Trail, 7 sites nearby, stream crossing 201 ft).
- `--camp osm:node/402289780`: the ranking shifts to loops passing that site; days 7.67 / 7.69 / 7.59 mi.

**Phase 1 scope change:** the roadmap excluded water data. At your request it's in, as sourced map features
with an explicit unknown-presence warning, never as a claim that water exists.

**Not built (ideas)**
- A soft preference for camps near known sites or water, instead of pins/sites-only.
- USGS NHD hydrography as a second water source: it has springs/seeps and flowlines OSM lacks here.
- Editing camps in the field is the Phase 2 app; the engine side (pins) is ready for it.

## M6 — Outputs (done 2026-10-13; CalTopo import verified, Garmin Connect not yet tried)

**Done** (per candidate, in `out/loops/<trailhead>_<range>mi/candidate_<i>/`)
- `route.gpx`: one track per day ("Day 1: Start to Camp 1", ...) plus waypoints: Start, End, each Camp, and a
  "Jct n: <next trail>" waypoint at every trail-name change (29 waypoints on the Bear Rocks loop). Track and
  waypoint points carry DEM elevations (meters, interpolated from the route profile) so devices can show a
  profile. Day tracks share their boundary point; every OSM vertex is kept.
- `day_<n>.gpx`: one file per day with one track and that day's waypoints, for importing a single day as a course.
- `route.geojson`: one LineString per day (length, gain, loss) plus Point features for the waypoints.
- `map.html`: each day in its own color, S/E and camp badges, junction layer (off by default), OSM/USFS camp
  sites and water features as dots with "status unknown" / "presence unknown" tooltips, USGS base maps, legend
  with attribution and retrieval date.
- `summary.md`: totals and per-day miles/gain/loss, segments in order with OSM ways, road miles, camps with
  nearest water, features along the route with the water warning, data sources with retrieval dates, a
  "Known gaps" section ("not checked by this tool: water, campsites, permits, closures, trail conditions,
  trailhead access"), and a Files list.
- Reference GPX files (`write_trail_gpx`) deliberately stay elevation-free so CalTopo computes its own profile.
- `route.gpx`, `day_1.gpx`, and a reference GPX validate against the GPX 1.1 XSD
  (`xmllint --noout --schema gpx.xsd <file>`; xmllint is a macOS system tool, the XSD is from topografix.com).

**Acceptance:** you imported `candidate_1/route.gpx` into CalTopo on 2026-10-13 and exported the map back
(`candidate_1/test.gpx`, creator CALTOPO). The export holds our three day tracks by name (7.67 / 7.67 / 7.66 mi),
all 1,307 track points (none missing or moved), all 29 waypoints with names, and our elevations (median 1.7 ft,
max 3.3 ft rounding difference). Garmin Connect import hasn't been tried; if it only takes one track per file,
`day_<n>.gpx` exists for that.

**Not built**
- An elevation profile chart (per-edge profiles are stored for it; `profiles.json`).

## M6 follow-up — satellite mode and campsite evidence (2026-10-13, your request)

- `--basemap topo|hybrid|satellite` on `generate`; every map also has all three USGS base layers in its
  layer box (public domain; imagery is ~1 m, native to zoom 16).
- Clicking a camp site or water dot now shows evidence: all OSM tags, last edit date and version, and links to
  that exact spot in Google satellite view, on openstreetmap.org, and its edit history. The summary's feature
  table has "OSM last edit" and "tags" columns and a how-to-check note.
- The Overpass query now uses `out meta geom` (edit timestamp/version); OSM refreshed 2026-10-13.
- The site you flagged, osm:node/12830535560 at mile 21.3 on the ridge: mapped 2025-05-12, one edit,
  `description=no water`. In the bbox: 76 camp sites; 54 `backcountry=yes`, 30 `informal=yes`, 11 with a
  `survey:date`, 49 edited only once.

## M7 — Constraints (done 2026-10-13)

**Done**
- `--must-visit <spot>` (repeatable): a trailhead id, OSM node id, `lat,lon` (snapped within 200 m), or a trail
  name. A loop qualifies if it passes the node (or uses an edge of the named trail). A node off the loop is
  reached by an out-and-back detour from the loop's nearest point, at most 1 mi one way, counted as repeated
  miles (`Candidate.detour_keys`). Unreachable spots are named in the output.
- `--avoid <name or way id>` (repeatable): those edges are removed before the search (`generate` and `route`).
  Whole-name, case-insensitive; an unknown name is an error.
- `--direction cw|ccw`: loops are walked in that orientation (shoelace sign of the walked line; the whole walk is
  reversed when needed). Figure-8 loops have no clear orientation; none have appeared so far.
- Re-running into the same output folder writes `diff.md`: request changes, then per candidate "unchanged" /
  "changed (N% of edges shared, trails added/dropped, camps moved)" / "new", and previous candidates that are gone.
  `candidates.json` (current) and `candidates.previous.json` back it.
- When nothing fits, the output now says why and what to try (e.g. the start became a dead-end spur after
  `--avoid`, so only lollipops are possible: `--type any`).

**Real examples (Bear Rocks, 2 nights, 18–26 mi, 6–11 mi/day, 2,500 ft/day)**
- `--must-visit "Rocky Point Trail" --avoid "Dobbin Grade Trail" --direction cw`: 3 clockwise loops in 5 s, all on
  Rocky Point Trail, none on Dobbin Grade (83 of 229 loops qualified).
- Adding `--avoid "Raven Ridge Trail"` leaves the trailhead on a spur: 0 loops, with the hint; `--type any` then
  gives 3 lollipops that start with 6.5 mi on Dolly Sods Road (reported as road miles). `diff.md` lists the old
  three as gone and the new three as new.

## M8 — Second region: Pemigewasset Wilderness, NH (built 2026-10-13; awaiting your CalTopo check)

**Done**
- `regions/pemi.yaml`: bbox 44.00–44.26 N, −71.72 to −71.38 W, EPSG:32619 (UTM 19N), USFS cross-check on,
  10 trailheads by graph node from USFS recreation sites (Lincoln Woods, Zealand, Gale River, Garfield, Hancock,
  North Twin, Ethan Pond, Sawyer River, Signal Ridge, Hale Brook). All `verified: false`.
- Data: 3,780 OSM elements (5x Dolly Sods); 2,932 nodes, 3,049 edges, 280 components; C0 = 383 mi (Bondcliff,
  Franconia Brook, Ethan Pond, Nancy Pond, ...). bbox contains the OSM wilderness relation with 1–4.6 mi margins.
  DEM: two 1/3" tiles (n44w072, n45w072), 4595x3327 cells.
- USFS: 80 ground trails, 194.7 mi in bbox, **98.5% within 100 ft**, 4 gaps totaling 0.93 mi (Ethan Pond 787 ft,
  East Side 951 ft, Lincoln Brook 328 ft, Gale River 2,854 ft). 47 winter-only (snowmobile/XC) trails listed separately.
- `generate --trailhead lincoln_woods --nights 2 --total 24-32 --daily 7-12 --max-gain-day 3500 --type loop`, 7 s:
  1. 30.15 mi, +5,230 ft: Lincoln Woods > Franconia Brook > Twin Brook > Garfield Ridge > Twinway > Zeacliff >
     Ethan Pond > Thoreau Falls; days 10.0 / 10.0 / 10.1 mi.
  2. 29.32 mi, +4,848 ft: Lincoln Woods > East Side > Wilderness Trail > Shoal Pond > Ethan Pond > Zeacliff > Twinway >
     Bondcliff; days 9.8 / 9.8 / 9.8 mi.
  Only 32 loops fit the range from Lincoln Woods, so 2 candidates clear the 50% overlap bar.

**What the second region exposed (fixed)**
- Overpass returned HTTP 504 on the bigger query and the tool showed a raw traceback. Now: one polite retry after
  30 s, then a clear message (`ingest.FetchError`).
- The USFS report mixed snowmobile/ski trails (`trail_type=SNOW`) into hiking coverage, which read as 90% with
  30 gaps. They're now reported separately; hiking coverage is scored on TERRA trails only.
- Nothing in the routing, splitting, elevation, or output code needed to change. Region-specific knowledge lives
  only in the yaml and the caches.

**Data notes (not fixed; they're the data)**
- OSM names a trail "Thoreau Falls Trail (Bridge Removed ...)"; the summary shows the name as is. This tool doesn't
  interpret such notes.
- Only 1 of 24 USFS trailheads has an OSM `highway=trailhead` tag in this area, so the yaml entries use the nearest
  graph node to the USFS site (23–204 ft away).

**Acceptance (yours):** import `out/loops/lincoln_woods_24-32mi/candidate_1/route.gpx` into CalTopo and check it
follows the trails. That completes Phase 1.

## Phase 2 piece 1 — API over the engine (done 2026-10-14)

Spec: `docs/superpowers/specs/2026-10-13-phase2-api-and-web-app-design.md`; plan:
`docs/superpowers/plans/2026-10-13-phase2-api.md`. Built on branch `phase2-api`.

**Done**
- `planning.py`: `GenerateRequest` (validates settings, names the bad field) and `plan_trip` (the generate
  workflow). The CLI `generate` command and the API call the same code.
- `serialize.py`: `Run` / `Candidate` JSON shapes and GPX built from a stored run's pieces and waypoints;
  `write_route` uses the same builders, and a test proves an API download equals the CLI's `route.gpx` byte for byte.
- `src/backcountry/api/`: FastAPI app. `GET /api/regions`, `/regions/{id}/trailheads` (yaml entries, with
  `in_graph: false` when a node is gone, plus data-derived candidates), `/regions/{id}/trails` (GeoJSON),
  `/regions/{id}/features?bbox=`, `POST /regions/{id}/generate` (returns a saved `Run` with `data_sources`,
  `known_gaps`, and a `diff` against the previous run for the same trailhead), `GET /runs/{id}`,
  `/runs/{id}/candidates/{n}.gpx[?day=k]`, `/runs/{id}/candidates/{n}.geojson`. Every error is JSON
  `{"error": ...}`: 400 (with `field`) for bad settings and malformed requests, 404 for unknown regions/runs/
  candidates, 500 for engine failures (traceback in the server log). Graph built once per process, under a
  lock. Runs under `data/runs/` (atomic writes, `index.json` for lookups; unreadable files are skipped).
- `backcountry serve [--host 0.0.0.0] [--port 8000]` (uvicorn); serves `web/dist` at `/` once it exists.
- Live check: Bear Rocks 2-night request through the API in 13.5 s, three valid plans, GPX download with
  `application/gpx+xml` and a filename.

**Dependencies added:** fastapi, uvicorn (runtime); httpx2 (dev, for Starlette's TestClient).

**Reviews:** a checkpoint review (Tasks 1–3) and a final whole-branch review by fresh reviewer subagents, both
"approve with fixes"; all six Important findings fixed with tests (NotFound-only 404s, graph build lock, CLI record
format kept, strict JSON validation, raw_dir isolation, JSON error contract for 400/500, resilient run store).
Deferred minors: GeoJSON download duplicates export's feature list and has no Content-Disposition; the
`export`/`serialize` local import; `/trails` recomputed per call and `/features` misses a stream that crosses the
bbox between vertices; `/trailheads` returns null lat/lon for a verified yaml entry whose snap fails; test
fixtures use the default `web/dist` path; CLI `--must-visit` error lacks the `--field:` prefix.

**Deviations from the spec/plan (recorded in the ledger)**
- The API lives in `src/backcountry/api/` (a subpackage) instead of a separate `api/` folder: one install.
- `plan_trip(..., dem=)` lets the API pass the store's DEM.

## Phase 2 piece 2 — Web app (built 2026-10-14; awaiting your phone check)

Spec: `docs/superpowers/specs/2026-10-13-phase2-api-and-web-app-design.md`; plan:
`docs/superpowers/plans/2026-10-14-phase2-web-app.md`. Built on branch `phase2-web`. Lives in `web/`
(Vite + TypeScript + MapLibre, no framework); `backcountry serve` serves the built `web/dist`.

**Done**
- One page, three states in a bottom sheet (side panel on wide screens): **Plan** (region, trailhead
  list from `/trailheads` with data-derived entries marked "(from the data, unverified)" and unreachable ones
  disabled, the same settings as the CLI, Generate), **Compare** (one card per candidate with miles, gain,
  road and repeated miles, the trail names, search notes, "widened"/"truncated" sentences, the diff
  against the previous run), **Trip** (days table, camps with "pinned by you / at a known campsite /
  placed for mileage" and "Location unverified", nearest water "(presence unknown)", elevation profile
  SVG with camp lines and mile/feet axes or "Elevation unknown" when there is no DEM, campsites and water
  table with the water warning, GPX whole-trip and per-day plus GeoJSON downloads, Re-plan, a disabled
  "Save for offline (coming)" button, data sources, Known gaps last).
- Map: USGS Topo / Imagery+Topo / Imagery base maps (switcher top-left, attribution under it), trail lines,
  yaml trailheads as TH badges and data-derived starts as grey dots (tap either to pick; tap anywhere on a
  trail picks that point and the status line names the trail so it can be typed under must-visit/avoid), candidate lines in
  distinct colors (tap to select), the opened trip colored by day with S/E and C1.. badges, feature dots
  whose popups show the OSM tags, last edit date, satellite view and OpenStreetMap links, and the
  "existence/presence unknown" line; a "Show trail junctions" toggle (off by default). No raw OSM ids in
  any text.
- Errors are shown verbatim with the field named; a failed or timed-out (2 min) search keeps the previous
  run on screen. Region, form and base map persist in localStorage. The sheet taps through
  collapsed/half/full and follows a vertical drag.
- Tests: Vitest 33 (11 files), Playwright 2 (builds the app, runs the API on the synthetic grid via
  `scripts/test_api_server.py`, plans a 1-night loop, opens candidate 2, downloads its GPX and checks it
  holds a track; refuses a bad range with the field named), pytest 286 passed / 1 skipped.
- Found by the end-to-end test and fixed: typing into a field and then tapping Generate lost the tap,
  because the panel re-rendered on blur. Form edits now go through an `editForm` action that records the
  form without re-rendering.
- Final review (fresh reviewer subagent): "with fixes". Fixed: MapLibre layer click handlers were registered
  on every `setTrip`/`setCandidates` and MapLibre keeps them keyed by layer id, so compare → open → back →
  open another candidate → tap a dot opened two popups, one for the wrong candidate's feature (reproduced on
  real data: 2 popups → 1); attribution was under the bottom sheet on phones and the base-map switcher under
  the docked panel on laptops (both now map controls at top-left; the map sits beside the panel on wide
  screens); Pemigewasset's 522 data-derived starts were one DOM marker each (now a circle layer); fields
  under 16px made iOS Safari zoom; a saved trailhead that has since left the network was sent to the API
  (now refused with the reason); the compare heading showed a bare node id for a data-derived start (now
  its name, or "Map point lat,lon"); a new view opened scrolled wherever the previous one was. Vitest 38,
  Playwright 6.

**Not done / deferred**
- Reviewer minors left as they are: a wrong-shaped (not just invalid) persisted form blanks the panel;
  the junction checkbox unticks on a sheet tap while the dots stay; a region switch during a search can
  land the old region's run; a 2xx non-JSON reply shows "Nothing generated yet" with no error; regions with
  no cached data are selectable (the API's 404 text shows); fitBounds ignores the phone sheet and the map
  isn't re-fitted to the results; mouse drags that end off the 6 px handle do nothing; "version null" in a
  popup when OSM has no version; the pre-fit map centre is Dolly Sods even when the saved region is Pemi;
  `app.test.ts` tests `sheet.ts`. Spec item not built: tapping a trail doesn't add it to must-visit (the
  status line names it instead).
- Your phone check over Wi-Fi (`npm run build`, `uv run backcountry serve --host 0.0.0.0`) is the manual
  acceptance; I only checked a phone-sized headless browser.
- "Save for offline" is a disabled button (piece 3). No accounts, no hosting (piece 5).
- Piece 1's deferred minors still stand (see above).

## Phase 2 piece 3 — Offline trips (built 2026-10-15; awaiting your phone check)

Spec: `docs/superpowers/specs/2026-10-14-phase2-offline-design.md`; plan:
`docs/superpowers/plans/2026-10-14-phase2-offline.md`. Built on branch `phase2-offline`. The server and CLI are unchanged.

**Done**
- Service worker (`web/sw/sw.js`, built into `dist/sw.js` with the app's file list): the app opens with no signal;
  USGS tiles come from saved-trip caches first; `/api` is never cached. A new version shows "A new version of the
  app is ready. Reload" and never reloads on its own.
- **Save for offline** on a trip: shows the estimate first ("about 1376 map tiles, 28 MB" for the 19 mi Bear Rocks
  loop), then downloads the trip box plus 0.5 mi at zoom 12–16 for USGS Topo and Imagery+Topo (4 at a time, one
  retry), the GPX files exactly as the server built them, and trail lines near the route. Progress and Cancel while
  saving. A save that loses tiles or hits the storage limit is kept and marked **incomplete** with the reason
  ("Storage full: saved 410 of 760 tiles…", "Map tiles not saved: z16: 38 missing."). The app asks the browser to
  keep the data and says on the card when it didn't agree.
- **Saved trips** view (from the plan panel, or automatically when the server can't be reached): size, date,
  complete/incomplete, open, delete (record and tiles). Interrupted saves are cleaned up at the next start; a trip
  whose map the browser cleared says so when opened.
- **Show my location**: blue dot with an accuracy circle and a line like "mile 7.2 of 19.0 · Day 2 · 2.1 mi and
  +540 ft to Camp 2 · 110 ft off route · ±15 ft", a "you" marker on the elevation profile; "Off route: 0.4 mi from
  the nearest point on the route" past ~0.25 mi; "(the route passes here twice)" on a loop's start/end or a stem,
  using your last position to choose; "position rough" past 300 ft accuracy. Needs https (see README: Tailscale).
- **Moving camps** on a saved trip: drag a camp marker along the route, or **Camp here** at your GPS position. Days,
  gain/loss, violations ("Constraint not met: …"), the day colors and the profile are recomputed on the phone with
  the engine's rules; a camp dropped off the route or past its neighbour is refused with the reason. Moves are stored
  with the trip (Reset camps restores the engine's plan). Saved GPX files keep the original camps, and say so.
- Engine parity: `tests/resplit_fixture.py` writes `web/src/fixtures/resplit-parity.json` from the real
  `split_route`; Vitest checks the phone reproduces it, and `tests/test_resplit_fixture.py` fails if the file goes
  stale (regenerate with `uv run python tests/resplit_fixture.py`).
- Real-data check (headless phone-sized browser, production build, real USGS tiles): Bear Rocks 19 mi loop saved
  complete in 84 s, 30 MB; reopened in airplane mode with the topo map, route, days and camps. The spec's ~15–20 MB
  guess was measured on a tighter box; the agreed 0.5 mi margin roughly doubles it.
- Tests: Vitest 89 (20 files), Playwright 7 (new: save → offline reload → saved tiles served from the cache → GPS
  line → Camp here → move survives a reload → delete), pytest 287 passed / 1 skipped.

**Found while building and fixed**
- The service worker filled its placeholders in a comment instead of the code (my plan's template); caught by a new
  test against the real template.
- The app couldn't start offline: servers send `Vary: Origin`, so cached scripts never matched; lookups now ignore
  Vary (found by the offline end-to-end test).
- A camp move could be lost if the app closed right after it (the screen updated before the phone stored it); it is
  now stored first (found by the end-to-end test failing 2 runs in 6).

**Final review** (fresh reviewer subagent): "with fixes", 0 Critical, 7 Important — all fixed with tests: a save
finishing after you opened another trip no longer marks that trip saved (it could write the wrong camps into the
record); incomplete or cleared trips offer **Save again** (keeps moved camps, fetches fresh tiles); the "map not saved
here" note is judged from the saved tiles and says when satellite (never saved) is selected; camps you didn't move
keep the engine's record instead of all saying "moved by you"; GPS fixes and save progress update in place (Cancel and
Back taps no longer get swallowed mid-save); with saved trips on the phone, the app waits at most 5 s for the server
at start. Tests after: Vitest 98, Playwright 8, pytest 287 passed / 1 skipped.
Deferred minors: tile lookups open every trip cache per request; no backoff on 429/5xx; the worker's version ignores
index.html/manifest-only changes; the saved list loads whole records; no GeoJSON for saved trips; camp labels in the
profile aren't escaped (engine strings); losing signal mid-session doesn't flip to offline; opening a saved trip
replaces region trails until reload; "0 / 0" first progress line and no thousands separator in the estimate; a tiny
accidental drag moves a camp; tsconfig reformatting.

**Known limits**
- On a tall phone screen the first view of a saved trip shows land above and below the saved area, so the app
  notes "Part of this view is outside the saved map area" until you zoom in. That note is true.
- iOS can still clear saved trips when the browser doesn't grant persistent storage; the card says when that's the
  case. Installing to the home screen makes a grant more likely.
- For a moved camp, "known campsites nearby" only counts sites already listed along the route (within ~490 ft of
  it); the phone doesn't store the region's full campsite list. The trip view says "listed along the route".
- Position updates only while the app is open and the screen is on (browser limit).

**Not done (later pieces)**: background track recording, re-planning offline, saving whole regions, rebuilding GPX
on the phone, the native app (piece 5).

### Your phone check, round 1 (2026-10-15)

- **Fixed: the whole-trip GPX showed only day 1 in Garmin Connect.** The file had one track per day, and Garmin
  Connect imports only a file's first track (CalTopo shows all tracks, so the earlier CalTopo check didn't catch it).
  The whole-trip GPX is now one continuous track (Bear Rocks: 1 track, 1,225 points, 19.05 mi), with camps and
  junctions as waypoints; the per-day files are unchanged. The CLI's `route.gpx` uses the same builder, so it changed
  too. Trips already saved on the phone keep the old file: delete and save them again.
- **Your frontend feedback, for the UI pass after the backend pieces:** the campsites-and-water table is a long,
  report-style list that feels odd in an app; the app overall looks primitive.


## Phase 2 piece 4 — Chat layer (built 2026-10-21; awaiting your phone check)

Spec: `docs/superpowers/specs/2026-10-20-phase2-chat-design.md`; plan:
`docs/superpowers/plans/2026-10-20-phase2-chat.md`. Built on branch `phase2-chat`. No new dependencies.

**Done**
- `src/backcountry/chat/`: a fact sheet per trip (settings, route, days, camps, water and campsites with
  "presence unknown" / "existence and status unknown", engine notes, known gaps, trail and trailhead names; miles and
  feet; no raw OSM ids; long lists capped); a local model through Ollama using only the standard library
  (`think: false`, `temperature: 0`, an 8,192-token window, the answer forced into a JSON shape, one retry); proposals
  merged into the current settings and validated by the engine's own `GenerateRequest` (misspelled trails get "did you
  mean …?", impossible values get the engine's wording, a no-op says "That wouldn't change any setting."); an honesty
  check that withholds replies with numbers, trail names or claims (safe, water there, open, legal, permitted,
  conditions) the facts don't support.
- `POST /api/chat`: one turn; 503 when Ollama isn't running ("The chat model isn't reachable (Ollama at
  127.0.0.1:11434). Start Ollama, or plan with the form."), 504 after 60 s, 502 for nonsense output. It never runs or
  saves anything.
- Web: a chat box under Compare and Trip. A change shows as a card ("Miles per day: 6-11 mi → 6-9 mi") with **Run**
  (the normal generate, and the form then shows what ran) and **Dismiss**. "Thinking… (local model, can take ~20 s)";
  "Chat needs the server." offline; withheld answers show "(answer withheld: <reason>)".
- `backcountry chat-eval --model ollama:<m> [--model …]`: 32 cases (21 changes or unclear requests, 11 questions)
  against a Bear Rocks 2-night run planned from the cached data; results in `evals/results/` (git-ignored).
- Settings: `.env.example` (committed, no values); `.env` is git-ignored.

**Local model comparison** (2026-10-21, M1 Pro 16 GB, final instructions and honesty check):

| model | passed | errors | withheld | mean s |
|---|---|---|---|---|
| **qwen3:14b** (default) | **28/32** | 0 | 0 | 5.4 |
| gemma4:12b | 25/32 | 0 | 1 | 4.0 |
| qwen3.5:9b | 22/32 | 2 | 2 | 4.0 |
| qwen2.5:7b-instruct | 18/32 | 0 | 1 | 3.4 |
| llama3.2 | 16/32 | 0 | 2 | 2.0 |
| llama3 | 14/32 | 0 | 0 | 2.8 |
| gpt-oss:20b | 5/32 | 27 timeouts | 0 | 57.8 |

- qwen3:14b and gemma4:12b were scored on Ollama 0.40.7; the others on 0.23.2 (upgraded during this piece).
  gemma4:12b didn't load at all on 0.23.2. gpt-oss:20b is too big for 16 GB alongside everything else.
- Chosen default: **qwen3:14b**, most cases passed and nothing withheld, ~5 s per answer once loaded (the first
  message after a while loads the model, ~10–15 s). gemma4:12b is a close, slightly faster second.
- How the numbers moved: the first qwen3:14b run scored 23/32, mostly from the instructions (it asked "would you like
  me to…?" instead of proposing; it built camp lists wrong) and two cases that didn't fit the eval route; fixed, it
  scored 29. The final review found that the instructions' camp example used the eval route's own miles (the
  expected answers), so the example was rewritten with made-up miles; the honest score is 28.
- Remaining qwen3:14b misses: shortening day 2 or day 3 sometimes gives no proposal; "I want to hike the Breathed
  Mountain Trail" (and its misspelling) gets "not listed" although the name is in its facts.

**Final review** (fresh reviewer subagent): "with fixes". Fixed with tests: the honesty check let unit conversions
("19 km") and positive permit/water/"allowed" claims through, and one "unknown" in a sentence excused the whole
sentence (now per clause); the camp example leaked the eval's answers; chat proposals from an earlier result stayed
runnable after a new run (now marked "From an earlier result; not runnable here", and history is the current
result's only); pins at the current camps showed as a change; a change with no fields said nothing; point
must-visits showed raw ids on the card; the trip view now says chat uses the engine's camps when you moved one. The
eval then found two false withholds from the stricter check ("roads are allowed", "determine if a permit is
required"), also fixed.
Deferred minors: "Which Trail…" at a sentence start is withheld as an unknown name; Run posts to the selected region,
not the run's (same as Re-plan); no client-side timeout on the chat request; history texts aren't length-capped on
the server; `.env` doesn't accept `export KEY=` or inline comments; the 300-name cap is alphabetical; "11.0" vs "11"
camps show a spurious change line.

**Tests**: pytest 332 passed / 1 skipped, Vitest 107, Playwright 9 (new: a chat proposal shows what changes and runs
only when tapped, with a fake model, so no Ollama is needed).

**Not done (later)**: Claude models (one new dependency, `anthropic`, and your key, behind the same `ChatModel`
interface; the fact sheet and messages would then go to Anthropic); planning from scratch by talking; moving camps
from chat; chat offline; history across sessions.

### Your phone check, round 1 (2026-10-21)

- **Fixed: "make the loop 2 days shorter" was refused** with "total must look like 18-26 … got [22.97, 22.97]", and
  "ignore miles per day" with "… got [0, 0]". The chat couldn't express a one-day hike (no nights, no per-day
  range), so the model squeezed it into ranges the engine rejects. Now nights and miles per day can be cleared
  (0 nights also means a day hike, and clears the camps); the instructions explain that a trip lasts nights + 1 days, that total
  should fit the new number of days, that "ignore miles per day" widens the range (there's no "no limit" while a
  trip has nights), and to keep the other end of a range when changing one. A backwards or zero range now says
  "Total miles need a low below the high, both above 0 (e.g. 20-26); got 22.97-22.97." Three new eval cases
  (day hike, 2 days shorter, ignore miles per day): qwen3:14b 28/35 (it still reads "one-night trip" as a day hike
  sometimes; the card shows "Nights: 2 → none" before you run it).
- **Your next idea: a different difficulty per day** ("day 1 short for a late start, days 2–3 hard, day 4 light"):
  built, see "Per-day difficulty" below.
- **Fixed: "make this 1 day shorter" on a 3-night Pemi trip** was refused with "3 camps for 2 nights": the model
  lowered nights but sent the old trip's camp list. When nights change and the camp list doesn't fit, the camps are
  now dropped and the engine places them; the instructions also say to leave camps out when nights change. New
  eval case `one-day-shorter`.

## Per-day difficulty (built 2026-10-22; awaiting your phone check)

Spec: `docs/superpowers/specs/2026-10-21-per-day-difficulty-design.md`. Plan: `docs/superpowers/plans/2026-10-21-per-day-difficulty.md`.

**Built**
- `difficulty.py`: easy / moderate / hard / strenuous per day and per trip, with short reasons. Effort is
  Shenandoah NP's √(2 × ft climbed × miles); a 15%+ sustained climb (400 m) is tagged "steep", 30%+ raises one
  level (never into strenuous); OSM `sac_scale` / `trail_visibility` tags make a day at least hard. Day-hike and
  backpacking scales. Unknown elevation → "Level unknown".
- Per-day targets (level or miles / climbing / grade) in the request, the day split (scored against each day's
  own targets, a level miss costs 5 per step), the payload (`level`, `rating`, `terrain`, `suggestion`,
  `difficulty_rules`), and the trip-level filter (exact match; closest with a note when none match).
- Closest fit: one suggestion per loop, re-checked by re-splitting ("Allowing day 1 up to 2 mi would fix it.").
- `POST /api/difficulty`: levels for trips saved before this feature; terrain is rebuilt from the trail data
  (tags inside a trail are placed by the route's own line).
- Chat: "day 1 easy, days 2 and 3 hard", "we start late on day 1", "something hard" become proposals; the facts
  carry each day's level and the hardest day; replies that call a day by the wrong level are withheld.
- Web: the day strip under "Set days individually", a trip-level choice, level chips on cards and days, tap a
  day for effort / steep stretch / tagged terrain / "terrain unknown" share, the suggestion under the days.
- Offline: `difficulty.ts` (parity fixture with the engine) re-rates days for camps moved on the phone; saved
  trips without levels are refreshed from the server on an online boot, and show no levels until then.

**Tuned rules (v1) and why**: cutoffs day hike 60 / 150 / 250, backpacking 50 / 140 / 225. The starting values
rated Old Rag (effort 217) strenuous and a 7.4 mi, +890 ft Zion day hard.

**Calibration** (`tests/calibration/`, your GPX files stay in `tests/reference/local/`):
- Old Rag: 9.07 mi, +2,607 ft, effort 217 → **hard** (steep, demanding trail). Matches "hard, not strenuous".
- Zion West Rim (top-down, 1 night at Campsite 6, from OSM, mile 6.94): 6.94 mi +823 ft and 7.8 mi +412 ft,
  both **moderate**. Matches "moderate". (Any camp from mile 6 to 10 gives moderate.)
- Mount Tammany (Red Dot up, Blue Dot down): 3.5 mi, +1,236 ft, effort 93 → **moderate** (steep: a 25% climb).
  Matches "moderate at best". Its 25.1% climb is why a steep climb now raises a level only from 30% (rules v3).
- Peekaboo and Spooky slot canyons (you first called them the Needles): 6.4 mi, +600 ft → **moderate**; you say
  hard. Known data gap: OpenStreetMap has no scramble tags on the slots (only `sac_scale=hiking` on Lower Dry
  Fork), and the app won't guess terrain. The test records it as an expected miss.

**Pemi check** (API, Lincoln Woods, 3 nights, 26-36 mi, day 1 easy, days 2-3 hard, day 4 easy): best loop 28.2 mi:
day 1 3.5 mi +341 ft easy; day 2 10.6 mi +2,081 ft hard (steep); day 3 9.6 mi +2,158 ft hard (steep, demanding
trail, scramble); day 4 4.5 mi +18 ft easy; no misses. Loops 2 and 3 name their misses ("Day 3 came out
strenuous, not hard") with "Setting day 3 to strenuous would fix it."

**Tests**: pytest 400 (417 with real data); web 138 unit + 10 e2e. Chat eval (qwen3:14b) 34/40. The old cases
fail as before this branch (shorter/longer days by camps, Breathed Mountain; "less climbing" is flaky), and the new
"find me something hard" case gets a confirm question instead of a proposal.

**Open / known**
- Your routes for Mount Tammany and the Needles (and whether the Needles was a day hike), and where you camped on
  Zion West Rim.
- Terrain tags are sparse (Dolly Sods 2 of 261 trails), so most details say "terrain unknown".
- On the phone, a moved camp re-rates its days but doesn't re-check that day's own miles / climbing targets.
- The chat only checks "day N is <level>" claims, not claims about the whole trip.

## Any US area by name (built 2026-10-27; awaiting your phone check)

Spec: `docs/superpowers/specs/2026-10-25-any-us-area-design.md`. Plan: `docs/superpowers/plans/2026-10-25-any-us-area.md`.

**Built**
- A local US index (`osm_index.py`, `usdata.py`): the Geofabrik US extract, downloaded by the operator with its
  MD5 checked, filtered by pyosmium into SQLite: every `highway` way, trailheads, parking, camp sites, water,
  protected-area and state boundaries, and named places, peaks and trails for search. `backcountry usdata
  download | build | refresh | status`. A build prints progress lines; from the second build on they include a
  percentage and time left, taken from the previous build's own counts.
- Areas (`areas.py`): a search result, a map box or a point becomes an area. A park opens whole; a place opens the
  park it's in, else the smallest protected area that holds it; areas over 5,000 km² and boxes open as a 24 km
  square. Its trails are cut out of the index into the same raw JSON an Overpass query gives, so the graph,
  trailheads, planning, export and chat run unchanged. Elevation comes from USGS as before.
- API: `GET /api/search`, `POST /api/areas` and `GET /api/areas/{id}/status`, plus a background worker: one area at a
  time, 3 waiting, 6 new an hour, a 40 GB disk budget (old areas no saved trip uses are removed first).
- Data versions: each cut is dated by its extract; runs remember theirs. A saved trip opened online on an area
  with newer data offers an update ("Updating uses about N MB"). "Review changes" follows the same OSM ways on the
  new data (`retrace.py`, never bridging a gap) and lists what changed; only "Accept" replaces the trip.
- Web: a "Where" box in place of the region list (results with type and state, recent areas, "Plan in this map
  area"). A new area shows "Finding trails in …" and nothing about downloads.
- Security: users only send a search result, box or point; the index is read-only; downloads come from fixed
  hosts (Geofabrik, the USGS bucket) and are parsed, never run; search text never reaches SQL unparameterised.
- Engine fix found on the way: a ring trail whose only junction is the start is now offered as a loop.
- After the final review: an area opened before a `refresh` gets the newer data on its next open (or when a saved
  trip there checks for an update); labels come from OSM's `protection_title`, so Lake Mead is a National Recreation
  Area, not a National Park; retrace walks through a junction that went away; the elevation cache is written
  atomically; "Not now" on an update offer is no longer remembered; a park too big to open whole says "Part of …".

**Measured on this laptop (2026-10-27)**
- Download 12.2 GB in 13 min. Build about 7 h 10 min (my estimate was 30–90 min), peak memory 4.4 GB, 26 GB
  of temporary node file (deleted), index 23.3 GB: 61.4 M ways, 213 k points, 53 k areas, 653 k names. Peak disk
  during the build was about 62 GB.
- First open of an area (trails + elevation), then planning:

  | Area | Size | First open | Disk | Two-night plan |
  |---|---|---|---|---|
  | Linville Gorge Wilderness | small | 7 s (0.1 s after) | 20 MB | |
  | Zion National Park | 602 km² | 28 s | 106 MB | 18 s (West Rim Trailhead North) |
  | Needles District (from "Chesler Park") | 508 km² | 39 s | 162 MB | |
  | Yosemite National Park | 3,025 km² | 46 s | 297 MB | 185 s (Bridalveil Creek) |
  | Grand Canyon National Park | 4,866 km² | 4.4 min | 1.4 GB | |

  Almost all of a first open is the elevation download. The area cap is 5,000 km², not the plan's "under a
  minute" (about 3,000): at 3,000 Grand Canyon and Glacier would open as a 24 km square in the middle of the park.
- Search on the real index takes 0.02–0.15 s. "Zion", "Yosemite", "Glacier", "Grand Canyon" and "Mount Rainier" each
  give the national park first. (The first real run found towns named Zion ranked above, and crowding out, the
  park; fixed.)

**Acceptance checks**
1. Zion: "Zion" opens Zion National Park whole, with West Rim and Angels Landing on one trail network, and your
   West Rim GPX rates as in calibration (moderate both days; 6.94 mi +856 ft and 7.8 mi +477 ft on the whole park,
   +823 / +412 ft on the old calibration area). **Not met:** a plan from the West Rim side can't include Angels
   Landing. The data is right (a 0.43 mi spur, 2.4 mi from the Grotto via Walter's Wiggles), but the engine only
   plans loops and lollipops, and no loop passes the spur. Your trip was a one-way shuttle. See the gaps below.
2. Chesler Park: opens the Needles District, with the Chesler Park trails in its graph.
3. Linville Gorge: ready in 7 s the first time, 0.1 s after.
4. Trail lengths match OSM's own geometry (geodesic, within 0.2%). NPS mileage notes are **not built**.
5. Security tests pass (URLs, `../`, shell and SQL text, huge boxes, boxes outside the US, request floods, unlisted
   hosts).
6. Dolly Sods, Pemi, saved and offline trips are unchanged. Tests: pytest 555 + 25 skipped without data, and the
   heavy run (`scripts/heavy-tests`) 574 passed, 6 skipped; web 168 unit and 11 end-to-end. Chat eval
   (qwen3:14b) 36/41, the same five misses as before this piece (shorter/longer days, Breathed Mountain, "less climbing").

**Known gaps and next steps**
- **Out-and-back and one-way (shuttle) trips.** This is why Angels Landing and your top-down West Rim trip can't
  be planned. I suggest it as the next piece, before park rules and permits.
- **Planning in dense trail networks is slow:** Yosemite from Bridalveil Creek took 185 s. From the Grotto in Zion
  Canyon the search hit its 90 s limit and found no loop that includes Angels Landing. The time comes from the
  number of waypoint pairs in reach, not the area size.
- The index build takes about 7 hours. A monthly refresh means leaving the laptop plugged in overnight.
- Search: two different areas can look the same ("Mill Creek · Protected Area · Massachusetts" twice), and
  "Lake Mead" lists Spring Meadow Lake State Park before Lake Mead National Recreation Area.
- A saved trip from before this piece (no recorded route) is offered newer data, but the review then says it
  can't be followed; plan it again instead.
- NPS published mileages aren't compared yet (acceptance check 4's second half).
- Deferred: park rules, permits and closures (next after trip shapes); trip temperatures and gear.

## Destinations, trip shapes and speed (built 2026-10-27; awaiting your phone check)

Spec: `docs/superpowers/specs/2026-10-27-trip-shapes-and-speed-design.md`. Plan:
`docs/superpowers/plans/2026-10-27-trip-shapes-and-speed.md`. Built on the any-area branch (PR #8).

**Built**
- **Speed.** The search only looks at junctions a trip can reach (half the longest trip), every leg's shortest-path
  search stops at the length left, and only the best 40 loops (plus a varied few) get day plans, which was most of
  the time. The first trips show after about 8 s while the search goes on (plans run as jobs the phone polls), and
  the search stops by 60 s. Elevation is read only in the ~5 km cells trails pass through, near the area's
  outline, six at a time, and stored about a third smaller. A new area shows its trails as soon as they're cut,
  then "Adding elevation…" (Plan waits for it). `backcountry areas prepare-popular` prepares national parks, then
  monuments and recreation areas, then the wilderness areas with the most trail miles, in their own 8 GB share.
- **Destinations.** Searching a place makes it where every trip goes: the start list shows only starts that reach
  it within the miles, nearest first; out-and-backs turn there; loops and longer out-and-backs take it as a side
  trip ("Side trip to Angels Landing, 0.9 mi round trip."). A summit past the mapped trail gets a note with the
  distance; an unreachable place says so; when nothing fits the miles the shortest out and back to it is offered
  with its real length.
- **Trip shapes.** Out and back, one way (up to five suggested finishes with miles, gain, loss and the straight
  line; Google Maps and Apple Maps buttons for the shuttle drive, which is "unknown" in the app and the GPX), a
  Day hike switch, and Start/Finish waypoints when the ends differ. Saved trips of every shape follow newer data.
- **Search names.** "Zion" lists "Zion (park and nearby wilderness)" first and opens both; "Zion National Park" and
  "Zion NP" open the park alone.

**Measured** (this laptop, `scripts/measure-speed --fresh`, before → after)

| | Open (trails + elevation) | Disk | Plan (2 nights, 18–26 mi) |
|---|---|---|---|
| Zion, from the Grotto | 44.4 s → 18.0 s (elevation 43.2 → 17.3) | 106 → 55 MB | 90 s, hit the limit, 0 trips → 11.3 s, 1 trip |
| Yosemite, from Bridalveil Creek | 51.9 s → 42.2 s (48.7 → 39.7) | 297 → 167 MB | 176.6 s → 20.7 s, 3 trips |
| Grand Canyon | 286.4 s → 78.3 s (280.4 → 74.0) | 1,417 → 308 MB | |

Trails are on screen after the cut: 0.7–4 s. Grand Canyon's elevation is still over a minute on a first open, so
it counts on being prepared ahead (spec). The prepare-ahead run hasn't been done on the real index yet.

**Acceptance checks** (`tests/test_real_areas.py`, local data)
1. Speed: the table above. First trips at about 8 s (by design; not timed separately).
2. Angels Landing as a day hike from the Grotto: an out-and-back of 5.73 mi, +1,654 ft (1.7 s); the summit node
   is 6 m from the trail, so no note. As 2 nights: an out-and-back of 19.16 mi up the West Rim with "Side trip to
   Angels Landing, 0.9 mi round trip." (13.4 s).
3. Chesler Park: Elephant Hill Trail Trailhead is offered (3.7 mi by trail); a 13.54 mi loop through it is planned.
4. West Rim one way: from Lava Point the suggested finishes are West Rim Trailhead South (14.8 mi), Right Fork,
   Grotto Trailhead (15.5 mi), Weeping Rock and Court of the Patriarchs, each with gain and loss. Planned between
   the starts nearest your track's ends (West Rim Trailhead North; the Grotto's south trailhead), one offered trip
   is yours: 14.71 mi against your 14.57 mi track, every track point within 100 m (the others take Telephone
   Canyon). Your track starts and ends about 900 m from the Lava Point and Grotto trailheads the spec named.
5. "Zion" → Zion National Park + Zion Wilderness; "Zion National Park" and "Zion NP" → the park alone.
6. Tests: pytest 659 passed, 30 skipped; `scripts/heavy-tests` 683 passed, 6 skipped; real-area checks 9 passed,
   1 skipped; web 195 unit, 12 end-to-end. Chat eval not re-run (the chat's prompt and parsing didn't change).

**Review fixes** (a fresh reviewer read the whole branch; each fix has a test that failed first)
- One-way and out-and-back trips ignore Direction (it walked one-way trips backwards); detours keep the finish.
- A destination cut off by avoided trails says it can't be reached; the fallback respects avoid.
- No hidden must-visit wording (raw ids, CLI flags) on destination trips.
- A plan that fails after its first trips showed goes back to the plan with the error.
- A group of areas must touch, with a capped box (a crafted request could have cut half the country).
- An updated one-way trip keeps its finish's name; the phone cancels plans it gave up on (freeing the slot);
  a cell with no USGS tile is left empty instead of failing the whole area.

**Known gaps and next steps**
- Run `caffeinate -i uv run backcountry areas prepare-popular` overnight; it hasn't been run on the real index.
- Grand Canyon-size parks take over a minute on a first open (USGS download), so prepared-ahead matters for them.
- One-way trips can show several close variants (they may share up to 90% of their trail).
- The destination flow is covered by unit tests and the real-data checks, not by a browser test (the test server
  has no US index).
- Next piece: park rules, permits and closures. OSM already tags some (`access=permit` on the Angels Landing trail).


## Speed and accuracy, and the end-to-end review (built 2026-10-27; branch `speed-accuracy`, on top of trip shapes)

You asked for speed *and* accuracy, elevation on the whole trail, and a full review of the app with the mistakes
fixed. The principle that settles the first two: do once per area what doesn't depend on the request, and index
it; do per request only what depends on the request; prune only losslessly; time-box only as a last resort, and
say so. Both of my earlier accuracy trade-offs were request-time waste in disguise.

**Speed and accuracy (nothing traded)**
- Features (campsites, water, streams) are indexed once per loaded area; a route's features are a lookup. Route
  sampling is one numpy call. Evaluating all 387 Yosemite candidates now costs less than the capped 40 did.
- The 40-candidate cap, `MAX_STEMS`, `MAX_OUT_AND_BACKS` and `MAX_ONE_WAY_VIAS` are gone. Every trip found gets
  its days planned, best first; every junction in reach is tried as a stem (spread out first); only the clock
  can stop any of it, and then the result says so. Cheap trip families are enumerated before the slow lollipop
  search and each family is planned as soon as it's found, so a time-out never loses what was found.
- Elevation is fetched along every trail in the cut, wherever it runs; only roads are limited to near the park.
  Prepared parks top up on their next preparation. Elevation stays on disk: a loaded area reads the blocks a
  route touches (Grand Canyon: 2.9 GB in memory before, at most 256 MB now; same values).
- The search's own Dijkstra (adjacency list built once, paths rebuilt on demand): 4× the work per second.

| | Open (trails + elevation) | Disk | Plan, 2 nights 18–26 mi |
|---|---|---|---|
| Zion, from the Grotto | 17.4 s | 58 MB | 33.6 s, complete (every lollipop stem tried; the only trip in range is an out-and-back) |
| Yosemite, from Bridalveil Creek | 50.2 s | 189 MB | 9.8 s, all 387 candidates day-planned (was 20.7 s for 40) |
| Grand Canyon | 95.5 s | 358 MB | |

Trails are on screen 1–4 s after an area is opened; the first trips show after about 8 s.

**The review** (three fresh reviewers: engine, server and data, phone app; all three said "with fixes"). Fixed,
each with a test that failed first:
- Engine: one-way trails are respected (a loop walked against OpenStreetMap's `oneway` tag is turned round;
  any trip still against it says so, quoting the tag); GPX titles and Start/Finish waypoints name the
  trailhead, never a node id; the "nothing reaches X" fallback is one shortest path; a search that ran out of
  time says so; a route too short to split is split evenly instead of failing as a "camps" error; stale
  docstrings; the CLI's titles follow the trip shape.
- Server: memory (elevation on disk, a byte-bounded area cache, per-area build locks); plan jobs stop when
  cancelled and the cap counts live work, shared with the old generate and the saved-trip update; a generic 500
  with an error id; eviction spares areas in use; a new area is refused when the disk is within 3 GB of full and
  older cuts/elevation are pruned first; temporary files carry the pid; 1 MB body limit; the chat answers two at
  a time with capped history; "Review changes" runs are kept only if accepted; run ids validated; trails
  encoded once and gzipped; feature lists, trailheads, state outlines and region summaries built once;
  `serve` logs and prints a startup summary; tiny parks aren't prepared ahead.
- Phone: polls retried on a weak signal and plans cancelled when given up on; re-plan keeps the area and the
  destination; the final result never overwrites later edits; stale area opens ignored; a recent area clears
  the destination; one-way finishes load on boot; dragging the sheet no longer redraws the panel; a cancelled
  re-save keeps the tiles already saved; a Wi-Fi sign-in page counts as unreachable; boot has a status, a
  timeout and Try again; search errors stay in the results box; a nudged camp marker snaps back; no node ids.

**Acceptance (real data):** Angels Landing day hike 5.73 mi, +1,654 ft (2 s); 2 nights from the Grotto: an
out-and-back of 19.16 mi with "Side trip to Angels Landing, 0.9 mi round trip." (33 s, complete); Chesler Park
from Elephant Hill: a 13.54 mi loop; the West Rim one way: your own route offered (14.71 mi, every track point
within 100 m); "Zion" opens the park and the Zion Wilderness together.

**Tests:** pytest 709 passed, 30 skipped; `scripts/heavy-tests` 733 passed, 6 skipped; real-area checks 9
passed, 1 skipped; web 209 unit, 12 end-to-end.

**Known gaps and next steps**
- The search still composes trips from shortest paths between junctions (the via-pair scheme); it's the one
  approximation left, and it has always been there. A complete enumeration isn't feasible.
- Deferred from the reviews (minor): back navigation and restoring the last run; a tile-count cap for very long
  one-way trips; the chat log shows earlier results' messages, labelled; figure-8 loops unflagged; a per-area
  precomputed summary that would let a loaded area drop its raw data from memory; via pairs in both orders.
- The 97 prepared parks are being topped up to the trails-everywhere elevation rule (`areas prepare-popular`).
- Next piece: park rules, permits and closures.

## Park rules, permits and closures (built 2026-11-27; branch `permits-closures`)

Spec: `docs/superpowers/specs/2026-11-26-permits-and-closures-design.md`. Plan: `docs/superpowers/plans/2026-11-26-permits-and-closures.md`.
You almost hiked Old Rag without its day-use ticket, and the Angels Landing day hike the app planned said nothing
about the permit every hiker needs. The distinctions you drew drive the design: a permit to walk a trail (Angels
Landing), a permit only to camp (the West Rim top-down, free as a day hike), a day-use ticket (Old Rag), the park
entrance fee, and closures, each a separate statement.

**Built**
- `notices.py`: one vocabulary (a notice: kind, text, what it applies to, source, date, links) and the builders.
  From OpenStreetMap tags already in every cut (`KEEP_TAGS` grew; no area re-cut): permits per trail (`foot=permit`,
  or `access=permit` without a foot override, following the code's OSM access semantics), dogs, hours and seasons,
  closure notes on trails (never roads' "closed to private vehicles"), and the camp sites near the plan's camps (permit,
  fee, reservation, capacity). A destination on a way tagged closed says why, quoting the note and damage tags.
- `nps.py`: a standard-library client for the National Park Service data service with a per-park disk cache
  (`data/nps/`; alerts refresh after 6 h, hike records and the park entry after 7 days, the parks list after 30 days).
  The key (`BACKCOUNTRY_NPS_API_KEY`) travels only in the `X-Api-Key` header and is kept out of URLs, logs, errors and
  payloads; responses are capped at 5 MB and read as JSON; a failed refresh keeps the cache and says so. An area maps
  to its park by name, else by the unit's point inside its outline, else by the smallest protected area holding its
  centre; the mapping and the refresh run when an area is loaded, never in a plan's path.
- Matching is by names, not distance: a notice attaches to a trail, the start or finish, the destination or a camp's
  site when they share a run of two or more consecutive words with at least one non-generic word (trailhead names split
  on "|" and "@"). The NPS places its hike records at trailheads, so a distance rule would have hung the Angels Landing
  permit on every trip from the Grotto.
- The "Before you go" block on every candidate, in the API payload (`notices`), the trip view (with chips on the
  compare cards), `summary.md` and `candidates.md`: route-matched closures and permits first, then park-wide closures
  and permits, the entrance fee, rules, cautions, information, and the fixed last line "Everything else (water,
  conditions, permits and closures the sources don't list): unknown." Areas without an NPS unit say there is no official
  feed; a server without a key says notices aren't set up.
- "Avoid trails that need a permit" (form switch, `avoid_permit`, `--avoid-permit`): excludes permit edges like
  `--avoid`; a destination that then can't be reached says the permit trails are avoided.
- Plan screen: "Park notices: N closures, M more · National Park Service, checked hh:mm" as soon as an area opens,
  opening the park's list. `GET /api/regions/{id}/notices`.
- Saved trips: `GET /api/runs/{id}/notices?candidate=n` re-matches a stored trip against the park's current data; the
  trip view asks for it when online, stores the refreshed snapshot with the saved trip and marks "new since you saved";
  a plan made before the park's first fetch is filled in the same way (`notices_pending`). The route never changes.
- Chat: the facts carry `Notice (kind): …` lines; the honesty check lets a permit, closure or "allowed" claim through
  only when it restates a notice (names its subject, same kind, no negation). "You don't need a permit" is withheld
  always; the model's instructions say never to conclude from a notice's absence.
- CLI: `backcountry notices --region <id> [--refresh]`. `serve` prints whether park notices are on.

**Measured** (`scripts/measure-speed`, prepared areas, this laptop): Zion open 1.2 s, plan from the Grotto 35.6 s
(33.6 s before this piece); Yosemite open 2.9 s, plan from Bridalveil Creek 10.7 s for 3 candidates (9.8 s); Grand
Canyon open 5.0 s. Notices add well under a second per plan.

**Tests**: pytest 762 passed, 30 skipped; `scripts/heavy-tests` 786 passed, 6 skipped (golden routes and your
reference tracks unchanged); web 227 unit, 12 end-to-end (the trip shows Before you go, the not-set-up line and the
unknown line on the keyless test server). The NPS tests run on trimmed recordings of the real Shenandoah and Zion
responses (`tests/fixtures/nps/`); no key anywhere in them.

**Acceptance (real data, this laptop)**. The map-data half ran on 2026-11-27; the NPS half ran on 2026-12-05 with a real
key (the public `DEMO_KEY` had spent its allowance on the recordings). Every check passed:
- **Old Rag** day hike from the Saddle Trail lot (7.42 mi loop): "Ticket Required to Hike Old Rag: March 1 - November 30 …"
  attached to the destination (NPS alert, 2024-01-17, with the link); the "Old Rag Circuit" and "Old Rag Summit via Berry
  Hollow" records ("You must purchase a $1 Old Rag day-use ticket …"); the Old Rag Trailhead parking-lot alert; the
  entrance fee ($30 private vehicle); "Pets: Pets are prohibited on the Ridge, Saddle, and Ridge Access trails …";
  park-wide: the Naked Creek backcountry closure and a storm-conditions caution. OSM has no permit tag there; the NPS
  feed is what catches the ticket, as the design predicted.
- **Angels Landing** day hike from the Grotto (5.73 mi out and back): the OSM permit ("Permit to hike Angels Landing
  Trail, 0.9 mi of this trip. Reservation required. Fee." with the trail's own description and the recreation.gov
  link), the NPS "Angels Landing Pilot Permit Program" alert, the "Angels Landing" record ("Permits are required …";
  the $6 lottery fee), "Dogs: no, on 4.5 mi", pets rules from the records. With "Avoid trails that need a permit": no
  trip, "Angels Landing can't be reached from this start on the mapped trails (trails that need a permit are avoided)."
- **West Rim** one way, Lava Point to the Grotto, day hike (15.32 mi): no walking permit; "Road to Lava Point and West
  Rim Trailhead closed" (seasonal) attached to the route; "Dogs: no, on 14.7 mi". With 1 night and "Camps only at known
  campsites": camp 1 at Campsite 5, "Camp 1 near Campsite 5 (OpenStreetMap): permit, no reservation." Without that
  switch the planner put the camp between sites (480 m from the nearest along the trail, past the 500 m rule) and no
  camp notice appeared; the route's camp sites all carry `access=permit`.
- **Dolly Sods**, 2 nights: 19.02 mi loop, no map-tag rules, "No official notice feed for this area."
- **A drawn box inside Zion Canyon** opens as "Area near West Rim Trailhead South" and maps to Zion (Shenandoah and Zion
  map by name, the box by its containing area).
- Bugs found and fixed by the runs, each with a failing test first: the notices endpoint downloaded the parks
  list in the request thread on an area's first open; a 429 on the parks list made an area "no official feed" for
  good instead of pending-and-retried; (branch `nps-backoff`) a 429 on a park's data was retried every minute against
  the key's shared 30-an-hour budget, a park with a known code but nothing cached showed "pending" after a failure, and
  two hike records quoting the same pets rule gave two identical lines. A 429 now pauses all fetching for 15 minutes,
  the parks list included. Codex's reviews of #11 and #12 added: a dogs rule on a trail no longer excuses a camping or
  fire claim about it (the chat gate checks the activity too, and a pets rule covers dogs); sections of one trail with
  different tags are separate statements; the shared rate-limit error never reaches areas with no NPS unit, nor a park
  whose cache is complete and in date. Also found: the server read `BACKCOUNTRY_NPS_API_KEY` from the environment only,
  not from `.env` as the README said; `Settings.default()` now reads `.env` like the chat does (environment wins).

**Known gaps and next steps**
- The NPS feed covers national parks and other NPS units only; Forest Service and state lands get the map-tag items and
  "No official notice feed for this area." Recreation.gov (where permits are booked, Forest Service ones included) is
  the next piece if this one leaves gaps.
- OSM tags are sparse and can be stale: Old Rag's trails carry no permit tag at all (the NPS alert is what catches it).
  Nothing here ever implies "no permit" from a missing tag.
- Alerts are free text; the app never changes a route because of one. Only `access`/`foot` tags and the avoid switch do.
- `DEMO_KEY` is 30 requests an hour per IP; an operator needs their own free key.

## Recreation.gov permits and tickets (built 2026-12-13; branch `ridb`)

Spec: `docs/superpowers/specs/2026-12-13-recreation-gov-permits-design.md`. Plan: `docs/superpowers/plans/2026-12-13-recreation-gov-permits.md`.
The NPS feed says a permit is needed; Recreation.gov is where it is booked, and it covers Forest Service and BLM lands
the NPS feed can't see. You chose the recreation-area route plus OSM links (1 + 3).

**Built**
- `ridb.py`: a client for Recreation.gov's data service, shaped like `nps.py` (key only in the `apikey` header, no
  redirects, capped JSON, scrubbed errors, per-area cache `data/ridb/area/`, refreshed weekly, fetched when an area
  loads and never in a plan's path, a 429 pauses all fetching for 5 minutes). Three rules find an area's permits and
  tickets: Recreation.gov areas with the same name (or the mapped NPS park's name) give all theirs, even those stored
  without coordinates (Old Rag's tickets); facilities located inside the area's box (a forest's recreation area has one
  distant point, so the facility search is what finds the Enchantments lotteries); and facilities named by
  recreation.gov links in the area's own trail tags. At most 3 named areas and 10 pages of 50 per list; past that the
  block says "Recreation.gov lists more facilities here than were checked."
- `notices.ridb_notices`: one `permit` or `ticket` line per facility ("{name} (Recreation.gov): {first sentence}"), the
  booking link (`recreation.gov/permits/{id}` or `/ticket/facility/{id}`), dated by Recreation.gov's last update;
  facilities sharing a name before ": " collapse into one line by season (Angels Landing). A facility named by an OSM
  link attaches to that trail; otherwise the name (before its first colon or parenthesis) is matched to the route like
  any notice; otherwise it is listed park-wide. Commercial-use permits, activity passes, campgrounds and test records
  are left out. The data rides in the park dict as `rec`, so plans, saved-trip refreshes and both notices endpoints
  needed no new parameters; saved trips re-match from their stored OSM notices' links.
- Settings, startup line, `backcountry notices`, `.env.example`; the plan screen's line names "National Park Service",
  "Recreation.gov" or both.

**Acceptance (real data, both keys, 2026-12-13)**
- **Angels Landing** from the Grotto (5.73 mi): "Angels Landing (Recreation.gov): permits by season: Spring (Hikes on
  March 1 -- May 31); Summer (…); Fall (…); Winter (…)." attached to the Angels Landing Trail, four booking links,
  dated 2026-02-25; park-wide: the overnight wilderness, Narrows, climbing and canyoneering permits, the Subway and
  Mystery Canyon lotteries, the shuttle tickets. "Zion Commercial Use Permits" absent.
- **Old Rag** (7.42 mi loop): "Old Rag Mountain Tickets (Recreation.gov): Welcome to Old Rag Mountain, one of Shenandoah
  National Park's most popular hikes." attached to the destination with its booking link, alongside the NPS ticket
  alert; park-wide: backcountry permits, Rapidan Camp tours.
- **Alpine Lakes Wilderness** (first open; from the Stuart Lake trailhead, 8.01 mi): "Enchantment Permit Area Daily
  Lottery" and "… Advanced Lottery", park-wide (the route doesn't name the Enchantments); the NPS has no feed here.
- **Dolly Sods**: no Recreation.gov line (the plan made before the area's first fetch says pending, then fills in).
- Found by the live run: Zion's list holds "Fake Day Use Lottery Permit" (enabled, reservable, a live booking page);
  names with the whole word "fake" or "test" are now left out.

**The review** (one fresh reviewer over the branch; "with fixes", no Critical). Fixed, each with a failing test first:
- In production the NPS park is mapped on its own thread, so the first Recreation.gov mapping ran without the park's
  name and its week-long cache kept that; a name learned later now triggers a re-map.
- One stale or mistyped recreation.gov link in OSM data made the whole area's listings fail and retry every minute;
  bad links are now skipped (counted), and link fetches are capped at 10 per area.
- Grouped listings said "by season" whenever names shared a prefix; now only when every part names a season or month
  ("Coyote Buttes (Recreation.gov): permits: North (Wave); South.").
- During a rate-limit pause an area never tried showed "Checking…" (hiding the NPS line too); it now says Recreation.gov
  couldn't be reached.
- The first-sentence cut stopped at "Mt." and "U.S."; it now ends a sentence only before a capitalised word.
Deferred minors: the place rule's 60-mile cap can miss the corners of a long, thin group box without saying so; the
place rule uses the box, not the outline; the web line counts the NPS "not set up" line under "Recreation.gov", shows
nothing while only Recreation.gov is pending, and ignores a Recreation.gov failure when both answered; two same-named
listings with empty descriptions collapse into one; name queries per area aren't capped (matches are);
`run_notices`'s `checked_at` reports the NPS time only; the fake/test filter isn't logged.

**Known gaps**
- Availability, quotas and lottery dates aren't in the data service; the booking link is where to check.
- Many descriptions are empty (Zion's permits), so those lines are the name and the link.
- The place rule uses the area's box, not its outline: a permit just outside a park but inside its box would be listed.

## Review leftovers cleared (2026-12-14; branch `review-cleanup`)

The minors deferred by the reviews of #11 (permits and closures) and #13 (Recreation.gov), each fixed with a test that
failed first:
- NPS: a park's first refresh now shows "Checking park notices…" while its pieces land, not "couldn't refresh"; park
  codes from the NPS data are validated before use; entrance fees read "$35", not "$35.00"; "Review changes" keeps the
  saved trip's destination, so its notices still attach to it; `backcountry notices` says "The parks list isn't cached
  yet; run with --refresh." instead of "no feed".
- Recreation.gov: a box too big for the 60-mile search says not everything was checked; the place rule uses the area's
  outline from the US index (the box only when there is none); at most 5 name searches per area; two listings with
  the same name keep both booking links; the fake/test filter logs what it leaves out; a saved trip's refresh reports
  the older of the two sources' check times.
- Web: the plan screen's line no longer counts a source's own "not set up" line as a notice, says "Checking…" while
  only Recreation.gov is pending, reflects a Recreation.gov failure when both sources answered, and its sheet stays
  open across re-renders.

**Chat eval (qwen3:14b, temperature 0, so runs repeat exactly):** 34/41, down from 36 before the permits piece. Five
misses are the long-standing ones (shorter day 2, shorter day 3, longer day 1, Breathed Mountain, less climbing). The
rest move with the wording of the permits rule: with the pre-permits instructions the score is 35 ("one night" and
"something hard" pass, "at most 9 miles a day" fails); a shorter wording of the rule also gives 34 with a different
pair. The reviewed wording stays. The fix worth making is better examples for day-length and trip-level requests in
the chat instructions, as its own small piece.

## New laptop and a USGS search fix (2026-12-22; branch `usgs-retry`)

The harness on the new laptop (Apple M5 Pro, 18 cores, 64 GB): `scripts/heavy-tests --eval` 850 passed, 1 skipped,
1 expected failure in 53 s (141 s before); chat eval 34/41, the same seven misses, 2.2 s per answer (5.6 s before).

`scripts/measure-speed --fresh` (first opens download elevation from USGS):

| | Open, new | Open, before | Plan, new | Plan, before |
|---|---|---|---|---|
| Zion, from the Grotto | 16.6 s | 17.4 s | 19.7 s | 33.6 s |
| Yosemite, from Bridalveil Creek | 60.3 s | 50.2 s | 5.7 s | 9.8 s |
| Grand Canyon | 73.8 s | 95.5 s | | |

Everything computed locally is about twice as fast (cutting and building the graph, the search, day planning). First
opens are still set by the USGS download, which varies with their servers more than with this machine.

**Fixed:** the first two fresh runs failed because USGS's product search answered badly 3 times in 8 (an `"error"`
body with HTTP 200, or a 504), and the code asked once and reported "USGS has no … products": a park's first open would
have failed on a phone the same way. `tnm_search` now asks up to 5 times with a short backoff, returns a genuinely
empty answer (total 0) at once, and after five failures says USGS didn't answer, never that it has no data.

## Private beta: friends over Tailscale (2026-12-22; branch `private-beta`)

Design: `docs/superpowers/specs/2026-12-22-private-beta-design.md`. Plan: `docs/superpowers/plans/2026-12-22-private-beta.md`.
Runbook: `docs/beta.md`.

**Built**
- **Beta mode** (`BACKCOUNTRY_BETA=1` or `serve --beta`): off by default, and with it off nothing changes.
  `serve --beta` listens only on 127.0.0.1 and needs `BACKCOUNTRY_OWNER` and `BACKCOUNTRY_HOST`.
- **Identity** comes from `Tailscale-User-Login`, which `tailscale serve` adds and strips from incoming requests.
  - The login is RFC 2047 decoded and lowercased.
  - No login gets 401, including on the laptop. A login not on the allowlist gets 403, and the message never names
    the owner.
  - The allowlist (`BACKCOUNTRY_USERS` plus the owner) is re-read from `.env` within a second of an edit. Removing
    someone also cancels their running plans.
- **Edge checks:**
  - the `Host` must be the ts.net name or a loopback name;
  - POSTs must be JSON;
  - an `Origin`, when present, must be the app's own;
  - every response has CSP, nosniff, no-referrer and DENY framing;
  - the API docs pages are off in beta mode.
- **Runs belong to whoever planned them.** One rule, `beta.can_see`, is used by every run route, and someone else's
  run is "not found". Runs saved before the beta belong to the owner. Run ids are now unguessable (72 random bits),
  and old ids still load. "What changed since last time" compares only with your own runs.
- **Limits per friend** (the owner is held only by the global limits):
  - 1 plan at a time;
  - chat 1 at a time and 150 a day;
  - 120 requests a minute;
  - 1 new area being set up at a time.

  The global cap on new areas went from 6 to 20 an hour.
- **Areas stay shared**, since they're public trail data. Each friend's "recent areas" list shows only theirs, while
  the owner still sees all. Only the owner's runs keep an area on disk, and the owner's areas opened in the last week
  are never evicted. A friend's trip whose area was evicted answers "being set up again" (503) and queues it, fairly.
- **Access log** at `data/logs/access.log`: who, method, route template, status and time. No ids, queries, bodies or
  keys.
- **Web app:** a "Signed in as … (Tailscale)" note on the plan screen, and refusals keep the server's wording.
- **`backcountry beta install | uninstall | update | status`:** a separate server copy at `.worktrees/server`
  (detached at `origin/main`) reads `data/` and `.env` from the main checkout through `BACKCOUNTRY_HOME`. Its
  LaunchAgent is `com.backcountry.server`, and only that one is touched.

**Checked**
- Python 890 passed, 30 skipped; web 239 passed.
- In Chromium under the CSP, with the login added only for the app's own address (as `serve` does): 25 USGS tiles
  loaded, Acadia opened and a day hike planned 3 trips, with no policy violations.

**Not done here (the owner's steps, in `docs/beta.md`):**
- the Tailscale admin console (MagicDNS, HTTPS, the access rule, sharing);
- `tailscale serve --bg 8000`;
- `backcountry beta install`;
- `sudo pmset -c sleep 0`.

The LaunchAgent and the server copy were tested with every outside command faked; they haven't been run for real
yet.

**Known gaps and open questions**
- Tailscale's documentation doesn't say whether people you share a machine with count toward the free plan's 6
  users. The runbook assumes at most 5 friends.
- The per-person counters live in memory, so a restart resets them.
- A process on the laptop can reach 127.0.0.1:8000 directly and claim any login. That's accepted, because it could
  read `data/` anyway.
- A friend can tell that *someone* opened an area (it opens instantly), but not who.

## Friends: see each other's saved trips (2026-12-23; branch `friends`)

Design: `docs/superpowers/specs/2026-12-23-friends-design.md`. Plan: `docs/superpowers/plans/2026-12-23-friends.md`.
Runbook: the "Friends seeing each other's trips" section of `docs/beta.md`.

**Built**
- **Friend requests** by Tailscale email (`api/friends.py`, `api/friends_routes.py`, mounted only in beta mode).
  - Send, accept, decline, cancel and unfriend.
  - There's no directory. A request to someone not on the beta, or one that was declined, looks the same to the
    sender as a pending one.
  - Limits: 20 friends, 20 requests waiting.
- **My trips** on the server (`data/beta/trips.json`).
  - Saving a trip on the phone records it there, visible to friends by default, with a "Visible to friends" toggle
    on Saved trips. Deleting it on the phone removes it.
  - A save the server missed is retried at the next start. Trips saved before this existed were uploaded once, as
    private.
  - Saved trips also lists trips from your other devices. Limit: 200 per person.
- **Friends' trips:** a friend's visible trips, opened read-only.
  - It shows that one route option (map line, days as planned, campsites and water, gaps and sources), its GPX, and
    "Save a copy", which makes it a plan of your own marked "Copied from {name}".
  - `shareable_candidate` leaves out what was phrased against the planner's own request: the suggestion, day targets,
    constraint misses, notes about targets and daily limits. A copy's request is rebuilt only from the route itself.
- **Hiding is immediate:** a private trip, a deleted trip, an unfriend or a removal from the beta all give "No trip
  …", the same as a trip that never existed. Every `/api/runs` route is still owner-only.
- **Display names** come from `Tailscale-User-Name` (`data/beta/names.json`). The access log has route templates
  only, never emails or trip ids.

**Checked**
- Python 934 passed, 30 skipped; web 269 passed; tsc clean.
- A fresh whole-branch review found 4 Important issues, each fixed test-first: request-derived penalties, pinned camps
  and site requests still reached friends; a delete the server missed left a trip shared; opening a friend's trip
  replaced your own last results and form; an update could make a private trip visible.
- Two people in Chromium on a throwaway beta server:
  - the owner planned an Acadia day hike, recorded it and sent a request;
  - the friend accepted, saw "Owner: Acadia day hike", opened "Owner's trip" and downloaded `Acadia_day_hike.gpx`;
  - the friend got a 404 on the owner's run, and "Save a copy" opened a copy marked "Copied from Owner";
  - no policy violations.

  This check found and fixed one bug: an email typed while the Friends lists loaded was wiped by the redraw.

**Known gaps**
- Trips moved to newer trail data are replaced in My trips. If that replace call fails, the old entry lingers there
  until deleted.
- The day split shown to friends is the planned one. Camps moved on the owner's phone stay on that phone.
- Deferred minors from review:
  - a trip saved before `/api/me` arrives is uploaded later as private (fails closed);
  - a copy's max daily gain is the exact trip value, not widened like its miles;
  - a one-way copy with no finish can't be updated;
  - a hand-edited, malformed `trips.json` entry makes the lists fail;
  - `names.json` is read on every request;
  - copies have no per-person cap beyond the request rate limit;
  - "Save a copy" doesn't load notices or fit the map.

## Redesign milestone 1: look, tabs, addresses and the trip page (2026-12-23; branch `redesign-web`)

Design: `docs/superpowers/specs/2026-12-23-redesign-design.md`. Plan:
`docs/superpowers/plans/2026-12-23-redesign-m1-trip-pages.md`. Only the web app changed; the server is the same.

**Built**
- **The Aerial look:** USGS aerial imagery by default, the National Park typeface (self-hosted, OFL), one color per day.
- **The trip page:** the trip's name from its trails, miles, climbing and difficulty, then a button for each day. Picking a
  day zooms the map to it, greys the rest and lists its stops by mile. Campsites within half a mile share a line, and
  each stop opens to its evidence.
- **Before you go** is its own page, grouped, and always says when a permit is unknown. Closures and permits on the route
  itself also show on the trip page.
- **Tabs** (Explore, Saved, Friends in the beta) and full pages for Saved and Friends.
- **Addresses:** every page has one, so reload, the phone's back button and scroll position work, offline too for saved trips.
- Results show trips by name. "Candidate", "penalty" and "waypoint pairs" are gone from the app.

**Found while checking: USGS retired the "Imagery + Topo" map on November 16, 2026.** Every tile is a 404. The app now uses
plain aerial imagery and saves that with each trip, next to Topo. Until this branch is merged, the running beta shows a blank map
for that layer, and trips saved with it are marked incomplete. **Still to fix:** `src/backcountry/export.py` uses the
retired layer for the command line's HTML preview maps.

**Checked**
- After the PR 19 review fixes: web 393 unit tests and 33 browser tests passed.
- Real trips from Dolly Sods, Zion and Shenandoah opened from their addresses on this server, at phone and desktop sizes, with no
  page errors. Zion's current closure of the road to the West Rim Trailhead showed on the trip page.

- An independent review of the whole branch found five problems in Back, reload and results; each was reproduced with a failing test,
  then fixed: ids with `_` had no address (about 1 trip in 6), a reload on Explore switched area, finished results could be
  unreachable, Back waited for the newer-data check, and picking a day while scrolled down hid its top. A sixth: Before you go said the
  sources were checked when they weren't.
- The review on PR 19 found 13 more, each reproduced with a failing test, then fixed. The one about facts: on a day that walks the same
  trail back, the page could say there were no campsites or water when there were (the data gives a feature one mile, on the first
  pass). Each day now lists what its own line passes (a stream crossing only where its line goes through it).
  The rest: park notices stopped being asked for after leaving a trip; Before you go
  opened by its address had no way out; an older trip's results replaced the newest; Explore stayed empty after a failed area search
  or an offline start; older saved trips had no "Save again"; a saved trip lost its trail lines to the planning area's; resizing
  the panel undid the user's map position; a phone held sideways left no room to fit a trip; GPX and Chat landed under the day buttons;
  the picked day's button scrolled away; a half-typed chat message was lost.
- Found while fixing those: an area whose trails came before its elevation stayed on "Adding elevation…" (on `main` too), and saving
  again with a bad signal replaced a complete copy with an incomplete one. Now what can't be fetched is kept from the old copy.

**Interim, on purpose**
- No Stats tab (milestone 5) and no Start hike (milestone 2): "Show my location" and "Camp here" are still on the trip page.
- Explore is today's planning form, restyled. The feed is milestone 4. Chat keeps its place at the end of a page until milestone 3.

**Known gaps**
- Not checked on a real phone yet.
- A reload on the results page lands on Explore: its address doesn't say which search it was.
- The tab buttons lose keyboard focus when the page redraws.
- Trips saved before this need saving again to get aerial imagery offline ("Save again" is offered); until then they have Topo.
- Before you go lists every permit Recreation.gov has for a park, including canyoneering ones that don't concern the trip. The ones
  about the route come first.

## Redesign piece 1 — Area feed (built 2026-12-23; awaiting your check)

Contract: `docs/superpowers/specs/2026-12-23-redesign-backend-contract.md`, section 1. Plan:
`docs/superpowers/plans/2026-12-23-area-feed.md`.

**Built.** `POST /api/regions/{id}/feeds`, `GET /api/feeds/{id}?page=`, `POST /api/feeds/{id}/trips/{trip}/open`, in the
contract's exact shapes, and a `name` on every planned candidate (feed or planner).
- `feed.py` holds the pure pieces: trip names, the card line (the route's own vertices, at most 200, within 15 m), the
  profile (at most 120 points, null feet), misses in plain words, the settings check and pages. `api/feeds.py` is the
  service, and `api/feed_routes.py` holds the routes.
- Each start runs the engine's own `plan_trip`, with a 6 s search budget (`START_SECONDS`).
- One worker runs, and it waits between starts while anyone is planning. Feeds take no planning slot, and an area with a
  feed under way isn't evicted.
- Published trips only ever get added after earlier ones. At most 2 trips per start go on a page, and the rest wait for
  later pages. Near-copies (half their length shared, the engine's `overlap`) are dropped across starts.
- A feed pauses once one page past the furthest page asked for is ready, and stops at 50 trips.
- Finished feeds are cached by area, data version, settings and engine version, re-ranked, without who asked. Feeds
  expire an hour after their last read.

**Measured** (laptop, beta off; backpacking is 2 nights at 6–11 mi a day, the day hike 5–10 mi):

| Area | Area load (cold) | First trips, backpacking | First trips, day hike | Until paused (2 pages), backpacking | Starts |
|---|---|---|---|---|---|
| Dolly Sods | 0.1 s | 5.5 s | 0.1 s | 67 s | 25 |
| Zion | 0.5 s | 6.1 s | 6.0 s | 88 s | 194 |
| Shenandoah | 83 s | 6.1 s | 1.5 s | 95 s | 1,592 |

First trips arrive within the 10 s target everywhere once the area is loaded. Shenandoah's 83 s cold load comes before
the feed starts; it's the same load planning pays today.

**My calls (rulings), easy to change.**
- Starts are listed trailheads, then mapped trailheads, then parking by a trail. Places where a trail meets a road are
  used only when an area has fewer than 5 of those. Without this Zion had 707 starts (513 of them road crossings) and
  Shenandoah 10,572.
- When the search ends, leftover trips from one start go on later pages, still 2 per start a page.
- The trip name gets miles added on both trips when two share a name, so an earlier card's name can gain ", 18 mi".
- If even 200 points can't keep the line within 15 m on a very long trip, the tolerance grows until it fits. That is the
  only time it is looser than 15 m.
- A feed where a start failed isn't cached, so the next person gets a fresh search rather than the gap.

**Review.** A fresh reviewer found 4 Important problems, all fixed test-first:
- an unknown destination gave an empty cached feed; it is now a 400 when the feed starts;
- a feed with failed starts was cached;
- the worker served the least recently read feed first;
- one start's leftovers were dropped.

**PR #18 review (Codex and a second Claude reviewer).** Seven findings, all fixed test-first (1001 tests pass):
- A feed nobody has read for 2 minutes stops searching; reading it resumes. Expired feeds are dropped by the worker
  too, so an abandoned feed no longer searches on.
- A better near-copy found later replaces a worse one nobody has seen yet. If the worse one is already on a page it
  stays there (pages never change), and the better one takes its place in the cached feed.
- A candidate that can't be built is skipped instead of failing the whole feed, and trips are built outside the
  shared lock, so page reads don't wait on them.
- `more` is "maybe" until the feed is done; it no longer says "no" on page 5 when a page 6 is coming.
- A cached feed reports the trailheads really searched, not all of them.
- A finished feed lets go of its loaded area, so the area store's memory limits work; cached trips keep their runs
  compressed.
- Backpacking trips no longer get a whole-trip miss against a total nobody typed (daily x days); the day misses say it.
Re-measured on Dolly Sods and Zion afterwards: same times as above.

**Known to be wrong or open.**
- Some starts take far longer than the 6 s search budget: up to 51 s in Shenandoah, spent after the search on days,
  features and notices.
- Start names from the data can be long ("Doyles River Falls | Doyles River Parking | …"), as the planner shows them today.
- Some trips have no start name (`start.name` null) when the data has none.
- Deferred minors: an expired paused feed keeps its area from being evicted until the next feed request; an area with no
  usable starts gives an empty feed with no note; reopening a trip whose run was deleted gives a 404.

## Redesign milestone 2: Start hike (2026-12-23; branch `start-hike`)

Design: `docs/superpowers/specs/2026-12-23-redesign-design.md` ("Start hike"). Plan:
`docs/superpowers/plans/2026-12-23-redesign-m2-start-hike.md`. Only the web app changed.

**Built**
- **Start hike** on the trip page saves the trip if needed, then opens a full-screen map that follows you: the day, miles and climbing
  left to camp, the day's elevation with you on it, and the next stop. Off the route it gives only the distance to it.
- **It survives closing the app.** Opening the app goes straight back to the hike, before asking the server anything.
- **Camp here tonight** moves that night's camp. The night comes from the calendar, and the button names the camp.
- **End hike** asks: finished, stopped early (how far), or don't record it. The record stays on the phone in the exact body the
  server's hike log takes, and shows on the trip page as "Hiked Oct 9 to Oct 11, 2026" with Remove.
- "Show my location" and "Camp here" moved here from the trip page. "Keep the screen on" starts off (the owner's choice).
- A trip can't be deleted or updated to newer data while it's being hiked.

**Found while building**
- The old location code followed an out and back the wrong way after the turnaround: at mile 9.8 of 12 it said "mile 2.3, Day 1".
  Now the way ahead wins over the way back, and where the route passes twice the page offers the other mile.
- The old "Camp here" went by position, so stopping just past Camp 1 on the first night would have moved Camp 2.
- "Saved" dates were UTC's, so an evening save showed tomorrow.

**Checked**
- 49 real saved trips (Dolly Sods, Pemi, Zion, Shenandoah) walked with 10 m of GPS noise, about 38,000 positions: the day was right at
  every one more than 200 m from a camp or turnaround.

- An independent review found 12 problems, each reproduced or confirmed, then fixed test-first. The serious one: a single failed read of
  the phone's storage erased the hike under way. Also: a slow park-notices answer undid a camp just moved; an old position lost its
  "Last position" note; one noisy fix or a locked phone made "how far you got" too big; a search finishing in the background took
  over the hike page; a phone refusing to keep the screen on wasn't mentioned.
- With 30 m of GPS noise, 2 of about 25,000 positions named the wrong day (single ones at a loop's trailhead), and how far they got was
  never overstated.
- The reviews on PR 23 found four more, fixed the same way: a hike could start on a trip being replaced; "Camp here tonight" named the
  wrong camp when Start was tapped the evening before or after midnight (it now offers both camps when date and day disagree);
  walking a loop backwards gave confident wrong numbers; the screen could stay on after a quick off and on.
  A fifth came from fixing those: someone coming home on an out and back, with the phone locked at the turnaround, was told they were
  going the other way. On trail walked twice, going toward lower miles now means the way back (112 simulated walks with such gaps on
  real out and backs: never said with normal GPS).
- A hike finished in the browser test is accepted as is by the real hike log.

**Limits**
- Location works only with the app open and the screen on: a web page gets nothing while the phone is locked.
- After a long gap on trail walked twice, the app can't know which way you're going. It guesses, and offers the other mile.
- It follows the planned direction. Walking a loop the other way is noticed within half a mile (40 real loops, simulated); then the page
  says its days and miles left don't apply. Before that it shows the last day's numbers.
- Not tried on a real phone or a real trail.
- Finished hikes aren't sent to the server yet (milestone 6), so clearing the browser's data loses them.

## Redesign piece 2 — Hike log (built 2026-12-24; awaiting your check)

**Built.** `PUT /api/hikes/{hike_id}`, `GET /api/hikes`, `DELETE /api/hikes/{hike_id}` with the contract's exact shapes
(section 2), in `api/hikes_routes.py`, the numbers in `src/backcountry/hikes.py`, the file in `api/hikes.py`
(`data/beta/hikes.json` in beta mode, `data/hikes.json` with it off; both gitignored). Plan:
`docs/superpowers/plans/2026-12-24-hike-log.md`.
- Each hike keeps its own copy of the trip (name, area, kind, level, length, climbing, the plan's days, its terrain,
  and the engine's whole elevation profile, kept as its length and elevations to 3 decimals), so deleting the trip
  changes nothing.
- Climbing: walked as planned, the plan's own day figures and the trip's total. Stopped early or camps moved: the
  engine's running climbing (`cumulative_gain_loss(smooth(z))`, as the day splitter uses) read at each stretch's two
  ends. Never a sum of the thinned profile (a test with sensor noise fails if it is). Unknown elevation is null and
  counted in `gain_unknown`.
- Private: per person (`"local"` with beta off); someone else's run or hike is the same 404 as a missing one; no
  friends route reads the file.

**Real answers** (runs planned earlier, copied to scratch; nothing written to your data):

| Hike | Miles | Climbing | Days |
|---|---|---|---|
| Big Stonecoal and Rocky Ridge loop, Dolly Sods, as planned | 19.0 | 2,023 ft, moderate | 784 / 331 / 908 ft |
| Same, stopped at 60% | 11.4 | 980 ft, moderate (rated as walked) | 2 days |
| Same, one camp at halfway | 19.0 | 2,023 ft, hard | 826 + 1,198 ft (adds up to the engine's total) |
| Same, all in one day | 19.0 | 2,023 ft, strenuous | 1 day |
| Same, the planned camps sent back | 19.0 | 784 / 331 / 908 ft, moderate | exactly the plan's figures |
| Appalachian and Loft Mountain Campground 1 out and back, Shenandoah, one camp at halfway | 19.3 | 3,494 ft, hard | 1,717 + 1,777 ft |

About 9 KB per hike on disk (compact JSON): 1,000 hikes is about 9 MB for one person, rewritten whole on each save.

**Level (contract changed 2026-12-24, at your request).** Walked as planned, a hike has the trip's own level. Stopped
early or camps moved, each day as walked is rated again with the engine's rules (`rate_stretch`, as for camps moved on
a saved trip) and the hike takes its hardest day's level. Null only when elevation is unknown. Section 2 of the
contract says so now.

**My calls (rulings).** The branch starts from `redesign` as the contract says, with main merged in for the trip names
from piece 1. Runs saved before trip names use their old title ("Bear Rocks to Bear Rocks (loop)"). `walked_m` equal to
the trip's length counts as complete. A changed option (`candidate`) needs its `run_id` too.

**Review.** A fresh reviewer found 2 Important problems, both fixed test-first: a 21-digit number answered 500 (now a
400 on its field); an unreadable `hikes.json` would have been written over on the next save, losing everyone's history
(now refused, and the file is flushed to disk before it replaces the old one). Also fixed: a changed option sent without
its run was silently ignored.

**PR #21 review (a second Claude reviewer; Codex had nothing).** A damaged `hikes.json` read as an empty history, and an
edit to an existing hike then got a misleading 400: reads now refuse it too, with a plain 503 ("Your hike log can't be
read right now. Nothing was changed."), which a phone retries. Moved-camp climbing was off by up to 24 ft because the
copy was thinned to 240 points: the whole profile is kept now, and rounding elevations to 2 decimals was itself enough
to move the climbing by a foot, so they keep 3. Second review notes, both fixed: the list was slower near the limit (2–3 s at 999 hikes) because each
card's strip converted the elevations again for every point, now once (17 times faster); a backpacking trip stopped on
day 1 was rated on the day-hike scale, now its own scale (all of it in one day is still a day hike).

**Known to be wrong or open (deferred minors).**
- A record of the wrong shape in the file makes that person's list a 500 (only if the file is edited by hand).
- Stopping a few meters past a camp leaves a tiny extra day.
- `trip.available` reads the run index, so a damaged index.json shows trips as unavailable when they can still be opened.
- When a profile has gaps but the trip's climbing is known and the camps were moved, each day's climbing and the level
  are unknown.
- The whole file is parsed and rewritten on every save; fine for the beta, not for many people.

## Redesign milestone 3: Chat, Saved and Friends (2026-12-23; branch `chat-saved-friends`)

Design: `docs/superpowers/specs/2026-12-23-redesign-design.md`. Plan: `docs/superpowers/plans/2026-12-24-redesign-m3-chat-saved-friends.md`.
Only the web app changed.

**Built**
- **Chat** is a page of its own (`#/trip/<id>/<n>/chat`), one conversation for each trip. "Find this trip" searches without touching the
  open trip or page, and the best trip comes back as a card: Use this trip, Keep mine, or See all. Answers wait if you leave.
- **Saved** is trip cards with a small map, filtered by All, To hike, Hiked and Friends. "I hiked this" fills in the finish from the
  nights. The maps are zoom 12 tiles already saved with each trip, 1 to 6 on every real trip, so they need no signal.
- **Friends:** requests, their trips as the same cards, and a friend's trip in the trip page's look, read-only.
- **Finished hikes are sent to the server's hike log**, and again later when there was no signal. Pulled forward from milestone 6.

**Found while building**
- Friends saw a trip under the name of its start ("bear_rocks"). Trips are now shared under their own name, and older ones are named
  from their route.
- A search finishing in the background pulled people off a trip page. It now waits in Explore.
- Starting a second search made the first say it "took longer than 2 minutes".
- The local model (qwen3:14b) couldn't make one day shorter when asked, on any of three real trips: the camps come back unchanged or
  one too many. "Add a night", "Make the whole trip easy" and "Avoid roads" worked each time, so only those are suggested.

**Checked**
- With the real local model on a Dolly Sods trip: a question, then "Add a night" to a new trip opened, 34 s in all.
- Two people on a throwaway beta server: request, accept, the cards with maps, open, Save a copy. No security-policy errors.
- The white band seen at the top of the map in some screenshots is the test browser's software drawing; with the Mac's graphics the
  same page draws fully.
- An independent review found 16 problems, none that lose a trip or a hike under way; all are fixed, most with a failing test first. The main ones: a trip card's
  buttons sat over the message box and took its taps; an answer or the signal coming back reset a form being filled in on
  another page; "I hiked this" on a second trip kept the first one's dates; for friends, starting one search in place of another
  was refused by the server (checked again on a beta server); hikes are now sent only for the person who recorded them.
- PR 25 review (Codex and a second Claude reviewer), 4 findings, all fixed test-first: a search ending while someone was on Saved,
  Friends or a friend's trip pulled them to the results and lost a half-filled "I hiked this" form (a failed one could too); a hike recorded before the app had ever learned who was signed in stayed
  "Not sent yet" for good (it now goes to the first person to sign in); a hike removed while it was being sent could stay in the
  server's log when the upload's answer was lost (the removal now waits for the upload to end);
  closing the app while a removal was being sent lost it (it is now noted on the phone first).
  Deleting a trip had that last flaw too, from before this milestone, and could leave the trip shared with friends; fixed the same way.
- The offline browser test failed at random (on GitHub too): it removed its tile stand-ins while the new cards were using them.

**Interim, on purpose**
- Friends' lists carry no route, so each friend's trip (about 150 KB) is fetched when its card is scrolled to, two at a time. A `line`
  in the server's list would replace that.
- Hikes made on another phone don't show until the Stats page (milestone 5).

**Known gaps**
- Not tried on a real phone, the on-screen keyboard above all.
- A card says nothing about days when no nights were given: day hikes and unplanned days are stored alike.
- Conversations last until the app is closed.

## Redesign piece 3 — Permit facts from the web (built 2026-12-24; awaiting your check)

**Built.** `GET /api/regions/{id}/web-notices?month=` and `POST .../web-notices/refresh` with the contract's shapes
(section 3): quoted, dated, linked sentences about an area's permits, closures, rules and fees, official pages first.
`src/backcountry/search.py` (Tavily behind one small interface; key only in a header), `src/backcountry/web_notices.py`
(the checks and the service), `api/web_notices_routes.py`. Cache `data/web_notices/<area>/<month>.json` (gitignored),
24 hours. Plan: `docs/superpowers/plans/2026-12-24-web-notices.md`.

**The main rule.** The model only points at sentences (page, exact quote, kind). Code keeps a quote only when it is on
that page word for word (spacing aside), a whole sentence of at most 300 characters, makes sense alone (a list item must
say "prohibited", "required" and so on itself; nothing that points at "the following"), isn't addressed to a model, its
words fit its kind, and any "<Name> Trail" it names is on this area's own map. Address, title and date come from the
search, never the model. Official = .gov or a state park agency on the list in `web_notices.py`; news = a short list of
news sites; blogs, forums, trip reports and shops are dropped.

**The trial first** (contract: "Try it before building it"). 8 areas with different managers: Dolly Sods, Pemigewasset,
Shenandoah, Zion, Alpine Lakes (Forest Service, Park Service), Paria Canyon-Vermilion Cliffs (BLM), Baxter (state park),
Cranberry (little-known wilderness). Every quote marked by hand: about this area? kind right? misleads alone?

| Model | Seconds per area | Areas with something useful | Misleading or other-area quotes |
|---|---|---|---|
| qwen3:14b, first prompt | about 30 | 8 | 6 (items of "The following is prohibited:" lists) |
| qwen3:14b, stricter check | about 30 | 8 | 0 |
| gemma3:27b | about 45 | 8 | 0 |
| qwen3:32b | about 70 | 8 | 0 |
| gpt-oss:20b | 50 to 300 | 8 | 0 (after the stricter check) |

Passed. Your call: qwen3:14b by default (the chat's own model, so no second model is loaded), the model a setting
(`BACKCOUNTRY_NOTICES_LLM`, e.g. `ollama:qwen3:32b` for more detail).

**The built version on the same 8 areas** (fresh searches, qwen3:14b, each area's map loaded where we have one):
all 8 ready in 25–60 s each, 3–8 quotes each, none about another area. Examples: Zion "If you plan to complete all 16
miles of the Virgin River Narrows in a single day, then you need to obtain a Wilderness permit…"; Paria "You must have a
permit to visit Paria Canyon."; Baxter "To protect the alpine habitat, Katahdin and Traveler trails remain closed at the
trailhead until further notice."; Pemigewasset "You do not need a permit to visit or backpack within WMNF Wilderness
unless you are providing outfitter/guide services."

Found on that run and fixed test-first: an official Dolly Sods alert page carries a 2008 order for Blue Bend Trail
(elsewhere in the forest), so a quote naming a trail must now be on the area's own map (your choice; dropped when the
map isn't loaded); the model copied list numbers ("4. Possessing…"), which now count as list items; wrong kinds (Zion's
"A permit is an opportunity…" as a fee) are dropped when the quote's words don't fit the kind.

**Searches used:** 48 of the 1,000 free this month (16 trial, 32 on the built version). Tavily's terms allow keeping and
showing results; they grant use "solely for Customer's internal business purposes", which says nothing either way about a
free app shared with friends.

**My calls (rulings).** The official search adds fixed topic words ("permits closures fees rules") to the area, state and
month: nothing about a person or trip. An official `http://` link moves to `https://` on the same address. Page text is
split into model calls that fit the chat's 8,192-token window, so Ollama never reloads the model. A failed check is
tried again after an hour. Areas without a state (hand-made regions) search with their name only.

**Review.** A fresh reviewer found 1 Critical and 4 Important problems, plus Minors; all of these fixed test-first:
- Critical: a quote could stop at a period inside a number or an abbreviation ("The fee is $7." from "$7.50"; "closed
  Dec." from "Dec. 1 through Mar. 31"). A quote must now end where the page's sentence ends and start where one starts.
- Only a list's first item counted as a list item; every item under a ":" heading, or under a heading line with no full
  stop, now must say what it means itself (a fee, "may", "must", "prohibited"...).
- A quote naming another wilderness or park ("The Otter Creek Wilderness is closed") is dropped; "Pemi Wilderness" and
  "WMNF Wilderness" still count as Pemigewasset. "the Otter Creek trail" (lowercase) is checked like "Trail".
- Months are this month up to a year ahead (each month is its own check, so an open range could spend the searches).
- Model calls are shorter (9,000 characters of page text, 90 s at most), so a chat waits less behind a check.
- Also fixed: one- and two-word trail names must match whole ("Bear Trail" isn't "Bear Rocks Trail"); a failed save no
  longer stops the background worker; an unreadable count of searches pauses checks instead of starting again at 0.
Re-checked on the trial's saved pages: of 96 quotes the three models kept, only 2 more are dropped, both with the wrong
kind; all 6 misleading items from the first run are still dropped.

**PR #24 review (Codex and a second Claude reviewer).** All 13 comments addressed, each with a test:
- Trail names match whole ("Rocky Ridge Trail" is never "Ridge Trail"; only a leading verb like "Hike" may be left
  out); plural "Trails", "A and B Trails" and "Trailhead" are checked too (trailhead names are on the area's map list).
- Another area sharing one word is still another area ("Great Smoky Mountains" isn't "Great Basin").
- Every item of a list counts, however spaced out or long; a list item must make a real statement ("is prohibited",
  "must", "may not", "$6", "No permits will be issued"), not just contain a weak word ("not", "may").
- A quote never ends at "5 p.m." or "Fri."; the page cap never cuts inside a sentence.
- Quotes held back because the map wasn't loaded are shown once it loads, without a new search.
- Pages fetched for a check the model couldn't finish are used again for a day, so a model that is off doesn't spend
  the month's searches; one bad model answer keeps the others ("Some pages couldn't be read.").
- The month just ended in UTC still counts on its last US evening; "2027-01\n" and other digits are refused.
Second round (6 more findings), each with a test:
- Every "rule" quote must make a statement of its own wherever it sits ("must", "is prohibited", "do not", "$6", or an
  instruction such as "Leash dogs..."), so list layouts no longer matter: "Riding a bicycle." is dropped anywhere. A
  restriction in a side clause doesn't count ("Camping in areas where fires are prohibited.").
- A one-word name before a lowercase "trail" is checked ("Ridge trail is closed."), but not words that name no trail
  ("Scheduled trail maintenance", "Wilderness trails").
- Text in capitals is checked for places too; "the Blue Bend and the Red Creek Trails" checks both names.
- An answer from reused pages carries the day they were fetched, and its day-long cache counts from then; a partly
  read check never replaces a good answer.
- Third round: an instruction inside a "prohibited" list isn't a statement ("It is prohibited to:\nCamp within 300
  feet of the road." is dropped); a trail named in capitals is held for the map like any other.
Re-checked on the trial's saved pages: of 96 good quotes only the 2 with the wrong kind are dropped, plus Baxter's
"Katahdin and Traveler trails remain closed" held until its map loads; every misleading item from the first run is still
dropped.

**Known to be wrong or open.**
- Areas whose map isn't loaded hold back any quote that names a trail until the map loads.
- (Forest-wide notices, the rare double check and damaged cache files: fixed later, see "Deferred minors and the forest
  lookup" below.)
- Creeks and roads aren't checked against the map (the area data holds trails, not every stream).
- "Permits are required for ALL visitors." (Alpine Lakes) is true in season; read alone in December it can overstate.
- While a check's model call runs (about 15 s now), a chat question waits for Ollama. With a different notices model
  (BACKCOUNTRY_NOTICES_LLM), Ollama may also swap models.

## Deferred minors and the forest lookup (2026-12-24; branch `deferred-fixes`)

The minors deferred by pieces 1–3, each fixed with a test that failed first:
- **Feed:** an expired feed no longer keeps its area from being freed; an area with no trailheads says so; a trip whose
  saved run was deleted opens again (saved anew); a start the map data names several ways ("Doyles River Falls |
  Doyles River Parking | …") is called by its first name. A start with no name stays null (the contract's unknown).
- **Slow trailheads:** profiling showed the route search itself ran over budget, not the work after it: the loop search
  checked its deadline only between first junctions, and one junction's inner loop ran about 8,000 shortest-path
  searches (40 s). It now checks between second junctions too. Shenandoah, same 40 starts: the two slowest went from
  58 s and 61 s to 8.2 s and 8.4 s; the rest take 6–8.4 s (the 6 s search plus day planning). Planning gets the same
  bound; results change only for a search already past its budget.
- **Hike log:** a hand-damaged record is skipped instead of breaking the list; a stop within 100 m past a camp is the
  same day (no tiny extra day); a trip is available when its run file exists even if the run index lost it.
- **Web notices:** a check that finished while a request was queuing isn't run (and paid for) again; a damaged cache
  file is checked again instead of answering 500.
- **Forest-wide notices (your call: build it):** a quote may name this area or any protected area holding it in the
  OpenStreetMap index (looked up inside the area's own outline). Dolly Sods → Monongahela National Forest, Pemigewasset
  → White Mountain National Forest, Alpine Lakes → Okanogan-Wenatchee National Forest. A neighbouring wilderness in the
  same forest is still another place, even when the forest shares its name (review fix: a containing area vouches only
  for a place of its own kind, so "Teton Wilderness" isn't Bridger-Teton National Forest). Grouped areas look up from
  their first member; a map box has no surroundings.

PR #26 review, fixed test-first: a notice about "the rest of" (or "elsewhere in", "outside") a containing forest isn't
vouched for by it (a real Pemigewasset food-storage sentence about the rest of the White Mountain National Forest); a
hike log where no record can be read answers 503 instead of looking empty, and skipped records are logged with their
count; damaged saved pages in a web-notices cache are dropped so the next check searches again; a feed notes how many
trailheads ran out of search time before finding a trip (with those settings, 4 of 11 Shenandoah starts did).

Known limits of the forest lookup: a closure elsewhere in the forest still passes if it names the forest ("Blue Bend
Campground in the Monongahela National Forest is closed."; none on the trial's pages); an area in two forests gets only
the one at its lookup point.

Review (fresh reviewer): 1 Important (above) and 3 Minors fixed test-first (the lookup point for grouped and box areas;
hand-damaged web-notice caches and hike records skipped instead of a 500). Deferred: a trip's title and waypoints still
show a many-named start's full name while its card shows the first name (cosmetic).

Left as they are: unknown climbing for moved camps when the profile has gaps (the engine can't know it); the hike log
file rewritten whole on each save (fine for the beta); replacing Tavily (later, your call).

## Redesign milestone 4: Search, Explore and the planner (2026-12-24; branch `search-feed`)

Design: `docs/superpowers/specs/2026-12-23-redesign-design.md`. Plan: `docs/superpowers/plans/2026-12-24-redesign-m4-search-explore-planner.md`.
Only the web app changed. It uses the real feed from piece 1, not sample answers.

**Built**
- **Search** (`#/search`): where, then day hike or backpacking, nights, miles, difficulty, shape, and more filters. Trails to include or
  avoid are picked by name from the ones the area has. A first visit starts here.
- **Explore** (`#/explore`, `#/explore/2`): the feed as large cards, ten to a page: aerial map with each day in its color, elevation, facts,
  Save. New trips go below and nothing moves. A reload, Back, and opening the app again keep the same list and place.
- **Plan from a trailhead** (`#/plan`): the exact planner, with everything it had. Its results are the same cards, opened with one tap.
- The app reconnects by itself when the phone's signal returns. Before, it stayed offline until it was opened again.

**Measured** (laptop, copies of real data, beta off)
- Opening 18 feed trips in Dolly Sods: name, miles, climbing, difficulty and days all match the card, and every line point is on its route.
- Ten cards load about 100 tiles, 0.7 MB.
- Zion day hikes through the app: first cards at 12 s, ten at 35 s, with other searches running on the laptop.
- Shenandoah: first cards 3 s after the search once the area is loaded. Its first load after the server starts took several minutes with
  another project keeping the laptop busy (load average 35 to 60), against 83 s measured for piece 1. The page says what it waits for.
- Trips per start with one filter on (day hikes of 5 to 10 mi; without any, 2.0 in both): the order "Search without…" offers them in.

| Filter | Dolly Sods | Zion |
|---|---|---|
| A trail to include | 0.96 (its longest trail) | 0 |
| Difficulty: easy / hard | 0 / 0.44 | 0.33 / 0.33 |
| Shape: loop | 0.84 | 0.71 |
| No roads | 1.60 | 0.63 |
| Mapped campsites only (backpacking) | no change | not counted |
| Climbing up to 1,500 ft | 2.00 | 2.00 |
| A trail to avoid | 1.92 | not counted |
| No permit trails | 2.53 | 2.00 |

**My calls, easy to change**
- Under 6 miles a day searches 2 to 6, over 11 searches 11 to 18; day hikes 1 to 5 and 10 to 20. A miss against an end nobody picked isn't shown.
- When a list has ended (an hour unread, or a search on another device), it says so and waits for "Search again". Two devices that
  restarted by themselves would end each other's for ever.
- The chips on Explore open Search instead of switching on and off, because each change is a new search.

**Found while building**
- In beta mode no trip on Explore could be opened or saved: the request to open one didn't say it was JSON, and the beta server refuses
  those. Only the two-person check on a beta server showed it; a test now covers every such request.
- A start nobody waits for any more is still answered by the server, and its list replaces the newer one. After a start that overtook
  another, one lost list is started again by itself.
- The planner said a start can be tapped anywhere on a trail. The engine takes points within 650 ft of a junction only; the page now says that.

**Review.** An independent reviewer found 17 problems (1 critical, 8 important, 8 minor). All are fixed; nearly all were reproduced by a
failing test first. The critical one: opened again while a list was still filling, Explore never asked for more. The important ones:
- the planner's own numbers were replaced by Search's though nothing had been picked there;
- a searched place could be sent with the area shown before it;
- text being typed was wiped when an area's trails arrived, in the planner and in the area box;
- on a slow signal, Back between pages held up every tap after it;
- opened with no connection and nothing saved, there was no way to try again;
- leaving a slow search for another could end the new one, with a false reason;
- "Change the settings" could bring someone back who had moved on.

**PR 27 review** (Codex and a second Claude reviewer). Seven findings, all fixed, each with a test that failed first:
- the planner missed what arrived late: a park's notices, who is signed in, one-way finishes that couldn't be looked up, and the name of an
  included trailhead. A test now compares the updated page with one drawn afresh for each of these, so another can't go missing unseen;
- "No start reaches it" was said of a saved trip's place when the area's plain list came last, also when it was on its way already;
- a planner search that failed while they were on Explore left half-finished results that could never be opened;
- choices made on Search didn't reach the planner after a reload. The latest choice wins: editing the planner, or
  opening a trip's settings in it, drops what was picked before.

GitHub's browser tests then found one more: a page tapped while the server was still to give its first answer was swapped back for the one the
app was opened on. The tapped page now stays, and Back leads to the other. A slow signal shows it best.

**Known gaps**
- Not tried on a real phone.
- A trip saved from an earlier search shows as not saved when a new search finds it again: the server gives it a new id.
- The planner takes one difficulty, so a search for several carries none over, and it says so.

## Web notices: closures that have ended (2026-12-24; branch `stale-closures`)

Seen live on the beta server: the Forest Service's Dolly Sods page says "The closure is anticipated to remain in place
until April 19, 2026", shown in December with no page date. Your call: the better of dropping or noting it. Dropped
(noting would change the contract's shape), and only for closures, judged by end dates alone:
- A closure quote is dropped when it gives an end date ("until April 19, 2026", "through 4/15/2026", "from March 1 to
  April 15, 2026", or the last day of "closed April 19-22, 2026") and every end date falls in a month before the trip's.
  "to" counts only right after a date (never "due to", "prior to"); a range counts only right after "closed"/"closure"
  (not "the April 19-22, 2026 storms"); an "until" with no date ("until repairs are complete") counts as not ended.
  Each closure the quote names needs its own passed end ("FR 19 was closed until April 19, 2026. FR 75 remains closed."
  is kept), and "until April 30, 2027 or May 15, 2027" is judged by both dates.
  An end word counts only when it belongs to the closure: within 10 words after "closed"/"closure"/"closing" with no
  other clause between ("due", "because", "after", "that", "which"...) and nothing making it the start ("does not begin
  until", "will not be closed until"), so "closed due to storms that continued through
  April 19, 2026" is kept; an "or" with no date ("or completion of repairs") counts as not ended, like "until".
  And nothing in the quote may point later: any date from the trip's month on, or any year after the trip's, keeps it
  ("closed April 19-22, 2026 and May 19-22, 2027").
- And nothing in the quote's paragraph, before or after it, may say it goes on or point later ("The closure has been
  extended until further notice.", "Work continues into June 2027.").
- Start, "since", "effective" and posting dates are never ends; anything saying "until further notice", "each year",
  "annually", "seasonal", "every/next winter", "thereafter", "recurring", "again", "indefinitely", "extended", "or longer/later", "at least", "at the earliest", "no earlier
  than" or "not before" is never dropped by its dates.
- An undated closure sentence is dropped in two cases only. Either the rest of its paragraph starts "The closure" or
  "This closure" and has ended by all the rules above. Or the quote itself starts "The closure"/"This closure" and
  every dated "The/This closure" sentence on the page has ended, none of their paragraphs says it goes on or points
  later, there is at least one, and nothing between it and the quote (nor the line above it, its heading) names a
  road or trail the quote doesn't. That second case is the live one: the Forest Road 19 release says "The closure
  will limit access on FR 19…" in one paragraph and "The closure is anticipated to remain in place until April 19,
  2026…" in the next, with other sentences between. Nothing else on the page counts, so comment deadlines, "Last
  updated" lines and other roads' closures ("Forest Road 75 is closed until April 19, 2026") can't end it.
- Rules, permits and fees with old dates stay ("Effective May 1st, 2026, all overnight campers must…").

A fresh reviewer found the first version could hide closures still in force (it judged every date, and looked across
the whole page); rewritten as above, with each of its cases as a test that the first version fails. Re-checked on the
trial's saved pages: no good quote lost (103 picks before and after), though those pages hold no ended closure, so the
live Dolly Sods page is the only real example of a drop so far. The PR review (Codex and a second Claude reviewer)
found more ways to hide an open closure ("due to April 2026 flooding", "the April 19-22, 2026 storms", a different
closure in the next sentence, "until April 19, 2026 or until repairs are complete", "or longer", "has been extended",
an ended closure beside an open one in the same quote, alternative end dates, "at least until", "does not begin
until", "every winter", an extension later in the paragraph); each is now a test. The second Claude reviewer then ran
the real release and found the first version's test had joined its two paragraphs: on the real page only the dated
sentence was dropped, which is worse than showing both. Fixed with the page-wide "The closure" rule above; the test now
uses the release's own two paragraphs. From here, a rule is added only when a real page needs it.

Known limits: two-digit years ("12/17/26") aren't read; an undated closure whose ending is stated later in a sentence
that doesn't start "The/This closure" is kept. Some ended closures are still shown, the safe direction: "expires on April 30, 2026", "through Sunday, April
19, 2026", "until the end of April 2026", "April 28 - May 3, 2026".

## Trip titles and waypoints use a start's first name (2026-12-25; branch `start-names`)

A place the data names several ways was shown with every name joined ("Doyles River Falls | Doyles River Parking |
Browns Gap to ..."). Trip titles, waypoints and day labels now use its first name, as trip names already did; the
run's `start.name` keeps all the data's names. The CLI's own output files are unchanged.

## Redesign milestone 5: Stats (2026-12-25; branch `stats`)

Design: `docs/superpowers/specs/2026-12-23-redesign-design.md`. Plan: `docs/superpowers/plans/2026-12-24-redesign-m5-stats.md`.
It uses the real hike log from piece 2, not sample answers.

**Built**
- **Stats** (`#/stats`), a fourth tab: miles hiked, then every hike's elevation end to end in the colors of its days, then climbing, nights
  out, areas visited, longest day and hardest trip, then the hikes. The skyline opens at the newest hike and scrolls back through the years.
- Every total is added up from the list on the page, so they can't disagree. Unknown climbing is said, not counted as 0.
- **Edit** changes a hike's dates or how far they got; **Remove** takes it off the phone and the server. Both work with no signal.
- With no signal: the last copy, with its date, and hikes still waiting to be sent, worked out on the phone by the server's rules.
- **Saved agrees with Stats.** A trip hiked on another device is under Hiked, and one removed there isn't.
- **One server change**, added fields only: a hike's answer now says where its days ended, how far they got, and how long the whole trip is.
  Without it, changing only the dates of a hike with moved camps put the camps back.

**Measured** (laptop, throwaway servers with copies of real trips)
- Six real trips in four areas, one with moved camps, one stopped early, two from before trips had levels: 82.8 miles, 14,874 ft, 8 nights,
  longest day 7.7 mi. The page, the server's totals and the trips' own pages agree, and the sums were checked by hand.
- The phone's numbers for a hike not sent yet are within 1 m and 1 ft of the server's, in six kinds of hike. A test holds them together.
- 300 hikes open in 61 to 74 ms. The most one person can have is 1,000.
- Two people on a beta server: neither sees the other's hikes, nothing on Friends mentions them, and after one signs in on the other's phone
  nothing of the first person's showed at any moment, with or without a signal.

**My calls, easy to change**
- With no signal and no copy yet, the hikes on the phone are listed but no totals are shown: part of a history would add up wrong.
- The skyline covers at least 1,000 ft of height, so a flat hike looks flat.
- In the first moment after opening, before the server says who is signed in, Saved shows the hikes of whoever used the phone last, so that
  cards don't jump. Stats waits, and so does Saved on a phone more than one person has signed in on.

**Found while building**
- A hike changed while its older version was being sent was marked as sent, so the change would have been lost.
- On a slow signal the kept copy didn't show until the server's whole list had arrived.
- The Friends tab didn't appear on Explore when the server took a moment to say it was the beta. That was there since milestone 4.
- A server's reason for refusing a hike was put on Saved as HTML. It's text now.

**Review.** An independent reviewer found 11 problems (1 critical, 3 important, 7 minor). All are fixed, nearly all shown by a failing test first.
The critical one: a hike removed with no signal came back when the signal did, because the server's list, read just before, arrived last.
It never showed on the laptop's fast connection; the reviewer slowed the network down and saw it every time. The important ones:
- "Not sent yet" could stay for ever when the server was back but the phone's network had never said it was gone (a VPN switched on again);
- changing a hike twice with no signal could undo the first change, when its trip wasn't on the phone;
- a form being filled in on the very first visit was emptied when the signal returned.

The minor ones: an error lay over the Save button on a small phone; the hardest trip didn't say that some hikes have no known difficulty; a
hike the server refused was said to be waiting; the keyboard's place was lost after saving; and Edit and Remove didn't say which hike.

**PR 30 review.** Codex found nothing. A second Claude reviewer found one problem, fixed with a test that failed first: on a phone two people use,
one could briefly see the other's hikes when the hike log couldn't be read, because the app took that for having no server. The same happened when
the server answered but wouldn't say who was signed in. The last person's hikes now show only when there's no server to ask.
GitHub's Python tests failed once: the hike fixture's test searched for its trips again, and the test grid has loops that are equally good, so Linux
picked another one than a Mac. It now starts from the stored trips.

**Known gaps**
- Not tried on a real phone.
- A trip planned before the redesign has no name on the server. On a phone where it isn't saved, Stats calls it by its start ("Loop from Bear
  Rocks Trailhead"), while its own page works out a name from its trails.
- A hike edited from "stopped early" to "all of it" on a device without the trip, when its camps had been moved, gets one long last day.
- The heights under the skyline come from about 120 points a hike, so a sharp summit can be a few feet higher than written.

## Trips to a searched place, and nearby trails (2026-12-26; branch `place-trips`)

Found by the web app's session on a private copy of the Smokies data: picking Alum Cave searched all 467 starts in
the park, offered 22.6, 25.9 and 56 mi trips for a 5–10 mi day hike, said "no mapped trail reaches it" (the trail goes
right past it), and "Alum Cave Bluffs" found nothing.

- **The trail stops at the place.** OpenStreetMap maps Alum Cave as a vertex in the middle of the 4.9 mi Alum Cave Trail
  edge; the engine only stopped at junctions, so it snapped 1,143 m away. `destination.with_stop` gives a copy of the
  area graph with that one edge split at the way's own vertex (both halves keep `osm:way/<id>`, no point added or
  moved); the area's graph is never changed. Copies are kept per area graph (at most 4). `plan_trip`, the trailheads
  and finishes endpoints and the feed use it. Saved trips still retrace: a node that isn't a junction is walked through
  on the same way. Run notices now find a trip's ways by way id, not edge key.
- **The feed to a place** searches only the starts that can reach it and back within the miles asked for, nearest by
  trail first, and leaves out trips outside those miles. Then **nearby trails**: starts within 5 mi in a straight line,
  searched without the place, `"nearby": true`, always after the trips to it (waiting trips are placed first).
  The feed answer has `destination` for the app's heading and map. Shape in the contract, "A feed to a place".
- **Search** falls back to names matching all words but one when nothing matches every word, with `close: true`.

Real check, Smokies, Alum Cave (node/1223761245), day hike:
- 5–10 mi: 36 starts (2 to it + 34 nearby) in 12 s, instead of 467. One trip to it, 9.8 mi; 18 nearby trips
  (Chimney Tops, Road Prong, Appalachian Trail…). No fallbacks.
- 1–5 mi: the 4.6 mi out and back to the bluffs, which never showed before; 24 nearby trips.
- "Alum Cave Bluffs": close, Alum Cave (Cliff, Tennessee) first.

Known limits: a place within 400 m of a trail but not one of its vertices still goes to the nearest junction or vertex,
whichever is nearer; nearby trips from junction starts with no name still show no start name (as before).

Independent review (opus): nothing Critical. Fixed, each with a test that failed first:
- Updating a saved trip to a place inside a trail said the trail was missing: the update now follows it on the graph
  split at the place.
- A finished feed kept its split copy of the area graph for an hour: it lets go of it (cached feeds too), and an area
  keeps at most 2 split copies.
- The split copies' cache is locked (request threads, plan jobs and the feed worker share it), and only real splits
  are kept, so made-up refs can't push them out.
- Close names: areas are ranked and at most 100 looked at ("Great Smoky Mountians National Park" finds the park, 1.4 s).
Owner's reviewer, at 479f8b3: the "No trip ... reaches it" note was false when a level, a type or an avoided trail
left the trip out (an easy 1–5 mi feed to Alum Cave; the 4.6 mi trip is moderate). It now reads "No trip to Alum Cave
that fits your settings was found within 1–5 mi." **Merge order: the beta server waits for the app side** (the app on
main doesn't read `nearby` or `close`, so Explore would title nearby trips "To Alum Cave").
Known limits from that review: localities and hamlets aren't split (3 of 191 in the Smokies, e.g. Ravensford, 60 m from
the trail, 416 m from a junction); an update whose newer data redraws the trail without the saved turnaround point says
"missing: <trail>" though the trail is there (it does refuse the update); close names are weak for typos ("Angles
Landing" puts Landing, New Jersey first; "Yosemitee National Park" starts with Yellowstone).
Deferred minors: a saved half of a split way rates unknown in a mixed segment's terrain (never harder than the data);
the feed's list of starts that can reach a place ignores no_roads/avoid (only costs search time).

## Redesign milestone 6 — Found on the web, and searching a place (built 2026-12-26; awaiting your check)

Plan: `docs/superpowers/plans/2026-12-26-redesign-m6-connect.md`. The last milestone of the redesign.

**Built**
- **Before you go has "Found on the web"**: sentences copied from official pages, then "Local news, not official". Each is in
  quotation marks under the page it's on, with a link, the site, and the page's date or "page date unknown". It says what
  nothing was found about ("There may still be some."), and the page still ends with what is unknown.
- **You pick the month you're going** (this one or the next 11), and "Check again" asks for a fresh check, once an hour for an
  area. While a check runs (about a minute) the page says so and keeps the earlier answer in sight.
- **A saved trip keeps the last answer** with its month and date, for offline. Two changes to a saved trip at the same moment
  (a camp, the park's notices, a web answer) no longer undo each other.
- **The web is asked only** when Before you go opens and once after a save: each check uses 2 of the 900 searches a month, and
  the chat's model. The trip page's row counts what is already known ("On the web: 1 line about closures, 4 more").
- **Searching a place looks like that place**: its name is the heading, with its area under it, and "Search all of ... instead".
  Trips to it come first, then "Trails near ...". A name that only comes close is said to be that. The server half is
  PR 32, described in the section before this one.
- **The results keep their address** (`#/results/<id>`), so a reload stays on them. **A saved trip is recognized** when another
  search finds it again. The tab bar keeps the keyboard focus. Typing on Search before the areas have loaded isn't interrupted.
- Server: a web answer says whether its check is still going (`checking`; contract section 3).

**Checked on real data** (both branches together, throwaway server, real search and model, 6 searches used)
- "alum cave bluffs", day hike under 5 mi: the 4.6 mi out and back to Alum Cave first, then Chimney Tops, Road Prong and
  others near it. Before, it was the whole park, with trips up to 56 mi.
- Web lines: Great Smoky Mountains 2 (nps.gov: a permit and reservation for all backcountry camping, the fee), Zion 8,
  Dolly Sods 6 (fs.usda.gov, page dated Apr 23, 2026). 25 to 66 s each.

**Review.** A fresh reviewer found nothing critical, 4 important and 11 minor problems, all proven; all fixed test-first.
- Important: the month picker closed when the first answer arrived (the pick was lost); a save's own check could put another
  month's lines in the trip's copy; the trip page was redrawn under a finger when an answer landed; a trip deleted while it was
  being saved again came back (older than this milestone; in the beta it could have come back shared with friends).
- Minor: "Check again" was a dead end after a lost connection; three more places could undo another change to a saved trip; an
  update to newer trail data dropped the web lines; an empty answer hid lines read before; stepping through months by keyboard
  asked for each; "it carries on" was said when the server was gone; "1 closure" is now "1 line about closures"; two walks of
  the same length from one start were taken for one trip; going back to older results during a search showed the new ones;
  plain words for results that are gone; keyboard focus and screen readers.
- Found while fixing those: a tab tapped while Saved was still reading its list was undone; a message said on opening an address
  was wiped when the area's trails loaded. Both older than this milestone, both fixed.

**PR 33 review.** Codex found that two different walks from one start could be taken for one saved trip: only the edges of the
area they cover were compared. Fixed test-first: every point of each line must now lie on the other, and the camps must be the
same places (two loops walked in the other order have the same ground and miles, but other camps). No two of 48 stored real
trips were confused before. On 74 trips from feeds in Dolly Sods, the Smokies and Zion, each is found by its own card only.
The second reviewer tried 183 real trips and couldn't make that happen either, and found two small things: typing on while an
answer was on its way could say "Nothing is called ..." about the new text, and "Check again" lost the keyboard focus when no
check had worked yet. Both fixed. Found next to the first one: an older search that failed hid the newer one's answer.

**After the first try on a phone.** Searches took 9 to 12 s once, with nothing on screen to say so. A search that takes longer than
half a second now says "Searching for ...", over the earlier results. The slowness itself is the server's part (`search-fixes`).

**Known gaps**
- Not tried on a real phone.
- Some Zion lines are for commercial guides, or have the wrong subject (a fine for hiking without a permit is under "Fee"). The
  words and the link are right; choosing them is the server's part.
- A search of the web is by area, not by trail, so a line can be about another part of the park.
- The month you pick is kept with a saved trip, but not for an unsaved one after a reload.

## Search fixes: named spots on a trail, what does exist, looser wording, speed, no search text in logs (2026-12-27; branch `search-fixes`)

From the owner's phone test of the Alum Cave search (five findings; the "Searching…" line is the web session's, branch
`searching-line`).

**What changed**
1. *Named spots on a picked trail.* Picking the Alum Cave Trail found no 1–5 mi trip: its first junction is 4.85 mi
   in. The trail is now split at each named cliff, viewpoint, arch, peak, saddle or valley within 50 m of its line in
   the index, and the feed adds out-and-backs to each from their 3 nearest starts. A trip counts as one to a spot only
   when it turns around there, and is weighed for near-copies only against trips to that spot.
2. *Say what does exist.* With no trip to the place, a second note says the shortest trip the search found, or the
   shortest way there and back from a trailhead, or that no trailhead reaches it on mapped trails.
3. *Looser wording.* Misspelled words ("allum"), real words typed for others ("angles"), plurals, a place's kind
   ("bluffs" for a cliff), where it is (its state, park or wilderness), and Mt/Mount, Mtn/Mountain either way.
4. *Speed.* A search made one sqlite call per matching name (4,085 for "alum cave bluffs") and ranked every name holding
   a common word (65,866 index reads for "... smoky mountains"). Now a few statements, area names matched in memory,
   rare words only ranked, shapes in one call, and name groups read only outlines whose boxes touch.
5. *No search text in logs.* uvicorn's own access log (`data/logs/server.out.log`) wrote each request's query string,
   so what people searched for. It's off (`access_log=False`); the app's `access.log` already has who, route and
   status, never queries. **The existing server.out.log still holds 41 searches from before**: yours to clear.

**Real checks** (main's data, a private runs folder)
- Alum Cave Trail, day hike 1–5 mi: Arch Rock out and back 2.7 mi, Inspiration Point 3.9 mi, Alum Cave 4.6 mi, then 24
  nearby (was: no trip). 5–10 mi: the one 9.8 mi trip (it showed three times, under three spot names, until a spot
  trip had to turn at its spot). 13–18 s, 42 starts.
- Alum Cave, 1–3 mi: "No trip to Alum Cave that fits your settings was found within 1–3 mi." and "The shortest way
  there and back from a trailhead is 4.6 mi."
- Search: "alum cave bluffs smoky mountains", "allum cave bluffs", "alumn cave bluffs", "alum caves bluffs", "alum cave
  bluff" all put Alum Cave (TN) first; "Angles Landing" finds Angels Landing; "Yosemitee", "Zion Natonal Park", "Great
  Smoky Mountians National Park" find the parks. 0.01–0.07 s each (warm); "big" 1.05 s -> 0.07 s, "trail" 0.64 s ->
  0.06 s.
- The slow searches: reproduced locally at up to 5.5 s while the Smokies graph built and 2.9 s during a Zion feed
  (0.03 s idle). After the fix: 0.8 s during the feed. A probe showed planning never holds the interpreter for 0.2 s, so
  the likeliest cause of the phone's 9–12 s is the index reads above hitting a 23 GB file not yet in memory just after
  the server restarted. Not proven: it couldn't be made to happen again on demand.

**Review fixes** (one opus reviewer; no Critical)
- "Mt" was rewritten to "Mount" before searching, so a name that really says "Mt. Sanitas Trail" came back only
  "close": both forms are now searched (`FORMS`).
- Each start of a feed to a trail looked the trail's spots up again on the already-split graph (a pyproj transformer
  per place): the split copy now answers for its own places, and transformers are kept per thread.
- A trailhead searched for several spots and the trail was counted once per search in "N trailheads ran out of search
  time" and the like, which could name more trailheads than the area has: counted once per trailhead now.
- The search caches were keyed by file path only, so an index rebuilt at the same path kept the old area ids. Keyed
  now by the database the connection reads (path and its build stamp, read through the connection), so a connection
  opened before the rebuild keeps the old key (Codex, PR 35).
- A full match of common words ("bear creek trail") is ranked again when at most 5,000 names have every word (it was
  judged by the commonest single word).

- From the web session's run of the branch: "alum cave bluffs" put Alum Cave Trail 6th, after Alum Bluff in Oklahoma
  and Florida (close names tied on words now put those within about 20 km of the best match first: 2nd); "alum cave"
  put Alum Cave Hollow Nature Preserve above the cliff named exactly Alum Cave (an exact-name trail, peak or other
  feature now comes after parks but before other areas; towns and hamlets still come after the areas).

**Known limits**
- "mt leconte" finds Mount LeConte in California: OpenStreetMap names the Smokies peak "Mount Le Conte".
- "alum cliff bluffs" puts the two Alum Bluffs and Alum Cliffs (Ohio) before Alum Cave (4th).
- "inspiration point smokies": "smokies" isn't in the park's name, so it says nothing about where.
- When more than 5,000 names have every word, places are looked up unranked: "trail" alone gives the first matches.
- Area names are split into words in Python, close to the name index's own rules; letters it folds and Python doesn't
  (ø, ł) differ: "bodker" no longer finds an area "Bødker".

## Chat: asking for an easy day or trip is a change (2026-12-28; branch `chat-levels`)

From a friend's phone: "Can you make all of day 3 easy" and then "Make the whole trip easy" both got "I can't change
the difficulty ... levels are determined by the route's characteristics". The chat can do both (per-day level targets
and the trip level, since the per-day difficulty work); the local model (qwen3:14b) refused.

- `plain_level_ask` reads a message that only asks for a level; when the model's answer has no usable proposal (it
  refused, asked "would you like me to?", or proposed per-day easy targets that didn't fit the trip's miles), the chat
  proposes the level change itself. Questions and mixed requests stay with the model.
- The prompt now says a named level is always a change it can make, also asked as a question, while "make it easier"
  (no level) is still a question back.
- 6 new chat eval cases (the phone's two wordings, "could you make this trip moderate?", "make every day easy", "please
  make day 2 easy", and "is day 3 easy?" staying an explanation).

**Checks** (qwen3:14b, the live model): the level cases 30/30 over three runs (were 3/6 on the first try). Full eval
41/47; its 6 failures (shorter/longer day by camps, one night, a misspelled trail, less climbing) fail on main too
(main: 34/41, 7 failures, including trip-level).

**Review fixes** (one opus reviewer; no Critical): the patterns ran three space runs in a row, so a long message of
spaces could take seconds (the message's spaces are now collapsed first, with a timing test); "make it easy" was read
as the whole trip though "it" may be the day just talked about (left to the model now); "make every day easy" also
clears the days' own targets; "the last day", "days 2-3" and "the whole thing, please" are read too.

**Known limits**: the app's own words for these replies are fixed, not the model's; per-day easy targets on a long
trip can still conflict with the trip's total miles when asked for one day (the proposal then says why).
