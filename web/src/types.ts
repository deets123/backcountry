// The piece-1 API's JSON shapes, field names as the API sends them.
export type SearchResult =
  | { kind: "region"; id: string; name: string; type_label: string; state: null }
  | { kind: "area" | "place"; ref: string; name: string; type_label: string; state: string | null;
      bbox: [number, number, number, number]; center: [number, number] }
  /** A short name touching areas share ("Zion": the park and nearby wilderness), opened together. */
  | { kind: "group"; refs: string[]; name: string; type_label: string; state: string | null;
      bbox: [number, number, number, number]; center: [number, number] };
/** Who is signed in: in the private beta, the friend's Tailscale login and name (GET /api/me). */
export interface Me { beta: boolean; login: string | null; name: string | null }

export interface RecentArea { id: string; name: string; type_label: string | null; state: string | null; bbox: Region["bbox"] }
export interface AreaStatus {
  status: "ready" | "preparing" | "queued" | "trails" | "failed" | "unknown"; message: string | null; name?: string; bbox?: Region["bbox"];
}
export interface AreaOpened { area_id: string; name: string; status: AreaStatus["status"]; message: string; bbox: Region["bbox"] }

export interface Region {
  id: string; name: string; crs: string;
  bbox: { south: number; west: number; north: number; east: number };
  osm_retrieved_at: string | null; dem: boolean; usfs: boolean; trailheads: number;
}

export interface Trailhead {
  id: string; name: string | null; node: number | null; source: "yaml" | "data"; verified: boolean;
  in_graph: boolean; lat: number | null; lon: number | null; component: string | null;
  usfs?: string | null; note?: string | null; kinds?: string[]; snap_m?: number;
  /** With a destination: trail distance from here to it (null: can't reach it). */
  to_destination_m?: number | null;
}
export type TripType = "loop" | "lollipop" | "out_and_back" | "one_way" | "any";
/** A trailhead a one-way trip can finish at (GET /regions/{id}/finishes). */
export interface Finish {
  id: string; name: string | null; node: number; lat: number | null; lon: number | null; source: "yaml" | "data" | null;
  verified: boolean; length_m: number; gain_ft: number | null; loss_ft: number | null; straight_line_m: number;
}
/** A searched place the trip goes to and through. */
export interface Destination { ref: string; name: string; center: [number, number] }

export interface TrailProps {
  name: string | null; highway: string; is_road: boolean; last_resort: boolean; source: string;
  length_m: number; component: string; key: string;
}
export interface TrailFeatureCollection {
  type: "FeatureCollection"; attribution: string;
  features: { type: "Feature"; geometry: { type: "LineString"; coordinates: [number, number][] }; properties: TrailProps }[];
}

export interface MapFeature {
  source: string; kind: string; name: string | null; lat: number; lon: number;
  tags: Record<string, string>; meta: { timestamp: string | null; version: number | null }; url: string | null;
}
export interface FeaturesInView {
  camp_sites: MapFeature[]; water_points: MapFeature[];
  streams: { source: string; kind: string; name: string | null; coords: [number, number][]; url: string | null }[];
}

export interface GenerateRequest {
  trailhead: string; total: string | [number, number]; nights?: number | null; daily?: string | [number, number] | null;
  max_gain_day?: number | null; type?: TripType; count?: number; no_roads?: boolean;
  road_weight?: number; repeat_weight?: number; camps?: string[]; camps_at_sites?: boolean;
  must_visit?: string[]; avoid?: string[]; direction?: "cw" | "ccw" | null;
  days?: DayTarget[]; level?: Level | null; destination?: string | null; finish?: string | null;
  /** Stay off trails tagged as needing a permit (OpenStreetMap access/foot=permit). */
  avoid_permit?: boolean;
}

/** One dated, sourced statement about a permit, fee, closure or rule (notices.py). Nothing concludes anything. */
export type NoticeKind = "closure" | "permit" | "ticket" | "camp" | "fee" | "rule" | "caution" | "info" | "unknown";
export interface Notice {
  kind: NoticeKind; text: string;
  /** What it is attached to ("trail: Angels Landing Trail", "start: …", "destination: …", "camp 1", "park"). */
  applies_to: string | null;
  /** True when it names something on this route; park-wide otherwise. */
  matched: boolean;
  source: { name: string | null; ref: string | null; as_of: string | null; checked_at: string | null } | null;
  links: string[];
}
/** GET /api/regions/{id}/notices: the park's current notices, park-wide. */
export interface ParkNotices {
  configured: boolean; park: { code: string; name: string } | null; pending: boolean; stale: boolean; error: string | null;
  checked_at: string | null; notices: Notice[];
  /** Recreation.gov's listings for the area (permits and tickets), when the server has them. */
  rec?: { configured: boolean; pending: boolean; error: string | null; checked_at: string | null; count: number };
}
/** GET /api/runs/{id}/notices?candidate=n: a saved trip's notices re-matched against the park's current data. */
export interface RunNotices { notices: Notice[]; pending: boolean; checked_at: string | null }

// --- permit facts from the web (contract section 3), field for field ---
export type WebKind = "permit" | "closure" | "rule" | "fee";
/** One sentence, word for word as its page has it. Its address and date come from the search, never from a model. */
export interface WebItem { kind: WebKind; quote: string; title: string; site: string; url: string; source: "official" | "news"; /** The page's own date; null when it gives none. */ page_date: string | null }
export interface WebNotices {
  status: "off" | "pending" | "ready" | "failed"; month: string; /** The day its pages were read; null when none were yet. */ checked_at: string | null; message: string | null;
  /** A check for this area and month is waiting or running. */ checking: boolean;
  /** Whether a line of each kind was found. False never means there is none. */ found: Record<WebKind, boolean>; items: WebItem[];
}

export type Level = "easy" | "moderate" | "hard" | "strenuous";
export interface DayTarget { day: number; level?: Level | null; miles?: [number, number] | null; max_gain_ft?: number | null; max_grade_pct?: number | null }
export interface Steep { grade_pct: number; start_m: number; end_m: number }
export interface TerrainInterval { start_m: number; end_m: number; reason: string | null; sources: string[] }
export interface Rating {
  level: Level | null; reasons: string[]; effort: number | null; steep: Steep | null;
  tagged: TerrainInterval[]; untagged_share: number;
}

export interface Segment { label: string; highway: string; is_road: boolean; last_resort: boolean; length_m: number; sources: string[] }
export interface Piece { name: string; points: [number, number, number | null][]; start_m: number; end_m: number; length_m: number; gain_ft: number | null; loss_ft: number | null; day: number | null }
export interface Waypoint { name: string; desc: string; lat: number; lon: number; dist_m: number; ele: number | null; kind: "start" | "end" | "camp" | "junction" }
export interface Day { index: number; start_m: number; end_m: number; length_m: number; gain_ft: number | null; loss_ft: number | null; start_label: string; end_label: string; rating?: Rating | null }
export interface NearbySite { source: string; kind: string; name: string | null; url?: string | null; distance_m: number }
export interface Camp {
  index: number; dist_m: number; lat: number; lon: number; on_source: string; on_name: string | null; nearby: NearbySite[];
  note: string; pinned: boolean; site: string | null;
  nearest_water: { source: string; kind: string; name: string | null; distance_m: number } | null;
  moved?: boolean;
}
export interface Plan {
  nights: number; daily_min_m: number; daily_max_m: number; max_gain_ft: number | null; days: Day[]; camps: Camp[];
  ok: boolean; violations: string[]; notes: string[]; penalty: number;
}
/** One re-checked setting change that clears every miss (planning.suggest_fix). */
export interface Suggestion { text: string; days: DayTarget[] }
export interface RouteFeature extends MapFeature { dist_m: number; off_m: number; day?: number | null }
export interface Candidate {
  index: number; kind: "loop" | "lollipop" | "out_and_back" | "one_way"; length_m: number; gain_ft: number | null; loss_ft: number | null; road_m: number;
  last_resort_m: number; repeated_m: number; penalty: number; segments: Segment[];
  geometry: { type: "LineString"; coordinates: [number, number][] }; pieces: Piece[]; waypoints: Waypoint[];
  route?: { nodes: number[]; keys: string[] };  // OSM nodes and graph edges walked: to follow it on newer data
  plan: Plan | null; features: RouteFeature[]; profile: { d_m: number[]; z_m: (number | null)[] } | null;
  title: string; description: string; notes: string[];
  /** The trip's name by the server's rule; trips planned before it have none (tripname.ts makes the same one). */
  name?: string | null;
  /** Runs saved before levels existed have none of these. */
  level?: Level | null; rating?: Rating | null; terrain?: TerrainInterval[]; suggestion?: Suggestion | null;
  /** One way: where it ends. Out and back: the node it turns at. (Runs before this piece have neither.) */
  finish?: { node: number; lat: number; lon: number; name: string | null } | null; turnaround?: number | null;
  /** "Before you go": permits, fees, closures and rules, ending with the unknown line. Runs saved earlier have none. */
  notices?: Notice[];
}
export interface Run {
  run_id: string; region: string; request: GenerateRequest & { total: [number, number]; daily: [number, number] | null };
  generated_at: string; start: { node: number; how: string; snap_m: number };
  search: { loops_found: number; lollipops_found: number; stems_tried: number; via_pairs_tried: number; scored: number;
    seconds: number; widened: boolean; truncated: boolean; avoided_edges: number; notes: string[]; must_visit_notes: string[];
    /** The searched place every trip went to and through, when there was one. */
    destination?: { name: string; kind: string; center: [number, number]; note: string | null } | null;
    /** The park's notices hadn't been fetched yet when this was planned: ask /runs/{id}/notices until it clears. */
    notices_pending?: boolean };
  candidates: Candidate[];
  data_sources: { name: string; retrieved_at: string | null; attribution: string }[];
  data_cut?: string | null;  // generated areas: the extract date the trip was planned on
  known_gaps: string[]; diff: string | null;
  difficulty_rules?: DifficultyRules;
  partial?: boolean;  // the first trips found while the search goes on (not saved)
  copied_from?: { name: string } | null;  // a friend's trip saved as a copy
}
export interface PlanJob { status: "searching" | "done" | "failed" | "cancelled"; run: Run | null; message?: string | null; field?: string | null }
export interface DifficultyRules {
  version: number;
  scales: Record<"day_hike" | "backpacking", { cutoffs: [number, number, number] }>;
  steep: { window_m: number; tag_pct: number; raise_pct: number };
  terrain: { min_m: number; sac_scale: Record<string, string>; trail_visibility: Record<string, string> };
}
export interface ApiErrorBody { error: string; field?: string }

export interface ChatProposal { request: GenerateRequest; changes: string[] }
export interface ChatAnswer { reply: string; kind: "change" | "explain" | "unclear"; proposal: ChatProposal | null; note: string | null; withheld: string | null; model: string }
export interface ChatMessage {
  role: "user" | "assistant"; text: string; /** The trip it's about: `<run_id>-<n>`. */ tripKey: string;
  proposal?: ChatProposal | null; note?: string | null; withheld?: string | null;
  /** A suggested change: offered, being looked for, answered (the trip is in the next message), or not. A found trip: "found". */
  status?: "open" | "searching" | "ran" | "failed" | "dismissed" | "found";
  problem?: string;  // why a search failed
  found?: Run;
}

// --- the area feed (contract section 1), field for field ---
export interface FeedRequest {
  kind: "day_hike" | "backpacking"; nights: number | null; daily: [number, number] | null; total: [number, number] | null; levels: Level[];
  type: "any" | "loop" | "lollipop" | "out_and_back"; max_gain_day: number | null; no_roads: boolean; avoid_permit: boolean; camps_at_sites: boolean;
  must_visit: string[]; avoid: string[]; destination: string | null;
}
export interface FeedDay {
  index: number; length_m: number; gain_ft: number | null; loss_ft: number | null; level: Level | null;
  line: [number, number][]; /** [meters from the trip's start, feet]; feet are null where unknown. */ profile: [number, number | null][];
}
export interface FeedTrip {
  trip_id: string; name: string; kind: Candidate["kind"]; length_m: number; gain_ft: number | null; loss_ft: number | null; nights: number; level: Level | null;
  start: { name: string | null; lat: number; lon: number }; days: FeedDay[]; misses: string[];
  /** In a search for a place: this one doesn't go to it, it starts near it. Every trip to the place comes before these. */
  nearby?: boolean;
}
export interface FeedPage {
  feed_id: string; region: string; region_name: string; status: "searching" | "paused" | "done" | "failed"; page: number; trips: FeedTrip[];
  pages_ready: number; more: "yes" | "no" | "maybe"; starts: { searched: number; total: number }; notes: string[]; message: string | null;
}

// --- friends (private beta) ---
export interface Person { login: string; name?: string }
export interface FriendsList { friends: Person[]; incoming: Person[]; outgoing: Person[] }
export interface TripSummary { region: string; kind: string; length_m: number; gain_ft: number | null; days: number }
/** One of my trips on the server ("My trips"); summary is null when its plan is no longer on the server. */
export interface MyTrip { trip_id: string; run_id: string; n: number; name: string; visible: boolean; saved_at: string; summary: TripSummary | null }
export interface FriendTripItem { trip_id: string; owner: Person; name: string; saved_at: string; summary: TripSummary }
/** A friend's shared trip: that one route option, nothing else of their plan. */
export interface FriendTripView {
  trip_id: string; owner: Person; name: string; region: string; data_cut: string | null;
  data_sources: Run["data_sources"]; known_gaps: string[]; candidate: Candidate;
}

// --- the hike log (docs/superpowers/specs/2026-12-23-redesign-backend-contract.md, section 2) ---
/** Each point is [meters from the trip's start, feet]; feet are null where the elevation is unknown. */
export interface LoggedDay { index: number; length_m: number; gain_ft: number | null; profile: [number, number | null][] }
export interface LoggedHike {
  hike_id: string; name: string; region: string | null; region_name: string; kind: Candidate["kind"]; level: Level | null;
  started_on: string; finished_on: string; nights: number; complete: boolean; length_m: number; gain_ft: number | null; days: LoggedDay[];
  /** As they were sent: how far they got when they stopped early, and where the days ended when camps were moved. */
  walked_m: number | null; day_ends_m: number[] | null;
  /** The trip it was planned as, all of it. */
  trip: { run_id: string; candidate: number; available: boolean; length_m: number };
}
export interface HikeLogAnswer {
  hikes: LoggedHike[];
  totals: { hikes: number; length_m: number; gain_ft: number; gain_unknown: number; nights: number; areas: number; longest_day_m: number | null; hardest: { hike_id: string; level: Level } | null };
}
