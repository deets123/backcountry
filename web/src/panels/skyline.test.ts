import { describe, expect, it } from "vitest";
import { dayColor } from "../basemaps";
import fixture from "../fixtures/hikelog.json";
import { hikesOf, type StatHike } from "../hikelog";
import type { LoggedDay, LoggedHike } from "../types";
import { PX_PER_MI, skyline, skylineNote } from "./skyline";

const MI = 1609.344, listed = hikesOf(fixture.list.hikes as unknown as LoggedHike[], [], []), [dayHike, noFeet, , , , planned] = listed as [StatHike, StatHike, StatHike, StatHike, StatHike, StatHike];
/** A hike with these days: each a list of [miles, feet]. */
const hike = (id: string, days: [number, number | null][][], over: Partial<StatHike> = {}): StatHike => { const end = days.at(-1)!.at(-1)![0] * MI; return { ...planned, hike_id: id, length_m: end,
  days: days.map((p, i): LoggedDay => ({ index: i + 1, length_m: (p.at(-1)![0] - p[0]![0]) * MI, gain_ft: 0, profile: p.map(([m, z]) => [m * MI, z]) })), ...over }; };
const draw = (hikes: StatHike[]) => { const el = document.createElement("div"); el.innerHTML = skyline(hikes); return el; };
const points = (path: Element) => [...path.getAttribute("d")!.matchAll(/[ML]([\d.]+),([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])] as [number, number]);
const box = (svg: Element) => svg.getAttribute("viewBox")!.split(" ").map(Number) as [number, number, number, number];

describe("the skyline", () => {
  it("draws every hike as wide as its miles, oldest first", () => {
    const el = draw(listed), parts = [...el.querySelectorAll<HTMLElement>(".sky-hike")]; expect(parts.map((p) => p.dataset.to)).toEqual([...listed].reverse().map((h) => h.hike_id)); expect(el.querySelectorAll("svg")).toHaveLength(6);
    const wide = parts.map((p) => box(p.querySelector("svg")!)[2]); expect(wide.reduce((a, b) => a + b, 0)).toBeCloseTo((listed.reduce((n, h) => n + h.length_m, 0) / MI) * PX_PER_MI, 0);
    parts.forEach((p, i) => { const h = [...listed].reverse()[i]!; expect(parseFloat(p.style.flexBasis)).toBeCloseTo((h.length_m / MI) * 8, 1); expect(Number(p.style.flexGrow)).toBeCloseTo(h.length_m / MI, 2); expect(p.style.flexShrink).toBe("0"); });
  });
  it("puts the highest point at the top and the lowest at the bottom, on one scale for all", () => {
    const el = draw([hike("b", [[[0, 3000], [10, 7478]]]), hike("a", [[[0, 1076], [10, 3000]]])]), [a, b] = [...el.querySelectorAll("path")].map(points) as [[number, number][], [number, number][]], height = box(el.querySelector("svg")!)[3];
    expect(b[1]![1]).toBeLessThan(8); expect(a[0]![1]).toBeGreaterThan(height - 20); expect(a[0]![1]).toBeLessThan(height); expect(a[1]![1]).toBeCloseTo(b[0]![1], 1);  // 3,000 ft is as high in both
  });
  it("colors each day as everywhere else, and the days meet at the camp", () => {
    const el = draw([planned]), paths = [...el.querySelectorAll("path")]; expect(paths.map((p) => p.getAttribute("fill"))).toEqual([1, 2, 3].map(dayColor));
    const [one, two] = paths.map(points) as [[number, number][], [number, number][]], n = planned.days[0]!.profile.length; expect(one[n - 1]).toEqual(two[0]);
  });
  it("draws nothing where the feet aren't known, and never a line across", () => {
    const el = draw([hike("a", [[[0, 1000], [1, 1100], [2, null], [3, 1200], [4, 1300]]])]), xs = [...el.querySelectorAll("path")].map((p) => points(p).map(([x]) => x)); expect(xs).toHaveLength(2); expect(Math.max(...xs[0]!)).toBeCloseTo(8, 1); expect(Math.min(...xs[1]!)).toBeCloseTo(24, 1);
    const gap = draw([noFeet, planned]).querySelectorAll<HTMLElement>(".sky-hike")[1]!; expect(gap.querySelector("path")).toBeNull(); expect(parseFloat(gap.style.flexBasis)).toBeCloseTo((noFeet.length_m / MI) * 8, 1);
  });
  it("doesn't stretch a flat hike into mountains", () => { const ys = points(draw([hike("a", [[[0, 1000], [5, 1050], [10, 1000]]])]).querySelector("path")!).slice(0, 3).map(([, y]) => y); expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(15); });
  it("has each year once, under its hikes", () => {
    const at = (id: string, on: string, miles = 10) => hike(id, [[[0, 1000], [miles, 2000]]], { started_on: on }), years = (hikes: StatHike[]) => [...draw(hikes).querySelectorAll<HTMLElement>(".sky-group")].map((g) => [g.querySelector(".sky-year")?.textContent ?? "", g.querySelectorAll(".sky-hike").length]);
    expect(years([at("d", "2026-08-01"), at("c", "2026-03-01"), at("b", "2025-10-01"), at("a", "2025-05-01")])).toEqual([["2025", 2], ["2026", 2]]);
    expect(years([at("c", "2026-03-01"), at("b", "2025-10-01", 2), at("a", "2024-05-01")])).toEqual([["2024", 1], ["", 1], ["2026", 1]]);  // no room for 2025 before 2026 begins
  });
  it("gives every mile the same width, whichever year it's in", () => {
    const at = (id: string, on: string, miles: number) => hike(id, [[[0, 1000], [miles, 2000]]], { started_on: on }), groups = [...draw([at("c", "2026-03-01", 10), at("b", "2025-10-01", 20), at("a", "2025-05-01", 5)]).querySelectorAll<HTMLElement>(".sky-group")];
    expect(groups.map((g) => [Number(g.style.flexGrow), parseFloat(g.style.flexBasis)])).toEqual([[25, 25 * 8 + 3], [10, 80]]);  // 3 px between two hikes
  });
  it("a single day hike and no hikes at all", () => { expect(draw([dayHike]).querySelectorAll("path")).toHaveLength(1); expect(skyline([])).toBe(""); expect(skylineNote([])).toBe(""); });
  it("leaves out a hike whose numbers aren't known here", () => { expect(draw([{ ...planned, counted: false, days: [], length_m: 0 }, dayHike]).querySelectorAll(".sky-hike")).toHaveLength(1); });
  it("says the heights in words, and which hikes have none", () => {
    expect(skylineNote([hike("b", [[[0, 3000], [10, 7478]]]), hike("a", [[[0, 1076], [10, 3000]]])])).toBe("1,076 to 7,478 ft"); expect(skylineNote([hike("a", [[[0, 1076], [10, 3000]]]), noFeet])).toBe("1,076 to 3,000 ft. 1 hike with unknown elevation"); expect(skylineNote([noFeet, { ...noFeet, hike_id: "x" }])).toBe("2 hikes with unknown elevation");
    expect(skylineNote([hike("a", [[[0, 1000], [1, null], [2, 1200]]])])).toBe("1,000 to 1,200 ft. 1 hike with elevation unknown in places");
  });
  it("is nothing but gaps when no hike has any elevation: then there's no picture", () => { expect(skyline([noFeet])).toBe(""); });
  it("text from the server is text", () => { expect(draw([hike('"><img src=x>', [[[0, 1], [10, 900]]])]).querySelector("img")).toBeNull(); });
});
