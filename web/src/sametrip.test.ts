import { describe, expect, it } from "vitest";
import { feedTrip } from "./fixtures/feed";
import { MI, runOf, trip } from "./fixtures/trip";
import type { SavedTrip } from "./offline/db";
import { savedLike } from "./sametrip";
import type { FeedTrip } from "./types";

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
  it("a card's thinner line is still the same walk", () => { const co = c.geometry.coordinates; expect(savedLike([saved], "dolly_sods", { ...c, geometry: { ...c.geometry, coordinates: [co[0]!, co[90]!, [co.at(-1)![0], co.at(-1)![1] - 0.0005]] } })?.id).toBe("old-1"); });
  it("another area's trip never is, nor one whose copy is damaged", () => { expect(savedLike([saved], "zion", card())).toBeUndefined(); expect(savedLike([{ ...saved, index: 4 }], "dolly_sods", card())).toBeUndefined(); });
  it("a day hike is compared as one day", () => {
    const d = trip(6, null, { gain_ft: 900 }), one = { ...saved, id: "d-1", run: runOf(d) } as SavedTrip;
    expect(savedLike([one], "dolly_sods", card({ length_m: 6 * MI, gain_ft: 900.2, nights: 0, days: [{ ...card().days[0]!, length_m: 6 * MI, line: d.geometry.coordinates }] }))?.id).toBe("d-1");
  });
});
