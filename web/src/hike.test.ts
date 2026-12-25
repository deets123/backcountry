import { beforeEach, describe, expect, it } from "vitest";
import { MI, runOf, trip } from "./fixtures/trip";
import { campChoices, editRecord, finishHike, hikeStore, hikedText, localDate, startHike, walked, type HikeRecord } from "./hike";
import { fromPhone, hikesOf, type StatHike } from "./hikelog";
import fixture from "./fixtures/hikelog.json";
import type { SavedTrip } from "./offline/db";
import type { LoggedHike } from "./types";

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
    const r = finishHike(hike(), saved(), end()) as HikeRecord, on = (a: string, b: string, w: number | null = null) => hikedText({ ...r.body, started_on: a, finished_on: b, walked_m: w });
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

describe("fixing one", () => {
  const cases = fixture.cases as unknown as { name: string; body: HikeRecord["body"]; answer: LoggedHike }[], TODAY = "2026-12-25";
  const listed = (name: string): StatHike => hikesOf([cases.find((c) => c.name === name)!.answer], [], [])[0]!;
  const same = (h: StatHike) => ({ startedOn: h.started_on, finishedOn: h.finished_on, walkedM: h.walked_m });
  const ok = (r: ReturnType<typeof editRecord>) => { if ("error" in r) throw new Error(r.error); return r; };
  it.each(cases.map((c) => [c.name, c] as const))("only its dates, changes only its dates: %s", (name, c) => {
    const h = listed(name), r = ok(editRecord(h, undefined, { ...same(h), startedOn: "2026-09-01", finishedOn: "2026-09-04" }, TODAY));
    expect(r).toMatchObject({ hike_id: h.hike_id, tripId: h.tripId, sent: false }); expect(r.body).toEqual({ ...c.body, started_on: "2026-09-01", finished_on: "2026-09-04" });
  });
  it("miles shown to a tenth and left alone aren't rounded by it", () => {
    const h = listed("stopped early"), shown = Number((h.walked_m! / MI).toFixed(1)) * MI; expect(shown).not.toBe(h.walked_m); expect(ok(editRecord(h, undefined, { ...same(h), walkedM: shown }, TODAY)).body.walked_m).toBe(h.walked_m);
  });
  it("stopping early leaves out camps never reached, and all of it again has the trip's camps", () => {
    const h = listed("camps moved"), [a, b] = h.day_ends_m!, early = ok(editRecord(h, undefined, { ...same(h), walkedM: a! + 500 }, TODAY)); expect(early.body).toMatchObject({ walked_m: a! + 500, day_ends_m: [a] });
    const cut = { ...h, walked_m: a! + 500, day_ends_m: [a!] }; expect(ok(editRecord(cut, undefined, { ...same(cut), walkedM: null }, TODAY, [a!, b!])).body).toMatchObject({ walked_m: null, day_ends_m: [a, b] });
    expect(ok(editRecord(cut, undefined, { ...same(cut), walkedM: null }, TODAY, [999, b!])).body.day_ends_m).toEqual([a]);  // the camps were moved again since: not these
    expect(ok(editRecord(listed("stopped early"), undefined, { ...same(h), walkedM: null }, TODAY, [a!, b!])).body.day_ends_m).toBeNull();
  });
  it.each([[{ finishedOn: "2020-01-01" }, "The finish can't be before the start."], [{ startedOn: "" }, "Pick the day you started and the day you finished."], [{ startedOn: "2036-01-01", finishedOn: "2036-01-02" }, "The start can't be in the future."], [{ finishedOn: "2036-01-01" }, "The finish can't be in the future."],
    [{ walkedM: 0 }, "How far you got must be more than 0 and at most 5.0 miles."], [{ walkedM: 9 * MI }, "How far you got must be more than 0 and at most 5.0 miles."], [{ walkedM: NaN }, "How far you got must be more than 0 and at most 5.0 miles."]])("refuses what ending a hike refuses: %o", (over, error) => {
    const h = listed("camps moved"); expect(editRecord(h, undefined, { ...same(h), ...over }, TODAY)).toEqual({ error });
  });
  it("keeps whose it is and which trip on this phone, and can be fixed again before it's sent", () => {
    const h = listed("as planned"), had: HikeRecord = { hike_id: h.hike_id, tripId: "newer-1", sent: "refused", why: "No.", by: "me@x.com", body: cases[0]!.body };
    const once = ok(editRecord({ ...h, tripId: "newer-1" }, had, { ...same(h), finishedOn: "2025-10-12" }, TODAY)); expect(once).toMatchObject({ tripId: "newer-1", by: "me@x.com", sent: false }); expect("why" in once).toBe(false);
    const twice = ok(editRecord({ ...h, finished_on: "2025-10-12" }, once, { ...same(h), startedOn: "2025-10-08", finishedOn: "2025-10-12" }, TODAY)); expect(twice.body).toMatchObject({ started_on: "2025-10-08", finished_on: "2025-10-12", run_id: h.trip.run_id, candidate: 1 });
  });
  it("a second change before the first is sent keeps the first", () => {
    const h = listed("camps moved"), first = ok(editRecord(h, undefined, { ...same(h), walkedM: 3000 }, TODAY)), shown = hikesOf([cases[1]!.answer], [first], [])[0]!; expect(shown.walked_m).toBeNull();  // its trip isn't here: the server's numbers
    expect(ok(editRecord(shown, first, { startedOn: "2026-05-02", finishedOn: "2026-05-03", walkedM: 3000 }, TODAY)).body).toEqual({ ...first.body, started_on: "2026-05-02" });
  });
  it("one whose trip is gone from this phone can have its dates fixed", () => {
    const r: HikeRecord = { hike_id: "x", tripId: "gone-1", sent: false, by: null, body: { ...cases[2]!.body } }, h = fromPhone(r, undefined);
    expect(ok(editRecord(h, r, { ...same(h), startedOn: "2026-06-11" }, TODAY)).body).toEqual({ ...r.body, started_on: "2026-06-11" });
  });
});
