import { describe, expect, it } from "vitest";
import { feature, MI, trip } from "./fixtures/trip";
import { withCamps } from "./resplit";
import { dayStops, nearDay, stopText, tripDays } from "./stops";

const texts = (c: Parameters<typeof tripDays>[0], day: number) => dayStops(c, tripDays(c)[day - 1]!).map(stopText);

describe("tripDays", () => {
  it("treats a trip without a day plan as one day", () => {
    const c = trip(6, null);
    expect(tripDays(c)).toMatchObject([{ index: 1, start_m: 0, end_m: c.length_m, length_m: c.length_m, gain_ft: c.gain_ft, planned: false }]);
    expect(tripDays(c)[0]!.rating).toBe(c.rating);
  });
  it("gives the plan's days", () => {
    expect(tripDays(trip(20, [7, 14])).map((d) => [d.index, Math.round(d.length_m / MI), d.planned])).toEqual([[1, 7, true], [2, 7, true], [3, 6, true]]);
  });
});

describe("dayStops", () => {
  it("groups campsites within half a mile, keeps every crossing, and orders by mile", () => {
    const c = trip(12, [10], { features: [feature("camp_site", 7.5), feature("camp_pitch", 7.6), feature("stream crossing", 7.65, "Red Creek"), feature("camp_site", 7.7),
      feature("camp_site", 7.8), feature("stream crossing", 7.9, "Red Creek"), feature("camp_site", 9)] });
    expect(texts(c, 1)).toEqual(["4 mapped campsites over the next 0.3 mi", "Red Creek crossing", "Red Creek crossing", "1 mapped campsite", "Camp 1"]);
  });
  it("keeps every feature behind a group, so none is lost", () => {
    const features = [1, 1.2, 1.6, 2, 5].map((m) => feature("camp_site", m));
    const c = trip(12, [10], { features });
    const kept = dayStops(c, tripDays(c)[0]!).flatMap((s) => ("features" in s ? s.features : []));
    expect(kept).toEqual(features);
  });
  it("names campgrounds and other features on their own lines", () => {
    const c = trip(6, null, { features: [feature("usfs campground", 2.2, "Red Creek Campground"), feature("camp_pitch", 2.3), feature("spring", 3), feature("stream crossing", 4)] });
    expect(texts(c, 1)).toEqual(["Red Creek Campground", "1 mapped campsite", "Spring", "Stream crossing", "Back at Bear Rocks Trailhead"]);
  });
  it("says a tight cluster's count without a distance", () => {
    expect(texts(trip(6, null, { features: [feature("camp_site", 2), feature("camp_site", 2.05)] }), 1)[0]).toBe("2 mapped campsites");
  });
  it("lists a feature at a camp in the next day only, and one at the finish in the last day", () => {
    const c = trip(12, [6], { features: [feature("spring", 6), feature("spring", 12)] });
    expect(texts(c, 1)).toEqual(["Camp 1"]);
    expect(texts(c, 2)).toEqual(["Spring", "Spring", "Back at Bear Rocks Trailhead"]);
  });
  it("follows camps the user moved, whatever day the data stored", () => {
    const c = trip(12, [7], { features: [{ ...feature("spring", 6), day: 1 }] });
    expect(texts(c, 1)).toEqual(["Spring", "Camp 1"]);
    const moved = { ...withCamps(c, [5 * MI]), features: c.features };  // the stored day (1) is now wrong
    expect(texts(moved, 1)).toEqual(["Camp 1"]);
    expect(texts(moved, 2)[0]).toBe("Spring");
  });
  it("ends a one-way trip at its finish, and copes with no names", () => {
    const start = trip(6, null).waypoints[0]!;
    const oneWay = trip(6, null, { kind: "one_way", waypoints: [start, { ...start, name: "Finish", kind: "end", desc: "Finish: Grotto Trailhead | Grotto Trail" }] });
    expect(texts(oneWay, 1)).toEqual(["Finish at Grotto Trailhead"]);
    expect(texts(trip(6, null, { waypoints: [] }), 1)).toEqual(["Back at the start"]);
    expect(texts(trip(6, null, { kind: "one_way", waypoints: [] }), 1)).toEqual(["The finish"]);
  });
  describe("where a later day walks the same trail back", () => {
    const M_PER_DEG = 111195.08;
    const back = (over = {}) => {  // 6 mi out, camp, 6 mi back
      const c = trip(12, [6]);
      const lat = (mile: number) => 39 + (Math.min(mile, 12 - mile) * MI) / M_PER_DEG;
      return { ...c, kind: "out_and_back" as const, geometry: { type: "LineString" as const, coordinates: Array.from({ length: 121 }, (_, i) => [-79.4, lat(i / 10)] as [number, number]) }, ...over };
    };
    const beside = (kind: string, mile: number, name: string | null = null) => ({ ...feature(kind, mile, name), lon: -79.4, lat: 39 + (mile * MI) / M_PER_DEG });
    it("lists what's beside it on both days, each at its own mile", () => {
      const c = back({ features: [beside("spring", 2, "Cold Spring"), beside("camp_site", 3)] });
      expect(dayStops(c, tripDays(c)[0]!).slice(0, 2).map((s) => [stopText(s), +(s.at_m / MI).toFixed(1)])).toEqual([["Cold Spring", 2], ["1 mapped campsite", 3]]);
      expect(dayStops(c, tripDays(c)[1]!).slice(0, 2).map((s) => [stopText(s), +(s.at_m / MI).toFixed(1)])).toEqual([["1 mapped campsite", 9], ["Cold Spring", 10]]);
      const second = dayStops(c, tripDays(c)[1]!)[1]!;
      expect("features" in second && +(second.features[0]!.dist_m / MI).toFixed(1)).toBe(10);  // its details say the same mile
    });
    it("still lists what's at the camp once", () => {
      const c = back({ features: [beside("spring", 6)] });
      expect(texts(c, 1)).toEqual(["Camp 1"]); expect(texts(c, 2)[0]).toBe("Spring");
      expect(nearDay(c, tripDays(c)[0]!)).toBe("ends");
    });
    it("repeats a crossing only where that day's line goes through it", () => {
      const crossing = beside("stream crossing", 2, "Red Creek");
      const same = back({ features: [crossing] });
      expect(texts(same, 2)[0]).toBe("Red Creek crossing");
      const east = 100 / (M_PER_DEG * Math.cos((39 * Math.PI) / 180));  // back on another trail, 100 m away
      const apart = { ...same, geometry: { type: "LineString" as const, coordinates: same.geometry.coordinates.map(([lon, lat], i) => [i > 60 ? lon + east : lon, lat] as [number, number]) } };
      expect(texts(apart, 1)[0]).toBe("Red Creek crossing");
      expect(texts(apart, 2)).toEqual(["Back at Bear Rocks Trailhead"]);
      expect(nearDay(apart, tripDays(apart)[1]!)).toBe("crossing");
      const spring = { ...apart, features: [beside("spring", 2)] };
      expect(texts(spring, 2)[0]).toBe("Spring");  // beside both trails
      expect(nearDay({ ...apart, features: [] }, tripDays(apart)[1]!)).toBeNull();
    });
  });
});
