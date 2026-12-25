import { describe, expect, it } from "vitest";
import fixture from "./fixtures/hikelog.json";
import { fromPhone, hikesOf, totalsOf } from "./hikelog";
import type { HikeRecord } from "./hike";
import type { SavedTrip } from "./offline/db";
import type { HikeLogAnswer, LoggedHike, Run } from "./types";

const { run, cases, list } = fixture as unknown as { run: Run; cases: { name: string; body: HikeRecord["body"]; answer: LoggedHike }[]; list: HikeLogAnswer };
const saved = (n: number): SavedTrip => ({ id: `${run.run_id}-${n}`, run, index: n, campsM: null } as unknown as SavedTrip);
const all = [1, 2, 3].map(saved);
const record = (c: (typeof cases)[number], over: Partial<HikeRecord> = {}): HikeRecord => ({ hike_id: c.answer.hike_id, tripId: `${run.run_id}-${c.body.candidate}`, sent: false, by: null, body: c.body, ...over });
const named = (name: string) => cases.find((c) => c.name === name)!;

describe("the totals", () => {
  it("are the server's own, for its own list", () => {
    const { length_m, gain_ft, ...rest } = list.totals, t = totalsOf(hikesOf(list.hikes, [], []));
    expect(t.lengthM).toBeCloseTo(length_m, 3); expect(t.gainFt).toBeCloseTo(gain_ft, 3);
    expect({ hikes: t.hikes, gain_unknown: t.gainUnknown, nights: t.nights, areas: t.areas, longest_day_m: t.longestDayM, hardest: { hike_id: t.hardest!.hike_id, level: t.hardest!.level } }).toEqual(rest);
    expect(t.notCounted).toBe(0);
  });
  it("of no hikes know no longest day and no hardest trip", () => {
    expect(totalsOf([])).toEqual({ hikes: 0, lengthM: 0, gainFt: 0, gainUnknown: 0, nights: 0, areas: 0, longestDayM: null, hardest: null, notCounted: 0 });
  });
  it("count different areas, and between equal levels the one with more climbing is the hardest", () => {
    const [a, b] = [named("as planned").answer, named("camps moved").answer];
    const t = totalsOf(hikesOf([{ ...a, region: "zion" }, { ...b, gain_ft: a.gain_ft! + 1 }], [], []));
    expect(t.areas).toBe(2); expect(t.hardest!.hike_id).toBe(b.hike_id);
  });
  it("say how many hikes have unknown climbing instead of counting it as 0", () => {
    const t = totalsOf(hikesOf([named("no elevation").answer], [], [])); expect(t).toMatchObject({ hikes: 1, gainFt: 0, gainUnknown: 1, hardest: null });
  });
});

describe("a hike the server doesn't have yet", () => {
  it.each(cases.map((c) => [c.name, c] as const))("has the numbers the server will give it: %s", (_, c) => {
    const h = fromPhone(record(c), saved(c.body.candidate)), a = c.answer;
    expect(Math.abs(h.length_m - a.length_m)).toBeLessThan(1); expect(h.level).toBe(a.level); expect(h.days.length).toBe(a.days.length);
    h.days.forEach((d, i) => { expect(Math.abs(d.length_m - a.days[i]!.length_m)).toBeLessThan(1); });
    for (const [x, y] of [[h.gain_ft, a.gain_ft], ...h.days.map((d, i) => [d.gain_ft, a.days[i]!.gain_ft])]) { if (y == null) expect(x).toBeNull(); else expect(Math.abs(x! - y)).toBeLessThan(1); }
    expect([h.name, h.region, h.kind, h.nights, h.complete, h.started_on, h.finished_on, h.walked_m, h.day_ends_m]).toEqual([a.name, a.region, a.kind, a.nights, a.complete, a.started_on, a.finished_on, a.walked_m, a.day_ends_m]);
    expect(h).toMatchObject({ counted: true, note: "Not sent yet.", tripId: `${run.run_id}-${c.body.candidate}` }); expect(h.trip.length_m).toBeCloseTo(a.trip.length_m, 3);
  });
  it.each(cases.map((c) => [c.name, c] as const))("is drawn like the server's: %s", (_, c) => {
    const mine = fromPhone(record(c), saved(c.body.candidate)).days.map((d) => d.profile), theirs = c.answer.days.map((d) => d.profile);
    expect(mine.map((d) => d.length)).toEqual(theirs.map((d) => d.length));
    mine.forEach((day, i) => day.forEach(([m, ft], j) => { const [m2, ft2] = theirs[i]![j]!; expect(Math.abs(m - m2)).toBeLessThanOrEqual(1); if (ft2 === null) expect(ft).toBeNull(); else expect(Math.abs(ft! - ft2)).toBeLessThanOrEqual(1); }));
  });
  it("walked to within half a meter of the end is all of it, as on the server", () => {
    const c = named("as planned"), h = fromPhone({ ...record(c), body: { ...c.body, walked_m: run.candidates[0]!.length_m - 0.3 } }, saved(1)); expect(h).toMatchObject({ complete: true, walked_m: null });
  });
  it("whose trip is gone from this phone keeps its dates and isn't counted", () => {
    const c = named("as planned"), h = fromPhone(record(c), undefined);
    expect(h).toMatchObject({ counted: false, started_on: c.body.started_on, nights: 2, days: [], gain_ft: null, level: null });
    expect(totalsOf([h])).toMatchObject({ hikes: 0, lengthM: 0, nights: 0, areas: 0, gainUnknown: 0, notCounted: 1 });
  });
  it("isn't worked out from newer trail data than it was walked on", () => {
    const newer = { ...saved(1), id: "newer-1", run: { ...run, run_id: "newer" } }; expect(fromPhone({ ...record(named("as planned")), tripId: "newer-1" }, newer).counted).toBe(false);
  });
  it("saved before difficulty existed says it's unknown", () => {
    const { difficulty_rules: _, ...old } = run, t = { ...saved(1), run: old as Run }; expect(fromPhone(record(named("camps moved")), t).level).toBeNull();
  });
  it("the server refused stays, with the reason", () => {
    const h = fromPhone(record(named("day hike"), { sent: "refused", why: "At most 1,000 hikes." }), saved(3)); expect(h).toMatchObject({ counted: true, note: "Kept on this phone only: At most 1,000 hikes." });
  });
});

describe("one list", () => {
  it("joins two devices' hikes, newest first, with none twice", () => {
    const here = record(named("day hike")), sent = record(named("as planned"), { sent: true }), log = list.hikes.filter((h) => h.hike_id !== here.hike_id);
    const hikes = hikesOf(log, [here, sent], all);
    expect(hikes.map((h) => h.hike_id)).toEqual(list.hikes.map((h) => h.hike_id)); expect(hikes.map((h) => h.note)).toEqual(["Not sent yet.", "", "", "", "", ""]);
  });
  it("an edit on its way shows its new dates at once, and keeps the server's numbers", () => {
    const c = named("camps moved"), r = record(c, { body: { ...c.body, started_on: "2026-05-02", finished_on: "2026-05-05" } });
    const h = hikesOf(list.hikes, [r], [])[4]!; expect(h).toMatchObject({ hike_id: c.answer.hike_id, started_on: "2026-05-02", finished_on: "2026-05-05", nights: 3, gain_ft: c.answer.gain_ft, note: "Your change isn't sent yet.", counted: true });
  });
  it("an edit of how far they got is worked out here when the trip is on this phone, and says so when it isn't", () => {
    const c = named("as planned"), early = named("stopped early"), r = record(c, { body: { ...c.body, walked_m: early.body.walked_m } }), at = (trips: SavedTrip[]) => hikesOf(list.hikes, [r], trips).find((h) => h.hike_id === c.answer.hike_id)!;
    expect(at(all)).toMatchObject({ complete: false, level: "easy", region_name: c.answer.region_name, note: "Your change isn't sent yet." }); expect(Math.abs(at(all).gain_ft! - early.answer.gain_ft!)).toBeLessThan(1);
    expect(at([])).toMatchObject({ length_m: c.answer.length_m, note: "Your change isn't sent yet. The new miles show once it is." });
  });
  it("an edit the server refused leaves its version, with the reason", () => {
    const c = named("as planned"), r = record(c, { sent: "refused", why: "No.", body: { ...c.body, started_on: "2020-01-01" } }), h = hikesOf(list.hikes, [r], all).find((x) => x.hike_id === c.answer.hike_id)!;
    expect(h).toMatchObject({ started_on: c.answer.started_on, note: "The server didn't take your change: No." });
  });
  it("one removed on another device isn't listed, unless the server's list isn't known", () => {
    const r = record(named("day hike"), { sent: true }); expect(hikesOf([], [r], all)).toEqual([]); expect(hikesOf(null, [r], all)).toMatchObject([{ hike_id: r.hike_id, note: "" }]);
  });
  it("a trip saved here goes by the name it has here; others lose what the old names said about ids", () => {
    const old = { ...named("as planned").answer, name: "trailhead bear_rocks (Bear Rocks Trailhead) to trailhead bear_rocks (Bear Rocks Trailhead) (loop)" };
    expect(hikesOf([old], [], [])[0]!.name).toBe("Loop from Bear Rocks Trailhead"); expect(hikesOf([old], [], all)[0]!.name).toBe("Col 0 and Row 2 loop");
  });
  it("a hike goes with its trip to an updated copy on this phone", () => {
    const c = named("as planned"), h = hikesOf(list.hikes, [record(c, { sent: true, tripId: "newer-1" })], []).find((x) => x.hike_id === c.answer.hike_id)!; expect(h.tripId).toBe("newer-1");
  });
});
