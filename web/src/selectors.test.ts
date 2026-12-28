import { describe, expect, it } from "vitest";
import { currentCandidate, dayBox, onlyWeb, openTripId, planRegion, resultsBox, runBox } from "./selectors";
import { MI, trip } from "./fixtures/trip";
import type { SavedTrip } from "./offline/db";
import { INITIAL } from "./store";
import type { Candidate, Run } from "./types";

const M_PER_DEG = 111195.08;
const cand = { index: 1, kind: "loop", length_m: 3000, gain_ft: null, loss_ft: null, road_m: 0, last_resort_m: 0, repeated_m: 0, penalty: 0,
  segments: [{ label: "T", highway: "path", is_road: false, last_resort: false, length_m: 3000, sources: ["osm:way/1"] }],
  geometry: { type: "LineString", coordinates: [[-79.4, 39], [-79.4, 39 + 3000 / M_PER_DEG]] }, pieces: [], waypoints: [], features: [],
  profile: { d_m: [0, 3000], z_m: [null, null] }, title: "t", description: "d", notes: [],
  plan: { nights: 1, daily_min_m: 0, daily_max_m: 1e9, max_gain_ft: null, ok: true, penalty: 0, notes: [], violations: [],
    days: [{ index: 1, start_m: 0, end_m: 1500, length_m: 1500, gain_ft: null, loss_ft: null, start_label: "Start", end_label: "Camp 1" },
           { index: 2, start_m: 1500, end_m: 3000, length_m: 1500, gain_ft: null, loss_ft: null, start_label: "Camp 1", end_label: "End" }],
    camps: [{ index: 1, dist_m: 1500, lat: 39, lon: -79.4, on_source: "osm:way/1", on_name: "T", nearby: [], note: "camp_location: unverified", pinned: false, site: null, nearest_water: null }] },
} as unknown as Candidate;
const run = { run_id: "r1", candidates: [cand, { ...cand, index: 2 }] } as unknown as Run;

describe("selectors", () => {
  it("names the trip that is open, or null outside the trip view", () => {
    expect(openTripId({ ...INITIAL, run, selected: 2, view: "trip" })).toBe("r1-2");
    expect(openTripId({ ...INITIAL, run, selected: 2, view: "compare" })).toBeNull();
    expect(openTripId({ ...INITIAL, view: "trip" })).toBeNull();
  });
  it("falls back to the engine's camps when stored camps don't fit this trip, instead of breaking the view", () => {
    expect(currentCandidate({ ...INITIAL, run, selected: 1, campsM: [500, 1000] })).toBe(cand);
  });
});

describe("a trip's own area", () => {
  const run = { region: "acadia", candidates: [{ geometry: { type: "LineString", coordinates: [[-68.3, 44.3], [-68.2, 44.4]] } }] } as unknown as Run;
  it("gives the route's bounds, for an area not in this phone's lists", () => {
    const b = runBox(run, 1)!;
    expect(b.west).toBeLessThan(-68.3); expect(b.east).toBeGreaterThan(-68.2);
    expect(b.south).toBeLessThan(44.3); expect(b.north).toBeGreaterThan(44.4);
    expect(runBox(run, 5)).toBeNull();
  });
  it("plans a chat proposal in the trip's area, not the one last picked", () => {
    expect(planRegion({ ...INITIAL, region: "zion", run })).toBe("acadia");
    expect(planRegion({ ...INITIAL, region: "zion", run: null })).toBe("zion");
  });
});

describe("dayBox", () => {
  const c = trip(18, [6, 12]);
  const holds = (b: readonly number[], [lon, lat]: readonly (number | null)[]) => lon! > b[0]! && lat! > b[1]! && lon! < b[2]! && lat! < b[3]!;
  it("holds the whole picked day and little else", () => {
    const b = dayBox(c, 2)!;
    for (const p of c.pieces[1]!.points) expect(holds(b, p)).toBe(true);
    expect((b[3] - b[1]) * 111195.08).toBeCloseTo(6.2 * MI, -2);  // 6 miles and 0.1 mi each side
  });
  it("is the whole trip without a day, or without a plan", () => {
    for (const x of [dayBox(c, null)!, dayBox(trip(18, null), null)!]) for (const p of c.geometry.coordinates) expect(holds(x, p)).toBe(true);
  });
  it("is null for a day the trip doesn't have", () => { expect(dayBox(c, 4)).toBeNull(); });
});

it("an area's trail names are listed once each, longest first, and a name that is also a trail isn't only a road", async () => {
  const { trailNamesOf } = await import("./selectors"), f = (name: string | null, length_m: number, is_road = false) => ({ type: "Feature", geometry: { type: "LineString", coordinates: [] }, properties: { name, is_road, length_m } });
  expect(trailNamesOf({ type: "FeatureCollection", attribution: "", features: [f("Red Creek Trail", 10), f("Forest Road 19", 500, true), f(null, 900), f("Red Creek Trail", 50), f("Old Grade", 30, true), f("Old Grade", 5)] } as never))
    .toEqual([{ name: "Forest Road 19", road: true }, { name: "Red Creek Trail", road: false }, { name: "Old Grade", road: false }]);
});

it("the map beside a search's results goes around all of them", () => {
  const a = trip(5, null), b = trip(10, null), box = resultsBox({ candidates: [a, b] } as Run)!, one = resultsBox({ candidates: [b] } as Run)!;
  expect(box).toEqual(one); expect(box[3]).toBeGreaterThan(39 + (10 * MI) / 111195.08); expect(resultsBox({ candidates: [] as Candidate[] } as Run)).toBeNull();
});

describe("what the web said, arriving for a saved trip", () => {
  const t = (over: object = {}) => ({ id: "r1-1", campsM: null, ...over }) as unknown as SavedTrip, a = [t(), t({ id: "r2-1" })];
  it("is told apart from any other change to the list", () => {
    expect(onlyWeb(a, [{ ...a[0]!, web: {} as never }, a[1]!])).toBe(true); expect(onlyWeb(a, a)).toBe(true); expect(onlyWeb(a, [a[0]!])).toBe(false);
    expect(onlyWeb(a, [{ ...a[0]!, campsM: [5] }, a[1]!])).toBe(false); expect(onlyWeb(a, [{ ...a[0]!, server: "done" }, a[1]!])).toBe(false); expect(onlyWeb(a, [a[1]!, a[0]!])).toBe(false);
  });
});
