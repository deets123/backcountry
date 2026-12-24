// Small hand-built trips for tests. Not real places: the names only exercise the wording rules.
import type { Camp, Candidate, Day, Rating, RouteFeature, Run } from "../types";

export const MI = 1609.344;

export const rating = (over: Partial<Rating> = {}): Rating =>
  ({ level: "moderate", reasons: [], effort: 80, steep: null, tagged: [], untagged_share: 0, ...over });

export function feature(kind: string, mile: number, name: string | null = null): RouteFeature {
  return { source: "osm:node/1", kind, name, lat: 39, lon: -79, tags: {}, meta: { timestamp: null, version: null }, url: null, dist_m: mile * MI, off_m: 10 };
}

/** A trip of `miles`, with camps at the given miles (one day more than camps). A point every tenth of a mile. */
export function trip(miles: number, campMiles: number[] | null, over: Partial<Candidate> = {}): Candidate {
  const n = Math.round(miles * 10);
  const d_m = Array.from({ length: n + 1 }, (_, i) => (i * miles * MI) / n);
  const z_m = d_m.map((_, i) => 1000 + 60 * Math.sin(i / 8));
  const at = (m: number): [number, number] => [-79.4, 39 + m / 111195.08];
  const ends = campMiles ? [...campMiles, miles] : [];
  const days: Day[] = ends.map((e, i) => {
    const a = (i ? ends[i - 1]! : 0) * MI;
    return { index: i + 1, start_m: a, end_m: e * MI, length_m: e * MI - a, gain_ft: 1000 * (i + 1), loss_ft: 500, rating: rating(),
      start_label: i ? `Camp ${i}` : "Start", end_label: i === ends.length - 1 ? "End" : `Camp ${i + 1}` };
  });
  const camps: Camp[] = (campMiles ?? []).map((m, i) => ({ index: i + 1, dist_m: m * MI, lat: at(m * MI)[1], lon: -79.4, on_source: "osm:way/1",
    on_name: "Red Creek Trail", nearby: [], note: "camp_location: unverified", pinned: false, site: null, nearest_water: null }));
  const spans = days.length ? days : [{ index: null, start_m: 0, end_m: miles * MI, length_m: miles * MI, gain_ft: 900, loss_ft: 900 }];
  return {
    index: 1, kind: "loop", length_m: miles * MI, gain_ft: 6000, loss_ft: 6000, road_m: 0, last_resort_m: 0, repeated_m: 0, penalty: 0,
    segments: [{ label: "Red Creek Trail", highway: "path", is_road: false, last_resort: false, length_m: miles * MI, sources: ["osm:way/1"] }],
    geometry: { type: "LineString", coordinates: d_m.map(at) },
    pieces: spans.map((s) => ({ name: `Day ${s.index}`, start_m: s.start_m, end_m: s.end_m, length_m: s.length_m, gain_ft: s.gain_ft, loss_ft: s.loss_ft,
      day: s.index, points: d_m.filter((d) => d >= s.start_m - 1 && d <= s.end_m + 1).map((d) => [...at(d), 1000] as [number, number, number]) })),
    waypoints: [{ name: "Start", desc: "Bear Rocks Trailhead", lat: 39, lon: -79.4, dist_m: 0, ele: null, kind: "start" }],
    plan: campMiles ? { nights: campMiles.length, daily_min_m: 1, daily_max_m: 99 * MI, max_gain_ft: null, days, camps, ok: true, violations: [], notes: [], penalty: 0 } : null,
    features: [], profile: { d_m, z_m }, title: "t", description: "d", notes: [], level: "moderate", ...(campMiles ? {} : { rating: rating() }), ...over,
  };
}

/** `miles` in all: half of them out along one line, then back over the same ground. */
export function outAndBack(miles: number, campMiles: number[] | null, over: Partial<Candidate> = {}): Candidate {
  const c = trip(miles, campMiles), n = Math.round(miles * 10);
  const at = (i: number): [number, number] => { const m = (i * miles) / n; return [-79.4, 39 + (Math.min(m, miles - m) * MI) / 111195.08]; };
  return { ...c, kind: "out_and_back", geometry: { type: "LineString", coordinates: Array.from({ length: n + 1 }, (_, i) => at(i)) }, ...over };
}

export function runOf(c: Candidate, over: Partial<Run> = {}): Run {
  return { run_id: "r1", region: "dolly_sods", request: { trailhead: "bear_rocks", total: [18, 26], daily: null }, generated_at: "",
    start: { node: 1, how: "trailhead bear_rocks", snap_m: 0 },
    search: { loops_found: 1, lollipops_found: 0, stems_tried: 0, via_pairs_tried: 1, scored: 1, seconds: 1, widened: false, truncated: false,
      avoided_edges: 0, notes: [], must_visit_notes: [] },
    candidates: [c], data_sources: [{ name: "OpenStreetMap via Overpass API", retrieved_at: "2026-10-13", attribution: "© OSM" }],
    known_gaps: ["permits: not checked"], diff: null, ...over };
}
