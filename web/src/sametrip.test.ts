import { describe, expect, it } from "vitest";
import { feedTrip } from "./fixtures/feed";
import { MI, runOf, trip } from "./fixtures/trip";
import type { SavedTrip } from "./offline/db";
import { savedLike } from "./sametrip";
import type { Candidate, FeedTrip } from "./types";

const c = trip(18, [6, 12], { gain_ft: 2023.3 }), saved = { id: "old-1", index: 1, run: runOf(c, { run_id: "old" }), campsM: null } as unknown as SavedTrip;
/** The same trip as a feed card has it: found again by another search, under another id. */
const card = (over: Partial<FeedTrip> = {}) => feedTrip("t1", { kind: "loop", length_m: 18 * MI, gain_ft: 2023.3, nights: 2, start: { name: "Bear Rocks Trailhead", lat: 39, lon: -79.4 }, days: [6, 6, 6].map((m, i) => ({ ...feedTrip("x").days[0]!, index: i + 1, length_m: m * MI, line: c.pieces[i]!.points.map(([lon, lat]) => [lon, lat] as [number, number]) })), ...over });

describe("a saved trip found again by another search", () => {
  it("is recognized, on a feed card and among the planner's results", () => {
    expect(savedLike([saved], "dolly_sods", card())?.id).toBe("old-1"); expect(savedLike([saved], "dolly_sods", { ...c, index: 3 })?.id).toBe("old-1");
  });
  it("still is when its camps were moved: it's compared as it was planned", () => { expect(savedLike([{ ...saved, campsM: [5 * MI, 11 * MI] }], "dolly_sods", card())?.id).toBe("old-1"); });
  it.each<[string, Partial<FeedTrip>]>([["another shape", { kind: "lollipop" }], ["another length", { length_m: 18 * MI + 40 }], ["other climbing", { gain_ft: 2060 }], ["unknown climbing", { gain_ft: null }],
    ["another start", { start: { name: "Bear Rocks Trailhead", lat: 39.002, lon: -79.4 } }], ["other nights", { days: card().days.slice(0, 2) }],
    ["camps elsewhere", { days: card().days.map((d, i) => ({ ...d, length_m: (i ? 6.5 : 5) * MI })) }]])("%s is another trip", (_, over) => { expect(savedLike([saved], "dolly_sods", card(over))).toBeUndefined(); });
  it("a walk of the same length to another place is another trip", () => {
    expect(savedLike([saved], "dolly_sods", { ...c, geometry: { ...c.geometry, coordinates: c.geometry.coordinates.map(([lon, lat]) => [lon, 78 - lat] as [number, number]) } })).toBeUndefined();  // south instead of north
  });
  /** x meters east and y meters north of the start. */
  const at = (x: number, y: number): [number, number] => [-79.4 + x / (111195.08 * Math.cos((39 * Math.PI) / 180)), 39 + y / 111195.08];
  const walk = (line: [number, number][], over: Partial<Candidate> = {}) => ({ ...trip(6, null, { gain_ft: null }), geometry: { type: "LineString" as const, coordinates: line }, ...over });
  const keep = (t: Candidate) => [{ ...saved, id: "w-1", run: runOf(t) }] as SavedTrip[];
  const cardOf = (t: Candidate, ...lines: [number, number][][]) => card({ kind: t.kind, length_m: t.length_m, gain_ft: t.gain_ft, days: lines.map((line, i) => ({ ...card().days[0]!, index: i + 1, length_m: t.length_m / lines.length, line })) });

  it("two short walks from one start, one east and one north, are two trips", () => {
    const east = walk([at(0, 0), at(55, 0), at(0, 0)]), north = [at(0, 0), at(0, 55), at(0, 0)];
    expect(savedLike(keep(east), "dolly_sods", walk(north))).toBeUndefined(); expect(savedLike(keep(east), "dolly_sods", cardOf(east, north))).toBeUndefined();
    expect(savedLike(keep(east), "dolly_sods", cardOf(east, east.geometry.coordinates))?.id).toBe("w-1");
  });
  it("a saved walk that swings wide between the card's points is another trip", () => {
    const square = [at(0, 0), at(3000, 0), at(3000, 3000), at(0, 3000), at(0, 0)], swing = [at(0, 0), at(1400, 0), at(1500, 400), at(1600, 0), ...square.slice(1)];
    expect(savedLike(keep(walk(swing)), "dolly_sods", cardOf(walk(square), square))).toBeUndefined(); expect(savedLike(keep(walk(square)), "dolly_sods", cardOf(walk(swing), swing))).toBeUndefined();
  });
  it("a long trip's card line, thinned until it is 75 m off, is still the same walk", () => {
    const bends = Array.from({ length: 41 }, (_, i) => at(i * 250, i % 2 ? 75 : 0));
    expect(savedLike(keep(walk(bends)), "dolly_sods", cardOf(walk(bends), [bends[0]!, bends[20]!, bends[40]!]))?.id).toBe("w-1");
  });
  it("the same walk the other way round is the same trip", () => {
    const loop = [at(0, 0), at(900, 0), at(900, 700), at(0, 0)], back = [...loop].reverse();
    expect(savedLike(keep(walk(loop)), "dolly_sods", walk(back))?.id).toBe("w-1"); expect(savedLike(keep(walk(loop)), "dolly_sods", cardOf(walk(loop), back))?.id).toBe("w-1");
  });
  it("two loops walked in the other order, so with the camp elsewhere, are another trip", () => {
    const small = [at(0, 0), at(1000, 0), at(1000, 1000), at(0, 0)], big = [at(0, 0), at(-2000, 0), at(-2000, -2000), at(-1000, -1000), at(0, 0)];
    const camp = big[2]!, other = at(-2000, -500), t = trip(6, [3], { gain_ft: null });
    const two = { ...t, geometry: { ...t.geometry, coordinates: [...small, ...big.slice(1)] }, plan: { ...t.plan!, camps: [{ ...t.plan!.camps[0]!, lon: camp[0], lat: camp[1] }] } };
    expect(savedLike(keep(two), "dolly_sods", cardOf(two, [...small, big[1]!, camp], [camp, ...big.slice(3)]))?.id).toBe("w-1");
    expect(savedLike(keep(two), "dolly_sods", cardOf(two, [big[0]!, big[1]!, other], [other, ...big.slice(2), ...small.slice(1)]))).toBeUndefined();
  });
  it("another area's trip never is, nor one whose copy is damaged", () => { expect(savedLike([saved], "zion", card())).toBeUndefined(); expect(savedLike([{ ...saved, index: 4 }], "dolly_sods", card())).toBeUndefined(); });
  it("a day hike is compared as one day", () => {
    const d = trip(6, null, { gain_ft: 900 }), one = { ...saved, id: "d-1", run: runOf(d) } as SavedTrip;
    expect(savedLike([one], "dolly_sods", card({ length_m: 6 * MI, gain_ft: 900.2, nights: 0, days: [{ ...card().days[0]!, length_m: 6 * MI, line: d.geometry.coordinates }] }))?.id).toBe("d-1");
  });
});
