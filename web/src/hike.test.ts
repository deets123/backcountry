import { beforeEach, describe, expect, it } from "vitest";
import { MI, runOf, trip } from "./fixtures/trip";
import { campChoices, finishHike, hikeStore, hikedText, localDate, startHike, walked, type HikeRecord } from "./hike";
import type { SavedTrip } from "./offline/db";

const saved = (campsM: number[] | null = null) => ({ id: "r1-1", run: runOf(trip(18, [6, 12])), index: 1, campsM } as unknown as SavedTrip);
const hike = () => ({ ...startHike("r1-1", new Date(2026, 9, 9, 8), "11111111-2222-4333-8444-555555555555"), progress: { anchorM: 9 * MI, furthestM: 9 * MI } });
const end = (over = {}) => ({ startedOn: "2026-10-09", finishedOn: "2026-10-11", walkedM: null, ...over });

describe("the hike under way", () => {
  beforeEach(() => localStorage.clear());
  it("starts at mile 0 with the screen left alone", () => {
    expect(startHike("r1-1", new Date(2026, 9, 9, 8), "u")).toEqual({ id: "u", tripId: "r1-1", startedOn: "2026-10-09", progress: { anchorM: 0, furthestM: 0 }, keepAwake: false });
  });
  it("uses the phone's own date, late in the evening too", () => { expect(localDate(new Date(2026, 9, 9, 23, 30))).toBe("2026-10-09"); });
  it("survives the app closing", () => {
    expect(hikeStore(localStorage).setCurrent(hike())).toBe(true);
    expect(hikeStore(localStorage).current()).toEqual(hike());
    hikeStore(localStorage).setCurrent(null); expect(hikeStore(localStorage).current()).toBeNull();
  });
  it.each(["{", "7", "null", '{"id":"u"}', '{"id":"u","tripId":"r1-1","startedOn":"2026-10-09","progress":{"anchorM":null}}'])("reads damaged storage (%s) as no hike", (raw) => {
    localStorage.setItem("backcountry.hike", raw); expect(hikeStore(localStorage).current()).toBeNull();
  });
  it("says when the phone couldn't store it", () => {
    const full = { getItem: () => null, setItem: () => { throw new DOMException("full", "QuotaExceededError"); }, removeItem: () => {} } as unknown as Storage;
    expect(hikeStore(full).setCurrent(hike())).toBe(false); expect(hikeStore(full).add({} as HikeRecord)).toBe(false);
  });
});

describe("ending it", () => {
  const body = (r: ReturnType<typeof finishHike>) => { if ("error" in r) throw new Error(r.error); return r.body; };
  it("walked as planned", () => {
    expect(finishHike(hike(), saved(), end())).toEqual({ hike_id: hike().id, tripId: "r1-1", sent: false,
      body: { run_id: "r1", candidate: 1, started_on: "2026-10-09", finished_on: "2026-10-11", walked_m: null, day_ends_m: null } });
  });
  it("keeps moved camps as where the days ended", () => { expect(body(finishHike(hike(), saved([5 * MI, 11 * MI]), end())).day_ends_m).toEqual([5 * MI, 11 * MI]); });
  it("stopping early leaves out camps never reached", () => {
    expect(body(finishHike(hike(), saved([6 * MI, 12 * MI]), end({ walkedM: 9 * MI })))).toMatchObject({ walked_m: 9 * MI, day_ends_m: [6 * MI] });
    expect(body(finishHike(hike(), saved(), end({ walkedM: 9 * MI })))).toMatchObject({ walked_m: 9 * MI, day_ends_m: null });
  });
  it.each([[{ finishedOn: "2026-10-08" }, "The finish can't be before the start."], [{ startedOn: "" }, "Pick the day you started and the day you finished."],
    [{ walkedM: 0 }, "How far you got must be more than 0 and at most 18.0 miles."], [{ walkedM: 19 * MI }, "How far you got must be more than 0 and at most 18.0 miles."],
    [{ walkedM: NaN }, "How far you got must be more than 0 and at most 18.0 miles."]])("refuses %o", (over, error) => {
    expect(finishHike(hike(), saved(), end(over))).toEqual({ error });
  });
  it("refuses days that haven't come, which the hike log would refuse too", () => {
    const at = (over: object) => finishHike(hike(), saved(), end(over), "2026-10-11");
    expect(at({ startedOn: "2036-10-09", finishedOn: "2036-10-11" })).toEqual({ error: "The start can't be in the future." });
    expect(at({ finishedOn: "2026-10-12" })).toEqual({ error: "The finish can't be in the future." }); expect("body" in at({})).toBe(true);
  });
  it("records are kept, replaced by id, and removed", () => {
    localStorage.clear();
    const s = hikeStore(localStorage), r = finishHike(hike(), saved(), end()) as HikeRecord;
    s.add(r); s.add({ ...r, body: { ...r.body, finished_on: "2026-10-12" } });
    expect(hikeStore(localStorage).records().map((x) => x.body.finished_on)).toEqual(["2026-10-12"]);
    s.remove(r.hike_id); expect(s.records()).toEqual([]);
  });
  it("reads as dates, with how far when it was cut short", () => {
    const r = finishHike(hike(), saved(), end()) as HikeRecord, on = (a: string, b: string, w: number | null = null) => hikedText({ ...r, body: { ...r.body, started_on: a, finished_on: b, walked_m: w } });
    expect(on("2026-10-09", "2026-10-11")).toBe("Hiked Oct 9 to Oct 11, 2026"); expect(on("2026-10-09", "2026-10-09")).toBe("Hiked Oct 9, 2026");
    expect(on("2026-12-31", "2027-01-01", 9 * MI)).toBe("Hiked Dec 31, 2026 to Jan 1, 2027, 9.0 miles of it");
  });
});

describe("tonight's camp", () => {
  const c = trip(18, [6, 12]), h = startHike("r1-1", new Date(2026, 9, 9, 8), "u");
  const on = (when: Date, mile: number, day: number, hike = h) => campChoices(hike, when, c, mile * MI, day);
  const evening = (d: number) => new Date(2026, 9, d, 19);
  it("is the calendar night's, even past the planned camp, with the day being walked as the other choice", () => {
    expect(on(evening(9), 5, 1)).toEqual([1]); expect(on(evening(9), 7, 2)).toEqual([1, 2]); expect(on(evening(10), 11, 2)).toEqual([2]);
  });
  it("after midnight it's still that night", () => { expect(on(new Date(2026, 9, 10, 0, 30), 7.3, 2)).toEqual([1, 2]); expect(on(new Date(2026, 9, 10, 5), 11, 2)).toEqual([2]); });
  it("never offers a camp that can't go here", () => { expect(on(evening(10), 5.3, 1)).toEqual([1]); });
  it("follows the day walked on a longer trip, and there's none on the last day or without days", () => {
    expect(on(evening(12), 11, 2)).toEqual([2]); expect(on(evening(11), 14, 3)).toEqual([]); expect(campChoices(h, evening(9), trip(6, null), MI, 1)).toEqual([]);
  });
  it("counts days across a clock change", () => { expect(on(new Date(2026, 10, 1, 19), 9, 2, startHike("t", new Date(2026, 9, 31, 8), "u"))).toEqual([2]); });
  it("a hike tapped the evening before starts the day they walk", () => {
    const eve = startHike("t", new Date(2026, 9, 8, 21), "u"), p = (m: number) => ({ anchorM: m * MI, furthestM: m * MI });
    expect(walked(eve, p(0.1), 1, new Date(2026, 9, 9, 9)).startedOn).toBe("2026-10-08");  // still at the trailhead
    const off = walked(eve, p(0.5), 1, new Date(2026, 9, 9, 9)); expect(off).toMatchObject({ startedOn: "2026-10-09", progress: p(0.5) });
    expect(walked(off, p(5), 1, evening(10)).startedOn).toBe("2026-10-09");  // set once
    expect(walked(eve, p(8), 2, evening(9)).startedOn).toBe("2026-10-08");  // first looked at on Day 2: they had set off before
  });
});
