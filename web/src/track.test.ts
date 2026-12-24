import { describe, expect, it } from "vitest";
import { feature, MI, outAndBack, trip } from "./fixtures/trip";
import { RouteLine } from "./routeline";
import { NO_PROGRESS, track, type Progress, type Track } from "./track";
import type { Candidate } from "./types";

const EAST = 1 / (111195.08 * Math.cos((39 * Math.PI) / 180));  // degrees of longitude per meter
const at = (c: Candidate, mile: number, eastM = 0, accuracyM = 5) => {
  const [lon, lat] = RouteLine.of(c).pointAt(mile * MI);
  return { lon: lon + eastM * EAST, lat, accuracyM };
};
type On = Extract<Track, { on: true }>;
const on = (t: Track): On => { if (!t.on) throw new Error("expected on the route"); return t; };
function walk(c: Candidate, miles: number[], from: Progress = NO_PROGRESS) {
  let p = from;
  const seen = miles.map((mile) => { const r = track(c, at(c, mile), p); p = r.progress; return { mile, t: on(r.track), p }; });
  return { seen, last: seen.at(-1)! };
}
const range = (a: number, b: number, step: number) => Array.from({ length: Math.round((b - a) / step) + 1 }, (_, i) => a + i * step);

describe("which pass", () => {
  it("follows an out and back both ways", () => {
    for (const { mile, t } of walk(outAndBack(12, [6]), range(0.05, 11.95, 0.05)).seen) expect(Math.abs(t.alongM / MI - mile), `mile ${mile}`).toBeLessThan(0.15);
  });
  it("still turns around when no fix lands near the far end", () => {
    const { seen } = walk(outAndBack(12, [6]), [...range(5, 5.94, 0.05), 6.08, 6.12, 6.16, 6.2, 6.3, 6.5, 7]);
    for (const { mile, t } of seen.slice(-3)) expect(t.alongM / MI).toBeCloseTo(mile, 1);
  });
  it("starts at mile 0 where the end is the same place", () => {
    expect(on(track(outAndBack(12, [6]), at(outAndBack(12, [6]), 0), NO_PROGRESS).track).alongM).toBeLessThan(100);
  });
  it("says the other pass after a long gap, and is right once told", () => {
    const c = outAndBack(12, [6]), gap = track(c, at(c, 8), { anchorM: 2 * MI, furthestM: 2 * MI });
    const t = on(gap.track);
    expect(t.alongM / MI).toBeCloseTo(4, 1); expect(t.otherM! / MI).toBeCloseTo(8, 1);
    const told = on(track(c, at(c, 8.1), { anchorM: 8 * MI, furthestM: 8 * MI }).track);
    expect(told.alongM / MI).toBeCloseTo(8.1, 1); expect(told.day).toBe(2); expect(told.otherM! / MI).toBeCloseTo(3.9, 1);
  });
  it("no other pass is offered where there is one trail, or beside the turnaround", () => {
    expect(on(track(trip(12, [6]), at(trip(12, [6]), 3), NO_PROGRESS).track).otherM).toBeNull();
    const c = outAndBack(12, [6]);
    expect(on(track(c, at(c, 5.95), { anchorM: 5.9 * MI, furthestM: 5.9 * MI }).track).otherM).toBeNull();
  });
});

describe("progress", () => {
  it("really going back moves the mile back but not the furthest", () => {
    const { last } = walk(trip(12, [6]), [...range(0, 5, 0.1), ...range(-4.9, -3, 0.1).map((m) => -m)]);
    expect(last.t.alongM / MI).toBeCloseTo(3, 1); expect(last.p.furthestM / MI).toBeCloseTo(5, 1); expect(last.p.anchorM / MI).toBeLessThan(3.3);
  });
  it("a rough or off-route fix changes none of it", () => {
    const c = trip(12, [6]), p = { anchorM: 2 * MI, furthestM: 2 * MI };
    const rough = track(c, at(c, 9, 0, 200), p), off = track(c, at(c, 9, 700), p);
    expect(rough.progress).toEqual(p); expect(rough.track).toMatchObject({ on: true, rough: true });
    expect(off.progress).toEqual(p); expect(off.track.on).toBe(false);
    if (!off.track.on) expect(off.track.offM).toBeCloseTo(700, -1);
  });
});

describe("the day and what's ahead", () => {
  it("gives miles and climbing left to camp", () => {
    const c = trip(12, [6], { profile: { d_m: [0, 6 * MI, 12 * MI], z_m: [1000, 1300, 1000] } });
    const t = on(track(c, at(c, 2), NO_PROGRESS).track);
    expect(t).toMatchObject({ day: 1, days: 2, atCamp: null, endLabel: "Camp 1" }); expect(t.toEndM / MI).toBeCloseTo(4, 1); expect(t.climbFt!).toBeGreaterThan(0);
  });
  it("at camp in the morning gives the next day", () => {
    const c = trip(12, [6]);
    for (const mile of [5.95, 6, 6.05]) {
      const t = on(track(c, at(c, mile), { anchorM: 5.9 * MI, furthestM: 5.9 * MI }).track);
      expect(t).toMatchObject({ atCamp: 1, day: 2 }); expect(t.toEndM / MI).toBeCloseTo(12 - mile, 1);
    }
    expect(on(track(c, at(c, 6.2), NO_PROGRESS).track).atCamp).toBeNull();
  });
  it("gives the next stop, and says when it's water", () => {
    const c = trip(12, [6], { features: [feature("camp_site", 7), feature("spring", 8)] });
    const t = on(track(c, at(c, 7.2), { anchorM: 7 * MI, furthestM: 7 * MI }).track);
    expect(t.next).toMatchObject({ text: "Spring", water: true }); expect(t.next!.inM / MI).toBeCloseTo(0.8, 1);
    expect(on(track(c, at(c, 6.5), NO_PROGRESS).track).next).toMatchObject({ text: "1 mapped campsite", water: false });
    expect(on(track(c, at(c, 9), NO_PROGRESS).track).next).toBeNull();
  });
  it("a day hike is day 1 of 1, ends where it says, and unknown elevation is unknown", () => {
    const c = trip(6, null, { profile: { d_m: [0, 6 * MI], z_m: [null, null] } });
    expect(on(track(c, at(c, 2), NO_PROGRESS).track)).toMatchObject({ day: 1, days: 1, climbFt: null, endLabel: "Back at Bear Rocks Trailhead" });
  });
});

describe("how far they got", () => {
  const noisy = (seed: number) => { const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647; return () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd()); };
  /** 10 mi loop whose last mile runs 20 m beside its first. */
  const loop = () => {
    const c = trip(10, [5]), M = MI / 111195.08, w = 4 * M;
    const pts: [number, number][] = [[0, 0], [1, 0], [3, 0], [3, 2], [1, 2], [1, 0.02]].map(([y, x]) => [-79.4 + x! * M / Math.cos((39 * Math.PI) / 180), 39 + y! * M]);
    return { ...c, geometry: { type: "LineString" as const, coordinates: [...pts, [-79.4 + 0.0124 * M / Math.cos((39 * Math.PI) / 180), 39] as [number, number]] }, w };
  };
  it("a noisy trailhead isn't the end of a loop", () => {
    const c = loop(), g = noisy(3), len = c.length_m / MI;
    let p: Progress = NO_PROGRESS;
    for (let m = 0.01; m < 2; m += 0.01) {
      const f = at(c, m, g() * 30); p = track(c, { ...f, lat: f.lat + (g() * 30) / 111195.08, accuracyM: 30 }, p).progress;
      expect(p.furthestM / MI, `at ${m.toFixed(2)} of ${len}`).toBeLessThan(m + 0.3);
    }
  });
  it("turning back with the phone locked doesn't count the way they didn't walk", () => {
    const c = outAndBack(12, [6]);
    const { last } = walk(c, range(0.1, 5, 0.1)), car = track(c, at(c, 0.02), last.p);
    expect(on(car.track).otherM).not.toBeNull();
    let p = car.progress; for (const m of [0.02, 0.015, 0.01]) p = track(c, at(c, m), p).progress;
    expect(p.furthestM / MI).toBeCloseTo(5, 1); expect(p.sure).toBe(false);
  });
  it("one stray position far ahead changes nothing; staying there does", () => {
    const c = trip(12, [6]), p = { anchorM: 2 * MI, furthestM: 2 * MI }, stray = track(c, at(c, 8), p).progress;
    expect(stray).toMatchObject(p);
    expect(track(c, at(c, 2.1), stray).progress).toMatchObject({ anchorM: expect.closeTo(2.1 * MI, 0), furthestM: expect.closeTo(2.1 * MI, 0) });
    expect(track(c, at(c, 8.01), stray).progress.furthestM / MI).toBeCloseTo(8, 1);
    const late = { anchorM: 11.9 * MI, furthestM: 11.9 * MI };  // one far behind doesn't either: a loop's end is beside its start
    expect(track(c, at(c, 0.2), late).progress).toMatchObject(late);
  });
});

describe("the other way round", () => {
  /** A 12 mi square loop. */
  const loop = () => {
    const c = trip(12, [6]), M = MI / 111195.08, E = M / Math.cos((39 * Math.PI) / 180);
    return { ...c, geometry: { type: "LineString" as const, coordinates: [[0, 0], [3, 0], [3, 3], [0, 3], [0, 0]].map(([y, x]) => [-79.4 + x! * E, 39 + y! * M] as [number, number]) } };
  };
  it("notices a loop walked backwards from the start, and doesn't say how far they got", () => {
    const { seen, last } = walk(loop(), range(-11.99, -8, 0.01).map((m) => -m));
    expect(last.t.reverse).toBe(true); expect(last.t.alongM / MI).toBeCloseTo(8, 1); expect(last.p.guess).toBe(true);
    expect(seen.findIndex((x) => x.t.reverse)).toBeLessThan(60);  // within about half a mile
  });
  it("notices someone walking back out, and keeps how far they got", () => {
    const { last } = walk(loop(), [...range(0, 5, 0.05), ...range(-4.95, -3, 0.05).map((m) => -m)]);
    expect(last.t.reverse).toBe(true); expect(last.p.furthestM / MI).toBeCloseTo(5, 1); expect(last.p.guess).toBeUndefined();
    const on2 = walk(loop(), range(3, 4, 0.05), last.p).last; expect(on2.t.reverse).toBe(false);  // and on again
  });
  it("isn't said on an out and back, nor for a wander off to look at something", () => {
    for (const { t } of walk(outAndBack(12, [6]), range(0.05, 11.95, 0.05)).seen) expect(t.reverse).toBe(false);
    for (const { t } of walk(loop(), [...range(0, 5, 0.05), 4.9, 4.85, 4.9, ...range(5, 6, 0.05)]).seen) expect(t.reverse).toBe(false);
  });
  it("coming home on an out and back after the phone was locked at the turnaround is the way back, not the other way", () => {
    const { seen, last } = walk(outAndBack(12, [6]), [...range(0, 5, 0.05), ...range(7.6, 11.9, 0.05)]), home = seen.filter((x) => x.mile >= 7.59);
    for (const { t } of home) expect(t.reverse).toBe(false);
    for (const { mile, t } of home.filter((x) => x.mile > 7.95)) { expect(t.alongM / MI, `mile ${mile}`).toBeCloseTo(mile, 1); expect(t.day).toBe(2); }
    expect(last.p.furthestM / MI).toBeCloseTo(5, 1); expect(last.p.sure).toBe(false);  // they may have turned back early: it can't tell
  });
  it("back on a lollipop's stem, the way out is the way out", () => {
    const M = MI / 111195.08, E = M / Math.cos((39 * Math.PI) / 180), c = trip(12, [6]);  // 2 mi stem, 8 mi loop, the stem again
    const lolly = { ...c, kind: "lollipop" as const, geometry: { type: "LineString" as const,
      coordinates: [[0, 0], [2, 0], [4, 0], [4, 2], [2, 2], [2, 0], [0, 0]].map(([y, x]) => [-79.4 + x! * E, 39 + y! * M] as [number, number]) } };
    const { seen } = walk(lolly, [...range(0, 4, 0.05), ...range(-3.95, -0.1, 0.05).map((m) => -m)]);  // turned back on the loop
    const near = (mile: number) => seen.slice(81).find((x) => Math.abs(x.mile - mile) < 0.01)!.t;
    expect(near(2.5).reverse).toBe(true);
    expect(near(1)).toMatchObject({ reverse: false }); expect(near(1).toEndM / MI).toBeCloseTo(1, 1);  // a mile from the car, and it says so
  });
  it("going back for something on an out and back, then on again, is never the other way", () => {
    const { seen, last } = walk(outAndBack(12, [6]), [...range(0, 3, 0.05), ...range(-2.95, -2.4, 0.05).map((m) => -m), ...range(2.45, 11.9, 0.05)]);
    for (const { mile, t } of seen) expect(t.reverse, `mile ${mile}`).toBe(false);
    const on2 = seen.slice(74).filter((x) => x.mile > 2.9);  // a quarter of a mile after heading out again
    for (const { mile, t } of on2) expect(t.alongM / MI, `mile ${mile}`).toBeCloseTo(mile, 1);
    expect(last.t.day).toBe(2);
  });
});
