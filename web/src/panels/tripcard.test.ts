import { describe, expect, it } from "vitest";
import { dayColor } from "../basemaps";
import { MI, trip } from "../fixtures/trip";
import { tileList, tripBox } from "../offline/tiles";
import { cardFacts, cardMap, tripCard } from "./tripcard";

const dom = (html: string) => { const el = document.createElement("div"); el.innerHTML = html; return el; };
const hrefs = (html: string) => [...html.matchAll(/<image[^>]* href="([^"]+)"/g)].map((m) => m[1]!);

describe("the small map", () => {
  it("is made of the zoom 12 tiles saved with the trip, and only those", () => {
    const c = trip(18, [6, 12]);
    for (const b of ["satellite", "topo"] as const) {
      const got = hrefs(cardMap(c, b)), saved = new Set(tileList(tripBox(c)!, [12], [b]).map((t) => t.url));
      expect(got.length).toBeGreaterThan(0); for (const u of got) expect(saved.has(u), u).toBe(true);
    }
  });
  it("draws each day in its color, inside the picture", () => {
    const html = cardMap(trip(18, [6, 12]), "satellite"), el = dom(html).querySelector("svg")!;
    const [x0, y0, w, h] = el.getAttribute("viewBox")!.split(" ").map(Number) as [number, number, number, number];
    const days = [...el.querySelectorAll("path[data-day]")]; expect(days.map((p) => p.getAttribute("stroke"))).toEqual([1, 2, 3].map(dayColor));
    for (const p of days) for (const m of p.getAttribute("d")!.matchAll(/[ML]([\d.-]+),([\d.-]+)/g)) {
      expect(+m[1]!).toBeGreaterThanOrEqual(x0); expect(+m[1]!).toBeLessThanOrEqual(x0 + w); expect(+m[2]!).toBeGreaterThanOrEqual(y0); expect(+m[2]!).toBeLessThanOrEqual(y0 + h);
    }
    expect(Math.abs(w - h)).toBeLessThan(0.01);  // square, whatever the route's shape
  });
  it("a very large trip gets its line without tiles", () => {
    const html = cardMap(trip(200, null), "satellite"); expect(hrefs(html)).toEqual([]); expect(html).toContain("data-day");
  });
  it("a trip with no line has no map", () => { expect(cardMap(trip(6, null, { geometry: { type: "LineString", coordinates: [] }, pieces: [] }), "topo")).toBe(""); });
});

describe("the card's facts", () => {
  it("say miles, nights and difficulty in words", () => {
    expect(cardFacts(trip(18, [6, 12]))).toBe("18.0 mi, 2 nights, moderate"); expect(cardFacts(trip(12, [6], { level: "hard" }))).toBe("12.0 mi, 1 night, hard");
  });
  it("leave out what isn't known: nights that weren't given, and the difficulty", () => { expect(cardFacts(trip(6, null, { level: null }))).toBe("6.0 mi"); });
});

describe("tripCard", () => {
  it("escapes the name, and works without a map", () => {
    const el = dom(tripCard({ name: "<img src=x> loop", facts: `${MI > 0 ? "18.0" : ""} mi`, c: null, body: `<button id="b">Go</button>`, attrs: 'data-x="1"' }));
    expect(el.querySelector("img")).toBeNull(); expect(el.textContent).toContain("<img src=x> loop"); expect(el.querySelector("svg")).toBeNull();
    expect(el.querySelector("#b")).not.toBeNull(); expect(el.querySelector('[data-x="1"]')).not.toBeNull();
  });
});
