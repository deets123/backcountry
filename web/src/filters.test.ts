import { describe, expect, it } from "vitest";
import { chips, DEFAULT_FILTERS, filtersKey, filterToDrop, loadFilters, moreCount, shownMisses, summary, toFeedRequest, type Filters } from "./filters";

const f = (over: Partial<Filters> = {}): Filters => ({ ...DEFAULT_FILTERS, ...over });
const off = { levels: [], type: "any", max_gain_day: null, no_roads: false, avoid_permit: false, must_visit: [], avoid: [], destination: null };

describe("the feed's request", () => {
  it("backpacking has nights and miles a day, never a total", () => {
    expect(toFeedRequest(f(), null)).toEqual({ ...off, kind: "backpacking", nights: 2, daily: [6, 11], total: null, camps_at_sites: false });
    expect(toFeedRequest(f({ perDay: "under" }), null)!.daily).toEqual([2, 6]);
    expect(toFeedRequest(f({ perDay: "over", campsAtSites: true }), null)).toMatchObject({ daily: [11, 18], camps_at_sites: true });
  });
  it("a day hike has a total, and nothing picked for camping", () => {
    const day = f({ kind: "day_hike", nights: 4, campsAtSites: true });
    expect(toFeedRequest(day, null)).toEqual({ ...off, kind: "day_hike", nights: null, daily: null, total: [5, 10], camps_at_sites: false });
    expect(toFeedRequest({ ...day, total: "under" }, null)!.total).toEqual([1, 5]);
    expect(toFeedRequest({ ...day, total: "over" }, null)!.total).toEqual([10, 20]);
    expect(toFeedRequest({ ...day, kind: "backpacking" }, null)!.nights).toBe(4);  // back again: the nights are still there
  });
  it("sends every other choice", () => {
    expect(toFeedRequest(f({ levels: ["hard", "easy"], type: "out_and_back", maxGain: 2500, noRoads: true, avoidPermit: true, mustVisit: ["Red Creek Trail"], avoid: ["Boar's Nest"] }), "node/1"))
      .toMatchObject({ levels: ["easy", "hard"], type: "out_and_back", max_gain_day: 2500, no_roads: true, avoid_permit: true, must_visit: ["Red Creek Trail"], avoid: ["Boar's Nest"], destination: "node/1" });
  });
  it("one way has none: it's planned from a trailhead", () => expect(toFeedRequest(f({ type: "one_way" }), null)).toBeNull());
  it("the same choices give the same key, in any order picked, and another area another", () => {
    const key = (o: Partial<Filters>, region = "a") => filtersKey(region, toFeedRequest(f(o), null)!);
    expect(key({ levels: ["hard", "easy"] })).toBe(key({ levels: ["easy", "hard"] })); expect(key({})).not.toBe(key({ nights: 3 })); expect(key({})).not.toBe(key({}, "b"));
  });
});

describe("in words", () => {
  it("the search in a line, and its filters as chips", () => {
    expect(summary(f())).toBe("Backpacking, 2 nights"); expect(summary(f({ nights: 1 }))).toBe("Backpacking, 1 night"); expect(summary(f({ kind: "day_hike" }))).toBe("Day hike");
    expect(chips(f())).toEqual(["6 to 11 mi a day"]);
    expect(chips(f({ kind: "day_hike", total: "under", levels: ["easy", "moderate"], type: "loop", maxGain: 1500, noRoads: true, avoidPermit: true, campsAtSites: true, mustVisit: ["Red Creek Trail"], avoid: ["A", "B"] })))
      .toEqual(["Under 5 mi", "Easy", "Moderate", "Loop", "Up to 1,500 ft of climbing a day", "No roads", "Avoid permit trails", "On Red Creek Trail", "Avoid A", "Avoid B"]);
    expect(chips(f({ campsAtSites: true, perDay: "over" }))).toEqual(["Over 11 mi a day", "Mapped campsites only"]);
  });
  it("counts what's on under More filters, camps only when camping", () => {
    expect(moreCount(f())).toBe(0); expect(moreCount(f({ maxGain: 1500, noRoads: true, mustVisit: ["A", "B"], campsAtSites: true }))).toBe(5);
    expect(moreCount(f({ kind: "day_hike", campsAtSites: true }))).toBe(0);
  });
});

describe("what a trip misses", () => {
  const under = ["Day 2 is 1.4 mi, under your 2 mi", "Day 3 is 6.3 mi, over your 6 mi"];
  it("leaves out an end nobody picked, and keeps every other miss", () => {
    expect(shownMisses(under, f({ perDay: "under" }))).toEqual(["Day 3 is 6.3 mi, over your 6 mi"]);
    expect(shownMisses(["Day 1 is 18.4 mi, over your 18 mi", "Day 2 is 10.2 mi, under your 11 mi"], f({ perDay: "over" }))).toEqual(["Day 2 is 10.2 mi, under your 11 mi"]);
    expect(shownMisses(["It's 0.9 mi, under your 1 mi"], f({ kind: "day_hike", total: "under" }))).toEqual([]);
    expect(shownMisses(["It's 21 mi, over your 20 mi"], f({ kind: "day_hike", total: "over" }))).toEqual([]);
    const mid = ["Day 1 is 5.8 mi, under your 6 mi", "Day 2 is 11.8 mi, over your 11 mi", "Day 2 climbs 2,700 ft, over your 2,500 ft"];
    expect(shownMisses(mid, f())).toEqual(mid);
  });
});

describe("the filter to drop", () => {
  it("is the first that's on, in order, and only that one changes", () => {
    const all = f({ mustVisit: ["A"], levels: ["strenuous"], campsAtSites: true, type: "loop", maxGain: 1500, noRoads: true, avoidPermit: true, avoid: ["B"] }), seen: string[] = [];
    let now = all;
    for (let d = filterToDrop(now); d; d = filterToDrop(now)) { seen.push(d.label); now = d.next; }
    expect(seen).toEqual(["A", "Strenuous", "Loop", "No roads", "Mapped campsites only", "Up to 1,500 ft of climbing a day", "Avoid B", "Avoid permit trails"]);
    expect(now).toEqual(f());
    expect(filterToDrop(f({ levels: ["easy", "hard"] }))!.label).toBe("Easy, Hard");
  });
  it("is nothing when nothing is on, and camps don't count on a day hike", () => { expect(filterToDrop(f())).toBeNull(); expect(filterToDrop(f({ kind: "day_hike", campsAtSites: true }))).toBeNull(); });
});

it("choices read back from the phone are checked, one by one", () => {
  expect(loadFilters({ kind: "day_hike", nights: 3, levels: ["easy", "bogus"], maxGain: "x", mustVisit: "A", type: "zigzag", noRoads: true })).toEqual(f({ kind: "day_hike", nights: 3, levels: ["easy"], noRoads: true }));
  expect(loadFilters(null)).toEqual(f()); expect(loadFilters({ nights: 0 }).nights).toBe(2); expect(loadFilters({ nights: 2.5 }).nights).toBe(2);
});

describe("carried over to the planner", () => {
  it("fills in what the planner asks, and leaves its start, camps and day targets alone", async () => {
    const { toForm } = await import("./filters"), { DEFAULT_FORM } = await import("./request"), mine = { ...DEFAULT_FORM, trailhead: "bear_rocks", camps: ["8"], direction: "cw" as const, total: "20-24" };
    expect(toForm(f({ nights: 3, perDay: "under", type: "one_way", levels: ["hard"], maxGain: 1500, noRoads: true, campsAtSites: true, mustVisit: ["Red Creek Trail"] }), mine))
      .toMatchObject({ trailhead: "bear_rocks", camps: ["8"], direction: "cw", dayHike: false, nights: "3", daily: "2-6", total: "8-24", type: "one_way", tripLevel: "hard", maxGainDay: "1500", noRoads: true, campsAtSites: true, mustVisit: ["Red Creek Trail"] });
    expect(toForm(f({ kind: "day_hike", total: "over", levels: ["easy", "hard"], campsAtSites: true }), mine)).toMatchObject({ dayHike: true, total: "10-20", nights: mine.nights, tripLevel: "", maxGainDay: "", campsAtSites: false });
  });
});
