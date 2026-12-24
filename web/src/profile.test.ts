import { describe, expect, it } from "vitest";
import { MI, trip } from "./fixtures/trip";
import { dayProfileSvg } from "./profile";
import { tripDays } from "./stops";

const ys = (svg: string) => [...svg.matchAll(/[ML](-?[\d.]+),(-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])] as const);

describe("dayProfileSvg", () => {
  const c = trip(10, [5]);
  c.profile = { d_m: [0, 2 * MI, 5 * MI, 8 * MI, 10 * MI], z_m: [1000, 1200, 1100, 1600, 1000] };
  const [one, two] = tripDays(c);
  it("draws the day across the full width in its own color, with its lowest and highest points in feet", () => {
    const svg = dayProfileSvg(c, two!);
    const xs = ys(svg).map(([x]) => x);
    expect(Math.min(...xs)).toBeCloseTo(0); expect(Math.max(...xs)).toBeCloseTo(340);
    expect(svg).toContain("#F0703A"); expect(svg).toContain("3,281 to 5,249 ft");
  });
  it("keeps one height scale for the whole trip, so days can be compared", () => {
    const top = (svg: string) => Math.min(...ys(svg).map(([, y]) => y));
    expect(top(dayProfileSvg(c, one!))).toBeGreaterThan(top(dayProfileSvg(c, two!)) + 10);  // day 1's top is lower: higher y
  });
  it("starts and ends a day on the line even when no sample falls there", () => {
    const d = trip(10, [4]); d.profile = { d_m: [0, 10 * MI], z_m: [1000, 2000] };
    expect(dayProfileSvg(d, tripDays(d)[0]!)).toContain("3,281 to 4,593 ft");  // 1,000 m to 1,400 m
  });
  it("says elevation is unknown when any height is missing", () => {
    expect(dayProfileSvg({ ...c, profile: { d_m: [0, 10 * MI], z_m: [1, null] } }, one!)).toContain("Elevation unknown");
    expect(dayProfileSvg({ ...c, profile: null }, one!)).toContain("Elevation unknown");
  });
  it("marks a position inside the day only", () => {
    expect(dayProfileSvg(c, one!, 2 * MI)).toContain('class="you"'); expect(dayProfileSvg(c, one!, 7 * MI)).not.toContain('class="you"');
  });
});
