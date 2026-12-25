import { describe, expect, it } from "vitest";
import { dayColor } from "../basemaps";
import { DEFAULT_FILTERS } from "../filters";
import { feedTrip } from "../fixtures/feed";
import { runOf, trip } from "../fixtures/trip";
import { type CardTrip, feedCard, feedMap, feedProfile, ofCandidate, ofFeed, patchFeedCard } from "./feedcard";

const el = (html: string) => { const d = document.createElement("div"); d.innerHTML = html; return d; };
const card = (over = {}, f = DEFAULT_FILTERS) => ofFeed(feedTrip("t1", over), f);
/** A trip whose line fills a box `w` by `h` zoom-12 tiles, as measured on real feeds. */
const sized = (w: number, h: number): CardTrip => {
  const lon = -79.4, dLon = (w * 360) / 4096, dLat = dLon * (h / w) * Math.cos((39 * Math.PI) / 180);
  return card({ days: [{ ...feedTrip("x").days[0]!, line: [[lon, 39], [lon + dLon / 2, 39 + dLat], [lon + dLon, 39]] }] });
};
const pct = (i: HTMLElement, p: "left" | "top" | "width" | "height") => parseFloat(/-?[\d.]+(?=%)/.exec(i.style[p])![0]);

describe("the map", () => {
  it.each([[0.93, 1.24], [0.8, 1.16], [0.59, 0.28], [0.11, 0.21], [0.14, 0.38], [0.01, 0.01], [6, 5], [30, 20]])("a %s by %s trip: tiles fill the frame, sharp enough, never too many", (w, h) => {
    const box = el(feedMap(sized(w, h))), imgs = [...box.querySelectorAll("img")];
    expect(imgs.length).toBeGreaterThan(0); expect(imgs.length).toBeLessThanOrEqual(24);
    expect(Math.min(...imgs.map((i) => pct(i, "left")))).toBeLessThanOrEqual(0.01); expect(Math.min(...imgs.map((i) => pct(i, "top")))).toBeLessThanOrEqual(0.01);
    expect(Math.max(...imgs.map((i) => pct(i, "left") + pct(i, "width")))).toBeGreaterThanOrEqual(99.99); expect(Math.max(...imgs.map((i) => pct(i, "top") + pct(i, "height")))).toBeGreaterThanOrEqual(99.99);
    const z = Number(/tile\/(\d+)\//.exec(imgs[0]!.src)![1]); if (w > 0.2 && w < 20) expect((pct(imgs[0]!, "width") / 100) * 350, `zoom ${z}`).toBeLessThanOrEqual(200.5); expect(z).toBeLessThanOrEqual(15);
    for (const i of imgs) { expect(i.getAttribute("loading")).toBe("lazy"); expect(i.src).toMatch(/^https:\/\/basemap\.nationalmap\.gov\/arcgis\/rest\/services\/USGSImageryOnly\/MapServer\/tile\/\d+\/\d+\/\d+$/); }
  });
  it("draws the feed's own points and no others, a color for each day, neighbors meeting at camp", () => {
    const t = card(), paths = [...el(feedMap(t)).querySelectorAll<SVGPathElement>("path[data-day]")];
    expect(paths.map((p) => p.getAttribute("stroke"))).toEqual([dayColor(1), dayColor(2), dayColor(3)]);
    const pts = paths.map((p) => p.getAttribute("d")!.split(/[ML]/).filter(Boolean));
    expect(pts.map((p) => p.length)).toEqual(t.days.map((d) => d.line.length)); expect(pts[0]!.at(-1)).toBe(pts[1]![0]); expect(pts[1]!.at(-1)).toBe(pts[2]![0]);
    for (const p of pts.flat()) { const [x, y] = p.split(",").map(Number); expect(x).toBeGreaterThan(0); expect(x).toBeLessThan(300); expect(y).toBeGreaterThan(0); expect(y).toBeLessThan(200); }
  });
  it("keeps the route out from under Save, which sits in the top right corner", () => {
    const corner = card({ days: [{ ...feedTrip("x").days[0]!, line: [[-79.4, 39], [-79.3, 39.066], [-79.35, 39.03]] }] }), hits = (t: CardTrip) => [...el(feedMap(t)).querySelectorAll("path[data-day]")].flatMap((p) => p.getAttribute("d")!.split(/[ML]/).filter(Boolean).map((q) => q.split(",").map(Number))).filter(([x, y]) => x! > 246 && y! < 54);
    expect(hits(corner)).toEqual([]); expect(el(feedMap(corner)).querySelectorAll("img").length).toBeLessThanOrEqual(24);
  });
  it("day 8 has day 1's color; a trip without a line has no map", () => {
    const d = feedTrip("x").days[0]!, t = card({ days: Array.from({ length: 8 }, (_, i) => ({ ...d, index: i + 1 })) });
    expect(el(feedMap(t)).querySelector('path[data-day="8"]')!.getAttribute("stroke")).toBe(dayColor(1)); expect(feedMap(card({ days: [{ ...d, line: [] }] }))).toBe("");
  });
});

describe("the elevation", () => {
  it("is the whole trip on one scale, in the days' colors", () => {
    const s = el(feedProfile(card())), p = [...s.querySelectorAll("path")]; expect(p.map((x) => x.getAttribute("fill"))).toEqual([1, 2, 3].map(dayColor));
    expect(s.querySelector("svg")!.getAttribute("aria-label")).toBe("Elevation, 3,500 to 3,950 ft"); expect(p[1]!.getAttribute("d")!.slice(1).split(",")[0]).toBe(p[0]!.getAttribute("d")!.match(/L([\d.]+),44 L/)![1]);
  });
  it("leaves a gap where the feet aren't known, and says when none are", () => {
    const d = feedTrip("x").days[0]!; const gap = card({ days: [{ ...d, profile: [[0, 3000], [100, 3100], [200, null], [300, 3000], [400, 3050]] }] }), s = el(feedProfile(gap));
    expect(s.querySelectorAll("path")).toHaveLength(2); expect(s.querySelector("svg")!.getAttribute("aria-label")).toBe("Elevation, 3,000 to 3,100 ft, unknown in places");
    expect(el(feedProfile(card({ days: [{ ...d, profile: [[0, null], [400, null]] }] }))).textContent).toBe("Elevation unknown");
  });
});

describe("the card", () => {
  const show = (t: CardTrip, o = {}) => el(feedCard(t, { canOpen: true, save: { state: "no" }, ...o }));
  it("says what the trip is, and where it starts", () => {
    const c = show(card()); expect(c.querySelector("h2")!.textContent).toBe("Trail t1 loop"); expect([...c.querySelectorAll(".feed-facts span")].map((x) => x.textContent)).toEqual(["19.0 mi", "2,023 ft of climbing", "2 nights", "Moderate"]);
    expect(c.textContent).toContain("Starts at Bear Rocks Trailhead"); expect(c.querySelector("[data-trip]")!.getAttribute("data-trip")).toBe("t1");
  });
  it("says what isn't known, and never 0", () => {
    const c = show(card({ gain_ft: null, level: null, nights: 0, start: { name: null, lat: 1, lon: 1 } })).textContent!;
    expect(c).toContain("Climbing unknown"); expect(c).toContain("Difficulty unknown"); expect(c).toContain("Start not named in the map data"); expect(c).not.toMatch(/\b0 (ft|nights)/);
  });
  it("lists misses, but not against a number they never picked", () => {
    const misses = ["Day 2 is 1.4 mi, under your 2 mi", "Day 3 is 6.3 mi, over your 6 mi"], notes = (f = DEFAULT_FILTERS) => [...show(card({ misses }, f)).querySelectorAll(".feed-notes li")].map((x) => x.textContent);
    expect(notes()).toEqual(misses); expect(notes({ ...DEFAULT_FILTERS, perDay: "under" })).toEqual([misses[1]]);
  });
  it("names from map data are only text, and road crossings are left off a start's name", () => {
    const c = show(card({ name: "<img src=x onerror=1> loop", start: { name: "Barney's Trailhead | Barney's Trail @ Lava Point Road", lat: 1, lon: 1 } }));
    expect(c.querySelector("h2 img")).toBeNull(); expect(c.textContent).toContain("Starts at Barney's Trailhead"); expect(c.textContent).not.toContain("|");
  });
  it("Save says where it's at, and can't be tapped twice", () => {
    const b = (save: object | undefined) => show(card(), { save }).querySelector<HTMLButtonElement>(".card-save");
    expect(b({ state: "no" })!.getAttribute("aria-label")).toBe("Save Trail t1 loop"); expect(b({ state: "saving", pct: 40 })!.textContent).toContain("40%"); expect(b({ state: "saving", pct: 40 })!.disabled).toBe(true);
    expect(b({ state: "saved" })!.getAttribute("aria-label")).toBe("Trail t1 loop is saved. Delete it"); expect(b(undefined)).toBeNull();
  });
  it("one that can't be opened yet has no button to", () => expect(show(card(), { canOpen: false }).querySelector(".card-open")).toBeNull());
  it("is updated in place: the map and the button under a finger stay the same elements", () => {
    const box = show(card()), a = box.querySelector<HTMLElement>("article")!, img = a.querySelector("img"), open = a.querySelector(".card-open"), save = a.querySelector(".card-save");
    patchFeedCard(a, card({ name: "Trail t1 loop, 19 mi", misses: ["Day 1 is 12 mi, over your 11 mi"] }), { canOpen: true, save: { state: "saving", pct: 5 } });
    expect(a.querySelector("img")).toBe(img); expect(a.querySelector(".card-open")).toBe(open); expect(a.querySelector(".card-save")).toBe(save); expect(open!.textContent).toBe("Trail t1 loop, 19 mi");
    expect(a.textContent).toContain("Day 1 is 12 mi"); expect(save!.textContent).toContain("5%"); expect((save as HTMLButtonElement).disabled).toBe(true);
    patchFeedCard(a, card(), { canOpen: true, save: { state: "saved" } }); expect(a.querySelector(".feed-notes")!.children).toHaveLength(0); expect((save as HTMLButtonElement).disabled).toBe(false); expect(save!.classList.contains("on")).toBe(true);
  });
});

describe("a planner's trip on the same card", () => {
  it("has its days, its misses, its road miles and what's walked twice", () => {
    const c = trip(19, [7, 13], { road_m: 1609.344, repeated_m: 3218.7 }); c.plan!.ok = false; c.plan!.violations = ["Day 1: 7.0 mi is over your 6.0 mi"];
    const t = ofCandidate(runOf(c), c); expect(t).toMatchObject({ nights: 2, gainFt: 6000, level: "moderate", start: "Bear Rocks Trailhead" }); expect(t.days.map((d) => d.index)).toEqual([1, 2, 3]);
    expect(t.notes).toEqual(["Day 1: 7.0 mi is over your 6.0 mi"]); expect(t.asides).toEqual(["1.0 mi on roads", "2.0 mi walked twice"]);
    expect(t.days[0]!.profile[0]![1]).toBe(3281); expect(t.days[1]!.profile[0]![0]).toBeCloseTo(7 * 1609.344, 0); expect(t.days.flatMap((d) => d.profile).length).toBeLessThanOrEqual(130);
    const own = new Set(c.geometry.coordinates.map(String)); for (const p of t.days.flatMap((d) => d.line)) expect(own.has(String(p))).toBe(true);
  });
  it("without days it's one line, and without elevation it says so", () => { const c = trip(5, null, { profile: null }), t = ofCandidate(runOf(c), c); expect(t.days).toHaveLength(1); expect(t.nights).toBe(0); expect(el(feedProfile(t)).textContent).toBe("Elevation unknown"); });
});
